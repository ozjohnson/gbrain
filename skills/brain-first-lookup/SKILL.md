---
name: brain-first-lookup
version: 1.0.0
description: |
  Query the brain's knowledge with 3-layer search. Returns cached answers or 
  dispatches background research if stale/missing.
triggers:
  - "/ask"
  - "what do we know about"
  - "search the brain for"
tools:
  - search
  - query
  - get_page
  - nlm-research-dispatch
mutating: false
---

# Brain-First Lookup

Answer the user's question using the cache-first protocol.

## Protocol
1. Search the wiki for the topic.
2. If fresh result found, return it.
3. If stale result (past refresh cadence), return cached info and call `nlm-research-dispatch`.
4. If miss (no info), tell the user and call `nlm-research-dispatch`.
