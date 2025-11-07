import { SourceFile, FunctionDeclaration, ClassDeclaration, MethodDeclaration } from 'ts-morph';
import * as crypto from 'crypto';

export interface Chunk {
    id?: number;
    file: string;
    symbolId: number;
    symbolName: string;
    kind: string;
    startLine: number;
    endLine: number;
    text: string;
    textHash: string;
}

const MAX_CHUNK_LINES = 500;

function hashText(text: string): string {
    return crypto.createHash('sha256').update(text).digest('hex').substring(0, 16);
}

export function extractChunks(sourceFile: SourceFile, filePath: string): Chunk[] {
    const chunks: Chunk[] = [];
    let symbolId = 0;

    // Extract functions
    sourceFile.getFunctions().forEach((func: FunctionDeclaration) => {
        const startLine = func.getStartLineNumber();
        const endLine = func.getEndLineNumber();
        const text = func.getText();
        const name = func.getName() || '<anonymous>';

        if (endLine - startLine > MAX_CHUNK_LINES) {
            const subChunks = splitLargeFunction(func, filePath, symbolId++);
            chunks.push(...subChunks);
        } else {
            chunks.push({
                file: filePath,
                symbolId: symbolId++,
                symbolName: name,
                kind: 'function',
                startLine,
                endLine,
                text,
                textHash: hashText(text),
            });
        }
    });

    // Extract classes
    sourceFile.getClasses().forEach((cls: ClassDeclaration) => {
        const startLine = cls.getStartLineNumber();
        const endLine = cls.getEndLineNumber();
        const className = cls.getName() || '<anonymous>';

        // Extract constructor
        const constructor = cls.getConstructors()[0];
        if (constructor) {
            chunks.push({
                file: filePath,
                symbolId: symbolId++,
                symbolName: `${className}.constructor`,
                kind: 'method',
                startLine: constructor.getStartLineNumber(),
                endLine: constructor.getEndLineNumber(),
                text: constructor.getText(),
                textHash: hashText(constructor.getText()),
            });
        }

        // Extract methods
        cls.getMethods().forEach((method: MethodDeclaration) => {
            chunks.push({
                file: filePath,
                symbolId: symbolId++,
                symbolName: `${className}.${method.getName()}`,
                kind: 'method',
                startLine: method.getStartLineNumber(),
                endLine: method.getEndLineNumber(),
                text: method.getText(),
                textHash: hashText(method.getText()),
            });
        });
    });

    return chunks;
}

function splitLargeFunction(func: FunctionDeclaration, filePath: string, baseSymbolId: number): Chunk[] {
    const chunks: Chunk[] = [];
    const startLine = func.getStartLineNumber();
    const text = func.getText();
    const name = func.getName() || '<anonymous>';
    const lines = text.split('\n');

    for (let i = 0; i < lines.length; i += MAX_CHUNK_LINES) {
        const chunkLines = lines.slice(i, i + MAX_CHUNK_LINES);
        const chunkText = chunkLines.join('\n');
        chunks.push({
            file: filePath,
            symbolId: baseSymbolId,
            symbolName: `${name}_part_${Math.floor(i / MAX_CHUNK_LINES) + 1}`,
            kind: 'function_part',
            startLine: startLine + i,
            endLine: startLine + i + chunkLines.length - 1,
            text: chunkText,
            textHash: hashText(chunkText),
        });
    }

    return chunks;
}

