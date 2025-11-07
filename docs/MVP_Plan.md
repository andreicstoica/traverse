
# Traverse v0 — Local Index + Voice-Guided Codebase Navigator
_A VS Code extension with local indexing and cloud LLM/STT/TTS, designed to help you deeply understand unfamiliar codebases through interactive, narrated walkthroughs._

---

# 1. Overview

Traverse v0 aims to provide a **local-first**, **high-signal**, and **easy-to-use** assistant for exploring new codebases.  
The goal is not to rewrite Cursor or AMP, but to build a **personal walk-through tool** that:

✅ Understands your full codebase structure locally  
✅ Lets you ask questions via speech  
✅ Builds a **mini subgraph** representing the flow of logic relevant to the question  
✅ Walks through that flow step-by-step  
✅ Opens the relevant files and jumps to the right lines  
✅ Narrates each step with TTS  
✅ Answers small questions without losing the main walkthrough  
✅ Uses a **small, clean UI** (orb, mic, next, restart)

All code stays offline. LLM, STT, and TTS can be cloud-based. Index & vectors remain fully local.

---

# 2. Architecture

```
VS Code Extension
 ├── Webview UI (Orb, Mic, Next, Restart)
 │     └── Audio + commands → Extension Host
 ├── Extension Host (TypeScript)
 │     ├── Editor control (open, reveal line)
 │     ├── Voice bridge (ElevenLabs Realtime WebSocket)
 │     └── IPC with Brain Process (JSON-RPC / stdio)
 └── Brain Process (Node)
       ├── Indexer (ts-morph, tree-sitter)
       ├── Ripgrep (BM25-like tokensearch)
       ├── Embeddings (local-only)
       ├── SQLite vector DB
       ├── Retrieval + re-ranking
       ├── Mini subgraph builder
       └── Summarization (cloud LLM)
```

**Design principles**

- **Local-first**: no code or vectors leave the system.  
- **Minimal UI**, maximum clarity.  
- **Retrieval with real structure**, not naive grep/semantics.  
- **Fully resettable** at any point via Restart.

**v0 performance requirement**
- The VS Code extension host must stay responsive by offloading indexing, retrieval, and planning to a dedicated “Brain” process that is driven via JSON-RPC over stdio. The host’s job is to proxy user actions to that process and reflect the responses in the UI.

---

## Implementation Status (Nov 2025)

**Done**
- Repository reorganized into `client` (extension + webview), `conversation` (manager/orchestration), `codebase` (indexing, embeddings, retrieval, sqlite store), and `tools` (voice + summarization) so code now mirrors the Architecture diagram.
- Conversation manager scaffolds workspace indexing + retrieval over the shared SQLite DB, and the VS Code command exercises that flow.
- Embedding pipeline (Transformers.js) + chunk extraction write to SQLite; schema bootstrapping and WAL setup run automatically.
- Orb webview shell exists so UI wiring has a home.

**Still needed**
- Spin up the JSON-RPC/stdio “Brain” service so heavy indexing/retrieval work is fully off the VS Code thread (blocker for v0 responsiveness).
- Finish sqlite-vss vector search hookup (f1 currently stubbed) and add graph-based reranking.
- Build the mini subgraph, walkthrough plan builder, and side-question handler that feed the UI.
- Implement realtime voice loop (mic → ElevenLabs/OpenAI → TTS back to orb) and hook commands/buttons into conversation state.

---

# 3. Local Index

Stored under:

```
.yourproject/.traverse/index.sqlite
```

SQLite tables:

### 3.1 `files`
Stores file-level information.

```
path TEXT PRIMARY KEY
ext TEXT
size INT
mtime INT
hash TEXT
```

### 3.2 `symbols`
Each function or class.

```
id INTEGER PRIMARY KEY
file TEXT
name TEXT
kind TEXT   -- 'function', 'class', 'method', etc.
start_line INT
end_line INT
export INT   -- 1 or 0
```

### 3.3 `relations`
Imports + call graph edges.

```
src_sym INT
rel TEXT      -- 'imports' | 'calls'
dst_sym INT
```

### 3.4 `chunks`
One chunk per symbol.

```
id INTEGER PRIMARY KEY
file TEXT
symbol_id INT
start_line INT
end_line INT
text_hash TEXT
```

### 3.5 `embeddings`
Stored locally using sqlite-vec.

```
chunk_id INT PRIMARY KEY
dim INT
vec BLOB
```

---

# 3.5 Required Packages and Installation (v0)

Install Node/VSC-friendly libs (no React Native):

