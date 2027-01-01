import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate as nextTurn, setTimeout as sleep } from "node:timers/promises";
import { createAssistantMessageEventStream, getModel, isRetryableAssistantError, type AssistantMessage } from "@earendil-works/pi-ai/compat";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionFactory,
  type ExtensionContext,
  type WidgetPlacement,
} from "@earendil-works/pi-coding-agent";
import retry from "../src/retry.js";

const model = { ...getModel("openai", "gpt-4o")!, api: "openai-responses" as const, provider: "pi-retry-test", id: "fixture", baseUrl: "http://127.0.0.1:1" };
const gatewayAuthFailure = 'Error: openai-api-extension API error (502): {"message":"Upstream authentication failed, please contact administrator","type":"upstream_error"}';
const devinCooldownText = `Error: openai-api-extension API error (429): ${JSON.stringify({
  code: "model_cooldown",
  message: "devin upstream error (resource_exhausted): Reached free model rate limit. Your limit will reset in 1 second.",
  type: "upstream_error",
})}`;

function response(failed: boolean, errorText = 'API error (502): {"retry_after":0.1}'): AssistantMessage {
  return {
    role: "assistant", api: model.api, provider: model.provider, model: model.id,
    content: failed ? [] : [{ type: "text", text: "recovered" }],
    stopReason: failed ? "error" : "stop",
    ...(failed ? { errorMessage: errorText } : {}),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    timestamp: Date.now(),
  };
}

type WidgetUpdate = { lines: string[] | undefined; placement: WidgetPlacement | undefined };

function assertCountdownWidgets(widgets: WidgetUpdate[], expectedWaits = 1) {
  let visible = false;
  let waits = 0;
  for (const { lines, placement } of widgets) {
    if (lines === undefined) {
      assert.ok(visible, "a countdown must be shown before it is cleared");
      visible = false;
      waits++;
    } else {
      assert.equal(placement, "aboveEditor");
      assert.equal(lines.length, 1);
      assert.match(lines[0], /^Retry cooldown: waiting \d{2,}:[0-5]\d \(Esc to cancel\)$/);
      assert.doesNotMatch(lines[0], /waiting 00:00\b/);
      visible = true;
    }
  }
  assert.equal(visible, false, "no countdown should remain after the wait");
  assert.equal(waits, expectedWaits);
}

async function setup(t: TestContext, extension: ExtensionFactory, options: {
  maxRetries?: number; retryEnabled?: boolean; http?: boolean; config?: unknown; delayMs?: number; retryAfter?: number;
  ui?: boolean; rawBody?: boolean; emptyBody?: boolean; errorText?: string; failures?: number;
  repeatMessageEnd?: boolean | ((message: AssistantMessage) => AssistantMessage | void);
  terminalDiagnostics?: AssistantMessage["diagnostics"];
  failedResponse?: (attempt: number) => AssistantMessage;
  onWidget?: (lines: string[] | undefined) => void;
} = {}) {
  const directory = mkdtempSync(join("/var/tmp", "pi-retry-lifecycle-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "settings.json"), JSON.stringify({
    retry: { enabled: options.retryEnabled ?? true, maxRetries: options.maxRetries ?? 1, baseDelayMs: options.delayMs ?? 30 },
    compaction: { enabled: false },
  }));
  writeFileSync(join(directory, "pi-retry.json"), JSON.stringify(options.config ?? {}));
  const settingsManager = SettingsManager.create(directory, directory);
  const runtime = await ModelRuntime.create({
    authPath: join(directory, "auth.json"),
    modelsPath: null,
    modelsStorePath: join(directory, "models-cache.json"),
    allowModelNetwork: false,
  });
  const requests: number[] = [];
  let baseUrl = model.baseUrl;
  if (options.http) {
    const server = createServer((_request, response) => {
      requests.push(performance.now());
      response.writeHead(502, { "content-type": "application/json" });
      const body = { detail: "Temporary origin failure", status: 502, retry_after: options.retryAfter ?? 0.1 };
      response.end(options.emptyBody ? undefined : JSON.stringify(options.rawBody ? body : { error: body }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.closeAllConnections(); server.close(); });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    baseUrl = `http://127.0.0.1:${address.port}/v1`;
  }
  runtime.registerProvider(model.provider, {
    api: model.api, baseUrl, apiKey: "test-only-not-a-real-key", models: [{ ...model, baseUrl }],
    ...(options.http ? {} : { streamSimple: () => {
      requests.push(performance.now());
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const failed = requests.length <= (options.failures ?? 1);
        const message = (failed ? options.failedResponse?.(requests.length) : undefined) ?? response(failed, options.errorText);
        stream.push({ type: "start", partial: message });
        if (message.stopReason === "error") {
          const error = options.terminalDiagnostics ? { ...message, diagnostics: options.terminalDiagnostics } : message;
          stream.push({ type: "error", reason: "error", error });
        } else stream.push({ type: "done", reason: "stop", message });
      });
      return stream;
    } }),
  });
  let ui: ExtensionContext["ui"] | undefined;
  const statuses: (string | undefined)[] = [];
  const widgets: WidgetUpdate[] = [];
  const setWidget: ExtensionContext["ui"]["setWidget"] = (key, content, widgetOptions) => {
    if (key !== "pi-retry") return;
    const lines = Array.isArray(content) ? content : undefined;
    widgets.push({ lines, placement: widgetOptions?.placement });
    options.onWidget?.(lines);
  };
  const loader = new DefaultResourceLoader({
    cwd: directory, agentDir: directory, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPrompt: "Local retry lifecycle test.",
    extensionFactories: [(pi) => {
      pi.on("session_start", (_event, ctx) => { ui = ctx.ui; });
      return extension(pi);
    }, (pi) => {
      const observed = new Proxy(pi, {
        get(target, key, receiver) {
          if (key !== "on" || !options.repeatMessageEnd) return Reflect.get(target, key, receiver);
          return (event: string, handler: (...args: unknown[]) => unknown, ...rest: unknown[]) => {
            const wrapped = event !== "message_end" ? handler : async (...args: unknown[]) => {
              const result = await handler(...args);
              const input = args[0] as { message: AssistantMessage };
              if (input.message.role === "assistant" && input.message.stopReason === "error") {
                await sleep(100);
                if (typeof options.repeatMessageEnd === "function") {
                  const message = options.repeatMessageEnd(input.message);
                  if (message) args[0] = { ...input, message };
                }
                await handler(...args);
              }
              return result;
            };
            return Reflect.apply(target.on, target, [event, wrapped, ...rest]);
          };
        },
      });
      retry(observed, directory);
    }],
  });
  await loader.reload();
  const { session } = await createAgentSession({
    cwd: directory, agentDir: directory, model: { ...model, baseUrl }, modelRuntime: runtime,
    settingsManager, sessionManager: SessionManager.inMemory(directory),
    resourceLoader: loader, tools: [], thinkingLevel: "off",
  });
  t.after(() => session.dispose());
  await session.bindExtensions({});
  assert.ok(ui);
  if (options.ui) {
    await session.bindExtensions({ uiContext: {
      ...ui, setWidget, setStatus: (key, value) => { if (key === "pi-retry") statuses.push(value); },
    } });
  } else {
    t.mock.method(ui, "setWidget", setWidget);
  }
  return { session, requests, statuses, widgets };
}

