# The host names its valu-api version — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The site names its valu-api version when it greets an app, and the client explains a refusal that comes from an older site.

**Architecture:** Both host pieces (`HostBridge` for `/api.html`, `FrameServer` for Valu Social) add `VERSION` to their greeting. Both client transports keep it as `hostVersion`. `ServiceClient.run` passes every transport answer through one pure helper (`src/hostVersion.js`) that adds the explanation when the site is older and the refusal is one a version gap causes.

**Tech Stack:** plain ES modules, `node --test`, `tsc` for the `.d.ts`; valusocial-web: vitest.

**Spec:** `docs/superpowers/specs/2026-12-18-host-version-design.md`

## Global Constraints

- The valu-api repo is PUBLIC: no app names, people or usage numbers in code, docs or commits.
- A refusal's `code` and `message` never change; only `description`, `hostVersion`, `clientVersion` are added.
- No explanation when either version is unknown or not plain, or when the site is equal or newer.
- Plain version: `/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/` (as `CLIENT_VERSION_RE` in HostBridge). Compared on major.minor.patch as numbers; a pre-release tag is ignored.
- Sentence, exact: `This site runs valu-api ${host} and the app ${client}: the site probably does not know this call or these params yet.` An existing `description` follows it after one space.
- Release = bump `package.json` + `npm run build` (never `npm version`); merging to main publishes npm: only on the owner's explicit yes. Commits stay on `feat/host-version` until then.
- Test runs: `node --test --test-concurrency=2`, vitest `--maxWorkers=2`.

## Review Focus

1. A site that sends `version` as a number or `'v2.10.0'`: unknown, no explanation (test in Task 1).
2. A refusal with no `message` or a non-object `error`: no throw, untouched (Task 1).
3. A retried call: explained once, on the final answer only, one warning (Task 3).
4. An explained refusal must not be cached: the next call reaches the transport again (Task 3).
5. A second `api:ready` with another version (the site reloaded): `hostVersion` follows the latest (Task 3).

---

### Task 1: `src/hostVersion.js`, the pure rule

**Files:**
- Create: `src/hostVersion.js`
- Test: `test/host-version.test.js`

**Interfaces:**
- Produces: `plainVersion(value: unknown): string | null`; `isOlderVersion(host: string, client: string): boolean`; `explainRefusal(ack: ValuAck, key: string, hostVersion: string | null, clientVersion: string | null): ValuAck | null` (null = nothing to explain; otherwise a NEW ack, the input untouched).

- [ ] **Step 1: Write the failing tests** — `plainVersion`: `'2.10.0'`, `'2.14.0-beta.1'` kept; `'v2.10.0'`, `2`, `'test'`, `''`, `null` → `null`. `isOlderVersion`: `('2.10.0','2.13.0')` true, `('2.9.9','2.10.0')` true, `('2.13.0','2.13.0')` false, `('3.0.0','2.13.0')` false, `('2.14.0-beta.1','2.14.0')` false. `explainRefusal` with host `'2.10.0'`, client `'2.13.0'`, key `'CMS.file-search'`:
  - `{error:{status:true,code:404,message:'unknown_function'}}` → error has the exact sentence as `description`, `hostVersion:'2.10.0'`, `clientVersion:'2.13.0'`, same `code` and `message`;
  - `{error:{status:true,code:501,message:'not_available'}}` → explained;
  - `{error:{status:true,code:400,message:'CMS.file-search: query is required',description:'query is required'}}` → `description` = sentence + `' query is required'`;
  - returns `null` for: host `'2.13.0'` or `'2.14.0'`; host `null`; client `null`; `{error:{status:true,code:404,message:'Not found'}}`; `{error:{status:true,code:400,message:'bad input'}}`; `{data:{}}`; `{error:{status:true}}`; `{error:'x'}`;
  - the input ack is not mutated.
- [ ] **Step 2: Run** `node --test test/host-version.test.js` → FAIL (module missing).
- [ ] **Step 3: Implement** the three functions in `src/hostVersion.js` (no imports beyond `isAckError` if useful).
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat: explainRefusal, the rule for a refusal from an older site`.

### Task 2: the site names its version

**Files:**
- Modify: `src/host/HostBridge.js` (`#sendReady`: `host.version`), `src/embed/FrameServer.js` (`readyInfo`: `version`)
- Test: `test/host/host-bridge.test.js`, `test/embed/frame-server.test.js`

**Interfaces:**
- Produces: `api:ready` `message.host.version === VERSION`; `readyInfo(...)` returns `{protocol, calls, intents?, version: VERSION, user, network}`.

- [ ] **Step 1: Write the failing tests** — the host bridge's `api:ready` has `host.version === VERSION` (import from `src/version.js`); `createFrameServer({services}).readyInfo({})` and the intents-only server's both have `version === VERSION`. Update any existing `deepEqual` on these shapes.
- [ ] **Step 2: Run** `node --test test/host/host-bridge.test.js test/embed/frame-server.test.js` → FAIL.
- [ ] **Step 3: Implement**: import `VERSION` from `../version.js` in both files and add the key.
- [ ] **Step 4: Run** the same command plus `test/embed/parity.test.js` → PASS.
- [ ] **Step 5: Commit** `feat: the host names its valu-api version in api:ready`.

