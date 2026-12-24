// ===========================================================================
// Resources — 9 functions: 3 `local`, 6 `roomful`.
//
// The three URL builders take no network at all: a resource's public links are
// an origin plus its id, which is why the plan classes them local and why the
// server can build them with no socket (valu-tools/resources.ts).
//
// `get-thumbnail-url` is NOT one of them. A thumbnail exists only once the
// server has made one, and it never makes one for some types (.doc, video), so
// a URL built here pointed at a picture that may not exist. It asks
// `resource:getThumbnailUrl`, as the app does: the answer carries the
// decryption metadata an encrypted resource needs, and a file with no
// thumbnail fails the call with 14001 (ERROR_CODES.THUMBNAIL_NOT_FOUND).
// ===========================================================================
import { ok, rpc, str, list, limit, invalid } from './support.js';
import { RESOURCE_PREVIEW, RESOURCE_LINK } from '../../Config.js';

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
export function shareLinkFrom(token, apiGate) {
  return {
    url: `${apiGate}/api/v0/resource/${encodeURIComponent(token.resourceId)}?shareToken=${encodeURIComponent(token.shareToken ?? '')}`,
    shareToken: token.shareToken ?? '',
    resourceId: token.resourceId,
    createdBy: token.createdBy || null,
    created: timeOf(token.created),
    expires: timeOf(token.expires),
  };
}

export function register(registry) {
  registry
    .define('Resources.generate-public-url', (params, ctx) =>
      ok({ url: `${ctx.config.webBase}/${RESOURCE_PREVIEW}/${id(params.resourceId)}` }))

    .define('Resources.generate-best-view-url', (params, ctx) =>
      ok({ url: `${ctx.config.webBase}/${RESOURCE_LINK}/${id(params.resourceId)}` }))

    .define('Resources.generate-direct-public-url', (params, ctx) =>
      ok({ url: `${ctx.config.apiGate}/api/v0/resource/${id(params.resourceId)}` }))

    .define('Resources.get-thumbnail-url', (params, ctx) => {
      const resourceId = str(params.resourceId).trim();
      if (!resourceId) return invalid('resourceId is required');
      const thumbnailSize = Math.trunc(Number(params.thumbnailSize) || 256);
      return rpc(ctx, 'resource:getThumbnailUrl', { resourceId, thumbnailSize });
    })

    // The file itself, for the signed-in user. The gate's address above opens
    // only a public file; this asks the server, which checks access and signs a
    // URL. Its refusal (803, 704, 801) fails the call.
    .define('Resources.get-resource-url', (params, ctx) => {
      const resourceId = str(params.resourceId).trim();
      if (!resourceId) return invalid('resourceId is required');
      return rpc(ctx, 'resource:getResourceUrl', { resourceId });
    })

    // A share link: a URL that opens the resource for anyone, signed in or
    // not, whatever its belonging. The resource's own addresses stop working
    // outside the app once the file is private (the gate answers 704); this is
    // the deliberate way to make one public. Only someone who can edit the
    // resource gets a token. Same answer as the app's ResourceService
    // (valusocial-web src/Services/Resources/shareLink.js).
    .define('Resources.create-share-link', (params, ctx) => {
      const resourceId = str(params.resourceId).trim();
      if (!resourceId) return invalid('resourceId is required');
      const expires = shareExpiry(params.expires);
      if (expires === INVALID) {
        return invalid(`expires must be an ISO 8601 date-time, a Date or a Unix time in milliseconds, got ${JSON.stringify(params.expires)}`);
      }
      return rpc(ctx, 'resource:createShareToken', expires ? { resourceId, expires } : { resourceId },
        (data) => shareLinkFrom({ ...data.token, resourceId: data.token?.resourceId || resourceId }, ctx.config.apiGate));
    })

    // Every token of the file, as the links they open. Only someone who can edit
    // the resource gets them (704 otherwise).
    .define('Resources.list-share-links', (params, ctx) => {
      const resourceId = str(params.resourceId).trim();
      if (!resourceId) return invalid('resourceId is required');
      return rpc(ctx, 'resource:listShareTokens', { resourceId }, (data) => ({
        links: list(data.tokens).map((token) => shareLinkFrom({ ...token, resourceId: token.resourceId || resourceId }, ctx.config.apiGate)),
      }));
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
