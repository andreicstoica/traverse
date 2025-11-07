import type { Database as DatabaseType } from 'better-sqlite3';

let embeddingPipeline: any = null;

export async function initializeEmbeddings(): Promise<void> {
    const modelName = process.env.EMBEDDING_MODEL || 'Xenova/bge-small-en-v1.5';
    const { pipeline } = await import('@xenova/transformers');
    embeddingPipeline = await pipeline('feature-extraction', modelName);
}

export async function embedText(text: string): Promise<Float32Array> {
    if (!embeddingPipeline) {
        await initializeEmbeddings();
    }
    const output = await embeddingPipeline(text, { pooling: 'mean', normalize: true });
    return output.data;
}

export async function persistEmbedding(db: DatabaseType, chunkId: number, embedding: Float32Array): Promise<void> {
    const dim = embedding.length;
    const vec = Buffer.from(embedding.buffer);

    db.prepare(`
		INSERT OR REPLACE INTO embeddings (chunk_id, dim, vec)
		VALUES (?, ?, ?)
	`).run(chunkId, dim, vec);
}
