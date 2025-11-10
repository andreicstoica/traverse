const vscode = acquireVsCodeApi();

const form = document.getElementById('settingsForm');
const statusEl = document.getElementById('settingsStatus');

if (!form || !statusEl) {
	throw new Error('Traverse settings UI failed to load');
}

function setStatus(message, tone = 'info') {
	statusEl.textContent = message || '';
	statusEl.dataset.tone = tone;
}

function fillForm(settings) {
	if (!settings) {
		return;
	}
	for (const [key, value] of Object.entries(settings)) {
		const input = form.elements.namedItem(key);
		if (!(input instanceof HTMLInputElement)) {
			continue;
		}
		input.value = value ?? '';
	}
}

form.addEventListener('submit', event => {
	event.preventDefault();
	const payload = {};
	const data = new FormData(form);
	for (const [key, value] of data.entries()) {
		payload[key] = String(value);
	}
	setStatus('Saving…');
	vscode.postMessage({ type: 'settings/save', payload });
});

window.addEventListener('message', event => {
	const { type, payload } = event.data ?? {};
	switch (type) {
		case 'settings/data':
			fillForm(payload?.settings);
			break;
		case 'settings/saveResult':
			if (payload?.success) {
				setStatus(payload.message ?? 'Settings saved.', 'success');
			} else {
				setStatus(payload?.message ?? 'Failed to save settings.', 'error');
			}
			break;
		default:
			break;
	}
});

vscode.postMessage({ type: 'settings/ready' });
