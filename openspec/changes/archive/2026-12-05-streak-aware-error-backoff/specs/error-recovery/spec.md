## REMOVED Requirements

### Requirement: Repeated eligible failures use a fallback minimum wait

**Reason**: replaced by streak-aware hybrid counting. Adjacency-based counting defeated the fallback exactly when it mattered — alternating or rotating provider errors never escalated — and the position floor plus extended ladder change the timing contract itself, so the old contract is rescinded rather than patched.

**Migration**: no configuration, persistence, or API migration is required; the behavior change is in-memory only and rolling back restores the previous timing policy. Automatic retry sequences with alternating errors back off sooner than before; sequences repeating one identical error escalate exactly as before through 120 seconds and then continue to 180, 240, and 300 seconds.

## ADDED Requirements

### Requirement: Streak-aware repeated-error fallback minimum wait

The extension SHALL count consecutive, distinct finalized assistant attempts that fail with an eligible ordinary retry error in the same automatic retry sequence, regardless of error identity; a different eligible failure SHALL continue the same streak rather than start a new one. Each failure's signature SHALL be its provider, model, and original error text, ignoring the extension's appended retry hint. Re-observing the same finalized attempt SHALL NOT advance the streak position or any signature count, nor extend its pending deadline. An ineligible failure or a successful response SHALL end the streak. Cancellation, terminal completion including retry exhaustion, fresh input, and model, session, or runtime replacement SHALL discard the streak. It SHALL NOT persist or carry over to unrelated continuations.

Within a streak, each distinct failure SHALL select a fallback level of `min(max(signature occurrences, ceil(streak position / 2)), ladder length)`, where signature occurrences is how many times that failure's signature has appeared in the streak including the current failure, and streak position is the count of distinct finalized eligible failures in the streak including the current one. Both counts SHALL advance even when a higher-priority source supplies the failure's wait. The fallback ladder SHALL be 0, 30, 60, 120, 180, 240, and 300 seconds for levels one through seven; level one therefore adds no extension wait, and level seven and each further failure SHALL select 300 seconds. When no higher-priority wait supplies a value, the selected level's seconds SHALL be the minimum interval before Pi's next eligible retry. Each interval SHALL be measured from the failure that selects it; elapsed native backoff counts toward it. The 300-second cap SHALL NOT shorten native backoff or any higher-priority wait. The fallback SHALL NOT grant retry eligibility or extra attempts, bypass existing exclusions or protections, or change cooldown cancellation and countdown behavior.

#### Scenario: Repeated gateway errors climb the ladder and stay at the cap

- **GIVEN** Pi's retry budget allows at least seven retries and no higher-priority wait applies
- **WHEN** eight distinct finalized attempts in one retry sequence report the same eligible `502` upstream authentication failure from the same provider and model
- **THEN** the first retry uses native timing alone and the next seven retries have fallback minimum intervals of 30, 60, 120, 180, 240, 300, and 300 seconds, respectively
- **AND** each interval starts at the corresponding finalized failure and includes elapsed native backoff

#### Scenario: Non-adjacent repetition counts toward the signature

- **GIVEN** no higher-priority wait applies
- **WHEN** one retry sequence fails with eligible errors in the order `A`, `B`, `A`, `B`, `A` for distinct signatures `A` and `B` from the same provider and model
- **THEN** the five retries select fallback minimum intervals of 0, 0, 30, 30, and 60 seconds, respectively

#### Scenario: A novel error deep in a streak is floored

- **GIVEN** no higher-priority wait applies
- **WHEN** one retry sequence fails with eligible errors in the order `A`, `A`, `B`
- **THEN** the three retries select fallback minimum intervals of 0, 30, and 30 seconds, respectively
- **AND** the first occurrence of `B` is not free even though `B` never appeared before

#### Scenario: Never-repeating errors escalate by position alone

- **GIVEN** no higher-priority wait applies and Pi's retry budget allows at least seven retries
- **WHEN** one retry sequence fails with seven pairwise distinct eligible errors
- **THEN** the retries select fallback minimum intervals of 0, 0, 30, 30, 60, 60, and 120 seconds, respectively

#### Scenario: Duplicate observations do not advance the schedule

- **GIVEN** an eligible first attempt fails and no higher-priority wait applies
- **WHEN** that same finalized attempt is observed again
- **THEN** it still adds no extension wait
- **AND** the next distinct identical failed attempt selects 30 seconds, not 60 seconds
- **AND** re-observing that second failure does not move the 30-second deadline

#### Scenario: Ending a retry sequence discards its streak

- **GIVEN** a sequence has reached a 30-second or longer fallback interval
- **WHEN** recovery succeeds, is cancelled, or exhausts Pi's retry budget
- **THEN** the old sequence grants no additional attempt and cannot delay unrelated work
- **AND** a fresh sequence's first identical failure has no fallback wait