```bash
# Core
pnpm add ts-morph better-sqlite3 ws

# Vector search (pick one)
pnpm add sqlite-vss               # simple npm vector ext
# or plan to load sqlite-vec as a native extension at runtime (dedicated setup doc TBD)

# ElevenLabs (Realtime + REST)
pnpm add elevenlabs               # official JS SDK (Node/browser)
pnpm add -D @types/ws             # types for ws if needed

# Retrieval helpers
brew install ripgrep              # external binary for token search

# Local embeddings (Node-only options)
pnpm add @xenova/transformers onnxruntime-node    # Transformers.js + ONNX backend
```

Environment variables (development):

```
ELEVENLABS_API_KEY=...
ELEVENLABS_MODEL=eleven_multilingual_v2   # or desired voice/model
# If using Agents: ELEVENLABS_AGENT_ID=...
OPENAI_API_KEY=...                        # for summaries (gpt-4o-mini or similar)
```

Audio transport:
- Webview captures mic → posts raw/encoded frames to extension host
- Extension host opens ElevenLabs realtime WS and forwards frames
- Host receives TTS audio frames → posts back to webview for playback

Agent setup (optional):
- Create an Agent in the ElevenLabs dashboard (recommended) and store `ELEVENLABS_AGENT_ID`
- Alternatively, create a realtime session via API and use the returned WS URL per session

Notes:
- Do NOT use `@elevenlabs/react-native` in a VS Code extension.
- Keep API keys in the extension host; never expose to webview.
- `sqlite-vss` currently loads successfully, but the actual KNN query code still needs to be implemented (see §6 status note).
- JSON-RPC/stdio IPC plumbing between the extension host and the Brain service is now part of v0; schedulers should budget time for message definitions (`indexWorkspace`, `retrieve`, `planTrace`, `answerFollowup`) and process management.

---

# 4. Parsing Tools

### 4.1 TS/JS (full fidelity)
- `ts-morph`  
  Extracts:
  - exports
  - functions/classes
  - call expressions
  - imports (symbol-level)

### 4.2 Other languages
- `tree-sitter`  
  Extract:
  - functions/methods
  - imports
  - classes/types

### 4.3 Token search (BM25-like)
- **ripgrep**
  - Fast
  - Intelligent partial ranking of line numbers
  - Easy mapping to chunks

---

# 5. Embeddings (Local)

Use lightweight, local embedding models such as:

- `nomic-embed-text-1.5`
- `bge-small-en-v1.5`
- `e5-small`  
- or a code-specific ~150–300MB model

Embeddings are computed locally, stored locally, never leave the system.

v0 requirement: embeddings must be enabled and integrated into retrieval. Use Transformers.js with `onnxruntime-node` for a portable Node setup, or a local `llama.cpp` embedding server if preferred.

---

# 6. Retrieval & Scoring (f1–f4)

Retrieval pipeline:

### 6.1 f1 — Vector similarity
- Query text embedding
- Top-K cosine similarity

### 6.2 f2 — BM25 token hits
- `rg` for tokens
- Map matched lines → chunks
- Score based on frequency + distribution

### 6.3 f3 — Symbol/name match
- Filename match
- Symbol name match
- Partial/exact match bonuses

### 6.4 f4 — Graph proximity
If user is currently focused in a file or symbol, graph distance is:

- 0 → same symbol
- 1 → direct import or call
- 2 → indirect relation
- >2 → minor relevance

### Final score

```
S = 0.45*f1 + 0.30*f2 + 0.20*f3 + 0.05*f4
```

_Status (Nov 2025): scoring pipeline exists in code, but f1 is returning an empty result until sqlite-vss KNN wiring lands. Token/name heuristics (f2/f3) currently drive all hits._

### Seed selection

Choose the **top 3–5 highest S symbols** to start the trace.

---

# 7. Mini Subgraph Builder

This is the heart of Traverse.

### 7.1 Expand seeds

For each seed symbol:

- 1–2 hops in:
  - imports (`imports`)
  - callees (`calls`)
  - callers (reverse calls)

### 7.2 Prune

Limit to ~10–12 nodes:

- Remove low-scoring symbols  
- Remove off-topic nodes  
- Avoid giant files (unless strongly weighted)

### 7.3 Order

Order nodes so walkthrough makes intuitive sense:

1. Prerequisite dependencies  
2. Seed/central nodes  
3. Dependent/consuming nodes  

Sort ties by score.

### 7.4 Steps

Each step includes:

- File path  
- Symbol  
- Start line  
- End line  
- Summary (generated later)

