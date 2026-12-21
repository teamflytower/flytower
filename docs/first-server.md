---
description: 'Create your first Minecraft server in Flytower: choose vanilla, Fabric, Quilt, NeoForge, Paper or Purpur, the version, memory and port, then review the plan and start it.'
section: Getting started
order: 3
panelRoute:
  - '/'
  - '/servers/new'
  - '/servers/new/**'
  - '/servers/import'
  - '/servers/:name'
  - '/servers/:name/**'
  - '/servers/:name/settings#the-servers-tabs'
---

# Your first server

## Create it

::screenshot{name="new-server" anchor="new-server.loader" labels="new-server.name, new-server.loader, new-server.memory"}
The Details step of a new server.
::

1. **Servers**, :ui{anchor="servers.new"}, then choose how to start: a **starter** (below), or **Blank** to pick everything yourself.
2. Give it a :ui[name]{anchor="new-server.name"}, which is what players see. Its **folder name** is shown under it; **Change** it if you like, but it can't change later.
3. Pick a :ui[loader]{anchor="new-server.loader"} (Blank only; a starter brings its own):
   - **Vanilla**: Mojang's server, unchanged. Datapacks only.
   - **Fabric**: for mods (performance mods like Lithium, or gameplay mods). Datapacks work too.
   - **Quilt**: for Quilt mods and most Fabric ones. Datapacks work too.
   - **NeoForge**: for NeoForge mods, including the big modpacks. Datapacks work too.
   - **Paper**: for plugins (from Modrinth or Hangar), with Paper's own performance improvements. Datapacks work too.
   - **Purpur**: Paper with more settings to change gameplay. Paper's plugins work on it.

   Quilt and NeoForge are set up by their own official installers, which Flytower runs for you in a locked-down sandbox.

4. Pick the **Minecraft version**. The newest release is chosen for you; with a starter, the newest one all its mods or plugins support.
5. Choose :ui[memory]{anchor="new-server.memory"}. The slider stops at what the machine has free (see _Memory budget_ below).
6. **More options** has the :ui[port]{anchor="new-server.port"} (the next free one, from 25565, is filled in), the loader's own version, and **Show snapshots** for test versions of Minecraft.
7. **Review** lists what will be downloaded: the server, its Java, and any mods, plugins or datapacks with what they need. Tick the Minecraft EULA, then :ui{anchor="new-server.create"}. **Edit as YAML** opens the same server as a [spec](spec.md) to change anything the form doesn't cover.

Flytower installs the right Java, downloads the server, installs its content, and starts it. When it's up, you get the address to share and links to the whitelist, content and backups.

Players connect to :value{of="server.address"} (:ui{anchor="server.copy-address" do}). That's your VPS's address, with `:port` if it isn't 25565. To give each server a name of its own instead, see [Addresses and DNS](addresses.md).

## Starters

A starter fills in the loader, memory, settings and content for a common kind of server. Everything can still be changed on the way, and Review shows exactly what will be installed.

| Starter       | Loader  | What's in it                                                         | Memory |
| ------------- | ------- | -------------------------------------------------------------------- | ------ |
| Survival      | Vanilla | Normal difficulty, whitelist on                                      | 3 GB   |
| Fast survival | Fabric  | Fabric API, Lithium, FerriteCore, C2ME, Chunky; whitelist on         | 4 GB   |
| Creative flat | Vanilla | Creative, flat world, peaceful, no structures                        | 2 GB   |
| Community     | Paper   | LuckPerms, EssentialsX, CoreProtect, Chunky                          | 4 GB   |
| Small machine | Fabric  | Lithium, FerriteCore, Chunky; view distance 6, simulation distance 4 | 2 GB   |

Starter mods and plugins come from Modrinth, at their newest versions for the Minecraft version you pick. With the whitelist on, add players on the server's **Players** tab before they can join.

### Your own starters

To start new servers like one you already have, open its **Settings**, **Maintenance**, and choose **Save as starter**. It keeps the loader, Minecraft version, memory, settings and content, but not the world, name, port or address. Your starters are listed first, under **Yours**; each card's menu can rename it, download it as YAML or delete it. **Add from file** takes a starter downloaded from another Flytower.

## Modpacks

**Modpack** on the Start page searches Modrinth for Fabric, Quilt and NeoForge packs a server can run, or takes a `.mrpack` file you upload. The pack sets the Minecraft version and the loader with its version. Forge packs aren't supported.

- Every mod and datapack is matched to Modrinth by its checksum and pinned to that exact version. Mods Modrinth doesn't know, and client-only ones such as Sodium, are left out; **Left out** lists them.
- Mods the pack marks optional are switched on; turn off any you don't want.
- The pack's config files (its `overrides` and `server-overrides` folders) are copied in before the first start. Code in them (`.jar` files and the like) never is, and nor is `server.properties`.
- A datapack the pack pins for another Minecraft version is still installed, with a warning: Minecraft loads it anyway.

### Following a pack

A server made from a Modrinth pack remembers it (`pack:` in its spec). When the pack's author releases a newer version on the same channel, the Content tab shows **Update to** with the new version, and it counts in the server's updates.

Updating swaps the pack's own mods for the new version's and moves Minecraft and Fabric with it. Mods you added yourself stay, and so does an optional mod you switched off. The pack's config files aren't copied again, so your edits to them are kept. You see the full plan before anything changes, and a backup is taken first.

Remove `pack:` from the spec to stop following it.

## Other ways to start

