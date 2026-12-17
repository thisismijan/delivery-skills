import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { HostUsage } from "./capture-usage";
import {
	type HostUsageResult,
	HostUsageSnapshotSchema,
	readHostUsage,
} from "./host-usage-reader";
import { resolveStateRoot } from "./improvement-state";
import {
	CONCURRENCY_CONFLICT_EXIT_CODE,
	ConcurrencyConflict,
	resolveActiveHost,
} from "./ledger-store";
import { type DeliveryLevel, LEVEL_SETTINGS } from "./levels";
import type { Usage } from "./routing-observation";

export const BUDGET_UNITS = ["usd", "tokens", "dispatches"] as const;
export type BudgetUnit = (typeof BUDGET_UNITS)[number];

export const SPEND_SOURCES = [
	"host-cost",
	"host-tokens",
	"dispatch-estimate",
	"mixed",
] as const;
export type SpendSource = (typeof SPEND_SOURCES)[number];

export const DISPATCH_TIERS = ["standard", "frontier", "lens"] as const;
export type DispatchTier = (typeof DISPATCH_TIERS)[number];

/** Conservative per-dispatch proxies used only when host signals are absent. */
export const DISPATCH_TIER_ESTIMATE: Readonly<Record<DispatchTier, number>> = {
	standard: 1,
	frontier: 3,
	lens: 1,
};

export const SpendEntry = z
	.object({
		at: z.string().min(1),
		tier: z.enum(DISPATCH_TIERS),
		amount: z.number().nonnegative(),
		source: z.enum(["host-cost", "host-tokens", "dispatch-estimate"]),
		usageSource: z.enum(["tokens", "characters", "unavailable"]).optional(),
		label: z.string().min(1),
	})
	.strict();
export type SpendEntry = z.infer<typeof SpendEntry>;

export const SpendCheckpoint = z
	.object({
		at: z.string().min(1),
		kind: z.enum(["soft", "hard", "preflight", "unmeasured", "report"]),
		spent: z.number().nonnegative(),
		ceiling: z.number().positive(),
		source: z.enum(SPEND_SOURCES),
		note: z.string().min(1),
	})
	.strict();
export type SpendCheckpoint = z.infer<typeof SpendCheckpoint>;

export const SpendRecord = z
	.object({
		version: z.literal(1),
		runId: z.string().min(1),
		generation: z.number().int().nonnegative(),
		limit: z.number().positive(),
		unit: z.enum(BUDGET_UNITS),
		softFraction: z.number().gt(0).lte(1),
		spent: z.number().nonnegative(),
		source: z.enum(SPEND_SOURCES),
		dispatchesByTier: z.record(
			z.enum(DISPATCH_TIERS),
			z.number().int().nonnegative(),
		),
		checkpoints: z.array(SpendCheckpoint),
		approvedCeiling: z.number().positive(),
		/** Soft pause fires only while this is true; raising the ceiling re-arms it. */
		softArmed: z.boolean(),
		/** Unmeasured dispatches the operator confirmed; only later ones pause. */
		unmeasuredAcknowledged: z.number().int().nonnegative().optional(),
		entries: z.array(SpendEntry),
	})
	.strict();
export type SpendRecord = z.infer<typeof SpendRecord>;

export type BudgetGateAction =
	| { action: "continue" }
	| {
			action: "report";
			spent: number;
			ceiling: number;
			source: SpendSource;
			unit?: BudgetUnit;
			unmeasuredDispatches?: number;
	  }
	| {
			action: "pause";
			kind: "soft" | "hard" | "preflight" | "unmeasured";
			spent: number;
			ceiling: number;
			source: SpendSource;
			status: "[paused: budget]";
			unit?: BudgetUnit;
			batchEstimate?: number;
			batchCount?: number;
			unmeasuredDispatches?: number;
	  };

export type OperatorPriceTable = Readonly<
	Partial<Record<"standard" | "frontier" | "lens", number>>
>;

/** Run ids are single path segments; reject traversal and separators. */
export const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function assertSafeRunId(runId: string): string {
	if (!RUN_ID_PATTERN.test(runId) || runId.includes("..")) {
		throw new Error(
			`invalid runId '${runId}': use letters, digits, '.', '_' or '-' only`,
		);
	}
	return runId;
}

export function spendPath(stateRoot: string, runId: string): string {
	return join(stateRoot, "runs", `${assertSafeRunId(runId)}.spend.json`);
}

export function emptyDispatches(): Record<DispatchTier, number> {
	return { standard: 0, frontier: 0, lens: 0 };
}

