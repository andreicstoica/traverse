import Database, { type Database as DatabaseType } from 'better-sqlite3';
import * as path from 'path';
import * as fs from 'fs';
import { getLoadablePath as getSqliteVecPath } from 'sqlite-vec';

const DEFAULT_INDEX_PATH = '.traverse/index.sqlite';
export function openDatabase(workspaceRoot: string): DatabaseType {
	const indexPath = process.env.TRAVERSE_INDEX_PATH || DEFAULT_INDEX_PATH;
	const dbPath = path.isAbsolute(indexPath) ? indexPath : path.join(workspaceRoot, indexPath);

	const dbDir = path.dirname(dbPath);
	if (!fs.existsSync(dbDir)) {
		fs.mkdirSync(dbDir, { recursive: true });
	}

	const db = new Database(dbPath);

	// Enable WAL mode for better concurrency
	db.pragma('journal_mode = WAL');
	db.pragma('synchronous = NORMAL');

	// Load sqlite-vec extension
	try {
		const vec0Path = getSqliteVecPath();
		db.loadExtension(vec0Path);
		console.error('[SQLiteStore] Successfully loaded sqlite-vec extension from:', vec0Path);

		// Verify vec0 functionality with a test table
		try {
			db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS __vec_test__ USING vec0(id INTEGER, embedding FLOAT[3])`);
			db.exec(`DROP TABLE IF EXISTS __vec_test__`);
			console.error('[SQLiteStore] vec0 extension verified as functional');
		} catch (err) {
			console.error('[SQLiteStore] vec0 extension loaded but functionality test failed:', err);
		}
	} catch (err) {
		console.error('Failed to load sqlite-vec extension:', err);
	}

	ensureSchema(db);
	return db;
}

export const VEC_TABLE_NAME = 'embeddings_vec';
export const EMBEDDING_DIM_META_KEY = 'embedding_dim';

function ensureSchema(db: DatabaseType): void {
	db.exec(`
		CREATE TABLE IF NOT EXISTS files (
			path TEXT PRIMARY KEY,
			ext TEXT,
			size INT,
			mtime INT
		);

		CREATE TABLE IF NOT EXISTS symbols (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			file TEXT,
			name TEXT,
			kind TEXT,
			start_line INT,
			end_line INT,
			export INT,
			layer TEXT,
			FOREIGN KEY(file) REFERENCES files(path)
		);

		CREATE TABLE IF NOT EXISTS relations (
			src_sym INT,
			rel TEXT,
			dst_sym INT,
			FOREIGN KEY(src_sym) REFERENCES symbols(id),
			FOREIGN KEY(dst_sym) REFERENCES symbols(id)
		);

		CREATE TABLE IF NOT EXISTS chunks (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			file TEXT,
			symbol_id INT,
			start_line INT,
			end_line INT,
			text_hash TEXT,
			FOREIGN KEY(symbol_id) REFERENCES symbols(id)
		);

		CREATE TABLE IF NOT EXISTS metadata (
			key TEXT PRIMARY KEY,
			value TEXT
		);

		CREATE TABLE IF NOT EXISTS chunk_summaries (
			text_hash TEXT PRIMARY KEY,
			summary TEXT
		);

		CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(text);

		CREATE INDEX IF NOT EXISTS idx_symbols_file ON symbols(file);
		CREATE INDEX IF NOT EXISTS idx_relations_src ON relations(src_sym);
		CREATE INDEX IF NOT EXISTS idx_relations_dst ON relations(dst_sym);
	`);

	// Migration: Add layer column to existing symbols table
	try {
		db.exec(`ALTER TABLE symbols ADD COLUMN layer TEXT;`);
	} catch (error) {
		// Column might already exist, ignore error
	}

	// Migration: Drop old VSS table if it exists (dev mode, safe to drop)
	try {
		db.exec(`DROP TABLE IF EXISTS embeddings_vss;`);
	} catch (error) {
		// Table might not exist, ignore error
	}

	// Initialize vector table if dimension is known
	try {
		const storedDim = db
			.prepare(`SELECT value FROM metadata WHERE key = ?`)
			.get(EMBEDDING_DIM_META_KEY) as { value: string } | undefined;

		if (storedDim && !Number.isNaN(Number(storedDim.value))) {
			const dim = Number(storedDim.value);
			// Check if vec0 module is available (it should be loaded in openDatabase)
			try {
				db.exec(`
					CREATE VIRTUAL TABLE IF NOT EXISTS ${VEC_TABLE_NAME}
					USING vec0(chunk_id INTEGER, embedding FLOAT[${dim}])
				`);
				console.error(`[SQLiteStore] Initialized ${VEC_TABLE_NAME} with dim=${dim}`);
			} catch (err) {
				console.warn(`[SQLiteStore] Failed to initialize ${VEC_TABLE_NAME} (vec0 might not be loaded):`, err);
			}
		}
	} catch (err) {
		console.warn('[SQLiteStore] Failed to check for existing embedding dimension:', err);
	}
}
