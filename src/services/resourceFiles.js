// ===========================================================================
// Which address opens a file, and for whom.
//
//   a PUBLIC file    its plain URL on the API. Permanent, no token.
//   a PRIVATE file   outside Valu: a share link (`?shareToken=`), which can be
//                    revoked. For the signed-in user: the bytes, as a Blob.
//
// A storage (bucket) URL opens a file for anyone holding it, for weeks, and
// nothing ends it early. So it is only ever fetched here, never handed out.
//
// Whether a file is public is the server's answer, not a guess: what makes it
// so (its folder, room, community) is known only there. The metadata route is
// asked with no session: what a stranger may read, anyone may.
//
// Shared with Valu Social's own ResourceService (valusocial-web), which answers
// the same functions as intents.
// ===========================================================================
import { ERROR_CODES } from '../Errors.js';

const RESOURCE = '/api/v0/resource';

/** How long "public" or "private" is believed by the deprecated URL functions. */
const VISIBILITY_TTL_MS = 5 * 60_000;
const VISIBILITY_MAX = 500;

/** A question whose answer only picks the nicer of two working URLs may not hold a call for long. */
const LOOKUP_TIMEOUT_MS = 5_000;

const segment = (id) => encodeURIComponent(String(id).trim());

/** An Error with the platform's code on it. */
const failure = (code, message) => Object.assign(new Error(message), { code });

export const PRIVATE_FILE_MESSAGE = 'This file is private, so it has no public URL. '
  + 'Use Resources.createShareLink to open it outside Valu, or Resources.getFile to show it to the signed-in user.';

/** A public file's URL, or its picture's with `thumbnailSize`. Opens nothing private. */
export function publicFileUrl(apiGate, resourceId, thumbnailSize) {
  const size = Math.trunc(Number(thumbnailSize));
  return size > 0
    ? `${apiGate}${RESOURCE}/thumbnail/${size}/${segment(resourceId)}`
    : `${apiGate}${RESOURCE}/${segment(resourceId)}`;
}

/** A user's avatar: public for everyone, and always the current one. */
export const publicAvatarUrl = (apiGate, userId, size) =>
  `${apiGate}${RESOURCE}/thumbnail/user/size/${Math.trunc(Number(size)) || 256}/${segment(userId)}`;

/**
 * Whether a share link may go through the API's proxy, which sends the bytes
 * itself, so the link never shows a storage URL. Not for:
 *   video and audio   the proxy sends no part of a file, so they could not seek
 *   html, svg, xml    a script in one would run on the API's own origin
 *   roomful#…         no stored file: the link leads to another site
 */
const canProxy = (contentType) => {
  const type = String(contentType ?? '').toLowerCase();
  return /^(image|text|font|model|application)\//.test(type) && !/html|xml|mpegurl|javascript|ecmascript/.test(type);
};

/** The URL of a share link. An unknown `contentType` gets the link that works for every file. */
export function shareLinkUrl(apiGate, resourceId, shareToken, contentType) {
  const path = canProxy(contentType) ? `${RESOURCE}/proxy` : RESOURCE;
  return `${apiGate}${path}/${segment(resourceId)}?shareToken=${encodeURIComponent(shareToken ?? '')}`;
}

/** `run(signal)`, given up after `timeoutMs`; every failure has a code and names no URL. */
async function bounded(timeoutMs, what, run) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await run(controller.signal);
  } catch (error) {
    if (error?.code && error.name !== 'AbortError') throw error;
    if (controller.signal.aborted) throw failure(ERROR_CODES.TIMEOUT, `${what} took longer than ${timeoutMs} ms`);
    throw failure(ERROR_CODES.DISCONNECTED, `${what} failed`);
  } finally {
    clearTimeout(timer);
  }
}

const fetchOf = (fetchImpl) => {
  const doFetch = fetchImpl ?? globalThis.fetch?.bind(globalThis);
  if (typeof doFetch !== 'function') throw failure(ERROR_CODES.UNSUPPORTED, 'this runtime has no fetch');
  return doFetch;
};

