import { Project } from 'ts-morph';
import * as path from 'path';
import * as fs from 'fs';
import type { Database as DatabaseType } from 'better-sqlite3';
import { extractChunks } from './chunking';
import { embedText, persistEmbedding } from '../embeddings/pipeline';

export async function indexWorkspace(workspaceRoot: string, db: DatabaseType): Promise<void> {
    const project = new Project({
        tsConfigFilePath: path.join(workspaceRoot, 'tsconfig.json'),
        skipAddingFilesFromTsConfig: true,
    });

    // Find all TS/JS files
    const tsFiles = project.addSourceFilesAtPaths([
        path.join(workspaceRoot, '**/*.ts'),
        path.join(workspaceRoot, '**/*.tsx'),
        path.join(workspaceRoot, '**/*.js'),
        path.join(workspaceRoot, '**/*.jsx'),
    ].map(p => p.replace(/\\/g, '/')));

    for (const sourceFile of tsFiles) {
        const filePath = sourceFile.getFilePath();
        const relPath = path.relative(workspaceRoot, filePath);

        // Skip node_modules and dist
        if (relPath.includes('node_modules') || relPath.includes('dist')) {
            continue;
        }

        const stats = fs.statSync(filePath);

        // Upsert file
        db.prepare(`
			INSERT OR REPLACE INTO files (path, ext, size, mtime, hash)
			VALUES (?, ?, ?, ?, ?)
		`).run(relPath, path.extname(filePath), stats.size, stats.mtimeMs, '');

        // Extract chunks
        const chunks = extractChunks(sourceFile, relPath);

        for (const chunk of chunks) {
            // Insert symbol
            const symbolResult = db.prepare(`
				INSERT INTO symbols (file, name, kind, start_line, end_line, export)
				VALUES (?, ?, ?, ?, ?, ?)
			`).run(
                chunk.file,
                chunk.symbolName,
                chunk.kind,
                chunk.startLine,
                chunk.endLine,
                0
            );

            const symbolId = symbolResult.lastInsertRowid as number;

            // Insert chunk
            const chunkResult = db.prepare(`
				INSERT INTO chunks (file, symbol_id, start_line, end_line, text_hash)
				VALUES (?, ?, ?, ?, ?)
			`).run(
                chunk.file,
                symbolId,
                chunk.startLine,
                chunk.endLine,
                chunk.textHash
            );

            const chunkId = chunkResult.lastInsertRowid as number;

            // Generate and persist embedding
            const embedding = await embedText(chunk.text);
            await persistEmbedding(db, chunkId, embedding);
        }
    }
}
