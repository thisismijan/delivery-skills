import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { DeliveryLevel, LEVEL_SETTINGS, parseLevel } from "./levels";
import { normalizePlannedPaths, overlappingPaths } from "./planned-paths";
import { parseQuietHours } from "./quiet-hours";
import { HostId } from "./runtime-manifest";

// These mirror LEVEL_SETTINGS.standard (levels.test.ts compares them) and the
// skill checks parse them out of this file as text, so keep each on one line.
export const DEFAULT_MAX_FIX_ATTEMPTS = 2;
export const DEFAULT_MAX_PARALLEL_WORKTREES = 4;
export const DEFAULT_MAX_REVIEW_ROUNDS = 3;
export const DEFAULT_MODEL_ESCALATE_AFTER_ROUNDS = 2;
export const DEFAULT_MODEL_ESCALATE_AFTER_FIX_ATTEMPTS = 2;
export const DEFAULT_ROUTING_PROFILING = "off" as const;
export const DEFAULT_BUDGET_MODE = "report" as const;
export const DEFAULT_BUDGET_SOFT_FRACTION = 0.5;
export const DEFAULT_WORKER_IDLE_MINUTES = 20;
export const DEFAULT_MR_COMMENT_WAIT_MINUTES = 30;
export const DEFAULT_REVIEW_SETTLE_MINUTES = 30;
export const DEFAULT_REVIEW_TIMEZONE = "UTC";
// The cap on changes awaiting the operator, counting workers that will open
// one, before auto holds back new dispatches.
export const DEFAULT_MAX_AWAITING_REVIEW = 5;

// An environment variable named here, when present, wins over the level.
export const LEVEL_OVERRIDES = {
	MAX_PARALLEL_WORKTREES: "maxParallelWorktrees",
	MAX_FIX_ATTEMPTS: "maxFixAttempts",
	MAX_REVIEW_ROUNDS: "maxReviewRounds",
	MODEL_ESCALATE_AFTER_ROUNDS: "modelEscalateAfterRounds",
	MODEL_ESCALATE_AFTER_FIX_ATTEMPTS: "modelEscalateAfterFixAttempts",
} as const;

const DEFAULT_FACTORY_AUTHORS = "factory,delivery-bot";
const MODEL_TIERS = ["sonnet", "opus"] as const;
const PLAIN_DECIMAL = /^[1-9]\d*$/;

type Environment = Record<string, string | undefined>;

const countFromText = (input: unknown) =>
	typeof input === "string" && PLAIN_DECIMAL.test(input)
		? Number(input)
		: input;

const strictCount = z.preprocess(
	countFromText,
	z.number().int().safe().positive(),
);

const settings = z.object({
	level: DeliveryLevel,
	commandDraft: z.literal("/draft").default("/draft"),
	commandExecute: z.literal("/execute").default("/execute"),
	maxFixAttempts: z.coerce.number().int().positive(),
	maxParallelWorktrees: strictCount,
	maxReviewRounds: strictCount,
	modelEscalateAfterRounds: strictCount,
	modelEscalateAfterFixAttempts: strictCount,
	reviewBreadth: z.enum(["size-trimmed", "measured", "every-lens"]),
	implementerTier: z.enum(["measured", "frontier"]),
	overrides: z.array(z.string()),
	workerIdleMinutes: z.coerce
		.number()
		.int()
		.positive()
		.default(DEFAULT_WORKER_IDLE_MINUTES),
	mrCommentWaitMinutes: strictCount,
	reviewSettleMinutes: strictCount,
	maxAwaitingReview: strictCount,
	reviewQuietHours: z.string().optional(),
	reviewTimeZone: z.string().min(1),
	factoryAuthors: z.array(z.string().min(1)),
	modelDefault: z.enum(MODEL_TIERS).default("sonnet"),
	frontierModel: z.string().min(1).optional(),
	standardModel: z.string().min(1).optional(),
	preferredModelFamily: HostId.optional(),
	deliveryHost: HostId.optional(),
	routingProfiling: z
		.enum(["off", "always"])
		.default(DEFAULT_ROUTING_PROFILING),
	budgetMode: z.enum(["off", "report", "enforce"]).default(DEFAULT_BUDGET_MODE),
	budgetLimit: z.number().positive().optional(),
	budgetUnit: z.enum(["usd", "tokens", "dispatches"]).optional(),
	budgetSoftFraction: z
		.number()
		.gt(0)
		.lte(1)
		.default(DEFAULT_BUDGET_SOFT_FRACTION),
	codeHost: z.string().min(1).optional(),
	specTool: z.string().min(1).optional(),
});

export type Config = z.infer<typeof settings>;

