---
title: "Building a Harness Agent from Scratch: Tool Concurrency Boundaries"
date: "2026-06-09 09:27:00"
description: "Where the tool concurrency boundary lies: why consecutive read calls can run in parallel, while write, edit, bash, and explore run sequentially by default."
keywords:
  - Tool concurrency boundaries
  - ToolExecutor
  - read concurrency
  - Tool semantics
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
series_order: 28
tiny_claw_source: docs/tutorial/28-tool-concurrency-boundaries.md
permalink: /2026/06/09/harness-agent/harness-agent-28-tool-concurrency-boundaries/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [27. OpenAI Subagent Live Path Test](/en/2026/06/09/harness-agent/harness-agent-27-openai-subagent-live-test/) | Next: [29. Agent Tracing Decision Tree](/en/2026/06/09/harness-agent/harness-agent-29-agent-tracing-json-decision-tree/)

## What this chapter covers

> Where this fits: we return to Part 2, “Tools and the safety boundary,” to revisit concurrency, because `read` and `explore` both look read-only yet carry very different scheduling costs and risks.

This chapter pins down the tool concurrency boundary: why consecutive `read` calls can run in parallel, while `write`, `edit`, `bash`, and `explore` run sequentially by default.

By the end, you will see that concurrency is not a performance switch. It is a policy shaped jointly by tool semantics, safety boundaries, and provider cost.

## Overview

This article describes where `tiny-claw` currently draws the line on tool concurrency: consecutive `read` calls within one turn can run in parallel, but `write`, `edit`, `bash`, and `explore` run one at a time. You will learn why concurrency is not a simple performance toggle but an architectural choice shaped by tool semantics, safety boundaries, and provider cost.

## The problem

Modern models can return several tool calls in a single response. For code-reading tasks, reading multiple files in parallel noticeably cuts the wait. But when the calls write files, edit files, run shell commands, or start a subagent, running them in parallel can cause conflicting side effects, race conditions on shared state, or runaway token and API usage.

So the tool executor has to tell tools that may run in parallel apart from tools that must run in order. That line should follow from what a tool does, not from whether its implementation happens to be thread-safe.

## Design goals

- **Safety first**: run only low-risk tools in parallel.
- **Stable order**: even after parallel execution, observations come back in the same order as the model's tool calls.
- **Contained side effects**: writes, edits, shell commands, and subagent startup run sequentially by default.
- **Controlled cost**: never let several subagents start model loops at the same time without rate limiting.
- **Extensible**: leave room for a subagent-specific concurrency policy later.
- **Testable**: automated tests cover concurrency and barrier behavior.

## Approach

`ToolExecutor` currently uses an allowlist of parallel-safe tools:

```python
PARALLEL_SAFE_TOOL_NAMES = {"read"}
```

While scanning the tool calls, the executor groups consecutive `read` calls into a parallel group. When it hits a tool other than `read`, it first finishes the pending group, then runs the current tool on its own.

```mermaid
flowchart TD
  A["model returns tool calls"] --> B["scan call sequence"]
  B --> C{"is the tool read?"}
  C -->|yes| D["add to parallel group"]
  C -->|no| E["finish existing read group first"]
  E --> F["execute current tool sequentially"]
  D --> G{"non-read tool or end?"}
  G -->|yes| H["ThreadPoolExecutor runs reads concurrently"]
  H --> I["return observations in original order"]
  F --> I
```

For example, given:

```text
read, read, write, read
```

the execution order is:

```text
parallel(read, read) -> write -> read
```

## Implementation

Key files:

- `src/tiny_claw/_internal/engine/tool_executor.py`
- `tests/test_tool_executor.py`
- `src/tiny_claw/_internal/subagent/runner.py`
- `src/tiny_claw/_internal/tools/builtin/explore.py`

The batch entry point:

```python
def run_tool_batch(self, tool_calls: tuple[ToolCall, ...], ...) -> ToolRunBatch:
    ...
```

Running a parallel group:

```python
max_workers = min(self.max_parallel_tools, len(tool_calls))
with ThreadPoolExecutor(max_workers=max_workers) as executor:
    observations = tuple(executor.map(..., tool_calls))
```

`executor.map()` returns results in input order. Even if the calls finish in a different order, the model sees the observations in a stable order on the next turn.

`explore` is not in `PARALLEL_SAFE_TOOL_NAMES`. Explorer subagent v1 is read-only, but it starts a model loop of its own, which may in turn issue several `read` calls. Its cost and scheduling risk are nothing like a plain file read, so for now it runs sequentially.

Inside the subagent, multiple `read` calls can still run in parallel, because the child `ToolExecutor` follows the same concurrency rules and the child tool registry contains only `read`.

## Usage

Users do not configure tool concurrency. Whenever the model returns several consecutive `read` calls in one turn, the executor runs them in parallel automatically.

With `read` enabled:

```bash
TINY_CLAW_ENABLED_TOOLS=read \
uv run tiny-claw run "Read the README and pyproject configuration at the same time, then summarize the project structure."
```

With `explore` enabled:

```bash
TINY_CLAW_ENABLED_TOOLS=read,explore \
uv run tiny-claw run "Explore the concurrency boundaries of the tool executor."
```

Note that multiple `explore` calls currently run sequentially. Unlike multiple `read` calls, they never share a parallel group.

## Testing

Consecutive `read` calls run in parallel:

```bash
uv run pytest tests/test_tool_executor.py -k consecutive
```

Observation order stays stable under parallel execution:

```bash
uv run pytest tests/test_tool_executor.py -k preserves_original_order
```

Non-`read` tools act as barriers:

```bash
uv run pytest tests/test_tool_executor.py -k ordered_barriers
```

Log markers for `read` calls inside a subagent:

```bash
uv run pytest tests/test_tool_executor.py -k subagent
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

The current policy is deliberately conservative: only `read` runs in parallel. `write`, `edit`, and `bash` stay sequential by default even where parallel execution might be safe, because they can modify the filesystem, depend on the state of the current directory, or change what later tools observe.

Keeping `explore` sequential for now is a deliberate trade-off. The Explorer subagent consumes model requests and context budget, and it creates a child session and child memory. Letting any number of `explore` calls run in parallel could put concurrency pressure on the provider, interleave logs, make costs unpredictable, and make state hard to audit.

If you later want multiple subagents to run in parallel, do not just add `explore` to the ordinary allowlist. Introduce a more explicit category instead, for example:

```python
PARALLEL_SAFE_TOOL_NAMES = {"read"}
PARALLEL_SUBAGENT_TOOL_NAMES = {"explore"}  # to be designed
```

And pair it with:

- A dedicated maximum concurrency for subagents.
- Verification that the provider client is safe to use concurrently.
- Tests for child-session logs and result ordering.
- Guards on token and API cost.
- Cancellation and timeout policies.

## Key takeaways

- Tool concurrency currently applies only to consecutive `read` calls.
- Tools with side effects, and `explore`, run sequentially.
- Inside a subagent, multiple `read` calls can still run in parallel.
- A stable observation order is key to the model interpreting results correctly.
- Subagent concurrency needs its own rate limiting and provider safety design; you cannot simply reuse the ordinary tool allowlist.

To continue with observability, read [29: Agent Tracing Decision Tree](/en/2026/06/09/harness-agent/harness-agent-29-agent-tracing-json-decision-tree/), which turns runtime behavior into a structured record you can replay.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/28-tool-concurrency-boundaries.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
