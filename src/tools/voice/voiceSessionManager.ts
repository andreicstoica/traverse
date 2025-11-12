import { createRealtimeSession, textToSpeech, type ElevenLabsRealtimeSession } from './elevenLabsClient';

/**
 * Manages the lifecycle of a single ElevenLabs Agent session.
 * The webview owns audio/mic routing once it receives the signed URL.
 */
export class VoiceSessionManager {
	private session: ElevenLabsRealtimeSession | null = null;

	async startSession(): Promise<ElevenLabsRealtimeSession> {
		if (this.session) {
			return this.session;
		}
		this.session = await createRealtimeSession();
		console.log('[Voice] ElevenLabs realtime session created');
		return this.session;
	}

	async stopSession(): Promise<void> {
		if (!this.session) {
			return;
		}
		this.session = null;
		console.log('[Voice] ElevenLabs realtime session cleared');
	}

	dispose(): void {
		void this.stopSession();
	}

	isActive(): boolean {
		return this.session !== null;
	}

	/**
	 * Generate speech audio for the provided text and return it as a base64 string.
	 * The caller is responsible for playing the decoded audio inside the webview.
	 */
	async narrate(text: string): Promise<string> {
		const trimmed = text.trim();
		if (!trimmed) {
			throw new Error('Cannot narrate empty text.');
		}
		const audioBuffer = await textToSpeech(trimmed);
		return audioBuffer.toString('base64');
	}
}