for (const example of [
  { name: "default-on", config: {}, requests: 2 },
  { name: "default-on with cleared lists", config: { defaultRetry: true, clearDefaults: true }, requests: 2 },
  { name: "include-only without a match", config: { defaultRetry: false }, requests: 1 },
  { name: "include-only with a match", config: { defaultRetry: false, include: ["custom gateway failure"] }, requests: 2 },
  { name: "excluded default-on failure", config: { exclude: ["custom gateway failure"] }, requests: 1 },
  { name: "excluded include-only match", config: {
    defaultRetry: false, include: ["custom gateway failure"], exclude: ["custom gateway failure"],
  }, requests: 1 },
]) {
  test(`extension retry policy: ${example.name}`, async (t) => {
    const errorText = "custom gateway failure";
    assert.equal(isRetryableAssistantError(response(true, errorText)), false);
    const { session, requests } = await setup(t, () => {}, { errorText, config: example.config });
    await session.prompt("Exercise extension-only retry selection.");
    assert.equal(requests.length, example.requests);
    const last = session.messages.at(-1);
    assert.equal(last?.role, "assistant");
    if (last?.role === "assistant") {
      assert.equal(last.stopReason, example.requests === 1 ? "error" : "stop");
      if (example.requests === 1) assert.equal(last.errorMessage, errorText);
    }
  });
}

for (const example of [
  { name: "WS", transport: "WS", requests: 2 },
  { name: "SSE", transport: "SSE", requests: 2 },
  { name: "excluded WS", transport: "WS", config: { exclude: ["Automatic replay stopped"] }, requests: 1 },
  { name: "WS with Pi retry off", transport: "WS", retryEnabled: false, requests: 1 },
]) {
  test(`partial output follows retry policy: ${example.name}`, async (t) => {
    const errorText = `Error: Responses ${example.transport} stream interrupted after partial output. Automatic replay stopped.`;
    const { session, requests } = await setup(t, () => {}, {
      config: example.config, retryEnabled: example.retryEnabled,
      failedResponse: () => ({ ...response(true, errorText), content: [{ type: "text", text: "partial" }] }),
      terminalDiagnostics: [{ type: "provider_response_no_regeneration", timestamp: 1 }],
    });
    await session.prompt("Exercise partial output.");
    assert.equal(requests.length, example.requests);
    const last = session.messages.at(-1);
    assert.ok(last?.role === "assistant");
    assert.equal(last.stopReason, example.requests === 2 ? "stop" : "error");
    if (example.requests === 1) assert.equal(last.errorMessage, errorText);
  });
}

