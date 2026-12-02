---
title: "Building a Harness Agent from Scratch: The Provider-Neutral ReAct Main Loop"
date: "2026-06-09 09:01:00"
description: "How to implement a provider-neutral ReAct main loop that lets an agent build context, call a provider, run tools, and return a result over multiple turns."
keywords:
  - ReAct main loop
  - AI Agent
  - Harness Agent
  - Tool Call
  - Provider-neutral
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
series_order: 2
tiny_claw_source: docs/tutorial/02-模型无关-react-主循环.md
permalink: /2026/06/09/harness-agent/harness-agent-02-provider-neutral-react-main-loop/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [01. A Layered Python Agent CLI Framework](/en/2026/06/09/harness-agent/harness-agent-01-python-agent-cli-framework/) | Next: [03. Designing the Model Provider Adapter Layer](/en/2026/06/09/harness-agent/harness-agent-03-provider-adapter-layer/)

## What this chapter covers

> Where this fits: Part 1, "The basic runtime," with a focus on the control-flow core: making `MainLoop` a coordinator rather than a mix of model SDK code, tool implementations, and state management.

This chapter implements the agent main loop in `tiny-claw`: the orchestration core that takes a user request, builds context, calls a provider, runs tool calls, appends observations, and returns a final result through a multi-turn ReAct process.

By the end of this chapter, the system can do the following:

- `tiny-claw run "..."` enters a stable, multi-turn agent main loop.
- The main loop switches tool policy depending on the mode: `act`, `think`, `plan`, or `plan-act`.
- When the model returns tool calls, the main loop hands them to `ToolExecutor` and sends the tool results back with the next model request.
- OpenAI, Claude, Echo, and `FakeProvider` all plug into the same main loop without any change to the control flow.

The key goal is to make `MainLoop` a coordinator, not a blend of model SDK code, tool implementations, and state management.

## Overview

The agent main loop has a natural tendency to swell into the system's god class: it ends up knowing the model SDK, implementing tools, and persisting state. `tiny-claw` deliberately confines `MainLoop` to orchestration. It decides only what the model sees this turn, what it can call, and how tool results feed into the next turn. This article shows how `MainLoop` depends only on internal protocols and abstract interfaces, with no direct ties to OpenAI, Claude, or any concrete tool implementation.

## The problem

A ReAct agent deals with at least three kinds of objects: model messages, tool definitions, and tool-call results. The most direct implementation has the main loop build the OpenAI payload itself, read the tool list, call the tool functions, and stitch the results back into the model request.

The problems with this show up quickly:

- Adding Claude means rewriting the message conversion inside the main loop.
- Tests have to call a real model, which makes deterministic tool calls hard to set up.
- Tool implementation and tool dispatch are mixed together, which makes concurrency, error fallbacks, and permission filtering hard to add.
- Adding the `plan`, `think`, and `plan-act` modes tangles the control flow up with vendor SDK details.

`tiny-claw` solves this by turning the main loop into an orchestration layer that is neutral to both providers and tools.

## Design goals

- **Provider-neutral**: the main loop knows only the `LLMProvider` protocol and internal schemas.
- **Tool-neutral**: the main loop never runs concrete tool logic; it only calls `ToolExecutor`.
- **Clear modes**: `act`, `think`, `plan`, and `plan-act` each have an explicit tool policy.
- **Testable**: `FakeProvider` can script stable multi-turn responses.
- **Observable**: every request, response, tool call, and stop reason has a logging hook.
- **Recoverable**: session memory and plan files come from the session layer instead of being hard-coded into the main loop.

## Approach

`MainLoop.run()` takes a user request, a run mode, a maximum step count, and a `SessionRef`. It first asks the context layer to build the messages for the current turn, then decides from the mode whether to expose tools. When the model returns tool calls, the main loop hands them to `ToolExecutor` and appends each observation to the original message list as a `Role.TOOL` message.

