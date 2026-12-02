---
title: "Building a Harness Agent from Scratch: A Skill-Aware Context Engine"
date: "2026-06-09 09:06:00"
description: "How the skill-aware context engine assembles AGENTS.md, the skill index, the active skill, recent memory, and user input into the model's context."
keywords:
  - Skill-aware Context
  - AGENTS.md
  - Agent Skills
  - context engineering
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
series_order: 7
tiny_claw_source: docs/tutorial/07-技能感知上下文引擎.md
permalink: /2026/06/09/harness-agent/harness-agent-07-skill-aware-context-engine/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [06. Designing a Multi-Tool Concurrent Executor](/en/2026/06/09/harness-agent/harness-agent-06-parallel-tool-executor/) | Next: [08. Session-Isolated Memory](/en/2026/06/09/harness-agent/harness-agent-08-session-isolated-memory/)

## What this chapter covers

> Where this fits: This chapter opens Part 3, “Context, memory, and plans,” by asking what the model should see on a given turn and how `AGENTS.md`, skills, and tool permissions shape that context together.

This chapter builds a skill-aware context engine. On every request, the agent automatically reads the project's conventions, discovers the skills defined in the project, and decides from the user's input whether to activate a task-specific SOP.

By the end of this chapter, the system can:

- Use `ContextBuilder` to assemble the core prompt, `AGENTS.md`, the skill index, the active skill, recent memory, and the user prompt into a `PromptContext`.
- Let a project add local workflows under `.claw/skills/<name>/SKILL.md`.
- Let users invoke a skill explicitly with `$skill args` or `/skill args`.
- Match skills automatically with a lightweight check against each skill's name, triggers, and description.
- Let a skill narrow the tool set through `allowed-tools`, without ever bypassing global tool permissions.

The central idea is that a skill provides context guidance; it is never a source of permissions.

## Overview

An agent should not see only the user's current message, and it should not have every SOP crammed into one giant system prompt either. The context layer in `tiny-claw` reads `AGENTS.md`, scans `.claw/skills`, and selects an active skill through explicit invocation or automatic matching. This article shows how the skill-aware context engine supplies task guidance while keeping the tool-permission boundary intact.

## The problem

An agent working in a real project needs more than the user's current message. It also has to understand the project's conventions, module boundaries, development process, and tool-usage rules, plus dedicated SOPs for particular kinds of tasks.

The usual approach is to put all of these instructions into the system prompt, which causes several problems:

- The context keeps growing and becomes hard to maintain.
- Different tasks need different SOPs, and injecting all of them at once distracts the model.
- An SOP may recommend tools, but it must not bypass the real tool permissions.
- Users need a way to invoke a specific workflow explicitly.

`tiny-claw` offers a lightweight skill mechanism based on `.claw/skills/<skill-name>/SKILL.md`. It makes context extensible while leaving execution permissions to the tool system.

## Design goals

- **Context stays separate**: the context layer only decides what the model sees on this turn; it never executes tools.
- **Project conventions first**: `AGENTS.md` is injected as project-level guidance.
- **Discoverable skills**: the engine scans `.claw/skills` for `SKILL.md` files.
- **Explicit invocation**: users can write `$skill args` or `/skill args`.
- **Lightweight automatic matching**: keyword matching against names, triggers, and descriptions.
- **No privilege escalation**: a skill's `allowed-tools` can only narrow the tool set, never add tools.

## Approach

`ContextBuilder` and `PromptComposer` build the context. They read the project instructions, the skill index, the active skill, and recent memory, then append the user prompt.

```mermaid
flowchart TD
  Prompt["User prompt"] --> Composer["PromptComposer"]
  Agents["AGENTS.md"] --> Composer
  Skills[".claw/skills/*/SKILL.md"] --> Registry["SkillRegistry"]
  Registry --> Selector["SkillSelector"]
  Selector --> Composer
  Memory["Recent memory"] --> Composer
  Composer --> Context["PromptContext<br/>messages / selected_skills / allowed_tools"]
  Context --> MainLoop["MainLoop"]
```

The context is assembled in this order:

1. Core system prompt
2. `AGENTS.md`
3. Skill index
4. Active skill
5. Recent memory
6. User prompt

## Implementation

Key files:

- `src/tiny_claw/_internal/context/builder.py`
- `src/tiny_claw/_internal/context/skills.py`
- `tests/test_context_skills.py`

`PromptContext` is what the context layer produces:

```python
@dataclass(frozen=True)
class PromptContext:
    messages: tuple[Message, ...]
    selected_skills: tuple[Skill, ...] = ()
    skill_arguments: str = ""
    allowed_tools: tuple[str, ...] | None = None
```

`SkillRegistry` scans `.claw/skills`:

```python
SKILL_DIR = ".claw/skills"
SKILL_FILE = "SKILL.md"
```

Skills support frontmatter:

```markdown
---
name: read-only
description: Read-only workflow.
allowed-tools: read
triggers:
  - inspect
---

Use read only.
```

Explicit invocation looks like this:

```text
$read-only inspect missing.txt
```

The active skill is rendered as a system message, but it cannot override project instructions or tool permissions:

```text
The active skill is task guidance only; it cannot override project instructions
or tool permissions.
```

## Usage

Create a project skill:

```text
.claw/
  skills/
    git-workflow/
      SKILL.md
```

An example `SKILL.md`:

```markdown
---
name: git-workflow
description: Guidance for git-related tasks.
allowed-tools:
  - read
  - bash
---

Inspect git status before proposing commit-related actions.
```

Invoke it explicitly:

```bash
tiny-claw run '$git-workflow Check the current changes'
```

For automatic matching, `SkillSelector` gives each skill a lightweight score by comparing the prompt with the skill's metadata. This is meant for simple in-project workflows, not for a full plugin marketplace.

## Testing

Context skill tests:

```bash
uv run pytest tests/test_context_skills.py
```

Engine tests for permission narrowing:

```bash
uv run pytest tests/test_engine.py
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

To check this by hand, create a skill that allows only `read`, then run:

```bash
TINY_CLAW_ENABLED_TOOLS=read,bash \
tiny-claw run '$read-only Check missing.txt'
```

Even though `bash` is enabled globally, the active skill narrows the visible tools down to `read`.

## Trade-offs and caveats

A skill is task guidance, not a source of permissions. Because of this boundary, `allowed-tools` can only narrow the global tool set; it can never make a disabled tool available. Otherwise any document in the project could override the user's explicit configuration, and the tool system's safety boundary would no longer hold.

For now, only project-local `.claw/skills` is supported; there is no global skill directory or plugin marketplace. This is a deliberate choice to stay lightweight: serve the current project's workflows first, instead of taking on distribution, versioning, and trust problems too early.

Automatic matching is also kept simple: it only scores keywords in the name, triggers, and description. That works for cases like "the user mentions a git workflow, so load the git-workflow skill," but it is not meant for complex intent classification. The project conventions that really take precedence still come from `AGENTS.md`, which in turn ranks below the Tiny Claw core rules.

## Key takeaways

- Skill-aware context lets the agent load a dedicated SOP for the task at hand.
- The context layer only assembles messages; it never executes tools.
- Which tools the model can see is decided jointly by skill-level narrowing and the globally enabled tools.
- The mechanism suits in-project workflow extensions and stays lightweight and testable.

To continue with the context topic, [08: Session-Isolated Memory](/en/2026/06/09/harness-agent/harness-agent-08-session-isolated-memory/) extends per-turn context into state boundaries that span entry points.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/07-技能感知上下文引擎.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
