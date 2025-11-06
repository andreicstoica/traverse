/**
 * Brain Process Entry Point
 * Loads environment variables and initializes JSON-RPC server
 */

import * as dotenv from 'dotenv';
import { BrainServer } from './rpc';

// Load environment variables from .env file
dotenv.config();

// Verify required environment variables
const requiredEnvVars = ['OPENAI_API_KEY', 'ELEVENLABS_API_KEY'];
const missingVars = requiredEnvVars.filter((key) => !process.env[key]);

if (missingVars.length > 0) {
  console.error(`Error: Missing required environment variables: ${missingVars.join(', ')}`);
  process.exit(1);
}

// Initialize Brain server
let server: BrainServer | null = null;

try {
  server = new BrainServer();
  server.initialize();
} catch (error) {
  console.error('Failed to initialize Brain server:', error);
  process.exit(1);
}

// Handle process termination gracefully
const shutdown = (signal: string) => {
  console.log(`Received ${signal}, shutting down...`);
  if (server) {
    // Server cleanup if needed
    server = null;
  }
  process.exit(0);
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Handle uncaught errors
process.on('uncaughtException', (error) => {
  console.error('Uncaught exception:', error);
  shutdown('uncaughtException');
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled rejection at:', promise, 'reason:', reason);
  shutdown('unhandledRejection');
});