function parseBudgetLimit(value: string | undefined): number | undefined {
	if (value === undefined || value.trim() === "") return undefined;
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		throw new Error(`BUDGET_LIMIT must be a positive number, got "${value}"`);
	}
	return parsed;
}

function parseBudgetSoftFraction(value: string | undefined): number {
	if (value === undefined || value.trim() === "") {
		return DEFAULT_BUDGET_SOFT_FRACTION;
	}
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) {
		throw new Error(
			`BUDGET_SOFT_FRACTION must be greater than 0 and at most 1, got "${value}"`,
		);
	}
	return parsed;
}

export interface ReviewQueue {
	awaiting: number;
	maxAwaitingReview: number;
}

export interface OverlapHold<T = string> {
	key: T;
	conflictsWith: T[];
	overlappingPaths: string[];
	reason: string;
}

export type PlannedPathsInput<T = string> =
	| ReadonlyMap<T, readonly string[]>
	| Readonly<Record<string, readonly string[]>>;

export interface ReadyWaveResult<T = string> {
	dispatch: T[];
	queued: T[];
	heldForReview?: true;
	heldForOverlap?: OverlapHold<T>[];
}

function plannedPathsFor<T>(
	map: PlannedPathsInput<T> | undefined,
	key: T,
): string[] {
	if (!map) return [];
	const raw =
		map instanceof Map
			? map.get(key)
			: typeof key === "string" && Object.hasOwn(map, key)
				? (map as Readonly<Record<string, readonly string[]>>)[key]
				: undefined;
	return raw ? normalizePlannedPaths(raw) : [];
}

function splitAuthors(list: string): string[] {
	return list
		.split(",")
		.map((name) => name.trim())
		.filter((name) => name.length > 0);
}

function ensureKnownZone(zone: string): void {
	try {
		new Intl.DateTimeFormat("en-GB", { timeZone: zone });
	} catch {
		throw new Error(`unknown REVIEW_TIMEZONE "${zone}"`);
	}
}

export function selectReadyWave<T>(
	keys: readonly T[],
	maxParallelWorktrees: number,
	live: readonly T[] = [],
	review?: ReviewQueue,
	plannedPaths?: PlannedPathsInput<T>,
): ReadyWaveResult<T> {
	const limitIsValid =
		Number.isSafeInteger(maxParallelWorktrees) && maxParallelWorktrees >= 1;
	if (!limitIsValid) {
		throw new Error("maxParallelWorktrees must be a positive safe integer");
	}
	if (new Set(keys).size < keys.length) {
		throw new Error("ready-wave keys must be unique");
	}
	const busy = new Set(live);
	const rerun = keys.filter((key) => busy.has(key));
	if (rerun.length === 1) {
		throw new Error(`${rerun[0]} already has a worker running`);
	}
	if (rerun.length > 1) {
		throw new Error(`${rerun.join(", ")} already have workers running`);
	}
	const freeWorkers = Math.max(0, maxParallelWorktrees - busy.size);
	// A busy worker is going to open a change of its own, so the review queue
	// has to make room for it as well.
	const freeReviews =
		review === undefined
			? freeWorkers
			: Math.max(0, review.maxAwaitingReview - review.awaiting - busy.size);
	const capacity = Math.min(freeWorkers, freeReviews);

	const occupied: Array<{ key: T; paths: string[] }> = [];
	for (const runningKey of busy) {
		const paths = plannedPathsFor(plannedPaths, runningKey);
		if (paths.length > 0) {
			occupied.push({ key: runningKey, paths });
		}
	}

	const dispatch: T[] = [];
	const queued: T[] = [];
	const heldForOverlap: OverlapHold<T>[] = [];
	let deferredByCapacity = 0;

	for (const key of keys) {
		if (dispatch.length >= capacity) {
			queued.push(key);
			deferredByCapacity++;
			continue;
		}
		const candidatePaths = plannedPathsFor(plannedPaths, key);
		if (candidatePaths.length > 0 && occupied.length > 0) {
			const conflictsWith: T[] = [];
			const overlaps = new Set<string>();
			for (const active of occupied) {
				const shared = overlappingPaths(candidatePaths, active.paths);
				if (shared.length > 0) {
					conflictsWith.push(active.key);
					for (const path of shared) overlaps.add(path);
				}
			}
			if (conflictsWith.length > 0) {
				const sortedPaths = [...overlaps].sort();
				queued.push(key);
				heldForOverlap.push({
					key,
					conflictsWith,
					overlappingPaths: sortedPaths,
					reason: `held ${String(key)} for file overlap with ${conflictsWith.map(String).join(", ")}: ${sortedPaths.join(", ")}`,
				});
				continue;
			}
		}
		dispatch.push(key);
		if (candidatePaths.length > 0) {
			occupied.push({ key, paths: candidatePaths });
		}
	}

	const reviewIsTheLimit = freeReviews < freeWorkers && deferredByCapacity > 0;
	return {
		dispatch,
		queued,
		...(reviewIsTheLimit ? { heldForReview: true as const } : {}),
		...(heldForOverlap.length > 0 ? { heldForOverlap } : {}),
	};
}

