---
name: nlm-report-ingest
description: Ingest completed NotebookLM reports into the wiki.
triggers:
  - event: "nlm.job_complete"
---

# nlm-report-ingest

This skill fetches the final content from completed NotebookLM jobs and merges it into the relevant wiki pages using the `wiki-merge` protocol.
