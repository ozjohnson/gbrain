---
name: reflector
version: 1.0.0
description: Pass over decision logs to propose improvements.
triggers:
  - "reflect"
  - "system pass"
tools:
  - read_decisions
mutating: false
---

# Reflector

Periodically (weekly) review `logs/decisions.jsonl` to identify patterns, recurring failures, or opportunities for new skills.
