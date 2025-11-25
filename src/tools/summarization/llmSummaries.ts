import { OpenAI } from 'openai';
import type { Database as DatabaseType } from 'better-sqlite3';
import * as crypto from 'crypto';

let openaiClient: OpenAI | null = null;
let chunkSummaryTableReady = false;

const DEFAULT_SUMMARY_MODEL = 'gpt-5-mini';
const CHUNK_TOKEN_LIMITS = [4000, 2500, 1500];
const DEFAULT_MAX_COMPLETION_TOKENS = 2000;
const COMPLETION_TOKEN_BUDGETS = [DEFAULT_MAX_COMPLETION_TOKENS, 1000];

type ChatCompletionResponse = OpenAI.Chat.ChatCompletion;
type FinishReason = ChatCompletionResponse['choices'][number]['finish_reason'];

function initializeOpenAI(): void {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
        throw new Error('OPENAI_API_KEY is required');
    }
    openaiClient = new OpenAI({ apiKey });
}

export function getOpenAIClient(): OpenAI {
    if (!openaiClient) {
        initializeOpenAI();
    }
    return openaiClient!;
}

// Rough token estimate: ~4 chars per token, but be conservative with ~3
function truncateToTokenLimit(text: string, maxTokens: number): string {
    const maxChars = maxTokens * 3;
    if (text.length <= maxChars) {
        return text;
    }
    // Truncate and add ellipsis
    return text.substring(0, maxChars - 10) + '\n// ... (truncated)';
}

export async function summarizeChunk(
    db: DatabaseType,
    chunkText: string,
    neighborSymbols: string[],
    textHashOverride?: string
): Promise<string> {
    const client = getOpenAIClient();
    const textHash = textHashOverride ?? crypto.createHash('sha256').update(chunkText).digest('hex');

    // Check cache
    const cached = db.prepare(`
		SELECT summary FROM chunk_summaries WHERE text_hash = ?
	`).get(textHash) as { summary: string } | undefined;

    const cachedSummary = cached?.summary?.trim();
    if (cached) {
        if (cachedSummary && !isInvalidCachedSummary(cachedSummary)) {
            return cachedSummary;
        }
        db.prepare(`DELETE FROM chunk_summaries WHERE text_hash = ?`).run(textHash);
    }

    // Generate summary
    const model = process.env.OPENAI_MODEL || DEFAULT_SUMMARY_MODEL;
    const neighborContext = neighborSymbols.length > 0
        ? `\n\nNeighboring symbols: ${neighborSymbols.join(', ')}`
        : '';

    const instructions = [
        'Provide a concise, high-level overview of this code in 2-3 sentences, as if explaining it verbally to a mid-career engineer.',
        'Focus on the main purpose, key architecture decisions, and notable side effects.',
        'Skip low-level implementation details unless they are critical to understanding the component.',
        'Use clear, conversational language suitable for voice narration.',
    ].join(' ');

    const supportsTemperatureTuning = model !== 'gpt-5-mini';

    let lastError: Error | null = null;
    for (const chunkTokenLimit of CHUNK_TOKEN_LIMITS) {
        const truncatedChunk = truncateToTokenLimit(chunkText, chunkTokenLimit);
        const prompt = `${instructions}${neighborContext}\n\nCode:\n${truncatedChunk}`;
        const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [{
            role: 'user',
            content: prompt,
        }];

        for (const completionTokens of COMPLETION_TOKEN_BUDGETS) {
            try {
                const requestPayload: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
                    model,
                    messages,
                    max_completion_tokens: completionTokens,
                    ...(supportsTemperatureTuning ? { temperature: 0.2 } : {}),
                };

                const response = await client.chat.completions.create(requestPayload);

                const choice = response.choices[0];
                if (!choice) {
                    const noChoiceError = new Error('OpenAI returned no choices');
                    console.error('[Summarization] No choices in OpenAI response:', {
                        chunk_token_limit: chunkTokenLimit,
                        completion_tokens: completionTokens,
                        full_response: JSON.stringify(response, null, 2),
                    });
                    lastError = noChoiceError;
                    continue;
                }

                const summary = choice.message?.content?.trim();
                if (summary) {
                    persistSummary(db, textHash, summary);
                    return summary;
                }

                const finishReason = choice.finish_reason;
                const reason = describeFinishReason(finishReason);
                const logPayload = {
                    chunk_token_limit: chunkTokenLimit,
                    completion_tokens: completionTokens,
                    finish_reason: finishReason,
                    reason,
                    full_response: JSON.stringify(response, null, 2),
                };

                if (finishReason === 'length') {
                    // If we have a summary but it was truncated, it might still be useful if it's long enough.
                    // But for now, we'll just warn and return it if it's substantial, or retry if it's too short.
                    if (summary && summary.length > 100) {
                        console.warn('[Summarization] Response truncated but likely usable:', logPayload);
                        persistSummary(db, textHash, summary);
                        return summary;
                    }
                    console.warn('[Summarization] Response truncated, retrying with tighter limits:', logPayload);
                    lastError = new Error(`OpenAI returned empty summary: ${reason}`);
                    continue;
                }

                console.error('[Summarization] Empty content from OpenAI:', logPayload);
                lastError = new Error(`OpenAI returned empty summary: ${reason}`);
            } catch (err) {
                const error = err instanceof Error ? err : new Error(String(err));
                console.error('[Summarization] Request failed, retrying with tighter limits:', {
                    chunk_token_limit: chunkTokenLimit,
                    completion_tokens: completionTokens,
                    message: error.message,
                });
                lastError = error;
            }
        }
    }

    throw lastError ?? new Error('OpenAI failed to summarize chunk after retries');
}

function describeFinishReason(finishReason: FinishReason | null | undefined): string {
    if (!finishReason) {
        return 'OpenAI provided no finish reason';
    }
    switch (finishReason) {
        case 'length':
            return 'Response was truncated (hit token limit)';
        case 'content_filter':
            return 'Content was filtered by OpenAI';
        case 'stop':
            return 'Response stopped early';
        default:
            return `Unknown reason (finish_reason: ${finishReason})`;
    }
}

function isInvalidCachedSummary(summary: string): boolean {
    return summary.includes('No summary available') || summary.startsWith('Failed to summarize:');
}

function persistSummary(db: DatabaseType, textHash: string, summary: string): void {
    if (!chunkSummaryTableReady) {
        db.prepare(`
		CREATE TABLE IF NOT EXISTS chunk_summaries (
			text_hash TEXT PRIMARY KEY,
			summary TEXT
		)
	`).run();
        chunkSummaryTableReady = true;
    }

    db.prepare(`
		INSERT OR REPLACE INTO chunk_summaries (text_hash, summary)
		VALUES (?, ?)
	`).run(textHash, summary);
}
