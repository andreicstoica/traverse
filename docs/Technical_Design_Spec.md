
# Traverse v0 — Technical Design Specification  
*Local Code Indexer + Voice-Guided Flow Navigator for VS Code Extension Store*

**Author:** Andrei  
**Status:** Draft (v0.1)  
**Last Updated:** 2025-11-06  

---

# 1. Summary

Traverse v0 is a VS Code extension that provides **voice-driven, guided codebase walkthroughs** using a local indexing engine and a cloud LLM. Users can ask high-level questions (e.g., *“Walk me through authentication”*) and the system will:

1. Build a **local semantic & structural index** of the workspace.  
2. Identify the symbols most relevant to the query.  
3. Construct a **mini subgraph** representing flow across files/symbols.  
4. Present a **step-by-step narrated walkthrough**, opening files at relevant locations.  
5. Handle **small contextual interruptions** (e.g., *“Why this line?”*) with local code slices.  

All code remains local; only minimal required snippets for summarization or Q&A are sent to cloud-based LLM/STT/TTS (or OpenAI Realtime API if chosen).

## 1.1 Current Implementation Snapshot (Nov 2025)
- **Refactor complete:** Code now mirrors the spec layers — `src/client` (extension host + orb webview), `src/conversation` (manager that owns SQLite + retrieval orchestration), `src/codebase` (indexing, embeddings, retrieval, storage), and `src/tools` (voice + summarization utilities).
- **Working pieces:** Workspace indexing, chunk/embedding persistence, and hybrid retrieval scaffolding all execute via the `traverse.helloWorld` command; orb webview panel renders so UI plumbing work can begin.
- **Blocking for v0:** Brain process still runs inline (JSON-RPC boundary not implemented yet), so indexing/retrieval can stall the UI; we must split it into a dedicated worker before release. f1 vector search also remains stubbed until sqlite-vss queries are wired, and the mini subgraph + walkthrough planner + voice streaming still need to be built.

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
 ├── Webview UI
 │     ├── ASCII Orb (state indicator)
 │     ├── Mic toggle
 │     ├── Next button
 │     └── Restart button
 ├── Extension Host
 │     ├── File navigation (open, reveal range)
 │     ├── IPC to Brain Process
 │     └── STT/TTS streaming glue (or OpenAI Realtime WebSocket)
 └── Brain Process (Node)
       ├── File Indexer (ts-morph + tree-sitter)
       ├── Ripgrep integration
       ├── Local Embedding Engine (llama.cpp / bge-small)
       ├── SQLite Vector Index (sqlite-vec)
       ├── Retrieval & Re-ranking (f1–f4)
       ├── Mini Subgraph Builder
       └── LLM Summarizer (GPT-5-mini)
```

Communication: **JSON-RPC over stdio (v0 requirement)** between the Extension Host and the Brain Process so that all heavy work happens out-of-process.

_Status:_ Today the “Brain” code still executes inline via the `ConversationManager`, but v0 requires that we host it in a separate Node worker accessed only through the JSON-RPC boundary to keep the UI responsive.

### 3.1 IPC Contract (Initial Surface)

| Method | Direction | Purpose |
| --- | --- | --- |
| `traverse/indexWorkspace` | Host → Brain | Start or refresh the workspace index; Brain replies when complete and can stream progress events. |
| `traverse/retrieve` | Host → Brain | Embed the user query, run f1–f4, and return ranked symbol IDs + scores. |
| `traverse/planTrace` | Host → Brain | Build the mini subgraph + ordered walkthrough steps given the latest retrieval context. |
| `traverse/answerFollowup` | Host → Brain | Answer side questions using local slices while preserving the main walkthrough state. |
| `event/*` | Brain → Host | Push status updates (`index.progress`, `trace.state`, `tts.ready`) so the UI/orb can react without polling. |

Payloads are JSON objects and the processes communicate over stdio the same way VS Code’s Language Server Protocol works, keeping the transport simple while allowing the Brain process to be restarted independently if it crashes.

---

# 4. Indexing Pipeline

## 4.1 Trigger Conditions
- On workspace open  
- On file change (debounced)  
- Manual “reindex” command (future)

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

_Status:_ f2/f3 are active today; f1 awaits sqlite-vss query glue and f4 depends on the upcoming relations graph builder.

---

# 6. Mini Subgraph Generator

From seeds:

1. Expand 1–2 hops along:
   - `imports`  
   - `calls`  
   - reverse calls  

2. Prune to <=12 nodes:
   - Remove giant files  
   - Remove low-scoring outliers  
   - Avoid irrelevant edges  

3. Order nodes:
   - Dependencies → seed → dependents  

4. Output a linear list of walkthrough steps:
   ```
   [
     { file, symbol, start_line, end_line },
     ...
   ]
   ```

---

# 7. Walkthrough Engine

## 7.1 Execution Loop

1. User hits **Next**  
2. Brain selects next step  
3. Extension:
   - Opens file  
   - Reveals start_line  
4. Brain generates summary via LLM  
5. TTS narrates  
6. Loop until out of steps → `FINISHED` state

## 7.2 Summary Generation
- Chunk-only context  
- Neighbor symbol signatures  
- Instruction prompt:  
  - Purpose  
  - Inputs/outputs  
  - How it fits in flow  
- Cached by chunk hash  

## 7.3 Side Questions
- Extract 20–40 line local window  
- LLM produces answer  
- Answer spoken  
- Automatically return to main walkthrough  
- No stack in v0

---

# 8. Voice Support

## 8.1 Option A: ElevenLabs Realtime (Chosen for v0)
- Webview mic → audio chunks  
- Extension Host opens ElevenLabs Realtime WebSocket (Node `ws` or `elevenlabs` SDK)  
- Bidirectional stream: mic frames → WS, TTS frames ← WS  
- Host relays TTS audio to webview for playback  
- First final transcript initializes the walkthrough question  
- Subsequent utterances during WALKING are treated as side questions (queued one-level deep)

Packages:
- `elevenlabs` (official JS SDK) or raw `ws` client
- Keep API key in host; never in webview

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

Messages:
- `query.flow`
- `trace.next`
- `trace.restart`
- `mic.audioChunk`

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
