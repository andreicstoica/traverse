import {
    SourceFile,
    FunctionDeclaration,
    ClassDeclaration,
    MethodDeclaration,
    ImportDeclaration,
    CallExpression,
    Node,
    SyntaxKind,
    Project,
} from 'ts-morph';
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
    isExported: boolean;
}

export interface Relation {
    srcSymbolName: string;
    rel: 'imports' | 'calls';
    dstSymbolName: string;
    dstFile?: string;
}

const MAX_CHUNK_LINES = 300;

function hashText(text: string): string {
    return crypto.createHash('sha256').update(text).digest('hex');
}

export interface ExtractionResult {
    chunks: Chunk[];
    relations: Relation[];
}

export function extractChunks(sourceFile: SourceFile, filePath: string, project?: Project): ExtractionResult {
    const chunks: Chunk[] = [];
    const relations: Relation[] = [];
    let symbolId = 0;

    // Map symbol names to their local IDs for relation tracking
    const symbolNameToId = new Map<string, number>();

    // Extract functions
    sourceFile.getFunctions().forEach((func: FunctionDeclaration) => {
        const startLine = func.getStartLineNumber();
        const endLine = func.getEndLineNumber();
        const text = func.getText();
        const name = func.getName() || '<anonymous>';
        const isExported = func.isExported();

        if (endLine - startLine > MAX_CHUNK_LINES) {
            const subChunks = splitLargeFunction(func, filePath, symbolId++, isExported);
            chunks.push(...subChunks);
            symbolNameToId.set(name, subChunks[0].symbolId);
        } else {
            const chunk: Chunk = {
                file: filePath,
                symbolId: symbolId++,
                symbolName: name,
                kind: 'function',
                startLine,
                endLine,
                text,
                textHash: hashText(text),
                isExported,
            };
            chunks.push(chunk);
            symbolNameToId.set(name, chunk.symbolId);
        }
    });

    // Extract classes
    sourceFile.getClasses().forEach((cls: ClassDeclaration) => {
        const className = cls.getName() || '<anonymous>';
        const isExported = cls.isExported();

        // Extract constructor
        const constructor = cls.getConstructors()[0];
        if (constructor) {
            const constructorText = constructor.getText();
            const chunk: Chunk = {
                file: filePath,
                symbolId: symbolId++,
                symbolName: `${className}.constructor`,
                kind: 'method',
                startLine: constructor.getStartLineNumber(),
                endLine: constructor.getEndLineNumber(),
                text: constructorText,
                textHash: hashText(constructorText),
                isExported: false,
            };
            chunks.push(chunk);
        }

        // Extract methods
        cls.getMethods().forEach((method: MethodDeclaration) => {
            const methodName = method.getName();
            const methodText = method.getText();
            const symbolName = `${className}.${methodName}`;
            const chunk: Chunk = {
                file: filePath,
                symbolId: symbolId++,
                symbolName,
                kind: 'method',
                startLine: method.getStartLineNumber(),
                endLine: method.getEndLineNumber(),
                text: methodText,
                textHash: hashText(methodText),
                isExported: isExported, // Methods inherit export status from class
            };
            chunks.push(chunk);
            symbolNameToId.set(symbolName, chunk.symbolId);
        });
    });

    // Extract imports
    sourceFile.getImportDeclarations().forEach((imp: ImportDeclaration) => {
        const moduleSpecifier = imp.getModuleSpecifierValue();
        const containingSymbol = findContainingSymbol(imp, chunks);
        if (!containingSymbol) {
            return;
        }

        // Resolve the module specifier to an actual file if project is available
        let resolvedFile: string | undefined;
        if (project) {
            try {
                const resolvedSourceFile = imp.getModuleSpecifierSourceFile();
                if (resolvedSourceFile) {
                    resolvedFile = resolvedSourceFile.getFilePath();
                }
            } catch (err) {
                // Resolution failed, keep moduleSpecifier as-is
                console.warn(`Could not resolve import ${moduleSpecifier} in ${filePath}`);
            }
        }

        imp.getNamedImports().forEach((namedImport) => {
            const importedName = namedImport.getName();
            relations.push({
                srcSymbolName: containingSymbol.symbolName,
                rel: 'imports',
                dstSymbolName: importedName,
                dstFile: resolvedFile || moduleSpecifier,
            });
        });
    });

    // Extract call expressions
    sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression).forEach((node) => {
        const call = node as CallExpression;
        const expression = call.getExpression();
        if (Node.isIdentifier(expression)) {
            const calledName = expression.getText();
            const containingSymbol = findContainingSymbol(call, chunks);
            if (containingSymbol && symbolNameToId.has(calledName)) {
                relations.push({
                    srcSymbolName: containingSymbol.symbolName,
                    rel: 'calls',
                    dstSymbolName: calledName,
                });
            }
        }
    });

    return { chunks, relations };
}

function findContainingSymbol(node: Node, chunks: Chunk[]): Chunk | undefined {
    const nodeLine = node.getStartLineNumber();
    return chunks.find(
        (chunk) => chunk.startLine <= nodeLine && chunk.endLine >= nodeLine
    );
}

function splitLargeFunction(
    func: FunctionDeclaration,
    filePath: string,
    baseSymbolId: number,
    isExported: boolean
): Chunk[] {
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
            isExported: i === 0 ? isExported : false, // Only first part is exported
        });
    }

    return chunks;
}
