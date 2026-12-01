## Context

See `proposal.md` for motivation and `specs/error-recovery/spec.md` for the display contract. In `src/retry.ts`, the native retry reaches the extension's `context` hook after Pi's backoff. That hook already computes the positive remainder from a monotonic clock, waits with an abort signal, and clears the footer status on exit. This change adds periodic UI work to that lifecycle without changing what the hook waits for.

## Goals / Non-Goals

**Goals:**
- Reuse Pi's extension widget API and keep the countdown scoped to the existing active wait.
- Keep the wait deadline and cancellation authoritative even if a render is late or the UI is torn down.

**Non-Goals:**
- No editor replacement, shared package with pi-continuity, custom keybinding, or changes to native retry handling.

## Decisions

1. **Use a single `pi-retry` widget with explicit `aboveEditor` placement.** Use `ctx.ui.setWidget` with one line, following pi-continuity's presentation pattern but not importing its implementation. Replace the existing `setStatus` call; the footer cannot convey the requested placement and a custom editor would take over an unrelated surface. Only create presentation resources when `ctx.hasUI` is true.
2. **Read the existing remainder for every refresh.** Round positive milliseconds up to whole seconds, split into minutes and seconds, and pad without wrapping at 60 minutes. Paint immediately, then refresh at whole-second boundaries using the current remainder (display only). Deriving each value from the same monotonic deadline avoids drift or replaying missed ticks after a delayed render. Leave the abortable wait independent rather than turning it into a sequence of UI ticks.
3. **Give the active wait one idempotent cleanup path.** On abort, invalidation, or final exit, stop refreshes before clearing the widget. A refresh must not paint or reschedule for an aborted or superseded wait. Suppress presentation failures as the footer code does today; neither rendering nor teardown may change retry behavior. Relying only on the finalizer would leave the display exposed to late refreshes during cancellation.

## Risks / Trade-offs

- **A late callback could recreate a stale line.** Guard refreshes against the active wait and clear the pending timer before removing the widget.
- **Real-clock tests can be flaky at a minute boundary.** Verify formatting and refresh transitions with a controlled clock or timer; use the existing lifecycle harness for widget ownership, cleanup, and request behavior.

## Migration Plan

No data or settings migration. Rolling back the presentation change restores the previous footer status without changing cooldown timing or state.
