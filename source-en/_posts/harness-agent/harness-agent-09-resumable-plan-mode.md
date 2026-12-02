---
title: "Building a Harness Agent from Scratch: Designing a Resumable Plan Mode"
date: "2026-06-09 09:08:00"
description: "How session-scoped Plan Mode moves PLAN.md and TODO.md out of the model's short-term context and turns them into resumable, inspectable task state."
keywords:
  - Plan Mode
  - resumable tasks
  - PLAN.md
  - TODO.md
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
series_order: 9
tiny_claw_source: docs/tutorial/09-可恢复计划模式.md
permalink: /2026/06/09/harness-agent/harness-agent-09-resumable-plan-mode/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [08. Session-Isolated Memory](/en/2026/06/09/harness-agent/harness-agent-08-session-isolated-memory/) | Next: [10. Feishu Event Service Integration](/en/2026/06/09/harness-agent/harness-agent-10-feishu-event-service/)

## What this chapter covers

> Where this fits: Part 3, “Context, memory, and plans,” continues by moving long-task plans out of the model's short-term context and into session-scoped files.

This chapter implements a session-scoped Plan Mode. The agent first saves its plan for a long task to `PLAN.md` and `TODO.md`, and then `plan-act` picks up execution from the current unfinished TODO.

By the end of this chapter, the system can:

- Create or resume the current session's plan files with `tiny-claw run --mode plan "..."`.
- Store the agent's understanding of the goal, the architecture, constraints, risks, and verification strategy in `PLAN.md`.
- Track executable tasks in `TODO.md` as checkboxes with stable IDs.
- Read and execute the first unfinished TODO with `tiny-claw run --mode plan-act "..."`.
- Mark the current TODO as done when the final reply declares `PLAN_STEP_STATUS: completed` and the step had no tool errors, or append a blocker when the step is blocked.

The central idea is to move the plan out of the model's short-term context and turn it into task state that can be resumed, inspected, and parsed.

## Overview

A long-task plan that lives only in the model's replies is soon lost, duplicated, or impossible to resume. Plan Mode in `tiny-claw` writes the plan to session-scoped `PLAN.md` and `TODO.md` files, and `plan-act` continues from the first unfinished TODO. This article covers the lightweight plan-file protocol, the boundaries between run modes, and the execution lifecycle.

## The problem

Complex tasks usually call for a plan before execution. Scaffolding a project, refactoring a module, or integrating an external platform are not jobs where the model should start editing files right away. They need a clear understanding of the goal, an architecture, a task breakdown, and a view of the risks and how to verify the result.

If the plan exists only in the model's context, several things go wrong:

- The plan is lost when the session is interrupted.
- Plan details may disappear after context compaction.
- The user has no convenient way to review or adjust the plan.
- During execution, the agent does not know which TODO it should work on.

`tiny-claw` uses Markdown files as the source of truth for plan state: people can read them, models can read them easily, and tests can parse them.

## Design goals

- **Resumable**: plans are saved in the session state directory.
- **Readable and editable**: plans are Markdown, not a proprietary binary format.
- **Separation of concerns**: `plan` only plans; it does not execute tools.
- **Step-by-step execution**: `plan-act` executes only the current unfinished TODO.
- **Parseable state**: each TODO has a stable ID, can be checked off, and can record blockers.
- **Clean context**: the plan files are the source of truth, and memory only keeps a lightweight summary.

## Approach

Plan Mode has two core files:

```text
sessions/<session-key>/plan/
  PLAN.md
  TODO.md
```

`PLAN.md` holds the agent's understanding of the goal, the architecture, technology choices, constraints, risks, and verification strategy. `TODO.md` holds a parseable checkbox list in which every item has a stable ID. During execution, the current TODO is checked off only when the model explicitly returns `PLAN_STEP_STATUS: completed` and the turn produced no tool errors.