test("a duplicate with new diagnostics keeps one native retry countdown", async (t) => {
  const errorText = 'Error: openai-api-extension API error (429): {"retry_after":1}';
  assert.ok(isRetryableAssistantError(response(true, errorText)));
  let duplicates = 0;
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  const { session, requests, widgets } = await setup(t, () => {}, {
    errorText, ui: true,
    repeatMessageEnd(message) {
      duplicates++;
      return { ...message, diagnostics: [{ type: "provider_response_no_regeneration", timestamp: 1 }] };
    },
    onWidget() { elapsed += 1_000; },
  });
  await session.prompt("Retry the marked duplicate once.");
  assert.equal(duplicates, 1);
  assert.equal(requests.length, 2);
  assertCountdownWidgets(widgets);
});

test("native retry removes the failed response before the next extension context boundary", async (t) => {
  let failedAt = 0;
  const boundaries: { at: number; hasFailure: boolean; historyHasFailure: boolean }[] = [];
  const { session, requests } = await setup(t, (pi) => {
    pi.on("message_end", (event) => {
      if (event.message.role === "assistant" && event.message.stopReason === "error") failedAt = performance.now();
    });
    pi.on("context", (event, ctx) => {
      boundaries.push({ at: performance.now(),
        hasFailure: event.messages.some((m) => m.role === "assistant" && m.stopReason === "error"),
        historyHasFailure: ctx.sessionManager.getBranch().some((e) =>
          e.type === "message" && e.message.role === "assistant" && e.message.stopReason === "error"),
      });
    });
  });
  await session.prompt("Exercise the fake provider.");
  assert.equal(requests.length, 2);
  assert.equal(boundaries.length, 2);
  assert.equal(boundaries[1].hasFailure, false);
  assert.equal(boundaries[1].historyHasFailure, true);
  assert.ok(boundaries[1].at - failedAt >= 25, "native backoff must precede the context boundary");
});

test("an extension continuation after exhaustion retains the failure in context", async (t) => {
  const failurePresent: boolean[] = [];
  let queued = false;
  const { session, requests } = await setup(t, (pi) => {
    pi.on("context", (event) => {
      failurePresent.push(event.messages.some((m) => m.role === "assistant" && m.stopReason === "error"));
    });
    pi.on("agent_end", (event) => {
      if (!queued && event.messages.some((m) => m.role === "assistant" && m.stopReason === "error")) {
        queued = true;
        pi.sendMessage({ customType: "gate-continuation", content: "Continue the isolated check.", display: false },
          { triggerTurn: true, deliverAs: "followUp" });
      }
    });
  }, { maxRetries: 0, config: { include: [{ match: "502", waitMs: 1000 }] } });
  await session.prompt("Fail without native retries.");
  assert.equal(requests.length, 2);
  assert.deepEqual(failurePresent, [false, true]);
  assert.ok(requests[1] - requests[0] < 500, "exhaustion must not delay a separate continuation");
});

test("the supplementary countdown refreshes from the monotonic deadline", { timeout: 5000 }, async (t) => {
  const start = 10_000;
  let elapsed = 0;
  t.mock.method(performance, "now", () => start + elapsed);
  let reached!: () => void;
  const retryContext = new Promise<void>((resolve) => { reached = resolve; });
  let calls = 0;
  const { session, requests, widgets, statuses } = await setup(t, (pi) => {
    pi.on("context", () => {
      if (++calls !== 2) return;
      assert.deepEqual(widgets, [], "do not show a countdown during native backoff");
      t.mock.timers.enable({ apis: ["setTimeout"] });
      reached();
    });
  }, { ui: true, errorText: "API error (502): origin unavailable",
    config: { include: [{ match: "502", waitMs: 3_600_000 }] } });
  const prompt = session.prompt("Retry after the long cooldown.");
  try {
    await retryContext;
    await nextTurn();
    const shownTime = () => widgets.at(-1)?.lines?.[0].match(/waiting (\d+:\d+)/)?.[1];
    assert.equal(shownTime(), "60:00");

    elapsed = 3_539_999; // A delayed render must skip directly to the current remainder.
    t.mock.timers.tick(1000);
    assert.equal(shownTime(), "01:01");
    elapsed++;
    t.mock.timers.tick(1);
    assert.equal(shownTime(), "01:00");
    elapsed += 1000;
    t.mock.timers.tick(1000);
    assert.equal(shownTime(), "00:59");
    elapsed = 3_599_500;
    t.mock.timers.tick(1000);
    assert.equal(shownTime(), "00:01");
  } finally {
    await session.abort();
    await prompt;
  }
  assert.equal(requests.length, 1);
  assert.deepEqual(statuses, []);
  assertCountdownWidgets(widgets);
});

