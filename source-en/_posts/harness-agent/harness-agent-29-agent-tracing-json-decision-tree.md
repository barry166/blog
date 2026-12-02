---
title: "Building a Harness Agent from Scratch: Agent Tracing Decision Tree"
date: "2026-06-09 09:28:00"
description: "How to build lightweight, local agent tracing that records the model calls, tool calls, approvals, and subagent activity of a single run as a replayable JSON decision tree."
keywords:
  - Agent Tracing
  - JSON decision tree
  - Observability
  - Tool-call tracing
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
series_order: 29
tiny_claw_source: docs/tutorial/29-agent-tracing-json-decision-tree.md
permalink: /2026/06/09/harness-agent/harness-agent-29-agent-tracing-json-decision-tree/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [28. Tool Concurrency Boundaries](/en/2026/06/09/harness-agent/harness-agent-28-tool-concurrency-boundaries/)

## What this chapter covers

> Where this fits: the closing chapter of Part 5, “Subagents and observability,” which records the model, tool, approval, and subagent activity of an agent run as a replayable decision tree.

Here we build lightweight, local agent tracing: it organizes the main loop, model calls, tool calls, approval resumes, and subagents of a single run into a JSON decision tree.

By the end, you will understand why tracing belongs in the runtime observability layer instead of leaking into the provider, tool, or message protocols.

## Overview

This article shows how to implement lightweight, local agent tracing in `tiny-claw` that captures a single agent run as a replayable JSON decision tree. It is written for AI agent framework developers, Python CLI developers, and future maintainers. After reading it, you will understand where tracing fits in the architecture, how to record `agent.run -> agent.step -> llm.call / tool.call`, and how to keep enough debugging information while still protecting privacy.

A reading tip: this chapter is long. For a quick pass, read "The short version" below, then "Approach," "Usage," and "Key takeaways." If you need to maintain the implementation, go on to "Implementation" and "Trade-offs and caveats."

## The short version

Tracing solves the problem of not being able to reconstruct a run after it finishes. Logs show you fragments of what happened, but they make it hard to recover the run's tree structure: which step called the model, which tools the model asked for, which tool triggered an approval, and which `explore` call started a subagent.

The design choices in `tiny-claw` are:

- Tracing is a runtime observability layer; it stays out of the provider, tool, and message protocols.
- Each run is rooted at `agent.run`, with `agent.step`, `llm.call`, `tool.call`, `approval.*`, and `subagent.run` beneath it.
- The default `metadata` mode stores only metadata such as hashes, keys, character counts, and durations, so prompts, tool arguments, and model output never end up in the trace.
- Only when you need stronger replay does `replay` mode store payloads, and then only after redaction and truncation.
- Concurrent tool calls must be given their parent span explicitly, so their children land under the right parent and come out in a stable order.

If you only want to know why this tracing exists, you can stop here and jump to "Usage." If you plan to change the implementation, read on for the span data model, injection points, and concurrency handling.

## The problem

Agent systems easily turn into black boxes. Users see the final response and developers see logs, but working out which model calls, tool calls, approval pauses, and subagent explorations actually happened inside one run usually means stitching together scattered log lines.

This gets especially painful once you add a ReAct main loop, a tool system, human approval, and subagents:

- The model may return several tool calls in one step.
- A tool may succeed, fail, be denied, or pause for approval because the operation is high risk.
- Resuming after approval continues from a checkpoint rather than starting over.
- The `explore` tool starts an Explorer subagent internally, creating a nested run.
- Concurrent `read` calls run on separate threads, and ordinary context variables are not automatically propagated to worker threads.

Without a structured trace, maintainers have to piece the run together from logs, usage records, checkpoints, and session memory. The tracing module records all of these runtime events in a single local JSON decision tree.

## Design goals

- **Clear architectural boundary**: tracing is a runtime observability layer and does not belong to the provider, memory, or tool schema.
- **No pollution of core protocols**: never add tracing fields to `LLMRequest`, `LLMResponse`, `Message`, `ToolCall`, or `ToolDefinition`.
- **Private by default**: the default `metadata` mode records only metadata such as hashes, keys, and character counts, never raw prompts, tool arguments, or assistant text.
- **Replayable structure**: output a JSON tree of `agent.run -> agent.step -> llm.call / tool.call / approval / subagent.run`.
- **Failures never block the main flow**: if the recorder fails to write, it logs a warning and the agent run carries on.
- **Concurrency-safe**: spans from concurrent tools still attach to the correct parent `agent.step`, and their children are output in a stable order.
- **Testable**: automated tests cover span parent-child relationships, the privacy policy, closing spans on error, concurrent ordering, approvals, and subagent runs.

