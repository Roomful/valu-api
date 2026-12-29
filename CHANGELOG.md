# Changelog

## 2.19.1 — 2026-12-29

### Fixed

- **`valu.CMS.resourceUpload` and `valu.ApplicationStorage.resourceUpload` upload files picked in a
  current browser.** Every such file came back in `failed` as "is empty": a `File` now has a built-in
  method called `bytes`, which was taken for its data. An app inside Valu Social needs a site that
  runs 2.19.1.
- `valu.Community.createPost` said that a file already in another post is refused. It is accepted, but
  use each file in one post only: when a post is deleted, its files go to the community's trash, also
  when another post uses them.

## 2.19.0 — 2026-12-29

### Added

- **`valu.Community.getPosts({ channelId, beforeMessageId })` goes back to older posts.** Posts come
  newest first, at most 100 per call, and the answer now has `hasMore`. While it is true, call again
  with the `messageId` of the last post you have. `afterMessageId` only loads newer posts, which its
  description did not say.

### Fixed

- **A missing post or comment fails with 11007, and `ERROR_CODES.MESSAGE_NOT_FOUND` now says so.**
  2.18.0 named 17004, a code the server does not send here. `valu.Community.getPost` answered that
  wrong code itself for a channel without any posts.

## 2.18.0 — 2026-12-29

### Added

- **`valu.Community.createPost({ communityId, channelId, title, body?, subChannelId?, resourceIds? })`**
  publishes a post as the signed-in user and answers its `messageId`, without the post editor that
  `valu.Social.createPost` opens. The channel's "who can post" setting applies, and the user must
  have joined the community (**704** otherwise). Upload files first with `valu.CMS.resourceUpload`,
  passing `communityId` and, as `channelId`, the channel or sub-channel of the post. Each call makes
  a new post and is never repeated for you: after a timeout, look with `getPosts` before calling again.
- **`valu.Community.createComment({ communityId, channelId, postId, body, replyToCommentId? })`** adds
  a comment to a post as the signed-in user and answers its `commentId`. The user must have joined the
  community (**704** otherwise). "Who can post" does not apply to comments. Like `createPost`, it is
  never repeated for you.
- **`valu.Community.getComments({ channelId, postId, limit?, afterCommentId? })`**: the comments of any
  post, oldest first, with `commentCount` and `hasMore`. It needs `community:read` only, no chat scope.
  As with other reads, the answer is kept for 30 seconds, or until the app adds a comment. To ask
  again sooner: `valu.invoke('Community.getComments', params, { bypassCache: true })`.
- **`valu.Community.getPost({ channelId, postId })`**: one post by its id. Fails with **17004**
  (`ERROR_CODES.MESSAGE_NOT_FOUND`, new) when the channel has no such post.
- **`valu.Community.getSubChannels({ channelId })`**: every sub-channel of a channel, all levels.
- **`community:write`**, a new consent, asked once per app: "Publish posts and comments as you in the
  communities you have joined." An app inside Valu Social needs a site that runs 2.18.0 for these
  functions.

### Changed

- **Each post of `valu.Community.getPosts` has a `commentCount`**, 0 when it has no comments.
- **`getPosts` answers for community channels only**: channels of posts, and the comments of a post.
  Any other channel fails with **400**.

## 2.17.0 — 2026-12-25

**A file has one right address, and the API says which.** Public: its plain URL. Private and
opened outside Valu: a share link. Private and shown to the signed-in user: the file itself.
Storage URLs, which open a file for anyone for weeks and cannot be revoked, are on their way out.

### Added

- **`valu.Resources.getPublicUrl({ resourceId, thumbnailSize? })`**: a public file's permanent URL.
  The server is asked first: a private file fails with **704** and says what to use instead.
- **`valu.Resources.getFile({ resourceId })`** and
  **`getThumbnail({ resourceId, thumbnailSize? })`**: the file or its picture as a `Blob`, for the
  signed-in user, private files included. The whole file is loaded within the call's 30 seconds, so
  they are not for long videos. Inside Valu Social they need a site that runs 2.17.0.
- **`valu.Resources.getPageUrl({ resourceId })`**: the file's page in Valu, which asks for a sign-in.

### Changed

- **`getResourceUrl` and `getThumbnailUrl` answer a permanent Valu URL for a public file.** For a
  private one they still answer a storage URL; a later version will refuse instead.
- **`createShareLink` on a public file creates nothing**: it answers the plain URL, with
  `shareToken: null`.
- **Share links no longer lead to a storage URL**, except those to video, audio, HTML and SVG.
  Links already handed out keep working.
- **`valu.Users.getIcon` answers a permanent URL** without a signature (on a Valu site that runs
  this version).

### Deprecated

- `getResourceUrl` → `getFile`, `getPublicUrl` or `createShareLink`.
- `getThumbnailUrl` → `getThumbnail`, or `getPublicUrl` with `thumbnailSize`.
- `generatePublicUrl` → `getPageUrl`. It never made a file public.
- `generateDirectPublicUrl` → `getPublicUrl`, which checks.

