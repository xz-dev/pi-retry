# Error Recovery Specification

## Purpose

Provide predictable recovery hints for provider errors that Pi does not already classify, with useful built-in rules and explicit user control while leaving retry and compaction execution to Pi.

## Requirements

### Requirement: Global configuration lifecycle

The extension SHALL read recovery configuration from `$PI_CODING_AGENT_DIR/pi-retry.json`, normally `~/.pi/agent/pi-retry.json`, when the extension loads. It SHALL NOT load project-local recovery rules or rewrite the user's configuration file. A reload or restart SHALL be required to apply subsequent configuration-file changes.

#### Scenario: Configuration changes take effect on reload

- **GIVEN** the extension has loaded its global recovery configuration
- **WHEN** the user edits that configuration file
- **THEN** the active rule sets remain unchanged until the extension reloads or Pi restarts
- **AND** the next load uses the updated global configuration

### Requirement: Built-in recovery rules

The extension SHALL provide the following built-in rule sets without requiring a configuration file. These strings SHALL be shipped with the extension rather than obtained from a maintainer's local files:

| Rule set | Literal substring |
| --- | --- |
| include | `OpenAI API error (520): 520 status code (no body)` |
| include | `OpenAI API error (522): 522 status code (no body)` |
| include | `OpenAI API error (530): 530 status code (no body)` |
| include | `unknown certificate verification error` |
| include | `upstream_error: Upstream request failed` |
| include | `Upstream stream failed before completion.` |
| include | `stream disconnected before completion` |
| include | `Service temporarily unavailable due to resource pressure. Retry shortly.` |
| include | `Upstream service temporarily unavailable` |
| include | `are cooling down (reset after 5s)` |
| include | `Responses WebSocket closed (1006): Connection ended` |
| include | `Connection error.` |
| include | `unexpected EOF.` |
| compact | `Reduce the prompt or route to a model with a larger input limit` |

Built-in matches SHALL remain subject to the recovery eligibility, precedence, and protection requirements below; inclusion in this table does not force a second classification of an error Pi already recognizes.

#### Scenario: No configuration file

- **WHEN** the extension loads without a global recovery configuration file
- **THEN** all 13 built-in include rules and the built-in compact rule are available
- **AND** no configuration file is created

#### Scenario: Empty configuration object

- **WHEN** the extension loads `{}` as its global recovery configuration
- **THEN** the same built-in rule sets are available as when no configuration file exists

### Requirement: User rules append by default

The configuration SHALL accept an optional `include` array whose entries are strings or objects containing `match` and `waitMs`, and an optional `compact` array of strings. An include string SHALL specify classification only. An include object SHALL use `match` for the same classification and explicitly configure a minimum waiting interval in milliseconds. Unless `clearDefaults` is `true`, supplied entries SHALL append to the corresponding built-in list. An omitted array or an empty array SHALL add no rules and SHALL NOT remove defaults. Adding rules to one list SHALL NOT change the other list. Existing built-in entries SHALL NOT acquire implicit waiting overrides.

#### Scenario: Add a retry rule without losing built-in recovery

- **WHEN** the configuration is `{ "include": ["custom transient error"] }`
- **THEN** retry matching includes both the built-in include rules and `custom transient error`
- **AND** the built-in compact rule remains available

#### Scenario: Configure only compaction rules

- **WHEN** the configuration is `{ "compact": ["custom input overflow"] }`
- **THEN** compact matching includes both the built-in compact rule and `custom input overflow`
- **AND** all built-in include rules remain available

#### Scenario: Empty arrays and explicit false preserve defaults

- **WHEN** the configuration is `{ "clearDefaults": false, "include": [], "compact": [] }`
- **THEN** both built-in rule sets remain available

#### Scenario: Mix classification-only and timed rules

- **WHEN** the configuration contains `"custom transient error"` and `{ "match": "API error (502)", "waitMs": 60000 }` in `include`
- **THEN** both entries participate in retry classification
- **AND** only the object entry explicitly selects a configured waiting interval

### Requirement: Extension-local default retry policy

