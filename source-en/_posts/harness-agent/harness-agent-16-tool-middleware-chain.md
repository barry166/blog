---
title: "Building a Harness Agent from Scratch: Chained Tool Middleware Execution"
date: "2026-06-09 09:15:00"
description: "How a generic tool middleware chain splits approval, policy, logging, and the actual tool call into composable layers, so ToolExecutor stops growing."
keywords:
  - Tool Middleware
  - tool middleware
  - Agent tool system
  - chained execution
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
series_order: 16
tiny_claw_source: docs/tutorial/16-通用-tool-middleware-链式执行.md
permalink: /2026/06/09/harness-agent/harness-agent-16-tool-middleware-chain/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [15. Real Provider Editing Demo](/en/2026/06/09/harness-agent/harness-agent-15-real-provider-edit-demo/) | Next: [17. Runtime Tool Allowlist/Denylist Policy](/en/2026/06/09/harness-agent/harness-agent-17-tool-policy-allowlist-denylist/)

## What this chapter covers

> Where this fits: back in Part 2, “Tools and the safety boundary,” this chapter gives cross-cutting concerns such as policy, approval, and auditing a single middleware entry point.

This chapter implements a generic tool middleware chain. Runtime policies, human approval, auditing, and other cross-cutting logic wrap tool execution instead of being hard-coded into `ToolExecutor` or individual tools.

By the end, you will understand how `ToolRegistry.use(...)` registers middleware, how short-circuiting works, and in what order middleware runs.

## Overview

This article shows how `tiny-claw` moves from calling a tool directly to running every tool call through a generic middleware chain first. It is aimed at AI agent framework developers, tool-system maintainers, and anyone who wants to add runtime interception. You will learn how `ToolRegistry.use(...)` registers middleware, the order in which middleware is called, and why high-risk approval, auditing, and policy controls should not be hard-coded into individual tools.

## The problem

Early on, the tool system had one job: when the model returned a tool call, `ToolExecutor` looked up the tool and called `Tool.run()`. As the tool set grows, cross-cutting logic starts to pile up before and after execution:

- Runtime policy: a session may allow `read` while forbidding `bash`.
- Risk interception: when a command or file-change argument matches a high-risk rule, the run must pause for human approval.
- Auditing: record who called which tool, in which session, against which workdir.
- Future extensions: rate limits, sandbox switching, observability metrics, and cost tracking.

Stuffing this logic into `ToolExecutor` or into every tool causes two problems: the main loop gets heavier, and tool implementations get tangled up with runtime policy. A better approach is to model tool execution as a chain, where each middleware either calls the next link or returns a result directly.

## Design goals

- **Generality**: middleware is not tied to a specific tool or approval channel.
- **Explicit ordering**: middleware is entered in the order it was registered with `registry.use(...)` and unwinds in stack order.
- **Short-circuiting**: cases such as a policy denial or an approval pause can skip the real tool entirely.
- **Backward compatibility**: keep `ToolRegistry.call(...)` so existing direct calls keep working.
- **Testability**: registration order, short-circuit behavior, and result states can be tested independently.
- **Fits the existing architecture**: `ToolExecutor` still kicks off execution, and the application wiring layer still registers tools.

## Approach

Tool execution changes from a direct call to a chained call:

```mermaid
flowchart TD
  Executor["ToolExecutor"] --> Registry["ToolRegistry.execute(ctx)"]
  Registry --> M1["Middleware 1"]
  M1 --> M2["Middleware 2"]
  M2 --> M3["Middleware 3"]
  M3 --> Tool["Tool.run(input)"]
  Tool --> M3
  M3 --> M2
  M2 --> M1
  M1 --> Executor
```

The middleware interface is tiny: it takes a `ToolExecutionContext` and `next`, and returns a `ToolExecutionResult`. A middleware can:

- Call `next(ctx)` to hand off to the next middleware or the real tool.
- Return `completed` to signal that the call is done.
- Return `denied` to signal that the call was rejected.
- Return `suspended` to signal that the current run must pause.

This design separates what a tool is from the runtime rules a tool call must pass through.

## Implementation

Key files:

- `src/tiny_claw/_internal/tools/middleware.py`
- `src/tiny_claw/_internal/tools/registry.py`
- `src/tiny_claw/_internal/engine/tool_executor.py`
- `src/tiny_claw/_internal/app.py`

The core protocol is:

```python
ToolNext = Callable[[ToolExecutionContext], ToolExecutionResult]

class ToolMiddleware(Protocol):
    def __call__(self, ctx: ToolExecutionContext, next: ToolNext) -> ToolExecutionResult:
        ...
```

