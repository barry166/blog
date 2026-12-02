---
title: "Building a Harness Agent from Scratch: Designing the Model Provider Adapter Layer"
date: "2026-06-09 09:02:00"
description: "A look at tiny-claw's model provider adapter layer and how a single internal protocol connects OpenAI, Claude, Echo, and FakeProvider."
keywords:
  - LLM Provider
  - OpenAI Adapter
  - Claude Adapter
  - Harness Agent
  - model adapter layer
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
series_order: 3
tiny_claw_source: docs/tutorial/03-模型-provider-适配层.md
permalink: /2026/06/09/harness-agent/harness-agent-03-provider-adapter-layer/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [02. The Provider-Neutral ReAct Main Loop](/en/2026/06/09/harness-agent/harness-agent-02-provider-neutral-react-main-loop/) | Next: [04. A Controlled-by-Default Tool System](/en/2026/06/09/harness-agent/harness-agent-04-controlled-tool-system/)

## What this chapter covers

> Where this fits: Part 1, "The basic runtime," with a focus on the model integration layer, where providers isolate differences in vendor SDKs and message formats.

This chapter implements the model provider adapter layer in `tiny-claw`, which lets OpenAI, Claude, and the local Echo provider all plug into the agent main loop through the same internal protocol.

By the end of this chapter, the system can do the following:

- Run real model requests through the OpenAI provider by default.
- Switch to the Claude/Anthropic provider through configuration.
- Enable the Echo provider explicitly for offline smoke tests.
- `MainLoop` knows only `LLMProvider.complete()` and has no direct dependency on any vendor SDK.
- Each provider converts the internal `Message`, `ToolDefinition`, and `ToolCall` types into vendor requests, and converts vendor responses back.

The key goal is to build a protocol translation layer. The internal schema is the framework's stable language; OpenAI and Claude are just different dialects.

## Overview

The model integration layer shouldn't let vendor differences leak into the agent main loop. `tiny-claw` uses a provider adapter layer to support OpenAI, Claude, and a local Echo provider at the same time, and keeps all the differences inside the `provider/` directory. This article shows how the engine works only with a uniform `LLMRequest`, `LLMResponse`, and internal message schema, while still supporting both real-model runs and offline development.

## The problem

Model vendors don't share the same API shape. Message formats, tool-call formats, stop reasons, SDK initialization, and error types can all differ. If the main loop uses a vendor SDK directly, several problems follow:

- Adding a provider means changing the main loop.
- Conversions for tool definitions and tool calls end up scattered across modules.
- Tests with fakes can't easily exercise the real execution path.
- Offline development requires an API key, which gets in the way of quick smoke tests.

That's why you need a provider adapter layer that translates each vendor API into one internal protocol.

## Design goals

- **One protocol**: the engine knows only `LLMProvider.complete()`.
- **Vendor isolation**: OpenAI and Claude SDK details never reach the engine.
- **Tool-call compatibility**: providers convert between internal tool definitions and vendor payloads in both directions.
- **Works offline**: the Echo provider supports local smoke tests.
- **Clear configuration**: `TINY_CLAW_PROVIDER` and the API keys select the runtime.
- **Testable**: any provider can be swapped for a fake provider.

## Approach

The provider layer lives in `src/tiny_claw/_internal/provider/`. `base.py` defines the provider-neutral protocol, and each concrete provider translates between the internal schema and the vendor's request format.

```mermaid
flowchart LR
  Engine["MainLoop"] --> Req["LLMRequest<br/>internal protocol"]
  Req --> Provider["LLMProvider.complete()"]
  Provider --> OpenAI["OpenAI Adapter"]
  Provider --> Claude["Claude Adapter"]
  Provider --> Echo["Echo Adapter"]
  OpenAI --> Resp["LLMResponse<br/>internal protocol"]
  Claude --> Resp
  Echo --> Resp
  Resp --> Engine
```

## Implementation

