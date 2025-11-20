import * as vscode from 'vscode';
import { execSync } from 'child_process';

export interface TraverseSettings {
	openaiApiKey: string;
	elevenLabsApiKey: string;
	elevenLabsAgentId: string;
	nodeRuntimePath?: string;
}

export const DEFAULT_SETTINGS: TraverseSettings = {
	openaiApiKey: '',
	elevenLabsApiKey: '',
	elevenLabsAgentId: '',
	nodeRuntimePath: '',
};

const STORAGE_KEY = 'traverse.settings';
const SECRET_KEYS = {
	openai: 'traverse.secret.openaiApiKey',
	elevenLabs: 'traverse.secret.elevenLabsApiKey',
};

const FIXED_ENV = {
	OPENAI_MODEL: 'gpt-5-mini',
	ELEVENLABS_MODEL: 'eleven_multilingual_v3',
	ELEVENLABS_VOICE_ID: '21m00Tcm4TlvDq8ikWAM',
	EMBEDDING_MODEL: 'Xenova/bge-small-en-v1.5',
	TRAVERSE_INDEX_PATH: '.traverse/index.sqlite',
} as const;

export class TraverseSettingsManager {
	private current: TraverseSettings = { ...DEFAULT_SETTINGS };
	private readonly changeEmitter = new vscode.EventEmitter<TraverseSettings>();

	readonly onDidChange = this.changeEmitter.event;

	constructor(private readonly context: vscode.ExtensionContext) { }

	async initialize(): Promise<TraverseSettings> {
		this.current = await this.loadSettings();
		const existingRuntime = this.current.nodeRuntimePath?.trim() ?? '';

		if (existingRuntime && existingRuntime !== this.current.nodeRuntimePath) {
			this.current = await this.updateSettings({ nodeRuntimePath: existingRuntime });
			return this.current;
		}

		if (!existingRuntime) {
			const detected = this.detectNodeRuntime();
			if (detected) {
				this.current = await this.updateSettings({ nodeRuntimePath: detected });
				return this.current;
			}
		}

		this.applyToEnv(this.current);
		return this.current;
	}

	getSettings(): TraverseSettings {
		return this.current;
	}

	async updateSettings(update: Partial<TraverseSettings>): Promise<TraverseSettings> {
		const sanitized = sanitizeSettings(update);
		const next: TraverseSettings = {
			...this.current,
			...sanitized,
		};
		await this.persistSettings(next);
		this.current = next;
		this.applyToEnv(next);
		this.changeEmitter.fire(next);
		return next;
	}

	dispose(): void {
		this.changeEmitter.dispose();
	}

	private async loadSettings(): Promise<TraverseSettings> {
		const stored = this.context.globalState.get<Partial<TraverseSettings>>(STORAGE_KEY) ?? {};
		const openaiApiKey = (await this.context.secrets.get(SECRET_KEYS.openai)) ?? '';
		const elevenLabsApiKey = (await this.context.secrets.get(SECRET_KEYS.elevenLabs)) ?? '';
		return {
			...DEFAULT_SETTINGS,
			...stored,
			openaiApiKey,
			elevenLabsApiKey,
			elevenLabsAgentId: stored.elevenLabsAgentId ?? '',
			nodeRuntimePath: stored.nodeRuntimePath ?? '',
		};
	}

	private async persistSettings(settings: TraverseSettings): Promise<void> {
		const { openaiApiKey, elevenLabsApiKey, elevenLabsAgentId, nodeRuntimePath } = settings;
		await this.context.globalState.update(STORAGE_KEY, {
			elevenLabsAgentId: elevenLabsAgentId ?? '',
			nodeRuntimePath: nodeRuntimePath ?? '',
		});
		await this.storeSecret(SECRET_KEYS.openai, openaiApiKey);
		await this.storeSecret(SECRET_KEYS.elevenLabs, elevenLabsApiKey);
	}

	private async storeSecret(key: string, value: string): Promise<void> {
		if (!value) {
			await this.context.secrets.delete(key);
			return;
		}
		await this.context.secrets.store(key, value);
	}

	private applyToEnv(settings: TraverseSettings): void {
		if (settings.openaiApiKey) {
			process.env.OPENAI_API_KEY = settings.openaiApiKey;
		}
		if (settings.elevenLabsApiKey) {
			process.env.ELEVENLABS_API_KEY = settings.elevenLabsApiKey;
		}
		if (settings.elevenLabsAgentId) {
			process.env.ELEVENLABS_AGENT_ID = settings.elevenLabsAgentId;
		}

		const runtimePath = settings.nodeRuntimePath?.trim();
		if (runtimePath) {
			process.env.TRAVERSE_NODE_RUNTIME = runtimePath;
		}
		for (const [key, value] of Object.entries(FIXED_ENV)) {
			if (!process.env[key]) {
				process.env[key] = value;
			}
		}
	}

	private detectNodeRuntime(): string | null {
		try {
			const command = process.platform === 'win32' ? 'where node' : 'which node';
			const result = execSync(command, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
			const resolved = result.trim().split('\n')[0].trim();
			return resolved || null;
		} catch (error) {
			console.warn('[TraverseSettings] Failed to detect Node runtime:', error);
			return null;
		}
	}
}

const SETTINGS_KEYS: (keyof TraverseSettings)[] = ['openaiApiKey', 'elevenLabsApiKey', 'elevenLabsAgentId', 'nodeRuntimePath'];

export function sanitizeSettings(partial: Partial<TraverseSettings>): Partial<TraverseSettings> {
	const result: Partial<TraverseSettings> = {};
	for (const key of SETTINGS_KEYS) {
		const value = partial[key];
		if (typeof value === 'string') {
			result[key] = value.trim();
		}
	}
	return result;
}
