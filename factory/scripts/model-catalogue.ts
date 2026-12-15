import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { resolveHostFromManifest } from "./mcp-inventory";
import { HostId } from "./runtime-manifest";
import type { ModelTier } from "./task-profile";

export const MODEL_INVENTORY_PATH = ".delivery/routing/model-inventory.json";
export const ModelFamily = HostId;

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

function matchAdvertisedModel(
	candidate: ModelCandidate,
	advertisedSet: ReadonlySet<string>,
): string | undefined {
	if (advertisedSet.has(candidate.id)) return candidate.id;
	return candidate.aliases.find((alias) => advertisedSet.has(alias));
}

export function resolveAvailableModel(
	catalogue: ModelCatalogue,
	tier: ModelTier,
	inventory: ModelInventory,
	options: { allowEvaluationOnly?: boolean; preferFamily?: string } = {},
): ResolvedModel {
	const advertisedSet = new Set(inventory.models);
	const candidates = rankTierCandidates(catalogue, tier, {
		preferFamily: options.preferFamily,
	});
	const selected = candidates
		.map((candidate) => {
			const hostId = matchAdvertisedModel(candidate, advertisedSet);
			return hostId ? { candidate, hostId } : undefined;
		})
		.find(
			(
				match,
			): match is {
				candidate: ModelCandidate;
				hostId: string;
			} =>
				match !== undefined &&
				(match.candidate.availability === "live" ||
					options.allowEvaluationOnly === true),
		);
	if (!selected) {
		const availableCandidates = candidates
			.filter(
				(candidate) =>
					advertisedSet.has(candidate.id) ||
					candidate.aliases.some((alias) => advertisedSet.has(alias)),
			)
			.map((candidate) => candidate.id);
		const detail =
			availableCandidates.length > 0
				? `matching models are evaluation-only: ${availableCandidates.join(", ")}`
				: `advertised models do not include: ${candidates.map((candidate) => candidate.id).join(", ")}`;
		throw new Error(`no live ${tier} model is available; ${detail}`);
	}
	return {
		tier,
		model: selected.hostId,
		availability: selected.candidate.availability,
	};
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
	return catalogueModels(catalogue, tier).find(
		(candidate) =>
			candidate.id === hostId || candidate.aliases.includes(hostId),
	)?.family;
}

// The first live, advertised model at the tier whose family differs from the
// tier's usual model, for one review seat. None when either family is unknown.
export function resolveSecondFamily(
	catalogue: ModelCatalogue,
	tier: ModelTier,
	inventory: ModelInventory,
	options: { preferFamily?: string } = {},
): SecondFamily {
	const primary = resolveAvailableModel(catalogue, tier, inventory, {
		preferFamily: options.preferFamily,
	});
	const primaryFamily = familyOf(catalogue, tier, primary.model);
	if (!primaryFamily) {
		return {
			primary,
			otherFamily: null,
			reason: `The ${tier} model ${primary.model} has no family recorded, so no second family is chosen.`,
		};
	}
	const advertisedSet = new Set(inventory.models);
	for (const candidate of catalogueModels(catalogue, tier)) {
		if (candidate.availability !== "live") continue;
		if (!candidate.family || candidate.family === primaryFamily) continue;
		const hostId = matchAdvertisedModel(candidate, advertisedSet);
		if (hostId) {
			return {
				primary,
				otherFamily: { tier, model: hostId, availability: "live" },
				reason: `${hostId} is a live ${tier} model from a different family than ${primary.model}.`,
			};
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
			console.log(
				JSON.stringify(
					resolveAvailableModel(catalogue, tier, inventory, {
						allowEvaluationOnly: flags.includes("--evaluation"),
						preferFamily,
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
			console.log(
				JSON.stringify(
					resolveSecondFamily(await loadModelCatalogue(), tier, inventory, {
						preferFamily,
					}),
				),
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
				"usage: model-catalogue [resolve <fast|standard|frontier> <inventory.json> [--evaluation] [--host <id>] [--prefer-family <family>] | second-family <fast|standard|frontier> <inventory.json> [--host <id>] [--prefer-family <family>] | write <repository-root> <inventory.json> [--host <id>] | read <repository-root> [--host <id>] | register-fast <id> [catalogue.json]]",
			);
			process.exit(2);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