for (const [label, options] of [
  ["server hint", { http: true, retryAfter: 1 }],
  ["Devin cooldown", { errorText: devinCooldownText }],
] as const) {
  test(`cancelling an awaited ${label} prevents the retry request`, { timeout: 5000 }, async (t) => {
    let reached!: () => void;
    const waiting = new Promise<void>((resolve) => { reached = resolve; });
    let calls = 0;
    let observedAbort = false;
    const errors: string[] = [];
    const { session, requests, widgets } = await setup(t, (pi) => {
      pi.on("message_end", (event) => {
        if (event.message.role === "assistant" && event.message.errorMessage) errors.push(event.message.errorMessage);
      });
      pi.on("context", async (_event, ctx) => {
        if (++calls !== 2) return;
        reached();
        ctx.signal?.addEventListener("abort", () => { observedAbort = true; }, { once: true });
      });
    }, { ...options, ui: true });
    const prompt = session.prompt("Cancel before the second provider request.");
    await waiting;
    await sleep(20);
    await session.abort();
    await prompt;
    assert.equal(observedAbort, true, `errors seen: ${JSON.stringify(errors)}`);
    assert.equal(requests.length, 1);
    assertCountdownWidgets(widgets);
  });
}

test("Devin cooldown delays the provider request and counts native backoff", { timeout: 5000 }, async (t) => {
  let failedAt = 0;
  const { session, requests, widgets } = await setup(t, (pi) => {
    pi.on("message_end", (event) => {
      if (event.message.role === "assistant" && event.message.stopReason === "error") failedAt = performance.now();
    });
  }, { errorText: devinCooldownText, delayMs: 500, ui: true, config: { defaultRetry: false, clearDefaults: true },
    onWidget() { throw new Error("UI torn down"); },
  });
  await session.prompt("Retry the local provider after its Devin cooldown.");
  assert.equal(requests.length, 2);
  const interval = requests[1] - failedAt;
  assert.ok(interval >= 999, `retry arrived before the Devin deadline: ${interval}ms`);
  assert.ok(interval < 1350, `native and Devin waits were added: ${interval}ms`);
  assertCountdownWidgets(widgets);
});

test("new Devin failures with the same elapsed clock each get a countdown within Pi's retry budget", { timeout: 5000 }, async (t) => {
  const start = Date.parse("2026-11-28T06:17:05Z");
  const since = performance.now();
  t.mock.method(Date, "now", () => start + Math.floor(performance.now() - since));
  const failures: number[] = [];
  const { session, requests, widgets } = await setup(t, (pi) => {
    pi.on("message_end", (event) => {
      if (event.message.role === "assistant" && event.message.stopReason === "error") failures.push(performance.now());
    });
  }, {
    errorText: devinCooldownText.replace("1 second.", "1 second (at 06:16 UTC)."),
    maxRetries: 2, failures: 3, ui: true,
  });
  await session.prompt("Retry the same cooldown only within the native budget.");
  assert.equal(requests.length, 3);
  assert.equal(failures.length, 3);
  for (let i = 1; i < requests.length; i++) {
    assert.ok(requests[i] - failures[i - 1] >= 999, `retry ${i} did not wait for its own countdown`);
  }
  assertCountdownWidgets(widgets, 2);
});

test("a duplicate Devin failure crossing the minute end keeps its original wait", { timeout: 5000 }, async (t) => {
  let wallTime = Date.parse("2026-11-28T06:16:59.500Z");
  t.mock.method(Date, "now", () => wallTime);
  let failedAt = 0;
  const { session, requests } = await setup(t, (pi) => {
    pi.on("message_end", (event) => {
      if (event.message.role === "assistant" && event.message.stopReason === "error") failedAt = performance.now();
    });
  }, {
    errorText: devinCooldownText.replace("1 second.", "0 minutes (at 06:16 UTC)."),
    // Cross the wall-clock boundary while the original monotonic wait is still pending.
    repeatMessageEnd: () => { wallTime = Date.parse("2026-11-28T06:17:00Z"); },
  });
  await session.prompt("Keep the initial deadline despite a duplicate failure.");
  assert.equal(requests.length, 2);
  const interval = requests[1] - failedAt;
  assert.ok(interval >= 499, `duplicate cleared the original wait: ${interval}ms`);
});

test("queued fresh input has an observable message boundary before its own request", async (t) => {
  let userMessages = 0;
  let queued = false;
  const generations: number[] = [];
  const { session, requests } = await setup(t, (pi) => {
    pi.on("message_start", (event) => {
      if (event.message.role === "user") userMessages++;
    });
    pi.on("context", () => { generations.push(userMessages); });
    pi.on("agent_end", (event) => {
      if (!queued && event.messages.some((m) => m.role === "assistant" && m.stopReason === "error")) {
        queued = true;
        pi.sendUserMessage("A fresh user request.", { deliverAs: "followUp" });
      }
    });
  }, { config: { include: [{ match: "502", waitMs: 250 }] } });
  await session.prompt("Fail once, then process the queued request.");
  assert.equal(requests.length, 3);
  assert.deepEqual(generations, [1, 1, 2]);
  assert.ok(requests[2] - requests[1] < 200, "fresh input must not inherit the previous cooldown");
});

