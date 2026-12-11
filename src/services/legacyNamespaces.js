// ===========================================================================
// Renamed namespaces.
//
// A Valu Social app's intents live on a namespace named by the app's title
// (scripts/generate.mjs), so renaming an app renames its namespace. The old
// name must not break the apps already written against it: it stays as the
// SAME functions under the old name, deprecated, and the new name is the one
// the docs and the typings teach.
//
//   valu.Valuverse2D.open({ roomId })   // the name to use
//   valu.Metaverse2D.open({ roomId })   // deprecated: the same function
//
// The old names are not enumerable on the tree, so `Object.keys(valu)` and
// anything built from it list every namespace once. They resolve by name
// too: `valu.call('Metaverse2D.open')`, `service__Metaverse2D__open`, and the
// privacy scanner's `valu.Metaverse2D.open(...)`.
// ===========================================================================

/**
 * Old namespace → the namespace it was renamed to.
 *
 * 2026-12-11: Valu Social renamed its 3D app "Metaverse" to "Valuverse" and its
 * 2D app "Metaverse 2D" to "Valuverse 2D" (app ids `metaverse` and `hubs` are
 * unchanged, so nothing changes on the wire).
 */
export const LEGACY_NAMESPACES = Object.freeze({
  /** @deprecated Use `Valuverse`. */
  Metaverse: 'Valuverse',
  /** @deprecated Use `Valuverse2D`. */
  Metaverse2D: 'Valuverse2D',
});

/**
 * The current name for a namespace that may be an old one: `Metaverse2D` →
 * `Valuverse2D`; any other name comes back as it is.
 * @param {string} namespace
 * @returns {string}
 */
export function currentNamespace(namespace) {
  return Object.hasOwn(LEGACY_NAMESPACES, namespace) ? LEGACY_NAMESPACES[namespace] : namespace;
}

/**
 * Put each old namespace on `target` as the very namespace object `source`
 * has under its new name: not enumerable, not writable.
 * @param {object} target
 * @param {object} [source] where the new names are; `target` itself by default
 * @returns {object} target
 */
export function defineLegacyNamespaces(target, source = target) {
  for (const [legacy, current] of Object.entries(LEGACY_NAMESPACES)) {
    if (!(current in source) || Object.hasOwn(target, legacy)) continue;
    Object.defineProperty(target, legacy, { value: source[current], enumerable: false, writable: false, configurable: false });
  }
  return target;
}
