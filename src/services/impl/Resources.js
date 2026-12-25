// ===========================================================================
// Resources — 13 functions: 5 `local`, 8 `roomful`.
//
// Which one opens a file, and for whom, is ../resourceFiles.js: `get-public-url`
// for a public file, `create-share-link` for a private one outside Valu,
// `get-file` and `get-thumbnail` for the signed-in user, `get-page-url` for its
// page. `get-resource-url`, `get-thumbnail-url`, `generate-public-url` and
// `generate-direct-public-url` are deprecated for those.
//
// The URL builders take no network at all: a resource's page is an origin plus
// its id, which is why the plan classes them local and why the server can build
// them with no socket (valu-tools/resources.ts).
//
// `get-thumbnail-url` is NOT one of them. A thumbnail exists only once the
// server has made one, and it never makes one for some types (.doc, video), so
// a URL built here pointed at a picture that may not exist. It asks
// `resource:getThumbnailUrl`, as the app does: the answer carries the
// decryption metadata an encrypted resource needs, and a file with no
// thumbnail fails the call with 14001 (ERROR_CODES.THUMBNAIL_NOT_FOUND).
// ===========================================================================
import { ok, fail, rpc, raw, str, list, limit, invalid, isAckError } from './support.js';
import { RESOURCE_PREVIEW, RESOURCE_LINK } from '../../Config.js';
import { ERROR_CODES } from '../../Errors.js';
import {
  checkedPublicUrl, downloadFile, fileAnswer, isPublicFile, publicFileUrl, readAsStranger, shareLinkUrl, sharedContentType,
} from '../resourceFiles.js';

const id = (value) => encodeURIComponent(String(value).trim());

const INVALID = Symbol('invalid expires');
/** The server's "never expires": no time, or Go's zero time. */
const NEVER = /^0001-01-01T00:00:00/;

/**
 * `expires` as the server reads it (ISO 8601), undefined for "never", INVALID
 * for anything that is no date-time. A Date or Unix milliseconds are accepted
 * too: the server refuses milliseconds as a number.
 */
export function shareExpiry(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' && typeof value !== 'number' && !(value instanceof Date)) return INVALID;
  const date = value instanceof Date ? value : new Date(typeof value === 'string' ? value.trim() : value);
  return Number.isNaN(date.getTime()) ? INVALID : date.toISOString();
}