```mermaid
sequenceDiagram
  participant User
  participant Loop as MainLoop
  participant Context as ContextBuilder
  participant Provider as LLMProvider
  participant Executor as ToolExecutor
  participant Memory as SessionMemory

  User->>Loop: prompt + mode + session
  Loop->>Memory: read_recent()
  Loop->>Context: build(prompt, memories, workdir)
  Loop->>Provider: complete(LLMRequest)
  Provider-->>Loop: assistant message
  alt has tool calls and tools allowed
    Loop->>Executor: run_tool_calls()
    Executor-->>Loop: tool observations
    Loop->>Provider: complete(messages + observations)
  else final answer
    Loop->>Memory: append last_prompt / last_response
  end
```

## Implementation

The core file is `src/tiny_claw/_internal/engine/main_loop.py`.

The run modes are:

```python
class RunMode(StrEnum):
    ACT = "act"
    PLAN = "plan"
    THINK = "think"
    PLAN_ACT = "plan-act"
```

The tool policy has just two values:

```python
class ToolPolicy(StrEnum):
    NONE = "none"
    AUTO = "auto"
```

Every dependency of `MainLoop` is an abstraction or an internal project protocol:

```python
@dataclass(frozen=True)
class MainLoop:
    provider: LLMProvider
    context_builder: ContextBuilder
    context_compactor: ContextCompactor
    memory: SessionMemoryStore
    tools: ToolRegistry
```

Before each model request, the main loop decides whether to expose tools based on the current phase:

```python
request_tool_definitions = (
    registered_tool_definitions if tool_policy is ToolPolicy.AUTO else ()
)
```

The provider request uses the project's internal `LLMRequest`, not a vendor SDK payload:

```python
response = self.provider.complete(
    LLMRequest(
        messages=compaction.messages,
        tools=request_tool_definitions,
        max_steps=max_steps,
        tool_choice=_to_tool_choice(tool_policy),
    )
)
```

This keeps every difference between OpenAI, Claude, and Echo inside the `provider/` directory.

## Usage

Users normally trigger the main loop from the CLI:

```bash
tiny-claw run "Explain the current project structure"
tiny-claw run --mode think "Analyze the problem first, without using tools"
tiny-claw run --mode plan "Generate a plan for this feature"
tiny-claw run --mode plan-act "Continue by executing the plan"
```

Which tools are exposed is controlled by configuration:

```bash
TINY_CLAW_ENABLED_TOOLS=read,edit tiny-claw run "Modify a paragraph in README"
```

Unless you explicitly enable write-capable tools, only `read` is enabled.

## Testing

The main loop is a good fit for `FakeProvider` tests, because a test can control exactly what the model returns on each turn:

```text
FakeProvider -> assistant tool_call(read)
ToolExecutor -> Role.TOOL observation
FakeProvider -> assistant final answer
```

Recommended checks:

```bash
uv run pytest tests/test_engine.py
uv run pytest tests/test_tool_executor.py
uv run mypy src
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

The most important trade-off in `MainLoop` is that it refuses to know everything. It doesn't read `.env`, because where configuration comes from is the job of `Settings` and `app.py`. It doesn't run tools directly, because tool concurrency, error fallbacks, and channel notifications belong to `ToolExecutor`. And it doesn't understand OpenAI or Claude SDK types, because translating to a vendor format is the provider's job.

Run modes are part of the boundary too. The `think` and `plan` phases hide tool definitions not just to save tokens, but to guarantee that the model can't get around the "analyze only" and "plan only" semantics. If the model returns tool calls anyway, the main loop's tool policy blocks them from running.

Context compaction also stays at the request-view level: `ContextCompactor` only changes the temporary message list sent to the provider and never modifies the original history held by the main loop. Finally, `max_steps` is a hard limit that stops the model and tools from looping forever when something goes wrong.

## Key takeaways

- `MainLoop` is the orchestration layer. It is neither the provider adapter layer nor the tool implementation layer.
- Internal schemas keep model-vendor differences inside the `provider/` directory.
- `FakeProvider` makes multi-turn agent behavior reliably testable.
- Keeping run modes separate from tool policy draws clearer lines between `act`, `think`, `plan`, and `plan-act`.

Continue in order with [03: Designing the Model Provider Adapter Layer](/en/2026/06/09/harness-agent/harness-agent-03-provider-adapter-layer/), which moves model-vendor differences out of the main loop entirely.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/02-模型无关-react-主循环.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
