// A GitHub release is how this package is published, and its notes are the
// CHANGELOG section for that version (scripts/release-notes.mjs). A release
// cut for a version the CHANGELOG does not describe gets GitHub's generated
// notes instead, so the extractor must say so rather than return nothing
// quietly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { releaseNotes } from '../scripts/release-notes.mjs';

const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('this release has notes to publish', () => {
  const notes = releaseNotes(changelog, version);
  assert.ok(notes, `CHANGELOG.md has no section for ${version}`);
  assert.ok(!notes.startsWith('## '), 'the heading belongs to the release, not its body');
  assert.ok(notes.length > 40, 'a section too short to be a description of the release');
});

test('a tag written with a v finds the same section', () => {
  assert.equal(releaseNotes(changelog, `v${version}`), releaseNotes(changelog, version));
});

test('the section stops at the next version', () => {
  const notes = releaseNotes(changelog, '2.6.0');
  assert.match(notes, /searchMyCommunities/);
  assert.doesNotMatch(notes, /^## /m);
  assert.ok(!notes.includes('2.5.0'), 'the section ran into the release before it');
});

test('a version the CHANGELOG does not name has no notes', () => {
  assert.equal(releaseNotes(changelog, '99.0.0'), '');
  assert.equal(releaseNotes(changelog, ''), '');
});

test('a prefix of a version is not that version', () => {
  // `## 2.1.0` must not answer a lookup for 2.1, and `## 2.10.0` must not
  // answer one for 2.1.0.
  assert.equal(releaseNotes('# Changelog\n\n## 2.10.0 — 2026-12-01\n\n- A thing.\n', '2.1.0'), '');
  assert.equal(releaseNotes(changelog, '2.1'), '');
});
