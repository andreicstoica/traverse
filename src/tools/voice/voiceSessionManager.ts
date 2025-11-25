import { createRealtimeSession, textToSpeech, type ElevenLabsRealtimeSession } from './elevenLabsClient';

/**
 * Manages the lifecycle of a single ElevenLabs Agent session.
 * The webview owns audio/mic routing once it receives the signed URL.
 */
export class VoiceSessionManager {
	private session: ElevenLabsRealtimeSession | null = null;
	private useRestFallback = false;

	async startSession(): Promise<ElevenLabsRealtimeSession | void> {
		if (this.session) {
			return this.session;
		}
		
		const maxRetries = 2;
		let lastError: Error | null = null;
		
		for (let attempt = 0; attempt <= maxRetries; attempt++) {
			try {
				this.session = await createRealtimeSession();
				this.useRestFallback = false;
				console.log('[Voice] ElevenLabs realtime session created');
				return this.session;
			} catch (error) {
				lastError = error instanceof Error ? error : new Error(String(error));
				const isLastAttempt = attempt === maxRetries;
				
				console.warn(`[Voice] Session creation attempt ${attempt + 1}/${maxRetries + 1} failed:`, {
					message: lastError.message,
					willRetry: !isLastAttempt,
				});
				
				if (isLastAttempt) {
					// On final failure, enable REST fallback but don't throw
					console.warn('[Voice] Agent session failed after retries, falling back to REST TTS');
					this.useRestFallback = true;
					return undefined; // Return void to indicate fallback mode
				}
				
				// Wait before retry (exponential backoff)
				await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
			}
		}
		
		// Should never reach here, but TypeScript needs it
		this.useRestFallback = true;
		return undefined;
	}

	async stopSession(): Promise<void> {
		if (!this.session) {
			return;
		}
		this.session = null;
		this.useRestFallback = false;
		console.log('[Voice] ElevenLabs realtime session cleared');
	}

	dispose(): void {
		void this.stopSession();
	}

	isActive(): boolean {
		return this.session !== null;
	}

	isUsingRestFallback(): boolean {
		return this.useRestFallback;
	}

	/**
	 * Generate speech audio for the provided text and return it as a base64 string.
	 * The caller is responsible for playing the decoded audio inside the webview.
	 * This always uses REST TTS, regardless of agent session state.
	 */
	async narrate(text: string): Promise<string> {
		const trimmed = text.trim();
		if (!trimmed) {
			throw new Error('Cannot narrate empty text.');
		}
		try {
			const audioBuffer = await textToSpeech(trimmed);
			return audioBuffer.toString('base64');
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.error('[Voice] REST TTS narration failed:', { textLength: trimmed.length, message });
			throw error;
		}
	}
}
