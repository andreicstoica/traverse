
# Traverse v0 — Technical Design Specification  
*Local Code Indexer + Voice-Guided Flow Navigator for VS Code Extension Store*

**Author:** Andrei  
**Status:** Draft (v0.1)  
**Last Updated:** 2025-11-07  

---

# 1. Summary

Traverse v0 is a VS Code extension that provides **voice-driven, guided codebase walkthroughs** using a local indexing engine and a cloud LLM. Users can ask high-level questions (e.g., *“Walk me through authentication”*) and the system will:

1. Build a **local semantic & structural index** of the workspace.  
2. Identify the symbols most relevant to the query.  
3. Construct a **mini subgraph** representing flow across files/symbols.  
4. Present a **step-by-step narrated walkthrough**, opening files at relevant locations.  
5. Handle **small contextual interruptions** (e.g., *“Why this line?”*) with local code slices.  

All code remains local; only minimal required snippets for summarization or Q&A are sent to cloud-based LLM/STT/TTS (or OpenAI Realtime API if chosen).

## 1.1 Current Implementation Snapshot (Nov 7, 2025)
- **Brain + index:** Repo is now split into `client`, `conversation`, `codebase`, and `tools`. A dedicated JSON-RPC Brain worker (`brain/startConversation`, `brain/retrieveSymbols`, `brain/planTrace`) maintains the SQLite index with WAL/vacuum settings, only reindexes files whose size/mtime changed, and emits `index.ready` / `index.error` so the host never stalls.
- **Retrieval & planning:** Chunk extraction + embeddings populate SQLite + `sqlite-vss`, ripgrep/token hits and symbol/name heuristics run in parallel, and the relations graph powers a reranker before `tracePlanner.ts` expands <=12 nodes (depth<=2, branching<=3) and orders dependencies → seeds → dependents → context.
- **Summaries & streaming:** `stepSummaries.ts` caches GPT-5-mini output per `chunks.text_hash`, and `planTrace` now streams `trace.ready` + `trace.step` with `summaryId`, `summaryText`, and `ttsText` so the host, ElevenLabs, and the UI stay in lock-step.
- **Remaining focus:** Build the orb/log/button UI in the webview, hook the ElevenLabs Agent to the registered client tools + conversation state machine (including `answerFollowup` detours), tighten launch polish (tests, README setup, restart-safe Brain lifecycle), and dry-run on representative repos.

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

_Status (Nov 7, 2025):_ The Brain already runs out-of-process via `BrainWorker` and communicates strictly over JSON-RPC/stdio, emitting `index.*` + `trace.*` events so the host thread stays responsive.

### 3.1 IPC Contract (Initial Surface)

| Method/Event | Direction | Purpose |
| --- | --- | --- |
| `brain/startConversation` | Host → Brain | Re-index when a new conversation ID arrives; only rewrites changed files, then emits `index.ready` / `index.error`. |
| `brain/retrieveSymbols` | Host → Brain | Embed the user query, run f1–f4 hybrid retrieval, and return ranked symbol IDs + scores. |
| `brain/planTrace` | Host → Brain | Build the mini subgraph, generate/caches summaries, and return the ordered walkthrough; streams `trace.ready` + `trace.step`. |
| `event/index.ready` / `event/index.error` | Brain → Host | Notify UI/logs that indexing succeeded or failed. |
| `event/trace.ready` / `event/trace.step` | Brain → Host | Stream trace metadata + pre-generated summaries so the voice/UI loop can narrate immediately. |

Payloads are JSON objects and the processes communicate over stdio the same way VS Code’s Language Server Protocol works, keeping the transport simple while allowing the Brain process to be restarted independently if it crashes.

---

# 4. Indexing Pipeline

## 4.1 Trigger Conditions
- On workspace open  
- On file change (debounced)  
- Manual “reindex” command (future)

_Implementation (Nov 7, 2025):_ `brain/startConversation` tracks the last conversation ID per workspace. It only calls `indexWorkspace` when a new ID arrives, and the indexer diffs file size + `mtime` to rewrite changed files, delete stale rows, and keep WAL/VACUUM maintenance under control.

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

