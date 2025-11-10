import * as vscode from 'vscode';

const viewType = 'traverse.sidebar';

export class SidebarView implements vscode.WebviewViewProvider {
    constructor(private readonly context: vscode.ExtensionContext) { }

    resolveWebviewView(webviewView: vscode.WebviewView) {
        const { webview } = webviewView;

        webview.options = {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
        };

        webview.html = this.getHtml(webview);

        webview.onDidReceiveMessage(async message => {
            switch (message.type) {
                case 'sidebar/ready':
                    webview.postMessage({ type: 'sidebar/init', payload: { workspaceFolders: vscode.workspace.workspaceFolders?.map(f => f.name) ?? [] } });
                    break;
                case 'sidebar/refresh':
                    // TODO: hook up to your ConversationManager or other services.
                    vscode.window.showInformationMessage('Traverse sidebar asked for refresh.');
                    break;
                default:
                    console.warn(`[SidebarView] Unknown message`, message);
            }
        });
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
	<header class="sidebar__header">
		<h1>Traverse</h1>
		<button id="refresh">Refresh</button>
	</header>
	<section id="content" class="sidebar__content">
		<p>Loading…</p>
	</section>
	<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
    }
}

function getNonce(): string {
    return crypto.randomUUID().replace(/-/g, '');
}

export function registerSidebarView(context: vscode.ExtensionContext) {
    const provider = new SidebarView(context);
    context.subscriptions.push(vscode.window.registerWebviewViewProvider(viewType, provider));
}