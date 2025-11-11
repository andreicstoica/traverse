
# Traverse v0 — Technical Design Specification  
*Local Code Indexer + Voice-Guided Flow Navigator for VS Code Extension Store*

**Author:** Andrei  
**Status:** Draft (v0.1)  
**Last Updated:** 2025-11-10  

---

# 1. Summary

Traverse v0 is a VS Code extension that provides **voice-driven, guided codebase walkthroughs** using a local indexing engine and a cloud LLM. Users can ask high-level questions (e.g., *“Walk me through authentication”*) and the system will:

1. Build a **local semantic & structural index** of the workspace.  
2. Identify the symbols most relevant to the query.  
3. Construct a **mini subgraph** representing flow across files/symbols.  
4. Present a **step-by-step narrated walkthrough**, opening files at relevant locations.  
5. Handle **small contextual interruptions** (e.g., *“Why this line?”*) with local code slices.  

All code remains local; only minimal required snippets for summarization or Q&A are sent to cloud-based LLM/STT/TTS (or OpenAI Realtime API if chosen).

## 1.1 Current Implementation Snapshot (Nov 10, 2025)
- **Brain + index:** Repo is split into `client`, `conversation`, `codebase`, and `tools`. The JSON-RPC Brain worker (`brain/startConversation`, `brain/retrieveSymbols`, `brain/planTrace`) keeps the SQLite index (WAL + incremental updates) off the extension thread and emits `index.ready` / `index.error` / `trace.*` so the UI stays responsive.
- **Retrieval & planning:** Chunk extraction + embeddings flow into SQLite + `sqlite-vss`, ripgrep/token hits and symbol/name heuristics run in parallel, and the relations graph powers reranking before `tracePlanner.ts` expands ≤12 nodes (depth≤2, branching≤3) and orders dependencies → seeds → dependents → context.
- **Summaries & streaming:** `stepSummaries.ts` caches GPT-5-mini output per `chunks.text_hash`, and `planTrace` streams `trace.ready` + `trace.step` payloads that already include `summaryId`, `summaryText`, and `ttsText` so narration can start immediately.
- **Voice + UI:** The sidebar webview now implements the ASCII orb, Mic/Next/Restart controls, scrollable log, and runtime state machine; it mirrors Brain events, captures Agent transcripts, and posts `voice/start`, `voice/stop`, `generateTraverse`, and `nextStep` events back to the host.
- **Settings + secrets:** `TraverseSettingsManager` + the new Settings view store OpenAI/ElevenLabs API keys via VS Code secrets, push them into `process.env` (with defaults for model IDs + index paths), and prompt a window reload so the Brain + voice workers pick up changes without editing `.env`.
- **Voice session lifecycle:** `VoiceSessionManager` creates ElevenLabs signed URLs when the Mic is pressed, the sidebar loads the ElevenLabs browser SDK (`@11labs/client` UMD) to start the Agent conversation, and client tools (`generateTraverse`, `nextStep`, `logStep`) keep the Agent, host, and UI in sync.

**Remaining focus**
- Wire the rest of the client tools end-to-end (`openFile`, `findSymbol`, `answerFollowup`) so the Agent can control the editor and handle side questions mid-walkthrough.
- Build diagnostics (e.g., manual “index test” button) plus README/setup polish that calls out the Settings view requirement.
- Milestone 4 reliability: regression tests for indexing/retrieval/trace-planning, Brain lifecycle hardening for restart/voice failures, and real-repo dry runs for latency + narration quality.

---

# 2. Goals and Non-Goals

## 2.1 Goals
- Provide an intuitive, voice-driven interface for understanding unfamiliar codebases.
- Fully local indexing:
  - Code never leaves the device.
  - Embeddings stored locally in SQLite.
- High-quality semantic + structural search using:
  - Embeddings (local)
  - BM25 token search (ripgrep)
  - Symbol/name matching
  - Graph proximity
- Generate guided walkthroughs:
  - Automatically open correct files
  - Jump to relevant lines
  - Narrate each step via TTS
- Support simple interruptions without losing walkthrough state.

## 2.2 Non-Goals (v0)
- Code modification or AI-assisted editing
- Cross-project history or analytics
- Multi-level task stack (simple single-step interruptions only)
- Inline code highlighting or code lenses
- Real-time index diffing or branch comparison
- Offline LLM or TTS (considering OpenAI Realtime API which provides unified STT/TTS)

---

# 3. System Architecture

