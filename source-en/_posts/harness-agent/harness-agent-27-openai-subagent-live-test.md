---
title: "Building a Harness Agent from Scratch: OpenAI Subagent Live Path Test"
date: "2026-06-09 09:26:00"
description: "How to verify the Explorer subagent end to end against a real OpenAI provider: watch the parent agent call explore, the child agent call read, and the report flow back to the parent."
keywords:
  - OpenAI Subagent
  - Live Test
  - Explorer Subagent
  - Live path testing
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
series_order: 27
tiny_claw_source: docs/tutorial/27-openai-subagent-live-test.md
permalink: /2026/06/09/harness-agent/harness-agent-27-openai-subagent-live-test/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [26. Subagent Observability Design](/en/2026/06/09/harness-agent/harness-agent-26-subagent-observability/) | Next: [28. Tool Concurrency Boundaries](/en/2026/06/09/harness-agent/harness-agent-28-tool-concurrency-boundaries/)

## What this chapter covers

> Where this fits: this chapter bridges Parts 5 and 6, adding end-to-end acceptance testing of the subagent path against a real OpenAI-compatible provider.

Here we add an end-to-end acceptance test for subagents that runs against a real OpenAI provider. We watch the parent agent call `explore`, the child agent call `read`, and the report flow back into the parent loop.

By the end, you will know how a live test complements fake-provider tests rather than replacing them.

## Overview

This article shows how to verify the Explorer subagent path end to end with a real OpenAI provider. You will learn how to design a live test whose output can be printed and audited by hand, confirming that the parent agent calls `explore`, the child agent calls `read`, and the final report returns to the parent loop.

## The problem

Most of an agent framework's behavior should be locked down with fake providers and unit tests, but tool calls made by a real model still need acceptance testing. Subagents need it most: a single run involves a parent tool call, a child loop, child tool execution, the report flowing back, and the parent loop's final response. Mocks alone can hardly prove that the model will use the tools correctly with a real provider.

The goal of the live E2E test is not to replace unit tests. It gives you one real run that a human can read through and audit.

## Design goals

- **Real provider**: use the OpenAI-compatible provider configured in the environment.
- **Temporary workspace**: put the test files under `tmp_path` so project files stay untouched.
- **Minimal parent tools**: expose only `explore` to the parent agent, so every request must go through the subagent.
- **Clear evidence**: the fixture files contain sentinel strings.
- **Readable output**: use `pytest -s` to print the workspace, tools, logs, and memory.
- **No strict assertions**: the test focuses on showing real output, and skips when no API key is set.

## Approach

The test creates a temporary workspace with two files:

- `README.md`
- `notes/architecture.txt`

Each file contains a sentinel. The parent agent's prompt explicitly tells it to call `explore`. The Explorer subagent reads the files with the child `read` tool and reports the sentinels, and the parent agent writes its final response based on that report.

```mermaid
flowchart TD
  Fixture["temporary fixture files<br/>README.md / notes/architecture.txt"] --> ChildRead["child read"]
  Parent["Parent MainLoop<br/>tools=explore"] --> Explore["explore"]
  Explore --> Child["Explorer Subagent"]
  Child --> ChildRead
  ChildRead --> Report["Explorer Subagent Report"]
  Report --> Parent
  Parent --> Final["final response contains sentinels"]
  Parent --> Print["print parent/child memory"]
```

## Implementation

Key files:

- `tests/test_subagent_openai_live.py`
- `src/tiny_claw/_internal/logging_config.py`
- `src/tiny_claw/_internal/app.py`
- `src/tiny_claw/_internal/settings.py`

The test reads the OpenAI configuration from the environment:

```python
env_settings = Settings.from_env()
if not env_settings.openai_api_key:
    pytest.skip(...)
```

The test-only settings enable nothing but `explore`:

```python
live_settings = Settings(
    provider_name="openai",
    enabled_tools=("explore",),
    openai_api_key=env_settings.openai_api_key,
    openai_base_url=env_settings.openai_base_url,
)
```

The fixtures use two sentinels:

```text
SUBAGENT_LIVE_SENTINEL_20260610
READ_ONLY_CHILD_CONTEXT_OK
```

The test prints:

- the replay command
- the workdir
- the state directory
- the model
- the actual tools
- the parent session
- the fixture contents
- the parent `MainLoop`'s final response
- the parent session's memory
- the child subagent session's memory

## Usage

Run the live test:

```bash
uv run pytest -s tests/test_subagent_openai_live.py
```

Set your API key first:

```bash
OPENAI_API_KEY=<your-key>
```

For an OpenAI-compatible endpoint, also set:

```bash
OPENAI_BASE_URL=<your-compatible-base-url>
```

Look for these key lines in the test output. The runtime labels are in Chinese: `执行工具` means "executing tool," `Explorer 子智能体启动` means "Explorer subagent started," and `父 MainLoop 最终回复` means "parent MainLoop final response."

```text
actual_tools=explore
执行工具: explore
Explorer 子智能体启动
[subagent_session=...] 执行工具: read
[Explorer Subagent Report]
父 MainLoop 最终回复
```

## Testing

The live test itself:

```bash
uv run pytest -s tests/test_subagent_openai_live.py
```

Related stable tests:

```bash
uv run pytest tests/test_subagent.py
uv run pytest tests/test_app.py::test_application_registers_explicitly_enabled_tools
uv run pytest tests/test_settings.py::test_settings_reads_enabled_tools_from_environment
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

The test does not turn every piece of output into a strict assertion. Real model responses vary in wording, and piling on string assertions makes a test brittle. Think of it as a printable E2E test: fixed fixtures and sentinels let maintainers confirm the real path with their own eyes.

The parent agent gets only `explore`, not `read,explore`. That proves the parent cannot read the files itself and has to dispatch the Explorer subagent.

The test skips when no OpenAI key is set. Whether it belongs in CI depends on your environment. If CI has no reliable live provider, run it locally or in a dedicated live job.

Never put real keys in articles, logs, or test output. The test may print the provider and model names, but it must never print the API key.

## Key takeaways

- The real subagent path needs a live E2E test on top of the stable tests.
- Exposing only `explore` proves that the parent loop really explores through the child agent.
- Sentinel fixtures make manual auditing more reliable.
- `pytest -s` is a good way to show the model's tool calls and session memory.
- The live test adds acceptance coverage; it does not replace stable unit tests or fake-provider tests.

Next in sequence, [28: Tool Concurrency Boundaries](/en/2026/06/09/harness-agent/harness-agent-28-tool-concurrency-boundaries/) returns to the tool scheduling layer and explains why `read` and `explore` differ in concurrency.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/27-openai-subagent-live-test.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
