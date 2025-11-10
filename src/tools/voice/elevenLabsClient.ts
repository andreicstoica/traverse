import { EventEmitter } from 'events';
import { ElevenLabsClient } from 'elevenlabs';

/*

I THINK THIS IS NOT CORRECT FOR ELEVEN LABS AGENTS -> REFER TO THEIR DOCS!!! Use context7 if necessary.

*/

let client: ElevenLabsClient | null = null;

export function initializeVoice(): void {
    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) {
        throw new Error('ELEVENLABS_API_KEY is required');
    }
    client = new ElevenLabsClient({ apiKey });
}

export async function textToSpeech(text: string): Promise<Buffer> {
    if (!client) {
        initializeVoice();
    }

    const voiceId = process.env.ELEVENLABS_VOICE_ID || '21m00Tcm4TlvDq8ikWAM';
    const audio = await client!.textToSpeech.convert(voiceId, {
        text,
        model_id: process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v3',
    });

    const chunks: Uint8Array[] = [];
    for await (const chunk of audio) {
        chunks.push(chunk);
    }

    return Buffer.concat(chunks);
}

// Realtime WebSocket interface (minimal)
export interface RealtimeSession {
    sendAudio(audio: Buffer): void;
    onTranscript(callback: (text: string) => void): void;
    onAudio(callback: (audio: Buffer) => void): void;
    close(): void;
}

class StubRealtimeSession implements RealtimeSession {
    private readonly transcriptEmitter = new EventEmitter();
    private readonly audioEmitter = new EventEmitter();

    sendAudio(audio: Buffer): void {
        console.debug('[VoiceStub] sendAudio called with bytes:', audio.length);
    }

    onTranscript(callback: (text: string) => void): void {
        this.transcriptEmitter.on('transcript', callback);
    }

    onAudio(callback: (audio: Buffer) => void): void {
        this.audioEmitter.on('audio', callback);
    }

    close(): void {
        this.transcriptEmitter.removeAllListeners();
        this.audioEmitter.removeAllListeners();
        console.debug('[VoiceStub] realtime session closed');
    }
}

export async function createRealtimeSession(): Promise<RealtimeSession> {
    if (!client) {
        initializeVoice();
    }

    // TODO: Implement ElevenLabs Realtime API WebSocket connection
    // For now, return a stub that logs lifecycle events so UI wiring can proceed.
    console.debug('[VoiceStub] creating realtime ElevenLabs session (stub)');
    return new StubRealtimeSession();
}
