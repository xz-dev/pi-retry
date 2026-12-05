## Context

The extension observes finalized assistant errors in `message_end` and keeps run-local streak state in a `RetryFailure` object that lives outside the consumable cooldown (a first failure selects no wait, so the streak cannot live in the wait). Today `count` increments only when the previous failure was actually retried (`last.retrying`), in the same session, with identical provider, model, and exact original error text — adjacency is required. See `proposal.md` for motivation and `specs/error-recovery/spec.md` for the timing contract.

## Goals / Non-Goals

**Goals:** Count non-adjacent repetitions of an error signature within one automatic retry sequence; floor escalation by streak position so a novel error deep in a streak is not free; extend the ladder to a 300-second cap. Keep the change inside the existing counting block — no new timers, settings, or persistence.

**Non-Goals:** Provider-specific error-text normalization, changing Pi's retry policy or budget, changing dedup/cancellation/countdown mechanics, or any new configuration surface.

## Decisions

1. **Hybrid level formula: `min(max(signature occurrences, ceil(streak position / 2)), 7)`.** The signature half implements the user requirement — repetitions count wherever they appear in the streak, not just adjacently. The position floor plugs the two holes pure signature counting leaves open: a novel error at position 3+ of a streak no longer retries for free, and never-repeating rotations still escalate. Alternatives considered: pure signature counting (leaves both holes; a deeply broken provider rotating errors is hammered indefinitely) and pure streak-position counting (simplest — no map at all — but over-punishes genuinely independent one-off transient errors that happen to alternate). The halved floor (`ceil(position / 2)` rather than `position`) keeps the floor subordinate to genuine repetition: identical errors escalate strictly faster by signature count than by floor, so the repetition signal dominates whenever it exists. Both inputs are monotone non-decreasing within a streak, so selected intervals can never step backwards — a property worth preserving from the old saturating counter.

2. **Ladder `[0, 30, 60, 120, 180, 240, 300]` seconds.** The user chose doubling up to 120 and then linear +60 steps to the 300-second cap, rather than either a steeper `30/60/300` jump or a five-step `30/60/120/300` ladder. The saturation index simply extends to the new length; no other mechanic changes.

3. **Carry streak state as a shared map plus position on the failure chain.** Replace the scalar `count` on `RetryFailure` with `occurrences: Map<signature, number>` and `position: number`, passed *by reference* to the next failure while the streak continues. The map only grows within a streak, is never read again once its failure is superseded, and dies with `previous` on every existing reset path — so no reset path can forget to clear it, and no copying is needed. Signature keys join provider, model, and original error text. Memory is bounded by Pi's retry budget in practice and O(streak) in the worst case either way. Alternative considered: a closure-level map reset alongside `previous` everywhere — rejected because several independent assignment paths (`previous = undefined` in `message_end`, `context`, and `clear()`) would each have to remember a second variable.

4. **Streak continuation simplifies to the retry-chain test.** The continuation condition becomes `last?.retrying` in the same session — error identity, provider, and model drop out of the *continuation* test entirely, because they now live exclusively in the *signature*. A provider or model change mid-streak without a `model_select` event is just a new signature (occurrence count 1) while position continues; an explicit model selection still discards the whole streak through the existing event. This removes the old adjacency comparison rather than adding logic alongside it.

5. **Exact-text signatures stay.** The prior change deliberately chose exact equality over normalization ("volatile provider text" risk). The position floor is what makes keeping it acceptable: even when embedded noise (request ids, countdowns) prevents a recurring fault from chaining its signature, the streak position still escalates the wait. Introducing normalization would conflate genuinely different faults and is out of scope.

## Risks / Trade-offs

- **Intentional behavior reversal:** errors that previously reset the streak now continue it, and mid-streak novel errors gain a floored wait. This is the breaking spec change itself — the existing test `a change in error … starts a new fallback streak` is exactly the affected shape and its expectation changes from `[1s, 30s, 1s, 30s]` to `[1s, 30s, 30s, 30s]`; update it with a comment attributing the difference to the floor so the reversal is explicit rather than silent.
- **Volatile error text still caps signature chaining** → mitigated by the position floor as described in decision 5; no further action in this change.
- **Duplicate event delivery mutating counts** → the existing `sameFailure`/`assistantStarted` dedup guards the counting block before any map mutation; verify with the duplicate-observation test that neither position nor occurrences advance.
- **Slower escalation for perfect two-error alternation** (`A B A B…` reaches 60s at the fifth failure instead of never — still strictly better than the status quo, which never escalated at all) → accepted: repetition evidence is genuinely weaker when faults alternate, and the floor guarantees eventual escalation regardless.

## Migration Plan

No migration is required. Streak state is in-memory only and the configuration format is unchanged; rolling back restores the previous timing policy without touching settings or session data.
