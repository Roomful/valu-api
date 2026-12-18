// ===========================================================================
// The service client — one call path, over the one transport that serves.
//
//   descriptor lookup → param validation → scope check → cache →
//   transport (retried under the policy) → cache write / invalidation
//
// Every step answers in the ack envelope, so a caller handling failure writes
// one branch, not five. `invoke()` is the same path with the envelope
// unwrapped for callers that would rather throw.
// ===========================================================================
import { findDescriptor, catalogSummary, listServices, listDescriptors } from './descriptors.js';
import { validationAck } from './validate.js';
import { ServiceCache } from '../cache/ServiceCache.js';
import { forDescriptor, runWithPolicy } from '../CallPolicy.js';
import { ERROR_CODES, errorAck } from '../Errors.js';
import { unwrapAck } from '../socket/ValuSocket.js';
import { Transport } from '../transport/Transport.js';
import { explainRefusal } from '../hostVersion.js';
import { VERSION } from '../version.js';

export class ServiceClient {
  #transport;
  #cache;
  #auth;
  #hooks;
  /** Functions whose refusal from an older site the console was already told of. */
  #warned = new Set();
  #subscribers = new Map();
  #transportSubscriptions = [];

  /**
   * @param {object} options
   * @param {import('../transport/Transport.js').Transport} options.transport
   * @param {ServiceCache|null} [options.cache] Pass null to disable caching.
   * @param {import('../auth/AuthProvider.js').AuthProvider} [options.auth]
   * @param {{sleep?: Function, random?: Function, warn?: (text: string) => void}} [options.hooks] Retry timing,
   *   injected by the conformance suite.
   */
  constructor({ transport, cache, auth, hooks = {} } = {}) {
    if (!transport) throw new TypeError('ServiceClient needs a transport');
    if (!transport.servesServiceFunctions) {
      // Refused here rather than once per call: a client over a transport that
      // cannot serve anything is a mistake at the wiring, and the wiring is
      // where it can still be fixed.
      throw new TypeError(
        `${transport.name ?? transport} does not serve service functions — `
        + 'pass a SocketTransport (createValuServices({ socket })) or a HostTransport, '
        + 'or use createValuApp() for a page on its own origin. '
        + 'The plain intents bridge (ValuApi.callService) runs application intents '
        + 'by name, not service functions.',
      );
    }
    this.#transport = transport;
    this.#cache = cache === null ? null : (cache ?? new ServiceCache());
    this.#auth = auth;
    this.#hooks = hooks;
    this.#wireTransportEvents();
  }

