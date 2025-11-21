export function embeddingToJsonArray(vec: Float32Array): string {
    return JSON.stringify(Array.from(vec));
}