## 2.16.0 — 2026-12-24

### Added

- **`valu.Resources.listShareLinks({ resourceId })` and
  `valu.Resources.revokeShareLink({ resourceId, shareToken })`: see and turn off
  the links `createShareLink` makes.** The list answers `{links}`, each in the
  shape `createShareLink` returns, and includes links Valu itself made (Valu
  Boards makes one for each attached file: revoke only links you know). Revoking
  ends one link from the next request; the file's other links keep working, and
  an unknown token fails with **11007**. Someone who opened the link before may
  still open the file for up to 30 days, at the storage URL it led them to. Only
  someone who can edit the file may call either (**704**).
- Both need `resources:write`, the consent `createShareLink` asks for. Listing
  changes nothing, but each token it returns opens the file for anyone. The
  consent screen now says "Make, see and turn off links …".

## 2.15.1 — 2026-12-23

### Fixed

- **`valu.Resources.generatePublicUrl` and `generateBestViewUrl` link to the
  Valu site the app is open in.** They were built on the app's own address,
  where there is no such page. Inside Valu Social the link is now on the site
  that frames the app, whichever brand that is (`https://valu.app`,
  `https://chabaduniverse.com`, …), so a call made before `api:ready` waits for
  it. At the app's own address it is on `signInOrigin`. These links do not
  expire: the page checks access each time it is opened. To draw a file, use
  `getResourceUrl` or `getThumbnailUrl`.
- **`https://valu.app` is a trusted Valu site.** It was missing from
  `DEFAULT_SIGN_IN_ORIGINS`, so an app opened there had no signed-in user and
  every service function answered 501, and the host took no sign-in from it.
  The privacy audit counts it as Valu too.

## 2.15.0 — 2026-12-23

### Added

- **`valu.Resources.getResourceUrl({ resourceId })`: the file itself, for the
  signed-in user.** The way to open or download a file that may be private.
  It calls `resource:getResourceUrl`, so the server checks access on every call
  (the answer is not cached) and signs a URL. When the user may not open the
  file the call fails with the platform's own code: **803** (its room is
  private), **704** (no permission) or **801** (no such file). An encrypted file
  also gets its decryption metadata. Anyone holding the URL can open the file
  until it expires: ask when the user opens the file, and store the id, never
  the URL. Scope `resources:read`.
- `ERROR_CODES.ROOM_IS_PRIVATE` (803) and `ERROR_CODES.NO_PERMISSIONS` (704),
  the platform's own codes, passed through unchanged.

### Changed

- **`valu.Resources.generateDirectPublicUrl` is described as what it is: the
  address of a PUBLIC file.** It is built in the page and nothing is asked, so a
  private file does not open at it. Its behaviour has not changed.
- The migration table maps the older bridge's `resources.getResourceUrl` to the
  new function; it named `generatePublicUrl` ("similar, not the same").

## 2.14.0 — 2026-12-18

### Added

- **The site names its valu-api version, and `valu.hostVersion` reads it.**
  The host page's `api:ready` carries `host.version`, and a frame server's
  `readyInfo` carries `version`. `valu.hostVersion` is that version: `null`
  before `api:ready`, and from a site that names none.

### Changed

