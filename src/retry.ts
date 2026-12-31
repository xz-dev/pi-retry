import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  isContextOverflow,
  isRetryableAssistantError,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import {
  getAgentDir,
  SettingsManager,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { getProcessMainRoleHub, type MainRoleHub, type MainRoleAttachment } from "./main-role.js";

export const CONFIG_FILE = "pi-retry.json";
export const DEFAULT_INCLUDE = [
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
];
const DEFAULT_COMPACT = ["Reduce the prompt or route to a model with a larger input limit"];
export const RETRY_MARKER = "[pi-retry]";

export type IncludeRule = string | { match: string; waitMs: number };

export interface RetryConfig {
  defaultRetry: boolean;
  foreverRetry: boolean;
  exclude: string[];
  include: IncludeRule[];
  compact: string[];
  disabled?: true;
}

function isIncludeRule(value: unknown): value is IncludeRule {
  return typeof value === "string" || (
    value !== null && typeof value === "object" && !Array.isArray(value) &&
    "match" in value && typeof value.match === "string" &&
    "waitMs" in value && typeof value.waitMs === "number" &&
    Number.isSafeInteger(value.waitMs) && value.waitMs >= 0
  );
}

function matchText(rule: IncludeRule): string {
  return typeof rule === "string" ? rule : rule.match;
}

const PROTECTED_LIMIT_PATTERN =
  /GoUsageLimitError|FreeUsageLimitError|usage.?limit|available balance|account balance|credit balance|credits?.{0,24}(?:exhausted|depleted)|quota|budget|billing|payment|spending.?(?:cap|limit)|hard.?limit|\b402\b/i;

export function loadConfig(agentDir = getAgentDir()): RetryConfig {
  const path = join(agentDir, CONFIG_FILE);
  const disabled: RetryConfig = { defaultRetry: false, foreverRetry: false, exclude: [], include: [], compact: [], disabled: true };
  try {
    const value: unknown = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
    if (!value || typeof value !== "object" || Array.isArray(value)) return disabled;

    const { defaultRetry = true, foreverRetry = true, exclude = [], include = [], compact = [], clearDefaults = false } = value as {
      defaultRetry?: unknown;
      foreverRetry?: unknown;
      exclude?: unknown;
      include?: unknown;
      compact?: unknown;
      clearDefaults?: unknown;
    };
    if (
      typeof defaultRetry !== "boolean" || typeof foreverRetry !== "boolean" || typeof clearDefaults !== "boolean" ||
      !Array.isArray(exclude) || exclude.some((item) => typeof item !== "string") ||
      !Array.isArray(include) || !include.every(isIncludeRule) ||
      !Array.isArray(compact) || compact.some((item) => typeof item !== "string")
    ) return disabled;

    const rules = include.map((rule) => typeof rule === "string"
      ? rule.trim()
      : { match: rule.match.trim(), waitMs: rule.waitMs });
    return {
      defaultRetry,
      foreverRetry,
      exclude: exclude.map((item) => item.trim()).filter(Boolean),
      include: [...(clearDefaults ? [] : DEFAULT_INCLUDE), ...rules.filter((rule) => matchText(rule).length > 0)],
      compact: [...(clearDefaults ? [] : DEFAULT_COMPACT), ...compact.map((item) => item.trim()).filter(Boolean)],
    };
  } catch {
    return disabled;
  }
}

function matches(message: AssistantMessage, values: IncludeRule[]): boolean {
  if (message.stopReason !== "error" || !message.errorMessage) return false;

  const error = message.errorMessage.toLowerCase();
  return values.some((value) => error.includes(matchText(value).toLowerCase()));
}

function isProtectedError(message: AssistantMessage): boolean {
  return PROTECTED_LIMIT_PATTERN.test(message.errorMessage ?? "") ||
    message.diagnostics?.some((entry) => entry.type === "provider_response_no_regeneration") === true;
}

export function normalizeContextOverflow(
  message: AssistantMessage,
  compact: string[],
): AssistantMessage | undefined {
  if (isProtectedError(message)) return;
  if (!matches(message, compact) || isContextOverflow(message)) return;

  return {
    ...message,
    errorMessage: `context_length_exceeded: ${message.errorMessage}`,
  };
}

const RETRY_HINT = `\n\n${RETRY_MARKER} provider returned error`;

function canRecover(
  message: AssistantMessage,
  config: RetryConfig,
  retryEnabled: boolean,
  excluded: string[],
): boolean {
  if (config.disabled || !retryEnabled || message.stopReason !== "error" || !message.errorMessage) return false;
  if (isProtectedError(message)) return false;
  if (matches(message, config.exclude) || matches(message, config.compact) || isContextOverflow(message)) return false;
  const error = message.errorMessage.toLowerCase();
  return !excluded.some((pattern) => pattern.trim() && error.includes(pattern.trim().toLowerCase()));
}

export function classifyError(
  message: AssistantMessage,
  config: RetryConfig,
  retryEnabled: boolean,
  excluded: string[] = [],
): AssistantMessage | undefined {
  if (!canRecover(message, config, retryEnabled, excluded)) return;
  if (message.errorMessage!.includes(RETRY_MARKER) || isRetryableAssistantError(message)) return;
  if (!config.defaultRetry && !matches(message, config.include)) return;
  return { ...message, errorMessage: `${message.errorMessage}${RETRY_HINT}` };
}

const MINUTE_MS = 60_000;
const UTC_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function closestUtcMinute(clock: string | undefined, projected: number): number | undefined {
  const parts = /^(?:([a-z]{3})\s+(\d{1,2})\s+)?(\d{2}):(\d{2})\s+UTC$/i.exec(clock?.trim() ?? "");
  if (!parts) return;
  const [, monthName, monthDay, hours, minutes] = parts;
  if (Number(hours) > 23 || Number(minutes) > 59) return;

  const date = new Date(projected);
  const month = monthName ? UTC_MONTHS.indexOf(monthName.toLowerCase()) : date.getUTCMonth();
  if (month < 0) return;
  const day = monthName ? Number(monthDay) : date.getUTCDate();
  let closest: number | undefined;
  for (const offset of [-1, 0, 1]) {
    const candidate = Date.UTC(date.getUTCFullYear() + (monthName ? offset : 0), month,
      day + (monthName ? 0 : offset), Number(hours), Number(minutes));
    if (!Number.isFinite(candidate) || (monthName && new Date(candidate).getUTCMonth() !== month)) continue;
    if (closest === undefined || Math.abs(candidate - projected) < Math.abs(closest - projected)) closest = candidate;
  }
  return closest;
}

function devinResetWaitMs(text: string, observedAt: number): number | undefined {
  if (!/\breached free model rate limit\b/i.test(text)) return;
  const reset = /\byour limit will reset in\s+((?:[^.()]|\.(?=\d))+)(?:\(\s*at\s+([^)]*)\))?/i.exec(text);
  const duration = reset?.[1].trim();
  if (!duration) return;
  const parts = /^(?:(\d+)\s+hours?(?:\s+|$))?(?:(\d+)\s+minutes?(?:\s+|$))?(?:(\d+)\s+seconds?)?$/i.exec(duration);
  if (!parts) return;
  const [, hours, minutes, seconds] = parts;
  const waitMs = (Number(hours ?? 0) * 60 + Number(minutes ?? 0)) * MINUTE_MS + Number(seconds ?? 0) * 1000;
  if (!Number.isSafeInteger(waitMs)) return;

  const projected = observedAt + waitMs;
  const utcMinute = closestUtcMinute(reset?.[2], projected);
  if (utcMinute === undefined) return waitMs;
  const minuteEnd = utcMinute + MINUTE_MS;
  if (observedAt >= minuteEnd) return waitMs;
  // Keep seconds when the observation or its projection falls in the reported minute.
  if (seconds !== undefined && (observedAt >= utcMinute || (projected >= utcMinute && projected < minuteEnd))) return waitMs;
  return minuteEnd - observedAt;
}

