---
name: nlm-studio-create
version: 1.0.0
description: Create NotebookLM studio artifacts.
triggers:
  - "/studio"
tools:
  - studio_audio_create
  - studio_video_create
  - studio_slides_create
mutating: true
---

# NotebookLM Studio Create

Initiate the creation of rich media artifacts from a notebook.
