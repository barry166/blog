---
title: "Building a Harness Agent from Scratch: Designing the Context Compactor"
date: "2026-06-09 09:10:00"
description: "How ContextCompactor builds a temporary compacted view of oversized tool output without rewriting the original message history or session memory."
keywords:
  - ContextCompactor
  - context compaction
  - Agent context
  - tool output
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
series_order: 11
tiny_claw_source: docs/tutorial/11-上下文压缩器.md
permalink: /2026/06/09/harness-agent/harness-agent-11-context-compactor/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [10. Feishu Event Service Integration](/en/2026/06/09/harness-agent/harness-agent-10-feishu-event-service/) | Next: [12. Tool Error SOP Fallback](/en/2026/06/09/harness-agent/harness-agent-12-tool-error-sop-fallback/)

## What this chapter covers

> Where this fits: Back in Part 3, “Context, memory, and plans,” this chapter deals with the context pressure created by real tool output by compacting the view sent to the provider instead of rewriting history.

This chapter implements `ContextCompactor`. Before each provider request, it builds a temporary compacted view of an overly long message history so that tool output cannot blow past the context window.

By the end of this chapter, the system can:

- Send the provider request unchanged when the total character count of the messages is within budget.
- Replace old tool output with a short mask when the context grows too long.
- Keep the head and tail of recent tool output so the model can keep following the current task.
- Leave the original messages, session memory, and plan state untouched.
- Log the original character count, the compacted character count, and the number of masked and truncated results whenever compaction happens.

The central idea is to compact the request view, not to scrub the historical record.

## Overview

Tool output can be very long, and sending it straight to the model burns through the context budget quickly. Before each provider request, the `ContextCompactor` in `tiny-claw` builds a temporary compacted view: old tool output is masked, recent tool output keeps its head and tail, and the original message history is never rewritten. This article shows how this design reduces the risk of a context blowup while keeping session state and memory intact.

## The problem

After running a tool, the agent appends the tool result to the message history as an observation. Tools such as `read` and `bash` can produce very long output, for example when:

- Reading a large file.
- A failing test prints a large amount of logs.
- A command produces long stdout or stderr.
- Tool results pile up over many turns.

If the full history goes to the provider on every turn, requests eventually get too large: costs rise, the model's attention is diluted, and the request may exceed the context limit outright.

One simple fix is to rewrite the message history and delete old tool output. But that pollutes the session's original record and makes later debugging and recovery harder. `ContextCompactor` takes a more conservative route: it only compacts the temporary view sent to the provider on the current turn.

## Design goals

- **Leave history intact**: never modify the original messages inside `MainLoop`.
- **Only touch the request view**: compaction happens only right before a provider request.
- **Compact tool output first**: system messages, user messages, and assistant tool calls stay as they are.
- **Keep recent information**: recent tool output keeps its head and tail.
- **Reduce noise from old output**: early tool output is replaced with a short observation mask.
- **Observability**: whenever compaction happens, log the original character count, the compacted character count, and how many results were compacted.

## Approach

On every turn, the main loop calls the compactor before sending the request to the provider:

```mermaid
flowchart TD
  M["Original MainLoop messages"] --> C["ContextCompactor.compact()"]
  C --> V["Temporary compacted messages"]
  V --> P["Provider.complete()"]
  M --> H["Full history kept as is"]
  C --> L["log_context_compaction"]
```

The compaction policy:

- Total character count within budget: change nothing.
- Over budget: process only `Role.TOOL` messages.
- Old tool results: replace with a short mask that states the tool name and original length.
- Recent tool results: keep the beginning and end, and insert a truncation marker in the middle.
- Never compact the last user message or assistant tool calls.

## Implementation

Key files:

- `src/tiny_claw/_internal/context/compactor.py`
- `src/tiny_claw/_internal/engine/main_loop.py`
- `src/tiny_claw/_internal/engine/log_view.py`
- `tests/test_context_compactor.py`

Default `ContextCompactor` settings:

```python
ContextCompactor(
    max_chars=120_000,
    retain_last_messages=8,
    old_tool_result_mask_chars=240,
    recent_tool_result_head_chars=2_000,
    recent_tool_result_tail_chars=2_000,
)
```

The compaction result carries statistics:

```python
@dataclass(frozen=True)
class CompactionResult:
    messages: tuple[Message, ...]
    original_chars: int
    compacted_chars: int
    max_chars: int
    masked_tool_results: int = 0
    truncated_tool_results: int = 0
```

An example mask for old tool output. The mask text is in Chinese and reads: "Earlier tool output was cleared to save context. Tool name: read. Original length: 50000 chars."

```text
[早期工具输出已清理以节省上下文。工具名: read。原始长度: 50000 chars。]
```

Recent tool output keeps its head and tail. The marker in the middle reads: "...[middle content truncated, original length 50000 chars]...":

```text
<head>

...[中间内容已截断，原始长度 50000 chars]...

<tail>
```

The main loop passes only the compacted result to the provider:

```python
compaction = self.context_compactor.compact(messages)
response = self.provider.complete(
    LLMRequest(messages=compaction.messages, ...)
)
```

The original `messages` list keeps its full content.

## Usage

This is an internal context safeguard, so users never call it by hand. Whenever `MainLoop` runs, whether through `tiny-claw run` or the Feishu entry point, compaction happens before the provider request.

The relevant defaults are currently internal settings fields and are not exposed through environment variables:

```text
context_max_chars=120000
context_retain_last_messages=8
context_old_tool_result_mask_chars=240
context_recent_tool_result_head_chars=2000
context_recent_tool_result_tail_chars=2000
```

To watch compaction in action, raise the log level and set up a scenario that produces long tool output:

```bash
TINY_CLAW_LOG_LEVEL=INFO \
TINY_CLAW_ENABLED_TOOLS=read,bash \
uv run tiny-claw run "Read and analyze a very large output"
```

## Testing

Compactor unit tests:

```bash
uv run pytest tests/test_context_compactor.py
```

Main loop integration tests:

```bash
uv run pytest tests/test_engine.py
```

Tests for the default settings fields:

```bash
uv run pytest tests/test_settings.py
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

Key test cases:

- Nothing changes when the budget is not exceeded.
- Old tool results are masked.
- Recent tool results are truncated to their head and tail.
- Assistant tool calls are not modified.
- The provider receives the compacted view, while the main loop's original history stays untouched.

## Trade-offs and caveats

`ContextCompactor` is not a semantic summarizer, at least for now. It does not call a model to write a summary; it applies explainable masking and head-tail truncation. The strategy is not clever, but it is stable, cheap, and easy to test.

Compaction targets tool results first, not the core system and user instructions. Tool output is usually the longest and most repetitive content, while the core constraints and the latest user request are what most need to survive. The settings are not exposed as environment variables yet, to avoid widening the user-facing configuration surface while the compaction strategy is still young.

If the context is still over budget after compaction, the current implementation only logs it and does not delete anything more aggressively. If model-based summaries or multi-level compaction are added later, they should keep the same boundary: compact the provider request view, never the facts in the original history.

## Key takeaways

- The context compactor solves the problem of tool output making provider requests too large.
- It only compacts a temporary request view and never rewrites the session, memory, or main loop history.
- Masking old tool output and keeping the head and tail of recent output is a conservative, explainable strategy.
- Logged statistics make context compaction observable and testable.

To continue with the context topic, [12: Tool Error SOP Fallback](/en/2026/06/09/harness-agent/harness-agent-12-tool-error-sop-fallback/) turns failed observations into recovery signals the model can use.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/11-上下文压缩器.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
