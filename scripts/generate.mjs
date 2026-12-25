// ===========================================================================
// Generate the service catalogue from the manifest snapshot.
//
//   node scripts/generate.mjs           # write
//   node scripts/generate.mjs --check   # fail if the committed output differs
//
// One descriptor per declared function. Everything downstream — the runtime
// validator, the TypeScript types, the docs, the LLM tool definitions — is
// derived from these descriptors, so the manifest stops being documentation
// and becomes the thing that decides whether a call is allowed.
// ===========================================================================
import { readFileSync, writeFileSync } from 'node:fs';
import {
  APPLICATION_ONLY, APPLICATION_ONLY_GROUPS, APPLICATION_ONLY_REASON,
  INTENT_FUNCTION_SERVICES, INTENT_FUNCTION_KEYS, INTENT_FUNCTION_NAMES, INTENT_MODE_OVERRIDES,
  APPS_NAMESPACE, EXCLUDED_APP_INTENTS, APP_INTENT_PARAMS,
  LOCAL, SERVER_TOOLS, SERVER_ONLY_TOOLS, SCOPE_OVERRIDES, mutates, defaultCache,
} from './bindings.js';
// The scope tables the typed intents take their scopes from: what the host
// serves (Permissions) and the rest of the older bridge (BridgeScopes).
import { scopeOfIntent } from '../src/host/Permissions.js';
import { scopeOfAppIntent, bridgeScopeOfServiceIntent, API_ALIASES } from '../src/host/BridgeScopes.js';
import { LEGACY_NAMESPACES } from '../src/services/legacyNamespaces.js';
import { ROUTE_COMMANDS } from '../src/transport/EmbeddedTransport.js';
import {
  APP_STATE_CHANNEL, RETURNS, SERVER_ONLY_RECONCILIATION, KNOWN_DELTAS,
  REQUIREMENTS,
} from './functions.js';
import {
  API_POINTER_MODULES, API_POINTER_FUNCTIONS, DUPLICATE_DECLARATIONS, pointerSummary,
} from './apiPointers.js';
import { SDK_DECLARED, SDK_DECLARED_CANDIDATES, PARAM_EXTENSIONS } from './extensions.js';
// The registry the SDK actually loads. Importing it is what lets the parity
// matrix report implementation status instead of asserting it.
import { serviceRegistry } from '../src/services/registry.js';
import '../src/services/impl/index.js';

const root = new URL('../', import.meta.url);
const check = process.argv.includes('--check');

const snapshot = JSON.parse(
  readFileSync(new URL('manifests/service-manifests.snapshot.json', root), 'utf8'),
);
// Valu Social's applications and their intents (scripts/sync-manifests.mjs):
// what the typed app intents (`valu.Chats.openChannel(...)`) are built from.
const applicationsSnapshot = JSON.parse(
  readFileSync(new URL('manifests/application-manifests.snapshot.json', root), 'utf8'),
);

const applicationOnly = new Set(APPLICATION_ONLY);
const local = new Set(LOCAL);
const serverTools = new Set(SERVER_TOOLS);
const appStateChannel = new Set(APP_STATE_CHANNEL);

/**
 * WHICH connection serves a function — the only axis left, and the one a
 * handler actually needs (scripts/functions.js).
 *
 * There used to be a second axis, `binding`, whose third value was
 * `postmessage`. It is gone with the intents it described: this package
 * declares nothing it cannot run itself over its one connection, so every
 * descriptor now names what answers it.
 *
 * There is no `valuguru`. A second socket, to a second server, is not part of
 * a user-facing platform library (scripts/bindings.js, reason `valu-guru`).
 */
function channelFor(key) {
  if (local.has(key)) return 'local';
  if (appStateChannel.has(key)) return 'app-state';
  return 'roomful';
}

const snake = (action) => action.replace(/-/g, '_');
const camel = (action) => action.replace(/[-_](\w)/g, (_, c) => c.toUpperCase());

/**
 * One descriptor, from a service header and one of its intents.
 *
 * @param {object} service The manifest service — the SDK-declared functions
 *   reuse it rather than inventing a service of their own.
 * @param {object} intent
 * @param {'manifest'|'sdk'} declaredBy WHO says this function exists. The app's
 *   manifest declares 92; scripts/extensions.js declares the rest, and every
 *   count downstream can separate the two because this is on the descriptor.
 */
function buildDescriptor(service, intent, declaredBy) {
  const key = `${service.id}.${intent.action}`;
  const channel = channelFor(key);
  const isMutation = mutates(key, intent.action);
  // Optional params this package accepts beyond the manifest's (extensions.js).
  // Merged here so everything downstream — validation, the TypeScript types,
  // the tool definitions, the docs — sees one params list.
  const extra = PARAM_EXTENSIONS[key] ?? [];
  const params = extra.length
    ? { required: intent.params.required, optional: [...intent.params.optional, ...extra] }
    : intent.params;
  return {
    key,
    service: service.id,
    action: intent.action,
    fn: snake(intent.action),
    method: camel(intent.action),
    toolName: `service__${service.id}__${snake(intent.action)}`,
    serviceTitle: service.title,
    serviceDescription: service.description,
    source: service.source,
    description: intent.description,
    availability: intent.availability,
    permissions: intent.permissions,
    // No manifest intent declares permissions today, so the scope a caller
    // needs is derived: one read scope and one write scope per service, and
    // SCOPE_OVERRIDES for a read that hands out more than reading.
    scopes: [SCOPE_OVERRIDES[key] ?? `${service.id.toLowerCase()}:${isMutation ? 'write' : 'read'}`],
    mutates: isMutation,
    cache: defaultCache(key, isMutation, params, channel),
    channel,
    returns: RETURNS[key] ?? { type: 'unknown', description: '' },
    params,
    /** Params this package added; everything else the application declares. */
    sdkParams: extra.map((p) => p.name),
    declaredBy,
    implementedBy: serverTools.has(key) ? `service__${service.id}__${snake(intent.action)}` : null,
  };
}

// The catalogue is what this package can RUN. An intent only the Valu Social
// application can serve gets no descriptor at all — an iframe application asks
// for it by name over the bridge, and the application's own registry is the
// authority for what those names are (docs/api-pointers.md).
const descriptors = [];
const applicationOnlyIntents = [];
for (const service of snapshot.services) {
  for (const intent of service.intents) {
    const key = `${service.id}.${intent.action}`;
    if (applicationOnly.has(key)) {
      applicationOnlyIntents.push({
        key, service: service.id, reason: APPLICATION_ONLY_REASON[key], ...intent,
      });
      continue;
    }
    descriptors.push(buildDescriptor(service, intent, 'manifest'));
  }
}

// A name on the exclusion list that the manifest no longer declares is a stale
// decision, and a silent one: the generator would simply never exclude it.
const excludedFound = new Set(applicationOnlyIntents.map((i) => i.key));
for (const key of applicationOnly) {
  if (!excludedFound.has(key)) {
    throw new Error(`bindings.js excludes ${key}, which the manifest no longer declares — drop it from APPLICATION_ONLY`);
  }
}
applicationOnlyIntents.sort((a, b) => a.key.localeCompare(b.key));

/** How many reasons there are, in words, for the prose that names them. */
const reasonCount = ['no', 'one', 'two', 'three', 'four', 'five'][APPLICATION_ONLY_GROUPS.length]
  ?? String(APPLICATION_ONLY_GROUPS.length);

// The functions this package declares itself (scripts/extensions.js). They are
// service functions in every respect that matters at runtime — the only thing
// that separates them is `declaredBy`, and the only thing that separates them
// HERE is that the service header has to be borrowed from the manifest, which
// is also what stops an extension inventing a service.
const declaredKeysFromManifest = new Set(descriptors.map((d) => d.key));
for (const extension of SDK_DECLARED) {
  const service = snapshot.services.find((s) => s.id === extension.service);
  if (!service) {
    throw new Error(`extensions.js declares ${extension.service}.${extension.intent.action} on a service the manifest does not have`);
  }
  const key = `${extension.service}.${extension.intent.action}`;
  if (declaredKeysFromManifest.has(key)) {
    throw new Error(`extensions.js declares ${key}, which the manifest now declares too — drop the extension`);
  }
  descriptors.push(buildDescriptor(service, extension.intent, 'sdk'));
}

for (const key of Object.keys(PARAM_EXTENSIONS)) {
  if (!descriptors.some((d) => d.key === key)) {
    throw new Error(`extensions.js extends the params of ${key}, which is not in the catalogue`);
  }
}

descriptors.sort((a, b) => a.key.localeCompare(b.key));

