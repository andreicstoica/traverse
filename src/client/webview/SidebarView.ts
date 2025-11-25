import * as vscode from 'vscode';
import * as path from 'path';
import type { ConversationManager } from '../../conversation/conversationManager';
import type { TracePlanPayload, TraceReadyEvent, TraceStepEvent, TraceStepPayload } from '../../types/traverse';
import type { ElevenLabsRealtimeSession } from '../../tools/voice/elevenLabsClient';

const viewType = 'traverse.sidebar';

type SidebarUIState = 'HOME_IDLE' | 'BUILDING_TRACE' | 'WALKING' | 'SPEAKING' | 'FINISHED';
type OrbVisualState = 'idle' | 'thinking' | 'walking' | 'speaking';

interface SidebarDependencies {
	getConversationManager(workspaceRoot: string): ConversationManager;
	onTraceReady?: vscode.Event<TraceReadyEvent>;
	onTraceStep?: vscode.Event<TraceStepEvent>;
	startVoiceSession?: () => Promise<ElevenLabsRealtimeSession | void>;
	stopVoiceSession?: () => Promise<void>;
	synthesizeSpeech?: (text: string) => Promise<string | null | undefined>;
}

interface GenerateTraverseMessage {
	type: 'generateTraverse';
	payload?: {
		question?: string;
	};
}

interface RestartMessage {
	type: 'restart';
}

interface NextStepMessage {
	type: 'nextStep';
}

interface VoiceStartMessage {
	type: 'voice/start';
}

interface VoiceStopMessage {
	type: 'voice/stop';
}

interface VoiceErrorMessage {
	type: 'voice/error';
	payload?: { message?: string };
}

interface IndexTestMessage {
	type: 'index/test';
}

interface ToolOpenFileMessage {
	type: 'tool/openFile';
	payload?: { file?: string; startLine?: number; endLine?: number };
}

interface ToolFindSymbolMessage {
	type: 'tool/findSymbol';
	payload?: { query?: string };
}

interface ToolAnswerFollowupMessage {
	type: 'tool/answerFollowup';
	payload?: { answer?: string };
}

interface VoiceNarrateFallbackMessage {
	type: 'voice/narrateFallback';
	payload?: { text?: string; stepIndex?: number };
}

type SidebarInboundMessage =
	| { type: 'sidebar/ready' }
	| GenerateTraverseMessage
	| RestartMessage
	| NextStepMessage
	| VoiceStartMessage
	| VoiceStopMessage
	| VoiceErrorMessage
	| IndexTestMessage
	| ToolOpenFileMessage
	| ToolFindSymbolMessage
	| ToolAnswerFollowupMessage
	| VoiceNarrateFallbackMessage;

export class SidebarView implements vscode.WebviewViewProvider {
	private webviewView: vscode.WebviewView | null = null;
	private currentPlan: TracePlanPayload | null = null;
	private currentState: SidebarUIState = 'HOME_IDLE';
	private orbState: OrbVisualState = 'idle';
	private currentStepIndex = -1;
	private currentWorkspaceRoot: string | null = null;
	private currentConversationId: string | null = null;
	private readonly disposables: vscode.Disposable[] = [];

	constructor(private readonly context: vscode.ExtensionContext, private readonly deps: SidebarDependencies) {
		if (this.deps.onTraceReady) {
			this.disposables.push(this.deps.onTraceReady(event => this.handleTraceReady(event)));
		}
		if (this.deps.onTraceStep) {
			this.disposables.push(this.deps.onTraceStep(event => this.handleTraceStep(event)));
		}
	}

	dispose(): void {
		this.disposables.forEach(disposable => disposable.dispose());
	}

	resolveWebviewView(webviewView: vscode.WebviewView) {
		this.webviewView = webviewView;
		const { webview } = webviewView;

		webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
		};

		webview.html = this.getHtml(webview);