```mermaid
flowchart TD
  User["tiny-claw run --mode plan"] --> Plan["Generate PLAN.md / TODO.md"]
  Plan --> Files["session plan files"]
  Files --> User2["tiny-claw run --mode plan-act"]
  User2 --> Next["Read first unfinished TODO"]
  Next --> Execute["Allow tools to execute current TODO"]
  Execute --> Status{"PLAN_STEP_STATUS"}
  Status -->|completed| Done["mark_done"]
  Status -->|blocked| Blocker["append_blocker"]
```

## Implementation

Key files:

- `src/tiny_claw/_internal/context/plan.py`
- `src/tiny_claw/_internal/engine/main_loop.py`
- `src/tiny_claw/cli.py`
- `tests/test_context_plan.py`
- `tests/test_plan_mode_openai_live.py`

`PlanFiles` manages the per-session files:

```python
@classmethod
def from_session_root(cls, session_root: Path) -> PlanFiles:
    return cls(root=session_root / "plan")
```

TODOs use stable IDs:

```text
TODO.md

- [ ] TC-001 Create project files
- [ ] TC-002 Add tests
```

The parser finds the first unfinished item:

```python
def next_open_item(todo_text: str) -> TodoItem | None:
    for item in PlanMarkdownParser.items(todo_text):
        if not item.done:
            return item
```

During execution, the model must include a status marker in its final reply:

```text
PLAN_STEP_STATUS: completed
PLAN_STEP_STATUS: blocked
```

The prompt for the `plan-act` execution phase explicitly allows tools:

```text
Plan-Act execution phase is ON...
You may call the available tools, create files, edit files, and run commands...
```

This keeps the planning phase's "no tool execution" constraint from leaking into the execution phase.

Status updates are still conservative: if any tool error occurred during the step, a final reply that says `completed` is recorded as a blocker instead, so an unverified run is never marked as done.

## Usage

Create a plan:

```bash
tiny-claw run --mode plan "Design a basic Python CLI framework"
```

Execute according to the plan:

```bash
tiny-claw run --mode plan-act "Continue according to the plan"
```

Use a named session to keep plans separate:

```bash
tiny-claw run --session nextjs --mode plan "Design a basic Next.js framework"
tiny-claw run --session nextjs --mode plan-act "Continue execution"
```

If execution needs tools, enable them explicitly:

```bash
TINY_CLAW_ENABLED_TOOLS=read,write,edit,bash \
tiny-claw run --mode plan-act "Execute the current TODO"
```

## Testing

Plan parser tests:

```bash
uv run pytest tests/test_context_plan.py
```

Engine and CLI tests:

```bash
uv run pytest tests/test_engine.py
uv run pytest tests/test_cli.py
```

The OpenAI live end-to-end test needs a real API key:

```bash
OPENAI_API_KEY=<your-openai-api-key> uv run pytest tests/test_plan_mode_openai_live.py
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

`plan` mode exposes no tools and executes no tool calls. This is a semantic boundary, not a missing feature: the planning phase should produce a task structure, not modify the project along the way. Execution is left to `plan-act`, which reads the current unfinished TODO and explicitly allows tools.

`plan-act` is also kept separate from regular `act`. Regular `act` handles open-ended execution requests, while `plan-act` executes the current TODO of a plan. Merging the two would blur how the model should behave with and without a plan.

Each session currently keeps a single set of plan files; multiple active plans, archiving, and resetting are not supported. The Markdown files are written with an in-process lock and atomic writes, but cross-process locking is not implemented yet. The live end-to-end test verifies real model behavior, but it depends on the network and an API key, so it should not run unconditionally in every CI pipeline.

## Key takeaways

- Plan Mode moves long-task state out of the model's context and into files.
- `PLAN.md` and `TODO.md` are easy for people to read, easy for the model to read, and easy for tests to parse.
- `plan-act` starts from the current unfinished TODO instead of improvising freely.
- The prompts for the planning and execution phases need a clear boundary; otherwise the model blocks itself.

To continue in order, [10: Feishu Event Service Integration](/en/2026/06/09/harness-agent/harness-agent-10-feishu-event-service/) switches to external platform entry points. To stay with the context topic, jump to [11: Designing the Context Compactor](/en/2026/06/09/harness-agent/harness-agent-11-context-compactor/).

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/09-可恢复计划模式.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