export function createSpendRecord(input: {
	runId: string;
	limit: number;
	unit: BudgetUnit;
	softFraction?: number;
}): SpendRecord {
	const softFraction = input.softFraction ?? 0.5;
	return SpendRecord.parse({
		version: 1,
		runId: input.runId,
		generation: 0,
		limit: input.limit,
		unit: input.unit,
		softFraction,
		spent: 0,
		source: "dispatch-estimate",
		dispatchesByTier: emptyDispatches(),
		checkpoints: [],
		approvedCeiling: input.limit,
		softArmed: true,
		entries: [],
	});
}

function countsTowardSpent(unit: BudgetUnit, entry: SpendEntry): boolean {
	return unit === "dispatches" || entry.source !== "dispatch-estimate";
}

/** Dispatches recorded with no figure in a `usd` or `tokens` ledger's unit. */
export function unmeasuredDispatches(record: SpendRecord): number {
	return record.entries.filter(
		(entry) => !countsTowardSpent(record.unit, entry),
	).length;
}

/** Unmeasured dispatches recorded since the operator last confirmed. */
export function pendingUnmeasured(record: SpendRecord): number {
	return Math.max(
		0,
		unmeasuredDispatches(record) - (record.unmeasuredAcknowledged ?? 0),
	);
}

function sourceAfterAppend(
	record: SpendRecord,
	entry: SpendEntry,
): SpendSource {
	if (!countsTowardSpent(record.unit, entry)) return record.source;
	const measured = record.entries.some((prior) =>
		countsTowardSpent(record.unit, prior),
	);
	if (!measured) return entry.source;
	return mergeSource(record.source, entry.source);
}

function mergeSource(
	current: SpendSource,
	next: "host-cost" | "host-tokens" | "dispatch-estimate",
): SpendSource {
	if (current === next) return current;
	if (current === "dispatch-estimate" && next === "dispatch-estimate") {
		return "dispatch-estimate";
	}
	return "mixed";
}

export function amountFromUsage(input: {
	usage?: Usage | HostUsage | HostUsageResult;
	tier: DispatchTier;
	unit: BudgetUnit;
	prices?: OperatorPriceTable;
}): {
	amount: number;
	source: "host-cost" | "host-tokens" | "dispatch-estimate";
	label: string;
} {
	const usage = input.usage;
	const costUsd = usage && "costUsd" in usage ? usage.costUsd : undefined;
	if (typeof costUsd === "number" && Number.isFinite(costUsd)) {
		if (input.unit === "usd") {
			return {
				amount: costUsd,
				source: "host-cost",
				label: "host-reported costUsd",
			};
		}
	}
	const totalTokens =
		usage && "totalTokens" in usage ? usage.totalTokens : undefined;
	const inputTokens =
		usage && "inputTokens" in usage ? usage.inputTokens : undefined;
	const outputTokens =
		usage && "outputTokens" in usage ? usage.outputTokens : undefined;
	const cachedInputTokens =
		usage && "cachedInputTokens" in usage ? usage.cachedInputTokens : undefined;
	const hasTokens =
		typeof totalTokens === "number" ||
		typeof inputTokens === "number" ||
		typeof outputTokens === "number" ||
		typeof cachedInputTokens === "number";
	const tokens =
		typeof totalTokens === "number" && Number.isFinite(totalTokens)
			? totalTokens
			: (typeof inputTokens === "number" ? inputTokens : 0) +
				(typeof outputTokens === "number" ? outputTokens : 0) +
				(typeof cachedInputTokens === "number" ? cachedInputTokens : 0);
	if (hasTokens) {
		if (input.unit === "tokens") {
			return {
				amount: tokens,
				source: "host-tokens",
				label: "host-reported tokens",
			};
		}
		const price = input.prices?.[input.tier];
		if (input.unit === "usd" && typeof price === "number" && price > 0) {
			return {
				amount: tokens * price,
				source: "host-tokens",
				label: "host tokens priced by operator table",
			};
		}
	}
	const estimate = DISPATCH_TIER_ESTIMATE[input.tier];
	if (input.unit !== "dispatches") {
		return {
			amount: 0,
			source: "dispatch-estimate",
			label: `no measured ${input.unit} for ${input.tier} dispatch; dispatch count only, not added to ${input.unit} total`,
		};
	}
	return {
		amount: estimate,
		source: "dispatch-estimate",
		label: `dispatch estimate × ${input.tier} (${estimate})`,
	};
}