The configuration SHALL accept optional boolean `defaultRetry`, defaulting to `true`. After the existing recovery protections and extension exclusions are satisfied, pi-retry SHALL allow additional ordinary retry classification when `defaultRetry` is `true` or an active include rule matches. With `defaultRetry: false`, an active include match SHALL be required for additional classification. Existing built-in include rules SHALL remain active unless cleared; they SHALL NOT be converted into exclude rules.

This policy SHALL govern only pi-retry's additional classification. It SHALL NOT enable disabled Pi retry, suppress Pi's native retry classifications, change Pi settings, or grant additional attempts. The extension SHALL retain the existing global configuration load/reload lifecycle without creating or rewriting configuration files.

#### Scenario: Default-on behavior without configuration

- **GIVEN** Pi retry is enabled and a finalized ordinary assistant error is not native-retryable, protected, a context overflow, or a compact-rule match
- **WHEN** pi-retry loads with no configuration file or with `{}` and the error matches no include rule
- **THEN** pi-retry adds its retry hint while preserving the original error text
- **AND** Pi decides whether to retry within its existing policy and attempt budget
- **AND** no configuration file is created

#### Scenario: Explicit default-on behavior with no include rules

- **GIVEN** the configuration is `{ "defaultRetry": true, "clearDefaults": true, "include": [], "exclude": [] }`
- **WHEN** an otherwise eligible non-native-retryable ordinary error is finalized
- **THEN** pi-retry adds its ordinary retry hint without requiring an include match

#### Scenario: Default-off mode requires an include match for additional classification

- **GIVEN** the configuration is `{ "defaultRetry": false, "clearDefaults": true, "include": ["custom gateway failure"] }`
- **WHEN** an otherwise eligible non-native-retryable error is finalized
- **THEN** pi-retry adds a retry hint only if the error contains `custom gateway failure`
- **AND** an unmatched non-native-retryable error receives no extension-added wait

#### Scenario: Default-off mode retains built-in include rules

- **GIVEN** the configuration is `{ "defaultRetry": false }`
- **WHEN** an otherwise eligible error matches an existing built-in include rule
- **THEN** that rule remains available for pi-retry's additional classification
- **AND** no built-in include rule has become an exclusion

#### Scenario: Default-off mode leaves native retry and waiting support intact

- **GIVEN** the configuration is `{ "defaultRetry": false, "clearDefaults": true }`
- **WHEN** a non-excluded, otherwise eligible error is already native-retryable and contains a valid visible JSON `retry_after` hint
- **THEN** pi-retry adds no classification hint and does not prevent Pi's retry
- **AND** its existing server-derived minimum-wait behavior remains available

### Requirement: Extension-local retry exclusions

The configuration SHALL accept optional `exclude` as an array of strings, defaulting to an empty list. An active exclude match SHALL take precedence over include matches and `defaultRetry` for ordinary retry behavior. It SHALL suppress both additional retry classification and every extension-added waiting source for that error, including timed include rules and server hints. Matching SHALL use the original provider error text, not pi-retry's appended classification hint.

An exclusion SHALL NOT veto Pi's native retries, change the original failure into success or cancellation, change Pi settings, or control provider-internal retries. Ordinary retry exclusions and `defaultRetry` SHALL NOT alter the independent compact-rule path or weaken protected-error handling.

#### Scenario: Exclude overrides the default-on policy

- **GIVEN** the configuration is `{ "exclude": ["custom gateway failure"] }`
- **WHEN** an otherwise eligible non-native-retryable error contains `custom gateway failure`
- **THEN** pi-retry leaves the error unchanged and adds no ordinary retry hint or cooldown

#### Scenario: Exclude overrides a matching timed include in either mode

- **GIVEN** include contains `{ "match": "custom gateway failure", "waitMs": 60000 }` and exclude contains `custom gateway failure`
- **WHEN** a matching error with a visible JSON `retry_after` hint is finalized under either value of `defaultRetry`
- **THEN** pi-retry adds neither a retry hint nor a cooldown from either waiting source
- **AND** array order does not change this decision

#### Scenario: Exclude leaves native retries running without extension waiting

- **GIVEN** exclude contains `service unavailable` and Pi recognizes `503 service unavailable` as retryable
- **WHEN** that error is finalized, even if a timed include rule or valid server hint would otherwise select a wait
- **THEN** pi-retry preserves the original failure and adds no retry hint or cooldown
- **AND** Pi remains free to retry using its own attempt budget and backoff

