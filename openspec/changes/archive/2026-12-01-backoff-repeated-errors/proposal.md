## Why

An eligible gateway failure can recur unchanged on successive Pi attempts, as with the reported `502` / `upstream_error` saying `Upstream authentication failed, please contact administrator`. With no configured or server-provided wait, those attempts follow only Pi's native timing; a longer fallback spaces out repeated requests without claiming to repair upstream authentication.

## What Changes

- Apply a fallback minimum interval after the second consecutive identical eligible failure in the same automatic retry run: 30 seconds, then 60 seconds, then 120 seconds for every further identical failure.
- Keep the first failure on the existing timing rules. Count distinct finalized attempts, not duplicate observations of one attempt, and reset the streak when the error changes or the run ends or is replaced.
- Preserve timed user overrides, `retry_after`, and Devin cooldown precedence, including explicit zero. Count elapsed native backoff toward the selected minimum and reuse the existing cancellation and countdown behavior.
- Keep eligibility, exclusions, and attempt limits unchanged. No new configuration, persistence, or retry loop.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `error-recovery`: Add a fallback wait for consecutive identical eligible failures while retaining the existing wait-source precedence and Pi's retry ownership.

## Impact

Changes retry-wait selection and lifecycle state in `src/retry.ts`, with regression coverage and README updates. No changes to Pi settings, configuration format, provider APIs, or dependencies.
