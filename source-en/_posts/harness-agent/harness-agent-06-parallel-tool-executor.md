---
title: "Building a Harness Agent from Scratch: Designing a Multi-Tool Concurrent Executor"
date: "2026-06-09 09:05:00"
description: "How ToolExecutor schedules multiple tool calls, and why read-only tools can run concurrently while side-effecting tools such as write, edit, and bash must run sequentially."
keywords:
  - ToolExecutor
  - tool concurrency
  - AI Agent tool calls
  - Harness Agent
  - read-only tools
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
series_order: 6
tiny_claw_source: docs/tutorial/06-多工具并发执行器.md
permalink: /2026/06/09/harness-agent/harness-agent-06-parallel-tool-executor/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [05. Implementing a Safe Local Edit Tool](/en/2026/06/09/harness-agent/harness-agent-05-safe-local-edit-tool/) | Next: [07. A Skill-Aware Context Engine](/en/2026/06/09/harness-agent/harness-agent-07-skill-aware-context-engine/)

## What this chapter covers

> Where this fits: Part 2, “Tools and the safety boundary,” turns to tool scheduling, where concurrency is an execution policy dictated by tool semantics rather than a pure performance optimization.

This chapter adds multi-tool scheduling to `ToolExecutor`. When the model returns several tool calls in a single turn, the system runs the safe read-only ones concurrently and keeps side-effecting tools sequential.

By the end of this chapter, the system can:

- Run several consecutive `read` calls from the same turn as one concurrent group.
- Keep side-effecting tools such as `write`, `edit`, and `bash` sequential.
- Return tool observations in the model's original tool-call order, even after concurrent execution.
- Keep one failing tool from swallowing the results of other tools in the same group.
- Keep sending tool-call and tool-result events to channels such as the CLI and Feishu.

The central idea is that concurrency is part of a tool's semantics, not a simple performance switch.

## Overview

Modern models may return several tool calls in one response. The `ToolExecutor` in `tiny-claw` batches parallel-safe `read` calls and runs them concurrently, while side-effecting tools such as `write`, `edit`, and `bash` still run one at a time. This article shows how that policy balances efficiency against safety.

## The problem

When a model needs to understand a project, it may read several files at once. For example, a single turn might return:

```text
read pyproject.toml
read README.md
read src/tiny_claw/cli.py
```

Running every call sequentially is slow. Running every call concurrently lets file writes, edits, and shell commands interfere with each other.

The tool executor has to answer two questions:

- Which tools can run concurrently?
- After concurrent execution, how do observations stay aligned with the model's tool calls?

`ToolExecutor` takes a conservative stance: only `read` is treated as parallel-safe, and every other tool runs sequentially by default.

## Design goals

- **Efficiency**: consecutive `read` calls can run concurrently.
- **Safety**: side-effecting tools never run concurrently, which avoids write conflicts and command races.
- **Stable ordering**: observations come back in the same order as the model's tool calls.
- **Error isolation**: one failing tool does not affect the observations of other tools in its group.
- **Observability**: every tool call and result is emitted through channels and logs.
- **Extensibility**: per-tool concurrency declarations can be added later.

## Approach

`ToolExecutor.run_tool_calls()` scans the tool calls returned by the model and collects consecutive parallel-safe calls into a group. When it reaches a tool that is not parallel-safe, it first runs the pending parallel group, then runs the current tool on its own.

```mermaid
flowchart TD
  A["tool calls"] --> B{"Is it read?"}
  B -->|Yes| C["Add to parallel group"]
  B -->|No| D["Run pending parallel group first"]
  D --> E["Run side-effecting tool sequentially"]
  C --> F{"Next non-read call or end of list?"}
  F -->|Yes| G["Run read group concurrently with ThreadPoolExecutor"]
  G --> H["Return observations in original order"]
  E --> H
```

## Implementation

The core file is `src/tiny_claw/_internal/engine/tool_executor.py`.

The parallel-safe allowlist currently contains only `read`:

```python
PARALLEL_SAFE_TOOL_NAMES = {"read"}
```

The entry point:

```python
def run_tool_calls(
    self,
    tool_calls: tuple[ToolCall, ...],
    *,
    channel: Channel | None = None,
) -> tuple[Message, ...]:
```

Parallel groups run on a `ThreadPoolExecutor` with a capped number of workers:

```python
max_workers = min(self.max_parallel_tools, len(tool_calls))
with ThreadPoolExecutor(max_workers=max_workers) as executor:
    observations = tuple(executor.map(self._execute_one, tool_calls))
```

`executor.map()` yields results in input order, so even if the calls finish in a different order, the observations returned to the model keep a stable order.

For a single tool call, the executor notifies the channel:

```python
notify_channel(partial(channel.on_tool_call, tool_call))
observation = self._execute_one(tool_call)
notify_channel(partial(channel.on_tool_result, call=tool_call, result=observation))
```

This lets the CLI, Feishu, or any future external channel display progress.

## Usage

This module is an internal execution layer, so users never call `ToolExecutor` directly. `MainLoop` uses it automatically whenever it handles tool calls from the model.

Enable the read tool:

```bash
TINY_CLAW_ENABLED_TOOLS=read uv run tiny-claw run "Analyze the project structure"
```

With more tools enabled, the scheduling policy stays conservative:

```bash
TINY_CLAW_ENABLED_TOOLS=read,write,edit,bash \
uv run tiny-claw run "Implement and verify the feature"
```

Here, consecutive `read` calls can run concurrently, but `write`, `edit`, and `bash` still run sequentially.

## Testing

Tool executor tests:

```bash
uv run pytest tests/test_tool_executor.py
```

Key test cases:

- Consecutive `read` calls run concurrently.
- Concurrent `read` calls keep their observation order.
- A non-parallel tool closes the current parallel group.
- When one tool in a parallel group fails, the others still return normal observations.
- Initialization is rejected when `max_parallel_tools` is less than 1.

Related engine tests:

```bash
uv run pytest tests/test_engine.py
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

Concurrency here is a commitment about tool semantics, not just a performance switch. `read` is treated as parallel-safe because it only reads files. `write`, `edit`, and `bash` might look safe to parallelize in some cases, but they stay sequential by default: they may modify the same file, depend on the current working directory, or start long-running commands.

Observations must come back in the same order as the model's tool calls. Otherwise the results are misaligned on the next turn, and the model may take the first result as the answer to the second call. That is why the executor still collects return values in the original order after running calls concurrently.

When you add a new tool later, do not put it on the parallel allowlist just because its implementation is thread-safe. Judge concurrency safety by what the tool does: does it have side effects, does it depend on execution order, and does it change the state that later tools will see?

## Key takeaways

- Read-only tool calls from the same turn can safely run concurrently, which speeds up project scanning.
- Side-effecting tools stay sequential, putting correctness first.
- `ToolExecutor` pulls tool scheduling out of `MainLoop`, which makes it easier to test and extend.
- Stable observation order is the key constraint on multi-tool concurrency.

To continue in order, [07: A Skill-Aware Context Engine](/en/2026/06/09/harness-agent/harness-agent-07-skill-aware-context-engine/) moves on to context engineering. To stay with tool concurrency, jump to [28: Tool Concurrency Boundaries](/en/2026/06/09/harness-agent/harness-agent-28-tool-concurrency-boundaries/).

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/06-多工具并发执行器.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
