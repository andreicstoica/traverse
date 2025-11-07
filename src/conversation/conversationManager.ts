import { randomUUID } from 'crypto';
import type { SymbolScore } from '../codebase/retrieval/hybridRetriever';
import { BrainClient } from '../tools/brain/brainClient';
import type { TracePlanPayload } from '../types/traverse';

export class ConversationManager {
    private conversationId: string | null = null;

    constructor(
        private readonly workspaceRoot: string,
        private readonly brainClient: BrainClient
    ) {}

    async beginConversation(forceNew: boolean = false): Promise<void> {
        if (this.conversationId && !forceNew) {
            return;
        }
        this.conversationId = randomUUID();
        await this.brainClient.startConversation(this.workspaceRoot, this.conversationId);
    }

    async findRelevantSymbols(query: string, topK: number = 5): Promise<SymbolScore[]> {
        await this.ensureConversation();
        return this.brainClient.retrieveSymbols(this.workspaceRoot, query, topK);
    }

    async planTrace(question: string, topK: number = 5): Promise<TracePlanPayload> {
        await this.ensureConversation();
        if (!this.conversationId) {
            throw new Error('Conversation not initialized');
        }
        return this.brainClient.planTrace(this.workspaceRoot, this.conversationId, question, topK);
    }

    private async ensureConversation(): Promise<void> {
        if (!this.conversationId) {
            await this.beginConversation(false);
        }
    }
}
