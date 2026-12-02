---
title: "Building a Harness Agent from Scratch: Subagent Session and Memory Isolation"
date: "2026-06-09 09:24:00"
description: "How subagent child sessions and memory are isolated: the child session records the exploration, while the parent session receives only a concise report."
keywords:
  - Subagent memory isolation
  - SessionRef
  - Child Session
  - Agent Memory
  - Harness Agent
categories:
  - AI
  - Building Harness Agent from Scratch
tags:
  - Agent
  - Python
  - tiny-claw
  - Harness Agent
author: Barry
series: Building Harness Agent from Scratch
series_order: 25
tiny_claw_source: docs/tutorial/25-subagent-session-memory-isolation.md
permalink: /2026/06/09/harness-agent/harness-agent-25-subagent-session-memory-isolation/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [24. Explore Tool Adapter](/en/2026/06/09/harness-agent/harness-agent-24-explore-tool-adapter/) | Next: [26. Subagent Observability Design](/en/2026/06/09/harness-agent/harness-agent-26-subagent-observability/)

## What this chapter covers

> Where this fits: Part 5, “Subagents and observability,” where we tighten the parent-child state boundary so child memory records the exploration and the parent loop receives only the report.

Here we isolate subagent sessions and memory: the child session records the exploration, and the parent session receives only the final report.

By the end, you will understand why the parent loop must not absorb the child task's full message chain.

## Overview

This article shows how the Explorer subagent isolates child-task state with its own `SessionRef` and its own memory store. You will learn how a child session is derived, where the boundary between parent and child memory lies, and why the parent loop receives a concise report instead of the child's full message chain.

## The problem

The point of a subagent is not "one more model call." The point is to move a complex exploration out of the parent's way. If the files the child reads, its tool observations, and its intermediate reasoning are all written back to the parent session, the parent agent carries exactly the same context pressure as before.

So the child agent needs its own session thread. The parent session records only the parent task's prompt and final response; the child session records the exploration task and its report. What the parent loop receives is a single tool observation, not the child agent's full run history.

## Design goals

- **Isolated parent and child memory**: child-task memory is never written to the parent session.
- **Traceable**: every child task has a stable, printable child session key.
- **Minimal context flowing back**: the parent loop receives only a concise report.
- **Reuse existing storage**: keep using `SessionMemoryStore` and JSONL files on disk.
- **Easy to test**: tests can assert separately that parent and child memory never get crossed.
- **Room for concurrency**: each child session naturally gets its own state directory.

## Approach

`SubagentRunner` receives the parent `SessionRef` and derives a new `SessionRef` through `_child_session(parent)`. The child session shares the parent's workdir, has `subagent` as its source, and its key contains the parent session key plus a random child id.

```mermaid
flowchart TD
  Parent["parent SessionRef"] --> Derive["_child_session(parent)"]
  Derive --> Child["child SessionRef<br/>source=subagent"]
  Child --> ChildMemory["state_dir/sessions/<child-key>/memory.jsonl"]
  Parent --> ParentMemory["state_dir/sessions/<parent-key>/memory.jsonl"]
  ChildMemory --> Report["Explorer Subagent Report"]
  Report --> ParentLoop["parent-loop tool observation"]
  ParentLoop --> ParentMemory
```

## Implementation

Key files:

- `src/tiny_claw/_internal/subagent/runner.py`
- `src/tiny_claw/_internal/session/manager.py`
- `src/tiny_claw/_internal/memory/file_store.py`
- `tests/test_subagent.py`

Deriving the child session:

```python
def _child_session(parent: SessionRef) -> SessionRef:
    child_id = uuid.uuid4().hex[:12]
    key = f"parent-{parent.key}-explore-{child_id}"
```

Key fields of the child session:

- `source="subagent"`
- `external_id="<parent-key>:explore:<child-id>"`
- `workdir=parent.workdir`
- `display_name="explore:<parent-display-name>:<child-id>"`

At runtime, the runner reads and writes child memory:

```python
child_memory = self.memory.for_session(child_session)
recent_memory = child_memory.read_recent(limit=3)
```

When the child task finishes, only its prompt and final report are recorded:

```python
memory.append("last_prompt", prompt)
memory.append("last_response", response)
```

The parent loop never sees the child's full chain of tool calls. Tests assert that the parent observation contains no child tool-call ids.

## Usage

This module is an internal state boundary; users never create child sessions directly. Once `explore` is enabled, the system derives a fresh child session for every tool call:

```bash
TINY_CLAW_ENABLED_TOOLS=read,explore \
uv run tiny-claw run --session architecture "Explore the tool execution path"
```

The child session shows up in the logs (the runtime log message is in Chinese; `Explorer 子智能体启动` means "Explorer subagent started"):

```text
[Subagent] Explorer 子智能体启动 parent_session=... child_session=parent-...-explore-...
```

The final report includes it as well:

```text
[Explorer Subagent Report]
child_session=parent-...-explore-...
stop_reason=final
```

## Testing

Parent-child memory isolation:

```bash
uv run pytest tests/test_subagent.py -k memory
```

The parent loop receives only a concise observation:

```bash
uv run pytest tests/test_subagent.py -k compact
```

All subagent tests:

```bash
uv run pytest tests/test_subagent.py
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

The child session reuses the parent's workdir instead of choosing a new one. Tool registration and path boundaries are all built around the application workdir, so the child agent should explore within the same project.

For now, child memory records only the latest prompt and response, not the full tool chain. The full tool chain still appears in the runtime logs, but it is never written to the parent session's memory. This trade-off prioritizes keeping the parent context clean, at the cost of a thinner persistent audit record for the child session.

Memory is still stored in JSONL files. The format is transparent, easy to test, and consistent with the existing session system. It is not a long-term knowledge base, and it is not a vector memory system.

If we later run multiple subagents concurrently, the child session key already provides the basis for isolation. We would still need concurrency limits, provider safety tests, and richer records of runtime state.

## Key takeaways

- The child agent isolates its exploration memory through its own `SessionRef`.
- The parent session never receives the child task's full message chain.
- The child session key ties logs, reports, and state directories together.
- JSONL files on disk remain a lightweight, transparent memory store.
- This boundary is the foundation for future subagent concurrency and auditing.

To continue with subagents, read [26: Subagent Observability Design](/en/2026/06/09/harness-agent/harness-agent-26-subagent-observability/), which makes nested runs readable and searchable in the logs.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/25-subagent-session-memory-isolation.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