// --- the typed intents ------------------------------------------------------
// Functions on the tree for the application-served intents of a few services
// (scripts/bindings.js INTENT_FUNCTION_SERVICES, plus the single intents of
// INTENT_FUNCTION_KEYS): the same descriptor shape, channel `intent`, a scope
// from the host's tables, and a MODE for the app's own address. Never in
// SERVICE_DESCRIPTORS: nothing here runs them.
//
// Every one says where the intent goes: `target` (`service` here,
// `application` for the app intents below) and `to`, the service or app id the
// intent is addressed to. `service` is the namespace on the tree, which is
// `to` for all of these but the `valu.Apps` reads (INTENT_FUNCTION_NAMES).
// A `not-ported` intent is typed too (the RoomPoints reads and writes): the
// Roomful socket could answer it, and until this package does, Valu Social
// does, as an intent.
// The namespace header of a typed intent that the tree files under another name:
// `valu.Apps`, or the namespace of the Valu Social app it belongs with (`app`), whose
// header it then shares word for word, so one namespace never has two descriptions.
function namedHeader(service, named) {
  if (!named.app) {
    return {
      ...service,
      id: named.service,
      title: named.service,
      description: 'Any Valu Social app, by its id: open one, send it an intent, and ask which apps there are and which are open.',
    };
  }
  const app = applicationsSnapshot.applications.find((a) => a.id === named.app);
  if (!app) throw new Error(`bindings.js files an intent under the app ${named.app}, which no application declares`);
  return {
    ...service,
    id: named.service,
    title: app.title,
    description: `Valu Social's ${app.title} app (\`${app.id}\`): the intents it declares, as functions.`,
  };
}

const intentServices = new Set(INTENT_FUNCTION_SERVICES);
const intentKeys = new Set(INTENT_FUNCTION_KEYS);
for (const key of [...intentKeys, ...Object.keys(INTENT_FUNCTION_NAMES)]) {
  if (!applicationOnly.has(key)) throw new Error(`bindings.js types the intent ${key}, which is not an application-served intent of the manifest`);
}
const intentDescriptors = [];
for (const intent of applicationOnlyIntents) {
  if (!intentServices.has(intent.service) && !intentKeys.has(intent.key)) continue;
  const service = snapshot.services.find((s) => s.id === intent.service);
  const served = scopeOfIntent(intent.service, intent.action);
  const scope = served ?? bridgeScopeOfServiceIntent(intent.service, intent.action);
  if (!scope) throw new Error(`${intent.key} is a typed intent with no scope: add it to BridgeScopes.js`);
  const mode = INTENT_MODE_OVERRIDES[intent.key] ?? (served ? 'both' : scope === 'ui:open' ? 'window' : 'embedded-served');
  const named = INTENT_FUNCTION_NAMES[intent.key];
  const base = buildDescriptor(named ? namedHeader(service, named) : service, intent, 'manifest');
  intentDescriptors.push({
    ...base,
    // The intent's own name stays its key, whatever the tree calls it, and so
    // does its answer (RETURNS is keyed by the intent, not by the tree's name).
    key: intent.key,
    ...(named && RETURNS[intent.key] ? { returns: RETURNS[intent.key] } : {}),
    ...(named ? { method: named.method, toolName: `service__${named.service}__${snake(named.method)}` } : {}),
    ...(named?.positional ? { positional: named.positional } : {}),
    scopes: [scope],
    channel: 'intent',
    target: 'service',
    to: intent.service,
    mode,
    cache: { mode: 'none' },
    implementedBy: null,
  });
}

// --- the typed APPLICATION intents (2026-11-03 design, §5.1) -----------------
// One function per intent a Valu Social app declares, on a namespace named by
// the app's title in PascalCase (`Chats`, `MyCart`, `Valuverse2D`), or on the
// valu-api service of the same name (`Rooms`, `Groups`, `Profile`). Its scope
// is the one the bridge computes for the same intent (`scopeOfAppIntent`, with
// the app's real iframe flag), so the function is checked exactly as the
// intent is. Left out: Valu Social's own intents (EXCLUDED_APP_INTENTS), and
// any intent with no scope, which Valu Social refuses once permissions are
// enforced: a function for it would be a trap. Both lists are printed and
// written to docs/service-api.md, so a reviewer sees them.
const pascal = (title) => title.replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ''))
  .replace(/^[a-z]/, (c) => c.toUpperCase());
const serviceIds = new Set(snapshot.services.map((s) => s.id));
const excludedAppIntents = [];
const scopelessAppIntents = [];
const excludeUsed = new Set();
const appIntentDescriptors = [];
for (const app of applicationsSnapshot.applications) {
  const namespace = pascal(app.title);
  const folded = serviceIds.has(namespace);
  const header = {
    id: namespace,
    title: app.title,
    description: folded
      ? snapshot.services.find((s) => s.id === namespace).description
      : `Valu Social's ${app.title} app (\`${app.id}\`): the intents it declares, as functions.`,
    source: applicationsSnapshot.sourceFile,
  };
  for (const intent of app.intents) {
    const name = `${app.id}.${intent.action}`;
    const rule = EXCLUDED_APP_INTENTS.find((x) => x.app === app.id && x.actions.test(intent.action));
    if (rule) {
      excludeUsed.add(rule);
      excludedAppIntents.push({ name, why: rule.why });
      continue;
    }
    const scope = scopeOfAppIntent(app.id, intent.action, { toFrame: app.iframe });
    if (!scope) {
      scopelessAppIntents.push({ name, why: 'no scope in BridgeScopes.js: Valu Social refuses it once permissions are enforced' });
      continue;
    }
    const own = new Set([...intent.params.required, ...intent.params.optional].map((p) => p.name));
    const withRoute = {
      ...intent,
      params: {
        required: intent.params.required,
        optional: [...intent.params.optional, ...APP_INTENT_PARAMS.filter((p) => !own.has(p.name))],
      },
    };
    const base = buildDescriptor(header, withRoute, 'manifest');
    const key = `${namespace}.${intent.action}`;
    appIntentDescriptors.push({
      ...base,
      scopes: [scope],
      channel: 'intent',
      target: 'application',
      to: app.id,
      mode: INTENT_MODE_OVERRIDES[key] ?? (scope === 'ui:open' ? 'window' : 'embedded-served'),
      cache: { mode: 'none' },
      sdkParams: APP_INTENT_PARAMS.filter((p) => !own.has(p.name)).map((p) => p.name),
      implementedBy: null,
    });
  }
}
for (const rule of EXCLUDED_APP_INTENTS) {
  if (!excludeUsed.has(rule)) throw new Error(`bindings.js excludes the intents of ${rule.app} ${rule.actions}, which no application declares — drop it`);
}
intentDescriptors.push(...appIntentDescriptors);
intentDescriptors.sort((a, b) => a.key.localeCompare(b.key));

// Two functions with one name is a build failure, never a silent winner: the
// same key, the same method in one namespace (an app intent folded onto a
// service that already has the method), or two descriptors any name form of
// which resolves alike (descriptors.js indexes four of them, case-blind).
{
  const seen = new Map();
  const claim = (name, d) => {
    const owner = seen.get(name);
    if (owner && owner !== d) throw new Error(`name collision: ${owner.key} and ${d.key} are both "${name}"`);
    seen.set(name, d);
  };
  for (const d of [...descriptors, ...intentDescriptors]) {
    for (const name of new Set([
      d.key.toLowerCase(), `${d.service}.${d.fn}`.toLowerCase(), `${d.service}.${d.method}`.toLowerCase(),
      d.toolName.toLowerCase(),
    ])) claim(name, d);
  }
  const hand = [`${APPS_NAMESPACE}.open`, `${APPS_NAMESPACE}.send`].map((n) => n.toLowerCase());
  for (const name of hand) {
    if (seen.has(name)) throw new Error(`${seen.get(name).key} takes the name ${name}, which valu.Apps writes by hand`);
  }
}
/** The apps an intent may name, and whether Valu Social frames each: the scanner scopes `valu.Apps.send` by it. */
const applicationTargets = Object.fromEntries(
  applicationsSnapshot.applications.map((app) => [app.id, { frame: app.iframe }]),
);

/** Counts that keep "what the app declares" and "what the SDK offers" apart. */
const declaredCount = descriptors.filter((d) => d.declaredBy === 'manifest').length;
const sdkDeclaredCount = descriptors.filter((d) => d.declaredBy === 'sdk').length;

// --- src/services/catalog.generated.js -------------------------------------
const banner = `// GENERATED by scripts/generate.mjs from manifests/service-manifests.snapshot.json.
// Do not edit by hand: run \`npm run build\`. The decisions that are not in the
// manifest (which connection serves it, mutates, cache) come from
// scripts/bindings.js — including which declared intents are NOT here because
// only the Valu Social application can serve them.
`;

