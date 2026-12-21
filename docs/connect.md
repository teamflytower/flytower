---
description: 'Link your panel to Flytower Connect, the optional online services: server addresses, uptime checks and off-site backups.'
section: Running servers
order: 19
since: '2026.12.2'
panelRoute:
  - '/system/integrations'
---

# Flytower Connect

Flytower Connect is an optional set of online services for your panel: an address for your servers, uptime checks from outside your network, and encrypted off-site backups. Everything in the panel works without it. Connect is never needed to run your servers, and it can't run commands on your machine.

## Linking your panel

1. In Flytower, open **System**, **Integrations** and press **Link** on the **Flytower Connect** card. You're asked for your passkey.
2. The card shows a code. Press **Open Connect**, sign in to your Connect account and approve the code.
3. The card changes to **Online** once the link is made.

The panel makes its own key for Connect and keeps it encrypted. It also makes a **recovery code** and sends Connect only a hash of it. If you rebuild the machine, the recovery code links the new panel back as the same box, so it keeps its addresses and backups. Press **Show recovery code** and keep it somewhere safe, away from the machine.

## What the panel sends

When you link, the panel sends its public key and the version of Flytower it runs. While it's linked, it keeps one connection open to Connect and sends only a fresh sign-in token every few minutes.

Connect uses the address the connection comes from for your server's address. It only ever sends back data, such as your addresses and what your plan includes, and the panel checks it like any other input.

## Off-site backups

If your plan includes backup storage, **System**, **Off-site storage** offers **Use Connect**. Then choose **Flytower Connect** for a server's off-site copies, like any other [off-site storage](backups.md#off-site-copies).

- Copies are always [encrypted](backups.md#encrypted-copies) on this machine before upload, so nobody at Flytower can open them. Keep your recovery kit: without it, nobody can restore them.
- Connect sees each copy's server name, file name, size and date, never what's inside.
- The row shows how much of your storage is used. When it's full, new copies fail with a message and nothing is deleted for you; your retention settings decide what to remove.
- Each copy is kept for at least 7 days, even if you delete it sooner, so a compromised machine can't wipe them.

## Unlinking

Press **Unlink** on the card. Your addresses stop working and uptime checks stop at once. You can also remove the panel from your Connect account. If the panel is online it then shows as not linked. If it was offline, it shows that Connect refused its key; press **Unlink** to finish.
