import type { Database as DatabaseType } from 'better-sqlite3';
import { openDatabase } from '../codebase/storage/sqliteStore';
import { indexWorkspace } from '../codebase/indexing/workspaceIndexer';
import { retrieve, type SymbolScore } from '../codebase/retrieval/hybridRetriever';

export class ConversationManager {
    private db: DatabaseType | null = null;

    constructor(private readonly workspaceRoot: string) {}

    private getDatabase(): DatabaseType {
        if (!this.db) {
            this.db = openDatabase(this.workspaceRoot);
        }
        return this.db;
    }

    async prepareWorkspaceIndex(): Promise<void> {
        const db = this.getDatabase();
        await indexWorkspace(this.workspaceRoot, db);
    }

    async findRelevantSymbols(query: string, topK: number = 5): Promise<SymbolScore[]> {
        const db = this.getDatabase();
        return retrieve(db, query, topK);
    }
}
