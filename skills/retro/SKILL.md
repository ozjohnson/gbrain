---
name: retro
version: 1.0.0
description: Generate user-facing weekly summaries.
triggers:
  - "/retro"
  - "generate summary"
tools:
  - read_decisions
  - read_build_log
mutating: false
---

# Retro

Summarize the past week's activity, budget usage, and major knowledge gains for the user.