for (const example of [
  { name: "user override with an SDK-visible body", rawBody: false, waitMs: 250, retryAfter: 0.6, native: 100, expected: 250 },
  { name: "user override with a top-level body", rawBody: true, waitMs: 250, retryAfter: 0.6, native: 100, expected: 250 },
  { name: "visible server hint without an include match", rawBody: false, retryAfter: 0.25, native: 100, expected: 250 },
  { name: "native server waiting with defaultRetry off", rawBody: false, defaultRetry: false, retryAfter: 0.25, native: 100, expected: 250 },
  { name: "native user waiting with defaultRetry off", rawBody: false, defaultRetry: false, waitMs: 250, retryAfter: 0.6, native: 100, expected: 250 },
  { name: "excluded native error ignores user and server waits", rawBody: false, exclude: ["502"], waitMs: 800, retryAfter: 1, native: 100, expected: 100 },
  { name: "top-level server hint", rawBody: true, retryAfter: 0.6, native: 100, expected: 600 },
  { name: "native fallback with an empty response", emptyBody: true, native: 100, expected: 100 },
  { name: "explicit zero overrides a visible server hint", rawBody: false, waitMs: 0, retryAfter: 0.6, native: 100, expected: 100 },
  { name: "duplicate observation keeps the original deadline", rawBody: false, waitMs: 250, retryAfter: 0.6, native: 100, expected: 250, repeatMessageEnd: true },
  { name: "native backoff longer than the selected interval", rawBody: false, waitMs: 100, retryAfter: 0.6, native: 300, expected: 300 },
]) {
  test(`actual HTTP retry timing: ${example.name}`, async (t) => {
    let failedAt = 0;
    let originalError = "";
    const { session, requests, widgets } = await setup(t, (pi) => {
      pi.on("message_end", (event) => {
        if (!failedAt && event.message.role === "assistant" && event.message.stopReason === "error") {
          failedAt = performance.now();
          originalError = event.message.errorMessage ?? "";
        }
      });
    }, { http: true, ui: true, delayMs: example.native, retryAfter: example.retryAfter, rawBody: example.rawBody, emptyBody: example.emptyBody,
      repeatMessageEnd: example.repeatMessageEnd,
      config: { defaultRetry: example.defaultRetry ?? true, exclude: example.exclude ?? [],
        include: example.waitMs === undefined ? [] : [{ match: "502", waitMs: example.waitMs }] } });
    await session.prompt("Retry this local HTTP failure.");
    assert.equal(requests.length, 2);
    const last = session.messages.at(-1);
    assert.equal(last?.role, "assistant");
    if (last?.role === "assistant") {
      assert.equal(last.stopReason, "error");
      assert.equal(last.errorMessage, originalError, "native failures must stay unchanged");
    }
    const interval = requests[1] - failedAt;
    assert.ok(interval >= example.expected - 1, `retry too early: ${interval}ms`);
    assert.ok(interval < example.expected + 90, `waits were added or precedence changed: ${interval}ms`);
    if (example.emptyBody) assert.match(originalError, /no body/);
    else assert.match(originalError, /retry_after/);
    assertCountdownWidgets(widgets, example.expected > example.native ? 1 : 0);
    t.diagnostic(`Observed ${Math.round(interval)}ms from finalized error; body ${example.emptyBody ? "empty" : "visible"}`);
  });
}

for (const example of [
  { waitMs: 0, body: ' {"retry_after":0.3}', expected: 300 },
  { waitMs: 1000, body: ' {"retry_after":0.3}', expected: 300 },
  { waitMs: 1000, body: "", expected: 30 },
]) {
  test(`classification-only marker does not select waitMs=${example.waitMs}, server hint=${Boolean(example.body)}`, async (t) => {
    let failedAt = 0;
    const { session, requests } = await setup(t, (pi) => {
      pi.on("message_end", (event) => {
        if (event.message.role === "assistant" && event.message.stopReason === "error") failedAt = performance.now();
      });
    }, { errorText: `custom transient failure${example.body}`, config: { include: [
      "custom transient failure", { match: "provider returned error", waitMs: example.waitMs },
    ] } });
    await session.prompt("Exercise marker isolation.");
    assert.equal(requests.length, 2);
    const interval = requests[1] - failedAt;
    assert.ok(interval >= example.expected - 1, `synthetic marker suppressed the server wait: ${interval}ms`);
    assert.ok(interval < example.expected + 150, `synthetic marker imposed an unrelated wait: ${interval}ms`);
  });
}

