---
section: Looking after the machine
order: 24
since: '1.6.0'
panelRoute:
  - '/access/service-accounts'
---

# API keys and service accounts

API keys let scripts, bots and tools use Flytower's API without a passkey: a backup script, a CI job that restarts a test server, a Discord bot, or an AI assistant. Every key belongs to someone, never has more access than they do, and everything it does is recorded in Activity.

## Making a key

On **Your account**, **API keys** lists your keys. **New key** asks for:

- **Name**: what uses it, so you know which to revoke later.
- **Expires**: after 30 days, 90 days, a year, or never.
- **Can do**: everything you can do, or only the permissions you pick.
- **On**: all servers (including ones made later), or only the ones you pick.
- **Allow destructive actions**: off unless the key needs it. See below.

Making a key asks for your passkey. The key is shown once, straight away: copy it then, because Flytower only keeps a fingerprint of it and can't show it again. Keys start with `fty_`, so secret scanners (such as GitHub's) can spot one pasted somewhere it shouldn't be.

## Using a key

Send it in the `Authorization` header:

```sh
curl -H "Authorization: Bearer fty_…" https://panel.example.com/api/servers
```

```sh
# Restart a server
curl -X POST -H "Authorization: Bearer fty_…" https://panel.example.com/api/servers/survival/restart

# Run a console command
curl -X POST -H "Authorization: Bearer fty_…" -H "Content-Type: application/json" \
  -d '{"command":"say Back in five minutes"}' \
  https://panel.example.com/api/servers/survival/command
```

The API is the one the panel itself uses, so anything you can do in the panel you can script, within the key's access.

## What a key can do

A key can do what its owner can do **right now**, narrowed to what the key was given. Take a role away from the owner and their keys lose it at once; remove the owner and their keys stop working.

Some things no key can do, whatever its owner can: invite or manage people, change roles or who has access to a server, open SSH, make or revoke keys, or touch anyone's account and passkeys. A leaked key can't bring anyone in or make more keys.

### Destructive actions

Things the panel asks a person to confirm with their passkey (restoring or deleting a backup, deleting a server, Flytower updates and other system changes) are refused to a key unless it was made with **Allow destructive actions**. Actions that also ask you to type the server's name back still need it in the request.

### Limits

Each key can make 120 requests a minute. Past that, the API answers `429 Too Many Requests` with a `Retry-After` header saying how many seconds to wait.

## Service accounts

A key on **Your account** acts as you: if you leave, it stops. For automation that belongs to the community rather than one person, use a **service account**.

On **Access**, the **Service accounts** tab lists them. :ui{anchor="access.new-service-account"} makes one: give it a name (Activity shows it, as in "Backup bot (key nightly) took a backup") and a role. It has roles like a person, and you can only give it access you have yourself. It can't be an Owner, and it can never sign in to the panel.

Its key button opens its keys, made the same way as your own. Anyone who can manage people can see, make and revoke them, but only if they could change what the service account can do.

## AI assistants (MCP)

Flytower is also an [MCP](https://modelcontextprotocol.io) server, so an AI assistant such as Claude can check on your servers, read the log, run commands and take backups for you. It uses an API key like any script, so it can only do what the key can.

The address is your panel's address followed by `/api/mcp`, with the key in an `Authorization` header. In Claude Code:

```sh
claude mcp add --transport http flytower https://panel.example.com/api/mcp \
  --header "Authorization: Bearer fty_…"
```

Other clients that take a JSON file (VS Code, Cursor and others) look like this:

```json
{
  "mcpServers": {
    "flytower": {
      "type": "http",
      "url": "https://panel.example.com/api/mcp",
      "headers": { "Authorization": "Bearer fty_…" }
    }
  }
}
```

The assistant only sees the tools its key can use:

| Tool                                                                     | Needs                     |
| ------------------------------------------------------------------------ | ------------------------- |
| List servers, server details, players, metrics, backups, recent activity | See the server            |
| Start, stop and restart                                                  | Start and stop            |
| Read the console log                                                     | Read the console and logs |
| Run a console command                                                    | Send console commands     |
| Whitelist, operators, bans and kicks                                     | Manage players            |
| Take a backup, and follow its progress                                   | Take backups              |

**Restore a backup**, **delete a backup**, **reset the world** and **delete a server** only appear for a key made with **Allow destructive actions**, and each needs the server's name typed back, as the panel asks you to. Assistants are told these tools are destructive, so most ask you before using one. A service account with its own key is a good fit for an assistant: Activity then shows exactly what it did.

## Revoking a key

**Revoke** beside a key stops it straight away; there's no passkey check, so it's quick in an emergency. People who can manage people can also revoke a service account's keys.

Each key shows when it was last used and from which address, so an old key nobody uses is easy to spot.
