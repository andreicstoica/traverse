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
		"     .'        '.     ",
		'   /    (o   o)   \\   ',
		'  |      ____      |  ',
		'  |     /    \\     |  ',
		'   \\    \\____/    /   ',
		"     '.        .'     ",
		'        ------        ',
	].join('\n'),
	thinking: [
		'       .-""""-.       ',
		"    .'  .::::.  '.    ",
		'   /   :::::::   \\   ',
		'  |   .:::::::.   |  ',
		"  |   ':::::::'   |  ",
		"   \\   ':::::'   /   ",
		"    '.  ':::'  .'    ",
		'       `-....-`       ',
	].join('\n'),
	walking: [
		'      ___====___      ',
		"   .'`  //\\\\  `'.   ",
		'  /    //  \\\\    \\  ',
		' |    // () \\\\    | ',
		' |   //  ()  \\\\   | ',
		'  \\  \\\\  __  //  /  ',
		"   '. \\\\____// .'   ",
		'      ---------       ',
	].join('\n'),
	speaking: [
		'      ___====___      ',
		"   .'   /\\  /\\   '.   ",
		'  /    /  \\/  \\    \\  ',
		' |    |  ()   |    | ',
		' |    |   ()  |    | ',
		'  \\    \\  /\\ /    /  ',
		"   '.   \\/  \\/   .'   ",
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
	askInput: document.getElementById('questionInput'),
	askButton: document.getElementById('askButton'),
	nextButton: document.getElementById('nextButton'),
	restartButton: document.getElementById('restartButton'),
	indexButton: document.getElementById('indexButton'),
};

Object.entries(elements).forEach(([key, value]) => {
	if (!value) {
		throw new Error(`Traverse sidebar missing #${key}`);
	}
});

let currentState = UIState.HOME_IDLE;
let orbState = 'idle';
let totalSteps = 0;
let indexTestRunning = false;

const narrationQueue = [];
let narrationPlaying = false;
const narrationAudio = new Audio();

narrationAudio.addEventListener('ended', () => {
	narrationPlaying = false;
	playNextNarration();
});

narrationAudio.addEventListener('error', event => {
	narrationPlaying = false;
	appendLog(`[Voice] Playback error: ${event?.message ?? 'unknown error'}`);
	playNextNarration();
});

elements.askButton.addEventListener('click', () => {
	void submitQuestion();
});

elements.askInput.addEventListener('keydown', event => {
	if (event.key === 'Enter' && !event.shiftKey && !event.metaKey) {
		event.preventDefault();
		void submitQuestion();
	}
});

elements.nextButton.addEventListener('click', () => {
	if (currentState !== UIState.WALKING && currentState !== UIState.SPEAKING) {
		return;
	}
	vscode.postMessage({ type: 'nextStep' });
});

elements.restartButton.addEventListener('click', () => {
	vscode.postMessage({ type: 'restart' });
	setState(UIState.HOME_IDLE, 'Restarted. Ready when you are.');
});

elements.indexButton.addEventListener('click', () => {
	if (indexTestRunning) {
		return;
	}
	indexTestRunning = true;
	elements.indexButton.disabled = true;
	appendLog('[Diagnostics] Running index test…');
	vscode.postMessage({ type: 'index/test' });
});

window.addEventListener('message', event => {
	const { type, payload } = event.data ?? {};
	switch (type) {
		case 'sidebar/init':
			handleInit(payload);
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
			handleTraceMeta(payload);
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
			// Voice status events may still arrive from the host; surface them as log lines.
			if (payload?.message) {
				appendLog(`[Voice] ${payload.message}`);
			}
			break;
		case 'sidebar/playAudio':
			handleNarration(payload);
			break;
		case 'sidebar/indexStatus':
			handleIndexStatus(payload);
			break;
		case 'sidebar/error':
			setOrb('idle');
			setState(UIState.HOME_IDLE, payload?.message ?? 'Something went wrong.');
			break;
		default:
			break;
	}
});

function handleInit(payload) {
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
}

async function submitQuestion() {
	const question = elements.askInput.value.trim();
	if (!question) {
		elements.askInput.focus();
		return;
	}
	if (indexTestRunning) {
		appendLog('[Prompt] Please wait until indexing finishes.');
		return;
	}
	if (currentState !== UIState.HOME_IDLE) {
		appendLog('[Prompt] Restarting conversation for a new question.');
		vscode.postMessage({ type: 'restart' });
		setState(UIState.HOME_IDLE, 'Restarting conversation…');
	}
	handleConversationQuestion(question);
	elements.askInput.value = '';
}

