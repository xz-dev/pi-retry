## Context

The extension observes a finalized assistant message in `message_end` and supplements Pi's backoff in `context`, when the failed message is absent from retry context but still at the tip of session history. Pending cooldowns are consumed at that boundary. A first failure with no selected wait leaves no pending cooldown, so the repeated-error streak cannot live only in the pending wait. See `proposal.md` for motivation and `specs/error-recovery/spec.md` for the timing contract.

## Goals / Non-Goals

**Goals:** Preserve the distinction between a finalized attempt and its error signature, and use the same native-retry boundary and timer for the new fallback.

**Non-Goals:** Changing Pi's retry policy, matching loosely related provider messages, or introducing a second timer, new settings, or persisted state.

## Decisions

1. **Track a small, run-local streak separately from the consumable wait.** Retain the last distinct eligible attempt's identity, session, provider, model, original error text, and a count that saturates at four. Reuse the existing finalized-attempt correlation for duplicate and context checks; use provider, model, and exact error text without the extension marker only for comparing two distinct failures. Counting by error text alone would treat a duplicate event as a new attempt; keeping state only with the wait would miss the first failure by design.
2. **Continue the streak only across Pi's automatic retry boundary.** At `context`, apply the existing session, branch, and failed-message checks to the previous attempt even when it selected no wait. Invalidate the streak on a rejected or aborted continuation. Reuse the existing reset paths for fresh input, session/tree changes, settlement, and shutdown, and discard the streak on an ineligible/non-error assistant result, model selection, or cancellation. This avoids inferring sequence ownership from matching text anywhere in the session history.
3. **Add a last-priority source, not a second cooldown.** Use the same ordinary waiting eligibility for all sources. Let the existing resolver pick a timed rule, `retry_after`, or a Devin hint before falling back to the streak interval; distinguish no value from explicit zero. An eligible attempt counts even when a higher-priority source supplies the wait. Send only the selected positive minimum through the existing monotonic deadline, abort handling, and countdown. Taking the maximum of hints and the fallback would break overrides; adding another timer would double-count native backoff.

## Risks / Trade-offs

- **Volatile provider text:** Request IDs or other changing text break a streak. Exact equality avoids conflating different faults; do not introduce provider-specific normalization for this change.
- **Duplicate events or stale retries:** A duplicated event can advance the schedule early, and an exhausted retry can leave stale state. Verify duplicate delivery even when no wait was selected, preservation across a real retry boundary, and clearing before unrelated work.
- **Native attempt budget:** A Pi host allowing only three retries reaches at most the 60-second fallback in one sequence. The extension does not modify that limit; exercise the capped behavior with a larger test budget and controlled time.

## Migration Plan

No migration is required. The streak exists only in memory; rolling back restores the previous timing policy without changing settings or session data.
