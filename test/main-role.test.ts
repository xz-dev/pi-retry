import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createMainRoleHub, type MainRoleHub, type MainRoleHooks } from "../src/main-role.js";
import retry from "../src/retry.js";

type RetryLimit = number | "forever" | undefined;
type Handler = (...args: unknown[]) => unknown;

function fakePi(): { pi: ExtensionAPI; emit: (event: string, ...args: unknown[]) => Promise<void> } {
  const handlers = new Map<string, Handler[]>();
  const pi = {
    on(event: string, handler: Handler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {
        const index = list.indexOf(handler);
        if (index >= 0) list.splice(index, 1);
      };
    },
  } as unknown as ExtensionAPI;
  return {
    pi,
    async emit(event, ...args) {
      for (const handler of handlers.get(event) ?? []) await handler(...args);
    },
  };
}

function temporaryDirectory(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "pi-retry-main-role-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "settings.json"), JSON.stringify({ retry: { enabled: true } }));
  return directory;
}

function context(options: {
  cwd: string;
  sessionId: string;
  sessionFile?: string;
  parentSession?: string;
  hasUI: boolean;
  host?: boolean;
  log?: string[];
  label?: string;
}): { ctx: ExtensionContext; calls: RetryLimit[] } {
  const calls: RetryLimit[] = [];
  const header = {
    type: "session",
    version: 3,
    id: options.sessionId,
    timestamp: "2026-01-01T00:00:00.000Z",
    cwd: options.cwd,
    ...(options.parentSession === undefined ? {} : { parentSession: options.parentSession }),
  };
  const value: Record<string, unknown> = {
    mode: options.hasUI ? "tui" : "print",
    hasUI: options.hasUI,
    cwd: options.cwd,
    ui: {},
    sessionManager: {
      getSessionId: () => options.sessionId,
      getSessionFile: () => options.sessionFile,
      getHeader: () => header,
    },
    isProjectTrusted: () => true,
  };
  if (options.host) {
    value.setRetryLimit = (limit: RetryLimit) => {
      calls.push(limit);
      options.log?.push(`${options.label ?? options.sessionId}:${limit ?? "undefined"}`);
    };
  }
  return { ctx: value as unknown as ExtensionContext, calls };
}

function hooks(log: string[], label: string): MainRoleHooks {
  return {
    acquire: () => log.push(`${label}:acquire`),
    clear: () => log.push(`${label}:clear`),
  };
}

test("main election prefers UI, clears the old owner first, and never steals at equal priority", () => {
  const hub = createMainRoleHub({ env: {} });
  const log: string[] = [];
  const headless = hub.attach(
    { instance: {}, sessionId: "headless", sessionFile: "/sessions/headless.jsonl", hasUI: false },
    hooks(log, "headless"),
  );
  assert.deepEqual(log, ["headless:acquire"]);

  const ui = hub.attach(
    { instance: {}, sessionId: "ui", sessionFile: "/sessions/ui.jsonl", hasUI: true },
    hooks(log, "ui"),
  );
  assert.deepEqual(log, ["headless:acquire", "headless:clear", "ui:acquire"]);
  assert.equal(hub.isCurrentMain(ui), true);
  assert.equal(hub.isCurrentMain(headless), false);

  const secondUI = hub.attach(
    { instance: {}, sessionId: "ui2", sessionFile: "/sessions/ui2.jsonl", hasUI: true },
    hooks(log, "ui2"),
  );
  assert.equal(hub.snapshot.main?.sessionId, "ui");
  assert.equal(hub.isCurrentMain(secondUI), false);
  assert.deepEqual(log, ["headless:acquire", "headless:clear", "ui:acquire"]);

  hub.detach(ui);
  assert.deepEqual(log, ["headless:acquire", "headless:clear", "ui:acquire", "ui:clear"]);
  assert.equal(hub.snapshot.main, null);

  const fresh = hub.attach(
    { instance: {}, sessionId: "fresh", sessionFile: "/sessions/fresh.jsonl", hasUI: true },
    hooks(log, "fresh"),
  );
  assert.equal(hub.isCurrentMain(fresh), true);
  assert.deepEqual(log, ["headless:acquire", "headless:clear", "ui:acquire", "ui:clear", "fresh:acquire"]);
});