/** The server's timestamp as ISO 8601, null for "never". */
function timeOf(value) {
  if (value === undefined || value === null || value === '' || value === 0 || NEVER.test(String(value))) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

/** The token the server made, and the URL to hand out. */
export function shareLinkFrom(token, apiGate, contentType) {
  return {
    url: shareLinkUrl(apiGate, token.resourceId, token.shareToken, contentType),
    shareToken: token.shareToken ?? '',
    resourceId: token.resourceId,
    createdBy: token.createdBy || null,
    created: timeOf(token.created),
    expires: timeOf(token.expires),
  };
}

/** What asking the server about a file as nobody takes. */
const lookupOf = (ctx, resourceId) => ({ fetchImpl: ctx.fetchImpl, apiGate: ctx.config.apiGate, resourceId });

/** `run()`'s data as an ack, and what it throws as the failed one. */
const acked = (run) => run().then(ok, (error) => fail(error?.code ?? ERROR_CODES.DISCONNECTED, error?.message ?? String(error)));

const isLive = (link) => !link.expires || Date.parse(link.expires) > Date.now();

const sizeOf = (params) => Math.trunc(Number(params.thumbnailSize) || 256);

export function register(registry) {
  registry
    // Asks first: a URL that would not open is never handed out.
    .define('Resources.get-public-url', async (params, ctx) => {
      const resourceId = str(params.resourceId).trim();
      if (!resourceId) return invalid('resourceId is required');
      return acked(async () => ({
        url: await checkedPublicUrl({ ...lookupOf(ctx, resourceId), thumbnailSize: params.thumbnailSize, timeoutMs: ctx.timeoutMs }),
      }));
    })

    // The bytes, not a URL: the server checks access and signs a storage URL,
    // which is fetched here and goes no further. The name is the record's; a
    // file whose record cannot be read still comes, without one.
    .define('Resources.get-file', async (params, ctx) => {
      const resourceId = str(params.resourceId).trim();
      if (!resourceId) return invalid('resourceId is required');
      const [signed, record] = await Promise.all([
        rpc(ctx, 'resource:getResourceUrl', { resourceId }),
        raw(ctx, 'resource:get', { resource: resourceId }),
      ]);
      if (isAckError(signed)) return signed;
      const resource = isAckError(record) ? null : record?.data?.resource;
      return acked(async () => fileAnswer(
        await downloadFile({ fetchImpl: ctx.fetchImpl, url: signed.data.url, timeoutMs: ctx.timeoutMs }),
        signed.data,
        { name: str(resource?.metadata?.fileName) || str(resource?.title), contentType: str(resource?.metadata?.contentType) },
      ));
    })

    .define('Resources.get-thumbnail', async (params, ctx) => {
      const resourceId = str(params.resourceId).trim();
      if (!resourceId) return invalid('resourceId is required');
      const signed = await rpc(ctx, 'resource:getThumbnailUrl', { resourceId, thumbnailSize: sizeOf(params) });
      if (isAckError(signed)) return signed;
      return acked(async () => fileAnswer(
        await downloadFile({ fetchImpl: ctx.fetchImpl, url: signed.data.url, timeoutMs: ctx.timeoutMs }), signed.data,
      ));
    })

    .define('Resources.get-page-url', (params, ctx) =>
      ok({ url: `${ctx.config.webBase}/${RESOURCE_PREVIEW}/${id(params.resourceId)}` }))

    .define('Resources.generate-public-url', (params, ctx) =>
      ok({ url: `${ctx.config.webBase}/${RESOURCE_PREVIEW}/${id(params.resourceId)}` }))

    .define('Resources.generate-best-view-url', (params, ctx) =>
      ok({ url: `${ctx.config.webBase}/${RESOURCE_LINK}/${id(params.resourceId)}` }))

    .define('Resources.generate-direct-public-url', (params, ctx) =>
      ok({ url: `${ctx.config.apiGate}/api/v0/resource/${id(params.resourceId)}` }))

    // Deprecated. A public file answers its Valu URL; a private one still the
    // storage URL, until the apps that ask for it have moved to `get-thumbnail`.
    .define('Resources.get-thumbnail-url', async (params, ctx) => {
      const resourceId = str(params.resourceId).trim();
      if (!resourceId) return invalid('resourceId is required');
      const thumbnailSize = sizeOf(params);
      const [ack, isPublic] = await Promise.all([
        rpc(ctx, 'resource:getThumbnailUrl', { resourceId, thumbnailSize }),
        isPublicFile(lookupOf(ctx, resourceId)),
      ]);
      if (isAckError(ack) || !isPublic) return ack;
      return ok({ ...ack.data, url: publicFileUrl(ctx.config.apiGate, resourceId, thumbnailSize) });
    })

    // The file itself, for the signed-in user. The gate's address above opens
    // only a public file; this asks the server, which checks access and signs a
    // URL. Its refusal (803, 704, 801) fails the call. Deprecated, as above.
    .define('Resources.get-resource-url', async (params, ctx) => {
      const resourceId = str(params.resourceId).trim();
      if (!resourceId) return invalid('resourceId is required');
      const [ack, isPublic] = await Promise.all([
        rpc(ctx, 'resource:getResourceUrl', { resourceId }),
        isPublicFile(lookupOf(ctx, resourceId)),
      ]);
      if (isAckError(ack) || !isPublic) return ack;
      return ok({ ...ack.data, url: publicFileUrl(ctx.config.apiGate, resourceId) });
    })

    // A share link: a URL that opens the resource for anyone, signed in or
    // not, whatever its belonging. The resource's own addresses stop working
    // outside the app once the file is private (the gate answers 704); this is
    // the deliberate way to make one public. Only someone who can edit the
    // resource gets a token. A public file needs none, so none is made. Same
    // answer as the app's ResourceService
    // (valusocial-web src/Services/Resources/shareLink.js).
    .define('Resources.create-share-link', async (params, ctx) => {
      const resourceId = str(params.resourceId).trim();
      if (!resourceId) return invalid('resourceId is required');
      const expires = shareExpiry(params.expires);
      if (expires === INVALID) {
        return invalid(`expires must be an ISO 8601 date-time, a Date or a Unix time in milliseconds, got ${JSON.stringify(params.expires)}`);
      }
      const lookup = lookupOf(ctx, resourceId);
      if (await readAsStranger(lookup).then(() => true, () => false)) {
        return ok({
          url: publicFileUrl(ctx.config.apiGate, resourceId), shareToken: null, resourceId, createdBy: null, created: null, expires: null,
        });
      }
      const made = await rpc(ctx, 'resource:createShareToken', expires ? { resourceId, expires } : { resourceId });
      if (isAckError(made)) return made;
      const token = { ...made.data.token, resourceId: made.data.token?.resourceId || resourceId };
      return ok(shareLinkFrom(token, ctx.config.apiGate, await sharedContentType({ ...lookup, shareToken: token.shareToken })));
    })

    // Every token of the file, as the links they open. Only someone who can edit
    // the resource gets them (704 otherwise).
    .define('Resources.list-share-links', async (params, ctx) => {
      const resourceId = str(params.resourceId).trim();
      if (!resourceId) return invalid('resourceId is required');
      const ack = await rpc(ctx, 'resource:listShareTokens', { resourceId });
      if (isAckError(ack)) return ack;
      const tokens = list(ack.data.tokens).map((token) => ({ ...token, resourceId: token.resourceId || resourceId }));
      const live = tokens.find((token) => isLive({ expires: timeOf(token.expires) }));
      const contentType = live ? await sharedContentType({ ...lookupOf(ctx, resourceId), shareToken: live.shareToken }) : '';
      return ok({ links: tokens.map((token) => shareLinkFrom(token, ctx.config.apiGate, contentType)) });
    })

    // The server refuses the token from the next request. A storage URL someone
    // already got through the link lives on until it expires.
    .define('Resources.revoke-share-link', (params, ctx) => {
      const resourceId = str(params.resourceId).trim();
      if (!resourceId) return invalid('resourceId is required');
      const shareToken = str(params.shareToken).trim();
      if (!shareToken) return invalid('shareToken is required');
      return rpc(ctx, 'resource:revokeShareToken', { resourceId, shareToken }, () => ({}));
    })

    // The one that does go to the socket: the shared bot-avatar directory,
    // searched like any other belonging. The network's deny tags are an APPLICATION
    // policy (networkAvatars.js) — without them the SDK returns the directory
    // as the platform stored it, and the application filters.
    .define('Resources.list-bot-avatars', (params, ctx) => rpc(ctx, 'resource:searchBelonging', {
      belonging: BOT_AVATARS_BELONGING,
      limit: limit(params.limit, 50),
      query: '',
      cursor: '',
    }, (data) => ({
      avatars: (data.resources ?? []).map((r) => ({
        id: r.id,
        name: str(r.title) || str(r.metadata?.fileName),
        tags: Array.isArray(r.tags) ? r.tags : [],
      })),
    })));

  return registry;
}

/**
 * The shared directory bot avatars live in — a fixed platform directory, not a
 * per-network one (valusocial-web src/Configs/networkAvatars.js:23).
 */
export const BOT_AVATARS_BELONGING = 'directory:18ba332a-4e5b-89fb-a188-83cf7c6272fb';
