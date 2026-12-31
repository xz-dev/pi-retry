import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  isContextOverflow,
  isRetryableAssistantError,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import {
  RETRY_MARKER,
  classifyError,
  classifyErrorForContext,
  loadConfig,
  normalizeContextOverflow,
  selectWaitMs,
  type RetryConfig,
} from "../src/retry.js";

function errorMessage(errorMessage: string): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: "openai-responses",
    provider: "openai",
    model: "gpt-test",
    usage: {
      input: 1,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 1,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "error",
    errorMessage,
    timestamp: Date.now(),
  };
}

function temporaryAgentDir(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "pi-retry-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const includeOnly: RetryConfig = { defaultRetry: false, foreverRetry: true, exclude: [], include: [], compact: [] };

const devinCooldown = {
  code: "model_cooldown",
  message: "All credentials for model devin/swe-2-1 are cooling down (last error: " +
    "devin upstream error (resource_exhausted): Reached free model rate limit. " +
    "Upgrade to Max for higher limits, or switch to a different model. " +
    "Your limit will reset in 17 minutes (at 04:16 UTC).)",
  type: "upstream_error",
};

function gatewayError(body: unknown, status = 429): AssistantMessage {
  return errorMessage(`Error: openai-api-extension API error (${status}): ${JSON.stringify(body)}`);
}

const expectedDefaults = {
  defaultRetry: true,
  foreverRetry: true,
  exclude: [],
  include: [
    "OpenAI API error (520): 520 status code (no body)",
    "OpenAI API error (522): 522 status code (no body)",
    "OpenAI API error (530): 530 status code (no body)",
    "unknown certificate verification error",
    "upstream_error: Upstream request failed",
    "Upstream stream failed before completion.",
    "stream disconnected before completion",
    "Service temporarily unavailable due to resource pressure. Retry shortly.",
    "Upstream service temporarily unavailable",
    "are cooling down (reset after 5s)",
    "Responses WebSocket closed (1006): Connection ended",
    "Connection error.",
    "unexpected EOF.",
  ],
  compact: ["Reduce the prompt or route to a model with a larger input limit"],
};

test("uses built-in recovery rules without creating a configuration file", (t) => {
  const agentDir = temporaryAgentDir(t);
  const config = loadConfig(agentDir);
  assert.deepEqual(config, expectedDefaults);
  assert.equal(existsSync(join(agentDir, "pi-retry.json")), false);
  const disconnected = errorMessage("Error: stream disconnected before completion");
  assert.ok(isRetryableAssistantError(disconnected));
  assert.equal(classifyError(disconnected, config, true), undefined);
  assert.ok(classifyError(errorMessage("Error: unexpected EOF."), config, true));
  const overflow = normalizeContextOverflow(errorMessage(config.compact[0]), config.compact);
  assert.ok(overflow);
  assert.equal(isContextOverflow(overflow), true);
});

test("partial configuration appends rules unless both default lists are cleared", (t) => {
  const agentDir = temporaryAgentDir(t);
  const configPath = join(agentDir, "pi-retry.json");
  const cases: { input: unknown; expected: RetryConfig }[] = [
    { input: {}, expected: expectedDefaults },
    { input: { include: [], compact: [], exclude: [] }, expected: expectedDefaults },
    { input: { defaultRetry: true }, expected: expectedDefaults },
    { input: { defaultRetry: false }, expected: { ...expectedDefaults, defaultRetry: false } },
    { input: { foreverRetry: false }, expected: { ...expectedDefaults, foreverRetry: false } },
    { input: { clearDefaults: false }, expected: expectedDefaults },
    { input: { unused: true }, expected: expectedDefaults },
    {
      input: { compact: ["custom overflow"] },
      expected: { ...expectedDefaults, compact: [...expectedDefaults.compact, "custom overflow"] },
    },
    { input: { clearDefaults: true }, expected: { ...includeOnly, defaultRetry: true } },
    { input: { clearDefaults: true, defaultRetry: false }, expected: includeOnly },
    {
      input: { clearDefaults: true, exclude: ["  ", " TERMINAL.FAILURE ", "*"] },
      expected: { ...includeOnly, defaultRetry: true, exclude: ["TERMINAL.FAILURE", "*"] },
    },
    {
      input: { clearDefaults: true, include: ["custom transient error"] },
      expected: { ...includeOnly, defaultRetry: true, include: ["custom transient error"] },
    },
    {
      input: { clearDefaults: true, compact: ["custom overflow"] },
      expected: { ...includeOnly, defaultRetry: true, compact: ["custom overflow"] },
    },
    {
      input: { defaultRetry: false, clearDefaults: true, include: ["  ", " TRANSIENT.FAILURE "], compact: ["  ", " overflow "] },
      expected: { ...includeOnly, include: ["TRANSIENT.FAILURE"], compact: ["overflow"] },
    },
  ];

  for (const { input, expected } of cases) {
    const json = JSON.stringify(input);
    writeFileSync(configPath, json);
    const config = loadConfig(agentDir);
    assert.deepEqual(config, expected, json);
    assert.equal(readFileSync(configPath, "utf8"), json);
    assert.equal(
      Boolean(classifyError(errorMessage(expectedDefaults.include[1]), config, true)),
      expected.defaultRetry || expected.include.includes(expectedDefaults.include[1]),
      json,
    );
    assert.equal(
      Boolean(normalizeContextOverflow(errorMessage(expectedDefaults.compact[0]), config.compact)),
      expected.compact.includes(expectedDefaults.compact[0]),
      json,
    );
  }
  const normalized = loadConfig(agentDir);
  assert.ok(classifyError(errorMessage("transient.failure"), normalized, true));
  assert.equal(classifyError(errorMessage("transientXfailure"), normalized, true), undefined);
});

test("loaded rule lists do not mutate defaults or later loads", (t) => {
  const agentDir = temporaryAgentDir(t);
  for (const configured of [false, true]) {
    if (configured) writeFileSync(join(agentDir, "pi-retry.json"), "{}");
    const config = loadConfig(agentDir);
    config.include.length = 0;
    config.exclude.push("unexpected exclusion");
    config.compact.push("unexpected overflow");
    assert.deepEqual(loadConfig(agentDir), expectedDefaults);
  }
});

test("configured include strings append to defaults and match case-insensitively", (t) => {
  const agentDir = temporaryAgentDir(t);
  writeFileSync(
    join(agentDir, "pi-retry.json"),
    JSON.stringify({ defaultRetry: false, include: ["CUSTOM TRANSIENT FAILURE"], compact: [] }),
  );

  const config = loadConfig(agentDir);
  const custom = classifyError(errorMessage("custom transient failure"), config, true);
  const defaultError = classifyError(
    errorMessage("Error: OpenAI API error (522): 522 status code (no body)"),
    config,
    true,
  );

  assert.match(custom?.errorMessage ?? "", /provider returned error/i);
  assert.ok(defaultError);
  assert.deepEqual(config.compact, expectedDefaults.compact);
});

test("duplicate configured matches still classify an error exactly once", (t) => {
  const agentDir = temporaryAgentDir(t);
  writeFileSync(join(agentDir, "pi-retry.json"), JSON.stringify({ defaultRetry: false, include: [expectedDefaults.include[1]] }));
  const message = errorMessage(
    "Error: OpenAI API error (522): 522 status code (no body)",
  );
  const config = loadConfig(agentDir);
  const first = classifyError(message, config, true);

  assert.ok(first?.errorMessage);
  assert.equal(first.errorMessage.split(RETRY_MARKER).length - 1, 1);
  assert.equal(isRetryableAssistantError(first), true);
  assert.equal(classifyError(first, config, true), undefined);
});

test("does not change matching errors when file-backed Pi retry is disabled", (t) => {
  const agentDir = temporaryAgentDir(t);
  mkdirSync(join(agentDir, "project"));
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ retry: { enabled: false } }),
  );

  const result = classifyErrorForContext(
    errorMessage("Error: OpenAI API error (522): 522 status code (no body)"),
    loadConfig("/path/that/does/not/exist"),
    { cwd: join(agentDir, "project"), isProjectTrusted: () => false },
    agentDir,
  );

  assert.equal(result, undefined);
});

