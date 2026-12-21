# Release summaries

Write `<version>.md` here (for example `1.1.0.md`) before releasing a stable version, and
for a beta when it needs an introduction. The release workflow puts it near the top of the
release notes: after **Before you update** (the breaking changes, when there are any) and
above the rest of the list built from the changesets in `.changeset/` (see
[its README](../../.changeset/README.md)). Don't repeat the breaking notes in it.

Keep every summary the same shape, so releases read alike:

- One to three short paragraphs for the people running Flytower: what's new and what to
  do after updating. No headings or bullet lists, since the generated list below already
  has its own **Features**, **Fixes** and other sections.
- A last line pointing to the testing notes, for example
  `Testing notes are in section 2 of [testing-1.2.0.md](…/blob/v1.2.0/docs/testing/testing-1.2.0.md).`

The panel shows release notes with a small Markdown reader, so stick to paragraphs,
**bold**, `code` and links.

The list comes from the changesets added since the previous release, grouped into
**Before you update**, **Features**, **Fixes** and **Performance**. Each release also ships
them as `CHANGES.json`, signed with the archives, which the panel reads to show breaking
notes before an update. Work merged before the
first changeset (December 2026) is still listed from its Conventional Commit messages, so
keep merging pull requests with a merge commit and `feat:`, `fix:` (and so on) messages.

To rewrite the notes of a release that's already out, run the **Release notes** workflow
from the Actions tab with its tag.

To release an older commit, such as a stable version while `main` already holds the next
one's work, run the **Release** workflow from `main` and give it a `ref` (a tag, branch or
commit, for example `v1.1.0-beta.6`). The summary still comes from `main`. A stable release's
generated list covers everything since the last stable release, betas included.