`ToolExecutionContext` carries the runtime information for a single tool call:

- `tool_call_id`
- `tool_name`
- `arguments`
- `session`
- `workdir`
- `visible_tool_names`
- `metadata`

`ToolExecutionResult` distinguishes three explicit states:

```python
ToolExecutionStatus = Literal["completed", "denied", "suspended"]
```

`ToolRegistry` registers middleware and assembles the chain:

```python
def use(self, middleware: ToolMiddleware) -> None:
    self._middlewares.append(middleware)

def execute(self, ctx: ToolExecutionContext) -> ToolExecutionResult:
    def terminal(current: ToolExecutionContext) -> ToolExecutionResult:
        output = self.get(current.tool_name).run(ToolInput(arguments=current.arguments))
        return ToolExecutionResult.completed(output)

    next_step: ToolNext = terminal
    for middleware in reversed(self._middlewares):
        ...
    return next_step(ctx)
```

The chain is built from `reversed(self._middlewares)` so that middleware is entered in registration order. For example:

```python
registry.use(first)
registry.use(second)
```

The actual event order is:

```text
first-before
second-before
Tool.run
second-after
first-after
```

`ToolExecutor` no longer calls `registry.call(...)` directly. Instead, it builds a context and calls:

```python
execution = self.tools.execute(
    ToolExecutionContext(
        tool_call_id=tool_call.id,
        tool_name=tool_call.name,
        arguments=tool_call.arguments,
        session=session,
        workdir=workdir,
        visible_tool_names=self._visible_tool_names(),
        metadata=metadata or {},
    )
)
```

## Usage

Middleware is registered in the application wiring layer, currently in `src/tiny_claw/_internal/app.py`:

```python
registry.use(ToolPolicyMiddleware(...))
registry.use(HumanApprovalMiddleware(...))
```

New middleware should follow this shape:

```python
def audit_middleware(ctx: ToolExecutionContext, next: ToolNext) -> ToolExecutionResult:
    # Record information before the call
    result = next(ctx)
    # Record the result after the call
    return result
```

To stop the real tool from running, a middleware can return directly:

```python
return ToolExecutionResult.denied(
    "Tool call rejected by runtime policy.",
    metadata={"error_type": "tool_policy_denied"},
)
```

When a human needs to step in, return `suspended` and let the main loop stop the current run.

Regular users never call middleware directly. It is an internal extension point that kicks in automatically whenever a `tiny-claw run` command or a Feishu message reaches the tool execution path.

## Testing

Core middleware behavior is covered by `tests/test_tools.py`:

```bash
uv run pytest tests/test_tools.py
```

Key tests:

- `test_tool_registry_executes_middlewares_in_registration_order`
- `test_tool_registry_middleware_can_short_circuit`
- `test_tool_policy_middleware_allows_default_empty_policy`
- `test_tool_policy_middleware_denies_denylist_and_allowlist`

Integration checks for the tool executor:

```bash
uv run pytest tests/test_tool_executor.py
uv run pytest tests/test_engine.py
```

Full regression:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

This design deliberately avoids a multi-hook interface with `before_call`, `after_call`, and the like. Separate hooks look more fine-grained, but they complicate the call flow: exceptions, short-circuits, suspension, and resumption would each need their own composition rules. Chained middleware keeps it simple: whether execution continues depends only on whether the middleware calls `next(ctx)`.

`ToolRegistry.call(...)` stays as a compatibility wrapper, but new runtime paths should use `execute(ctx)`; otherwise the middleware chain never runs.

Middleware should not know about the model provider, and it should not send messages to Feishu, Slack, or other platforms directly. When an external notification is needed, pass it through context metadata or an abstract interface and let an adapter handle delivery. That way the tool system's extension point is not tied to any one integration platform.

## Key takeaways

- `ToolRegistry.use(...)` provides a generic extension point for tool execution.
- Middleware runs in registration order and can either continue the chain or short-circuit with a result.
- `ToolExecutionResult` makes the outcome explicit with `completed`, `denied`, and `suspended`.
- High-risk approval, runtime policy, and auditing live in the chain instead of leaking into tool implementations.
- The old interface is kept for compatibility, but the main flow should go through `registry.execute(ctx)`.

Continuing the tools thread: [17: Runtime Tool Allowlist/Denylist Policy](/en/2026/06/09/harness-agent/harness-agent-17-tool-policy-allowlist-denylist/) starts by narrowing tool calls with an allowlist and a denylist.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/16-通用-tool-middleware-链式执行.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
