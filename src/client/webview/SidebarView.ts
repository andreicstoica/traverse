import * as vscode from 'vscode';
import type { ConversationManager } from '../../conversation/conversationManager';
import type { TracePlanPayload } from '../../types/traverse';

const viewType = 'traverse.sidebar';

type SidebarUIState = 'HOME_IDLE' | 'BUILDING_TRACE' | 'WALKING' | 'SPEAKING' | 'FINISHED';
type OrbVisualState = 'idle' | 'thinking' | 'walking' | 'speaking';

interface SidebarDependencies {
	getConversationManager(workspaceRoot: string): ConversationManager;
}

interface GenerateTraverseMessage {
	type: 'generateTraverse';
	payload?: {
		question?: string;
		forceRestart?: boolean;
	};
}

interface RestartMessage {
	type: 'restart';
}

interface NextStepMessage {
	type: 'nextStep';
}

type SidebarInboundMessage =
	| { type: 'sidebar/ready' }
	| GenerateTraverseMessage
	| RestartMessage
	| NextStepMessage;

export class SidebarView implements vscode.WebviewViewProvider {
	private webviewView: vscode.WebviewView | null = null;
	private currentPlan: TracePlanPayload | null = null;
	private currentState: SidebarUIState = 'HOME_IDLE';
	private orbState: OrbVisualState = 'idle';
	private currentStepIndex = -1;

	constructor(private readonly context: vscode.ExtensionContext, private readonly deps: SidebarDependencies) {}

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
				this.advanceStep();
				break;
			case 'restart':
				void this.handleRestart();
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

		try {
			const manager = this.deps.getConversationManager(workspace.uri.fsPath);
			await manager.beginConversation(!!payload?.forceRestart);

			this.currentPlan = null;
			this.currentStepIndex = -1;
			this.postState('BUILDING_TRACE', { orb: 'thinking', status: `Building trace for “${question}”…` });
			this.appendLog(`Request: ${question}`);

			const plan = await manager.planTrace(question);
			this.currentPlan = plan;

			this.postTraceOverview(plan);
			this.postState('WALKING', { orb: 'walking', status: `Trace ready — ${plan.totalSteps} steps.` });
			this.appendLog(`Trace ready with ${plan.totalSteps} steps.`);
			this.advanceStep();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			vscode.window.showErrorMessage(`Traverse error: ${message}`);
			this.postState('HOME_IDLE', { orb: 'idle', status: 'Something went wrong. Try again.' });
			this.postWebviewMessage('sidebar/error', { message });
		}
	}

	private advanceStep(): void {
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
		this.postWebviewMessage('sidebar/step', {
			step,
			isLast: this.currentStepIndex >= this.currentPlan.steps.length - 1,
		});
	}

	private async handleRestart(): Promise<void> {
		const workspace = this.getPrimaryWorkspace();
		if (workspace) {
			try {
				const manager = this.deps.getConversationManager(workspace.uri.fsPath);
				await manager.beginConversation(true);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				console.warn('[SidebarView] restart failed to reset conversation', message);
			}
		}

		this.currentPlan = null;
		this.currentStepIndex = -1;
		this.postWebviewMessage('sidebar/clearLog');
		this.postState('HOME_IDLE', { orb: 'idle', status: 'Restarted. Ready when you are.' });
	}

	private postInit(): void {
		const workspaceFolders = vscode.workspace.workspaceFolders?.map(folder => folder.name) ?? [];
		this.postWebviewMessage('sidebar/init', {
			state: this.currentState,
			orb: this.orbState,
			workspaceFolders,
		});
	}

	private postTraceOverview(plan: TracePlanPayload): void {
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

	private appendLog(entry: string): void {
		const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
		this.postWebviewMessage('sidebar/log', { entry, timestamp });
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
		const nonce = getNonce();

		return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https:; script-src 'nonce-${nonce}'; style-src ${webview.cspSource};" />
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
			<button id="micButton" class="traverse__btn traverse__btn--primary" type="button">Mic</button>
			<button id="nextButton" class="traverse__btn" type="button">Next</button>
		</section>
		<section class="traverse__log" aria-live="polite">
			<header class="traverse__logHeader">
				<h2>Log</h2>
				<button id="clearLogButton" class="traverse__btn traverse__btn--ghost traverse__btn--sm" type="button">Clear</button>
			</header>
			<div id="logEntries" class="traverse__logEntries is-empty">
				<p class="traverse__logEmpty">Log updates will appear here.</p>
			</div>
		</section>
	</div>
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
	context.subscriptions.push(vscode.window.registerWebviewViewProvider(viewType, provider));
}