---

# 8. Summaries (LLM)

Generated on demand using GPT-5-mini.

### Context provided

- Chunk text only  
- Neighbor symbol names (not code)  
- Task instruction:
  - Purpose (1–2 lines)
  - Inputs/outputs
  - How it fits into the flow
  - 1-sentence summary of logic  
  - No performance analysis unless asked

### Caching

Summaries saved by `text_hash` to avoid recomputation.

### Speech

Summary is spoken using ElevenLabs TTS (realtime stream via WS).

---

# 9. Walkthrough Workflow

### Initial flow

1. User asks: *“Walk me through authentication.”*  
2. Extension → Brain:
   ```
   { t: "query.flow", text: "Walk me through authentication" }
   ```
3. Brain:
   - Retrieval (f1–f4)
   - Seeds
   - Mini subgraph
   - Return ordered step list
4. UI updates:
   - Orb: thinking → walking
   - Show “Next” and “Restart”
5. User hits **Next**:
   - Brain generates summary
   - Host opens file + jumps to line
   - UI displays + TTS plays the blurb
6. Continue until steps exhausted  
7. UI switches to **FINISHED**

---

# 9.1 Setup Checklist (v0)

- ElevenLabs realtime WS working end-to-end (mic → WS → TTS playback)
- Local embeddings computed and persisted to SQLite
- `ripgrep` available on PATH and wired for token candidate gen
- Hybrid scoring f1–f4 active in planning
- Next/Restart buttons and voice commands both functional

---

# 10. Side Questions (v0 Limited)

If user asks: *“Why use Set.has(id) here?”*  
Or *“Why is this loop written this way?”*

Workflow:

1. Brain extracts a small context window (20–40 lines)  
2. LLM generates explanation  
3. TTS speaks it  
4. System immediately returns to the current step  
   *(no task stack in v0)*

---

# 11. UI (Minimal)

Webview panel includes:

### 11.1 ASCII Orb

States:

```
(·) idle
(◎) thinking
(◉) walking
(•) speaking
```

### 11.2 Buttons

- **Mic** — always visible  
- **Next** — visible only in WALKING  
- **Restart** — visible only in WALKING or FINISHED  

### 11.3 Log Area

- Shows summaries  
- Shows side Q&A answers  
- Cleared on Restart

### 11.4 State machine

```
HOME_IDLE → (query) → BUILDING_TRACE
BUILDING_TRACE → (trace.ready) → WALKING
WALKING → (last step) → FINISHED
WALKING/FINISHED → (Restart) → HOME_IDLE
```

---

# 12. VS Code Integration

### 12.1 Webview Panel

- `vscode.window.createWebviewPanel`  
- `enableScripts: true`  
- Custom HTML/JS/CSS

### 12.2 Commands

- `traverse.openPanel`  
- Webview → Extension messages:
  - `trace.next`
  - `trace.restart`
  - `mic.audioChunk`
  - `query.flow`

### 12.3 Editor Manipulation

Using VS Code APIs:

- **Open document**
  ```
  vscode.workspace.openTextDocument(uri)
  vscode.window.showTextDocument(doc)
  ```

- **Jump to line**
  ```
  editor.revealRange(range, vscode.TextEditorRevealType.InCenter)
  ```

### 12.4 Brain Process IPC

- Spawned Node process:
  - `child_process.spawn`
  - communicates over stdio
- JSON messages

---

# 13. External Tools (Required)

| Purpose | Tool | Notes |
|---------|------|--------
| Token search | **ripgrep** | Candidate generation
| TS/JS AST | **ts-morph** | High-fidelity symbols & calls
| Multi-language parsing | **tree-sitter** | Function/class/import detection
| Local embeddings | nomic-embed / bge-small / e5-small | Local model
| Vector storage | **sqlite-vec** or sqlite-vss | Embedded vector DB
| LLM | **GPT-5-mini** | Summaries + tool calls
| STT | **ElevenLabs** | Streaming
| TTS | **ElevenLabs** | Narration

---

# 14. What’s Not in v0

- Walk history  
- Multi-level task stack  
- Inline code lenses  
- Full multi-chunk files  
- Multi-hop editing suggestions  
- In-editor highlighting  

---

# 15. Roadmap After v0

Optional for later:

- Multi-file context windows  
- Proper interruption handling (task stack)  
- Pre-computed trace templates (e.g., API flow explorer)  
- Flow diagrams (graphviz-like)  
- Inline annotations in the editor  
- Index diffing between branches  

---

# ✅ End of Specification