Key files:

- `src/tiny_claw/_internal/provider/base.py`
- `src/tiny_claw/_internal/provider/openai.py`
- `src/tiny_claw/_internal/provider/claude.py`
- `src/tiny_claw/_internal/provider/echo.py`
- `src/tiny_claw/_internal/settings.py`
- `src/tiny_claw/_internal/app.py`

`app.py` creates the provider based on configuration:

```python
def _build_provider(settings: Settings) -> LLMProvider:
    if settings.provider_name == "echo":
        return EchoProvider(model=settings.model)
    if settings.provider_name == "openai":
        return OpenAIProvider(...)
    if settings.provider_name in {"claude", "anthropic"}:
        return ClaudeProvider(...)
```

OpenAI is the default provider:

```python
provider_name: str = "openai"
model: str = DEFAULT_OPENAI_MODEL
```

The Echo provider is still available for smoke tests that need neither a network connection nor an API key.

## Usage

Default (OpenAI):

```bash
OPENAI_API_KEY=<your-openai-api-key> uv run tiny-claw run "hello"
```

With an OpenAI-compatible base URL:

```bash
OPENAI_API_KEY=<your-openai-api-key> \
OPENAI_BASE_URL=https://example.test/v1 \
uv run tiny-claw run "hello"
```

Claude:

```bash
TINY_CLAW_PROVIDER=claude \
ANTHROPIC_API_KEY=<your-anthropic-api-key> \
uv run tiny-claw run "hello"
```

Offline with Echo:

```bash
TINY_CLAW_PROVIDER=echo uv run tiny-claw health
TINY_CLAW_PROVIDER=echo uv run tiny-claw run "hello"
```

Common settings:

```text
TINY_CLAW_PROVIDER=openai|claude|anthropic|echo
TINY_CLAW_MODEL=<model-name>
TINY_CLAW_MAX_TOKENS=1024
OPENAI_API_KEY / OPENAI_KEY
OPENAI_BASE_URL
ANTHROPIC_API_KEY / CLAUDE_KEY
```

## Testing

Provider tests:

```bash
uv run pytest tests/test_provider_openai.py
uv run pytest tests/test_provider_claude.py
uv run pytest tests/test_app.py
uv run pytest tests/test_settings.py
```

Live tests depend on network access and API quota, so they're best run manually on your own machine:

```bash
OPENAI_API_KEY=<your-openai-api-key> uv run pytest tests/test_provider_openai_live.py
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

OpenAI is the default provider so that the first CLI run feels like a real agent instead of returning an echo template. The Echo provider is still there, but you have to enable it explicitly. Its value lies in offline smoke tests and quick checks in environments without an API key.

A provider does exactly one thing: translate the internal protocol into a vendor request, then translate the vendor response back into the internal protocol. It doesn't decide tool permissions, read session memory, or change main-loop state. That's what guarantees that supporting a new model vendor means adding an adapter, not rewriting the engine.

Configuration loading uses fill-in-the-gaps semantics. The `.env` in the source root, the `.env` in the current directory, and system environment variables are applied in that order to fill in missing values, and none of them overwrites a value that has already been loaded. This gives up a little override flexibility in exchange for more predictable behavior when the CLI is installed globally. Live tests deserve separate treatment: they prove that the real SDK path works, but they shouldn't run unconditionally in every CI pipeline.

## Key takeaways

- The provider adapter layer keeps model-vendor differences from leaking into the agent main loop.
- OpenAI, Claude, and Echo all share the same internal message protocol.
- The Echo provider keeps offline development and smoke testing possible.
- When you add a model vendor, add a provider adapter first rather than modifying the engine.

Continue in order with [04: A Controlled-by-Default Tool System](/en/2026/06/09/harness-agent/harness-agent-04-controlled-tool-system/), which keeps permission boundaries in place as the model goes from "can answer" to "can act."

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/03-模型-provider-适配层.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
