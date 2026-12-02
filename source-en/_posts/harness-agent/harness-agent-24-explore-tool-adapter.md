---
title: "Building a Harness Agent from Scratch: Explore Tool Adapter"
date: "2026-06-09 09:23:00"
description: "How to wrap the Explorer subagent as a regular explore tool, so the parent MainLoop can use complex exploration without knowing anything about the child agent's internals."
keywords:
  - Explore tool
  - Subagent adapter
  - Tool adapter
  - MainLoop decoupling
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
series_order: 24
tiny_claw_source: docs/tutorial/24-explore-tool-adapter.md
permalink: /2026/06/09/harness-agent/harness-agent-24-explore-tool-adapter/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [23. Explorer Subagent Runtime](/en/2026/06/09/harness-agent/harness-agent-23-explorer-subagent-runtime/) | Next: [25. Subagent Session and Memory Isolation](/en/2026/06/09/harness-agent/harness-agent-25-subagent-session-memory-isolation/)

## What this chapter covers

> Where this fits: Part 5, “Subagents and observability,” where we wrap subagent capability in a regular tool so the parent `MainLoop` never has to know it exists.

Here we build the `explore` tool adapter. It wraps the Explorer subagent as an ordinary tool, so the parent `MainLoop` does not need to understand how the child agent works.

By the end, you will know how to plug a runtime capability into the tool system while keeping the main loop simple.

## Overview

This article shows how `tiny-claw` wraps the Explorer subagent as an ordinary tool named `explore`. You will see how to connect child-agent capability to the existing tool system without polluting `MainLoop`, and how to enable it explicitly through `TINY_CLAW_ENABLED_TOOLS`.

## The problem

A subagent is a runtime capability, but the parent agent should not know how the child agent builds its context, calls the provider, or runs its own tools. Put those details in `MainLoop` and the loop keeps growing, with tool execution, state management, and child-loop orchestration all tangled together.

A cleaner boundary is to expose the Explorer subagent to the model as a tool. The parent loop sees an ordinary tool call. The tool runs the child agent internally and returns an ordinary tool observation.

## Design goals

- **Invisible to the main loop**: `MainLoop` does not need to understand how the subagent works.
- **One tool protocol**: `explore` implements the same tool interface as `read`, `write`, `edit`, and `bash`.
- **Explicit opt-in**: `explore` is off by default and must be enabled in configuration.
- **Runtime context passes through**: at execution time the tool can access the session, workdir, and visible tools.
- **No new dependencies**: keep using the existing architecture and the standard library.
- **Testable**: the schema, argument validation, and parent-loop observation can each be tested on their own.

## Approach

`ExplorerSubagentTool` is the adapter between the tool system and the subagent runner. During application assembly, we create a `SubagentRunner` and inject it into `ExplorerSubagentTool`. If `TINY_CLAW_ENABLED_TOOLS` includes `explore`, the tool registry registers the tool.

```mermaid
flowchart TD
  Settings["Settings.enabled_tools"] --> App["build_application"]
  App --> Runner["SubagentRunner"]
  Runner --> Tool["ExplorerSubagentTool"]
  Tool --> Registry["ToolRegistry"]
  Registry --> MainLoop["MainLoop"]
  MainLoop --> Provider["Provider tools schema"]
  Provider --> ToolCall["tool_call: explore"]
  ToolCall --> Runner
```

## Implementation

Key files:

- `src/tiny_claw/_internal/tools/builtin/explore.py`
- `src/tiny_claw/_internal/app.py`
- `src/tiny_claw/_internal/settings.py`
- `src/tiny_claw/_internal/tools/base.py`
- `src/tiny_claw/_internal/tools/registry.py`

`ExplorerSubagentTool` defines the tool name and parameter schema:

```python
class ExplorerSubagentTool:
    @property
    def name(self) -> str:
        return "explore"
```

The tool takes just two parameters:

- `task`: required; describes the exploration task.
- `max_steps`: optional; defaults to 6, capped at 12.

At execution time, the tool requires a runtime session:

```python
if input.session is None:
    raise ToolError("explore tool requires a runtime session")
```

That is because the child session must be derived from the parent session.

The application assembly layer reuses the same provider, context builder, context compactor, and memory:

```python
subagent_runner = SubagentRunner(
    provider=resolved_provider,
    context_builder=context_builder,
    context_compactor=context_compactor,
    memory=memory,
)
```

The registry offers `explore` only when a runner exists:

```python
if subagent_runner is not None:
    available_tools["explore"] = ExplorerSubagentTool(runner=subagent_runner)
```

To give the tool access to the session and workdir, `ToolInput` now carries runtime context:

```python
class ToolInput:
    arguments: Mapping[str, Any]
    session: SessionRef | None = None
    workdir: Path | None = None
    visible_tool_names: tuple[str, ...] = ()
    metadata: Mapping[str, Any] = field(default_factory=dict)
```

## Usage

`explore` is off by default. Enable it explicitly:

```bash
TINY_CLAW_ENABLED_TOOLS=read,explore \
uv run tiny-claw run "Explore the entry points of the project tool system and summarize the key call chain."
```

If only `read` is enabled, the model cannot see `explore`:

```bash
TINY_CLAW_ENABLED_TOOLS=read uv run tiny-claw health
```

Check the current tool set in the health output:

```bash
uv run tiny-claw health
```

An internal tool call looks like this:

```json
{
  "task": "Investigate the topic boundaries of tool-system documentation under docs/tutorial",
  "max_steps": 6
}
```

## Testing

Tool schema and argument validation:

```bash
uv run pytest tests/test_subagent.py -k schema
```

Application assembly and configuration parsing:

```bash
uv run pytest tests/test_app.py::test_application_registers_explicitly_enabled_tools
uv run pytest tests/test_settings.py::test_settings_reads_enabled_tools_from_environment
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

`explore` is opt-in, not on by default. This follows the `tiny-claw` tool-permission policy: adding a new tool never silently expands what the model can do.

`ExplorerSubagentTool` does only adapter work; it does not own the child loop. The real child-loop logic lives in `SubagentRunner`. That boundary keeps the tool layer thin, and any future subagent types can reuse the same adapter pattern.

Runtime context now lives in `ToolInput`, but no tool is required to use it. Ordinary tools can still read only `arguments`. This keeps the change backward compatible while leaving room for more advanced, session-aware tools.

For now, `explore` is not concurrency-safe. If the parent model returns several `explore` calls in one turn, they run sequentially, like any other non-concurrent tool.

## Key takeaways

- `explore` wraps the child agent as a standard tool and keeps `MainLoop` simple.
- The schema is small and clear: it exposes only `task` and `max_steps`.
- `TINY_CLAW_ENABLED_TOOLS` remains the global capability switch.
- `ToolInput` now carries runtime context, laying the groundwork for session-aware tools.
- This adapter pattern can serve as a template for future subagent tools.

To continue with subagents, read [25: Subagent Session and Memory Isolation](/en/2026/06/09/harness-agent/harness-agent-25-subagent-session-memory-isolation/), which covers the memory and state boundaries between parent and child.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/24-explore-tool-adapter.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
