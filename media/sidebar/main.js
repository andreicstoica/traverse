const vscode = acquireVsCodeApi();

const UIState = {
	HOME_IDLE: 'HOME_IDLE',
	BUILDING_TRACE: 'BUILDING_TRACE',
	WALKING: 'WALKING',
	SPEAKING: 'SPEAKING',
	FINISHED: 'FINISHED',
};

const ORB_ART = {
	idle: [
		'        ______        ',
		'     .\'        \'.     ',
		'   /    (o   o)   \\   ',
		'  |      ____      |  ',
		'  |     /    \\     |  ',
		'   \\    \\____/    /   ',
		'     \'.        .\'     ',
		'        ------        ',
	].join('\n'),
	thinking: [
		'       .-""""-.       ',
		'    .\'  .::::.  \'.    ',
		'   /   :::::::   \\   ',
		'  |   .:::::::.   |  ',
		'  |   \':::::::\'   |  ',
		'   \\   \':::::\'   /   ',
		'    \'.  \':::\'  .\'    ',
		'       `-....-`       ',
	].join('\n'),
	walking: [
		'      ___====___      ',
		'   .\'`  //\\\\  `\'.   ',
		'  /    //  \\\\    \\  ',
		' |    // () \\\\    | ',
		' |   //  ()  \\\\   | ',
		'  \\  \\\\  __  //  /  ',
		'   \'. \\\\____// .\'   ',
		'      ---------       ',
	].join('\n'),
	speaking: [
		'      ___====___      ',
		'   .\'   /\\  /\\   \'.   ',
		'  /    /  \\/  \\    \\  ',
		' |    |  ()   |    | ',
		' |    |   ()  |    | ',
		'  \\    \\  /\\ /    /  ',
		'   \'.   \\/  \\/   .\'   ',
		'      ---------       ',
	].join('\n'),
};

const elements = {
	root: document.querySelector('.traverse'),
	workspace: document.getElementById('workspaceLabel'),
	orb: document.getElementById('orb'),
	status: document.getElementById('status'),
	traceMeta: document.getElementById('traceMeta'),
	logEntries: document.getElementById('logEntries'),
	micButton: document.getElementById('micButton'),
	nextButton: document.getElementById('nextButton'),
	restartButton: document.getElementById('restartButton'),
	clearLogButton: document.getElementById('clearLogButton'),
};

let currentState = UIState.HOME_IDLE;
let orbState = 'idle';
let totalSteps = 0;
let lastPrompt = '';

const ensureElement = (el, id) => {
	if (!el) {
		throw new Error(`Traverse sidebar missing #${id}`);
	}
	return el;
};

Object.entries(elements).forEach(([key, value]) => ensureElement(value, key));

elements.micButton.addEventListener('click', () => {
	const fallbackPrompt = lastPrompt || 'Walk me through authentication';
	const question = window.prompt('What should Traverse explore?', fallbackPrompt);
	if (!question) {
		return;
	}
	lastPrompt = question;
	setState(UIState.BUILDING_TRACE, 'Sending question…');
	vscode.postMessage({ type: 'generateTraverse', payload: { question } });
});

elements.nextButton.addEventListener('click', () => {
	if (currentState !== UIState.WALKING) {
		return;
	}
	vscode.postMessage({ type: 'nextStep' });
});

elements.restartButton.addEventListener('click', () => {
	vscode.postMessage({ type: 'restart' });
});

elements.clearLogButton.addEventListener('click', () => {
	clearLog();
});

window.addEventListener('message', event => {
	const { type, payload } = event.data ?? {};
	switch (type) {
		case 'sidebar/init':
			if (payload.workspaceFolders?.length) {
				elements.workspace.textContent = payload.workspaceFolders.join(', ');
			} else {
				elements.workspace.textContent = 'No workspace';
			}
			if (payload.state) {
				currentState = payload.state;
				updateControls();
			}
			if (payload.orb) {
				setOrb(payload.orb);
			}
			break;
		case 'sidebar/state':
			if (payload.state) {
				setState(payload.state, payload.status);
			}
			if (payload.orb) {
				setOrb(payload.orb);
			}
			if (payload.status) {
				elements.status.textContent = payload.status;
			}
			break;
		case 'sidebar/log':
			appendLog(payload.entry, payload.timestamp);
			break;
		case 'sidebar/trace':
			totalSteps = payload.totalSteps ?? 0;
			elements.traceMeta.textContent = `${payload.question ?? 'Trace'} — ${totalSteps} steps`;
			break;
		case 'sidebar/step':
			if (payload?.step) {
				handleStep(payload.step, payload.isLast);
			}
			break;
		case 'sidebar/clearLog':
			clearLog();
			break;
		case 'sidebar/error':
			elements.status.textContent = payload?.message ?? 'Something went wrong.';
			setOrb('idle');
			setState(UIState.HOME_IDLE);
			break;
		default:
			break;
	}
});

function handleStep(step, isLast) {
	const stepNumber = step.stepIndex + 1;
	elements.traceMeta.textContent = `Step ${stepNumber} of ${totalSteps || stepNumber}`;
	elements.status.textContent = step.summaryText;
	if (isLast) {
		setState(UIState.FINISHED, 'Walkthrough finished.');
	}
}

function appendLog(entry, timestamp) {
	if (!entry) {
		return;
	}
	const container = elements.logEntries;
	container.classList.remove('is-empty');
	const line = document.createElement('div');
	line.className = 'traverse__logEntry';
	const timeEl = document.createElement('span');
	timeEl.className = 'traverse__logTime';
	timeEl.textContent = timestamp ?? '';
	const textEl = document.createElement('p');
	textEl.textContent = entry;
	line.append(timeEl, textEl);
	container.appendChild(line);
	container.scrollTop = container.scrollHeight;
}

function clearLog() {
	const container = elements.logEntries;
	container.innerHTML = '<p class="traverse__logEmpty">Log cleared.</p>';
	container.classList.add('is-empty');
}

function setState(state, statusText) {
	currentState = state;
	elements.root.dataset.state = state;
	updateControls();
	if (statusText) {
		elements.status.textContent = statusText;
	}
}

function setOrb(mode) {
	orbState = mode;
	elements.orb.dataset.orbState = mode;
	elements.orb.textContent = ORB_ART[mode] ?? ORB_ART.idle;
}

function updateControls() {
	const isWalking = currentState === UIState.WALKING;
	const showRestart = currentState === UIState.WALKING || currentState === UIState.FINISHED;
	elements.micButton.disabled = currentState === UIState.BUILDING_TRACE;
	elements.nextButton.hidden = !isWalking;
	elements.restartButton.hidden = !showRestart;
}

updateControls();

vscode.postMessage({ type: 'sidebar/ready' });
