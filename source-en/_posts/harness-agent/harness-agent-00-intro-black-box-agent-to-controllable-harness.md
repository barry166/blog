---
title: "Building a Harness Agent from Scratch: From Black-Box Agent to Controllable Runtime"
date: "2026-06-09 08:59:00"
description: "The opening article of the Harness Agent series: why AI agents need a controllable, recoverable, and observable runtime, and the core architectural decisions behind tiny-claw."
keywords:
  - Harness Agent
  - AI Agent runtime
  - tiny-claw
  - controllable Agent
  - Agent architecture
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
series_order: 0
tiny_claw_source: docs/tutorial/00-开篇-从黑盒-agent-到可控-harness.md
permalink: /2026/06/09/harness-agent/harness-agent-00-intro-black-box-agent-to-controllable-harness/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Next: [01. A Layered Python Agent CLI Framework](/en/2026/06/09/harness-agent/harness-agent-01-python-agent-cli-framework/)

Welcome to the architecture tutorial for `tiny-claw`.

This series won't show you how to wrap a chat API in a few lines of code, and it won't cram every capability into one giant agent class. It tackles a more practical engineering question: once an LLM starts reading files, editing code, running commands, talking to external platforms, and working on long-running tasks, how do you give it a runtime that is controllable, recoverable, and observable?

We call that runtime a harness. The model reasons and produces intent; the harness carries that intent into a real workspace safely. It manages context, exposes tools, isolates sessions, saves plans, intercepts high-risk operations, and records what happened during each run.

`tiny-claw` is a Python CLI skeleton built on this idea. It is small, but it is not a toy. Its boundaries are deliberately explicit, so every new capability has an obvious place to live.

## Why build a new foundation

Most agent prototypes get off to a smooth start. Write a system prompt, call a model SDK, hand the model a few tools, and you have a working demo in no time.

The trouble usually starts in phase two:

- After the model reads a few large files, the context balloons and the next answer gets noticeably worse.
- As tools pile up, the model sees a long list of tool descriptions every turn and struggles to pick the right one.
- Runtime state lives only in memory. If a task is interrupted, no human can take over or resume it.
- File edits, command execution, and external-platform callbacks are all tangled into the main loop, so a small change can ripple through the entire runtime.
- High-risk tool calls need human approval, but an HTTP request or a chat-platform event can't sit blocked while it waits.
- Real model calls, tool results, approval resumes, and subagent exploration are scattered across logs, so it is hard to reconstruct what actually happened during a run.

More prompt text won't fix any of this. These are runtime-boundary problems.

`tiny-claw` starts from a simple premise: before chasing an all-powerful high-level framework, draw clear lines between the parts of the agent's runtime. Entry points, assembly, the main loop, providers, tools, state, and external platforms each get their own layer.

## The core decisions in tiny-claw

The architecture of `tiny-claw` rests on four decisions.

First, entry points stay thin. The CLI, HTTP, and Feishu entry points only turn an external request into a single `Application.run()` call. Business logic does not belong in the entry layer.

Second, the main loop stays stable. `MainLoop` only coordinates context, the model, tools, memory, and stop conditions. It knows nothing about the OpenAI or Claude SDKs, and it does not implement any concrete tools.

Third, state is visible from the outside. Session memory, `PLAN.md`, `TODO.md`, approval checkpoints, and trace JSON all live somewhere you can inspect them, not hidden inside complex objects.

Fourth, tools are controlled by default. The runtime decides which tools the model can see, whether it may write files, and when it must pause for approval. None of that relies on the model behaving itself.

That is the thread running through the whole series: start from a minimal CLI skeleton and build, step by step, an agent harness that can run, act, recover, plug into platforms, and observe itself.

## Project architecture

Start with the shortest execution path. When a request enters `tiny-claw`, the entry layer turns it into a session-scoped run. `Application` then assembles the context, provider, tools, and state stores, and hands control to `MainLoop`, which runs the ReAct loop.

```mermaid
flowchart LR
  Entry["CLI / HTTP / Feishu"] --> App["Application<br/>assembles runtime dependencies"]
  App --> Loop["MainLoop<br/>ReAct control flow"]
  Loop --> Context["ContextBuilder<br/>what the model sees this turn"]
  Loop --> Provider["LLMProvider<br/>model vendor adapter"]
  Loop --> Tools["ToolExecutor<br/>tool calls and observations"]
  Loop --> State["SessionMemory / Plan / Trace<br/>state, plans, observability"]
  Provider --> Loop
  Tools --> Loop
  Loop --> Result["final reply / pause / resume entry"]
```

Next, a more complete map. It is not a full dependency graph of every class. It shows the main module relationships as an agent request comes in through an entry point, gets assembled, passes through the tool-safety boundary, and enters the ReAct main loop.

