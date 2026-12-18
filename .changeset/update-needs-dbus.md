---
type: fix
area: agent
issue: 372
---

An update no longer leaves servers out of reach on a machine without D-Bus. The panel's health check now says when the system helper can't reach systemd, so an update from the panel rolls back instead, and the panel and System page say to install D-Bus (`sudo apt install dbus`) rather than just "not reachable".
