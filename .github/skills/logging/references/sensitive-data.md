# Sensitive-data controls

## Field admission

Every emitted field needs a declared name, purpose, source, type, size bound, classification, and permitted destinations. Reuse applicable OpenTelemetry conventions without changing their semantics. A standard key is not privacy approval, and a custom namespace is not redaction. An outer allowlisted key does not approve arbitrary nested contents. Prefer scalar values and bounded arrays of approved enums.

| Data                                                                                                                          | Rule                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SIN and equivalent national or government identifiers                                                                         | Never emit raw, partial, masked-with-digits, hashed, or keyed-HMAC values. Central pseudonym approval does not authorize government-identifier derivatives.                                                                                                                                                              |
| Names, addresses, contact details, birth dates, personal health, dental, coverage, income, banking, or card data              | Omit. Do not replace forbidden values with call-site hashes.                                                                                                                                                                                                                                                             |
| Passwords, private keys, tokens, authorization codes, state secrets, API keys, cookies, credential-bearing connection strings | Never emit raw values. Use trace correlation instead.                                                                                                                                                                                                                                                                    |
| Requests, responses, DTOs, entities, sessions, bodies, headers, configuration, SQL parameters, cache values, uploads          | Never serialize whole objects. Construct a safe projection.                                                                                                                                                                                                                                                              |
| Raw URLs, query strings, external/auth redirect targets, user-supplied filenames, search terms, free text, error bodies       | Omit raw values. Stripped pathnames (`url.path`), internal route redirect pathnames (`cdcp.redirect.target`), configured proxy origins (`cdcp.proxy.url`), and server-configured operational paths (`cdcp.log.audit_file_path`) are admitted.                                                                            |
| Opaque internal record or actor IDs                                                                                           | Allowed as named fields for a declared diagnostic or audit purpose (including server-generated `session.id`, `cdcp.application.id`, and masked `cdcp.application.confirmation_code` with at most its last five digits visible and at least half masked). Limit scope and retention; they remain linkable protected data. |
| Pseudonyms                                                                                                                    | Only from one central approved service with purpose, key lifecycle, access, and retention controls. No call-site HMAC or hashing.                                                                                                                                                                                        |
| Client addresses and user agents                                                                                              | Omit by default. Require an explicit privacy-approved event schema and destination. Category alone grants no permission.                                                                                                                                                                                                 |
| Counts, durations, booleans, enums, field names, and approved internal keys                                                   | Admit only when they cannot reveal prohibited personal facts. Field names come from the schema; approved internal cache keys (`cdcp.cache.key`) and session schema/flow keys (`cdcp.session.key`) are admitted (never their values or arbitrary user-submitted keys).                                                    |

Never use an authentication identifier as a request ID. Validate incoming trace context through the tracing library. Generate a random correlation ID at ingress if tracing is absent. Do not accept arbitrary caller-provided strings as trusted correlation.

## Changes to existing fields

Only a human may decide to add, remove, rename, or redefine a log attribute. An AI agent must not make those schema changes without explicit human approval, even when it believes a field is unnecessary or unsafe. The agent may explain the evidence and propose a change, but must leave the attribute set unchanged until approval.

After approval, inspect the field's schema entry, source, purpose, bounds, classification, destinations, and tests. Preserve fields that are explicitly admitted for a bounded diagnostic or audit purpose; identifier-shaped values are not all equivalent. For example, an approved opaque internal record ID may be allowed while a session cookie, credential, or government identifier remains prohibited. The server-generated Express session ID is admitted as `session.id`: it is a random UUID, and the cookie carries it signed, so the logged value cannot be replayed without the session secret.

State every added, removed, renamed, or redefined field and its specific reason in the change summary. Add or update tests so approved fields remain emitted and prohibited or undeclared fields remain absent. If approval, the existing schema, or a field's purpose is unclear, surface that uncertainty rather than changing the attribute set.

## Exception serialization

Use `error.type` for predictable low-cardinality failure classification, with a documented fixed code or an allowlisted canonical exception class. Use `exception.type` only for the admitted canonical class of an actual exception. Do not derive either from arbitrary error properties or duplicate the classification in a custom reason field. Stack frames are optional, not mandatory at every ERROR.

Exception messages from first-party, library, and generic errors are permitted for debugging. Do not omit a message solely because the exception is a generic `Error` or comes from a library. Preserve useful non-sensitive messages and stack frames; remove or redact prohibited data before emission. This permission does not authorize arbitrary custom properties or serialization of request, response, or other whole objects. Keep `error.type` a separate low-cardinality classification rather than deriving it from the message.

For example, `new Error('Connection timed out')` may retain its message and safe stack frames. An exception containing an authorization token must have that token removed or redacted before logging, including in its stack first line and nested causes.

The serializer must remove unsafe stack first lines, sensitive data in nested cause messages, captured locals, arguments, URLs, response content, and undeclared custom properties. Review file paths and code locations before retaining frames. Bound message and stack length and cause depth.

Pass an exception instance only when the validated serializer runs before every output path. Otherwise project approved exception fields. Do not stringify the exception or fall back to printing the original object.

## Enforce before every output

Use safe projection, safe exception serialization, controlled enrichment, privacy filtering, and structured encoding before emission. Verify the actual order for each sink. Auto-instrumentation can export a separate copy before a local formatter runs.

Keep key and value-pattern redaction as a backstop. Mask the whole value. Never require a valid identifier checksum before suppressing private input. A mistyped SIN is still private input.

Do not mutate caller objects, traverse arbitrary getters, or invoke custom stringification. Reject undeclared fields. On serializer failure, emit a bounded static diagnostic through a known-safe fallback. Never print the rejected payload.

Encode CR, LF, and delimiters so input cannot forge another record. Apply size limits as well as privacy filtering. Truncation does not sanitize a secret prefix.

Protect transport, storage, exports, backups, and debug captures. Use approved access controls, integrity controls, retention schedules, and deletion procedures. Do not invent a universal retention period.

## Mandatory canaries

Use synthetic fixtures, never production data. Exercise the real configured output path in a local or test environment and inspect both serialized bytes and decoded exported fields. Send canaries to production or third-party sinks only with the owner's authorization.

| Case                                                                                                                                              | Required observation                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Synthetic secrets and personal markers in messages, attributes, nested arrays, interpolation arguments, exceptions, causes, and stack first lines | No marker reaches any sink. The safe event remains useful.                                         |
| Valid and invalid-checksum nine-digit identifiers with plain, spaced, and hyphenated forms                                                        | The field is absent or wholly replaced. No suffix remains.                                         |
| Authorization URL with code, state, or token                                                                                                      | No raw URL or query value survives.                                                                |
| A new undeclared DTO field                                                                                                                        | Output does not change.                                                                            |
| CRLF, delimiters, and oversized input                                                                                                             | One valid bounded structured record.                                                               |
| Error instances, circular objects, or serializer failure                                                                                          | No unsafe fallback, mutation, or recursive logging.                                                |
| DEBUG and TRACE enabled                                                                                                                           | The same disclosure restrictions hold.                                                             |
| Console, file, audit, bootstrap, emergency, and automatic OpenTelemetry export                                                                    | Every enabled sink passes independently. Collector filtering cannot excuse an unsafe earlier copy. |

When a sink cannot be exercised, record a validation gap.

If existing logs may contain protected data, stop the emitting path within the approved scope and invoke incident handling. Report locations and data classes, not values. Do not purge historical evidence without authorization.
