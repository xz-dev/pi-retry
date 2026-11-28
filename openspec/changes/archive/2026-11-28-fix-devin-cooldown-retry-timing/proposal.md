## Why

A live Devin cooldown said the limit would reset at `06:16 UTC`; Pi retried at `06:16:00.017 UTC`, and several later errors still reported `1 minute` with the same clock. The current selector treats the start of that minute as exact and drops the positive countdown once that instant has passed, consuming native retries while the provider can still be unavailable.

## What Changes

- When a Devin reset clock is only precise to a UTC minute, use the end of that minute as the conservative deadline. Preserve a seconds countdown if it points inside that minute or the error was received during that minute, even if the countdown then ends just after it.
- Once the displayed minute has ended, use the valid countdown in each newly finalized eligible failure rather than treating its old clock as zero wait or rolling it forward by a day. Do not extend a wait by processing the same failure again.
- Cover both the live `1 minute (at 06:16 UTC)` sequence and `16 seconds (at 08:01 UTC)` with regression tests. Preserve existing wait-source priority, retry eligibility, native backoff accounting, cancellation, and Pi's retry budget.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `error-recovery`: Use the precision of the Devin reset hint to avoid an early retry and honor a fresh countdown when the reported minute has expired.

## Impact

- `src/retry.ts`: Adjust only the Devin wait selection and any bookkeeping needed to keep a selected deadline tied to the original failed attempt.
- `test/retry.test.ts`, `test/lifecycle.test.ts`, and `README.md`: Cover and document the revised behavior.
- No change to configuration, provider routing, dependencies, or Pi's async-hook diagnostics.
