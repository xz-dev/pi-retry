## Why

During a supplementary retry wait, pi-retry shows a one-time seconds value in the footer, so it is hard to tell how much time is left. An updating line above the input box, in the same place as pi-continuity's progress indicator, makes long waits easy to read without interrupting typing.

## What Changes

- Show one live countdown above the editor only while pi-retry is actively waiting out a positive cooldown remainder. Use minutes and seconds (`MM:SS`), update the line as the remaining seconds change, and show that Esc cancels the retry.
- Replace the existing pi-retry footer status rather than showing both. Remove the line promptly when the wait expires, is canceled, or is invalidated.
- Keep Pi's native retry countdown and backoff, cooldown selection, retry timing and cancellation, and non-interactive behavior unchanged.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `error-recovery`: Show the live supplementary cooldown countdown above the editor and clear it when that wait ends.

## Impact

- `src/retry.ts`: Change the interactive cooldown presentation and tie its refresh to the existing wait lifecycle.
- `test/lifecycle.test.ts` and `README.md`: Verify and document the new display and its lifecycle.
- No new dependency, configuration option, or change to pi-continuity.
