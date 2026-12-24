# Testing 2026.12.4

Lag alerts, the profiler, sleeping servers and opt-in telemetry. Lag alerts and sleep passed their automated tests but hadn't been run against a real Minecraft server when this was written, and the profiler hadn't been run under the real system helper. Try them on a **test box** first.

Update from **System, Updates**, then restart each server once so it loads the new flytower-probe.

## 1. Lag alerts

You need a server on Minecraft 26.1 or later (not Paper or Purpur) with **Time every tick** on, and a notification channel that takes Problems.

- [ ] In the server's **Settings**, **Tick timing**, set the lag threshold to 20 ms and the freeze threshold to 100 ms. Wait two minutes after the server starts, since start-up is ignored.
- [ ] Make it work hard (fly fast through new chunks, or `/tick sprint`). An alert arrives with a likely cause, and an all-clear follows once it's quiet.
- [ ] Both are in **Activity**. Put the thresholds back to 50 ms and 1 s.
- [ ] The server's charts show the slowest 1 in 20 ticks, Java's heap and garbage collection.
- [ ] Switch lag alerts off: nothing more arrives.

## 2. Profiler

- [ ] Before restarting a server, **Record** says to restart it.
- [ ] After a restart, open the profiler from **Settings** and record 30 seconds. It shows ticks while it records, then opens as a flame graph.
- [ ] **By mod** names your mods. **Slow ticks only** and **Find a method** work.
- [ ] Start a long recording and press **Stop now**: it keeps what it has.
- [ ] Download the `.jfr` file, then delete the recording.
- [ ] Someone without **Profile the server** can't record.

## 3. Sleep when empty

You need a server with an address, and **One address for every server** on in **System, Addresses**.

- [ ] In **Settings**, **Maintenance**, turn on **Sleep when empty** at 5 minutes. Join, leave and wait: the server stops and its badge says **Sleeping**.
- [ ] The server list says **Sleeping, join to wake it**, and refreshing the list doesn't wake it.
- [ ] Join: you're told to try again in about 30 seconds, the server starts, and then you can join.
- [ ] Rejoin before the 5 minutes are up: it stays awake.
- [ ] Stop the server by hand: joining doesn't start it.
- [ ] **Activity** shows it sleeping and waking.

## 4. Telemetry

- [ ] As Owner, open **System, Telemetry**: both switches are off. An Admin doesn't see the page.
- [ ] **See what's sent** shows the summary. Switch usage statistics on: **Last sends** shows it going out.
- [ ] Switch both off and choose **Delete what was sent**.