- **A refusal from a site older than this package says why.** The Valu sites
  deploy on their own schedules, so an app can be newer than the site it runs
  on. When such a site refuses a service function with `unknown_function`,
  `not_available`, or its own param check (`400` with a message that starts
  with the function's key), the
  error also carries `hostVersion`, `clientVersion` and a `description` naming
  both versions, and the console says it once per function. `code` and
  `message` are the site's, unchanged. Nothing is added when a version is
  unknown or the site is not older, nor for intents, app-state and local
  functions, which a site of any version refuses so by design.

## 2.13.1 — 2026-12-16

### Fixed

- **`valu.Apps.getHeader()` and `valu.Apps.loaded()` need `ui:open`.** They
  named a scope of their own, `aiguru:read`, which no table defines. Once Valu
  Social enforces `valu-permissions.json`, such a call is refused
  (`unknown_function`) even to an app that declares it, and the report mode
  before that does not count it. They now need what the other `valu.Apps`
  reads need, and what the older bridge asks for the same two answers.

  An app that lists `ui:open` has nothing to change. `aiguru:read` in a
  `valu-permissions.json` does nothing and can be removed.
- The generator no longer takes a typed intent's scope from the catalogue it
  is about to write, which is how a scope without a tier survived from 2.2.0.
  An intent missing from the scope tables fails the build.

## 2.13.0 — 2026-12-11

### Added

- **`valu.CMS.fileSearch` lists a place without a query.** Leave out `query`
  and name a `folderId`, `roomId` or `communityId`: the answer is the files of
  that place the user may see, sorted by title unless told otherwise, with
  `score: null` and empty `matchedBy`. It adds:
  - `total`: the files of the place after filters and access;
  - `facets`: when `facets: ['tags', 'categories']` is asked, how many files
    carry each value, most frequent first, at most `facetLimit` (100 by
    default, 5000 at most) per facet.

  Only files processed for AI search are listed. A folder's answer says how
  many that is.
- **Filters and an order.** `tags`, `categories` and `contentTypes` keep the
  files carrying any of their values, compared whole and ignoring case; every
  list given must match. `sort` is `relevance` (the default with a query; it
  needs one), `title` (the default without), `created`, `updated` or
  `fileDate`; `order` is `asc` or `desc`, ascending for a title and newest
  first for a date when omitted. With a query they narrow and reorder the
  ranked list, which holds at most 300 files and has no `total` or `facets`.
- **`coverage` for a folder.** `{inCms, indexed, checkedAt, checking?}`: the
  files the CMS has in the folder and below it, how many of them are processed,
  and when that was counted. The first answer for a folder may say
  `checking: true` with zeros while it is being counted.

`query` moved from required to optional parameters. A call without `query` and
without a place is refused as before.

## 2.12.0 — 2026-12-11

Valu Social renamed its 3D app "Metaverse" to "Valuverse" and its 2D app
"Metaverse 2D" to "Valuverse 2D" (valusocial-web, 2026-12-11). The app ids
(`metaverse`, `hubs`) are unchanged, so nothing changes on the wire.

### Changed

- **`valu.Valuverse` and `valu.Valuverse2D`** are the namespaces of those apps'
  intents now: `valu.Valuverse.openRoom`, `previewProp`, `setRoute`;
  `valu.Valuverse2D.open`, `enterRoom`, `findPeople`. The docs, the bridge
  replacement table and `docs/migrating.md` name them.

### Deprecated

- **`valu.Metaverse` and `valu.Metaverse2D`** still work, as the very same
  functions (also on `valu.data`, by name such as `valu.call('Metaverse2D.open')`
  and `service__Metaverse2D__open`, and in the privacy scanner, which gives them
  the same scopes). The typings mark them `@deprecated`, so an editor strikes
  them through and points to the new names. They are not enumerable, so
  `Object.keys(valu)` lists each namespace once. Move to the new names; the old
  ones go in the next major version.

## 2.11.0 — 2026-12-11

Merkos 302 asked on Valu Boards (Reported issues: API request A8) for a score
and a short extract with each search result.

### Added

- **`valu.CMS.fileSearch` says why each file matched.** Every result now
  carries, beside `file`, `copies` and `moreCopies`:
  - `score`: relevance from 0 to 1, as the search's reranker judged it; `null`
    when the file was not scored. Results stay in the best order, so there is no
    need to sort them.
  - `matchedBy`: what found the file, any of `'name'`, `'tag'` and `'content'`.
  - `exactName`: `true` when the query's words name the file or match its tags.
    A file named exactly but with no description can score low, so read the two
    together.
  - `excerpt`: about 200 characters of the content that matched, plain text,
    centred on the query's word; only when `matchedBy` includes `'content'`.

  The search server sends these already; this release types them and describes
  them. The description also says every uploaded file is processed, private
  rooms included, and that a private room's files are found only by people who
  may enter it.

## 2.10.0 — 2026-12-10

Merkos 302 asked on Valu Boards (Reported issues: API request A21) for a clear
"no thumbnail" answer instead of a picture that fails to load.

**Behaviour change:** a `getThumbnailUrl` call for a file with no thumbnail
used to succeed with an address that did not load. It now fails with 14001.
Catch it and show a file-type icon.

### Fixed

- **`valu.Resources.getThumbnailUrl` asks the server.** It used to build
  `/api/v0/resource/thumbnail/{size}/{id}` itself, so it answered an address for
  every file, including the ones the server makes no thumbnail for (.doc, video),
  and the picture then failed to load. It now calls `resource:getThumbnailUrl`, as
  Valu Social does: a file with no thumbnail fails the call with code **14001**
  (`ERROR_CODES.THUMBNAIL_NOT_FOUND`), so an app can show a file-type icon instead.
  The answer also carries the decryption metadata an encrypted resource needs
  (`encryptionVersion`, `encryptionEpoch`, `encryptionEpk`). The answer is no
  longer cached. A missing `resourceId` is refused before the call.

### Added

- `ERROR_CODES.THUMBNAIL_NOT_FOUND` (14001) and `ERROR_CODES.RESOURCE_NOT_FOUND`
  (801), the platform's own codes, passed through unchanged.

## 2.9.0 — 2026-12-10

Merkos 302's discovery app asked for these on Valu Boards (Reported issues:
API request A6, B1 and the two chatbot-tags requests).

### Added

