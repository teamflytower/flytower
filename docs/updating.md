---
description: 'Update Flytower from the panel or the command line. Each release is signature-checked, and your Minecraft servers keep running during the update.'
section: Looking after the machine
order: 22
panelRoute:
  - '/system/updates'
---

# Updating Flytower

## From the panel

**System**, **Updates** shows the version you're on and offers any newer release, with its notes. **Update** asks for your passkey, then:

1. downloads the release and checks its signature against Flytower's release key;
2. copies the panel's database aside, into `/var/lib/flytower-agent/db-backups`, which only root can read. If the copy can't be made (a full disk, say), the update stops there and your database is left exactly as it was;
3. switches to the new version and restarts the panel and agent. Your Minecraft servers keep running throughout;
4. checks the new panel starts and answers. If it doesn't, Flytower puts the previous version and the database back by itself, and the card says what went wrong.

The panel is away for a minute or so. **Go back to** the previous version is offered afterwards in the same way. Both show up in **Activity**.

One update runs at a time: while one is downloading or switching, another update, a **Go back to** or a clean-up of old releases is refused until it's done. The system helper only installs releases newer than the one running. To go back, use **Go back to**, which offers the releases still on the machine.

## Version numbers

From 2026.12.1, releases are named by year, month and a count of that month's releases: `2027.1.3` is the third release of January 2027. **System**, **Updates** shows the date beside it ("Flytower 2027.1.3, released 12 January 2027"), so the last number is never mistaken for a day.

Releases before that were numbered `1.4.3` and so on. Every comparison treats `2026.12.1` as newer than any of them, so a 1.x box is offered it like any other update. There was no 1.6.0: the 1.6.0 betas became 2026.12.1.

A higher number doesn't mean anything has broken. When a release needs you to do something first, its notes lead with **Before you update**, and the panel shows those notes for every release you're skipping before it updates.

## The Beta channel has ended