test("normalizes configured compact strings for native compaction recovery", (t) => {
  const agentDir = temporaryAgentDir(t);
  writeFileSync(
    join(agentDir, "pi-retry.json"),
    JSON.stringify({
      include: ["error"],
      compact: ["REDUCE THE PROMPT OR ROUTE TO A MODEL WITH A LARGER INPUT LIMIT"],
    }),
  );
  const config = loadConfig(agentDir);
  const original = errorMessage(
    "Error: Input exceeds maximum input tokens for codex/gpt-5.6-sol: estimated 379871 input tokens, max input 353400. Reduce the prompt or route to a model with a larger input limit.",
  );
  const normalized = normalizeContextOverflow(original, config.compact);

  assert.ok(normalized?.errorMessage?.startsWith("context_length_exceeded:"));
  assert.match(normalized?.errorMessage ?? "", /Reduce the prompt or route to a model with a larger input limit/);
  assert.equal(isContextOverflow(original), false);
  assert.equal(isContextOverflow(normalized!), true);
  assert.equal(isRetryableAssistantError(normalized!), false);
  assert.equal(classifyError(original, config, true), undefined);
  assert.equal(classifyError(original, config, false), undefined);
  for (const defaultRetry of [false, true]) {
    const excluded = { ...config, defaultRetry, exclude: [...config.compact] };
    assert.ok(normalizeContextOverflow(original, excluded.compact));
    assert.equal(classifyError(original, excluded, true), undefined);
    assert.equal(selectWaitMs(original, excluded, true), undefined);
  }
  assert.equal(normalizeContextOverflow(normalized!, config.compact), undefined);
  assert.equal(normalizeContextOverflow(original, []), undefined);
  assert.equal(normalizeContextOverflow(errorMessage("HTTP 400 invalid request"), config.compact), undefined);
  assert.equal(
    normalizeContextOverflow(errorMessage("Provider quota exceeded"), ["quota exceeded"]),
    undefined,
  );
});

