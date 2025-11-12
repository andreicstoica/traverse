
# Traverse v0 — Local Index + Voice-Guided Codebase Navigator
_A VS Code extension with local indexing and cloud LLM/TTS, designed to help you deeply understand unfamiliar codebases through interactive, narrated walkthroughs._

---

# 1. Overview

Traverse v0 aims to provide a **local-first**, **high-signal**, and **easy-to-use** assistant for exploring new codebases.  
The goal is not to rewrite Cursor or AMP, but to build a **personal walk-through tool** that:

✅ Understands your full codebase structure locally  
✅ Lets you ask questions via text input  
✅ Builds a **mini subgraph** representing the flow of logic relevant to the question  
✅ Walks through that flow step-by-step  
✅ Opens the relevant files and jumps to the right lines  
✅ Narrates each step with TTS  
✅ Answers small questions without losing the main walkthrough  
✅ Uses a **small, clean UI** (orb, text input, next, restart)

All code stays offline. LLM and TTS can be cloud-based. Index & vectors remain fully local.

---

# 2. Architecture

```
VS Code Extension
 ├── Sidebar Webview (Orb, Text Input, Next, Restart, Log)
 │     ├── ElevenLabs Conversation (browser SDK + client tools)
 │     └── Voice UI state machine (ASCII orb, log, controls)
 ├── Extension Host (TypeScript)
 │     ├── ConversationManager (per-workspace session lifecycle)
 │     ├── BrainClient (JSON-RPC bridge + `trace.*` fan-out)
 │     ├── VoiceSessionManager (signed URL broker for ElevenLabs)
 │     ├── TraverseSettingsManager + Settings webview
 │     └── TODO: Editor control (open document, reveal range)
 └── Brain Process (Node)
       ├── SQLite cache (`.traverse/index.sqlite`, WAL tuned)
       ├── Indexer (ts-morph + tree-sitter symbol extraction)
       ├── Retrieval (hybrid f1–f4 scoring + ripgrep fallback)
       ├── Trace planner (`tracePlanner.ts`) + summary caching
       └── GPT-5-mini summarizer (`stepSummaries.ts`)
```

**Design principles**

- **Local-first**: no code or vectors leave the system.  
- **Minimal UI**, maximum clarity.  
- **Retrieval with real structure**, not naive grep/semantics.  
- **Fully resettable** at any point via Restart.

**v0 performance requirement**
- The VS Code extension host must stay responsive by offloading indexing, retrieval, and planning to a dedicated “Brain” process that is driven via JSON-RPC over stdio. The host’s job is to proxy user actions to that process and reflect the responses in the UI.

---

## Implementation Status (Nov 10, 2025)

**Done**
- Repository reorganized into `client` (extension + webview), `conversation` (manager/orchestration), `codebase` (indexing, embeddings, retrieval, sqlite store), and `tools` (voice + summarization) so code mirrors the Architecture diagram.
- SQLite schema (files, symbols, relations, chunks, embeddings) now bootstraps with WAL/vacuum settings, and indexing only re-runs for conversations whose workspace files changed.
- Indexing/retrieval/planning live in a dedicated JSON-RPC Brain worker (`brain/startConversation`, `brain/retrieveSymbols`, `brain/planTrace`), and it emits `index.ready` / `index.error` / `trace.ready` / `trace.step` so the host/webview stay responsive.
- Chunk extraction + embedding persistence pipe into SQLite + `sqlite-vss`, ripgrep token hits, and symbol/name heuristics; the hybrid scorer feeds a graph-based reranker that seeds `tracePlanner.ts`.
- `tracePlanner.ts` enforces <=12 nodes, depth<=2, branching<=3, orders dependencies → seeds → dependents → context, and streams summaries as it emits walk steps.
- Step summaries call GPT-5-mini once per `chunks.text_hash`, persist in `chunk_summaries`, and hydrate every `TracePlanPayload` step with `summaryId`, `summaryText`, and `ttsText` so ElevenLabs can speak immediately.
- Traverse now ships with a dedicated **Settings** view + `TraverseSettingsManager` that stores OpenAI/ElevenLabs keys via VS Code secrets, reapplies them to `process.env`, backfills default model IDs, and prompts the user to reload the window so the Brain picks up changes without editing `.env`.
- The sidebar webview implements the full ASCII orb UI, text input/next/restart controls, scrollable log, and UI state machine, and it mirrors Brain progress + trace metadata as events stream in.
- `VoiceSessionManager` exchanges ElevenLabs signed URLs for TTS narration, hands them to the webview, and the ElevenLabs browser SDK now runs entirely inside the sidebar with client tools for `generateTraverse`, `nextStep`, and `logStep`, plus voice state/error reporting back to the host.

