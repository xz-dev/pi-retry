## MODIFIED Requirements

### Requirement: User waiting overrides server retry hints

For an eligible ordinary retry, the extension SHALL select the largest `waitMs` among matching timed user rules when any such rule matches. Otherwise, it SHALL use a valid top-level `retry_after` field from the JSON error body exposed by the provider, in seconds. Otherwise, it SHALL use a supported Devin free-model cooldown hint when present. If none of these sources supplies a value, it SHALL add no minimum interval beyond Pi's native timing. It SHALL NOT combine intervals selected from different sources by taking their sum or maximum. Classification-only strings, including built-ins, SHALL NOT count as waiting overrides. An extension exclude match SHALL prevent selection from any waiting source, including for errors that Pi independently retries.

Waiting eligibility SHALL require valid configuration, enabled file-backed Pi retry, and satisfaction of existing protections and both native and extension exclusions. Subject to those conditions, native recognition, `defaultRetry: true`, or an active include match SHALL establish eligibility. Changing `defaultRetry` to `false` SHALL NOT remove waiting support from otherwise eligible native-retryable errors. Rule matching and server-hint parsing SHALL continue to ignore the extension's appended classification hint while leaving that hint on the finalized message.

A top-level `retry_after` hint MUST be a finite, non-negative JSON number safely convertible to milliseconds; fractional seconds SHALL be rounded up to whole milliseconds. Numeric strings, negative or unusable numbers, malformed JSON, and prose mentioning `retry_after` SHALL NOT supply a `retry_after` hint. An explicit selected zero SHALL add no cooldown and SHALL NOT fall through to a lower-priority source. Server hints SHALL apply to otherwise eligible retries, including native-retryable errors and errors eligible only through the extension's default-on policy with no include match. The extension SHALL NOT infer hints from HTTP response headers or guess values from an unavailable JSON body.

#### Scenario: A shorter user wait overrides the server

- **GIVEN** a matching user rule specifies `waitMs: 10000` and the error body contains `"retry_after": 60`
- **WHEN** the eligible error is finalized
- **THEN** the selected minimum interval is 10 seconds, not 60 seconds

#### Scenario: A longer user wait overrides the server

- **GIVEN** a matching user rule specifies `waitMs: 60000` and the body contains `"retry_after": 10`
- **WHEN** the eligible error is finalized
- **THEN** the selected minimum interval is 60 seconds

#### Scenario: Multiple timed matches select the largest user value

- **GIVEN** matching rules specify 10000 and 60000 milliseconds and the body requests 120 seconds
- **WHEN** the eligible error is finalized
- **THEN** the selected interval is 60000 milliseconds regardless of rule order

#### Scenario: Explicit zero overrides a server hint

- **GIVEN** the largest matching user wait is zero and the body contains `"retry_after": 60`
- **WHEN** the eligible error is finalized
- **THEN** Pi's native delay remains unchanged and no extension cooldown applies

#### Scenario: A server hint needs no include match

- **GIVEN** Pi recognizes a 502 error as retryable, no extension exclusion matches, and no timed user rule matches
- **WHEN** the JSON body contains `"retry_after": 60`
- **THEN** the selected minimum interval is 60 seconds, whether no include rule or only classification-only strings match and regardless of `defaultRetry`

#### Scenario: Default-on eligibility can use a server hint without an include match

- **GIVEN** an otherwise eligible error is not native-retryable, matches no include rule, and `defaultRetry` is `true`
- **WHEN** its visible JSON body contains `"retry_after": 60`
- **THEN** the error receives the extension's retry hint and the selected minimum interval is 60 seconds
- **AND** the actual retry and its attempt budget remain controlled by Pi

#### Scenario: Invalid hints leave native timing unchanged

- **GIVEN** no timed rule matches and the error has no supported Devin hint
- **WHEN** `retry_after` is missing, a string, negative, unusable, or not part of a valid JSON body
- **THEN** no extension cooldown applies

#### Scenario: Convert fractional seconds and accept server zero

- **GIVEN** no timed rule matches
- **WHEN** the body supplies `"retry_after": 0.2501` or `"retry_after": 0`
- **THEN** the selected minimum interval is respectively 251 milliseconds or zero

#### Scenario: A user wait overrides both server hints

- **GIVEN** an otherwise eligible 429 contains a supported Devin reset in 17 minutes and a valid top-level `retry_after`
- **WHEN** a matching timed user rule selects 10 seconds or zero
- **THEN** it selects the user interval rather than either server hint

#### Scenario: A structured server hint precedes the Devin reset

- **GIVEN** an otherwise eligible 429 contains a supported Devin reset in 17 minutes and no timed user rule matches
- **WHEN** the body supplies a valid top-level `retry_after`, including zero
- **THEN** it selects that value instead of the Devin reset
- **AND** if `retry_after` is missing or invalid, it uses the Devin reset

