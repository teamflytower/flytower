---
type: fix
area: panel
issue: 432
---

The web map draws chunks saved by Minecraft 26.4 again. Before, chunks that players loaded turned into dark squares, because 26.4 renamed the tag that says a chunk is finished and stores biomes per block. Maps are redrawn once after updating. Chunk trimming also reads the new tag, so unfinished 26.4 chunks can be trimmed again.
