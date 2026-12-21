---
description: 'Report a bug or suggest an idea from the panel: where a report can go, exactly what the diagnostics hold, and how they are scrubbed.'
section: Looking after the machine
order: 24
since: '2026.12.1'
---

# Reporting a problem

**Report a problem**, at the foot of the sidebar or in search (Ctrl+K), opens a form for a bug or an idea. Nothing leaves the panel until you press one of its buttons, and you choose where each report goes.

You can also start a report from:

- the **Report this** button on a toast after something unexpected goes wrong,
- the foot of every help page,
- a crash banner on a server's **Console** tab.

## Where a report can go

Owners and Admins (anyone with the **Send reports** permission) choose one of three:

- **Send to Flytower** sends that one report privately to Flytower's maintainers, with the diagnostics you kept and up to three screenshots (PNG or JPEG, 2 MB each). You can add an email address if you'd like a reply. You get a reference like FB-1234, which also shows in **Activity**. What happens to it is in the [privacy policy](https://flytower.dev/legal/privacy#when-you-send-feedback-from-the-panel).
- **Open on GitHub** opens a new public issue on GitHub, filled in from the form, for you to check and submit yourself. Screenshots aren't included; drag them into the issue if you want them. If the diagnostics are too long for the link, they're copied to your clipboard to paste in.
- **Copy as text** copies the whole report, to send however you like.

While you type a title, the form shows open GitHub issues that look similar. If one is the same thing, adding to it helps more than a new issue. The search runs on your panel's server, not in your browser, and sends GitHub only a few words from the title.

What you write is kept in your browser until you send it, so you can close the form and come back to it. The eraser button at the bottom left clears the form and forgets the draft. Screenshots aren't kept.

Sending a report never switches on telemetry. The form isn't for security problems: report those privately, as [SECURITY.md](https://github.com/teamflytower/flytower/blob/main/SECURITY.md) explains.

## Telling an admin

Everyone else gets **Tell an admin**. It sends what you wrote, without diagnostics, to the people who can send reports, as a personal notification. They only hear about it if they've set up their own notifications on **Your account** with **Someone told admins about a problem or an idea** ticked; the form tells you if nobody will. Shared notification channels never carry it, so what you write doesn't land somewhere others read. See [Notifications](notifications.md).

## Diagnostics

When an Owner or Admin opens the form, the panel gathers diagnostics, scrubs them, and shows each section with a switch. You can read and edit every word before anything is sent. They're gathered fresh each time and never stored.

| Section             | What it holds                                                                                          | On to start with                     |
| ------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| About Flytower      | Flytower, agent and Bun versions, update channel, OS, kernel, CPU type and count, memory               | Yes                                  |
| This page           | The panel page, your browser and its version, screen size, light or dark                               | Yes                                  |
| Recent panel errors | The last 20 errors in your browser and the last 20 on the panel's server since it started              | For bugs, when there are some        |
| This server         | Server type, Minecraft version, loader version, Java and memory                                        | When you report from a server's page |
| Content list        | Each mod, plugin and datapack as its type, project name and version (never a download link)            | No                                   |
| Panel and agent log | The last 100 lines of the `flytower-panel` and `flytower-agent` services' logs, and no other service's | No                                   |

### What scrubbing replaces

Before the diagnostics reach your browser, the panel replaces:

- your panel's domain and server hostnames with `<panel-domain>`,
- IPv4 and IPv6 addresses with `<ip>`,
- email addresses with `<email>`,
- secrets with `<secret>`: API keys, bearer and bot tokens, Discord webhook addresses, S3 key ids, passwords in links, and anything after `key=`, `token=`, `secret=` or `password=`,
- player names and UUIDs with `<player-1>`, `<player-2>` and so on, the same number for the same player throughout one report,
- the names of people with panel accounts, the same way,
- server names with `server-1`, `server-2` and so on,
- your home folder's name in paths. Other paths keep their shape, so `/srv/flytower/servers/server-1/logs` still says where to look.

Scrubbing catches what it knows to look for. Read what you're sending, and switch off or edit anything you'd rather keep.

## A problem with a mod or plugin

If a server crashed, **Report this** on its crash banner first asks whether a mod or plugin looks at fault. Crash reports often name it. If so, its makers are the ones who can fix it: pick it, open its page, and report it there. Report it to Flytower if it looks like Flytower's doing, or you can't tell.

## Switching reporting off

:ui{anchor="system.reports"} on the **System** page has a switch, **Offer reporting**. Switched off, Owners and Admins no longer see Report a problem, and nobody can send to Flytower or open GitHub issues from the panel. Everyone else can still tell an admin.

## For forks and rebranded panels

A panel with its own name in **Branding** says **Report a problem with Flytower**, so people know whose software they're reporting on.

If you build your own fork, two build settings choose where reports go:

| Setting                 | What it does                                                                    | Default                                |
| ----------------------- | ------------------------------------------------------------------------------- | -------------------------------------- |
| `FLYTOWER_REPORT_REPO`  | The GitHub repository for **Open on GitHub** and similar issues                 | `teamflytower/flytower`                |
| `FLYTOWER_FEEDBACK_URL` | Where **Send to Flytower** posts. Set it to an empty value to hide that button. | `https://api.flytower.dev/v1/feedback` |

Set them in the environment when running `bun run build`.
