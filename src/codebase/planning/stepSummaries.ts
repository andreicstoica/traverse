import type { Database as DatabaseType } from 'better-sqlite3';
import * as fs from 'fs';
import * as path from 'path';
import { summarizeChunk } from '../../tools/summarization/openaiSummaries';

export interface SymbolMetadata {
    symbolId: number;
    file: string;
    symbol: string;
    startLine: number;
    endLine: number;
    textHash: string | null;
}

export interface StepSummaryResult {
    summaryId: string;
    summaryText: string;
    ttsText: string;
}

type FileCache = Map<string, string[]>;

export async function buildStepSummary(
    db: DatabaseType,
    workspaceRoot: string,
    meta: SymbolMetadata,
    fileCache: FileCache
): Promise<StepSummaryResult> {
    const chunkText = extractChunkText(workspaceRoot, meta, fileCache);
    const summaryId = meta.textHash ?? generateFallbackHash(chunkText);

    if (chunkText.trim().length === 0) {
        return {
            summaryId,
            summaryText: 'Code snippet unavailable for summarization.',
            ttsText: 'Code snippet unavailable for summarization.',
        };
    }

    const neighborSymbols = fetchNeighborSymbols(db, meta.symbolId);
    try {
        const summaryText = await summarizeChunk(
            db,
            chunkText,
            neighborSymbols,
            meta.textHash ?? undefined
        );
        return { summaryId, summaryText, ttsText: summaryText };
    } catch (err) {
        const fallback = `Failed to summarize: ${err instanceof Error ? err.message : String(err)}`;
        return { summaryId, summaryText: fallback, ttsText: fallback };
    }
}

function fetchNeighborSymbols(db: DatabaseType, symbolId: number): string[] {
    const rows = db
        .prepare(
            `
            SELECT DISTINCT s.name as name
            FROM relations r
            JOIN symbols s ON s.id = r.dst_sym
            WHERE r.src_sym = ?
            UNION
            SELECT DISTINCT s2.name as name
            FROM relations r2
            JOIN symbols s2 ON s2.id = r2.src_sym
            WHERE r2.dst_sym = ?
            LIMIT 6
        `
        )
        .all(symbolId, symbolId) as Array<{ name: string }>;
    return rows.map((row) => row.name);
}

function extractChunkText(
    workspaceRoot: string,
    meta: SymbolMetadata,
    fileCache: FileCache
): string {
    const absolutePath = path.isAbsolute(meta.file)
        ? meta.file
        : path.join(workspaceRoot, meta.file);

    if (!fs.existsSync(absolutePath)) {
        return '';
    }

    if (!fileCache.has(absolutePath)) {
        const content = fs.readFileSync(absolutePath, 'utf-8');
        fileCache.set(absolutePath, content.split(/\r?\n/));
    }

    const lines = fileCache.get(absolutePath)!;
    const startIndex = Math.max(meta.startLine - 1, 0);
    const endIndex = Math.min(meta.endLine, lines.length);
    return lines.slice(startIndex, endIndex).join('\n');
}

function generateFallbackHash(text: string): string {
    return text.length === 0 ? 'empty' : Buffer.from(text).toString('base64').slice(0, 16);
}
