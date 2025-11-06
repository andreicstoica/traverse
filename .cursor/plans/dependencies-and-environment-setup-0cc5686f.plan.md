<!-- 0cc5686f-45bc-4b9a-a824-6bb769f4f50b d44c3475-6c42-4a80-bd71-020ecb82c26e -->
# Dependencies and Environment Setup Plan

## Overview

Set up all required dependencies for Traverse v0 based on MVP_Plan.md and Technical_Design_Spec.md. This includes parsing tools, local embeddings, vector storage, cloud LLM/STT/TTS services, and environment configuration.

## Dependencies to Install

### Core Runtime Dependencies

**Parsing & AST:**

- `ts-morph` - TypeScript/JavaScript AST parsing with full symbol extraction
- `tree-sitter` + language grammars (`tree-sitter-typescript`, `tree-sitter-python`, `tree-sitter-rust`, etc.) - Multi-language parsing
- `@tree-sitter/typescript` - TypeScript grammar for tree-sitter

**Search:**

- `@vscode/ripgrep` - VS Code's ripgrep wrapper (or `ripgrep-js` as alternative)

**Vector Database:**

- `sqlite-vec` - SQLite vector extension for embeddings storage
- `better-sqlite3` - SQLite driver (required by sqlite-vec)

**Local Embeddings:**

- `@xenova/transformers` - Run local embedding models (bge-small-en-v1.5, nomic-embed-text-1.5, etc.)
- Alternative: `@huggingface/transformers` or `llama.cpp` bindings

**Cloud Services (API Clients):**

- `openai` - OpenAI API client for GPT-5-mini (or `@anthropic-ai/sdk` if using Claude)
- `elevenlabs` - ElevenLabs SDK for STT and TTS

**IPC & Communication:**

- `vscode-jsonrpc` - JSON-RPC protocol for Brain ↔ Extension communication
- `vscode-languageserver-protocol` - Protocol types (optional, if using LSP-style)

**Utilities:**

- `crypto` - Node built-in (for hashing chunks)
- `path` - Node built-in (for file paths)
- `fs/promises` - Node built-in (for file I/O)

### Development Dependencies (already present)

- TypeScript, ESLint, esbuild - Already configured
- VS Code types - Already configured

## Environment Variables (.env)

Create `.env` file in project root with:

```
# OpenAI API (for GPT-5-mini summaries and Q&A)
OPENAI_API_KEY=sk-...

# ElevenLabs API (for STT and TTS)
ELEVENLABS_API_KEY=...

# Optional: Model selection
OPENAI_MODEL=gpt-4o-mini
ELEVENLABS_VOICE_ID=21m00Tcm4TlvDq8ikWAM  # Default voice
ELEVENLABS_MODEL_ID=eleven_multilingual_v2

# Optional: Local embedding model selection
EMBEDDING_MODEL=Xenova/bge-small-en-v1.5
# Alternatives: nomic-ai/nomic-embed-text-v1.5, intfloat/e5-small-v2

# Optional: Index location override (defaults to .traverse/index.sqlite)
TRAVERSE_INDEX_PATH=.traverse/index.sqlite
```

## Files to Create/Modify

1. **package.json** - Add all runtime dependencies
2. **.env** - Create new file with API keys (add to .gitignore)
3. **.env.example** - Create template without keys
4. **.gitignore** - Add `.env` and `.traverse/` directory
5. **src/brain/.env.d.ts** - TypeScript definitions for env vars (optional but recommended)

## Notes

- **sqlite-vec**: May require native compilation. Consider `@sqlite.org/sqlite-wasm` as fallback for web contexts, but for Node.js `better-sqlite3` + `sqlite-vec` is preferred.
- **Local embeddings**: `@xenova/transformers` runs in Node.js without Python. Models download on first use (~100-200MB).
- **ripgrep**: `@vscode/ripgrep` bundles ripgrep binary. Alternative: `ripgrep-js` (pure JS, slower).
- **GPT-5-mini**: Docs mention GPT-5-mini but this doesn't exist yet. Use `gpt-4o-mini` or `gpt-4-turbo` as fallback.
- **Environment loading**: Use `dotenv` package to load .env in Node.js processes (Brain process).

## Implementation Order

1. Install dependencies via `pnpm install`
2. Create `.env` and `.env.example` files
3. Update `.gitignore` to include `.env` and `.traverse/`
4. Add `dotenv` for env loading in Brain process
5. Create TypeScript env type definitions (`src/brain/.env.d.ts`)
6. Implement chunking logic with AST-aware symbol boundaries and large-symbol splitting
7. Set up `vscode-jsonrpc` client/server for Brain ↔ Extension communication