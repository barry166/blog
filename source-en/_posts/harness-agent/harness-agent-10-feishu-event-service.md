---
title: "Building a Harness Agent from Scratch: Feishu Event Service Integration"
date: "2026-06-09 09:09:00"
description: "How to route Feishu messages through a unified HTTP event service so the external platform runs on the same Application.run and MainLoop instead of a duplicated agent runtime."
keywords:
  - Feishu event service
  - Feishu Bot
  - Agent integration
  - HTTP Webhook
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
series_order: 10
tiny_claw_source: docs/tutorial/10-飞书事件服务.md
permalink: /2026/06/09/harness-agent/harness-agent-10-feishu-event-service/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [09. Designing a Resumable Plan Mode](/en/2026/06/09/harness-agent/harness-agent-09-resumable-plan-mode/) | Next: [11. Designing the Context Compactor](/en/2026/06/09/harness-agent/harness-agent-11-context-compactor/)

## What this chapter covers

> Where this fits: This chapter opens Part 4, “External integrations and approval recovery,” by establishing that Feishu is only an entry-point adapter and must never become a second agent runtime.

This chapter adds a Feishu callback endpoint to a unified HTTP event service. Feishu messages flow into the same `Application.run()` and `MainLoop` as everything else, instead of the external platform getting its own copy of the agent runtime.

By the end of this chapter, the system can:

- Start an HTTP service with `tiny-claw serve`.
- Expose `GET /health` and `POST /api/events/feishu`.
- Resolve each Feishu text message to its own session based on `chat_id`.
- Use `FeishuChannel` to send start, in-progress, tool-call, and final-reply messages during a run.
- Use the integration app for external platforms by default, and report a clear message when the OpenAI configuration is missing.

The central idea is that Feishu is an entry-point adapter, not a second agent implementation.

## Overview

The most common mistake when integrating an external platform is to write the platform adapter as yet another agent. `tiny-claw serve` provides a unified HTTP event service that currently supports a health check and Feishu event callbacks. This article shows how a Feishu webhook becomes a session-scoped agent request, and how a `Channel` sends run progress and the final reply back to the platform.

## The problem

Once an agent CLI works in the terminal, the next request is usually to connect it to an external platform such as Feishu, Slack, or a web UI. The easiest way to go wrong is to write separate agent logic for each platform.

That leads to several problems:

- The CLI and Feishu behave differently.
- The external platform bypasses the session, memory, tools, and provider configuration.
- Platform message-sending logic gets tangled up with the agent's main loop.
- When the provider configuration is missing, it is unclear what should fail at service startup and what should fail during event handling.

In `tiny-claw`, an external platform only supplies an adapter and a channel; the actual run still goes through `Application.run()`.

## Design goals

- **Single entry point**: the HTTP server is where external events come in.
- **Reuse the runtime**: Feishu does not implement its own agent loop.
- **Session isolation**: Feishu maps each `chat_id` to a session.
- **Visible progress**: a `Channel` emits start, thinking, tool-call, and completion events.
- **Graceful configuration fallback**: without an OpenAI key, the server still starts and replies with a clear error when a message arrives.
- **Extensibility**: future platforms such as Slack can follow the same integration-app approach.

## Approach

`server.py` creates the HTTP service, while `FeishuEventAdapter` and `FeishuChannel` handle the Feishu-specific logic.

```mermaid
sequenceDiagram
  participant Feishu
  participant Server as HTTP server
  participant Adapter as FeishuEventAdapter
  participant App as Application
  participant Loop as MainLoop
  participant Channel as FeishuChannel

  Feishu->>Server: POST /api/events/feishu
  Server->>Adapter: handle_webhook_request()
  Adapter->>Adapter: extract text + chat_id
  Adapter->>App: resolve_feishu_chat(chat_id)
  Adapter->>App: run(prompt, session, channel)
  App->>Loop: MainLoop.run()
  Loop->>Channel: on_start / on_tool_call / on_done
  Channel->>Feishu: send_text()
```

## Implementation

Key files:

- `src/tiny_claw/_internal/server.py`
- `src/tiny_claw/_internal/integrations/feishu/events.py`
- `src/tiny_claw/_internal/integrations/feishu/bot.py`
- `src/tiny_claw/_internal/engine/channel.py`
- `tests/test_feishu_integration.py`

HTTP routes:

```python
web_app.router.add_get("/health", _health)
web_app.router.add_post(config.feishu_event_path, _feishu_events)
```

The adapter is created only when Feishu is configured:

```python
if _is_feishu_configured(app.settings):
    integration_app = _build_optional_integration_app(app.settings)
    feishu_adapter = FeishuEventAdapter.from_settings(...)
```

Runs from external platforms use OpenAI by default:

```python
def build_integration_application(settings: Settings) -> Application:
    provider = OpenAIProvider(...)
    return build_application(settings, provider=provider)
```

When a Feishu message arrives, its session is resolved from the chat ID:

```python
session = self.app.session_manager.resolve_feishu_chat(message.chat_id)
```

The adapter then reuses `Application.run()`:

```python
self.app.run(
    prompt=text,
    max_steps=self.max_steps,
    mode=self.mode,
    session=session,
    channel=channel,
)
```

If the integration app is not configured, the adapter never enters `MainLoop`; it replies with a configuration error right away.

## Usage

Start the HTTP service:

```bash
uv run tiny-claw serve --host 0.0.0.0 --port 8000
```

Health check:

```bash
curl http://127.0.0.1:8000/health
```

Default endpoints:

```text
GET  /health
POST /api/events/feishu
```

Example Feishu configuration:

```bash
FEISHU_APP_ID=cli_xxx \
FEISHU_APP_SECRET=xxx \
FEISHU_VERIFICATION_TOKEN=xxx \
FEISHU_ENCRYPT_KEY=xxx \
OPENAI_API_KEY=<your-openai-api-key> \
uv run tiny-claw serve --host 0.0.0.0 --port 8000
```

If you have not set an Encrypt Key or Verification Token in the Feishu developer console, you can leave out the corresponding environment variable.

Use a custom callback path:

```bash
uv run tiny-claw serve --feishu-path /api/events/feishu-test
```

For local debugging, Feishu needs a public HTTPS URL, so use a tunneling tool to expose your local port.

## Testing

Feishu integration tests:

```bash
uv run pytest tests/test_feishu_integration.py
```

CLI help for the server command:

```bash
uv run tiny-claw serve --help
```

HTTP smoke test:

```bash
uv run tiny-claw serve --host 127.0.0.1 --port 8000
curl http://127.0.0.1:8000/health
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

The Feishu adapter does not build prompts, execute tools, or call the provider directly. Its only job is protocol translation: extract the text, resolve the chat session, create a channel, and hand the request to `Application.run()`. That is what lets the CLI and Feishu share a single agent runtime.

Feishu isolates context by `chat_id`, not `message_id`. A message is just one event in a conversation; the chat is the long-lived context boundary. The server still starts without an OpenAI key so that you can verify the HTTP service and platform configuration first; the actual runtime error is sent back to the user when a message arrives.

The channel only sends short progress updates and does not dump full internal logs into the chat window. An external platform is a user-facing surface, not a debugging console. Only Feishu is implemented today. Slack and other platforms are future extensions, and the extension points reserved in the integration app should not be described as finished platform support.

## Key takeaways

- Entry points for external platforms should reuse `Application` and `MainLoop` rather than duplicating agent logic.
- The Feishu adapter handles protocol translation, and `FeishuChannel` handles sending messages.
- The integration app gives external platforms a real provider by default.
- The HTTP service gives future event platforms a single place to plug in.

To continue in order, [11: Designing the Context Compactor](/en/2026/06/09/harness-agent/harness-agent-11-context-compactor/) returns to context engineering. To stay with external integrations, jump to [19: Pausing and Resuming Approval Checkpoints](/en/2026/06/09/harness-agent/harness-agent-19-approval-checkpoint-resume/).

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/10-飞书事件服务.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
