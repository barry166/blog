---
title: "Building a Harness Agent from Scratch: Designing a Feishu Approval Adapter"
date: "2026-06-09 09:19:00"
description: "How a Feishu approval adapter plugs approval notifications and the approve and reject commands into the generic approval flow, while the tool system stays free of any platform SDK."
keywords:
  - Feishu approval
  - Feishu Adapter
  - Agent approval flow
  - external integration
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
series_order: 20
tiny_claw_source: docs/tutorial/20-飞书审批-adapter.md
permalink: /2026/06/09/harness-agent/harness-agent-20-feishu-approval-adapter/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [19. Pausing and Resuming Approval Checkpoints](/en/2026/06/09/harness-agent/harness-agent-19-approval-checkpoint-resume/) | Next: [21. Testing and Verifying Approval Flows](/en/2026/06/09/harness-agent/harness-agent-21-approval-flow-testing/)

## What this chapter covers

> Where this fits: Part 4, “External integrations and approval recovery,” where this chapter shows that Feishu is a platform adapter in the approval system, not a tool the model can see.

We build the Feishu approval adapter. It connects approval notifications and the `/approve` / `/reject` commands to the generic approval flow, while the tool system stays independent of the platform SDK.

By the end, you will understand why Feishu is an external adapter rather than a model-visible tool.

## Overview

`tiny-claw` plugs Feishu into the human approval flow while keeping the tool system decoupled from external platforms. This chapter is for people who maintain external integrations, developers building agent platforms, and anyone who wants to approve high-risk operations from a chat app. You will learn where the responsibilities of `FeishuChannel.request_approval(...)`, `/approve`, and `/reject` begin and end, and why Feishu should not be registered as a model-visible tool.

## The problem

When a high-risk tool call needs human approval, the obvious idea is to "build a Feishu approval tool." It looks straightforward, but it muddles the boundaries:

- The model sees a platform approval tool and might call it on its own.
- The tool system takes a dependency on the Feishu SDK.
- Supporting Slack, a web UI, or CLI approval later means changing the tool chain.
- An approval reply is an external event, not a tool call the model initiates.

A cleaner design keeps the approval logic in the generic `HumanApprovalMiddleware` and gives Feishu just two jobs:

1. When an approval request comes in, send a message to the right chat.
2. When an `/approve` or `/reject` command comes in, call the application's resume API.

In other words, Feishu is an adapter, not a tool.

## Design goals

- **Platform-independent**: the approval middleware does not depend on Feishu.
- **Hidden from the model**: Feishu approval is not a model-visible tool.
- **Reuse session isolation**: resume the matching session by Feishu `chat_id`.
- **Simple commands**: v1 uses text commands and does not rely on interactive cards.
- **Async-friendly**: Feishu event handling does not block the main event loop.
- **Testable**: a fake sender and a fake SDK channel verify messages and routing.

## Approach

Feishu approval has two paths:

```mermaid
flowchart TD
  Middleware["HumanApprovalMiddleware"] --> Requester["ApprovalRequester"]
  Requester --> Channel["FeishuChannel.request_approval"]
  Channel --> Feishu["Feishu message"]

  FeishuCommand["/approve or /reject"] --> Adapter["FeishuEventAdapter"]
  Adapter --> Parser["parse_approval_command"]
  Parser --> App["Application.resume_approval"]
  App --> Runner["ApprovalResumeRunner"]
```

To send approval messages, `MainLoop` puts the current channel into the tool context metadata:

```python
context_metadata={
    CHECKPOINT_DRAFT_METADATA_KEY: draft,
    "approval_requester": resolved_channel,
}
```

If the current channel is a `FeishuChannel`, it satisfies the `ApprovalRequester` protocol and can send the approval message.

When an approval command arrives, the Feishu event adapter skips the normal `Application.run()` and goes straight to `Application.resume_approval(...)`.

## Implementation

Key files:

- `src/tiny_claw/_internal/integrations/feishu/bot.py`
- `src/tiny_claw/_internal/integrations/feishu/events.py`
- `src/tiny_claw/_internal/app.py`
- `src/tiny_claw/_internal/approval.py`
- `tests/test_feishu_integration.py`

`FeishuChannel` is both the channel for run progress and the approval requester:

```python
@dataclass(frozen=True)
class FeishuChannel(Channel):
    sender: FeishuMessageSender | None = None

    def request_approval(self, request: ApprovalRequest) -> ApprovalDispatchResult:
        ...
```

An approval message contains:

- `approval_id`
- The session's display name
- The workdir
- The tool name
- The risk reasons
- The expiry time
- Example `/approve` and `/reject` commands

A regular expression parses the commands:

```python
APPROVAL_COMMAND_PATTERN = re.compile(
    r"^/(?P<command>approve|reject)\s+(?P<approval_id>[A-Za-z0-9_-]+)(?:\s+(?P<reason>.*))?$",
    re.I,
)
```

`FeishuEventAdapter._on_message(...)` first checks whether the message is an approval command:

```python
approval_command = parse_approval_command(text)
if approval_command is not None:
    asyncio.create_task(
        asyncio.to_thread(
            self._resume_approval_command,
            command=approval_command,
            session=session,
            channel=channel,
        )
    )
    return
```

Only messages that are not approval commands start a normal agent run:

```python
self.app.run(
    prompt=text,
    max_steps=self.max_steps,
    mode=self.mode,
    session=session,
    channel=channel,
)
```

The resume result is posted as a reply to the original message:

```python
channel._send("\n".join(lines), reply=True)
```

## Usage

Start the Feishu event service with approval enabled:

```bash
TINY_CLAW_APPROVAL_PROVIDER=feishu \
TINY_CLAW_ENABLED_TOOLS=read,write,edit,bash \
FEISHU_APP_ID=cli_xxx \
FEISHU_APP_SECRET=xxx \
OPENAI_API_KEY=<your-openai-api-key> \
uv run tiny-claw serve --host 0.0.0.0 --port 8000
```

Default callback path:

```text
POST /api/events/feishu
```

Custom path:

```bash
uv run tiny-claw serve --feishu-path /api/events/feishu-test
```

When a high-risk tool call is intercepted, Feishu receives a command hint like the one below. The bot sends these lines in Chinese; they read "Approve: …" and "Reject: … reason":

```text
批准：/approve <approval-id>
拒绝：/reject <approval-id> 原因
```

To approve:

```text
/approve abc123
```

To reject:

```text
/reject abc123 The agent should not modify this file
```

## Testing

Feishu approval adapter tests:

```bash
uv run pytest tests/test_feishu_integration.py
```

Key coverage:

- `FeishuChannel.request_approval(...)` sends an approval message.
- `parse_approval_command(...)` parses both approve and reject.
- Approval commands are routed to `Application.resume_approval(...)`.
- Ordinary messages still go to `Application.run(...)`.

Server help and an HTTP smoke test:

```bash
uv run tiny-claw serve --help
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

Feishu approval v1 uses text commands, not interactive card buttons. Text commands are easier to test and avoid handling a separate button-callback protocol. Interactive cards can come later as an adapter enhancement, but they should not change the `HumanApprovalMiddleware` interface.

`TINY_CLAW_APPROVAL_PROVIDER=feishu` does not mean "register Feishu as a tool." It turns on the generic approval middleware and lets the Feishu channel deliver approval notifications from the entry points where it exists. If you run from the CLI with `feishu` set but there is no Feishu channel, approval requests are still persisted; whether a notification is delivered depends on whether the current entry point provides a requester.

Approval commands resolve the session from the current Feishu chat. Using an approval ID from a different chat is rejected by `Application.resume_approval(...)`, because each approval is bound to a session key.

There is currently no approver allowlist, no admin permission check, and no signed confirmation for interactive cards. A production deployment that needs stronger organization-level approval control should add identity checks in the Feishu adapter or in the application's resume entry point.

## Key takeaways

- Feishu is an approval adapter, not a model-visible tool.
- Approval messages are sent by `FeishuChannel.request_approval(...)`.
- The `/approve` and `/reject` commands go through `Application.resume_approval(...)`.
- Ordinary Feishu text messages still go through `Application.run(...)`.
- Platform-specific code stays in the integration layer, so the approval core remains generic.

Next in the approval track: [21: Testing and Verifying Approval Flows](/en/2026/06/09/harness-agent/harness-agent-21-approval-flow-testing/) turns this cross-module path into behavior you can prove.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/20-飞书审批-adapter.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
