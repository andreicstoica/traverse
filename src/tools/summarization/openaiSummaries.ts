import { OpenAI } from 'openai';
import Database, { type Database as DatabaseType } from 'better-sqlite3';
import * as crypto from 'crypto';

let openaiClient: OpenAI | null = null;

function initializeOpenAI(): void {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
        throw new Error('OPENAI_API_KEY is required');
    }
    openaiClient = new OpenAI({ apiKey });
}

function hashText(text: string): string {
    return crypto.createHash('sha256').update(text).digest('hex');
}

export async function summarizeChunk(
    db: DatabaseType,
    chunkText: string,
    neighborSymbols: string[]
): Promise<string> {
    if (!openaiClient) {
        initializeOpenAI();
    }

    const textHash = hashText(chunkText);

    // Check cache
    const cached = db.prepare(`
		SELECT summary FROM chunk_summaries WHERE text_hash = ?
	`).get(textHash) as { summary: string } | undefined;

    if (cached) {
        return cached.summary;
    }

    // Generate summary
    const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
    const neighborContext = neighborSymbols.length > 0
        ? `\n\nNeighboring symbols: ${neighborSymbols.join(', ')}`
        : '';

    const prompt = `Summarize this code snippet in 1-2 sentences. Focus on purpose, inputs/outputs, and how it fits into the flow.${neighborContext}\n\nCode:\n${chunkText}`;

    const response = await openaiClient!.chat.completions.create({
        model,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 150,
    });

    const summary = response.choices[0]?.message?.content || 'No summary available';

    // Cache summary
    db.prepare(`
		CREATE TABLE IF NOT EXISTS chunk_summaries (
			text_hash TEXT PRIMARY KEY,
			summary TEXT
		)
	`).run();

    db.prepare(`
		INSERT OR REPLACE INTO chunk_summaries (text_hash, summary)
		VALUES (?, ?)
	`).run(textHash, summary);

    return summary;
}

