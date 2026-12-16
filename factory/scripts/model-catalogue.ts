import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { resolveHostFromManifest } from "./mcp-inventory";
import { HostId } from "./runtime-manifest";
import type { ModelTier } from "./task-profile";

export const MODEL_INVENTORY_PATH = ".delivery/routing/model-inventory.json";
export const MODEL_OVERRIDES_PATH = ".delivery/routing/model-overrides.json";
export const ModelFamily = HostId;
export type OverridableModelTier = "frontier" | "standard";

export const ModelOverrides = z.object({
	version: z.literal(1),
	updatedAt: z.string().min(1),
	host: HostId.optional(),
	tiers: z.object({
		frontier: z.array(z.string().min(1)).optional(),
		standard: z.array(z.string().min(1)).optional(),
	}),
});
export type ModelOverrides = z.infer<typeof ModelOverrides>;

export interface LoadedModelOverrides {
	overrides: ModelOverrides;
	path: string;
	scoped: boolean;
	fallback: boolean;
}

export interface EnvModelOverrides {
	frontier?: string;
	standard?: string;
}

export interface ResolveModelOptions {
	allowEvaluationOnly?: boolean;
	preferFamily?: string;
	overrides?: ModelOverrides | null;
	envOverrides?: EnvModelOverrides;
}

export const ModelCandidate = z.object({
	id: z.string().min(1),
	availability: z.enum(["live", "evaluation-only"]),
	aliases: z.array(z.string().min(1)).default([]),
	// Models in one family share training and blind spots; a review seat on a
	// second family sees different things at the same tier.
	family: z.string().min(1).optional(),
});
export type ModelCandidate = z.infer<typeof ModelCandidate>;

const TierModels = z.object({
	candidates: z.array(ModelCandidate).min(1),
	purpose: z.string().min(1),
});

export const ModelCatalogue = z.object({
	version: z.literal(3),
	tiers: z.object({
		frontier: TierModels,
		standard: TierModels,
		fast: TierModels,
	}),
});
export type ModelCatalogue = z.infer<typeof ModelCatalogue>;

export const ModelInventory = z.object({
	version: z.literal(1),
	recordedAt: z.string().min(1),
	models: z.array(z.string().min(1)),
	host: HostId.optional(),
});
export type ModelInventory = z.infer<typeof ModelInventory>;

export interface LoadedModelInventory {
	inventory: ModelInventory;
	path: string;
	scoped: boolean;
	fallback: boolean;
}

export interface ResolvedModel {
	tier: ModelTier;
	model: string;
	availability: ModelCandidate["availability"];
}

export const CATALOGUE_PATH = join(
	import.meta.dir,
	"..",
	"model-catalogue.json",
);

export function modelInventoryRelativePath(host?: string): string {
	if (host !== undefined) {
		const validHost = HostId.parse(host);
		return `.delivery/routing/model-inventory.${validHost}.json`;
	}
	return MODEL_INVENTORY_PATH;
}

export function modelInventoryPath(
	repositoryRoot: string,
	host?: string,
): string {
	return join(repositoryRoot, modelInventoryRelativePath(host));
}

export function modelOverridesRelativePath(host?: string): string {
	if (host !== undefined) {
		const validHost = HostId.parse(host);
		return `.delivery/routing/model-overrides.${validHost}.json`;
	}
	return MODEL_OVERRIDES_PATH;
}

export function modelOverridesPath(
	repositoryRoot: string,
	host?: string,
): string {
	return join(repositoryRoot, modelOverridesRelativePath(host));
}

