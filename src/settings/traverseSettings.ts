import * as vscode from 'vscode';

export interface TraverseSettings {
	openaiApiKey: string;
	elevenLabsApiKey: string;
}

export const DEFAULT_SETTINGS: TraverseSettings = {
	openaiApiKey: '',
	elevenLabsApiKey: '',
};

const STORAGE_KEY = 'traverse.settings';
const SECRET_KEYS = {
	openai: 'traverse.secret.openaiApiKey',
	elevenLabs: 'traverse.secret.elevenLabsApiKey',
};

const FIXED_ENV = {
	OPENAI_MODEL: 'gpt-5-mini',
	ELEVENLABS_MODEL: 'eleven_multilingual_v3',
	ELEVENLABS_VOICE_ID: 'UEKYgullGqaF0keqT8Bud',
	ELEVENLABS_AGENT_ID: '',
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
		this.applyToEnv(this.current);
		return this.current;
	}

	getSettings(): TraverseSettings {
		return this.current;
	}

	async updateSettings(update: Partial<TraverseSettings>): Promise<TraverseSettings> {
		const next: TraverseSettings = {
			...this.current,
			...update,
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
		};
	}

	private async persistSettings(settings: TraverseSettings): Promise<void> {
		const { openaiApiKey, elevenLabsApiKey } = settings;
		await this.context.globalState.update(STORAGE_KEY, {});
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
		process.env.OPENAI_API_KEY = settings.openaiApiKey || '';
		process.env.ELEVENLABS_API_KEY = settings.elevenLabsApiKey || '';
		for (const [key, value] of Object.entries(FIXED_ENV)) {
			if (!process.env[key]) {
				process.env[key] = value;
			}
		}
	}
}

const SETTINGS_KEYS: (keyof TraverseSettings)[] = ['openaiApiKey', 'elevenLabsApiKey'];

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
