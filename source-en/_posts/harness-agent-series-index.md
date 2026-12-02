---
title: Building a Harness Agent from Scratch
date: 2026-06-15 17:20:00
permalink: /series/harness-agent/
sticky: 1000
description: "The full English index for the Harness Agent series: runtime foundations, tools, state, approvals, subagents, and observability."
keywords:
  - Harness Agent
  - AI Agent tutorial
  - tiny-claw
  - Python Agent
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
series_order: -1
comments: false
---

This series walks through building a Harness Agent that you can control, resume, and observe. The reference implementation is [`tiny-claw`](https://github.com/barry166/tiny-claw), and the chapters cover the Python CLI, model providers, the ReAct main loop, controlled tools, session memory, human approval, subagents, and runtime tracing.

All 30 chapters are available in English. Read them in order to follow the full build, or jump straight to the subsystem you care about.

## How the series is organized

1. **Runtime foundations**: the CLI, application wiring, the provider boundary, and the main loop.
2. **Tools and safety**: controlled tools, local edits, concurrent execution, middleware, allowlists and denylists, and human approval.
3. **Context and state**: skill-aware context, session memory, Plan Mode, and context compaction.
4. **Integrations and recovery**: the Feishu event service, approval checkpoints, the approval adapter, and testing.
5. **Subagents and observability**: the Explorer subagent, session isolation, log ownership, live end-to-end tests, and the tracing decision tree.

## Chapters

0. [From Black-Box Agent to Controllable Runtime](/en/2026/06/09/harness-agent/harness-agent-00-intro-black-box-agent-to-controllable-harness/)
   Why AI agents need a controllable, resumable, and observable runtime, and the core architectural decisions behind tiny-claw.
1. [A Layered Python Agent CLI Framework](/en/2026/06/09/harness-agent/harness-agent-01-python-agent-cli-framework/)
   Setting up a layered CLI that keeps entry points, application wiring, the main loop, providers, tools, and state cleanly separated.
2. [The Provider-Neutral ReAct Main Loop](/en/2026/06/09/harness-agent/harness-agent-02-provider-neutral-react-main-loop/)
   A main loop that builds context, calls the provider, runs tools, and returns results across multiple turns without depending on any model vendor.
3. [Designing the Model Provider Adapter Layer](/en/2026/06/09/harness-agent/harness-agent-03-provider-adapter-layer/)
   One internal protocol for OpenAI, Claude, Echo, and FakeProvider.
4. [A Controlled-by-Default Tool System](/en/2026/06/09/harness-agent/harness-agent-04-controlled-tool-system/)
   The model only sees `read`, `write`, `edit`, and `bash` when they are explicitly enabled and pass the context policy.
5. [Implementing a Safe Local Edit Tool](/en/2026/06/09/harness-agent/harness-agent-05-safe-local-edit-tool/)
   Targeted text replacement with unique matching, path validation, and atomic writes instead of rewriting whole files.
6. [Designing a Multi-Tool Concurrent Executor](/en/2026/06/09/harness-agent/harness-agent-06-parallel-tool-executor/)
   Why read-only tools can run in parallel while `write`, `edit`, and `bash` must run one at a time.
7. [A Skill-Aware Context Engine](/en/2026/06/09/harness-agent/harness-agent-07-skill-aware-context-engine/)
   Assembling `AGENTS.md`, the skill index, the active skill, recent memory, and user input into the model context.
8. [Session-Isolated Memory](/en/2026/06/09/harness-agent/harness-agent-08-session-isolated-memory/)
   Separate memory and state directories for the default CLI session, named sessions, Feishu chats, and subagents.
9. [Designing a Resumable Plan Mode](/en/2026/06/09/harness-agent/harness-agent-09-resumable-plan-mode/)
   Moving `PLAN.md` and `TODO.md` out of the model's short-term context and into task state you can inspect and resume.
10. [Feishu Event Service Integration](/en/2026/06/09/harness-agent/harness-agent-10-feishu-event-service/)
    Routing Feishu messages through a shared HTTP event service into the same `Application.run` and `MainLoop`, without duplicating the runtime.
11. [Designing the Context Compactor](/en/2026/06/09/harness-agent/harness-agent-11-context-compactor/)
    Temporary compacted views of long tool output that leave the original history and session memory untouched.
12. [Tool Error SOP Fallback](/en/2026/06/09/harness-agent/harness-agent-12-tool-error-sop-fallback/)
    Turning tool failures into feedback the model can act on, users can see, and tests can assert.
13. [Agent CLI Testing Strategy](/en/2026/06/09/harness-agent/harness-agent-13-agent-cli-testing-strategy/)
    Unit tests, FakeProvider, CLI tests, integration tests, and live demos, each pinning down a different kind of runtime instability.
14. [Edit Tool Degraded Matching Pipeline](/en/2026/06/09/harness-agent/harness-agent-14-edit-degraded-matching-pipeline/)
    Still finding a unique `old_text` safely when line endings, indentation, or surrounding whitespace differ.
15. [Real Provider Editing Demo](/en/2026/06/09/harness-agent/harness-agent-15-real-provider-edit-demo/)
    An end-to-end run with a real provider: the model emits a tool call, `EditTool` applies the change, and the result flows back to the main loop.
16. [Chained Tool Middleware Execution](/en/2026/06/09/harness-agent/harness-agent-16-tool-middleware-chain/)
    Splitting approval, policy, logging, and the actual tool call into composable middleware so the executor stops growing.
17. [Runtime Tool Allowlist/Denylist Policy](/en/2026/06/09/harness-agent/harness-agent-17-tool-policy-allowlist-denylist/)
    Separating which tools the model can see from a second check at execution time, so permissions stay consistent across environments.
18. [Human Approval for High-Risk Tool Calls](/en/2026/06/09/harness-agent/harness-agent-18-human-approval-middleware/)
    Pausing a run when tool arguments match the risk policy and handing the side effect to a human.
19. [Pausing and Resuming Approval Checkpoints](/en/2026/06/09/harness-agent/harness-agent-19-approval-checkpoint-resume/)
    Persisting the original messages, the pending tool call, and run parameters, then resuming fail-closed after a human decides.
20. [Designing a Feishu Approval Adapter](/en/2026/06/09/harness-agent/harness-agent-20-feishu-approval-adapter/)
    Wiring approval notifications and approve/reject commands into the generic flow without making tools depend on a platform SDK.
21. [Testing and Verifying Approval Flows](/en/2026/06/09/harness-agent/harness-agent-21-approval-flow-testing/)
    Telling apart model refusals, middleware interception, checkpoint persistence, platform commands, and post-approval resumes.
22. [Refactoring MainLoop Approval Recovery](/en/2026/06/09/harness-agent/harness-agent-22-mainloop-approval-resume-refactor/)
    Extracting run types, tool policy, observation handling, and a resume runner so `MainLoop` does not turn into a black box again.
23. [Explorer Subagent Runtime](/en/2026/06/09/harness-agent/harness-agent-23-explorer-subagent-runtime/)
    A synchronous, read-only, context-isolated subagent that explores code in a child session and returns only a concise report.
24. [Explore Tool Adapter](/en/2026/06/09/harness-agent/harness-agent-24-explore-tool-adapter/)
    Wrapping the Explorer subagent as an ordinary `explore` tool so the parent loop never needs to know how it works inside.
25. [Subagent Session and Memory Isolation](/en/2026/06/09/harness-agent/harness-agent-25-subagent-session-memory-isolation/)
    The child session records the exploration; the parent session receives only the final report.
26. [Subagent Observability Design](/en/2026/06/09/harness-agent/harness-agent-26-subagent-observability/)
    Logging start, finish, child tool calls, and report length so nested agent behavior is easy to trace.
27. [OpenAI Subagent Live Path Test](/en/2026/06/09/harness-agent/harness-agent-27-openai-subagent-live-test/)
    Verifying the full path with a real OpenAI provider: the parent calls `explore`, the child calls `read`, and the report flows back.
28. [Tool Concurrency Boundaries](/en/2026/06/09/harness-agent/harness-agent-28-tool-concurrency-boundaries/)
    Why consecutive `read` calls can run concurrently while `write`, `edit`, `bash`, and `explore` run sequentially by default.
29. [Agent Tracing Decision Tree](/en/2026/06/09/harness-agent/harness-agent-29-agent-tracing-json-decision-tree/)
    Recording model calls, tool calls, approvals, and subagent activity from a single run as a replayable JSON decision tree.

## Who this series is for

- Developers who want to understand where the engineering boundaries of an AI agent should sit.
- Engineers building a Python agent CLI or local automation tooling.
- Maintainers who need to bring tool calls, approvals, recovery, subagents, and observability into a real project.

## Where to start

Begin with the [opening chapter](/en/2026/06/09/harness-agent/harness-agent-00-intro-black-box-agent-to-controllable-harness/), then move on to the tool system, state management, and subagent design. New chapters will be added to this index as they are published.

The original articles are also available in Chinese in the [Chinese series index](/series/harness-agent/).
