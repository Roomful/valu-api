// ===========================================================================
// The site's valu-api version, and a refusal that a version gap explains.
//
// An app is built with one valu-api; the site that answers its calls (the host
// page, or Valu Social framing it) runs its own copy, deployed on its own
// schedule. The site names its version in `api:ready` (`host.version`
// dedicated, `valuApi.version` embedded). When a site OLDER than the app
// refuses a call in one of the ways an older copy does, the client adds why:
//
//   unknown_function   the site's catalogue has no such function;
//   not_available      the site's copy still runs it in the app page;
//   400 "<key>: ..."   the site's own param check (validationAck), with its
//                      older param list.
//
// Only for a function on the `roomful` channel, which every site serves: there
// these answers can only come from an older catalogue. Intents, app-state and
// local functions get the same answers BY DESIGN from a site of any version
// (an intent that runs only inside Valu Social, `Apps.send` at the app's own
// address, the app-state channel the host page never serves), so a version gap
// is never offered as the reason for them.
//
// `code` and `message` stay as they were, so an app that switches on them keeps
// working; `description`, `hostVersion` and `clientVersion` are added. Nothing
// is added when either version is unknown or the site is not older: a wrong
// "your site is too old" is worse than none.
//
// No imports, no I/O.
// ===========================================================================

/** `MAJOR.MINOR.PATCH`, with an optional pre-release tag. */
const PLAIN_VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

const VERSION_GAP_MESSAGES = new Set(['unknown_function', 'not_available']);

/**
 * The version, when it is a plain one; otherwise null (`'v2.10.0'`, a number, `'test'`).
 * @param {unknown} value
 * @returns {string | null}
 */
export function plainVersion(value) {
  return typeof value === 'string' && PLAIN_VERSION_RE.test(value) ? value : null;
}

const parts = (version) => version.split('-')[0].split('.').map(Number);

/**
 * Is `host` lower than `client`, on major.minor.patch? A pre-release tag is ignored.
 * @param {string} host
 * @param {string} client
 */
export function isOlderVersion(host, client) {
  const a = parts(host);
  const b = parts(client);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

/**
 * The refusal with the reason added, when an older site gave it; null when
 * there is nothing to explain. The ack given is not changed.
 * @param {import('./socket/ValuSocket.js').ValuAck | null | undefined} ack
 * @param {{key: string, channel: string} | null | undefined} descriptor The function called.
 * @param {string | null} hostVersion
 * @param {string | null} clientVersion
 * @returns {import('./socket/ValuSocket.js').ValuAck | null}
 */
export function explainRefusal(ack, descriptor, hostVersion, clientVersion) {
  if (descriptor?.channel !== 'roomful') return null;
  const { key } = descriptor;
  const error = ack?.error;
  if (!error || typeof error !== 'object' || error.status === false) return null;
  const host = plainVersion(hostVersion);
  const client = plainVersion(clientVersion);
  if (!host || !client || !isOlderVersion(host, client)) return null;

  const { message } = error;
  const gap = VERSION_GAP_MESSAGES.has(message)
    || (error.code === 400 && typeof message === 'string' && message.startsWith(`${key}: `));
  if (!gap) return null;

  const sentence = `This site runs valu-api ${host} and the app ${client}: the site probably does not know this call or these params yet.`;
  const description = typeof error.description === 'string' && error.description ? `${sentence} ${error.description}` : sentence;
  return { ...ack, error: { ...error, description, hostVersion: host, clientVersion: client } };
}