test("no-regeneration diagnostics protect against hints, waits and compact rules", () => {
  const match = "Responses WS stream interrupted after partial output. Automatic replay stopped.";
  const config = { ...includeOnly, include: [{ match, waitMs: 100 }] };
  const other = { type: "provider_network_recovery_exhausted", timestamp: 1 };
  const protectedEntry = { type: "provider_response_no_regeneration", timestamp: 2 };
  const message = errorMessage(match);
  assert.equal(isRetryableAssistantError(message), false);
  for (const diagnostics of [undefined, [other]]) {
    const control = { ...message, diagnostics };
    assert.ok(classifyError(control, expectedDefaults, true));
    assert.ok(classifyError(control, config, true));
    assert.equal(selectWaitMs(control, config, true), 100);
    assert.ok(normalizeContextOverflow(control, [match]));
  }
  message.diagnostics = [other, protectedEntry, { type: "later", timestamp: 3 }];
  assert.equal(classifyError(message, expectedDefaults, true), undefined);
  assert.equal(classifyError(message, config, true), undefined);
  assert.equal(selectWaitMs(message, config, true), undefined);
  assert.equal(normalizeContextOverflow(message, [match]), undefined);
});

test("no-regeneration diagnostics suppress server waits without vetoing native retry", () => {
  const message = gatewayError({ retry_after: 1 });
  assert.equal(selectWaitMs(message, expectedDefaults, true), 1000);
  message.diagnostics = [{ type: "provider_response_no_regeneration", timestamp: 1 }];
  assert.ok(isRetryableAssistantError(message));
  assert.equal(classifyError(message, expectedDefaults, true), undefined);
  assert.equal(selectWaitMs(message, expectedDefaults, true), undefined);
});

