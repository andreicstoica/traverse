
# Traverse v0 — Technical Design Specification  
*Local Code Indexer + Text-Driven Flow Navigator with Voice Narration for VS Code Extension Store*

**Author:** Andrei  
**Status:** Draft (v0.1)  
**Last Updated:** 2025-11-10  

---

# 1. Summary

Traverse v0 is a VS Code extension that provides **text-driven, guided codebase walkthroughs with voice narration** using a local indexing engine and a cloud LLM. Users can ask high-level questions via text input (e.g., *"Walk me through authentication"*) and the system will:

1. Build a **local semantic & structural index** of the workspace.  
2. Identify the symbols most relevant to the query.  
3. Construct a **mini subgraph** representing flow across files/symbols.  
4. Present a **step-by-step narrated walkthrough**, opening files at relevant locations.  
5. Handle **small contextual interruptions** (e.g., *“Why this line?”*) with local code slices.  

All code remains local; only minimal required snippets for summarization or Q&A are sent to cloud-based LLM/TTS. Note: VS Code webviews do not support microphone access, so user input is text-based.

## 1.1 Current Implementation Snapshot (Nov 10, 2025)
- **Brain + index:** Repo is split into `client`, `conversation`, `codebase`, and `tools`. The JSON-RPC Brain worker (`brain/startConversation`, `brain/retrieveSymbols`, `brain/planTrace`) keeps the SQLite index (WAL + incremental updates) off the extension thread and emits `index.ready` / `index.error` / `trace.*` so the UI stays responsive.
- **Worker runtime** — The Brain worker now launches via the system `node` binary (or `TRAVERSE_NODE_RUNTIME` override) before falling back to the VS Code binary, ensuring native modules like `better-sqlite3` use a matching ABI instead of the Electron build.
- **Retrieval & planning:** Chunk extraction + embeddings flow into SQLite + `sqlite-vss`, ripgrep/token hits and symbol/name heuristics run in parallel, and the relations graph powers reranking before `tracePlanner.ts` expands ≤12 nodes (depth≤2, branching≤3) and orders dependencies → seeds → dependents → context.
- **Summaries & streaming:** `stepSummaries.ts` caches GPT-5-mini output per `chunks.text_hash`, and `planTrace` generates all step summaries in parallel (via `Promise.allSettled()`) rather than sequentially, then streams `trace.ready` + `trace.step` payloads in order with pre-generated `summaryId`, `summaryText`, and `ttsText` so narration can start immediately. **Implemented:** `tracePlanner.ts` now uses `orderedNodes.map()` to create parallel summary promises, resolves them with `Promise.allSettled()`, and processes results sequentially to maintain step ordering.
- **Voice + UI:** The sidebar webview now implements the ASCII orb, Ask/Next/Restart controls, scrollable log, runtime state machine, and a diagnostics-only Run Index Test button; it mirrors Brain events and posts `generateTraverse` / `nextStep` events back to the host without ever touching `getUserMedia`.
- **Settings + secrets:** `TraverseSettingsManager` + the new Settings view store OpenAI/ElevenLabs API keys via VS Code secrets, push them into `process.env` (with defaults for model IDs + index paths), and prompt a window reload so the Brain + voice workers pick up changes without editing `.env`.
- **Voice session lifecycle:** `VoiceSessionManager` now calls the ElevenLabs text-to-speech REST API per step, returns base64 audio to the host, and the sidebar queues playback so every walkthrough step is narrated automatically with zero realtime session management.

**Remaining focus**
- Wire the rest of the client tools end-to-end (`openFile`, `findSymbol`, `answerFollowup`) so the Agent can control the editor and handle side questions mid-walkthrough.
- Milestone 4 reliability: regression tests for indexing/retrieval/trace-planning, Brain lifecycle hardening for restart/voice failures, and real-repo dry runs for latency + narration quality.

---

# 2. Goals and Non-Goals

## 2.1 Goals
- Provide an intuitive, text-driven interface with voice narration for understanding unfamiliar codebases.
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
- Offline LLM or TTS (considering OpenAI Realtime API which provides unified STT/TTS, though VS Code webview microphone limitations would still apply)

---

# 3. System Architecture

