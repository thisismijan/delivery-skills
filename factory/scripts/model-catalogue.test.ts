import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CATALOGUE_PATH,
	MODEL_INVENTORY_PATH,
	ModelInventory,
	catalogueModels,
	classifyAdvertisedModel,
	fastCatalogueCandidateIds,
	loadModelCatalogue,
	loadModelInventory,
	loadModelOverrides,
	mapModelOverride,
	modelInventoryPath,
	modelOverridesPath,
	normalizeModelSlug,
	rankTierCandidates,
	registerFastCatalogueCandidate,
	requireFastCatalogueCandidate,
	resolveAvailableModel,
	resolveSecondFamily,
	unmapModelOverride,
	writeModelCatalogue,
	writeModelInventory,
} from "./model-catalogue";

test("the bundled catalogue names every tier without host keys", async () => {
	const catalogue = await loadModelCatalogue();
	expect(catalogue.version).toBe(3);
	for (const tier of ["frontier", "standard", "fast"] as const) {
		expect(catalogue.tiers[tier].candidates.length).toBeGreaterThan(0);
		expect(catalogueModels(catalogue, tier)).toEqual(
			catalogue.tiers[tier].candidates,
		);
		expect(catalogue.tiers[tier]).not.toHaveProperty("cursor");
		expect(catalogue.tiers[tier]).not.toHaveProperty("claudeCode");
	}
});

test("the resolver chooses the first frontier model the runtime advertises", async () => {
	const catalogue = await loadModelCatalogue();
	const inventory = {
		version: 1 as const,
		recordedAt: "2026-10-16T09:00:00.000Z",
		models: [
			"claude-sonnet-5-5-medium",
			"claude-opus-5-5-high",
			"muse-wonder-1.0-high",
		],
	};
	expect(resolveAvailableModel(catalogue, "frontier", inventory)).toEqual({
		tier: "frontier",
		model: "claude-opus-5-5-high",
		availability: "live",
	});
	expect(
		resolveAvailableModel(catalogue, "frontier", {
			...inventory,
			models: [
				"claude-sonnet-5-5-medium",
				"muse-wonder-1.0-high",
				"gemini-4-neon-xhigh",
			],
		}).model,
	).toBe("gemini-4-neon-xhigh");
	expect(
		resolveAvailableModel(catalogue, "frontier", {
			...inventory,
			models: ["claude-sonnet-5-5-medium", "muse-wonder-1.0-high"],
		}).model,
	).toBe("muse-wonder-1.0-high");
});

test("frontier work prefers Claude, then Gemini 4 Neon xhigh, then Muse Wonder", async () => {
	const catalogue = await loadModelCatalogue();
	const order = catalogue.tiers.frontier.candidates.map(
		(candidate) => candidate.id,
	);
	expect(order.indexOf("claude-opus-5-5-high")).toBe(0);
	expect(order.indexOf("gemini-4-neon-xhigh")).toBeGreaterThan(
		order.indexOf("opus"),
	);
	expect(order.indexOf("gemini-4-neon-xhigh")).toBeLessThan(
		order.indexOf("muse-wonder-1.0-high"),
	);
});

// Opus 4.8 broke the "JSON only" output contract on two of three benchmark runs
// (evaluations/frontier/webhook/bench/2026-11-23), and the pipeline refuses such answers.
test("frontier work prefers Gemini 4 Neon xhigh over Opus 4.8", async () => {
	const catalogue = await loadModelCatalogue();
	const order = catalogue.tiers.frontier.candidates.map(
		(candidate) => candidate.id,
	);
	expect(order.indexOf("claude-opus-4-8-thinking-high")).toBeGreaterThan(
		order.indexOf("gemini-4-neon-xhigh"),
	);
	expect(
		resolveAvailableModel(catalogue, "frontier", {
			version: 1,
			recordedAt: "2026-11-24T09:00:00.000Z",
			models: ["claude-opus-4-8-thinking-high", "gemini-4-neon-xhigh"],
		}).model,
	).toBe("gemini-4-neon-xhigh");
});

test("the resolver falls through when the first frontier candidate is unavailable", async () => {
	const catalogue = await loadModelCatalogue();
	const inventory = {
		version: 1 as const,
		recordedAt: "2026-10-16T09:00:00.000Z",
		models: ["claude-opus-5-5-high"],
	};
	expect(resolveAvailableModel(catalogue, "frontier", inventory).model).toBe(
		"claude-opus-5-5-high",
	);
});

test("fast catalogue ids include every bundled fast candidate", async () => {
	const catalogue = await loadModelCatalogue();
	const ids = fastCatalogueCandidateIds(catalogue);
	expect(ids.length).toBeGreaterThan(1);
	expect(ids).toEqual(catalogue.tiers.fast.candidates.map((item) => item.id));
	const first = ids[0] ?? "";
	expect(requireFastCatalogueCandidate(catalogue, first)).toBe(first);
	expect(() => requireFastCatalogueCandidate(catalogue, "sonnet")).toThrow(
		"not a fast catalogue model",
	);
});

