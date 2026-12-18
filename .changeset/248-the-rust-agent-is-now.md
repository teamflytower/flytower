---
type: internal
area: protocol
issue: 248
---

The Rust agent is now checked field by field against the protocol schema, every agent command has a test for a refused reply, and the panel and the map renderer share one test of the map command line. The published schema now accepts extra keys in replies, as both agents always have.
