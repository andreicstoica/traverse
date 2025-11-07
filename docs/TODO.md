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
- [x] Wire vector similarity (f1), BM25/token candidates via ripgrep (f2), and symbol/name heuristics (f3) ahead of the graph boost (f4).
- [ ] Build graph-based reranker + edge scoring that prioritizes imports/calls relevant to the query trace.
- [ ] Generate mini subgraph + ordered walkthrough steps with guardrails on max depth and branching.
- [ ] Cache summaries per symbol/chunk to avoid redundant LLM calls during multi-step walkthroughs.
- [ ] Send finished datastructure of steps with contextual info (file/symbol, what text the voice model should speak, etc.) once done creating the traversal to ensure efficient conversation/next steps once the response is generated. 

## Milestone 3 — Voice Agent Loop + UI Wiring
- [ ] Configure the ElevenLabs agent to own mic/STT flows and expose client tools that the conversation loop can call (`generateTraverse`, `openFile`, `findSymbol`, `nextStep`, `answerFollowup`, `logStep`).
- [ ] Register matching client-tool handlers inside the VS Code host/webview bundle so tool calls can trigger UI updates, editor jumps, and Brain RPCs.
- [ ] Define TypeScript interfaces + payload schemas for:
  - `generateTraverse` — reruns indexing/embeddings if needed, builds the trace, and returns the ordered stack of steps for traversal.
  - `openFile` — opens a file in VS Code.
  - `findSymbol` — jumps to a symbol/line range within an open file.
  - `nextStep` — advances to the next node in the traversal stack.
  - `answerFollowup` — injects a transient node that answers a side question, then resumes the previous path.
  - `logStep` — appends a scrollable log entry describing what just happened (which tool call, generated traverse, etc.).
- [ ] Extend the conversation state machine to support `answerFollowup` interrupts that temporarily pause the walkthrough, render the side response, and resume at the previous step.
- [ ] Document the Brain ↔ host ↔ webview ↔ ElevenLabs agent contract (tool names, payload schemas, event ordering, retry behavior) so all processes can evolve independently without regressions.

## Milestone 4 — Launch Polish + Reliability
- [ ] Add tests for index creation, retrieval ranking, and trace planning against a sample repo.
- [ ] Log + visualize trace steps in the webview (compact log area with scrollback).
- [ ] Implement restart-safe Brain lifecycle (crash recovery, re-spawn hooks).
- [ ] Document setup (ripgrep install, env vars for voice + LLM providers) in `README.md`.
- [ ] Dry-run walkthroughs on 2–3 representative repos to validate latency, narration clarity, and UI ergonomics.