  get transport() { return this.#transport; }
  get cache() { return this.#cache; }

  /** The parity numbers, counted from the catalogue. */
  static summary = catalogSummary;
  /** @type {typeof listServices} */
  static services = listServices;
  /** @type {typeof listDescriptors} */
  static functions = listDescriptors;

  /**
   * Call a declared function. Resolves the ack envelope — never rejects.
   *
   * @param {string} name `Users.search-users`, `Users.searchUsers`,
   *   `Users.search_users` or `service__Users__search_users`.
   * @param {object} [params]
   * @param {{timeoutMs?: number, retries?: number, bypassCache?: boolean, appState?: import('../app-state/AppState.js').AppState|null}} [options]
   *   `appState`: the application state this call's handler reads, in place of the transport's own (a
   *   SocketTransport's): how the frame server gives the apps Valu Social frames the state Valu Social holds.
   * @returns {Promise<import('../socket/ValuSocket.js').ValuAck>}
   */
  async call(name, params = {}, options = {}) {
    const descriptor = findDescriptor(name);
    if (!descriptor) {
      return errorAck(ERROR_CODES.UNKNOWN_FUNCTION, `unknown service function: ${name}`);
    }
    return this.run(descriptor, params, options);
  }

  /**
   * `call()` with the descriptor already in hand: the same path, from the
   * intent check on. For a function no name resolves to, because its target is
   * the caller's: `valu.Apps.open(appId)` and `valu.Apps.send(appId, action)`
   * (src/services/apps.js) build theirs when they are called.
   * @param {import('./descriptors.js').ServiceDescriptor} descriptor
   * @param {object} [params]
   * @param {object} [options] as `call`'s
   * @returns {Promise<import('../socket/ValuSocket.js').ValuAck>}
   */
  async run(descriptor, params = {}, options = {}) {
    if (descriptor.channel === 'intent' && !this.#transport.servesIntents) {
      return errorAck(
        ERROR_CODES.UNSUPPORTED,
        `${descriptor.key} is an intent of Valu Social: only an app it frames or hosts (createValuApp) can send it`,
      );
    }

    const invalid = validationAck(descriptor, params);
    if (invalid) return invalid;

    const forbidden = this.#auth?.scopeAck(descriptor.scopes);
    if (forbidden) return forbidden;

    const cached = this.#readCache(descriptor, params, options);
    if (cached) return cached;

    const policy = forDescriptor(descriptor, {
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
      ...(typeof options.retries === 'number' ? { retries: options.retries } : {}),
    });

    const ack = await runWithPolicy(
      (attempt) => this.#transport.callService(descriptor, params, {
        timeoutMs: policy.timeoutMs,
        attempt,
        ...(options.appState !== undefined ? { appState: options.appState } : {}),
      }),
      policy,
      this.#hooks,
    );

    this.#writeCache(descriptor, params, ack);
    // A refusal from a site older than this package says why (src/hostVersion.js).
    const explained = explainRefusal(ack, descriptor, this.#transport.hostVersion ?? null, VERSION);
    if (!explained) return ack;
    if (!this.#warned.has(descriptor.key)) {
      this.#warned.add(descriptor.key);
      (this.#hooks.warn ?? console.warn)(explained.error.description);
    }
    return explained;
  }

  /**
   * `call()` with the envelope unwrapped: returns `ack.data`, throws
   * `ValuServiceError` for anything else.
   */
  async invoke(name, params, options) {
    const descriptor = findDescriptor(name);
    const ack = await this.call(name, params, options);
    return unwrapAck(ack, { service: descriptor?.service, fn: descriptor?.fn, fallback: `${name} failed` });
  }

  /** `run()`, unwrapped: returns `ack.data`, throws `ValuServiceError` for anything else. */
  async runData(descriptor, params, options) {
    const ack = await this.run(descriptor, params, options);
    return unwrapAck(ack, { service: descriptor.service, fn: descriptor.fn, fallback: `${descriptor.key} failed` });
  }

  /**
   * Subscribe to a platform event. Registration lives on the client, not the
   * socket, so it survives a reconnect.
   * @param {string} event `resource:updated` or `reconnected`.
   * @param {(data: any) => void} handler
   * @returns {() => void} unsubscribe
   */
  subscribe(event, handler) {
    if (typeof handler !== 'function') throw new TypeError('subscribe needs a handler');
    if (!this.#subscribers.has(event)) this.#subscribers.set(event, new Set());
    this.#subscribers.get(event).add(handler);
    return () => { this.#subscribers.get(event)?.delete(handler); };
  }

  /** Seed a cache entry from state the caller already holds. */
  seed(name, params, data, options) {
    const descriptor = findDescriptor(name);
    if (!descriptor) throw new Error(`unknown service function: ${name}`);
    this.#cache?.seed(descriptor, params ?? {}, data, options);
    return this;
  }

  async close() {
    for (const off of this.#transportSubscriptions) off();
    this.#transportSubscriptions = [];
    this.#subscribers.clear();
    this.#cache?.clear();
  }

  #readCache(descriptor, params, options) {
    if (!this.#cache || options.bypassCache || descriptor.mutates) return undefined;
    if (descriptor.cache?.mode === 'none') return undefined;
    return this.#cache.get(descriptor, params);
  }

  #writeCache(descriptor, params, ack) {
    if (!this.#cache) return;
    if (descriptor.mutates) {
      // A write is the one event the SDK can see without a push: the service
      // it wrote to can no longer be trusted from cache. This runs even when
      // the write FAILED — a timeout is a lost answer, not a lost request, and
      // serving the pre-write value for the rest of its TTL is the one outcome
      // worse than admitting we do not know.
      this.#cache.invalidateService(descriptor.service);
      return;
    }
    if (ack?.error) return;
    if (descriptor.cache?.mode !== 'none') this.#cache.set(descriptor, params, ack);
  }

  #wireTransportEvents() {
    const onResource = (data) => {
      this.#cache?.onResourceUpdated(data);
      this.#emit(Transport.RESOURCE_UPDATED, data);
    };
    const onReconnected = (data) => {
      // Anything cached predates the gap, and nothing says what changed during
      // it. Drop it all and say so.
      this.#cache?.clear();
      this.#emit(Transport.RECONNECTED, data);
    };
    this.#transportSubscriptions.push(
      this.#transport.subscribe(Transport.RESOURCE_UPDATED, onResource),
      this.#transport.subscribe(Transport.RECONNECTED, onReconnected),
    );
  }

  #emit(event, data) {
    for (const handler of this.#subscribers.get(event) ?? []) {
      // One subscriber's bad day is not the others', and never the caller's.
      try { handler(data); } catch (error) { console.error(`subscriber for "${event}" threw:`, error); }
    }
  }
}