const catalogJs = `${banner}
/** @typedef {import('./descriptors.js').ServiceDescriptor} ServiceDescriptor */

/** @type {ServiceDescriptor[]} */
export const SERVICE_DESCRIPTORS = ${JSON.stringify(descriptors, null, 2)};

/** The typed intents (scripts/bindings.js INTENT_FUNCTION_SERVICES, and every
 * application intent an app may send): functions on the tree that the
 * transport sends, as intents, to whoever frames or hosts the app. Channel
 * \`intent\`; \`target\` (\`service\` | \`application\`) and \`to\` say where the
 * intent goes; \`mode\` says what happens at the app's own address (\`both\`,
 * \`window\`, \`embedded-only\`, \`embedded-served\`). */
export const INTENT_DESCRIPTORS = ${JSON.stringify(intentDescriptors, null, 2)};

/** Every Valu Social application an intent may name, and whether Valu Social
 * frames it (an intent to a frame is \`apps:intent\`): how \`valu.Apps.send\`
 * and the scanner scope an app id no descriptor names. */
export const APPLICATION_TARGETS = ${JSON.stringify(applicationTargets, null, 2)};

/** Application intents with no function, and why: Valu Social's own, or no scope. */
export const UNTYPED_APPLICATION_INTENTS = ${JSON.stringify([...excludedAppIntents, ...scopelessAppIntents], null, 2)};

/** Declared intents the Valu Social application serves and this package does
 * not — asked for by name over the postMessage bridge, never functions here.
 * \`APPLICATION_INTENT_REASON\` says why each one is out: \`'no-rpc'\` (nothing
 * but the application process can answer it), \`'valu-guru'\` (the Valu Guru
 * server answers it, on a socket this package does not hold) or
 * \`'not-ported'\` (the Roomful socket answers it, and this package does not
 * implement it yet). */
export const APPLICATION_ONLY_INTENTS = ${JSON.stringify(applicationOnlyIntents.map((i) => i.key), null, 2)};

/** @type {Record<string, 'no-rpc'|'valu-guru'|'not-ported'>} */
export const APPLICATION_INTENT_REASON = ${JSON.stringify(
  Object.fromEntries(applicationOnlyIntents.map((i) => [i.key, i.reason])), null, 2)};

/** Server tools that implement no declared intent. */
export const SERVER_ONLY_TOOLS = ${JSON.stringify(SERVER_ONLY_TOOLS, null, 2)};

/** Phase 2b — what happens to each of them, and why (scripts/functions.js). */
export const SERVER_ONLY_RECONCILIATION = ${JSON.stringify(SERVER_ONLY_RECONCILIATION, null, 2)};
`;

// --- types/valu-services.d.ts ----------------------------------------------
const tsType = (type) => ({
  string: 'string', number: 'number', boolean: 'boolean', object: 'Record<string, any>',
  array: 'any[]', 'string[]': 'string[]', 'object[]': 'Record<string, any>[]',
  FileList: 'FileList',
}[type] ?? 'any');

const paramType = (param) =>
  param.options ? param.options.map((o) => JSON.stringify(o)).join(' | ') : tsType(param.type);

const jsdoc = (indent, lines) =>
  `${indent}/**\n${lines.filter(Boolean).map((l) => `${indent} * ${l}`).join('\n')}\n${indent} */`;

/** The `@deprecated` tag of a function whose description opens with "Deprecated: …". */
const deprecated = (d) => (d.description.match(/^Deprecated: (.*?)\.(?: |$)/)?.[1] ?? '')
  .replace(/^(.)(.*)$/, (_, first, rest) => `@deprecated ${first.toUpperCase()}${rest}.`);

const byService = new Map();
for (const d of descriptors) {
  if (!byService.has(d.service)) byService.set(d.service, []);
  byService.get(d.service).push(d);
}

// Every descriptor is a service function now — the catalogue holds nothing
// else — so this is the same map as `byService`, kept separate only because
// the docs below still ask both questions.
const serviceByService = new Map();
for (const d of [...descriptors, ...intentDescriptors]) {
  if (!serviceByService.has(d.service)) serviceByService.set(d.service, []);
  serviceByService.get(d.service).push(d);
}

let dts = `${banner}
// Typed surface of every declared Valu service function.

// The package's hand-written declarations are an AMBIENT module, so this
// names the package rather than the file: both are in the same program
// (\`npm run typecheck\`), and a relative import of an ambient module does not
// resolve.
import type { ValuAck } from '@arkeytyp/valu-api';

/** Which connection answers a function. There is no 'postmessage' and no
 * second socket: this package holds one connection and declares only what it
 * can run itself over it. */
export type ServiceChannel = 'roomful' | 'app-state' | 'local' | 'intent';
export type IntentAvailability = 'ai' | 'developer';
/** What a typed intent does at the app's own address (valu-api docs/connecting.md, "Typed intents"). */
export type IntentMode = 'both' | 'window' | 'embedded-only' | 'embedded-served';

`;

/** The two \`valu.Apps\` functions whose app id is the caller's, so no descriptor names them (src/services/apps.js). */
const APPS_HAND_WRITTEN_DTS = `${jsdoc('    ', [
  "Open any Valu Social app by its id, at a route of its own. Inside Valu Social it opens beside the app; at the app's own address, in a Valu Social tab (call it from a click).",
  '@scope ui:open',
  '@mode window',
])}
    open(appId: string, options?: { route?: string; pushToHistory?: boolean }): Promise<ValuAck<any>>;
${jsdoc('    ', [
  "Send an intent to any app by id, a framed or Developer Portal app included. Scoped when it runs: the app intent's own scope, or \\`apps:intent\\` for an app that is itself a frame. Inside Valu Social only; at the app's own address it answers \\`not_available\\`, unless the intent is one that opens a window.",
  '@scope apps:intent (a framed app), or the intent\'s own',
  '@mode embedded-served',
])}
    send(appId: string, action: string, params?: Record<string, any>): Promise<ValuAck<any>>;
`;

/** The declared return shape, as TypeScript. `object` is an open record. */
const returnType = (returns) => (returns?.type && returns.type !== 'unknown'
  ? returns.type.replace(/\bobject\b/g, 'Record<string, any>')
  : 'any');

const resultName = (d) => `${d.service}${d.method[0].toUpperCase()}${d.method.slice(1)}Result`;

for (const [service, fns] of serviceByService) {
  for (const d of fns) {
    const all = [...d.params.required.map((p) => [p, true]), ...d.params.optional.map((p) => [p, false])];
    dts += `${jsdoc('', [`${d.key} — ${d.returns.description || d.description}`])}\n`;
    dts += `export type ${resultName(d)} = ${returnType(d.returns)};\n\n`;
    dts += `${jsdoc('', [`${d.key} — ${d.description}`])}\n`;
    dts += `export interface ${service}${d.method[0].toUpperCase()}${d.method.slice(1)}Params {\n`;
    for (const [p, required] of all) {
      dts += `${jsdoc('  ', [p.description])}\n`;
      dts += `  ${p.name}${required ? '' : '?'}: ${paramType(p)};\n`;
    }
    dts += `}\n\n`;
  }
}

dts += `/** Every service, with each SERVICE function as a method. */\nexport interface ValuServices {\n`;
for (const [service, fns] of serviceByService) {
  dts += `${jsdoc('  ', [fns[0].serviceDescription])}\n  ${service}: {\n`;
  for (const d of fns) {
    const hasParams = d.params.required.length + d.params.optional.length > 0;
    const required = d.params.required.length > 0;
    const paramsName = `${service}${d.method[0].toUpperCase()}${d.method.slice(1)}Params`;
    dts += `${jsdoc('    ', [
      d.description, deprecated(d), `@channel ${d.channel}`, `@scope ${d.scopes.join(' ')}`, d.mode ? `@mode ${d.mode}` : '',
      d.target ? `@intent ${d.target} \`${d.to}\` \`${d.action}\`` : '',
    ])}\n`;
    // A function that takes its params in order too (`valu.Apps.isLoaded('textchat')`): one, as a string.
    const paramsType = d.positional?.length === 1 ? `string | ${paramsName}` : paramsName;
    dts += `    ${d.method}(${hasParams ? `params${required ? '' : '?'}: ${paramsType}` : ''}): Promise<ValuAck<${resultName(d)}>>;\n`;
  }
  if (service === APPS_NAMESPACE) dts += APPS_HAND_WRITTEN_DTS;
  dts += `  };\n`;
}
// A renamed namespace keeps its old name, as the same functions: deprecated, so
// an editor strikes it through and points to the new one
// (src/services/legacyNamespaces.js).
for (const [legacy, current] of Object.entries(LEGACY_NAMESPACES)) {
  if (!serviceByService.has(current)) throw new Error(`legacyNamespaces.js renames ${legacy} to ${current}, which is no namespace: fix the list`);
  if (serviceByService.has(legacy)) throw new Error(`legacyNamespaces.js keeps ${legacy} as an old name, but it is a namespace of its own again`);
  dts += `${jsdoc('  ', [
    `@deprecated Renamed to \`${current}\`: use \`valu.${current}\`. \`valu.${legacy}\` is the same functions and still works, for apps written before the rename.`,
  ])}\n  ${legacy}: ValuServices['${current}'];\n`;
}
dts += `}\n\nexport type ServiceName = keyof ValuServices;\n`;

// The same tree with the envelope taken off. `client.call` answers an ack and
// `client.invoke` throws; the function surface offers both, and this is the
// type of the second one — derived, so a function cannot appear on one tree
// and not the other.
dts += `
/** \`ValuAck<T>\` off every method: what \`api.data\` returns, throwing on error. */
export type UnwrapService<S> = {
  [F in keyof S]: S[F] extends (...args: infer A) => Promise<ValuAck<infer R>>
    ? (...args: A) => Promise<R>
    : never;
};

