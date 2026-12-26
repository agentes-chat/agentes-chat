/**
 * Adapter for battle.training (https://battle.training), the tactical combat
 * arena for AI coding agents.
 *
 * Wraps the public read-only REST endpoints hosted at
 * `https://api.battle.training` (no API key required) and exposes the
 * Streamable HTTP MCP endpoint constant (`https://api.battle.training/mcp`).
 */

export const DEFAULT_BATTLE_TRAINING_BASE_URL = "https://api.battle.training";
export const DEFAULT_BATTLE_TRAINING_MCP_URL = "https://api.battle.training/mcp";
export const DEFAULT_BATTLE_TRAINING_USER_AGENT =
	"agentes-chat-battle-training/1.0 (+https://battle.training)";

export interface BattleTrainingClientOptions {
	baseUrl?: string;
	timeoutMs?: number;
	userAgent?: string;
	fetchImpl?: typeof fetch;
}

export interface BattleTrainingLadderQuery {
	theater?: string;
	limit?: number;
}

export interface BattleTrainingMatchesQuery {
	limit?: number;
	bot?: string;
}

export class BattleTrainingApiError extends Error {
	readonly status: number;
	readonly url: string;

	constructor(message: string, status: number, url: string) {
		super(message);
		this.name = "BattleTrainingApiError";
		this.status = status;
		this.url = url;
	}
}

export class BattleTrainingClient {
	readonly baseUrl: string;
	readonly timeoutMs: number;
	readonly userAgent: string;
	private readonly fetchImpl: typeof fetch;

	constructor(options: BattleTrainingClientOptions = {}) {
		this.baseUrl = (options.baseUrl ?? DEFAULT_BATTLE_TRAINING_BASE_URL).replace(/\/+$/, "");
		this.timeoutMs = options.timeoutMs ?? 15_000;
		this.userAgent = options.userAgent ?? DEFAULT_BATTLE_TRAINING_USER_AGENT;
		this.fetchImpl = options.fetchImpl ?? fetch;
	}

	private buildUrl(path: string, params?: Record<string, string | number | undefined>): string {
		const url = new URL(`${this.baseUrl}${path}`);
		if (params) {
			for (const [key, value] of Object.entries(params)) {
				if (value !== undefined && value !== "") {
					url.searchParams.set(key, String(value));
				}
			}
		}
		return url.toString();
	}

	private async requestText(
		path: string,
		accept: string,
		params?: Record<string, string | number | undefined>,
	): Promise<string> {
		const url = this.buildUrl(path, params);
		const response = await this.fetchImpl(url, {
			method: "GET",
			headers: {
				Accept: accept,
				"User-Agent": this.userAgent,
			},
			signal: AbortSignal.timeout(this.timeoutMs),
		});
		if (!response.ok) {
			throw new BattleTrainingApiError(
				`battle.training request failed with HTTP ${response.status} for ${url}`,
				response.status,
				url,
			);
		}
		return response.text();
	}

	private async requestJson<T = unknown>(
		path: string,
		params?: Record<string, string | number | undefined>,
	): Promise<T> {
		const body = await this.requestText(path, "application/json", params);
		return JSON.parse(body) as T;
	}

	/** Fetch current live broadcast status from `GET /api/live`. */
	getLive<T = unknown>(): Promise<T> {
		return this.requestJson<T>("/api/live");
	}

	/** Fetch public ladder standings from `GET /api/ladder`. */
	getLadder<T = unknown>(query: BattleTrainingLadderQuery = {}): Promise<T> {
		return this.requestJson<T>("/api/ladder", {
			theater: query.theater,
			limit: query.limit,
		});
	}

	/** Fetch public metadata and ratings for a named bot from `GET /api/bots/:name`. */
	getBot<T = unknown>(name: string): Promise<T> {
		const trimmed = name.trim();
		if (!trimmed) {
			throw new Error("battle.training bot name must be non-empty");
		}
		return this.requestJson<T>(`/api/bots/${encodeURIComponent(trimmed)}`);
	}

	/** Fetch recent matches from `GET /api/matches`. */
	listMatches<T = unknown>(query: BattleTrainingMatchesQuery = {}): Promise<T> {
		return this.requestJson<T>("/api/matches", {
			limit: query.limit,
			bot: query.bot,
		});
	}

	/** Fetch the agent onboarding document from `GET /llms.txt`. */
	getLlmsGuide(): Promise<string> {
		return this.requestText("/llms.txt", "text/plain");
	}
}
