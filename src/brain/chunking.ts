/**
 * AST-aware code chunking utilities
 * Chunks code at symbol boundaries (functions, classes, methods)
 * Handles large symbols by splitting them intelligently
 */

import { SourceFile, Node, ClassDeclaration, MethodDeclaration } from 'ts-morph';
import * as crypto from 'crypto';

export interface Chunk {
  file: string;
  symbolId: number;
  symbolName: string;
  kind: string;
  startLine: number;
  endLine: number;
  text: string;
  textHash: string;
}

const MAX_CHUNK_LINES = 100; // Split symbols larger than this

/**
 * Generate hash for chunk text (for caching summaries)
 */
function hashText(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex').substring(0, 16);
}

/**
 * Extract chunks from a TypeScript/JavaScript file using ts-morph
 */
export function extractChunksFromTSFile(
  sourceFile: SourceFile,
  filePath: string
): Chunk[] {
  const chunks: Chunk[] = [];
  let symbolId = 0;

  // Extract functions
  sourceFile.getFunctions().forEach((func) => {
    const startLine = func.getStartLineNumber();
    const endLine = func.getEndLineNumber();
    const text = func.getText();

    if (endLine - startLine > MAX_CHUNK_LINES) {
      // Split large functions
      const subChunks = splitLargeSymbol(func, filePath, symbolId++, 'function');
      chunks.push(...subChunks);
    } else {
      chunks.push({
        file: filePath,
        symbolId: symbolId++,
        symbolName: func.getName() || '<anonymous>',
        kind: 'function',
        startLine,
        endLine,
        text,
        textHash: hashText(text),
      });
    }
  });

  // Extract classes
  sourceFile.getClasses().forEach((cls) => {
    const startLine = cls.getStartLineNumber();
    const endLine = cls.getEndLineNumber();
    const text = cls.getText();

    if (endLine - startLine > MAX_CHUNK_LINES) {
      // Split large classes by methods
      const subChunks = splitLargeClass(cls, filePath, symbolId++);
      chunks.push(...subChunks);
    } else {
      chunks.push({
        file: filePath,
        symbolId: symbolId++,
        symbolName: cls.getName() || '<anonymous>',
        kind: 'class',
        startLine,
        endLine,
        text,
        textHash: hashText(text),
      });
    }
  });

  return chunks;
}

/**
 * Split a large symbol into smaller chunks
 * For functions: split by line count (simple approach)
 * TODO: Implement smarter splitting based on AST structure
 */
function splitLargeSymbol(
  node: Node,
  filePath: string,
  baseSymbolId: number,
  kind: string
): Chunk[] {
  const chunks: Chunk[] = [];
  const startLine = node.getStartLineNumber();
  const text = node.getText();
  const name = node.getKindName();

  const lines = text.split('\n');
  const chunkSize = MAX_CHUNK_LINES;

  for (let i = 0; i < lines.length; i += chunkSize) {
    const chunkLines = lines.slice(i, i + chunkSize);
    const chunkText = chunkLines.join('\n');
    const partNum = Math.floor(i / chunkSize) + 1;

    chunks.push({
      file: filePath,
      symbolId: baseSymbolId + partNum - 1, // Unique ID per part
      symbolName: `${name}_part_${partNum}`,
      kind: `${kind}_part`,
      startLine: startLine + i,
      endLine: startLine + i + chunkLines.length - 1,
      text: chunkText,
      textHash: hashText(chunkText),
    });
  }

  return chunks;
}

/**
 * Split large class by extracting individual methods
 */
function splitLargeClass(
  cls: ClassDeclaration,
  filePath: string,
  baseSymbolId: number
): Chunk[] {
  const chunks: Chunk[] = [];
  const className = cls.getName() || '<anonymous>';

  // Add constructor as first chunk (if exists)
  const constructors = cls.getConstructors();
  let chunkOffset = 0;

  if (constructors.length > 0) {
    const constructor = constructors[0];
    chunks.push({
      file: filePath,
      symbolId: baseSymbolId,
      symbolName: `${className}.constructor`,
      kind: 'method',
      startLine: constructor.getStartLineNumber(),
      endLine: constructor.getEndLineNumber(),
      text: constructor.getText(),
      textHash: hashText(constructor.getText()),
    });
    chunkOffset = 1;
  }

  // Add each method as separate chunk
  const methods = cls.getMethods();
  methods.forEach((method: MethodDeclaration, idx: number) => {
    chunks.push({
      file: filePath,
      symbolId: baseSymbolId + chunkOffset + idx,
      symbolName: `${className}.${method.getName()}`,
      kind: 'method',
      startLine: method.getStartLineNumber(),
      endLine: method.getEndLineNumber(),
      text: method.getText(),
      textHash: hashText(method.getText()),
    });
  });

  return chunks;
}