test("child sessions, active-parent children, private forks, and async child processes are not main", () => {
  const hub = createMainRoleHub({ env: {} });
  const log: string[] = [];
  const main = hub.attach(
    { instance: {}, sessionId: "main", sessionFile: "/sessions/main.jsonl", hasUI: true },
    hooks(log, "main"),
  );
  const nestedChild = hub.attach(
    {
      instance: {},
      sessionId: "nested",
      sessionFile: "/sessions/main/run-1/child.jsonl",
      parentSession: "/sessions/main.jsonl",
      hasUI: true,
    },
    hooks(log, "nested"),
  );
  const activeParentChild = hub.attach(
    {
      instance: {},
      sessionId: "sibling-child",
      sessionFile: "/sessions/elsewhere.jsonl",
      parentSession: "/sessions/main.jsonl",
      hasUI: true,
    },
    hooks(log, "sibling"),
  );
  const privateFork = hub.attach(
    {
      instance: {},
      sessionId: "private",
      sessionFile: "/sessions/forks/pi-continue-watchdog/branch.jsonl",
      parentSession: "/sessions/main.jsonl",
      hasUI: true,
    },
    hooks(log, "private"),
  );
  assert.deepEqual(log, ["main:acquire"]);
  assert.equal(hub.isCurrentMain(nestedChild), false);
  assert.equal(hub.isCurrentMain(activeParentChild), false);
  assert.equal(hub.isCurrentMain(privateFork), false);

  hub.detach(main);
  assert.deepEqual(log, ["main:acquire", "main:clear"]);
  assert.equal(hub.snapshot.main, null);

  const userFork = hub.attach(
    {
      instance: {},
      sessionId: "user-fork",
      sessionFile: "/sessions/forked.jsonl",
      parentSession: "/sessions/main.jsonl",
      hasUI: true,
    },
    hooks(log, "fork"),
  );
  assert.equal(hub.isCurrentMain(userFork), true);
  assert.deepEqual(log, ["main:acquire", "main:clear", "fork:acquire"]);

  const asyncChildHub = createMainRoleHub({ env: { PI_SUBAGENT_CHILD: "1" } });
  const asyncLog: string[] = [];
  asyncChildHub.attach(
    { instance: {}, sessionId: "async", sessionFile: "/sessions/async.jsonl", hasUI: true },
    hooks(asyncLog, "async"),
  );
  assert.deepEqual(asyncLog, []);
  assert.equal(asyncChildHub.snapshot.main, null);
});

test("a late parent attachment demotes an in-process child without acquiring twice", () => {
  const hub = createMainRoleHub({ env: {} });
  const log: string[] = [];
  const child = hub.attach(
    {
      instance: {},
      sessionId: "child",
      sessionFile: "/sessions/other.jsonl",
      parentSession: "/sessions/main.jsonl",
      hasUI: false,
    },
    hooks(log, "child"),
  );
  assert.equal(hub.isCurrentMain(child), true);
  const parent = hub.attach(
    { instance: {}, sessionId: "main", sessionFile: "/sessions/main.jsonl", hasUI: false },
    hooks(log, "main"),
  );
  assert.equal(hub.isCurrentMain(parent), true);
  assert.equal(hub.isCurrentMain(child), false);
  assert.deepEqual(log, ["child:acquire", "child:clear", "main:acquire"]);
});

test("main session requests forever retry on start and clears on shutdown; old hosts are no-ops", async (t) => {
  const directory = temporaryDirectory(t);
  const hub = createMainRoleHub({ env: {} });
  const { pi, emit } = fakePi();
  retry(pi, directory, { hub });
  const main = context({
    cwd: directory,
    sessionId: "main",
    sessionFile: join(directory, "main.jsonl"),
    hasUI: true,
    host: true,
  });
  await emit("session_start", { type: "session_start", reason: "startup" }, main.ctx);
  assert.deepEqual(main.calls, ["forever"]);
  await emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, main.ctx);
  assert.deepEqual(main.calls, ["forever", undefined]);

  const oldHost = fakePi();
  retry(oldHost.pi, directory, { hub });
  const old = context({
    cwd: directory,
    sessionId: "old",
    sessionFile: join(directory, "old.jsonl"),
    hasUI: true,
  });
  await oldHost.emit("session_start", { type: "session_start", reason: "startup" }, old.ctx);
  await oldHost.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, old.ctx);
  assert.deepEqual(old.calls, []);
});

