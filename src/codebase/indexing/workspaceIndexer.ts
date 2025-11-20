import { Project, SourceFile } from 'ts-morph';
import * as path from 'path';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import type { Database as DatabaseType, Statement as StatementType } from 'better-sqlite3';
import { extractChunks } from './chunking';
import { embedText } from '../embeddings/pipeline';

const DEFAULT_EXCLUDE_PATTERNS = [
    'node_modules',
    'dist',
    'build',
    '.git',
    '.traverse',
    'coverage',
    'out',
];

interface FileMetadata {
    size: number;
    mtime: number;
}

function embeddingToBuffer(vec: Float32Array): Buffer {
    return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

interface GitignorePattern {
    pattern: string;
    negated: boolean;
    isDirectory: boolean;
}

const SKIPPABLE_FS_ERRORS = new Set(['EACCES', 'EPERM', 'ENOENT']);

function isSkippableFsError(error: unknown): error is NodeJS.ErrnoException {
    if (!error || typeof error !== 'object' || !('code' in error)) {
        return false;
    }
    const code = (error as NodeJS.ErrnoException).code;
    return typeof code === 'string' && SKIPPABLE_FS_ERRORS.has(code);
}

const EMBEDDINGS_VEC_TABLE = 'embeddings_vec';
const EMBEDDING_DIM_META_KEY = 'embedding_dim';

function parseGitignore(content: string): GitignorePattern[] {
    const patterns: GitignorePattern[] = [];
    const lines = content.split('\n');

    for (const line of lines) {
        const trimmed = line.trim();
        // Skip empty lines and comments
        if (!trimmed || trimmed.startsWith('#')) {
            continue;
        }

        const negated = trimmed.startsWith('!');
        const pattern = negated ? trimmed.slice(1) : trimmed;
        const isDirectory = pattern.endsWith('/');
        // Remove trailing / and leading / for normalization
        let normalizedPattern = isDirectory ? pattern.slice(0, -1) : pattern;
        normalizedPattern = normalizedPattern.startsWith('/') ? normalizedPattern.slice(1) : normalizedPattern;

        patterns.push({
            pattern: normalizedPattern,
            negated,
            isDirectory,
        });
    }

    return patterns;
}

function matchesPattern(relPath: string, pattern: GitignorePattern): boolean {
    const { pattern: pat, isDirectory } = pattern;
    const normalizedPath = relPath.replace(/\\/g, '/'); // Normalize to forward slashes

    // Handle wildcard patterns
    if (pat.includes('*')) {
        // Convert gitignore pattern to regex
        // Escape dots, convert ** to .*, convert * to [^/]*
        let regexStr = pat
            .replace(/\./g, '\\.')
            .replace(/\*\*/g, '__DOUBLE_STAR__')
            .replace(/\*/g, '[^/]*')
            .replace(/__DOUBLE_STAR__/g, '.*');

        // Pattern can match anywhere in the path (we normalize leading / during parsing)
        regexStr = `(^|/)${regexStr}`;

        if (isDirectory) {
            regexStr += '/';
        } else {
            regexStr += '(?:/|$)';
        }

        const regex = new RegExp(regexStr);
        return regex.test(normalizedPath);
    }

    // Exact match or prefix match for non-wildcard patterns
    const normalizedPat = pat.replace(/\\/g, '/');

    if (isDirectory) {
        // Directory pattern: match if path equals pattern or starts with pattern/
        return normalizedPath === normalizedPat || normalizedPath.startsWith(normalizedPat + '/');
    }

    // File pattern: match if path equals pattern, ends with /pattern, or contains /pattern/
    return (
        normalizedPath === normalizedPat ||
        normalizedPath.endsWith('/' + normalizedPat) ||
        normalizedPath.includes('/' + normalizedPat + '/')
    );
}

async function loadGitignorePatterns(workspaceRoot: string): Promise<GitignorePattern[]> {
    const gitignorePath = path.join(workspaceRoot, '.gitignore');
    if (!fs.existsSync(gitignorePath)) {
        return [];
    }

    try {
        const content = await fsPromises.readFile(gitignorePath, 'utf-8');
        return parseGitignore(content);
    } catch (err) {
        if (isSkippableFsError(err)) {
            console.warn(`[WorkspaceIndexer] Unable to read ${gitignorePath}:`, err.message);
            return [];
        }
        throw err;
    }
}

function shouldExclude(filePath: string, workspaceRoot: string, gitignorePatterns: GitignorePattern[]): boolean {
    const relPath = path.relative(workspaceRoot, filePath);

    // Check hardcoded patterns first
    if (DEFAULT_EXCLUDE_PATTERNS.some((pattern) => relPath.includes(pattern))) {
        return true;
    }

    // Check gitignore patterns
    let excluded = false;
    for (const pattern of gitignorePatterns) {
        if (matchesPattern(relPath, pattern)) {
            if (pattern.negated) {
                excluded = false; // Negation overrides exclusion
            } else {
                excluded = true;
            }
        }
    }

    return excluded;
}

async function findSourceFiles(workspaceRoot: string): Promise<string[]> {
    const files: string[] = [];
    const extensions = ['.ts', '.tsx', '.js', '.jsx'];
    const gitignorePatterns = await loadGitignorePatterns(workspaceRoot);

    async function walkDir(dir: string): Promise<void> {
        try {
            const entries = await fsPromises.readdir(dir, { withFileTypes: true });
            for (const entry of entries) {
                const fullPath = path.join(dir, entry.name);
                if (shouldExclude(fullPath, workspaceRoot, gitignorePatterns)) {
                    continue;
                }

                if (entry.isDirectory()) {
                    await walkDir(fullPath);
                } else if (entry.isFile()) {
                    const ext = path.extname(entry.name);
                    if (extensions.includes(ext)) {
                        files.push(fullPath);
                    }
                }
            }
        } catch (err) {
            if (isSkippableFsError(err)) {
                console.warn(`[WorkspaceIndexer] Skipping directory ${dir}:`, err.message);
                return;
            }
            throw err;
        }
    }

    await walkDir(workspaceRoot);
    return files;
}

function hasVecModule(db: DatabaseType): boolean {
    try {
        // Try to use vec0 to verify it's loaded - attempt to create a minimal test table
        // This is more reliable than querying sqlite_modules
        db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS __vec_test__ USING vec0(id INTEGER, embedding FLOAT[1])`);
        db.exec(`DROP TABLE IF EXISTS __vec_test__`);
        return true;
    } catch {
        return false;
    }
}

function hasVecTable(db: DatabaseType): boolean {
    const row = db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
        .get(EMBEDDINGS_VEC_TABLE) as { name: string } | undefined;
    return Boolean(row);
}

function upsertEmbeddingDim(db: DatabaseType, dim: number): void {
    db.prepare(`
		INSERT OR REPLACE INTO metadata (key, value)
		VALUES (?, ?)
	`).run(EMBEDDING_DIM_META_KEY, String(dim));
}

// Cache the vec0 availability check to avoid repeated warnings
let vecModuleChecked = false;
let vecModuleAvailable = false;

function loadExistingChunkHashes(db: DatabaseType, filePath: string): Map<string, number> {
    const rows = db.prepare(`
        SELECT c.text_hash, c.id as chunk_id
        FROM chunks c
        WHERE c.file = ?
    `).all(filePath) as Array<{ text_hash: string; chunk_id: number }>;

    return new Map(rows.map(row => [row.text_hash, row.chunk_id]));
}

function loadExistingSummaries(db: DatabaseType, hashes: Set<string>): Map<string, string> {
    if (hashes.size === 0) {
        return new Map();
    }

    const placeholders = Array.from(hashes).map(() => '?').join(',');
    const rows = db.prepare(`
        SELECT text_hash, summary
        FROM chunk_summaries
        WHERE text_hash IN (${placeholders})
    `).all(...hashes) as Array<{ text_hash: string; summary: string }>;

    return new Map(rows.map(row => [row.text_hash, row.summary]));
}

function inferLayer(filePath: string): string {
    const normalizedPath = filePath.replace(/\\/g, '/').toLowerCase();

    // Layer inference based on common patterns
    if (normalizedPath.includes('/client/') || normalizedPath.includes('/ui/') ||
        normalizedPath.includes('/components/') || normalizedPath.includes('/views/') ||
        normalizedPath.includes('/pages/')) {
        return 'ui';
    }
    if (normalizedPath.includes('/server/') || normalizedPath.includes('/api/') ||
        normalizedPath.includes('/routes/') || normalizedPath.includes('/controllers/') ||
        normalizedPath.includes('/middleware/')) {
        return 'server';
    }
    if (normalizedPath.includes('/storage/') || normalizedPath.includes('/db/') ||
        normalizedPath.includes('/models/') || normalizedPath.includes('/repositories/')) {
        return 'db';
    }

    // Default to 'unknown' for files that don't match patterns
    return 'unknown';
}

function buildGlobalExportMap(sourceFiles: string[], workspaceRoot: string, project: Project): { exportMap: Map<string, string>; sourceFileCache: Map<string, SourceFile> } {
    const exportMap = new Map<string, string>();
    const sourceFileCache = new Map<string, SourceFile>();

    for (const filePath of sourceFiles) {
        try {
            const sourceFile = project.addSourceFileAtPath(filePath);
            const relPath = path.relative(workspaceRoot, filePath);
            sourceFileCache.set(relPath, sourceFile);

            // Collect all exported symbols from this file
            sourceFile.getExportedDeclarations().forEach((declarations, name) => {
                exportMap.set(name, relPath);
            });

            // Also collect default exports
            const defaultExport = sourceFile.getDefaultExportSymbol();
            if (defaultExport) {
                exportMap.set('default', relPath);
            }
        } catch (err) {
            console.warn(`Failed to process exports for ${filePath}:`, err);
        }
    }

    return { exportMap, sourceFileCache };
}

function ensureVecTable(db: DatabaseType, dim: number): void {
    if (dim <= 0 || Number.isNaN(dim)) {
        return;
    }

    // Check if vec0 module is available before trying to create the table
    // Cache the result to avoid repeated checks and warnings
    if (!vecModuleChecked) {
        vecModuleAvailable = hasVecModule(db);
        vecModuleChecked = true;
        if (!vecModuleAvailable) {
            console.warn('vec0 module not available, skipping vec0 table creation (will use linear search)');
        }
    }

    if (!vecModuleAvailable) {
        return;
    }

    const exists = hasVecTable(db);
    if (!exists) {
        try {
            db.exec(`
				CREATE VIRTUAL TABLE IF NOT EXISTS ${EMBEDDINGS_VEC_TABLE}
				USING vec0(chunk_id INTEGER, embedding FLOAT[${dim}])
			`);
        } catch (err) {
            console.warn('Failed to create vec0 table, will use linear search:', err);
            return;
        }
    }

    const storedDim = db
        .prepare(`SELECT value FROM metadata WHERE key = ?`)
        .get(EMBEDDING_DIM_META_KEY) as { value: string } | undefined;

    if (!storedDim || Number(storedDim.value) !== dim) {
        upsertEmbeddingDim(db, dim);
    }
}

export async function indexWorkspace(workspaceRoot: string, db: DatabaseType): Promise<void> {
    // Store indexing start time
    const indexingStart = Date.now();
    db.prepare(`INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)`).run('indexing_started', indexingStart.toString());

    // Find all source files with proper excludes
    const sourceFiles = await findSourceFiles(workspaceRoot);

    // Get existing file metadata from DB
    const existingFiles = new Map<string, FileMetadata>();
    const dbFiles = db.prepare('SELECT path, size, mtime FROM files').all() as Array<{
        path: string;
        size: number;
        mtime: number;
    }>;
    dbFiles.forEach((f) => {
        existingFiles.set(f.path, { size: f.size, mtime: f.mtime });
    });

    // Find files that no longer exist on disk
    const filesOnDisk = new Set(sourceFiles.map((f) => path.relative(workspaceRoot, f)));
    const stalePaths: string[] = [];
    for (const dbPath of existingFiles.keys()) {
        if (!filesOnDisk.has(dbPath)) {
            stalePaths.push(dbPath);
        }
    }

    // Remove stale files from DB
    if (stalePaths.length > 0) {
        const placeholders = stalePaths.map(() => '?').join(',');
        // Delete in order respecting foreign keys
        db.prepare(`
            DELETE FROM relations WHERE src_sym IN (
                SELECT id FROM symbols WHERE file IN (${placeholders})
            ) OR dst_sym IN (
                SELECT id FROM symbols WHERE file IN (${placeholders})
            )
        `).run(...stalePaths, ...stalePaths);
        db.prepare(`
            DELETE FROM embeddings WHERE chunk_id IN (
                SELECT id FROM chunks WHERE file IN (${placeholders})
            )
        `).run(...stalePaths);
        if (hasVecTable(db)) {
            db.prepare(`
                DELETE FROM ${EMBEDDINGS_VEC_TABLE} WHERE chunk_id IN (
                    SELECT id FROM chunks WHERE file IN (${placeholders})
                )
            `).run(...stalePaths);
        }
        db.prepare(`
            DELETE FROM chunks WHERE file IN (${placeholders})
        `).run(...stalePaths);
        db.prepare(`
            DELETE FROM symbols WHERE file IN (${placeholders})
        `).run(...stalePaths);
        db.prepare(`
            DELETE FROM files WHERE path IN (${placeholders})
        `).run(...stalePaths);
    }

    // Prepare statements for batched operations
    const insertFile = db.prepare(`
        INSERT OR REPLACE INTO files (path, ext, size, mtime)
        VALUES (?, ?, ?, ?)
    `);
    const deleteFileSymbols = db.prepare(`
        DELETE FROM symbols WHERE file = ?
    `);
    const deleteFileChunks = db.prepare(`
        DELETE FROM chunks WHERE file = ?
    `);
    const deleteFileChunksFts = db.prepare(`
        DELETE FROM chunk_fts WHERE rowid IN (
            SELECT id FROM chunks WHERE file = ?
        )
    `);
    const deleteFileEmbeddings = db.prepare(`
        DELETE FROM embeddings
        WHERE chunk_id IN (SELECT id FROM chunks WHERE file = ?)
    `);
    const deleteFileRelations = db.prepare(`
        DELETE FROM relations WHERE src_sym IN (
            SELECT id FROM symbols WHERE file = ?
        ) OR dst_sym IN (
            SELECT id FROM symbols WHERE file = ?
        )
    `);
    const insertSymbol = db.prepare(`
        INSERT INTO symbols (file, name, kind, start_line, end_line, export, layer)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertChunk = db.prepare(`
        INSERT INTO chunks (file, symbol_id, start_line, end_line, text_hash)
        VALUES (?, ?, ?, ?, ?)
    `);
    const insertChunkFts = db.prepare(`
        INSERT INTO chunk_fts (rowid, text) VALUES (?, ?)
    `);
    const insertEmbedding = db.prepare(`
        INSERT OR REPLACE INTO embeddings (chunk_id, dim, vec)
        VALUES (?, ?, ?)
    `);
    let deleteFileVecEmbeddings: StatementType | null = hasVecTable(db)
        ? db.prepare(`
            DELETE FROM ${EMBEDDINGS_VEC_TABLE}
            WHERE chunk_id IN (SELECT id FROM chunks WHERE file = ?)
        `)
        : null;
    let insertEmbeddingVec: StatementType | null = hasVecTable(db)
        ? db.prepare(`
            INSERT OR REPLACE INTO ${EMBEDDINGS_VEC_TABLE} (chunk_id, embedding)
            VALUES (?, ?)
        `)
        : null;
    const ensureVecPrepared = (dim: number): void => {
        if (insertEmbeddingVec && deleteFileVecEmbeddings) {
            return;
        }
        ensureVecTable(db, dim);
        // Only prepare statements if the vec0 table actually exists
        if (!hasVecTable(db)) {
            return;
        }
        if (!deleteFileVecEmbeddings) {
            deleteFileVecEmbeddings = db.prepare(`
                DELETE FROM ${EMBEDDINGS_VEC_TABLE}
                WHERE chunk_id IN (SELECT id FROM chunks WHERE file = ?)
            `);
        }
        if (!insertEmbeddingVec) {
            insertEmbeddingVec = db.prepare(`
                INSERT OR REPLACE INTO ${EMBEDDINGS_VEC_TABLE} (chunk_id, embedding)
                VALUES (?, ?)
            `);
        }
    };
    const insertRelation = db.prepare(`
        INSERT INTO relations (src_sym, rel, dst_sym)
        VALUES (?, ?, ?)
    `);

    // Create a single ts-morph project instance
    const project = new Project({
        tsConfigFilePath: path.join(workspaceRoot, 'tsconfig.json'),
        skipAddingFilesFromTsConfig: true,
    });

    // Pass 1: Build global export map for cross-file relation resolution
    const { exportMap: globalExportMap, sourceFileCache } = buildGlobalExportMap(sourceFiles, workspaceRoot, project);

    // Index changed files
    for (const filePath of sourceFiles) {
        const relPath = path.relative(workspaceRoot, filePath);
        const stats = await fsPromises.stat(filePath);
        const existing = existingFiles.get(relPath);

        // Skip if file hasn't changed
        if (existing && existing.size === stats.size && existing.mtime === stats.mtimeMs) {
            continue;
        }

        // Load file into ts-morph project and extract chunks/relations
        let sourceFile = sourceFileCache.get(relPath);
        if (!sourceFile) {
            // Fallback for files not in cache (edge case)
            sourceFile = project.addSourceFileAtPath(filePath);
        }
        const { chunks, relations } = extractChunks(sourceFile, relPath, project);

        // Load existing chunk hashes for this file to enable reuse
        const existingHashes = loadExistingChunkHashes(db, relPath);

        // Collect all unique text hashes from new chunks
        const newHashes = new Set<string>();
        chunks.forEach(chunk => {
            if (!existingHashes.has(chunk.textHash)) {
                newHashes.add(chunk.textHash);
            }
        });

        // Generate embeddings only for new hashes (async, outside transaction)
        const hashToEmbedding = new Map<string, Float32Array>();
        if (newHashes.size > 0) {
            const embeddingPromises = Array.from(newHashes).map(hash => {
                // Find the chunk text for this hash
                const chunk = chunks.find(c => c.textHash === hash)!;
                return embedText(chunk.text).then(embedding => ({ hash, embedding }));
            });
            const results = await Promise.all(embeddingPromises);
            results.forEach(({ hash, embedding }) => {
                hashToEmbedding.set(hash, embedding);
            });
            if (results.length > 0) {
                ensureVecPrepared(results[0].embedding.length);
            }
        }

        // Start transaction for this file
        const transaction = db.transaction(() => {
            // Delete existing data for this file (order matters for foreign keys)
            // Delete relations first (references symbols)
            deleteFileRelations.run(relPath, relPath);
            // Delete embeddings (references chunks)
            deleteFileEmbeddings.run(relPath);
            deleteFileVecEmbeddings?.run(relPath);
            // Delete chunks (references symbols)
            deleteFileChunks.run(relPath);
            deleteFileChunksFts.run(relPath);
            // Delete symbols last
            deleteFileSymbols.run(relPath);

            // Update file metadata
            insertFile.run(relPath, path.extname(filePath), stats.size, stats.mtimeMs);

            // Map symbol names to DB IDs for relations
            const symbolNameToDbId = new Map<string, number>();

            // Insert symbols and chunks
            for (let i = 0; i < chunks.length; i++) {
                const chunk = chunks[i];
                const layer = inferLayer(relPath);
                const symbolResult = insertSymbol.run(
                    relPath,
                    chunk.symbolName,
                    chunk.kind,
                    chunk.startLine,
                    chunk.endLine,
                    chunk.isExported ? 1 : 0,
                    layer
                );
                const symbolId = symbolResult.lastInsertRowid as number;
                symbolNameToDbId.set(chunk.symbolName, symbolId);

                const chunkResult = insertChunk.run(
                    relPath,
                    symbolId,
                    chunk.startLine,
                    chunk.endLine,
                    chunk.textHash
                );
                const chunkId = chunkResult.lastInsertRowid as number;

                // Insert into FTS table for text search
                insertChunkFts.run(chunkId, chunk.text);

                // Check if we have an existing embedding for this hash
                const existingChunkId = existingHashes.get(chunk.textHash);
                if (existingChunkId) {
                    // Reuse existing embedding by copying from the existing chunk
                    const existingEmbedding = db.prepare(`
                        SELECT dim, vec FROM embeddings WHERE chunk_id = ?
                    `).get(existingChunkId) as { dim: number; vec: Buffer } | undefined;

                    if (existingEmbedding) {
                        // Copy the existing embedding to the new chunk
                        insertEmbedding.run(chunkId, existingEmbedding.dim, existingEmbedding.vec);
                        insertEmbeddingVec?.run(chunkId, existingEmbedding.vec);
                        continue; // Skip generating new embedding
                    }
                }

                // Generate new embedding if we don't have an existing one
                const embedding = hashToEmbedding.get(chunk.textHash);
                if (embedding) {
                    const dim = embedding.length;
                    const vec = embeddingToBuffer(embedding);
                    insertEmbedding.run(chunkId, dim, vec);
                    insertEmbeddingVec?.run(chunkId, vec);
                }
            }

            // Insert relations (resolve symbol names to DB IDs)
            for (const rel of relations) {
                const srcId = symbolNameToDbId.get(rel.srcSymbolName);
                if (!srcId) {
                    continue;
                }

                // For imports, try to resolve cross-file references
                if (rel.rel === 'imports' && rel.dstFile) {
                    // First check if destination is in the same file
                    let dstId = symbolNameToDbId.get(rel.dstSymbolName);

                    // If not found locally, look up in global export map
                    if (!dstId) {
                        const dstFileFromMap = globalExportMap.get(rel.dstSymbolName);
                        if (dstFileFromMap) {
                            // Look up the symbol in the destination file
                            const dstSymbolRow = db.prepare(`
                                SELECT id FROM symbols
                                WHERE file = ? AND name = ? AND export = 1
                                LIMIT 1
                            `).get(dstFileFromMap, rel.dstSymbolName) as { id: number } | undefined;

                            if (dstSymbolRow) {
                                dstId = dstSymbolRow.id;
                            }
                        }
                    }

                    if (dstId) {
                        insertRelation.run(srcId, rel.rel, dstId);
                    }
                } else {
                    // For same-file relations (calls), look locally
                    const dstId = symbolNameToDbId.get(rel.dstSymbolName);
                    if (dstId) {
                        insertRelation.run(srcId, rel.rel, dstId);
                    }
                }
            }
        });

        transaction();
    }

    // Mark indexing as complete
    db.prepare(`INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)`).run('last_indexed', indexingStart.toString());
}