```
VS Code Extension
 ├── Sidebar Webview
 │     ├── ASCII orb renderer + UI state machine
 │     ├── Mic / Next / Restart controls
 │     ├── Log + trace metadata panel
 │     └── ElevenLabs conversation (browser SDK client tools)
 ├── Settings Webview
 │     └── Traverse settings bridge (env + API key helpers)
 ├── Extension Host
 │     ├── ConversationManager (per-workspace session control)
 │     ├── BrainClient (JSON-RPC bridge + `trace.*` event fan-out)
 │     ├── VoiceSessionManager (signed URL + lifecycle)
 │     ├── TraverseSettingsManager (persist settings + secrets)
 │     └── TODO: Editor navigation (open/reveal)
 └── Brain Process (Node)
       ├── SQLite cache (`.traverse/index.sqlite`, WAL tuned)
       ├── Indexer (ts-morph + tree-sitter)
       ├── Retrieval (ripgrep + embeddings + symbol heuristics)
       ├── TracePlanner + StepSummaries (GPT-5-mini)
       └── JSON-RPC event stream (`index.*`, `trace.*`)
```

Communication: **JSON-RPC over stdio (v0 requirement)** between the Extension Host and the Brain Process so that all heavy work happens out-of-process.

_Status (Nov 10, 2025):_ The Brain already runs out-of-process via `BrainWorker` and communicates strictly over JSON-RPC/stdio, emitting `index.*` + `trace.*` events so the host thread stays responsive.

### 3.1 IPC Contract (Initial Surface)

| Method/Event | Direction | Purpose |
| --- | --- | --- |
| `brain/startConversation` | Host → Brain | Re-index when a new conversation ID arrives; only rewrites changed files, then emits `index.ready` / `index.error`. |
| `brain/retrieveSymbols` | Host → Brain | Embed the user query, run f1–f4 hybrid retrieval, and return ranked symbol IDs + scores. |
| `brain/planTrace` | Host → Brain | Build the mini subgraph, generate/caches summaries, and return the ordered walkthrough; streams `trace.ready` + `trace.step`. |
| `event/index.ready` / `event/index.error` | Brain → Host | Notify UI/logs that indexing succeeded or failed. |
| `event/trace.ready` / `event/trace.step` | Brain → Host | Stream trace metadata + pre-generated summaries so the voice/UI loop can narrate immediately. |

Payloads are JSON objects and the processes communicate over stdio the same way VS Code’s Language Server Protocol works, keeping the transport simple while allowing the Brain process to be restarted independently if it crashes.

### 3.2 Settings & Secrets Flow

