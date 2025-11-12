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
let voiceConversation = null;
let preflightMicStream = null;
let suppressHostVoiceStop = false;
let restoreGetUserMedia = null;

const ensureElement = (el, id) => {
	if (!el) {
		throw new Error(`Traverse sidebar missing #${id}`);
	}
	return el;
};

Object.entries(elements).forEach(([key, value]) => ensureElement(value, key));

const ElevenLabsClient = window?.client ?? null;

elements.micButton.addEventListener('click', () => {
	void handleMicButtonClick();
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

async function handleMicButtonClick() {
	logMicDebug('Mic button clicked.', { sessionActive, state: currentState, orbState });
	await logMicPermissionState('button-press');
	await logAvailableAudioDevices('button-press');
	if (sessionActive) {
		await endSession();
		return;
	}

	if (currentState !== UIState.HOME_IDLE) {
		appendLog('[Mic] Restarting conversation for a new question.');
		vscode.postMessage({ type: 'restart' });
		setState(UIState.HOME_IDLE, 'Restarting conversation…');
	}

	try {
		await ensureMicrophoneStream();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		logMicDebug('Preflight microphone request failed during button click.', buildErrorDetails(error));
		notifyVoiceError(message);
		return;
	}

	startSession();
}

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
	case 'sidebar/voiceSession':
		void connectElevenLabsVoice(payload?.session);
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
	setState(UIState.SPEAKING, 'Connecting to voice agent…');
	appendLog('[Mic] Connecting to voice agent…');
	vscode.postMessage({ type: 'voice/start' });
	updateControls();
}

async function endSession() {
	sessionActive = false;
	elements.micButton.textContent = 'Mic';
	vscode.postMessage({ type: 'voice/stop' });
	await teardownVoiceConversation();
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

function logMicDebug(message, meta) {
	const serialized = meta ? ` ${safeSerialize(meta)}` : '';
	appendLog(`[Mic][Debug] ${message}${serialized}`);
	if (typeof console !== 'undefined') {
		const logger = console.debug ?? console.log;
		if (logger) {
			logger('[Traverse][Mic]', message, meta ?? '');
		}
	}
}

function safeSerialize(value) {
	if (value === undefined || value === null || value === '') {
		return '';
	}
	if (typeof value === 'string') {
		return value;
	}
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

async function logMicPermissionState(context) {
	if (!navigator?.permissions?.query) {
		logMicDebug(`Permissions API unavailable while checking microphone state (${context}).`);
		return;
	}
	try {
		const status = await navigator.permissions.query({ name: 'microphone' });
		logMicDebug(`Permission state snapshot (${context}).`, { state: status.state });
	} catch (error) {
		logMicDebug(`Failed to read permission state (${context}).`, buildErrorDetails(error));
	}
}

async function logAvailableAudioDevices(context) {
	if (!navigator?.mediaDevices?.enumerateDevices) {
		logMicDebug(`enumerateDevices unavailable (${context}).`);
		return;
	}
	try {
		const devices = await navigator.mediaDevices.enumerateDevices();
		const audioInputs = devices.filter(device => device.kind === 'audioinput');
		logMicDebug(`Detected ${audioInputs.length} audio input device(s) (${context}).`, audioInputs.map(device => ({
			label: device.label || '(no label)',
			deviceIdPresent: Boolean(device.deviceId),
			groupIdPresent: Boolean(device.groupId),
		})));
	} catch (error) {
		logMicDebug(`Failed to enumerate audio devices (${context}).`, buildErrorDetails(error));
	}
}

function describeStream(stream) {
	if (!stream) {
		return { hasStream: false };
	}
	const tracks = typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks() : [];
	return {
		hasStream: true,
		active: stream.active,
		tracks: tracks.map(track => ({
			label: track.label || '(no label)',
			enabled: track.enabled,
			muted: track.muted,
			readyState: track.readyState,
		})),
	};
}

function buildErrorDetails(error) {
	if (!error || typeof error !== 'object') {
		return { message: error };
	}
	return {
		name: error.name,
		message: error.message,
		code: error.code,
		constraint: error.constraint,
		stack: error.stack ? error.stack.split('\n')[0] : undefined,
	};
}

function handleVoiceStatus(payload) {
	switch (payload?.state) {
		case 'error':
			sessionActive = false;
			elements.micButton.textContent = 'Mic';
			void teardownVoiceConversation();
			setOrb('idle');
			setState(UIState.HOME_IDLE, payload?.message ?? 'Voice session error.');
			updateControls();
			break;
		case 'stopped':
			sessionActive = false;
			elements.micButton.textContent = 'Mic';
			void teardownVoiceConversation();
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

function handleConversationQuestion(question, options = {}) {
	if (!question) {
		return;
	}
	const preserveVoice = options.preserveVoice === true;
	if (sessionActive && !preserveVoice) {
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

async function ensureMicrophoneStream() {
	if (preflightMicStream && preflightMicStream.active) {
		logMicDebug('Reusing existing preflight stream.', describeStream(preflightMicStream));
		return preflightMicStream;
	}
	if (!navigator?.mediaDevices?.getUserMedia) {
		logMicDebug('navigator.mediaDevices.getUserMedia is unavailable.', {
			hasNavigator: Boolean(navigator),
			hasMediaDevices: Boolean(navigator?.mediaDevices),
		});
		throw new Error('Microphone access is not supported in this environment.');
	}
	const constraints = {
		audio: {
			echoCancellation: { ideal: true },
			noiseSuppression: { ideal: true },
		},
	};
	await logMicPermissionState('before-getUserMedia');
	await logAvailableAudioDevices('before-getUserMedia');
	logMicDebug('Requesting microphone stream with constraints.', constraints);
	try {
		preflightMicStream = await navigator.mediaDevices.getUserMedia(constraints);
		logMicDebug('Microphone stream acquired.', describeStream(preflightMicStream));
		await logMicPermissionState('after-getUserMedia');
		await logAvailableAudioDevices('after-getUserMedia');
		return preflightMicStream;
	} catch (error) {
		logMicDebug('getUserMedia rejected microphone request.', buildErrorDetails(error));
		throw error;
	}
}

async function connectElevenLabsVoice(session) {
	if (!session || !session.signedUrl) {
		notifyVoiceError('Missing ElevenLabs session credentials.');
		return;
	}

	if (!ElevenLabsClient || !ElevenLabsClient.Conversation) {
		notifyVoiceError('ElevenLabs client failed to load.');
		return;
	}

	try {
		await teardownVoiceConversation();
		const stream = await ensureMicrophoneStream().catch(() => null);
		if (!stream) {
			logMicDebug('Failed to obtain preflight stream before starting ElevenLabs session.');
		} else {
			logMicDebug('Passing preflight stream into ElevenLabs session.', describeStream(stream));
		}
		const releaseOverride = hijackGetUserMedia(stream);

		const tools = createClientTools();
		voiceConversation = await ElevenLabsClient.Conversation.startSession({
			signedUrl: session.signedUrl,
			clientTools: tools,
			onConnect: () => {
				sessionActive = true;
				setOrb('speaking');
				setState(UIState.SPEAKING, 'Listening…');
				elements.micButton.textContent = 'Hang Up';
				appendLog('[Voice] Connected to ElevenLabs agent.');
			},
			onDisconnect: details => {
				appendLog(`[Voice] Disconnected (${details?.reason ?? 'unknown'}).`);
				handleVoiceSessionEnded();
			},
			onError: error => {
				const message = error instanceof Error ? error.message : String(error);
				notifyVoiceError(message);
			},
			onModeChange: mode => {
				const speaking = mode.mode === 'speaking';
				setOrb(speaking ? 'speaking' : 'idle');
				elements.status.textContent = speaking ? 'Answering…' : 'Listening…';
			},
			onMessage: event => {
				handleAgentMessage(event);
			},
			onUnhandledClientToolCall: tool => {
				appendLog(`[Voice] Unhandled tool "${tool.tool_name}".`);
			},
		});
		preflightMicStream = null;
		restoreGetUserMedia = releaseOverride;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		logMicDebug('Failed to connect to ElevenLabs voice session.', buildErrorDetails(error));
		notifyVoiceError(message);
	} finally {
		if (!voiceConversation && typeof restoreGetUserMedia === 'function') {
			restoreGetUserMedia();
			restoreGetUserMedia = null;
		}
	}
}

async function teardownVoiceConversation() {
	if (voiceConversation) {
		suppressHostVoiceStop = true;
		try {
			await voiceConversation.endSession();
		} catch {
			// ignore
			suppressHostVoiceStop = false;
		}
		voiceConversation = null;
	}
	if (restoreGetUserMedia) {
		restoreGetUserMedia();
		restoreGetUserMedia = null;
	}
}

function handleVoiceSessionEnded() {
	const notifyHost = !suppressHostVoiceStop;
	suppressHostVoiceStop = false;
	sessionActive = false;
	elements.micButton.textContent = 'Mic';
	setOrb('idle');
	setState(UIState.HOME_IDLE, 'Voice session ended.');
	updateControls();
	if (notifyHost) {
		vscode.postMessage({ type: 'voice/stop' });
	}
}

function createClientTools() {
	return {
		generateTraverse: async params => {
			const question = params?.question ?? params?.text ?? 'Walk me through authentication';
			handleConversationQuestion(question, { preserveVoice: true });
			return { status: 'ok' };
		},
		nextStep: async () => {
			vscode.postMessage({ type: 'nextStep' });
			return { status: 'ok' };
		},
		logStep: async params => {
			if (params?.message) {
				appendLog(`[Agent] ${params.message}`);
			}
			return { status: 'logged' };
		},
	};
}

function handleAgentMessage(event) {
	if (!event?.message) {
		return;
	}
	const prefix = event.source === 'user' ? '[You]' : '[Agent]';
	appendLog(`${prefix} ${event.message}`);
}

function notifyVoiceError(message) {
	const readable = message || 'Voice session error.';
	vscode.postMessage({ type: 'voice/error', payload: { message: readable } });
	void teardownVoiceConversation();
	sessionActive = false;
	elements.micButton.textContent = 'Mic';
	setOrb('idle');
	setState(UIState.HOME_IDLE, readable);
	updateControls();
}

function hijackGetUserMedia(stream) {
	if (!stream || !navigator?.mediaDevices?.getUserMedia) {
		logMicDebug('Skipped getUserMedia override.', {
			hasStream: Boolean(stream),
			hasAPI: Boolean(navigator?.mediaDevices?.getUserMedia),
		});
		return null;
	}
	const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
	let consumed = false;
	logMicDebug('Hijacking getUserMedia to reuse preflight stream.');
	navigator.mediaDevices.getUserMedia = async constraints => {
		consumed = true;
		logMicDebug('Short-circuiting getUserMedia request.', { constraints, reusedStream: true });
		return stream;
	};
	return () => {
		logMicDebug('Restoring original getUserMedia implementation.', {
			consumed,
			streamActive: stream?.active,
		});
		if (navigator.mediaDevices.getUserMedia !== original) {
			navigator.mediaDevices.getUserMedia = original;
		}
		if (!consumed && stream) {
			stream.getTracks().forEach(track => track.stop());
		}
	};
}

updateControls();

vscode.postMessage({ type: 'sidebar/ready' });

window.addEventListener('unload', () => {
	void teardownVoiceConversation();
});
