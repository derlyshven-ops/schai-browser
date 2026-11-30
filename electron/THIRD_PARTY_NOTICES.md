# Third-party notices — Schai Desktop

## OpenAI Codex

Parts of the Schai agent are derived from or adapted from **OpenAI Codex**
(https://github.com/openai/codex, commit 824b766, October 2026).

Copyright 2025 OpenAI. Licensed under the Apache License, Version 2.0.
The full license text is in `licenses/openai-codex-LICENSE.txt`; the upstream NOTICE file
is in `licenses/openai-codex-NOTICE.txt`.

| Schai file | Derived from (Codex) | What was taken | Schai changes |
|---|---|---|---|
| `agent/apply-patch.js` | `codex-rs/apply-patch/src/{parser,streaming_parser,seek_sequence,file_update,text_file}.rs` | Patch format, parser, fuzzy line matching, line-ending-preserving replacement | Ported from Rust to JavaScript; the whole patch is computed before anything is written (all-or-nothing); Russian errors |
| `agent/compaction.js` | `codex-rs/core/src/compact.rs`, `codex-rs/prompts/templates/compact/*.md` | Auto-compaction approach, summary prompt and summary prefix | Translated to Russian; adapted to the text tool-call transcript; ledger of changed files; fallback to pruning |
| `agent/agents-md.js` | `codex-rs/core/src/agents_md.rs` | AGENTS.md discovery from project root to cwd, `AGENTS.override.md`, 32 KiB cap | User-level file in `~/.schai`, `CLAUDE.md` as a fallback name |
| `agent/sandbox.js` | `codex-rs/sandboxing/src/seatbelt.rs`, `denial.rs` | Seatbelt workspace-write policy with writable roots as `-D` params, protected metadata paths, fixed `/usr/bin/sandbox-exec`, denial heuristics | Allow-by-default profile with a write allowlist; package-manager caches as writable roots |
| `agent/exec-sessions.js` | `codex-rs/core/src/unified_exec`, `core/src/tools/handlers/shell_spec.rs` | `exec_command` / `write_stdin` design: yield windows, session ids, output since last read, head+tail truncation | JavaScript implementation; PTY via a small Python helper instead of a native module |

All modifications are by Schai. See the repository LICENSE for Schai Browser and the bundled upstream notices for third-party terms.

## DeepSeek Harness

Copyright 2026 DeepSeek. MIT License. The YAML frontmatter reader in
`agent/project-skills.js` adapts `parseFrontmatter` and `findClosingFrontmatter`
from [skill-filesystem](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/skill/skill-filesystem/src/index.ts).
The original MIT text is in `licenses/deepseek-harness-LICENSE.txt`. Schai
adds project-local path checks, byte limits and explicit user invocation.
Further adaptations from the same revision:

- `agent/provider-adapters.js`: system prompt and conversation separation from [llm-pi-ai context.ts](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/llm/llm-pi-ai/src/context.ts), converted to CommonJS and bound to Schai's transport.
- `agent/subagent-review.js`: separate-context delegation contract from [tool-subagent](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/subagent/tool-subagent/src/index.ts), adapted to a bounded read-only review in the current project.
- `agent/team-review.js`: dependency validation and task-board semantics adapted from [agent-team/task-graph.ts](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/team/agent-team/src/task-graph.ts) and per-chat durable task commits adapted from [TeamJournal](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/team/agent-team/src/journal.ts).
- `agent/mcp-discovery.js`: per-agent on-demand MCP tool loading adapted from [mcp-client/tool-loading.ts](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/mcp/mcp-client/src/tool-loading.ts).

## Cordis and Cosmokit

Schai GPT uses `@deepseek-ai/cordis` for its plugin scopes. Cordis and its
`@deepseek-ai/cosmokit` dependency are copyright 2021-present Shigma,
licensed under MIT. The full license is in `licenses/cordis-LICENSE.txt`.
