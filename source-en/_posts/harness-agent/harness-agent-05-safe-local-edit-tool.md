---
title: "Building a Harness Agent from Scratch: Implementing a Safe Local Edit Tool"
date: "2026-06-09 09:04:00"
description: "How to implement a safe EditTool that lets an agent replace a local span of text using unique matching, path validation, and atomic writes, instead of rewriting the whole file."
keywords:
  - EditTool
  - AI Agent edit tool
  - local replacement
  - atomic write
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
series_order: 5
tiny_claw_source: docs/tutorial/05-安全局部编辑工具.md
permalink: /2026/06/09/harness-agent/harness-agent-05-safe-local-edit-tool/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [04. A Controlled-by-Default Tool System](/en/2026/06/09/harness-agent/harness-agent-04-controlled-tool-system/) | Next: [06. Designing a Multi-Tool Concurrent Executor](/en/2026/06/09/harness-agent/harness-agent-06-parallel-tool-executor/)

## What this chapter covers

> Where this fits: Part 2, "Tools and the safety boundary," where this chapter applies the permission boundary to real file changes by showing how `EditTool` performs local replacements safely.

This chapter implements the `edit` tool, a safe way for an agent to change part of an existing file instead of rewriting the whole thing.

By the end of this chapter, the system can do the following:

- The model can request a local replacement with `path`, `old_text`, and `new_text`.
- The tool checks that the target file is inside the workspace, exists, is not a directory, and is UTF-8 text.
- The tool requires `old_text` to match exactly once. If it finds no match or several matches, it leaves the file alone.
- The tool tolerates differences in line endings, leading and trailing whitespace, and common indentation.
- Writes use atomic replacement and try to keep the original file permissions.

The key goal is to separate the model producing an edit from the system safely writing it to disk, so the tool owns the deterministic work of matching and saving.

## Overview

When an agent modifies a file, rewriting the entire file is often the riskiest option. The `edit` tool lets the agent change only a local span of text in an existing file, and it reduces the risk of mistakes through path restrictions, unique matching, layered fallback matching, atomic writes, and permission preservation. This article is for developers designing file-editing capabilities, tool systems, or code-modification workflows for agents.

## The problem

There are two common ways to let an agent modify a file: write the whole file, or make a local edit. Whole-file writes are easy to implement but risky. The model may not have read the entire file, or it may drop comments, formatting, the user's uncommitted changes, or edge-case logic while generating the new content.

Local edits suit agents better. The model supplies the `old_text` to replace and the `new_text` to put in its place, and the tool finds and replaces it in the real file. This separates generating code from modifying files safely, and leaves matching, uniqueness checks, and saving to the tool.

Local edits have their own pitfalls, though:

- `old_text` may use different line endings.
- The model may copy extra blank lines or drop indentation.
- `old_text` may match in more than one place.
- The target file may not exist, may be a directory, may not be UTF-8, or may sit outside the workspace.

`EditTool` is designed around these risks.

## Design goals

- **Safety**: only existing UTF-8 files inside the workspace can be edited.
- **Locality**: only the exact text span supplied by the model is replaced.
- **Uniqueness**: if the text matches zero times or more than once, nothing is written.
- **Robustness**: common differences in line endings, leading and trailing whitespace, and indentation are tolerated.
- **Recoverability**: failures return clear errors that help the model fix its input.
- **Consistency**: it plugs into `ToolRegistry` and `ToolExecutor` like any other tool.

## Approach

`EditTool` takes three parameters:

- `path`: a path relative to the workspace.
- `old_text`: the existing text to replace.
- `new_text`: the replacement text. An empty string deletes the match.

The tool validates the path and the file first, reads the text, and then tries several strategies in turn to find a unique match. It performs an atomic write only when it finds exactly one match.

```mermaid
flowchart TD
  A["tool call: edit"] --> B["validate path / old_text / new_text"]
  B --> C["read UTF-8 file"]
  C --> D["exact match"]
  D -->|0| E["newline-normalized match"]
  E -->|0| F["trim match"]
  F -->|0| G["line-by-line indentation-normalized match"]
  D -->|1| W["atomic write"]
  E -->|1| W
  F -->|1| W
  G -->|1| W
  D -->|multiple| X["fail: ask for more context"]
  E -->|multiple| X
  F -->|multiple| X
  G -->|multiple| X
  G -->|0| Y["fail: old_text not found"]
```