export function appendUsage(
	record: SpendRecord,
	input: {
		tier: DispatchTier;
		usage?: Usage | HostUsage | HostUsageResult;
		prices?: OperatorPriceTable;
		at?: string;
		usageSource?: "tokens" | "characters" | "unavailable";
	},
): SpendRecord {
	const { amount, source, label } = amountFromUsage({
		usage: input.usage,
		tier: input.tier,
		unit: record.unit,
		prices: input.prices,
	});
	const derivedUsageSource =
		input.usageSource ??
		(input.usage && "source" in input.usage ? input.usage.source : undefined);
	const entry: SpendEntry = {
		at: input.at ?? new Date().toISOString(),
		tier: input.tier,
		amount,
		source,
		...(derivedUsageSource !== undefined
			? { usageSource: derivedUsageSource }
			: {}),
		label,
	};
	const dispatchesByTier = { ...record.dispatchesByTier };
	dispatchesByTier[input.tier] = (dispatchesByTier[input.tier] ?? 0) + 1;
	return SpendRecord.parse({
		...record,
		spent: record.spent + amount,
		source: sourceAfterAppend(record, entry),
		dispatchesByTier,
		entries: [...record.entries, entry],
	});
}

export function checkBudget(
	record: SpendRecord,
	mode: "off" | "report" | "enforce",
): BudgetGateAction {
	if (mode === "off") return { action: "continue" };
	const ceiling = record.approvedCeiling;
	const soft = record.softFraction * ceiling;
	const unmeasured = unmeasuredDispatches(record);
	if (mode === "report") {
		return {
			action: "report",
			spent: record.spent,
			ceiling,
			source: record.source,
			...(unmeasured > 0
				? { unit: record.unit, unmeasuredDispatches: unmeasured }
				: {}),
		};
	}
	if (record.spent >= ceiling) {
		return {
			action: "pause",
			kind: "hard",
			spent: record.spent,
			ceiling,
			source: record.source,
			status: "[paused: budget]",
		};
	}
	const pending = pendingUnmeasured(record);
	if (pending > 0) {
		return unmeasuredPause(record, pending);
	}
	if (record.spent >= soft && record.softArmed) {
		return {
			action: "pause",
			kind: "soft",
			spent: record.spent,
			ceiling,
			source: record.source,
			status: "[paused: budget]",
		};
	}
	return { action: "continue" };
}

function unmeasuredPause(
	record: SpendRecord,
	unmeasured: number,
	batchCount?: number,
): BudgetGateAction {
	return {
		action: "pause",
		kind: "unmeasured",
		spent: record.spent,
		ceiling: record.approvedCeiling,
		source: record.source,
		status: "[paused: budget]",
		unit: record.unit,
		unmeasuredDispatches: unmeasured,
		...(batchCount !== undefined ? { batchCount } : {}),
	};
}

export function recordCheckpoint(
	record: SpendRecord,
	gate: Extract<BudgetGateAction, { action: "pause" | "report" }>,
): SpendRecord {
	const kind = gate.action === "report" ? "report" : gate.kind;
	const note =
		gate.action === "report"
			? `report spent ${gate.spent} of ${gate.ceiling} (${gate.source})`
			: `${gate.kind} pause at ${gate.spent} of ${gate.ceiling} (${gate.source})${
					gate.unmeasuredDispatches
						? `; ${gate.unmeasuredDispatches} unmeasured dispatch(es) after ${record.entries.length} entries`
						: ""
				}`;
	const latest = record.checkpoints.at(-1);
	if (kind === "unmeasured" && latest?.kind === kind && latest.note === note) {
		return record;
	}
	const checkpoints = [
		...record.checkpoints,
		SpendCheckpoint.parse({
			at: new Date().toISOString(),
			kind,
			spent: gate.spent,
			ceiling: gate.ceiling,
			source: gate.source,
			note,
		}),
	];
	if (gate.action === "pause" && gate.kind === "soft") {
		return SpendRecord.parse({
			...record,
			checkpoints,
			softArmed: false,
		});
	}
	return SpendRecord.parse({ ...record, checkpoints });
}

export function raiseCeiling(
	record: SpendRecord,
	newCeiling: number,
): SpendRecord {
	if (!(newCeiling > record.approvedCeiling)) {
		throw new Error("approvedCeiling may only rise");
	}
	return SpendRecord.parse({
		...record,
		approvedCeiling: newCeiling,
		softArmed: true,
	});
}

/**
 * Accepts the current spend and every unmeasured dispatch so far. The soft
 * pause stays armed until `spent` has reached it, so confirming an
 * unmeasured pause early does not skip the later soft pause.
 */
