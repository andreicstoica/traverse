import * as dotenv from 'dotenv';
import * as vscode from 'vscode';
import { initializeEmbeddings } from '../codebase/embeddings/pipeline';
import { ConversationManager } from '../conversation/conversationManager';
import { OrbPanel } from './webview/orbPanel';

dotenv.config();

const workspaceManagers = new Map<string, ConversationManager>();

function getConversationManager(workspaceRoot: string): ConversationManager {
	if (!workspaceManagers.has(workspaceRoot)) {
		workspaceManagers.set(workspaceRoot, new ConversationManager(workspaceRoot));
	}
	return workspaceManagers.get(workspaceRoot)!;
}

export async function activate(context: vscode.ExtensionContext) {
	console.log('Traverse extension activated');

	await initializeEmbeddings();
	const orbPanel = new OrbPanel(context.extensionUri);

	const disposable = vscode.commands.registerCommand('traverse.helloWorld', async () => {
		const workspaceFolders = vscode.workspace.workspaceFolders;
		if (!workspaceFolders || workspaceFolders.length === 0) {
			vscode.window.showErrorMessage('No workspace folder open');
			return;
		}

		orbPanel.show();
		const workspaceRoot = workspaceFolders[0].uri.fsPath;
		const manager = getConversationManager(workspaceRoot);

		vscode.window.showInformationMessage('Indexing workspace for Traverse...');
		await manager.prepareWorkspaceIndex();
		vscode.window.showInformationMessage('Indexing complete!');

		const query = 'authentication';
		const results = await manager.findRelevantSymbols(query, 5);
		vscode.window.showInformationMessage(`Found ${results.length} symbols for "${query}"`);
	});

	context.subscriptions.push(disposable);
}

export function deactivate() {
	workspaceManagers.clear();
}
