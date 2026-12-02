---
title: "Building a Harness Agent from Scratch: Tool Error SOP Fallback"
date: "2026-06-09 09:11:00"
description: "How the tool-error SOP fallback turns read, edit, bash, and other tool failures into feedback the model can act on, users can observe, and tests can assert."
keywords:
  - tool error handling
  - SOP Fallback
  - Agent tool calls
  - error recovery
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
series_order: 12
tiny_claw_source: docs/tutorial/12-工具错误-sop-兜底机制.md
permalink: /2026/06/09/harness-agent/harness-agent-12-tool-error-sop-fallback/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [11. Designing the Context Compactor](/en/2026/06/09/harness-agent/harness-agent-11-context-compactor/) | Next: [13. Agent CLI Testing Strategy](/en/2026/06/09/harness-agent/harness-agent-13-agent-cli-testing-strategy/)

## What this chapter covers

> Where this fits: Part 3, “Context, memory, and plans,” focusing on failure feedback, so that tool errors become recovery clues the next reasoning turn can use.

This chapter implements a tool-error SOP fallback. When a tool call fails, the system translates the raw error into structured feedback that the model can understand, users can observe, and tests can assert.

By the end of this chapter, the system can:

- Classify errors such as `read` failing to find a file, `edit` failing to find `old_text`, or a `bash` command timing out.
- Include an error summary, the raw error, a suggested next step, what to avoid, and the failure count in the tool observation.
- Record fields such as `error_type`, `retryable`, `attempt`, and `suggested_tool` in metadata.
- Suggest only tools that are actually visible, so the SOP never nudges the model toward capabilities that do not exist.
- Trip a circuit breaker once the same tool fails with the same arguments enough times in a row.

The point is to turn a tool error into input for the next reasoning turn, not a raw error message the model can do little with.

## Overview

If the raw error is the only feedback the model gets, an agent can easily retry with the same arguments, mistake a failure for success, or reach for a tool that does not exist. The tool-error fallback in `tiny-claw` translates each failure into a structured SOP: what went wrong, what to try next, what to avoid, and whether a retry makes sense. This article covers the module's design, where it plugs in, and how to verify it.

## The problem

For an agent, tool failures are routine, not edge cases. For example:

- `read` cannot find a file.
- `edit` cannot find `old_text`.
- `edit` matches multiple locations and cannot determine which one to change.
- A `bash` command times out or exits with a non-zero status.
- The model requests a tool that is not visible in the current run.

If the tool observation contains only the raw error, the model may not recover correctly. It might retry with exactly the same arguments, or claim in its final reply that the tool succeeded.

The tool-execution layer therefore needs to translate raw errors into actionable feedback for the model.

## Design goals

- **Model-readable**: include a summary, the raw error, a suggested next step, and what not to do.
- **Machine-readable**: store `error_type`, `retryable`, and `attempt` in metadata.
- **Respect tool visibility**: suggest only tools that are actually visible.
- **Stop repeated failures**: trip a circuit breaker once the same tool fails with the same arguments enough times in a row.
- **Visible to users**: logs and the Feishu channel show when the fallback has kicked in.
- **No automatic repair**: the module gives advice but does not execute the next step for the model.

## Approach

The fallback sits between `ToolExecutor` and `ToolErrorTranslator`. When a tool fails, the executor does not pass the raw error through. Instead, it builds a structured translation and renders that as the tool observation.

```mermaid
flowchart TD
  A["Model tool call"] --> B["ToolExecutor"]
  B --> C["ToolRegistry.call()"]
  C -->|success| S["normal observation"]
  C -->|ToolError / is_error| D["ToolErrorTranslator"]
  D --> E["ToolErrorTranslation"]
  E --> F["content: SOP text"]
  E --> G["metadata: error_type / retryable / attempt"]
  F --> H["Role.TOOL message"]
  G --> H
  H --> I["Provider next turn"]
```

Repeated-failure protection is independent of the concrete error type:

```mermaid
flowchart TD
  A["tool name + arguments"] --> K["tool_call_key"]
  K --> C["failure count"]
  C -->|1| E1["return SOP"]
  C -->|2| E2["return SOP + repeat warning"]
  C -->|3| B["repeat_call_blocked<br/>tool not executed"]
```

## Implementation

Key files:

