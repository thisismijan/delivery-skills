import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { type BootstrapSpend, bootstrapFacts } from "./conductor-bootstrap";
import { type Config, loadConfig } from "./config";
import { resolveStateRoot } from "./improvement-state";
import { DEFAULT_DELIVERY_LEVEL, DeliveryLevel, parseLevel } from "./levels";
import { resolveHostId } from "./mcp-inventory";
import {
	CATALOGUE_PATH,
	envModelOverrides,
	loadModelCatalogue,
	loadModelInventory,
	loadModelOverrides,
	modelInventoryRelativePath,
	resolveAvailableModel,
	resolveSecondFamily,
} from "./model-catalogue";
import { type NextAction, selectNextAction } from "./next-action";
import { type RuntimeManifest, loadRuntimeManifest } from "./runtime-manifest";
import { resolveGitRepositoryRoot } from "./safe-git";
import {
	type FrozenRunContract,
	contractLevel,
	defaultFactoryRoot,
	parseFrozenRunContract,
} from "./sdlc-constitution";
import {
	type SdlcStage,
	SdlcStageSchema,
	startSessionDispatch,
} from "./sessions";
import { runStagePreflight } from "./stage-preflight";
import { ModelTier, SafePathSegment } from "./task-profile";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const STEP_GATE_INVOCATION =
	"delivery step <stage> [--repo <root>] [--run-id <id>] [--ticket <key>] [--contract <path>] [--level <min|standard|max>] [--args <raw>] [--status <status>] [--start-session --subagent <name> --tier <tier>]";

export const STEP_GATE_BUDGET_PAUSE_EXIT_CODE = 3;

const NO_MODEL_STAGES = new Set([
	"init",
	"archive",
	"improve-apply",
	"improve-rollback",
]);

const FRONTIER_REQUIRED_STAGES = new Set([
	"draft",
	"execute",
	"address-comments",
	"review",
	"ship",
	"auto",
	"improve",
]);

const STAGE_TO_SDLC_STAGE: Readonly<Record<string, SdlcStage>> = {
	discover: "discover",
	triage: "triage",
	groom: "groom",
	draft: "draft",
	execute: "execute",
	review: "review",
	address: "address",
	"address-comments": "address",
	ship: "ship",
	archive: "archive",
	verify: "verify",
	retro: "retro",
	improve: "improve",
};

const StepGateContractSchema = z.object({
	path: z.string().min(1),
	hash: z.string().min(1),
	runId: z.string().min(1),
	planVersion: z.number().int().positive(),
	level: DeliveryLevel,
});

const StepGateSpendSchema = z.object({
	mode: z.enum(["report", "enforce"]),
	recorded: z.boolean(),
	spent: z.number().nonnegative(),
	ceiling: z.number().positive().nullable(),
	source: z.string().nullable(),
	gate: z.enum(["continue", "report", "pause"]),
	status: z.literal("[paused: budget]").optional(),
});

const StepGateModelsSchema = z.object({
	inventoryPath: z.string().min(1),
	host: z.string().optional(),
	standard: z.string().nullable(),
	frontier: z.string().nullable(),
	secondFamily: z.string().nullable(),
});

const StepGateSessionDispatchSchema = z.object({
	id: z.string().min(1),
	status: z.string().min(1),
	path: z.string().min(1),
	subagent: z.string().min(1),
	tier: ModelTier,
	model: z.string().min(1),
});

export const StepGateResultSchema = z.object({
	ok: z.boolean(),
	stage: z.string().min(1),
	repoRoot: z.string().min(1),
	level: DeliveryLevel.nullable(),
	config: z.record(z.string(), z.unknown()).nullable(),
	contract: StepGateContractSchema.nullable(),
	nextAction: z.record(z.string(), z.unknown()).nullable(),
	spend: StepGateSpendSchema.nullable(),
	models: StepGateModelsSchema.nullable(),
	sessionDispatch: StepGateSessionDispatchSchema.nullable(),
	preflight: z.object({
		ok: z.boolean(),
		checks: z.array(
			z.object({
				id: z.enum([
					"constitution",
					"mutationGate",
					"runContract",
					"workItemConfig",
				]),
				status: z.enum(["passed", "failed", "skipped"]),
				ok: z.boolean(),
				detail: z.string(),
			}),
		),
		handoff: z
			.object({
				stage: z.string(),
				resumeCommand: z.string(),
				brief: z.string(),
			})
			.optional(),
	}),
	failures: z.array(z.string()),
});

