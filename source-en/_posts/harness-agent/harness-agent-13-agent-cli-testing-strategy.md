---
title: "Building a Harness Agent from Scratch: Agent CLI Testing Strategy"
date: "2026-06-09 09:12:00"
description: "How tiny-claw layers its tests, using unit tests, FakeProvider, CLI tests, integration tests, and live demos to contain the nondeterminism of an agent runtime."
keywords:
  - Agent testing
  - CLI testing
  - FakeProvider
  - E2E testing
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
series_order: 13
tiny_claw_source: docs/tutorial/13-智能体-cli-测试策略.md
permalink: /2026/06/09/harness-agent/harness-agent-13-agent-cli-testing-strategy/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [12. Tool Error SOP Fallback](/en/2026/06/09/harness-agent/harness-agent-12-tool-error-sop-fallback/) | Next: [14. Edit Tool Degraded Matching Pipeline](/en/2026/06/09/harness-agent/harness-agent-14-edit-degraded-matching-pipeline/)

## What this chapter covers

> Where this fits: this chapter opens Part 6, “Testing and acceptance,” with a big-picture look at how to verify each layer of an agent runtime.

This chapter sets up the testing layers for `tiny-claw`. Each type of test covers a different area: tools, the main loop, context, sessions, Plan Mode, external integrations, and real provider behavior.

By the end of this chapter, the project can:

- Lock down edge cases in tools and parsers with unit tests.
- Verify multi-turn tool calls in `MainLoop` deterministically with FakeProvider.
- Cover CLI arguments, help output, and run modes with automated tests.
- Test Feishu, sessions, and plan files without a real platform.
- Use a live provider demo and printable E2E tests as additional acceptance checks against real behavior.

The core idea is to accept that an agent is not a pure function, then use layered tests to confine its nondeterminism to the right places.

## Overview

An agent CLI's behavior spans the model, tools, the filesystem, sessions, plan files, and external platforms, so testing individual functions is nowhere near enough. `tiny-claw` combines unit tests, FakeProvider flow tests, real provider demos, Feishu integration tests, and printable E2E tests to cover the critical paths from internal protocols up to the user-facing entry points. This article explains what each layer is good at verifying, and which tests should not run unconditionally in CI.

## The problem

Agent frameworks are hard to test because much of their behavior is not a pure function:

- Model output is nondeterministic, so most automated assertions cannot rely on a real model.
- Tools read and write files and run commands, which means side effects.
- Sessions and Plan Mode write state files.
- Feishu and other platform entry points depend on external SDKs and asynchronous messages.
- Testing context compaction and error fallback means checking what the model sees on its next turn.

The test suite therefore needs layers: lock down deterministic paths with fakes and unit tests, and use real models and human-readable output as additional acceptance checks.

## Design goals

- **Stability**: core behavior does not depend on random output from a real model.
- **Path coverage**: parser, tool, engine, CLI, and HTTP layers all have tests.
- **Controlled side effects**: filesystem operations use temporary directories.
- **Real-world validation**: keep live provider demos and printable E2E tests.
- **Regression-friendly**: the regular suite runs quickly on a local machine.
- **Clear boundaries**: live tests stay separate from regular CI.

## Approach

Tests fall into five layers:

```mermaid
flowchart TD
  Unit["Unit tests<br/>tools / parser / settings"] --> Engine["Engine flow tests<br/>FakeProvider"]
  Engine --> CLI["CLI tests<br/>argparse / run modes"]
  CLI --> Integration["Integration tests<br/>session / Feishu / server"]
  Integration --> Live["Live / Printable E2E<br/>real provider or human review"]
```

Each layer targets a different risk:

- Unit tests: function and tool boundaries.
- Engine tests: multi-turn ReAct orchestration.
- CLI tests: arguments, help output, and command behavior.
- Integration tests: sessions, HTTP, and the Feishu adapter.
- Live/E2E tests: real model behavior and the observations the model actually sees.

## Implementation

Key test files:

- `tests/test_tools.py`
- `tests/test_tool_executor.py`
- `tests/test_engine.py`
- `tests/test_context_plan.py`
- `tests/test_context_compactor.py`
- `tests/test_context_skills.py`
- `tests/test_session.py`
- `tests/test_e2e_sessions.py`
- `tests/test_feishu_integration.py`
- `tests/test_provider_openai.py`
- `tests/test_provider_claude.py`
- `tests/test_provider_openai_live.py`
- `tests/test_plan_mode_openai_live.py`
- `tests/demo_edit_flow.py`
- `tests/test_tool_error_sop_e2e_print.py`

