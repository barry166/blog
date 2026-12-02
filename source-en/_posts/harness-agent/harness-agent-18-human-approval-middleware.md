---
title: "Building a Harness Agent from Scratch: Human Approval for High-Risk Tool Calls"
date: "2026-06-09 09:17:00"
description: "How HumanApprovalMiddleware pauses an agent run when high-risk tool arguments match a risk policy, so a human decides whether real side effects happen."
keywords:
  - human approval
  - HumanApprovalMiddleware
  - high-risk tools
  - Agent security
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
series_order: 18
tiny_claw_source: docs/tutorial/18-高危工具调用人工审批-middleware.md
permalink: /2026/06/09/harness-agent/harness-agent-18-human-approval-middleware/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [17. Runtime Tool Allowlist/Denylist Policy](/en/2026/06/09/harness-agent/harness-agent-17-tool-policy-allowlist-denylist/) | Next: [19. Pausing and Resuming Approval Checkpoints](/en/2026/06/09/harness-agent/harness-agent-19-approval-checkpoint-resume/)

## What this chapter covers

> Where this fits: Part 2, “Tools and the safety boundary,” where this chapter handles high-risk side effects by pausing the run and handing the decision to a human approver.

We build human-approval middleware for high-risk tool calls. When tool arguments match a risk policy, the middleware pauses the current run instead of executing the side effect.

By the end, you will see how risk assessment, approval records, suspended state, and the tool execution chain fit together.

## Overview

`tiny-claw` uses a generic `HumanApprovalMiddleware` to intercept high-risk tool calls and pause for a human decision before the real tool runs. This chapter is for AI agent framework developers, people who maintain security policies, and anyone wiring human approval into a tool chain. You will learn how high-risk rules are evaluated, how approval requests are persisted, and why Feishu is not a tool but only an adapter for approval notifications and replies.

## The problem

Once an AI agent has tools such as `bash`, `write`, and `edit`, it can cause real side effects. Models usually steer clear of obviously dangerous requests, but a well-engineered system cannot make the model's self-restraint its safety boundary.

Typical high-risk cases:

- Shell commands that delete files, force-reset Git, escalate privileges, or publish and deploy.
- Writing or editing `.env`, secret files, CI configuration, or lockfiles.
- A single edit that removes a large amount of content.

These operations are not always off-limits. Some tasks really do need to change a lockfile or run a release command. A better policy is to run low-risk calls directly and pause high-risk calls for human approval.

## Design goals

- **Generic approval**: the middleware is not tied to Feishu or to any particular UI.
- **Argument-level risk checks**: inspect commands and file paths, not just tool names.
- **No blocked process**: a high-risk call returns `suspended`, and the current run stops.
- **Persistent and resumable**: approvals and checkpoints are written to the state directory.
- **Fail closed**: a missing or expired checkpoint, an unexpected status, or mismatched arguments all reject execution.
- **Unchanged tool interface**: `Tool.run()` does not know approval exists.

## Approach

Human approval is a runtime middleware:

```mermaid
flowchart TD
  Call["Tool call"] --> Approval["HumanApprovalMiddleware"]
  Approval --> Policy["DefaultRiskPolicy.evaluate(ctx)"]
  Policy -->|allow| Next["next(ctx)"]
  Next --> Tool["Tool.run(input)"]
  Policy -->|deny| Denied["ToolExecutionResult.denied"]
  Policy -->|approval_required| Persist["Write approval + checkpoint"]
  Persist --> Notify["ApprovalRequester.request_approval"]
  Notify --> Suspended["ToolExecutionResult.suspended"]
```

`HumanApprovalMiddleware` owns only the generic approval flow:

1. Check whether this call already carries an approved approval ID.
2. If it does not, call `DefaultRiskPolicy.evaluate(ctx)`.
3. For a low-risk call, call `next(ctx)`.
4. If approval is required, write the approval and the checkpoint.
5. Send the approval request through `ApprovalRequester`.
6. Return `suspended` so the main loop stops the current run.

Feishu implements only the notification and command adapter. It is not in the tool registry and is never exposed to the model.

## Implementation

Key files:

- `src/tiny_claw/_internal/approval.py`
- `src/tiny_claw/_internal/tools/middleware.py`
- `src/tiny_claw/_internal/engine/main_loop.py`
- `src/tiny_claw/_internal/engine/tool_executor.py`
- `src/tiny_claw/_internal/app.py`

The risk-assessment entry point:

```python
@dataclass(frozen=True)
class DefaultRiskPolicy:
    approval_required_tools: tuple[str, ...] = ("bash", "write", "edit")

    def evaluate(self, ctx: ToolExecutionContext) -> RiskDecision:
        ...
```

