---
title: "Building a Harness Agent from Scratch: Explorer Subagent Runtime"
date: "2026-06-09 09:22:00"
description: "A synchronous, read-only, context-isolated Explorer subagent that does complex code exploration in a child session and sends only a condensed report back to the parent loop."
keywords:
  - Explorer Subagent
  - Subagent runtime
  - Context isolation
  - Code exploration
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
series_order: 23
tiny_claw_source: docs/tutorial/23-explorer-subagent-runtime.md
permalink: /2026/06/09/harness-agent/harness-agent-23-explorer-subagent-runtime/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [22. Refactoring MainLoop Approval Recovery](/en/2026/06/09/harness-agent/harness-agent-22-mainloop-approval-resume-refactor/) | Next: [24. Explore Tool Adapter](/en/2026/06/09/harness-agent/harness-agent-24-explore-tool-adapter/)

## What this chapter covers

> Where this fits: Part 5, “Subagents and observability,” which opens here by isolating the context of complex exploration so the Explorer subagent does its reading in a child session.

We build a synchronous, read-only, context-isolated Explorer subagent. Complex exploration happens in a child session, and only a condensed report flows back to the parent loop.

By the end, you will understand that a subagent solves a context-isolation problem; it is not just one more model call.

## Overview

This chapter shows how to implement a synchronous, read-only, context-isolated Explorer subagent in `tiny-claw`. It suits work that involves a lot of code reading, searching across files, or tracking down issues in logs. You will see how to move the messy exploration process out of the parent agent's context so that only a condensed report reaches the main loop.

## The problem

When an agent works on a real codebase, it often has to explore first: read several files, trace call chains, look up configuration, and make sense of logs and tests. This phase usually generates many tool calls and observations. If all of them stay in the parent `MainLoop` message chain, the later execution phase carries a heavy context load.

The Explorer subagent draws a boundary here. The parent agent only describes the exploration task; the subagent gathers evidence in its own context and finally returns a tightly condensed report. The parent loop never has to absorb the full exploration trace and does not inherit the subagent's chain of tool messages.

## Design goals

- **Context isolation**: the subagent has its own message chain, and the parent loop receives only the final report.
- **Read-only for safety**: v1 allows only the `read` tool, so exploration cannot cause write side effects.
- **Simple and synchronous**: the parent's tool call waits for the subagent to finish, with no background task scheduling.
- **Fixed limits**: `max_steps` and report length are capped by constants in code, with no new runtime environment variables.
- **Honest failure**: when the step limit is reached, the report says plainly that no definite answer was found and lists the leads it checked.
- **Reuse the existing architecture**: the subagent reuses the existing provider, ContextBuilder, ContextCompactor, and SessionMemoryStore.

## Approach

The Explorer subagent is an internal runner. The parent's `explore` tool calls the runner, which derives a child session, builds a read-only tool registry, and runs a separate ReAct sub-loop with the same provider.

```mermaid
flowchart TD
  Parent["MainLoop"] --> ExploreTool["explore tool"]
  ExploreTool --> Runner["SubagentRunner.run_explorer"]
  Runner --> ChildSession["child SessionRef"]
  Runner --> ChildContext["isolated context messages"]
  Runner --> ReadOnlyTools["read-only ToolRegistry: read"]
  ChildContext --> Provider["LLM Provider"]
  Provider --> ReadCalls["child read tool calls"]
  ReadCalls --> Report["Explorer Subagent Report"]
  Report --> ParentObservation["one tool observation in the parent loop"]
```

## Implementation

The core file is `src/tiny_claw/_internal/subagent/runner.py`.

Key constants:

```python
SUBAGENT_DEFAULT_MAX_STEPS = 6
SUBAGENT_MAX_STEPS_LIMIT = 12
SUBAGENT_RESULT_MAX_CHARS = 4_000
```

These limits are fixed policy in code and are not exposed as environment variables. That keeps the runtime configuration surface from growing and protects the parent loop's context.

`SubagentRunner.run_explorer()` works like this:

1. Validate and trim the task text.
2. Derive a child session from the parent session.
3. Load the child session's recent memory.
4. Build the Explorer-specific system prompt and task prompt.
5. Create a tool registry that contains only `ReadTool`.
6. Call the provider inside the sub-loop.
7. If the model asks for more tools, execute the child tool calls.
8. If the model returns final text, wrap it as `[Explorer Subagent Report]`.
9. If the step limit is reached, return an explicit "not found" report.

The read-only tool registry takes very little code:

```python
def _build_read_only_tools(session: SessionRef) -> ToolRegistry:
    registry = ToolRegistry()
    registry.register(ReadTool(root=session.workdir))
    return registry
```

Every result gets the same wrapper:

```text
[Explorer Subagent Report]
child_session=<child-session-key>
stop_reason=<final | max_steps_exhausted>

<condensed report body>
```

## Usage

The Explorer subagent is not exposed as a CLI subcommand. The parent agent calls it through the `explore` tool.

To enable it:

```bash
TINY_CLAW_ENABLED_TOOLS=read,explore \
uv run tiny-claw run "Explore the tool registration flow in this project and summarize the key files."
```

Arguments for the `explore` tool:

```json
{
  "task": "Investigate the registration and execution path under src/tiny_claw/_internal/tools",
  "max_steps": 6
}
```

Good fits:

- Reading a lot of code.
- Tracing logic across files.
- Tracking down issues in logs.
- Tasks where evidence should be collected before the parent agent decides.

Poor fits:

- Tasks that need to modify files.
- Tasks that need to run shell commands.
- Long-running background work that has to run asynchronously.

None of these are part of the v1 Explorer subagent.

## Testing

Core tests:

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

To verify against a real provider, run:

```bash
uv run pytest -s tests/test_subagent_openai_live.py
```

This live test creates a temporary workspace and exposes only `explore` to the parent agent, then checks whether the subagent reads the fixture files through the `read` tool and returns a report.

## Trade-offs and caveats

v1 runs synchronously rather than as a background async task. The parent loop then has no task polling, cancellation, timeout recovery, or partial results to handle, and the semantics stay clear: `explore` is an ordinary tool call that returns an ordinary observation.

v1 gives the subagent read-only tools instead of inheriting the parent's tool set. Even if the parent agent has `write`, `edit`, or `bash` enabled, the subagent sees only `read`. This keeps exploration low-risk and prevents a subtask from causing side effects that nobody can see, given that its context is isolated.

The result is truncated at a fixed length rather than through a new `TINY_CLAW_SUBAGENT_MAX_RESULT_CHARS` setting. That keeps the configuration surface smaller and fits the conservative scope of v1.

The current implementation does not support running several `explore` calls concurrently. If subagent concurrency is added later, it should come with a dedicated subagent concurrency pool, rate limiting, and tests for provider concurrency safety, rather than simply adding `explore` to the allowlist for ordinary concurrent tools.

## Key takeaways

- The Explorer subagent isolates complex exploration from the parent agent's context.
- v1 is synchronous, read-only, and single-level, putting clear behavior and controlled risk first.
- The subagent reuses the existing provider, context building, and compaction.
- The parent loop receives only an `[Explorer Subagent Report]` and never absorbs the subtask's full message chain.
- Future work on concurrency or more tools should keep the permission boundaries just as clear.

Next in the subagent track: [24: Explore Tool Adapter](/en/2026/06/09/harness-agent/harness-agent-24-explore-tool-adapter/) plugs the subagent into the regular tool system.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/23-explorer-subagent-runtime.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