Engine tests use FakeProvider to script multi-turn responses. For example:

```text
FakeProvider -> tool_call(read)
ToolExecutor -> Role.TOOL observation
FakeProvider -> tool_call(edit)
ToolExecutor -> Role.TOOL observation
FakeProvider -> final answer
```

This reliably verifies:

- Whether tool definitions are exposed to the provider.
- Whether tool observations make it into the next request.
- Whether file side effects actually happen.
- Whether the main loop stops correctly.

Plan Mode is tested at two levels, parser and engine:

- `tests/test_context_plan.py` verifies `PLAN.md` and `TODO.md` format parsing.
- `tests/test_engine.py` verifies `plan` and `plan-act` mode transitions.
- `tests/test_plan_mode_openai_live.py` adds an acceptance check against a real provider.

Feishu tests use a fake SDK and channel to verify adapter behavior, so they do not depend on the real platform.

## Usage

For day-to-day development, start with focused tests:

```bash
uv run pytest tests/test_tools.py
uv run pytest tests/test_tool_executor.py
uv run pytest tests/test_engine.py
```

When you change context-related modules:

```bash
uv run pytest tests/test_context_skills.py
uv run pytest tests/test_context_plan.py
uv run pytest tests/test_context_compactor.py
```

When you change external integrations:

```bash
uv run pytest tests/test_feishu_integration.py
```

Full regression:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

Real provider demo:

```bash
OPENAI_API_KEY=<your-openai-api-key> uv run python tests/demo_edit_flow.py
```

Printable tool-error E2E:

```bash
uv run pytest -s tests/test_tool_error_sop_e2e_print.py
```

## Testing

Suggested checks per module:

- Provider: `tests/test_provider_openai.py`, `tests/test_provider_claude.py`
- Tools: `tests/test_tools.py`
- Tool executor: `tests/test_tool_executor.py`
- Main loop: `tests/test_engine.py`
- Sessions: `tests/test_session.py`, `tests/test_e2e_sessions.py`
- Plans: `tests/test_context_plan.py`, `tests/test_plan_mode_openai_live.py`
- Feishu: `tests/test_feishu_integration.py`

CLI smoke tests:

```bash
uv run tiny-claw --help
uv run tiny-claw serve --help
TINY_CLAW_PROVIDER=echo TINY_CLAW_STATE_DIR=.tmp-state uv run tiny-claw health
TINY_CLAW_PROVIDER=echo TINY_CLAW_STATE_DIR=.tmp-state uv run tiny-claw run "hello tiny claw"
uv run python -m tiny_claw --help
```

Remove the temporary state directory after testing:

```bash
rm -rf .tmp-state
```

## Trade-offs and caveats

Most automated tests use a fake provider, and that is what makes testing an agent framework reliable. Real model output fluctuates, so it belongs in live demos and additional acceptance checks, not as the main source of assertions for every regression run.

Printable E2E tests also have a well-defined role. They let maintainers see the exact observation the model receives on its next turn, which is especially useful for content written for the model, such as the tool-error SOP. They do not replace unit tests, and not every behavior should be pinned down with brittle string assertions.

Tests with file side effects use `tmp_path`, and external-platform tests use a fake SDK and channel; both keep risk contained within the test. After changing docs, architecture, or CLI behavior, also run the help and smoke tests, because the command-line experience is the first thing users touch.

## Key takeaways

- An agent CLI needs layered tests, not just checks on the final reply.
- FakeProvider is what makes multi-turn tool calls testable reliably.
- State files, tool side effects, and external-platform entry points each need their own tests.
- Live demos and printable E2E tests are additional acceptance checks, not a substitute for the regular regression suite.
- A clear set of test commands keeps the framework's evolution under control.

Next up: [14: Edit Tool Degraded Matching Pipeline](/en/2026/06/09/harness-agent/harness-agent-14-edit-degraded-matching-pipeline/) digs into the matching strategy of the file-edit tool. If you are following the testing thread, you can jump to [15: Real Provider Editing Demo](/en/2026/06/09/harness-agent/harness-agent-15-real-provider-edit-demo/).

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/13-智能体-cli-测试策略.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
