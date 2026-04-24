---
name: reindex
version: 1.0.0
description: Rebuild the brain's search index from wiki source files.
triggers:
  - "reindex"
  - "rebuild index"
tools:
  - reindex_db
mutating: true
---

# Reindex

Rebuild the PGLite search index from the `brain/wiki/` directory. Use when search results seem stale or after bulk imports.
