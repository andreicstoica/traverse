<!-- 0cc5686f-45bc-4b9a-a824-6bb769f4f50b d44c3475-6c42-4a80-bd71-020ecb82c26e -->
# Dependencies and Environment Setup Plan

## Overview

Align Traverse v0 dependency and environment setup with the latest MVP plan, SQLite vector notes, and technical spec. Cover local indexing, embeddings, voice streaming, and cloud integration requirements end to end.

## Dependencies to Install

### Runtime Packages (Node / Extension Host)

- `ts-morph` — TS/JS AST extraction for symbols, exports, call graph.
- `tree-sitter` plus grammars (`tree-sitter-typescript`, `@tree-sitter/typescript`, `tree-sitter-python`, `tree-sitter-rust`, etc.) for multi-language symbol parsing.
- `better-sqlite3` — primary SQLite driver for the index.
- `sqlite-vec` extension **or** npm fallback `sqlite-vss`; load dynamically at startup.
- `ws` (or the `elevenlabs` SDK, which bundles a client) — real-time audio bridge to ElevenLabs/OpenAI Realtime APIs.
- `elevenlabs` — official JS SDK for STT/TTS streaming; keep credentials host-side.
- `openai` — summaries + optional Realtime voice; abstract provider selection.
- `@xenova/transformers` + `onnxruntime-node` — fully local embedding pipeline.
- `vscode-jsonrpc` (and optionally `vscode-languageserver-protocol`) — IPC between extension host and brain process.
- `dotenv` — load `.env` in the brain process before initializing services.
- `@vscode/ripgrep` **or** invoke the system `ripgrep` binary for BM25 candidate generation.

### Development / Type Packages

- `@types/ws` — WS typings if using raw `ws` package.
- Existing toolchain (TypeScript, ESLint, esbuild, VS Code types) already configured.

### External Binaries & OS Prereqs

- Install `ripgrep` (`brew install ripgrep` on macOS) when opting for the system binary.
- Download platform-specific `sqlite-vec` (`.dylib` on macOS) if not using `sqlite-vss`; ensure it’s reachable at runtime.

## Environment Variables (.env)

Create `.env` at project root and mirror `.env.example` without secrets. Key values:

```
OPENAI_API_KEY=...
OPENAI_MODEL=gpt-5-mini

ELEVENLABS_API_KEY=...
ELEVENLABS_MODEL=eleven_multilingual_v3
ELEVENLABS_VOICE_ID=21m00Tcm4TlvDq8ikWAM
# Optional real-time agent/session support
ELEVENLABS_AGENT_ID=...

EMBEDDING_MODEL=Xenova/bge-small-en-v1.5
# Alternative locals: nomic-ai/nomic-embed-text-v1.5, intfloat/e5-small-v2, etc.

TRAVERSE_INDEX_PATH=.traverse/index.sqlite
```

Expose the same vars in `src/brain/.env.d.ts` for type safety. Keep `.env` out of version control via `.gitignore`.

## Files to Create / Update

1. `package.json` — add runtime + dev dependencies above.
2. `.env` and `.env.example` — real secrets vs template placeholders.
3. `.gitignore` — ensure `.env`, `.env.*`, and `.traverse/` (index directory) are ignored.
4. `src/brain/.env.d.ts` — declare env variable typings consumed in the brain process.
5. Any bootstrap scripts that open SQLite must load `sqlite-vec`/`sqlite-vss` and set pragmas (`journal_mode=WAL`).

## Notes & Implementation Guidance

- **Vector storage:** Prefer `better-sqlite3` + dynamically loaded `sqlite-vec`. If build friction arises, switch to `sqlite-vss` (npm) while keeping the same schema shape. Match embedding dimension (e.g., 384 for MiniLM/bge-small).
- **Embeddings:** `@xenova/transformers` + `onnxruntime-node` pulls models locally; first run downloads ~100–200 MB. Cache embeddings keyed by chunk hash (`text_hash`).
- **Search:** Use `ripgrep` for BM25-like token hits; if bundling is preferred, ship `@vscode/ripgrep`, otherwise rely on system `rg` and document the requirement.
- **Voice pipeline:** Keep API keys in the extension host. The `ws` client streams mic audio to ElevenLabs Realtime; OpenAI Realtime API is a viable alternative—abstract the transport so either provider can plug in.
- **Environment loading:** Call `dotenv.config()` before initializing the brain process so database paths, keys, and model choices resolve reliably.
- **Fallback planning:** Recognize references to "GPT-5-mini" are forward-looking; default to `gpt-4o-mini`/`gpt-4-turbo` until newer models ship.

## Implementation Order

1. Install Node dependencies via `pnpm add ts-morph better-sqlite3 ws elevenlabs openai @xenova/transformers onnxruntime-node dotenv vscode-jsonrpc` and any required grammars; add `@types/ws` as dev dependency.
2. Acquire `sqlite-vec` binary or decide on `sqlite-vss`, then script database initialization to load the chosen extension and set up tables (`files`, `symbols`, `relations`, `chunks`, `embeddings`).
3. Ensure `ripgrep` availability—either add `@vscode/ripgrep` or document installing the system binary.
4. Author `.env` / `.env.example`, update `.gitignore`, and type definitions in `src/brain/.env.d.ts` before consuming env vars.
5. Wire `dotenv` loading, database setup, and embedding pipeline bootstrapping in the brain process (lazy-load embedder, enforce vector dims).
6. Integrate the voice streaming client (`elevenlabs`/`ws`), ensuring audio frames stay in extension host and never reach the webview directly without gating.
7. Finalize IPC wiring with `vscode-jsonrpc`, then proceed to higher-level features (chunking, graph building) once dependencies and env scaffolding are stable.