#### Scenario: Retry exclusions do not suppress compaction

- **GIVEN** an otherwise eligible overflow error matches both compact and exclude rules
- **WHEN** the finalized error is processed with `defaultRetry: false`
- **THEN** the compact-rule normalization still makes it recognizable as context overflow
- **AND** no ordinary retry hint or cooldown is added

#### Scenario: A synthetic retry hint does not create an exclude match

- **GIVEN** exclude contains `provider returned error`, which is absent from the original provider error but present in pi-retry's appended hint
- **AND** the original failure is otherwise eligible for a server-derived cooldown
- **WHEN** the classified failure is evaluated for waiting
- **THEN** the generated hint does not cause exclusion or suppress that cooldown
- **AND** the hint on the finalized message remains available to Pi

### Requirement: Explicit clearing of both default rule sets

The configuration SHALL accept optional boolean `clearDefaults`, defaulting to `false`. When it is `true`, the extension SHALL omit both built-in lists before adding user entries. Omitted include and compact arrays SHALL then contribute empty lists. Clearing defaults SHALL NOT change `defaultRetry`, remove user-supplied exclude rules, disable protected-error checks, or disable or reconfigure Pi's native retry or compaction policies.

#### Scenario: Replace defaults with user rules

- **WHEN** the configuration is `{ "defaultRetry": false, "clearDefaults": true, "include": ["custom transient error"], "compact": ["custom input overflow"] }`
- **THEN** only the supplied user rules are available for pi-retry's additional classification
- **AND** none of the built-in rules are retained implicitly

#### Scenario: Disable all additional classification

- **WHEN** the configuration is `{ "defaultRetry": false, "clearDefaults": true }`
- **THEN** pi-retry adds no retry or compact classifications
- **AND** Pi's native recovery behavior remains unaffected
- **AND** server-derived waiting for otherwise eligible native retries remains available

#### Scenario: Clearing lists alone retains the new default policy

- **GIVEN** the configuration is `{ "clearDefaults": true }`
- **WHEN** an otherwise eligible non-native-retryable ordinary error is finalized
- **THEN** pi-retry adds a retry hint through the default-on policy even though both built-in lists are empty

#### Scenario: Clearing defaults preserves user exclusions

- **GIVEN** the configuration is `{ "clearDefaults": true, "exclude": ["custom gateway failure"] }`
- **WHEN** an ordinary error contains `custom gateway failure`
- **THEN** the user exclusion still suppresses pi-retry's additional classification and waiting

### Requirement: Literal matching and fail-closed validation

The extension SHALL trim include strings, include-object `match` strings, exclude strings, and compact strings; ignore otherwise valid entries with blank match strings; and match nonblank strings as case-insensitive literal substrings rather than regular expressions. The configuration root MUST be a JSON object. A supplied `include` MUST be an array of strings or objects with a string `match` and a non-negative safe-integer `waitMs`. Both object fields MUST be present. Supplied `exclude` and `compact` values MUST be arrays containing only strings. Supplied `defaultRetry`, `foreverRetry`, and `clearDefaults` values MUST be booleans. Omitted `defaultRetry` SHALL resolve to `true`; omitted `foreverRetry` SHALL resolve to `true`; an omitted exclude array SHALL resolve to an empty list. Unrecognized object properties SHALL have no effect.

Invalid JSON, invalid recognized values, or an error reading an existing configuration SHALL disable all extension-added classification, including default-on classification and compaction normalization, and all extension-added waiting without breaking Pi. The extension SHALL NOT silently fall back to built-in rules or partially apply valid fields from an invalid configuration. Invalid server-provided retry hints SHALL NOT invalidate otherwise valid user configuration.

#### Scenario: Normalize supplied strings

- **GIVEN** the configuration is `{ "defaultRetry": false, "clearDefaults": true, "include": ["  ", " TRANSIENT.FAILURE "] }`
- **WHEN** a finalized assistant error contains `transient.failure`
- **THEN** the nonblank user rule matches
- **AND** that same rule does not match `transientXfailure`

#### Scenario: Normalize exclude strings without regular expressions

