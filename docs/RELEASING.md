# Releasing

Versions come from git. Nobody edits `package.json` `version` or
`package-lock.json` for a task, so parallel branches no longer conflict on them.

## Version sources

`scripts/version.js` is the only place that resolves the version. The build and
the test harness use the first of these that is set:

1. `STEWARD_VERSION` in the environment (CI sets it for a release build).
2. `git describe --tags --match "v[0-9]*" --dirty`, with the leading `v`
   removed. For example, `0.10.14-3-gabc1234-dirty` means three commits after
   tag `v0.10.14`, on a dirty tree.
3. `package.json` `version`, the placeholder `0.0.0-git`, for a checkout
   without git or tags. It is never bumped. Because of this, the
   `steward@0.0.0-git` line that npm prints before a build is not the bundle
   version. The last line of the build itself shows the bundle version.
   The updater reads any 0.0.0 version as unversioned and never offers it an update.
4. `0.0.0`.

Tags are the version record. A release build made on a tagged commit reads
exactly `0.10.14`.

## Commit trailer

The next version is the latest `v*` tag plus a bump level taken from the
commits since that tag. A line `Bump: minor` or `Bump: major` anywhere in a
commit message (the body, a squash or a merge message) sets the level. The
highest level wins. No line means patch.

- `Bump: minor`: a new module or a massive redesign.
- `Bump: major`: rare.
- no line: a bugfix or smaller feature (patch).

Put the bump line above `Assisted-by: Claude`. Commit subjects carry no version suffix.

## What CI does

The Release workflow (`.github/workflows/release.yml`) runs lint and tests.
`scripts/release.js` then calculates the next version and the notes, and the step
"Plan release" of the workflow decides if there is a release.

- Push to `main` with a pending minor or major bump and untagged HEAD: CI builds
  the bundle with `STEWARD_VERSION`. It then creates tag `vX.Y.Z` and a GitHub
  Release. The release has `build/user_steward.js` and notes made from the commit
  subjects since the last tag.
- Push to `main` with only patch commits: no release.
- Patch release: run the Release workflow from the Actions tab ("Run workflow",
  on `main`), or push a tag yourself:
  `git tag -a vX.Y.Z -m "..." && git push origin vX.Y.Z`. A pushed tag always
  produces the release for that tag.

CI never commits or pushes to a branch. The `release` job gets only
`contents: write`, for the tag and the release. The other jobs that need a write
permission are in "PR builds" and "User guide (GitHub Pages)".

## PR builds

The CI workflow (`.github/workflows/ci.yml`) runs on every PR, drafts
included. It builds the head commit of the PR, not the merge commit that GitHub
makes. Because of this, the `git describe` version of the bundle, for example
`0.12.2-3-gabc1234`, names a commit on the branch. CI uploads the bundle before
lint and tests run, so you can test it in the client even while lint or a test
is red. The artifact is `user_steward-<version>`, a zip that contains
`user_steward.js`. It is kept for 14 days.

A second job keeps one comment on the PR, marked `<!-- steward-ci-bundle -->`.
On every push, the job edits this comment in place. The comment shows the
version, the artifact link, the run link and whether lint and tests passed.
Only that job gets `pull-requests: write`. A PR from a fork gets a read-only token, so it skips the
comment and keeps only the artifact on the run page. A new push cancels the
running check of the PR. Runs on `main` always finish.

The same run also builds the user guide and uploads it as the artifact
`userguide-<version>` (see "User guide (GitHub Pages)").

Per-PR prereleases were rejected: they need `contents: write` on PR code, and
the in-game updater reads this repository's releases.

## User guide (GitHub Pages)

The end-user guide is plain HTML. The general pages are in `docs/userguide/`. The
page of each module is `src/modules/<id>/guide/page.html`. The module name in the
sidebar is the registered title of the module. `npm run guide`
(`scripts/userguide.js`) adds the shared layout to each page and writes the
result to `build/userguide/`. The version in each page footer is resolved in the
same way as the bundle version (see "Version sources"): `STEWARD_VERSION`, then
git describe, then `package.json`.

- On every PR, CI builds the guide and uploads it as the artifact
  `userguide-<version>`. Because of this, a broken page fails the PR, and you can
  preview the result.
- On a release, the Release workflow first creates the GitHub Release. It then
  builds the guide with the release version and uploads it as the Pages
  artifact. A second job,
  `pages`, then deploys it with `actions/deploy-pages`. It runs only when the
  release does, and it needs `pages: write` and `id-token: write`.
- The guide is published at https://rknall.github.io/steward/.

The repository owner makes these one-time repository settings:

1. Settings -> Pages -> Source: GitHub Actions.
2. Settings -> Environments -> `github-pages` -> deployment branches and tags:
   add a tag rule `v*`. Without this rule, the environment refuses a release that
   a pushed tag started, and only the main and manual paths deploy.

Until step 1 is done, the `pages` job fails while the release itself still
succeeds.

## What the in-game updater depends on

The updater module reads the GitHub Releases of this repository and installs the
asset that it finds. Three conventions are therefore a contract. A change to any
of them breaks updates for every installed client:

- The tag shape `v<semver>`, for example `v0.10.14`.
- The release asset name `user_steward.js`.
- The banner line ` * Steward v<ver>` at the top of the bundle, which the
  updater compares with the release tag before it writes the file.

The function `banner()` in `scripts/build.js` writes the banner, and
`tests/modules/updater-install.test.js` builds its fixture from that function.
A wording change there therefore fails the test, not every installed client.

## Dry run

`npm run release` prints the last tag, the commit count, the bump level, the
next version and the notes. It changes nothing: no files, tags or pushes.
`node scripts/release.js --at vX.Y.Z` shows the notes for an existing tag.

## After a CI release

CI creates the tag on the server. To update the local `git describe` result, and
with it the dev build version, run `git fetch --tags`.