test("default-eligible server waiting counts native backoff without an include match", async (t) => {
  const errorText = 'custom gateway failure {"retry_after":0.3}';
  assert.equal(isRetryableAssistantError(response(true, errorText)), false);
  let failedAt = 0;
  const { session, requests, widgets } = await setup(t, (pi) => {
    pi.on("message_end", (event) => {
      if (event.message.role === "assistant" && event.message.stopReason === "error") failedAt = performance.now();
    });
  }, { errorText, ui: true, delayMs: 150, config: { clearDefaults: true } });
  await session.prompt("Use the server wait on a default-eligible failure.");
  assert.equal(requests.length, 2);
  const interval = requests[1] - failedAt;
  assert.ok(interval >= 299, `server wait missing: ${interval}ms`);
  assert.ok(interval < 420, `native and server waits were added: ${interval}ms`);
  assertCountdownWidgets(widgets);
  t.diagnostic(`Default-eligible retry waited ${Math.round(interval)}ms; server 300ms, native 150ms`);
});

for (const maxRetries of [0, 2]) {
  test(`default-eligible failures respect maxRetries=${maxRetries} and clear exhausted waiting`, async (t) => {
    const errorText = 'custom gateway failure {"retry_after":0.25}';
    assert.equal(isRetryableAssistantError(response(true, errorText)), false);
    const { session, requests, widgets } = await setup(t, () => {}, {
      errorText, maxRetries, failures: maxRetries + 1, delayMs: 10, ui: true,
    });
    await session.prompt("Fail until the native budget is exhausted.");
    assert.equal(requests.length, maxRetries + 1);
    const last = session.messages.at(-1);
    assert.equal(last?.role, "assistant");
    if (last?.role === "assistant") {
      assert.equal(last.stopReason, "error");
      assert.ok(last.errorMessage?.startsWith(errorText));
    }
    const freshAt = performance.now();
    await session.prompt("This fresh request must not inherit the exhausted cooldown.");
    assert.equal(requests.length, maxRetries + 2);
    assert.ok(requests.at(-1)! - freshAt < 200, "exhausted waiting leaked to a fresh request");
    assertCountdownWidgets(widgets, maxRetries);
  });
}

async function retryIntervals(t: TestContext, options: Parameters<typeof setup>[2], extension?: ExtensionFactory) {
  let elapsed = 0;
  let contexts = 0;
  const failures: number[] = [];
  const countdowns: string[] = [];
  t.mock.method(performance, "now", () => elapsed);
  const { session, requests } = await setup(t, (pi) => {
    pi.on("message_end", ({ message }) => {
      if (message.role === "assistant" && message.stopReason === "error") failures.push(elapsed);
    });
    pi.on("context", () => {
      if (contexts++ > 0) elapsed += 1_000; // Simulate native time already elapsed at the retry boundary.
    });
    return extension?.(pi);
  }, { ui: true, delayMs: 1, errorText: gatewayAuthFailure, ...options,
    repeatMessageEnd: options?.repeatMessageEnd ? () => { elapsed += 1_000; } : undefined,
    onWidget(lines) {
      if (!lines) return;
      const match = /waiting (\d+):([0-5]\d)/.exec(lines[0]);
      assert.ok(match);
      countdowns.push(match[0]);
      // Finish the remaining time without real 30/60/120-second sleeps.
      elapsed += (Number(match[1]) * 60 + Number(match[2])) * 1_000;
    },
  });
  await session.prompt("Exercise the repeated failure policy.");
  assert.equal(requests.length, (options?.failures ?? 1) + 1);
  return { intervals: failures.map((time, i) => requests[i + 1] - time), countdowns };
}

test("distinct identical gateway failures use native timing and then climb 30/60/120/180/240/300/300 seconds", { timeout: 10000 }, async (t) => {
  const { intervals, countdowns } = await retryIntervals(t, { failures: 8, maxRetries: 8,
    // A short native retry can finish in the same wall-clock millisecond.
    failedResponse: () => ({ ...response(true, gatewayAuthFailure), timestamp: 1 }),
  });
  assert.deepEqual(intervals, [1_000, 30_000, 60_000, 120_000, 180_000, 240_000, 300_000, 300_000]);
  assert.deepEqual(countdowns, ["waiting 00:29", "waiting 00:59", "waiting 01:59", "waiting 02:59", "waiting 03:59", "waiting 04:59", "waiting 04:59"]);
});

test("non-adjacent repetitions count toward the signature fallback", { timeout: 5000 }, async (t) => {
  const alternating = "OpenAI API error (520): 520 status code (no body)";
  const { intervals } = await retryIntervals(t, { failures: 5, maxRetries: 5,
    failedResponse(attempt) {
      return response(true, attempt % 2 === 1 ? gatewayAuthFailure : alternating);
    },
  });
  assert.deepEqual(intervals, [1_000, 1_000, 30_000, 30_000, 60_000]);
});

test("never-repeating errors escalate by streak position alone", { timeout: 5000 }, async (t) => {
  const { intervals } = await retryIntervals(t, { failures: 7, maxRetries: 7,
    failedResponse(attempt) { return response(true, `transient gateway failure ${attempt}`); },
  });
  assert.deepEqual(intervals, [1_000, 1_000, 30_000, 30_000, 60_000, 60_000, 120_000]);
});

