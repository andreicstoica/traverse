import type { Database as DatabaseType } from 'better-sqlite3';
import { execSync } from 'child_process';
import { embedText } from '../embeddings/pipeline';

export interface SymbolScore {
    symbolId: number;
    score: number;
}

export async function retrieve(
    db: DatabaseType,
    query: string,
    topK: number = 5
): Promise<SymbolScore[]> {
    const queryEmbedding = await embedText(query);

    // f1: Vector similarity (0.45 weight)
    const vectorScores = await vectorSearch(db, queryEmbedding, topK * 2);

    // f2: BM25 token hits (0.30 weight)
    const tokenScores = await tokenSearch(db, query, topK * 2);

    // f3: Symbol/name match (0.20 weight)
    const nameScores = await nameMatch(db, query, topK * 2);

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

async function vectorSearch(db: DatabaseType, queryVec: Float32Array, topK: number): Promise<SymbolScore[]> {
    // sqlite-vss KNN search
    // Note: This is a simplified version - actual VSS API may differ
    const vec = Buffer.from(queryVec.buffer);

    // For now, return empty - VSS integration needs proper setup
    // TODO: Implement actual VSS KNN query
    return [];
}

async function tokenSearch(db: DatabaseType, query: string, topK: number): Promise<SymbolScore[]> {
    try {
        // Use ripgrep to find matching lines
        const keywords = query.toLowerCase().split(/\s+/).filter(w => w.length > 2);
        if (keywords.length === 0) {
            return [];
        }

        const pattern = keywords.join('|');
        const rgOutput = execSync(`rg -n "${pattern}" --type ts --type js`, { encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024 });

        const lineMatches = new Map<number, number>();
        rgOutput.split('\n').forEach((line) => {
            const match = line.match(/^(.+):(\d+):/);
            if (match) {
                const file = match[1];
                const lineNum = parseInt(match[2], 10);

                // Find symbol for this line
                const symbol = db.prepare(`
					SELECT id FROM symbols
					WHERE file = ? AND start_line <= ? AND end_line >= ?
					LIMIT 1
				`).get(file, lineNum, lineNum) as { id: number } | undefined;

                if (symbol) {
                    lineMatches.set(symbol.id, (lineMatches.get(symbol.id) || 0) + 1);
                }
            }
        });

        return Array.from(lineMatches.entries())
            .map(([symbolId, count]) => ({ symbolId, score: count / keywords.length }))
            .sort((a, b) => b.score - a.score)
            .slice(0, topK);
    } catch (err) {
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
