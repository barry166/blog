---
title: "Building a Harness Agent from Scratch: Real Provider Editing Demo"
date: "2026-06-09 09:14:00"
description: "A demo of the agent editing flow against a real provider, verifying the full path: the model generates tool calls, EditTool applies a targeted change, and the result flows back into the main loop."
keywords:
  - real Provider
  - Edit Demo
  - OpenAI Provider
  - Agent tool calls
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
series_order: 15
tiny_claw_source: docs/tutorial/15-真实-provider-edit-demo.md
permalink: /2026/06/09/harness-agent/harness-agent-15-real-provider-edit-demo/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [14. Edit Tool Degraded Matching Pipeline](/en/2026/06/09/harness-agent/harness-agent-14-edit-degraded-matching-pipeline/) | Next: [16. Chained Tool Middleware Execution](/en/2026/06/09/harness-agent/harness-agent-16-tool-middleware-chain/)

## What this chapter covers

> Where this fits: Part 6, “Testing and acceptance,” where a real provider run fills the gap a fake provider cannot prove: whether the model actually completes an edit by following the tool descriptions.

This chapter adds an acceptance check for editing with a real provider: a script that verifies whether a model can complete `read + edit` given the real tool descriptions.

By the end, you will know what a fake provider and a live demo each prove, and how to tell whether the real-model path actually works.

## Overview

This article shows how to use `tests/demo_edit_flow.py` to run a `read + edit` file-editing flow against a real provider. It is written for project users, agent framework developers, and future maintainers. You will learn how to configure a real model, how to tell whether the edit actually took effect, and why a live demo like this can only supplement acceptance testing, never replace deterministic automated tests.

## The problem

FakeProvider can verify engine orchestration deterministically, but it cannot answer a practical question: once a real model sees the tool descriptions, will it call `read` and `edit` as expected?

For a tool like `edit`, this question matters. The tool already validates its input strictly, but the real model still has to:

- Understand that it should read the file first rather than guess its contents.
- Build an `old_text` that is unique enough.
- Produce a snippet the tool can match, even when its multiline code is missing indentation.
- Report accurately in its final reply whether the tool succeeded.

Unit tests cannot fully prove these behaviors. The real provider demo is an acceptance check that humans can read and the script can assert on: it creates a temporary file, has a real model perform one edit, and decides pass or fail from the final file contents.

## Design goals

- **Realism**: use the configured real provider, not FakeProvider.
- **Observability**: print the provider, the initial file, the final reply, and the final file.
- **Safety**: use a temporary workspace and never modify project source files.
- **Assertability**: the final file must equal the expected content or the demo fails.
- **Configuration reuse**: read provider settings from `.env` or environment variables.
- **Clear boundary**: keep it as a manual or supplementary acceptance check, separate from the regular unit tests.

## Approach

`tests/demo_edit_flow.py` follows a small but complete path:

1. Read base settings from the environment.
2. If the current provider is `echo`, explain that a real provider is required and exit.
3. Create temporary workdir and state directories.
4. Write an initial `greeting.py` to edit.
5. Set `TINY_CLAW_ENABLED_TOOLS=read,edit`.
6. Call `build_application(Settings.from_env())`.
7. Run once with `RunMode.ACT`.
8. Print the final reply, stop reason, step count, and final file.
9. Assert that the final file equals the expected contents.

```mermaid
flowchart TD
  Env[".env / environment variables"] --> Settings["Settings.from_env()"]
  Settings --> Provider{"Real provider?"}
  Provider -->|echo| Exit["Ask for OpenAI or Claude"]
  Provider -->|openai / claude| Temp["Create temp workdir/state"]
  Temp --> File["Write greeting.py"]
  File --> Tools["Enable read,edit"]
  Tools --> App["build_application()"]
  App --> Run["Application.run(mode=ACT)"]
  Run --> Model["Provider returns tool calls / final response"]
  Model --> Print["Print final reply, steps, and file"]
  Print --> Assert["Verify final file"]
```

This demo is an acceptance check of real behavior. It does not cover every edge case; it picks one typical editing task: read `greeting.py`, replace two lines in the function body, and check the final file. The task is small enough that when it fails, it is easy to see which layer went wrong.

## Implementation

The key file is `tests/demo_edit_flow.py`.

The script reads configuration first and rejects `echo`:

```python
base_settings = Settings.from_env()
if base_settings.provider_name == "echo":
    print("This demo needs a real provider, not echo.")
    return 2
```

It then creates a temporary directory and prepares the file:

```python
with TemporaryDirectory() as tmp:
    workdir = Path(tmp) / "workdir"
    state_dir = Path(tmp) / "state"
    workdir.mkdir()

    target = workdir / "greeting.py"
    target.write_text(INITIAL_FILE, encoding="utf-8")
```

