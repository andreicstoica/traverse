import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { sanitizeSettings, TraverseSettings, TraverseSettingsManager } from '../../settings/traverseSettings';

const viewType = 'traverse.settings';

type SettingsInboundMessage =
	| { type: 'settings/ready' }
	| { type: 'settings/save'; payload: Partial<TraverseSettings> };

interface SettingsSaveResultPayload {
	success: boolean;
	message: string;
}

export class SettingsView implements vscode.WebviewViewProvider {
	private webviewView: vscode.WebviewView | null = null;
	private readonly disposables: vscode.Disposable[] = [];

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly settingsManager: TraverseSettingsManager
	) {
		this.disposables.push(
			this.settingsManager.onDidChange(settings => {
				this.postSettings(settings);
			})
		);
	}

	dispose(): void {
		this.disposables.forEach(d => d.dispose());
	}

	resolveWebviewView(webviewView: vscode.WebviewView): void {
		this.webviewView = webviewView;
		const { webview } = webviewView;
		webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
		};
		webview.html = this.getHtml(webview);
		webview.onDidReceiveMessage(message => this.handleMessage(message as SettingsInboundMessage));
	}

	private handleMessage(message: SettingsInboundMessage): void {
		switch (message.type) {
			case 'settings/ready':
				this.postSettings(this.settingsManager.getSettings());
				break;
			case 'settings/save':
				void this.handleSave(message.payload);
				break;
			default:
				console.warn('[SettingsView] Unknown message', message);
		}
	}

	private async handleSave(payload?: Partial<TraverseSettings>): Promise<void> {
		if (!payload) {
			return;
		}
		try {
			// Validate Agent ID if provided
			if (payload.elevenLabsAgentId !== undefined) {
				const agentId = payload.elevenLabsAgentId.trim();
				if (agentId && !agentId.match(/^agent_[a-z0-9]+$/)) {
					this.postSaveResult({
						success: false,
						message: 'Invalid Agent ID format. Expected format: agent_xxxxx. Get your Agent ID from the ElevenLabs dashboard.',
					});
					return;
				}
			}

			// Validate ElevenLabs API Key format (relaxed check)
			if (payload.elevenLabsApiKey !== undefined) {
				const key = payload.elevenLabsApiKey.trim();
				// OpenAI keys are typically ~51 chars, ElevenLabs are often shorter (32 chars) or different length.
				// But since both now can start with sk_, we'll just warn if it looks suspiciously like an OpenAI key (long + sk-).
				// For now, we'll trust the user but maybe show a gentle warning if it matches OpenAI specific patterns if we knew them.
				// We'll remove the strict block.
			}

			// Validate OpenAI API Key format
			if (payload.openaiApiKey !== undefined) {
				const key = payload.openaiApiKey.trim();
				if (key && !key.startsWith('sk-') && !key.startsWith('sk_')) {
					// Just a hint, not a blocker
				}
			}
			
			const sanitized = sanitizeSettings(payload);
			const updated = await this.settingsManager.updateSettings(sanitized);
			this.postSettings(updated);
			this.postSaveResult({ success: true, message: 'Saved. Reload to apply everywhere.' });
			await this.promptReload();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.postSaveResult({ success: false, message });
		}
	}

	private postSettings(settings: TraverseSettings): void {
		this.postMessage('settings/data', { settings });
	}

	private postSaveResult(payload: SettingsSaveResultPayload): void {
		this.postMessage('settings/saveResult', payload);
	}

	private postMessage(type: string, payload?: unknown): void {
		if (!this.webviewView) {
			return;
		}
		this.webviewView.webview.postMessage({ type, payload });
	}

	private async promptReload(): Promise<void> {
		const choice = await vscode.window.showInformationMessage(
			'Traverse settings saved. Reload the window to restart the worker?',
			'Reload Now',
			'Later'
		);
		if (choice === 'Reload Now') {
			await vscode.commands.executeCommand('workbench.action.reloadWindow');
		}
	}

	private getHtml(webview: vscode.Webview): string {
		const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'settings', 'main.js'));
		const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'settings', 'styles.css'));
		const nonce = getNonce();
		return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; script-src 'nonce-${nonce}'; style-src ${webview.cspSource};" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<link rel="stylesheet" href="${styleUri}">
<title>Traverse Settings</title>
</head>
<body>
	<div class="settings">
		<header class="settings__header">
			<div>
				<h1>Traverse Settings</h1>
				<p>Configure API keys.</p>
			</div>
		</header>
		<form id="settingsForm" class="settings__form">
			<section>
				<h2>OpenAI</h2>
				<label>API Key
					<input type="password" name="openaiApiKey" autocomplete="off" placeholder="sk-..." />
				</label>
			</section>
			<section>
				<h2>ElevenLabs</h2>
				<label>API Key
					<input type="password" name="elevenLabsApiKey" autocomplete="off" placeholder="elevenlabs_..." />
				</label>
				<label>Agent ID
					<input type="text" name="elevenLabsAgentId" autocomplete="off" placeholder="agent_xxxxx" />
					<small style="display: block; margin-top: 4px; color: #888; font-size: 0.9em;">
						Get your Agent ID from the <a href="https://elevenlabs.io/app/agents" target="_blank" rel="noopener noreferrer">ElevenLabs dashboard</a>
					</small>
				</label>
			</section>
			<section>
				<h2>Advanced</h2>
				<label>Node Runtime Path (for Brain worker)
					<input type="text" name="nodeRuntimePath" placeholder="/opt/homebrew/bin/node" />
				</label>
			</section>
			<div class="settings__actions">
				<button type="submit">Save</button>
			</div>
		</form>
		<p id="settingsStatus" class="settings__status" role="status" aria-live="polite"></p>
	</div>
	<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
	}
}

function getNonce(): string {
	return randomUUID().replace(/-/g, '');
}

export function registerSettingsView(context: vscode.ExtensionContext, settingsManager: TraverseSettingsManager) {
	const provider = new SettingsView(context, settingsManager);
	context.subscriptions.push(provider);
	context.subscriptions.push(vscode.window.registerWebviewViewProvider(viewType, provider));
}
