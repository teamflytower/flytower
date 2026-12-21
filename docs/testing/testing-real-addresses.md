# Testing real player addresses behind the router

For #76's last part, and #424: vanilla, Fabric, Quilt and NeoForge servers read PROXY headers through flytower-probe, Paper servers get `proxies.proxy-protocol`, and the router sends a header only to servers that read them now. It also enforces each server's `banned-ips.json`.

You need a test VPS with the pull request's build and the Rust agent, and **One address for every server** turned on under System, Addresses (see the [addresses guide](../addresses.md)). Make three servers with hostnames: one Fabric, one Paper and one vanilla, all on Minecraft 26.3, with **Time every tick** left on.

## Fabric (and vanilla, Quilt, NeoForge)

1. Start the Fabric server. Within ten seconds of it starting, its **Real addresses** column on the Addresses page says **Yes**. Join: the log shows your own public address.
2. If it had `mods/flytower-proxy.jar` from an earlier Flytower, the file is gone. `.flytower-routed` is in its folder.
3. Switch **Time every tick** off under its Settings. The column says **Yes** until a restart, then **No**, and joining still works (the router stops sending a header). Switch it back on and restart.
4. In the console, `/ban-ip <your address>`. Within a second, joining shows the router's "You can't join this server", and the server list still works. `/pardon-ip` lets you back in.
5. On the VPS, `nc 127.0.0.1 <server port>` then Ctrl-C, and check the server log has no errors: connections from the machine without a header still work (the panel's own checks rely on this).

## Paper

1. Start the Paper server once so it writes `config/paper-global.yml`. Within a moment `proxies.proxy-protocol` is `true`.
2. Until you restart it, **Real addresses** says **After a restart** and joining still works (the router doesn't send a header yet). After a restart it says **Yes** and Paper logs your real address.

## Vanilla

The same as Fabric: **Yes** once it has started, and the log shows your public address.

## Turning off

**Turn off**, then check Paper's setting is back to `false` and `.flytower-routed` has gone from the Fabric and vanilla folders. After restarts, all three are reachable on their own ports, and the Fabric and vanilla logs show your public address with no router in the way.