export function confirmContinuation(record: SpendRecord): SpendRecord {
	const softReached =
		record.spent >= record.softFraction * record.approvedCeiling;
	const unmeasured = unmeasuredDispatches(record);
	return SpendRecord.parse({
		...record,
		softArmed: softReached ? false : record.softArmed,
		...(record.unit !== "dispatches"
			? { unmeasuredAcknowledged: unmeasured }
			: {}),
	});
}

export function estimateBatch(tiers: readonly DispatchTier[]): number {
	return tiers.reduce((sum, tier) => sum + DISPATCH_TIER_ESTIMATE[tier], 0);
}

export function preflightBatch(
	record: SpendRecord,
	mode: "off" | "report" | "enforce",
	tiers: readonly DispatchTier[],
	options: { usageAvailable?: boolean } = {},
): BudgetGateAction {
	if (mode !== "enforce") {
		return checkBudget(record, mode);
	}
	if (record.unit !== "dispatches") {
		// Dispatch counts cannot be compared with a usd or tokens ceiling, so a
		// batch without host usage cannot be priced. It dispatches only after
		// the operator has confirmed running with unmeasured dispatches.
		const gate = checkBudget(record, mode);
		if (gate.action !== "continue") return gate;
		if (
			tiers.length > 0 &&
			options.usageAvailable !== true &&
			record.unmeasuredAcknowledged === undefined
		) {
			return unmeasuredPause(record, tiers.length, tiers.length);
		}
		return gate;
	}
	const batchEstimate = estimateBatch(tiers);
	if (record.spent + batchEstimate > record.approvedCeiling) {
		return {
			action: "pause",
			kind: "preflight",
			spent: record.spent,
			ceiling: record.approvedCeiling,
			source: record.source === "host-cost" ? "mixed" : record.source,
			status: "[paused: budget]",
			batchEstimate,
			batchCount: tiers.length,
		};
	}
	return checkBudget(record, mode);
}

export function formatSpendBrief(gate: BudgetGateAction): string {
	if (gate.action === "continue") return "budget: continue";
	if (gate.action === "report") {
		const unmeasured = gate.unmeasuredDispatches
			? `; ${gate.unmeasuredDispatches} dispatch(es) have no measured ${gate.unit} figure and are not counted`
			: "";
		return `budget report: spent about ${gate.spent} of ${gate.ceiling} (${gate.source})${unmeasured}`;
	}
	if (gate.kind === "unmeasured") {
		const unit = gate.unit ?? "usd";
		return `budget pause (unmeasured): ${gate.unmeasuredDispatches} dispatch(es) have no measured ${unit} figure; cannot enforce a ${unit} budget without host usage. Spent about ${gate.spent} of ${gate.ceiling} (${gate.source}). Status ${gate.status}. Continue with unmeasured dispatches (\`${RUN_SPEND_CONFIRM_INVOCATION}\`), or stop?`;
	}
	const batch =
		gate.batchCount !== undefined
			? `; batch of ${gate.batchCount} would add about ${gate.batchEstimate}`
			: "";
	// Soft alone may carry on (confirm). Hard and preflight need a higher
	// ceiling or a stop — confirm cannot clear them.
	const choices =
		gate.kind === "soft"
			? "Carry on, raise the limit, or stop?"
			: "Raise the limit, or stop?";
	return `budget pause (${gate.kind}): spent about ${gate.spent} of ${gate.ceiling} (${gate.source})${batch}. Status ${gate.status}. ${choices}`;
}

export async function readSpend(
	stateRoot: string,
	runId: string,
): Promise<SpendRecord | null> {
	try {
		const raw = JSON.parse(await readFile(spendPath(stateRoot, runId), "utf8"));
		return SpendRecord.parse(raw);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			return null;
		}
		throw error;
	}
}

export async function writeSpend(
	stateRoot: string,
	runId: string,
	expectedGeneration: number,
	record: SpendRecord,
): Promise<SpendRecord> {
	if (record.runId !== runId) {
		throw new Error("spend record runId does not match path");
	}
	const path = spendPath(stateRoot, runId);
	await mkdir(join(stateRoot, "runs"), { recursive: true });
	const lockDir = `${path}.lock`;
	try {
		await mkdir(lockDir);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "EEXIST") {
			throw await spendLockConflict(lockDir);
		}
		throw error;
	}
	try {
		await writeAtomic(
			join(lockDir, SPEND_LOCK_OWNER),
			JSON.stringify({
				pid: process.pid,
				host: hostname(),
				timestamp: new Date().toISOString(),
			}),
		);
		return await writeSpendLocked(
			stateRoot,
			runId,
			expectedGeneration,
			record,
			path,
		);
	} finally {
		await rm(lockDir, { recursive: true, force: true });
	}
}

