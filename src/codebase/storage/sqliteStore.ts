import Database, { type Database as DatabaseType } from 'better-sqlite3';
import * as path from 'path';
import * as fs from 'fs';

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
		// Manually resolve and load the extension to avoid ES module bundling issues
		// sqlite-vss uses ES modules which break when bundled, so we load the .dylib/.so directly
		const sqliteVssPath = require.resolve('sqlite-vss');
		const sqliteVssDir = path.dirname(sqliteVssPath);
		const platform = process.platform;
		const arch = process.arch;

		// Resolve the platform-specific package (pnpm structure: ../sqlite-vss-darwin-arm64/lib/vss0.dylib)
		const platformPackageName = `sqlite-vss-${platform === 'win32' ? 'windows' : platform}-${arch}`;
		const extensionDir = path.join(sqliteVssDir, '..', '..', platformPackageName, 'lib');
		const ext = platform === 'win32' ? 'dll' : platform === 'darwin' ? 'dylib' : 'so';

		// Load vector0 first, then vss0 (vector0 is a dependency of vss0)
		const vector0Path = path.join(extensionDir, `vector0.${ext}`);
		const vss0Path = path.join(extensionDir, `vss0.${ext}`);

		if (fs.existsSync(vector0Path) && fs.existsSync(vss0Path)) {
			db.loadExtension(vector0Path);
			db.loadExtension(vss0Path);
		} else {
			throw new Error(`sqlite-vss extensions not found at ${extensionDir}`);
		}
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

		CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(text, content=chunks);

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
}
