---
title: Data Processing Terms
description: How Flytower handles personal data inside your Flytower Connect backups, as your processor under UK GDPR Article 28.
lastUpdated: '2026-12-21'
---

These terms apply when you use Flytower Connect to store backups of your servers. They form part of
the [Flytower Connect terms](/legal/connect) and you accept them with those terms. They meet the
requirements of Article 28 of the UK General Data Protection Regulation (UK GDPR).

## Who does what

- **You** run your Minecraft servers and decide what they collect about your players and staff, such
  as usernames, IP addresses in logs and chat. For that data you are the **controller**.
- **We** (Flytower, run by Matt Adcock in England) store the backups your panel sends us. A backup
  can contain that data, so for it we are your **processor**.

Everything else we hold about you, such as your account and billing details, is covered by the
[Privacy Policy](/legal/privacy), where we are the controller.

## What we process

|                             |                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------- |
| Subject matter              | Storing and deleting encrypted backups of servers you run                                   |
| Duration                    | While you use Flytower Connect, plus the deletion periods below                             |
| Nature and purpose          | Storage, so that you can restore your servers                                               |
| Types of personal data      | Whatever your servers hold, typically player usernames and ids, IP addresses, chat and logs |
| Categories of data subjects | Your players, staff and anyone else your servers record                                     |

Backups are **encrypted on your server** before upload, with a key that we never receive. In normal
operation we cannot read them, and we never try.

## Our commitments

We will:

1. **Act only on your instructions.** Your instructions are these terms and what you do in the panel
   and the account app: uploading, keeping and deleting copies. If the law ever required us to do
   something else with your data, we would tell you first unless the law forbids it.
2. **Keep it confidential.** Only Matt has access to the systems that store backups, and is bound by
   confidentiality.
3. **Keep it secure** (Article 32), with the measures listed below.
4. **Use sub-processors only as listed below**, under written terms that protect the data as these do.
   We will tell you at least 30 days before adding or replacing one, by email and on this page. If you
   object, you can stop using Flytower Connect backups and delete your copies.
5. **Help you with your players' rights.** Because backups are encrypted, we cannot find a person's
   data inside them; you can, on your own server. We will delete any copy you ask us to.
6. **Help you with security, breaches and impact assessments**, as far as our part allows.
7. **Tell you about a breach without undue delay**, and within 48 hours of becoming aware of it, with
   what we know.
8. **Delete the data at the end.** When a box is unlinked or your plan ends, we keep its copies for 30
   days so that you can restore or move them, then delete them. Deleting your account deletes them
   sooner. Copies are locked against deletion for 7 days after upload, so a copy may outlive a
   deletion request by up to 7 days. We keep no other copy.
9. **Show that we comply.** We will answer reasonable questions and give you the information you need
   to check these commitments, once a year or after a breach.

## Security measures

- Backups encrypted on your server with age (X25519 and ML-KEM-768) before upload.
- Each upload uses short-lived storage keys that can write only that one file and cannot delete.
- Storage locked against deletion for 7 days after each upload.
- Accounts sign in with passkeys or single-use emailed links; there are no passwords.
- Administrative access limited to Matt, with two-factor authentication.
- Data stored in the European Union.

## Sub-processors

| Sub-processor    | What for                                     | Where          |
| ---------------- | -------------------------------------------- | -------------- |
| Cloudflare, Inc. | Storing backups (R2) and running the service | European Union |

## International transfers

Backups are stored in the European Union. The UK recognises the EU as adequate, so no further
safeguard is needed. Cloudflare's own support staff may access systems from elsewhere under its UK
International Data Transfer Addendum.

## Your responsibilities

You must have a lawful basis for the data your servers collect, tell your players about it, and only
send us backups that you are allowed to store.

## Changes

We will tell you at least 30 days before any change to these terms that affects you.

## Contact

[privacy@flytower.dev](mailto:privacy@flytower.dev)
