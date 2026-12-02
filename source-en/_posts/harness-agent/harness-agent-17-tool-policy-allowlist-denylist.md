---
title: "Building a Harness Agent from Scratch: Runtime Tool Allowlist/Denylist Policy"
date: "2026-06-09 09:16:00"
description: "How runtime tool allowlist and denylist policies separate the tools the model can see from a second check at execution time, keeping tool permissions under control across environments."
keywords:
  - tool allowlist
  - tool denylist
  - Agent security policy
  - runtime permissions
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
series_order: 17
tiny_claw_source: docs/tutorial/17-运行时工具策略-allowlist-denylist.md
permalink: /2026/06/09/harness-agent/harness-agent-17-tool-policy-allowlist-denylist/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [16. Chained Tool Middleware Execution](/en/2026/06/09/harness-agent/harness-agent-16-tool-middleware-chain/) | Next: [18. Human Approval for High-Risk Tool Calls](/en/2026/06/09/harness-agent/harness-agent-18-human-approval-middleware/)

## What this chapter covers

> Where this fits: Part 2, “Tools and the safety boundary,” focusing on runtime policy at the tool-name level, because a registered tool is not necessarily one the current run may call.

This chapter implements a runtime allowlist/denylist policy at the tool-name level: once tools are registered, it adds a further check on whether the current run may call a given tool.

By the end, you will understand where globally enabled tools, skill-level narrowing, and runtime policy each draw their lines.

## Overview

This article shows how `tiny-claw` adds a runtime allowlist/denylist layer on top of the set of tools visible to the model. It is aimed at project users, tool-system maintainers, and developers who need different tool permissions in different environments. You will learn what problem each of `TINY_CLAW_ENABLED_TOOLS`, `TINY_CLAW_TOOL_ALLOWLIST`, and `TINY_CLAW_TOOL_DENYLIST` solves, and how a runtime rejection travels back to the main loop through middleware.

## The problem

Tool permissions involve two distinct questions that should not be conflated:

- Which tools can the model see?
- When the model does issue a tool call, is the runtime allowed to execute it?

`TINY_CLAW_ENABLED_TOOLS` answers the first question: which tool definitions the model sees in each request. It works well as a global capability switch, for example enabling only `read` by default and turning on `write` or `edit` only when editing is needed.

Real-world projects also need a second, runtime layer of policy. For example:

- A CI environment may allow `read` and `write` but forbid `bash`.
- A particular workspace may allow reads but no changes.
- The Feishu entry point may expose tool definitions while runtime policy still blocks certain tools.
- Tests may need to verify that even if the model issues a certain tool call, it is never actually executed.

So beyond visibility, the tool system needs a runtime policy module that is configurable, testable, and able to short-circuit.

## Design goals

- **Separation of concerns**: configure visible tools and runtime-permitted tools separately.
- **Backward-compatible defaults**: an empty allowlist and denylist leave existing behavior unchanged.
- **Deny first**: reject immediately on a denylist hit.
- **Explicit narrowing**: when the allowlist is non-empty, reject every tool not on it.
- **Observability**: rejections carry an `error_type` and the policy that triggered them.
- **Unchanged tool interface**: tools still implement only `Tool.run()`.

## Approach

The runtime policy is registered as the first generic middleware in the tool chain:

```mermaid
flowchart TD
  Model["Model tool call"] --> Executor["ToolExecutor"]
  Executor --> Registry["ToolRegistry.execute(ctx)"]
  Registry --> Policy["ToolPolicyMiddleware"]
  Policy -->|in denylist| Denied["ToolExecutionResult.denied"]
  Policy -->|not in allowlist| Denied
  Policy -->|allowed| Next["next(ctx)"]
  Next --> Tool["Tool.run(input)"]
```

Rules are applied in this order:

1. `ToolExecutor` still handles unknown or invisible tools based on the model-visible and registered tool sets.
2. If the tool is in the `denylist`, reject it immediately.
3. If the `allowlist` is non-empty and the tool is not on it, reject it immediately.
4. Otherwise, continue to the next middleware or the real tool.

## Implementation

Key files:

- `src/tiny_claw/_internal/tools/policy.py`
- `src/tiny_claw/_internal/settings.py`
- `src/tiny_claw/_internal/app.py`
- `tests/test_settings.py`
- `tests/test_tools.py`