test("does not override quota, billing, usage-limit, or context-overflow errors", () => {
  const protectedErrors = [
    "OpenAI error: insufficient_quota",
    "Provider error: quota exceeded",
    "Provider error: out of budget",
    "Provider billing error",
    "GoUsageLimitError",
    "FreeUsageLimitError",
    "Monthly usage limit reached",
    "Provider usage-limit error",
    "Provider budget exceeded",
    "Provider error: available balance required",
    "HTTP 402 Payment Required",
    "Account credits exhausted",
    "Credit balance depleted",
    "Account balance exhausted",
    "Spending cap reached",
    "Hard limit reached",
    "Payment method required",
    "Payment declined error",
    "Payment-required error",
    "Spending limit reached error",
    "Hard-limit reached error",
    "Account credits have been exhausted",
    "Error: input exceeds the context window",
    "Error: too many tokens",
  ];

  for (const defaultRetry of [false, true]) {
    const broad = { ...includeOnly, defaultRetry, include: ["error", "credits"] };
    for (const value of protectedErrors) {
      assert.equal(classifyError(errorMessage(value), broad, true), undefined, value);
      assert.equal(selectWaitMs(errorMessage(value), { ...broad, include: [{ match: value, waitMs: 10 }] }, true), undefined, value);
      assert.equal(normalizeContextOverflow(errorMessage(value), [value]), undefined, value);
    }
  }
});

test("leaves non-errors, unrelated errors, and native retryable errors unchanged", () => {
  const matchingSuccess = { ...errorMessage("custom error"), stopReason: "stop" as const };
  const matchingAbort = { ...errorMessage("custom error"), stopReason: "aborted" as const };

  const config = { ...includeOnly, defaultRetry: true, include: ["custom"] };
  assert.equal(classifyError(errorMessage(""), config, true), undefined);
  assert.equal(classifyError(matchingSuccess, config, true), undefined);
  assert.equal(classifyError(matchingAbort, config, true), undefined);
  assert.equal(
    classifyError(errorMessage("HTTP 400 invalid request"), { ...includeOnly, include: ["520"] }, true),
    undefined,
  );
  assert.equal(
    classifyError(
      errorMessage("OpenAI API error (503): service unavailable"),
      { ...includeOnly, include: ["503"] },
      true,
    ),
    undefined,
  );
});

test("invalid configuration fails closed", (t) => {
  const agentDir = temporaryAgentDir(t);
  const configPath = join(agentDir, "pi-retry.json");

  writeFileSync(configPath, "not json");
  assert.deepEqual(loadConfig(agentDir), { ...includeOnly, foreverRetry: false, disabled: true });

  for (const value of [
    null, [], false, 520, "invalid",
    { include: [520] }, { include: null }, { include: "error" },
    { compact: [520] }, { include: ["valid"], compact: null },
    { clearDefaults: "false" }, { clearDefaults: null }, { clearDefaults: 0 },
    ...[null, 0, "false", [], {}].map((defaultRetry) => ({ defaultRetry })),
    ...[null, 0, "false", [], {}].map((foreverRetry) => ({ foreverRetry })),
    ...[null, "failure", [520], [{ match: "failure", waitMs: 0 }]].map((exclude) => ({
      exclude, include: [{ match: "failure", waitMs: 10 }], compact: ["custom overflow"],
    })),
    ...[
      { match: "error" }, { match: 502, waitMs: 1 },
      ...[-1, 0.5, "60", null, Number.MAX_SAFE_INTEGER + 1].map((waitMs) => ({ match: "error", waitMs })),
    ].map((rule) => ({ include: ["valid", rule] })),
  ]) {
    const json = JSON.stringify(value);
    writeFileSync(configPath, json);
    const config = loadConfig(agentDir);
    assert.deepEqual(config, { ...includeOnly, foreverRetry: false, disabled: true }, json);
    assert.equal(classifyError(errorMessage("custom failure"), config, true), undefined, json);
    assert.equal(normalizeContextOverflow(errorMessage("custom overflow"), config.compact), undefined, json);
    assert.equal(selectWaitMs(errorMessage('API error (502): {"retry_after":60}'), config, true), undefined, json);
  }
});

