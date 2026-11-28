## Context

See [proposal.md](proposal.md#why) for the motivation and the [error-recovery delta](specs/error-recovery/spec.md) for the behavior contract. `selectWaitMs` already examines the finalized assistant error after the retry gates. `message_end` records a selected interval for that failure; at the subsequent retry's `context` boundary, the extension waits only for the remainder using its existing monotonic clock and cancellation path.

## Goals / Non-Goals

**Goals:**
- Interpret the observed Devin wire shapes without coupling timing to a product tier or model version.
- Make date selection and second-resolution behavior deterministic and testable without sleeping or contacting Devin.

**Non-Goals:**
- No support for arbitrary 429 prose, a bare Connect error outside the HTTP 429 cooldown envelope, generic proxy timers, or guessed cooldowns when the response body is not visible.
- No changes to automatic retry, provider routing, the waiting lifecycle, or persisted settings.

## Decisions

### Add a fallback to the current wait selector, not a retry rule

Keep the current gates and configured wait logic. Decode the visible JSON body once, preserve the existing top-level `retry_after` validation (including zero), and only then look for the Devin hint. Take the HTTP status from the error prefix outside the JSON rather than matching an incidental `429` inside text. For the new source only, examine the top-level error object or its direct `error` child, require `model_cooldown`, and check each candidate field independently for Devin identification and free-model rate-limit/reset wording. A broad include rule or generic `resource_exhausted` match could turn unrelated capacity or account failures into cooldowns and would conflate classification with timing.

### Treat the gateway envelope and Devin cause as different sources

Prefer a usable `last_upstream_error` over `message`: the gateway may copy the cause into the latter, while some adapters preserve only the message. [CLIProxyAPI's cooldown serializer](https://github.com/router-for-me/CLIProxyAPI/blob/main/sdk/cliproxy/auth/selector.go) generates `reset_seconds`/`reset_time` from its local cooldown, and [a reported Devin response](https://linux.do/t/topic/3086811/17) has 196 gateway seconds alongside 57 upstream minutes. Reading the first structured time field or taking the shortest hint would send the retry too early for the reported upstream limit. Conversely, the established user and top-level `retry_after` overrides retain their current meaning. Leave quota handling to the existing protections; [weekly account exhaustion](https://github.com/router-for-me/CLIProxyAPI/issues/6690) also passes through HTTP 429.

### Resolve dates in UTC at error observation, then keep elapsed time monotonic

Give the timing parser a single observation timestamp. Validate the complete relative phrase and optional UTC clock rather than using locale-dependent date parsing. Compute a relative projection from the observation time; for an undated UTC clock, compare occurrences on the projection's UTC day and its two adjacent days. With a stated month/day, use valid occurrences in the projected year and adjacent years. Prefer the closest occurrence, breaking a tie toward the earlier one. Validate actual calendar components so that an impossible date cannot normalize into a different day.

Use the start of the selected UTC minute by default. A seconds-bearing duration refines it only if its projected deadline falls within that exact minute. A projection in another minute is a disagreement, not a precision correction; keep the clock cutoff. If the deadline has already passed, do not rebase it to tomorrow or restart the text countdown. Without a usable UTC clock, use the valid duration alone. Convert the result to a nonnegative interval once and hand it to the same monotonic wait as before. A wall-clock polling loop would be vulnerable to local clock corrections, and basing the wait only on the relative duration would discard the reported cutoff unnecessarily. For examples, see the [dated rollover log](https://github.com/eggpeat/oh-my-pi/pull/226) and [seconds-format sample](https://linux.do/t/topic/3172600).

## Risks / Trade-offs

- Upstream wording is not a structured public contract → Match the observed English phrase narrowly, keep reported fixtures, and retain native timing for unknown forms.
- A gateway can recover before or after its last upstream failure suggests → This feature intentionally honors the reported Devin cutoff when no higher-priority source is present. Existing timed rules, including zero, remain available to override it; there is no probing or automatic route switch.
- Waiting for many minutes can leave the run open → Reuse the existing interruptible status and cancellation. Do not introduce any extension-owned retry attempts or wait after budget exhaustion.
- Clock differences or long delays passing an error to Pi can make relative and UTC hints disagree → Use UTC to anchor the reported cutoff, never roll expired dates forward, and use seconds only to refine a deadline within the displayed minute.

## Migration Plan

No migration is needed. Existing configuration and `retry_after` behavior remain compatible; an extension downgrade removes only the new fallback.