`ToolPolicyMiddleware` has a very small interface:

```python
@dataclass(frozen=True)
class ToolPolicyMiddleware:
    allowlist: tuple[str, ...] = ()
    denylist: tuple[str, ...] = ()

    def __call__(self, ctx: ToolExecutionContext, next: ToolNext) -> ToolExecutionResult:
        ...
```

Denylist rejection:

```python
if ctx.tool_name in self.denylist:
    return ToolExecutionResult.denied(
        f"Tool call rejected by runtime policy: {ctx.tool_name} is in the denylist.",
        metadata={"error_type": "tool_policy_denied", "tool_policy": "denylist"},
    )
```

Allowlist narrowing:

```python
if self.allowlist and ctx.tool_name not in self.allowlist:
    return ToolExecutionResult.denied(
        f"Tool call rejected by runtime policy: {ctx.tool_name} is not in the allowlist.",
        metadata={"error_type": "tool_policy_denied", "tool_policy": "allowlist"},
    )
```

The configuration comes from environment variables:

```python
TINY_CLAW_TOOL_ALLOWLIST=read,write
TINY_CLAW_TOOL_DENYLIST=bash
```

The application wiring layer registers it in one place:

```python
registry.use(
    ToolPolicyMiddleware(
        allowlist=settings.tool_allowlist,
        denylist=settings.tool_denylist,
    )
)
```

## Usage

By default, with no allowlist or denylist set, the runtime adds no extra restrictions on tools.

Allow only `read` and `write` to actually execute:

```bash
TINY_CLAW_ENABLED_TOOLS=read,write,edit,bash \
TINY_CLAW_TOOL_ALLOWLIST=read,write \
uv run tiny-claw run --mode act "Read and write a documentation file"
```

Explicitly forbid `bash`:

```bash
TINY_CLAW_ENABLED_TOOLS=read,write,edit,bash \
TINY_CLAW_TOOL_DENYLIST=bash \
uv run tiny-claw run --mode act "Inspect the project and try to run a command"
```

When both are set, the denylist wins. We recommend using the denylist as the last line of defense and the allowlist to narrow permissions per environment.

Configuration validation rejects unknown tool names. The supported names come from `SUPPORTED_TOOLS`:

```text
bash, edit, read, write
```

## Testing

Configuration parsing tests:

```bash
uv run pytest tests/test_settings.py
```

Runtime policy tests:

```bash
uv run pytest tests/test_tools.py
```

Key cases:

- The default empty policy allows execution to continue.
- A denylist hit returns `denied`.
- A non-empty allowlist returns `denied` for a tool not on the list.
- An unknown tool name in configuration raises `ConfigurationError`.

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

`TINY_CLAW_ENABLED_TOOLS` is not an allowlist; it controls which tools the model can see. The model usually will not call a tool it cannot see, but that is not the same as a runtime policy. The allowlist and denylist are hard checks applied after a tool call enters the execution chain.

An empty allowlist means "no allowlist restriction," not "deny every tool." This keeps the defaults backward compatible, so an upgrade does not suddenly reject every existing tool call.

The denylist takes precedence over the allowlist. The rule is easy to reason about and matches security intuition: a tool that is explicitly forbidden should never be let back in by some other setting.

The policy currently works at the tool-name level and does not inspect arguments. Argument-level risk assessment is handled by `HumanApprovalMiddleware` and `DefaultRiskPolicy`. If session-, chat-, or user-level policies are needed later, the middleware's configuration can be extended, but argument rules should stay out of this module.

## Key takeaways

- Visible tools and runtime execution policy are two separate layers of control.
- `ToolPolicyMiddleware` uses an allowlist and a denylist to short-circuit and reject calls by tool name.
- The empty default keeps existing behavior intact, which makes the policy easy to roll out.
- The denylist wins; a non-empty allowlist narrows what is permitted.
- Argument-level risk is out of scope here and belongs to the risk approval policy.

Continuing the tools thread: [18: Human Approval for High-Risk Tool Calls](/en/2026/06/09/harness-agent/harness-agent-18-human-approval-middleware/) handles side-effecting calls that need a human decision beyond what policy can decide.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/17-运行时工具策略-allowlist-denylist.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
