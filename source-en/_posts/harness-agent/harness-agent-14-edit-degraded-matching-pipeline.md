---
title: "Building a Harness Agent from Scratch: Edit Tool Degraded Matching Pipeline"
date: "2026-06-09 09:13:00"
description: "How EditTool's layered degraded matching pipeline still safely locates a unique old_text when line endings, indentation, or leading and trailing whitespace differ."
keywords:
  - EditTool
  - degraded matching
  - local editing
  - text replacement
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
series_order: 14
tiny_claw_source: docs/tutorial/14-edit-分层降级匹配管线.md
permalink: /2026/06/09/harness-agent/harness-agent-14-edit-degraded-matching-pipeline/
---
> Series navigation: [Series index](/en/series/harness-agent/) | Previous: [13. Agent CLI Testing Strategy](/en/2026/06/09/harness-agent/harness-agent-13-agent-cli-testing-strategy/) | Next: [15. Real Provider Editing Demo](/en/2026/06/09/harness-agent/harness-agent-15-real-provider-edit-demo/)

## What this chapter covers

> Where this fits: back in Part 2, “Tools and the safety boundary,” this chapter digs into the matching strategy of `EditTool`, which makes the tool easier to use without giving up its safety guarantees: every match must be unique, contiguous, and explainable.

This chapter implements the layered degraded matching pipeline for the `edit` tool. It tolerates the line-ending, leading/trailing whitespace, and indentation mistakes models commonly make, while still requiring a unique match on a contiguous span.

By the end, you will understand why a safe editing tool can neither rely on strict string matching alone nor fall back to overly fuzzy matching.

## Overview

This article explains how the `edit` tool finds the right `old_text` when modifying a file. It is aimed at developers building file-editing tools for agents, code-modification tools, or automated refactoring tools. You will see why `edit` needs more than strict string matching but must not become too fuzzy, and how layered degraded matching strikes a balance between usability and safety.

## The problem

The input to a local editing tool is usually simple: a target file path, the old text to replace, and the new text. The hard part is the second item: the tool has to find where `old_text` actually sits in the real file.

Ideally, the model's `old_text` matches the file contents exactly and a plain string search is enough. In real projects, though, subtler cases come up all the time:

- The file uses CRLF while the model outputs LF.
- The model adds an extra blank line at the start or end when copying a code block.
- The model understood the code from a `read` result, but the multiline snippet it supplies lacks the file's original indentation.
- A piece of text appears multiple times, so the tool cannot tell which occurrence to edit.
- The model mistakenly copies the line numbers shown by the `read` tool into `old_text`.

A tool that only supports exact matching will fail constantly over tiny formatting differences. A tool that matches too loosely, for example by edit distance, semantic similarity, or stitching together separate spans, may change the wrong place. For a file-editing tool, failing is usually safer than guessing wrong.

That is why `edit` uses a conservative degradation pipeline. It starts with exact matching and relaxes the formatting requirements one level at a time, but every level must still map to a contiguous span of the original file, and only a unique match is accepted.

## Design goals

- **Safety**: every relaxed match must still pass a uniqueness check.
- **Determinism**: the result must be one contiguous span in the original file. It must not join separate sections or reorder lines.
- **Usability**: tolerate the line-ending, leading/trailing whitespace, and indentation mistakes models commonly make.
- **Explainability**: a successful result should identify which matching strategy was used.
- **Recoverability**: when there is no match or more than one, leave the file untouched and return an actionable error.
- **Respect tool boundaries**: matching only locates text within the file; creating files and overwriting whole files remain the job of other tools.

## Approach

The `edit` tool tries four matching levels in a fixed order:

1. Exact matching.
2. Newline-normalized matching.
3. Matching after `old_text.strip()`.
4. Matching after removing common indentation line by line.

Each level first collects candidate spans, then applies the same count check:

- `0` candidates: continue to the next level.
- `1` candidate: perform the replacement and save.
- Multiple candidates: fail immediately, leave the file unchanged, and return the matching line numbers.

```mermaid
flowchart TD
  A["old_text"] --> B["Exact match"]
  B -->|0| C["Newline-normalized match"]
  C -->|0| D["strip match"]
  D -->|0| E["Line-by-line common-indent match"]

  B -->|1| S["Replace and save"]
  C -->|1| S
  D -->|1| S
  E -->|1| S

  B -->|multiple| M["Fail: multiple matches<br/>return line numbers"]
  C -->|multiple| M
  D -->|multiple| M
  E -->|multiple| M

  E -->|0| N["Fail: old_text not found"]
```

The goal is not to match as often as possible, but to match only when the tool is sure enough. As soon as a level finds multiple candidates, the tool stops instead of trying a looser level, because a looser level can only be less certain.

## Implementation

The core file is `src/tiny_claw/_internal/tools/builtin/edit.py`.

Matching is centralized in `_find_unique_match()`:

```python
def _find_unique_match(content: str, old_text: str) -> MatchResult | None:
    for candidate in (
        _exact_match(content, old_text),
        _newline_normalized_match(content, old_text),
        _trim_space_match(content, old_text),
        _line_by_line_normalized_match(content, old_text),
    ):
        if candidate.spans:
            return candidate
    return None
```

This returns the first match result that has any candidates. Whether to actually replace is decided in `EditTool.run()`:

```python
match = _find_unique_match(original, old_text)
if match is None:
    raise ToolError(...)
if len(match.spans) > 1:
    raise ToolError(...)
```

