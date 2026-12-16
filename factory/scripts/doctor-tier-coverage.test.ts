import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelTierCoverageDoctorCheck, runDoctor } from "./doctor";
import { writeMcpInventory } from "./mcp-inventory";
import { mapModelOverride, writeModelInventory } from "./model-catalogue";
import {
	defaultRuntimeManifest,
	overlayRuntimeManifest,
	parseRuntimeManifest,
} from "./runtime-manifest";

const FACTORY_ROOT = join(import.meta.dir, "..");

function runtimeForHost(adapter?: string) {
	const base = defaultRuntimeManifest(true);
	return adapter
		? overlayRuntimeManifest(
				base,
				parseRuntimeManifest({
					version: 1,
					adapter,
					capabilities: base.capabilities,
				}),
			)
		: base;
}

test("reports missing model inventory with the active host path", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "doctor-tiers-missing-"));
	try {
		const check = await modelTierCoverageDoctorCheck({
			cwd,
			factoryRoot: FACTORY_ROOT,
			runtime: runtimeForHost("cursor"),
			env: {},
		});
		expect(check).toMatchObject({
			category: "Needs setup",
			name: "Model tier coverage",
			required: false,
			ok: false,
		});
		expect(check.detail).toContain(
			".delivery/routing/model-inventory.cursor.json",
		);
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
});

test("reports ready when the active host covers required tiers", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "doctor-tiers-ready-"));
	try {
		await writeModelInventory(
			cwd,
			{
				version: 1,
				recordedAt: "2026-12-09T09:00:00.000Z",
				models: ["gemini-4-neon-xhigh", "gemini-4-argon-medium"],
			},
			"cursor",
		);
		const check = await modelTierCoverageDoctorCheck({
			cwd,
			factoryRoot: FACTORY_ROOT,
			runtime: runtimeForHost("cursor"),
			env: {},
		});
		expect(check).toMatchObject({
			category: "Ready now",
			name: "Model tier coverage",
			required: false,
			ok: true,
		});
		expect(check.detail).toContain("frontier=gemini-4-neon-xhigh");
		expect(check.detail).toContain("standard=gemini-4-argon-medium");
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
});

test("reports legacy un-scoped fallback when host-scoped inventory does not exist", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "doctor-tiers-fallback-"));
	try {
		await writeModelInventory(cwd, {
			version: 1,
			recordedAt: "2026-12-09T09:00:00.000Z",
			models: ["claude-opus-5-5-high", "claude-sonnet-5-5-medium"],
		});
		const check = await modelTierCoverageDoctorCheck({
			cwd,
			factoryRoot: FACTORY_ROOT,
			runtime: runtimeForHost("cursor"),
			env: {},
		});
		expect(check).toMatchObject({
			category: "Ready now",
			name: "Model tier coverage",
			ok: true,
		});
		expect(check.detail).toContain("fallback");
		expect(check.detail).toContain("model-inventory.json");
		expect(check.detail).toContain("model-inventory.cursor.json");
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
});

test("does not reuse another host's scoped model inventory", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "doctor-tiers-isolated-"));
	try {
		await writeModelInventory(
			cwd,
			{
				version: 1,
				recordedAt: "2026-12-09T09:00:00.000Z",
				models: ["claude-opus-5-5-high", "claude-sonnet-5-5-medium"],
			},
			"claude-code",
		);
		const cursorCheck = await modelTierCoverageDoctorCheck({
			cwd,
			factoryRoot: FACTORY_ROOT,
			runtime: runtimeForHost("cursor"),
			env: {},
		});
		expect(cursorCheck.ok).toBe(false);
		expect(cursorCheck.category).toBe("Needs setup");
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
});