test("configuration read failures disable both rule sets", (t) => {
  const agentDir = temporaryAgentDir(t);
  mkdirSync(join(agentDir, "pi-retry.json"));
  assert.deepEqual(loadConfig(agentDir), { ...includeOnly, foreverRetry: false, disabled: true });
});

test("timed include rules preserve explicit zero and literal matching", (t) => {
  const agentDir = temporaryAgentDir(t);
  writeFileSync(join(agentDir, "pi-retry.json"), JSON.stringify({
    defaultRetry: false,
    clearDefaults: true,
    include: [" old error ", { match: " TRANSIENT.FAILURE ", waitMs: 0 }, { match: "  ", waitMs: 1000 }],
  }));
  const config = loadConfig(agentDir);
  assert.deepEqual(config.include, ["old error", { match: "TRANSIENT.FAILURE", waitMs: 0 }]);
  assert.ok(classifyError(errorMessage("transient.failure"), config, true));
  assert.equal(classifyError(errorMessage("transientXfailure"), config, true), undefined);
});

test("explicit user waits override server hints in both directions, including zero", () => {
  const message = errorMessage('API error (502): {"retry_after":60}');
  for (const [include, expected] of [
    [[], 60000],
    [["502"], 60000],
    [[{ match: "502", waitMs: 10000 }], 10000],
    [[{ match: "502", waitMs: 120000 }], 120000],
    [[{ match: "502", waitMs: 0 }], 0],
    [[{ match: "502", waitMs: 10000 }, { match: "API ERROR", waitMs: 20000 }], 20000],
    [[{ match: "503", waitMs: 0 }], 60000],
  ] satisfies [RetryConfig["include"], number][]) {
    assert.equal(selectWaitMs(message, { ...includeOnly, include }, true), expected);
    assert.equal(classifyError(message, { ...includeOnly, include }, true), undefined);
  }
});

test("server hints require valid JSON numbers and do not establish retry eligibility", () => {
  const config = includeOnly;
  for (const [seconds, expected] of [[0, 0], [0.2501, 251], [60, 60000], ["60", undefined],
    [null, undefined], [-1, undefined], [true, undefined], [1e300, undefined]] as const) {
    const message = errorMessage(`API error (502): ${JSON.stringify({ retry_after: seconds })}`);
    assert.equal(selectWaitMs(message, config, true), expected);
  }
  for (const text of [
    'API error (502): retry_after: 60', 'API error (502): {"retry_after":60',
    'API error (502): {"error":{"retry_after":60}}',
    'API error (502): [{"retry_after":60}]', 'custom failure {"retry_after":60}',
  ]) assert.equal(selectWaitMs(errorMessage(text), config, true), undefined, text);

  const custom = errorMessage('custom failure {"retry_after":0.1}');
  const included = { ...includeOnly, include: ["custom failure"] };
  const marked = classifyError(custom, included, true)!;
  assert.equal(selectWaitMs(marked, included, true), 100);
});

test("Devin cooldown uses the end of the reported UTC minute rather than the rounded duration", (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-11-28T03:59:40Z"));
  assert.equal(selectWaitMs(gatewayError(devinCooldown), includeOnly, true), 1_040_000);
});

