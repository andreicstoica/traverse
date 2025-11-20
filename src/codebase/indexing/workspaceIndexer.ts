import { Project } from 'ts-morph';
import * as path from 'path';
import * as fs from 'fs';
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

const EMBEDDINGS_VSS_TABLE = 'embeddings_vss';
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

function loadGitignorePatterns(workspaceRoot: string): GitignorePattern[] {
    const gitignorePath = path.join(workspaceRoot, '.gitignore');
    if (!fs.existsSync(gitignorePath)) {
        return [];
    }

    try {
        const content = fs.readFileSync(gitignorePath, 'utf-8');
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

function findSourceFiles(workspaceRoot: string): string[] {
    const files: string[] = [];
    const extensions = ['.ts', '.tsx', '.js', '.jsx'];
    const gitignorePatterns = loadGitignorePatterns(workspaceRoot);

    function walkDir(dir: string): void {
        try {
            const entries = fs.readdirSync(dir, { withFileTypes: true });
            for (const entry of entries) {
                const fullPath = path.join(dir, entry.name);
                if (shouldExclude(fullPath, workspaceRoot, gitignorePatterns)) {
                    continue;
                }

                if (entry.isDirectory()) {
                    walkDir(fullPath);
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

    walkDir(workspaceRoot);
    return files;
}

function hasVssModule(db: DatabaseType): boolean {
    try {
        // Try to use vss0 to verify it's loaded - attempt to create a minimal test table
        // This is more reliable than querying sqlite_modules
        db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS __vss_test__ USING vss0(id INTEGER PRIMARY KEY, vec float[1])`);
        db.exec(`DROP TABLE IF EXISTS __vss_test__`);
        return true;
    } catch {
        return false;
    }
}

function hasVssTable(db: DatabaseType): boolean {
    const row = db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
        .get(EMBEDDINGS_VSS_TABLE) as { name: string } | undefined;
    return Boolean(row);
}

function upsertEmbeddingDim(db: DatabaseType, dim: number): void {
    db.prepare(`
		INSERT OR REPLACE INTO metadata (key, value)
		VALUES (?, ?)
	`).run(EMBEDDING_DIM_META_KEY, String(dim));
}

// Cache the VSS availability check to avoid repeated warnings
let vssModuleChecked = false;
let vssModuleAvailable = false;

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

function buildGlobalExportMap(sourceFiles: string[], workspaceRoot: string, project: Project): Map<string, string> {
    const exportMap = new Map<string, string>();

    for (const filePath of sourceFiles) {
        try {
            const sourceFile = project.addSourceFileAtPath(filePath);
            const relPath = path.relative(workspaceRoot, filePath);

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

    return exportMap;
}

function ensureVssTable(db: DatabaseType, dim: number): void {
    if (dim <= 0 || Number.isNaN(dim)) {
        return;
    }

    // Check if vss0 module is available before trying to create the table
    // Cache the result to avoid repeated checks and warnings
    if (!vssModuleChecked) {
        vssModuleAvailable = hasVssModule(db);
        vssModuleChecked = true;
        if (!vssModuleAvailable) {
            console.warn('vss0 module not available, skipping VSS table creation (will use linear search)');
        }
    }

    if (!vssModuleAvailable) {
        return;
    }

    const exists = hasVssTable(db);
    if (!exists) {
        try {
            db.exec(`
				CREATE VIRTUAL TABLE IF NOT EXISTS ${EMBEDDINGS_VSS_TABLE}
				USING vss0(chunk_id INTEGER PRIMARY KEY, embedding float[${dim}])
			`);
        } catch (err) {
            console.warn('Failed to create VSS table, will use linear search:', err);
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
    const sourceFiles = findSourceFiles(workspaceRoot);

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
        if (hasVssTable(db)) {
            db.prepare(`
                DELETE FROM ${EMBEDDINGS_VSS_TABLE} WHERE chunk_id IN (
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
    let deleteFileVssEmbeddings: StatementType | null = hasVssTable(db)
        ? db.prepare(`
            DELETE FROM ${EMBEDDINGS_VSS_TABLE}
            WHERE chunk_id IN (SELECT id FROM chunks WHERE file = ?)
        `)
        : null;
    let insertEmbeddingVss: StatementType | null = hasVssTable(db)
        ? db.prepare(`
            INSERT OR REPLACE INTO ${EMBEDDINGS_VSS_TABLE} (chunk_id, embedding)
            VALUES (?, ?)
        `)
        : null;
    const ensureVssPrepared = (dim: number): void => {
        if (insertEmbeddingVss && deleteFileVssEmbeddings) {
            return;
        }
        ensureVssTable(db, dim);
        // Only prepare statements if the VSS table actually exists
        if (!hasVssTable(db)) {
            return;
        }
        if (!deleteFileVssEmbeddings) {
            deleteFileVssEmbeddings = db.prepare(`
                DELETE FROM ${EMBEDDINGS_VSS_TABLE}
                WHERE chunk_id IN (SELECT id FROM chunks WHERE file = ?)
            `);
        }
        if (!insertEmbeddingVss) {
            insertEmbeddingVss = db.prepare(`
                INSERT OR REPLACE INTO ${EMBEDDINGS_VSS_TABLE} (chunk_id, embedding)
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
    const globalExportMap = buildGlobalExportMap(sourceFiles, workspaceRoot, project);

    // Index changed files
    for (const filePath of sourceFiles) {
        const relPath = path.relative(workspaceRoot, filePath);
        const stats = fs.statSync(filePath);
        const existing = existingFiles.get(relPath);

        // Skip if file hasn't changed
        if (existing && existing.size === stats.size && existing.mtime === stats.mtimeMs) {
            continue;
        }

        // Load file into ts-morph project and extract chunks/relations
        const sourceFile = project.addSourceFileAtPath(filePath);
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
                ensureVssPrepared(results[0].embedding.length);
            }
        }

        // Start transaction for this file
        const transaction = db.transaction(() => {
            // Delete existing data for this file (order matters for foreign keys)
            // Delete relations first (references symbols)
            deleteFileRelations.run(relPath, relPath);
            // Delete embeddings (references chunks)
            deleteFileEmbeddings.run(relPath);
            deleteFileVssEmbeddings?.run(relPath);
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
                        insertEmbeddingVss?.run(chunkId, existingEmbedding.vec);
                        continue; // Skip generating new embedding
                    }
                }

                // Generate new embedding if we don't have an existing one
                const embedding = hashToEmbedding.get(chunk.textHash);
                if (embedding) {
                    const dim = embedding.length;
                    const vec = embeddingToBuffer(embedding);
                    insertEmbedding.run(chunkId, dim, vec);
                    insertEmbeddingVss?.run(chunkId, vec);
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
