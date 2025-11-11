import { createRealtimeSession, type ElevenLabsRealtimeSession } from './elevenLabsClient';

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
}