_Status (Nov 7, 2025):_ All four signals are wired — f1 queries `sqlite-vss` (with linear fallback), f2/f3 run via ripgrep + SQL heuristics, and f4 leverages the indexed relations graph for proximity boosts.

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

1. **User intent** – The ElevenLabs Agent running in the webview listens for the user. When it hears a request (“Walk me through authentication”), it calls the `generateTraverse` client tool.
2. **Host bridge** – The tool handler in the VS Code extension host validates the payload and forwards a JSON-RPC request to the Brain (`planTrace`).
3. **Brain processing** – The Brain runs retrieval, builds the trace, and streams `trace.ready` + `trace.step` events back over stdio.
4. **Fan-out** – The host fans these events to:
   - Webview UI (orb state, buttons, log)
   - ElevenLabs Agent (textual summaries for narration)
5. **Advancing steps** – `nextStep` can come from:
   - Webview button
   - ElevenLabs Agent tool call when the user says “next”
   The host just advances its pointer through the cached `TracePlanPayload`/`trace.step` queue—no additional Brain RPC is required to reveal the next summary.
6. **File actions** – On each step, the host opens the file/line locally while also posting the Brain’s pre-generated summary text back to the Agent so it can narrate.
7. **Interruptions** – If the user asks a side question, the Agent calls `answerFollowup`. (Brain RPC still TODO in Milestone 3.) Once implemented, the host will issue the Brain call, play the reply, then resume the prior step index.
8. **Restart/Recovery** – Triggering `generateTraverse` again (via Restart button or voice) cancels the active trace, clears UI state, and re-enters step 1. If the Brain crashes, the host respawns it and replays pending requests.

### 7.5 Client Tool Definitions

- `generateTraverse` — Re-run indexing/embeddings when necessary, request a new trace from the Brain, and return the ordered stack of steps so the Agent can start narrating.
- `openFile` — Open the requested file in VS Code to keep the editor aligned with narration.
- `findSymbol` — Reveal a specific symbol/line span inside the active editor (moves cursor/selection).
- `nextStep` — Advance to the next node in the current traversal stack (button or voice driven).
- `answerFollowup` — Insert a temporary node that answers the side question, announce it, then resume the prior traversal pointer.
- `logStep` — Append a structured entry to the scrollable log describing the current action/result/tool call.

---

# 8. Voice Support

## 8.1 ElevenLabs Agents + Client Tools (Chosen for v0)
- Webview uses the ElevenLabs JS SDK to start a **Conversation** session with the configured Agent; ElevenLabs owns mic capture, STT, and TTS playback entirely in the client sandbox.
- The Agent triggers **client tools** (`generateTraverse`, `openFile`, `findSymbol`, `nextStep`, `answerFollowup`, `logStep`) whenever it needs the VS Code host to take action.
- Client tool handlers run inside the host/webview bundle where API keys already live; handlers can:
  - Call the Brain process over JSON-RPC (`brain/startConversation`, `brain/planTrace`; `answerFollowup` RPC lands with Milestone 3)
  - Manipulate VS Code (`openTextDocument`, `showTextDocument`)
  - Update the orb state/log in the webview
- Narration pipeline:
  1. Brain returns a textual summary.
  2. Host posts the text back into the ElevenLabs conversation session.
  3. The Agent speaks it immediately, manages barge-in, and can call `nextStep` when the user says “next”.
- Side questions map to the Agent calling `answerFollowup`; once the future Brain RPC responds, the host sends the reply text to the Agent for narration and resumes the main trace pointer.

Packages / config:
- `elevenlabs` JS SDK (browser flavor) bundled in the webview
- Agent definition (dashboard) with client tools enabled; keep tool names/parameters in sync with code
- API key + Agent ID stored in the host, injected to the webview via VS Code messaging (never hardcode)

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
- `elevenlabs` (realtime voice) or `ws`

Env vars:
- `ELEVENLABS_API_KEY`, `ELEVENLABS_MODEL`, optional `ELEVENLABS_AGENT_ID`
- `OPENAI_API_KEY` (for summaries)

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