With this split, each matching function only finds candidates and never decides whether a write may happen. The caller performs the uniqueness check in one place, so no strategy ends up with its own success criteria.

### Exact matching

Exact matching searches for `old_text` directly:

```python
def _exact_match(content: str, old_text: str) -> MatchResult:
    return MatchResult(
        strategy="exact",
        search_text=old_text,
        spans=_literal_spans(content, old_text),
    )
```

This is the most reliable strategy. When the model runs `read` first and copies a complete snippet, it usually matches here.

### Newline-normalized matching

Newline normalization handles differences between CRLF, CR, and LF. Both the file content and `old_text` are normalized to LF, but the returned spans still map back to offsets in the original file.

```python
normalized_content, offset_map = _normalize_newlines_with_offsets(content)
normalized_old_text = _normalize_newlines(old_text)
```

The offset map is the key design point. The tool cannot simply replace text in the normalized string, because that would clobber the file's original line endings. Matching can happen in the normalized view, but the write must land on the real span in the original file.

### Trimming leading and trailing whitespace

Models often add an extra blank line at the start or end of a code block. `_trim_space_match()` trims only the leading and trailing whitespace of `old_text`; it never touches whitespace inside the file content:

```python
trimmed = old_text.strip()
```

This level covers the "copied an extra blank line" case without tolerating arbitrary whitespace differences in the middle of the snippet, so matching stays fairly deterministic.

### Removing common indentation line by line

The most common problem with multiline snippets is indentation. The model might supply:

```python
message = f"Hello, {name}!"
return message
```

while the real file contains:

```python
    message = f"Hello, {name}!"
    return message
```

Line-by-line common-indent matching compares line contents after stripping the common indentation. It only handles the literal indentation prefix shared by every line:

```python
old_lines = _strip_common_indent_lines(old_text.strip("\r\n"))
```

The implementation compares literal prefixes, not visual width, so tabs and spaces are never treated as equivalent. This is a conservative choice: with mixed indentation, the tool would rather fail than infer the wrong thing.

When the indentation-normalized match is unique, the tool also applies the matched location's indentation to `new_text` if `new_text` is unindented:

```python
if match.strategy != "line_by_line_normalized" or not match.indent:
    return replacement_text
return _apply_indent_if_unindented(replacement_text, match.indent)
```

This lets the model write a natural, unindented snippet while the tool takes care of fitting it back into the right code block.

## Usage

Matching happens inside the `edit` tool, so users never pick a strategy explicitly. The recommended workflow is to read the file first and then supply enough context based on what was read:

```bash
TINY_CLAW_ENABLED_TOOLS=read,edit \
uv run tiny-claw run "Read greeting.py and change the return logic in greet to an uppercase greeting"
```

Typical tool arguments:

```json
{
  "path": "greeting.py",
  "old_text": "message = f\"Hello, {name}!\"\nreturn message",
  "new_text": "message = f\"Hi, {name}!\"\nreturn message.upper()"
}
```

If the code in the file is indented but `old_text` is not, the tool completes the replacement with the `line_by_line_normalized` strategy, as long as the line contents and common indentation map to exactly one location.

When there are multiple matches, the tool leaves the file unchanged. Add more context to `old_text` in that case, such as code near the function name or the surrounding lines.

## Testing

The primary matching tests are in `tests/test_tools.py`:

```bash
uv run pytest tests/test_tools.py
```

Key scenarios covered:

- Exact replacement.
- Multiline replacement.
- Text deletion.
- CRLF/LF newline normalization.
- Matching with `old_text.strip()`.
- Line-by-line common-indent matching.
- An unindented `new_text` inheriting the indentation of the match.
- Failing on unreliable mixed tab/space indentation.
- Missing `old_text`.
- Errors when multiple matches exist.
- A hint when `read` line numbers end up in `old_text` by mistake.

For full project verification:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy src
uv run pytest
```

## Trade-offs and caveats

First, the pipeline does not implement fuzzy edit-distance matching. Edit distance looks like it would raise the success rate, but for a tool that modifies files it brings a risk of false matches that are hard to explain. The rule for `edit` is: it may fail, but it must not guess wrong.

Second, relaxed matching still requires a contiguous span. The tool does not join non-adjacent fragments or reorder lines, so the replacement remains equivalent to one local string replacement.

Third, multiple matches fail immediately instead of falling through to a looser strategy. If a stricter level already has several candidates, the next level can only widen the candidate set or lower certainty.

Fourth, indentation normalization only handles a shared literal prefix and never infers tab width. That costs a little convenience but avoids risky guesses in code with mixed indentation.

Fifth, matching is not access control. Path boundaries, UTF-8 validation, file-existence checks, and atomic writes are still handled by the rest of `EditTool.run()`.

## Key takeaways

- The `edit` matching pipeline improves usability through layered degradation.
- Every level requires a unique match; safety comes before success rate.
- Line endings, leading/trailing whitespace, and common indentation are the formatting differences most worth tolerating in agent edits.
- Every match must map back to a contiguous span of the original file, so the replacement stays explainable.
- Any future matching strategy must preserve the same three guarantees: unique, contiguous, and explainable.

Next up: [15: Real Provider Editing Demo](/en/2026/06/09/harness-agent/harness-agent-15-real-provider-edit-demo/) adds verification of the edit tool through a real model.

---

> Source: Adapted from the Chinese tutorial `tiny-claw/docs/tutorial/14-edit-分层降级匹配管线.md`.
> Project: [barry166/tiny-claw](https://github.com/barry166/tiny-claw).