export function loadConfig(env: Environment = process.env): Config {
	const level = parseLevel(env.DELIVERY_LEVEL);
	const fromLevel = LEVEL_SETTINGS[level];
	const parsed = settings.parse({
		level,
		commandDraft: env.COMMAND_DRAFT,
		commandExecute: env.COMMAND_EXECUTE,
		maxFixAttempts: env.MAX_FIX_ATTEMPTS ?? fromLevel.maxFixAttempts,
		maxParallelWorktrees:
			env.MAX_PARALLEL_WORKTREES ?? fromLevel.maxParallelWorktrees,
		maxReviewRounds: env.MAX_REVIEW_ROUNDS ?? fromLevel.maxReviewRounds,
		modelEscalateAfterRounds:
			env.MODEL_ESCALATE_AFTER_ROUNDS ?? DEFAULT_MODEL_ESCALATE_AFTER_ROUNDS,
		modelEscalateAfterFixAttempts:
			env.MODEL_ESCALATE_AFTER_FIX_ATTEMPTS ??
			DEFAULT_MODEL_ESCALATE_AFTER_FIX_ATTEMPTS,
		reviewBreadth: fromLevel.reviewBreadth,
		implementerTier: fromLevel.implementerTier,
		overrides: Object.keys(LEVEL_OVERRIDES).filter(
			(variable) => env[variable] !== undefined,
		),
		workerIdleMinutes: env.WORKER_IDLE_MINUTES,
		mrCommentWaitMinutes:
			env.MR_COMMENT_WAIT_MINUTES ?? DEFAULT_MR_COMMENT_WAIT_MINUTES,
		reviewSettleMinutes:
			env.REVIEW_SETTLE_MINUTES ?? DEFAULT_REVIEW_SETTLE_MINUTES,
		maxAwaitingReview: env.MAX_AWAITING_REVIEW ?? DEFAULT_MAX_AWAITING_REVIEW,
		reviewQuietHours: env.REVIEW_QUIET_HOURS?.trim() || undefined,
		reviewTimeZone: env.REVIEW_TIMEZONE?.trim() || DEFAULT_REVIEW_TIMEZONE,
		factoryAuthors: splitAuthors(
			env.DELIVERY_FACTORY_AUTHORS ?? DEFAULT_FACTORY_AUTHORS,
		),
		modelDefault: env.MODEL_DEFAULT,
		frontierModel: env.DELIVERY_FRONTIER_MODEL?.trim() || undefined,
		standardModel: env.DELIVERY_STANDARD_MODEL?.trim() || undefined,
		preferredModelFamily: env.PREFERRED_MODEL_FAMILY?.trim() || undefined,
		deliveryHost: env.DELIVERY_HOST?.trim() || undefined,
		routingProfiling: env.ROUTING_PROFILING,
		budgetMode: env.BUDGET_MODE,
		budgetLimit: parseBudgetLimit(env.BUDGET_LIMIT),
		budgetUnit: env.BUDGET_UNIT,
		budgetSoftFraction: parseBudgetSoftFraction(env.BUDGET_SOFT_FRACTION),
		codeHost: env.CODE_HOST,
		specTool: env.SPEC_TOOL,
	});
	ensureKnownZone(parsed.reviewTimeZone);
	parseQuietHours(parsed.reviewQuietHours, parsed.reviewTimeZone);
	if (parsed.budgetMode === "enforce" && parsed.budgetLimit === undefined) {
		throw new Error("BUDGET_MODE=enforce requires a positive BUDGET_LIMIT");
	}
	return parsed;
}

const USAGE =
	"usage: config.ts [ready-wave <keys-json> [<dispatch.json> [<ledger.md>]] [--planned-paths <json-or-file>]]";

const PlannedPathsMap = z.record(
	z.string().trim().min(1),
	z.array(z.string().trim().min(1)),
);

interface ReadyWaveCliArgs {
	keysJson: string | undefined;
	dispatchFile: string | undefined;
	ledgerFile: string | undefined;
	plannedPathsArg: string | undefined;
}

