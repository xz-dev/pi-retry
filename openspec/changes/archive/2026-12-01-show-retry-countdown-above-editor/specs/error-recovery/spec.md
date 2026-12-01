## MODIFIED Requirements

### Requirement: Transient cooldown status

When pi-retry is actually awaiting a positive cooldown remainder in an interactive session, it SHALL show one transient countdown line above the input editor instead of a footer status. The line SHALL show minutes and seconds (`MM:SS`, with at least two digits for minutes and exactly two for seconds), rounded up to a whole second, and indicate that Esc cancels the retry. It SHALL update once per second while waiting and SHALL NOT display `00:00`. The extension SHALL promptly clear its own line on completion, cancellation, or invalidation and SHALL NOT show it again for the ended wait. It SHALL NOT replace Pi's native countdown, add status messages to model context, or require a UI for correct non-interactive waiting.

#### Scenario: Show only actual supplementary waiting

- **WHEN** Pi finishes native backoff and a positive cooldown remainder remains
- **THEN** the interactive session immediately shows the additional-wait countdown above the editor until the remainder completes, is canceled, or is invalidated
- **AND** a retry needing no supplementary wait shows no extension countdown

#### Scenario: Refresh across a minute boundary

- **GIVEN** pi-retry is actively awaiting a cooldown remainder of 60 seconds in an interactive session
- **WHEN** one second elapses and the wait is still active
- **THEN** the line changes from `01:00` to `00:59` without a duplicate pi-retry status in the footer

#### Scenario: Clear instead of displaying zero

- **GIVEN** an interactive cooldown has less than one second remaining
- **THEN** any countdown value displayed during that positive remainder is `00:01`
- **WHEN** the wait finishes
- **THEN** the line disappears without showing `00:00`

#### Scenario: Cancel or invalidate an active countdown

- **GIVEN** the supplementary countdown is visible
- **WHEN** the user presses Esc or the active wait is invalidated by a session switch, runtime reload, or shutdown
- **THEN** the line is cleared and no later refresh brings it back for that wait

#### Scenario: Waiting works without a terminal

- **WHEN** the same eligible retry occurs in a non-interactive session
- **THEN** the minimum interval and cancellation behavior remain effective without a terminal UI