/**
 * What somebody who is not signed in may read of a file: its record. With
 * `shareToken`, what the holder of that link may.
 *
 * @param {{fetchImpl?: Function, apiGate: string, resourceId: string, shareToken?: string, timeoutMs?: number}} options
 * @returns {Promise<object>} the resource
 * @throws {Error} `code` 704 (private), 801 (no such file), or 503/504 when the server gave no answer
 */
export async function readAsStranger({ fetchImpl, apiGate, resourceId, shareToken, timeoutMs = LOOKUP_TIMEOUT_MS }) {
  const doFetch = fetchOf(fetchImpl);
  const token = shareToken ? `?shareToken=${encodeURIComponent(shareToken)}` : '';
  const answer = await bounded(timeoutMs, 'Asking whether the file is public', async (signal) => {
    const response = await doFetch(`${apiGate}${RESOURCE}/metadata/${segment(resourceId)}${token}`, {
      credentials: 'omit', cache: 'no-store', signal,
    });
    return response.json();
  });
  if (answer?.data) return answer.data;
  const code = Number(answer?.error?.code);
  if (!code) throw failure(ERROR_CODES.DISCONNECTED, 'Asking whether the file is public failed');
  throw failure(code, answer.error.message || 'The file cannot be read');
}

/** The URL of a file the server says is public. Throws 704 with what to use instead when it is not. */
export async function checkedPublicUrl({ thumbnailSize, ...lookup }) {
  try {
    await readAsStranger(lookup);
  } catch (error) {
    if (error.code === ERROR_CODES.NO_PERMISSIONS || error.code === ERROR_CODES.ROOM_IS_PRIVATE) {
      throw failure(ERROR_CODES.NO_PERMISSIONS, PRIVATE_FILE_MESSAGE);
    }
    throw error;
  }
  return publicFileUrl(lookup.apiGate, lookup.resourceId, thumbnailSize);
}

/** fetch → file → `{at, isPublic}`; per fetch, so per runtime. */
const visibility = new WeakMap();

/**
 * Whether anyone may open the file. Never fails: with no answer it is `false`,
 * and the caller does what it does for a private one. Remembered for 5 minutes,
 * except when there was no answer.
 */
export async function isPublicFile(lookup) {
  const key = lookup.fetchImpl ?? globalThis.fetch;
  if (typeof key !== 'function') return false;
  if (!visibility.has(key)) visibility.set(key, new Map());
  const known = visibility.get(key);
  const id = `${lookup.apiGate}\n${String(lookup.resourceId).trim()}`;
  const hit = known.get(id);
  if (hit && Date.now() - hit.at < VISIBILITY_TTL_MS) return hit.isPublic;

  const isPublic = readAsStranger(lookup).then(() => true, (error) => {
    if (error.code === ERROR_CODES.DISCONNECTED || error.code === ERROR_CODES.TIMEOUT) known.delete(id);
    return false;
  });
  known.delete(id);
  known.set(id, { at: Date.now(), isPublic });
  if (known.size > VISIBILITY_MAX) known.delete(known.keys().next().value);
  return isPublic;
}

/** The file's type, read through one of its share links; `''` when it cannot be read. */
export const sharedContentType = async (lookup) =>
  readAsStranger(lookup).then((resource) => resource?.metadata?.contentType ?? '', () => '');

/**
 * The bytes behind a storage URL. The URL stays here: no error names it.
 * @returns {Promise<Blob>}
 */
export async function downloadFile({ fetchImpl, url, timeoutMs }) {
  const doFetch = fetchOf(fetchImpl);
  return bounded(timeoutMs, 'Downloading the file', async (signal) => {
    const response = await doFetch(url, { credentials: 'omit', signal });
    if (!response.ok) throw failure(ERROR_CODES.DISCONNECTED, `Downloading the file failed: HTTP ${response.status}`);
    return response.blob();
  });
}

/** What `getFile` and `getThumbnail` answer: the Blob, and what is known about it. */
export function fileAnswer(file, { url: _storageUrl, ...signed }, { name, contentType } = {}) {
  return {
    file,
    ...(name === undefined ? {} : { name }),
    contentType: contentType || file.type || '',
    size: file.size,
    ...(signed.encryptionVersion ? {
      encryptionVersion: signed.encryptionVersion,
      encryptionEpoch: signed.encryptionEpoch,
      encryptionEpk: signed.encryptionEpk,
    } : {}),
  };
}
