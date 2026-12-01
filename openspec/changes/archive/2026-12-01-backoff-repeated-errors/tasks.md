## 1. Repeated-failure fallback

- [x] 1.1 Implement the run-local streak and exact error matching in `src/retry.ts`. Verify with duplicate observations of both a no-wait failure and a scheduled failure, plus sequences with changed error text or provider/model; duplicates must not advance or extend an interval, and a distinct signature must start at one.
- [x] 1.2 Connect the streak to the existing wait resolver and monotonic cooldown. With controlled time, verify that an eligible sequence with sufficient native budget gets native-only timing followed by 30/60/120/120 seconds, that native backoff counts toward each minimum, and that timed rules, `retry_after`, and Devin hints keep their precedence, including explicit zero and invalid-hint fallback.

## 2. Native retry lifecycle and documentation

- [x] 2.1 Carry the streak only through the matching native retry context and clear it on invalidation. Verify at the existing lifecycle seam that success, cancellation, retry exhaustion, model/session/runtime changes, new input, and unrelated continuations cannot inherit the streak or pending wait; verify disabled retry, exclusions, and protected errors gain no fallback or attempts.
- [x] 2.2 Update the README wait-source order and explain exact matching, the 120-second fallback cap, and Pi's unchanged attempt budget. Run `npm run check` and confirm the existing cooldown countdown and cancellation regressions still pass.