export type StepGateResult = z.infer<typeof StepGateResultSchema>;

export interface StepGateArgs {
	stage: string;
	repoRoot?: string;
	manifestPath?: string;
	runId?: string;
	ticketKey?: string;
	contractPath?: string;
	level?: string;
	args?: string;
	status?: string;
	contextPath?: string;
	host?: string;
	preferFamily?: string;
	startSession?: boolean;
	subagent?: string;
	tier?: ModelTier;
	dispatchId?: string;
	sessionId?: string;
	note?: string;
}

const VALUE_FLAGS = {
	"--repo": "repoRoot",
	"--manifest": "manifestPath",
	"--run-id": "runId",
	"--ticket": "ticketKey",
	"--contract": "contractPath",
	"--level": "level",
	"--args": "args",
	"--status": "status",
	"--context": "contextPath",
	"--host": "host",
	"--prefer-family": "preferFamily",
	"--subagent": "subagent",
	"--tier": "tier",
	"--id": "dispatchId",
	"--session": "sessionId",
	"--note": "note",
} as const;

type ValueFlagKey = (typeof VALUE_FLAGS)[keyof typeof VALUE_FLAGS];

export function parseStepGateArgs(argv: readonly string[]): StepGateArgs {
	const positional: string[] = [];
	const values: Partial<Record<ValueFlagKey, string>> = {};
	let startSession = false;

	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index] as string;
		if (arg === "--start-session") {
			startSession = true;
			continue;
		}
		if (!arg.startsWith("--")) {
			positional.push(arg);
			continue;
		}
		const key = VALUE_FLAGS[arg as keyof typeof VALUE_FLAGS];
		if (!key) throw new Error(`unknown flag ${arg}`);
		if (values[key] !== undefined) throw new Error(`duplicate flag ${arg}`);
		const value = argv[index + 1];
		if (value === undefined || value.startsWith("--")) {
			throw new Error(`${arg} requires a value`);
		}
		values[key] = value;
		index += 1;
	}

	if (positional.length !== 1) {
		throw new Error("expected <stage>");
	}

	const parsedTier =
		values.tier !== undefined ? ModelTier.parse(values.tier) : undefined;

	return {
		stage: positional[0] as string,
		...(values.repoRoot !== undefined ? { repoRoot: values.repoRoot } : {}),
		...(values.manifestPath !== undefined
			? { manifestPath: values.manifestPath }
			: {}),
		...(values.runId !== undefined ? { runId: values.runId } : {}),
		...(values.ticketKey !== undefined ? { ticketKey: values.ticketKey } : {}),
		...(values.contractPath !== undefined
			? { contractPath: values.contractPath }
			: {}),
		...(values.level !== undefined ? { level: values.level } : {}),
		...(values.args !== undefined ? { args: values.args } : {}),
		...(values.status !== undefined ? { status: values.status } : {}),
		...(values.contextPath !== undefined
			? { contextPath: values.contextPath }
			: {}),
		...(values.host !== undefined ? { host: values.host } : {}),
		...(values.preferFamily !== undefined
			? { preferFamily: values.preferFamily }
			: {}),
		...(startSession ? { startSession: true } : {}),
		...(values.subagent !== undefined ? { subagent: values.subagent } : {}),
		...(parsedTier !== undefined ? { tier: parsedTier } : {}),
		...(values.dispatchId !== undefined
			? { dispatchId: values.dispatchId }
			: {}),
		...(values.sessionId !== undefined ? { sessionId: values.sessionId } : {}),
		...(values.note !== undefined ? { note: values.note } : {}),
	};
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export interface EvaluateStepGateOptions extends StepGateArgs {
	factoryRoot?: string;
	cwd?: string;
	env?: NodeJS.ProcessEnv;
}