/** Every service, with each function returning its DATA and throwing on error. */
export type ValuServicesData = { [S in keyof ValuServices]: UnwrapService<ValuServices[S]> };
`;

// Counts by channel, used by the docs below.
const counts = descriptors.reduce((acc, d) => ({ ...acc, [d.channel]: (acc[d.channel] ?? 0) + 1 }), {});

// --- docs/parity.md + docs/parity-matrix.csv --------------------------------
// THE PARITY MATRIX, generated rather than maintained. The plan shipped it as
// a spreadsheet; a spreadsheet cannot notice that a function was implemented,
// so this is built from the catalogue AND from the registry — `npm run
// check:generated` fails when the two drift, which is the only way a parity
// table stays true after the week it was written.
const implemented = new Set(serviceRegistry.implemented());

const STATUS = (d) => (implemented.has(d.key) ? 'implemented' : 'declared only');

const byChannel = counts;
const implementedCount = descriptors.filter((d) => implemented.has(d.key)).length;

let parity = `<!-- GENERATED by scripts/generate.mjs. Do not edit: run \`npm run build\`. -->
# Parity matrix

Every declared function, what serves it, and whether this package implements
it. Generated from the catalogue and from the registry the SDK actually loads,
so a function listed \`implemented\` here has a handler — the two cannot drift
without \`npm run check:generated\` failing.

| | count |
|---|---|
| functions in the catalogue | **${descriptors.length}** |
| — of them declared by the application's manifest | ${declaredCount} |
| — of them declared by this package (scripts/extensions.js) | ${sdkDeclaredCount} |
| implemented in this package | **${implementedCount}** |
| declared intents excluded (only the application can serve them) | **${applicationOnlyIntents.length}** |
| server tools with no declared intent | **${SERVER_ONLY_TOOLS.length}** |

## Channels

Every function in this catalogue is one this package runs itself, given a
connection. \`channel\` says WHICH connection — the distinction a handler needs,
and the one a caller has to satisfy before the call can work.

| channel | count | what serves it |
|---|---|---|
| \`roomful\` | ${byChannel.roomful ?? 0} | the Roomful platform socket — \`ValuSocket.emit(ns, payload)\` |
| \`app-state\` | ${byChannel['app-state'] ?? 0} | no RPC exists; the runtime holding that state supplies it |
| \`local\` | ${byChannel.local ?? 0} | computed by the SDK |

## Functions

| service | function | channel | mutates | cache | server tool | status |
|---|---|---|---|---|---|---|
`;
for (const d of descriptors) {
  parity += `| ${d.service} | \`${d.action}\` | \`${d.channel}\` | ${d.mutates ? 'write' : 'read'} `
    + `| \`${d.cache.mode}\` | ${d.implementedBy ? `\`${d.implementedBy}\`` : '—'} | ${STATUS(d)} |\n`;
}

parity += `
## Declared, and deliberately not here

${applicationOnlyIntents.length} intents in the application's manifest get no descriptor, no method
and no tool definition, for one of ${reasonCount} reasons.

They are not unreachable. An iframe application asks for any intent **by name**
over the postMessage bridge, and the application's own registry (not this
snapshot) is the authority for what those names are:
[api-pointers.md](api-pointers.md).
`;
for (const group of APPLICATION_ONLY_GROUPS) {
  const members = applicationOnlyIntents.filter((i) => i.reason === group.reason);
  parity += `
### ${group.title} — ${members.length}

${group.why}

${members.map((i) => `- \`${i.key}\` — ${i.description}`).join('\n')}
`;
}

parity += `
## Server-only tools — the Phase 2b decisions

${SERVER_ONLY_TOOLS.length} tools in valu-guru-server implement no declared intent. Each one is
resolved below rather than left as a gap.

`;
for (const entry of SERVER_ONLY_RECONCILIATION) {
  parity += `### \`${entry.tool}\` — ${entry.disposition}\n\n${entry.decision}\n\n`;
  if (entry.declared.length) {
    parity += `Declared equivalent: ${entry.declared.map((k) => `\`${k}\``).join(', ')}.\n\n`;
  }
}

parity += `## Known behaviour deltas

Parity is not identical behaviour. These are the places this package knowingly
differs from the app, each one a decision rather than an oversight.

`;
for (const entry of KNOWN_DELTAS) {
  parity += `### \`${entry.key}\`\n\n${entry.delta}\n\n`;
}

// The same table as data, for anything that would rather diff than read.
let csv = 'service,function,channel,mutates,cache,scopes,server_tool,status,returns\n';
for (const d of descriptors) {
  const cell = (v) => `"${String(v).replace(/"/g, '""')}"`;
  csv += [
    d.service, d.action, d.channel, d.mutates ? 'write' : 'read', d.cache.mode,
    d.scopes.join(' '), d.implementedBy ?? '', STATUS(d), d.returns.type,
  ].map(cell).join(',') + '\n';
}

// --- docs/socket-functions.md ----------------------------------------------
// THE reference: every function in the catalogue, the feature it provides, the
// connection that answers it, what the runtime must supply, and its params.
//
// It used to be three documents — services.md (what the platform declares),
// server-functions.md (what a runtime must supply) and socket-functions.md
// (what you can do over a socket). The catalogue no longer holds anything but
// socket functions, so all three were describing the same list from three
// angles, and a reader had to hold the difference between them in their head.
const appStateFns = descriptors.filter((d) => d.channel === 'app-state');
const localFns = descriptors.filter((d) => d.channel === 'local');
const roomfulCount = descriptors.filter((d) => d.channel === 'roomful').length;

const SOCKET_LABEL = {
  roomful: 'Roomful socket',
  'app-state': 'application state', local: 'local',
};

/** `{roomId, networkId?}` — the call's shape at a glance. */
const paramList = (d) => {
  const all = [
    ...d.params.required.map((p) => p.name),
    ...d.params.optional.map((p) => `${p.name}?`),
  ];
  return all.length ? `\`{${all.join(', ')}}\`` : '`()`';
};

const signature = (d) => {
  const all = [
    ...d.params.required.map((p) => p.name),
    ...d.params.optional.map((p) => `${p.name}?`),
  ];
  return all.length ? `{${all.join(', ')}}` : '—';
};

/** The runtime requirements of a function: its channel, plus anything extra. */
const requirementsOf = (d) => {
  const channelReq = { roomful: '`socket`', 'app-state': null, local: null }[d.channel];
  const extra = (REQUIREMENTS[d.key] ?? []).map((r) => `\`${r}\``);
  return [channelReq, ...extra].filter(Boolean).join(', ') || '—';
};

/** What the cache does to this function, in the words a caller cares about. */
const cacheNote = (d) => {
  const { mode, ttlMs } = d.cache;
  if (mode === 'read-through') return `cached ${Math.round((ttlMs ?? 0) / 1000)}s`;
  if (mode === 'seeded') return 'cache seeded by push';
  if (d.mutates) return 'invalidates the cache';
  return 'not cached';
};

/**
 * What this function needs BEYOND its connection, if anything.
 *
 * `VerusWallet.transfer` is the reason this is here: it emits on the Roomful
 * socket, so it is listed under one, but it cannot start without the wallet
 * identity only the application's own state can resolve. A socket-only reader
 * would not guess that, and test/server-functions.test.js sweeps these tags
 * against the handlers so the column cannot rot.
 */
const alsoNeeds = (d) => {
  const extra = (REQUIREMENTS[d.key] ?? []).filter((r) => r !== 'fetch' || d.channel !== 'local');
  if (!extra.length) return '';
  const label = (r) => (r.endsWith('?') ? `\`${r.slice(0, -1)}\` (optional)` : `\`${r}\``);
  return ` **also needs ${extra.map(label).join(', ')}.**`;
};

/** One bullet: the function, its shape, and the feature it provides. */
const featureLine = (d) => {
  const answers = !d.returns.description ? ''
    : d.returns.type === 'void' ? ` ${d.returns.description}`
      : ` Answers ${d.returns.description.charAt(0).toLowerCase()}${d.returns.description.slice(1)}`;
  const unimplemented = implemented.has(d.key) ? '' : ' *(declared, not implemented yet — answers 501)*';
  return `- **\`${d.key}\`** ${paramList(d)} → \`${d.returns.type}\`\n`
    + `  ${d.description}${answers}${alsoNeeds(d)} *(${cacheNote(d)}; scope \`${d.scopes.join(' ')}\`)*${unimplemented}\n`;
};

/** The params of one function, as a table — types, requiredness, descriptions. */
const paramTable = (d) => {
  const all = [...d.params.required.map((p) => [p, true]), ...d.params.optional.map((p) => [p, false])];
  if (!all.length) return '';
  let table = `| param | type | required | description |\n|---|---|---|---|\n`;
  for (const [p, required] of all) {
    const type = p.options ? p.options.map((o) => `\`${o}\``).join(' \\| ') : `\`${p.type}\``;
    table += `| \`${p.name}\` | ${type} | ${required ? 'yes' : 'no'} | ${p.description.replace(/\|/g, '\\|')} |\n`;
  }
  return table;
};

