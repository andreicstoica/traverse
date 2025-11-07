import type { Database as DatabaseType } from 'better-sqlite3';
import { execSync } from 'child_process';
import * as path from 'path';
import { embedText } from '../embeddings/pipeline';

export interface SymbolScore {
    symbolId: number;
    score: number;
}

const VSS_TABLE_NAME = 'embeddings_vss';
const GRAPH_MAX_DEPTH = 3;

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

    const candidateIds = new Set<number>([
        ...vectorScores.map((s) => s.symbolId),
        ...tokenScores.map((s) => s.symbolId),
        ...nameScores.map((s) => s.symbolId),
    ]);

    const graphScores = computeGraphBoost(db, candidateIds, vectorScores, tokenScores, nameScores);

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

    graphScores.forEach(({ symbolId, score }) => {
        combined.set(symbolId, (combined.get(symbolId) || 0) + score * 0.05);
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
    if (hasVssIndex(db)) {
        try {
            const vssResults = vectorSearchVss(db, queryVec, topK);
            if (vssResults.length > 0) {
                return vssResults;
            }
        } catch (err) {
            console.warn('Vector search via sqlite-vss failed, falling back to linear scan:', err);
        }
    }
    return vectorSearchLinear(db, queryVec, topK);
}

function hasVssIndex(db: DatabaseType): boolean {
    const row = db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
        .get(VSS_TABLE_NAME) as { name: string } | undefined;
    return Boolean(row);
}

function bufferFromVector(vec: Float32Array): Buffer {
    return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

function vectorSearchVss(db: DatabaseType, queryVec: Float32Array, topK: number): SymbolScore[] {
    const queryBlob = bufferFromVector(queryVec);
    const rows = db
        .prepare(`
			SELECT c.symbol_id as symbolId, results.distance as distance
			FROM vss_search(${VSS_TABLE_NAME}, ?, ?) AS results
			JOIN ${VSS_TABLE_NAME} ev ON ev.rowid = results.rowid
			JOIN chunks c ON c.id = ev.chunk_id
			LIMIT ?
		`)
        .all(topK, queryBlob, topK) as Array<{ symbolId: number; distance: number }>;

    return rows.map(({ symbolId, distance }) => ({
        symbolId,
        score: distance >= 0 ? 1 / (1 + distance) : 0,
    }));
}

function vectorSearchLinear(db: DatabaseType, queryVec: Float32Array, topK: number): SymbolScore[] {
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

interface GraphEdge {
    src: number;
    dst: number;
}

function fetchGraphEdges(db: DatabaseType, symbolIds: number[]): GraphEdge[] {
    if (symbolIds.length === 0) {
        return [];
    }

    const json = JSON.stringify(symbolIds);
    return db.prepare(`
		SELECT src_sym as src, dst_sym as dst
		FROM relations
		WHERE src_sym IN (SELECT value FROM json_each(?))
		   OR dst_sym IN (SELECT value FROM json_each(?))
	`).all(json, json) as GraphEdge[];
}

function computeGraphBoost(
    db: DatabaseType,
    candidateIds: Set<number>,
    vectorScores: SymbolScore[],
    tokenScores: SymbolScore[],
    nameScores: SymbolScore[]
): SymbolScore[] {
    if (candidateIds.size === 0) {
        return [];
    }

    const edges = fetchGraphEdges(db, Array.from(candidateIds));
    if (edges.length === 0) {
        return [];
    }

    const adjacency = new Map<number, Set<number>>();
    const addEdge = (from: number, to: number): void => {
        if (!adjacency.has(from)) {
            adjacency.set(from, new Set());
        }
        adjacency.get(from)!.add(to);
    };
    edges.forEach(({ src, dst }) => {
        addEdge(src, dst);
        addEdge(dst, src);
    });

    let seeds = vectorScores.slice(0, 3).map((s) => s.symbolId);
    if (seeds.length === 0) {
        seeds = tokenScores.slice(0, 3).map((s) => s.symbolId);
    }
    if (seeds.length === 0) {
        seeds = nameScores.slice(0, 3).map((s) => s.symbolId);
    }
    if (seeds.length === 0) {
        seeds = Array.from(candidateIds).slice(0, 3);
    }
    if (seeds.length === 0) {
        return [];
    }

    const queue: Array<{ id: number; dist: number }> = [];
    const visited = new Map<number, number>();
    seeds.forEach((seed) => {
        visited.set(seed, 0);
        queue.push({ id: seed, dist: 0 });
    });

    while (queue.length > 0) {
        const { id, dist } = queue.shift()!;
        if (dist >= GRAPH_MAX_DEPTH) {
            continue;
        }
        const neighbors = adjacency.get(id);
        if (!neighbors) {
            continue;
        }
        neighbors.forEach((neighbor) => {
            const nextDist = dist + 1;
            const existing = visited.get(neighbor);
            if (existing !== undefined && existing <= nextDist) {
                return;
            }
            visited.set(neighbor, nextDist);
            queue.push({ id: neighbor, dist: nextDist });
        });
    }

    const scores = new Map<number, number>();
    visited.forEach((distance, id) => {
        if (!candidateIds.has(id) || distance > GRAPH_MAX_DEPTH) {
            return;
        }
        const score = 1 - distance / (GRAPH_MAX_DEPTH + 1);
        scores.set(id, score);
    });

    return Array.from(scores.entries()).map(([symbolId, score]) => ({ symbolId, score }));
}