function isErrorObject(body: unknown): body is Record<string, unknown> {
  return body !== null && typeof body === "object" && !Array.isArray(body);
}

function devinCooldownWaitMs(message: AssistantMessage, prefix: string, body: Record<string, unknown>, observedAt: number): number | undefined {
  if (!/(?:\bAPI error\s*\(429\)\s*:|^(?:Error:\s*)?(?:HTTP\s+)?429\s*:?)\s*$/i.test(prefix)) return;
  const error = body.code !== "model_cooldown" && isErrorObject(body.error) ? body.error : body;
  if (error.code !== "model_cooldown") return;

  const isDevin = [error.provider, message.provider].some((provider) => typeof provider === "string" && /^devin$/i.test(provider)) ||
    [error.model, message.model].some((model) => typeof model === "string" && /^devin\/.+/i.test(model));
  for (const text of [error.last_upstream_error, error.message]) {
    if (typeof text !== "string" || !(isDevin || /\bdevin (?:upstream|stream) error\b/i.test(text))) continue;
    const waitMs = devinResetWaitMs(text, observedAt);
    if (waitMs !== undefined) return waitMs;
  }
}

function eligibleWaitMessage(
  message: AssistantMessage,
  config: RetryConfig,
  retryEnabled: boolean,
  excluded: string[],
): AssistantMessage | undefined {
  // Match provider text, not the classification hint added for Pi's retry detector.
  if (message.errorMessage?.endsWith(RETRY_HINT)) {
    message = { ...message, errorMessage: message.errorMessage.slice(0, -RETRY_HINT.length) };
  }
  if (!canRecover(message, config, retryEnabled, excluded)) return;
  if (isRetryableAssistantError(message) || config.defaultRetry || matches(message, config.include)) return message;
}