High-risk `bash` rules cover:

- `rm` / `rmdir`
- `sudo`
- `git reset --hard`
- `git clean`
- `git push --force`
- `curl|wget ... | sh`
- `chmod` / `chown`
- `kill` / `pkill`
- `dd` / `mkfs`
- `deploy` / `publish` / `release`

High-risk file-modification rules cover:

- `.env`, `.env.local`, `.env.production`
- `pyproject.toml`
- `uv.lock`, `poetry.lock`
- `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`
- `.github/workflows/`, `.gitlab-ci`
- Paths containing `secret` or `key`
- An `edit` that deletes 20 or more lines at once

When approval is required, the middleware expects a `RunCheckpointDraft` in the context:

```python
draft = ctx.metadata.get(CHECKPOINT_DRAFT_METADATA_KEY)
if not isinstance(draft, RunCheckpointDraft):
    return ToolExecutionResult.denied(
        "Tool call requires human approval, but no recoverable checkpoint is available.",
        metadata={"error_type": "approval_checkpoint_missing"},
    )
```

This rule matters: never create an approval request that cannot be resumed.

Once the state is written, the middleware returns a suspension:

```python
return ToolExecutionResult.suspended(
    ToolSuspension(
        approval_id=approval.id,
        checkpoint_id=approval.checkpoint_id,
        reason="; ".join(approval.risk_reasons),
        content=content,
    )
)
```

`ToolExecutor` turns `suspended` into a tool observation that carries:

- `suspended=True`
- `error_type=tool_approval_required`
- `approval_id`
- `checkpoint_id`

When `MainLoop` sees a suspended result, it returns `stop_reason="approval_required"`.

## Usage

Enable the approval middleware:

```bash
TINY_CLAW_APPROVAL_PROVIDER=feishu \
TINY_CLAW_ENABLED_TOOLS=read,write,edit,bash \
uv run tiny-claw serve --host 0.0.0.0 --port 8000
```

Choose which tools require approval:

```bash
TINY_CLAW_APPROVAL_REQUIRED_TOOLS=bash,write,edit
```

Set the approval expiry:

```bash
TINY_CLAW_APPROVAL_TIMEOUT_SECONDS=3600
```

`TINY_CLAW_APPROVAL_PROVIDER` currently accepts:

```text
off, feishu
```

The setting answers two questions: should the generic `HumanApprovalMiddleware` be registered, and does the current entry point have a matching channel for approval notifications? It does not register a “Feishu approval tool.” The model should never see a tool called Feishu approval.

## Testing

Engine-level tests for the approval middleware:

```bash
uv run pytest tests/test_engine.py
```

Key coverage:

- A high-risk tool call returns `approval_required`.
- The real tool does not run after suspension.
- The approval and checkpoint are written to the state directory.
- After approval, the original frozen tool call runs.
- After rejection, a rejection observation is injected.
- After approval, the approval is consumed even if the tool fails, so it cannot run twice.

Configuration tests:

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

## Trade-offs and caveats

The approval middleware runs in a synchronous chain, but it never waits for a human to click or reply. "Synchronous" only means the tool-call chain consists of synchronous functions. As soon as approval is needed, the middleware returns `suspended` and the main loop stops.

The risk rules are v1 heuristics, not a full security sandbox. They catch high-risk intent and changes to sensitive files, but they do not replace operating-system permissions, container isolation, or code review.

`TINY_CLAW_APPROVAL_PROVIDER=feishu` does not give the system approval support on every platform. What exists today is approval through Feishu text commands. Interactive card buttons, a CLI approval command, and a Slack adapter are all unconfirmed or future extensions.

If the provider refuses on its own before producing a tool call, for example by replying that it cannot run `rm -rf`, the middleware never runs. That is not a middleware failure: the tool call simply never entered the execution chain.

## Key takeaways

- `HumanApprovalMiddleware` is a generic approval module, not Feishu-specific logic.
- `DefaultRiskPolicy` judges risk from both the tool name and its arguments.
- High-risk calls persist an approval and a checkpoint, then return `suspended`.
- The main loop never blocks waiting for a human; it stops the current run with `approval_required`.
- Feishu is only an adapter for approval notifications and replies, and it is not exposed to the model.

Next in the approval track: [19: Pausing and Resuming Approval Checkpoints](/en/2026/06/09/harness-agent/harness-agent-19-approval-checkpoint-resume/) shows how to safely continue the original run after a human decides.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/18-高危工具调用人工审批-middleware.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