const SPEND_LOCK_OWNER = "owner.json";

export type SpendLockOwner = { pid: number; host: string; timestamp: string };
export type SpendLockOptions = { isAlive?: (pid: number) => boolean };

function processIsAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		const code =
			error instanceof Error && "code" in error ? error.code : undefined;
		return code === "EPERM";
	}
}

async function readSpendLockOwner(
	lockDir: string,
): Promise<SpendLockOwner | undefined> {
	try {
		const parsed = JSON.parse(
			await readFile(join(lockDir, SPEND_LOCK_OWNER), "utf8"),
		) as { pid?: unknown; host?: unknown; timestamp?: unknown };
		if (
			typeof parsed.pid !== "number" ||
			typeof parsed.host !== "string" ||
			typeof parsed.timestamp !== "string"
		) {
			return undefined;
		}
		return { pid: parsed.pid, host: parsed.host, timestamp: parsed.timestamp };
	} catch {
		return undefined;
	}
}

async function spendLockConflict(
	lockDir: string,
): Promise<ConcurrencyConflict> {
	const owner = await readSpendLockOwner(lockDir);
	if (!owner) {
		return new ConcurrencyConflict(
			`spend record is locked by another writer (owner unknown; ${lockDir}); retry, or run ${RUN_SPEND_RECOVER_INVOCATION} once no writer is active`,
		);
	}
	if (owner.host === hostname() && !processIsAlive(owner.pid)) {
		return new ConcurrencyConflict(
			`spend record is locked by another writer (inactive owner pid ${owner.pid} on ${owner.host} since ${owner.timestamp}); run ${RUN_SPEND_RECOVER_INVOCATION}`,
		);
	}
	return new ConcurrencyConflict(
		`spend record is locked by another writer (pid ${owner.pid} on ${owner.host} since ${owner.timestamp}); retry after it finishes`,
	);
}

/** Clears a spend lock only when its owner is a dead process on this host. */
export async function recoverSpendLock(
	stateRoot: string,
	runId: string,
	options?: SpendLockOptions,
): Promise<{ cleared: boolean; reason: string; owner?: SpendLockOwner }> {
	const lockDir = `${spendPath(stateRoot, runId)}.lock`;
	if (!existsSync(lockDir)) return { cleared: false, reason: "no lock" };
	const owner = await readSpendLockOwner(lockDir);
	if (!owner) {
		return { cleared: false, reason: "owner record is unreadable" };
	}
	if (owner.host !== hostname()) {
		return {
			cleared: false,
			reason: `owner host ${owner.host} cannot be checked from ${hostname()}`,
			owner,
		};
	}
	if ((options?.isAlive ?? processIsAlive)(owner.pid)) {
		return {
			cleared: false,
			reason: `owner pid ${owner.pid} is still active on ${owner.host}`,
			owner,
		};
	}
	await rm(lockDir, { recursive: true, force: true });
	return {
		cleared: true,
		reason: `cleared lock owned by pid ${owner.pid} on ${owner.host}`,
		owner,
	};
}

export async function writeAtomic(
	path: string,
	contents: string,
): Promise<void> {
	const temp = `${path}.${process.pid}.tmp`;
	try {
		await writeFile(temp, contents, { mode: 0o600 });
		await rename(temp, path);
	} catch (error) {
		await rm(temp, { force: true }).catch(() => {});
		throw error;
	}
}

async function writeSpendLocked(
	stateRoot: string,
	runId: string,
	expectedGeneration: number,
	record: SpendRecord,
	path: string,
): Promise<SpendRecord> {
	const existing = await readSpend(stateRoot, runId);
	if (!existing) {
		if (expectedGeneration !== 0) {
			throw new Error("spend record does not exist");
		}
		const created = SpendRecord.parse({ ...record, generation: 0 });
		await writeAtomic(path, `${JSON.stringify(created, null, 2)}\n`);
		return created;
	}
	if (existing.generation !== expectedGeneration) {
		throw new ConcurrencyConflict(
			`stale spend generation: expected ${expectedGeneration}, found ${existing.generation}`,
		);
	}
	const next = SpendRecord.parse({
		...record,
		generation: expectedGeneration + 1,
	});
	await writeAtomic(path, `${JSON.stringify(next, null, 2)}\n`);
	return next;
}

/** Host usage figures come only through the portable usage.read capability. */
export function usageCapabilityAvailable(runtime: {
	capabilities: Record<string, { available?: boolean } | undefined>;
}): boolean {
	return runtime.capabilities["usage.read"]?.available === true;
}