Every release now goes straight to everyone, so there are no more betas and no channel to choose. A box that was on Beta is offered each release like any other. To try what's coming before it's released, use [Nightly](#experiments-and-nightly).

## Experiments and Nightly

For people who want to help test: **System**, **Updates**, **Experiments** lets you try features that aren't in a release yet. It's off until you switch it on, which asks for your passkey.

Switched on, it lists the open pull requests labelled `experiment` that have a test build, with what each does, who opened it, when it was built and how far behind main it was. **Try this** installs that pull request's build. One runs at a time. The update channel gains **Nightly**: a build made each night of `dev` (where pull requests land before a release) with every `experiment` pull request merged in, to try them together. On Nightly, each newer nightly is offered like an update.

**Your data while you try one.** A test build can change the database in ways a release never will (its changes may ship differently, or not at all). So before the first one, Flytower copies the panel's database (people, roles, settings, schedules and the rest) into `/var/lib/flytower-agent/experiment`, which only root can read. Then:

- **Back to Stable** installs the newest release and puts the copy back. **Anything changed while trying it is lost**, and the panel says so before you switch.
- Trying a different pull request, or moving between a pull request and Nightly, puts the copy back first too, so each starts from the release's data.
- A newer nightly while on Nightly keeps your data, like an ordinary update, as long as every database change the last one made is still in it unchanged. When one was dropped (say a pull request was left out tonight), it starts from the copy instead.

Worlds and server files aren't copied: take a backup of anything you care about first.

While a test build runs, every page shows a banner naming it, with a link to the pull request. If it's been merged or closed, the banner says so. People who can update Flytower get **Back to …** in the banner. Updates, **Go back to** and changing the channel wait until you've gone back, and Experiments can't be switched off until then.

Test builds are signed with Flytower's test-build key, not the release key. Only trying a test build trusts it; updates never do. A build installed by hand with `install.sh --pr` shows the banner too, but has no copy of a release's database to go back to, and neither does any build tried from it: reinstall a release with the installer to leave it.

Trying a build and switching Experiments on or off show up in **Activity**. Going back puts the old database back, Activity included, so the entry for it doesn't last.

## Native builds (ended)

From 1.2 to 1.4 there was a **Native** channel, with test builds of Flytower's Rust system helper numbered after the release they went with (`1.4.3-native.1` went with 1.4.3). Since 1.5.0 every release has the Rust helper, so there are no more native builds, and the channel and the installer's `--native` are gone.

A box that was on the Native channel is offered each new release, like every other box.

From 1.5.0, the system helper and the updater are Rust only. The Bun versions, which 1.4 kept as a fallback, are gone. If an update's helper won't start, the update fails its health check and rolls back to the version you had, as any failed update does. 1.4 let you choose Bun with `/etc/flytower/agent`; 1.5.0 ignores that file, and you can delete it.

## Releases are signed

Each release's `SHA256SUMS` is signed with Flytower's Ed25519 release key. The installer and the updater both check the signature before installing anything, using the public key built into them. A download that doesn't match is refused.

## Re-running the installer

Running the installer again keeps your data, settings and app secret. On a box that already has Flytower it also keeps the installed version, so a test box stays as it is. Use it if the panel won't start at all, or for a new setup token:

```sh
curl -fsSL https://github.com/teamflytower/flytower/releases/latest/download/install.sh \
  | sudo bash -s -- --domain panel.example.com
```

To change version with it, add `--version <version>`, such as `--version 2026.12.1`, or `--version latest` for the newest release. `--beta` now does the same as leaving it out. Installs from before 0.5.0, which had no updater, upgrade this way with `--version latest`. If the version you pick is older than the one installed, the installer saves a copy of the panel's database in `/var/lib/flytower-agent/db-backups/` before switching, since older code may not understand newer data.

Every release is tested upgrading from each earlier one, including the database, before it's published.

## Minecraft and Java

Flytower updates itself, not your servers. Minecraft versions change only when you choose (Settings, **Version**), and mods and plugins only when you update them. See [Content](content.md#updates). Java is installed per server as each Minecraft version needs it.

## Update badges

Flytower looks for updates in the background, so you don't have to remember to press **Check now**. It never installs anything by itself; it only tells you.

| What                     | Where it shows                                                                  | Compared with                                                                               |
| ------------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Flytower                 | A count on **System** in the sidebar and on **Updates**; a banner on **System** | The newest release                                                                          |
| Mods, plugins, datapacks | A count on the server's card and on its **Content** tab                         | Newer builds for the server's Minecraft version, the same as the Content tab                |
| Minecraft                | A note on the **Content** tab                                                   | The newest release the loader supports, and whether everything installed has a build for it |
| Java                     | **System**, **Updates**, under **Java**                                         | Adoptium's newest Temurin build for the same Java version                                   |

**When.** Every six hours, at a minute and hour picked when the panel starts, so installs don't all ask Modrinth and GitHub at once. Opening the panel checks again if the last check is over an hour old, and **Check now** on **System**, **Updates** checks everything straight away. Badges update by themselves in open tabs as results arrive.

**A newer Minecraft is only mentioned.** Upgrading a world can't be undone without a backup, so Flytower never notifies about it or offers it as an update. The Content tab says when one is out, and either that everything installed is ready for it, or which items don't have a build yet (and, if there is one, the newest version that everything is ready for). Change version from Settings, **Version** when you're ready.

**When a check fails**, for example because Modrinth or GitHub is down, the last good result and its badge stay, and a quiet line says the check failed. Nothing is sent to notification channels, and the next good check clears the message.

**Notifications.** The same check feeds the **A new version of Flytower is out** and **Updates for installed mods, plugins or datapacks** notifications: one message per new version, not one per check. See [Notifications](notifications.md).

**Java** shows each Java version Flytower has installed, which servers use it, and whether Adoptium has a newer build. See [Updating Java](#updating-java).

## Updating Java

When Adoptium has a newer Temurin build of a Java version, **System**, **Updates** shows an **Update** button beside it. Like updating Flytower, it asks for your passkey, since it installs software as root.

Updating never stops a server:

1. Flytower downloads the new build, checks it against the SHA-256 Adoptium publishes, and unpacks it into its own folder beside the old one (`/opt/flytower/runtimes/temurin-21.0.6+7.0.LTS`, for example).
2. Every server on that Java version is pointed at the new build. Running servers keep the build they started with; **Java** lists them as switching at the next restart.
3. Each server switches the next time it starts, however that happens: from the panel, a schedule, Discord or an automatic restart after a crash. Its **Activity** records the switch, like "survival started on Java 21.0.6+7 (was 21.0.5+11)".
4. Once no server runs an old build or is set to use it, Flytower removes it.

Builds installed before 2026.12.1 live in folders like `temurin-21` and are updated and removed the same way.

## Publishing a release

For maintainers: every merge to `main` is a release. The **Release** workflow works out the next number from the existing tags (`2027.1.3` after `2027.1.2`, `2027.2.1` in a new month, by the UTC date the run starts) and waits at **sign** for approval. Releases are always full releases, never pre-releases.

## Offering an experiment

For maintainers: label a pull request `experiment` to offer its test build (from the **PR build** workflow, tagged `pr-<number>`, version `<next release>-pr.<number>.<run>`, such as `2027.1.4-pr.440.3`) to panels with Experiments on, and to put it in the nightly. Only pull requests from branches in the repository have builds.

The **Nightly** workflow runs at 03:00 UTC, and on demand from Actions. It merges each `experiment` pull request into `dev` in number order, leaving out any that change a migration `dev` already has, add one in Drizzle 0.x's old layout, or that don't merge cleanly, and comments on each one left out, once per head commit. It skips the night when nothing is labelled or nothing has changed since the last nightly. Nightlies are tagged `nightly-<YYYY-MM-DD>`, versioned after the next release, `<next release>-nightly.<YYYYMMDD>.<run>` (such as `2027.1.4-nightly.20270112.7`), so a nightly sorts above the newest release, and the newest three are kept. Each carries a signed `MIGRATIONS` list, which the agent compares to decide whether the next nightly can keep the data.