```
VS Code Extension
	 ├── Sidebar Webview
	 │     ├── ASCII orb renderer + UI state machine
	 │     ├── Ask / Next / Restart controls
	 │     ├── Log + trace metadata panel + diagnostics button
	 │     └── Audio playback queue (base64 clips from host)
 ├── Settings Webview
 │     └── Traverse settings bridge (env + API key helpers)
 ├── Extension Host
 │     ├── ConversationManager (per-workspace session control)
 │     ├── BrainClient (JSON-RPC bridge + `trace.*` event fan-out)
	 │     ├── VoiceSessionManager (REST TTS + base64 queueing)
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

- `TraverseSettingsManager` initializes during extension activation, loads secrets from `context.secrets`, and mirrors them into `process.env` alongside defaults (`OPENAI_MODEL = gpt-5-mini`, `ELEVENLABS_MODEL = eleven_multilingual_v2`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_AGENT_ID`, `EMBEDDING_MODEL`, `TRAVERSE_INDEX_PATH`).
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

Given a natural-language query (text input):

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

1. User clicks **Next** button.  
2. Host pops the next `TraceStepPayload` from the cached plan streamed by the Brain.  
3. Extension:
   - Opens the file  
   - Reveals the `start_line` / `end_line` range  
4. Host hands the pre-generated summary text (`summaryText` / `ttsText`) to the ElevenLabs Agent.  
5. ElevenLabs Agent narrates the summary via TTS in the active conversation session.  
6. Loop until out of steps → `FINISHED` state.

## 7.2 Summary Generation
- Chunk-only context
- Neighbor symbol signatures
- Instruction prompt:
  - Purpose
  - Inputs/outputs
  - How it fits in flow
- Parallel processing: All summaries for a trace are generated concurrently to minimize LLM roundtrip latency
- Cached by `chunks.text_hash` inside the SQLite `chunk_summaries` table so repeated traversals reuse GPT-5-mini output and `planTrace` can stream pre-populated summaries with every step.

## 7.3 Side Questions
- Extract 20–40 line local window  
- LLM produces answer  
- ElevenLabs Agent narrates the answer  
- Automatically return to main walkthrough  
- No stack in v0

## 7.4 Live Walkthrough Runtime (Webview ↔ Host ↔ Brain)

1. **Ask control** – The user clicks **Ask**, enters a text prompt, and the sidebar posts `{ type: 'generateTraverse', question }` to the host. No microphone access is requested.
2. **Host bridge** – The host ensures a `ConversationManager` exists, calls `brain/startConversation` if needed, and posts `BUILDING_TRACE` state updates (`orb: thinking`, status text, log entries) back to the webview.
3. **Brain processing** – `brain/planTrace` runs retrieval, builds the trace, hydrates summaries, and streams `trace.ready` + `trace.step`. The host fans those events to the webview (orb/log/trace metadata).
4. **Narration synthesis** – Whenever a step becomes active, the host calls `VoiceSessionManager.narrate(ttsText)` which uses the ElevenLabs REST API to return a base64 audio buffer for that summary.
5. **Webview playback** – The host posts `sidebar/playAudio` with `{ audioBase64, stepIndex }`. The sidebar queues clips, flips the orb to `speaking`, and plays each narration sequentially; once the queue drains it returns to `WALKING`.
6. **Advancing steps** – `nextStep` messages arrive from the Next button. The host iterates through the cached plan (`TracePlanPayload`) without re-querying the Brain, opens files/ranges in VS Code, and triggers narration synthesis for the new step.
7. **Follow-up questions** – Users can ask another question at any time via **Ask**, which restarts the Brain flow (`generateTraverse`). Future Milestone 3 client tools (`answerFollowup`) will pause/resume the traversal instead of restarting.
8. **Logging** – `[Brain]` entries document `trace.ready` + each `trace.step`, `[Voice]` entries describe narration attempts/results, and `logStep` client tool calls land in the same scrollback for auditability.
9. **Interruptions** – `answerFollowup` remains a TODO Brain RPC for Milestone 3; once shipped it will pause the traversal pointer, inject the temporary answer, and resume.
10. **Restart / cleanup** – Clicking Restart posts `restart` to the host, which clears the cached conversation ID, moves the UI back to `HOME_IDLE`, and drops any queued narration so the user can immediately seed another traversal.
11. **Recovery** – If the Brain or narration call errors, the host posts `sidebar/error` / `sidebar/indexStatus`, logs the failure, and leaves the sidebar ready for a clean restart without requiring VS Code to reload.

