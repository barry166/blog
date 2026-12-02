---
title: "Building a Harness Agent from Scratch: A Controlled-by-Default Tool System"
date: "2026-06-09 09:03:00"
description: "How to build a controlled-by-default agent tool system in which the model sees only the read, write, edit, and bash tools that are explicitly enabled and pass the current context policy."
keywords:
  - Agent tool system
  - Tool Registry
  - tool permissions
  - Harness Agent
  - AI Agent safety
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
series_order: 4
tiny_claw_source: docs/tutorial/04-受控工具系统.md
permalink: /2026/06/09/harness-agent/harness-agent-04-controlled-tool-system/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [03. Designing the Model Provider Adapter Layer](/en/2026/06/09/harness-agent/harness-agent-03-provider-adapter-layer/) | Next: [05. Implementing a Safe Local Edit Tool](/en/2026/06/09/harness-agent/harness-agent-05-safe-local-edit-tool/)

## What this chapter covers

> Where this fits: Part 2, "Tools and the safety boundary," which this chapter opens by explaining, at the top level, why tools must be controlled by default once an agent moves from answering to acting.

This chapter implements the controlled tool system in `tiny-claw`: the model sees only tools that have been explicitly enabled and that pass the current context's filtering policy.

By the end of this chapter, the system can do the following:

- The built-in `read`, `write`, `edit`, and `bash` tools are all exposed through a single `Tool` protocol.
- Only the low-risk `read` tool is enabled by default.
- Users can explicitly grant more tools through `TINY_CLAW_ENABLED_TOOLS`.
- An active skill can narrow the tool set further through `allowed-tools`, but it can never escalate privileges.
- On each turn, `MainLoop` passes only the final set of visible tool definitions to the provider.

The key goal is to treat tools as a permission boundary rather than a plain feature list.

## Overview

Tools turn an agent from something that chats into something that acts, and they bring real side effects into the system along the way. `tiny-claw` controls which tools the model can see and call on each turn through a shared `Tool` protocol, `ToolRegistry`, explicit opt-in through an environment variable, and skill-level narrowing of permissions. This article covers the boundaries of this tool system, how to use it, and how to extend it.

## The problem

Agent tools typically cover reading files, writing files, making local edits, and running commands. Once they're exposed to a model, they can cause real side effects.

The risks include:

- The model modifies files without explicit authorization.
- A skill document tells the model to run a command, quietly bypassing global permissions.
- Unconstrained tool arguments reach paths outside the workspace.
- A newly registered tool is exposed by default, widening the attack surface.

So the tool system needs two layers of control: each tool's implementation must be safe, and the decision to expose it must be safe too.

## Design goals

- **Explicit opt-in**: only low-risk tools are enabled by default.
- **One protocol**: every tool implements the same interface.
- **Narrowable permissions**: an active skill can only take tools away, never add them.
- **Restricted paths**: file tools are confined to the workspace.
- **Testable**: tool implementations and tool registration can be tested separately.
- **Extensible**: adding a tool requires no change to the provider or main-loop protocols.

## Approach

The tool system has three layers:

1. The `Tool` protocol defines a tool's name, description, parameter schema, and `run()`.
2. `ToolRegistry` registers, looks up, and invokes tools.
3. `MainLoop` works out which tools are visible this turn from the globally enabled tools and the active skill.

```mermaid
flowchart TD
  Env["TINY_CLAW_ENABLED_TOOLS"] --> Registry["ToolRegistry"]
  Skill["Active Skill allowed-tools"] --> Filter["visible-tool filter"]
  Registry --> Filter
  Filter --> Provider["Provider request tools"]
  Provider --> Calls["Model tool calls"]
  Calls --> Executor["ToolExecutor"]
  Executor --> Tools["read/write/edit/bash"]
```

## Implementation

The tool protocol is defined in `src/tiny_claw/_internal/tools/base.py`. Every tool provides:

- `name`
- `description`
- `parameters`
- `run(input)`

The application assembly layer registers the currently enabled tools:

```python
available_tools = {
    "bash": BashTool(workdir=resolved_workdir),
    "edit": EditTool(root=resolved_workdir),
    "read": ReadTool(root=resolved_workdir),
    "write": WriteTool(root=resolved_workdir),
}
for name in enabled_tools:
    registry.register(available_tools[name])
```

The default set of enabled tools is defined in `settings.py`:

```python
DEFAULT_ENABLED_TOOLS = ("read",)
SUPPORTED_TOOLS = {"bash", "edit", "read", "write"}
```

If the active skill declares `allowed-tools`, the main loop takes the intersection:

```python
if context.allowed_tools is not None:
    registered_tool_definitions = tuple(
        definition
        for definition in registered_tool_definitions
        if definition.name in allowed_tools
    )
```

## Usage

By default, only `read` is enabled:

```bash
uv run tiny-claw health
```

Enable several tools explicitly:

```bash
TINY_CLAW_ENABLED_TOOLS=read,edit \
uv run tiny-claw run "Modify a description in README"
```

Enable full local execution:

```bash
TINY_CLAW_ENABLED_TOOLS=read,write,edit,bash \
uv run tiny-claw run --mode act "Implement and verify this feature"
```

Check the current configuration:

```bash
uv run tiny-claw health
```

## Testing

Tool-system tests:

```bash
uv run pytest tests/test_tools.py
uv run pytest tests/test_tool_executor.py
uv run pytest tests/test_settings.py
uv run pytest tests/test_engine.py
```

CLI smoke test:

```bash
TINY_CLAW_PROVIDER=echo TINY_CLAW_ENABLED_TOOLS=read uv run tiny-claw health
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

The core trade-off in the tool system is conservative defaults. `read` is on by default because it has no write side effects; `write`, `edit`, and `bash` all have to be turned on explicitly. `bash` in particular can run arbitrary shell commands, so it should be exposed only when a task clearly needs to run commands.

It's critical that skill files can't escalate privileges. An SOP can tell the model "use `read` for this kind of task," but it can't make a disabled tool suddenly visible. Tool descriptions aren't a security boundary either; they're just instructions for the model. The real boundary has to be enforced in tool registration, path validation, and runtime filtering.

When you add a new tool, update `SUPPORTED_TOOLS`, application assembly, and the tests together. Otherwise the tool may exist in the code but be impossible to enable through configuration, or it may get enabled without enough test coverage.

## Key takeaways

- Agent tools need two boundaries: a safe implementation and safe exposure.
- `TINY_CLAW_ENABLED_TOOLS` is the global capability switch.
- An active skill's `allowed-tools` can only narrow the tool set further.
- The tool system is independent of providers and `MainLoop`, which makes it easy to extend and test.

Continue with the tool deep dives in [05: Implementing a Safe Local Edit Tool](/en/2026/06/09/harness-agent/harness-agent-05-safe-local-edit-tool/), which applies these tool boundaries to real file modifications.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/04-受控工具系统.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
