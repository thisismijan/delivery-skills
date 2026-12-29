import { constants, existsSync } from "node:fs";
import { access, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import {
	type BinaryProbe,
	bunInstallDir,
	createBinaryProbe,
	defaultVersionOf,
	isGuiLaunchedHost,
	pathRemedy,
	pinnedBunOffPath,
	samePath,
} from "./binary-probe";
import {
	bunRuntimeDetail,
	expectedBunVersion,
	isCompatibleBunVersion,
} from "./bun-runtime";
import {
	AGENT_SUMMARY_PRELOAD_RELATIVE,
	claudeSettingsCarryPreload,
	claudeSettingsContainGuard,
} from "./claude-settings";
import { codexHooksContainGuard } from "./codex-settings";
import { pluginDrift } from "./cursor-plugin";
import { cursorHooksContainGuard } from "./cursor-settings";
import {
	isMountedStoreRoot,
	storeHookBootstrapCommand,
} from "./cursor-store-hook";
import type { ForgeBranchProtection } from "./forge-provider";
import { governanceDoctorChecks } from "./governance-check";
import { probeHostUsageStore } from "./host-usage-reader";
import { hygieneDoctorChecks } from "./hygiene-audit";
import { resolveStateRoot } from "./improvement-state";

export { governanceDoctorChecks, hygieneDoctorChecks };
import {
	loadMcpInventory,
	mcpInventoryRelativePath,
	resolveHostId,
} from "./mcp-inventory";
import {
	type McpRouteResult,
	mcpFamilyComplete,
	routeMcpInventory,
} from "./mcp-route";
import {
	CATALOGUE_PATH,
	MODEL_INVENTORY_PATH,
	type ModelCatalogue,
	ModelFamily,
	describeLowerTierOnlyInventory,
	envModelOverrides,
	familyOf,
	loadModelCatalogue,
	loadModelInventory,
	loadModelOverrides,
	modelInventoryRelativePath,
	modelOverridesRelativePath,
	resolveAvailableModel,
	singleAdvertisedModel,
} from "./model-catalogue";
import {
	type ProviderLookupOptions,
	credentialState,
	providerDisplayName,
	toolsForProvider,
} from "./provider-contract";
import {
	type CapabilityId,
	type HostProfile,
	READ_ONLY_STAGES,
	type RuntimeManifest,
	hostProfile,
	loadRuntimeManifest,
} from "./runtime-manifest";
import { safeGitArgv } from "./safe-git";
import {
	SANDBOX_PATH,
	SANDBOX_REAP_INVOCATION,
	type SandboxCheck,
	checkSandbox,
	leftoverContainers,
	realHost,
} from "./sandbox-run";
import { loadConstitution } from "./sdlc-constitution";
import {
	type WorkItemSelectionStatus,
	describeSelection,
	workItemSelectionStatus,
} from "./work-item-config";
import { ZONES_PATH, loadZones, zonesRoot } from "./zone-map";

// biome-ignore format: workflow contracts require one literal invocation
export const DELIVERY_DOCTOR_INVOCATION = 'scripts/doctor.ts';

export type DoctorCategory =
	| "Ready now"
	| "Needs setup"
	| "Host limitation"
	| "Human-owned";

export interface DoctorCheck {
	category: DoctorCategory;
	name: string;
	detail: string;
	required: boolean;
	ok: boolean;
	readOnlyInstall?: boolean;
}

export interface DoctorReport {
	checks: DoctorCheck[];
	coreReady: boolean;
	readOnlyReady: boolean;
	fullLifecycleReady: boolean;
	profile: HostProfile;
}

export interface FormatDoctorOptions {
	onlyUnresolved?: boolean;
}

export function doctorReadiness(
	checks: DoctorCheck[],
	declaredProfile?: "read-only",
): {
	coreReady: boolean;
	readOnlyReady: boolean;
	fullLifecycleReady: boolean;
	profile: HostProfile;
} {
	const readOnlyReady = checks.every((check) => !check.required || check.ok);
	const bun = checks.find((check) => check.name === "Bun runtime");
	const mutation = checks.find((check) => check.name === "Mutation guard");
	const skew = checks.find((check) => check.name === "Constitution skew");
	const profile: HostProfile =
		declaredProfile !== "read-only" && (mutation?.ok ?? false)
			? "full-lifecycle"
			: "read-only";
	const fullLifecycleReady =
		readOnlyReady &&
		profile === "full-lifecycle" &&
		(bun?.ok ?? true) &&
		(skew?.ok ?? true);
	return {
		coreReady: readOnlyReady,
		readOnlyReady,
		fullLifecycleReady,
		profile,
	};
}

export function hostProfileDoctorCheck(
	profile: HostProfile,
	readiness: { readOnlyReady: boolean; fullLifecycleReady: boolean },
	manifestProfile?: HostProfile,
): DoctorCheck {
	if (!readiness.readOnlyReady) {
		return setup(
			"Host profile",
			`${profile} profile is not ready until the required items above pass`,
		);
	}
	if (profile === "full-lifecycle") {
		return readiness.fullLifecycleReady
			? ready(
					"Host profile",
					"full-lifecycle profile ready; every stage can run",
				)
			: setup(
					"Host profile",
					"full-lifecycle profile detected; fix the unresolved items above before running mutating stages, and read-only stages still run",
				);
	}
	if (manifestProfile === "full-lifecycle") {
		return setup(
			"Host profile",
			"read-only profile reported because the mutation guard is not verified here, but the runtime manifest still declares an enforced guard, so stage gating allows mutating stages until the Mutation guard item above is fixed",
		);
	}
	return ready(
		"Host profile",
		`read-only profile ready; runnable stages: ${[...READ_ONLY_STAGES].join(", ")}; mutating stages need a full-lifecycle host, and stage gating prints a handoff brief for it`,
	);
}

type Which = (name: string) => string | null;

async function commandWorks(command: string[], cwd: string): Promise<boolean> {
	const proc = Bun.spawn(command, {
		cwd,
		stdout: "ignore",
		stderr: "ignore",
	});
	return (await proc.exited) === 0;
}

const REMOTE_CAPABILITIES = [
	"forge.change",
	"review.publish",
	"tracker.item",
	"observability.signals",
] as const;

function ready(name: string, detail: string, required = false): DoctorCheck {
	return { category: "Ready now", name, detail, required, ok: true };
}

function setup(name: string, detail: string, required = false): DoctorCheck {
	return { category: "Needs setup", name, detail, required, ok: false };
}

function limitation(name: string, detail: string): DoctorCheck {
	return {
		category: "Host limitation",
		name,
		detail,
		required: false,
		ok: false,
	};
}

function providerLabel(name: string, lookup?: ProviderLookupOptions): string {
	return providerDisplayName(name, lookup);
}

export function sessionToolDoctorChecks(route: McpRouteResult): DoctorCheck[] {
	if (route.families.length === 0) {
		return [
			setup(
				"Session tools",
				"optional; record host integration tools during /delivery doctor to use them instead of CLI adapters",
			),
		];
	}
	return route.families.map((family) => {
		const covered = Object.keys(family.operations).sort().join(", ");
		const missing = family.missingOperations.join(", ");
		if (!family.authenticated) {
			return setup(
				`${providerLabel(family.provider)} session tools`,
				"authenticate the host integration, then rerun doctor",
			);
		}
		return mcpFamilyComplete(family)
			? ready(
					`${providerLabel(family.provider)} session tools`,
					`${family.kind} via host tools (${covered})`,
				)
			: setup(
					`${providerLabel(family.provider)} session tools`,
					`${family.kind} host tools cover ${covered}; still need ${missing}`,
				);
	});
}

function manifestToolDirs(
	runtime: RuntimeManifest,
	capabilities: readonly CapabilityId[],
): string[] {
	const dirs: string[] = [];
	for (const id of capabilities) {
		const invocation = runtime.capabilities[id]?.invocation ?? "";
		if (invocation.startsWith("exec:") && isAbsolute(invocation.slice(5))) {
			dirs.push(dirname(invocation.slice(5)));
		}
	}
	return dirs;
}

function offPathDetail(
	located: { path: string; dir: string },
	bunDir?: string,
): string {
	const dirs = bunDir ? [located.dir, bunDir] : [located.dir];
	return `found at ${located.path}, not on PATH; ${pathRemedy(dirs)}`;
}

export function remoteProviderDoctorChecks(
	runtime: RuntimeManifest | null,
	env: Record<string, string | undefined>,
	which: Which,
	route: McpRouteResult = { families: [] },
	probe?: BinaryProbe,
	bunDir?: string,
	lookup?: ProviderLookupOptions,
): DoctorCheck[] {
	if (!runtime) return [];
	const grouped = new Map<
		string,
		Array<(typeof REMOTE_CAPABILITIES)[number]>
	>();
	const unavailable: Array<(typeof REMOTE_CAPABILITIES)[number]> = [];
	const completeFamilies = route.families.filter(mcpFamilyComplete);
	const mcpCapabilities = new Set(
		completeFamilies.flatMap((family) => family.capabilities),
	);
	for (const id of REMOTE_CAPABILITIES) {
		const capability = runtime.capabilities[id as CapabilityId];
		if (capability?.available && capability.provider) {
			const current = grouped.get(capability.provider) ?? [];
			current.push(id);
			grouped.set(capability.provider, current);
			continue;
		}
		if (mcpCapabilities.has(id)) continue;
		unavailable.push(id);
	}

	const checks: DoctorCheck[] = [];
	if (grouped.size === 0) {
		if (
			unavailable.includes("forge.change") ||
			unavailable.includes("review.publish")
		) {
			checks.push(
				setup(
					"Forge and review",
					"install a forge provider with --provider and reinstall",
				),
			);
		}
		if (unavailable.includes("tracker.item")) {
			checks.push(
				setup(
					"Remote work items",
					"optional; local files work without a tracker provider",
				),
			);
		}
	} else {
		for (const [name, capabilities] of grouped) {
			for (const tool of toolsForProvider(name, capabilities, lookup)) {
				const path = which(tool);
				if (path) {
					checks.push(ready(tool, path));
					continue;
				}
				const located = probe?.(tool, manifestToolDirs(runtime, capabilities));
				checks.push(
					located?.state === "off-path"
						? setup(tool, offPathDetail(located, bunDir))
						: setup(tool, `install ${tool} and add its directory to PATH`),
				);
			}
			const mcpReady = route.families.some(
				(family) => family.provider === name && family.authenticated,
			);
			const label = `${providerLabel(name, lookup)} credential`;
			if (mcpReady) {
				checks.push(ready(label, "session tools are authenticated"));
			} else {
				const credentials = credentialState(name, env, { which, ...lookup });
				checks.push(
					credentials.ready
						? ready(label, "present")
						: setup(label, credentials.reasons.join("; ")),
				);
			}
		}
		if (
			unavailable.includes("forge.change") ||
			unavailable.includes("review.publish")
		) {
			checks.push(
				setup(
					"Forge and review",
					"install a forge provider with --provider and reinstall",
				),
			);
		}
		if (unavailable.includes("tracker.item")) {
			checks.push(
				setup(
					"Remote work items",
					"optional; confirm local files or install a tracker provider",
				),
			);
		}
	}
	return checks;
}

export function sandboxDoctorCheck(check: SandboxCheck): DoctorCheck {
	if (check.state === "ready") {
		return ready(
			"Worker sandbox",
			`${check.engine} with ${check.image}; ${check.reasons.join(" ")}`,
		);
	}
	if (check.state === "not-configured") {
		return ready("Worker sandbox", check.reasons.join(" "));
	}
	return setup(
		"Worker sandbox",
		`${check.reasons.join(" ")} Parallel auto stops until this is fixed or ${SANDBOX_PATH} is removed.`,
	);
}

export function sandboxLeftoversDoctorCheck(
	byRun: Record<string, string[]>,
): DoctorCheck {
	const runs = Object.keys(byRun).sort();
	if (runs.length === 0) {
		return ready(
			"Sandbox containers",
			"No sandbox containers are left behind.",
		);
	}
	const total = runs.reduce((sum, run) => sum + (byRun[run]?.length ?? 0), 0);
	return setup(
		"Sandbox containers",
		`${total} sandbox container${total === 1 ? " is" : "s are"} left from run${runs.length === 1 ? "" : "s"} ${runs.join(", ")}. Remove them with ${SANDBOX_REAP_INVOCATION}.`,
	);
}

// Only a repository whose owner drew a map gets this check, so doctor reads the
// same for everyone else.
// Only a plugin install gets this check.
export function pluginDoctorCheck(factoryRoot: string): DoctorCheck | null {
	const drift = pluginDrift(factoryRoot);
	if (drift === null) return null;
	if (drift.differences.length === 0) {
		return ready(
			"Cursor plugin",
			`${drift.plugin} matches the installed factory`,
		);
	}
	return setup(
		"Cursor plugin",
		`${drift.differences.join("; ")}. Reinstall with bash adapters/cursor/install-plugin.sh`,
	);
}

export function zoneMapDoctorCheck(cwd: string): DoctorCheck | null {
	try {
		const zones = loadZones(zonesRoot(cwd));
		if (zones === null) return null;
		const count = (level: string) =>
			zones.filter((zone) => zone.level === level).length;
		return ready(
			"Risk zones",
			`${count("red")} red and ${count("yellow")} yellow zones in ${ZONES_PATH}`,
		);
	} catch (error) {
		return setup(
			"Risk zones",
			`${error instanceof Error ? error.message : String(error)}; fix the map before scanning or building`,
		);
	}
}

export function workItemDoctorCheck(
	status: WorkItemSelectionStatus,
): DoctorCheck {
	return status.state === "ready"
		? ready(
				"Work-item provider",
				status.selection ? describeSelection(status.selection) : "confirmed",
			)
		: setup(
				"Work-item provider",
				status.remedy ?? "confirm a provider with /delivery init",
			);
}

const REQUIRED_MODEL_TIERS = ["frontier", "standard"] as const;

export async function modelTierCoverageDoctorCheck(options: {
	cwd: string;
	factoryRoot: string;
	runtime: RuntimeManifest | null;
	env?: Record<string, string | undefined>;
	host?: string;
	preferFamily?: string;
}): Promise<DoctorCheck> {
	const env = options.env ?? process.env;
	let host: string | undefined;
	try {
		host =
			options.host !== undefined
				? resolveHostId({ host: options.host })
				: resolveHostId({ runtime: options.runtime, env });
	} catch (error) {
		return setup(
			"Model tier coverage",
			error instanceof Error ? error.message : String(error),
		);
	}
	const expectedPath = modelInventoryRelativePath(host);
	let preferFamily: string | undefined;
	try {
		const rawFamily =
			options.preferFamily?.trim() ||
			env.PREFERRED_MODEL_FAMILY?.trim() ||
			undefined;
		preferFamily = rawFamily ? ModelFamily.parse(rawFamily) : undefined;
	} catch (error) {
		return setup(
			"Model tier coverage",
			`invalid PREFERRED_MODEL_FAMILY: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	let loaded: Awaited<ReturnType<typeof loadModelInventory>>;
	try {
		loaded = await loadModelInventory(options.cwd, host);
	} catch (error) {
		return setup(
			"Model tier coverage",
			`repair ${expectedPath}; ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (!loaded) {
		return setup(
			"Model tier coverage",
			`no model inventory recorded at ${expectedPath}; record runtime-advertised models at the start of a run`,
		);
	}

	const cataloguePath = existsSync(
		join(options.factoryRoot, "model-catalogue.json"),
	)
		? join(options.factoryRoot, "model-catalogue.json")
		: CATALOGUE_PATH;
	let catalogue: ModelCatalogue;
	try {
		catalogue = await loadModelCatalogue(cataloguePath);
	} catch (error) {
		return setup(
			"Model tier coverage",
			`repair ${cataloguePath}; ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	let loadedOverrides: Awaited<ReturnType<typeof loadModelOverrides>>;
	try {
		loadedOverrides = await loadModelOverrides(options.cwd, host);
	} catch (error) {
		return setup(
			"Model tier coverage",
			`repair ${modelOverridesRelativePath(host)}; ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const envOverrides = envModelOverrides(env);

	const covered: string[] = [];
	const missing: string[] = [];
	const tierErrors: string[] = [];
	const resolvedModels: Partial<
		Record<(typeof REQUIRED_MODEL_TIERS)[number], string>
	> = {};
	try {
		for (const tier of REQUIRED_MODEL_TIERS) {
			try {
				const resolved = resolveAvailableModel(
					catalogue,
					tier,
					loaded.inventory,
					{
						preferFamily,
						overrides: loadedOverrides?.overrides,
						envOverrides,
					},
				);
				const resolvedFamily = familyOf(catalogue, tier, resolved.model);
				const familyNote =
					preferFamily && resolvedFamily !== preferFamily
						? ` (fallback from ${preferFamily})`
						: "";
				resolvedModels[tier] = resolved.model;
				covered.push(`${tier}=${resolved.model}${familyNote}`);
			} catch (error) {
				missing.push(tier);
				if (envOverrides[tier]) {
					tierErrors.push(
						error instanceof Error ? error.message : String(error),
					);
				}
			}
		}
		try {
			const fast = resolveAvailableModel(catalogue, "fast", loaded.inventory, {
				preferFamily,
			});
			covered.push(`fast=${fast.model}`);
		} catch {
			// Fast tier is optional.
		}
	} catch (error) {
		return setup(
			"Model tier coverage",
			`unable to evaluate model tiers: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	const prefix = host
		? loaded.fallback
			? `host ${host} (fallback to ${MODEL_INVENTORY_PATH}): `
			: `host ${host}: `
		: "";
	if (missing.length > 0) {
		const coveredNote =
			covered.length > 0 ? ` (covered: ${covered.join(", ")})` : "";
		const overrideNote =
			tierErrors.length > 0 ? `; ${tierErrors.join("; ")}` : "";
		const lowerTierOnly = missing.includes("frontier")
			? describeLowerTierOnlyInventory(catalogue, loaded.inventory, {
					inventoryPath: expectedPath,
				})
			: undefined;
		const remedy = lowerTierOnly
			? lowerTierOnly.detail
			: `update ${expectedPath} or map a custom advertised model with 'model-catalogue.ts map <frontier|standard> <id>'`;
		return setup(
			"Model tier coverage",
			`${prefix}missing required tier${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}${coveredNote}${overrideNote}; ${remedy}`,
		);
	}
	const only = singleAdvertisedModel(loaded.inventory);
	const singleModelNote =
		only !== undefined &&
		describeLowerTierOnlyInventory(catalogue, loaded.inventory) === undefined &&
		resolvedModels.frontier?.trim() === only &&
		resolvedModels.standard?.trim() === only
			? `; single-model inventory: ${only} covers frontier and standard`
			: "";
	const fallbackHint = loaded.fallback
		? `; record ${expectedPath} for host isolation`
		: "";
	return ready(
		"Model tier coverage",
		`${prefix}${covered.join(", ")}${singleModelNote}${fallbackHint}`,
	);
}

const RUN_CONTRACT_SUFFIX = ".run-contract.json";
const SAFE_RUN_ID = /^[A-Za-z0-9._-]{1,128}$/;
const NON_INSTALLABLE_PROVIDERS = new Set(["local-files"]);
const PROVIDER_CAPABILITY_ORDER: readonly CapabilityId[] = [
	"forge.change",
	"review.publish",
	"tracker.item",
	"observability.signals",
];

function shellArg(value: string): string {
	return /^[A-Za-z0-9_./:@%+=,-]+$/.test(value)
		? value
		: `'${value.replaceAll("'", "'\\''")}'`;
}

function installedProviders(
	runtime: RuntimeManifest | null | undefined,
): string[] {
	if (!runtime) return [];
	const orderedIds: CapabilityId[] = [
		...PROVIDER_CAPABILITY_ORDER,
		...(Object.keys(runtime.capabilities) as CapabilityId[]).filter(
			(id) => !PROVIDER_CAPABILITY_ORDER.includes(id),
		),
	];
	const seen = new Set<string>();
	const providers: string[] = [];
	for (const id of orderedIds) {
		const capability = runtime.capabilities[id];
		const provider = capability?.available ? capability.provider : undefined;
		if (
			!provider ||
			NON_INSTALLABLE_PROVIDERS.has(provider) ||
			seen.has(provider)
		) {
			continue;
		}
		seen.add(provider);
		providers.push(provider);
	}
	return providers;
}

function constitutionReinstallCommand(
	factoryRoot: string,
	runtime: RuntimeManifest | null | undefined,
): string {
	const adapterFlag = runtime?.adapter ? ` --adapter ${runtime.adapter}` : "";
	const providerFlags = installedProviders(runtime)
		.map((provider) => ` --provider ${provider}`)
		.join("");
	const skillsArg =
		basename(factoryRoot) === "_factory"
			? shellArg(dirname(factoryRoot))
			: "<skills-dir>";
	return `./install.sh --skills-dir ${skillsArg}${adapterFlag}${providerFlags}`;
}

export async function constitutionSkewDoctorCheck(options: {
	cwd: string;
	factoryRoot: string;
	installedHash: string;
	env?: Record<string, string | undefined>;
	runtime?: RuntimeManifest | null;
}): Promise<DoctorCheck> {
	const runsDir = join(
		resolveStateRoot(options.env ?? process.env, options.cwd),
		"runs",
	);
	let entries: string[];
	try {
		entries = (await readdir(runsDir))
			.filter((name) => name.endsWith(RUN_CONTRACT_SUFFIX))
			.sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return ready("Constitution skew", "no active run contracts");
		}
		return setup(
			"Constitution skew",
			`cannot read ${runsDir}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (entries.length === 0) {
		return ready("Constitution skew", "no active run contracts");
	}

	const mismatches: Array<{ runId: string; expected: string }> = [];
	const unreadable: string[] = [];
	let matched = 0;

	for (const filename of entries) {
		const fallbackId = filename.slice(0, -RUN_CONTRACT_SUFFIX.length);
		try {
			const parsed = JSON.parse(
				await readFile(join(runsDir, filename), "utf8"),
			) as unknown;
			if (
				typeof parsed !== "object" ||
				parsed === null ||
				Array.isArray(parsed)
			) {
				unreadable.push(`${filename} (expected JSON object)`);
				continue;
			}
			const record = parsed as Record<string, unknown>;
			const runId =
				typeof record.runId === "string" && SAFE_RUN_ID.test(record.runId)
					? record.runId
					: fallbackId;
			const contractHash = record.constitutionHash;
			if (
				typeof contractHash !== "string" ||
				contractHash.trim().length === 0
			) {
				unreadable.push(`${filename} (missing constitutionHash)`);
				continue;
			}
			if (contractHash !== options.installedHash) {
				mismatches.push({ runId, expected: contractHash });
			} else {
				matched += 1;
			}
		} catch (error) {
			unreadable.push(
				`${filename} (${error instanceof Error ? error.message : String(error)})`,
			);
		}
	}

	if (mismatches.length === 0 && unreadable.length === 0) {
		return ready(
			"Constitution skew",
			`${matched} active run contract${matched === 1 ? "" : "s"} match ${options.installedHash}`,
		);
	}

	const details: string[] = [];
	if (mismatches.length > 0) {
		const summary = mismatches
			.map(
				(item) =>
					`run ${item.runId} expects ${item.expected} (installed ${options.installedHash})`,
			)
			.join("; ");
		const reinstallCmd = constitutionReinstallCommand(
			options.factoryRoot,
			options.runtime,
		);
		details.push(
			`${summary}. Reinstall from the matching delivery-skills commit with \`${reinstallCmd}\` or sync all hosts with \`bash adapters/sync-hosts.sh\`, or supersede the run contract`,
		);
	}
	if (unreadable.length > 0) {
		details.push(`unreadable run contract: ${unreadable.join("; ")}`);
	}
	return setup("Constitution skew", details.join("; "));
}

export function legacyTokenMigrationDoctorCheck(
	home: string,
): DoctorCheck | null {
	if (!home) return null;
	const legacyPath = join(home, "token");
	if (!existsSync(legacyPath)) return null;
	return setup(
		"Legacy token file",
		`found legacy ${legacyPath}, which is no longer shared by GitHub and GitLab; move it to ~/github-token or ~/gitlab-token (or set GITHUB_TOKEN / GITLAB_TOKEN) and remove ~/token`,
	);
}

export async function runDoctor(options: {
	factoryRoot: string;
	cwd: string;
	env?: Record<string, string | undefined>;
	which?: Which;
	home?: string;
	interactive?: boolean;
	runningBunPath?: string;
	bunVersion?: string;
	isExecutable?: (path: string) => boolean;
	versionOf?: (path: string) => string | null;
	branchProtection?: ForgeBranchProtection | null;
}): Promise<DoctorReport> {
	const env = options.env ?? process.env;
	const which = options.which ?? ((name) => Bun.which(name));
	const home = options.home ?? (env.HOME?.trim() || homedir());
	const interactive = options.interactive ?? Boolean(process.stdout.isTTY);
	const runningBunPath = options.runningBunPath ?? process.execPath;
	const runningBunVersion = options.bunVersion ?? Bun.version;
	const probeContext = {
		env,
		home,
		which,
		isExecutable: options.isExecutable,
		versionOf: options.versionOf,
	};
	const probe = createBinaryProbe(probeContext);
	const checks: DoctorCheck[] = [];

	let expectedBun = "";
	try {
		expectedBun = expectedBunVersion(
			await readFile(join(options.factoryRoot, "package.json"), "utf8"),
		);
	} catch {
		// The package check below reports the actionable failure.
	}
	const pathBun = which("bun");
	const versionOf = options.versionOf ?? defaultVersionOf;
	const runningOnPath =
		pathBun !== null &&
		(samePath(pathBun, runningBunPath) ||
			versionOf(pathBun) === runningBunVersion);
	const guiLaunched = isGuiLaunchedHost(
		env,
		home,
		interactive,
		pathBun !== null,
	);
	const bun = bunRuntimeDetail(expectedBun, runningBunVersion, {
		guiLaunched,
		installDir: bunInstallDir(env, home),
		runningOnPath,
		runningPath: runningBunPath,
		pathBun: runningOnPath ? null : pathBun,
		pinnedOffPath:
			guiLaunched &&
			expectedBun &&
			!isCompatibleBunVersion(expectedBun, runningBunVersion)
				? pinnedBunOffPath(expectedBun, probeContext, (found) =>
						isCompatibleBunVersion(expectedBun, found),
					)
				: null,
	});
	checks.push(
		bun.compatible
			? ready("Bun runtime", bun.detail, true)
			: setup("Bun runtime", bun.detail, !bun.present),
	);

	checks.push(
		existsSync(join(options.factoryRoot, "node_modules", "zod"))
			? ready("Runtime dependencies", "installed", true)
			: setup(
					"Runtime dependencies",
					`run bun install --frozen-lockfile in ${options.factoryRoot}`,
					true,
				),
	);

	let installedConstitutionHash: string | null = null;
	try {
		const constitution = loadConstitution(options.factoryRoot);
		installedConstitutionHash = constitution.hash;
		checks.push(ready("SDLC constitution", constitution.hash, true));
	} catch (error) {
		checks.push(
			setup(
				"SDLC constitution",
				error instanceof Error ? error.message : String(error),
				true,
			),
		);
	}

	const plugin = pluginDoctorCheck(options.factoryRoot);
	if (plugin) checks.push(plugin);

	let runtime: RuntimeManifest | null = null;
	const manifestPath = join(options.factoryRoot, "runtime-manifest.json");
	try {
		runtime = await loadRuntimeManifest(manifestPath);
		checks.push(ready("Runtime manifest", manifestPath, true));
	} catch (error) {
		checks.push(
			setup(
				"Runtime manifest",
				`reinstall the pack; ${error instanceof Error ? error.message : String(error)}`,
				true,
			),
		);
	}

	if (installedConstitutionHash !== null) {
		checks.push(
			await constitutionSkewDoctorCheck({
				cwd: options.cwd,
				factoryRoot: options.factoryRoot,
				installedHash: installedConstitutionHash,
				env,
				runtime,
			}),
		);
	}

	const inGit = await commandWorks(
		safeGitArgv(["rev-parse", "--is-inside-work-tree"]),
		options.cwd,
	);
	checks.push(
		inGit
			? ready("Target repository", options.cwd, true)
			: setup(
					"Target repository",
					"run doctor from the repository delivery should change",
					true,
				),
	);
	try {
		await access(options.cwd, constants.W_OK);
		checks.push(
			ready("Target state", ".delivery and .review can be written", true),
		);
	} catch {
		checks.push(setup("Target state", `${options.cwd} is not writable`, true));
	}
	if (runtime && inGit) {
		try {
			const selection = await workItemSelectionStatus(options.cwd, runtime, {
				factoryRoot: options.factoryRoot,
			});
			checks.push(workItemDoctorCheck(selection));
		} catch (error) {
			checks.push(
				setup(
					"Work-item provider",
					`repair .delivery/work-items.json; ${error instanceof Error ? error.message : String(error)}`,
				),
			);
		}
		const zoneMap = zoneMapDoctorCheck(options.cwd);
		if (zoneMap) checks.push(zoneMap);
		const sandbox = checkSandbox(options.cwd, { ...realHost, which });
		checks.push(sandboxDoctorCheck(sandbox));
		if (sandbox.state === "ready") {
			try {
				checks.push(
					sandboxLeftoversDoctorCheck(
						leftoverContainers(options.cwd, { ...realHost, which }),
					),
				);
			} catch (error) {
				checks.push(
					setup(
						"Sandbox containers",
						error instanceof Error ? error.message : String(error),
					),
				);
			}
		}
	}

	checks.push(
		await mutationGuardDoctorCheck({
			factoryRoot: options.factoryRoot,
			runtime,
			env,
		}),
	);
	const agentSummary = await agentSummaryDoctorCheck({
		factoryRoot: options.factoryRoot,
		runtime,
		env,
	});
	if (agentSummary) checks.push(agentSummary);
	const usageRead = await usageReadDoctorCheck({
		factoryRoot: options.factoryRoot,
		runtime,
		env,
		home,
	});
	if (usageRead) checks.push(usageRead);

	let route: McpRouteResult = { families: [] };
	let activeHost: string | undefined;
	let hostValid = true;
	try {
		activeHost = resolveHostId({ runtime, env });
	} catch (error) {
		hostValid = false;
		checks.push(
			setup(
				"Active host",
				`invalid DELIVERY_HOST: ${error instanceof Error ? error.message : String(error)}`,
			),
		);
	}
	if (hostValid) {
		try {
			route = routeMcpInventory(
				await loadMcpInventory(options.cwd, activeHost),
			);
			checks.push(...sessionToolDoctorChecks(route));
		} catch (error) {
			checks.push(
				setup(
					"Session tools",
					`repair ${mcpInventoryRelativePath(activeHost)}; ${error instanceof Error ? error.message : String(error)}`,
					true,
				),
			);
		}
		checks.push(
			await modelTierCoverageDoctorCheck({
				cwd: options.cwd,
				factoryRoot: options.factoryRoot,
				runtime,
				env,
				host: activeHost,
			}),
		);
	}
	checks.push(
		...remoteProviderDoctorChecks(
			runtime,
			env,
			which,
			route,
			probe,
			runningOnPath ? undefined : dirname(runningBunPath),
			{ factoryRoot: options.factoryRoot },
		),
	);
	const legacyToken = legacyTokenMigrationDoctorCheck(home);
	if (legacyToken) checks.push(legacyToken);
	checks.push(openspecDoctorCheck(which, probe));
	checks.push(
		...(await hygieneDoctorChecks({
			cwd: options.cwd,
			env,
			home,
			runtime,
			inGit,
		})),
	);
	checks.push(
		...(await governanceDoctorChecks({
			cwd: options.cwd,
			runtime,
			env,
			which,
			lookup: { factoryRoot: options.factoryRoot },
			inGit,
			branchProtection: options.branchProtection,
		})),
	);

	for (const name of [
		"Merge or close a change",
		"Work-item status",
		"Release-risk acceptance",
		"Failed-gate override",
		"Skill install or rollback",
	]) {
		checks.push({
			category: "Human-owned",
			name,
			detail: "requires explicit operator action",
			required: false,
			ok: true,
		});
	}

	const readiness = doctorReadiness(
		checks,
		runtime && hostProfile(runtime) === "read-only" ? "read-only" : undefined,
	);
	checks.push(
		hostProfileDoctorCheck(
			readiness.profile,
			readiness,
			runtime ? hostProfile(runtime) : undefined,
		),
	);
	return { checks, ...readiness };
}

function openspecDoctorCheck(which: Which, probe: BinaryProbe): DoctorCheck {
	const path = which("openspec");
	if (path) return ready("OpenSpec CLI", path);
	const located = probe("openspec");
	return located.state === "off-path"
		? setup("OpenSpec CLI", offPathDetail(located))
		: setup("OpenSpec CLI", "install OpenSpec before archive");
}

export async function agentSummaryDoctorCheck(options: {
	factoryRoot: string;
	runtime: RuntimeManifest | null;
	env: Record<string, string | undefined>;
}): Promise<DoctorCheck | undefined> {
	const invocation =
		options.runtime?.capabilities["mutation.guard"]?.invocation ?? "";
	if (!invocation.includes("claude-code")) return undefined;
	const settingsPath =
		options.env.CLAUDE_SETTINGS_FILE ??
		join(homedir(), ".claude", "settings.json");
	const preload = join(options.factoryRoot, AGENT_SUMMARY_PRELOAD_RELATIVE);
	let settings: unknown = {};
	try {
		settings = JSON.parse(await readFile(settingsPath, "utf8")) as unknown;
	} catch {
		settings = {};
	}
	if (existsSync(preload) && claudeSettingsCarryPreload(settings, preload)) {
		return ready(
			"Agent status summaries",
			"preload is in Claude settings; restart the Claude daemon if this session started before install",
		);
	}
	return setup(
		"Agent status summaries",
		"rerun the Claude adapter, then restart the Claude daemon so background workers skip the status-line summary",
	);
}

export async function usageReadDoctorCheck(options: {
	factoryRoot: string;
	runtime: RuntimeManifest | null;
	env?: Record<string, string | undefined>;
	home?: string;
}): Promise<DoctorCheck | null> {
	const descriptor = options.runtime?.capabilities["usage.read"];
	if (!descriptor?.available) return null;
	const env = options.env ?? process.env;
	const invocation = descriptor.invocation ?? "";
	if (
		invocation.startsWith("scripts/") &&
		!existsSync(join(options.factoryRoot, invocation))
	) {
		return setup(
			"Host usage telemetry",
			`missing ${invocation}; reinstall the pack`,
			false,
		);
	}
	const host = options.runtime?.adapter ?? env.DELIVERY_HOST?.trim();
	const probe = await probeHostUsageStore({
		host,
		env,
		home: options.home,
	});
	if (probe.readable) {
		return ready(
			"Host usage telemetry",
			`${probe.host} local usage store readable (${probe.detail})`,
			false,
		);
	}
	return setup(
		"Host usage telemetry",
		`${probe.reason ?? "local usage store is unreadable"}; dispatches stay unblocked and record source: unavailable`,
		false,
	);
}

const CLAUDE_DESKTOP_ADAPTER = "claude-desktop";

async function claudeDesktopGuardCheck(
	options: {
		factoryRoot: string;
		runtime: RuntimeManifest | null;
		env: Record<string, string | undefined>;
	},
	evidence: boolean,
	invocation: string,
): Promise<DoctorCheck> {
	const hooksPath =
		options.env.CLAUDE_DESKTOP_HOOKS_FILE ||
		join(options.env.HOME?.trim() || homedir(), ".claude", "settings.json");
	const present = existsSync(hooksPath);
	let live = false;
	try {
		live = claudeSettingsContainGuard(
			JSON.parse(await readFile(hooksPath, "utf8")) as unknown,
			options.factoryRoot,
		);
	} catch {
		live = false;
	}
	const enforced =
		options.runtime?.capabilities["mutation.guard"]?.enforcement === "enforced";
	if (enforced && evidence && live) {
		return ready("Mutation guard", invocation);
	}
	if (enforced) {
		return setup(
			"Mutation guard",
			`the runtime manifest records an enforced guard, but the local Code hook file ${present ? `${hooksPath} does not carry the verified denial hook` : `${hooksPath} is missing`}; restore it and rerun the Claude Desktop adapter`,
		);
	}
	if (options.runtime?.profile === "read-only") {
		return {
			...limitation(
				"Mutation guard",
				"read-only profile is declared in the runtime manifest, so no denial hook is merged into the local Code hook file",
			),
			readOnlyInstall: true,
		};
	}
	if (present) {
		return setup(
			"Mutation guard",
			`a local Code hook file exists at ${hooksPath} but its denial hook is not verified; rerun the Claude Desktop adapter to upgrade to the full-lifecycle profile`,
		);
	}
	return {
		...limitation(
			"Mutation guard",
			`no local Code hook file at ${hooksPath}, so this install runs the read-only profile; create the Code settings file and rerun the Claude Desktop adapter to upgrade`,
		),
		readOnlyInstall: true,
	};
}

export async function mutationGuardDoctorCheck(options: {
	factoryRoot: string;
	runtime: RuntimeManifest | null;
	env: Record<string, string | undefined>;
}): Promise<DoctorCheck> {
	const guard = options.runtime?.capabilities["mutation.guard"];
	const evidence = existsSync(
		join(options.factoryRoot, ".mutation-guard-enforced"),
	);
	const invocation = guard?.invocation ?? "";
	if (
		options.runtime?.adapter === CLAUDE_DESKTOP_ADAPTER ||
		invocation.includes(CLAUDE_DESKTOP_ADAPTER)
	) {
		return claudeDesktopGuardCheck(options, evidence, invocation);
	}
	if (invocation.includes("claude-code")) {
		const settingsPath =
			options.env.CLAUDE_SETTINGS_FILE ??
			join(homedir(), ".claude", "settings.json");
		let live = false;
		try {
			live = claudeSettingsContainGuard(
				JSON.parse(await readFile(settingsPath, "utf8")) as unknown,
				options.factoryRoot,
			);
		} catch {
			live = false;
		}
		return guard?.enforcement === "enforced" && evidence && live
			? ready("Mutation guard", invocation)
			: setup(
					"Mutation guard",
					"rerun the Claude adapter to install and verify its PreToolUse hook",
				);
	}
	if (invocation.includes("cursor")) {
		const hooksPath =
			options.env.CURSOR_HOOKS_FILE || join(homedir(), ".cursor", "hooks.json");
		let live = false;
		try {
			live = cursorHooksContainGuard(
				JSON.parse(await readFile(hooksPath, "utf8")) as unknown,
				options.factoryRoot,
			);
		} catch {
			live = false;
		}
		if (guard?.enforcement === "enforced" && evidence && live) {
			return ready("Mutation guard", invocation);
		}
		if (
			guard?.enforcement === "enforced" &&
			evidence &&
			isMountedStoreRoot(options.factoryRoot, options.env) &&
			existsSync(join(options.factoryRoot, "scripts", "cursor-store-hook.ts"))
		) {
			return setup(
				"Mutation guard",
				`mounted store has enforced guard evidence but the local hook file does not verify; run: ${storeHookBootstrapCommand(
					options.factoryRoot,
					options.env.CURSOR_HOOKS_FILE,
				)}`,
			);
		}
		return setup(
			"Mutation guard",
			"rerun the Cursor adapter to install and verify its hooks.json denial hook",
		);
	}
	if (invocation.includes("codex")) {
		const codexHome = options.env.CODEX_HOME ?? join(homedir(), ".codex");
		const hooksPath =
			options.env.CODEX_HOOKS_FILE ?? join(codexHome, "hooks.json");
		let live = false;
		try {
			live = codexHooksContainGuard(
				JSON.parse(await readFile(hooksPath, "utf8")) as unknown,
				options.factoryRoot,
			);
		} catch {
			live = false;
		}
		return guard?.enforcement === "enforced" && evidence && live
			? ready("Mutation guard", invocation)
			: setup(
					"Mutation guard",
					"rerun the Codex adapter to install and verify its hooks.json PreToolUse hook",
				);
	}
	if (guard?.enforcement === "enforced" && evidence) {
		return ready("Mutation guard", invocation || "verified hook");
	}
	return limitation(
		"Mutation guard",
		"mutating stages stay blocked; reinstall with --adapter cursor, --adapter claude-code, --adapter claude-desktop, or --adapter codex to install and verify a denial hook",
	);
}

export function formatDoctorVerdict(report: DoctorReport): string {
	const readiness = doctorReadiness(
		report.checks,
		report.profile === "read-only" ? "read-only" : undefined,
	);
	if (!readiness.readOnlyReady) {
		return "Read-only lifecycle is not ready. Fix the required items above.";
	}
	if (readiness.fullLifecycleReady) {
		return "Full lifecycle is ready. Human-owned actions still need an operator.";
	}
	const bun = report.checks.find((check) => check.name === "Bun runtime");
	const mutation = report.checks.find(
		(check) => check.name === "Mutation guard",
	);
	const skew = report.checks.find(
		(check) => check.name === "Constitution skew",
	);
	const parts = ["Read-only lifecycle is available."];
	if (readiness.profile === "read-only") {
		const hostProfileCheck = report.checks.find(
			(check) => check.name === "Host profile",
		);
		parts.push(
			hostProfileCheck && !hostProfileCheck.ok
				? "Host profile is read-only here, but the runtime manifest declares an enforced guard, so stage gating still allows mutating stages."
				: "Host profile is read-only; mutating stages need a full-lifecycle host.",
		);
	}
	if (bun && !bun.ok) {
		parts.push("Install the pinned Bun runtime so gates match package.json.");
	}
	if (mutation && !mutation.ok) {
		parts.push("Mutating stages need a verified denial hook.");
	}
	if (skew && !skew.ok) {
		parts.push(
			"Re-sync installed hosts so active run contracts match the constitution.",
		);
	}
	parts.push("Optional setup items remain above.");
	return parts.join(" ");
}

export function formatDoctorReport(
	report: DoctorReport,
	options: FormatDoctorOptions = {},
): string {
	const categories: DoctorCategory[] = [
		"Ready now",
		"Needs setup",
		"Host limitation",
		"Human-owned",
	];
	const sections = categories
		.map((category) => {
			const rows = report.checks.filter((check) => {
				if (check.category !== category) return false;
				if (options.onlyUnresolved) return !check.ok;
				return true;
			});
			if (rows.length === 0) return "";
			return [
				category.toUpperCase(),
				...rows.map(
					(check) => `${check.ok ? "✓" : "✗"} ${check.name} - ${check.detail}`,
				),
			].join("\n");
		})
		.filter(Boolean);
	return ["Delivery doctor", ...sections, formatDoctorVerdict(report)].join(
		"\n\n",
	);
}

if (import.meta.main) {
	const factoryRoot =
		process.env.DELIVERY_FACTORY_ROOT ?? join(import.meta.dir, "..");
	const report = await runDoctor({
		factoryRoot,
		cwd: process.cwd(),
	});
	console.log(formatDoctorReport(report));
	process.exit(report.readOnlyReady ? 0 : 1);
}
