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
};

let currentState = UIState.HOME_IDLE;
let orbState = 'idle';
let totalSteps = 0;
let sessionActive = false;

const ensureElement = (el, id) => {
	if (!el) {
		throw new Error(`Traverse sidebar missing #${id}`);
	}
	return el;
};

Object.entries(elements).forEach(([key, value]) => ensureElement(value, key));

elements.micButton.addEventListener('click', () => {
	if (sessionActive) {
		endSession();
		return;
	}
	if (currentState !== UIState.HOME_IDLE) {
		appendLog('[Mic] Restarting conversation for a new question.');
		vscode.postMessage({ type: 'restart' });
		setState(UIState.HOME_IDLE, 'Restarting conversation…');
	}
	startSession();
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
		case 'sidebar/question':
			handleConversationQuestion(payload?.question);
			break;
		case 'sidebar/voiceStatus':
			handleVoiceStatus(payload);
			break;
		case 'sidebar/error':
			sessionActive = false;
			elements.micButton.textContent = 'Mic';
			elements.status.textContent = payload?.message ?? 'Something went wrong.';
			setOrb('idle');
			setState(UIState.HOME_IDLE);
			updateControls();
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

function startSession() {
	sessionActive = true;
	elements.micButton.textContent = 'Hang Up';
	setOrb('speaking');
	setState(UIState.SPEAKING, 'Listening…');
	appendLog('[Mic] Listening…');
	vscode.postMessage({ type: 'voice/start' });
	updateControls();
}

function endSession() {
	sessionActive = false;
	elements.micButton.textContent = 'Mic';
	vscode.postMessage({ type: 'voice/stop' });
	const wasActive = currentState !== UIState.HOME_IDLE;
	setOrb('idle');
	setState(UIState.HOME_IDLE, 'Session ended.');
	appendLog('[Mic] Session ended.');
	if (wasActive) {
		vscode.postMessage({ type: 'restart' });
	}
	updateControls();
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

function handleVoiceStatus(payload) {
	switch (payload?.state) {
		case 'error':
			sessionActive = false;
			elements.micButton.textContent = 'Mic';
			setOrb('idle');
			setState(UIState.HOME_IDLE, payload?.message ?? 'Voice session error.');
			updateControls();
			break;
		case 'stopped':
			sessionActive = false;
			elements.micButton.textContent = 'Mic';
			updateControls();
			break;
		case 'started':
			sessionActive = true;
			updateControls();
			break;
		default:
			break;
	}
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
	const isBuilding = currentState === UIState.BUILDING_TRACE;
	elements.micButton.disabled = isBuilding && !sessionActive;
	elements.nextButton.hidden = !isWalking;
	elements.restartButton.hidden = !showRestart;
	if (currentState !== UIState.BUILDING_TRACE && !sessionActive) {
		elements.micButton.textContent = 'Mic';
	}
}

function handleConversationQuestion(question) {
	if (!question) {
		return;
	}
	if (sessionActive) {
		sessionActive = false;
		elements.micButton.textContent = 'Mic';
		vscode.postMessage({ type: 'voice/stop' });
	}
	setOrb('thinking');
	setState(UIState.BUILDING_TRACE, `Building trace for “${question}”…`);
	appendLog(`[Tutor] Exploring: ${question}`);
	vscode.postMessage({ type: 'generateTraverse', payload: { question } });
	updateControls();
}

updateControls();

vscode.postMessage({ type: 'sidebar/ready' });
