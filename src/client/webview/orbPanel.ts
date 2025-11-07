import * as vscode from 'vscode';

/**
 * Minimal webview wrapper for the Traverse orb UI.
 * Provides a single place to manage HTML, messaging, and lifecycle events.
 */
export class OrbPanel {
    private panel: vscode.WebviewPanel | null = null;

    constructor(private readonly extensionUri: vscode.Uri) {}

    show(): void {
        if (this.panel) {
            this.panel.reveal(vscode.ViewColumn.Beside);
            return;
        }

        this.panel = vscode.window.createWebviewPanel(
            'traverseOrb',
            'Traverse',
            vscode.ViewColumn.Beside,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
            }
        );

        this.panel.webview.html = this.renderHtml();
        this.panel.onDidDispose(() => {
            this.panel = null;
        });
    }

    private renderHtml(): string {
        return `
			<!DOCTYPE html>
			<html lang="en">
				<head>
					<meta charset="UTF-8" />
					<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src vscode-resource: https:; script-src 'unsafe-inline'; style-src 'unsafe-inline';" />
					<meta name="viewport" content="width=device-width, initial-scale=1.0" />
					<title>Traverse</title>
					<style>
						body {
							font-family: var(--vscode-font-family);
							background: transparent;
							color: var(--vscode-foreground);
							display: flex;
							align-items: center;
							justify-content: center;
							height: 100vh;
							margin: 0;
						}
						.orb {
							width: 96px;
							height: 96px;
							border-radius: 50%;
							background: radial-gradient(circle at 30% 30%, #7f5af0, #2cb67d);
							box-shadow: 0 0 24px rgba(127, 90, 240, 0.4);
						}
					</style>
				</head>
				<body>
					<div class="orb" aria-label="Traverse orb status indicator"></div>
				</body>
			</html>
		`;
    }
}