```mermaid
flowchart TD
  User["CLI / HTTP / Feishu<br/>prompt + session + workdir"] --> Init

  subgraph Init["1. Core service initialization"]
    Settings["Settings<br/>reads .env / environment variables"]
    Session["SessionManager<br/>resolves CLI / Feishu sessions"]
    Provider["LLMProvider<br/>OpenAI / Claude / Echo"]
    Usage["UsageTrackingProvider<br/>model call metadata and cost records"]
    Channel["Channel / Log View<br/>progress output to terminal and external platforms"]
  end

  Settings --> Session
  Settings --> Provider
  Provider --> Usage
  Settings --> Channel

  subgraph Tools["2. Tools and safety boundary"]
    Registry["ToolRegistry<br/>explicitly registers available tools"]
    Policy["ToolPolicyMiddleware<br/>allowlist / denylist"]
    Approval["HumanApprovalMiddleware<br/>approval for high-risk calls"]
    Read["read<br/>read-only file access"]
    Write["write<br/>write files"]
    Edit["edit<br/>local replacement / indentation normalization"]
    Bash["bash<br/>command execution"]
    Explore["explore<br/>read-only Explorer subagent"]
  end

  Settings --> Registry
  Registry --> Policy
  Policy --> Approval
  Registry --> Read
  Registry --> Write
  Registry --> Edit
  Registry --> Bash
  Registry --> Explore

  subgraph Engine["3. Core engine assembly"]
    App["Application / app.py<br/>central dependency assembly"]
    MainLoop["MainLoop<br/>act / think / plan / plan-act"]
    Context["ContextBuilder<br/>AGENTS.md / skills / recent memory"]
    Compactor["ContextCompactor<br/>temporary compacted view before each request"]
    Executor["ToolExecutor<br/>concurrent reads / sequential side-effecting tools"]
    Memory["SessionMemoryStore<br/>memory.jsonl / PLAN.md / TODO.md"]
    Tracing["TraceRecorder<br/>agent.run / llm.call / tool.call"]
  end

  Usage --> App
  Session --> App
  Registry --> App
  Channel --> App
  App --> MainLoop
  MainLoop --> Context
  Context --> Compactor
  Compactor --> Usage
  MainLoop --> Executor
  Executor --> Registry
  MainLoop --> Memory
  MainLoop --> Tracing

  Explore --> Subagent["SubagentRunner<br/>child session + read-only tools"]
  Subagent --> Usage
  Subagent --> Memory

  Approval --> Checkpoint["Approval + Checkpoint<br/>pause / resume / fail closed"]
  Checkpoint --> MainLoop

  MainLoop --> Run["Start the ReAct loop<br/>model response -> tool call -> observation -> next turn"]
```

If you remember one thing, make it this: `Application` is where everything is assembled, `MainLoop` is the core of the control flow, `ContextBuilder` decides what the model sees, `ToolRegistry` decides what the model can do, and `SessionMemoryStore` plus tracing make every run recoverable and traceable.

For a fuller picture of the module boundaries, read the [architecture design doc](https://github.com/barry166/tiny-claw/blob/HEAD/docs/ARCHITECTURE.md) alongside this series.

## How to read the six parts

The series is split into six parts that follow how the implementation evolved. Read them in order, or jump straight to the module you are working on.

### Part 1: The basic runtime

Chapters 01–03.

This part builds the smallest runnable skeleton: the `tiny-claw` command entry point, the `Application` assembly layer, the `MainLoop` main loop, and the provider adapter layer. By the end, you should be able to explain why the entry point must not call the SDK directly, why the main loop must not know about vendor-specific payloads, and why an echo provider matters so much for testing.

### Part 2: Tools and the safety boundary

Chapters 04–06, 14, 16–18, and 28.

Once an agent goes from "can answer" to "can act," risk comes into the system with it. This part covers `ToolRegistry`, `ToolExecutor`, `EditTool`, middleware, allowlists and denylists, and human approval. The point is not how many tools there are. It is how tools stay controlled by default, how they run sequentially or concurrently, and how the runtime pauses before a high-risk call.

### Part 3: Context, memory, and plans

Chapters 07–09 and 11–12.

This part answers three questions: what does the model see this turn, what does it remember across turns, and how does a long task keep going? `AGENTS.md`, skills, recent memory, `PLAN.md`, `TODO.md`, `ContextCompactor`, and the tool-error SOP are all part of context engineering.

### Part 4: External integrations and approval recovery

Chapters 10 and 19–22.

Feishu is not a second runtime, and approval is not a blocking wait. This part shows how an external platform reuses `Application.run()`, and how a high-risk tool call uses approvals and checkpoints to pause, resume, or fail closed.

### Part 5: Subagents and observability

Chapters 23–27 and 29.

When the parent agent needs to do a lot of exploring, it can't dump every intermediate tool result back into its own context. The Explorer subagent isolates exploration in a child session and sends back only a condensed report. Tracing records the main loop, model calls, tool calls, approval recovery, and subagent activity as a single replayable JSON decision tree.

### Part 6: Testing and acceptance

Chapters 13, 15, 21, and 27, plus related material spread across other chapters.

One successful run against a real model doesn't validate an agent runtime. `FakeProvider`, unit tests, CLI smoke tests, and live demos each prove behavior at a different level. This part helps you separate what should be reliably automated from what can only serve as supplementary acceptance testing of the real-model path.

## Before you start

Start with [01: Building a Layered Python Agent CLI Framework](/en/2026/06/09/harness-agent/harness-agent-01-python-agent-cli-framework/). It begins with the smallest possible skeleton and sets up the `tiny-claw` entry point, the assembly layer, and the private `_internal` boundary.

If you already know the project layout, jump to the [tutorial index](/en/series/harness-agent/) and read by module.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/00-开篇-从黑盒-agent-到可控-harness.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
