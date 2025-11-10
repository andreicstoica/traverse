import { createRealtimeSession, type RealtimeSession } from './elevenLabsClient';

/**
 * Manages the lifecycle of a single ElevenLabs realtime session.
 * The actual media plumbing will wire into this once the agent tools are ready.
 */
export class VoiceSessionManager {
    private session: RealtimeSession | null = null;

    async startSession(): Promise<void> {
        if (this.session) {
            return;
        }
        this.session = await createRealtimeSession();
        console.log('[Voice] ElevenLabs realtime session started');
    }

    async stopSession(): Promise<void> {
        if (!this.session) {
            return;
        }
        this.session.close();
        this.session = null;
        console.log('[Voice] ElevenLabs realtime session stopped');
    }

    dispose(): void {
        void this.stopSession();
    }

    isActive(): boolean {
        return this.session !== null;
    }
}