export async function evaluateStepGate(
	options: EvaluateStepGateOptions,
): Promise<{ result: StepGateResult; exitCode: number }> {
	const env = options.env ?? process.env;
	const cwd = options.cwd ?? process.cwd();
	const factoryRoot =
		options.factoryRoot ?? env.DELIVERY_FACTORY_ROOT ?? defaultFactoryRoot();
	const repoRoot = options.repoRoot
		? resolve(options.repoRoot)
		: (resolveGitRepositoryRoot(cwd) ?? resolve(cwd));
	const manifestPath = options.manifestPath
		? resolve(options.manifestPath)
		: join(factoryRoot, "runtime-manifest.json");
	const stateRoot = resolveStateRoot(env, repoRoot);

	// 1. Constitution, mutation gate, frozen run contract, work-item config.
	const preflight = await runStagePreflight({
		stage: options.stage,
		repoRoot,
		manifestPath,
		...(options.contractPath !== undefined
			? { contractPath: options.contractPath }
			: options.runId !== undefined
				? { runId: options.runId }
				: {}),
		ticketKey: options.ticketKey,
		factoryRoot,
		env,
	});
	const failures: string[] = [...preflight.failures];
	const contractCheck = preflight.checks.find(
		(check) => check.id === "runContract",
	);

	// Resolve frozen contract when present and valid.
	let contractPath: string | undefined;
	if (options.contractPath !== undefined) {
		contractPath = options.contractPath;
	} else if (options.runId !== undefined) {
		const safeId = SafePathSegment.safeParse(options.runId);
		if (safeId.success) {
			const candidate = join(
				stateRoot,
				"runs",
				`${safeId.data}.run-contract.json`,
			);
			if (existsSync(candidate)) contractPath = candidate;
		}
	}

	let frozen: FrozenRunContract | null = null;
	if (
		contractPath !== undefined &&
		contractCheck?.status === "passed" &&
		existsSync(contractPath)
	) {
		try {
			frozen = parseFrozenRunContract(
				JSON.parse(readFileSync(contractPath, "utf8")),
			);
			if (options.runId !== undefined && frozen.runId !== options.runId) {
				failures.push(
					`runContract: contract runId '${frozen.runId}' does not match --run-id '${options.runId}'`,
				);
			}
		} catch (error) {
			failures.push(`runContract: ${errorMessage(error)}`);
		}
	}

	const effectiveRunId = options.runId ?? frozen?.runId;

	// 2. Level enforcement & config resolution.
	const requestedLevel =
		options.level ?? (env.DELIVERY_LEVEL?.trim() || undefined);
	let level: DeliveryLevel | null = null;
	if (frozen !== null) {
		try {
			const levelResult = contractLevel(frozen, requestedLevel);
			level = levelResult.level;
			if (!levelResult.ok) {
				failures.push(
					`level: ${levelResult.reason ?? "requested level does not match frozen run contract"}`,
				);
			}
		} catch (error) {
			level = frozen.level ?? DEFAULT_DELIVERY_LEVEL;
			failures.push(`level: ${errorMessage(error)}`);
		}
	} else {
		try {
			level = parseLevel(requestedLevel);
		} catch (error) {
			level = null;
			failures.push(`level: ${errorMessage(error)}`);
		}
	}

	const effectiveEnv: NodeJS.ProcessEnv = {
		...env,
		...(level !== null ? { DELIVERY_LEVEL: level } : {}),
	};

	let config: Config | null = null;
	try {
		config = loadConfig(effectiveEnv);
	} catch (error) {
		failures.push(`config: ${errorMessage(error)}`);
	}

	// 3. Bootstrap facts (next action, spend snapshot, budget gate).
	let nextAction: NextAction | null = null;
	let spend: (BootstrapSpend & { status?: "[paused: budget]" }) | null = null;
	let context: unknown;
	if (options.contextPath !== undefined) {
		try {
			context = JSON.parse(readFileSync(options.contextPath, "utf8"));
		} catch (error) {
			failures.push(`context: ${errorMessage(error)}`);
		}
	}

	if (effectiveRunId !== undefined && config !== null) {
		const statusArg =
			options.status === undefined || options.status === "-"
				? null
				: options.status;
		try {
			const facts = await bootstrapFacts({
				repoRoot,
				runId: effectiveRunId,
				args: options.args ?? options.ticketKey ?? "",
				status: statusArg,
				context,
				env: effectiveEnv,
			});
			nextAction = facts.nextAction;
			if (facts.spend !== null) {
				spend =
					facts.spend.gate === "pause"
						? { ...facts.spend, status: "[paused: budget]" }
						: facts.spend;
			}
		} catch (error) {
			if (contractCheck?.ok !== false) {
				failures.push(`bootstrap: ${errorMessage(error)}`);
			}
		}
	} else if (options.args !== undefined) {
		const statusArg =
			options.status === undefined || options.status === "-"
				? null
				: options.status;
		try {
			nextAction = selectNextAction({
				args: options.args,
				status: statusArg,
			});
		} catch (error) {
			failures.push(`nextAction: ${errorMessage(error)}`);
		}
	}

	// 4. Required model tier resolution against host-scoped model inventory.
	let runtime: RuntimeManifest | undefined;
	try {
		runtime = await loadRuntimeManifest(manifestPath);
	} catch {
		// Preflight already records manifest unavailability when applicable.
	}
	const host = resolveHostId({
		host: options.host,
		env: effectiveEnv,
		runtime,
	});
	const requiresModels = !NO_MODEL_STAGES.has(options.stage);
	const requiresFrontier = FRONTIER_REQUIRED_STAGES.has(options.stage);

	let models: StepGateResult["models"] = null;
	try {
		const loadedInventory = await loadModelInventory(repoRoot, host);
		if (!loadedInventory) {
			if (requiresModels) {
				failures.push(
					`models: runtime model inventory is missing (${modelInventoryRelativePath(host)})`,
				);
			}
		} else {
			const catalogueFile = join(factoryRoot, "model-catalogue.json");
			const catalogue = await loadModelCatalogue(
				existsSync(catalogueFile) ? catalogueFile : CATALOGUE_PATH,
			);
			const loadedOverrides = await loadModelOverrides(repoRoot, host);
			const resolveOptions = {
				preferFamily: options.preferFamily ?? config?.preferredModelFamily,
				overrides: loadedOverrides?.overrides ?? null,
				envOverrides: envModelOverrides(effectiveEnv),
			};

			let standardModel: string | null = null;
			try {
				standardModel = resolveAvailableModel(
					catalogue,
					"standard",
					loadedInventory.inventory,
					resolveOptions,
				).model;
			} catch (error) {
				if (requiresModels) {
					failures.push(`models: ${errorMessage(error)}`);
				}
			}

			let frontierModel: string | null = null;
			try {
				frontierModel = resolveAvailableModel(
					catalogue,
					"frontier",
					loadedInventory.inventory,
					resolveOptions,
				).model;
			} catch (error) {
				if (requiresFrontier) {
					failures.push(`models: ${errorMessage(error)}`);
				}
			}

			let secondFamilyModel: string | null = null;
			if (standardModel !== null) {
				try {
					secondFamilyModel =
						resolveSecondFamily(
							catalogue,
							"standard",
							loadedInventory.inventory,
							resolveOptions,
						).otherFamily?.model ?? null;
				} catch {
					secondFamilyModel = null;
				}
			}

			models = {
				inventoryPath: loadedInventory.path,
				...(host ? { host } : {}),
				standard: standardModel,
				frontier: frontierModel,
				secondFamily: secondFamilyModel,
			};
		}
	} catch (error) {
		if (requiresModels) {
			failures.push(`models: ${errorMessage(error)}`);
		}
	}

	// 5. Validate optional session dispatch parameters BEFORE any side effects.
	const dispatchTier: ModelTier = options.tier ?? "standard";
	let dispatchModel: string | null = null;
	let sdlcStage: SdlcStage | null = null;
	if (options.startSession) {
		if (!effectiveRunId) {
			failures.push("session: --start-session requires --run-id or a contract");
		}
		if (!options.subagent) {
			failures.push("session: --start-session requires --subagent <name>");
		}
		const mapped = STAGE_TO_SDLC_STAGE[options.stage];
		if (!mapped) {
			failures.push(
				`session: stage '${options.stage}' cannot register a session dispatch`,
			);
		} else {
			sdlcStage = SdlcStageSchema.parse(mapped);
		}
		if (dispatchTier === "standard") {
			dispatchModel = models?.standard ?? null;
		} else if (dispatchTier === "frontier") {
			dispatchModel = models?.frontier ?? null;
		} else {
			dispatchModel = null;
		}
		if (dispatchModel === null) {
			failures.push(
				`session: no resolved ${dispatchTier} model available for session dispatch`,
			);
		}
	}

	const isBudgetPause = spend?.gate === "pause";
	let sessionDispatch: StepGateResult["sessionDispatch"] = null;
	let ok = false;
	let exitCode = 1;

	if (failures.length > 0) {
		ok = false;
		exitCode = 1;
	} else if (isBudgetPause) {
		ok = false;
		exitCode = STEP_GATE_BUDGET_PAUSE_EXIT_CODE;
	} else {
		if (
			options.startSession &&
			effectiveRunId &&
			options.subagent &&
			sdlcStage &&
			dispatchModel
		) {
			const started = await startSessionDispatch(
				stateRoot,
				effectiveRunId,
				{
					stage: sdlcStage,
					subagent: options.subagent,
					model: dispatchModel,
					tier: dispatchTier,
					...(options.ticketKey !== undefined
						? { key: options.ticketKey }
						: {}),
					...(options.dispatchId !== undefined
						? { id: options.dispatchId }
						: {}),
					...(options.sessionId !== undefined
						? { sessionId: options.sessionId }
						: {}),
					...(host !== undefined ? { host } : {}),
					...(options.note !== undefined ? { note: options.note } : {}),
				},
				{
					factoryRoot,
					manifestPath,
					env: effectiveEnv,
				},
			);
			sessionDispatch = {
				id: started.record.id,
				status: started.record.status,
				path: started.path,
				subagent: started.record.subagent,
				tier: dispatchTier,
				model: dispatchModel,
			};
		}
		ok = true;
		exitCode = 0;
	}

	const result = StepGateResultSchema.parse({
		ok,
		stage: options.stage,
		repoRoot,
		level,
		config: config ? (config as Record<string, unknown>) : null,
		contract:
			frozen && contractPath
				? {
						path: contractPath,
						hash: frozen.contractHash,
						runId: frozen.runId,
						planVersion: frozen.planVersion,
						level: frozen.level ?? DEFAULT_DELIVERY_LEVEL,
					}
				: null,
		nextAction: nextAction ? (nextAction as Record<string, unknown>) : null,
		spend,
		models,
		sessionDispatch,
		preflight: {
			ok: preflight.ok,
			checks: preflight.checks,
			...(preflight.handoff ? { handoff: preflight.handoff } : {}),
		},
		failures,
	});

	return { result, exitCode };
}

