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

export async function createRealtimeSession(): Promise<RealtimeSession> {
    if (!client) {
        initializeVoice();
    }

    // TODO: Implement ElevenLabs Realtime API WebSocket connection
    // For now, return a stub
    throw new Error('Realtime session not yet implemented');
}