test("reports missing required tiers and family preference fallback clearly", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "doctor-tiers-gaps-"));
	try {
		await writeModelInventory(
			cwd,
			{
				version: 1,
				recordedAt: "2026-12-09T09:00:00.000Z",
				models: ["claude-sonnet-5-5-medium"],
			},
			"cursor",
		);
		const missingFrontier = await modelTierCoverageDoctorCheck({
			cwd,
			factoryRoot: FACTORY_ROOT,
			runtime: runtimeForHost("cursor"),
			env: {},
		});
		expect(missingFrontier).toMatchObject({
			category: "Needs setup",
			ok: false,
		});
		expect(missingFrontier.detail).toContain("frontier");
		expect(missingFrontier.detail).toContain("claude-sonnet-5-5-medium");

		// Preferred family lacks frontier, so frontier falls back to Claude while standard uses Gemini.
		await writeModelInventory(
			cwd,
			{
				version: 1,
				recordedAt: "2026-12-09T09:05:00.000Z",
				models: ["claude-opus-5-5-high", "gemini-4-argon-medium"],
			},
			"cursor",
		);
		const prefFallback = await modelTierCoverageDoctorCheck({
			cwd,
			factoryRoot: FACTORY_ROOT,
			runtime: runtimeForHost("cursor"),
			env: { PREFERRED_MODEL_FAMILY: "gemini" },
		});
		expect(prefFallback.ok).toBe(true);
		expect(prefFallback.detail).toContain("frontier=claude-opus-5-5-high");
		expect(prefFallback.detail).toContain("fallback from gemini");
		expect(prefFallback.detail).toContain("standard=gemini-4-argon-medium");
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
});

test("malformed model inventory reports a repair hint without crashing", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "doctor-tiers-bad-"));
	try {
		await mkdir(join(cwd, ".delivery", "routing"), { recursive: true });
		await writeFile(
			join(cwd, ".delivery", "routing", "model-inventory.cursor.json"),
			"{ not valid json",
		);
		const check = await modelTierCoverageDoctorCheck({
			cwd,
			factoryRoot: FACTORY_ROOT,
			runtime: runtimeForHost("cursor"),
			env: {},
		});
		expect(check).toMatchObject({
			category: "Needs setup",
			ok: false,
		});
		expect(check.detail).toContain("repair");
		expect(check.detail).toContain("model-inventory.cursor.json");
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
});

