# Releasing @arkeytyp/valu-api

A release of this package is a **GitHub release**. Publishing one at
[Releases](https://github.com/Roomful/valu-api/releases) — or with `gh` — runs
[`.github/workflows/npm.yml`](workflows/npm.yml), which tests the package at
that tag, publishes it to npm, attaches the packed tarball to the release and
asks [Valu Docs](https://github.com/Roomful/valu-docs) to rebuild with it.

## Cutting one

1. On a branch, make the change and add its section to `CHANGELOG.md` under the
   new version (`## 2.8.0 — 2026-12-08`). That section becomes the release's
   notes, so write it for the people who read releases.
2. Bump `version` in `package.json`, then `npm run build` — `src/version.js` and
   `docs/migrating.md` are generated from it and `npm test` fails while they
   disagree.
3. Merge to `main`.
4. Cut the release, named for the version with no `v`:

   ```bash
   gh release create 2.8.0 --title 2.8.0 --notes-file <(node scripts/release-notes.mjs 2.8.0)
   ```

   or press **Draft a new release** on the Releases page, tag it `2.8.0`, and
   publish it with the body left empty — the workflow fills an empty body from
   the CHANGELOG. Notes you write yourself are kept as they are.

A **push to `main` that changes `package.json` to a version npm does not have**
publishes it too, and cuts the release itself with the CHANGELOG's notes. That
is how 2.1.0 through 2.7.0 shipped and it stays, so a merged version bump is
never left unpublished — step 4 is for cutting a release from an older commit,
for re-running a publish that failed, or for anyone who would rather release
from the Releases page. The two paths cannot publish the same version twice: a
release the workflow creates with `GITHUB_TOKEN` does not trigger workflows,
and a version npm already serves publishes nothing on either path.

## What the run checks

- **Tag against `package.json`.** A release tagged `2.8.0` whose commit says
  `2.7.0` fails before anything is published. `v2.8.0` is accepted as `2.8.0`.
- **The npm credential**, before the publish rather than as a 404 after it. The
  package is published by [npm Trusted
  Publishing](https://docs.npmjs.com/trusted-publishers) — no token — which
  works only while this repository's `npm.yml` is registered as the package's
  trusted publisher on npmjs.com. The step `How this run will authenticate`
  prints what npm said about the exchange; the header of `npm.yml` says how to
  register it.
- **`npm test`**, at that tag, before the publish.

## Checking a release without making one

Run the workflow by hand from the Actions tab with `dry_run` on (the default):
it tests the package, lists what would be packed and reports whether npm would
accept this repository's credentials. It publishes nothing.

## If a publish fails

The release is already public, so fix the cause and **re-run the failed run**
from the Actions tab, or run the workflow by hand with `dry_run` off. Both
paths skip a version npm already has, so neither can double-publish; `gh
release upload --clobber` replaces the tarball rather than failing on it.
