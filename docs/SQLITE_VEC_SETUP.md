# SQLite-Vec Setup Notes

## Overview

`sqlite-vec` is a SQLite extension (not an npm package) that provides vector similarity search capabilities. It needs to be loaded into SQLite at runtime.

## Installation Options

### Option 1: Use sqlite-vss (Alternative)
`sqlite-vss` is a similar extension available via npm:
```bash
pnpm add sqlite-vss
```

### Option 2: Load sqlite-vec Extension Manually
1. Download the sqlite-vec extension binary for your platform
2. Load it into better-sqlite3 at runtime:
```typescript
import Database from 'better-sqlite3';
const db = new Database('index.sqlite');
db.loadExtension('/path/to/sqlite-vec.so'); // or .dylib on macOS, .dll on Windows
```

### Option 3: Use @sqlite.org/sqlite-wasm (Web Alternative)
For web contexts, use `@sqlite.org/sqlite-wasm` with vector extensions.

## Recommended Approach for Traverse

For v0, we'll use `better-sqlite3` with manual extension loading, or switch to `sqlite-vss` if it provides sufficient functionality.

## Implementation Note

The vector storage will be implemented in the Brain process's indexer module. The extension loading should happen when initializing the database connection.


---

## Node Integration (better-sqlite3)

Install:

```bash
pnpm add better-sqlite3
# optional: pnpm add sqlite-vss
```

Initialize database and tables:

```ts
import Database from 'better-sqlite3';

export function openDb(dbPath: string, vecExtPath?: string) {
  const db = new Database(dbPath);
  if (vecExtPath) db.loadExtension(vecExtPath); // sqlite-vec
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS files (
      path TEXT PRIMARY KEY,
      ext TEXT,
      size INT,
      mtime INT,
      hash TEXT
    );
    CREATE TABLE IF NOT EXISTS symbols (
      id INTEGER PRIMARY KEY,
      file TEXT,
      name TEXT,
      kind TEXT,
      start_line INT,
      end_line INT,
      export INT
    );
    CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY,
      file TEXT,
      symbol_id INT,
      start_line INT,
      end_line INT,
      text_hash TEXT
    );
  `);
  // Vector table (sqlite-vss example)
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS embeddings
    USING vss0(
      chunk_id INTEGER PRIMARY KEY,
      vec(384)  -- set dim per your model
    );
  `);
  return db;
}
```

Insert embeddings (sqlite-vss):

```ts
function insertEmbedding(db: Database, chunkId: number, vector: number[]) {
  const stmt = db.prepare('INSERT OR REPLACE INTO embeddings (chunk_id, vec) VALUES (?, vss0(?))');
  stmt.run(chunkId, JSON.stringify(vector));
}

function queryKnn(db: Database, vector: number[], k = 10) {
  const stmt = db.prepare(`
    SELECT chunk_id, distance
    FROM vss_search(embeddings, vss0(?), ?)
  `);
  return stmt.all(JSON.stringify(vector), k);
}
```

If using `sqlite-vec` proper, adjust the DDL/queries to its function names (e.g., `vec_cosine_distance`).

---

## Generating Local Embeddings in Node

Use Transformers.js with ONNX runtime (fully local):

```bash
pnpm add @xenova/transformers onnxruntime-node
```

Example (text embedding):

```ts
import { pipeline } from '@xenova/transformers';

let embedder: any;
export async function getEmbedder() {
  if (!embedder) {
    embedder = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2');
  }
  return embedder;
}

export async function embedText(text: string): Promise<number[]> {
  const ef = await getEmbedder();
  const output = await ef(text, { pooling: 'mean', normalize: true });
  return Array.from(output.data as Float32Array);
}
```

Chunk-level embedding:

```ts
// Given a chunk text (<= 512 tokens recommended), compute embedding
const vec = await embedText(chunk.text);
insertEmbedding(db, chunkId, vec);
```

Notes:
- Select model dim to match your table (e.g., 384 for all-MiniLM-L6-v2)
- For code-heavy text, consider a code-specialized model supported by Transformers.js when available

---

## End-to-End Flow (v0)

1. Build/update `files`, `symbols`, `chunks` via `ts-morph` / `tree-sitter`
2. Generate embeddings locally per chunk and upsert into `embeddings`
3. On query: embed the question locally
4. KNN over `embeddings` (f1) → candidate chunks
5. Combine with `ripgrep` (f2), symbol/filename match (f3), proximity (f4)
6. Select top seeds → build mini subgraph → walkthrough plan


