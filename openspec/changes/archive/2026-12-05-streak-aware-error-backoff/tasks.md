## 1. Core implementation

- [x] 1.1 In `src/retry.ts`, extend `FALLBACK_WAITS_MS` to `[0, 30_000, 60_000, 120_000, 180_000, 240_000, 300_000]` and verify `npm run typecheck` passes
- [x] 1.2 In `src/retry.ts`, replace the scalar streak counter on `RetryFailure` with `occurrences: Map<string, number>` (passed by reference along the retry chain) plus `position: number`, and compute the level as `min(max(signature occurrences, ceil(position / 2)), FALLBACK_WAITS_MS.length)` where the signature joins provider, model, and original error text; verify continuation is gated only on `last?.retrying` in the same session and `npm run typecheck` passes

## 2. Regression coverage

- [x] 2.1 Rename the existing `a change in error … starts a new fallback streak` tests in `test/lifecycle.test.ts` to reflect floor behavior (a changed signature no longer starts a new streak) and update their expectations from `[1_000, 30_000, 1_000, 30_000]` to `[1_000, 30_000, 30_000, 30_000]` with a comment attributing the third interval to the position floor, and verify `npm test` passes for that file
- [x] 2.2 Update the ladder-climb test (`distinct identical gateway failures …`) to at least seven retries asserting intervals `[native, 30s, 60s, 120s, 180s, 240s, 300s, 300s]` and verify it passes
- [x] 2.3 Add a test failing with alternating signatures `A B A B A` asserting intervals `[native, native, 30s, 30s, 60s]` and verify it passes
- [x] 2.4 Add a test failing with pairwise distinct errors asserting floor-only escalation `[native, native, 30s, 30s, 60s, 60s, 120s]` and verify it passes
- [x] 2.5 Verify the unchanged behaviors still pass: duplicate-observation dedup, higher-priority wait precedence, streak discard on model/session replacement and recovery outcomes — `npm test` green across the file

## 3. Documentation

- [x] 3.1 Rewrite the repeated-error fallback paragraph in `README.md` (currently citing adjacent identical failures and the 120-second cap) to describe streak-aware hybrid counting and the 300-second-capped ladder, and verify no remaining README text references adjacency or the old cap

## 4. Verification

- [x] 4.1 Run `npm run check` (tests plus typecheck) and confirm it is green, then run `openspec validate streak-aware-error-backoff` and confirm no findings
