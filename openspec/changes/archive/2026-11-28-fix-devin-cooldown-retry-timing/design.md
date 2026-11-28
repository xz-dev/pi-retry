## Context

See [proposal.md](proposal.md#why) for the incident and [the delta spec](specs/error-recovery/spec.md) for the behavior contract. In `src/retry.ts`, `devinResetWaitMs` already resolves a UTC minute and computes a relative projection. It currently uses the start of the minute when that projection cannot refine it. `message_end` records a wait for one finalized failure; the corresponding `context` hook counts down the remainder on a monotonic clock before Pi sends its retry.

## Goals / Non-Goals

**Goals:**
- Make the cutoff deterministic at the start and end of a UTC minute and preserve useful second-level precision.
- Give each new failure its own deadline without re-anchoring the same failure.

**Non-Goals:**
- No new timer, retry loop, retry-budget changes, clock format, gateway fields, or provider request to discover quota state.
- Keep existing wait-source precedence, eligibility and protection gates, and cancellation semantics.

## Decisions

### Use the reported minute as a window, not an instant

Keep the parser and UTC date selection. Let `T` be the start of the resolved UTC minute, `E` its exclusive end (`T + 60 seconds`), `now` the observation time, and `R` the observation time plus the parsed duration. Select the first applicable row:

| Condition | Deadline |
| --- | --- |
| No usable clock, or `now >= E` | `R` |
| The duration includes seconds, and `now` or `R` is in `[T, E)` | `R` |
| Otherwise | `E` |

For example, `16 seconds (at 08:01 UTC)` received at `08:00:50` selects `08:01:06`; at `08:01:50` it selects `08:02:06`; at `08:02:00` it selects `08:02:16`. For minute-only `1 minute (at 06:16 UTC)`, a failure observed during `06:16` selects `06:17:00`; a new failure observed at `06:17:05` selects `06:18:05`. A contradictory seconds estimate received before the displayed minute and not landing in it does not extend the conservative boundary (retain the existing clock preference in that case). One minute of padding on every hint would ignore useful seconds precision; treating every seconds estimate as a lower bound would also change the earlier conflicting-hints case.

### Anchor the choice to the first observation of an attempt

Convert the selected deadline to an interval relative to the error observation and keep the existing monotonic wait and attempt identity. Reuse pending failure identity to retain the original selection when that failure is seen again, including when a duplicate spans `E`. Check the existing lifecycle with a regression case before adding bookkeeping; only change it if the test shows the original deadline can move or be cleared. A new error with the same text is not a duplicate. Do not share a cooldown across attempts by caching the error text, or re-run deadline selection at the `context` boundary: either would mis-handle a fresh countdown or move an existing deadline.

## Risks / Trade-offs

- The provider does not promise that the next minute is clear → Treat the boundary as a conservative first retry, not proof of recovery. A subsequent eligible error contributes its own duration; Pi's existing attempt budget still caps retries.
- A minute-only hint can now add up to 60 seconds compared with its previous UTC cutoff → Leave configured `waitMs` and valid top-level `retry_after` untouched, and preserve seconds when they are useful.
- A long context wait can still trigger Pi's slow-hook warning → Leave diagnostics unchanged. This change targets request timing, not the warning.

## Migration Plan

No configuration or state migration is needed. Existing overrides still take precedence; downgrading restores the previous Devin minute-start rule.