### 7.5 Client Tool Definitions

- `generateTraverse` — **Implemented**; re-runs indexing/embeddings when necessary, requests a new trace from the Brain, and returns the ordered stack of steps so the Agent can start narrating.
- `openFile` — **Planned**; will open the requested file in VS Code to keep the editor aligned with narration.
- `findSymbol` — **Planned**; will reveal a specific symbol/line span inside the active editor (moves cursor/selection).
- `nextStep` — **Implemented**; advances to the next node in the traversal stack (button-driven).
- `answerFollowup` — **TODO**; inserts a temporary node that answers the side question, announces it, then resumes the prior traversal pointer once the Brain RPC lands.
- `logStep` — **Implemented**; appends structured entries to the scrollable log describing agent/user turns, Brain events, and warnings.

---

# 8. Voice Support

## 8.1 ElevenLabs REST TTS (Chosen for v0)
- **Synthesis calls** — The host's `VoiceSessionManager` invokes `textToSpeech` from the `elevenlabs` Node SDK with `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, and the `ttsText` supplied by `planTrace`. The API responds as a Node stream which is buffered and converted to base64.
- **Delivery** — Base64 audio is sent to the sidebar via `sidebar/playAudio`. The webview queues and plays clips with a plain `Audio` element, so no vendor SDKs or WebRTC objects are required inside the sandbox.
- **Controls** — Users drive narration entirely through text (`Ask`, `Next`, `Restart`). There is no concept of a realtime Agent session or microphone state, which keeps the UI focused on walkthroughs.
- **Client tools** — `generateTraverse`, `nextStep`, and `logStep` remain wired end-to-end (UI → host/Brain). `openFile`, `findSymbol`, and `answerFollowup` are still pending Milestone 3 work.
- **Error handling** — Failures in the ElevenLabs REST call bubble up through `VoiceSessionManager.narrate`. The host logs `[Voice]` errors, posts `sidebar/error` or `sidebar/indexStatus=error`, and keeps the UI in `HOME_IDLE` so the user can retry.

Packages / config:
- `elevenlabs` Node SDK (already bundled) for REST calls; no browser SDK shipping in the sidebar anymore.
- API keys + Voice ID continue to come from the Traverse Settings view (VS Code secrets), making `.env` optional for daily use.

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
- **Integration approach (theoretical):**
  - Extension host captures audio via native module → OpenAI Realtime WebSocket
  - Stream audio chunks bidirectionally
  - Receive transcribed text for Brain queries
  - Stream TTS audio back to webview
  - Handle interruptions naturally via API's built-in support
  - **Note:** This would still require workarounds for VS Code webview microphone limitations, making text input the more practical approach for v0.

**Decision:** Evaluate based on latency requirements, cost, and integration complexity. Option B may simplify architecture but reduces provider flexibility.

---

# 9. VS Code Integration

## 9.1 Webview Panel
Minimal UI:
- Orb  
- Ask button (text prompt)  
- Next  
- Restart  
- Log  
- Diagnostics button (Run Index Test)  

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

- Text Input: always visible  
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
- Parallel LLM summary generation (all step summaries requested concurrently via `Promise.allSettled()`)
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
- `elevenlabs` (Node SDK for TTS synthesis)

Env vars / secrets:
- `ELEVENLABS_API_KEY`, optional overrides for `ELEVENLABS_MODEL`, `ELEVENLABS_VOICE_ID`
- `ELEVENLABS_AGENT_ID` (legacy realtime experimentation only; not required for the new REST-only flow)
- `OPENAI_API_KEY` (summaries)
- `TRAVERSE_NODE_RUNTIME` (optional absolute path to a preferred Node binary for the Brain worker; defaults to searching for `node` on PATH, then falling back to VS Code’s bundled runtime)
- Preferred path: use the Traverse Settings view so the extension stores these values in VS Code secrets and reapplies them to `process.env`; `.env` is still honored for local experimentation but is no longer required once settings are saved.

Audio:
- Host converts ElevenLabs responses to base64-encoded MP3 chunks before sending them to the webview for playback via the built-in `Audio` element.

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

Traverse v0 introduces a new way to understand codebases: **text-driven, narrated, step-by-step exploration**, powered by a robust local index and a minimal UI.  
It balances privacy, speed, and clarity, while laying a foundation for richer features in future versions.

---
