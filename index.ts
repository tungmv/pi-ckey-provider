/**
 * CKey provider extension for pi.
 *
 * CKey (ckey.vn) is a Vietnamese LLM gateway exposing an OpenAI-compatible
 * Chat Completions endpoint at https://api.xah.io/v1. It proxies hundreds of
 * models under namespaced ids such as `dungcsnd113/deepseek-v4.1-flash-1017-free`
 * or plain ones such as `claude-opus-5`.
 *
 * Verified against the gateway:
 *   POST /v1/chat/completions   (stream + non-stream, tools, tool_calls)
 *   GET  /v1/models             (no auth needed; `context`/`max_output` are
 *                                often 0, pricing is quoted in VND per 1M tokens)
 *   reasoning streams back as delta.reasoning_content / delta.reasoning
 *   stream_options.include_usage returns usage on the final chunk
 *
 * Auth: `Authorization: Bearer <key>`. Run /login and pick "CKey", or set
 * CKEY_API_KEY.
 */

import type { ExtensionAPI, ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import type { OpenAICompletionsCompat, RefreshModelsContext } from "@earendil-works/pi-ai";

const PROVIDER_ID = "ckey";
const PROVIDER_NAME = "CKey";
const BASE_URL = "https://api.xah.io/v1";
const MODELS_URL = `${BASE_URL}/models`;

/** The gateway prices in VND per 1M tokens; pi tracks USD per 1M tokens. */
const VND_PER_USD = 26_000;

const DEFAULT_CONTEXT = 128_000;
const DEFAULT_MAX_TOKENS = 32_768;

/** Skip the ~270 KB catalog download when it was fetched recently. */
const CATALOG_TTL_MS = 15 * 60 * 1000;

/** Catalog entries that are not chat models, so they stay out of the picker. */
const NON_CHAT =
	/(embedding|embed-|tts|whisper|speech|transcribe|rerank|moderation|dall-e|-image|image-|nano-banana|veo\d|sora|kling|flux|midjourney)/i;

/**
 * Models that stream `reasoning_content` and accept `reasoning_effort`.
 * Claude ids are excluded on purpose: the gateway forwards them to an
 * Anthropic-style backend, so OpenAI reasoning fields do not apply.
 */
const REASONING =
	/(deepseek|glm|qwen|kimi|minimax|mimo|grok|gpt-5|gpt-6|o[1-9]($|-)|gemini-3|fable|inkling|ling-|reason)/i;

/**
 * Always available, even with no network at startup: the free tier plus the
 * everyday workhorses. Live `/models` results are merged on top.
 */
const CURATED: { id: string; contextWindow?: number }[] = [
	{ id: "dungcsnd113/deepseek-v4.1-flash-1017-free" },
	{ id: "openai/glm-5.2-free" },
	{ id: "openai/grok-4.5-free" },
	{ id: "deepseek-v4.1-flash" },
	{ id: "claude-opus-5" },
	{ id: "claude-sonnet-4.6", contextWindow: 1_000_000 },
	{ id: "claude-haiku-4.5", contextWindow: 200_000 },
	{ id: "gpt-5.5" },
	{ id: "gemini-2.5-flash-lite", contextWindow: 1_000_000 },
	{ id: "MiniMax-H3" },
];

type RemoteModel = {
	id: string;
	context?: number;
	max_output?: number;
	pricing?: Record<string, number | string>;
};

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

function isFree(id: string): boolean {
	return /(^|[-_/.])free([-_/.]|$)/i.test(id);
}

/** VND per 1M tokens -> USD per 1M tokens. */
function toUsd(vnd: unknown): number {
	const value = typeof vnd === "number" ? vnd : Number(vnd);
	if (!Number.isFinite(value) || value <= 0) return 0;
	return Number((value / VND_PER_USD).toFixed(6));
}

function costOf(id: string, pricing: Record<string, number | string> = {}) {
	if (isFree(id)) return ZERO_COST;
	return {
		input: toUsd(pricing.input ?? pricing.prompt),
		output: toUsd(pricing.output ?? pricing.completion),
		cacheRead: toUsd(pricing.cache_read),
		cacheWrite: toUsd(pricing.cache_write),
	};
}

function displayName(id: string): string {
	const bare = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
	return bare
		.replace(/[-_]+/g, " ")
		.replace(/\b([a-z])/g, (m) => m.toUpperCase())
		.replace(/\b(Gpt|Glm|Qwen|Llm|Api|Tts|Ai|Max|Mini)\b/g, (m) => m.toUpperCase())
		.trim();
}

function compatFor(reasoning: boolean): OpenAICompletionsCompat {
	return {
		maxTokensField: "max_completion_tokens",
		supportsStore: false,
		supportsDeveloperRole: false,
		supportsReasoningEffort: reasoning,
		supportsStrictMode: false,
		requiresReasoningContentOnAssistantMessages: false,
	};
}

/**
 * Gateway models only understand `minimal`-less reasoning efforts in practice,
 * and reasoning cannot be switched off on models that always emit it.
 */
function thinkingLevelMap(reasoning: boolean) {
	if (!reasoning) return undefined;
	return { off: "low", minimal: "low", xhigh: "high", max: null } as Record<string, string | null>;
}

function makeModel(id: string, options: { contextWindow?: number; remote?: RemoteModel } = {}): ProviderModelConfig {
	const reasoning = REASONING.test(id);
	const contextWindow =
		(options.remote?.context && options.remote.context > 0 ? options.remote.context : undefined) ??
		options.contextWindow ??
		DEFAULT_CONTEXT;
	const maxOutput =
		options.remote?.max_output && options.remote.max_output > 0 ? options.remote.max_output : DEFAULT_MAX_TOKENS;
	return {
		type: "chat",
		id,
		name: isFree(id) ? `${displayName(id)} (free)` : displayName(id),
		reasoning,
		input: ["text"],
		cost: costOf(id, options.remote?.pricing),
		contextWindow,
		maxTokens: Math.min(maxOutput, contextWindow),
		thinkingLevelMap: thinkingLevelMap(reasoning),
		compat: compatFor(reasoning),
	};
}

function curatedModels(): ProviderModelConfig[] {
	return CURATED.map((entry) => makeModel(entry.id, { contextWindow: entry.contextWindow }));
}

function apiKeyOf(credential?: { type: string; key?: string }): string | undefined {
	if (credential?.type === "api_key" && credential.key) return credential.key;
	const env = process.env.CKEY_API_KEY?.trim();
	return env ? env : undefined;
}

async function fetchCatalog(context: RefreshModelsContext): Promise<ProviderModelConfig[]> {
	const headers: Record<string, string> = { Accept: "application/json" };
	const key = apiKeyOf(context.credential);
	if (key) headers.Authorization = `Bearer ${key}`;

	const response = await fetch(MODELS_URL, { headers, signal: context.signal });
	if (!response.ok) throw new Error(`CKey /models failed: HTTP ${response.status}`);
	const body = (await response.json()) as { data?: RemoteModel[] } | RemoteModel[];
	const list = Array.isArray(body) ? body : (body.data ?? []);

	const models = new Map<string, ProviderModelConfig>();
	for (const model of curatedModels()) models.set(model.id, model);
	for (const remote of list) {
		if (!remote?.id || NON_CHAT.test(remote.id)) continue;
		const curated = models.get(remote.id);
		const curatedContext = curated?.type === "chat" ? curated.contextWindow : undefined;
		models.set(remote.id, makeModel(remote.id, { contextWindow: curatedContext, remote }));
	}
	return [...models.values()];
}

export default function (pi: ExtensionAPI) {
	const baseline = curatedModels();
	let live: ProviderModelConfig[] | undefined;

	pi.registerProvider(PROVIDER_ID, {
		name: PROVIDER_NAME,
		baseUrl: BASE_URL,
		api: "openai-completions",
		apiKey: "$CKEY_API_KEY",
		authHeader: true,
		models: baseline,
		async refreshModels(context) {
			// Restore the last published catalog so an offline start still lists it.
			const stored = context.stored?.models as ProviderModelConfig[] | undefined;
			if (stored?.length) live = stored;
			if (!context.allowNetwork || context.signal.aborted) return live ?? baseline;
			const checkedAt = context.stored?.checkedAt;
			if (!context.force && checkedAt && Date.now() - checkedAt < CATALOG_TTL_MS) return live ?? baseline;
			try {
				const fetched = await fetchCatalog(context);
				if (context.signal.aborted) return live ?? baseline;
				live = fetched;
				// This catalog is remote and slow-changing: keep a snapshot for next start.
				await context.publish({ persist: { models: fetched as never, checkedAt: Date.now() } });
				return fetched;
			} catch {
				// Never fail the whole refresh: fall back to whatever we already had.
				return live ?? baseline;
			}
		},
	});
}
