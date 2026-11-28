## MODIFIED Requirements

### Requirement: Devin free-model cooldown hints

The extension SHALL accept a Devin text hint only from a visible, valid JSON error for HTTP 429 whose error object has code `model_cooldown` and identifies a Devin free-model rate limit. It SHALL support the error object both at the top level and as a direct `error` child. Devin identity MUST be established by the selected upstream text's Devin error prefix or an explicit Devin provider or namespaced model identifier. The same selected text MUST identify the failure as `Reached free model rate limit` and provide a supported `Your limit will reset in` duration. The extension SHALL select a usable `last_upstream_error` in preference to a usable `message`, and SHALL NOT combine fragments from different fields. `reset_seconds`, `reset_time`, and `resource_exhausted` alone MUST NOT supply a Devin deadline. This hint SHALL NOT establish retry eligibility or override existing exclusions or protected failure handling.

A supported duration SHALL contain non-negative integer hours, minutes, or seconds, using singular or plural forms, individually or in descending order without repeated units. The complete duration MUST be safely representable in milliseconds. A usable clock SHALL be `HH:MM UTC`, optionally preceded by an English abbreviated month and day, with valid time and calendar components. The extension SHALL resolve an omitted date or year to the matching UTC occurrence closest to the deadline implied by the duration.

If the clock is unusable or the selected UTC minute has already ended at observation of the finalized eligible failure, the extension SHALL use the reported duration from that observation. It SHALL NOT move an ended minute to a later day or year. Otherwise, if the duration contains seconds and either the error observation or the relative deadline falls within the selected UTC minute (inclusive of its start and exclusive of the next minute), the extension SHALL use the relative deadline. A seconds countdown observed during that minute SHALL NOT be shortened to the next whole minute. In all other cases before the selected minute has ended, the extension SHALL use the start of the following UTC minute as the minimum deadline, without imposing a later conflicting relative projection. Re-observing the same finalized failure SHALL NOT restart a relative wait or switch an already selected clock deadline to a new relative wait. A newly finalized failure SHALL be evaluated independently.

#### Scenario: Wait for the reported Devin UTC cutoff

- **GIVEN** an eligible flat 429 `model_cooldown` reports `Your limit will reset in 17 minutes (at 04:16 UTC)` in its identified Devin `message` and no higher-priority wait applies
- **WHEN** the error is observed at `03:59:40 UTC` and Pi spends two seconds on backoff
- **THEN** the deadline is `04:17:00 UTC`, with Pi's elapsed backoff counted toward it

#### Scenario: The gateway cooldown does not shorten the Devin wait

- **GIVEN** an eligible wrapped 429 `model_cooldown` contains `reset_seconds: 196` and its Devin `last_upstream_error` says `57 minutes (at 12:01 UTC)`
- **WHEN** the error is observed at `11:04 UTC` and no higher-priority wait applies
- **THEN** the extension uses `12:02:00 UTC` and not the gateway's 196-second cooldown
- **AND** it uses that upstream text even if `message` contains a different usable reset phrase

#### Scenario: A minute display does not truncate a seconds countdown

- **GIVEN** an eligible Devin cooldown says `24 seconds (at 13:31 UTC)` and no higher-priority wait applies
- **WHEN** the error is observed at `13:31:05 UTC`
- **THEN** the extension selects `13:31:29 UTC`, not `13:31:00 UTC` or `13:32:00 UTC`

#### Scenario: Use a seconds countdown that reaches the reported minute

- **GIVEN** an eligible Devin cooldown says `16 seconds (at 08:01 UTC)` and no higher-priority wait applies
- **WHEN** the error is observed at `08:00:50 UTC`
- **THEN** the extension selects `08:01:06 UTC` without adding a whole-minute buffer

#### Scenario: Honor a seconds countdown received during the displayed minute

- **GIVEN** an eligible Devin cooldown says `16 seconds (at 08:01 UTC)` and no higher-priority wait applies
- **WHEN** the error is observed at `08:01:50 UTC`
- **THEN** the extension selects `08:02:06 UTC` and does not truncate the wait to `08:02:00 UTC`

#### Scenario: A conflicting seconds countdown does not extend the UTC cutoff

- **GIVEN** an eligible Devin cooldown says `90 seconds (at 13:31 UTC)` and no higher-priority wait applies
- **WHEN** the error is observed at `13:30:50 UTC`
- **THEN** the extension uses `13:32:00 UTC`, not the relative projection of `13:32:20 UTC`

#### Scenario: Recognize the correct UTC day across midnight

- **GIVEN** the finalized error is observed on November 22 at `23:43 UTC` and no higher-priority wait applies
- **WHEN** an eligible Devin cooldown says `18 minutes (at 00:01 UTC)` or `18 minutes (at Nov 23 00:01 UTC)`
- **THEN** the extension uses November 23 at `00:02 UTC`

#### Scenario: Do not move a passed deadline to the next day

- **GIVEN** an eligible Devin cooldown says `17 minutes (at 04:16 UTC)` and no higher-priority wait applies
- **WHEN** the error is first observed on November 28 at `04:17 UTC`
- **THEN** the extension uses `04:34 UTC` on November 28, not zero wait or November 29

#### Scenario: A new failure after the minute starts a new countdown

- **GIVEN** an eligible Devin cooldown says `1 minute (at 06:16 UTC)` at `06:16:30 UTC` and no higher-priority wait applies
- **WHEN** the retry at or after `06:17:00 UTC` fails again at `06:17:05 UTC` with the same hint
- **THEN** the next eligible native retry uses `06:18:05 UTC`
- **AND** re-observing either finalized failure does not extend its selected deadline

#### Scenario: Use a seconds countdown after the minute ends

- **GIVEN** an eligible Devin cooldown says `16 seconds (at 08:01 UTC)` and no higher-priority wait applies
- **WHEN** the error is first observed at `08:02:00 UTC`
- **THEN** the extension selects `08:02:16 UTC`, not immediate retry or another day

#### Scenario: Use a valid duration without a valid UTC clock

- **GIVEN** no higher-priority wait applies
- **WHEN** an eligible Devin cooldown says `Your limit will reset in 1 hour 48 minutes` with no clock or with an invalid clock
- **THEN** the minimum interval is 108 minutes from observation of the finalized error

#### Scenario: Do not guess from unrelated or malformed errors

- **GIVEN** no higher-priority wait applies
- **WHEN** the response is an ordinary capacity 429, a protected weekly quota failure, a non-Devin cooldown, a Devin cooldown with only gateway timer fields, or a malformed or unavailable error body
- **THEN** the extension does not add a Devin cooldown
