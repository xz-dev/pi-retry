## ADDED Requirements

### Requirement: Repeated eligible failures use a fallback minimum wait

The extension SHALL count consecutive, distinct finalized assistant attempts that fail with an eligible ordinary retry error in the same automatic retry sequence. Failures SHALL match only when their provider, model, and original error text are identical, ignoring the extension's appended retry hint. Re-observing the same finalized attempt SHALL NOT advance the streak or extend its pending deadline. A different eligible failure SHALL start a new streak at one; an ineligible failure or a successful response SHALL end the streak. Cancellation, terminal completion including retry exhaustion, fresh input, and model, session, or runtime replacement SHALL discard the streak. It SHALL NOT persist or carry over to unrelated continuations.

When no higher-priority wait supplies a value, the first failure in the streak SHALL add no extension wait. The second, third, and fourth distinct matching failures SHALL respectively select 30, 60, and 120 seconds as the minimum interval before Pi's next eligible retry. The fifth and each further matching failure SHALL select 120 seconds. Each interval SHALL be measured from the failure that selects it; elapsed native backoff counts toward it. The 120-second cap SHALL NOT shorten native backoff or any higher-priority wait. The fallback SHALL NOT grant retry eligibility or extra attempts, bypass existing exclusions or protections, or change cooldown cancellation and countdown behavior.

#### Scenario: Repeated gateway errors reach and stay at the cap

- **GIVEN** Pi's retry budget allows at least five retries and no higher-priority wait applies
- **WHEN** five distinct finalized attempts in one retry sequence report the same eligible `502` upstream authentication failure from the same provider and model
- **THEN** the first retry uses native timing alone and the next four retries have fallback minimum intervals of 30, 60, 120, and 120 seconds, respectively
- **AND** each interval starts at the corresponding finalized failure and includes elapsed native backoff

#### Scenario: Duplicate observations do not advance the schedule

- **GIVEN** an eligible first attempt fails and no higher-priority wait applies
- **WHEN** that same finalized attempt is observed again
- **THEN** it still adds no extension wait
- **AND** the next distinct identical failed attempt selects 30 seconds, not 60 seconds
- **AND** re-observing that second failure does not move the 30-second deadline

#### Scenario: A different error starts a new streak

- **GIVEN** an eligible failure has repeated and no higher-priority wait applies
- **WHEN** the next attempt fails with different original error text
- **THEN** that different failure adds no fallback wait
- **AND** its next consecutive identical failure selects 30 seconds

#### Scenario: Ending a retry sequence discards its streak

- **GIVEN** a sequence has reached a 30-second or longer fallback interval
- **WHEN** recovery succeeds, is cancelled, or exhausts Pi's retry budget
- **THEN** the old sequence grants no additional attempt and cannot delay unrelated work
- **AND** a fresh sequence's first identical failure has no fallback wait

## MODIFIED Requirements

### Requirement: User waiting overrides server retry hints

For an eligible ordinary retry, the extension SHALL select the largest `waitMs` among matching timed user rules when any such rule matches. Otherwise, it SHALL use a valid top-level `retry_after` field from the JSON error body exposed by the provider, in seconds. Otherwise, it SHALL use a supported Devin free-model cooldown hint when present. Otherwise, it SHALL use the fallback minimum interval for repeated eligible failures when applicable. If none of these sources supplies a value, it SHALL add no minimum interval beyond Pi's native timing. It SHALL NOT combine intervals selected from different sources by taking their sum or maximum. Classification-only strings, including built-ins, SHALL NOT count as waiting overrides. An extension exclude match SHALL prevent selection from any waiting source, including for errors that Pi independently retries.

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

- **GIVEN** no timed rule matches, the error has no supported Devin hint, and no repeated-failure fallback applies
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

#### Scenario: An existing wait source takes precedence over the fallback

- **GIVEN** an eligible streak would otherwise select a fallback interval
- **WHEN** an existing timed user rule, valid `retry_after`, or supported Devin hint supplies the highest-priority value
- **THEN** the extension selects that value even when it is shorter or longer than the fallback
- **AND** a selected zero adds no extension wait

#### Scenario: An unusable hint does not block the fallback

- **GIVEN** the second consecutive identical eligible failure has no matching timed rule or supported Devin hint
- **WHEN** its `retry_after` is absent or unusable
- **THEN** the extension selects the 30-second fallback interval