function parseReadyWaveArgs(args: string[]): ReadyWaveCliArgs {
	const positional: string[] = [];
	let plannedPathsArg: string | undefined;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		if (arg === "--planned-paths") {
			if (plannedPathsArg !== undefined) {
				throw new Error("--planned-paths may only be provided once");
			}
			const value = args[i + 1];
			if (value === undefined) {
				throw new Error("--planned-paths requires a JSON object or file path");
			}
			plannedPathsArg = value;
			i++;
			continue;
		}
		if (arg.startsWith("--planned-paths=")) {
			if (plannedPathsArg !== undefined) {
				throw new Error("--planned-paths may only be provided once");
			}
			plannedPathsArg = arg.slice("--planned-paths=".length);
			continue;
		}
		if (arg.startsWith("--")) {
			throw new Error(`unknown option: ${arg}`);
		}
		positional.push(arg);
	}
	if (positional.length > 3) {
		throw new Error(USAGE);
	}
	return {
		keysJson: positional[0],
		dispatchFile: positional[1],
		ledgerFile: positional[2],
		plannedPathsArg,
	};
}

function loadPlannedPathsArg(arg: string): Record<string, string[]> {
	const trimmed = arg.trim();
	if (trimmed === "") {
		throw new Error("--planned-paths requires a JSON object or file path");
	}
	const looksLikeJson =
		trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed === "null";
	const text = looksLikeJson ? trimmed : readFileSync(arg, "utf8");
	const parsed = PlannedPathsMap.parse(JSON.parse(text));
	const normalized: Record<string, string[]> = {};
	for (const [rawKey, paths] of Object.entries(parsed)) {
		const key = rawKey.trim();
		if (key === "") {
			throw new Error("planned-paths keys must be non-empty");
		}
		const existing = normalized[key] ?? [];
		normalized[key] = normalizePlannedPaths([...existing, ...paths]);
	}
	return normalized;
}

function mergePlannedPaths(
	target: Record<string, string[]>,
	key: string,
	paths: readonly string[],
): void {
	const existing = target[key] ?? [];
	const merged = normalizePlannedPaths([...existing, ...paths]);
	if (merged.length > 0) {
		target[key] = merged;
	}
}

async function readyWaveReport(
	cliArgs: ReadyWaveCliArgs,
): Promise<Record<string, unknown>> {
	const { keysJson, dispatchFile, ledgerFile, plannedPathsArg } = cliArgs;
	if (keysJson === undefined) {
		throw new Error("ready-wave requires a JSON array of keys");
	}
	const keys = z.array(z.string().trim().min(1)).parse(JSON.parse(keysJson));
	const { maxParallelWorktrees, maxAwaitingReview } = loadConfig();
	const { WorkerDispatch, liveWorkers } = await import("./worker-watch");
	const { awaitingReview } = await import("./review-queue");
	let live: string[] = [];
	const mergedPlannedPaths: Record<string, string[]> = {};
	if (dispatchFile && existsSync(dispatchFile)) {
		const dispatch = WorkerDispatch.parse(
			JSON.parse(readFileSync(dispatchFile, "utf8")),
		);
		const activeWorkers = liveWorkers(dispatch);
		live = activeWorkers.map((worker) => worker.key);
		for (const worker of activeWorkers) {
			if (worker.plannedPaths && worker.plannedPaths.length > 0) {
				mergePlannedPaths(mergedPlannedPaths, worker.key, worker.plannedPaths);
			}
		}
	}
	if (plannedPathsArg !== undefined) {
		const fromArg = loadPlannedPathsArg(plannedPathsArg);
		for (const [key, paths] of Object.entries(fromArg)) {
			mergePlannedPaths(mergedPlannedPaths, key, paths);
		}
	}
	const awaiting = ledgerFile
		? awaitingReview(readFileSync(ledgerFile, "utf8"))
		: undefined;
	const queue =
		awaiting === undefined
			? undefined
			: { awaiting: awaiting.length, maxAwaitingReview };
	const plannedInput =
		Object.keys(mergedPlannedPaths).length > 0 ? mergedPlannedPaths : undefined;
	return {
		...selectReadyWave(keys, maxParallelWorktrees, live, queue, plannedInput),
		maxParallelWorktrees,
		...(dispatchFile ? { live } : {}),
		...(awaiting === undefined
			? {}
			: { awaitingReview: awaiting, maxAwaitingReview }),
	};
}

if (import.meta.main) {
	const [command, ...rest] = process.argv.slice(2);
	const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));
	try {
		if (command === undefined) {
			print(loadConfig());
		} else if (command === "ready-wave") {
			print(await readyWaveReport(parseReadyWaveArgs(rest)));
		} else {
			console.error(USAGE);
			process.exit(2);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
