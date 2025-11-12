# Traverse v0 TODO

Living checklist that mirrors `docs/MVP_Plan.md` and `docs/Technical_Design_Spec.md`.  
Use it to track milestone progress and unblock v0 launch.

---

## Milestone 1 — Brain Process + Local Index Backbone
- [x] Restructure repo into `client`, `conversation`, `codebase`, and `tools` packages so code mirrors the spec.
- [x] Bootstrap SQLite schema (files, symbols, relations, chunks, embeddings) with WAL + vacuum settings.
- [x] Refresh the index only when a new conversation begins by re-indexing files that changed since the previous session.
- [x] Move indexing/retrieval work into a dedicated JSON-RPC “Brain” worker over stdio so the extension host stays responsive.
- [x] Emit events (`index.error`, `index.ready`) from the Brain and surface them in the host logs.

## Milestone 2 — Retrieval, Ranking, and Walkthrough Planning
- [x] Implement chunk extraction + embedding persistence into SQLite (Transformers.js pipeline).
- [x] Wire sqlite-vss vector similarity (f1) plus BM25/token candidates (ripgrep) and symbol/name heuristics (f2–f3).
- [x] Build graph-based reranker + edge scoring that prioritizes imports/calls relevant to the query trace.
- [x] Generate mini subgraph + ordered walkthrough steps with guardrails on max depth and branching.
  - `tracePlanner.ts` now expands <=12 nodes at depth<=2 with branching caps, orders them deterministically (dependencies → seeds → dependents → context), and streams `trace.ready`/`trace.step` events per §7.4.
- [x] Cache summaries per symbol/chunk to avoid redundant LLM calls during multi-step walkthroughs.
  - Summaries are keyed by the stored `chunks.text_hash` in SQLite (`chunk_summaries` table) so repeated traversals reuse prior LLM calls.
- [x] Send finished datastructure of steps with contextual info (file/symbol, what text the voice model should speak, etc.) once done creating the traversal to ensure efficient conversation/next steps once the response is generated. 
  - Brain RPC `planTrace` returns the structured payload (`TracePlanPayload`), and the worker streams JSON-serializable `TraceStepEvent`s that already include `summaryId`, `summaryText`, and `ttsText` for ElevenLabs + UI consumption.

## Milestone 2.5 - Webview - Visual UI
- [x] Create ASCII orb component that reflects the states of `idle` `planning` `traversing` etc. (multi-line art + float motion driven by `sidebar/state`).
- [x] Create a log small scrollable window on the UI that takes in tool calls, etc. to show user what is happening.
- [x] Create buttons that pair with voice controls for the conversation AI agent -> mic button to start a new session, next button when going through a traverse, and restart when at the end of a traverse.
- [x] Hook up the UI to be able to index the existing directory without Agent participation (as a test), single test button at the bottom that just runs indexing with status messages in the scrollable log view. 

## Milestone 3 — Voice Agent Loop + UI Wiring
- [x] Configure the TTS narration pipeline (webview ElevenLabs client or equivalent) so each trace step is spoken automatically even though all user input stays text-based.
- [x] Wire the ElevenLabs conversation session to run without `getUserMedia` (text prompts via `sendMessage`/`interrupt`, optional playback delay) so narration stays aligned with editor updates.
- [ ] Register matching client-tool handlers inside the VS Code host/webview bundle so the autop-run model can call `generateTraverse`, `openFile`, `findSymbol`, `nextStep`, `answerFollowup`, and `logStep` while it narrates.
- [x] Implement hybrid input mode: keep TTS playback in the webview but swap the mic button for a text prompt entry that funnels questions into the traversal flow.
- [x] Add UI affordances for the hybrid workflow (text input field, send button, disabled mic icon, status copy explaining TTS-only narration) per the updated plan/spec.
- [ ] Ensure the host’s `VoiceSessionManager` (or replacement) can request/refresh signed URLs purely for TTS sessions and expose simple start/stop hooks the webview can trigger.
- [x] Update `SidebarView` ↔ host messaging so button presses and keyboard submits pass through cleanly regardless of whether narration is active, including the new TTS-only events.
- [x] Document the hybrid text + TTS architecture decisions in `docs/Technical_Design_Spec.md` and ensure `docs/MVP_Plan.md` milestones reference the new flow (no STT).
- [ ] Define TypeScript interfaces + payload schemas for:
  - `generateTraverse` — reruns indexing/embeddings if needed, builds the trace, and returns the ordered stack of steps for traversal.
  - `openFile` — opens a file in VS Code.
  - `findSymbol` — jumps to a symbol/line range within an open file.
  - `nextStep` — advances to the next node in the traversal stack.
  - `answerFollowup` — injects a transient node that answers a side question, then resumes the previous path.
  - `logStep` — appends a scrollable log entry describing what just happened (which tool call, generated traverse, etc.).
- [ ] Extend the conversation state machine (host + UI) to differentiate between user text prompts and autoplay narration while still supporting `answerFollowup` interrupts that pause/resume the walkthrough.
- [ ] Document the Brain ↔ host ↔ webview ↔ TTS narrators contract (tool names, payload schemas, event ordering, retry behavior) including the hybrid text-first fallback so all processes can evolve independently without regressions.

## Milestone 4 — Launch Polish + Reliability
- [ ] Add tests for index creation, retrieval ranking, and trace planning against a sample repo.
- [ ] Log + visualize trace steps in the webview (compact log area with scrollback).
- [ ] Implement restart-safe Brain lifecycle (crash recovery, re-spawn hooks).
- [ ] Document setup (ripgrep install, env vars for voice + LLM providers) in `README.md`.
- [ ] Dry-run walkthroughs on 2–3 representative repos to validate latency, narration clarity, and UI ergonomics.
