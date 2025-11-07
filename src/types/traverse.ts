export type TraceStepRole = 'seed' | 'dependency' | 'dependent' | 'context';

export interface TraceStepPayload {
    stepIndex: number;
    symbolId: number;
    file: string;
    symbol: string;
    startLine: number;
    endLine: number;
    depth: number;
    role: TraceStepRole;
    summaryId: string;
    summaryText: string;
    ttsText: string;
    score: number;
}

export interface TracePlanPayload {
    question: string;
    seeds: number[];
    totalSteps: number;
    steps: TraceStepPayload[];
}

export interface TraceReadyEvent {
    workspaceRoot: string;
    conversationId: string;
    question: string;
    totalSteps: number;
}

export interface TraceStepEvent {
    workspaceRoot: string;
    conversationId: string;
    question: string;
    step: TraceStepPayload;
}