- **Import**: upload a world (a zip of the world folder) or a whole server folder, from your own computer or another host. Vanilla, Fabric, Quilt, NeoForge, Paper, Spigot and Purpur servers are recognised. Spigot comes in as Paper, which reads the same worlds and plugins. Forge servers aren't supported. `server.properties`, the whitelist, ops and bans come across.
- **From YAML**: paste a [server spec](spec.md), for example one downloaded from another Flytower. Content it lists is installed before the server first starts.
- **Clone** (a server's **Settings**, **Maintenance**): a copy with the same settings and content, with or without its world.
- **A deleted server**: deleting a server archives its folder first, and you can import it back from **Import**.

## The server's tabs

| Tab      | What it's for                                                                                                                                                                                                                                                                 |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Console  | Live output, and commands (without the `/`). :ui{anchor="server.start" do}, :ui{anchor="server.stop"} and :ui{anchor="server.restart"} are in the header. **View logs** opens today's log and older ones to search or download, and **Crashes** lists recent crashes.         |
| Players  | **People**: who's online; kick, ban, operators, and the whitelist. **Stats**: leaderboards and a card for every player (see [Stats](stats.md)).                                                                                                                               |
| Content  | Mods, plugins and datapacks. See [Content](content.md).                                                                                                                                                                                                                       |
| World    | **Backups** (taking, restoring, schedule, off-site copies), the **Web map**, **Past worlds** and world exports, and **Tools**: pre-generating chunks, copying another server's world in, and resetting.                                                                       |
| Files    | The server folder: edit, upload, rename, delete.                                                                                                                                                                                                                              |
| Settings | **General**: `server.properties`, memory, version and loader, address. **Community**: public page, player stats, Discord chat. **Schedules**. **Maintenance**: crashes, disk use, cloning, deleting. **Edit as YAML** at the bottom: the whole server as one [spec](spec.md). |

World and Settings list their sections on one page. Click a section's bar to open or close it; the panel remembers which ones you left open. Closed sections show a short summary on their bar, such as whether the public page is on.

## How busy a server is

On the servers list, each running server's card shows its **Tick** time, **Memory** and **CPU**, with a line of tick time over the last hour. Each figure is marked ● fine, ▲ busy or ■ struggling, and hovering over it says why:

- **Tick**: Minecraft aims for 20 ticks a second, so each tick has 50 ms. Over 40 ms is busy; over 50 ms is struggling, and the game slows down for everyone.
- **Memory**: busy over 90% of the server's memory limit. Give it more under **Settings**, **General** if it stays there.
- **CPU**: the server's share of the whole machine. Busy when it has been over 85% for five minutes in a row.

Click the figures for the full charts: CPU, memory, players and time per tick over the last hour, day or week.

## Typing commands in the console

The console suggests as you type: command names first, then what comes next, such as online players and `@a`/`@p` for a player, item and block ids for `give` and `setblock`, effects, sounds, game modes and coordinates. A line under the suggestions shows the command's shape, like `give <targets> <item> [<count>]`.

- **Tab** fills in the highlighted suggestion; press it again to go through the others, and **Shift+Tab** to go back. Type a space to move on to the next part.
- **Up** and **Down** move through the suggestions while they're open, and through your earlier commands when they're not. **Escape** closes them, and **→** at the end of the line takes the greyed-out suggestion.
- On a phone, suggestions are a row of buttons above the box.

Flytower gets the vanilla commands from the game itself: the first time a console opens for a Minecraft version, it downloads that version's server from Mojang and runs its built-in command report (in the background, at low priority, with the Java the server already uses), then keeps the result. Until that's done, and if it can't be done, you still get the commands from the server's `help`. Mods' and plugins' commands come from `help` too, so they complete by name and show their usage; their arguments don't. They're read again each time the server starts.

Only people who can send commands get suggestions.

### Talking to players

`say`, `me` and `msg` (or `tell` and `w`) from the console show under your name rather than the game's "Rcon": `say hello` shows `[Server] Your name: hello` to everyone, with the tag in your [brand colour](branding.md), and `msg Steve hi` reaches only Steve as "[Server] Your name whispers to you: hi". The message is plain text, so formatting codes are taken out and `@p` in it isn't swapped for a name. A scheduled command task shows as `[Server]` alone. If the server posts game chat to Discord, `say` and `me` go there too, under `[Server] Your name`; whispers don't.

## How it looks in the server list

**Settings**, **General**, **Game settings** has the server's entry in Minecraft's multiplayer list.

- **Server icon**: **Upload** a PNG, JPEG or WebP picture (up to 10 MB), drag and zoom to crop it square, and save. Flytower scales it to the 64×64 `server-icon.png` Minecraft reads, keeping only the image itself (nothing else from the file, such as its metadata). **Remove** goes back to the default. Clones keep the icon. It isn't part of the [spec](spec.md), since a spec can't carry a picture.
- **Message of the day**: two lines, with colours and formatting from the toolbar, or `§` codes with **Show codes**. See [`properties`](spec.md#properties).

A preview shows the whole entry as it'll look, and warns when a line is too long. Minecraft reads both when the server starts, so they show after the next restart.

## Plans

Anything that changes what a server runs (content, its version or loader, settings in YAML) shows a **plan** first: what will be added, updated or removed, how much will be downloaded, and whether a restart is needed. Nothing happens until you press **Apply**. Anything that touches mods or the world takes a backup first.

## Memory budget

Each server gets the memory you give it, plus about 0.5 GB that Java uses around it. Flytower keeps 1 GB for the system and itself, and won't let the total go over what the machine has. The **Servers** and **System** pages show who has what. If you need more room, lower another server's memory or move to a bigger VPS.

## Dangerous actions

Restoring a backup, resetting or copying a world, deleting a backup, an export, a past world or a server, opening SSH, adding or removing passkeys, off-site storage changes and updates all ask for your passkey again, unless you confirmed one in the last five minutes.
