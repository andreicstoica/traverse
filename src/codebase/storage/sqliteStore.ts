import Database, { type Database as DatabaseType } from 'better-sqlite3';
import * as path from 'path';
import * as fs from 'fs';
import { load as loadSqliteVss } from 'sqlite-vss';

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

    // Load sqlite-vss extension
    try {
        loadSqliteVss(db);
    } catch (err) {
        console.warn('Failed to load sqlite-vss extension:', err);
    }

    ensureSchema(db);
    return db;
}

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

		CREATE TABLE IF NOT EXISTS embeddings (
			chunk_id INT PRIMARY KEY,
			dim INT,
			vec BLOB,
			FOREIGN KEY(chunk_id) REFERENCES chunks(id)
		);

		CREATE TABLE IF NOT EXISTS metadata (
			key TEXT PRIMARY KEY,
			value TEXT
		);

		CREATE TABLE IF NOT EXISTS chunk_summaries (
			text_hash TEXT PRIMARY KEY,
			summary TEXT
		);

		CREATE INDEX IF NOT EXISTS idx_symbols_file ON symbols(file);
		CREATE INDEX IF NOT EXISTS idx_relations_src ON relations(src_sym);
		CREATE INDEX IF NOT EXISTS idx_relations_dst ON relations(dst_sym);
	`);
}
