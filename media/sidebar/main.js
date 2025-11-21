const vscode = acquireVsCodeApi();

// Monkey-patch Audio to ensure elements are attached to DOM (required for some VS Code webview contexts)
// This ensures both our direct usage and the ElevenLabs SDK's usage work correctly
// Tracks instances to prevent DOM leaks by cleaning up temporary Audio elements
const OriginalAudio = window.Audio;
const permanentAudioInstances = new WeakSet();

window.Audio = class extends OriginalAudio {
	constructor(...args) {
		super(...args);
		// Only append if not already in DOM (prevents duplicates for reused instances)
		if (!document.body.contains(this)) {
			document.body.appendChild(this);
		}
		// Set up cleanup for temporary instances (ended or error events)
		// Permanent instances (like narrationAudio) can opt out via markPermanent()
		const cleanup = () => {
			if (!permanentAudioInstances.has(this) && document.body.contains(this)) {
				this.remove();
			}
		};
		this.addEventListener('ended', cleanup, { once: true });
		this.addEventListener('error', cleanup, { once: true });
	}

	// Method to mark an Audio instance as permanent (should not be auto-removed)
	static markPermanent(instance) {
		if (instance instanceof Audio) {
			permanentAudioInstances.add(instance);
		}
	}
};

const UIState = {
	HOME_IDLE: 'HOME_IDLE',
	BUILDING_TRACE: 'BUILDING_TRACE',
	WALKING: 'WALKING',
	SPEAKING: 'SPEAKING',
	FINISHED: 'FINISHED',
};