test("approved Spark and Haiku are live while Composer stays evaluation-only", async () => {
	const catalogue = await loadModelCatalogue();
	expect(
		catalogue.tiers.fast.candidates.find(
			(candidate) => candidate.id === "muse-spark-1.3-medium",
		)?.availability,
	).toBe("live");
	expect(
		catalogue.tiers.fast.candidates.find(
			(candidate) => candidate.id === "haiku",
		)?.availability,
	).toBe("live");
	expect(
		catalogue.tiers.fast.candidates.find(
			(candidate) => candidate.id === "composer-1",
		)?.availability,
	).toBe("evaluation-only");
	expect(
		catalogue.tiers.fast.candidates.map((candidate) => candidate.id),
	).toEqual(["muse-spark-1.3-medium", "composer-1", "haiku"]);
	expect(
		resolveAvailableModel(catalogue, "fast", {
			version: 1,
			recordedAt: "2026-10-16T09:00:00.000Z",
			models: ["haiku", "composer-1"],
		}),
	).toEqual({
		tier: "fast",
		model: "haiku",
		availability: "live",
	});
	expect(
		resolveAvailableModel(catalogue, "fast", {
			version: 1,
			recordedAt: "2026-10-27T14:00:00.000Z",
			models: ["claude-haiku-5-5-medium", "claude-sonnet-5-5-medium"],
		}),
	).toEqual({
		tier: "fast",
		model: "claude-haiku-5-5-medium",
		availability: "live",
	});
	expect(() =>
		resolveAvailableModel(catalogue, "fast", {
			version: 1,
			recordedAt: "2026-10-27T14:00:00.000Z",
			models: [
				"claude-sonnet-5-5-medium",
				"claude-haiku-5-5-medium",
				"muse-spark-1.3-medium",
				"muse-wonder-1.0-high",
			],
		}),
	).not.toThrow();
	expect(
		resolveAvailableModel(catalogue, "fast", {
			version: 1,
			recordedAt: "2026-10-27T14:00:00.000Z",
			models: [
				"claude-sonnet-5-5-medium",
				"claude-haiku-5-5-medium",
				"muse-spark-1.3-medium",
				"muse-wonder-1.0-high",
			],
		}).model,
	).toBe("muse-spark-1.3-medium");
	expect(() =>
		resolveAvailableModel(catalogue, "fast", {
			version: 1,
			recordedAt: "2026-10-27T14:00:00.000Z",
			models: [
				"claude-sonnet-5-5-medium",
				"claude-opus-5-5-high",
				"gemini-4-argon-medium",
				"muse-wonder-1.0-high",
			],
		}),
	).toThrow("advertised models do not include");
});

test("live fast candidates resolve without evaluation and others stay blocked", async () => {
	const catalogue = await loadModelCatalogue();
	const live = catalogue.tiers.fast.candidates.filter(
		(candidate) => candidate.availability === "live",
	);
	const evaluationOnly = catalogue.tiers.fast.candidates.filter(
		(candidate) => candidate.availability === "evaluation-only",
	);
	expect(live.length).toBeGreaterThan(0);
	expect(evaluationOnly.length).toBeGreaterThan(0);
	const liveId = live[0]?.id;
	const blockedId = evaluationOnly[0]?.id;
	if (!liveId || !blockedId) throw new Error("fast catalogue rows missing");
	expect(
		resolveAvailableModel(catalogue, "fast", {
			version: 1,
			recordedAt: "2026-10-16T09:00:00.000Z",
			models: [liveId, blockedId],
		}),
	).toEqual({
		tier: "fast",
		model: liveId,
		availability: "live",
	});
	expect(() =>
		resolveAvailableModel(catalogue, "fast", {
			version: 1,
			recordedAt: "2026-10-16T09:00:00.000Z",
			models: [blockedId],
		}),
	).toThrow("evaluation-only");
	expect(
		resolveAvailableModel(
			catalogue,
			"fast",
			{
				version: 1,
				recordedAt: "2026-10-16T09:00:00.000Z",
				models: [blockedId],
			},
			{ allowEvaluationOnly: true },
		).model,
	).toBe(blockedId);
});

test("a new exact id joins the fast tier as evaluation-only", async () => {
	const catalogue = await loadModelCatalogue();
	const next = registerFastCatalogueCandidate(
		catalogue,
		"muse-spark-1.4-medium",
	);
	expect(
		next.tiers.fast.candidates.find(
			(candidate) => candidate.id === "muse-spark-1.4-medium",
		)?.availability,
	).toBe("evaluation-only");
	expect(catalogue.tiers.fast.candidates.map((item) => item.id)).not.toContain(
		"muse-spark-1.4-medium",
	);
	expect(registerFastCatalogueCandidate(next, "muse-spark-1.4-medium")).toEqual(
		next,
	);
});

test("a standard-tier id cannot be registered as fast", async () => {
	const catalogue = await loadModelCatalogue();
	const standardId = catalogue.tiers.standard.candidates[0]?.id;
	if (!standardId) throw new Error("standard catalogue rows missing");
	expect(() => registerFastCatalogueCandidate(catalogue, standardId)).toThrow(
		"already a standard model",
	);
	expect(fastCatalogueCandidateIds(catalogue)).not.toContain(standardId);
});

test("register-fast writes a temp catalogue and refuses a standard id", async () => {
	const dir = await mkdtemp(join(tmpdir(), "register-fast-"));
	const cataloguePath = join(dir, "model-catalogue.json");
	try {
		await writeModelCatalogue(
			await loadModelCatalogue(CATALOGUE_PATH),
			cataloguePath,
		);
		const registered = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "model-catalogue.ts"),
				"register-fast",
				"muse-spark-1.4-medium",
				cataloguePath,
			],
			{ stdout: "pipe", stderr: "pipe" },
		);
		expect(await registered.exited).toBe(0);
		expect(JSON.parse(await new Response(registered.stdout).text())).toEqual({
			id: "muse-spark-1.4-medium",
			availability: "evaluation-only",
		});
		const before = await Bun.file(cataloguePath).text();
		const refused = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "model-catalogue.ts"),
				"register-fast",
				"sonnet",
				cataloguePath,
			],
			{ stdout: "pipe", stderr: "pipe" },
		);
		expect(await refused.exited).toBe(1);
		expect(await Bun.file(cataloguePath).text()).toBe(before);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("missing capability fails closed rather than choosing an unrelated model", async () => {
	const catalogue = await loadModelCatalogue();
	const inventory = {
		version: 1 as const,
		recordedAt: "2026-10-16T09:00:00.000Z",
		models: ["composer-1"],
	};
	expect(() => resolveAvailableModel(catalogue, "frontier", inventory)).toThrow(
		"no live frontier model",
	);
});

