# Testing 2026.12.1

2026.12.1 is the first release numbered by date, and carries everything that was planned for 1.6.0 (there was no 1.6.0; its three betas became this release). Its wave is **Everyday tools**: switching content off, your own notifications and date format, Java updates, scheduled trimming, API keys and an MCP server, encrypted off-site backups, certificates through DNS, and experiments for testers. 1.5.0 never had a stable release, so 2026.12.1 is also the first stable release with everything in [Testing 1.5.0](testing-1.5.0.md): the Rust agent on its own, systemd over D-Bus, live streams, the hostname router and chunk trimming. Try it on a **test box** first.

## Installing it

On a spare VPS:

```sh
curl -fsSL https://flytower.dev/install.sh | sudo bash -s -- --version 2026.12.1 --domain panel.example.com
```

On a box that already runs Flytower (1.4.3 or a 1.6.0 beta), update from **System, Updates**.

## 1. Updating from 1.4.3

People on Stable go straight from 1.4.3 to 2026.12.1, so this matters most.

- [ ] Update a 1.4.3 box **from the panel**, not the installer. The panel comes back and servers that were running still are.
- [ ] Start, stop and restart a server afterwards: each takes effect, and `journalctl -u flytower-agent -n 50` shows no D-Bus errors.
- [ ] On a box without D-Bus (`sudo apt remove dbus` on a test box), a panel update rolls back, and 2026.12.1 says the system helper can't reach systemd. After `sudo apt install dbus`, the update goes through.
- [ ] Then go through sections 2 to 5 of [Testing 1.5.0](testing-1.5.0.md).

## 2. Content and the panel

- [ ] Content tab: switch a mod off and on, then a datapack while the server runs (it reloads rather than restarts). Select a few rows and switch them together. Disabled rows are dimmed and can be filtered.
- [ ] Upgrade Minecraft with a mod switched off: it's resolved for the new version, or shows a warning if it has no build.
- [ ] Your account, **Date and time**: try 12-hour, day first and another time zone. Activity, backups, schedules and the console all follow.
- [ ] System, Updates, **Check now** on a server with Modrinth mods: the badges match the Content tab, and each update is announced once.
- [ ] Schedules: add a **Trim unused chunks** task and press **Run now**. It takes a safety backup first, and is skipped when the disk is too full.

## 3. Your notifications

- [ ] Your account, **Notifications**: add an ntfy topic (`https://ntfy.sh/<long topic>`), send a test, then save.
- [ ] As someone with a role on one server only, just that server is offered, and only its events arrive.
- [ ] `https://localhost/x` is refused as an address.

## 4. Java updates

- [ ] When System, Updates shows a newer Java, press **Update**. Running servers keep running, and Java says it switches at the next restart.
- [ ] Restart a server: Activity says which Java it started on, and the old build is removed once nothing uses it.

## 5. API keys and MCP

See [API keys](../api-keys.md).

- [ ] Make a key on Your account, then `curl -H "Authorization: Bearer fty_…" https://<panel>/api/servers`.
- [ ] A key scoped to one server can't see the others, and a key can't do more than its owner.
- [ ] Revoke it: the next request is refused. Activity shows what the key did, under its name.
- [ ] Connect an assistant: `claude mcp add --transport http flytower https://<panel>/mcp --header "Authorization: Bearer fty_…"`, then ask about your servers. Destructive tools only appear on a key that allows them.

## 6. Encrypted off-site backups

- [ ] System, Off-site storage: switch **Encrypt** on and download the recovery kit when asked.
- [ ] Back up a server to that storage: the bucket holds `….tar.zst.age`, and its cloud icon becomes a lock.
- [ ] Delete the backup's local file, then restore it: it downloads and decrypts.
- [ ] Older plain copies in the same bucket still restore.
- [ ] On a fresh panel pointed at the same storage, import the recovery kit and restore an encrypted copy.

## 7. Certificates through DNS

On a spare box, with a name you don't mind getting a real certificate for:

```sh
curl -fsSL https://flytower.dev/install.sh | sudo bash -s -- --domain panel.example.com \
  --tls dns --dns-provider cloudflare --wildcard example.com
```

- [ ] The panel gets a trusted certificate without ports 80 and 443 open.
- [ ] System, Addresses shows the **Certificates** card with DNS in use.
- [ ] A per-server status hostname under the wildcard works without on-demand TLS.

## 8. Experiments and Nightly

Follow [Testing experiments](testing-experiments.md). In short:

- [ ] Switch Experiments on (System, Updates), label an open pull request `experiment`, and try its build. The banner names it.
- [ ] Change something, then go **Back to Stable**: the change is gone and the panel is on the newest release.
- [ ] Run the **Nightly** workflow once from Actions, then try the nightly from the panel.

## 9. Reporting a problem

New in 1.6.0-beta.3. Sign in as an Owner or Admin unless a step says otherwise.

- [ ] Open **Report a problem** from Help in the sidebar, and again from search. Type a title: similar open issues show underneath.
- [ ] Look through the diagnostics: names, addresses, players and secrets show as stand-ins such as `<person-1>`. Switch a section off and edit the preview.
- [ ] Choose **Open on GitHub**: a pre-filled issue opens with the `from:panel` label. Close it without creating it, or create it and close it.
- [ ] Choose **Copy as text** and paste it somewhere.
- [ ] Leave a half-written report, reload, and the draft is still there. **Clear form** empties it.
- [ ] Make something fail (start a server with a broken mod, say): the error toast has **Report this**, and a crash banner asks about mods first. Every help page ends with a report link.
- [ ] Sign in as an Operator: only **Tell an admin** is offered, and the admin gets it in their own notifications.
- [ ] Switch reporting off on **System**: Report a problem disappears for Owners and Admins, and an Operator still has **Tell an admin**.
- [ ] **Send to Flytower** needs the reports service, which isn't live yet, so expect it to fail for now.

## 10. No more Beta, and Before you update

- [ ] On a box running a 1.6.0 beta, open **System, Updates** before updating: the version line shows the day it was released, there's no Stable/Beta choice, and 2026.12.1 is offered.
- [ ] With Experiments off, the card has no channel choice. Switch Experiments on: **Stable** and **Nightly** appear.
- [ ] On a fresh test VPS, run the installer with `--beta`: it says the Beta channel has ended and installs 2026.12.1.
- [ ] Download `CHANGES.json` from the 2026.12.1 release: it's listed in `SHA256SUMS`.
- [ ] Once a later release has a breaking note, update a 2026.12.1 box: **Before you update** lists the note and its steps, and **Update** asks you to confirm them.
