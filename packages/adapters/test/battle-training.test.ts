import { describe, expect, it } from "bun:test";
import {
	BattleTrainingApiError,
	BattleTrainingClient,
	DEFAULT_BATTLE_TRAINING_BASE_URL,
	DEFAULT_BATTLE_TRAINING_MCP_URL,
} from "../src/battle-training";

describe("BattleTrainingClient", () => {
	it("exposes battle.training API and MCP defaults", () => {
		expect(DEFAULT_BATTLE_TRAINING_BASE_URL).toBe("https://api.battle.training");
		expect(DEFAULT_BATTLE_TRAINING_MCP_URL).toBe("https://api.battle.training/mcp");
	});

	it("fetches live status and sends User-Agent header", async () => {
		let seenUrl = "";
		let seenUserAgent: string | null = null;
		const client = new BattleTrainingClient({
			fetchImpl: async (input, init) => {
				seenUrl = String(input);
				const headers = new Headers(init?.headers);
				seenUserAgent = headers.get("User-Agent");
				return new Response(JSON.stringify({ live: true }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			},
		});

		const result = await client.getLive<{ live: boolean }>();
		expect(result).toEqual({ live: true });
		expect(seenUrl).toBe("https://api.battle.training/api/live");
		expect(seenUserAgent).toContain("agentes-chat-battle-training");
	});

	it("builds query strings for ladder and matches", async () => {
		const seenUrls: string[] = [];
		const client = new BattleTrainingClient({
			fetchImpl: async (input) => {
				seenUrls.push(String(input));
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			},
		});

		await client.getLadder({ theater: "armor", limit: 10 });
		await client.listMatches({ bot: "alpha-bot", limit: 5 });

		expect(seenUrls).toEqual([
			"https://api.battle.training/api/ladder?theater=armor&limit=10",
			"https://api.battle.training/api/matches?limit=5&bot=alpha-bot",
		]);
	});

	it("encodes bot names and rejects empty names", async () => {
		let seenUrl = "";
		const client = new BattleTrainingClient({
			fetchImpl: async (input) => {
				seenUrl = String(input);
				return new Response(JSON.stringify({ name: "my bot" }), { status: 200 });
			},
		});

		expect(() => client.getBot("   ")).toThrow("non-empty");
		const bot = await client.getBot<{ name: string }>("my bot");
		expect(bot.name).toBe("my bot");
		expect(seenUrl).toBe("https://api.battle.training/api/bots/my%20bot");
	});

	it("throws BattleTrainingApiError on non-2xx responses", async () => {
		const client = new BattleTrainingClient({
			fetchImpl: async () => new Response("not found", { status: 404 }),
		});

		await expect(client.getBot("missing")).rejects.toBeInstanceOf(BattleTrainingApiError);
	});
});
