import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveStateRoot } from "./improvement-state";
import { type RuntimeManifest, loadRuntimeManifest } from "./runtime-manifest";
import {
	type ConstitutionBundle,
	checkRunContract,
	defaultFactoryRoot,
	loadConstitution,
	parseFrozenRunContract,
} from "./sdlc-constitution";
import { type HandoffBrief, canStartStage } from "./stage-gating";
import { SafePathSegment } from "./task-profile";
import { describeSelection, workItemSelectionStatus } from "./work-item-config";

export const STAGE_PREFLIGHT_INVOCATION =
	"scripts/stage-preflight.ts <stage> <repo-root> <runtime-manifest.json> [--contract <run-contract.json> | --run-id <run-id>] [--ticket <work-item-key>]";

export const WORK_ITEM_STAGES = new Set([
	"draft",
	"execute",
	"address-comments",
]);

export type PreflightCheckId =
	| "constitution"
	| "mutationGate"
	| "runContract"
	| "workItemConfig";

export interface PreflightCheck {
	id: PreflightCheckId;
	status: "passed" | "failed" | "skipped";
	ok: boolean;
	detail: string;
}

export interface StagePreflightResult {
	ok: boolean;
	stage: string;
	checks: PreflightCheck[];
	failures: string[];
	handoff?: HandoffBrief;
}

export interface StagePreflightArgs {
	stage: string;
	repoRoot: string;
	manifestPath: string;
	contractPath?: string;
	runId?: string;
	ticketKey?: string;
}

const FLAG_KEYS = {
	"--contract": "contractPath",
	"--run-id": "runId",
	"--ticket": "ticketKey",
} as const;
type FlagKey = (typeof FLAG_KEYS)[keyof typeof FLAG_KEYS];

export function parseStagePreflightArgs(
	argv: readonly string[],
): StagePreflightArgs {
	const positional: string[] = [];
	const flags: Partial<Record<FlagKey, string>> = {};
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index] as string;
		if (!arg.startsWith("--")) {
			positional.push(arg);
			continue;
		}
		const key = FLAG_KEYS[arg as keyof typeof FLAG_KEYS];
		if (!key) throw new Error(`unknown flag ${arg}`);
		if (flags[key] !== undefined) throw new Error(`duplicate flag ${arg}`);
		const value = argv[index + 1];
		if (value === undefined || value.startsWith("--")) {
			throw new Error(`${arg} requires a value`);
		}
		flags[key] = value;
		index += 1;
	}
	if (positional.length !== 3) {
		throw new Error("expected <stage> <repo-root> <runtime-manifest.json>");
	}
	if (flags.contractPath !== undefined && flags.runId !== undefined) {
		throw new Error("--contract and --run-id are mutually exclusive");
	}
	const [stage, repoRoot, manifestPath] = positional as [
		string,
		string,
		string,
	];
	return { stage, repoRoot, manifestPath, ...flags };
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function outcome(
	id: PreflightCheckId,
	status: PreflightCheck["status"],
	detail: string,
): PreflightCheck {
	return { id, status, ok: status !== "failed", detail };
}

function checkConstitution(factoryRoot: string): {
	check: PreflightCheck;
	constitution?: ConstitutionBundle;
} {
	try {
		const constitution = loadConstitution(factoryRoot);
		const { document, hash } = constitution;
		return {
			constitution,
			check: outcome(
				"constitution",
				"passed",
				`${document.id} v${document.version} ${hash}`,
			),
		};
	} catch (error) {
		return { check: outcome("constitution", "failed", errorMessage(error)) };
	}
}

async function checkMutationGate(options: StagePreflightArgs): Promise<{
	check: PreflightCheck;
	runtime?: RuntimeManifest;
	handoff?: HandoffBrief;
}> {
	try {
		const runtime = await loadRuntimeManifest(options.manifestPath);
		const key = options.ticketKey;
		const result = canStartStage({
			stage: options.stage,
			runtime,
			args:
				WORK_ITEM_STAGES.has(options.stage) && key !== undefined ? [key] : [],
		});
		return {
			runtime,
			...(result.handoff ? { handoff: result.handoff } : {}),
			check: result.allowed
				? outcome("mutationGate", "passed", `stage ${options.stage} may start`)
				: outcome(
						"mutationGate",
						"failed",
						result.reason ?? `stage ${options.stage} may not start`,
					),
		};
	} catch (error) {
		return { check: outcome("mutationGate", "failed", errorMessage(error)) };
	}
}

