/**
 * Environment variable type definitions
 */
declare namespace NodeJS {
    interface ProcessEnv {
        // OpenAI API
        OPENAI_API_KEY: string;
        OPENAI_MODEL: string;

        // ElevenLabs API
        ELEVENLABS_API_KEY: string;
        ELEVENLABS_MODEL?: string;
        ELEVENLABS_VOICE_ID?: string;
        ELEVENLABS_AGENT_ID: string;

        // Local embedding model
        EMBEDDING_MODEL: string;

        // SQLite index path
        TRAVERSE_INDEX_PATH?: string;
    }
}