**Still needed**
- Milestone 3 voice loop follow-ups: wire `openFile`, `findSymbol`, and `answerFollowup` client tools end-to-end (host handlers + Brain RPC), keep conversation pointers in sync when the Agent barges in, and surface follow-up summaries in the log.
- Manual “index test” button / diagnostics to poke the Brain without the Agent, so UI regressions are easier to debug.
- Milestone 4 reliability: regression tests for indexing/retrieval/trace-planning, Brain lifecycle hardening for restart/voice hang-ups, README setup that covers the new Settings view, and dry-runs across 2–3 repos for latency + narration quality.

---

## 2.1 Runtime Data Flow (Mermaid)

```mermaid
sequenceDiagram
    autonumber
    participant User
    participant UI as Sidebar Webview
    participant Agent as ElevenLabs Agent<br/>(browser SDK)
    participant Host as Extension Host
    participant VoiceMgr as Voice Session Manager
    participant API as ElevenLabs API
    participant Brain as Brain Worker
    participant SQLite as SQLite Index

    User->>UI: Type question + Enter
    UI->>Host: `generateTraverse` (question)
    Host->>Brain: `brain/startConversation` (if new ID)
    Brain->>SQLite: diff + refresh index
    Brain-->>Host: `index.ready`
    Host->>Brain: `brain/planTrace` (question)
    Brain->>SQLite: hybrid retrieval + trace build
    Brain-->>Host: `trace.ready` (steps metadata)
    Brain-->>Host: `trace.step` (stream summaries)
    Host->>VoiceMgr: startSession()
    VoiceMgr->>API: request signed URL
    API-->>VoiceMgr: signed URL + expiry
    VoiceMgr-->>Host: realtime session descriptor
    Host-->>UI: deliver session credentials
    UI->>Agent: startSession(signedUrl, client tools)
    Agent-->>UI: Connected / Ready
    Host-->>UI: update orb/log + cache plan

    loop Advance steps
        User->>UI: Click Next
        UI->>Host: `nextStep`
        Host-->>UI: step payload (summary, file span)
        Host->>Agent: Provide summary text for narration
        Agent-->>UI: Narrates step via TTS
    end

    UI->>Host: `restart`
    Host->>Brain: swap conversation ID, reset trace
```

---

# 3. Local Index

Stored under:

```
.yourproject/.traverse/index.sqlite
```

SQLite tables:

### Refresh strategy
- `brain/startConversation` triggers indexing only when the workspace starts a new conversation ID; otherwise results are reused to keep the Brain idle.
- When triggered, `workspaceIndexer` compares file size + `mtime` to skip unchanged files and prunes stale rows across `files`, `symbols`, `chunks`, `relations`, and `embeddings` before writing fresh data.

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

# ElevenLabs (Agents + REST)
pnpm add elevenlabs               # official JS SDK (browser + Node)
pnpm add -D @types/ws             # only if we later add raw WS fallbacks

# Retrieval helpers
brew install ripgrep              # external binary for token search