const ORB_ART = {
	idle: [
		'                ',
		'      .---.     ',
		'     /     \\    ',
		'    |       |   ',
		'     \\     /    ',
		'      \'---\'     ',
		'                ',
		'                ',
	].join('\n'),
	thinking: [
		'                ',
		'      .---.     ',
		'     / . . \\    ',
		'    | . . . |   ',
		'     \\ . . /    ',
		'      \'---\'     ',
		'                ',
		'                ',
	].join('\n'),
	walking: [
		'                ',
		'      .---.     ',
		'   < /     \\    ',
		'  < |       |   ',
		'   < \\     /    ',
		'      \'---\'     ',
		'                ',
		'                ',
	].join('\n'),
	speaking: [
		'      ( )       ',
		'    ( .---. )   ',
		'   ( /     \\ )  ',
		'  ( |       | ) ',
		'   ( \\     / )  ',
		'    ( \'---\' )   ',
		'      ( )       ',
		'                ',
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
};

Object.entries(elements).forEach(([key, value]) => {
	if (!value) {
		throw new Error(`Traverse sidebar missing #${key}`);
	}
});

let currentState = UIState.HOME_IDLE;
let orbState = 'idle';
let totalSteps = 0;
const narrationQueue = [];
let narrationPlaying = false;
// Use our monkey-patched Audio which auto-attaches to DOM
const narrationAudio = new Audio();
// Mark as permanent since it's reused - don't auto-remove from DOM
window.Audio.markPermanent(narrationAudio);
const SILENT_AUDIO_SRC = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQQAAACAgICA';
let audioUnlocked = false;
// Try to restore audio unlock state from localStorage (persists across sessions)
try {
	audioUnlocked = localStorage.getItem('traverse.audioUnlocked') === 'true';
} catch (e) {
	// localStorage might not be available in some contexts
}
let pendingAudioUnlock = false;
let notifiedUnlockNeeded = false;
let voiceConversation = null;
let isUnlockingAudio = false;
let agentSessionReady = false;
const pendingNarrationQueue = [];

narrationAudio.addEventListener('ended', () => {
	narrationPlaying = false;
	playNextNarration();
});

narrationAudio.addEventListener('error', event => {
	// Ignore errors during unlock attempts
	if (isUnlockingAudio) {
		return;
	}
	narrationPlaying = false;
	appendLog(`[Voice] Playback error: ${event?.message ?? 'unknown error'}`);
	// Only try to play next if we have items in queue
	if (narrationQueue.length > 0) {
		playNextNarration();
	}
});

elements.askButton.addEventListener('click', () => {
	handleUserInteraction();
	void submitQuestion();
});

elements.askInput.addEventListener('keydown', event => {
	if (event.key === 'Enter' && !event.shiftKey && !event.metaKey) {
		event.preventDefault();
		handleUserInteraction();
		void submitQuestion();
	}
});

elements.nextButton.addEventListener('click', () => {
	handleUserInteraction();
	if (currentState !== UIState.WALKING && currentState !== UIState.SPEAKING) {
		return;
	}
	vscode.postMessage({ type: 'nextStep' });
});

elements.restartButton.addEventListener('click', () => {
	handleUserInteraction();
	vscode.postMessage({ type: 'restart' });
	setState(UIState.HOME_IDLE, 'Restarted. Ready when you are.');
});

['pointerdown', 'keydown'].forEach(eventName => {
	window.addEventListener(eventName, handleUserInteraction, { passive: true });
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
		case 'sidebar/indexStatus':
			handleIndexStatus(payload);
			break;
		case 'sidebar/playAudio':
			handleNarration(payload);
			break;
		case 'sidebar/narrateToAgent':
			handleAgentNarration(payload);
			break;
		case 'sidebar/voiceSession':
			handleVoiceSession(payload?.session);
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
	setState(UIState.BUILDING_TRACE, `Building trace for "${question}"…`);
	appendLog(`[Prompt] Exploring: ${question}`);

	// If voice conversation is active, send text through it
	if (voiceConversation && typeof voiceConversation.sendUserMessage === 'function') {
		try {
			voiceConversation.sendUserMessage(question);
			appendLog(`[Voice] Sent question to agent: ${question}`);
		} catch (error) {
			appendLog(`[Voice] Failed to send text to agent: ${error?.message ?? error}`);
			// Fallback to regular flow
			vscode.postMessage({ type: 'generateTraverse', payload: { question } });
		}
	} else {
		// No agent session, use regular flow
		vscode.postMessage({ type: 'generateTraverse', payload: { question } });
	}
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

function handleAgentNarration(payload) {
	if (!payload?.text) {
		return;
	}

	// If agent session is ready and active, send text to it
	if (agentSessionReady && voiceConversation && typeof voiceConversation.sendUserMessage === 'function') {
		try {
			appendLog(`[Voice] Queued narration for step ${(payload.stepIndex ?? 0) + 1}.`);
			// Small delay to let editor navigation settle
			setTimeout(() => {
				if (voiceConversation && agentSessionReady) {
					voiceConversation.sendUserMessage(payload.text);
					appendLog(`[Voice] Sent step ${(payload.stepIndex ?? 0) + 1} narration to agent.`);
				}
			}, 500); // 500ms delay for editor to catch up
		} catch (error) {
			appendLog(`[Voice] Failed to send narration to agent: ${error?.message ?? error}`);
			// Fallback to REST TTS if agent fails
			vscode.postMessage({
				type: 'voice/narrateFallback',
				payload: { text: payload.text, stepIndex: payload.stepIndex }
			});
		}
	} else if (voiceConversation && !agentSessionReady) {
		// Session exists but not ready yet, queue the narration
		appendLog(`[Voice] Agent session connecting, queuing narration for step ${(payload.stepIndex ?? 0) + 1}.`);
		pendingNarrationQueue.push({
			text: payload.text,
			stepIndex: payload.stepIndex ?? 0,
		});
	} else {
		// No agent session, fallback to REST TTS
		appendLog('[Voice] No agent session, using REST TTS fallback.');
		vscode.postMessage({
			type: 'voice/narrateFallback',
			payload: { text: payload.text, stepIndex: payload.stepIndex }
		});
	}
}

function handleIndexStatus(payload) {
	if (!payload?.message) {
		return;
	}
	appendLog(`[Diagnostics] ${payload.message}`);
	if (payload.state === 'running') {
		setOrb('thinking');
		setState(UIState.BUILDING_TRACE, payload.message);
	} else {
		setOrb('idle');
		setState(UIState.HOME_IDLE, payload.message ?? 'Diagnostics finished.');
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
	if (!audioUnlocked) {
		// If already unlocking (e.g. from user interaction), just wait.
		// The unlock callback will trigger playback when ready.
		if (pendingAudioUnlock) {
			return;
		}
		requestAudioUnlock();
		if (!notifiedUnlockNeeded) {
			appendLog('[Voice] Click inside the Traverse sidebar once to enable narration audio.');
			notifiedUnlockNeeded = true;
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
			const message = error?.message ?? '';
			if (typeof message === 'string' && message.includes('user gesture')) {
				audioUnlocked = false;
				requestAudioUnlock();
			} else {
				playNextNarration();
			}
		});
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
	const isBusy = currentState === UIState.BUILDING_TRACE;
	elements.nextButton.hidden = !canAdvance;
	elements.restartButton.hidden = !showRestart;
	elements.askButton.disabled = isBusy;
	elements.askInput.disabled = isBusy;
}

function handleUserInteraction() {
	if (!audioUnlocked && !pendingAudioUnlock) {
		requestAudioUnlock();
	}
}

function requestAudioUnlock() {
	if (audioUnlocked || pendingAudioUnlock) {
		return;
	}
	pendingAudioUnlock = true;
	isUnlockingAudio = true;
	narrationAudio.src = SILENT_AUDIO_SRC;
	narrationAudio
		.play()
		.then(() => {
			narrationAudio.pause();
			narrationAudio.currentTime = 0;
			narrationAudio.removeAttribute('src');
			narrationAudio.load();
			audioUnlocked = true;
			// Persist audio unlock state to localStorage
			try {
				localStorage.setItem('traverse.audioUnlocked', 'true');
			} catch (e) {
				// Ignore localStorage errors
			}
			pendingAudioUnlock = false;
			isUnlockingAudio = false;
			notifiedUnlockNeeded = false;
			appendLog('[Voice] Audio playback unlocked.');
			if (narrationQueue.length && !narrationPlaying) {
				playNextNarration();
			}
		})
		.catch(error => {
			pendingAudioUnlock = false;
			isUnlockingAudio = false;
			const message = error?.message ?? String(error);
			console.warn('[Voice] Audio unlock failed:', error);
			// Only log to UI if it's not a user-gesture error (which is expected before interaction)
			if (!message.includes('user gesture')) {
				appendLog(`[Voice Debug] Audio unlock failed: ${message}`);
			}
		});
}

async function handleVoiceSession(session) {
	if (!session?.signedUrl) {
		appendLog('[Voice] No signed URL provided, skipping agent session');
		return;
	}

	try {
		// Check if Conversation is available (from elevenlabs-client.umd.js)
		if (typeof window === 'undefined' || !window.ElevenLabs || !window.ElevenLabs.Conversation) {
			appendLog('[Voice] ElevenLabs SDK not loaded, skipping agent session');
			return;
		}

		const { Conversation } = window.ElevenLabs;

		// End existing session if any
		if (voiceConversation) {
			try {
				await voiceConversation.endSession();
			} catch (error) {
				console.warn('[Voice] Error ending previous session:', error);
			}
			voiceConversation = null;
		}

		// Reset session state
		agentSessionReady = false;
		pendingNarrationQueue.length = 0;

		// Start new conversation session
		voiceConversation = await Conversation.startSession({
			signedUrl: session.signedUrl,
			onConnect: () => {
				appendLog('[Voice] Agent connected');
				agentSessionReady = true;
				// Process any queued narration requests
				while (pendingNarrationQueue.length > 0) {
					const queuedNarration = pendingNarrationQueue.shift();
					if (queuedNarration && voiceConversation) {
						try {
							appendLog(`[Voice] Processing queued narration for step ${(queuedNarration.stepIndex ?? 0) + 1}.`);
							setTimeout(() => {
								if (voiceConversation) {
									voiceConversation.sendUserMessage(queuedNarration.text);
									appendLog(`[Voice] Sent step ${(queuedNarration.stepIndex ?? 0) + 1} narration to agent.`);
								}
							}, 500);
						} catch (error) {
							appendLog(`[Voice] Failed to send queued narration to agent: ${error?.message ?? error}`);
							// Fallback to REST TTS if agent fails
							vscode.postMessage({
								type: 'voice/narrateFallback',
								payload: { text: queuedNarration.text, stepIndex: queuedNarration.stepIndex }
							});
						}
					}
				}
			},
			onDisconnect: () => {
				appendLog('[Voice] Agent disconnected');
				voiceConversation = null;
				agentSessionReady = false;
				pendingNarrationQueue.length = 0;
			},
			onError: (error) => {
				const message = error?.message ?? String(error);
				appendLog(`[Voice Debug] Agent error: ${message}`);
				vscode.postMessage({ type: 'voice/error', payload: { message } });
			},
			onModeChange: (mode) => {
				if (mode.mode === 'speaking') {
					setOrb('speaking');
					setState(UIState.SPEAKING, 'Agent is speaking...');
				} else {
					setOrb('walking');
					if (currentState === UIState.SPEAKING) {
						setState(UIState.WALKING, 'Ready for the next step.');
					}
				}
			},
			onToolCall: async (toolCall) => {
				appendLog(`[Voice] Tool call: ${toolCall.name}`);
				try {
					const result = await handleToolCall(toolCall);
					return result;
				} catch (error) {
					const message = error?.message ?? String(error);
					appendLog(`[Voice] Tool call failed: ${message}`);
					return { error: message };
				}
			},
		});

		appendLog('[Voice] Agent session started');
	} catch (error) {
		const message = error?.message ?? String(error);
		appendLog(`[Voice] Failed to start agent session: ${message}`);
		vscode.postMessage({ type: 'voice/error', payload: { message } });
		voiceConversation = null;
		agentSessionReady = false;
		// Process queued narrations as fallback since session failed
		while (pendingNarrationQueue.length > 0) {
			const queuedNarration = pendingNarrationQueue.shift();
			if (queuedNarration) {
				vscode.postMessage({
					type: 'voice/narrateFallback',
					payload: { text: queuedNarration.text, stepIndex: queuedNarration.stepIndex }
				});
			}
		}
	}
}

async function handleToolCall(toolCall) {
	const { name, parameters } = toolCall;

	switch (name) {
		case 'generateTraverse':
			const question = parameters?.question || parameters?.query || '';
			vscode.postMessage({ type: 'generateTraverse', payload: { question } });
			return { success: true, message: 'Trace generation started' };

		case 'nextStep':
			vscode.postMessage({ type: 'nextStep' });
			return { success: true, message: 'Step advanced' };

		case 'openFile':
			const filePath = parameters?.file || parameters?.filePath || '';
			const startLine = parameters?.startLine || parameters?.line || 1;
			const endLine = parameters?.endLine || startLine;
			vscode.postMessage({
				type: 'tool/openFile',
				payload: { file: filePath, startLine, endLine },
			});
			return { success: true, message: `Opened ${filePath}` };

		case 'findSymbol':
			const symbolQuery = parameters?.query || parameters?.symbol || '';
			vscode.postMessage({
				type: 'tool/findSymbol',
				payload: { query: symbolQuery },
			});
			return { success: true, message: `Searching for symbol: ${symbolQuery}` };

		case 'answerFollowup':
			const answer = parameters?.answer || parameters?.text || '';
			vscode.postMessage({
				type: 'tool/answerFollowup',
				payload: { answer },
			});
			return { success: true, message: 'Follow-up answered' };

		case 'logStep':
			const logMessage = parameters?.message || parameters?.text || '';
			appendLog(`[Agent] ${logMessage}`);
			return { success: true, message: 'Logged step' };

		default:
			appendLog(`[Voice] Unknown tool call: ${name}`);
			return { error: `Unknown tool: ${name}` };
	}
}

vscode.postMessage({ type: 'sidebar/ready' });
