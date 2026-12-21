# Releasing Flytower

Everything that merges to `main` ships. There are no release branches, no backports and no
beta versions.

## Branches

| Branch | What lands there                                  | Who gets it                  |
| ------ | ------------------------------------------------- | ---------------------------- |
| `dev`  | Every pull request                                | Nightly builds (Experiments) |
| `main` | `dev`, through the release pull request; hotfixes | Every box, as a release      |

- **Branch from `dev` and open pull requests into `dev`.** Each one needs a changeset or the
  `no-changeset` label (see [.changeset/README.md](.changeset/README.md)). Use a plain merge
  commit, never squash.
- **The release pull request.** The Release pull request workflow keeps one `dev` → `main`
  pull request open, titled with the version it would release and showing its notes. Merging
  it (a plain merge) is the release.
- **Hotfixes** branch from `main` as `fix/...` and merge straight into `main`. The workflow
  then opens a `main` → `dev` pull request so `dev` picks the fix up.

## Versions

Releases are named `YEAR.MONTH.N`, where N counts that month's releases from 1: `2026.12.1`,
`2026.12.2`, then `2027.1.1`. The month is the build's, in UTC. They are always three
numbers, so every version check that read 1.x versions reads these too, and ranks them above
any 1.x release. `bun scripts/changeset.ts next` prints the version a release made now would
get.

Nightly and pull request builds carry the next release's version with `-nightly...` or
`-pr...` after it, so they sort between the last release and the next.

"Breaking" isn't in the version. A breaking changeset says what to do in a "To update:"
paragraph, and interfaces that other software depends on (the agent protocol's
`PROTOCOL_VERSION`, for one) carry their own version numbers.

## What happens on a merge to `main`

1. **E2E** runs on the merge (install, self-update, upgrades).
2. **Release** (`.github/workflows/release.yml`) starts when E2E passes. It releases only if
   there are changesets people would notice (anything but `internal`) since the last release.
3. **Sign** waits for a maintainer's approval in the `release` environment, the only place the
   signing key lives. A newer release replaces one still waiting here.
4. **Publish** tags the release and publishes it with its notes. Every box is offered it.

A release can also be started by hand from the Actions tab (Release → Run workflow), with the
version left empty to take the next one.

## Milestones

Milestones are themed waves of work ("Many machines", "Performance insight") with a target
date, not version numbers. A wave can ship across several releases.