test("foreverRetry false, invalid config, and disabled host retry never set a limit", async (t) => {
  const cases: { name: string; config?: unknown; retryEnabled?: boolean }[] = [
    { name: "config false", config: { foreverRetry: false } },
    { name: "invalid config", config: { foreverRetry: "false" } },
    { name: "disabled retry", retryEnabled: false },
  ];
  for (const item of cases) {
    const directory = temporaryDirectory(t);
    if (item.config !== undefined) {
      writeFileSync(join(directory, "pi-retry.json"), JSON.stringify(item.config));
    }
    writeFileSync(
      join(directory, "settings.json"),
      JSON.stringify({ retry: { enabled: item.retryEnabled ?? true } }),
    );
    const hub = createMainRoleHub({ env: {} });
    const { pi, emit } = fakePi();
    retry(pi, directory, { hub });
    const main = context({
      cwd: directory,
      sessionId: item.name,
      sessionFile: join(directory, `${item.name}.jsonl`),
      hasUI: true,
      host: true,
    });
    await emit("session_start", { type: "session_start", reason: "startup" }, main.ctx);
    await emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, main.ctx);
    assert.deepEqual(main.calls, [], item.name);
  }
});

test("only the main session gets forever; child and private sessions stay untouched", async (t) => {
  const directory = temporaryDirectory(t);
  const hub = createMainRoleHub({ env: {} });
  const { pi, emit } = fakePi();
  retry(pi, directory, { hub });
  const mainPath = join(directory, "sessions", "main.jsonl");
  const main = context({
    cwd: directory,
    sessionId: "main",
    sessionFile: mainPath,
    hasUI: true,
    host: true,
  });
  await emit("session_start", { type: "session_start", reason: "startup" }, main.ctx);
  assert.deepEqual(main.calls, ["forever"]);

  const child = context({
    cwd: directory,
    sessionId: "child",
    sessionFile: join(directory, "sessions", "main", "run-1", "child.jsonl"),
    parentSession: mainPath,
    hasUI: false,
    host: true,
  });
  const privateFork = context({
    cwd: directory,
    sessionId: "private",
    sessionFile: join(directory, "sessions", "forks", "watchdog", "branch.jsonl"),
    parentSession: mainPath,
    hasUI: false,
    host: true,
  });
  for (const item of [child, privateFork]) {
    const other = fakePi();
    retry(other.pi, directory, { hub });
    await other.emit("session_start", { type: "session_start", reason: "startup" }, item.ctx);
    await other.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, item.ctx);
    assert.deepEqual(item.calls, [], item.ctx.sessionManager.getSessionId());
  }
  assert.deepEqual(main.calls, ["forever"]);
});

test("main switch clears the old owner before setting the new one, and old shutdown cannot release it", async (t) => {
  const directory = temporaryDirectory(t);
  const hub = createMainRoleHub({ env: {} });
  const log: string[] = [];
  const first = fakePi();
  retry(first.pi, directory, { hub });
  const headless = context({
    cwd: directory,
    sessionId: "headless",
    sessionFile: join(directory, "headless.jsonl"),
    hasUI: false,
    host: true,
    log,
    label: "A",
  });
  await first.emit("session_start", { type: "session_start", reason: "startup" }, headless.ctx);
  assert.deepEqual(log, ["A:forever"]);

  const second = fakePi();
  retry(second.pi, directory, { hub });
  const ui = context({
    cwd: directory,
    sessionId: "ui",
    sessionFile: join(directory, "ui.jsonl"),
    hasUI: true,
    host: true,
    log,
    label: "B",
  });
  await second.emit("session_start", { type: "session_start", reason: "startup" }, ui.ctx);
  assert.deepEqual(log, ["A:forever", "A:undefined", "B:forever"]);
  assert.deepEqual(headless.calls, ["forever", undefined]);
  assert.deepEqual(ui.calls, ["forever"]);

  await first.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, headless.ctx);
  assert.deepEqual(log, ["A:forever", "A:undefined", "B:forever"]);
  assert.deepEqual(ui.calls, ["forever"]);

  await second.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ui.ctx);
  assert.deepEqual(log, ["A:forever", "A:undefined", "B:forever", "B:undefined"]);
});

test("detaching main never promotes a surviving child, including a private decision without a parent", () => {
  const hub = createMainRoleHub({ env: {} });
  const log: string[] = [];
  const main = hub.attach(
    { instance: {}, sessionId: "main", sessionFile: "/sessions/main.jsonl", hasUI: true },
    hooks(log, "main"),
  );
  const privateNoParent = hub.attach(
    { instance: {}, sessionId: "private", sessionFile: "/sessions/private.jsonl", hasUI: false },
    hooks(log, "private"),
  );
  assert.deepEqual(log, ["main:acquire"]);
  hub.detach(main);
  assert.equal(hub.isCurrentMain(privateNoParent), false);
  assert.deepEqual(log, ["main:acquire", "main:clear"]);
  assert.equal(hub.snapshot.main, null);
});