The script explicitly enables tools before running:

```python
os.environ["TINY_CLAW_WORKDIR"] = str(workdir)
os.environ["TINY_CLAW_STATE_DIR"] = str(state_dir)
os.environ["TINY_CLAW_ENABLED_TOOLS"] = "read,edit"
```

This step matters. `edit` is a write tool and should not be exposed to the model by default, so the demo has to enable it explicitly, just as real usage would.

The prompt explicitly tells the model to read the file first and then edit the function body. The script sends this prompt in Chinese; it says: "1. First use the read tool to read greeting.py. 2. Then use the edit tool to replace only the following two lines in the function body."

```text
1. 先使用 read 工具读取 greeting.py。
2. 再使用 edit 工具只替换函数体里的下面两行。
```

Finally, the script reads the final file and asserts its contents:

```python
if final_file != EXPECTED_FILE:
    print("DEMO RESULT: failed; real provider did not produce the expected edit.")
    return 1

print("DEMO RESULT: passed; real provider produced the expected edit.")
```

This assertion keeps the demo from judging success by the final reply alone. For a file-editing tool, the final file is the source of truth.

## Usage

First configure a real provider in your environment or the project's `.env`. OpenAI example:

```bash
OPENAI_API_KEY=<your-openai-api-key>
OPENAI_BASE_URL=<optional-openai-compatible-base-url>
TINY_CLAW_PROVIDER=openai
```

Run the demo:

```bash
TINY_CLAW_PROVIDER=openai uv run python tests/demo_edit_flow.py
```

Claude/Anthropic example:

```bash
TINY_CLAW_PROVIDER=claude \
ANTHROPIC_API_KEY=<your-anthropic-api-key> \
uv run python tests/demo_edit_flow.py
```

The script prints sections like these:

```text
=== Provider ===
openai

=== Initial File ===
...

=== Final Response ===
...

=== Final File ===
...

DEMO RESULT: passed; real provider produced the expected edit.
```

The script does not format individual tool observations. If you need a more detailed view of the tool calls, check the runtime logs. Never put a real API key in docs, logs, or commits, and keep `.env` in your gitignore.

## Testing

The demo itself is the manual acceptance command:

```bash
TINY_CLAW_PROVIDER=openai uv run python tests/demo_edit_flow.py
```

Run it in these situations:

- After changing the `EditTool` description, parameter schema, or matching strategy.
- After changing a provider's tool-call conversion logic.
- After changing the tool policy in `MainLoop` or `ToolExecutor`.
- Before demoing what `edit` can really do to others.

The regular automated tests should still run first:

```bash
uv run pytest tests/test_tools.py
uv run pytest tests/test_engine.py
```

Full regression:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

A failing live demo does not necessarily mean the tool has a bug. Common causes include:

- The provider is misconfigured.
- The network or the OpenAI-compatible API service is unavailable.
- The model did not call the tools as the prompt asked.
- The model's `old_text` was not unique enough.
- The tool policy did not enable `read,edit`.

To troubleshoot, start with the provider, final reply, step count, and final file that the script prints, then use the logs to pin down which layer failed.

## Trade-offs and caveats

First, the live demo stays out of the regular unit-test path. Tests against a real model depend on the network, quota, model version, and service status, so making them a hard gate on every CI run would be fragile.

Second, the demo uses a temporary workspace. It verifies a real file-editing side effect without touching the project's source files, so it is safe to run repeatedly.

Third, the script explicitly rejects the `echo` provider. `echo` is fine for CLI smoke tests, but it cannot prove that a real model understands the tool descriptions.

Fourth, the final-file assertion matters more than the final reply. A model may claim the edit succeeded while the file is unchanged, or the tool may succeed while the reply is worded differently. The demo uses the file contents as its acceptance criterion.

Fifth, the prompt is fairly explicit, which is a reasonable choice for an acceptance script. The goal is not to test how the model copes with arbitrarily vague instructions, but to verify that the tool chain really works on a clear task.

## Key takeaways

- FakeProvider is good at proving engine orchestration; the real provider demo covers the remaining question of whether the model path actually works.
- `tests/demo_edit_flow.py` uses a temporary directory and a final-file assertion, which makes it a good manual acceptance check.
- `edit` is a write tool and must be enabled explicitly, and the demo respects that boundary too.
- A live demo should not replace unit tests or engine flow tests.
- When running real acceptance checks, do not expose API keys, base URLs, or private local paths.

Next up: [16: Chained Tool Middleware Execution](/en/2026/06/09/harness-agent/harness-agent-16-tool-middleware-chain/) plugs runtime policies and approvals into the tool chain.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/15-真实-provider-edit-demo.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