		webview.onDidReceiveMessage(message => this.handleMessage(message as SidebarInboundMessage));
	}

	private handleMessage(message: SidebarInboundMessage): void {
		switch (message.type) {
			case 'sidebar/ready':
				this.postInit();
				break;
			case 'generateTraverse':
				void this.handleGenerateTraverse(message.payload);
				break;
			case 'nextStep':
				void this.advanceStep();
				break;
			case 'restart':
				void this.handleRestart();
				break;
			case 'voice/start':
				void this.handleVoiceStart();
				break;
			case 'voice/stop':
				void this.handleVoiceStop();
				break;
			case 'voice/error':
				this.handleVoiceRuntimeError(message.payload?.message);
				break;
			case 'index/test':
				void this.handleIndexTest();
				break;
			case 'tool/openFile':
				void this.handleToolOpenFile(message.payload);
				break;
			case 'tool/findSymbol':
				void this.handleToolFindSymbol(message.payload);
				break;
			case 'tool/answerFollowup':
				void this.handleToolAnswerFollowup(message.payload);
				break;
			case 'voice/narrateFallback':
				void this.handleVoiceNarrateFallback(message.payload);
				break;
			default:
				console.warn('[SidebarView] Unknown message from webview', message);
		}
	}

	private async handleGenerateTraverse(payload?: GenerateTraverseMessage['payload']): Promise<void> {
		const workspace = this.getPrimaryWorkspace();
		if (!workspace) {
			vscode.window.showErrorMessage('Traverse needs an open workspace to begin.');
			this.postState('HOME_IDLE', { status: 'Open a workspace to get started.' });
			return;
		}

		const question = payload?.question?.trim() || 'Walk me through authentication';

		// Start voice session early if available
		if (this.deps.startVoiceSession) {
			try {
				const session = await this.deps.startVoiceSession();
				if (session) {
					this.postWebviewMessage('sidebar/voiceSession', { session });
					this.appendLog('[Voice] Agent session connected.');
				} else {
					this.appendLog('[Voice] Agent session unavailable, using REST TTS fallback.');
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				console.warn('[SidebarView] Voice session start failed, continuing with REST fallback:', message);
				this.appendLog(`[Voice] Agent session failed: ${message}. Using REST TTS fallback.`);
			}
		}

		try {
			const workspaceRoot = workspace.uri.fsPath;
			const manager = this.deps.getConversationManager(workspaceRoot);
			const conversationId = await manager.beginConversation(false);

			this.currentWorkspaceRoot = workspaceRoot;
			this.currentConversationId = conversationId;
			this.currentPlan = null;
			this.currentStepIndex = -1;
			this.postState('BUILDING_TRACE', { orb: 'thinking', status: `Building trace for "${question}"…` });
			this.appendLog(`[Prompt] Question: ${question}`);
			this.postTraceOverview({ question, totalSteps: 0 });

			const plan = await manager.planTrace(question);
			this.currentPlan = plan;

			this.postTraceOverview(plan);
			this.postState('WALKING', { orb: 'walking', status: `Trace ready — ${plan.totalSteps} steps.` });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			vscode.window.showErrorMessage(`Traverse error: ${message}`);
			this.postState('HOME_IDLE', { orb: 'idle', status: 'Something went wrong. Try again.' });
			this.postWebviewMessage('sidebar/error', { message });
		}
	}

	private async advanceStep(): Promise<void> {
		if (!this.currentPlan) {
			return;
		}

		this.currentStepIndex += 1;
		const step = this.currentPlan.steps[this.currentStepIndex];

		if (!step) {
			this.postState('FINISHED', { orb: 'idle', status: 'Walkthrough finished.' });
			this.appendLog('Trace finished. Restart to explore again.');
			return;
		}

		this.appendLog(`Step ${step.stepIndex + 1}: ${step.summaryText}`);

		if (this.currentWorkspaceRoot && step.file) {
			try {
				const absolutePath = path.isAbsolute(step.file)
					? step.file
					: path.join(this.currentWorkspaceRoot, step.file);

				const doc = await vscode.workspace.openTextDocument(absolutePath);
				const editor = await vscode.window.showTextDocument(doc, {
					preview: true,
					viewColumn: vscode.ViewColumn.One,
					preserveFocus: true,
				});

				const start = new vscode.Position(Math.max(0, step.startLine - 1), 0);
				const end = new vscode.Position(Math.max(0, step.endLine), 0);
				const range = new vscode.Range(start, end);

				editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
				editor.selection = new vscode.Selection(start, end);
			} catch (error) {
				console.warn('[SidebarView] Failed to open file for step', error);
			}
		}

		this.postWebviewMessage('sidebar/step', {
			step,
			isLast: this.currentStepIndex >= this.currentPlan.steps.length - 1,
		});
		void this.narrateStep(step);
	}

	private async narrateStep(step: TraceStepPayload): Promise<void> {
		const spokenText = (step.ttsText || step.summaryText || '').trim();
		if (!spokenText) {
			return;
		}

		// Send narration text to the agent session if available
		// The agent will handle TTS and can answer follow-ups
		this.postWebviewMessage('sidebar/narrateToAgent', {
			text: spokenText,
			stepIndex: step.stepIndex,
		});
		this.appendLog(`[Voice] Narrating step ${step.stepIndex + 1} via agent.`);
	}

	private async handleRestart(): Promise<void> {
		const workspace = this.getPrimaryWorkspace();
		if (workspace) {
			try {
				const manager = this.deps.getConversationManager(workspace.uri.fsPath);
				const conversationId = await manager.beginConversation(true);
				this.currentWorkspaceRoot = workspace.uri.fsPath;
				this.currentConversationId = conversationId;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				console.warn('[SidebarView] restart failed to reset conversation', message);
			}
		}

		this.currentPlan = null;
		this.currentStepIndex = -1;
		this.postState('HOME_IDLE', { orb: 'idle', status: 'Restarted. Ready when you are.' });
		this.appendLog('[System] Session restarted.');
	}

	private postInit(): void {
		const workspaceFolders = vscode.workspace.workspaceFolders?.map(folder => folder.name) ?? [];
		this.postWebviewMessage('sidebar/init', {
			state: this.currentState,
			orb: this.orbState,
			workspaceFolders,
		});
	}

	private postTraceOverview(plan: Pick<TracePlanPayload, 'question' | 'totalSteps'>): void {
		this.postWebviewMessage('sidebar/trace', {
			question: plan.question,
			totalSteps: plan.totalSteps,
		});
	}

	private postState(state: SidebarUIState, overrides?: { orb?: OrbVisualState; status?: string }): void {
		this.currentState = state;
		if (overrides?.orb) {
			this.orbState = overrides.orb;
		}

		this.postWebviewMessage('sidebar/state', {
			state: this.currentState,
			orb: this.orbState,
			status: overrides?.status,
		});
	}

	private postIndexStatus(state: 'running' | 'success' | 'error', message: string): void {
		this.postWebviewMessage('sidebar/indexStatus', { state, message });
		this.appendLog(`[Diagnostics] ${message}`);
	}

	private async handleIndexTest(): Promise<void> {
		const workspace = this.getPrimaryWorkspace();
		if (!workspace) {
			this.postIndexStatus('error', 'Open a workspace to run the index test.');
			vscode.window.showErrorMessage('Traverse needs an open workspace to refresh the index.');
			return;
		}

		this.postIndexStatus('running', 'Refreshing index for diagnostics…');
		try {
			const manager = this.deps.getConversationManager(workspace.uri.fsPath);
			const conversationId = await manager.beginConversation(true);
			this.currentWorkspaceRoot = workspace.uri.fsPath;
			this.currentConversationId = conversationId;
			this.postIndexStatus('success', 'Index refresh completed.');
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.postIndexStatus('error', `Index refresh failed: ${message}`);
			vscode.window.showErrorMessage(`Traverse index diagnostics failed: ${message}`);
		}
	}

	private handleTraceReady(event: TraceReadyEvent): void {
		if (!this.isEventForActiveConversation(event)) {
			return;
		}
		this.appendLog(`[Brain] Trace ready with ${event.totalSteps} steps.`);
		this.postTraceOverview({ question: event.question, totalSteps: event.totalSteps });
		if (this.currentState !== 'WALKING') {
			this.postState('BUILDING_TRACE', {
				orb: 'thinking',
				status: `Found ${event.totalSteps} steps. Generating summaries…`,
			});
		}
	}

	private handleTraceStep(event: TraceStepEvent): void {
		if (!this.isEventForActiveConversation(event)) {
			return;
		}
		const { step } = event;
		this.appendLog(`[Brain] Step ${step.stepIndex + 1}: ${step.summaryText}`);
	}

	private async handleVoiceStart(): Promise<void> {
		if (!this.deps.startVoiceSession) {
			return;
		}
		try {
			const session = await this.deps.startVoiceSession();
			if (session) {
				this.postWebviewMessage('sidebar/voiceSession', { session });
			}
			this.appendLog('[Voice] ElevenLabs agent session initialized.');
			this.postWebviewMessage('sidebar/voiceStatus', { state: 'started' });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.error('[SidebarView] Failed to start voice session', message);
			this.appendLog(`[Voice] Failed to start session: ${message}`);
			this.postWebviewMessage('sidebar/voiceStatus', { state: 'error', message });
		}
	}

	private async handleVoiceStop(): Promise<void> {
		if (!this.deps.stopVoiceSession) {
			return;
		}
		try {
			await this.deps.stopVoiceSession();
			this.appendLog('[Voice] Voice session stopped.');
			this.postWebviewMessage('sidebar/voiceStatus', { state: 'stopped' });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.error('[SidebarView] Failed to stop voice session', message);
			this.appendLog(`[Voice] Failed to stop session: ${message}`);
			this.postWebviewMessage('sidebar/voiceStatus', { state: 'error', message });
		}
	}

	private isEventForActiveConversation(event: { workspaceRoot: string; conversationId: string }): boolean {
		return (
			!!this.currentWorkspaceRoot &&
			!!this.currentConversationId &&
			event.workspaceRoot === this.currentWorkspaceRoot &&
			event.conversationId === this.currentConversationId
		);
	}

	private appendLog(entry: string): void {
		const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
		this.postWebviewMessage('sidebar/log', { entry, timestamp });
	}

	private handleVoiceRuntimeError(message?: string): void {
		const details = message ?? 'Realtime voice session reported an error.';
		this.appendLog(`[Voice Debug] ${details}`);
		this.postWebviewMessage('sidebar/voiceStatus', { state: 'error', message: details });
	}

	private async handleToolOpenFile(payload?: ToolOpenFileMessage['payload']): Promise<void> {
		const file = payload?.file;
		if (!file) {
			this.appendLog('[Tool] openFile: No file path provided');
			return;
		}

		const workspace = this.getPrimaryWorkspace();
		if (!workspace) {
			this.appendLog('[Tool] openFile: No workspace open');
			return;
		}

		try {
			const workspaceRoot = workspace.uri.fsPath;
			const absolutePath = path.isAbsolute(file) ? file : path.join(workspaceRoot, file);
			const doc = await vscode.workspace.openTextDocument(absolutePath);
			const startLine = Math.max(0, (payload?.startLine ?? 1) - 1);
			const endLine = Math.max(0, payload?.endLine ?? startLine + 1);
			const range = new vscode.Range(
				new vscode.Position(startLine, 0),
				new vscode.Position(endLine, 0)
			);

			const editor = await vscode.window.showTextDocument(doc, {
				preview: false,
				viewColumn: vscode.ViewColumn.One,
				preserveFocus: false,
			});

			editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
			editor.selection = new vscode.Selection(range.start, range.end);
			this.appendLog(`[Tool] Opened file: ${file} (lines ${startLine + 1}-${endLine})`);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.appendLog(`[Tool] Failed to open file ${file}: ${message}`);
		}
	}

	private async handleToolFindSymbol(payload?: ToolFindSymbolMessage['payload']): Promise<void> {
		const query = payload?.query?.trim();
		if (!query) {
			this.appendLog('[Tool] findSymbol: No query provided');
			return;
		}

		const workspace = this.getPrimaryWorkspace();
		if (!workspace) {
			this.appendLog('[Tool] findSymbol: No workspace open');
			return;
		}

		try {
			const workspaceRoot = workspace.uri.fsPath;
			const manager = this.deps.getConversationManager(workspaceRoot);
			const results = await manager.findRelevantSymbols(query, 5);
			this.appendLog(`[Tool] Found ${results.length} symbols for "${query}"`);

			if (results.length > 0) {
				const topResult = results[0];
				if (topResult.file) {
					// Open the top result
					await this.handleToolOpenFile({
						file: topResult.file,
						startLine: topResult.startLine,
						endLine: topResult.endLine,
					});
				}
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.appendLog(`[Tool] Failed to find symbol "${query}": ${message}`);
		}
	}

	private async handleToolAnswerFollowup(payload?: ToolAnswerFollowupMessage['payload']): Promise<void> {
		const answer = payload?.answer?.trim();
		if (!answer) {
			this.appendLog('[Tool] answerFollowup: No answer provided');
			return;
		}

		// For now, just log the answer. In the future, this could trigger narration or update the conversation.
		this.appendLog(`[Tool] Follow-up answer: ${answer}`);

		// If we have a voice session active, we could send this back to the agent
		// For now, we'll rely on the REST TTS fallback if needed
		if (this.deps.synthesizeSpeech) {
			try {
				const audioBase64 = await this.deps.synthesizeSpeech(answer);
				if (audioBase64) {
					this.postWebviewMessage('sidebar/playAudio', {
						audioBase64,
						stepIndex: -1,
					});
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				this.appendLog(`[Tool] Failed to narrate follow-up answer: ${message}`);
			}
		}
	}

	private async handleVoiceNarrateFallback(payload?: VoiceNarrateFallbackMessage['payload']): Promise<void> {
		if (!this.deps.synthesizeSpeech || !payload?.text) {
			return;
		}
		try {
			const audioBase64 = await this.deps.synthesizeSpeech(payload.text);
			if (!audioBase64) {
				return;
			}
			this.postWebviewMessage('sidebar/playAudio', {
				audioBase64,
				stepIndex: payload.stepIndex ?? 0,
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.appendLog(`[Voice] Failed to narrate (fallback): ${message}`);
		}
	}

	private postWebviewMessage(type: string, payload?: unknown): void {
		if (!this.webviewView) {
			return;
		}
		this.webviewView.webview.postMessage({ type, payload });
	}

	private getPrimaryWorkspace(): vscode.WorkspaceFolder | undefined {
		const [workspace] = vscode.workspace.workspaceFolders ?? [];
		return workspace;
	}

	private getHtml(webview: vscode.Webview): string {
		const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'sidebar', 'main.js'));
		const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'sidebar', 'styles.css'));
		const elevenLabsSdkUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'vendor', 'elevenlabs-client.umd.js'));
		const nonce = getNonce();

		return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: data:; script-src ${webview.cspSource} 'nonce-${nonce}'; style-src ${webview.cspSource} 'unsafe-inline'; connect-src ${webview.cspSource} https://api.elevenlabs.io https://*.elevenlabs.io https://*.livekit.cloud wss://api.elevenlabs.io wss://*.elevenlabs.io wss://*.livekit.cloud; media-src ${webview.cspSource} blob: data:;" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<link rel="stylesheet" href="${styleUri}">