### Task 3: the client keeps it and explains

**Files:**
- Modify: `src/transport/Transport.js` (`get hostVersion() { return null; }`), `src/transport/HostTransport.js` (`readyOf` keeps `host.version` through `plainVersion`; getter), `src/transport/EmbeddedTransport.js` (`valuApiOf` adds `version: plainVersion(info.version)`, `NOTHING.version = null`; getter), `src/createValuApp.js` (`ConsentRetryTransport` passes `hostVersion` through; `ValuApp.hostVersion`), `src/services/ServiceClient.js` (`run`), `types/valu-api.d.ts` (`readonly hostVersion: string | null;` beside `network`), `test/types/consumer` (one use)
- Test: `test/host/host-transport.test.js`, `test/embed/embedded-app.test.js`, `test/host-version.test.js` (ServiceClient part), `test/host/create-valu-app.test.js`

**Interfaces:**
- Consumes: Task 1 `plainVersion`, `explainRefusal`.
- Produces: `transport.hostVersion: string | null` on every transport; `ServiceClient` option `hooks.warn(message: string)` (default `console.warn`); `valuApp.hostVersion: string | null`.

- [ ] **Step 1: Write the failing tests**
  - HostTransport: `api:ready` with `host.version:'2.10.0'` → `hostVersion === '2.10.0'`; without it or `'test'` → `null`; before ready → `null`.
  - EmbeddedTransport: trusted parent `valuApi.version:'2.10.0'` → `'2.10.0'`; untrusted parent → `null`; a second trusted `api:ready` with `'2.14.0'` → `'2.14.0'`.
  - ServiceClient with a fake transport (`hostVersion:'1.0.0'`, `callService` answering `{error:{status:true,code:404,message:'unknown_function'}}`) and `hooks.warn` spy: two calls of the same function → both acks explained, `callService` called twice (not cached), `warn` called once with the sentence; a second function → one more warning; `hostVersion:null` or `'99.0.0'` → ack unchanged, no warning; a retried read that ends in the refusal → one warning.
  - createValuApp embedded: after a trusted `api:ready` with `valuApi.version` → `app.hostVersion` equals it; dedicated with `host.version` → same.
- [ ] **Step 2: Run** those files → FAIL.
- [ ] **Step 3: Implement**: in `ServiceClient.run`, after `runWithPolicy` and `#writeCache`, `const explained = explainRefusal(ack, descriptor.key, this.#transport.hostVersion ?? null, VERSION)`; when non-null, warn once per `descriptor.key` (a `Set` on the instance) and return it. Getters as listed; `ValuApp.hostVersion` reads the services' transport.
- [ ] **Step 4: Run** those files, then `node --test --test-concurrency=2 "test/**/*.test.js"` and `npm run typecheck` → PASS.
- [ ] **Step 5: Commit** `feat: valu.hostVersion, and a refusal from an older site says why`.

### Task 4: docs in valu-api

**Files:**
- Modify: `CHANGELOG.md` (an `Unreleased` section: Added `valu.hostVersion`, `api:ready` `host.version` / `valuApi.version`; Changed: refusals from an older site carry `hostVersion`, `clientVersion`, `description`), `README.md` (one paragraph where errors are described), `docs/migrating.template.md` only if it lists error fields.

- [ ] **Step 1:** Write the entries; run `npm run build` and `npm test` (check:generated must stay clean).
- [ ] **Step 2: Commit** `docs: hostVersion and the explained refusal`.
- [ ] **Release (owner's yes only):** `package.json` 2.14.0, `npm run build`, CHANGELOG `Unreleased` → `2.14.0 — <date>`, squash-merge to main (publishes npm).

### Task 5: Valu Social sends its version

**Files (valusocial-web, worktree `.claude/worktrees/host-version` off `origin/develop`, branch `feat/host-version`):**
- Modify: `src/Stores/IFrame/FrameCalls.js` (`frameReadyInfo` adds `version` from `@arkeytyp/valu-api/src/version.js`), `package.json` + lockfile (pin 2.14.0, after the release)
- Test: `src/Stores/IFrame/FrameCalls.test.js` (parity with valu-api's `readyInfo`)

- [ ] **Step 1:** Worktree setup as the web worktree note says (`cp -cR node_modules`); before the release, copy the valu-api worktree's `src/` over `node_modules/@arkeytyp/valu-api/src/` there, for the test run only.
- [ ] **Step 2:** Run `npx vitest run src/Stores/IFrame/FrameCalls.test.js --maxWorkers=2` → FAIL (parity: `version` missing).
- [ ] **Step 3:** Add the import and the key.
- [ ] **Step 4:** Run `FrameCalls.test.js` and `src/Stores/IFrame/IFrameStore*.test.*` → PASS; `npx eslint` on the changed file.
- [ ] **Step 5: Commit** `feat(frame-calls): api:ready names the valu-api version`. Pin bump to 2.14.0 is a separate commit after the npm release.
