## 1. Countdown and wait lifecycle

- [x] 1.1 In `src/retry.ts`, replace the footer status with one interactive above-editor widget. Render the existing monotonic remainder immediately and at whole-second boundaries. Verify with a controlled clock that `01:00` becomes `00:59`, a positive subsecond remainder reads `00:01`, and minutes do not wrap at 60.
- [x] 1.2 Tie refresh disposal and widget clearing to the active wait's existing completion, abort, and invalidation paths. Verify that cleanup stops further paints, `00:00` never appears, and a presentation failure does not interrupt the wait.

## 2. Integration and documentation

- [x] 2.1 Update `test/lifecycle.test.ts` to capture widgets and verify placement, no duplicate footer status, no widget during native-only backoff or headless waiting, and cleanup after completion, cancellation, and invalidation. Preserve existing request-count, minimum-wait, and cancellation checks; any per-attempt assertions must tolerate multiple paints of the same widget.
- [x] 2.2 Update `README.md` to describe where the live countdown appears, what it measures, and how to cancel. Check the cooldown and timer descriptions against the spec, then run `npm run check` for the full test suite and type check.