- **GIVEN** the configuration contains `"exclude": ["  ", " TERMINAL.FAILURE ", "*"]`
- **WHEN** an ordinary error is finalized
- **THEN** `terminal.failure` matches the nonblank exclusion but `terminalXfailure` does not
- **AND** the blank entry matches nothing and `*` matches only a literal asterisk

#### Scenario: Reject malformed recognized values

- **WHEN** the configuration is any of `null`, `[]`, `{ "include": [520] }`, `{ "compact": null }`, or `{ "clearDefaults": "false" }`
- **THEN** all extension-added classification, waiting, and retry-limit requests are disabled
- **AND** Pi continues without pi-retry recovery hints

#### Scenario: Reject invalid new fields without restoring defaults

- **WHEN** the configuration supplies a non-boolean `defaultRetry` or `foreverRetry`, including `null`, `0`, or `"false"`, or supplies `exclude` as `null`, a scalar, or an array containing a number or object
- **THEN** the entire extension configuration fails closed
- **AND** neither omitted default-on behavior, valid sibling rules, nor a server hint restores extension-added recovery or waiting

#### Scenario: Reject invalid JSON

- **WHEN** the global configuration contains `not json`
- **THEN** extension-added classification is disabled rather than restored to defaults
- **AND** no extension cooldown applies, including one derived from a server hint

#### Scenario: Validate timed entries without partially applying configuration

- **WHEN** an include object has a missing field, a non-string `match`, or a negative, fractional, string, or unsafe-integer `waitMs`
- **THEN** the entire recovery configuration fails closed
- **AND** valid sibling entries are not partially applied

#### Scenario: Ignore a valid blank timed match

- **WHEN** an include object is `{ "match": "  ", "waitMs": 60000 }`
- **THEN** it matches no error and supplies no waiting override

### Requirement: Main-agent default unlimited retry

The configuration SHALL accept optional boolean `foreverRetry`, defaulting to `true`. When configuration is valid, `foreverRetry` is `true`, file-backed Pi retry is enabled, and the host extension context exposes `ctx.setRetryLimit`, pi-retry SHALL request `ctx.setRetryLimit("forever")` for the process-local main agent only. On hosts without `setRetryLimit`, the extension SHALL be a no-op for this behavior. Child sessions, private forks, and cross-process child sessions SHALL NOT become main or receive unlimited retry. Main identity SHALL be tracked with generation-fenced cleanup: when main exits or switches, its own limit SHALL be cleared before a new owner acquires it, and an old owner's shutdown SHALL NOT release a newer owner. When `foreverRetry` is `false`, when configuration is disabled, or when Pi's global retry is disabled, the extension SHALL NOT set a limit. Existing cooldown, error classification, and double-Esc cancellation semantics SHALL remain unchanged.

#### Scenario: Main session requests unlimited retry

- **GIVEN** a valid configuration with default `foreverRetry` and enabled file-backed Pi retry
- **WHEN** the main extension session starts with a host that supports `ctx.setRetryLimit`
- **THEN** the extension calls `ctx.setRetryLimit("forever")` once for that main context
- **AND** it does not change saved settings or implement its own retry loop

#### Scenario: Opting out or disabling retry

- **GIVEN** `foreverRetry: false`, invalid configuration, or file-backed Pi retry disabled
- **WHEN** a main session starts
- **THEN** the extension does not call `ctx.setRetryLimit("forever")`
- **AND** existing classification, cooldown, and cancellation behavior remain unchanged

#### Scenario: Old host has no retry-limit contract

- **GIVEN** the extension context does not expose `ctx.setRetryLimit`
- **WHEN** the main session starts and later shuts down
- **THEN** the extension completes without an error or a limit request

#### Scenario: Child and private sessions never inherit unlimited retry

- **GIVEN** an in-process child session, private fork, or cross-process subagent child session
- **WHEN** it starts while a main session exists or after the main session exits
- **THEN** it does not receive `ctx.setRetryLimit("forever")`

#### Scenario: Main switch clears old before acquiring new

- **GIVEN** a headless main is being replaced by a UI main or shut down while another eligible main survives
- **WHEN** ownership changes
- **THEN** the old main context clears its limit before the new main context sets `"forever"`
- **AND** a later shutdown of the old instance does not clear the new owner's limit

### Requirement: Native retry delegation