- `src/tiny_claw/_internal/engine/tool_feedback.py`
- `src/tiny_claw/_internal/engine/tool_executor.py`
- `src/tiny_claw/_internal/engine/log_view.py`
- `src/tiny_claw/_internal/integrations/feishu/bot.py`
- `tests/test_tool_executor.py`
- `tests/test_tool_error_sop_e2e_print.py`

Error translation result:

```python
@dataclass(frozen=True)
class ToolErrorTranslation:
    error_type: str
    summary: str
    next_action: str
    avoid: str
    retryable: bool
    suggested_tool: str | None = None
```

The rendered content follows a fixed structure. The labels are emitted in Chinese by the runtime, so they are shown verbatim here: tool failed, raw error, suggested next step, do not, and failure count.

```text
工具失败：...

原始错误：
...

下一步建议：
...

不要做：
...

失败次数：1
```

Metadata is used by tests, logs, and external channels:

```python
{
    "error_type": self.error_type,
    "retryable": self.retryable,
    "attempt": attempt_count,
}
```

`MainLoop` passes visible-tool information to `ToolExecutor`:

```python
ToolExecutor(
    tools=self.tools,
    visible_tool_names=tuple(definition.name for definition in registered_tool_definitions),
)
```

For example, when `read` cannot find a file and `bash` is visible, the SOP suggests checking the parent directory. When `bash` is hidden, it does not nudge the model toward `bash`.

The repeated-failure threshold:

```python
REPEAT_FAILURE_BLOCK_ATTEMPT = 3
```

The third failure with the same arguments returns `repeat_call_blocked`, and the tool is not executed.

## Usage

This is an internal fallback in tool execution, so users never call it directly. Any tool call from the model that fails goes through this path.

Example scenario:

```bash
TINY_CLAW_ENABLED_TOOLS=read,bash \
uv run tiny-claw run "Read src/missing.py; if it does not exist, figure out what is in the directory"
```

On the next turn, the model sees an observation like this (runtime output, kept verbatim):

```text
工具失败：read 找不到目标文件：src/missing.py。

下一步建议：
先调用 bash 查看父目录是否存在以及文件名是否写错，例如：ls src

不要做：
不要用完全相同的 path 直接重复 read。
```

In English: "Tool failed: read cannot find the target file: src/missing.py. Suggested next step: first call bash to check whether the parent directory exists and whether the file name is misspelled, for example `ls src`. Do not: repeat read with exactly the same path."

The Feishu channel sends a short notice:

```text
工具 read 失败，已触发错误兜底：read_path_not_found。建议下一步：bash。
```

That is: "Tool read failed; error fallback triggered: read_path_not_found. Suggested next step: bash."

## Testing

Tool-error translation tests:

```bash
uv run pytest tests/test_tool_executor.py
```

Log and Feishu notification tests:

```bash
uv run pytest tests/test_log_view.py tests/test_feishu_integration.py
```

E2E test with printed output:

```bash
uv run pytest -s tests/test_tool_error_sop_e2e_print.py
```

This E2E test uses a deterministic fake provider and needs no real API key. Its main job is to print the tool observation the model actually sees on the next turn.

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

The fallback only translates errors; it never runs the next tool on its own. Its job is to give the model better input for the next reasoning turn, not to make decisions for it. That keeps the ReAct flow explainable: the model still picks the next step based on the observation.

The SOP must respect the visible tool set. If `bash` is not exposed, the SOP cannot tell the model to run `ls`; otherwise the fallback hint would itself cause tool hallucinations. The repeated-failure breaker is also deliberately narrow. It only handles consecutive failures of the same tool with the same arguments and does not try to solve every kind of loop.

On the third repeated failure, the executor skips the tool and returns a `repeat_call_blocked` observation directly. This check only covers consecutive failures with the same tool name and the same arguments. If the model changes the arguments or switches to another visible tool, the call takes a fresh execution path.

## Key takeaways

- A raw tool error should not be the only feedback; the model needs a clear suggested next step.
- `ToolErrorTranslator` turns errors into structured content plus metadata.
- Filtering suggestions by visible tools keeps the fallback from causing tool hallucinations of its own.
- The repeated-failure breaker stops the model from going in circles.
- User-facing logs and Feishu notices make self-recovery observable.

Next up: [13: Agent CLI Testing Strategy](/en/2026/06/09/harness-agent/harness-agent-13-agent-cli-testing-strategy/) turns these runtime boundaries into a verification setup that guards against regressions.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/12-工具错误-sop-兜底机制.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