function checkContract(
	options: StagePreflightArgs & { env: NodeJS.ProcessEnv },
	constitution: ConstitutionBundle | undefined,
): PreflightCheck {
	if (options.contractPath === undefined && options.runId === undefined) {
		return outcome("runContract", "skipped", "no run contract provided");
	}
	if (!constitution) {
		return outcome(
			"runContract",
			"failed",
			"the run contract cannot be checked without the live constitution",
		);
	}
	try {
		const path =
			options.contractPath ??
			join(
				resolveStateRoot(options.env, options.repoRoot),
				"runs",
				`${SafePathSegment.parse(options.runId)}.run-contract.json`,
			);
		if (options.contractPath === undefined && !existsSync(path)) {
			return outcome("runContract", "skipped", "no run contract exists");
		}
		const frozen = parseFrozenRunContract(
			JSON.parse(readFileSync(path, "utf8")),
		);
		const result = checkRunContract({
			frozen,
			constitution,
			stage: options.stage,
			ticketKey: options.ticketKey,
		});
		return result.ok
			? outcome("runContract", "passed", path)
			: outcome("runContract", "failed", result.reason ?? "contract rejected");
	} catch (error) {
		return outcome("runContract", "failed", errorMessage(error));
	}
}

async function checkWorkItemConfig(
	options: StagePreflightArgs,
	runtime: RuntimeManifest | undefined,
): Promise<PreflightCheck> {
	if (!WORK_ITEM_STAGES.has(options.stage)) {
		return outcome(
			"workItemConfig",
			"skipped",
			"stage does not require a work-item provider",
		);
	}
	if (!runtime) {
		return outcome(
			"workItemConfig",
			"failed",
			"the runtime manifest is unavailable",
		);
	}
	try {
		const status = await workItemSelectionStatus(options.repoRoot, runtime, {
			factoryRoot: dirname(options.manifestPath),
		});
		if (status.state === "ready" && status.selection) {
			return outcome(
				"workItemConfig",
				"passed",
				describeSelection(status.selection),
			);
		}
		return outcome(
			"workItemConfig",
			"failed",
			status.remedy ?? `work-item provider is ${status.state}`,
		);
	} catch (error) {
		return outcome("workItemConfig", "failed", errorMessage(error));
	}
}

export async function runStagePreflight(
	options: StagePreflightArgs & {
		factoryRoot?: string;
		env?: NodeJS.ProcessEnv;
	},
): Promise<StagePreflightResult> {
	const env = options.env ?? process.env;
	const { check: constitutionCheck, constitution } = checkConstitution(
		options.factoryRoot ?? defaultFactoryRoot(),
	);
	const {
		check: gateCheck,
		runtime,
		handoff,
	} = await checkMutationGate(options);
	const checks = [
		constitutionCheck,
		gateCheck,
		checkContract({ ...options, env }, constitution),
		await checkWorkItemConfig(options, runtime),
	];
	return {
		ok: checks.every((check) => check.ok),
		stage: options.stage,
		checks,
		failures: checks
			.filter((check) => !check.ok)
			.map((check) => `${check.id}: ${check.detail}`),
		...(handoff ? { handoff } : {}),
	};
}

if (import.meta.main) {
	let args: StagePreflightArgs;
	try {
		args = parseStagePreflightArgs(process.argv.slice(2));
	} catch (error) {
		console.error(
			`${errorMessage(error)}\nusage: ${STAGE_PREFLIGHT_INVOCATION}`,
		);
		process.exit(2);
	}
	const result = await runStagePreflight(args);
	console.log(JSON.stringify(result));
	if (result.handoff) console.error(result.handoff.brief);
	process.exit(result.ok ? 0 : 1);
}
