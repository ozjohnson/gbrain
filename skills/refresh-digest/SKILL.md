---
name: refresh-digest
version: 1.0.0
description: Compose end-of-day digest of refreshes.
triggers:
  - "daily digest"
tools:
  - read_build_log
mutating: false
---

# Refresh Digest

Compile a report of all wiki pages refreshed during the day's maintenance cycles.
