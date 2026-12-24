---
description: 'Let a Minecraft server stop when nobody is on it and start again when a player joins, so one small machine can hold several servers.'
section: Running servers
order: 12.5
since: '2026.12.4'
---

# Sleep when empty

A server with sleep on stops once nobody has been on it for a while, and starts again when a player tries to join. A machine can then hold more servers than it could run at once, as long as they're rarely all busy.

This is an experiment for now: try its test build from [Experiments](updating.md#experiments-and-nightly).

## What it needs

Sleep works through Flytower's hostname router, which answers for the server while it's stopped:

- the server has an [address](addresses.md#setting-one), and
- [One address for every server](addresses.md#one-address-for-every-server) is on in **System › Addresses**.

Without them nobody could wake the server, so the switch stays off.

## Turning it on

In the server's **Settings › Maintenance**, turn on **Sleep when empty** and pick how long it waits with nobody on: 5 minutes to 2 hours. In a [spec](spec.md):

```yaml
sleep:
  after: 15m
```

Anything from `5m` to `24h` works there. `sleep: null` turns it off.

## What players see

- While it's awake, nothing changes.
- When the last player leaves, Flytower starts counting. A player joining stops the count; once it runs out, the server stops and its badge reads **Sleeping**.
- In the server list it shows **Sleeping, join to wake it**.
- Joining starts it and shows **Waking the server up. Try again in about 30 seconds.** A modded server can take longer.

You can change both texts in **System › Addresses**, under the router's messages.

The public status page shows **Sleeping, join to wake**, and Discord's `/status` shows **Sleeping**.

## How it knows

Nothing is checked over and over. Flytower reads join and leave lines from the server's log as they're written, the hostname router tells it the moment someone tries to join a sleeping server, and systemd tells it when the server is up again.

## Good to know

- Starting a sleeping server by hand, or from Discord, wakes it like a join does.
- Stopping a server by hand doesn't make it sleep: joining won't start it.
- Turning sleep off, or One address for every server off, leaves a sleeping server stopped.
- Backups of a sleeping server don't need to stop it first. Scheduled tasks that run a command, such as a restart, skip a server that isn't running.
- Sleep happens in **Activity**, credited to Flytower.
