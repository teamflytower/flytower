---
type: internal
area: docs
issue: 370
---

The nightly build now leaves out a pull request that changes one of main's migrations or adds one in Drizzle 0.x's old layout, instead of checking migration numbers that Drizzle v1's folders no longer have.