For a finalized assistant message with `stopReason` equal to `error` and a nonempty error message, the extension SHALL add a native-recognizable retry hint only if its configuration is valid, `defaultRetry` is `true` or an active include rule matches, file-backed Pi retry is enabled for the session, and the error is neither extension-excluded, protected, a context overflow, a compact-rule match, already native-retryable, nor already marked by pi-retry. Native retry exclusions exposed by the host SHALL NOT be bypassed.

The original error text SHALL remain visible. Classification SHALL be idempotent. Pi SHALL retain ownership of retry attempts, native backoff, and continuation. The extension SHALL NOT implement an independent retry loop or watchdog, change Pi's saved retry settings, or issue a replacement model request; the explicit main-agent `setRetryLimit` request above is the sole exception. Neither an extension exclude match nor `defaultRetry: false` SHALL veto a native retry. The extension SHALL only add cancellable remaining-time waiting for an eligible native retry under the minimum-wait requirements below. Native recognition SHALL NOT prevent evaluation of waiting rules or JSON server hints unless extension exclusions or existing recovery protections prohibit extension waiting. For embedded SDK hosts whose injected policy differs from file-backed settings, the extension SHALL NOT claim to detect the injected policy.

#### Scenario: Classify an otherwise unrecognized transient error once

- **GIVEN** Pi retry is enabled and the extension's default-on policy or an active include rule allows `custom transient error`
- **WHEN** a finalized assistant error contains that text and meets the eligibility conditions
- **THEN** its original error text remains visible and Pi can recognize it as retryable
- **AND** processing the classified message again does not add another hint

#### Scenario: Respect disabled retry and native classifications

- **WHEN** an error allowed by the extension policy occurs with file-backed Pi retry disabled, or Pi already recognizes that error as retryable
- **THEN** pi-retry adds no ordinary retry hint
- **AND** disabled retry prevents additional cooldowns, while native recognition alone does not

#### Scenario: Leave ineligible messages unchanged

- **WHEN** a message is not an assistant error, is aborted, has no error text, or has no compact match and no include match with `defaultRetry: false`
- **THEN** pi-retry leaves that message unchanged
- **AND** an unchanged native-retryable error can still receive a cooldown from a valid JSON server hint when no extension exclusion or existing protection prohibits it

#### Scenario: A server hint does not create retry eligibility

- **GIVEN** `defaultRetry` is `false` and an error is neither native-retryable nor eligible through an include rule
- **WHEN** its JSON body contains `"retry_after": 60`
- **THEN** the extension does not initiate or enable a retry merely because the hint is present

#### Scenario: Native exclusions still constrain plugin additions

- **GIVEN** the host exposes a native non-retryable error pattern matching the failure
- **WHEN** that failure also matches include or the extension's default-on policy
- **THEN** pi-retry adds neither a retry hint nor a cooldown

#### Scenario: Default-on classification cannot increase the native retry budget

- **GIVEN** Pi retry is enabled with `maxRetries: 2`, `foreverRetry` is `false` or the host has no `setRetryLimit`, and each main-agent request returns an otherwise eligible error recognized only through pi-retry's default-on policy
- **WHEN** the initial request and two native retries fail without any separate continuation or provider-internal retry
- **THEN** exactly three main-agent provider requests occur and the run ends with the failure
- **AND** pi-retry starts no additional attempt or continuation

#### Scenario: Exhausted native budget stays exhausted

- **GIVEN** Pi retry is enabled with `maxRetries: 0`, `foreverRetry` is `false` or the host has no `setRetryLimit`
- **WHEN** an otherwise eligible error receives an extension retry hint through the default-on policy
- **THEN** Pi sends no retry request
- **AND** any extension waiting state cannot revive the budget or delay an unrelated subsequent request

### Requirement: Compaction precedence and protected errors

A finalized assistant error matching an active compact rule SHALL be made recognizable to Pi as context overflow, preserving the original error text, unless Pi already recognizes the overflow or the error is protected. A compact match SHALL NOT become an ordinary retry through an include rule, even when both lists match or ordinary retry is disabled. Neither configured waits nor server retry hints SHALL add a cooldown to compaction recovery.

The extension SHALL preserve provider diagnostics without using them or partial output to change retry, cooldown, or compact decisions. Errors reporting that the provider stopped replay SHALL follow the same rules as other finalized errors.