export function estimateFromPlan(input: {
	ticketCount: number;
	level: DeliveryLevel;
	stages?: number;
}): {
	workerCount: { min: number; max: number };
	spendRange: { min: number; max: number };
	unit: "dispatches";
	source: "dispatch-estimate";
	label: string;
} {
	const stages = input.stages ?? 4;
	if (!Number.isInteger(stages) || stages < 0) {
		throw new Error(
			`stages must be a whole number of 0 or more, got ${stages}`,
		);
	}
	const settings = LEVEL_SETTINGS[input.level];
	const perTicketMin = 2;
	const perTicketMax =
		2 +
		settings.maxFixAttempts +
		settings.maxReviewRounds +
		(settings.reviewBreadth === "every-lens" ? 4 : 2);
	const parallel = settings.maxParallelWorktrees;
	const workerMin = input.ticketCount * perTicketMin;
	const workerMax = input.ticketCount * perTicketMax * stages;
	const cappedMax = Math.max(workerMin, workerMax);
	const spendMin = workerMin * DISPATCH_TIER_ESTIMATE.standard;
	const spendMax =
		cappedMax * DISPATCH_TIER_ESTIMATE.frontier +
		parallel * DISPATCH_TIER_ESTIMATE.lens;
	return {
		workerCount: { min: workerMin, max: cappedMax },
		spendRange: { min: spendMin, max: spendMax },
		unit: "dispatches",
		source: "dispatch-estimate",
		label:
			"dispatch estimate from run contract × level fan-out; not a host-billed total",
	};
}

// biome-ignore format: workflow contracts may match this literal
export const RUN_SPEND_CHECK_INVOCATION =
	"scripts/run-spend.ts check <repo-root> <run-id>";
// biome-ignore format: workflow contracts may match this literal
export const RUN_SPEND_PREFLIGHT_INVOCATION =
	"scripts/run-spend.ts preflight-batch <repo-root> <run-id> <tiers-json>";
// biome-ignore format: workflow contracts may match this literal
export const RUN_SPEND_ESTIMATE_INVOCATION =
	"scripts/run-spend.ts estimate <ticket-count> <level> [stages]";
// biome-ignore format: workflow contracts may match this literal
export const RUN_SPEND_RECORD_INVOCATION =
	"scripts/run-spend.ts record <repo-root> <run-id> <tier> [usage-json]";
// biome-ignore format: workflow contracts may match this literal
export const RUN_SPEND_RAISE_INVOCATION =
	"scripts/run-spend.ts raise-ceiling <repo-root> <run-id> <new-ceiling>";
// biome-ignore format: workflow contracts may match this literal
export const RUN_SPEND_CONFIRM_INVOCATION =
	"scripts/run-spend.ts confirm <repo-root> <run-id>";
// biome-ignore format: workflow contracts may match this literal
export const RUN_SPEND_RECOVER_INVOCATION =
	"scripts/run-spend.ts recover <repo-root> <run-id>";

async function loadOrCreateSpend(
	stateRoot: string,
	runId: string,
	config: {
		budgetMode: "off" | "report" | "enforce";
		budgetLimit?: number;
		budgetUnit?: BudgetUnit;
		budgetSoftFraction?: number;
	},
): Promise<SpendRecord | null> {
	assertSafeRunId(runId);
	if (config.budgetMode === "off") return null;
	const existing = await readSpend(stateRoot, runId);
	if (existing) return existing;
	if (config.budgetLimit === undefined) return null;
	const created = createSpendRecord({
		runId,
		limit: config.budgetLimit,
		unit: config.budgetUnit ?? "dispatches",
		softFraction: config.budgetSoftFraction,
	});
	return writeSpend(stateRoot, runId, 0, created);
}

async function applyGateAndPersist(
	stateRoot: string,
	runId: string,
	record: SpendRecord,
	gate: BudgetGateAction,
): Promise<{ gate: BudgetGateAction; record: SpendRecord }> {
	// Persist only pauses so softArmed clears once; report mode must not grow
	// a checkpoint on every check.
	if (gate.action === "pause") {
		const next = recordCheckpoint(record, gate);
		if (next === record) return { gate, record };
		const written = await writeSpend(stateRoot, runId, record.generation, next);
		return { gate, record: written };
	}
	return { gate, record };
}

/** Missing or unreadable runtime manifests count as no host usage. */
async function hostUsageAvailable(): Promise<boolean> {
	const candidates = [
		process.env.FACTORY_ROOT
			? join(process.env.FACTORY_ROOT, "runtime-manifest.json")
			: undefined,
		join(import.meta.dir, "..", "runtime-manifest.json"),
	];
	const path = candidates.find(
		(candidate): candidate is string =>
			candidate !== undefined && existsSync(candidate),
	);
	if (!path) return false;
	try {
		const { loadRuntimeManifest } = await import("./runtime-manifest");
		return usageCapabilityAvailable(await loadRuntimeManifest(path));
	} catch {
		return false;
	}
}

