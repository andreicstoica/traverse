import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';
import type { SymbolScore } from '../../codebase/retrieval/hybridRetriever';
import type { TracePlanPayload, TraceReadyEvent, TraceStepEvent } from '../../types/traverse';
import { JsonRpcPeer } from './jsonRpc';

interface IndexEventParams {
    workspaceRoot: string;
    conversationId: string;
    message?: string;
}

export class BrainClient {
    private worker: ChildProcessWithoutNullStreams | null = null;
    private connection: JsonRpcPeer | null = null;
    private initialization: Promise<void> | null = null;
    private readonly traceReadyEmitter = new vscode.EventEmitter<TraceReadyEvent>();
    private readonly traceStepEmitter = new vscode.EventEmitter<TraceStepEvent>();

    readonly onTraceReady = this.traceReadyEmitter.event;
    readonly onTraceStep = this.traceStepEmitter.event;

    constructor(private readonly extensionPath: string) { }

    async initialize(): Promise<void> {
        if (this.connection) {
            return;
        }
        if (this.initialization) {
            return this.initialization;
        }
        this.initialization = this.spawnWorker();
        try {
            await this.initialization;
        } finally {
            this.initialization = null;
        }
    }

    async startConversation(workspaceRoot: string, conversationId: string): Promise<void> {
        const connection = await this.ensureConnection();
        await connection.sendRequest('brain/startConversation', { workspaceRoot, conversationId });
    }

    async retrieveSymbols(workspaceRoot: string, query: string, topK: number): Promise<SymbolScore[]> {
        const connection = await this.ensureConnection();
        const result = await connection.sendRequest<SymbolScore[]>('brain/retrieveSymbols', {
            workspaceRoot,
            query,
            topK,
        });
        return result;
    }

    async planTrace(
        workspaceRoot: string,
        conversationId: string,
        question: string,
        topK: number = 5
    ): Promise<TracePlanPayload> {
        const connection = await this.ensureConnection();
        return connection.sendRequest<TracePlanPayload>('brain/planTrace', {
            workspaceRoot,
            conversationId,
            question,
            topK,
        });
    }

    dispose(): void {
        this.traceReadyEmitter.dispose();
        this.traceStepEmitter.dispose();
        if (this.connection) {
            this.connection.dispose(new Error('Brain client disposed'));
            this.connection = null;
        }
        if (this.worker) {
            this.worker.kill();
            this.worker = null;
        }
    }

    private async ensureConnection(): Promise<JsonRpcPeer> {
        if (!this.connection) {
            await this.initialize();
        }
        if (!this.connection) {
            throw new Error('Brain worker is unavailable');
        }
        return this.connection;
    }

    private spawnWorker(): Promise<void> {
        const workerEntry = path.join(this.extensionPath, 'dist', 'brainWorker.js');
        const runtimeCandidates = this.getRuntimeCandidates();

        return new Promise((resolve, reject) => {
            const trySpawn = (index: number, lastError?: Error): void => {
                if (index >= runtimeCandidates.length) {
                    reject(lastError ?? new Error('Unable to start Brain worker runtime'));
                    return;
                }

                const command = runtimeCandidates[index];
                const child = spawn(command, [workerEntry], {
                    stdio: ['pipe', 'pipe', 'pipe'],
                    env: {
                        ...process.env,
                        TRAVERSE_BRAIN: '1',
                    },
                }) as ChildProcessWithoutNullStreams;

                const handleSpawnError = (error: Error): void => {
                    child.removeAllListeners();
                    console.warn(`[BrainWorker] failed to launch with runtime "${command}"`, error);
                    trySpawn(index + 1, error);
                };

                child.once('error', handleSpawnError);
                child.once('spawn', () => {
                    child.removeListener('error', handleSpawnError);
                    try {
                        this.initializeWorkerProcess(child);
                        console.log(`[BrainWorker] running with runtime "${command}" (pid=${child.pid ?? 'unknown'})`);
                        resolve();
                    } catch (error) {
                        child.kill();
                        reject(error);
                    }
                });
            };

            trySpawn(0);
        });
    }

    private getRuntimeCandidates(): string[] {
        const configured = process.env.TRAVERSE_NODE_RUNTIME?.trim();
        const defaults =
            process.platform === 'win32'
                ? ['node.exe', 'node']
                : ['node'];

        const candidates = [
            configured,
            ...defaults,
            process.execPath,
        ].filter((value, index, self): value is string => Boolean(value) && self.indexOf(value) === index);

        console.log(`[BrainClient] Runtime candidates: ${candidates.join(', ')}`);
        console.log(`[BrainClient] TRAVERSE_NODE_RUNTIME=${configured ?? '(not set)'}`);
        console.log(`[BrainClient] process.execPath=${process.execPath}`);

        return candidates;
    }

    private initializeWorkerProcess(child: ChildProcessWithoutNullStreams): void {
        child.stderr.on('data', (data: Buffer) => {
            console.error(`[BrainWorker] ${data.toString()}`);
        });

        child.once('error', (err) => {
            console.error('[BrainWorker] runtime error', err);
            if (this.connection) {
                this.connection.dispose(err);
            }
            this.connection = null;
            this.worker = null;
        });

        child.once('exit', (code, signal) => {
            console.error(`[BrainWorker] exited (code=${code} signal=${signal ?? 'none'})`);
            if (this.connection) {
                this.connection.dispose(new Error('Brain worker exited'));
            }
            this.connection = null;
            this.worker = null;
        });

        const { stdout, stdin } = child;
        if (!stdout || !stdin) {
            throw new Error('Brain worker stdio unavailable');
        }

        const connection = new JsonRpcPeer(stdout, stdin);
        connection.onNotification('index.ready', (params) => this.handleIndexReady(params));
        connection.onNotification('index.error', (params) => this.handleIndexError(params));
        connection.onNotification('trace.ready', (params) => this.handleTraceReady(params));
        connection.onNotification('trace.step', (params) => this.handleTraceStep(params));

        this.worker = child;
        this.connection = connection;
    }

    private handleIndexReady(raw: unknown): void {
        const params = raw as IndexEventParams;
        console.log(`[Brain] index ready for ${params.workspaceRoot}`);
    }

    private handleIndexError(raw: unknown): void {
        const params = raw as IndexEventParams;
        const message = params?.message ?? 'Unknown error';
        const formatted = `[Brain] index error in ${params.workspaceRoot}: ${message}`;
        console.error(formatted);
        vscode.window.showErrorMessage(formatted);
    }

    private handleTraceReady(raw: unknown): void {
        const params = raw as TraceReadyEvent;
        console.log(
            `[Brain] trace ready (${params.totalSteps} steps) for ${params.workspaceRoot} / ${params.conversationId}`
        );
        this.traceReadyEmitter.fire(params);
    }

    private handleTraceStep(raw: unknown): void {
        const params = raw as TraceStepEvent;
        const { step } = params;
        console.log(
            `[Brain] trace step #${step.stepIndex} — ${step.symbol} (${step.file}:${step.startLine}-${step.endLine})`
        );
        this.traceStepEmitter.fire(params);
    }
}