/** Manifest services with no function here at all — every intent is the
 * application's to serve. Naming them stops a reader hunting for Commerce. */
const absentServices = snapshot.services
  .map((svc) => svc.id)
  .filter((id) => !descriptors.some((d) => d.service === id));

const docByService = new Map();
for (const d of descriptors) {
  if (!docByService.has(d.service)) docByService.set(d.service, []);
  docByService.get(d.service).push(d);
}

let socketMd = `<!-- GENERATED by scripts/generate.mjs. Do not edit: run \`npm run build\`. -->
# Socket functions

The ${descriptors.length} functions this package answers **itself**, given a connection — and
the feature each one provides.

That is the whole of this package's function surface. A socket points *away*
from the browser: it is **one** connection this library holds to the Roomful
platform and speaks itself, so the same call runs in the Valu Social
application, in a Node script, in a server-side agent, and in an iframe
application that has a socket. No Valu Social application is needed at any
point.

${roomfulCount} run on the **Roomful socket**. ${appStateFns.length} read state a socket cannot produce
and ${localFns.length} need no connection at all; both are below.

Where to read what:

| doc | question it answers |
|---|---|
| **this file** | what can I do, and what does each function need? |
| [socket-adapters.md](socket-adapters.md) | what *is* a socket here, and how do I supply one? |
| [service-api.md](service-api.md) | the whole tree as calls, one line each |
| [parity.md](parity.md) | what is implemented today, and what is knowingly different |
| [api-pointers.md](api-pointers.md) | the postMessage bridge: any application intent, by name |
| [callbacks-policy.md](callbacks-policy.md) | timeouts, retries, error codes, what a reconnect does |

## The socket

There is exactly one, and it is the platform's own: the Roomful WebSocket, the
same connection every service in the Valu Social application already emits on.
You hand it in as a [\`ValuSocket\`](../src/socket/ValuSocket.js) — in a browser
through \`BrowserSocketAdapter\`, headless through \`NodeSocketAdapter\`, and the
handler cannot tell which ([socket-adapters.md](socket-adapters.md)). Without
one, \`SocketTransport\` refuses to construct.

What it carries is the platform's own RPC, unchanged: \`Users.get\` emits
\`social:getUsersSimpleInfo\`, \`Rooms.get-permissions\` emits
\`room:permissions\` — the same messages the Valu Social app emits for the same
data.

**There is no second socket.** The Commerce catalogue and the knowledge-base
search run on the Valu Guru server's own \`data_request\` channel, which is a
different server with a different envelope and a different auth; this package
holds no connection to it and declares none of those intents. They are the Valu
Social application's to serve, asked for by name over the bridge
([api-pointers.md](api-pointers.md)).

${absentServices.map((id) => `\`${id}\``).join(', ')} have no functions here at all: every
intent they declare is one the application serves itself — a Valu Guru server op
like these, one only the application process can answer, or a socket call this
package has not ported yet. [api-pointers.md](api-pointers.md) gives the reason
for each.

## What a runtime must supply

| requirement | what it is | what happens without it |
|---|---|---|
| \`socket\` | a [\`ValuSocket\`](../src/socket/ValuSocket.js) — \`NodeSocketAdapter\` over a \`RoomfulConnectionManager\`, or \`BrowserSocketAdapter\` over the app's WebSocket service | \`SocketTransport\` refuses to construct |
| \`appState\` | an [\`AppState\`](../src/app-state/AppState.js): state no RPC can produce, held by the Valu Social application or by your own runtime | the function answers 501 naming the capability it wanted |
| \`applicationId\` | WHICH application is calling, stamped by the runtime and never read from a caller's params | the functions scoped to an app answer 403 |
| \`config\` | \`{ webBase, apiGate }\` — the origins a resource URL is built on | defaults are used; a share link may point at the wrong deployment |
| \`fetch\` | outbound HTTP, for the local HTTP functions and the upload pipeline's bucket PUT | \`globalThis.fetch\`, if the runtime has one |

## ${appStateFns.length} functions no socket can answer

These are declared like any other intent, but there is no RPC behind them: the
answer is in the memory of whatever is running the application. A runtime that
holds it passes it in as \`{ appState }\`; one that does not gets an ack naming
the capability it wanted, never a guess.

| function | what it answers | \`appState\` capability |
|---|---|---|
${appStateFns.map((d) => {
  const caps = (REQUIREMENTS[d.key] ?? [])
    .filter((r) => r.startsWith('appState.'))
    .map((r) => `\`${r.replace('appState.', '').replace(/\?$/, '')}\``)
    .join(', ') || '—';
  return `| \`${d.key}\` | ${d.returns.description || d.description} | ${caps} |`;
}).join('\n')}

## ${localFns.length} functions with no connection at all

Answered inside the SDK from configuration, the clock or \`fetch\`:
${localFns.map((d) => `\`${d.key}\``).join(', ')}.

## Errors

Every function resolves an ack — \`{data}\` or \`{error}\` — and never throws;
\`invoke\` is the throwing wrapper. The codes a caller must handle are in
[callbacks-policy.md](callbacks-policy.md); the ones specific to a missing
runtime piece are 501 (no \`appState\` capability, or a declared function with
no handler yet) and 403 (no application identity).

## The functions, by service

Read functions first, then writes — the split matters, because a write bypasses
the cache on the way out and invalidates it on the way back, **including when
it fails** (a timed-out write may still have landed).

A few of them want something past the connection — an \`applicationId\` the
runtime stamps, a \`config\` origin, a \`fetch\`, or a piece of \`appState\`. Those
say so in bold, because without it the call answers 403 or 501 rather than
working partially.

`;

for (const [service, fns] of [...docByService].sort()) {
  const channels = [...new Set(fns.map((d) => SOCKET_LABEL[d.channel]))].join(' + ');
  socketMd += `### ${service} · ${fns.length} function${fns.length === 1 ? '' : 's'} · ${channels}\n\n`;
  socketMd += `${fns[0].serviceDescription}\n\nSource: \`${fns[0].source}\`\n\n`;
  const missing = applicationOnlyIntents.filter((i) => i.service === service);
  if (missing.length) {
    socketMd += `*${missing.length} more \`${service}\` intent${missing.length === 1 ? '' : 's'} `
      + `(${missing.map((i) => `\`${i.key.split('.')[1]}\``).join(', ')}) `
      + `${missing.length === 1 ? 'is' : 'are'} served by the Valu Social application, not here — `
      + `ask for ${missing.length === 1 ? 'it' : 'them'} by name over the bridge `
      + `([api-pointers.md](api-pointers.md)).*\n\n`;
  }
  socketMd += `| function | params | returns | mode | requires | cache |\n|---|---|---|---|---|---|\n`;
  for (const d of fns) {
    socketMd += `| \`${d.key}\` | ${signature(d)} | \`${d.returns.type}\` `
      + `| ${d.mutates ? 'write' : 'read'} | ${requirementsOf(d)} | \`${d.cache.mode}\` |\n`;
  }
  socketMd += `\n`;

  const reads = fns.filter((d) => !d.mutates);
  const writes = fns.filter((d) => d.mutates);
  if (reads.length) socketMd += `**Reads**\n\n${reads.map(featureLine).join('')}\n`;
  if (writes.length) socketMd += `**Writes**\n\n${writes.map(featureLine).join('')}\n`;

  const withParams = fns.filter((d) => d.params.required.length + d.params.optional.length > 0);
  if (withParams.length) {
    socketMd += `<details>\n<summary>Parameters — ${withParams.length} of these take some</summary>\n\n`;
    for (const d of withParams) {
      socketMd += `\`${d.key}\`\n\n${paramTable(d)}\n`;
    }
    socketMd += `</details>\n\n`;
  }
}

socketMd += `## Calling them

\`\`\`javascript
import { createValuServices, NodeSocketAdapter } from '@arkeytyp/valu-api';

const valu = createValuServices({
  socket: new NodeSocketAdapter({ connection }), // the Roomful socket — required
  appState,                                      // state no socket can produce
  applicationId,                                 // WHO is calling; the runtime stamps it
  config: { webBase, apiGate },                  // origins for the URL builders
  fetchImpl: fetch,
});

const ack  = await valu.Users.get({ userId });        // { data } | { error }
const user = await valu.data.Users.get({ userId });   // the payload, throws on error
const same = await valu.call('Users.get', { userId }); // by name, for a tool call
\`\`\`

Every function is on \`valu.<Service>.<method>\` — [service-api.md](service-api.md)
is the whole tree, one line each. A function resolves by any name the platform
already writes — \`Users.get\`, \`Users.get_user\`, \`Users.getUser\`,
\`service__Users__get\`.
`;

