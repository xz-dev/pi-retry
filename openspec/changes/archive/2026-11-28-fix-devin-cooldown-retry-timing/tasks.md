## 1. Devin wait selection

- [x] 1.1 In `test/retry.test.ts`, add fixed-UTC regressions for `1 minute (at 06:16 UTC)` before, during, and after the displayed minute, and for `16 seconds (at 08:01 UTC)` received before the minute (lands inside), during it (crosses the end), and exactly at its end. Verify the cases that change fail on the current implementation.
- [x] 1.2 Update only the Devin deadline decision in `src/retry.ts` according to [design.md](design.md) and the [delta spec](specs/error-recovery/spec.md). Update previous cutoff assertions and verify the new regressions, differing UTC day and year, conflicts received before the displayed minute, unusable clock fallback, and unchanged higher-priority waits (including zero), exclusions, and quota handling with `test/retry.test.ts`.

## 2. Lifecycle and documentation

- [x] 2.1 Add a fake-provider lifecycle regression in `test/lifecycle.test.ts` for successive new Devin failures with the same clock and a duplicate observation spanning the displayed minute's end. Verify each new failure gets its own deadline, the duplicate does not move or clear the pending wait, and only the native retry budget is used. Adjust pending bookkeeping only if needed to pass. Verify native backoff accounting and cancellation still pass in the lifecycle suite without contacting Devin.
- [x] 2.2 Update `README.md` with the minute-end, seconds, and fresh-countdown rules and unchanged priority. Verify the documented `08:01:50 UTC` example matches the automated regression and run `npm run check` and `openspec validate fix-devin-cooldown-retry-timing --strict`.