## Approach

The reasoning is simple: tracing is neither a provider feature nor a memory feature. It is a cross-cutting runtime observability layer that sits alongside the execution path assembled in `app.py`. `MainLoop`, the provider decorator, `ToolExecutor`, the approval resumer, and `SubagentRunner` write spans at key lifecycle points.

```mermaid
flowchart TD
  CLI["CLI / Integration Entry"] --> App["app.py assembly"]
  App --> Engine["MainLoop"]
  App --> Provider["UsageTrackingProvider"]
  App --> Subagent["SubagentRunner"]
  Engine --> Run["agent.run"]
  Run --> Step["agent.step"]
  Step --> LLM["llm.call"]
  Step --> Tool["tool.call"]
  Tool --> ApprovalPause["approval.pause"]
  Tool --> Explore["explore tool"]
  Explore --> SubagentRun["subagent.run"]
  SubagentRun --> ChildLLM["child llm.call"]
  SubagentRun --> ChildTool["child tool.call"]
  Engine -. records .-> Trace["tracing module"]
  Provider -. records .-> Trace
  Tool -. records .-> Trace
  Subagent -. records .-> Trace
  Trace --> JSON["state_dir/sessions/session_key/traces/trace_id.json"]
```

The design has three layers:

1. `app.py` creates a single `Tracer` and injects it everywhere it is needed.
2. Runtime modules create spans at key boundaries.
3. When the trace ends, `FileTraceRecorder` writes the tree to a local JSON file.

A typical output structure:

```text
agent.run
  agent.step
    llm.call
    tool.call
      approval.pause
  agent.step
    llm.call
```

When the `explore` tool starts a subagent, the structure expands to:

```text
tool.call explore
  subagent.run
    llm.call
    tool.call read
```

## Implementation

Key files:

- `src/tiny_claw/_internal/tracing/__init__.py`
- `src/tiny_claw/_internal/app.py`
- `src/tiny_claw/_internal/engine/main_loop.py`
- `src/tiny_claw/_internal/provider/tracking.py`
- `src/tiny_claw/_internal/engine/tool_executor.py`
- `src/tiny_claw/_internal/engine/approval_resume.py`
- `src/tiny_claw/_internal/subagent/runner.py`
- `src/tiny_claw/_internal/settings.py`

### Trace data model

The tracing module is built around `TraceSpan` and `TraceTree`. `TraceTree` holds the root span, and each `TraceSpan` stores the tree structure directly in its `children`.

```python
@dataclass
class TraceSpan:
    span_id: str
    parent_id: str | None
    kind: str
    name: str
    started_at: str
    sequence: int
    status: TraceStatus = "ok"
    attributes: dict[str, Any] = field(default_factory=dict)
    children: list[TraceSpan] = field(default_factory=list)
```

`begin_trace()` creates the root span and stores the current trace state and current span id in a `ContextVar`:

```python
_TRACE_STATE.set(state)
_CURRENT_SPAN_ID.set(root.span_id)
```

From then on, `begin_span()` uses an explicit `parent_span_id` if one is given, and otherwise falls back to `_CURRENT_SPAN_ID` from the current context:

```python
parent_id = parent_span_id or _CURRENT_SPAN_ID.get() or resolved_state.tree.root.span_id
```

This is the code that actually links a span to its parent:

```python
with resolved_state.lock:
    parent.children.append(span)
    resolved_state.spans_by_id[span.span_id] = span
```

In other words, the JSON tree is not stitched together from `parent_id` values at the end; it already exists as soon as each span is created.

### Application assembly

`app.py` builds the tracer from settings:

```python
def _build_tracer(settings: Settings) -> Tracer:
    if settings.trace_mode == "off":
        return NullTracer()
    return Tracer(
        recorder=FileTraceRecorder(settings.state_dir),
        capture_mode=cast(TraceMode, settings.trace_mode),
        max_payload_chars=settings.trace_max_payload_chars,
    )
```

The same tracer is injected into:

- `UsageTrackingProvider`
- `SubagentRunner`
- `MainLoop`

That way the provider, the tool executor, and subagents all attach to the same trace tree.

### Main-loop spans

`MainLoop.run()` creates the root `agent.run` span, and one `agent.step` span per iteration:

```python
trace_root = self.tracer.begin_trace(
    trace_id=run_id,
    session_key=session.key,
    session_source=session.source,
    kind="agent.run",
    name="tiny_claw.run",
)
```

Each step records the current turn, the phase, the tool policy, the number of visible tools, and the number of messages. When context compaction happens, it writes a `context.compacted` event.

When the run ends, `RunResult` carries:

- `trace_id`
- `trace_path`

This lets the CLI or an integration entry point show the user where the trace file is.

### LLM call spans

`UsageTrackingProvider.complete()` wraps the provider and creates an `llm.call` span:

```python
span = self.tracer.begin_span(
    kind="llm.call",
    name=f"llm.{self.inner.name}",
    attributes={
        "provider": self.inner.name,
        "message_count": len(request.messages),
        "tool_choice": request.tool_choice.value,
        "visible_tools": len(request.tools),
    },
)
```

On success, it records the model, token usage, number of tool calls, text length, and latency. On failure, it records `error_type` and marks the span as `error`.

### Tool call spans

`ToolExecutor._execute_one()` creates a `tool.call` span for each tool:

```python
span = self.tracer.begin_span(
    kind="tool.call",
    name=f"tool.{tool_call.name}",
    attributes=attributes,
    parent_span_id=trace_parent_span_id,
    state=trace_state,
)
```

A tool span records:

- `tool_call_id`
- `tool_name`
- `tool_call_index`
- argument hash / keys / character count
- observation hash / character count
- latency
- `is_error`
- `suspended`
- `denied`
- `approval_id`
- `checkpoint_id`

If a tool pauses for human approval, an `approval.pause` span is created under its `tool.call`:

```text
tool.call
  approval.pause
```

### Parent spans for concurrent tools

Consecutive `read` calls can run in parallel, but worker threads do not automatically inherit `ContextVar` values. So before going parallel, the executor captures the current trace state and current span id:

```python
trace_state = self.tracer.current_state()
trace_parent_span_id = self.tracer.current_span_id()
```

It then passes them explicitly when creating the tool span inside the thread:

```python
trace_state=trace_state,
trace_parent_span_id=trace_parent_span_id,
```

As a result, all the concurrent `read` spans attach to the same `agent.step`. The implementation also keeps the original `tool_call_index`, so the order of children in the JSON matches the order of the model's tool calls.

### Privacy modes

Tracing supports three modes:

- `off`: tracing is disabled.
- `metadata`: the default; stores only hashes, keys, and character counts.
- `replay`: stores payloads after redaction and truncation.

In `metadata` mode, raw prompts, tool arguments, and assistant text are never written:

```python
return {
    f"{prefix}_hash": _sha256(serialized),
    f"{prefix}_keys": keys,
    f"{prefix}_chars": len(serialized),
}
```

`replay` mode redacts sensitive fields and truncates long values. For example, any key containing `token`, `secret`, `password`, `authorization`, or `api_key` is replaced with `[redacted]`.

## Usage

`metadata` tracing is on by default. Ordinary users need no extra configuration: every agent run writes a trace JSON file under the state directory.

Run an echo-provider smoke test:

```bash
TINY_CLAW_PROVIDER=echo \
TINY_CLAW_STATE_DIR=.tmp-state \
uv run tiny-claw run "hello tiny claw"
```

The trace file path looks like this:

```text
.tmp-state/sessions/<session_key>/traces/<trace_id>.json
```

Turn tracing off:

```bash
TINY_CLAW_TRACE_MODE=off uv run tiny-claw run "hello"
```

Turn on replay mode:

```bash
TINY_CLAW_TRACE_MODE=replay \
TINY_CLAW_TRACE_MAX_PAYLOAD_CHARS=4000 \
uv run tiny-claw run "Read the README and summarize it"
```

Note that `replay` mode stores redacted and truncated payloads. It is meant for local debugging and replay; do not turn it on by default in environments you do not control.

A simplified trace JSON looks like this:

```json
{
  "trace_id": "trace-id",
  "capture_mode": "metadata",
  "root": {
    "kind": "agent.run",
    "status": "ok",
    "children": [
      {
        "kind": "agent.step",
        "children": [
          {"kind": "llm.call"},
          {"kind": "tool.call"}
        ]
      }
    ]
  }
}
```

## Testing

The tracing module has its own unit tests:

```bash
uv run pytest tests/test_tracing.py
```

Provider spans and error paths:

```bash
uv run pytest tests/test_provider_tracking.py
```

