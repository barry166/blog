---
title: "Building a Harness Agent from Scratch: A Layered Python Agent CLI Framework"
date: "2026-06-09 09:00:00"
description: "How to build a layered Python agent CLI framework for tiny-claw that keeps clear boundaries between the entry point, application assembly, main loop, providers, tools, and state."
keywords:
  - Python Agent CLI
  - Harness Agent
  - tiny-claw
  - Agent framework
  - CLI architecture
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
series_order: 1
tiny_claw_source: docs/tutorial/01-分层-python-智能体-cli-框架.md
permalink: /2026/06/09/harness-agent/harness-agent-01-python-agent-cli-framework/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [00. From Black-Box Agent to Controllable Runtime](/en/2026/06/09/harness-agent/harness-agent-00-intro-black-box-agent-to-controllable-harness/) | Next: [02. The Provider-Neutral ReAct Main Loop](/en/2026/06/09/harness-agent/harness-agent-02-provider-neutral-react-main-loop/)

## What this chapter covers

> Where this fits: Part 1, "The basic runtime," where this chapter lays the foundation for the entire agent harness by setting up the CLI, application assembly, and private implementation boundaries.

This chapter builds the basic runtime skeleton of `tiny-claw`: a Python CLI framework that you launch with the `tiny-claw` command, that supports the `health`, `run`, and `serve` subcommands, and that already sets aside clear boundaries for the agent core.

By the end, the project is more than a command-line script that prints hello world. It has these foundations in place:

- A user can start an agent request with `tiny-claw run "..."`.
- The CLI, the HTTP service, and future external-platform entry points can all share one `Application`.
- Providers, tools, context, memory, and external integrations each have their own directory and responsibility.
- Later additions, such as OpenAI or Claude providers, `read` and `edit` tools, session memory, or Feishu callbacks, won't require tearing up the entry point or the main loop.

In short, the goal is to lay down an extensible foundation for the agent CLI first. The providers, tool system, Plan Mode, Feishu integration, and context compaction in later chapters are all built on top of it.

## Overview

When an agent CLI gets out of hand, the cause is rarely that the model isn't smart enough. More often, the entry point, model, tools, state, and external platforms slowly get tangled together. So the first step in `tiny-claw` is to establish a layered skeleton rather than pile on features. The entry point only accepts requests, the assembly layer only wires up dependencies, and the main loop only orchestrates. Providers, tools, context, and memory each stay inside their own boundaries. This article is for developers turning an agent prototype into a maintainable project.

After reading it, you'll understand why `tiny-claw` borrows the boundary idea behind the `cmd/internal` layout common in Go projects, and which dependency path to follow when you add a new model vendor, tool, or platform entry point.

## The problem

Many agent prototypes start as a single file. It parses command-line arguments, builds a system prompt, calls the model, runs tools, saves state, and prints the result to the terminal. At that stage the only goal is to prove the thing works, so a single file is a perfectly reasonable choice.

The real trouble starts in phase two, when the prototype begins to take the shape of a real product:

- Beyond the terminal, it now needs HTTP webhooks and Feishu events, and perhaps Slack or a web UI later.
- Local development needs an echo provider, while real use needs OpenAI or Claude.
- Tools grow from read-only access to writing files, making local edits, and running commands, and each of these carries a very different level of risk.
- Conversations need memory isolated per CLI session, per Feishu chat, and per workspace.
- Long-running tasks need plan files instead of relying on the model's short-term context alone.

If all of this keeps piling up in one layer, you end up with code that runs but that nobody dares to change. A small tweak can affect the CLI, model requests, tool permissions, and external-platform behavior all at once.

The core conviction behind `tiny-claw` is that an agent framework has to solve boundary problems first. You can swap models, add tools, and add entry points, but the control-flow boundaries must not collapse as features grow.

## Design goals

- **Thin entry points**: the CLI, HTTP, and Feishu entry points only translate an external request into an internal call.
- **Centralized assembly**: all runtime dependencies are created in `app.py`; lower-level modules never read environment variables on their own.
- **A stable main loop**: `MainLoop` only coordinates context, the provider, tools, memory, and stop conditions.
- **Vendor isolation**: differences between OpenAI, Claude, and Echo are contained in the provider adapter layer.
- **Controlled tools**: configuration, skills, and the main loop together decide which tools are exposed.
- **Isolated state**: the entry layer never touches sessions, memory, or plan files directly.
- **Testability**: core modules accept a fake provider, fake tools, and a temporary state directory.

## Approach

Think of `tiny-claw` as a pipeline that runs from external input to an agent run. Each layer answers only its own question:

- Entry layer: where did the request come from, and what are its arguments?
- Assembly layer: which dependencies does this run need?
- Orchestration layer: what does the model see this turn, what can it call, and how do the results feed into the next turn?
- Provider layer: how are internal messages translated into a request for a specific model vendor?
- Tool layer: how is a given capability executed safely?
- Session/memory layer: which conversation does this request belong to?
- Integration layer: how does an external-platform event become an agent run?