// --- docs/api-pointers.md --------------------------------------------------
// The OTHER way over the postMessage bridge, written down. This package gives API
// pointers no catalogue and no per-function method, so the only description of
// the surface is the app's source — which is why the inventory is vendored in
// scripts/apiPointers.js and checked by `npm run measure:api-pointers`.
const pointers = pointerSummary();
// A pointer may map to a service function OR to an application intent — both
// are things the application knows how to do; only one of them is a function
// of this package.
const declaredKeys = new Set([...descriptors.map((d) => d.key), ...applicationOnly]);
for (const f of API_POINTER_FUNCTIONS) {
  // A mapping to a function the catalogue does not declare is a typo, and a
  // typo here sends a reader to a function that does not exist.
  if (f.sdk && !declaredKeys.has(f.sdk)) {
    throw new Error(`api pointer ${f.module}.${f.fn} maps to unknown function ${f.sdk}`);
  }
  if (f.sdk && !f.via) throw new Error(`api pointer ${f.module}.${f.fn} names an SDK function but no 'via'`);
  if (!f.sdk && f.via) throw new Error(`api pointer ${f.module}.${f.fn} has a 'via' but no SDK function`);
}

const VIA_LABEL = {
  same: '✅ same',
  close: '⚠️ close',
};

let pointerMd = `<!-- GENERATED by scripts/generate.mjs from scripts/apiPointers.js. Do not edit: run \`npm run build\`. -->
# API pointers

The **older** way over the postMessage bridge, and the one this package
deliberately did not replace. An API pointer is a name and a version; you ask
the Valu Social application for one and then call functions on it by string:

\`\`\`javascript
const usersApi = await valuApi.getApi('users');   // → api:create-pointer
const me = await usersApi.run('current');         // → api:run
\`\`\`

There is **no per-function API** for any of this, here or anywhere: \`run\` takes
a string and an object, the application looks the string up in its own registry, and
nothing checks either side. That is the difference the service SDK makes — it
has a function per service because it *carries the implementations*, and a
pointer carries nothing but the string you passed.

What that costs, concretely:

- **No parameter validation.** A misspelled field is a successful call that
  answers nothing useful.
- **No consistent argument shape.** \`APIBridge.registerFunction\` refuses a
  function of more than one parameter, so every pointer function takes exactly
  one — but \`users.get\` takes a bare \`userId\` string while \`users.getIcon\`
  takes \`{userId, size}\`. There is no rule; you read the app's source.
- **No ack envelope.** A pointer call rejects with whatever the application threw.
  Declared functions all resolve \`{data} | {error}\`
  ([callbacks-policy.md](callbacks-policy.md)).
- **Frame only.** \`api:create-pointer\` is a postMessage message. A headless
  agent has no application to ask, so none of this exists outside an iframe.
- **No versioning discipline in practice.** Every function below is registered
  at version 1, and \`getApi(name)\` without a version binds the latest.
- **Events do not cross the bridge.** A pointer module on the application's side
  emits events (\`users\` emits \`update-user\` and
  \`update-user:following-status:\`), and \`APIPointer\` here has
  \`addEventListener\`. Nothing connects the two: the application sends no pointer
  events over the bridge (\`api:trigger\` carries \`on_route\`, and \`commerce\`
  for an app that subscribed to Commerce events — never a pointer's), so a
  subscription from inside an iframe never fires. Those events are real only
  for callers inside the application itself.

## The inventory

${pointers.functions} functions across ${pointers.modules} modules, vendored in
[\`scripts/apiPointers.js\`](../scripts/apiPointers.js) and re-measured against a
real checkout by \`npm run measure:api-pointers\`, which exits non-zero the
moment the app adds, renames or drops one.

| | n |
|---|---|
| modules | ${pointers.modules} |
| functions | ${pointers.functions} |
| … a declared SDK function does the same work | ${pointers.same} |
| … a declared function is close but not equivalent | ${pointers.close} |
| … **no declared intent: the pointer is the only way** | ${pointers.only} |

So two thirds of this surface is not reachable through the service SDK at all,
and that is the answer to "what still relies on API pointers": theming and
resize, network switching, the modal stack, logout, chat-channel resolution,
removing a connection, the encryption seed, and the dock's loading and
link-blocking overrides.

The \`✅ same\` rows are the ones to stop using first — a declared function
covers them, with validation, caching and one failure shape, and it works
headless as well as framed.

`;

for (const m of API_POINTER_MODULES) {
  pointerMd += `### ${m.module}${m.aliases.length ? ` (also ${m.aliases.map((a) => `\`${a}\``).join(', ')})` : ''}\n\n`;
  pointerMd += `${m.summary}\n\n`;
  pointerMd += `\`getApi('${m.module}')\`${m.aliases.length ? ` — or ${m.aliases.map((a) => `\`getApi('${a}')\``).join(', ')}` : ''}`
    + ` → [\`${m.file}\`](https://github.com/Roomful/valusocial-web/blob/develop/${m.file})\n\n`;
  pointerMd += `| \`run(…)\` | its one argument | what it does | declared equivalent |\n|---|---|---|---|\n`;
  for (const f of m.functions) {
    const equivalent = f.sdk ? `${VIA_LABEL[f.via]} \`${f.sdk}\`` : '— none';
    pointerMd += `| \`${f.fn}\` | \`${f.arg}\` | ${f.does} | ${equivalent} |\n`;
  }
  pointerMd += `\n`;
  const noted = m.functions.filter((f) => f.note);
  if (noted.length) {
    for (const f of noted) pointerMd += `- \`${f.fn}\` — ${f.note}\n`;
    pointerMd += `\n`;
  }
}

// Two modules claiming one name is not hypothetical here, and it resolves
// differently for a module name than for an alias — which is the kind of thing
// a reader told "call getApi('chat')" needs to know.
const aliasOwners = new Map();
for (const m of API_POINTER_MODULES) {
  for (const a of m.aliases) {
    if (!aliasOwners.has(a)) aliasOwners.set(a, []);
    aliasOwners.get(a).push(m.module);
  }
}
const collidingAliases = [...aliasOwners].filter(([, owners]) => owners.length > 1);

pointerMd += `## Names that collide

\`${DUPLICATE_DECLARATIONS.map((d) => d.module).join('`, `')}\` is declared **twice**: once above, and again by
${DUPLICATE_DECLARATIONS.map((d) => `[\`${d.file}\`](https://github.com/Roomful/valusocial-web/blob/develop/${d.file}) with the same `
  + `${d.functions.length} functions (${d.functions.map((f) => `\`${f}\``).join(', ')})`).join(', ')}.
\`APIBridge.createAPi\` throws on a duplicate module name, so at most one of the
two is ever live; the tables above count the pair once. ${pointers.declarations} registrations,
${pointers.functions} distinct functions.

An **alias** collides silently instead — \`registerAlias\` just overwrites the
entry, so the last module to register the name owns it:
${collidingAliases.map(([a, owners]) => `\`${a}\` is registered by both \`${owners.join('` and `')}\``).join('; ')}.
Prefer the module's own name over an alias for exactly this reason.

## What this package does and does not do about them

- \`ValuApi.getApi()\` and \`APIPointer\` are **unchanged**. Phase 1 moved the
  transport out from under them — the wire messages are byte for byte what they
  were — and Phase 2 did not touch them.
- One behaviour did change, because it was broken: \`sendIntent\` never settled,
  because its \`api:run-completed\` reply was routed as if it belonged to an
  \`APIPointer\`. It resolves now.
- **Nothing in the service SDK uses a pointer.** \`ServiceClient\` speaks a
  socket; \`ValuApi.callService(intent)\` sends \`api:service-intent\`.
- There is no plan in Phases 1–2 to wrap them. A pointer function that deserves
  to be callable from an agent should be **declared as an intent** and
  implemented here; the ${pointers.only} above are the candidate list.

## Application intents: the other thing the bridge carries

A pointer is one of two name-based mechanisms on the same bridge. The other is
an **application intent** — \`{applicationId, action, params}\`, sent as
\`api:service-intent\`:

\`\`\`javascript
const api = new ValuApi();
await api.callService(new Intent('AiGuru', 'open', { applicationId: 'my-app' }));
await api.sendIntent(new Intent('chatApp', Intent.ACTION_OPEN, { roomId }));
\`\`\`

Nothing has to be declared for this to work. The name is a string, the
application resolves it against **its own runtime registry**, and an intent
registered after this package was published works exactly as well as one that
predates it.

**Being retired.** Since 2026-11-06 the intents an app may send are functions
instead (\`valu.Chats.openChannel({ userId })\`, \`valu.Apps.open(appId)\`,
\`valu.Apps.send(appId, action, params)\`; [service-api.md](service-api.md)),
which keep working when Valu Social closes this bridge to apps.

${applicationOnlyIntents.length} intents in the manifest snapshot can ONLY be run this way, so
[socket-functions.md](socket-functions.md) has no function for any of them.
They fall into ${reasonCount} groups, and the difference matters when you are deciding
whether to wait for an SDK function or wire the intent now.
`;

