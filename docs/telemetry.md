---
description: 'Opt-in telemetry: what each switch sends, every field with an example, the random id, deleting what was sent, and how to block it.'
section: Looking after the machine
order: 25
since: '2026.12.4'
---

# Telemetry

Flytower sends nothing about your panel unless its Owner switches telemetry on. There are two separate switches, both off on every panel, under ::ui{anchor="system.telemetry"} on **System, Telemetry**. Only the Owner role (the **Manage telemetry** permission) sees them. First-time setup asks once, with the box unticked.

Telemetry is separate from [reporting a problem](/docs/reporting): you can send a bug report without ever switching telemetry on, and switching it on never sends a report.

| Switch               | What it sends                                                                                                                                      | When                                              |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| **Usage statistics** | Versions, the machine's OS and size, each server's type and versions, which features are in use (yes or no), and counts of crashes and failed jobs | Once a day, and once after an update              |
| **Error reports**    | Errors in the panel and the system helper, scrubbed: their type, message, stack trace with short paths, the route and the version                  | As they happen, at most 20 different errors a day |

**Never sent:** names of servers, people or players; domains and IP addresses; mod, plugin and datapack lists; anything typed into the panel; request bodies and logs.

## See exactly what is sent

**See what's sent** shows the usage summary as it would go now, and any error reports waiting to go. **Last sends** lists the last 10 sends exactly as they went, with Flytower's answer. Open one to read it.

The schema every send is checked against is public, in [`packages/protocol/src/telemetry.ts`](https://github.com/teamflytower/flytower/blob/main/packages/protocol/src/telemetry.ts). A field can't be added without a pull request to it and a change to this page. Flytower's end refuses anything else.

## Usage statistics

Sent to `https://api.flytower.dev/v1/telemetry` once a day (at a minute picked at random, so panels don't all send together), straight away when you switch it on, and once after Flytower updates.

| Field        | What it is                                                                                                                                                                                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `schema`     | The schema's version, `1`                                                                                                                                                                                                                                                                        |
| `kind`       | `usage`                                                                                                                                                                                                                                                                                          |
| `id`         | This panel's [telemetry id](#the-telemetry-id)                                                                                                                                                                                                                                                   |
| `reason`     | `daily`, or `update` for the first send after an update                                                                                                                                                                                                                                          |
| `version`    | Flytower's version                                                                                                                                                                                                                                                                               |
| `channel`    | `stable`, `nightly`, `pr` (a pull request build) or `dev`, from the version                                                                                                                                                                                                                      |
| `agent`      | The system helper's version, or `null` if it couldn't be reached                                                                                                                                                                                                                                 |
| `os`         | The OS's short name and version from `/etc/os-release`, like `debian 13`                                                                                                                                                                                                                         |
| `arch`       | CPU architecture, like `x64` or `arm64`                                                                                                                                                                                                                                                          |
| `cores`      | CPU cores                                                                                                                                                                                                                                                                                        |
| `memoryGb`   | Memory, to the nearest GB                                                                                                                                                                                                                                                                        |
| `servers`    | For each server: `type` (vanilla, fabric, quilt, neoforge, paper or purpur), `minecraft` version, `loader` version (`null` for vanilla or the newest), `java` major version. No names, ports, addresses or content                                                                               |
| `features`   | Which of these are in use: scheduled, off-site and encrypted backups; modpacks; flytower-probe; public pages; player stats; web maps; hostnames; the address router; the Discord app and chat; notifications; schedules; API keys; more than one person; branding; Flytower Connect; experiments |
| `crashes`    | Server crashes in the last day, across every server                                                                                                                                                                                                                                              |
| `failedJobs` | Jobs that failed in the last day                                                                                                                                                                                                                                                                 |

An example:

```json
{
  "schema": 1,
  "kind": "usage",
  "id": "3f0c9a7e5b2d4c1f8e6a0b9d7c5e3a1f",
  "reason": "daily",
  "version": "2026.12.4",
  "channel": "stable",
  "agent": "2026.12.4",
  "os": "debian 13",
  "arch": "x64",
  "cores": 4,
  "memoryGb": 8,
  "servers": [{ "type": "fabric", "minecraft": "26.3", "loader": "0.17.2", "java": 21 }],
  "features": ["backups.scheduled", "map", "stats"],
  "crashes": 0,
  "failedJobs": 1
}
```

Flytower stores usage statistics as anonymous counts (Cloudflare Workers Analytics Engine). The id is not stored with them, so they can't be traced back to a panel. They're kept for 90 days.

## Error reports

When the panel answers a request with an unexpected error (a 500), or something fails in the background, or the system helper reports an internal error, the panel waits a minute so a burst goes together, then sends it. Each different error counts once against the 20 a day; repeats of one already sent go as a count, not again in full. Anything past 20 is dropped.

Each error is scrubbed with the same rules as [report diagnostics](/docs/reporting#what-scrubbing-replaces) before it leaves: the panel's own domain, IP and email addresses, secrets, player, server and people's names, and home folders are replaced. Paths in stack traces are cut to the part inside Flytower.

| Field     | What it is                                                                        |
| --------- | --------------------------------------------------------------------------------- |
| `source`  | `panel` or `agent`                                                                |
| `type`    | The error's class, like `TypeError`, or `internal` for the system helper          |
| `message` | The error's message, scrubbed                                                     |
| `stack`   | Up to 20 stack frames with short paths, scrubbed; empty for the system helper     |
| `route`   | The API route it happened on, without its query, or the system helper's operation |
| `version` | Flytower's version                                                                |
| `count`   | How many times it happened since the last send                                    |

An example:

```json
{
  "schema": 1,
  "kind": "errors",
  "id": "3f0c9a7e5b2d4c1f8e6a0b9d7c5e3a1f",
  "errors": [
    {
      "source": "panel",
      "type": "TypeError",
      "message": "Cannot read properties of undefined (reading 'port')",
      "stack": "at start (.output/server/chunks/routes/api/servers/_name_/start.post.mjs:41:18)",
      "route": "/api/servers/server-1/start",
      "version": "2026.12.4",
      "count": 3
    }
  ]
}
```

Flytower keeps error reports for 90 days after an error was last seen, grouped with the same error from other panels so the team can find and fix it.

## The telemetry id

The first time either switch goes on, the panel makes a random id. It's sent with each send and nothing else: it isn't linked to your accounts, to Flytower Connect, or to the id that limits bug reports. Flytower uses it to limit how often one panel can send, to count an error once per panel and to find your error reports when you ask to delete them.

## Deleting what was sent

**Delete what was sent** asks Flytower to delete every error report under this panel's id, then starts a new id. Switching both off offers it too. Usage statistics are sent with the id, but Flytower doesn't store it with them, so there's nothing of them to delete.

## Blocking it

Switched off, nothing is sent. If you'd like certainty anyway, block outgoing requests to `api.flytower.dev` at your firewall, or build Flytower with `FLYTOWER_TELEMETRY_URL` set but empty, which removes the switches. (Blocking `api.flytower.dev` also stops Send to Flytower and Flytower Connect.)

A fork of Flytower that builds with `FLYTOWER_FEEDBACK_URL` set but empty has no telemetry either.