function handleTraceMeta(payload) {
	totalSteps = payload.totalSteps ?? 0;
	elements.traceMeta.textContent = `${payload.question ?? 'Trace'} — ${totalSteps} steps`;
}

function handleStep(step, isLast) {
	const stepNumber = step.stepIndex + 1;
	elements.traceMeta.textContent = `Step ${stepNumber} of ${totalSteps || stepNumber}`;
	elements.status.textContent = step.summaryText;
	if (isLast) {
		setState(UIState.FINISHED, 'Walkthrough finished.');
	} else if (currentState !== UIState.SPEAKING) {
		setState(UIState.WALKING, 'Ready for the next step.');
	}
}

function handleConversationQuestion(question) {
	if (!question) {
		return;
	}
	setOrb('thinking');
	setState(UIState.BUILDING_TRACE, `Building trace for “${question}”…`);
	appendLog(`[Prompt] Exploring: ${question}`);
	vscode.postMessage({ type: 'generateTraverse', payload: { question } });
}

function handleNarration(payload) {
	if (!payload?.audioBase64) {
		return;
	}
	narrationQueue.push({
		base64: payload.audioBase64,
		stepIndex: payload.stepIndex ?? 0,
	});
	appendLog(`[Voice] Queued narration for step ${(payload.stepIndex ?? 0) + 1}.`);
	if (!narrationPlaying) {
		playNextNarration();
	}
}

function playNextNarration() {
	if (!narrationQueue.length) {
		narrationPlaying = false;
		if (currentState === UIState.SPEAKING) {
			setState(UIState.WALKING, 'Narration finished.');
			setOrb('walking');
		}
		return;
	}
	const next = narrationQueue.shift();
	narrationPlaying = true;
	setOrb('speaking');
	setState(UIState.SPEAKING, `Narrating step ${next.stepIndex + 1}…`);
	narrationAudio.src = `data:audio/mpeg;base64,${next.base64}`;
	narrationAudio
		.play()
		.catch(error => {
			appendLog(`[Voice] Playback failed: ${error?.message ?? error}`);
			narrationPlaying = false;
			playNextNarration();
		});
}

function handleIndexStatus(payload) {
	if (!payload) {
		return;
	}
	if (payload.state === 'running') {
		indexTestRunning = true;
		elements.indexButton.disabled = true;
		setOrb('thinking');
		setState(UIState.BUILDING_TRACE, payload.message ?? 'Refreshing index…');
		if (payload.message) {
			elements.status.textContent = payload.message;
		}
	} else {
		indexTestRunning = false;
		elements.indexButton.disabled = false;
		if (currentState === UIState.BUILDING_TRACE) {
			setState(UIState.HOME_IDLE, 'Diagnostics finished.');
			setOrb('idle');
		}
		if (payload.message) {
			elements.status.textContent = payload.message;
		}
	}
}

function appendLog(entry, timestamp) {
	if (!entry) {
		return;
	}
	const container = elements.logEntries;
	if (container.classList.contains('is-empty')) {
		container.classList.remove('is-empty');
		container.innerHTML = '';
	}
	const line = document.createElement('div');
	line.className = 'traverse__logEntry';
	const timeEl = document.createElement('span');
	timeEl.className = 'traverse__logTime';
	timeEl.textContent = timestamp ?? new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	const textEl = document.createElement('p');
	textEl.textContent = entry;
	line.append(timeEl, textEl);
	container.appendChild(line);
	container.scrollTop = container.scrollHeight;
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
	const canAdvance = currentState === UIState.WALKING || currentState === UIState.SPEAKING;
	const showRestart = currentState === UIState.WALKING || currentState === UIState.FINISHED;
	const isBusy = currentState === UIState.BUILDING_TRACE || indexTestRunning;
	elements.nextButton.hidden = !canAdvance;
	elements.restartButton.hidden = !showRestart;
	elements.askButton.disabled = isBusy;
	elements.askInput.disabled = isBusy;
	elements.indexButton.disabled = indexTestRunning;
}

vscode.postMessage({ type: 'sidebar/ready' });
