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
        return [];
    }

    const client = getOpenAIClient();
    const model = 'gpt-5.1-mini'; // Fast, cheap, smart enough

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
            temperature: 0, // Deterministic
        });

        const content = response.choices[0].message?.content;
        if (!content) {
            console.warn('[LLM Reranker] Empty response from OpenAI');
            return candidates.slice(0, topK).map(c => c.id); // Fallback
        }

        const result = JSON.parse(content) as { relevant_ids: number[] };
        return result.relevant_ids || [];
    } catch (err) {
        console.error('[LLM Reranker] Failed to rerank:', err);
        return candidates.slice(0, topK).map(c => c.id); // Fallback
    }
}
