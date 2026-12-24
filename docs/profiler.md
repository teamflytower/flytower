---
description: "Flytower's built-in profiler: record a Minecraft server for a while, then see where its tick time goes as a flame graph and by mod, without spark or uploading anything."
section: Running servers
order: 15.5
since: '2026.12.4'
---

# Profiler

When a server lags, the profiler shows you why: which mod, plugin or part of the game is using the time. Press **Record**, wait, and open the recording as a flame graph. It's built into Flytower, so you don't need to install spark or anything else, and recordings stay on your machine.

It needs **Time every tick** on (under **Settings**), which loads flytower-probe into the server. That works on vanilla, Fabric, Quilt and NeoForge servers on Minecraft 26.1 and later. The server must be running. After Flytower updates, restart the server before your first recording, so it loads the new probe.

## Recording

Open it from **Settings**, **Open the profiler**, or from a server's charts on the servers page. Pick how long to record for, from 30 seconds to 10 minutes, and press **Record**. Record while the lag is happening: a recording of a quiet server shows a quiet server. **Stop now** ends it early and keeps what it has.

While it records, the recording shows what it has seen so far, every two seconds: the ticks, the longest tick, and which mods and parts of the game the server thread is busy with. The full picture comes when it's saved.

The probe records with Java Flight Recorder, which is part of Java: it samples what every thread is running 100 times a second, and notes collections, memory use, waits on locks and the time of every tick. It costs a few percent of CPU while it runs and nothing otherwise. Afterwards it works out the summary on the server, at low priority, which takes a few seconds.

## Reading a recording

- **Flame graph**: each bar is a method, as wide as the share of time it was running or waiting on something it called, with what it called beneath it. Wide bars near the bottom are where time goes. Click a bar to zoom in, and **Show all** to zoom out. **Slow ticks only** shows just the server thread during ticks over 50 ms, which is usually what lag is. **Find a method** picks out bars by name.
- **By mod**: the time each mod, plugin or library used itself, and how often it was anywhere on the stack. Code a mod adds to the game's own methods (mixins) counts as the mod's. Click one to pick it out in the flame graph.
- **Methods**: the methods that used the most time themselves (**Self**), and with what they called (**Total**).
- **Ticks**: the longest and mean tick each second, against the 50 ms a tick should take.
- **Memory**: garbage collection pauses, the objects made most often, and locks threads waited on.

The recording itself can be downloaded as a `.jfr` file, to open in JDK Mission Control or another tool.

## Where recordings are kept

In the server's folder, under `.flytower-profiles`. Flytower keeps the ten newest of each server, and backups leave them out. Delete one with the bin button.

Profiling needs its own permission, **Profile the server**, which Owners and Admins have. Each recording is in **Activity**.

## Right now

A server's **performance** window (from its charts on the servers page) shows what the probe says right now: ticks per second, tick time, Java's heap, garbage collection, each world's tick time and the latest slow ticks. It updates every ten seconds, without recording anything.