- `TraverseSettingsManager` initializes during extension activation, loads secrets from `context.secrets`, and mirrors them into `process.env` alongside defaults (`OPENAI_MODEL = gpt-5-mini`, `ELEVENLABS_MODEL = eleven_multilingual_v3`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_AGENT_ID`, `EMBEDDING_MODEL`, `TRAVERSE_INDEX_PATH`).
- The Activity Bar now includes a `traverse.settings` view. Its webview posts `settings/ready`/`settings/save`, receives `settings/data`/`settings/saveResult`, and prompts the user to reload VS Code after successful saves so the Brain/voice workers inherit the new credentials.
- API keys no longer need to live in `.env` in developer machines—the Settings view is the source of truth and uses VS Code secrets storage to avoid leaking credentials into the workspace. `.env` remains supported for bootstrap/testing but is optional.

---

# 4. Indexing Pipeline

## 4.1 Trigger Conditions
- On workspace open  
- On file change (debounced)  
- Manual “reindex” command (future)

_Implementation (Nov 10, 2025):_ `brain/startConversation` tracks the last conversation ID per workspace. It only calls `indexWorkspace` when a new ID arrives, and the indexer diffs file size + `mtime` to rewrite changed files, delete stale rows, and keep WAL/VACUUM maintenance under control.

## 4.2 Parsing
### TS/JS  
Using `ts-morph`:
- Extract:
  - Symbols (functions, classes, methods)
  - Calls between symbols
  - Imports (symbol-level)
- Build `relations` table.

### Other Languages  
Using `tree-sitter`:
- Functions/methods  
- Classes  
- Imports  
- No call graph (for v0)

## 4.3 Chunking
- One chunk per symbol.  
- Use AST boundaries (start/end lines).

## 4.4 Embedding Generation
- Local embedding model:
  - `bge-small-en-v1.5` or similar (~100–200MB)
- Store embeddings in SQLite using `sqlite-vec`.

## 4.5 Storage
Location:

```
<workspace>/.traverse/index.sqlite
```

Schema includes:
- `files`
- `symbols`
- `relations`
- `chunks`
- `embeddings`

---

# 5. Query Processing and Retrieval

Given a natural-language query (text or voice):

1. **Vector retrieval (f1)**  
   - Embed query locally  
   - KNN in sqlite-vec  

2. **Token search (f2)**  
   - `ripgrep` for keywords  

3. **Symbol/filename matching (f3)**  
   - Weighted exact/partial match  

4. **Graph proximity (f4)**  
   - Based on current focus file/symbol (optional)

## 5.1 Scoring Function

```
S = 0.45*f1 + 0.30*f2 + 0.20*f3 + 0.05*f4
```

Top 3–5 symbols → **seed nodes**.

_Status (Nov 10, 2025):_ All four signals are wired — f1 queries `sqlite-vss` (with linear fallback), f2/f3 run via ripgrep + SQL heuristics, and f4 leverages the indexed relations graph for proximity boosts.

---

# 6. Mini Subgraph Generator

From seeds:

1. Expand 1–2 hops along (implementation clamps via `MAX_GRAPH_DEPTH = 2` and `MAX_BRANCHING = 3`):
   - `imports`  
   - `calls`  
   - reverse calls  

2. Prune to <=12 nodes (hard cap of 12, `MAX_TRACE_NODES`):
   - Remove giant files  
   - Remove low-scoring outliers  
   - Avoid irrelevant edges  

3. Order nodes:
   - Dependencies → seed → dependents  

4. Output a linear list of walkthrough steps that already include:
   ```
   {
     symbolId,
     file,
     symbol,
     start_line,
     end_line,
     depth,
     role,          // dependency | seed | dependent | context
     score,
     summaryId,
     summaryText,
     ttsText
   }
   ```

---

# 7. Walkthrough Engine

## 7.1 Execution Loop

1. User hits **Next** (button or voice).  
2. Host pops the next `TraceStepPayload` from the cached plan streamed by the Brain.  
3. Extension:
   - Opens the file  
   - Reveals the `start_line` / `end_line` range  
4. Host hands the pre-generated summary text (`summaryText` / `ttsText`) to the ElevenLabs Agent.  
5. ElevenLabs Agent narrates the summary via the active conversation session.  
6. Loop until out of steps → `FINISHED` state.

## 7.2 Summary Generation
- Chunk-only context  
- Neighbor symbol signatures  
- Instruction prompt:  
  - Purpose  
  - Inputs/outputs  
  - How it fits in flow  
- Cached by `chunks.text_hash` inside the SQLite `chunk_summaries` table so repeated traversals reuse GPT-5-mini output and `planTrace` can stream pre-populated summaries with every step.

## 7.3 Side Questions
- Extract 20–40 line local window  
- LLM produces answer  
- ElevenLabs Agent narrates the answer  
- Automatically return to main walkthrough  
- No stack in v0

## 7.4 Live Walkthrough Runtime (Webview ↔ Host ↔ Brain)

1. **Mic / Agent wake-up** – The sidebar verifies mic access, posts `voice/start`, and the host’s `VoiceSessionManager` fetches an ElevenLabs signed URL (`createRealtimeSession`).
2. **Voice session** – The host returns `{ signedUrl, agentId }` via `sidebar/voiceSession`. The webview loads the ElevenLabs browser SDK (`@11labs/client` UMD) and calls `Conversation.startSession({ signedUrl, clientTools })`, which keeps STT/TTS fully inside the webview sandbox.
3. **Intent capture** – When the user speaks (“Walk me through authentication”), the Agent fires the `generateTraverse` client tool. The sidebar forwards `{ type: 'generateTraverse', question }` to the host without tearing down the voice session.
4. **Host bridge** – The host ensures a `ConversationManager` exists, calls `brain/startConversation` if needed, and posts `BUILDING_TRACE` state updates (`orb: thinking`, status text, log entries) back to the webview.
5. **Brain processing** – `brain/planTrace` runs retrieval, builds the trace, hydrates summaries, and streams `trace.ready` + `trace.step`. The host fans those events to the webview (orb/log/trace metadata) and to the voice stack (summary payloads for narration).
6. **Advancing steps** – `nextStep` messages arrive from either the sidebar button or the Agent’s `nextStep` tool. The host iterates through the cached plan (`TracePlanPayload`) without re-querying the Brain, opens files, and shares the step summary with the Agent for narration.
7. **Logging** – Agent/user transcript messages are appended to the log (prefixed `[Agent]`/`[You]`), `[Brain]` entries document `trace.ready` + each `trace.step`, and `logStep` client tool calls land in the same scrollback for auditability.
8. **Interruptions** – `answerFollowup` remains a TODO Brain RPC for Milestone 3; once shipped it will pause the traversal pointer, inject the temporary answer, and resume.
9. **Restart / hang-up** – Clicking Restart or Hang Up posts `restart` / `voice/stop` to the host, which clears the cached conversation ID + voice session and moves the UI back to `HOME_IDLE` so the user can immediately seed another traversal.
10. **Recovery** – If the Brain or voice session errors, the host posts `sidebar/voiceStatus=error` / `sidebar/error`, logs the failure, and leaves the sidebar ready for a clean restart without requiring VS Code to reload.

### 7.5 Client Tool Definitions

- `generateTraverse` — **Implemented**; re-runs indexing/embeddings when necessary, requests a new trace from the Brain, and returns the ordered stack of steps so the Agent can start narrating.
- `openFile` — **Planned**; will open the requested file in VS Code to keep the editor aligned with narration.
- `findSymbol` — **Planned**; will reveal a specific symbol/line span inside the active editor (moves cursor/selection).
- `nextStep` — **Implemented**; advances to the next node in the traversal stack (button or voice driven).
- `answerFollowup` — **TODO**; inserts a temporary node that answers the side question, announces it, then resumes the prior traversal pointer once the Brain RPC lands.
- `logStep` — **Implemented**; appends structured entries to the scrollable log describing agent/user turns, Brain events, and warnings.

---

# 8. Voice Support

## 8.1 ElevenLabs Agents + Client Tools (Chosen for v0)
- **Session brokering** — The host’s `VoiceSessionManager` calls `createRealtimeSession()` (Node fetch → `https://api.elevenlabs.io/v1/convai/conversation/get-signed-url`) using `ELEVENLABS_API_KEY` + `ELEVENLABS_AGENT_ID`. The resulting signed URL is sent to the webview together with `voiceStatus` updates so the UI can toggle Mic/Hang Up states.
- **Webview runtime** — The sidebar loads the ElevenLabs browser SDK (`@11labs/client` UMD bundle) and hands it the signed URL, microphone stream, and registered client tools. ElevenLabs handles mic capture, STT, barge-in, and playback entirely inside the sandbox.
- **Client tools (current)** — `generateTraverse`, `nextStep`, and `logStep` are wired end-to-end (Agent → webview → host/Brain). `openFile`, `findSymbol`, and `answerFollowup` remain TODO but their names/parameter contracts are reserved in the Agent definition.
- **Host handlers** — Run inside the VS Code extension where secrets live (post-Settings view). They forward reasoning work to the Brain (`brain/startConversation`, `brain/planTrace`) or manipulate VS Code APIs for editor control (once wired).
- **Narration pipeline** — The Brain streams `trace.step` with summaries, the host posts those payloads back into the ElevenLabs conversation session, and the Agent speaks immediately; when the user says “next”, ElevenLabs calls the `nextStep` client tool.
- **Error handling** — `voice/error` from the webview signals host-visible failures (missing keys, expired signed URL). Hanging up triggers `voice/stop`, which clears the cached session server-side and resets the UI.

Packages / config:
- `@11labs/client` (browser) bundled in the sidebar, plus `elevenlabs` Node SDK for fallback TTS helpers.
- Agent definition (dashboard) with `generateTraverse`, `nextStep`, `logStep`, `openFile`, `findSymbol`, `answerFollowup` tools defined so the ElevenLabs console UI stays in sync with the code.
- API keys + Agent ID are pulled from the Traverse Settings view (VS Code secrets), making `.env` optional for daily use.

## 8.2 Option B: OpenAI Realtime API (Alternative)
**Consideration:** OpenAI's Realtime API provides unified STT + TTS via WebSocket:
- **Benefits:**
  - Single API for both speech input and output
  - Low-latency bidirectional streaming
  - Natural interruption handling (user can interrupt TTS)
  - WebSocket-based, suitable for real-time conversations
  - Potentially simpler integration than separate services
- **Trade-offs:**
  - Vendor lock-in to OpenAI (vs. separate STT/TTS providers)
  - May have different pricing model
  - Requires WebSocket connection management
  - May need different audio format handling
- **Integration approach:**
  - Webview mic → Extension → OpenAI Realtime WebSocket
  - Stream audio chunks bidirectionally
  - Receive transcribed text for Brain queries
  - Stream TTS audio back to webview
  - Handle interruptions naturally via API's built-in support

**Decision:** Evaluate based on latency requirements, cost, and integration complexity. Option B may simplify architecture but reduces provider flexibility.

---

# 9. VS Code Integration

## 9.1 Webview Panel
Minimal UI:
- Orb  
- Mic  
- Next  
- Restart  
- Log  

## 9.2 Commands
- `traverse.openPanel`

Messages (implemented as ElevenLabs client tools + UI events):
- `generateTraverse` — start or restart a walkthrough (re-index + rebuild trace)
- `openFile` — open a file in VS Code
- `findSymbol` — navigate to a symbol/line range inside the editor
- `nextStep` — advance to the next node in the traversal stack
- `answerFollowup` — insert a transient step that answers a side question, then resume
- `logStep` — append a structured log entry so the walk is reviewable

## 9.3 Editor Control
- Open file → `openTextDocument`  
- Focus file → `showTextDocument`  
- Jump to line → `revealRange`

## 9.4 Settings View
- Activity Bar container now exposes `traverse.settings`. The view renders `media/settings/main.js` + `styles.css` and posts `settings/ready`/`settings/save` messages.
- `SettingsView` uses `TraverseSettingsManager` to sanitize + persist keys, surface save errors, and prompt the user to reload VS Code so the Brain/voice workers start with the new credentials.
- Secrets are stored via `ExtensionContext.secrets` (`traverse.secret.openaiApiKey`, `traverse.secret.elevenLabsApiKey`). The global-state payload is intentionally empty so keys never leak to disk.
- On load, the manager hydrates `process.env` (overriding `.env` if necessary) and injects defaults for `OPENAI_MODEL`, `ELEVENLABS_MODEL`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_AGENT_ID`, `EMBEDDING_MODEL`, and `TRAVERSE_INDEX_PATH`, keeping downstream code simple.

---

# 10. UI State Machine

```
HOME_IDLE → (query) → BUILDING_TRACE
BUILDING_TRACE → (trace.ready) → WALKING
WALKING → (final step) → FINISHED
WALKING/FINISHED → (restart) → HOME_IDLE
```

- Mic: always visible  
- Next: WALKING only  
- Restart: WALKING + FINISHED only  

---

# 11. Privacy Considerations

- Embeddings remain local  
- Code never leaves machine  
- Only minimal necessary slices sent to LLM  
- No file path exposure unless required  

---

# 12. Performance Considerations

- Incremental index updates  
- Summary caching  
- Trace graph limited to <=12 nodes  
- Ripgrep used only to generate candidate chunks  

---

# 13. Risks and Mitigations

| Risk | Mitigation |
|------|------------|
| Large repos slow to index | Incremental updates + per-symbol chunking |
| Missing call graph in non-TS | Acceptable in v0 |
| LLM hallucination in summaries | Use strict structured prompt |
| UI feature creep | Strict v0 UI scope |
| Voice API vendor lock-in | Evaluate OpenAI Realtime vs. separate STT/TTS providers; abstract voice interface for future flexibility |

---

# 14. Dependencies and Setup (v0)

Packages:
- `ts-morph`, `tree-sitter` (parsing)
- `better-sqlite3` + `sqlite-vec` (extension) or `sqlite-vss` (npm) (vectors)
- `@xenova/transformers`, `onnxruntime-node` (local embeddings)
- `ripgrep` binary (token candidates)
- `elevenlabs` (Node SDK for TTS + session helpers) and `@11labs/client` (browser SDK embedded in the sidebar)

Env vars / secrets:
- `ELEVENLABS_API_KEY`, `ELEVENLABS_AGENT_ID`, optional overrides for `ELEVENLABS_MODEL`, `ELEVENLABS_VOICE_ID`
- `OPENAI_API_KEY` (summaries)
- Preferred path: use the Traverse Settings view so the extension stores these values in VS Code secrets and reapplies them to `process.env`; `.env` is still honored for local experimentation but is no longer required once settings are saved.

Audio:
- Use a single consistent format (e.g., PCM16LE 16kHz) across webview↔host↔WS

---

# 15. Out of Scope (Future Work)

- Task stack for nested questions  
- Inline annotations  
- Flow graphs / diagramming  
- Walk history  
- Cross-branch comparisons  
- Full multi-language callgraphs  

---

# 16. Launch Criteria

✅ Local index functional  
✅ Hybrid retrieval (f1–f4)  
✅ Trace generation on realistic repos  
✅ Stepwise narration via TTS  
✅ Side Q&A returns to flow  
✅ UI stable with simple state machine  
✅ No source code leaves local environment  
✅ Local embeddings integrated into retrieval (f1) and persisted to SQLite

---

# 17. Conclusion

Traverse v0 introduces a new way to understand codebases: **voice-driven, narrated, step-by-step exploration**, powered by a robust local index and a minimal UI.  
It balances privacy, speed, and clarity, while laying a foundation for richer features in future versions.

---