Tool calls, parent spans for concurrent tools, and child ordering:

```bash
uv run pytest tests/test_tool_executor.py -k tracing
```

Traces for the main loop, approval pauses, and approval resumes:

```bash
uv run pytest tests/test_engine.py -k trace
uv run pytest tests/test_engine.py -k approval
```

Subagent traces:

```bash
uv run pytest tests/test_subagent.py -k trace
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

CLI smoke test:

```bash
TINY_CLAW_PROVIDER=echo \
TINY_CLAW_STATE_DIR=.tmp-state \
uv run tiny-claw run "hello tiny claw"
```

After inspecting the trace JSON by hand, delete the temporary state directory:

```bash
rm -rf .tmp-state
```

Verified behavior:

- `metadata` mode stores neither the raw prompt nor the raw assistant output.
- The basic `agent.run -> agent.step -> llm.call` chain is generated.
- Tool execution produces `tool.call`.
- An approval pause produces `approval.pause`.
- An approval resume produces `approval.resume`.
- The Explorer subagent produces `subagent.run`, with its internal LLM and tool spans nested beneath it.
- Tool spans from concurrent `read` calls attach to the same `agent.step` and are output in the original tool-call order.

Still to be confirmed: the trace structure under real OpenAI and Claude providers should get one live verification run in an environment with credentials. The current implementation hooks in through a provider decorator, so in theory it does not depend on any specific provider.

## Trade-offs and caveats

### Why tracing is not a provider feature

A provider should do only one thing: translate the unified `LLMRequest` into a vendor SDK request, and translate the response back into the unified `LLMResponse`. Pushing tracing into the provider protocol would force every vendor adapter to know about runtime observability, breaking the provider adapter boundary.

That is why model-call tracing lives in the `UsageTrackingProvider` decorator rather than inside the OpenAI or Claude providers.

### Why tracing is not a memory feature

Memory holds long-lived, per-session state such as the latest prompt, response, or plan file. A trace holds the execution tree of a single run. The two have different lifecycles and are read in different ways.

So trace files are written under the session directory, but they stay outside the memory store's read/write protocol.

### Why not OpenTelemetry

OpenTelemetry is a better fit for cross-service, centrally collected, platform-level observability. The goal here is a lightweight, local JSON decision tree, with nothing uploaded to an external platform and no new runtime dependency.

This trade-off keeps v1 simple:

- You can open the local files directly.
- Tests need no external services.
- A recorder failure does not affect the main flow.
- If we add OpenTelemetry later, we can implement it as a new `TraceRecorder` without touching the core call sites.

### Why metadata is the default

An agent's prompts, tool arguments, and tool observations may contain source code, file paths, business information, or user input. Storing them verbatim by default would turn tracing from a debugging aid into a privacy risk.

So the default `metadata` mode stores only:

- hashes
- keys
- character counts
- status and duration

Redacted and truncated payloads are stored only when you explicitly set `TINY_CLAW_TRACE_MODE=replay`.

### How children are linked

When a span is created, it is attached directly to its parent's `children` and added to the `spans_by_id` index. Ordinary calls find their parent through `_CURRENT_SPAN_ID`; tool calls that cross threads pass `parent_span_id` and the trace state explicitly.

With this design, most call sites never have to manage the parent by hand, yet concurrent code keeps explicit control.

### Future extensions

Possible next steps:

- Add a CLI command for viewing traces.
- Add an HTML or TUI trace viewer.
- Document stability guarantees for the JSON schema.
- Add an OpenTelemetry recorder.
- Run a separate acceptance check on traces from live providers.

None of these requires changing the basic boundaries between `TraceSpan`, `TraceTree`, and the recorder.

## Key takeaways

- Tracing is a runtime observability layer. It belongs alongside the engine's orchestration path, not inside the provider, tool, or message protocols.
- `TraceSpan` and `TraceTree` represent a single agent run as a replayable JSON decision tree.
- The default `metadata` mode protects privacy; only `replay` mode stores payloads, and only after redaction and truncation.
- The main loop, model calls, tool calls, approval pauses and resumes, and subagents all share the same trace.
- Concurrent tool calls must be given their parent span explicitly to keep child ownership and output order stable.

That completes the main tutorial path: the core runtime, tool safety, context and state, external integrations, subagents, and observability. To revisit the material by module, go back to the [tutorial index](/en/series/harness-agent/).

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/29-agent-tracing-json-decision-tree.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