test("Devin cooldown prefers the upstream text over both the message and the gateway timer", (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-10-30T11:04:00Z"));
  const body = { error: {
    code: "model_cooldown",
    provider: "devin",
    reset_seconds: 196,
    reset_time: "3m16s",
    last_upstream_error: "devin upstream error (resource_exhausted): Reached free model rate limit. " +
      "Your limit will reset in 57 minutes (at 12:01 UTC).",
    message: "Reached free model rate limit. Your limit will reset in 5 minutes.",
  } };
  assert.equal(selectWaitMs(gatewayError(body), includeOnly, true), 3_480_000);
  body.error.last_upstream_error = "Reached free model rate limit. Your limit will reset in a while.";
  assert.equal(selectWaitMs(gatewayError(body), includeOnly, true), 300_000);
});

for (const [hint, observedAt, expected] of [
  ["1 minute (at 06:16 UTC)", "2026-11-28T06:15:50Z", 70_000],
  ["1 minute (at 06:16 UTC)", "2026-11-28T06:16:30Z", 30_000],
  ["1 minute (at 06:16 UTC)", "2026-11-28T06:17:05Z", 60_000],
  ["16 seconds (at 08:01 UTC)", "2026-11-28T08:00:50Z", 16_000],
  ["16 seconds (at 08:01 UTC)", "2026-11-28T08:01:50Z", 16_000],
  ["16 seconds (at 08:01 UTC)", "2026-11-28T08:02:00Z", 16_000],
  ["24 seconds (at 13:31 UTC)", "2026-11-28T13:31:05Z", 24_000],
  ["90 seconds (at 13:31 UTC)", "2026-11-28T13:30:50Z", 70_000],
  ["18 minutes (at 00:01 UTC)", "2026-11-22T23:43:00Z", 1_140_000],
  ["18 minutes (at Nov 23 00:01 UTC)", "2026-11-22T23:43:00Z", 1_140_000],
  ["3 minutes (at Jan 1 00:01 UTC)", "2026-12-31T23:58:00Z", 240_000],
  ["17 minutes (at 04:16 UTC)", "2026-11-28T04:17:00Z", 1_020_000],
  ["1 hour 48 minutes", "2026-11-28T10:00:00Z", 6_480_000],
  ["1 hour 48 minutes (at 24:01 UTC)", "2026-11-28T10:00:00Z", 6_480_000],
  ["1 minute 1 second (at Feb 30 12:30 UTC)", "2026-02-28T10:00:00Z", 61_000],
] as const) {
  test(`Devin cooldown reads ${hint} at ${observedAt}`, (t) => {
    t.mock.method(Date, "now", () => Date.parse(observedAt));
    const body = {
      code: "model_cooldown",
      model: "devin/swe-2",
      message: `Reached free model rate limit. Your limit will reset in ${hint}.`,
    };
    assert.equal(selectWaitMs(gatewayError(body), includeOnly, true), expected);
  });
}

test("Devin cooldown stays below existing user and structured server hints, including zero", (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-11-28T03:59:40Z"));
  const stamped = gatewayError({ ...devinCooldown, retry_after: 60 });
  for (const waitMs of [10_000, 0]) {
    const config = { ...includeOnly, include: [{ match: "model_cooldown", waitMs }] };
    assert.equal(selectWaitMs(stamped, config, true), waitMs);
  }
  assert.equal(selectWaitMs(stamped, includeOnly, true), 60_000);
  assert.equal(selectWaitMs(gatewayError({ ...devinCooldown, retry_after: 0 }), includeOnly, true), 0);
  for (const retry_after of ["60", -1, null, 1e300]) {
    assert.equal(selectWaitMs(gatewayError({ ...devinCooldown, retry_after }), includeOnly, true), 1_040_000);
  }
});