async function readModelOverridesFile(
	path: string,
): Promise<ModelOverrides | null> {
	try {
		return ModelOverrides.parse(JSON.parse(await readFile(path, "utf8")));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

export async function loadModelOverrides(
	repositoryRoot: string,
	host?: string,
): Promise<LoadedModelOverrides | null> {
	if (host !== undefined) {
		const validHost = HostId.parse(host);
		const scopedPath = modelOverridesPath(repositoryRoot, validHost);
		const scoped = await readModelOverridesFile(scopedPath);
		if (scoped) {
			if (scoped.host !== undefined && scoped.host !== validHost) return null;
			return {
				overrides: scoped,
				path: scopedPath,
				scoped: true,
				fallback: false,
			};
		}
		const legacyPath = modelOverridesPath(repositoryRoot);
		const legacy = await readModelOverridesFile(legacyPath);
		if (!legacy) return null;
		if (legacy.host !== undefined && legacy.host !== validHost) return null;
		return {
			overrides: legacy,
			path: legacyPath,
			scoped: false,
			fallback: true,
		};
	}
	const legacyPath = modelOverridesPath(repositoryRoot);
	const legacy = await readModelOverridesFile(legacyPath);
	if (!legacy) return null;
	return {
		overrides: legacy,
		path: legacyPath,
		scoped: false,
		fallback: false,
	};
}

export async function loadModelOverridesNear(
	inventoryFile: string,
	host?: string,
): Promise<LoadedModelOverrides | null> {
	const dir = dirname(inventoryFile);
	if (host !== undefined) {
		const validHost = HostId.parse(host);
		const scopedPath = join(dir, `model-overrides.${validHost}.json`);
		const scoped = await readModelOverridesFile(scopedPath);
		if (scoped) {
			if (scoped.host !== undefined && scoped.host !== validHost) return null;
			return {
				overrides: scoped,
				path: scopedPath,
				scoped: true,
				fallback: false,
			};
		}
		const legacyPath = join(dir, "model-overrides.json");
		const legacy = await readModelOverridesFile(legacyPath);
		if (!legacy) return null;
		if (legacy.host !== undefined && legacy.host !== validHost) return null;
		return {
			overrides: legacy,
			path: legacyPath,
			scoped: false,
			fallback: true,
		};
	}
	const legacyPath = join(dir, "model-overrides.json");
	const legacy = await readModelOverridesFile(legacyPath);
	if (!legacy) return null;
	return {
		overrides: legacy,
		path: legacyPath,
		scoped: false,
		fallback: false,
	};
}

export async function writeModelOverrides(
	repositoryRoot: string,
	overrides: ModelOverrides,
	host?: string,
): Promise<string> {
	const parsed = ModelOverrides.parse(overrides);
	const targetHost = host !== undefined ? HostId.parse(host) : undefined;
	if (
		targetHost !== undefined &&
		parsed.host !== undefined &&
		parsed.host !== targetHost
	) {
		throw new Error(
			`model overrides host '${parsed.host}' does not match target host '${targetHost}'`,
		);
	}
	const effectiveHost = targetHost ?? parsed.host;
	const toWrite: ModelOverrides =
		effectiveHost !== undefined ? { ...parsed, host: effectiveHost } : parsed;
	const path = modelOverridesPath(repositoryRoot, effectiveHost);
	await mkdir(dirname(path), { recursive: true });
	const temporary = `${path}.${process.pid}.tmp`;
	await writeFile(temporary, `${JSON.stringify(toWrite, null, 2)}\n`);
	await rename(temporary, path);
	return path;
}

export function envModelOverrides(
	env: Record<string, string | undefined> = process.env,
): EnvModelOverrides {
	const frontier = env.DELIVERY_FRONTIER_MODEL?.trim() || undefined;
	const standard = env.DELIVERY_STANDARD_MODEL?.trim() || undefined;
	return {
		...(frontier ? { frontier } : {}),
		...(standard ? { standard } : {}),
	};
}

async function readModelInventoryFile(
	path: string,
): Promise<ModelInventory | null> {
	try {
		return ModelInventory.parse(JSON.parse(await readFile(path, "utf8")));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

export async function loadModelInventory(
	repositoryRoot: string,
	host?: string,
): Promise<LoadedModelInventory | null> {
	if (host !== undefined) {
		const validHost = HostId.parse(host);
		const scopedPath = modelInventoryPath(repositoryRoot, validHost);
		const scoped = await readModelInventoryFile(scopedPath);
		if (scoped) {
			if (scoped.host !== undefined && scoped.host !== validHost) return null;
			return {
				inventory: scoped,
				path: scopedPath,
				scoped: true,
				fallback: false,
			};
		}
		const legacyPath = modelInventoryPath(repositoryRoot);
		const legacy = await readModelInventoryFile(legacyPath);
		if (!legacy) return null;
		if (legacy.host !== undefined && legacy.host !== validHost) return null;
		return {
			inventory: legacy,
			path: legacyPath,
			scoped: false,
			fallback: true,
		};
	}
	const legacyPath = modelInventoryPath(repositoryRoot);
	const legacy = await readModelInventoryFile(legacyPath);
	if (!legacy) return null;
	return {
		inventory: legacy,
		path: legacyPath,
		scoped: false,
		fallback: false,
	};
}

export async function writeModelInventory(
	repositoryRoot: string,
	inventory: ModelInventory,
	host?: string,
): Promise<string> {
	const parsed = ModelInventory.parse(inventory);
	const targetHost = host !== undefined ? HostId.parse(host) : undefined;
	if (
		targetHost !== undefined &&
		parsed.host !== undefined &&
		parsed.host !== targetHost
	) {
		throw new Error(
			`model inventory host '${parsed.host}' does not match target host '${targetHost}'`,
		);
	}
	const effectiveHost = targetHost ?? parsed.host;
	const toWrite: ModelInventory =
		effectiveHost !== undefined ? { ...parsed, host: effectiveHost } : parsed;
	const path = modelInventoryPath(repositoryRoot, effectiveHost);
	await mkdir(dirname(path), { recursive: true });
	const temporary = `${path}.${process.pid}.tmp`;
	await writeFile(temporary, `${JSON.stringify(toWrite, null, 2)}\n`);
	await rename(temporary, path);
	return path;
}

export function resolveInventoryFilePath(
	inventoryFile: string,
	host?: string,
): string {
	if (
		host !== undefined &&
		basename(inventoryFile) === "model-inventory.json"
	) {
		const validHost = HostId.parse(host);
		const scopedPath = join(
			dirname(inventoryFile),
			`model-inventory.${validHost}.json`,
		);
		if (existsSync(scopedPath)) return scopedPath;
	}
	return inventoryFile;
}

export async function loadModelCatalogue(
	path = CATALOGUE_PATH,
): Promise<ModelCatalogue> {
	return ModelCatalogue.parse(await Bun.file(path).json());
}

export function catalogueModels(
	catalogue: ModelCatalogue,
	tier: ModelTier,
): ModelCandidate[] {
	return catalogue.tiers[tier].candidates;
}

// Reorders only live candidates inside the requested tier when preferFamily is set.
// No candidate moves across tiers and evaluation-only models stay out of live ordering.
export function rankTierCandidates(
	catalogue: ModelCatalogue,
	tier: ModelTier,
	options: { preferFamily?: string } = {},
): ModelCandidate[] {
	const candidates = catalogueModels(catalogue, tier);
	const preferred = options.preferFamily?.trim();
	if (!preferred) return [...candidates];
	const family = ModelFamily.parse(preferred);
	const preferredLive: ModelCandidate[] = [];
	const otherLive: ModelCandidate[] = [];
	const evaluationOnly: ModelCandidate[] = [];
	for (const candidate of candidates) {
		if (candidate.availability !== "live") {
			evaluationOnly.push(candidate);
		} else if (candidate.family === family) {
			preferredLive.push(candidate);
		} else {
			otherLive.push(candidate);
		}
	}
	return [...preferredLive, ...otherLive, ...evaluationOnly];
}

export function fastCatalogueCandidateIds(catalogue: ModelCatalogue): string[] {
	return catalogueModels(catalogue, "fast").map((candidate) => candidate.id);
}

export function requireFastCatalogueCandidate(
	catalogue: ModelCatalogue,
	candidateModel: string,
): string {
	const ids = fastCatalogueCandidateIds(catalogue);
	if (!ids.includes(candidateModel)) {
		throw new Error(
			`${candidateModel} is not a fast catalogue model; fast candidates are: ${ids.join(", ")}`,
		);
	}
	return candidateModel;
}

export async function writeModelCatalogue(
	catalogue: ModelCatalogue,
	path = CATALOGUE_PATH,
): Promise<void> {
	await Bun.write(path, `${JSON.stringify(catalogue, null, "\t")}\n`);
}

export function registerFastCatalogueCandidate(
	catalogue: ModelCatalogue,
	candidateModel: string,
): ModelCatalogue {
	const next = structuredClone(catalogue);
	for (const tier of ["frontier", "standard", "fast"] as const) {
		if (
			next.tiers[tier].candidates.some((item) => item.id === candidateModel)
		) {
			if (tier === "fast") return next;
			throw new Error(
				`${candidateModel} is already a ${tier} model; not registering as fast`,
			);
		}
	}
	next.tiers.fast.candidates.push({
		id: candidateModel,
		availability: "evaluation-only",
		aliases: [],
	});
	return next;
}

const COLON_PROVIDER_PREFIXES = new Set([
	"openai",
	"anthropic",
	"google",
	"gemini",
	"vertex",
	"vertexai",
	"bedrock",
	"azure",
	"openrouter",
	"xai",
	"x-ai",
	"deepseek",
	"mistral",
	"mistralai",
	"moonshot",
	"moonshotai",
	"zhipu",
	"zai",
	"qwen",
	"alibaba",
	"meta",
	"meta-llama",
	"ollama",
	"fireworks",
	"together",
	"groq",
	"cohere",
]);

const DOT_VENDOR_PREFIX =
	/^(?:(?:global|us|eu|ap|ca|me|sa|af)\.)?(?:anthropic|openai|google|meta|mistral|deepseek|cohere|amazon|xai|qwen|moonshot|zhipu)\./;

const EXCLUDED_MODEL_TOKENS = new Set([
	"composer",
	"nano",
	"tiny",
	"micro",
	"embed",
	"embedding",
	"embeddings",
	"rerank",
	"whisper",
	"tts",
	"moderation",
	"audio",
	"realtime",
	"imagen",
	"haiku",
	"spark",
]);

const WEAK_FRONTIER_TOKENS = new Set([
	"mini",
	"lite",
	"small",
	"air",
	"fast",
	"instant",
	"turbo",
	"scout",
	"sonnet",
	"argon",
	"flash",
	"codestral",
	"devstral",
	"medium",
]);

const DEFAULT_FAMILY_ORDER = [
	"claude",
	"gemini",
	"muse",
	"gpt",
	"grok",
	"deepseek",
	"kimi",
	"glm",
	"qwen",
	"mistral",
	"llama",
] as const;

export interface ClassifiedModel {
	family: string;
	frontier: boolean;
	standard: boolean;
	dedicatedStandard: boolean;
	version: [number, number];
	effortRank: number;
}

export function normalizeModelSlug(raw: string): string {
	let slug = raw.trim().toLowerCase();
	if (!slug) return slug;
	const slashIndex = slug.lastIndexOf("/");
	if (slashIndex >= 0 && slashIndex < slug.length - 1) {
		slug = slug.slice(slashIndex + 1);
	}
	const colonIndex = slug.indexOf(":");
	if (
		colonIndex > 0 &&
		COLON_PROVIDER_PREFIXES.has(slug.slice(0, colonIndex))
	) {
		slug = slug.slice(colonIndex + 1);
	}
	slug = slug.replace(DOT_VENDOR_PREFIX, "");
	slug = slug.replace(/@[a-z0-9._-]+$/, "");
	slug = slug.replace(/-v\d+(?::\d+)?$/, "");
	slug = slug.replace(/:(?:latest|free|beta|preview|\d+)$/, "");
	slug = slug.replace(/-(?:20\d{2}-\d{2}-\d{2}|20\d{6})$/, "");
	return slug;
}

function buildNormalizedIndex(models: readonly string[]): Map<string, string> {
	const index = new Map<string, string>();
	for (const raw of models) {
		const norm = normalizeModelSlug(raw);
		if (norm && !index.has(norm)) index.set(norm, raw);
	}
	return index;
}

function matchAdvertisedModel(
	candidate: ModelCandidate,
	advertisedSet: ReadonlySet<string>,
	normalizedIndex: ReadonlyMap<string, string>,
): string | undefined {
	if (advertisedSet.has(candidate.id)) return candidate.id;
	const exactAlias = candidate.aliases.find((alias) =>
		advertisedSet.has(alias),
	);
	if (exactAlias) return exactAlias;
	const normalizedId = normalizedIndex.get(candidate.id.toLowerCase());
	if (normalizedId) return normalizedId;
	for (const alias of candidate.aliases) {
		const normalizedAlias = normalizedIndex.get(alias.toLowerCase());
		if (normalizedAlias) return normalizedAlias;
	}
	return undefined;
}

function candidateMatchesNormalized(
	candidate: ModelCandidate,
	normalizedSlug: string,
): boolean {
	if (candidate.id.toLowerCase() === normalizedSlug) return true;
	return candidate.aliases.some(
		(alias) => alias.toLowerCase() === normalizedSlug,
	);
}

function isEvaluationOnlyInCatalogue(
	catalogue: ModelCatalogue,
	rawModel: string,
): boolean {
	const norm = normalizeModelSlug(rawModel);
	for (const tier of ["frontier", "standard", "fast"] as const) {
		if (
			catalogue.tiers[tier].candidates.some(
				(candidate) =>
					candidate.availability === "evaluation-only" &&
					(candidate.id === rawModel ||
						candidate.aliases.includes(rawModel) ||
						candidateMatchesNormalized(candidate, norm)),
			)
		) {
			return true;
		}
	}
	return false;
}

function isFastInCatalogue(catalogue: ModelCatalogue, norm: string): boolean {
	return catalogue.tiers.fast.candidates.some((candidate) =>
		candidateMatchesNormalized(candidate, norm),
	);
}

function isStandardOnlyInCatalogue(
	catalogue: ModelCatalogue,
	norm: string,
): boolean {
	const inStandard = catalogue.tiers.standard.candidates.some((candidate) =>
		candidateMatchesNormalized(candidate, norm),
	);
	if (!inStandard) return false;
	return !catalogue.tiers.frontier.candidates.some((candidate) =>
		candidateMatchesNormalized(candidate, norm),
	);
}

function extractVersionTuple(norm: string): [number, number] {
	const match = norm.match(/(?:^|[-_a-z])(\d+)(?:[.-](\d+))?/);
	if (!match) return [0, 0];
	const major = Number(match[1] ?? 0);
	const minor = Number(match[2] ?? 0);
	return [
		Number.isFinite(major) ? major : 0,
		Number.isFinite(minor) ? minor : 0,
	];
}

function frontierEffortRank(norm: string): number {
	if (/(?:^|[-_.])high$/.test(norm)) return 3;
	if (/(?:^|[-_.])xhigh$/.test(norm)) return 2;
	if (/(?:^|[-_.])max$/.test(norm)) return 1;
	return 0;
}

export function classifyAdvertisedModel(
	rawModel: string,
	catalogue?: ModelCatalogue,
): ClassifiedModel | null {
	const norm = normalizeModelSlug(rawModel);
	if (!norm) return null;
	if (catalogue) {
		if (isEvaluationOnlyInCatalogue(catalogue, rawModel)) return null;
		if (isFastInCatalogue(catalogue, norm)) return null;
	}
	const tokens = norm.split(/[-_.:/@]+/).filter(Boolean);
	const tokenSet = new Set(tokens);
	for (const token of tokens) {
		if (EXCLUDED_MODEL_TOKENS.has(token)) return null;
	}
	if (/(?:^|[-_.])(?:none|minimal|low)(?:-fast)?$/.test(norm)) return null;

	const hasHighEffort = /(?:^|[-_.])(?:high|xhigh|max)$/.test(norm);
	const hasMediumEffort = /(?:^|[-_.])medium$/.test(norm);
	const hasWeakFrontierToken = tokens.some((token) =>
		WEAK_FRONTIER_TOKENS.has(token),
	);
	const standardOnly = catalogue
		? isStandardOnlyInCatalogue(catalogue, norm)
		: false;
	const version = extractVersionTuple(norm);
	const effortRank = frontierEffortRank(norm);

	// Claude Opus / Sonnet
	if (/^(?:claude-(?:\d+(?:[.-]\d+)?-)?opus|opus)(?:[-.]|$)/.test(norm)) {
		return {
			family: "claude",
			frontier: !hasWeakFrontierToken && !standardOnly,
			standard: true,
			dedicatedStandard: hasMediumEffort,
			version,
			effortRank,
		};
	}
	if (/^(?:claude-(?:\d+(?:[.-]\d+)?-)?sonnet|sonnet)(?:[-.]|$)/.test(norm)) {
		return {
			family: "claude",
			frontier: false,
			standard: true,
			dedicatedStandard: true,
			version,
			effortRank,
		};
	}

	// OpenAI GPT & o-series
	if (/^gpt-(?:[5-9]|\d{2,})(?:[-.]|$)/.test(norm)) {
		return {
			family: "gpt",
			frontier: !hasWeakFrontierToken && !standardOnly,
			standard: true,
			dedicatedStandard:
				hasMediumEffort || tokenSet.has("mini") || tokenSet.has("codex"),
			version,
			effortRank,
		};
	}
	if (/^gpt-4(?:\.[1-9]|o)(?:[-.]|$)/.test(norm)) {
		if (tokenSet.has("mini")) return null;
		return {
			family: "gpt",
			frontier: false,
			standard: true,
			dedicatedStandard: true,
			version,
			effortRank,
		};
	}
	if (/^o[1-9](?:[-.]|$)/.test(norm)) {
		return {
			family: "gpt",
			frontier: !hasWeakFrontierToken && !standardOnly,
			standard: true,
			dedicatedStandard: hasMediumEffort || tokenSet.has("mini"),
			version,
			effortRank,
		};
	}

	// Google Gemini
	if (
		/^gemini-(?:[3-9]|\d{2,})(?:[.-]\d+)?-(?:pro|ultra|neon|carbon)(?:[-.]|$)/.test(
			norm,
		)
	) {
		return {
			family: "gemini",
			frontier: !hasWeakFrontierToken && !standardOnly,
			standard: true,
			dedicatedStandard: hasMediumEffort,
			version,
			effortRank,
		};
	}
	if (
		/^gemini-(?:[2-9]|\d{2,})(?:[.-]\d+)?-(?:flash|argon)(?:[-.]|$)/.test(norm)
	) {
		if (tokenSet.has("lite")) return null;
		return {
			family: "gemini",
			frontier: false,
			standard: true,
			dedicatedStandard: true,
			version,
			effortRank,
		};
	}

	// xAI Grok
	if (/^(?:cursor-)?grok-(?:[3-9]|\d{2,})(?:[-.]|$)/.test(norm)) {
		return {
			family: "grok",
			frontier: !hasWeakFrontierToken && !standardOnly,
			standard: true,
			dedicatedStandard:
				hasMediumEffort || tokenSet.has("mini") || tokenSet.has("fast"),
			version,
			effortRank,
		};
	}

	// DeepSeek
	if (
		/^deepseek-(?:r[1-9]|v[3-9]|v\d{2,}|reasoner|coder|chat)(?:[-.]|$)/.test(
			norm,
		)
	) {
		return {
			family: "deepseek",
			frontier: !hasWeakFrontierToken && !tokenSet.has("chat") && !standardOnly,
			standard: true,
			dedicatedStandard:
				hasMediumEffort || tokenSet.has("chat") || tokenSet.has("lite"),
			version,
			effortRank,
		};
	}

	// Moonshot Kimi
	if (/^kimi-k(?:[2-9]|\d{2,})(?:[-.]|$)/.test(norm)) {
		return {
			family: "kimi",
			frontier: !hasWeakFrontierToken && !standardOnly,
			standard: true,
			dedicatedStandard: hasMediumEffort,
			version,
			effortRank,
		};
	}

	// Zhipu GLM
	if (/^glm-(?:[4-9]|\d{2,})(?:[-.]|$)/.test(norm)) {
		return {
			family: "glm",
			frontier: !hasWeakFrontierToken && !standardOnly,
			standard: true,
			dedicatedStandard:
				hasMediumEffort || tokenSet.has("air") || tokenSet.has("flash"),
			version,
			effortRank,
		};
	}

	// Alibaba Qwen / QwQ
	if (/^(?:qwen-?(?:[2-9]|\d{2,})|qwq)(?:[-.]|$)/.test(norm)) {
		const paramMatch = norm.match(/(?:^|[-_.:])(\d+(?:\.\d+)?)b(?:$|[-_.:])/);
		const paramsB = paramMatch ? Number(paramMatch[1]) : undefined;
		if (paramsB !== undefined && paramsB < 7) return null;
		const smallParam = paramsB !== undefined && paramsB < 32;
		return {
			family: "qwen",
			frontier: !hasWeakFrontierToken && !smallParam && !standardOnly,
			standard: true,
			dedicatedStandard: hasMediumEffort || smallParam || tokenSet.has("coder"),
			version,
			effortRank,
		};
	}

	// Mistral
	if (/^(?:mistral-large|magistral)(?:[-.]|$)/.test(norm)) {
		return {
			family: "mistral",
			frontier: !hasWeakFrontierToken && !standardOnly,
			standard: true,
			dedicatedStandard: hasMediumEffort,
			version,
			effortRank,
		};
	}
	if (/^(?:mistral-medium|codestral|devstral)(?:[-.]|$)/.test(norm)) {
		if (tokenSet.has("small") || tokenSet.has("mini")) return null;
		return {
			family: "mistral",
			frontier: false,
			standard: true,
			dedicatedStandard: true,
			version,
			effortRank,
		};
	}

	// Meta Llama
	if (/^llama-?(?:[4-9]|\d{2,})(?:[-.]|$)/.test(norm)) {
		const frontierVariant =
			tokenSet.has("maverick") ||
			tokenSet.has("behemoth") ||
			tokenSet.has("405b") ||
			hasHighEffort;
		return {
			family: "llama",
			frontier: !hasWeakFrontierToken && !standardOnly && frontierVariant,
			standard: true,
			dedicatedStandard: hasMediumEffort || tokenSet.has("scout"),
			version,
			effortRank,
		};
	}

	// Muse Wonder
	if (/^muse-wonder-(?:[1-9]|\d{2,})(?:[-.]|$)/.test(norm)) {
		return {
			family: "muse",
			frontier: !hasWeakFrontierToken && !standardOnly,
			standard: true,
			dedicatedStandard: hasMediumEffort,
			version,
			effortRank,
		};
	}

	return null;
}

function familyOrderIndex(family: string): number {
	const index = (DEFAULT_FAMILY_ORDER as readonly string[]).indexOf(family);
	return index >= 0 ? index : DEFAULT_FAMILY_ORDER.length;
}

function compareClassified(
	a: { raw: string; index: number; classified: ClassifiedModel },
	b: { raw: string; index: number; classified: ClassifiedModel },
	tier: OverridableModelTier,
): number {
	if (tier === "standard") {
		if (a.classified.dedicatedStandard !== b.classified.dedicatedStandard) {
			return a.classified.dedicatedStandard ? -1 : 1;
		}
	}
	const familyDiff =
		familyOrderIndex(a.classified.family) -
		familyOrderIndex(b.classified.family);
	if (familyDiff !== 0) return familyDiff;
	if (a.classified.version[0] !== b.classified.version[0]) {
		return b.classified.version[0] - a.classified.version[0];
	}
	if (a.classified.version[1] !== b.classified.version[1]) {
		return b.classified.version[1] - a.classified.version[1];
	}
	if (tier === "frontier") {
		if (a.classified.effortRank !== b.classified.effortRank) {
			return b.classified.effortRank - a.classified.effortRank;
		}
	}
	return a.index - b.index;
}

function resolveCatalogueSubset(
	candidates: readonly ModelCandidate[],
	advertisedSet: ReadonlySet<string>,
	normalizedIndex: ReadonlyMap<string, string>,
	allowEvaluationOnly: boolean,
): { candidate: ModelCandidate; hostId: string } | undefined {
	for (const candidate of candidates) {
		if (candidate.availability !== "live" && !allowEvaluationOnly) continue;
		const hostId = matchAdvertisedModel(
			candidate,
			advertisedSet,
			normalizedIndex,
		);
		if (hostId) return { candidate, hostId };
	}
	return undefined;
}

function resolvePatternSubset(
	catalogue: ModelCatalogue,
	tier: OverridableModelTier,
	models: readonly string[],
	filter: (classified: ClassifiedModel) => boolean,
): string | undefined {
	const matches: { raw: string; index: number; classified: ClassifiedModel }[] =
		[];
	for (const [index, raw] of models.entries()) {
		const classified = classifyAdvertisedModel(raw, catalogue);
		if (!classified) continue;
		if (!classified[tier]) continue;
		if (!filter(classified)) continue;
		matches.push({ raw, index, classified });
	}
	matches.sort((a, b) => compareClassified(a, b, tier));
	return matches[0]?.raw;
}

export async function mapModelOverride(
	repositoryRoot: string,
	tier: OverridableModelTier,
	modelId: string,
	options: { host?: string; catalogue?: ModelCatalogue } = {},
): Promise<{ path: string; overrides: ModelOverrides }> {
	const trimmed = modelId.trim();
	if (!trimmed) throw new Error("model id must not be empty");
	const catalogue = options.catalogue ?? (await loadModelCatalogue());
	if (isEvaluationOnlyInCatalogue(catalogue, trimmed)) {
		throw new Error(
			`${trimmed} is evaluation-only and cannot be mapped to ${tier}`,
		);
	}
	const existing = await loadModelOverrides(repositoryRoot, options.host);
	const base: ModelOverrides =
		existing && existing.scoped === (options.host !== undefined)
			? structuredClone(existing.overrides)
			: {
					version: 1,
					updatedAt: new Date().toISOString(),
					...(options.host ? { host: HostId.parse(options.host) } : {}),
					tiers: {},
				};
	const current = base.tiers[tier] ?? [];
	const deduped = [trimmed, ...current.filter((item) => item !== trimmed)];
	const next: ModelOverrides = {
		...base,
		updatedAt: new Date().toISOString(),
		tiers: {
			...base.tiers,
			[tier]: deduped,
		},
	};
	const path = await writeModelOverrides(repositoryRoot, next, options.host);
	return { path, overrides: next };
}

export async function unmapModelOverride(
	repositoryRoot: string,
	tier: OverridableModelTier,
	modelId: string,
	options: { host?: string } = {},
): Promise<{ path: string; overrides: ModelOverrides } | null> {
	const trimmed = modelId.trim();
	const existing = await loadModelOverrides(repositoryRoot, options.host);
	if (!existing || existing.scoped !== (options.host !== undefined)) {
		return null;
	}
	const current = existing.overrides.tiers[tier] ?? [];
	const remaining = current.filter((item) => item !== trimmed);
	const tiers: ModelOverrides["tiers"] = { ...existing.overrides.tiers };
	if (remaining.length > 0) {
		tiers[tier] = remaining;
	} else {
		delete tiers[tier];
	}
	const next: ModelOverrides = {
		...existing.overrides,
		updatedAt: new Date().toISOString(),
		tiers,
	};
	const path = await writeModelOverrides(repositoryRoot, next, options.host);
	return { path, overrides: next };
}

export interface LowerTierOnlyInventory {
	model: string;
	kind: "standard" | "fast";
	detail: string;
}

// The one distinct, non-empty model id a host inventory advertises, if any.
export function singleAdvertisedModel(
	inventory: ModelInventory,
): string | undefined {
	const distinct = new Set(
		inventory.models.map((model) => model.trim()).filter(Boolean),
	);
	return distinct.size === 1 ? [...distinct][0] : undefined;
}

function lowerTierKind(
	catalogue: ModelCatalogue,
	model: string,
): LowerTierOnlyInventory["kind"] | undefined {
	if (isFastInCatalogue(catalogue, normalizeModelSlug(model))) return "fast";
	const classified = classifyAdvertisedModel(model, catalogue);
	if (classified?.standard && !classified.frontier) return "standard";
	return undefined;
}

// A host that advertises exactly one model, and that model is positively a
// standard or fast model, can never satisfy the frontier tier. The failure says
// so and never offers to pin or map the weaker model upward. Opaque ids the
// catalogue cannot classify stay on the generic remedy.
export function describeLowerTierOnlyInventory(
	catalogue: ModelCatalogue,
	inventory: ModelInventory,
	options: { inventoryPath?: string } = {},
): LowerTierOnlyInventory | undefined {
	const model = singleAdvertisedModel(inventory);
	if (model === undefined) return undefined;
	const kind = lowerTierKind(catalogue, model);
	if (!kind) return undefined;
	const where = options.inventoryPath ?? "the host model inventory";
	return {
		model,
		kind,
		detail: `single-model inventory advertises only ${model}, a ${kind}-tier model; the frontier safety floor is never lowered; remedy: advertise a frontier model on this host and record it in ${where}`,
	};
}

export function resolveAvailableModel(
	catalogue: ModelCatalogue,
	tier: ModelTier,
	inventory: ModelInventory,
	options: ResolveModelOptions = {},
): ResolvedModel {
	const advertisedSet = new Set(inventory.models);
	const normalizedIndex = buildNormalizedIndex(inventory.models);
	const allowEvaluationOnly = options.allowEvaluationOnly === true;
	const preferredRaw = options.preferFamily?.trim();
	const preferredFamily = preferredRaw
		? ModelFamily.parse(preferredRaw)
		: undefined;

	// Explicit overrides apply only to frontier and standard; fast stays strictly allowlist-gated.
	if (tier !== "fast") {
		const envOverride = options.envOverrides?.[tier]?.trim();
		if (envOverride) {
			if (!advertisedSet.has(envOverride)) {
				throw new Error(
					`configured ${tier} model override '${envOverride}' is not advertised by the runtime inventory`,
				);
			}
			if (
				!allowEvaluationOnly &&
				isEvaluationOnlyInCatalogue(catalogue, envOverride)
			) {
				throw new Error(
					`configured ${tier} model override '${envOverride}' is evaluation-only`,
				);
			}
			return { tier, model: envOverride, availability: "live" };
		}

		const repoOverrides = options.overrides?.tiers[tier] ?? [];
		for (const candidateId of repoOverrides) {
			if (!advertisedSet.has(candidateId)) continue;
			if (
				!allowEvaluationOnly &&
				isEvaluationOnlyInCatalogue(catalogue, candidateId)
			) {
				continue;
			}
			return { tier, model: candidateId, availability: "live" };
		}
	}

	if (tier === "fast") {
		const candidates = rankTierCandidates(catalogue, "fast", {
			preferFamily: preferredFamily,
		});
		const selected = resolveCatalogueSubset(
			candidates,
			advertisedSet,
			normalizedIndex,
			allowEvaluationOnly,
		);
		if (selected) {
			return {
				tier,
				model: selected.hostId,
				availability: selected.candidate.availability,
			};
		}
		const availableCandidates = candidates
			.filter(
				(candidate) =>
					matchAdvertisedModel(candidate, advertisedSet, normalizedIndex) !==
					undefined,
			)
			.map((candidate) => candidate.id);
		const detail =
			availableCandidates.length > 0
				? `matching models are evaluation-only: ${availableCandidates.join(", ")}`
				: `advertised models do not include: ${candidates.map((candidate) => candidate.id).join(", ")}`;
		throw new Error(`no live ${tier} model is available; ${detail}`);
	}

	const tierCandidates = catalogueModels(catalogue, tier);
	const frontierCandidates = catalogueModels(catalogue, "frontier");

	if (preferredFamily) {
		const prefCatalogue = resolveCatalogueSubset(
			tierCandidates.filter(
				(c) => c.availability === "live" && c.family === preferredFamily,
			),
			advertisedSet,
			normalizedIndex,
			false,
		);
		if (prefCatalogue) {
			return { tier, model: prefCatalogue.hostId, availability: "live" };
		}

		if (tier === "standard") {
			const prefDedicatedPattern = resolvePatternSubset(
				catalogue,
				"standard",
				inventory.models,
				(c) => c.family === preferredFamily && c.dedicatedStandard,
			);
			if (prefDedicatedPattern) {
				return { tier, model: prefDedicatedPattern, availability: "live" };
			}
			const prefFrontierCatalogue = resolveCatalogueSubset(
				frontierCandidates.filter(
					(c) => c.availability === "live" && c.family === preferredFamily,
				),
				advertisedSet,
				normalizedIndex,
				false,
			);
			if (prefFrontierCatalogue) {
				return {
					tier,
					model: prefFrontierCatalogue.hostId,
					availability: "live",
				};
			}
		}

		const prefPattern = resolvePatternSubset(
			catalogue,
			tier,
			inventory.models,
			(c) => c.family === preferredFamily,
		);
		if (prefPattern) {
			return { tier, model: prefPattern, availability: "live" };
		}
	}

	const liveCatalogue = resolveCatalogueSubset(
		tierCandidates.filter((c) => c.availability === "live"),
		advertisedSet,
		normalizedIndex,
		false,
	);
	if (liveCatalogue) {
		return { tier, model: liveCatalogue.hostId, availability: "live" };
	}

	if (tier === "standard") {
		const dedicatedPattern = resolvePatternSubset(
			catalogue,
			"standard",
			inventory.models,
			(c) => c.dedicatedStandard,
		);
		if (dedicatedPattern) {
			return { tier, model: dedicatedPattern, availability: "live" };
		}
		// A live frontier model satisfies standard without lowering the safety floor.
		const frontierFallback = resolveCatalogueSubset(
			frontierCandidates.filter((c) => c.availability === "live"),
			advertisedSet,
			normalizedIndex,
			false,
		);
		if (frontierFallback) {
			return { tier, model: frontierFallback.hostId, availability: "live" };
		}
	}

	const patternMatch = resolvePatternSubset(
		catalogue,
		tier,
		inventory.models,
		() => true,
	);
	if (patternMatch) {
		return { tier, model: patternMatch, availability: "live" };
	}

	if (allowEvaluationOnly) {
		const evalOnly = resolveCatalogueSubset(
			tierCandidates.filter((c) => c.availability === "evaluation-only"),
			advertisedSet,
			normalizedIndex,
			true,
		);
		if (evalOnly) {
			return {
				tier,
				model: evalOnly.hostId,
				availability: evalOnly.candidate.availability,
			};
		}
	}

	const lowerTierOnly = describeLowerTierOnlyInventory(catalogue, inventory);
	if (lowerTierOnly && (tier === "frontier" || lowerTierOnly.kind === "fast")) {
		throw new Error(
			`no live ${tier} model is available; ${lowerTierOnly.detail}`,
		);
	}

	const availableCandidates = tierCandidates
		.filter(
			(candidate) =>
				matchAdvertisedModel(candidate, advertisedSet, normalizedIndex) !==
				undefined,
		)
		.map((candidate) => candidate.id);
	const envVar =
		tier === "frontier" ? "DELIVERY_FRONTIER_MODEL" : "DELIVERY_STANDARD_MODEL";
	const detail =
		availableCandidates.length > 0
			? `matching models are evaluation-only: ${availableCandidates.join(", ")}`
			: `advertised models do not match any ${tier} catalogue entry or family pattern; set ${envVar}=<advertised-id> or run 'model-catalogue.ts map ${tier} <advertised-id>'`;
	throw new Error(`no live ${tier} model is available; ${detail}`);
}

export interface SecondFamily {
	primary: ResolvedModel;
	otherFamily: ResolvedModel | null;
	reason: string;
}

export function familyOf(
	catalogue: ModelCatalogue,
	tier: ModelTier,
	hostId: string,
): string | undefined {
	const norm = normalizeModelSlug(hostId);
	const direct = catalogueModels(catalogue, tier).find(
		(candidate) =>
			candidate.id === hostId ||
			candidate.aliases.includes(hostId) ||
			candidateMatchesNormalized(candidate, norm),
	)?.family;
	if (direct) return direct;
	if (tier === "standard") {
		const fromFrontier = catalogueModels(catalogue, "frontier").find(
			(candidate) =>
				candidate.id === hostId ||
				candidate.aliases.includes(hostId) ||
				candidateMatchesNormalized(candidate, norm),
		)?.family;
		if (fromFrontier) return fromFrontier;
	}
	return classifyAdvertisedModel(hostId, catalogue)?.family;
}

// The first live, advertised model at the tier whose family differs from the
// tier's usual model, for one review seat. None when either family is unknown.
export function resolveSecondFamily(
	catalogue: ModelCatalogue,
	tier: ModelTier,
	inventory: ModelInventory,
	options: ResolveModelOptions = {},
): SecondFamily {
	const primary = resolveAvailableModel(catalogue, tier, inventory, options);
	const primaryFamily = familyOf(catalogue, tier, primary.model);
	if (!primaryFamily) {
		return {
			primary,
			otherFamily: null,
			reason: `The ${tier} model ${primary.model} has no family recorded, so no second family is chosen.`,
		};
	}
	const advertisedSet = new Set(inventory.models);
	const normalizedIndex = buildNormalizedIndex(inventory.models);
	for (const candidate of catalogueModels(catalogue, tier)) {
		if (candidate.availability !== "live") continue;
		if (!candidate.family || candidate.family === primaryFamily) continue;
		const hostId = matchAdvertisedModel(
			candidate,
			advertisedSet,
			normalizedIndex,
		);
		if (hostId) {
			return {
				primary,
				otherFamily: { tier, model: hostId, availability: "live" },
				reason: `${hostId} is a live ${tier} model from a different family than ${primary.model}.`,
			};
		}
	}
	if (tier !== "fast") {
		const patternOther = resolvePatternSubset(
			catalogue,
			tier,
			inventory.models,
			(classified) => classified.family !== primaryFamily,
		);
		if (patternOther) {
			return {
				primary,
				otherFamily: { tier, model: patternOther, availability: "live" },
				reason: `${patternOther} is a live ${tier} model from a different family than ${primary.model}.`,
			};
		}
		if (tier === "standard") {
			for (const candidate of catalogueModels(catalogue, "frontier")) {
				if (candidate.availability !== "live") continue;
				if (!candidate.family || candidate.family === primaryFamily) continue;
				const hostId = matchAdvertisedModel(
					candidate,
					advertisedSet,
					normalizedIndex,
				);
				if (hostId) {
					return {
						primary,
						otherFamily: { tier, model: hostId, availability: "live" },
						reason: `${hostId} is a live ${tier} model from a different family than ${primary.model}.`,
					};
				}
			}
		}
	}
	return {
		primary,
		otherFamily: null,
		reason: `Only one ${tier} model family is available, so every lens uses ${primary.model}.`,
	};
}

function parseFlagValue(
	args: readonly string[],
	flag: string,
): string | undefined {
	const index = args.indexOf(flag);
	if (index < 0) return undefined;
	const value = args[index + 1];
	if (!value || value.startsWith("--")) {
		throw new Error(`${flag} requires a value`);
	}
	return value;
}

if (import.meta.main) {
	try {
		const [command, ...rest] = process.argv.slice(2);
		const cliHost = parseFlagValue(rest, "--host");
		if (cliHost !== undefined) HostId.parse(cliHost);
		const cliPreferFamily = parseFlagValue(rest, "--prefer-family");
		const envPreferFamily =
			process.env.PREFERRED_MODEL_FAMILY?.trim() || undefined;
		const preferFamily =
			cliPreferFamily !== undefined
				? ModelFamily.parse(cliPreferFamily)
				: envPreferFamily !== undefined
					? ModelFamily.parse(envPreferFamily)
					: undefined;

		if (!command) {
			console.log(JSON.stringify(await loadModelCatalogue()));
		} else if (command === "resolve" && rest[0] && rest[1]) {
			const [tierArg, inventoryFile, ...flags] = rest;
			const host = await resolveHostFromManifest({ host: cliHost });
			const resolvedFile = resolveInventoryFilePath(inventoryFile, host);
			const catalogue = await loadModelCatalogue();
			const tier = z.enum(["fast", "standard", "frontier"]).parse(tierArg);
			const inventory = ModelInventory.parse(
				await Bun.file(resolvedFile).json(),
			);
			const loadedOverrides = await loadModelOverridesNear(resolvedFile, host);
			console.log(
				JSON.stringify(
					resolveAvailableModel(catalogue, tier, inventory, {
						allowEvaluationOnly: flags.includes("--evaluation"),
						preferFamily,
						overrides: loadedOverrides?.overrides,
						envOverrides: envModelOverrides(),
					}),
				),
			);
		} else if (command === "second-family" && rest[0] && rest[1]) {
			const [tierArg, inventoryFile] = rest;
			const host = await resolveHostFromManifest({ host: cliHost });
			const resolvedFile = resolveInventoryFilePath(inventoryFile, host);
			const tier = z.enum(["fast", "standard", "frontier"]).parse(tierArg);
			const inventory = ModelInventory.parse(
				await Bun.file(resolvedFile).json(),
			);
			const loadedOverrides = await loadModelOverridesNear(resolvedFile, host);
			console.log(
				JSON.stringify(
					resolveSecondFamily(await loadModelCatalogue(), tier, inventory, {
						preferFamily,
						overrides: loadedOverrides?.overrides,
						envOverrides: envModelOverrides(),
					}),
				),
			);
		} else if (command === "map" && rest[0] && rest[1]) {
			const [tierArg, modelId, maybeRoot] = rest;
			if (tierArg === "fast") {
				throw new Error(
					"fast tier models cannot be mapped directly; use register-fast and fast-dispatch.ts promote --approve",
				);
			}
			const tier = z.enum(["frontier", "standard"]).parse(tierArg);
			const repositoryRoot =
				maybeRoot && !maybeRoot.startsWith("--") ? maybeRoot : process.cwd();
			const host = await resolveHostFromManifest({ host: cliHost });
			const result = await mapModelOverride(repositoryRoot, tier, modelId, {
				host,
			});
			console.log(
				JSON.stringify({
					path: result.path,
					tier,
					models: result.overrides.tiers[tier] ?? [],
				}),
			);
		} else if (command === "unmap" && rest[0] && rest[1]) {
			const [tierArg, modelId, maybeRoot] = rest;
			const tier = z.enum(["frontier", "standard"]).parse(tierArg);
			const repositoryRoot =
				maybeRoot && !maybeRoot.startsWith("--") ? maybeRoot : process.cwd();
			const host = await resolveHostFromManifest({ host: cliHost });
			const result = await unmapModelOverride(repositoryRoot, tier, modelId, {
				host,
			});
			console.log(
				JSON.stringify({
					path: result?.path ?? null,
					tier,
					models: result?.overrides.tiers[tier] ?? [],
				}),
			);
		} else if (command === "write" && rest[0] && rest[1]) {
			const [repositoryRoot, inventoryFile] = rest;
			const host = await resolveHostFromManifest({ host: cliHost });
			const path = await writeModelInventory(
				repositoryRoot,
				ModelInventory.parse(await Bun.file(inventoryFile).json()),
				host,
			);
			console.log(path);
		} else if (command === "read" && rest[0]) {
			const [repositoryRoot] = rest;
			const host = await resolveHostFromManifest({ host: cliHost });
			const loaded = await loadModelInventory(repositoryRoot, host);
			if (!loaded) process.exit(1);
			console.log(JSON.stringify(loaded.inventory, null, 2));
		} else if (command === "register-fast" && rest[0]) {
			const [candidateModel, cataloguePath] = rest;
			const path = cataloguePath ?? CATALOGUE_PATH;
			const catalogue = await loadModelCatalogue(path);
			const next = registerFastCatalogueCandidate(catalogue, candidateModel);
			await writeModelCatalogue(next, path);
			console.log(
				JSON.stringify({
					id: candidateModel,
					availability: next.tiers.fast.candidates.find(
						(item) => item.id === candidateModel,
					)?.availability,
				}),
			);
		} else {
			console.error(
				"usage: model-catalogue [resolve <fast|standard|frontier> <inventory.json> [--evaluation] [--host <id>] [--prefer-family <family>] | second-family <fast|standard|frontier> <inventory.json> [--host <id>] [--prefer-family <family>] | map <frontier|standard> <model-id> [repository-root] [--host <id>] | unmap <frontier|standard> <model-id> [repository-root] [--host <id>] | write <repository-root> <inventory.json> [--host <id>] | read <repository-root> [--host <id>] | register-fast <id> [catalogue.json]]",
			);
			process.exit(2);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