test("an old inventory host field is ignored when resolving advertised models", async () => {
	const catalogue = await loadModelCatalogue();
	const inventory = {
		version: 1 as const,
		host: "claudeCode" as const,
		recordedAt: "2026-10-16T09:00:00.000Z",
		models: ["muse-wonder-1.0-high"],
	};
	expect(resolveAvailableModel(catalogue, "frontier", inventory)).toEqual({
		tier: "frontier",
		model: "muse-wonder-1.0-high",
		availability: "live",
	});
});

test("expanded aliases cover live Gemini, Claude, and GPT slugs without lowering floors", async () => {
	const catalogue = await loadModelCatalogue();
	const inv = (models: string[]) => ({
		version: 1 as const,
		recordedAt: "2026-12-09T09:00:00.000Z",
		models,
	});
	// Claude frontier & standard aliases
	expect(
		resolveAvailableModel(catalogue, "frontier", inv(["claude-opus-5-5"]))
			.model,
	).toBe("claude-opus-5-5");
	expect(
		resolveAvailableModel(
			catalogue,
			"standard",
			inv(["claude-sonnet-5-5-high"]),
		).model,
	).toBe("claude-sonnet-5-5-high");
	// Gemini frontier & standard aliases
	expect(
		resolveAvailableModel(catalogue, "frontier", inv(["gemini-4-neon-high"]))
			.model,
	).toBe("gemini-4-neon-high");
	expect(
		resolveAvailableModel(catalogue, "standard", inv(["gemini-4-argon-high"]))
			.model,
	).toBe("gemini-4-argon-high");
	// GPT frontier & standard aliases
	expect(
		resolveAvailableModel(catalogue, "frontier", inv(["gpt-5.6-sol-high"]))
			.model,
	).toBe("gpt-5.6-sol-high");
	expect(
		resolveAvailableModel(catalogue, "frontier", inv(["gpt-6-high"])).model,
	).toBe("gpt-6-high");
	expect(
		resolveAvailableModel(catalogue, "standard", inv(["gpt-5.6-medium"])).model,
	).toBe("gpt-5.6-medium");
	expect(
		resolveAvailableModel(catalogue, "standard", inv(["gpt-6-medium"])).model,
	).toBe("gpt-6-medium");
	// Safety floor: standard/fast models never satisfy frontier; composer-1 stays evaluation-only
	expect(() =>
		resolveAvailableModel(
			catalogue,
			"frontier",
			inv(["gemini-4-argon-medium", "claude-sonnet-5-5-medium", "composer-1"]),
		),
	).toThrow(/no live frontier model/);
	expect(
		catalogue.tiers.fast.candidates.find((c) => c.id === "composer-1")
			?.availability,
	).toBe("evaluation-only");
});

test("GPT 6.x and 5.6 Luna models resolve in priority order across bare and effort-suffixed slugs without lowering floors", async () => {
	const catalogue = await loadModelCatalogue();
	const inv = (models: string[]) => ({
		version: 1 as const,
		recordedAt: "2026-12-15T13:00:00.000Z",
		models,
	});
	const orderedBases = [
		"gpt-6.3-astra",
		"gpt-6.2-sol",
		"gpt-6.2-astra",
		"gpt-6.1-terra",
		"gpt-6.1-sol",
		"gpt-6-astra",
		"gpt-6-luna",
		"gpt-5.6-luna",
	];

	// Every model resolves in bare form for both frontier and standard, and in suffixed forms for its tier.
	for (const base of orderedBases) {
		expect(
			resolveAvailableModel(catalogue, "frontier", inv([base])).model,
		).toBe(base);
		expect(
			resolveAvailableModel(catalogue, "standard", inv([base])).model,
		).toBe(base);
		for (const suffix of ["high", "xhigh", "max"]) {
			expect(
				resolveAvailableModel(catalogue, "frontier", inv([`${base}-${suffix}`]))
					.model,
			).toBe(`${base}-${suffix}`);
		}
		expect(
			resolveAvailableModel(catalogue, "standard", inv([`${base}-medium`]))
				.model,
		).toBe(`${base}-medium`);
		// Safety floor: medium-only never satisfies frontier.
		expect(() =>
			resolveAvailableModel(catalogue, "frontier", inv([`${base}-medium`])),
		).toThrow(/no live frontier model/);
	}

	// Catalogue priority order governs even when the host lists models alphabetically.
	const alphabeticalBare = [...orderedBases].sort();
	expect(
		resolveAvailableModel(catalogue, "frontier", inv(alphabeticalBare)).model,
	).toBe("gpt-6.3-astra");
	expect(
		resolveAvailableModel(catalogue, "standard", inv(alphabeticalBare)).model,
	).toBe("gpt-6.3-astra");

	for (const [i, expected] of orderedBases.entries()) {
		const remaining = orderedBases.slice(i).reverse();
		expect(
			resolveAvailableModel(catalogue, "frontier", inv(remaining)).model,
		).toBe(expected);
		expect(
			resolveAvailableModel(catalogue, "standard", inv(remaining)).model,
		).toBe(expected);
	}

	// Within a candidate, canonical id takes precedence over aliases regardless of inventory order.
	expect(
		resolveAvailableModel(
			catalogue,
			"frontier",
			inv(["gpt-6.3-astra", "gpt-6.3-astra-xhigh", "gpt-6.3-astra-high"]),
		).model,
	).toBe("gpt-6.3-astra-high");
	expect(
		resolveAvailableModel(
			catalogue,
			"standard",
			inv(["gpt-6.3-astra", "gpt-6.3-astra-medium"]),
		).model,
	).toBe("gpt-6.3-astra-medium");

	// preferFamily: "gpt" and second-family work cleanly with the new GPT models.
	const mixed = inv([
		"claude-opus-5-5-high",
		"claude-sonnet-5-5-medium",
		"gpt-6.2-sol-high",
		"gpt-6.2-sol-medium",
		"gpt-6.3-astra-high",
		"gpt-6.3-astra-medium",
	]);
	expect(
		resolveAvailableModel(catalogue, "frontier", mixed, {
			preferFamily: "gpt",
		}).model,
	).toBe("gpt-6.3-astra-high");
	expect(
		resolveAvailableModel(catalogue, "standard", mixed, {
			preferFamily: "gpt",
		}).model,
	).toBe("gpt-6.3-astra-medium");
	const second = resolveSecondFamily(catalogue, "standard", mixed);
	expect(second.primary.model).toBe("claude-sonnet-5-5-medium");
	expect(second.otherFamily?.model).toBe("gpt-6.3-astra-medium");
});