test("Devin cooldown does not guess the wait from unrelated or malformed responses", () => {
  const phrase = "Reached free model rate limit. Your limit will reset in 17 minutes.";
  const cases = [
    gatewayError(devinCooldown, 503),
    gatewayError({ ...devinCooldown, code: "rate_limit" }),
    gatewayError({ ...devinCooldown, message: "devin upstream error (resource_exhausted): high demand" }),
    gatewayError({ ...devinCooldown, model: "other/free", message: phrase }),
    gatewayError({ ...devinCooldown, provider: "devin", message: "Gateway cooldown", reset_seconds: 196, reset_time: "3m16s" }),
    gatewayError({ code: "model_cooldown", provider: "devin",
      last_upstream_error: "Reached free model rate limit", message: "Your limit will reset in 17 minutes." }),
    errorMessage("API error (429): 429 status code (no body)"),
    errorMessage('API error (429): {"code":"model_cooldown", "message":"devin upstream error: ' + phrase),
  ];
  for (const duration of ["-1 minute", "1.5 hours", "1 hour 2 days", "1 minute 1 minute", "1 minute 1 hour", "9007199254740991 hours"]) {
    cases.push(gatewayError({ ...devinCooldown, provider: "devin",
      message: `Reached free model rate limit. Your limit will reset in ${duration} (at 04:16 UTC).` }));
  }
  const config = { ...includeOnly, defaultRetry: true };
  for (const message of cases) {
    assert.equal(selectWaitMs(message, config, true), undefined, message.errorMessage);
  }
});

test("Devin cooldown does not override exclusions, disabled retry, or protected quota errors", () => {
  const message = gatewayError(devinCooldown);
  const config = { ...includeOnly, defaultRetry: true };
  assert.equal(selectWaitMs(message, { ...config, exclude: ["model_cooldown"] }, true), undefined);
  assert.equal(selectWaitMs(message, config, true, ["free model rate limit"]), undefined);
  assert.equal(selectWaitMs(message, config, false), undefined);
  assert.equal(selectWaitMs(message, { ...config, disabled: true }, true), undefined);

  const protectedError = gatewayError({ ...devinCooldown,
    last_upstream_error: "devin upstream error (failed_precondition): Your weekly usage quota has been exhausted." });
  assert.equal(classifyError(protectedError, config, true), undefined);
  assert.equal(selectWaitMs(protectedError, config, true), undefined);
});

test("internal classification markers do not participate in waiting rules", () => {
  for (const waitMs of [0, 90000]) {
    const config: RetryConfig = { ...includeOnly, include: ["custom transient failure", { match: "provider returned error", waitMs }] };
    for (const [text, expected] of [
      ['custom transient failure {"retry_after":0.3}', 300],
      ["custom transient failure", undefined],
    ] as const) {
      const original = errorMessage(text);
      const marked = classifyError(original, config, true)!;
      assert.ok(marked.errorMessage?.includes(RETRY_MARKER));
      const markedText = marked.errorMessage;
      assert.equal(selectWaitMs(original, config, true), expected);
      assert.equal(selectWaitMs(marked, config, true), expected);
      assert.equal(marked.errorMessage, markedText, "the native retry hint must remain on the message");
    }
    assert.equal(selectWaitMs(errorMessage('provider returned error {"retry_after":60}'), config, true), waitMs);
  }
});

test("default policy and includes permit recovery unless an exclusion wins", () => {
  const original = errorMessage('custom gateway failure {"retry_after":0.3}');
  const snapshot = structuredClone(original);
  assert.equal(isRetryableAssistantError(original), false);
  for (const defaultRetry of [false, true]) {
    for (const included of [false, true]) {
      for (const excluded of [false, true]) {
        const config: RetryConfig = {
          ...includeOnly, defaultRetry,
          include: included ? ["custom gateway failure"] : [],
          exclude: excluded ? ["GATEWAY FAILURE"] : [],
        };
        const allowed = !excluded && (defaultRetry || included);
        const label = JSON.stringify(config);
        const marked = classifyError(original, config, true);
        assert.equal(Boolean(marked), allowed, label);
        assert.equal(selectWaitMs(marked ?? original, config, true), allowed ? 300 : undefined, label);
        if (marked) {
          assert.ok(marked.errorMessage?.startsWith(original.errorMessage!));
          assert.equal(isRetryableAssistantError(marked), true);
          assert.equal(classifyError(marked, config, true), undefined);
        }
        assert.deepEqual(original, snapshot);
      }
    }
  }
});