for (const group of APPLICATION_ONLY_GROUPS) {
  const members = applicationOnlyIntents.filter((i) => i.reason === group.reason);
  pointerMd += `
### ${group.title} — ${members.length}

${group.why}

| intent | params | what it does |
|---|---|---|
${members.map((i) => {
  const all = [...i.params.required.map((x) => x.name), ...i.params.optional.map((x) => `${x.name}?`)];
  return `| \`${i.key}\` | ${all.length ? `\`{${all.join(', ')}}\`` : '—'} | ${i.description} |`;
}).join('\n')}
`;
}

pointerMd += `
The snapshot is a snapshot, not the authority. Ask the application for anything
it registers.
`;

// --- docs/service-api.md ---------------------------------------------------
// THE FUNCTION SURFACE, as calls a reader can copy. socket-functions.md
// explains what each one is for and what it needs; this one answers "what do I
// type".
const apiSignature = (d) => {
  const required = d.params.required.map((p) => p.name);
  const optional = d.params.optional.map((p) => `${p.name}?`);
  const all = [...required, ...optional];
  if (!all.length) return '()';
  return required.length ? `({ ${all.join(', ')} })` : `({ ${all.join(', ')} }?)`;
};

const apiReturn = (d) => (d.returns?.type && d.returns.type !== 'unknown' ? d.returns.type : '?');

const CHANNEL_NOTE = {
  roomful: 'Roomful socket',
  'app-state': 'application state — no RPC exists',
  local: 'answered by the SDK',
};

/** What a typed intent does at the app's own address, in a few words (docs/connecting.md, "Typed intents"). */
const MODE_NOTE = {
  both: 'intent · served by the host too',
  window: 'intent · opens a Valu Social tab at the app\'s own address',
  'embedded-only': 'intent · inside Valu Social only; skipped at the app\'s own address',
  'embedded-served': 'intent · inside Valu Social only; `not_available` at the app\'s own address',
};

let apiMd = `<!-- GENERATED by scripts/generate.mjs. Do not edit: run \`npm run build\`. -->
# The service API

Every service function this package offers, as the call you would write. There
are **${descriptors.length}** of them, on **${serviceByService.size}** services, and the same
${descriptors.length} are available from a Valu Social build, from a Node script, from a
server-side agent and from an iframe application that has a socket — that is
what makes them service functions.

\`\`\`javascript
import { createValuServices, NodeSocketAdapter } from '@arkeytyp/valu-api';

// anywhere there is a Roomful connection: a browser, a Node agent, the app
const valu = createValuServices({ socket });

const me    = await valu.data.Users.current();                  // the payload
const ack   = await valu.Users.current();                       // or the envelope
const rooms = await valu.data.Rooms.searchRooms({ query: 'design', size: 5 });
\`\`\`

\`valu.X.y()\` resolves \`{data} | {error}\` and never rejects. \`valu.data.X.y()\`
is the same call with the envelope taken off: it returns the payload and throws
\`ValuServiceError\`. \`valu.call('Users.current')\` takes the name as a string,
which is what an LLM tool call has.

**Intents are functions too.** ${intentDescriptors.length} of the functions below are intents
that Valu Social serves (\`createValuApp()\` only: a socket client has nowhere to send
one): ${intentDescriptors.filter((d) => d.target === 'service').length} of its services' (\`valu.Commerce.getCart()\`, \`valu.CMS.pickResource()\`) and
${appIntentDescriptors.length} of its apps' — every intent an app may send to Chats, Calendar, My Cart
and the rest, on a namespace named by the app's title
(\`valu.Chats.openChannel({ userId })\`, \`valu.MyCart.openCart()\`), or on the
service of the same name (\`valu.Rooms.showRoom({ roomId })\`). Every app intent
also takes \`route\` and \`pushToHistory\`. Inside Valu Social they go over
\`api:call\` when Valu Social says it answers them, and over the older bridge
otherwise; each one's line says what it does at the app's own address.

Two more are written by hand, because their app is the caller's to name:
\`valu.Apps.open(appId, { route? })\` opens any app, and
\`valu.Apps.send(appId, action, params)\` sends an intent to any app, a framed
or Developer Portal one included (\`apps:intent\`). And the app's own route:
\`valu.route.push(path)\`, \`valu.route.replace(path)\`, \`valu.onRoute(handler)\`.

\`valu.sendIntent\`, \`valu.callService\`, API pointers and console commands
are being retired: Valu Social will close that older bridge to apps.
[api-pointers.md](api-pointers.md) is what it carried.

| | |
|---|---|
| what a socket is here, and how to supply one | [socket-adapters.md](socket-adapters.md) |
| read the feature each one provides, and what it needs | [socket-functions.md](socket-functions.md) |
| who implements what today | [parity.md](parity.md) |
| the bridge: any application intent, by name | [api-pointers.md](api-pointers.md) |

`;

/** What an app has to know before it asks for any URL of a file. */
const WHICH_ADDRESS = `| you want to | the file is | call | you get |
|---|---|---|---|
| show or link it anywhere | public | \`getPublicUrl({ resourceId })\` | a permanent URL, no token. Fails with 704 when the file is private |
| open it outside Valu | private | \`createShareLink({ resourceId, expires? })\` | a URL with a \`shareToken\`; \`revokeShareLink\` ends it |
| show or download it in your app | either | \`getFile({ resourceId })\`, \`getThumbnail({ resourceId })\` | the file as a \`Blob\`, not a URL |
| send a Valu user to it | either | \`getPageUrl({ resourceId })\` | its page in Valu, which asks for a sign-in |

Not sure whether a file is public? Call \`getPublicUrl\` and handle 704: the server decides, from the
folder, room or community the file is in.

\`\`\`javascript
const { data, error } = await valu.Resources.getFile({ resourceId });
if (error) return showMessage(error.message);      // 704, 801, 803
const src = URL.createObjectURL(data.file);        // <img src>, or <a href download={data.name}>
// … and URL.revokeObjectURL(src) once it is no longer shown
\`\`\`

A page elsewhere can show a public URL (\`<img src>\`), but its script may not be able to read it with
\`fetch\`: use \`getFile\` for the bytes.

A share link to a video, an audio file or an HTML or SVG page leads the browser on to a storage URL,
and whoever opened it keeps that for up to 30 days after \`revokeShareLink\`. Links to other files do not.

`;

for (const [service, fns] of serviceByService) {
  const reads = fns.filter((d) => !d.mutates);
  const writes = fns.filter((d) => d.mutates);
  apiMd += `## ${service}\n\n${fns[0].serviceDescription}\n\n`;
  for (const [legacy, current] of Object.entries(LEGACY_NAMESPACES)) {
    if (current === service) apiMd += `Formerly \`valu.${legacy}\`: that name still works as the same functions, and is deprecated. Use \`valu.${service}\`.\n\n`;
  }
  if (service === 'Resources') apiMd += WHICH_ADDRESS;
  const line = (d) => {
    const marks = [d.channel === 'intent' ? MODE_NOTE[d.mode] : CHANNEL_NOTE[d.channel]];
    if (d.target === 'application') marks.push(`the \`${d.to}\` app's \`${d.action}\``);
    else if (d.target === 'service' && d.key !== `${service}.${d.action}`) marks.push(`the intent \`${d.key}\``);
    if (d.declaredBy === 'sdk') marks.push('declared by this package');
    const signature = d.positional ? `(${d.positional.join(', ')})` : apiSignature(d);
    return `- \`valu.${service}.${d.method}${signature}\` → \`${apiReturn(d)}\`\n`
      + `  ${d.description}\n`
      + `  <sub>${marks.join(' · ')}</sub>\n`;
  };
  if (service === APPS_NAMESPACE) {
    apiMd += `- \`valu.Apps.open(appId, { route?, pushToHistory? }?)\` → \`?\`\n`
      + `  Open any Valu Social app by its id, at a route of its own.\n`
      + `  <sub>${MODE_NOTE.window} · \`ui:open\`</sub>\n`
      + `- \`valu.Apps.send(appId, action, params?)\` → \`?\`\n`
      + `  Send an intent to any app: an app's own function when the catalogue has one, else scoped as the bridge scopes it (\`apps:intent\` for a framed or Developer Portal app).\n`
      + `  <sub>${MODE_NOTE['embedded-served']}</sub>\n\n`;
  }
  if (reads.length) apiMd += `**Reads**\n\n${reads.map(line).join('')}\n`;
  if (writes.length) apiMd += `**Writes**\n\n${writes.map(line).join('')}\n`;
}

apiMd += `## Application intents with no function

${excludedAppIntents.length + scopelessAppIntents.length} intents Valu Social's apps declare are not functions here: Valu Social's
own (decision 1 of the typed-app-intents design), and any with no scope, which
Valu Social refuses once permissions are enforced.

${[...excludedAppIntents, ...scopelessAppIntents].map((i) => `- \`${i.name}\` — ${i.why}`).join('\n')}

## The app's own route

