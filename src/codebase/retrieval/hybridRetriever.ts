import type { Database as DatabaseType } from 'better-sqlite3';
import { execSync } from 'child_process';
import * as path from 'path';
import { embedText } from '../embeddings/pipeline';
import { VEC_TABLE_NAME } from '../storage/sqliteStore';
import { rerankWithLLM, type RerankCandidate } from './llmReranker';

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


const GRAPH_MAX_DEPTH = 3;
const GRAPH_MAX_DEPTH_CROSS_LAYER = 5; // Allow deeper traversal for cross-layer edges
const MIN_SCORE = 0.01; // Minimum score to be included in results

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

    // Get initial pool of candidates (topK * 4) for re-ranking
    const poolSize = topK * 4;
    const poolSymbolIds = Array.from(combined.entries())
        .filter(([, score]) => score >= MIN_SCORE)
        .sort((a, b) => b[1] - a[1])
        .slice(0, poolSize)
        .map(([symbolId]) => symbolId);

    if (poolSymbolIds.length === 0) {
        return [];
    }

    // Fetch details AND text for re-ranking
    const symbolDetails = db.prepare(`
        SELECT s.id, s.file, s.start_line, s.end_line, s.name, s.kind, s.layer, c.text
        FROM symbols s
        LEFT JOIN chunks c ON c.symbol_id = s.id
        WHERE s.id IN (${poolSymbolIds.map(() => '?').join(',')})
        GROUP BY s.id
    `).all(poolSymbolIds) as Array<{
        id: number;
        file: string;
        start_line: number;
        end_line: number;
        name: string;
        kind: string;
        layer: string | null;
        text: string;
    }>;

    const symbolMap = new Map(symbolDetails.map(s => [s.id, s]));

    // Prepare candidates for LLM
    const candidates: RerankCandidate[] = symbolDetails.map(s => ({
        id: s.id,
        name: s.name,
        file: s.file,
        text: s.text || '',
    }));

    // Re-rank with LLM
    let finalSymbolIds: number[] = [];
    try {
        finalSymbolIds = await rerankWithLLM(query, candidates, topK);
    } catch (err) {
        console.error('[HybridRetriever] Re-ranking failed, falling back to original scores:', err);
        finalSymbolIds = poolSymbolIds.slice(0, topK);
    }

    // If LLM returns fewer than topK (or empty), fill with original top scores
    if (finalSymbolIds.length < topK) {
        const remaining = poolSymbolIds.filter(id => !finalSymbolIds.includes(id));
        finalSymbolIds.push(...remaining.slice(0, topK - finalSymbolIds.length));
    }

    return finalSymbolIds.map((symbolId): SymbolScore => {
        const score = combined.get(symbolId) || 0; // Keep original score for now
        const symbol = symbolMap.get(symbolId);
        if (!symbol) {
            // Should not happen if logic is correct
            return {
                symbolId,
                score,
                file: 'unknown',
                startLine: 0,
                endLine: 0,
                name: 'unknown',
                kind: 'unknown',
            };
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
            console.warn('[HybridRetriever] vec0 table exists but returned no results');
        } catch (err) {
            console.warn('[HybridRetriever] Vector search via sqlite-vec failed:', err);
        }
    }
    return [];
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

    // Collect all unique nodes involved in the graph (candidates + neighbors)
    const allNodeIds = new Set<number>();
    edges.forEach(({ src, dst }) => {
        allNodeIds.add(src);
        allNodeIds.add(dst);
    });

    // Fetch layer information for ALL nodes in the graph
    const layerMap = fetchSymbolLayers(db, Array.from(allNodeIds));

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

    const queue: Array<{ id: number; dist: number; crossedLayer: boolean }> = [];
    const visited = new Map<number, number>();
    seeds.forEach((seed) => {
        visited.set(seed, 0);
        queue.push({ id: seed, dist: 0, crossedLayer: false });
    });

    while (queue.length > 0) {
        const { id, dist, crossedLayer } = queue.shift()!;

        const currentLayer = layerMap.get(id);
        const neighbors = adjacency.get(id);
        if (!neighbors) {
            continue;
        }

        neighbors.forEach((neighbor) => {
            const neighborLayer = layerMap.get(neighbor);
            const isLayerChange = currentLayer !== undefined && neighborLayer !== undefined && currentLayer !== neighborLayer;
            const nextCrossedLayer = crossedLayer || isLayerChange;
            const limit = nextCrossedLayer ? GRAPH_MAX_DEPTH_CROSS_LAYER : GRAPH_MAX_DEPTH;

            const nextDist = dist + 1;

            if (nextDist > limit) {
                return;
            }

            const existing = visited.get(neighbor);
            if (existing !== undefined && existing <= nextDist) {
                return;
            }

            visited.set(neighbor, nextDist);
            queue.push({ id: neighbor, dist: nextDist, crossedLayer: nextCrossedLayer });
        });
    }

    const scores = new Map<number, number>();
    visited.forEach((distance, id) => {
        const maxAllowedDepth = GRAPH_MAX_DEPTH; // Use base depth for scoring normalization
        if (distance > maxAllowedDepth) {
            // Penalize distant nodes slightly more but still include them
            const score = 0.1 * (1 - (distance - maxAllowedDepth) / (GRAPH_MAX_DEPTH_CROSS_LAYER - maxAllowedDepth + 1));
            if (score > 0) {
                scores.set(id, score);
            }
            return;
        }
        const score = 1 - distance / (maxAllowedDepth + 1);
        scores.set(id, score);
    });

    return Array.from(scores.entries()).map(([symbolId, score]) => ({ symbolId, score }));
}