export async function runStepGateCli(
	argv: readonly string[],
	options: {
		factoryRoot?: string;
		cwd?: string;
		env?: NodeJS.ProcessEnv;
	} = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	if (argv.includes("--help") || argv.includes("-h")) {
		return {
			exitCode: 0,
			stdout: `usage: ${STEP_GATE_INVOCATION}\n`,
			stderr: "",
		};
	}
	let parsed: StepGateArgs;
	try {
		parsed = parseStepGateArgs(argv);
	} catch (error) {
		return {
			exitCode: 2,
			stdout: "",
			stderr: `${errorMessage(error)}\nusage: ${STEP_GATE_INVOCATION}\n`,
		};
	}
	const { result, exitCode } = await evaluateStepGate({
		...parsed,
		factoryRoot: options.factoryRoot,
		cwd: options.cwd,
		env: options.env,
	});
	const stderr = result.preflight.handoff
		? `${result.preflight.handoff.brief}\n`
		: "";
	return {
		exitCode,
		stdout: `${JSON.stringify(result)}\n`,
		stderr,
	};
}

if (import.meta.main) {
	const outcome = await runStepGateCli(process.argv.slice(2));
	if (outcome.stdout) process.stdout.write(outcome.stdout);
	if (outcome.stderr) process.stderr.write(outcome.stderr);
	process.exit(outcome.exitCode);
}
