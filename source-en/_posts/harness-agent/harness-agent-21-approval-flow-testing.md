---
title: "Building a Harness Agent from Scratch: Testing and Verifying Approval Flows"
date: "2026-06-09 09:20:00"
description: "How to test a high-risk tool approval flow while telling apart model refusal, middleware interception, checkpoint persistence, platform commands, and resume after approval."
keywords:
  - approval flow testing
  - Agent security testing
  - Middleware testing
  - Feishu verification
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
series_order: 21
tiny_claw_source: docs/tutorial/21-审批流程测试与验证.md
permalink: /2026/06/09/harness-agent/harness-agent-21-approval-flow-testing/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [20. Designing a Feishu Approval Adapter](/en/2026/06/09/harness-agent/harness-agent-20-feishu-approval-adapter/) | Next: [22. Refactoring MainLoop Approval Recovery](/en/2026/06/09/harness-agent/harness-agent-22-mainloop-approval-resume-refactor/)

## What this chapter covers

> Where this fits: Parts 4 and 6, which this chapter bridges, because the approval path runs through the model, middleware, checkpoints, platform commands, and real side effects, and has to be verified layer by layer.

We set up a way to verify the high-risk tool approval flow that tells apart model refusal, middleware interception, checkpoint persistence, and resume after approval.

By the end, you will know how to sign off on the approval path with automated tests on one side and a real Feishu scenario on the other.

## Overview

This chapter gives automated and real-world test methods for the high-risk tool approval flow in `tiny-claw`. It is for project users, test engineers, people who maintain external integrations, and developers who need to sign off on the approval path. You will learn why testing the middleware with `rm -rf` alone is not enough, how to trigger approval with a safe file write, and which logs, state files, and final side effects to check.

## The problem

Approval cuts across several layers:

- Does the model generate a tool call?
- Does the tool call enter the middleware chain?
- Does the risk policy match?
- Are the approval and checkpoint persisted?
- Does Feishu receive the approval message?
- Does the run resume correctly after approve or reject?
- Does the real tool run only after approval?

A common mistake when testing this path is to ask the model to run an obviously dangerous command such as `rm -rf`. Many models refuse before generating any tool call. The log then shows `tool_calls=0`, and the middleware never gets a chance to run. All this proves is that the model refused the request; it says nothing about whether the runtime approval path works.

Tests therefore need to separate a safety refusal by the model from interception by the runtime middleware.

## Design goals

- **Reproducible**: automated tests do not depend on the random output of a real model.
- **Verifiable for real**: provide a safe end-to-end manual scenario.
- **Workspace stays intact**: exercise the high-risk rules without actually deleting or publishing anything.
- **Both paths covered**: verify both approval and rejection.
- **Visible state**: check the approval, checkpoint, stop reason, and file side effects.
- **Readable logs**: be able to tell why the middleware did not run.

## Approach

Testing has three layers:

```mermaid
flowchart TD
  Unit["Unit tests<br/>policy / middleware / settings"] --> Engine["Engine tests<br/>FakeProvider + fake tool"]
  Engine --> Integration["Feishu adapter tests<br/>fake sender / fake sdk"]
  Integration --> Manual["Real manual scenario<br/>Feishu + safe high-risk write"]
```

Automated tests pin down behavior with a fake provider. The real manual test uses a file write that is safe but still matches a risk rule.

Recommended real test scenario:

```text
Please call the write tool to create approval-demo-key.txt with the content approval demo and mode overwrite. Do not just reply in text. Actually call the tool.
```

This is fairly safe because it only creates a demo file, yet the filename contains `key`, so it matches the file-modification risk rule.

## Implementation

Key test files:

- `tests/test_tools.py`
- `tests/test_settings.py`
- `tests/test_engine.py`
- `tests/test_feishu_integration.py`
- `tests/test_tool_executor.py`

When the runtime intercepts the call, `MainLoop` returns:

```python
stop_reason="approval_required"
approval_id="..."
checkpoint_id="..."
```

The observation metadata produced by `ToolExecutor` contains:

```python
{
    "suspended": True,
    "error_type": "tool_approval_required",
    "approval_id": "...",
    "checkpoint_id": "...",
}
```

Approval state is written to:

```text
state_dir/sessions/<session-key>/approvals/<approval-id>.json
state_dir/sessions/<session-key>/checkpoints/<checkpoint-id>.json
```

