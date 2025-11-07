interface JsonRpcBase {
    jsonrpc: '2.0';
}

interface JsonRpcRequest extends JsonRpcBase {
    id: number;
    method: string;
    params?: unknown;
}

interface JsonRpcResponse extends JsonRpcBase {
    id: number;
    result?: unknown;
    error?: {
        message: string;
        stack?: string;
    };
}

interface JsonRpcNotification extends JsonRpcBase {
    method: string;
    params?: unknown;
}

type RequestHandler = (params: unknown) => unknown | Promise<unknown>;
type NotificationHandler = (params: unknown) => void;

export class JsonRpcPeer {
    private buffer = '';
    private nextRequestId = 1;
    private readonly pendingRequests = new Map<
        number,
        { resolve: (value: unknown) => void; reject: (reason: unknown) => void }
    >();
    private readonly requestHandlers = new Map<string, RequestHandler>();
    private readonly notificationHandlers = new Map<string, NotificationHandler[]>();
    private disposed = false;

    constructor(
        private readonly reader: NodeJS.ReadableStream,
        private readonly writer: NodeJS.WritableStream
    ) {
        this.reader.setEncoding('utf-8');
        this.reader.on('data', (chunk: string) => this.handleChunk(chunk));
    }

    dispose(reason?: Error): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.pendingRequests.forEach(({ reject }) => reject(reason ?? new Error('Connection disposed')));
        this.pendingRequests.clear();
        this.reader.removeAllListeners('data');
    }

    sendNotification(method: string, params?: unknown): void {
        if (this.disposed) {
            return;
        }
        const message: JsonRpcNotification = { jsonrpc: '2.0', method, params };
        this.writer.write(JSON.stringify(message) + '\n');
    }

    sendRequest<T>(method: string, params?: unknown): Promise<T> {
        if (this.disposed) {
            return Promise.reject(new Error('Connection disposed'));
        }

        const id = this.nextRequestId++;
        const message: JsonRpcRequest = { jsonrpc: '2.0', id, method, params };

        return new Promise<T>((resolve, reject) => {
            this.pendingRequests.set(id, {
                resolve: resolve as unknown as (value: unknown) => void,
                reject: reject as unknown as (reason: unknown) => void,
            });
            this.writer.write(JSON.stringify(message) + '\n');
        });
    }

    onRequest(method: string, handler: RequestHandler): void {
        this.requestHandlers.set(method, handler);
    }

    onNotification(method: string, handler: NotificationHandler): void {
        const handlers = this.notificationHandlers.get(method) || [];
        handlers.push(handler);
        this.notificationHandlers.set(method, handlers);
    }

    private handleChunk(chunk: string): void {
        this.buffer += chunk;

        let newlineIndex = this.buffer.indexOf('\n');
        while (newlineIndex !== -1) {
            const raw = this.buffer.slice(0, newlineIndex).trim();
            this.buffer = this.buffer.slice(newlineIndex + 1);

            if (raw.length > 0) {
                this.handleMessage(raw);
            }

            newlineIndex = this.buffer.indexOf('\n');
        }
    }

    private handleMessage(raw: string): void {
        let message: JsonRpcRequest | JsonRpcResponse | JsonRpcNotification;
        try {
            message = JSON.parse(raw);
        } catch (err) {
            console.error('Failed to parse JSON-RPC message', raw, err);
            return;
        }

        if ('id' in message && 'method' in message) {
            this.handleRequest(message as JsonRpcRequest);
        } else if ('id' in message) {
            this.handleResponse(message as JsonRpcResponse);
        } else if ('method' in message) {
            this.handleNotification(message as JsonRpcNotification);
        }
    }

    private handleRequest(message: JsonRpcRequest): void {
        const handler = this.requestHandlers.get(message.method);
        if (!handler) {
            this.writeResponse(message.id, undefined, {
                message: `Method not found: ${message.method}`,
            });
            return;
        }

        Promise.resolve(handler(message.params))
            .then((result) => this.writeResponse(message.id, result))
            .catch((err: unknown) =>
                this.writeResponse(message.id, undefined, {
                    message: err instanceof Error ? err.message : String(err),
                    stack: err instanceof Error ? err.stack : undefined,
                })
            );
    }

    private handleResponse(message: JsonRpcResponse): void {
        const pending = this.pendingRequests.get(message.id);
        if (!pending) {
            return;
        }
        this.pendingRequests.delete(message.id);

        if (message.error) {
            pending.reject(new Error(message.error.message));
        } else {
            pending.resolve(message.result);
        }
    }

    private handleNotification(message: JsonRpcNotification): void {
        const handlers = this.notificationHandlers.get(message.method);
        if (!handlers) {
            return;
        }
        handlers.forEach((handler) => {
            try {
                handler(message.params);
            } catch (err) {
                console.error('Notification handler error', err);
            }
        });
    }

    private writeResponse(id: number, result?: unknown, error?: { message: string; stack?: string }): void {
        if (this.disposed) {
            return;
        }
        const response: JsonRpcResponse = { jsonrpc: '2.0', id, result, error };
        this.writer.write(JSON.stringify(response) + '\n');
    }
}
