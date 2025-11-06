/**
 * JSON-RPC setup for Brain ↔ Extension communication
 * Uses vscode-jsonrpc over stdio for efficient IPC
 */

import * as rpc from 'vscode-jsonrpc/node';
import { spawn, ChildProcess } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';

/**
 * Request/Response types for JSON-RPC methods
 */
export interface QueryFlowParams {
  text: string;
}

export interface QueryFlowResult {
  steps: TraceStep[];
}

export interface TraceStep {
  file: string;
  symbol: string;
  startLine: number;
  endLine: number;
}

export interface TraceNextResult {
  step: TraceStep | null;
  summary?: string;
}

/**
 * Brain Process Client (Extension side)
 * Connects to Brain process via stdio JSON-RPC
 */
export class BrainClient {
  private connection: rpc.MessageConnection | null = null;
  private brainProcess: ChildProcess | null = null;

  /**
   * Start the Brain process and establish JSON-RPC connection
   */
  async start(): Promise<void> {
    // Resolve brain script path (works in both dev and compiled contexts)
    const brainScript = path.join(__dirname, 'brain', 'index.js');
    
    // Verify script exists
    if (!fs.existsSync(brainScript)) {
      throw new Error(`Brain script not found at: ${brainScript}`);
    }
    
    // Spawn Brain process
    this.brainProcess = spawn('node', [brainScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    // Handle process errors
    this.brainProcess.on('error', (error) => {
      console.error('Failed to start Brain process:', error);
      throw error;
    });

    // Create JSON-RPC connection over stdio
    this.connection = rpc.createMessageConnection(
      new rpc.StreamMessageReader(this.brainProcess.stdout!),
      new rpc.StreamMessageWriter(this.brainProcess.stdin!)
    );

    // Handle connection errors
    this.connection.onError((error) => {
      console.error('Brain connection error:', error);
    });

    // Forward stderr for debugging
    this.brainProcess.stderr?.on('data', (data) => {
      console.error('Brain stderr:', data.toString());
    });

    // Start listening
    this.connection.listen();
  }

  /**
   * Send a request to Brain process
   */
  async request(method: string, params?: any): Promise<any> {
    if (!this.connection) {
      throw new Error('Brain client not started. Call start() first.');
    }

    try {
      return await this.connection.sendRequest(method, params);
    } catch (error) {
      console.error(`Brain request failed (${method}):`, error);
      throw error;
    }
  }

  /**
   * Send a notification (fire-and-forget)
   */
  notify(method: string, params?: any): void {
    if (!this.connection) {
      throw new Error('Brain client not started. Call start() first.');
    }

    try {
      this.connection.sendNotification(method, params);
    } catch (error) {
      console.error(`Brain notification failed (${method}):`, error);
      throw error;
    }
  }

  /**
   * Stop the Brain process gracefully
   */
  async stop(): Promise<void> {
    if (this.connection) {
      this.connection.dispose();
      this.connection = null;
    }

    if (this.brainProcess) {
      // Try graceful shutdown first
      this.brainProcess.kill('SIGTERM');
      
      // Force kill after timeout if needed
      setTimeout(() => {
        if (this.brainProcess && !this.brainProcess.killed) {
          this.brainProcess.kill('SIGKILL');
        }
      }, 5000);
      
      this.brainProcess = null;
    }
  }
}

/**
 * Brain Process Server (Brain side)
 * Handles requests from Extension via JSON-RPC
 */
export class BrainServer {
  private connection: rpc.MessageConnection | null = null;

  /**
   * Initialize server with stdio streams
   */
  initialize(): void {
    this.connection = rpc.createMessageConnection(
      new rpc.StreamMessageReader(process.stdin),
      new rpc.StreamMessageWriter(process.stdout)
    );

    // Register request handlers
    this.registerHandlers();

    // Start listening
    this.connection.listen();
  }

  /**
   * Register JSON-RPC request handlers
   */
  private registerHandlers(): void {
    if (!this.connection) {
      return;
    }

    // Query flow: build trace from natural language query
    this.connection.onRequest(
      'query.flow',
      async (params: QueryFlowParams): Promise<QueryFlowResult> => {
        // TODO: Implement flow query logic
        // 1. Retrieve relevant symbols (f1-f4 scoring)
        // 2. Build mini subgraph
        // 3. Return ordered steps
        return { steps: [] };
      }
    );

    // Get next step in trace walkthrough
    this.connection.onRequest(
      'trace.next',
      async (): Promise<TraceNextResult> => {
        // TODO: Implement next step logic
        // 1. Get next step from trace
        // 2. Generate summary via LLM
        // 3. Return step + summary
        return { step: null };
      }
    );

    // Restart trace walkthrough
    this.connection.onNotification('trace.restart', () => {
      // TODO: Implement restart logic
      // Reset trace state to beginning
    });
  }

  /**
   * Send notification to Extension
   */
  notify(method: string, params?: any): void {
    if (!this.connection) {
      throw new Error('Brain server not initialized');
    }

    this.connection.sendNotification(method, params);
  }
}

