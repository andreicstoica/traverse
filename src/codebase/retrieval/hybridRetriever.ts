import type { Database as DatabaseType } from 'better-sqlite3';
import { execSync } from 'child_process';
import * as path from 'path';
import { embedText } from '../embeddings/pipeline';

export interface SymbolScore {
    symbolId: number;
    score: number;
    file: string;
    startLine: number;
    endLine: number;
    name: string;
    kind: string;
    layer?: string;
}

export interface InternalSymbolScore {
    symbolId: number;
    score: number;
}

const VEC_TABLE_NAME = 'embeddings_vec';
const GRAPH_MAX_DEPTH = 3;
const GRAPH_MAX_DEPTH_CROSS_LAYER = 5; // Allow deeper traversal for cross-layer edges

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

    // Get top K symbol IDs
    const topSymbolIds = Array.from(combined.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, topK)
        .map(([symbolId]) => symbolId);

    // Enrich results with symbol details
    const symbolDetails = db.prepare(`
        SELECT id, file, start_line, end_line, name, kind, layer
        FROM symbols
        WHERE id IN (${topSymbolIds.map(() => '?').join(',')})
    `).all(topSymbolIds) as Array<{
        id: number;
        file: string;
        start_line: number;
        end_line: number;
        name: string;
        kind: string;
        layer: string | null;
    }>;

    const symbolMap = new Map(symbolDetails.map(s => [s.id, s]));

    return topSymbolIds.map((symbolId): SymbolScore => {
        const score = combined.get(symbolId) || 0;
        const symbol = symbolMap.get(symbolId);
        if (!symbol) {
            throw new Error(`Symbol ${symbolId} not found in database`);
        }
        return {
            symbolId,
            score,
            file: symbol.file,
            startLine: symbol.start_line,
            endLine: symbol.end_line,
            name: symbol.name,
            kind: symbol.kind,
            layer: symbol.layer || undefined,
        };
    });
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

async function vectorSearch(db: DatabaseType, queryVec: Float32Array, topK: number): Promise<InternalSymbolScore[]> {
    if (hasVecIndex(db)) {
        try {
            const vecResults = vectorSearchVec(db, queryVec, topK);
            if (vecResults.length > 0) {
                return vecResults;
            }
            console.warn('[HybridRetriever] vec0 table exists but returned no results, falling back to linear scan');
        } catch (err) {
            console.warn('[HybridRetriever] Vector search via sqlite-vec failed, falling back to linear scan:', err);
        }
    }
    return vectorSearchLinear(db, queryVec, topK);
}

function hasVecIndex(db: DatabaseType): boolean {
    const row = db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
        .get(VEC_TABLE_NAME) as { name: string } | undefined;
    return Boolean(row);
}

function vectorToJsonArray(vec: Float32Array): string {
    return JSON.stringify(Array.from(vec));
}

function vectorSearchVec(db: DatabaseType, queryVec: Float32Array, topK: number): InternalSymbolScore[] {
    const queryJson = vectorToJsonArray(queryVec);
    const rows = db
        .prepare(`
			SELECT c.symbol_id as symbolId, ev.distance as distance
			FROM ${VEC_TABLE_NAME} ev
			JOIN chunks c ON c.id = ev.chunk_id
			WHERE ev.embedding MATCH ?
			ORDER BY ev.distance
			LIMIT ?
		`)
        .all(queryJson, topK) as Array<{ symbolId: number; distance: number }>;

    return rows.map(({ symbolId, distance }) => ({
        symbolId,
        score: distance >= 0 ? 1 / (1 + distance) : 0,
    }));
}

