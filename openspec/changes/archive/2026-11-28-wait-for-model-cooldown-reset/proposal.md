## Why

Pi already retries Devin free-model rate-limit failures, but when the reset is only described in the error message, its normal backoff can send every retry before the model is available. The Devin reset in the message can be much later than the gateway's own cooldown; one reported response contained both `reset_seconds: 196` and an upstream reset at `12:01 UTC`, 57 minutes away.

## What Changes

- Use the confirmed Devin free-model reset as an additional waiting source for eligible HTTP 429 `model_cooldown` errors, whether the gateway presents the error object directly or under `error`.
- Support the observed UTC clock formats and relative seconds, minutes, hours, and combinations. Use a valid relative duration when no usable clock is provided.
- Preserve precedence: matching user `waitMs`, valid top-level `retry_after`, Devin reset text, then native timing alone. Do not use the gateway's `reset_seconds` or `reset_time` as the Devin deadline.
- Leave retry eligibility, exclusions, quota/billing protections, Pi's retry budget, and cancellation unchanged. Do not add another retry loop, probe the provider, or switch models.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `error-recovery`: Use the reset text in a recognized Devin free-model cooldown as a fallback minimum interval for the corresponding native retry.

## Impact

- `src/retry.ts`: Parse the additional hint at the existing wait-selection seam and reuse the cancellable wait.
- `test/retry.test.ts`, `test/lifecycle.test.ts`, and `README.md`: Specify the observed formats and verify/document delay selection and request timing.
- No new configuration, runtime dependency, or Pi API requirement.
