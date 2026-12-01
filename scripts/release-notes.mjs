// ===========================================================================
// The CHANGELOG section for one version, as a GitHub release's notes.
//
//   node scripts/release-notes.mjs          # this package.json's version
//   node scripts/release-notes.mjs 2.7.0    # a named one
//
// Prints the section to stdout, or exits 1 with the reason on stderr when the
// CHANGELOG has nothing under that version -- which is what lets .github/
// workflows/npm.yml fall back to GitHub's own generated notes rather than
// publish a release with an empty body, as 2.2.0 through 2.7.0 were.
// ===========================================================================
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * The lines under `## <version>` up to the next `## ` heading, trimmed.
 *
 * The heading carries a date (`## 2.7.0 — 2026-12-01`), and a tag may be
 * written with a leading `v` while the CHANGELOG never is, so both the
 * heading's tail and a `v` prefix are ignored.
 *
 * @param {string} changelog CHANGELOG.md, whole.
 * @param {string} version A version or tag name: `2.7.0`, `v2.7.0`.
 * @returns {string} The section, without its heading. Empty when there is none.
 */
export function releaseNotes(changelog, version) {
  const wanted = String(version).trim().replace(/^v/, '');
  if (!wanted) return '';
  const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const heading = new RegExp(`^##\\s+v?${escaped}(?![\\w.])`);

  const lines = changelog.split('\n');
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) return '';

  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^##\s/.test(line));
  const body = (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
  return body;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = new URL('../', import.meta.url);
  const version = process.argv[2]
    || JSON.parse(readFileSync(new URL('package.json', root), 'utf8')).version;
  const notes = releaseNotes(readFileSync(new URL('CHANGELOG.md', root), 'utf8'), version);
  if (!notes) {
    process.stderr.write(`CHANGELOG.md has no section for ${version}.\n`);
    process.exit(1);
  }
  process.stdout.write(`${notes}\n`);
}
