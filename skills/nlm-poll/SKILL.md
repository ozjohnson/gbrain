---
name: nlm-poll
description: Poll NotebookLM for research job completion.
triggers:
  - cron: "*/10 * * * *"
  - event: "nlm.job_complete"
---

# nlm-poll

This skill is responsible for polling the NotebookLM MCP for completion status of previously dispatched research jobs.
