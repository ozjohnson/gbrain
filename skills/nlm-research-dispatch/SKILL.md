---
name: nlm-research-dispatch
version: 1.0.0
description: |
  Dispatches research tasks to NotebookLM. Resolves topics to existing notebooks,
  reserves rate budget, and enqueues a polling minion.
triggers:
  - "research topic {topic}"
  - "deep research on {topic}"
  - "update wiki for {topic}"
tools:
  - notebook_list
  - notebook_create
  - research_start
mutating: true
---

# nlm-research-dispatch

## Contract

1. Resolve the `topic` to a `notebook_id`.
   - If a notebook with the exact or fuzzy name exists, use it.
   - Otherwise, create a new notebook named after the topic.
2. Check NLM health (auth valid).
3. Reserve 1 unit from the appropriate budget pool (user-interactive or scheduled-refresh).
4. Start research via `research_start`.
5. Create a `nlm-poll` minion in GBrain to track completion.

## Phases

### Phase 1: Preparation
- Check `nlmHealth()`.
- Resolve `notebook_id`.
- Check `nlm-budget`.

### Phase 2: Dispatch
- Call `research_start`.
- On success, get `job_id` and `eta`.

### Phase 3: Minion Enqueue
- Create GBrain minion `nlm-poll` with NotebookLM `job_id`.
- Set initial `delay_until` to 5 minutes from now.

## Output Format
Returns the created minion ID and estimated completion time.