Quota, usage-limit, budget, billing, payment, account-balance, exhausted-credit, and spending-limit failures SHALL remain excluded from additional retry and compact classification and extension cooldowns. Pi SHALL own compaction, its enablement setting, and its bounded recovery retry; the extension SHALL NOT bypass that setting or start an independent compaction loop.

#### Scenario: Recover a configured input-limit error

- **GIVEN** an otherwise unrecognized assistant error matches an active compact rule
- **WHEN** the error is finalized and is not protected
- **THEN** Pi can recognize it as context overflow with the original text preserved
- **AND** whether compaction runs remains controlled by Pi's native policy

#### Scenario: Prefer compaction over a broad retry include

- **GIVEN** an error matches both an active compact rule and an include rule
- **WHEN** pi-retry classifies the finalized error
- **THEN** it does not add an ordinary retry hint or cooldown
- **AND** ordinary retry being disabled does not prevent eligible overflow normalization

#### Scenario: Preserve protected failures under broad rules

- **GIVEN** both rule lists would match the reported error
- **WHEN** the finalized error reports `Provider quota exceeded`, `HTTP 402 Payment Required`, `Account credits exhausted`, or `Monthly usage limit reached`
- **THEN** pi-retry leaves that error unchanged
- **AND** neither a timed include match nor a server retry hint schedules an extension cooldown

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

### Requirement: Native backoff counts toward the minimum wait

The selected interval SHALL be measured from observation of the finalized eligible error, not from the start of the provider request or the end of native backoff. Pi's backoff and other elapsed processing time SHALL count toward it. Before the corresponding native retry reaches the provider, the extension SHALL wait only for the unelapsed portion. It SHALL neither shorten native backoff nor sleep for the full interval after native backoff. Re-observing the same finalized failure SHALL NOT extend its deadline; a genuinely new failed retry SHALL establish its own deadline.

#### Scenario: Supplement a short native backoff

- **GIVEN** the selected interval is 60 seconds and Pi's backoff finishes 2 seconds after the finalized error
- **WHEN** the corresponding retry is ready to request the provider
- **THEN** the extension waits only for the remaining approximately 58 seconds
- **AND** the request is not sent before the 60-second deadline and is not deliberately delayed until 62 seconds

#### Scenario: Do not supplement an already sufficient backoff

- **GIVEN** the selected interval is 60 seconds and Pi already waited 90 seconds
- **WHEN** the corresponding retry is ready to request the provider
- **THEN** the extension adds no waiting and does not shorten Pi's delay

#### Scenario: A subsequent failure receives a fresh interval

- **GIVEN** an eligible retry request fails again after the previous cooldown was consumed
- **WHEN** that new failure selects a 10-second minimum interval
- **THEN** the next eligible retry observes a fresh 10-second minimum from that new finalized error

### Requirement: Cooldown ownership and cancellation

A cooldown SHALL belong only to the originating session and eligible automatic retry. It SHALL NOT start another request, revive an exhausted retry budget, or delay an unrelated user request, extension-requested continuation, compaction, summary, or cache refresh. Cancellation SHALL promptly release any extension wait and prevent the canceled request from being sent. Success, terminal completion, session or runtime replacement, and a fresh user request SHALL clear obsolete cooldown state. An intermediate failed attempt ending SHALL NOT alone discard a cooldown needed by its upcoming native retry. Cooldowns SHALL NOT be persisted or replayed when a session is resumed.

#### Scenario: Cancel during the remaining wait

- **GIVEN** the corresponding retry is waiting for the remainder of a cooldown
- **WHEN** the user cancels it
- **THEN** the wait ends promptly, the canceled request is not sent, and the next user request inherits no cooldown

#### Scenario: Exhaustion does not delay an unrelated continuation

- **GIVEN** a failure contains a wait rule or server hint but Pi's retry budget is exhausted
- **WHEN** another extension requests a continuation or the user sends a new request
- **THEN** pi-retry neither revives the failed retry nor applies its cooldown to that unrelated request

#### Scenario: Switching or reloading discards a pending cooldown

- **GIVEN** a cooldown is pending or being awaited
- **WHEN** the session switches or the extension runtime is reloaded or shut down
- **THEN** its waiting resources and state are released and cannot affect the new session or runtime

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