if (import.meta.main) {
	const [command, ...rest] = process.argv.slice(2);
	try {
		if (command === "estimate") {
			const ticketCount = Number(rest[0]);
			const level = rest[1] as DeliveryLevel;
			if (rest[2] !== undefined && !/^\d+$/.test(rest[2])) {
				console.error(
					`stages must be a whole number of 0 or more, got '${rest[2]}'`,
				);
				process.exit(2);
			}
			const stages = rest[2] !== undefined ? Number(rest[2]) : undefined;
			if (!Number.isFinite(ticketCount) || ticketCount < 1 || !level) {
				console.error(`usage: ${RUN_SPEND_ESTIMATE_INVOCATION}`);
				process.exit(2);
			}
			const estimate = estimateFromPlan({ ticketCount, level, stages });
			console.log(JSON.stringify(estimate));
			process.exit(0);
		}
		if (command === "check" || command === "preflight-batch") {
			const [repoRoot, runId, tiersJson] = rest;
			if (!repoRoot || !runId) {
				console.error(
					command === "check"
						? `usage: ${RUN_SPEND_CHECK_INVOCATION}`
						: `usage: ${RUN_SPEND_PREFLIGHT_INVOCATION}`,
				);
				process.exit(2);
			}
			const { loadConfig } = await import("./config");
			const config = loadConfig();
			const stateRoot = resolveStateRoot(process.env, repoRoot);
			const record = await loadOrCreateSpend(stateRoot, runId, config);
			if (!record) {
				if (config.budgetMode === "report") {
					const gate: BudgetGateAction = {
						action: "report",
						spent: 0,
						ceiling: config.budgetLimit ?? 0,
						source: "dispatch-estimate",
					};
					console.log(
						JSON.stringify({ ...gate, brief: formatSpendBrief(gate) }),
					);
					process.exit(0);
				}
				console.log(JSON.stringify({ action: "continue" }));
				process.exit(0);
			}
			const gate =
				command === "preflight-batch"
					? preflightBatch(
							record,
							config.budgetMode,
							z
								.array(z.enum(DISPATCH_TIERS))
								.parse(JSON.parse(tiersJson ?? "[]")),
							{ usageAvailable: await hostUsageAvailable() },
						)
					: checkBudget(record, config.budgetMode);
			const applied = await applyGateAndPersist(stateRoot, runId, record, gate);
			console.log(
				JSON.stringify({
					...applied.gate,
					brief: formatSpendBrief(applied.gate),
				}),
			);
			process.exit(0);
		}
		if (command === "record") {
			const args = [...rest];
			const takeFlag = (flag: string): string | undefined => {
				const idx = args.indexOf(flag);
				if (idx < 0) return undefined;
				const value = args[idx + 1];
				if (!value || value.startsWith("--")) {
					throw new Error(`${flag} requires a value`);
				}
				args.splice(idx, 2);
				return value;
			};
			const takeBool = (flag: string): boolean => {
				const idx = args.indexOf(flag);
				if (idx < 0) return false;
				args.splice(idx, 1);
				return true;
			};
			const fromHost = takeBool("--from-host");
			const hostFlag = takeFlag("--host");
			const sessionId = takeFlag("--session");
			const sinceIso = takeFlag("--since");
			const startSnapshotPath = takeFlag("--start-snapshot");
			const manifestPath = takeFlag("--manifest");
			const unknownFlag = args.find((arg) => arg.startsWith("-"));
			if (unknownFlag) {
				console.error(`unknown flag '${unknownFlag}'`);
				console.error(`usage: ${RUN_SPEND_RECORD_INVOCATION}`);
				process.exit(2);
			}
			const [repoRoot, runId, tier, usagePath] = args;
			if (!repoRoot || !runId || !tier) {
				console.error(`usage: ${RUN_SPEND_RECORD_INVOCATION}`);
				process.exit(2);
			}
			const parsedTier = z.enum(DISPATCH_TIERS).safeParse(tier);
			if (!parsedTier.success) {
				console.error(`usage: ${RUN_SPEND_RECORD_INVOCATION}`);
				process.exit(2);
			}
			const { loadConfig } = await import("./config");
			const config = loadConfig();
			if (config.budgetMode === "off") {
				console.log(JSON.stringify({ action: "continue", recorded: false }));
				process.exit(0);
			}
			if (config.budgetLimit === undefined) {
				console.error(
					"BUDGET_LIMIT is required to record spend in report or enforce mode",
				);
				process.exit(2);
			}
			const stateRoot = resolveStateRoot(process.env, repoRoot);
			const record = await loadOrCreateSpend(stateRoot, runId, config);
			if (!record) {
				console.error("spend record could not be created");
				process.exit(1);
			}
			let usage: Usage | HostUsage | HostUsageResult | undefined;
			let usageSource: "tokens" | "characters" | "unavailable" | undefined;
			if (usagePath) {
				usage = JSON.parse(await readFile(usagePath, "utf8")) as
					| Usage
					| HostUsage;
			} else if (fromHost) {
				const resolvedHost =
					hostFlag ??
					resolveActiveHost({
						manifestPath,
						env: process.env,
					});
				const startSnapshot = startSnapshotPath
					? HostUsageSnapshotSchema.parse(
							JSON.parse(await readFile(startSnapshotPath, "utf8")),
						)
					: undefined;
				const hostResult = await readHostUsage({
					host: resolvedHost,
					repoRoot,
					sessionId,
					sinceIso,
					startSnapshot,
					env: process.env,
				});
				usage = hostResult;
				usageSource = hostResult.source;
			}
			const updated = appendUsage(record, {
				tier: parsedTier.data,
				usage,
				...(usageSource !== undefined ? { usageSource } : {}),
			});
			const written = await writeSpend(
				stateRoot,
				runId,
				record.generation,
				updated,
			);
			const gate = checkBudget(written, config.budgetMode);
			const applied = fromHost
				? await applyGateAndPersist(stateRoot, runId, written, gate)
				: { gate, record: written };
			console.log(
				JSON.stringify({
					...applied.gate,
					recorded: true,
					spent: applied.record.spent,
					...(usageSource !== undefined ? { usageSource } : {}),
					brief: formatSpendBrief(applied.gate),
				}),
			);
			process.exit(0);
		}
		if (command === "raise-ceiling") {
			const [repoRoot, runId, ceilingRaw] = rest;
			const newCeiling = Number(ceilingRaw);
			if (!repoRoot || !runId || !Number.isFinite(newCeiling)) {
				console.error(`usage: ${RUN_SPEND_RAISE_INVOCATION}`);
				process.exit(2);
			}
			const stateRoot = resolveStateRoot(process.env, repoRoot);
			const record = await readSpend(stateRoot, runId);
			if (!record) {
				console.error("spend record does not exist");
				process.exit(1);
			}
			const raised = raiseCeiling(record, newCeiling);
			const written = await writeSpend(
				stateRoot,
				runId,
				record.generation,
				raised,
			);
			console.log(
				JSON.stringify({
					action: "raised",
					approvedCeiling: written.approvedCeiling,
					softArmed: written.softArmed,
				}),
			);
			process.exit(0);
		}
		if (command === "confirm") {
			const [repoRoot, runId] = rest;
			if (!repoRoot || !runId) {
				console.error(`usage: ${RUN_SPEND_CONFIRM_INVOCATION}`);
				process.exit(2);
			}
			const stateRoot = resolveStateRoot(process.env, repoRoot);
			const record = await readSpend(stateRoot, runId);
			if (!record) {
				console.error("spend record does not exist");
				process.exit(1);
			}
			if (record.spent >= record.approvedCeiling) {
				console.error(
					"hard ceiling is active; raise the limit or stop — confirm cannot clear it",
				);
				process.exit(2);
			}
			const confirmed = confirmContinuation(record);
			const written = await writeSpend(
				stateRoot,
				runId,
				record.generation,
				confirmed,
			);
			console.log(
				JSON.stringify({
					action: "confirmed",
					softArmed: written.softArmed,
					spent: written.spent,
					ceiling: written.approvedCeiling,
				}),
			);
			process.exit(0);
		}
		if (command === "recover") {
			const [repoRoot, runId] = rest;
			if (!repoRoot || !runId || rest.length !== 2) {
				console.error(`usage: ${RUN_SPEND_RECOVER_INVOCATION}`);
				process.exit(2);
			}
			const stateRoot = resolveStateRoot(process.env, repoRoot);
			console.log(JSON.stringify(await recoverSpendLock(stateRoot, runId)));
			process.exit(0);
		}
		console.error(
			"usage: run-spend.ts <check|preflight-batch|estimate|record|raise-ceiling|confirm|recover> ...",
		);
		process.exit(2);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(
			error instanceof ConcurrencyConflict ? CONCURRENCY_CONFLICT_EXIT_CODE : 1,
		);
	}
}
