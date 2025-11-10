const vscode = acquireVsCodeApi();

document.getElementById('refresh').addEventListener('click', () => {
	vscode.postMessage({ type: 'sidebar/refresh' });
});

window.addEventListener('message', event => {
	if (event.data?.type === 'sidebar/init') {
		document.getElementById('content').textContent = JSON.stringify(event.data.payload, null, 2);
	}
});

vscode.postMessage({ type: 'sidebar/ready' });