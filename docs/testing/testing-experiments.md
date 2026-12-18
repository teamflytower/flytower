# Testing Experiments and Nightly

Experiments (#116) lets a panel try a pull request's test build, and Nightly (#117) a build of every `experiment` pull request together. Both copy the panel's database first and put it back on the way out. Use a spare VPS.

## Setting up

1. Install this pull request's build: `install.sh --pr <this PR>` (see its test build release).
2. Label one or two other open pull requests `experiment`, and make sure each has a test build (a `pr-<number>` release).

## Checks

- [ ] **System**, **Updates**: an **Experiments** card, switched off. Switching it on asks for your passkey, and **Activity** records it.
- [ ] The labelled pull requests are listed with title, author, build date and how far behind main they are. Unlabelled ones aren't.
- [ ] **Update channel** now offers **Nightly**.
- [ ] Make a change you'll recognise: rename a role, or add a schedule.
- [ ] **Try this** on a pull request. The confirm says the database is copied and that changes are lost on the way back. After your passkey, the panel restarts on that build.
- [ ] A banner on every page names the pull request and links to it. **System**, **Updates** offers no updates, **Go back to** is gone, and the channel can't be changed.
- [ ] As root, `/var/lib/flytower-agent/experiment/` holds `flytower.db` and `snapshot.json`, readable by root only.
- [ ] Make another change (add a person, say), then **Back to Beta** (or Stable) from the banner. The panel restarts on the newest release; the first change is there and the second isn't. The banner has gone, and `/var/lib/flytower-agent/experiment/` is removed shortly after.
- [ ] Try one pull request, then **Try this** on another. The confirm says the database is put back first. The second starts from the release's data.
- [ ] Choose **Nightly** (if a nightly exists: run the **Nightly** workflow from Actions after merging). The banner names the nightly and what it has. Going back works as above.
- [ ] Merge or close a pull request you're trying. Within ten minutes the banner says so.
- [ ] Switching Experiments off is refused while a test build runs, and works after going back.
- [ ] **Activity** shows each try and each going back.

## Nightly workflow (after merging)

- [ ] Run **Nightly** from Actions. With two labelled pull requests that merge cleanly, the release lists both.
- [ ] Label a pull request that conflicts with another, or adds a migration with the same number as one on main. It's left out, the release says why, and the pull request gets one comment. Running again with nothing changed skips the night; with **force**, it builds but doesn't comment again.
- [ ] After four nightlies, only the newest three are kept.

If anything goes wrong, send `journalctl -u flytower-agent -u 'flytower-update-*' -n 200`.