export function selectWaitMs(
  message: AssistantMessage,
  config: RetryConfig,
  retryEnabled: boolean,
  excluded: string[] = [],
  observedAt = Date.now(),
): number | undefined {
  const eligible = eligibleWaitMessage(message, config, retryEnabled, excluded);
  if (eligible) return preferredWaitMs(eligible, config, observedAt);
}

function preferredWaitMs(message: AssistantMessage, config: RetryConfig, observedAt: number): number | undefined {
  let configured: number | undefined;
  for (const rule of config.include) {
    if (typeof rule !== "string" && matches(message, [rule])) {
      configured = Math.max(configured ?? 0, rule.waitMs);
    }
  }
  if (configured !== undefined) return configured;

  const text = message.errorMessage!;
  const start = text.indexOf("{");
  if (start < 0) return;
  let body: unknown;
  try {
    body = JSON.parse(text.slice(start));
  } catch {
    // A provider may omit or format away its JSON body. Keep native timing in that case.
    return;
  }
  if (!isErrorObject(body)) return;
  const seconds = Object.hasOwn(body, "retry_after") ? body.retry_after : undefined;
  if (typeof seconds === "number" && seconds >= 0) {
    const milliseconds = Math.ceil(seconds * 1000);
    if (Number.isSafeInteger(milliseconds)) return milliseconds;
  }
  return devinCooldownWaitMs(message, text.slice(0, start), body, observedAt);
}

type RetryContext = Pick<ExtensionContext, "cwd" | "isProjectTrusted">;

function retrySettings(ctx: RetryContext, agentDir: string): { enabled: boolean; nonRetryableErrorPatterns?: string[] } {
  return SettingsManager.create(ctx.cwd, agentDir, {
    projectTrusted: ctx.isProjectTrusted(),
  }).getRetrySettings();
}

export function classifyErrorForContext(
  message: AssistantMessage,
  config: RetryConfig,
  ctx: RetryContext,
  agentDir = getAgentDir(),
): AssistantMessage | undefined {
  const settings = retrySettings(ctx, agentDir);
  return classifyError(message, config, settings.enabled, settings.nonRetryableErrorPatterns);
}

function sameFailure(a: AssistantMessage, b: AssistantMessage): boolean {
  return a.stopReason === "error" && b.stopReason === "error" && a.timestamp === b.timestamp &&
    a.provider === b.provider && a.model === b.model && a.api === b.api;
}

const FALLBACK_WAITS_MS = [0, 30_000, 60_000, 120_000, 180_000, 240_000, 300_000];

type RetryFailure = {
  message: AssistantMessage;
  originalText: string;
  sessionId: string;
  occurrences: Map<string, number>;
  position: number;
  retrying?: true;
  cooldown?: { since: number; waitMs: number };
};

