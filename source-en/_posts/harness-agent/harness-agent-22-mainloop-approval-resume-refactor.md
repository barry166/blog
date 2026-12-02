---
title: "Building a Harness Agent from Scratch: Refactoring MainLoop Approval Recovery"
date: "2026-06-09 09:21:00"
description: "How to reorganize responsibilities once approval resume lives in the main loop: extract run types, tool policy, observation handling, and a resume runner so MainLoop does not turn back into a black box."
keywords:
  - MainLoop refactoring
  - approval recovery
  - Agent architecture
  - runtime boundaries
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
series_order: 22
tiny_claw_source: docs/tutorial/22-mainloop-审批恢复重构.md
permalink: /2026/06/09/harness-agent/harness-agent-22-mainloop-approval-resume-refactor/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [21. Testing and Verifying Approval Flows](/en/2026/06/09/harness-agent/harness-agent-21-approval-flow-testing/) | Next: [23. Explorer Subagent Runtime](/en/2026/06/09/harness-agent/harness-agent-23-explorer-subagent-runtime/)

## What this chapter covers

> Where this fits: Part 4, “External integrations and approval recovery,” in its maintainer-focused chapter: once approval resume lives in the main loop, its responsibilities need clear boundaries so `MainLoop` does not turn back into a black box.

We reorganize the main loop's responsibilities now that it supports approval resume. Without changing behavior, we carve out stable boundaries for run types, tool policy, observation handling, and the resume runner.

By the end, you will understand how to keep `MainLoop` from becoming a new black box once it supports resume.

## Overview

After adding approval resume, `tiny-claw` splits its overgrown `MainLoop` and moves run types, tool policy, observation handling, and approval resume into clearer modules. This chapter is for future maintainers, developers working on the agent main loop, and anyone interested in practical refactoring. You will learn which responsibilities stay in the main loop, which stable interfaces were extracted, and how to cut the main loop's complexity without changing its behavior.

## The problem

`MainLoop` is the file in an agent framework most prone to bloat. By its nature it handles:

- Provider requests and responses.
- The multi-turn ReAct loop.
- Which tool definitions are visible.
- Appending tool observations.
- The plan, think, and plan-act modes.
- Context compaction.
- Run results and memory records.
- Pausing and resuming for approval.

High-risk tool approval added checkpoints, approval resume, and approved/rejected branches on top of all that. Keeping everything in one file drives maintenance cost up quickly: anyone touching approval resume has to read the entire main loop, and anyone touching the ordinary ReAct flow can easily trip over approval details.

So we need a light split along lines of responsibility.

## Design goals

- **Same behavior**: the refactor does not change any existing run, plan, tool, or Feishu behavior.
- **Less local complexity**: approval resume moves out of the main loop.
- **Types in one place**: run modes, stop reasons, and result types are defined together.
- **Policy in one place**: phase and tool policy rules can be tested and reused on their own.
- **Shared observation rules**: ordinary runs and resumed runs use the same append logic.
- **Compatible imports**: `main_loop.py` keeps re-exporting the key types to minimize changes for callers.

## Approach

The structure after the split:

```mermaid
flowchart TD
  Main["main_loop.py<br/>ordinary run orchestration"] --> Types["run_types.py<br/>RunMode / RunResult / stop reasons"]
  Main --> Policy["run_policy.py<br/>phase/tool policy"]
  Main --> Obs["observations.py<br/>tool observation append rules"]
  Main --> Resume["approval_resume.py<br/>approval resume runner"]
  Resume --> Types
  Resume --> Policy
  Resume --> Obs
  Resume --> Tools["ToolExecutor"]
  Resume --> Provider["LLMProvider"]
```

`MainLoop` is still the core orchestrator, but it no longer contains the full approval-resume loop. `ApprovalResumeRunner` takes that over.

## Implementation

Key files:

- `src/tiny_claw/_internal/engine/main_loop.py`
- `src/tiny_claw/_internal/engine/approval_resume.py`
- `src/tiny_claw/_internal/engine/observations.py`
- `src/tiny_claw/_internal/engine/run_policy.py`
- `src/tiny_claw/_internal/engine/run_types.py`
- `tests/test_engine.py`

`run_types.py` defines run results and stop reasons in one place:

```python
STOP_REASON_APPROVAL_REQUIRED = "approval_required"
STOP_REASON_APPROVAL_RESUME_FAILED = "approval_resume_failed"

class RunMode(StrEnum):
    ACT = "act"
    PLAN = "plan"
    THINK = "think"
    PLAN_ACT = "plan-act"
```