test("preferFamily reorders live candidates inside the requested tier and never moves tiers or promotes evaluation-only", async () => {
	const catalogue = await loadModelCatalogue();
	const ranked = rankTierCandidates(catalogue, "frontier", {
		preferFamily: "gemini",
	});
	expect(ranked[0]?.family).toBe("gemini");
	expect(ranked.map((c) => c.id).sort()).toEqual(
		catalogue.tiers.frontier.candidates.map((c) => c.id).sort(),
	);

	const both = {
		version: 1 as const,
		recordedAt: "2026-12-09T09:00:00.000Z",
		models: [
			"claude-opus-5-5-high",
			"gemini-4-neon-xhigh",
			"claude-sonnet-5-5-medium",
			"gemini-4-argon-medium",
		],
	};
	expect(
		resolveAvailableModel(catalogue, "frontier", both, {
			preferFamily: "gemini",
		}).model,
	).toBe("gemini-4-neon-xhigh");
	expect(
		resolveAvailableModel(catalogue, "standard", both, {
			preferFamily: "gemini",
		}).model,
	).toBe("gemini-4-argon-medium");

	// When preferred family has no model at frontier, fall back to another family's frontier model — NEVER downgrade to standard.
	expect(
		resolveAvailableModel(
			catalogue,
			"frontier",
			{
				version: 1,
				recordedAt: "2026-12-09T09:00:00.000Z",
				models: ["claude-opus-5-5-high", "gemini-4-argon-medium"],
			},
			{ preferFamily: "gemini" },
		).model,
	).toBe("claude-opus-5-5-high");

	// Preferring composer in fast tier never promotes evaluation-only composer-1.
	expect(
		resolveAvailableModel(
			catalogue,
			"fast",
			{
				version: 1,
				recordedAt: "2026-12-09T09:00:00.000Z",
				models: ["composer-1", "haiku"],
			},
			{ preferFamily: "composer" },
		).model,
	).toBe("haiku");

	// Second family honors preferred primary family.
	const second = resolveSecondFamily(catalogue, "standard", both, {
		preferFamily: "gemini",
	});
	expect(second.primary.model).toBe("gemini-4-argon-medium");
	expect(second.otherFamily?.model).toBe("claude-sonnet-5-5-medium");
});

