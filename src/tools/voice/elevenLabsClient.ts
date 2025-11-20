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

    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey || !apiKey.trim()) {
        throw new Error('ELEVENLABS_API_KEY is not configured. Please set it in Traverse Settings.');
    }

    // Note: ElevenLabs keys may start with sk_ now.

    const voiceId = process.env.ELEVENLABS_VOICE_ID || '21m00Tcm4TlvDq8ikWAM';
    const modelId = process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v3';

    // Debug logging for TTS request
    console.log('[TTS] Request:', { 
        voiceId, 
        modelId, 
        textLength: text.length,
    });

    try {
        const audio = await client!.textToSpeech.convert(voiceId, {
            text,
            model_id: modelId,
        });

        const chunks: Uint8Array[] = [];
        for await (const chunk of audio) {
            chunks.push(chunk);
        }

        const audioBuffer = Buffer.concat(chunks);
        const audioSizeKB = (audioBuffer.length / 1024).toFixed(2);
        console.log('[TTS] Success:', { voiceId, modelId, textLength: text.length, audioSizeKB: `${audioSizeKB}KB` });
        return audioBuffer;
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        // Extract status code and body if available from SDK error
        let statusCode: number | undefined;
        let errorBody: string | undefined;
        let errorDetailsObj: Record<string, unknown> = {};
        
        // Try to extract all possible error information
        if (error && typeof error === 'object') {
            const errObj = error as Record<string, unknown>;
            
            // Log full error structure for debugging
            console.error('[TTS] Raw error object:', JSON.stringify(errObj, null, 2));
            
            // Check various possible properties
            if ('status' in errObj && typeof errObj.status === 'number') {
                statusCode = errObj.status;
            }
            if ('statusCode' in errObj && typeof errObj.statusCode === 'number') {
                statusCode = errObj.statusCode;
            }
            if ('code' in errObj && typeof errObj.code === 'number') {
                statusCode = errObj.code;
            }
            
            // Extract body in various formats
            if ('body' in errObj) {
                try {
                    if (typeof errObj.body === 'string') {
                        errorBody = errObj.body;
                    } else if (errObj.body && typeof errObj.body === 'object') {
                        const bodyStr = JSON.stringify(errObj.body);
                        errorBody = bodyStr === '{}' ? undefined : bodyStr; // Don't show empty objects
                    } else {
                        errorBody = String(errObj.body);
                    }
                } catch {
                    errorBody = String(errObj.body);
                }
            }
            
            // Extract other useful fields
            if ('response' in errObj && errObj.response && typeof errObj.response === 'object') {
                const response = errObj.response as Record<string, unknown>;
                if ('status' in response && typeof response.status === 'number') {
                    statusCode = response.status;
                }
                if ('data' in response) {
                    try {
                        const dataStr = JSON.stringify(response.data);
                        if (dataStr !== '{}' && dataStr !== 'null') {
                            errorBody = dataStr;
                        }
                    } catch {
                        // Ignore
                    }
                }
            }
            
            // Copy other error properties for debugging
            Object.keys(errObj).forEach(key => {
                if (!['status', 'statusCode', 'code', 'body', 'response'].includes(key)) {
                    try {
                        errorDetailsObj[key] = errObj[key];
                    } catch {
                        // Ignore non-serializable values
                    }
                }
            });
        }
        
        // Parse status code from message if present
        const statusMatch = message.match(/Status code:\s*(\d+)/i);
        if (statusMatch && !statusCode) {
            statusCode = parseInt(statusMatch[1], 10);
        }
        
        // Parse body from message if present
        const bodyMatch = message.match(/Body:\s*(.+)/i);
        if (bodyMatch && !errorBody) {
            const bodyStr = bodyMatch[1].trim();
            if (bodyStr !== '{}' && bodyStr !== 'null') {
                errorBody = bodyStr;
            }
        }
        
        const logDetails = {
            voiceId,
            modelId,
            textLength: text.length,
            message,
            ...(statusCode !== undefined && { statusCode }),
            ...(errorBody && { errorBody: errorBody.substring(0, 1000) }), // Truncate long bodies
            ...(Object.keys(errorDetailsObj).length > 0 && { otherFields: errorDetailsObj }),
        };
        
        console.error('[TTS] Error details:', logDetails);
        
        // Construct user-friendly error message
        let fullMessage = 'ElevenLabs TTS error';
        if (statusCode !== undefined) {
            fullMessage += `: Status code: ${statusCode}`;
            
            // Provide specific guidance for common error codes
            if (statusCode === 400) {
                if (!errorBody || errorBody === '{}') {
                    fullMessage += ' (Bad Request). This usually means:';
                    fullMessage += ' 1) Invalid API key - check Traverse Settings';
                    fullMessage += ' 2) Invalid voice ID or model ID';
                    fullMessage += ' 3) Request format issue';
                }
            } else if (statusCode === 401) {
                fullMessage += ' (Unauthorized). Check your API key in Traverse Settings.';
            } else if (statusCode === 404) {
                fullMessage += ' (Not Found). The voice ID or model may not exist.';
            } else if (statusCode === 429) {
                fullMessage += ' (Rate Limited). You have exceeded your API quota.';
            }
        }
        
        if (errorBody && errorBody !== '{}') {
            fullMessage += ` Body: ${errorBody}`;
        } else if (message && !message.includes('Status code:')) {
            fullMessage += `: ${message}`;
        } else if (message) {
            fullMessage = `ElevenLabs TTS error: ${message}`;
        }
        
        throw new Error(fullMessage);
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
    if (!apiKey || !apiKey.trim()) {
        throw new Error('ELEVENLABS_API_KEY is required to start a voice session. Configure it in Traverse Settings.');
    }

    // Note: ElevenLabs and OpenAI both use 'sk_' prefix now, so we can't easily distinguish them by prefix alone.
    // We rely on the user to paste the correct key in the correct field.

    const agentId = process.env.ELEVENLABS_AGENT_ID;
    if (!agentId || !agentId.trim()) {
        throw new Error('ELEVENLABS_AGENT_ID is required to start a voice session. Configure it in Traverse Settings. Get your Agent ID from https://elevenlabs.io/app/agents');
    }
    
    // Validate Agent ID format
    if (!agentId.match(/^agent_[a-z0-9]+$/)) {
        throw new Error(`Invalid Agent ID format: "${agentId}". Expected format: agent_xxxxx. Get your Agent ID from https://elevenlabs.io/app/agents`);
    }

    const url = new URL('https://api.elevenlabs.io/v1/convai/conversation/get-signed-url');
    url.searchParams.set('agent_id', agentId);
    // Optional: include conversation ID in the signed URL if requested via env var
    const includeConvId = process.env.ELEVENLABS_INCLUDE_CONVERSATION_ID;
    if (includeConvId && includeConvId.toLowerCase() === 'true') {
        url.searchParams.set('include_conversation_id', 'true');
    }

    // Debug logging – useful for diagnosing 404/400 errors
    console.log('[Voice Debug] Fetching ElevenLabs signed URL:', {
        url: url.toString(),
        agentId,
    });

    const response = await fetch(url, {
        method: 'GET',
        headers: {
            'xi-api-key': apiKey,
        },
    });

    if (!response.ok) {
        const message = await safeReadError(response);
        const headers: Record<string, string> = {};
        response.headers.forEach((value, key) => {
            headers[key] = value;
        });
        
        const errorDetails = {
            status: response.status,
            statusText: response.statusText,
            url: url.toString(),
            agentId,
            message,
            headers: JSON.stringify(headers),
        };
        
        console.error('[Voice Debug] Failed to create ElevenLabs session:', errorDetails);
        
        // Provide a clearer message for common 404 case
        if (response.status === 404) {
            throw new Error(`ElevenLabs signed URL endpoint not found (404). Check the URL and agent ID. Details: ${message}`);
        }
        if (response.status === 400) {
            throw new Error(`ElevenLabs session creation failed (400). Check agent ID and API key permissions. Details: ${message}`);
        }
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
        const text = await response.text();
        if (!text) {
            return response.statusText || 'empty response body';
        }
        try {
            const data = JSON.parse(text);
            if (typeof data === 'object' && data !== null) {
                if ('error' in data) {
                    const err = (data as { error?: { message?: string } }).error?.message;
                    if (err) {
                        return err;
                    }
                }
                // Return full object if no nested error message
                return JSON.stringify(data, null, 2);
            }
            return text;
        } catch {
            // Not JSON, return raw text (truncated if too long)
            return text.length > 500 ? text.substring(0, 500) + '...' : text;
        }
    } catch {
        return response.statusText || 'unknown error';
    }
}