test("exclude strings are literal and ignore blanks after loading", (t) => {
  const agentDir = temporaryAgentDir(t);
  writeFileSync(join(agentDir, "pi-retry.json"), JSON.stringify({
    clearDefaults: true, exclude: ["  ", " TERMINAL.FAILURE ", "*"],
  }));
  const config = loadConfig(agentDir);
  for (const [text, allowed] of [
    ["terminal.failure", false], ["terminalXfailure", true],
    ["custom * failure", false], ["custom failure", true],
  ] as const) {
    assert.equal(Boolean(classifyError(errorMessage(text), config, true)), allowed, text);
  }
});

test("exclude suppresses timed and server waiting without changing native failures", () => {
  const native = errorMessage('503 service unavailable {"retry_after":0.3}');
  const custom = errorMessage('custom gateway failure {"retry_after":0.3}');
  assert.equal(isRetryableAssistantError(native), true);
  assert.equal(isRetryableAssistantError(custom), false);
  for (const defaultRetry of [false, true]) {
    for (const message of [native, custom]) {
      const snapshot = structuredClone(message);
      const text = message === native ? "service unavailable" : "custom gateway failure";
      const config: RetryConfig = {
        ...includeOnly, defaultRetry, exclude: [text],
        include: [{ match: text, waitMs: 1000 }, { match: text, waitMs: 0 }],
      };
      for (const include of [config.include, [...config.include].reverse(), []]) {
        assert.equal(classifyError(message, { ...config, include }, true), undefined);
        assert.equal(selectWaitMs(message, { ...config, include }, true), undefined);
      }
      assert.deepEqual(message, snapshot);
      if (message === native) {
        assert.equal(classifyError(message, { ...config, exclude: [] }, true), undefined);
        assert.equal(selectWaitMs(message, { ...config, exclude: [] }, true), 1000);
        assert.equal(selectWaitMs(message, { ...config, exclude: [], include: [] }, true), 300);
      }
    }
  }
});

test("generated hints do not activate exclude rules or suppress server waiting", () => {
  const config = { ...includeOnly, defaultRetry: true, exclude: ["provider returned error"] };
  const original = errorMessage('custom failure {"retry_after":0.3}');
  const marked = classifyError(original, config, true)!;
  assert.ok(marked?.errorMessage?.includes(RETRY_MARKER));
  const snapshot = structuredClone(marked);
  assert.equal(selectWaitMs(marked, config, true), 300);
  assert.deepEqual(marked, snapshot);
  assert.equal(selectWaitMs(errorMessage('provider returned error {"retry_after":0.3}'), config, true), undefined);
});

test("cooldowns preserve disabled retry, fail-closed configuration, exclusions and protections", () => {
  const config: RetryConfig = { ...includeOnly, defaultRetry: true, include: [{ match: "error", waitMs: 10 }], compact: ["custom overflow"] };
  for (const text of ["HTTP 502 quota error", "HTTP 502 billing error", "error custom overflow", "error context_length_exceeded"]) {
    assert.equal(selectWaitMs(errorMessage(text), config, true), undefined, text);
  }
  const message = errorMessage('API error (502): {"retry_after":60}');
  assert.equal(selectWaitMs(message, config, false), undefined);
  assert.equal(selectWaitMs(message, { ...config, disabled: true }, true), undefined);
  assert.equal(selectWaitMs(message, config, true, ["  API ERROR  "]), undefined);
  assert.equal(classifyError(errorMessage("custom error"), config, true, ["custom"]), undefined);
  assert.equal(selectWaitMs({ ...message, stopReason: "aborted" }, config, true), undefined);
});
