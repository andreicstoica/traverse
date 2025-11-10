import * as dotenv from 'dotenv';
import * as vscode from 'vscode';
import { ConversationManager } from '../conversation/conversationManager';
import { BrainClient } from '../tools/brain/brainClient';
import { OrbPanel } from './webview/orbPanel';
import { registerSidebarView } from './webview/SidebarView';

dotenv.config();

const workspaceManagers = new Map<string, ConversationManager>();
let brainClient: BrainClient | null = null;

function getConversationManager(workspaceRoot: string): ConversationManager {
	if (!brainClient) {
		throw new Error('Brain client not initialized');
	}
	if (!workspaceManagers.has(workspaceRoot)) {
		workspaceManagers.set(workspaceRoot, new ConversationManager(workspaceRoot, brainClient));
	}
	return workspaceManagers.get(workspaceRoot)!;
}

export async function activate(context: vscode.ExtensionContext) {
	console.log('Traverse extension activated');

	brainClient = new BrainClient(context.extensionPath);
	const orbPanel = new OrbPanel(context.extensionUri);
	registerSidebarView(context, { getConversationManager });
	await brainClient.initialize();

	const disposable = vscode.commands.registerCommand('traverse.helloWorld', async () => {
		const workspaceFolders = vscode.workspace.workspaceFolders;
		if (!workspaceFolders || workspaceFolders.length === 0) {
			vscode.window.showErrorMessage('No workspace folder open');
			return;
		}

		orbPanel.show();
		const workspaceRoot = workspaceFolders[0].uri.fsPath;
		const manager = getConversationManager(workspaceRoot);

		vscode.window.showInformationMessage('Refreshing Traverse index for this conversation...');
		await manager.beginConversation(true);
		vscode.window.showInformationMessage('Conversation index ready.');

		const query = 'authentication';
		const results = await manager.findRelevantSymbols(query, 5);
		vscode.window.showInformationMessage(`Found ${results.length} symbols for "${query}"`);

		const plan = await manager.planTrace('Walk me through authentication');
		vscode.window.showInformationMessage(
			`Trace ready with ${plan.totalSteps} steps. First step: ${plan.steps[0]?.symbol ?? 'n/a'}`
		);
	});

	context.subscriptions.push(disposable);
}

export function deactivate() {
	workspaceManagers.clear();
	brainClient?.dispose();
	brainClient = null;
}
