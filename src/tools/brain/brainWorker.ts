import type { Database as DatabaseType } from 'better-sqlite3';
import { openDatabase } from '../../codebase/storage/sqliteStore';
import { indexWorkspace } from '../../codebase/indexing/workspaceIndexer';
import { retrieve, type SymbolScore } from '../../codebase/retrieval/hybridRetriever';
import { JsonRpcPeer } from './jsonRpc';
import { planTrace } from '../../codebase/planning/tracePlanner';
import type { TracePlanPayload, TraceReadyEvent, TraceStepEvent } from '../../types/traverse';

interface StartConversationParams {
    workspaceRoot: string;
    conversationId: string;
}

interface RetrieveParams {
    workspaceRoot: string;
    query: string;
    topK?: number;
}

interface PlanTraceParams {
    workspaceRoot: string;
    conversationId: string;
    question: string;
    topK?: number;
}

function asString(value: unknown): string | null {
    return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
    return typeof value === 'number' && !Number.isNaN(value) ? value : null;
}

export class BrainWorker {
    private readonly dbCache = new Map<string, DatabaseType>();
    private readonly lastConversationId = new Map<string, string>();
    private readonly rpc = new JsonRpcPeer(process.stdin, process.stdout);

    constructor() {
        this.rpc.onRequest('brain/startConversation', (params) => this.handleStartConversation(params));
        this.rpc.onRequest('brain/retrieveSymbols', (params) => this.handleRetrieveSymbols(params));
        this.rpc.onRequest('brain/planTrace', (params) => this.handlePlanTrace(params));
    }

    start(): void {
        console.error('[BrainWorker] started');
    }

    private getDatabase(workspaceRoot: string): DatabaseType {
        if (!this.dbCache.has(workspaceRoot)) {
            this.dbCache.set(workspaceRoot, openDatabase(workspaceRoot));
        }
        return this.dbCache.get(workspaceRoot)!;
    }

    private async handleStartConversation(rawParams: unknown): Promise<{ refreshed: boolean }> {
        const params = rawParams as Partial<StartConversationParams>;
        const workspaceRoot = asString(params?.workspaceRoot);
        const conversationId = asString(params?.conversationId);

        if (!workspaceRoot || !conversationId) {
            throw new Error('workspaceRoot and conversationId are required');
        }

        const lastId = this.lastConversationId.get(workspaceRoot);
        if (lastId === conversationId) {
            return { refreshed: false };
        }

        const db = this.getDatabase(workspaceRoot);
        try {
            await indexWorkspace(workspaceRoot, db);
            this.lastConversationId.set(workspaceRoot, conversationId);
            this.rpc.sendNotification('index.ready', { workspaceRoot, conversationId });
            return { refreshed: true };
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.rpc.sendNotification('index.error', { workspaceRoot, conversationId, message });
            throw err instanceof Error ? err : new Error(message);
        }
    }

    private async handleRetrieveSymbols(rawParams: unknown): Promise<SymbolScore[]> {
        const params = rawParams as Partial<RetrieveParams>;
        const workspaceRoot = asString(params?.workspaceRoot);
        const query = asString(params?.query);
        const topK = params?.topK !== undefined ? asNumber(params?.topK) : undefined;

        if (!workspaceRoot || !query) {
            throw new Error('workspaceRoot and query are required');
        }

        const db = this.getDatabase(workspaceRoot);
        return retrieve(db, workspaceRoot, query, topK ?? 5);
    }

    private async handlePlanTrace(rawParams: unknown): Promise<TracePlanPayload> {
        const params = rawParams as Partial<PlanTraceParams>;
        const workspaceRoot = asString(params?.workspaceRoot);
        const conversationId = asString(params?.conversationId);
        const question = asString(params?.question);
        const topK = params?.topK !== undefined ? asNumber(params?.topK) : undefined;

        if (!workspaceRoot || !conversationId || !question) {
            throw new Error('workspaceRoot, conversationId, and question are required');
        }

        const lastId = this.lastConversationId.get(workspaceRoot);
        if (!lastId || lastId !== conversationId) {
            throw new Error('Conversation not initialized or mismatched for this workspace');
        }

        const db = this.getDatabase(workspaceRoot);
        return planTrace(db, workspaceRoot, question, {
            topK: topK ?? 5,
            conversationId,
            onReady: (event: TraceReadyEvent) => {
                this.rpc.sendNotification('trace.ready', event);
            },
            onStep: (step) => {
                const event: TraceStepEvent = {
                    workspaceRoot,
                    conversationId,
                    question,
                    step,
                };
                this.rpc.sendNotification('trace.step', event);
            },
        });
    }
}

process.on('uncaughtException', (err) => {
    console.error('[BrainWorker] uncaught exception', err);
});

process.on('unhandledRejection', (reason) => {
    console.error('[BrainWorker] unhandled rejection', reason);
});
