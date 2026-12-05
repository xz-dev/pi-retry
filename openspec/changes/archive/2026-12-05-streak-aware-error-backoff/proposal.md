## Why

The repeated-error fallback only counts *adjacent identical* failures, so alternating or rotating provider errors never escalate: a sequence like `520 / 522 / 530 / 520 / ...` retries forever on Pi's native timing alone, hammering an already unhealthy provider. In practice gateway failures flap across several error shapes, and the adjacency requirement defeats the fallback's purpose exactly when it is needed most.

## What Changes

- **BREAKING** (spec behavior): a different eligible failure no longer starts a new streak. The streak becomes the consecutive sequence of distinct eligible failures within one automatic retry run, regardless of error identity; only success, an ineligible outcome, fresh input, cancellation, exhaustion, or model/session/runtime replacement ends it.
- Each distinct eligible failure selects a fallback level of `min(max(signature occurrences, ceil(streak position / 2)), cap)`: how many times its exact signature (provider, model, original error text) has appeared in the streak, floored by half its position in the streak. Non-adjacent repetitions count; a novel error deep in a streak is no longer free.
- Raise the fallback ladder from `[0, 30s, 60s, 120s]` to `[0, 30s, 60s, 120s, 180s, 240s, 300s]`; the cap increases from 120 to 300 seconds.
- Unchanged: duplicate-observation dedup, streak termination conditions, wait-source precedence (timed rule > `retry_after` > Devin hint > fallback), occurrence counting even when a higher-priority source supplies the wait, cancellation/countdown behavior. No new configuration, persistence, or retry loop.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `error-recovery`: redefine the repeated-error fallback from adjacent-identical counting to streak-aware hybrid counting, and extend the fallback ladder to a 300-second cap.

## Impact

Changes failure-streak state and level selection in `src/retry.ts`, regression coverage in `test/lifecycle.test.ts` (including one existing assertion whose expectation the new floor legitimately changes), and the fallback documentation in `README.md`. No changes to Pi settings, configuration format, provider APIs, or dependencies.
