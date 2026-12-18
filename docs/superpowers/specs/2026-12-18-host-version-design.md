# The host names its valu-api version — design

Date: 2026-12-18. Size: a small change. Status: draft, for approval.

## Why

An app is built with one valu-api version; the site that answers its calls
(Valu Social framing it, or the host page `/api.html` on a brand origin) runs
its own copy, deployed on its own schedule. The four brand sites do not move
together, so an app can be newer than the site it runs on. Then the site
refuses what it does not know — `404 unknown_function`, `400` from its older
param list, `501 not_available` for a function its copy still runs in the app
page — and the developer sees a bare code with no hint that the cause is a
version gap.

Today the app names its version to the site (`host:hello` `client`, and
`client` on every embedded message), but the site never names its own.

## Goal

- The site names its valu-api version when it greets the app.
- When an OLDER site refuses a call in one of the ways above, the client says
  why: the error carries both versions and a sentence a developer can act on,
  and the console says it once per function.
- An app can read the site's version: `valu.hostVersion`.

## Non-goals

- Knowing in advance which version a function or param needs (`since` data in
  the catalogue, `valu.supports(...)`). Considered as approach B, not chosen.
- A fallback that runs a call the old way on an old site (as `getThumbnailUrl`
  ran in the app page before 2.10.0). Every site already runs 2.10.0 or later.
- The older bridge (`ValuApi`, `api:run-intent`), and the release process
  (npm dist-tags), and loading the host code at runtime.

## Anti-goals

- No error code or message changes: apps that switch on `code` or compare
  `message` (`'unknown_function'`, `'not_available'`) keep working.
- No explanation when the versions are unknown, equal, or the site is newer:
  a wrong "your site is too old" is worse than none.

## Approaches

- **A — the client knows the site's version and explains a refusal.**
  Chosen (2026-12-18). Small; covers every kind of gap, including a param that
  became optional (the old site refuses, the client explains); says "probably",
  not the exact version needed.
- **B — the catalogue knows the version of every function and param**, and the
  client refuses before calling with the exact version needed, plus
  `valu.supports(...)`. About three times the work (history from the release
  tags, generator changes, tracking params that became optional). Can be added
  on top of A later.

## Design

**Site side (valu-api host code, so both sites get it from their pin):**

- `HostBridge` `api:ready`: `host.version` = `VERSION` (src/version.js).
- `FrameServer.readyInfo`: `version` = `VERSION`.
- Valu Social (valusocial-web): its own `frameReadyInfo` (built without loading
  valu-api) adds `version` from `@arkeytyp/valu-api/src/version.js`; its parity
  test with valu-api's `readyInfo` keeps the two in step. The host page
  (`/api.html`) needs nothing beyond the pin.

**Client side:**

- `HostTransport` keeps `host.version` from `api:ready`; `EmbeddedTransport`
  keeps `valuApi.version`, only from a trusted parent (as it does the rest).
  Each exposes `hostVersion`: the version when it is a plain
  `MAJOR.MINOR.PATCH[-pre]` string, otherwise `null`. Other transports: `null`.
  `ConsentRetryTransport`, which createValuApp puts in front of both, passes
  it through, since that wrapper is what `ServiceClient` sees.
- `ServiceClient.run`, after the transport answers: when the function is on
  the `roomful` channel (every site serves it; intents, app-state and local
  functions get these answers by design from a site of any version, so they
  are never explained: found in the final review), `hostVersion` is
  known and lower than `VERSION` (compared as numbers, major.minor.patch; a
  pre-release tag is ignored), and the answer is one of
  - `message === 'unknown_function'`,
  - `message === 'not_available'`,
  - `code === 400` with a message that starts with `"<function key>: "` (the
    site's own param check, `validationAck`; a server's 400 does not look so),

  then the ack's `error` gains `hostVersion`, `clientVersion` and a
  `description` such as: *"This site runs valu-api 2.10.0 and the app 2.13.0:
  the site probably does not know this call or these params yet."* An existing
  description is kept after it. `code` and `message` stay as they were. The
  console warns once per function per page with the same sentence.
  The client's own refusals are not touched: they come before the transport
  (validation, scopes) or have their own messages (the embedded 501 for a site
  that serves no calls).
- `ValuApp.hostVersion` (createValuApp): the transport's, `null` until ready
  and for a site that names none.

**Old sites** name no version: everything behaves as today.

**Release:** valu-api 2.14.0 (CHANGELOG, README, types for `hostVersion`).
valusocial-web pins 2.14.0 and adds `version` to `frameReadyInfo`; texpo.io
gets it on the develop deploy, the production sites on their next deploy.

## Tests

- valu-api: `api:ready` carries `host.version`; `readyInfo` carries `version`;
  both transports keep it (embedded: only from a trusted parent) and say `null`
  for a missing or non-plain one; `ServiceClient` explains each of the three
  refusals from an older site, and leaves alone: an equal or newer site, an
  unknown version, a 404 from the server, a 400 that is not the site's param
  check; one console warning per function.
- valusocial-web: the `frameReadyInfo` parity test.

## Left to the builder

Where the console warning is routed (the client's existing logger if it has
one), and the exact wording of the sentence.