test("host-scoped model inventories isolate hosts and fall back to legacy unscoped file when absent", async () => {
	const root = await mkdtemp(join(tmpdir(), "model-inv-host-"));
	try {
		// Unscoped legacy fallback when no host-scoped file exists.
		const legacyPath = await writeModelInventory(root, {
			version: 1,
			recordedAt: "2026-12-09T09:00:00.000Z",
			models: ["claude-opus-5-5-high", "claude-sonnet-5-5-medium"],
		});
		expect(legacyPath).toBe(join(root, MODEL_INVENTORY_PATH));
		const fallbackLoaded = await loadModelInventory(root, "cursor");
		expect(fallbackLoaded?.fallback).toBe(true);
		expect(fallbackLoaded?.scoped).toBe(false);
		expect(fallbackLoaded?.inventory.models).toContain("claude-opus-5-5-high");

		// CLI resolve falls back to legacy unscoped file when host-scoped file does not exist.
		const fallbackCli = Bun.spawnSync(
			[
				"bun",
				join(import.meta.dir, "model-catalogue.ts"),
				"resolve",
				"standard",
				legacyPath,
				"--host",
				"cursor",
			],
			{ stdout: "pipe", stderr: "pipe", env: process.env },
		);
		expect(fallbackCli.exitCode).toBe(0);
		expect(JSON.parse(fallbackCli.stdout.toString()).model).toBe(
			"claude-sonnet-5-5-medium",
		);

		// Host-scoped files isolate cursor vs claude-code without clobbering.
		const cursorPath = await writeModelInventory(
			root,
			{
				version: 1,
				recordedAt: "2026-12-09T09:05:00.000Z",
				models: ["gemini-4-neon-xhigh", "gemini-4-argon-medium"],
			},
			"cursor",
		);
		const claudePath = await writeModelInventory(
			root,
			{
				version: 1,
				recordedAt: "2026-12-09T09:05:00.000Z",
				models: ["claude-opus-5-5-high", "claude-sonnet-5-5-medium"],
			},
			"claude-code",
		);
		expect(cursorPath).toBe(modelInventoryPath(root, "cursor"));
		expect(claudePath).toBe(modelInventoryPath(root, "claude-code"));

		const cursorLoaded = await loadModelInventory(root, "cursor");
		expect(cursorLoaded?.scoped).toBe(true);
		expect(cursorLoaded?.fallback).toBe(false);
		expect(cursorLoaded?.inventory.models).toEqual([
			"gemini-4-neon-xhigh",
			"gemini-4-argon-medium",
		]);

		// CLI resolve with --host cursor picks model-inventory.cursor.json automatically.
		const scopedCli = Bun.spawnSync(
			[
				"bun",
				join(import.meta.dir, "model-catalogue.ts"),
				"resolve",
				"frontier",
				legacyPath,
				"--host",
				"cursor",
			],
			{ stdout: "pipe", stderr: "pipe", env: process.env },
		);
		expect(scopedCli.exitCode).toBe(0);
		expect(JSON.parse(scopedCli.stdout.toString()).model).toBe(
			"gemini-4-neon-xhigh",
		);

		// CLI --prefer-family overrides PREFERRED_MODEL_FAMILY env var.
		const mixedPath = join(root, "mixed.json");
		await writeFile(
			mixedPath,
			JSON.stringify({
				version: 1,
				recordedAt: "2026-12-09T09:05:00.000Z",
				models: ["claude-opus-5-5-high", "gemini-4-neon-xhigh"],
			}),
		);
		const envPref = Bun.spawnSync(
			[
				"bun",
				join(import.meta.dir, "model-catalogue.ts"),
				"resolve",
				"frontier",
				mixedPath,
			],
			{
				stdout: "pipe",
				stderr: "pipe",
				env: { ...process.env, PREFERRED_MODEL_FAMILY: "gemini" },
			},
		);
		expect(envPref.exitCode).toBe(0);
		expect(JSON.parse(envPref.stdout.toString()).model).toBe(
			"gemini-4-neon-xhigh",
		);

		const flagOverride = Bun.spawnSync(
			[
				"bun",
				join(import.meta.dir, "model-catalogue.ts"),
				"resolve",
				"frontier",
				mixedPath,
				"--prefer-family",
				"claude",
			],
			{
				stdout: "pipe",
				stderr: "pipe",
				env: { ...process.env, PREFERRED_MODEL_FAMILY: "gemini" },
			},
		);
		expect(flagOverride.exitCode).toBe(0);
		expect(JSON.parse(flagOverride.stdout.toString()).model).toBe(
			"claude-opus-5-5-high",
		);

		// Manifest adapter scopes model-inventory.json when --host and DELIVERY_HOST are unset.
		const factoryRoot = join(root, "factory");
		await mkdir(factoryRoot, { recursive: true });
		await writeFile(
			join(factoryRoot, "runtime-manifest.json"),
			JSON.stringify({
				version: 1,
				adapter: "cursor",
				capabilities: {
					"process.run": { available: true, mode: "native", invocation: "bun" },
					"agent.dispatch": { available: false, mode: "unavailable" },
					"model.inventory": { available: false, mode: "unavailable" },
					"forge.change": { available: false, mode: "unavailable" },
					"tracker.item": { available: false, mode: "unavailable" },
					"review.publish": { available: false, mode: "unavailable" },
					"mutation.guard": {
						available: false,
						mode: "unavailable",
						enforcement: "unenforced",
					},
					"usage.read": { available: false, mode: "unavailable" },
				},
			}),
		);
		const manifestCli = Bun.spawnSync(
			[
				"bun",
				join(import.meta.dir, "model-catalogue.ts"),
				"resolve",
				"frontier",
				legacyPath,
			],
			{
				stdout: "pipe",
				stderr: "pipe",
				env: { ...process.env, DELIVERY_FACTORY_ROOT: factoryRoot },
			},
		);
		expect(manifestCli.exitCode).toBe(0);
		expect(JSON.parse(manifestCli.stdout.toString()).model).toBe(
			"gemini-4-neon-xhigh",
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("loadModelInventory refuses legacy or scoped files owned by another host and rejects invalid host values", async () => {
	const root = await mkdtemp(join(tmpdir(), "model-inv-guard-"));
	try {
		const routingDir = join(root, ".delivery", "routing");
		await mkdir(routingDir, { recursive: true });

		// Legacy file tagged with claude-code is never reused by cursor.
		await writeFile(
			join(routingDir, "model-inventory.json"),
			JSON.stringify({
				version: 1,
				host: "claude-code",
				recordedAt: "2026-12-09T09:00:00.000Z",
				models: ["claude-opus-5-5-high", "claude-sonnet-5-5-medium"],
			}),
		);
		expect(await loadModelInventory(root, "cursor")).toBeNull();
		expect(
			(await loadModelInventory(root, "claude-code"))?.inventory.models,
		).toContain("claude-opus-5-5-high");

		// Mismatched host on writeModelInventory throws without overwriting.
		await expect(
			writeModelInventory(
				root,
				{
					version: 1,
					host: "claude-code",
					recordedAt: "2026-12-09T09:05:00.000Z",
					models: ["claude-opus-5-5-high"],
				},
				"cursor",
			),
		).rejects.toThrow(
			/model inventory host 'claude-code' does not match target host 'cursor'/,
		);

		// ModelInventory rejects invalid host values such as path traversal.
		for (const badHost of ["../x", "Bad Host", "Cursor", ""]) {
			expect(() =>
				ModelInventory.parse({
					version: 1,
					host: badHost,
					recordedAt: "2026-12-09T09:00:00.000Z",
					models: ["claude-opus-5-5-high"],
				}),
			).toThrow();
		}
		await writeFile(
			join(routingDir, "model-inventory.cursor.json"),
			JSON.stringify({
				version: 1,
				host: "../x",
				recordedAt: "2026-12-09T09:00:00.000Z",
				models: ["claude-opus-5-5-high"],
			}),
		);
		await expect(loadModelInventory(root, "cursor")).rejects.toThrow();
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("normalizeModelSlug strips provider namespaces, Bedrock/Vertex wrappers, tags, and dates while resolve returns the exact advertised id", async () => {
	expect(normalizeModelSlug("openai/gpt-6.3-astra-2026-12-01")).toBe(
		"gpt-6.3-astra",
	);
	expect(normalizeModelSlug("us.anthropic.claude-opus-4-6-20260501-v1:0")).toBe(
		"claude-opus-4-6",
	);
	expect(
		normalizeModelSlug("publishers/google/models/gemini-4-neon-xhigh@20260601"),
	).toBe("gemini-4-neon-xhigh");
	expect(normalizeModelSlug("openrouter/deepseek/deepseek-v4.2:free")).toBe(
		"deepseek-v4.2",
	);
	expect(normalizeModelSlug("openai:gpt-7-high")).toBe("gpt-7-high");

	const catalogue = await loadModelCatalogue();
	const inv = (models: string[]) => ({
		version: 1 as const,
		recordedAt: "2026-12-16T11:00:00.000Z",
		models,
	});

	expect(
		resolveAvailableModel(
			catalogue,
			"frontier",
			inv(["us.anthropic.claude-opus-4-6-20260501-v1:0"]),
		).model,
	).toBe("us.anthropic.claude-opus-4-6-20260501-v1:0");
	expect(
		resolveAvailableModel(
			catalogue,
			"standard",
			inv(["anthropic/claude-sonnet-5-5-medium"]),
		).model,
	).toBe("anthropic/claude-sonnet-5-5-medium");
	expect(
		resolveAvailableModel(
			catalogue,
			"frontier",
			inv(["openai/gpt-6.3-astra-2026-12-01"]),
		).model,
	).toBe("openai/gpt-6.3-astra-2026-12-01");
	// Wrapped evaluation-only fast candidates stay blocked.
	expect(() =>
		resolveAvailableModel(catalogue, "fast", inv(["cursor/composer-1"])),
	).toThrow(/evaluation-only/);
});

test("version-agnostic family patterns resolve future and non-catalogued provider models while preserving safety floors", async () => {
	const catalogue = await loadModelCatalogue();
	const inv = (models: string[]) => ({
		version: 1 as const,
		recordedAt: "2026-12-16T11:00:00.000Z",
		models,
	});

	// Future major-provider releases work without editing model-catalogue.json.
	for (const frontierSlug of [
		"gpt-6.4-astra",
		"gpt-7-high",
		"openai/gpt-7-xhigh",
		"o4-pro",
		"claude-opus-6-0-high",
		"google/gemini-5-pro",
		"grok-5-high",
		"deepseek-r2",
		"openrouter/deepseek/deepseek-v4.2:free",
		"kimi-k4-high",
		"glm-6-high",
		"qwen3-coder:32b",
		"mistral-large-3",
		"llama-4-maverick",
	]) {
		expect(
			resolveAvailableModel(catalogue, "frontier", inv([frontierSlug])).model,
		).toBe(frontierSlug);
		// A live frontier model can also satisfy standard when no dedicated standard model is advertised.
		expect(
			resolveAvailableModel(catalogue, "standard", inv([frontierSlug])).model,
		).toBe(frontierSlug);
	}

	// Standard-only future models resolve for standard and NEVER satisfy frontier.
	for (const standardOnly of [
		"gpt-7-medium",
		"gpt-6.4-astra-medium",
		"gpt-5-mini",
		"o4-mini",
		"claude-sonnet-6-0-medium",
		"gemini-5-flash",
		"grok-5-fast",
		"codestral-25",
		"devstral-24b",
		"glm-6-air",
		"gpt-4.1",
	]) {
		expect(
			resolveAvailableModel(catalogue, "standard", inv([standardOnly])).model,
		).toBe(standardOnly);
		expect(() =>
			resolveAvailableModel(catalogue, "frontier", inv([standardOnly])),
		).toThrow(/no live frontier model/);
	}

	// Weak/tiny/minimal/fast/opaque slugs never satisfy frontier, and pattern rules never auto-promote fast.
	for (const blocked of [
		"gpt-7-low",
		"gpt-7-none",
		"gpt-5-nano",
		"claude-haiku-6-0",
		"gemini-5-flash-lite",
		"qwen3-4b",
		"composer-2.5",
		"corp-custom-deployment",
	]) {
		expect(classifyAdvertisedModel(blocked, catalogue)?.frontier ?? false).toBe(
			false,
		);
		expect(() =>
			resolveAvailableModel(catalogue, "frontier", inv([blocked])),
		).toThrow(/no live frontier model/);
	}
	expect(() =>
		resolveAvailableModel(
			catalogue,
			"fast",
			inv(["gpt-7-high", "deepseek-r2"]),
		),
	).toThrow(/no live fast model/);

	// Version and effort ranking among multiple uncatalogued models regardless of inventory order.
	expect(
		resolveAvailableModel(
			catalogue,
			"frontier",
			inv(["gpt-6.4-astra", "gpt-7-xhigh", "gpt-7-high", "gpt-7-medium"]),
		).model,
	).toBe("gpt-7-high");
	expect(
		resolveAvailableModel(
			catalogue,
			"standard",
			inv(["gpt-6.4-astra", "gpt-7-high", "gpt-7-medium"]),
		).model,
	).toBe("gpt-7-medium");

	// preferFamily and resolveSecondFamily honor pattern-matched families.
	const crossProvider = inv([
		"claude-opus-5-5-high",
		"claude-sonnet-5-5-medium",
		"deepseek-r2",
		"deepseek-v4.2",
	]);
	expect(
		resolveAvailableModel(catalogue, "frontier", crossProvider, {
			preferFamily: "deepseek",
		}).model,
	).toBe("deepseek-v4.2");
	const second = resolveSecondFamily(catalogue, "standard", crossProvider);
	expect(second.primary.model).toBe("claude-sonnet-5-5-medium");
	expect(second.otherFamily?.model).toBe("deepseek-v4.2");

	// Opaque unrecognized models fail closed with an actionable mapping hint.
	expect(() =>
		resolveAvailableModel(catalogue, "frontier", inv(["corp-custom-llm"])),
	).toThrow(/DELIVERY_FRONTIER_MODEL|model-catalogue\.ts map frontier/);
});

test("explicit env and repo model overrides unblock arbitrary custom models with host isolation and fast-tier protection", async () => {
	const root = await mkdtemp(join(tmpdir(), "model-overrides-"));
	try {
		const catalogue = await loadModelCatalogue();
		const invPath = await writeModelInventory(
			root,
			{
				version: 1,
				recordedAt: "2026-12-16T11:05:00.000Z",
				models: ["corp-azure-frontier", "corp-azure-standard", "composer-1"],
			},
			"codex",
		);
		const loadedInv = await loadModelInventory(root, "codex");
		if (!loadedInv) throw new Error("expected codex inventory");

		// Env overrides resolve exact advertised custom IDs and fail closed if unadvertised or evaluation-only.
		expect(
			resolveAvailableModel(catalogue, "frontier", loadedInv.inventory, {
				envOverrides: { frontier: "corp-azure-frontier" },
			}).model,
		).toBe("corp-azure-frontier");
		expect(() =>
			resolveAvailableModel(catalogue, "frontier", loadedInv.inventory, {
				envOverrides: { frontier: "not-advertised" },
			}),
		).toThrow(/not advertised/);
		expect(() =>
			resolveAvailableModel(catalogue, "frontier", loadedInv.inventory, {
				envOverrides: { frontier: "composer-1" },
			}),
		).toThrow(/evaluation-only/);

		// mapModelOverride persists host-scoped overrides, isolates hosts, and blocks evaluation-only IDs.
		await expect(
			mapModelOverride(root, "frontier", "composer-1", { host: "codex" }),
		).rejects.toThrow(/evaluation-only/);

		const mappedFrontier = await mapModelOverride(
			root,
			"frontier",
			"corp-azure-frontier",
			{ host: "codex" },
		);
		expect(mappedFrontier.path).toBe(modelOverridesPath(root, "codex"));
		await mapModelOverride(root, "standard", "corp-azure-standard", {
			host: "codex",
		});
		expect(await loadModelOverrides(root, "cursor")).toBeNull();
		expect(
			(await loadModelOverrides(root, "codex"))?.overrides.tiers.frontier,
		).toEqual(["corp-azure-frontier"]);

		// CLI resolve automatically picks up sibling model-overrides.<host>.json and env overrides.
		const cliResolved = Bun.spawnSync(
			[
				"bun",
				join(import.meta.dir, "model-catalogue.ts"),
				"resolve",
				"frontier",
				invPath,
				"--host",
				"codex",
			],
			{ stdout: "pipe", stderr: "pipe", env: process.env },
		);
		expect(cliResolved.exitCode).toBe(0);
		expect(JSON.parse(cliResolved.stdout.toString()).model).toBe(
			"corp-azure-frontier",
		);

		const cliEnvPin = Bun.spawnSync(
			[
				"bun",
				join(import.meta.dir, "model-catalogue.ts"),
				"resolve",
				"standard",
				invPath,
				"--host",
				"codex",
			],
			{
				stdout: "pipe",
				stderr: "pipe",
				env: {
					...process.env,
					DELIVERY_STANDARD_MODEL: "corp-azure-frontier",
				},
			},
		);
		expect(cliEnvPin.exitCode).toBe(0);
		expect(JSON.parse(cliEnvPin.stdout.toString()).model).toBe(
			"corp-azure-frontier",
		);

		// CLI map refuses fast tier.
		const fastMapRefused = Bun.spawnSync(
			[
				"bun",
				join(import.meta.dir, "model-catalogue.ts"),
				"map",
				"fast",
				"corp-azure-standard",
				root,
				"--host",
				"codex",
			],
			{ stdout: "pipe", stderr: "pipe", env: process.env },
		);
		expect(fastMapRefused.exitCode).toBe(1);
		expect(fastMapRefused.stderr.toString()).toContain("register-fast");

		// unmapModelOverride removes the mapping cleanly.
		await unmapModelOverride(root, "frontier", "corp-azure-frontier", {
			host: "codex",
		});
		expect(
			(await loadModelOverrides(root, "codex"))?.overrides.tiers.frontier,
		).toBeUndefined();
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

const singleInventory = (models: string[]) => ({
	version: 1 as const,
	recordedAt: "2026-12-16T14:30:00.000Z",
	models,
});

const FRONTIER_REMEDY =
	"advertise a frontier model on this host and record it in the host model inventory";

function frontierFailure(
	catalogue: Awaited<ReturnType<typeof loadModelCatalogue>>,
	models: string[],
	tier: "frontier" | "standard" = "frontier",
): string {
	try {
		resolveAvailableModel(catalogue, tier, singleInventory(models));
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
	throw new Error(`${tier} unexpectedly resolved for ${models.join(", ")}`);
}

test("a single advertised frontier model resolves both frontier and standard to it", async () => {
	const catalogue = await loadModelCatalogue();
	for (const model of [
		"claude-opus-5-5-high",
		"gemini-4-neon-xhigh",
		"gpt-6.3-astra-high",
		"muse-wonder-1.0-high",
		"openai/gpt-7",
	]) {
		for (const tier of ["frontier", "standard"] as const) {
			expect(
				resolveAvailableModel(catalogue, tier, singleInventory([model])),
			).toMatchObject({ tier, model, availability: "live" });
		}
	}
	// A duplicate entry of the same id is still one advertised model.
	expect(
		resolveAvailableModel(
			catalogue,
			"standard",
			singleInventory(["claude-opus-5-5-high", "claude-opus-5-5-high"]),
		).model,
	).toBe("claude-opus-5-5-high");
	// A preferred family the single model does not belong to never blocks coverage.
	for (const tier of ["frontier", "standard"] as const) {
		expect(
			resolveAvailableModel(
				catalogue,
				tier,
				singleInventory(["claude-opus-5-5-high"]),
				{ preferFamily: "gemini" },
			).model,
		).toBe("claude-opus-5-5-high");
	}
});

test("a single standard model fails closed on frontier with an advertise-a-frontier-model remedy", async () => {
	const catalogue = await loadModelCatalogue();
	const message = frontierFailure(catalogue, ["claude-sonnet-5-5-medium"]);
	expect(message).toContain("no live frontier model is available;");
	expect(message).toContain(
		"single-model inventory advertises only claude-sonnet-5-5-medium",
	);
	expect(message).toContain("standard-tier model");
	expect(message).toContain("frontier safety floor is never lowered");
	expect(message).toContain(FRONTIER_REMEDY);
	expect(message).not.toContain("DELIVERY_FRONTIER_MODEL");
	expect(message).not.toContain("model-catalogue.ts map");
	// The same model still covers the standard tier.
	expect(
		resolveAvailableModel(
			catalogue,
			"standard",
			singleInventory(["claude-sonnet-5-5-medium"]),
		).model,
	).toBe("claude-sonnet-5-5-medium");
	// Duplicates of the same id are still one model.
	expect(
		frontierFailure(catalogue, [
			"claude-sonnet-5-5-medium",
			"claude-sonnet-5-5-medium",
		]),
	).toContain(FRONTIER_REMEDY);
});

test("a single fast model satisfies neither frontier nor standard", async () => {
	const catalogue = await loadModelCatalogue();
	for (const tier of ["frontier", "standard"] as const) {
		const message = frontierFailure(catalogue, ["haiku"], tier);
		expect(message).toContain(`no live ${tier} model is available;`);
		expect(message).toContain("single-model inventory advertises only haiku");
		expect(message).toContain("fast-tier model");
		expect(message).toContain("frontier safety floor is never lowered");
		expect(message).toContain(FRONTIER_REMEDY);
		expect(message).not.toContain("DELIVERY_");
		expect(message).not.toContain("model-catalogue.ts map");
	}
});

test("no lone standard or fast catalogue model ever satisfies frontier", async () => {
	const catalogue = await loadModelCatalogue();
	const frontierIds = new Set(
		catalogueModels(catalogue, "frontier").flatMap((candidate) => [
			candidate.id,
			...candidate.aliases,
		]),
	);
	let checked = 0;
	for (const tier of ["standard", "fast"] as const) {
		for (const candidate of catalogueModels(catalogue, tier)) {
			for (const id of [candidate.id, ...candidate.aliases]) {
				// Bare slugs listed under both tiers are intentionally frontier (see the GPT 6.x test).
				if (frontierIds.has(id)) continue;
				checked += 1;
				const message = frontierFailure(catalogue, [id]);
				expect(message).toContain(`advertises only ${id}`);
				expect(message).toContain(`${tier}-tier model`);
				expect(message).toContain(FRONTIER_REMEDY);
			}
		}
	}
	expect(checked).toBeGreaterThan(20);
});

test("multi-model and unrecognised single-model failures keep the override remedy", async () => {
	const catalogue = await loadModelCatalogue();
	const legacy =
		"no live frontier model is available; advertised models do not match any frontier catalogue entry or family pattern; set DELIVERY_FRONTIER_MODEL=<advertised-id> or run 'model-catalogue.ts map frontier <advertised-id>'";
	expect(
		frontierFailure(catalogue, ["claude-sonnet-5-5-medium", "haiku"]),
	).toBe(legacy);
	expect(
		frontierFailure(catalogue, [
			"claude-sonnet-5-5-medium",
			"gemini-4-argon-medium",
		]),
	).toBe(legacy);
	expect(frontierFailure(catalogue, ["corp-azure-prod"])).toBe(legacy);
	expect(frontierFailure(catalogue, [])).toBe(legacy);
});

test("multi-model inventories keep tier selection and family preference with a lone frontier model present", async () => {
	const catalogue = await loadModelCatalogue();
	const mixed = singleInventory([
		"claude-opus-5-5-high",
		"claude-sonnet-5-5-medium",
		"gemini-4-neon-xhigh",
		"gemini-4-argon-medium",
	]);
	expect(resolveAvailableModel(catalogue, "frontier", mixed).model).toBe(
		"claude-opus-5-5-high",
	);
	expect(resolveAvailableModel(catalogue, "standard", mixed).model).toBe(
		"claude-sonnet-5-5-medium",
	);
	expect(
		resolveAvailableModel(catalogue, "frontier", mixed, {
			preferFamily: "gemini",
		}).model,
	).toBe("gemini-4-neon-xhigh");
	expect(
		resolveAvailableModel(catalogue, "standard", mixed, {
			preferFamily: "gemini",
		}).model,
	).toBe("gemini-4-argon-medium");
	// Two frontier models from one family are not a single-model inventory.
	const twoOpus = singleInventory(["claude-opus-5-5-high", "opus"]);
	expect(resolveAvailableModel(catalogue, "frontier", twoOpus).model).toBe(
		"claude-opus-5-5-high",
	);
	expect(resolveAvailableModel(catalogue, "standard", twoOpus).model).toBe(
		"claude-opus-5-5-high",
	);
});