test("duplicate finalized failures do not advance or extend the fallback", { timeout: 5000 }, async (t) => {
  const { intervals } = await retryIntervals(t, {
    failures: 2, maxRetries: 2, repeatMessageEnd: true,
  });
  assert.deepEqual(intervals, [2_000, 30_000]);
});

for (const changed of ["text", "provider", "model"] as const) {
  test(`a change in error ${changed} resets the signature but is floored by streak position`, { timeout: 5000 }, async (t) => {
    const { intervals } = await retryIntervals(t, { failures: 4, maxRetries: 4, failedResponse(attempt) {
      const message = response(true, gatewayAuthFailure);
      if (attempt >= 3) {
        if (changed === "text") message.errorMessage += " ";
        if (changed === "provider") message.provider += "-changed";
        if (changed === "model") message.model += "-changed";
      }
      return message;
    } });
    // The changed signature is novel (occurrence count one), but positions three and four
    // floor the level at ceil(position / 2) = 2, so the third interval is 30 seconds, not free.
    assert.deepEqual(intervals, [1_000, 30_000, 30_000, 30_000]);
  });
}

for (const example of [
  { name: "timed user rule above the fallback cap", config: { include: [{ match: "502", waitMs: 180_000 }] }, waitMs: 180_000 },
  { name: "explicit user zero", config: { include: [{ match: "502", waitMs: 0 }] }, waitMs: 1_000 },
  { name: "positive server hint", errorText: 'API error (502): {"retry_after":2}', waitMs: 2_000 },
  { name: "explicit server zero", errorText: 'API error (502): {"retry_after":0}', waitMs: 1_000 },
  { name: "Devin hint", errorText: devinCooldownText.replace("1 second", "5 seconds"), waitMs: 5_000 },
  { name: "invalid server hint", errorText: 'API error (502): {"retry_after":"2"}', waitMs: 30_000 },
]) {
  test(`repeated failures preserve wait selection: ${example.name}`, { timeout: 5000 }, async (t) => {
    const { intervals } = await retryIntervals(t, { failures: 2, maxRetries: 2,
      config: example.config, ...(example.errorText && { errorText: example.errorText }),
    });
    assert.equal(intervals[1], example.waitMs);
  });
}

test("changing models at the retry boundary discards the streak and pending fallback", { timeout: 5000 }, async (t) => {
  let contexts = 0;
  let switched = false;
  const { intervals } = await retryIntervals(t, { failures: 3, maxRetries: 3 }, (pi) => {
    pi.on("context", async () => {
      if (++contexts === 3) switched = await pi.setModel({ ...model, id: "replacement" });
    });
  });
  assert.ok(switched);
  // The fixture reports the same provider/model in each response, so the model event itself must reset the streak.
  assert.deepEqual(intervals, [1_000, 1_000, 1_000]);
});

test("a changed session identity cannot inherit a streak or pending fallback", { timeout: 5000 }, async (t) => {
  let contexts = 0;
  const { intervals } = await retryIntervals(t, { failures: 3, maxRetries: 3 }, (pi) => {
    pi.on("context", (_event, ctx) => {
      if (++contexts === 3) t.mock.method(ctx.sessionManager, "getSessionId", () => "replacement-session");
    });
  });
  assert.deepEqual(intervals, [1_000, 1_000, 1_000]);
});

for (const example of [
  { name: "extension-excluded", config: { exclude: ["502"] }, errorText: gatewayAuthFailure },
  { name: "protected", errorText: "API error (502): quota temporarily unavailable" },
]) {
  test(`repeated ${example.name} native errors do not gain a fallback`, async (t) => {
    const { intervals } = await retryIntervals(t, { ...example, failures: 2, maxRetries: 2 });
    assert.deepEqual(intervals, [1_000, 1_000]);
  });
}

test("disabled native retry does not gain an attempt or cooldown", async (t) => {
  const { session, requests, widgets } = await setup(t, () => {}, {
    retryEnabled: false, ui: true, errorText: gatewayAuthFailure, failures: 2, maxRetries: 2,
  });
  await session.prompt("No retry is authorized by the host.");
  assert.equal(requests.length, 1);
  assert.deepEqual(widgets, []);
});

for (const outcome of ["success", "exhaustion", "cancellation"] as const) {
  test(`repeated fallback is forgotten after ${outcome}`, { timeout: 5000 }, async (t) => {
    let now = 0;
    t.mock.method(performance, "now", () => now);
    let reached!: () => void;
    const shown = new Promise<void>((resolve) => { reached = resolve; });
    const endAt = outcome === "cancellation" ? 2 : 3;
    const { session, requests, widgets } = await setup(t, () => {}, {
      delayMs: 1, ui: true, maxRetries: 2, failures: endAt + 1,
      failedResponse(attempt) { return response(outcome !== "success" || attempt !== 3, gatewayAuthFailure); },
      onWidget(lines) {
        if (!lines) return;
        reached();
        if (outcome !== "cancellation" || requests.length !== 2) now += 120_000;
      },
    });
    const prompt = session.prompt("Run the first retry sequence.");
    if (outcome === "cancellation") {
      await shown;
      await session.abort();
    }
    await prompt;
    assert.equal(requests.length, endAt);
    assertCountdownWidgets(widgets);
    if (outcome === "success") await session.prompt("Start a fresh request.");
    else {
      await session.sendCustomMessage({ customType: "test:continuation", content: "Continue.", display: false }, { triggerTurn: true });
    }
    assert.equal(requests.length, endAt + 2);
    assertCountdownWidgets(widgets, 1);
  });
}