<title>Traverse Sidebar</title>
</head>
<body>
	<div class="traverse" data-state="HOME_IDLE">
		<header class="traverse__header">
			<div>
				<h1>Traverse</h1>
				<p id="workspaceLabel" class="traverse__workspace">Ready</p>
			</div>
			<button id="restartButton" class="traverse__btn traverse__btn--ghost" type="button">Restart</button>
		</header>
		<section class="traverse__orb" aria-live="polite">
			<pre id="orb" class="orb" data-orb-state="idle">(·)</pre>
			<p id="status" class="traverse__status">Waiting for a question.</p>
			<p id="traceMeta" class="traverse__meta">No trace yet.</p>
		</section>
		<section class="traverse__controls">
			<div class="traverse__ask">
				<input id="questionInput" class="traverse__input" type="text" placeholder="Ask Traverse anything…" aria-label="Question input" />
				<button id="askButton" class="traverse__btn traverse__btn--primary" type="button">Ask</button>
			</div>
			<button id="nextButton" class="traverse__btn traverse__btn--inverted" type="button">Next</button>
		</section>
		<section class="traverse__log" aria-live="polite">
			<header class="traverse__logHeader">
				<h2>Log</h2>
			</header>
			<div id="logEntries" class="traverse__logEntries is-empty">
				<p class="traverse__logEmpty">Log updates will appear here.</p>
			</div>
		</section>
	</div>
	<script nonce="${nonce}" src="${elevenLabsSdkUri}"></script>
	<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
	}
}

function getNonce(): string {
	return crypto.randomUUID().replace(/-/g, '');
}

export function registerSidebarView(context: vscode.ExtensionContext, deps: SidebarDependencies) {
	const provider = new SidebarView(context, deps);
	context.subscriptions.push(provider);
	context.subscriptions.push(vscode.window.registerWebviewViewProvider(viewType, provider));
}
