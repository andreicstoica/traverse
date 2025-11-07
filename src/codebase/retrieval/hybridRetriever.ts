import type { Database as DatabaseType } from 'better-sqlite3';
import { execSync } from 'child_process';
import * as path from 'path';
import { embedText } from '../embeddings/pipeline';

export interface SymbolScore {
    symbolId: number;
    score: number;
}

export async function retrieve(
    db: DatabaseType,
    workspaceRoot: string,
    query: string,
    topK: number = 5
): Promise<SymbolScore[]> {
    const queryEmbedding = await embedText(query);

    // f1: Vector similarity (0.45 weight)
    const vectorScores = await vectorSearch(db, queryEmbedding, topK * 4);

    // f2: BM25 token hits (0.30 weight)
    const tokenScores = await tokenSearch(db, workspaceRoot, query, topK * 4);

    // f3: Symbol/name match (0.20 weight)
    const nameScores = await nameMatch(db, query, topK * 4);

    // Combine scores
    const combined = new Map<number, number>();

    vectorScores.forEach(({ symbolId, score }) => {
        combined.set(symbolId, (combined.get(symbolId) || 0) + score * 0.45);
    });

    tokenScores.forEach(({ symbolId, score }) => {
        combined.set(symbolId, (combined.get(symbolId) || 0) + score * 0.30);
    });

    nameScores.forEach(({ symbolId, score }) => {
        combined.set(symbolId, (combined.get(symbolId) || 0) + score * 0.20);
    });

    // Return top K
    return Array.from(combined.entries())
        .map(([symbolId, score]) => ({ symbolId, score }))
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
    const length = Math.min(a.length, b.length);
    let dot = 0;
    let normB = 0;

    for (let i = 0; i < length; i++) {
        const aval = a[i];
        const bval = b[i];
        dot += aval * bval;
        normB += bval * bval;
    }

    if (normB === 0) {
        return 0;
    }

    // query embeddings are already normalized, so only adjust by normB
    return dot / Math.sqrt(normB);
}

async function vectorSearch(db: DatabaseType, queryVec: Float32Array, topK: number): Promise<SymbolScore[]> {
    const rows = db.prepare(`
		SELECT c.symbol_id as symbolId, e.dim as dim, e.vec as vec
		FROM embeddings e
		JOIN chunks c ON c.id = e.chunk_id
	`).all() as Array<{ symbolId: number; dim: number; vec: Buffer }>;

    if (rows.length === 0) {
        return [];
    }

    const scores = new Map<number, number>();
    for (const row of rows) {
        if (row.dim !== queryVec.length) {
            continue;
        }

        const embedding = new Float32Array(row.vec.buffer, row.vec.byteOffset, row.dim);

        const similarity = cosineSimilarity(queryVec, embedding);
        if (!Number.isFinite(similarity)) {
            continue;
        }

        const current = scores.get(row.symbolId);
        if (current === undefined || similarity > current) {
            scores.set(row.symbolId, similarity);
        }
    }

    return Array.from(scores.entries())
        .map(([symbolId, score]) => ({ symbolId, score }))
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
}

async function tokenSearch(
    db: DatabaseType,
    workspaceRoot: string,
    query: string,
    topK: number
): Promise<SymbolScore[]> {
    try {
        // Use ripgrep to find matching lines
        const keywords = query.toLowerCase().split(/\s+/).filter(w => w.length > 2);
        if (keywords.length === 0) {
            return [];
        }

        const pattern = keywords.join('|');
        const rgOutput = execSync(`rg -n "${pattern}" --type ts --type js`, {
            cwd: workspaceRoot,
            encoding: 'utf-8',
            maxBuffer: 10 * 1024 * 1024,
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        const lineMatches = new Map<number, number>();
        rgOutput.split('\n').forEach((line) => {
            const match = line.match(/^(.+):(\d+):/);
            if (match) {
                const file = path.normalize(match[1]);
                const lineNum = parseInt(match[2], 10);
                const relPath = path.relative(workspaceRoot, path.isAbsolute(file) ? file : path.join(workspaceRoot, file));

                // Find symbol for this line
                const symbol = db.prepare(`
					SELECT id FROM symbols
					WHERE file = ? AND start_line <= ? AND end_line >= ?
					LIMIT 1
				`).get(relPath, lineNum, lineNum) as { id: number } | undefined;

                if (symbol) {
                    lineMatches.set(symbol.id, (lineMatches.get(symbol.id) || 0) + 1);
                }
            }
        });

        return Array.from(lineMatches.entries())
            .map(([symbolId, count]) => ({ symbolId, score: count / keywords.length }))
            .sort((a, b) => b.score - a.score)
            .slice(0, topK);
    } catch (err: any) {
        // ripgrep exits with code 1 when no matches are found; treat it as empty result
        if (typeof err?.status === 'number' && err.status === 1) {
            return [];
        }
        console.warn('Token search failed:', err);
        return [];
    }
}

async function nameMatch(db: DatabaseType, query: string, topK: number): Promise<SymbolScore[]> {
    const keywords = query.toLowerCase().split(/\s+/).filter(w => w.length > 2);
    if (keywords.length === 0) {
        return [];
    }

    const pattern = keywords.join('%');
    const results = db.prepare(`
		SELECT id, name FROM symbols
		WHERE LOWER(name) LIKE ? OR LOWER(file) LIKE ?
		LIMIT ?
	`).all(`%${pattern}%`, `%${pattern}%`, topK * 2) as Array<{ id: number; name: string }>;

    return results.map(({ id, name }) => {
        const nameLower = name.toLowerCase();
        let score = 0;
        keywords.forEach((kw) => {
            if (nameLower.includes(kw)) {
                score += nameLower === kw ? 1.0 : 0.5;
            }
        });
        return { symbolId: id, score: score / keywords.length };
    }).sort((a, b) => b.score - a.score).slice(0, topK);
}