test("each failed retry establishes a fresh minimum interval", async (t) => {
  const failures: number[] = [];
  const { session, requests } = await setup(t, (pi) => {
    pi.on("message_end", (event) => {
      if (event.message.role === "assistant" && event.message.stopReason === "error") failures.push(performance.now());
    });
  }, { http: true, maxRetries: 2, delayMs: 20, retryAfter: 0.1 });
  await session.prompt("Exercise two retries.");
  assert.equal(requests.length, 3);
  for (let i = 1; i < requests.length; i++) {
    assert.ok(requests[i] - failures[i - 1] >= 99, "each new failure must receive its own interval");
    assert.ok(requests[i] - failures[i - 1] < 190, "native backoff must count toward each interval");
  }
});

for (const { action, fallback } of [
  { action: "abort then reload", fallback: false },
  { action: "dispose", fallback: false },
  { action: "abort then reload", fallback: true },
] as const) {
  test(`${action} releases an active ${fallback ? "fallback" : "configured"} cooldown without sending the canceled request`, { timeout: 5000 }, async (t) => {
    let shown!: () => void;
    const visible = new Promise<void>((resolve) => { shown = resolve; });
    const { session, requests, widgets } = await setup(t, () => {}, {
      ui: true,
      ...(fallback ? { errorText: gatewayAuthFailure, maxRetries: 2, failures: 2, delayMs: 1 } :
        { config: { include: [{ match: "502", waitMs: 1500 }] } }),
      onWidget: (lines) => { if (lines) shown(); },
    });
    const prompt = session.prompt("Replace this waiting runtime.");
    await visible;
    if (action === "abort then reload") {
      await assert.rejects(session.reload(), /Wait for the current response/);
      await session.abort();
      await session.reload();
    } else session.dispose();
    await Promise.allSettled([prompt]);
    assert.equal(requests.length, fallback ? 2 : 1);
    assertCountdownWidgets(widgets);
    const updates = widgets.length;
    await sleep(550); // Let any refresh queued at the next second boundary run.
    assert.equal(widgets.length, updates);
  });
}

test("a long configured cooldown is cancellable without overflowing a platform timer", { timeout: 5000 }, async (t) => {
  let reached!: () => void;
  const waiting = new Promise<void>((resolve) => { reached = resolve; });
  let calls = 0;
  const warnings: string[] = [];
  const onWarning = (warning: Error) => { if (warning.name === "TimeoutOverflowWarning") warnings.push(warning.message); };
  process.on("warning", onWarning);
  t.after(() => { process.off("warning", onWarning); });
  const { session, requests, widgets } = await setup(t, (pi) => {
    pi.on("context", () => { if (++calls === 2) reached(); });
  }, { config: { include: [{ match: "502", waitMs: Number.MAX_SAFE_INTEGER }] } });
  const prompt = session.prompt("Cancel this long cooldown.");
  await waiting;
  await sleep(20);
  await session.abort();
  await prompt;
  assert.equal(requests.length, 1);
  assert.deepEqual(widgets, [], "headless waits must not render a widget");
  assert.deepEqual(warnings, []);
});

test("a cancelled cooldown is forgotten by the next non-message run", { timeout: 5000 }, async (t) => {
  let reached!: () => void;
  const waiting = new Promise<void>((resolve) => { reached = resolve; });
  let calls = 0;
  const { session, requests, widgets } = await setup(t, (pi) => {
    pi.on("context", () => { if (++calls === 2) reached(); });
  }, { ui: true, failures: 2, config: { include: [{ match: "502", waitMs: 1000 }] } });
  const prompt = session.prompt("Cancel, then continue through a custom-message turn.");
  await waiting;
  await sleep(20);
  await session.abort();
  await prompt;
  assert.equal(requests.length, 1);
  assertCountdownWidgets(widgets);
  const freshAt = performance.now();
  // Watchdog-style continuation: custom message, no pi-retry clear() on this path.
  await session.sendCustomMessage(
    { customType: "test:continuation", content: "Continue.", display: false },
    { triggerTurn: true },
  );
  // The steering hook may deliver the custom message after this settles; a
  // third provider call would be the cancelled retry finally escaping.
  assert.ok(requests.length <= 3);
  const interval = requests[1] - freshAt;
  assert.ok(interval < 500, `cancelled cooldown leaked into the next run: ${interval}ms`);
  assert.equal(widgets.at(-1)?.lines, undefined);
});
