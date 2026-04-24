---
name: orphan-minion-sweep
version: 1.0.0
description: Recovers stalled or orphaned minion jobs.
---
# Orphan Minion Sweep
Checks for research_start tasks that succeeded but never enqueued a poller,
and cleans up stalled DB jobs.