test("watchdog root PID selects host versus member process and rejects private child processes", () => {
  const hostHub = createMainRoleHub({ env: { PI_CONTINUE_WATCHDOG_ROOT_PID: String(process.pid) } });
  const hostLog: string[] = [];
  hostHub.attach(
    { instance: {}, sessionId: "host", sessionFile: "/sessions/host.jsonl", hasUI: true },
    hooks(hostLog, "host"),
  );
  assert.deepEqual(hostLog, ["host:acquire"]);

  const memberHub = createMainRoleHub({ env: { PI_CONTINUE_WATCHDOG_ROOT_PID: String(process.pid + 1) } });
  const memberLog: string[] = [];
  memberHub.attach(
    { instance: {}, sessionId: "member", sessionFile: "/sessions/member.jsonl", hasUI: true },
    hooks(memberLog, "member"),
  );
  assert.deepEqual(memberLog, []);
  assert.equal(memberHub.snapshot.main, null);
});

test("a surviving eligible session acquires after the old main clears", async (t) => {
  const directory = temporaryDirectory(t);
  const hub = createMainRoleHub({ env: {} });
  const log: string[] = [];
  const first = fakePi();
  retry(first.pi, directory, { hub });
  const main = context({
    cwd: directory,
    sessionId: "main",
    sessionFile: join(directory, "main.jsonl"),
    hasUI: true,
    host: true,
    log,
    label: "main",
  });
  await first.emit("session_start", { type: "session_start", reason: "startup" }, main.ctx);

  const second = fakePi();
  retry(second.pi, directory, { hub });
  const survivor = context({
    cwd: directory,
    sessionId: "survivor",
    sessionFile: join(directory, "survivor.jsonl"),
    hasUI: false,
    host: true,
    log,
    label: "survivor",
  });
  await second.emit("session_start", { type: "session_start", reason: "startup" }, survivor.ctx);
  assert.deepEqual(log, ["main:forever"]);

  await first.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, main.ctx);
  assert.deepEqual(log, ["main:forever", "main:undefined"]);
  assert.deepEqual(survivor.calls, []);

  await second.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, survivor.ctx);
  assert.deepEqual(log, ["main:forever", "main:undefined"]);
});

test("a new main starts a fresh claim after the old main exits while a private child survives", async (t) => {
  const directory = temporaryDirectory(t);
  const hub = createMainRoleHub({ env: {} });
  const log: string[] = [];
  const first = fakePi();
  retry(first.pi, directory, { hub });
  const main = context({
    cwd: directory,
    sessionId: "main",
    sessionFile: join(directory, "main.jsonl"),
    hasUI: true,
    host: true,
    log,
    label: "main",
  });
  await first.emit("session_start", { type: "session_start", reason: "startup" }, main.ctx);

  const privatePi = fakePi();
  retry(privatePi.pi, directory, { hub });
  const privateChild = context({
    cwd: directory,
    sessionId: "private",
    sessionFile: join(directory, "private.jsonl"),
    hasUI: false,
    host: true,
    log,
    label: "private",
  });
  await privatePi.emit("session_start", { type: "session_start", reason: "startup" }, privateChild.ctx);
  assert.deepEqual(log, ["main:forever"]);

  await first.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, main.ctx);
  assert.deepEqual(log, ["main:forever", "main:undefined"]);
  assert.deepEqual(privateChild.calls, []);

  const freshPi = fakePi();
  retry(freshPi.pi, directory, { hub });
  const freshMain = context({
    cwd: directory,
    sessionId: "fresh",
    sessionFile: join(directory, "fresh.jsonl"),
    hasUI: true,
    host: true,
    log,
    label: "fresh",
  });
  await freshPi.emit("session_start", { type: "session_start", reason: "startup" }, freshMain.ctx);
  assert.deepEqual(log, ["main:forever", "main:undefined", "fresh:forever"]);
  assert.deepEqual(freshMain.calls, ["forever"]);
});

test("a cross-process subagent child never gets forever even without a parent header", async (t) => {
  const directory = temporaryDirectory(t);
  const hub: MainRoleHub = createMainRoleHub({ env: { PI_SUBAGENT_CHILD: "1" } });
  const { pi, emit } = fakePi();
  retry(pi, directory, { hub });
  const child = context({
    cwd: directory,
    sessionId: "async-child",
    sessionFile: join(directory, "async-child.jsonl"),
    hasUI: true,
    host: true,
  });
  await emit("session_start", { type: "session_start", reason: "startup" }, child.ctx);
  assert.deepEqual(child.calls, []);
  assert.equal(hub.snapshot.main, null);
});
