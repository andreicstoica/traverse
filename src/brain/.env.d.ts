/**
 * Environment variable type definitions for Traverse Brain process
 */
declare namespace NodeJS {
  interface ProcessEnv {
    // OpenAI API
    OPENAI_API_KEY: string;
    OPENAI_MODEL?: string;

    // ElevenLabs API
    ELEVENLABS_API_KEY: string;
    ELEVENLABS_VOICE_ID?: string;
    ELEVENLABS_MODEL_ID?: string;

    // Local embedding model
    EMBEDDING_MODEL?: string;

    // Index path
    TRAVERSE_INDEX_PATH?: string;
  }
}
