---
title: "Building a Harness Agent from Scratch: Session-Isolated Memory"
date: "2026-06-09 09:07:00"
description: "A session-scoped memory design that gives the default CLI session, named sessions, Feishu chats, and future subagents their own memory and state directories."
keywords:
  - Session Memory
  - session isolation
  - Agent memory
  - Harness Agent
  - state management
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
series_order: 8
tiny_claw_source: docs/tutorial/08-会话隔离记忆设计.md
permalink: /2026/06/09/harness-agent/harness-agent-08-session-isolated-memory/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [07. A Skill-Aware Context Engine](/en/2026/06/09/harness-agent/harness-agent-07-skill-aware-context-engine/) | Next: [09. Designing a Resumable Plan Mode](/en/2026/06/09/harness-agent/harness-agent-09-resumable-plan-mode/)

## What this chapter covers

> Where this fits: Part 3, “Context, memory, and plans,” now turns to state across entry points and explains why the CLI, Feishu, and future subagents each need their own conversation thread.

This chapter implements session-scoped memory, so that the default CLI session, named CLI sessions, and Feishu chats each get their own memory and state directory.

By the end of this chapter, the system can:

- Use the default CLI session for the current workspace when you run `tiny-claw run`.
- Create a named session with `tiny-claw run --session <name>`.
- Isolate context automatically by `chat_id` for the Feishu entry point.
- Give every session a stable `SessionRef` and its own `memory.jsonl`.
- Let Plan Mode later store `PLAN.md` and `TODO.md` in the same session state directory.

The central idea is to treat a session as a conversation thread, so that context never leaks between different entry points or different tasks.

## Overview

One agent runtime may serve a terminal, named tasks, and external chat platforms at the same time. `tiny-claw` supports a default CLI session, named CLI sessions, and Feishu chat sessions, and keeps separate memory for each one. This article shows how `SessionManager` and `SessionMemoryStore` map each entry point to a stable session key so that context does not leak across threads.

## The problem

As soon as an agent has more than one entry point, memory isolation becomes a problem. The same runtime may be serving:

- The user's default CLI session in the terminal.
- A named session the user selected with `--session debug-login`.
- Messages from different chats on an external platform.

If all of these requests read and write the same `memory.jsonl`, the model may carry context from one session into another, which leads to wrong answers or even unintended actions.

So the session layer has to answer one basic question: which conversation thread does this request belong to?

## Design goals

- **Entry-point isolation**: the CLI and Feishu do not share default memory.
- **Named sessions**: the CLI supports `--session` for isolating tasks by hand.
- **Stable keys**: the same workdir, source, and external ID always produce the same session key.
- **Visible on the filesystem**: session metadata and memory are stored as plain files.
- **Single responsibility**: the session layer only resolves sessions; it does not build prompts or execute tools.
- **Testability**: session resolution and memory reads and writes can be tested in isolation.

## Approach

`SessionManager` turns the entry-point source and external ID into a `SessionRef`. `SessionMemoryStore` then picks a directory based on `SessionRef.key`.

```mermaid
flowchart TD
  CLI["CLI default / --session"] --> Manager["SessionManager"]
  Feishu["Feishu chat_id"] --> Manager
  Manager --> Ref["SessionRef<br/>key/source/external_id/workdir"]
  Ref --> Store["SessionMemoryStore"]
  Store --> Files["state_dir/sessions/<key>/memory.jsonl"]
  Store --> Meta["state_dir/sessions/<key>/meta.json"]
  Files --> Context["ContextBuilder recent memory"]
```

A session key has three parts:

```text
<source>-<workdir_hash>-<external_id>
```

This way, sessions with the same name in different project directories cannot pollute each other.

## Implementation

Key files:

- `src/tiny_claw/_internal/session/manager.py`
- `src/tiny_claw/_internal/memory/file_store.py`
- `tests/test_session.py`
- `tests/test_e2e_sessions.py`

`SessionRef` holds the session context for the current run:

```python
@dataclass(frozen=True)
class SessionRef:
    key: str
    source: str
    external_id: str
    workdir: Path
    display_name: str
```

The default CLI session:

```python
def resolve_cli(self, session_name: str | None = None) -> SessionRef:
    name = _normalize_segment(session_name or "default")
```

Feishu sessions are isolated by chat ID:

```python
def resolve_feishu_chat(self, chat_id: str) -> SessionRef:
    external_id=f"chat:{normalized_chat_id}"
```

Memory files use JSONL:

```python
payload = {"key": key, "value": value}
file.write(json.dumps(payload, ensure_ascii=True) + "\n")
```

The context layer reads the most recent memory entries:

```python
recent_memory = session_memory.read_recent(limit=5)
```

## Usage

Default CLI session:

```bash
tiny-claw run "Explain the current project"
```

Named CLI session:

```bash
tiny-claw run --session debug-login "Continue this debugging session"
```

Use a specific state directory:

```bash
TINY_CLAW_STATE_DIR=.tmp-state \
tiny-claw run --session demo "hello"
```

The Feishu entry point isolates sessions by `chat_id` internally, so users never pass a session name by hand.

The state directory looks roughly like this:

```text
state_dir/
  sessions/
    <session-key>/
      meta.json
      memory.jsonl
      plan/
        PLAN.md
        TODO.md
```

## Testing

Session unit tests:

```bash
uv run pytest tests/test_session.py
```

End-to-end session tests:

```bash
uv run pytest tests/test_e2e_sessions.py
```

CLI smoke test:

```bash
TINY_CLAW_PROVIDER=echo TINY_CLAW_STATE_DIR=.tmp-state \
uv run tiny-claw run --session demo "hello tiny claw"
```

When you are done, delete the temporary state directory:

```bash
rm -rf .tmp-state
```

## Trade-offs and caveats

The session key includes a workdir hash so that sessions with the same name in different projects stay out of each other's way. Two projects may both have a session called `debug`, but they must not share memory or plan files.

Memory is currently a lightweight JSONL file, not a long-term knowledge base, vector database, or knowledge graph. It only records hints from recent runs, and the context layer decides whether any of it goes into the model's context. The storage layer should never quietly change the prompt strategy.

Feishu keys sessions by `chat_id`, not `message_id`, because a single message is not a conversation thread. `Application.run()` requires the session workdir to match the application workdir for the same reason tool registration does: tools are created under the application workdir, so a session from a different workdir cannot be reused.

## Key takeaways

- The session layer keeps a multi-entry agent from sharing the wrong context.
- The default CLI session, named sessions, and Feishu chats each store memory independently.
- Filesystem-based state is simple and transparent, which makes debugging and testing easier.
- A session only answers "which thread does this request belong to?"; it does not own context strategy or tool execution.

To continue with the context topic, [09: Designing a Resumable Plan Mode](/en/2026/06/09/harness-agent/harness-agent-09-resumable-plan-mode/) moves long-task plans into session-scoped state as well.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/08-会话隔离记忆设计.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