# Local embeddings (Node-only options)
pnpm add @xenova/transformers onnxruntime-node    # Transformers.js + ONNX backend
```

Environment variables (development):

```
ELEVENLABS_API_KEY=...
ELEVENLABS_MODEL=eleven_multilingual_v2   # or desired voice/model
ELEVENLABS_AGENT_ID=...                   # Agents API session entry point
OPENAI_API_KEY=...                        # for summaries (gpt-5-mini or similar)
```

Voice transport (Agents-centric):
- Webview starts an ElevenLabs **Conversation** session using the configured Agent ID; the SDK handles TTS playback entirely inside the client sandbox. Note: VS Code webviews do not support microphone access (`getUserMedia`), so user input is text-based. We skip `getUserMedia` entirely and call `Conversation.startSession` without supplying an audio stream.
- All user prompts (initial question, follow-ups, interrupts) are serialized text events sent through `voiceConversation.sendMessage` / `sendText`, so the Agent behaves exactly as if STT had produced the transcript. `voiceConversation.interrupt()` still works because it only manipulates the SDK transport, not the microphone.
- The Agent triggers the standardized client tools (`generateTraverse`, `openFile`, `findSymbol`, `nextStep`, `answerFollowup`, `logStep`) when it needs the VS Code host to act; handlers live in the host/webview bundle and can call the Brain process or VS Code APIs.
- When we need deterministic pacing (e.g., ensure the editor jumps to a file before narration starts), the host can delay posting summary text to the Agent by ~2 seconds. This keeps playback and visual focus in sync even though the session is text-driven.
- Optional **server tools** can proxy into the Brain or other services, but v0 relies primarily on client tools.
- The host injects text responses (summaries, side answers) back into the conversation session; ElevenLabs handles TTS narration.

Agent setup:
- Create an Agent in the ElevenLabs dashboard, enable client tools, and store `ELEVENLABS_AGENT_ID`.
- Document each tool name/parameter clearly so the Agent knows when to call them (e.g., `generateTraverse`, `nextStep`, `answerFollowup`, `openFile`, `findSymbol`, `logStep`).
- Keep API keys scoped to the extension host; do not expose secrets to the webview runtime.

Notes:
- `sqlite-vss` powers vector lookups today via `vss_search`, and the Brain automatically falls back to a linear scan if the extension is missing so retrieval never hard-fails.
- JSON-RPC/stdio IPC between the extension host and the Brain worker is live; new UI/voice surfaces should continue to ride the existing `brain/startConversation`, `brain/retrieveSymbols`, and `brain/planTrace` methods + event stream instead of inlining work on the host thread.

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

_Status (Nov 10, 2025): all four signals are active — f1 runs against `sqlite-vss` (with linear fallback), ripgrep and symbol/name heuristics feed f2/f3, and the relations graph powers the f4 boost._ 

### Seed selection

Choose the **top 3–5 highest S symbols** to start the trace.

---

# 7. Mini Subgraph Builder

This is the heart of Traverse.

### 7.1 Expand seeds

For each seed symbol:

- 1–2 hops in (implementation clamps via `MAX_GRAPH_DEPTH = 2` and `MAX_BRANCHING = 3`):
  - imports (`imports`)
  - callees (`calls`)
  - callers (reverse calls)

### 7.2 Prune

Hard cap of 12 nodes (`MAX_TRACE_NODES = 12`):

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

Each step includes (per `TracePlanPayload` + `trace.step` stream):

- `symbolId`, file path, symbol name, start line, end line  
- Graph metadata (`depth`, `role` = dependency → seed → dependent → context)  
- Retrieval score snapshot  
- Pre-generated summary bundle (`summaryId`, `summaryText`, `ttsText`) so narration can start as soon as the step arrives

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

Summaries saved by `text_hash` in the SQLite `chunk_summaries` table to avoid recomputation + redundant LLM calls.

### Speech

Summary text is handed to the ElevenLabs Agent, which narrates it immediately via the active conversation session.

---

# 9. Walkthrough Workflow

### Initial flow

1. User types a question in the text input field (e.g., *"Walk me through authentication"*) and presses Enter. The sidebar webview resets the orb/log if a previous trace was in progress and posts `generateTraverse` to the host.
2. The host ensures a `ConversationManager` exists for the workspace, (re)starts the Brain conversation if needed, and posts `BUILDING_TRACE` state back to the sidebar so the orb shows "thinking".
3. `brain/planTrace` retrieves seeds (f1–f4), builds the trace, hydrates summaries, and streams `trace.ready` + `trace.step`. Sidebar log entries annotate `[Brain]` progress while `traceMeta` reflects total steps.
4. `VoiceSessionManager` calls `createRealtimeSession()`, which hits ElevenLabs' signed-URL endpoint with the configured `ELEVENLABS_AGENT_ID`. The resulting `{ signedUrl, agentId }` is sent back to the webview via `sidebar/voiceSession`, along with a `voiceStatus=started` event for UI state.
5. The webview loads the ElevenLabs browser SDK (`@11labs/client` UMD bundle) and calls `Conversation.startSession({ signedUrl, clientTools })`. From there the SDK owns TTS playback; the sidebar pushes orb + status updates.
6. The host opens the first step's file/range and posts the summary text to the Agent for narration (via `voiceConversation.sendMessage`). Because there is no microphone stream, we can optionally wait ~2 seconds before sending the text so the editor change lands before TTS starts. The Agent then speaks the summary, and the sidebar logs `[Brain] Step N: …` plus `[Agent]` captions as ElevenLabs messages arrive.
7. `Next` advances via the UI button. Each advance only touches cached plan data—no extra Brain RPC—and the host keeps the Agent + UI in lockstep by echoing `sidebar/step` payloads and providing summary text for narration.
8. Users can type follow-up questions in the same text input field at any time. The sidebar both restarts the Brain flow (`generateTraverse`) and forwards the typed text into the active conversation session so the Agent can acknowledge/interject between steps even without STT.
9. Clicking Restart or encountering an error triggers cleanup; the host disposes the cached ElevenLabs session, tells the UI to drop back to `HOME_IDLE`, and restarts the conversation pointer so the next question is clean.
10. Once all steps are consumed the UI flips to **FINISHED**, the Agent announces completion, and the Restart button lets the user immediately start a fresh conversation without reloading VS Code.

---

# 9.1 Setup Checklist (v0)

- Traverse **Settings** view (Activity Bar → Traverse → Settings) stores valid OpenAI + ElevenLabs API keys so the secrets manager can hydrate `process.env` before the Brain or voice stack boots.
- ElevenLabs Agent session works inside the webview (TTS narration only) and can successfully call the registered client tools. User input is text-based due to VS Code webview microphone access limitations.
- Local embeddings computed and persisted to SQLite
- `ripgrep` available on PATH and wired for token candidate gen
- Hybrid scoring f1–f4 active in planning
- Next/Restart buttons functional

### 9.2 Runtime Contract (Webview ↔ Host ↔ Brain ↔ Agent)

1. **Conversation session** — Webview boots an ElevenLabs Agent session with no microphone stream. The sidebar forwards every typed question or follow-up via `voiceConversation.sendMessage`, the Agent narrates responses via TTS, and it can call the registered client tools.
2. **Tool dispatch** — When the Agent calls a tool (`generateTraverse`, `openFile`, `findSymbol`, `nextStep`, `answerFollowup`, `logStep`), the VS Code host executes the matching handler.
3. **Brain RPC** — Handlers that require reasoning (plan/retrieve/answer) forward JSON-RPC calls to the Brain process (`brain/startConversation`, `brain/planTrace`; `answerFollowup` will join once implemented). File/UI actions (open, scroll, orb state) stay local to the host/webview.
4. **Streaming events** — The Brain emits progress (`index.progress`, `trace.ready`, `trace.step`, `trace.done`). The host fans those events out to:
   - The webview (update orb, log, controls)
   - The ElevenLabs Agent (provide textual narration payloads)
5. **Narration loop** — For each step, the host shares the summary text with the Agent (optionally after a short delay to let the editor jump settle); the Agent speaks it via TTS. Users advance steps by clicking the Next button or typing follow-up questions.
6. **Restart + recovery** — Hitting Restart (or typing a new question that triggers `generateTraverse`) cancels the current Brain trace, clears UI state, and restarts the flow from step 1.

### 9.3 Client Tool Surface (v0)

- `generateTraverse` — **Implemented**: reruns indexing/embeddings when necessary, asks the Brain for a fresh trace, and hands the resulting stack of steps back to the Agent to begin narration.
- `openFile` — **TODO**: will open a workspace file in VS Code so the user can follow along visually once host handlers are wired.
- `findSymbol` — **TODO**: will reveal a specific symbol or line range inside the active editor to keep the walkthrough aligned with the narration.
- `nextStep` — **Implemented**: advances to the next step in the traversal stack (triggered by the Next button).
- `answerFollowup` — **Planned**: inserts a transient step that answers a side question, appends it to the log, and then resumes the original traversal pointer once the Brain RPC lands.
- `logStep` — **Implemented**: appends scrollable log entries describing what just occurred (tool invocation, summary text, warning, etc.) so the user can review the session history.

### 9.4 Voice Session Lifecycle (Nov 2025 build)

1. **Text submitted** → user types a question and presses Enter. The sidebar resets UI state if needed and posts `{ type: 'generateTraverse', question }` to the host.
2. **Host broker** → `VoiceSessionManager` calls `createRealtimeSession()` (requires `ELEVENLABS_API_KEY` + `ELEVENLABS_AGENT_ID`) and responds with `{ signedUrl, agentId, expiresAt }` via `sidebar/voiceSession`, plus a `voiceStatus=started` notification for the UI.
3. **Webview connection** → the ElevenLabs browser SDK (`@11labs/client` UMD) starts the conversation *without requesting `getUserMedia`*. Client tools (`generateTraverse`, `nextStep`, `logStep`) are injected, and SDK callbacks (`onConnect`, `onDisconnect`, `onModeChange`, `onError`) update the orb + status indicators.
4. **Narration loop** → as the Agent speaks summaries via TTS, the sidebar relays chat transcripts into the log, accepts Agent-triggered tool calls, and keeps `sessionActive` state in sync with host `voiceStatus` events. Summary text is pushed via `voiceConversation.sendMessage`, and we can delay that push briefly (≈2s) when we need editor navigation to finish before playback.
5. **Restart or error** → clicking Restart or encountering an error posts `{ type: 'voice/stop' }` or `{ type: 'restart' }`, the host clears the cached session, and both sides drop back to `HOME_IDLE`. Errors (`voice/error`) are surfaced with readable copy so the user knows to reconfigure keys or retry.
6. **Hot reload path** → saving settings prompts a VS Code reload, which tears down the Brain + voice managers so credentials are reapplied before the next question.

---

# 10. Side Questions (v0 Limited)

If user asks: *“Why use Set.has(id) here?”*  
Or *“Why is this loop written this way?”*

Workflow:

1. Brain extracts a small context window (20–40 lines)  
2. LLM generates explanation  
3. ElevenLabs Agent narrates the text  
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

### 11.2 Controls

- **Text Input** — always visible, accepts questions and follow-ups  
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
- Webview ↔ Extension messages (implemented via ElevenLabs client tools):
  - `generateTraverse` — start or restart a walkthrough (re-index + rebuild trace)
  - `openFile` — open a file in VS Code
  - `findSymbol` — jump to a symbol/line range in the current editor
  - `nextStep` — advance to the next step in the traversal stack
  - `answerFollowup` — insert a transient node for a side question, then resume
  - `logStep` — append a structured entry to the scrollable log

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

### 12.5 Settings View & Secret Storage

- `traverse.settings` webview shares the same view container as the sidebar and renders a simple form (OpenAI + ElevenLabs keys). Messages:
  - `settings/ready` → host replies with `settings/data`.
  - `settings/save` → host sanitizes payload, persists secrets, and emits `settings/saveResult`.
- `TraverseSettingsManager` backs the view:
  - Loads secrets from `context.secrets` (`traverse.secret.openaiApiKey`, `traverse.secret.elevenLabsApiKey`).
  - Reapplies them to `process.env` along with defaults for `OPENAI_MODEL`, `ELEVENLABS_MODEL`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_AGENT_ID`, `EMBEDDING_MODEL`, and `TRAVERSE_INDEX_PATH`.
  - Prompts the user to reload VS Code so a fresh Brain/voice worker inherits the new credentials.
- Secrets no longer live in `.env` by default; `.env` is optional during development but runtime settings are source-of-truth and synced across reloads.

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
| TTS | **ElevenLabs** | Narration (text input only; VS Code webviews do not support microphone access)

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