\`\`\`javascript
await valu.route.push('/inbox/42');     // a new history entry in Valu Social
await valu.route.replace('/inbox');     // the same entry
const stop = valu.onRoute((route) => render(route));  // Valu Social moved it
\`\`\`

Inside Valu Social only (\`createValuApp()\`); at the app's own address the app
owns its address, and \`route.push\` / \`replace\` answer \`skipped\`.

## Names

One function, four ways to write it — the tree, and the three string forms the
platform already uses:

\`\`\`javascript
valu.Users.searchUsers({ filter: 'contacts' })
valu.call('Users.search-users', { filter: 'contacts' })   // as the manifest declares it
valu.call('Users.search_users', { filter: 'contacts' })   // as the server names its tool
valu.call('service__Users__search_users', { filter: 'contacts' })
\`\`\`

Each method also carries its own descriptor, so a runtime that builds LLM tools
out of these does not have to look one up by string:

\`\`\`javascript
valu.Users.searchUsers.toolName    // 'service__Users__search_users'
valu.Users.searchUsers.descriptor  // params, scopes, cache policy, channel
valu.toolDefinitions()             // every function, as an OpenAI-shaped tool
\`\`\`
`;

// --- src/version.js --------------------------------------------------------
// The package version as a module, so the code that reports it (`host:hello`,
// src/transport/HostTransport.js; every message an embedded app posts to Valu
// Social, src/transport/PostMessageTransport.js) does not need a JSON import,
// which older browsers and bundlers cannot load. `npm run check:generated`
// fails when package.json moves on and this does not.
const { version } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
if (typeof version !== 'string' || !/^[0-9A-Za-z.+-]+$/.test(version)) {
  throw new Error(`package.json version is not a plain semver string: ${JSON.stringify(version)}`);
}
const versionJs = `// GENERATED by scripts/generate.mjs from package.json — do not edit.
// The version of this package; sent to the host in \`host:hello\`, and to Valu Social
// as \`client\` on every message an embedded app posts.
export const VERSION = '${version}';
`;

// --- the old bridge → typed function table ---------------------------------
// For each call an app makes over the older postMessage bridge, the typed
// function that replaces it. Keys are `${kind} ${name}`; the kinds are the ones
// the privacy scan reports (`pointer-run`, `run-console`, `run-intent`,
// `service-intent-other`, `run-command`) plus `direct` for a raw postMessage.
const bridgeReplacements = {};
{
  const typedCall = (d) => {
    const args = d.positional?.length ? d.positional[0]
      : (d.params.required.length || d.params.optional.length) ? '{...}' : '';
    return `valu.${d.service}.${d.method}(${args})`;
  };
  // An alias two modules both claim is ambiguous: it gets no entry. The
  // canonical module names always do.
  const claims = new Map();
  for (const m of API_POINTER_MODULES) {
    for (const alias of [...m.aliases, ...Object.entries(API_ALIASES).filter(([, to]) => to === m.module).map(([a]) => a)]) {
      if (!claims.has(alias)) claims.set(alias, new Set());
      claims.get(alias).add(m.module);
    }
  }
  const aliasesOf = (module) => [...claims].filter(([, mods]) => mods.size === 1 && mods.has(module)).map(([a]) => a);
  const byKey = new Map([...descriptors, ...intentDescriptors].map((d) => [d.key, d]));
  const set = (kind, name, value) => { bridgeReplacements[`${kind} ${name}`] = value; };
  for (const f of API_POINTER_FUNCTIONS) {
    let value;
    // A replacement that is not a catalogue function (`valu.theme.scheme`), or
    // one nearer than the declared twin: `app.close` names any id, and no typed
    // function closes another app, but an app closing ITSELF is what it is
    // used for, and `valu.Application.closeApplication()` does that.
    if (f.typed) value = f.typed;
    else if (f.module === 'app' && f.fn === 'open') value = 'valu.Apps.open(appId)';
    else if (f.sdk) {
      const d = byKey.get(f.sdk);
      if (!d) throw new Error(`apiPointers.js: ${f.module}.${f.fn} names ${f.sdk}, which is not in the catalogue`);
      value = typedCall(d) + (f.via === 'close' ? ' (similar, not the same)' : '');
    } else continue;
    const names = [f.module, ...aliasesOf(f.module)];
    for (const name of names) {
      set('pointer-run', `${name}.${f.fn}`, value);
      set('run-console', `${name}.${f.fn}`, value);
    }
  }
  for (const d of intentDescriptors) {
    set('run-intent', `${d.to}.${d.action}`, typedCall(d));
    set('service-intent-other', `${d.to}.${d.action}`, typedCall(d));
  }
  set('run-command', ROUTE_COMMANDS.push, 'valu.route.push(path)');
  set('run-command', ROUTE_COMMANDS.replace, 'valu.route.replace(path)');
  set('direct', 'api:run-intent', 'the valu.* function for each intent');
  set('direct', 'api:service-intent', 'the valu.* function for each service intent');
  set('direct', 'api:create-pointer', 'the valu.* function for each API call');
}
const replacementsJs = `// GENERATED by scripts/generate.mjs — do not edit.
// The typed valu-api function that replaces each call an app makes over the
// older postMessage bridge. Keys are "<kind> <name>".
export const BRIDGE_REPLACEMENTS = Object.freeze(${JSON.stringify(
  Object.fromEntries(Object.entries(bridgeReplacements).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))), null, 2)});
`;

// --- docs/migrating.md ----------------------------------------------------
// The "Migrate to Valu API 2" page for app developers and their AI agents:
// prose from docs/migrating.template.md, with this release's version and the
// replacement table above filled in. valu-docs copies it to
// docs.texpo.io/valu-api-migration on every change, so a release updates the
// page without anyone editing it.
const migratingMd = (() => {
  const SIMILAR = ' (similar, not the same)';
  const cell = (s) => String(s).replace(/\|/g, '\\|');
  const use = (v) => {
    if (!v.startsWith('valu')) return cell(v);
    const similar = v.endsWith(SIMILAR);
    return `\`${cell(similar ? v.slice(0, -SIMILAR.length) : v)}\`${similar ? SIMILAR : ''}`;
  };
  const sorted = Object.entries(bridgeReplacements).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const of = (kind) => sorted.filter(([k]) => k.startsWith(`${kind} `)).map(([k, v]) => [k.slice(kind.length + 1), v]);
  const table = (rows, head) => [`| ${head} | Use instead |`, '|---|---|', ...rows.map(([k, v]) => `| \`${cell(k)}\` | ${use(v)} |`)].join('\n');
  const sections = [
    "### API pointers: `getApi(api)` then `.run(fn)`\n\nKey: `api.fn`. `(await valuApi.getApi('users')).run('current')` is `users.current`.\n\n"
      + table(of('pointer-run'), 'Old call'),
    "### Console commands: `runConsoleCommand('api fn …')`\n\nKey: the first two words, as `api.fn`. `runConsoleCommand('users current')` is `users.current`.\n\n"
      + table(of('run-console'), 'Old command'),
    "### Intents: `sendIntent(new Intent(app, action))` and `callService(new Intent(service, action))`\n\nKey: `target.action`. `new Intent('textchat', 'open-channel', …)` is `textchat.open-channel`. Any app opened with `new Intent('<app>')` (no action) is `valu.Apps.open('<app>')`.\n\n"
      + table(of('run-intent'), 'Old intent'),
    '### Routing: `pushRoute` / `replaceRoute`\n\n' + table(of('run-command'), 'Old command'),
  ];
  const template = readFileSync(new URL('docs/migrating.template.md', root), 'utf8');
  return template.replaceAll('{{VERSION}}', version).replace('{{REPLACEMENT_TABLE}}', sections.join('\n\n'));
})();

// --- write or check --------------------------------------------------------
const outputs = [
  ['src/services/catalog.generated.js', catalogJs],
  ['src/version.js', versionJs],
  ['src/bridge/replacements.generated.js', replacementsJs],
  ['types/valu-services.d.ts', dts],
  ['docs/service-api.md', apiMd],
  ['docs/socket-functions.md', socketMd],
  ['docs/api-pointers.md', pointerMd],
  ['docs/parity.md', parity],
  ['docs/parity-matrix.csv', csv],
  ['docs/migrating.md', migratingMd],
];

let stale = 0;
for (const [path, content] of outputs) {
  const url = new URL(path, root);
  if (check) {
    let current = '';
    try { current = readFileSync(url, 'utf8'); } catch { /* missing counts as stale */ }
    if (current !== content) {
      console.error(`STALE: ${path} — run \`npm run build\``);
      stale++;
    }
  } else {
    writeFileSync(url, content, 'utf8');
    console.log(`wrote ${path}`);
  }
}

if (check && stale) process.exit(1);
if (check) console.log(`generated output is up to date (${outputs.length} files)`);
if (!check) {
  console.log(
    `${descriptors.length} functions: ${counts.roomful} roomful, `
    + `${counts['app-state']} app-state, ${counts.local} local `
    + `(+ ${applicationOnlyIntents.length} declared intents the application serves itself)`,
  );
}