## Implementation

The core file is `src/tiny_claw/_internal/tools/builtin/edit.py`.

The tool declaration follows the shared `Tool` protocol:

```python
@dataclass(frozen=True)
class EditTool:
    root: Path

    @property
    def name(self) -> str:
        return "edit"
```

The parameter schema requires `path`, `old_text`, and `new_text`, and rejects any extra fields:

```python
"required": ["path", "old_text", "new_text"],
"additionalProperties": False,
```

At runtime, basic validation comes first:

```python
if not old_text:
    raise ToolError("edit tool requires a non-empty 'old_text' field")
if old_text == new_text:
    raise ToolError("edit tool requires 'old_text' and 'new_text' to be different")
```

The matching strategies run from strictest to most lenient:

```python
for candidate in (
    _exact_match(content, old_text),
    _newline_normalized_match(content, old_text),
    _trim_space_match(content, old_text),
    _line_by_line_normalized_match(content, old_text),
):
    if candidate.spans:
        return candidate
```

If there are multiple matches, the tool doesn't guess which one to change. Instead, it returns the line numbers as a hint:

```python
raise ToolError(
    "edit tool found multiple matches ... please provide more context"
)
```

The write goes through a temporary file and `os.replace()`, keeping the original file permissions:

```python
shutil.copystat(target, temp_path)
os.chmod(temp_path, stat_result.st_mode)
os.replace(temp_path, target)
```

On success, the observation includes the path, the matching strategy used, the starting line, the byte count, and a snippet preview, so the model can decide what to do next.

## Usage

`edit` is disabled by default, so you have to enable it explicitly:

```bash
TINY_CLAW_ENABLED_TOOLS=read,edit \
uv run tiny-claw run "Make a section in README clearer"
```

A typical tool input:

```json
{
  "path": "README.md",
  "old_text": "hello",
  "new_text": "hello tiny-claw"
}
```

To delete text, pass an empty string:

```json
{
  "path": "notes.txt",
  "old_text": "temporary line\n",
  "new_text": ""
}
```

The recommended pattern is to call `read` before `edit`. That way the model builds an `old_text` that is unique enough, based on the file's latest contents.

## Testing

Tool unit tests:

```bash
uv run pytest tests/test_tools.py
```

Engine flow tests:

```bash
uv run pytest tests/test_engine.py
```

Demo with a real provider:

```bash
OPENAI_API_KEY=<your-openai-api-key> uv run python tests/demo_edit_flow.py
```

Full verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

Key scenarios covered by the tests: exact matches, multi-line replacement, deleting text, newline normalization, leading and trailing whitespace, indentation normalization, permission preservation, paths that escape the workspace, missing files, multiple matches, and non-UTF-8 files.

## Trade-offs and caveats

The responsibilities of `edit` and `write` are deliberately kept apart: `edit` only modifies existing files, and creating files is left to `write`. This boundary keeps the model from accidentally generating an entire file when it only meant to change a small section, and it makes failures easier to interpret.

The matching strategies don't use fuzzy edit distance or semantic matching. The reason is simple: an edit tool should fail rather than guess wrong. Newline normalization, trimming, and line-by-line indentation normalization absorb the formatting slips that commonly happen when the model copies text, but every level still requires a unique match.

Indentation handling is conservative too. With mixed tabs and spaces, the tool uses the literal common prefix and doesn't try to infer visual width. A successful observation returns a snippet so the model can see where the change landed, but never the whole file, so a small edit doesn't cause a fresh round of context bloat.

## Key takeaways

- For changing existing files, `edit` is a better fit for agents than rewriting whole files.
- Unique matching is the core boundary that makes editing safe.
- Layered matching raises the success rate without giving up determinism.
- Atomic writes and permission preservation make the tool fit for real engineering work.
- Write-capable tools must be enabled explicitly, so the default side-effect surface stays small.

Continue with the tool deep dives in [06: Designing a Multi-Tool Concurrent Executor](/en/2026/06/09/harness-agent/harness-agent-06-parallel-tool-executor/), which looks at how to schedule multiple tool calls without compromising safety.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/05-安全局部编辑工具.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
