import { ElevenLabsClient } from 'elevenlabs';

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
    try {
        const audio = await client!.textToSpeech.convert(voiceId, {
            text,
            model_id: process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v3',
        });

        const chunks: Uint8Array[] = [];
        for await (const chunk of audio) {
            chunks.push(chunk);
        }

        return Buffer.concat(chunks);
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        // ElevenLabs SDK errors sometimes have status code info in the message
        if (message.includes('Status code:')) {
            throw new Error(`ElevenLabs TTS error: ${message}`);
        }
        throw error;
    }
}

export interface ElevenLabsRealtimeSession {
    signedUrl: string;
    agentId: string;
    expiresAt?: number;
}

interface SignedUrlResponse {
    signed_url: string;
    expires_at?: number;
}

export async function createRealtimeSession(): Promise<ElevenLabsRealtimeSession> {
    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) {
        throw new Error('ELEVENLABS_API_KEY is required to start a voice session.');
    }

    const agentId = process.env.ELEVENLABS_AGENT_ID;
    if (!agentId) {
        throw new Error('ELEVENLABS_AGENT_ID is required to start a voice session.');
    }

    const url = new URL('https://api.elevenlabs.io/v1/convai/conversation/get-signed-url');
    url.searchParams.set('agent_id', agentId);

    const response = await fetch(url, {
        method: 'GET',
        headers: {
            'xi-api-key': apiKey,
        },
    });

    if (!response.ok) {
        const message = await safeReadError(response);
        throw new Error(`Failed to create ElevenLabs session (${response.status}): ${message}`);
    }

    const payload = (await response.json()) as SignedUrlResponse;
    if (!payload.signed_url) {
        throw new Error('ElevenLabs session response did not include a signed URL.');
    }

    return {
        signedUrl: payload.signed_url,
        agentId,
        expiresAt: payload.expires_at,
    };
}

async function safeReadError(response: Response): Promise<string> {
    try {
        const data = await response.json();
        if (typeof data === 'object' && data !== null && 'error' in data) {
            const err = (data as { error?: { message?: string } }).error?.message;
            if (err) {
                return err;
            }
        }
        return JSON.stringify(data);
    } catch {
        return response.statusText || 'unknown error';
    }
}