## ADDED Requirements

### Requirement: Devin free-model cooldown hints

The extension SHALL accept a Devin text hint only from a visible, valid JSON error for HTTP 429 whose error object has code `model_cooldown` and identifies a Devin free-model rate limit. It SHALL support the error object both at the top level and as a direct `error` child. Devin identity MUST be established by the selected upstream text's Devin error prefix or an explicit Devin provider or namespaced model identifier. The same selected text MUST identify the failure as `Reached free model rate limit` and provide a supported `Your limit will reset in` duration. The extension SHALL select a usable `last_upstream_error` in preference to a usable `message`, and SHALL NOT combine fragments from different fields. `reset_seconds`, `reset_time`, and `resource_exhausted` alone MUST NOT supply a Devin deadline. This hint SHALL NOT establish retry eligibility or override existing exclusions or protected failure handling.

A supported duration SHALL contain non-negative integer hours, minutes, or seconds, using singular or plural forms, individually or in descending order without repeated units. The complete duration MUST be safely representable in milliseconds. Without a usable UTC clock, the resulting duration SHALL apply from observation of the finalized error. A usable clock SHALL be `HH:MM UTC`, optionally preceded by an English abbreviated month and day, with valid time and calendar components. The extension SHALL resolve an omitted date or year to the matching UTC occurrence closest to the deadline implied by the duration. An already elapsed cutoff SHALL NOT roll forward to another day or year. If the duration contains seconds and its projected deadline falls inside the selected UTC minute (inclusive of its start and exclusive of the next minute), the extension SHALL use that projected deadline to preserve second-level precision. Otherwise, it SHALL use the start of the selected UTC minute, even when the duration would imply a later minute. An elapsed deadline SHALL add no waiting.

#### Scenario: Wait for the reported Devin UTC cutoff

- **GIVEN** an eligible flat 429 `model_cooldown` reports `Your limit will reset in 17 minutes (at 04:16 UTC)` in its identified Devin `message` and no higher-priority wait applies
- **WHEN** the error is observed at `03:59:40 UTC` and Pi spends two seconds on backoff
- **THEN** the extension waits only until `04:16:00 UTC` before allowing the corresponding retry to reach the provider

#### Scenario: The gateway cooldown does not shorten the Devin wait

- **GIVEN** an eligible wrapped 429 `model_cooldown` contains `reset_seconds: 196` and its Devin `last_upstream_error` says `57 minutes (at 12:01 UTC)`
- **WHEN** the error is observed at `11:04 UTC` and no higher-priority wait applies
- **THEN** the extension uses `12:01 UTC` and not the gateway's 196-second cooldown
- **AND** it uses that upstream text even if `message` contains a different usable reset phrase

#### Scenario: A minute display does not truncate a seconds countdown

- **GIVEN** an eligible Devin cooldown says `24 seconds (at 13:31 UTC)` and no higher-priority wait applies
- **WHEN** the error is observed at `13:31:05 UTC`
- **THEN** the extension does not allow the corresponding retry to reach the provider before `13:31:29 UTC`

#### Scenario: A conflicting seconds countdown does not extend the UTC cutoff

- **GIVEN** an eligible Devin cooldown says `90 seconds (at 13:31 UTC)` and no higher-priority wait applies
- **WHEN** the error is observed at `13:30:50 UTC`
- **THEN** the extension uses `13:31:00 UTC`, not the relative projection of `13:32:20 UTC`

#### Scenario: Recognize the correct UTC day across midnight

- **GIVEN** the finalized error is observed on November 22 at `23:43 UTC` and no higher-priority wait applies
- **WHEN** an eligible Devin cooldown says `18 minutes (at 00:01 UTC)` or `18 minutes (at Nov 23 00:01 UTC)`
- **THEN** the extension uses November 23 at `00:01 UTC`

#### Scenario: Do not move a passed deadline to the next day

- **GIVEN** an eligible Devin cooldown says `17 minutes (at 04:16 UTC)` and no higher-priority wait applies
- **WHEN** the error is observed on November 28 at `04:17 UTC`
- **THEN** no extension cooldown applies; the retry is not deferred to November 29

#### Scenario: Use a valid duration without a valid UTC clock

- **GIVEN** no higher-priority wait applies
- **WHEN** an eligible Devin cooldown says `Your limit will reset in 1 hour 48 minutes` with no clock or with an invalid clock
- **THEN** the minimum interval is 108 minutes from observation of the finalized error

#### Scenario: Do not guess from unrelated or malformed errors

- **GIVEN** no higher-priority wait applies
- **WHEN** the response is an ordinary capacity 429, a protected weekly quota failure, a non-Devin cooldown, a Devin cooldown with only gateway timer fields, or a malformed or unavailable error body
- **THEN** the extension does not add a Devin cooldown
