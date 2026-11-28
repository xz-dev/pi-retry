## 1. Wait selection

- [x] 1.1 Add fixed-observation-time regression fixtures for the supplied flat 429, the wrapped 196-second gateway/57-minute Devin report, `last_upstream_error` versus `message`, and the timing examples in the [delta spec](specs/error-recovery/spec.md). Verify the new cases fail because the current selector has no Devin fallback.
- [x] 1.2 Implement the gated Devin fallback in `src/retry.ts` as described in [design.md](design.md). Verify that the supported envelopes, duration-only fallback, invalid clock, midnight and year rollover, expired cutoff, seconds within the displayed minute, and seconds conflicting with the displayed minute produce the expected intervals at fixed UTC timestamps.
- [x] 1.3 Verify precedence and rejection in `test/retry.test.ts`: user `waitMs` and top-level `retry_after` still win, including zero; an invalid `retry_after` permits the Devin fallback; unavailable or malformed bodies, unrelated 429s, proxy-only timers, native and extension exclusions, disabled retry, and protected quota errors do not activate the new source.

## 2. Retry lifecycle and documentation

- [x] 2.1 Add a fake-provider lifecycle case with a short Devin countdown. Verify that the corresponding retry is not sent before its deadline, native backoff counts toward that wait, and canceling during the remaining wait prevents the retry. Do not send requests to real Devin.
- [x] 2.2 Update the README waiting rules. Verify that it documents the precedence, supported Devin text, and why `reset_seconds` is not interchangeable with a Devin reset; run `npm run check` and `openspec validate wait-for-model-cooldown-reset --strict` for the combined change.