`RunResult` gains approval fields:

```python
@dataclass(frozen=True)
class RunResult:
    ...
    approval_id: str | None = None
    checkpoint_id: str | None = None
```

`run_policy.py` holds the phase and tool-choice rules:

```python
def phase_for_step(*, mode: RunMode, step: int, plan_required: bool = False) -> str:
    ...

def tool_policy_for_phase(phase: str) -> ToolPolicy:
    ...
```

`observations.py` holds the observation rules that both ordinary and resumed runs need:

```python
def append_tool_observations(
    messages: list[Message],
    observations: tuple[Message, ...],
) -> bool:
    messages.extend(observations)
    ...
```

`ApprovalResumeRunner` handles approval resume:

```python
@dataclass(frozen=True)
class ApprovalResumeRunner:
    provider: LLMProvider
    context_compactor: ContextCompactor
    memory: SessionMemoryStore
    tools: ToolRegistry
    checkpoint_store: FileRunCheckpointStore | None
    ...
```

`MainLoop` keeps only thin forwarding methods:

```python
def resume_approved_approval(...):
    return self._approval_resume_runner().resume_approved(...)

def resume_rejected_approval(...):
    return self._approval_resume_runner().resume_rejected(...)
```

To keep existing imports working, `main_loop.py` still exposes the following through `__all__`:

- `RunMode`
- `RunResult`
- `ToolPolicy`
- The stop reason constants
- `MainLoop`

## Usage

This work mainly affects internal maintainers. External CLI usage is unchanged:

```bash
uv run tiny-claw run "hello tiny claw"
uv run tiny-claw run --mode plan "Generate a plan"
uv run tiny-claw run --mode plan-act --session demo "Continue execution"
uv run tiny-claw serve --host 0.0.0.0 --port 8000
```

Code can still import the common types from `main_loop`:

```python
from tiny_claw._internal.engine.main_loop import MainLoop, RunMode, RunResult
```

Where each kind of change belongs:

- A new stop reason or `RunResult` field: `run_types.py`.
- Changes to plan/act phase rules: `run_policy.py`.
- Changes to how tool observations are appended: `observations.py`.
- Changes to how approval resume executes: `approval_resume.py`.
- Changes to ordinary main-loop orchestration: `main_loop.py`.

## Testing

Engine tests cover the main loop and approval resume:

```bash
uv run pytest tests/test_engine.py
```

If CLI behavior is involved, run the smoke tests:

```bash
uv run tiny-claw --help
uv run tiny-claw serve --help
TINY_CLAW_PROVIDER=echo TINY_CLAW_STATE_DIR=.tmp-state uv run tiny-claw health
TINY_CLAW_PROVIDER=echo TINY_CLAW_STATE_DIR=.tmp-state uv run tiny-claw run "hello tiny claw"
uv run python -m tiny_claw --help
rm -rf .tmp-state
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

The full verification suite passed when this change was implemented. For documentation tied to a specific release, rely on the actual verification results from that release's repository.

## Trade-offs and caveats

This refactor does not try to break `MainLoop` down as far as it can go. Ordinary run orchestration stays in `main_loop.py` because it is the main loop's core job. What moved out are the stable modules that can be understood and reused on their own.

`ApprovalResumeRunner` takes `return_result` and `record_and_return_result` callbacks instead of duplicating the result-recording logic from `MainLoop`. It adds a bit of plumbing, but it means `RunResult` construction and the channel's done notification are not maintained in two places.

`observations.py` looks small, but it is not extraction for its own sake. Both ordinary and resumed runs need to append tool observations, handle repeated-failure warnings, and determine whether the current step hit a tool error. With that logic in one place, a future change to the observation rules cannot miss the resume path.

If approval resume grows further, watch out for `ApprovalResumeRunner` turning into a second `MainLoop`. Its only job is to continue from a checkpoint, not to define its own set of main-loop rules.

## Key takeaways

- Approval resume makes `MainLoop` more complex, so it has to be split by responsibility.
- `run_types.py` holds the run types and stop reasons.
- `run_policy.py` holds the phase and tool policy rules.
- `observations.py` shares observation handling between ordinary and resumed runs.
- `approval_resume.py` handles resume after approval or rejection without duplicating everything the main loop does.

Next in order: [23: Explorer Subagent Runtime](/en/2026/06/09/harness-agent/harness-agent-23-explorer-subagent-runtime/) moves into the subagent system and isolates complex code exploration from the parent agent's context.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/22-mainloop-审批恢复重构.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
