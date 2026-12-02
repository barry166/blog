---
title: "Building a Harness Agent from Scratch: Subagent Observability Design"
date: "2026-06-09 09:25:00"
description: "How to make subagents observable by logging startup, completion, child tool calls, and report length, so you can always tell which nested agent did what."
keywords:
  - Subagent observability
  - Agent logging
  - Nested Agent
  - Tool-call logging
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
series_order: 26
tiny_claw_source: docs/tutorial/26-subagent-observability.md
permalink: /2026/06/09/harness-agent/harness-agent-26-subagent-observability/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [25. Subagent Session and Memory Isolation](/en/2026/06/09/harness-agent/harness-agent-25-subagent-session-memory-isolation/) | Next: [27. OpenAI Subagent Live Path Test](/en/2026/06/09/harness-agent/harness-agent-27-openai-subagent-live-test/)

## What this chapter covers

> Where this fits: Part 5, “Subagents and observability,” where we make sure every nested agent's startup, completion, and internal tool calls are clearly attributed in the logs.

Here we make subagent logs readable, so maintainers can find the startup, the completion, each child tool call, and the report length.

By the end, you will understand why logs from nested agents must say who they belong to.

## Overview

This article shows how to make Explorer subagent runs observable. You will learn how `tiny-claw` logs the child agent's startup, completion, internal tool calls, and report length, and how the `subagent_session=...` marker separates child tool logs from parent tool logs.

## The problem

Once a system supports nested agents, its logs quickly become confusing. The parent agent may call `explore`, and `explore` in turn starts a child agent that calls `read`. If the log only says "executing tool: read," a maintainer has no way to tell whether that `read` came from the parent loop or the child loop.

Observability has to keep up with the architecture's boundaries. You need to see the child agent's lifecycle, and you need to be able to match each internal tool call to its child session.

## Design goals

- **Clear lifecycle**: log when the Explorer starts and finishes.
- **Clear tool ownership**: child tool logs carry `subagent_session=...`.
- **Unchanged parent logs**: ordinary parent tool calls get no extra noise.
- **No large task text in logs**: the startup log records only `task_chars`, never the full task.
- **Consistent error paths**: success, failure, exceptions, and error fallbacks all support the context marker.
- **Locked down by tests**: regression tests protect the log format.

## Approach

Observability has two layers:

1. `SubagentRunner` logs the child agent's lifecycle.
2. `ToolExecutor` adds a context marker to child tool logs based on `SessionRef.source`.

```mermaid
sequenceDiagram
  participant P as Parent MainLoop
  participant E as explore tool
  participant S as SubagentRunner
  participant T as child ToolExecutor
  participant R as read tool

  P->>E: tool_call explore
  E->>S: run_explorer
  S-->>S: log start child_session
  S->>T: run child tool calls
  T-->>T: log [subagent_session=...]
  T->>R: read file
  R-->>T: tool output
  S-->>S: log finish reason/steps
  S-->>E: Explorer Subagent Report
  E-->>P: tool observation
```

## Implementation

Key files:

- `src/tiny_claw/_internal/subagent/runner.py`
- `src/tiny_claw/_internal/engine/log_view.py`
- `src/tiny_claw/_internal/engine/tool_executor.py`
- `tests/test_log_view.py`
- `tests/test_tool_executor.py`

The startup log includes:

- parent session
- child session
- max steps
- task length in characters
- workdir
- child tools

The runtime log messages are in Chinese. In the examples below, `Explorer 子智能体启动` means "Explorer subagent started" and `Explorer 子智能体结束` means "Explorer subagent finished."

Example:

```text
[Subagent] Explorer 子智能体启动 parent_session=... child_session=... max_steps=6 task_chars=96 workdir=... tools=read
```

The completion log includes:

- child session
- stop reason
- steps
- provider
- report length in characters

Example:

```text
[Subagent] Explorer 子智能体结束 child_session=... reason=final steps=2/6 provider=openai report_chars=319
```

The tool log functions gain a `context` parameter:

```python
def log_tool_call(logger, call, *, context: str | None = None) -> None:
    ...
```

`ToolExecutor` builds that context from the session source:

```python
def _tool_log_context(session: SessionRef) -> str | None:
    if session.source != "subagent":
        return None
    return f"subagent_session={session.key}"
```

Child tool logs then look like this (`执行工具` means "executing tool" and `工具成功` means "tool succeeded"):

```text
-> 🛠 [subagent_session=parent-...-explore-...] 执行工具: read
-> ✅ 工具成功 [subagent_session=parent-...-explore-...]: read
```

## Usage

Turn on logging and enable `explore`:

```bash
TINY_CLAW_LOG_LEVEL=INFO \
TINY_CLAW_ENABLED_TOOLS=read,explore \
uv run tiny-claw run "Explore the project's tool execution path"
```

To watch the whole flow end to end, run the real live test:

```bash
uv run pytest -s tests/test_subagent_openai_live.py
```

Look for these log lines, in order: the parent executes `explore`, the Explorer subagent starts, the child executes `read` under its `subagent_session` marker, the Explorer subagent finishes, and the parent's `explore` call succeeds:

```text
执行工具: explore
Explorer 子智能体启动
[subagent_session=...] 执行工具: read
Explorer 子智能体结束
工具成功: explore
```

## Testing

Log rendering:

```bash
uv run pytest tests/test_log_view.py
```

Subagent log markers in the tool executor:

```bash
uv run pytest tests/test_tool_executor.py -k subagent
```

Subagent lifecycle logs:

```bash
uv run pytest tests/test_subagent.py -k logs
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

The startup log records `task_chars`, not the full task text. Exploration tasks may contain long context or sensitive snippets, and dumping them into the logs would give back the benefit we gained by isolating that context.

`subagent_session` appears only when `session.source == "subagent"`. Parent tool logs stay exactly as they were, so ordinary tool calls are not cluttered with irrelevant context.

The log context is wired into `log_tool_call`, `log_tool_result`, `log_tool_error_fallback`, and `log_tool_exception`, so success and failure paths carry the same trace marker.

Logs are not a security boundary. The real permission boundary is still the child tool registry: Explorer subagent v1 can only see `read`.

## Key takeaways

- Subagent logs must cover both the lifecycle and which agent owns each internal tool call.
- `subagent_session=...` makes child tool calls easy to tell apart from the parent's.
- Leaving out the full task text keeps logs small and keeps sensitive context out of them.
- The logging changes do not alter tool-execution semantics; they only make auditing and debugging easier.
- For nested agents, observability is part of the architecture boundary.

To continue with subagents, read [27: OpenAI Subagent Live Path Test](/en/2026/06/09/harness-agent/harness-agent-27-openai-subagent-live-test/), which adds acceptance testing against a real model.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/26-subagent-observability.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