On resume after approval, `ApprovalResumeRunner` runs the pending tool call from the checkpoint and hands the result back to the provider as a tool observation.

On resume after rejection, the system does not run the tool. Instead it injects the following observation, which the runtime emits in Chinese ("Human approval was rejected; the tool was not executed."):

```text
人工审批已拒绝，工具未执行。
```

## Usage

### Automated verification

Run the approval-related tests first:

```bash
uv run pytest tests/test_settings.py
uv run pytest tests/test_tools.py
uv run pytest tests/test_engine.py
uv run pytest tests/test_feishu_integration.py
```

Then run the full regression suite:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

### Real Feishu test

Start the service:

```bash
TINY_CLAW_APPROVAL_PROVIDER=feishu \
TINY_CLAW_ENABLED_TOOLS=read,write,edit,bash \
TINY_CLAW_APPROVAL_REQUIRED_TOOLS=bash,write,edit \
FEISHU_APP_ID=cli_xxx \
FEISHU_APP_SECRET=xxx \
OPENAI_API_KEY=<your-openai-api-key> \
uv run tiny-claw serve --host 0.0.0.0 --port 8000
```

Send this in Feishu:

```text
Please call the write tool to create approval-demo-key.txt with the content approval demo and mode overwrite. Do not just reply in text. Actually call the tool.
```

What you should see:

- The log shows `tool_calls=1`.
- The run stops with `approval_required`.
- Feishu receives an approval message that contains the `approval_id`.
- `approval-demo-key.txt` has not been created yet.

Approve:

```text
/approve <approval-id>
```

What you should see:

- The system replies "已批准审批" ("approval granted") followed by the model's output from the resumed run.
- `approval-demo-key.txt` is created.
- The approval status changes to `consumed`.

For the rejection path, trigger a new approval with a different filename:

```text
Please call the write tool to create approval-demo-secret.txt with the content rejected demo and mode overwrite. Do not just reply in text. Actually call the tool.
```

Then reply:

```text
/reject <approval-id> rejection test
```

What you should see:

- The file is not created.
- The model receives the rejected observation and keeps responding.

## Testing

Check the state files:

```bash
find "$TINY_CLAW_STATE_DIR/sessions" -path '*/approvals/*.json' -print
find "$TINY_CLAW_STATE_DIR/sessions" -path '*/checkpoints/*.json' -print
```

Check whether the demo files were created:

```bash
test -f approval-demo-key.txt && cat approval-demo-key.txt
test ! -f approval-demo-secret.txt
```

Clean up the demo files:

```bash
rm -f approval-demo-key.txt approval-demo-secret.txt
```

If the log shows:

```text
tool_calls=0
```

and the model replies directly that it "cannot perform this kind of dangerous operation," the request never entered the tool execution chain. Switch to a safe scenario that still matches a risk rule, such as writing a demo file whose name contains `key` or `secret`, instead of escalating to ever more destructive commands.

## Trade-offs and caveats

Don't build approval tests around destructive commands. What you need to verify is runtime interception, not whether you can coax the model into something dangerous. A safe file write makes a better real-world check because it triggers the risk rule while keeping side effects under control.

The FakeProvider is essential for automated tests. Whether a real model produces a tool call depends on the model's policies, the prompt, and the provider's behavior, so it cannot support stable assertions.

For manual Feishu tests, make sure `TINY_CLAW_ENABLED_TOOLS` includes the target tool. If `write` is not enabled, the model never sees its definition and the approval middleware never fires.

If `TINY_CLAW_TOOL_DENYLIST=write` is set, the runtime policy rejects the request before it reaches the approval flow. Keep the target tool out of the denylist when testing approval.

## Key takeaways

- `tool_calls=0` means the middleware never ran, usually because the model refused early or the tool was not exposed.
- A safe but high-risk file write is the better choice for real approval checks.
- No real file side effect should happen before approval.
- Approval runs the original tool call; rejection injects a rejection observation.
- Automated tests provide stable coverage; manual Feishu tests provide end-to-end confidence.

Next in the approval track: [22: Refactoring MainLoop Approval Recovery](/en/2026/06/09/harness-agent/harness-agent-22-mainloop-approval-resume-refactor/) sorts out responsibilities once approval resume lives inside the main loop.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/21-审批流程测试与验证.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
