---
title: "Building a Harness Agent from Scratch: Pausing and Resuming Approval Checkpoints"
date: "2026-06-09 09:18:00"
description: "How approval checkpoints pause and resume a run: persist the original messages, pending tool call, and run parameters, then continue after a human decision while failing closed."
keywords:
  - approval checkpoint
  - pause and resume
  - Agent approval
  - state persistence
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
series_order: 19
tiny_claw_source: docs/tutorial/19-审批-checkpoint-暂停恢复.md
permalink: /2026/06/09/harness-agent/harness-agent-19-approval-checkpoint-resume/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [18. Human Approval for High-Risk Tool Calls](/en/2026/06/09/harness-agent/harness-agent-18-human-approval-middleware/) | Next: [20. Designing a Feishu Approval Adapter](/en/2026/06/09/harness-agent/harness-agent-20-feishu-approval-adapter/)

## What this chapter covers

> Where this fits: Part 4, “External integrations and approval recovery,” and this chapter is its core: approval must never block while it waits, so the run's resumable state has to live in a checkpoint.

We build pause and resume for approvals. The original messages, the pending tool call, and the run parameters are persisted so that the run can safely continue once a human decides.

By the end, you will understand why approval must not block while waiting and how the resume path fails closed.

## Overview

When a high-risk tool call is intercepted, `tiny-claw` uses a persisted approval and checkpoint to resume the original run. This chapter is for developers working on the agent main loop, people who maintain state management, and anyone implementing resume after human approval. You will learn why the process must not block for approval, what a checkpoint stores, and how resume fails closed.

## The problem

The hard part of approving high-risk tools is not sending an approval message. It is continuing safely and correctly once the decision comes back.

Suspending the process while it waits for a human has several problems:

- An HTTP request or Feishu event handler cannot hold a thread for a long time.
- Approval state disappears when the process restarts.
- Approvals across multiple users, chats, and sessions are easy to mix up.
- After approval, the system must run the original tool call, not ask the model to generate a new one that might differ.

So the approval flow needs to pause, persist, and resume rather than block synchronously.

## Design goals

- **Non-blocking**: a high-risk call pauses the current run immediately and frees the request thread.
- **Resumable**: resume can recover the original messages, pending tool call, and run parameters.
- **Frozen original call**: after approval, the system runs exactly the tool call that was approved.
- **Session isolation**: approvals and checkpoints are bound to a session key.
- **Fail closed**: a cross-session request, expiry, duplicate approval, or hash mismatch all reject execution.
- **The conversation continues**: a rejection is also returned to the model as a tool observation so it can respond.

## Approach

The approval pause-and-resume flow:

```mermaid
sequenceDiagram
  participant Loop as MainLoop
  participant Middleware as HumanApprovalMiddleware
  participant Store as File stores
  participant User as Human
  participant App as Application
  participant Resume as ApprovalResumeRunner
  participant Tool as Tool
  participant Provider as Provider

  Loop->>Middleware: tool call + RunCheckpointDraft
  Middleware->>Store: write checkpoint
  Middleware->>Store: write approval
  Middleware-->>Loop: suspended
  Loop-->>User: approval_required
  User->>App: approve/reject approval_id
  App->>Store: validate approval
  App->>Resume: resume approved/rejected
  Resume->>Store: read checkpoint
  Resume->>Tool: execute original pending tool call
  Resume->>Provider: continue with tool observation
```

The state directory layout:

```text
state_dir/
  sessions/
    <session-key>/
      approvals/
        <approval-id>.json
      checkpoints/
        <checkpoint-id>.json
```

## Implementation

Key files:

- `src/tiny_claw/_internal/approval.py`
- `src/tiny_claw/_internal/engine/approval_resume.py`
- `src/tiny_claw/_internal/engine/main_loop.py`
- `src/tiny_claw/_internal/app.py`
- `tests/test_engine.py`

An approval is an `ApprovalRecord` with these fields:

- `id`
- `session_key`
- `session_source`
- `session_external_id`
- `tool_call_id`
- `tool_name`
- `arguments`
- `tool_call_hash`
- `risk_reasons`
- `checkpoint_id`
- `status`
- `created_at`
- `expires_at`

A checkpoint is a `RunCheckpoint`, which holds everything needed to restore the main loop:

- Run mode, prompt, step, max_steps, phase, tool_policy, and provider
- The current plan-act TODO state
- Visible tool names
- The messages so far
- Pending tool calls
- The pending index

Before pausing, `MainLoop` creates a `RunCheckpointDraft` and hands it to the tool executor through `context_metadata`:

```python
context_metadata={
    CHECKPOINT_DRAFT_METADATA_KEY: draft,
    "approval_requester": resolved_channel,
}
```

`HumanApprovalMiddleware` turns the draft into a real checkpoint and then creates the approval.

Resume starts in the application layer:

```python
app.resume_approval(
    approval_id=...,
    decision="approve",
    session=session,
)
```

The application layer checks first:

- Does the approval exist?
- Does it belong to the current session?
- Is it still `pending`?
- Has it expired?

Only if all checks pass does it call `MainLoop.resume_approved_approval(...)` or `MainLoop.resume_rejected_approval(...)`.

On approval, `ApprovalResumeRunner` reads the checkpoint and runs the original pending tool call:

```python
batch = tool_executor.run_tool_batch(
    (pending_call,),
    session=session,
    workdir=session.workdir,
    context_metadata={APPROVAL_METADATA_KEY: approval.id},
)
```

`APPROVAL_METADATA_KEY` sends `HumanApprovalMiddleware` down the approved-execution path, where it also verifies the tool call hash to make sure the arguments were not swapped during resume.

On rejection, no real tool runs. The runner builds a rejected tool observation and lets the provider continue to a final reply.

## Usage

End users trigger resume with Feishu commands:

```text
/approve <approval-id>
/reject <approval-id> reason
```

Internal application code can call the entry point directly:

```python
result = app.resume_approval(
    approval_id=approval_id,
    decision="approve",
    session=session,
)
```

When a run pauses for approval, its `RunResult` includes:

```python
RunResult(
    stop_reason="approval_required",
    approval_id="...",
    checkpoint_id="...",
)
```

You can inspect the persisted records in the state directory:

```bash
find "$TINY_CLAW_STATE_DIR/sessions" -path '*/approvals/*.json' -print
find "$TINY_CLAW_STATE_DIR/sessions" -path '*/checkpoints/*.json' -print
```

Note that the project has no standalone CLI subcommand for approve/reject. The only user-facing resume entry point shipped so far is the Feishu text command; inside the program, the entry point is `Application.resume_approval(...)`.

## Testing

Approval-resume tests live mostly in `tests/test_engine.py`:

```bash
uv run pytest tests/test_engine.py
```

Key tests:

- `test_main_loop_suspends_high_risk_tool_for_approval`
- `test_main_loop_resumes_approved_high_risk_tool`
- `test_main_loop_consumes_approval_after_approved_tool_error`
- `test_main_loop_resumes_rejected_high_risk_tool_as_observation`

Feishu command routing tests:

```bash
uv run pytest tests/test_feishu_integration.py
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

The key trade-off in pause-and-resume is never blocking the process. That lets the HTTP service, Feishu callbacks, and CLI runs share one approval mechanism instead of each entry point needing its own waiting logic.

After approval, the system runs the original tool call frozen in the checkpoint and does not ask the model again, which reduces the risk of argument drift. Only after resuming does it pass the tool observation to the provider, so the model can explain the result or suggest a next step.

A consumed approval cannot be used again. Even if the tool returns an error, the approval is marked consumed, so a user or platform that replays the same approval ID cannot trigger the side effect twice.

The current implementation verifies the session and the tool call hash. Finer-grained checks on the chat user's identity, an approver allowlist, and audit-log export are possible future features that have not been confirmed.

## Key takeaways

- Human approval should pause and persist, not block and wait.
- The approval holds the decision state; the checkpoint holds the context needed to restore the main loop.
- Approval runs the original frozen tool call.
- Rejection injects a rejected observation so the model can keep responding.
- The resume path fails closed, preventing cross-session, expired, or replayed execution.

Next in the approval track: [20: Designing a Feishu Approval Adapter](/en/2026/06/09/harness-agent/harness-agent-20-feishu-approval-adapter/) connects the generic approval flow to a real chat platform.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/19-审批-checkpoint-暂停恢复.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