type RetryLimit = number | "forever";
type RetryLimitContext = ExtensionContext & {
  setRetryLimit?: (limit: RetryLimit | undefined) => void;
};

export interface RetryExtensionOptions {
  readonly hub?: MainRoleHub;
}

/** Feature-detect the host's per-session retry-limit override; old hosts are a no-op. */
function setHostRetryLimit(ctx: ExtensionContext, limit: RetryLimit | undefined): boolean {
  const setRetryLimit = (ctx as RetryLimitContext).setRetryLimit;
  if (typeof setRetryLimit !== "function") return false;
  try {
    setRetryLimit.call(ctx, limit);
    return true;
  } catch {
    return false;
  }
}

export default function retry(pi: ExtensionAPI, agentDir = getAgentDir(), options: RetryExtensionOptions = {}): void {
  const config = loadConfig(agentDir);
  const roleHub = options.hub ?? getProcessMainRoleHub();
  let roleAttachment: MainRoleAttachment | undefined;
  let roleContext: ExtensionContext | undefined;
  let retryLimitApplied = false;
  let previous: RetryFailure | undefined;
  let assistantStarted = false;
  let waiting: { controller: AbortController; abortRequest: () => void; clearCountdown: () => void } | undefined;

  const releaseRetryLimit = () => {
    if (!retryLimitApplied) return;
    retryLimitApplied = false;
    if (roleContext !== undefined) setHostRetryLimit(roleContext, undefined);
  };

  const acquireRetryLimit = () => {
    if (retryLimitApplied || roleContext === undefined || config.disabled || !config.foreverRetry) return;
    if (!retrySettings(roleContext, agentDir).enabled) return;
    if (setHostRetryLimit(roleContext, "forever")) retryLimitApplied = true;
  };

  const detachRole = () => {
    if (roleAttachment === undefined) return;
    const attachment = roleAttachment;
    roleAttachment = undefined;
    roleHub.detach(attachment);
  };

  const attachRole = (ctx: ExtensionContext) => {
    detachRole();
    roleContext = ctx;
    roleAttachment = roleHub.attach({
      instance: {},
      sessionId: ctx.sessionManager.getSessionId(),
      sessionFile: ctx.sessionManager.getSessionFile() ?? undefined,
      parentSession: ctx.sessionManager.getHeader()?.parentSession,
      hasUI: ctx.hasUI,
    }, {
      acquire: acquireRetryLimit,
      clear: releaseRetryLimit,
    });
  };

  const clear = () => {
    previous = undefined;
    const active = waiting;
    waiting = undefined;
    if (active) {
      // Invalidation must cancel the request as well as release its cooldown.
      try { active.abortRequest(); }
      finally { active.controller.abort(); active.clearCountdown(); }
    }
  };

  pi.on("message_end", (event, ctx) => {
    if (event.message.role !== "assistant") return;
    if (event.message.stopReason === "error" && isProtectedError(event.message)) {
      previous = undefined;
      assistantStarted = false;
      return;
    }
    const observedAt = Date.now();
    const since = performance.now();
    const settings = retrySettings(ctx, agentDir);
    const replacement = normalizeContextOverflow(event.message, config.compact) ??
      classifyError(event.message, config, settings.enabled, settings.nonRetryableErrorPatterns);
    const message = replacement ?? event.message;
    const sessionId = ctx.sessionManager.getSessionId();
    const last = previous?.sessionId === sessionId ? previous : undefined;
    if (assistantStarted || !last || !sameFailure(message, last.message)) {
      const eligible = eligibleWaitMessage(message, config, settings.enabled, settings.nonRetryableErrorPatterns ?? []);
      if (!eligible) {
        previous = undefined;
      } else {
        const originalText = eligible.errorMessage!;
        // The streak continues only across Pi's automatic retry boundary; provider, model,
        // and error text live in the signature, not in the continuation test. The occurrences
        // map is shared by reference along the chain and dies with it on every reset path.
        const streak = last?.retrying ? last : undefined;
        const occurrences = streak?.occurrences ?? new Map<string, number>();
        const position = (streak?.position ?? 0) + 1;
        const signature = JSON.stringify([message.provider, message.model, originalText]);
        const repeated = (occurrences.get(signature) ?? 0) + 1;
        occurrences.set(signature, repeated);
        const level = Math.min(Math.max(repeated, Math.ceil(position / 2)), FALLBACK_WAITS_MS.length);
        const waitMs = preferredWaitMs(eligible, config, observedAt) ?? FALLBACK_WAITS_MS[level - 1];
        previous = { message, originalText, sessionId, occurrences, position, cooldown: waitMs ? { since, waitMs } : undefined };
      }
    }
    assistantStarted = false;
    if (replacement) return { message: replacement };
  });

  pi.on("context", async (event, ctx) => {
    const failure = previous;
    if (!failure) return;
    const { message, cooldown, sessionId } = failure;
    failure.cooldown = undefined;
    // Pi removes the failed attempt from its request context before retrying, but keeps raw history.
    // A new input or an exhausted-budget continuation is not that retry, even without a pending wait.
    const last = ctx.sessionManager.getBranch().filter((entry) => entry.type === "message").at(-1);
    if (sessionId !== ctx.sessionManager.getSessionId() || ctx.signal?.aborted ||
        event.messages.some((entry) => entry.role === "assistant" && sameFailure(entry, message)) ||
        !last || last.message.role !== "assistant" || !sameFailure(last.message, message)) {
      previous = undefined;
      return;
    }
    failure.retrying = true;
    if (!cooldown) return;
    const remaining = () => Math.max(0, cooldown.waitMs - (performance.now() - cooldown.since));
    if (remaining() === 0) return;

    const requestSignal = ctx.signal;
    const ui = ctx.hasUI ? ctx.ui : undefined;
    const widget = (line?: string) => {
      try { ui?.setWidget("pi-retry", line === undefined ? undefined : [line], { placement: "aboveEditor" }); }
      catch { /* UI teardown must not affect waiting or cancellation. */ }
    };
    let refresh: ReturnType<typeof setTimeout> | undefined;
    let visible = false;
    const active = {
      controller: new AbortController(),
      abortRequest: () => { if (!requestSignal?.aborted) ctx.abort(); },
      clearCountdown: () => {
        clearTimeout(refresh);
        if (!visible) return;
        visible = false;
        if (!waiting || waiting === active) widget();
      },
    };
    waiting = active;
    const signal = requestSignal ? AbortSignal.any([requestSignal, active.controller.signal]) : active.controller.signal;
    const paint = () => {
      if (signal.aborted || waiting !== active) return;
      const ms = remaining();
      const seconds = Math.ceil(ms / 1000);
      if (seconds === 0) return active.clearCountdown();
      const minutes = String(Math.floor(seconds / 60)).padStart(2, "0");
      const remainder = String(seconds % 60).padStart(2, "0");
      // Refresh at the next displayed second; the wait itself handles expiry.
      if (seconds > 1) refresh = setTimeout(paint, Math.ceil(ms - (seconds - 1) * 1000));
      visible = true;
      widget(`Retry cooldown: waiting ${minutes}:${remainder} (Esc to cancel)`);
    };
    signal.addEventListener("abort", active.clearCountdown, { once: true });
    try {
      if (ui) paint();
      while (remaining() > 0 && !signal.aborted) {
        await sleep(Math.min(2147483647, Math.ceil(remaining())), undefined, { signal });
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      signal.removeEventListener("abort", active.clearCountdown);
      if (waiting === active) {
        waiting = undefined;
        // A user abort ends this failure's recovery; later work must not inherit the streak.
        if (signal.aborted) previous = undefined;
      }
      active.clearCountdown();
    }
  });

  pi.on("message_start", (event) => {
    if (event.message.role === "assistant") assistantStarted = true;
    else if (event.message.role === "user" || event.message.role === "custom") clear();
  });
  pi.on("model_select", () => { previous = undefined; });
  pi.on("session_start", (_event, ctx) => {
    clear();
    attachRole(ctx);
  });
  pi.on("session_tree", clear);
  pi.on("session_shutdown", () => {
    clear();
    detachRole();
    roleContext = undefined;
  });
  pi.on("agent_settled", clear);
  // Newer Pi hosts can request a message-free continuation here. Older hosts never emit this public event.
  Reflect.apply(pi.on, pi, ["agent_before_settle", clear]);
}