```mermaid
flowchart TD
  Entry["Entry layer<br/>CLI / HTTP / Feishu"] --> App["Assembly layer<br/>Application / app.py"]
  App --> Loop["Orchestration layer<br/>MainLoop"]

  Loop --> Context["Context layer<br/>ContextBuilder / Skills / Compactor"]
  Loop --> Provider["Provider layer<br/>LLMProvider"]
  Loop --> Executor["Tool execution layer<br/>ToolExecutor"]
  Loop --> Memory["State layer<br/>SessionMemoryStore"]

  App --> Session["SessionManager"]
  App --> Registry["ToolRegistry"]

  Provider --> OpenAI["OpenAI Adapter"]
  Provider --> Claude["Claude Adapter"]
  Provider --> Echo["Echo Adapter"]

  Executor --> Read["read"]
  Executor --> Write["write"]
  Executor --> Edit["edit"]
  Executor --> Bash["bash"]
```

What matters in this diagram is the direction of the arrows, not the number of nodes. The entry point calls the application, the application assembles the main loop, and the main loop depends on abstract protocols. Concrete SDKs and concrete tool implementations stay outside the boundary.

## Implementation

The project uses a `src/` layout and keeps implementation details under `_internal`. This boundary is deliberate: external users interact with the command entry point, while the internal modules are free to evolve with the framework.

```text
src/tiny_claw/
  __main__.py
  cli.py
  _internal/
    app.py
    context/
    engine/
    integrations/
    memory/
    provider/
    session/
    tools/
```

`cli.py` is a thin entry point. It parses `health`, `run`, and `serve`, then hands off to a handler. The entry layer never creates a provider, registers tools, or builds the full context.

```python
settings = Settings.from_env(...)
app = build_application(settings)
return handler(args, app)
```

`app.py` is the composition root. It assembles every runtime dependency in one place: the provider, `SessionManager`, `SessionMemoryStore`, `ToolRegistry`, and `MainLoop`.

```python
engine = MainLoop(
    provider=resolved_provider,
    context_builder=ContextBuilder(workdir=settings.workdir),
    context_compactor=ContextCompactor(...),
    memory=memory,
    tools=tools,
)
```

The immediate payoff: `MainLoop` doesn't need to know whether configuration came from `.env` or from system environment variables, or how `OpenAIProvider` gets initialized. Tests can skip the real model entirely and inject a fake provider.

The command entry point is declared in `pyproject.toml`:

```toml
[project.scripts]
tiny-claw = "tiny_claw.cli:main"
```

`__main__.py` provides the module entry point:

```bash
uv run python -m tiny_claw --help
```

## Usage

After installing the development dependencies, start by checking what the CLI offers:

```bash
uv sync --dev
uv run tiny-claw --help
uv run tiny-claw health
uv run python -m tiny_claw --help
```

Run against a real model:

```bash
OPENAI_API_KEY=<your-openai-api-key> uv run tiny-claw run "hello"
```

Offline smoke test:

```bash
TINY_CLAW_PROVIDER=echo uv run tiny-claw run "hello"
```

Start the unified HTTP event service:

```bash
uv run tiny-claw serve --host 0.0.0.0 --port 8000
```

If you just want to check the current configuration, provider, tools, and state directory:

```bash
uv run tiny-claw health
```

## Testing

Basic checks:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

CLI smoke tests:

```bash
uv run tiny-claw --help
uv run tiny-claw health
uv run python -m tiny_claw --help
```

Tests covering the framework skeleton:

- `tests/test_cli.py`: command parsing, help output, and mode arguments.
- `tests/test_app.py`: application assembly, provider injection, and tool registration.
- `tests/test_settings.py`: environment variables, `.env`, and default configuration.
- `tests/test_engine.py`: basic main-loop behavior and dependency-injection paths.

## Trade-offs and caveats

The first version of `tiny-claw` avoids heavyweight frameworks and deliberately sticks to the standard library plus a handful of explicit dependencies. The CLI uses `argparse`. That's not because Typer or Click are bad choices; the current requirements simply favor fewer dependencies, clear boundaries, and predictable behavior.

`_internal` isn't there for decoration. It signals that internal modules may change as the framework evolves, and that external users shouldn't treat them as a stable public API. The stable entry points are `tiny-claw`, `python -m tiny_claw`, and any interfaces that are explicitly exposed in the future.

Making `app.py` the only assembly layer is a key constraint of this architecture. Don't scatter environment-variable reads or global-object creation across tools, providers, and the engine. If you do, tests and external integrations get harder and harder to maintain.

`MainLoop` doesn't hold a global working directory. Each run gets its workdir from `SessionRef`, which lets CLI sessions, Feishu chats, and future external platforms follow the same isolation rules.

The project is CLI-first. The HTTP service is an event entry point, not a full web application framework. External platforms should reuse the same `Application` through adapters and channels instead of standing up a second agent runtime.

## Key takeaways

- The earlier an agent framework sets up its boundaries, the more smoothly it can absorb new tools, providers, and entry points later.
- `tiny-claw` splits the entry point, assembly, orchestration, providers, tools, context, and state management into separate layers.
- `app.py` is where dependencies come together and `MainLoop` is the core of the control flow, but neither one contains SDK-specific or tool-specific implementation details.
- `_internal` makes the private implementation boundary explicit and keeps external usage simple.
- The value of this skeleton isn't the number of directories. It's that every new capability has an obvious place to go.

Continue in order with [02: The Provider-Neutral ReAct Main Loop](/en/2026/06/09/harness-agent/harness-agent-02-provider-neutral-react-main-loop/), which takes the control-flow core of this skeleton apart.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/01-分层-python-智能体-cli-框架.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
