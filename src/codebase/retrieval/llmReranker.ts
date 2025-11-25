import { getOpenAIClient } from '../../tools/summarization/llmSummaries';

export interface RerankCandidate {
    id: number;
    name: string;
    file: string;
    text: string;
}

export async function rerankWithLLM(
    query: string,
    candidates: RerankCandidate[],
    topK: number
): Promise<number[]> {
    if (candidates.length === 0) {
        throw new Error('LLM reranker requires at least one candidate.');
    }

    const client = getOpenAIClient();
    const model = 'gpt-5-mini';

    // Prepare candidates for the prompt
    const candidatesText = candidates
        .map((c, _index) => {
            // Truncate text to ~300 chars to save tokens/latency
            const snippet = c.text.slice(0, 300).replace(/\s+/g, ' ');
            return `ID: ${c.id}\nName: ${c.name}\nFile: ${c.file}\nCode: ${snippet}...\n`;
        })
        .join('\n---\n');

    const prompt = `
You are an expert code search engine.
Query: "${query}"

Rank the following code snippets by relevance to the query.
Return a JSON object with a single key "relevant_ids" containing an array of the IDs of the most relevant snippets, sorted by relevance (most relevant first).
Select at most ${topK} IDs.

Candidates:
${candidatesText}
`;

    try {
        const response = await client.chat.completions.create({
            model,
            messages: [{ role: 'user', content: prompt }],
            response_format: { type: 'json_object' },
            // gpt-5-mini only supports default temperature=1
            temperature: 1,
        });

        const content = response.choices[0].message?.content;
        if (!content) {
            throw new Error('[LLM Reranker] Empty response from OpenAI');
        }

        const result = JSON.parse(content) as { relevant_ids?: number[] };
        if (!Array.isArray(result?.relevant_ids) || result.relevant_ids.length === 0) {
            throw new Error('[LLM Reranker] OpenAI returned no relevant IDs.');
        }

        return result.relevant_ids.slice(0, topK);
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error('[LLM Reranker] Failed to rerank:', message);
        throw new Error(`LLM reranker error: ${message}`);
    }
}
