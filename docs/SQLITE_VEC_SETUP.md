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