function vectorSearchLinear(db: DatabaseType, queryVec: Float32Array, topK: number): InternalSymbolScore[] {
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
): Promise<InternalSymbolScore[]> {
    try {
        // Use FTS5 for text search instead of ripgrep
        const keywords = query.toLowerCase().split(/\s+/).filter(w => w.length > 2);
        if (keywords.length === 0) {
            return [];
        }

        // Build FTS query with AND logic for multiple keywords
        // FTS5: escape special characters and join with AND
        // Special chars in FTS5: " ' \ ( ) , : * + - . / ; < = > ? [ ] ^ { | }
        const escapedKeywords = keywords.map(kw => {
            // Escape FTS5 special characters by wrapping in quotes and doubling quotes
            // Also remove any ? characters as they're wildcards in FTS5
            const cleaned = kw.replace(/\?/g, '').replace(/"/g, '""');
            return `"${cleaned}"`;
        });
        const ftsQuery = escapedKeywords.join(' AND ');
        // FTS5 MATCH with better-sqlite3: need to escape single quotes in the query string
        // and embed it directly since parameter binding can be problematic with FTS5
        const safeFtsQuery = ftsQuery.replace(/'/g, "''");
        const rows = db.prepare(`
            SELECT c.symbol_id as symbolId, bm25(chunk_fts) as score
            FROM chunk_fts
            JOIN chunks c ON c.id = chunk_fts.rowid
            WHERE chunk_fts MATCH '${safeFtsQuery}'
            ORDER BY bm25(chunk_fts)
            LIMIT ?
        `).all(topK * 2) as Array<{ symbolId: number; score: number }>;

        // Group by symbol and sum scores (FTS can return multiple matches per symbol)
        const symbolScores = new Map<number, number>();
        rows.forEach(({ symbolId, score }) => {
            const current = symbolScores.get(symbolId) || 0;
            // BM25 scores are negative, so we take the absolute value and invert
            symbolScores.set(symbolId, current + Math.abs(score));
        });

        return Array.from(symbolScores.entries())
            .map(([symbolId, score]) => ({ symbolId, score }))
            .sort((a, b) => b.score - a.score)
            .slice(0, topK);
    } catch (err: any) {
        console.warn('FTS token search failed, falling back to ripgrep:', err);

        // Fallback to ripgrep with broader file types
        try {
            const keywords = query.toLowerCase().split(/\s+/).filter(w => w.length > 2);
            if (keywords.length === 0) {
                return [];
            }

            const pattern = keywords.join('|');
            // Use -g (glob) instead of --type for better file matching
            const rgOutput = execSync(
                `rg -n "${pattern}" -g "*.ts" -g "*.tsx" -g "*.js" -g "*.jsx" -g "*.sql"`,
                {
                    cwd: workspaceRoot,
                    encoding: 'utf-8',
                    maxBuffer: 10 * 1024 * 1024,
                    stdio: ['ignore', 'pipe', 'pipe'],
                }
            );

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
        } catch (fallbackErr: any) {
            // ripgrep exits with code 1 when no matches are found; treat it as empty result
            if (typeof fallbackErr?.status === 'number' && fallbackErr.status === 1) {
                return [];
            }
            console.warn('Fallback token search also failed:', fallbackErr);
            return [];
        }
    }
}

async function nameMatch(db: DatabaseType, query: string, topK: number): Promise<InternalSymbolScore[]> {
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

function fetchSymbolLayers(db: DatabaseType, symbolIds: number[]): Map<number, string> {
    if (symbolIds.length === 0) {
        return new Map();
    }
    const json = JSON.stringify(symbolIds);
    const rows = db.prepare(`
        SELECT s.id as symbolId, s.layer as layer
        FROM symbols s
        WHERE s.id IN (SELECT value FROM json_each(?))
    `).all(json) as Array<{ symbolId: number; layer: string }>;

    const map = new Map<number, string>();
    rows.forEach((row) => {
        map.set(row.symbolId, row.layer || 'unknown');
    });
    return map;
}

function computeGraphBoost(
    db: DatabaseType,
    candidateIds: Set<number>,
    vectorScores: InternalSymbolScore[],
    tokenScores: InternalSymbolScore[],
    nameScores: InternalSymbolScore[]
): InternalSymbolScore[] {
    if (candidateIds.size === 0) {
        return [];
    }

    const edges = fetchGraphEdges(db, Array.from(candidateIds));
    if (edges.length === 0) {
        return [];
    }

    // Fetch layer information for cross-layer traversal
    const layerMap = fetchSymbolLayers(db, Array.from(candidateIds));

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
        const maxDepth = dist >= GRAPH_MAX_DEPTH ? GRAPH_MAX_DEPTH_CROSS_LAYER : GRAPH_MAX_DEPTH;

        if (dist >= maxDepth) {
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
        if (!candidateIds.has(id)) {
            return;
        }
        const maxAllowedDepth = GRAPH_MAX_DEPTH; // Use base depth for scoring
        if (distance > maxAllowedDepth) {
            return;
        }
        const score = 1 - distance / (maxAllowedDepth + 1);
        scores.set(id, score);
    });

    return Array.from(scores.entries()).map(([symbolId, score]) => ({ symbolId, score }));
}