- **`valu.CMS.resourceGet({resourceId} | {resourceIds})`: read files by id.**
  One id, or up to 50, read with the platform's own `resource:get` as the
  signed-in user, so its permission check applies. Answers
  `{resources, missing}`: the resource objects `CMS.resourceSearch` answers, in
  the order asked (a repeated id is read once), and the ids that do not exist or
  that the user may not see. A read that times out or a socket that is gone fails
  the whole call instead of calling a file missing. Scope `cms:read`, like the
  search.
- **`filesOnly` on `valu.CMS.resourceSearch`.** `filesOnly: true` leaves the
  folder records out of the page (the platform's `filterBy: 'noDirectory'`).
- **`valu.ValuGuru.listChatbots({tags?})`: the network's chatbot library, by
  tag.** The published chatbots of the current network's Valu Guru library that
  carry every given tag (case-insensitive), each with `chatbotId` (what
  `valu.ValuGuru.openChatbot` takes), `name`, `description`, `icon`, `category`,
  its full `tags` list, `author`, `ratingAvg` and `ratingCount`, so an app can
  build its own tag filter from one answer. A tag nobody uses answers an empty
  list. Served by Valu Social (embedded); new scope `valuguru:read`, basic tier:
  the library is what every member of the network can already browse.
- **`valu.ValuGuru.showChatbots({tags?})`.** Valu Social's `show-chatbots`
  intent (the library, filtered by tag) had no scope, so it was left untyped and
  would be refused once permissions are enforced. It is `ui:open` now, like the
  other Valu Guru screens, and a typed function.

- **`valu.Resources.createShareLink({resourceId, expires?})`: a link that opens
  a file for anyone.** The platform now refuses a private file's own address to
  anyone who is not signed in and allowed to see it. A share link is the
  deliberate way to make one file public: it answers
  `{url, shareToken, resourceId, createdBy, created, expires}`, and `url`
  (`/api/v0/resource/{id}?shareToken=…`) opens the file for anyone, signed in or
  not, whatever its belonging. Only someone who can edit the resource gets one.
  `expires` is an ISO 8601 date-time; without it the link never expires, and
  `expires` in the answer is null. Scope `resources:write`, consent tier: the
  user is asked before an app can make their files public.

## 2.8.0 — 2026-12-03

### Added

- **`valu.CMS.fileSearch` can search one folder and every folder below it.**
  New optional `folderId`: only files in that folder or in any folder below it,
  including files placed there as copies. Give it alone, or with the `roomId` or
  `communityId` that holds the folder; not with `propId` or `channelId`. A folder
  of another room or community than the one given is refused. It only narrows
  what the user may already see. Browsing a folder level by level stays with
  `CMS.resourceSearch`. Needs the Valu Social release that forwards `folderId`;
  until then the parameter is ignored and the whole network (or the room or
  community given) is searched.

## 2.7.0 — 2026-12-01

### Changed

- **The master API is `api.valu-social.com`.** Every default in the package that
  named `api.roomful.net` now names the new host: `DEFAULT_API_HOST` on
  `ValuSocketConnection`, `DEFAULT_MASTER` on `HostAuth`, the host and bridge
  defaults, and the `apiGate` the Config and the bridge's services hand to
  resource share links. A caller that passes its own `master`/`apiHost` is
  unaffected; a caller that relied on the default now talks to the new name, so
  take this version together with the deployment that serves it.
  `app.roomful.net` (the web app share links point at) and `dev.roomful.net` are
  unchanged.
- **The privacy audit accepts both names for the master.** `VALU_ORIGINS`
  (`src/scan/valuOrigins.js`) counts `https://api.valu-social.com` *and*
  `https://api.roomful.net` as inside Valu while the rename is in flight: an app
  audited before it names the old host for thumbnails and files, and failing it
  for a name change Valu made is a finding about us, not about the app. The old
  entry goes when the old name stops answering.

## 2.6.0 — 2026-12-01

### Added

- **`valu.Community.searchMyCommunities({filter, query?, cursor?, size?})`.**
  The communities the signed-in user belongs to in the current network, as
  `valu.Rooms.searchMyRooms` is for rooms: `filter` is `"all"` (joined),
  `"pinned"` or `"invites"` (pending invitations, each with an `invitation`).
  Answers `{communities, nextCursor}`; pass `nextCursor` back as `cursor` for
  the next page (empty = no more). Every community carries its entity link in
  `tag` (`@[community:communityId|Name]`). Served over the Roomful socket
  (`community:searchCommunities`, invitations from `request:listRequests`),
  scope `community:read`, consent tier, like `valu.Community.searchCommunities`.
  Valu Social declares it as the Community service's `search-my-communities`
  intent; only that intent was taken from the app's manifest.

## 2.5.0 — 2026-11-27

### Changed

- **`valu.CMS.fileSearch` needs its own consent, `cms:search`.** It searches,
  silently and at any time, every file the user may see in the network — their
  library and other people's files in rooms, communities and channels — so it
  no longer comes with `cms:read`, which an app asks for to let the user pick a
  file. The consent window says so: "Search every file you can see in this
  network at any time, in your library and in rooms, communities and channels,
  and see their names, details and where they are." `cms:read` keeps
  `valu.CMS.pickResource` and `valu.CMS.resourceSearch`, and its sentence now
  says what they do ("Let you pick a file to give this app, and look through
  the files of a room, community, channel or folder the app names."). Breaking
  for an app that calls `fileSearch` under `cms:read`: declare `cms:search` in
  `valu-permissions.json`, and the user is asked for it like any consent scope.

## 2.4.0 — 2026-11-25

### Changed

- **`valu.CMS.fileSearch` stays in one network and can search one place.**
  `networkId` is now required and must be the current network: networks never
  share files, and a search never leaves the current one (another network is
  refused). New optional `roomId` (with `propId`) or `communityId` (with
  `channelId`) narrow the search to that room, prop, community or channel,
  including files placed there as copies; a room and a community cannot be
  combined. Breaking for a caller of 2.3.0 that omitted `networkId`.

## 2.3.0 — 2026-11-23

### Added

- **`valu.CMS.fileSearch({query, types?, pageSize?, cursor?, networkId?})`.**
  Searches every file the user may see in the network (their library, rooms,
  communities and channels) by name, tags and content, through the Valu Guru
  RAG, and answers `{results: [{file, copies, moreCopies}], nextCursor,
  truncated, locations, notice?}`. Served by Valu Social itself
  (`embedded-served`, with its Valu Guru session token): `not_available` at
  the app's own address. Scope `cms:read`, consent tier, as
  `valu.CMS.resourceSearch`: under the permission rule the app declares it and
  the user is asked once. Only `CMS.file-search` was taken from the app's
  manifest; the other intents added there since the last snapshot are not part
  of this change.
- **`docs/migrating.md`, generated.** The "Migrate to Valu API 2" guide for app
  developers and their AI agents (docs.texpo.io/valu-api-migration): prose from
  `docs/migrating.template.md`, this release's version and the full
  `BRIDGE_REPLACEMENTS` table filled in by `npm run build`. Valu Docs copies it
  on every change, so each release updates the page.

## 2.2.0 — 2026-11-17

### Added

- **The last pointer calls apps made over the older bridge are typed.**
  `valu.Apps.loaded()` answers `{applicationIds}` — the apps open in the dock
  (was `app.getLoadedApplications`); `valu.Apps.getHeader(applicationId)`
  answers `{title, icon}` or `null` — the app's name and its icon drawn by the
  host (was `app.getApplicationHeader`); `valu.Users.getIcon({userId, size?})`
  answers `{url}` — a user's avatar URL (was `users.getIcon`, which answered a
  bare string). All three are served by Valu Social itself
  (`embedded-served`), with `aiguru:read` / `users:read` scopes.
- **`bridgeReplacement()` covers the rest.** `app.close` names
  `valu.Application.closeApplication()` (similar, not the same: it closes the
  calling app), `ux.colorScheme` / `ux.toggleColorScheme` name
  `valu.theme.scheme` / `valu.theme.toggle()`, and any `<app>.open` run-intent
  names `valu.Apps.open('<app>')`.

### Fixed

- `valu.Apps.isLoaded()`, `valu.Apps.has()` and `valu.Apps.list()` answer from
  a framed app. Valu Social never handled those intents, so each one came back
  "not supported"; it needs the Valu Social release that ships with this
  version.

## 2.1.0 — 2026-11-17

### Added

- **`valu.Developer.listApplicationApis()` and `valu.Developer.listMyApplicationApis()`**:
  the REST APIs the network's published apps declare, and the caller's own
  (drafts included), as typed intents (`developer:read`, inside Valu Social
  only). They were reachable only over the older bridge.
- The scanner names old calls the way Valu counts them, and sees direct postMessage bridge use.
  Every `bridge` finding carries `message` and `name`; `call` is unchanged.
- **Old bridge → typed function table.** `BRIDGE_REPLACEMENTS` / `bridgeReplacement(kind, name)`
  name the typed function that replaces each call an app makes over the older
  postMessage bridge (`api:run` pointer calls and their aliases, `run-intent`,
  service intents, `pushRoute` / `replaceRoute`, and `api:run-intent` / `api:service-intent` /
  `api:create-pointer` posted straight to the parent window):
  `bridgeReplacement('pointer-run', 'users.current')` is `valu.Users.current()`.
  Generated from the catalogue; exported from the package root and from
  `@arkeytyp/valu-api/src/scan/index.js`.
- **Typed app intents.** Every intent an app may send to Valu Social's own apps
  is a function on the `createValuApp()` object, on a namespace named by the
  app's title, or on the service of the same name: `valu.Chats.openChannel({ userId })`,
  `valu.Calendar.openCalendar({ source })`, `valu.MyCart.openCart()`,
  `valu.Rooms.showRoom({ roomId })` — 62 of them, generated from a new snapshot
  of valusocial-web's `PREDEFINED_APPLICATIONS`
  (`manifests/application-manifests.snapshot.json`, `npm run sync:manifests`).
  Each carries the scope Valu Social's bridge gives the same intent, takes
  `route` and `pushToHistory` too, and has a mode for the app's own address
  (`docs/connecting.md`, "Typed intents"). Valu Social's own intents (sign-out,
  LLM Debug, the staging Content Studio, Metaverse 2D's `agent-*`) and the two
  with no scope (`merchant.open-moderation`, `valuguru.show-chatbots`) are not
  functions; `docs/service-api.md` lists them.
- **`valu.Apps`**: `open(appId, { route })` and `send(appId, action, params)`
  for any app by id, a framed or Developer Portal one included (scoped when they
  run; the permission scanner reads a literal id and lists a dynamic one), and
  `isLoaded(appId)`, `list()`, `has(appId)` (the `AiGuru.is-application-loaded`
  / `get-applications` / `has-application` intents, now scoped `ui:open` as the
  matching API pointer commands are; inside Valu Social only).
- **`valu.route.push(path)`, `valu.route.replace(path)`, `valu.onRoute(handler)`**:
  the app's own route inside Valu Social, without `valu.bridge`.
- **More service intents typed**: `valu.CMS.pickResource(...)` (embedded only),
  `valu.RoomZones.*`, and the `RoomPoints` reads and writes the socket could
  answer (`listRoomPoints`, `saveRoomPoint`, `deleteRoomPoint`).
- **Intents over `api:call`.** Inside Valu Social a typed intent (old and new)
  and a route are an `api:call` with `intent: {target, id}` when Valu Social's
  `api:ready` says `valuApi.intents: true`; with an older Valu Social they keep
  going over the older bridge (`api:run-intent` to an app, `api:service-intent`
  to a service, `api:run-command`). Either way the call is held for `api:ready`
  and bounded by its timeout. At the app's own address an app intent that
  opens no window answers `not_available` without asking the host.
- **`createFrameServer({ intents, toFrame })`**, Valu Social's half: it answers
  those calls through the same checks and permission gate as a function
  (catalogue → `intents` given → params → gate with the bridge's scope → one
  bounded attempt → leak guard, which lets only `Application.get-identity-token`'s
  own token through). `services` is optional now (functions then answer 501),
  and `readyInfo` says `calls` and `intents` separately.

- **Which valu-api an app runs, reported at runtime.** Inside Valu Social
  (embedded mode) every message the app posts — `api:call` and the older bridge
  messages alike (`api:run-intent`, `api:service-intent`, `api:create-pointer`,
  `api:run`, `api:run-console`, `api:run-command`) — now carries `client`, this
  package's version (`src/version.js`). Additive: a Valu Social that does not
  know the key ignores it, and no protocol version moved. At its own address the
  host already got the version in `host:hello`; it now tells Valu Guru
  (`valuguru.apps.versions.use {appKey: 'ws:<address>', version, count: 1}`) over
  its own Guru client, once per page load per (app, version), a few seconds
  after `api:ready` (`versionReportDelayMs`, default 5 s) and only while the user
  is signed in. A `client` that is not a plain version is not reported; a Guru
  that does not know the op drops it. The Developer Portal uses the counts to
  tell a developer whose app runs an older valu-api, and the superAdmins which
  apps run what.

### Changed

- `scopeOfServiceIntent` skips the application-intent descriptors, so a name
  folded onto a service (`Rooms.show-room`) stays unscoped as a service intent:
  the bridge's gating does not move.
- The README and `docs/service-api.md` teach intents as functions;
  `sendIntent`, `callService`, API pointers and console commands are marked as
  being retired (Valu Social will close that bridge to apps).

## 2.0.0 — 2026-11-06

The first version 2 on npm (`npm install @arkeytyp/valu-api@^2`). Until now it
was installed from GitHub by commit (`github:Roomful/valu-api#b951fb7`, the same
code). From here on, a new version in `package.json` on `main` is a release:
`.github/workflows/npm.yml` tests it, publishes it (npm Trusted Publishing, no token) and tags the commit. The
package carries only what an app needs (`src`, `types`, `bin`, `manifests`,
`docs`, the READMEs): 2 MB instead of 25.

### Added

- **Service functions inside Valu Social (embedded mode).** An app framed by Valu
  Social calls `valu.Rooms.searchMyRooms()` exactly as at its own address and gets
  the same answer: `createValuApp()` sends every function but the `local` ones
  (which run in the page) as the same `api:call` the host gets, and Valu Social
  answers it with valu-api's own function over its own connection. It does so once
  its `api:ready` says `valuApi: {protocol: 1, calls: true, user, network}`; a call
  made before then waits for it, and without that key (an older Valu Social) the
  tree answers `501` as before. `valuApi` (the calls and the user) is taken only
  from a trusted parent origin: `hostOrigins` when the app gives it, otherwise the
  Valu origins the host trusts for sign-in (`DEFAULT_SIGN_IN_ORIGINS`, now defined
  in `src/host/origins.js` and re-exported by `src/host/Host.js`). Any other parent
  still binds the bridge for intents, but gets the `501` tree and a signed-out
  `auth.state`. A local Valu Social needs `hostOrigins: ['http://localhost:3005']`.
  No permissions inside Valu Social: no tiers, no grants, no consent. See
  [docs/connecting.md](docs/connecting.md#inside-valu-social).
- `createFrameServer({ services, appState?, log? })`, from the package root and
  `@arkeytyp/valu-api/src/embed/FrameServer.js`: what Valu Social mounts to answer
  its framed apps, one per framed app, over
  `connectValuServices({ socket, userId, applicationId: <the app's slug>, cache: null })`
  (the app's storage shelf is addressed by that slug, as at the host).
  `readyInfo({ user, network })` is the `valuApi` key of `api:ready`;
  `handle(message)` is the ack of one `api:call`: the host's checks less sign-in
  and the permission gate (`404`; `501` for `local`, and `app-state` without an
  app state; `400`), ONE attempt bounded by the call's `timeoutMs` (at most 30 s),
  the host's leak guard. Never rejects; no DOM.
- `createValuApp({ readyTimeoutMs })`, default 10 000: how long to wait for
  `api:ready`. Embedded: `valu.ready` rejects `host_unreachable` after it, the
  calls held for it (and later ones) answer `503 host_unreachable` with
  `retryable: true`, and `connection` is `offline`; a late `api:ready` still
  serves calls. Dedicated: the host handshake's bound, as before.
- `ServiceClient.call(name, params, { appState })` (and `ValuServiceApi.call`): the
  application state one call's handler reads, in place of the transport's. The
  frame server gives its app state to every call this way.

- `hostPath` on `createValuApp` and `HostTransport`: where on `hostOrigin` the host
  page is, `/host/` by default. The consent page is `consent.html` beside it.
  valusocial-web's web host is served from the root of its own origin:
  `createValuApp({ hostOrigin: 'https://api.valuguru.app', hostPath: '/' })`.

- `createValuApp(options)`: the one entry point an app uses. It returns one
  object with the bridge (`callService`, `sendIntent`, `onCommerceEvent`,
  `addEventListener`), the service tree (`valu.Users.current()`,
  `valu.data.Users.current()`) and `auth`, `network` and `connection`. A
  top-level page (or `?valu-mode=dedicated`) is **dedicated**: the page runs on a
  hidden host iframe, signs the user in through a popup (`valu.auth.signIn()`,
  from a click) and has its calls checked against the app's grants, with the
  consent dialog opened on `consent_required` when the call came from a click. A
  framed page is **embedded**: the bridge as it always was, and the service
  functions answered by Valu Social (above). See
  [docs/connecting.md](docs/connecting.md#dedicated-mode--createvaluapp).
- `valu.call(name, params, options)`, `valu.invoke(name, params, options)` and
  `valu.toolDefinitions(filter)` on the object `createValuApp` returns: the
  by-name surface of the services tree, over the same client and transport as
  `valu.Users.current()` (so the consent retry applies), in both modes.
- `createValuApp({ hostOrigins })`: embedded mode's optional pin on the origins
  the embedding application's `api:ready` may come from.
- `HostTransport`, exported from the package entry: the page's side of the host
  bridge, used by `createValuApp`.
- Types for both, and for the auth and connection state and the error codes
  (`types/valu-api.d.ts`).

### Changed

- **Embedded bridge hardening** (`PostMessageTransport`). It used to take
  `api:ready` from any window and re-point every later message at its sender, so
  any frame or opener that could post to the page could take the bridge over.
  Now: `api:ready` is accepted only from `window.parent` when the page is framed;
  the origin of the first one is bound, and replies, triggers and further
  `api:ready` messages are taken only from that window and origin; everything
  else is dropped. There is no default origin list; `hostOrigins` (above) pins one.
  A page that is not framed has no parent to name, so its first `api:ready` binds,
  subject to `hostOrigins`, as before.
- `package.json` has an `exports` map now. These subpaths resolve: the package
  itself, `src/*` (the host page imports `src/host/*`), `manifests/*` (the
  service manifest snapshot), `types/*.d.ts` and `types/*` (the declarations, by
  package path, for `/// <reference types>` and for TypeScript under
  node16/nodenext) and `package.json`. Anything else, `scripts/*` say, is no
  longer importable by package path. `test/package-exports.test.js` runs the map
  against a symlinked install.
- The rule on service functions: they run over a connection (`SocketTransport`),
  over the host bridge (`HostTransport`), which checks the app's grants before
  every call, or, inside Valu Social, over Valu Social's connection
  (`EmbeddedTransport` posting `api:call` to the frame server).
  `PostMessageTransport` itself still serves none
  ([docs/authorization.md](docs/authorization.md)).
- Embedded `auth`: `auth.state` is Valu Social's user and network from
  `api:ready` (`{signedIn: user !== null, user, network}`, the dedicated shape), not
  always signed out; `signIn()` resolves it when there is a user (it used to reject
  `not_available` always) and still rejects `not_available` when there is none;
  `requestConsent()` resolves `true` without asking (it used to reject
  `not_available`); `signOut()` still rejects `not_available`. `fetchImpl` and
  `localTransport` apply in embedded mode too.
- Client follows the host: an `auth` push with `reason: 'timeout'` (the host gave
  up redeeming the sign-in token) rejects a waiting `signIn()` with `timeout` at
  once, not after its own five minutes. `createValuApp`'s `auth.state` and
  `connection.state` read the signed-in-while-`connecting` start and an
  `unavailable` push with `signedIn: true`; `valu.ready` still resolves at
  `api:ready`. Types: `ValuAuthReason` has `timeout`, `bad_origin` is gone from the
  error codes (the host no longer sends it), `not_a_member` is documented as a
  `401` call refusal and an intent code.
- `SocketTransport.socket` is now `ValuSocket | null`. `socket: null` builds a
  transport with no socket: it serves the `local` functions (`Http.*`, `Time.*`,
  the resource-URL builders) and answers every other one `503`. Code that read
  `transport.socket` must handle `null`. `SocketTransport.connected` is `false`
  without a socket even though the `local` functions work, so it is not a
  readiness gate for such a transport; `createValuApp` does not use it as one
  (`valu.ready` and `valu.connection.state` are the gates).
- `PostMessageTransport` takes the embedding window from its `target` (the
  constructor option) rather than from `globalThis.parent`, when it decides which
  window may bind the bridge with `api:ready`. A custom `target` without a
  `parent` property now skips the parent pin (the first `api:ready` binds, subject
  to `hostOrigins`); it used to fall back to `globalThis.parent`. The default
  target (`globalThis`) is unchanged.

### Host

- A stored session no longer holds `api:ready` back: the host waits at most
  `readyWaitMs` (5 s) for the session check and the master together, and the
  user is signed in from storage meanwhile. `api:ready` now says the state of
  the link (`host.connection`): `ready`, or `connecting` while the master still
  opens, followed by `auth` and `connection ready` when it does. `HostTransport`
  takes that state.
- A stored session whose check or master cannot be reached is no longer
  signed out: the app hears `auth {signedIn: true, reason: 'unavailable'}` and
  `connection reconnecting` (or `offline`), and the host retries (1 s doubling
  to 30 s, +-20 %, at once on `online`) until the master opens it or refuses it
  (`session_expired`, a sign-out as before).
- Signing in again in one tab replaces the shared stored session instead of
  clearing it first, so the other tabs move to the new session rather than to
  `signed_out_elsewhere`; a signed-out tab adopts a session another tab signs
  in with; a storage change that arrives while the host starts is no longer
  lost; a `valu-host:token` message without a token is ignored.
- After a sign-in that ends `not_a_member`, calls answer 401 `not_a_member`
  (intents and consent `not_a_member` too) instead of `sign_in_required`, until
  the next sign-in attempt starts.
- `app-state` functions (`Developer.*`, `VerusWallet.get-balance`) answer 501
  `not_available` before their scope is weighed, so no consent is ever asked
  for them (`Developer.*` answered 403 before). A service function sent as a
  raw `api:service-intent` names the SDK method to call (`use
  valu.Users.current()`).
- A redeem that takes longer than 15 s answers `timeout` (pushed as the `auth`
  reason) and stores nothing.
- The consent popup's Allow and Don't allow stay disabled until the window has
  been visible and focused for 600 ms, and again after every return to it.
- `HostTransport` keeps recovering a host that died: a failed recovery
  handshake is tried again (1 s doubling to 30 s, +-20 %, at once on `online`)
  with calls held and the state `reconnecting`; only `unknown_app`, `nested` and
  `protocol_unsupported` end it with `connection offline`. An iframe the page
  removed starts a recovery instead of failing the call with 503. A request
  held meanwhile (`signOut()`, a consent, an intent) waits at most its
  `timeoutMs`, else 30 s, then rejects `host_unreachable` with `retryable:
  true`. When the new host is still `connecting`, `reconnected: true` comes
  with its first `ready` push instead of the replacement's.
- A tab whose master becomes unreachable is pushed `connection reconnecting`
  before `auth {reason: 'unavailable'}`, never `ready` with `unavailable`.
- `veruswallet:read` is a `forbidden` scope, no longer `consent`: its only
  function, `VerusWallet.get-balance`, is on the `app-state` channel and the
  host answers it 501, so a consent for it would grant nothing. A consent
  request naming it is refused (`invalid_request`).
- The host's resolver lookup is bounded at 4 s (was 10 s), so hello to
  `api:ready` (resolve plus the 5 s stored-session wait) stays under the
  client's 10 s.
- Removed: the unused `brandOrigins` host config and `HOST_ERRORS.BAD_ORIGIN`.