test("runDoctor checks host-scoped MCP and model inventories without cross-host bleed", async () => {
	const root = await mkdtemp(join(tmpdir(), "doctor-host-bleed-"));
	try {
		const factoryDir = join(root, "factory");
		await mkdir(factoryDir, { recursive: true });
		// Copy minimal files needed by runDoctor.
		const repoRoot = join(FACTORY_ROOT, "..");
		for (const [src, dest] of [
			[join(FACTORY_ROOT, "package.json"), "package.json"],
			[join(FACTORY_ROOT, "model-catalogue.json"), "model-catalogue.json"],
			[
				join(repoRoot, "skills", "delivery", "SDLC-CONSTITUTION.md"),
				"SDLC-CONSTITUTION.md",
			],
			[
				join(repoRoot, "skills", "delivery", "sdlc-constitution.json"),
				"sdlc-constitution.json",
			],
		] as const) {
			await writeFile(join(factoryDir, dest), await Bun.file(src).text());
		}
		await writeFile(
			join(factoryDir, "runtime-manifest.json"),
			JSON.stringify(runtimeForHost("cursor")),
		);

		const repo = join(root, "repo");
		await mkdir(repo, { recursive: true });
		// Only claude-code has MCP and model inventories recorded.
		await writeMcpInventory(
			repo,
			{
				version: 1,
				recordedAt: "2026-12-09T09:00:00.000Z",
				tools: [
					{ server: "GitLab", name: "get_merge_request", status: "ready" },
				],
			},
			"claude-code",
		);
		await writeModelInventory(
			repo,
			{
				version: 1,
				recordedAt: "2026-12-09T09:00:00.000Z",
				models: ["claude-opus-5-5-high", "claude-sonnet-5-5-medium"],
			},
			"claude-code",
		);

		const report = await runDoctor({
			factoryRoot: factoryDir,
			cwd: repo,
			env: {},
			which: () => null,
		});
		const tierCheck = report.checks.find(
			(check) => check.name === "Model tier coverage",
		);
		expect(tierCheck?.ok).toBe(false);
		expect(
			report.checks.find((check) => check.name === "GitLab session tools"),
		).toBeUndefined();
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("runDoctor handles malformed model-catalogue.json gracefully without crashing", async () => {
	const root = await mkdtemp(join(tmpdir(), "doctor-bad-catalogue-"));
	try {
		const factoryDir = join(root, "factory");
		await mkdir(factoryDir, { recursive: true });
		const repoRoot = join(FACTORY_ROOT, "..");
		for (const [src, dest] of [
			[join(FACTORY_ROOT, "package.json"), "package.json"],
			[
				join(repoRoot, "skills", "delivery", "SDLC-CONSTITUTION.md"),
				"SDLC-CONSTITUTION.md",
			],
			[
				join(repoRoot, "skills", "delivery", "sdlc-constitution.json"),
				"sdlc-constitution.json",
			],
		] as const) {
			await writeFile(join(factoryDir, dest), await Bun.file(src).text());
		}
		await writeFile(join(factoryDir, "model-catalogue.json"), "{ broken json");
		await writeFile(
			join(factoryDir, "runtime-manifest.json"),
			JSON.stringify(runtimeForHost("cursor")),
		);

		const repo = join(root, "repo");
		await mkdir(repo, { recursive: true });
		await writeModelInventory(
			repo,
			{
				version: 1,
				recordedAt: "2026-12-09T09:00:00.000Z",
				models: ["claude-opus-5-5-high", "claude-sonnet-5-5-medium"],
			},
			"cursor",
		);

		const report = await runDoctor({
			factoryRoot: factoryDir,
			cwd: repo,
			env: {},
			which: () => null,
		});
		const tierCheck = report.checks.find(
			(check) => check.name === "Model tier coverage",
		);
		expect(tierCheck).toMatchObject({
			category: "Needs setup",
			ok: false,
		});
		expect(tierCheck?.detail).toContain("repair");
		expect(tierCheck?.detail).toContain("model-catalogue.json");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("runDoctor reports an invalid DELIVERY_HOST once as Active host without duplicating host errors", async () => {
	const root = await mkdtemp(join(tmpdir(), "doctor-bad-host-"));
	try {
		const factoryDir = join(root, "factory");
		await mkdir(factoryDir, { recursive: true });
		const repoRoot = join(FACTORY_ROOT, "..");
		for (const [src, dest] of [
			[join(FACTORY_ROOT, "package.json"), "package.json"],
			[join(FACTORY_ROOT, "model-catalogue.json"), "model-catalogue.json"],
			[
				join(repoRoot, "skills", "delivery", "SDLC-CONSTITUTION.md"),
				"SDLC-CONSTITUTION.md",
			],
			[
				join(repoRoot, "skills", "delivery", "sdlc-constitution.json"),
				"sdlc-constitution.json",
			],
		] as const) {
			await writeFile(join(factoryDir, dest), await Bun.file(src).text());
		}
		await writeFile(
			join(factoryDir, "runtime-manifest.json"),
			JSON.stringify(runtimeForHost("cursor")),
		);

		const repo = join(root, "repo");
		await mkdir(repo, { recursive: true });
		const report = await runDoctor({
			factoryRoot: factoryDir,
			cwd: repo,
			env: { DELIVERY_HOST: "../evil" },
			which: () => null,
		});
		const hostCheck = report.checks.find(
			(check) => check.name === "Active host",
		);
		expect(hostCheck).toMatchObject({
			category: "Needs setup",
			ok: false,
		});
		expect(hostCheck?.detail).toContain("DELIVERY_HOST");
		expect(
			report.checks.find((check) => check.name === "Model tier coverage"),
		).toBeUndefined();
		expect(
			report.checks.find((check) => check.name === "Session tools"),
		).toBeUndefined();
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("doctor covers future family-pattern models and custom mapped or env-overridden models", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "doctor-tiers-provider-"));
	try {
		// Provider-prefixed future model resolves automatically via pattern rules.
		await writeModelInventory(
			cwd,
			{
				version: 1,
				recordedAt: "2026-12-16T11:10:00.000Z",
				models: ["openai/gpt-7"],
			},
			"codex",
		);
		const patternCheck = await modelTierCoverageDoctorCheck({
			cwd,
			factoryRoot: FACTORY_ROOT,
			runtime: runtimeForHost("codex"),
			env: {},
		});
		expect(patternCheck.ok).toBe(true);
		expect(patternCheck.detail).toContain("frontier=openai/gpt-7");
		expect(patternCheck.detail).toContain("standard=openai/gpt-7");

		// Opaque custom model starts blocked with a map hint, then turns ready via mapModelOverride or env.
		await writeModelInventory(
			cwd,
			{
				version: 1,
				recordedAt: "2026-12-16T11:11:00.000Z",
				models: ["corp-azure-prod"],
			},
			"codex",
		);
		const blocked = await modelTierCoverageDoctorCheck({
			cwd,
			factoryRoot: FACTORY_ROOT,
			runtime: runtimeForHost("codex"),
			env: {},
		});
		expect(blocked.ok).toBe(false);
		expect(blocked.detail).toContain("model-catalogue.ts map");

		const envReady = await modelTierCoverageDoctorCheck({
			cwd,
			factoryRoot: FACTORY_ROOT,
			runtime: runtimeForHost("codex"),
			env: {
				DELIVERY_FRONTIER_MODEL: "corp-azure-prod",
				DELIVERY_STANDARD_MODEL: "corp-azure-prod",
			},
		});
		expect(envReady.ok).toBe(true);
		expect(envReady.detail).toContain("frontier=corp-azure-prod");

		await mapModelOverride(cwd, "frontier", "corp-azure-prod", {
			host: "codex",
		});
		await mapModelOverride(cwd, "standard", "corp-azure-prod", {
			host: "codex",
		});
		const mappedReady = await modelTierCoverageDoctorCheck({
			cwd,
			factoryRoot: FACTORY_ROOT,
			runtime: runtimeForHost("codex"),
			env: {},
		});
		expect(mappedReady.ok).toBe(true);
		expect(mappedReady.detail).toContain("frontier=corp-azure-prod");
		expect(mappedReady.detail).toContain("standard=corp-azure-prod");

		// Malformed model-overrides file produces a repair hint without crashing.
		await writeFile(
			join(cwd, ".delivery", "routing", "model-overrides.codex.json"),
			"{ bad json",
		);
		const badOverrides = await modelTierCoverageDoctorCheck({
			cwd,
			factoryRoot: FACTORY_ROOT,
			runtime: runtimeForHost("codex"),
			env: {},
		});
		expect(badOverrides.ok).toBe(false);
		expect(badOverrides.detail).toContain("repair");
		expect(badOverrides.detail).toContain("model-overrides.codex.json");
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
});

async function tierCheckFor(
	models: string[],
	env: Record<string, string | undefined> = {},
) {
	const cwd = await mkdtemp(join(tmpdir(), "doctor-tiers-single-"));
	try {
		await writeModelInventory(
			cwd,
			{
				version: 1,
				recordedAt: "2026-12-16T14:30:00.000Z",
				models,
			},
			"cursor",
		);
		return await modelTierCoverageDoctorCheck({
			cwd,
			factoryRoot: FACTORY_ROOT,
			runtime: runtimeForHost("cursor"),
			env,
		});
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
}

test("a single advertised frontier model reports ready and says one model covers both tiers", async () => {
	const check = await tierCheckFor(["claude-opus-5-5-high"]);
	expect(check).toMatchObject({
		category: "Ready now",
		name: "Model tier coverage",
		required: false,
		ok: true,
	});
	expect(check.detail).toContain("frontier=claude-opus-5-5-high");
	expect(check.detail).toContain("standard=claude-opus-5-5-high");
	expect(check.detail).toContain(
		"single-model inventory: claude-opus-5-5-high covers frontier and standard",
	);
});

test("a single standard model is not ready, names the model, and offers no downgrade", async () => {
	const check = await tierCheckFor(["claude-sonnet-5-5-medium"]);
	expect(check).toMatchObject({
		category: "Needs setup",
		name: "Model tier coverage",
		ok: false,
	});
	expect(check.detail).toContain("missing required tier: frontier");
	expect(check.detail).toContain("covered: standard=claude-sonnet-5-5-medium");
	expect(check.detail).toContain(
		"single-model inventory advertises only claude-sonnet-5-5-medium",
	);
	expect(check.detail).toContain("standard-tier model");
	expect(check.detail).toContain("frontier safety floor is never lowered");
	expect(check.detail).toContain(
		"advertise a frontier model on this host and record it in .delivery/routing/model-inventory.cursor.json",
	);
	expect(check.detail).not.toContain("model-catalogue.ts map");
	expect(check.detail).not.toContain("DELIVERY_FRONTIER_MODEL");
});

test("a single fast model is not ready for frontier or standard", async () => {
	const check = await tierCheckFor(["haiku"]);
	expect(check).toMatchObject({ category: "Needs setup", ok: false });
	expect(check.detail).toContain("missing required tiers: frontier, standard");
	expect(check.detail).toContain(
		"single-model inventory advertises only haiku",
	);
	expect(check.detail).toContain("fast-tier model");
	expect(check.detail).toContain(
		"advertise a frontier model on this host and record it in .delivery/routing/model-inventory.cursor.json",
	);
	expect(check.detail).not.toContain("model-catalogue.ts map");
});

test("multi-model and opaque single-model gaps keep the mapping remedy and no single-model note", async () => {
	const multi = await tierCheckFor(["claude-sonnet-5-5-medium", "haiku"]);
	expect(multi).toMatchObject({ category: "Needs setup", ok: false });
	expect(multi.detail).toContain("missing required tier: frontier");
	expect(multi.detail).toContain(
		"update .delivery/routing/model-inventory.cursor.json or map a custom advertised model with 'model-catalogue.ts map <frontier|standard> <id>'",
	);
	expect(multi.detail).not.toContain("single-model");

	const opaque = await tierCheckFor(["corp-azure-prod"]);
	expect(opaque.ok).toBe(false);
	expect(opaque.detail).toContain("model-catalogue.ts map");
	expect(opaque.detail).not.toContain("single-model");

	const readyMulti = await tierCheckFor([
		"claude-opus-5-5-high",
		"claude-sonnet-5-5-medium",
	]);
	expect(readyMulti.ok).toBe(true);
	expect(readyMulti.detail).toContain("frontier=claude-opus-5-5-high");
	expect(readyMulti.detail).toContain("standard=claude-sonnet-5-5-medium");
	expect(readyMulti.detail).not.toContain("single-model");
});

test("the single-model note needs exactly one distinct advertised id", async () => {
	for (const models of [
		["claude-opus-5-5-high", "claude-opus-5-5-high"],
		[" claude-opus-5-5-high "],
	]) {
		const single = await tierCheckFor(models);
		expect(single.ok).toBe(true);
		expect(single.detail).toContain(
			"single-model inventory: claude-opus-5-5-high covers frontier and standard",
		);
	}
	// Two frontier models resolve both tiers to the same id but are not a single-model inventory.
	const pair = await tierCheckFor(["claude-opus-5-5-high", "opus"]);
	expect(pair.ok).toBe(true);
	expect(pair.detail).toContain("frontier=claude-opus-5-5-high");
	expect(pair.detail).not.toContain("single-model");
});

test("explicit overrides on a single lower-tier model keep the operator-owned generic text", async () => {
	const frontierPinned = await tierCheckFor(["claude-sonnet-5-5-medium"], {
		DELIVERY_FRONTIER_MODEL: "claude-sonnet-5-5-medium",
		DELIVERY_STANDARD_MODEL: "not-advertised",
	});
	expect(frontierPinned.ok).toBe(false);
	expect(frontierPinned.detail).toContain("missing required tier: standard");
	expect(frontierPinned.detail).toContain(
		"covered: frontier=claude-sonnet-5-5-medium",
	);
	expect(frontierPinned.detail).not.toContain("safety floor is never lowered");
	expect(frontierPinned.detail).toContain("model-catalogue.ts map");

	const bothPinned = await tierCheckFor(["haiku"], {
		DELIVERY_FRONTIER_MODEL: "haiku",
		DELIVERY_STANDARD_MODEL: "haiku",
	});
	expect(bothPinned.ok).toBe(true);
	expect(bothPinned.detail).toContain("frontier=haiku, standard=haiku");
	expect(bothPinned.detail).not.toContain("single-model");

	// Without an override the same inventory still fails closed.
	const unpinned = await tierCheckFor(["haiku"]);
	expect(unpinned.ok).toBe(false);
	expect(unpinned.detail).toContain("safety floor is never lowered");
});

test("an override that does not cover frontier keeps the fail-closed remedy on a single lower-tier model", async () => {
	for (const env of [
		{ DELIVERY_STANDARD_MODEL: "claude-sonnet-5-5-medium" },
		{
			DELIVERY_FRONTIER_MODEL: "not-advertised",
			DELIVERY_STANDARD_MODEL: "claude-sonnet-5-5-medium",
		},
	]) {
		const check = await tierCheckFor(["claude-sonnet-5-5-medium"], env);
		expect(check.ok).toBe(false);
		expect(check.detail).toContain("missing required tier: frontier");
		expect(check.detail).toContain(
			"covered: standard=claude-sonnet-5-5-medium",
		);
		expect(check.detail).toContain("frontier safety floor is never lowered");
		expect(check.detail).toContain("advertise a frontier model on this host");
		expect(check.detail).not.toContain("model-catalogue.ts map");
	}
});
