# Changesets

Every pull request that changes something people running Flytower will notice adds a note
here. Each release's notes are built from the notes added since the previous release
(`scripts/release-notes.ts`), so there's nothing to tidy up after a release.

Write one with:

```sh
bun run changeset
# or, without questions:
bun run changeset --type fix --area panel --issue 123 --message "Backups no longer stop at 2 GB."
```

A note is a Markdown file with a short header:

```markdown
---
type: feature
area: panel
issue: 279
---

Off-site backups can be **encrypted on the box** before upload. Download the recovery kit
when you switch it on.
```

- **type**: `breaking`, `feature`, `fix`, `performance`, or `internal`. Internal notes stay
  out of the release notes; use them for changes worth recording that nobody running
  Flytower will see.
- **area**: `panel`, `agent`, `installer`, `router`, `providers`, `protocol`, `website` or
  `docs`. It goes in bold in front of the note.
- **issue**: optional, one or more issue numbers. The pull request is linked anyway.

A `breaking` note must also say what people have to do, in its own paragraph starting
`To update:` (`--upgrade "…"` on the command line). The release notes show it after the note:

```markdown
---
type: breaking
area: agent
---

The agent now reads its settings from `/etc/flytower/agent.toml`.

To update: run `flytower update` on each machine; it moves the old settings across.
```

A `breaking` note in the `protocol` area must also raise `PROTOCOL_VERSION` in
`packages/protocol/src/envelope.ts` in the same pull request. The check fails it otherwise.

Write for people running Flytower, in British English: what they can do now or what no
longer goes wrong, in one or two sentences, and what to do after updating if anything. The
panel shows release notes with a small Markdown reader, so stick to **bold**, `code` and
links. Word security fixes as plain fixes, without saying what could have been exploited.

One note per change: a pull request that adds a feature and fixes an unrelated bug adds two.
A later pull request may reword a note that hasn't been released yet; the notes are read as
they stand when the release is tagged.

The **Changeset** check fails a pull request with no note unless it only touches docs,
tests, workflows or the website, or carries the `no-changeset` label (for refactors and
other changes with nothing to tell).

Every merge to `main` with notes people would notice (anything but `internal`) is released
once E2E passes, waiting at sign for approval. Releases are named `YEAR.MONTH.N`, where N
counts that month's releases from 1 (`2026.12.1`, `2026.12.2`, then `2027.1.1`).
`bun scripts/changeset.ts next` prints the version a release made now would get, and
`bun scripts/changeset.ts pending` whether there's anything to release.
