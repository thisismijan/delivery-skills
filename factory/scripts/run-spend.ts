import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { HostUsage } from "./capture-usage";
import { resolveStateRoot } from "./improvement-state";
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
		label: z.string().min(1),
	})
	.strict();
export type SpendEntry = z.infer<typeof SpendEntry>;

export const SpendCheckpoint = z
	.object({
		at: z.string().min(1),
		kind: z.enum(["soft", "hard", "preflight", "report"]),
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
		entries: z.array(SpendEntry),
	})
	.strict();
export type SpendRecord = z.infer<typeof SpendRecord>;

export type BudgetGateAction =
	| { action: "continue" }
	| { action: "report"; spent: number; ceiling: number; source: SpendSource }
	| {
			action: "pause";
			kind: "soft" | "hard" | "preflight";
			spent: number;
			ceiling: number;
			source: SpendSource;
			status: "[paused: budget]";
			batchEstimate?: number;
			batchCount?: number;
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

function sourceAfterAppend(
	record: SpendRecord,
	next: "host-cost" | "host-tokens" | "dispatch-estimate",
): SpendSource {
	if (record.entries.length === 0) return next;
	return mergeSource(record.source, next);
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
	usage?: Usage | HostUsage;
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
	const inputTokens =
		usage && "inputTokens" in usage ? usage.inputTokens : undefined;
	const outputTokens =
		usage && "outputTokens" in usage ? usage.outputTokens : undefined;
	const tokens =
		(typeof inputTokens === "number" ? inputTokens : 0) +
		(typeof outputTokens === "number" ? outputTokens : 0);
	const hasTokens =
		typeof inputTokens === "number" || typeof outputTokens === "number";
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
		usage?: Usage | HostUsage;
		prices?: OperatorPriceTable;
		at?: string;
	},
): SpendRecord {
	const { amount, source, label } = amountFromUsage({
		usage: input.usage,
		tier: input.tier,
		unit: record.unit,
		prices: input.prices,
	});
	const entry: SpendEntry = {
		at: input.at ?? new Date().toISOString(),
		tier: input.tier,
		amount,
		source,
		label,
	};
	const dispatchesByTier = { ...record.dispatchesByTier };
	dispatchesByTier[input.tier] = (dispatchesByTier[input.tier] ?? 0) + 1;
	return SpendRecord.parse({
		...record,
		spent: record.spent + amount,
		source: sourceAfterAppend(record, source),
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
	if (mode === "report") {
		return {
			action: "report",
			spent: record.spent,
			ceiling,
			source: record.source,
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

export function recordCheckpoint(
	record: SpendRecord,
	gate: Extract<BudgetGateAction, { action: "pause" | "report" }>,
): SpendRecord {
	const kind =
		gate.action === "report"
			? "report"
			: gate.kind === "preflight"
				? "preflight"
				: gate.kind;
	const note =
		gate.action === "report"
			? `report spent ${gate.spent} of ${gate.ceiling} (${gate.source})`
			: `${gate.kind} pause at ${gate.spent} of ${gate.ceiling} (${gate.source})`;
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

export function confirmContinuation(record: SpendRecord): SpendRecord {
	return SpendRecord.parse({
		...record,
		softArmed: false,
	});
}

export function estimateBatch(tiers: readonly DispatchTier[]): number {
	return tiers.reduce((sum, tier) => sum + DISPATCH_TIER_ESTIMATE[tier], 0);
}

export function preflightBatch(
	record: SpendRecord,
	mode: "off" | "report" | "enforce",
	tiers: readonly DispatchTier[],
): BudgetGateAction {
	if (mode !== "enforce") {
		return checkBudget(record, mode);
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
		return `budget report: spent about ${gate.spent} of ${gate.ceiling} (${gate.source})`;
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
	const existing = await readSpend(stateRoot, runId);
	if (!existing) {
		if (expectedGeneration !== 0) {
			throw new Error("spend record does not exist");
		}
		const created = SpendRecord.parse({ ...record, generation: 0 });
		const temp = `${path}.${process.pid}.tmp`;
		await writeFile(temp, `${JSON.stringify(created, null, 2)}\n`, {
			mode: 0o600,
		});
		await rename(temp, path);
		return created;
	}
	if (existing.generation !== expectedGeneration) {
		throw new Error(
			`stale spend generation: expected ${expectedGeneration}, found ${existing.generation}`,
		);
	}
	const next = SpendRecord.parse({
		...record,
		generation: expectedGeneration + 1,
	});
	const temp = `${path}.${process.pid}.tmp`;
	await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
	await rename(temp, path);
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
	const cappedMax = Math.max(workerMin, Math.min(workerMax, workerMax));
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
		const written = await writeSpend(
			stateRoot,
			runId,
			record.generation,
			next,
		);
		return { gate, record: written };
	}
	return { gate, record };
}

if (import.meta.main) {
	const [command, ...rest] = process.argv.slice(2);
	try {
		if (command === "estimate") {
			const ticketCount = Number(rest[0]);
			const level = rest[1] as DeliveryLevel;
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
						)
					: checkBudget(record, config.budgetMode);
			const applied = await applyGateAndPersist(
				stateRoot,
				runId,
				record,
				gate,
			);
			console.log(
				JSON.stringify({
					...applied.gate,
					brief: formatSpendBrief(applied.gate),
				}),
			);
			process.exit(0);
		}
		if (command === "record") {
			const [repoRoot, runId, tier, usagePath] = rest;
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
			let record = await loadOrCreateSpend(stateRoot, runId, config);
			if (!record) {
				console.error("spend record could not be created");
				process.exit(1);
			}
			let usage: Usage | HostUsage | undefined;
			if (usagePath) {
				usage = JSON.parse(await readFile(usagePath, "utf8")) as
					| Usage
					| HostUsage;
			}
			const updated = appendUsage(record, {
				tier: parsedTier.data,
				usage,
			});
			const written = await writeSpend(
				stateRoot,
				runId,
				record.generation,
				updated,
			);
			// Append only. Stage-boundary `check` / `preflight-batch` own pauses.
			const gate = checkBudget(written, config.budgetMode);
			console.log(
				JSON.stringify({
					...gate,
					recorded: true,
					spent: written.spent,
					brief: formatSpendBrief(gate),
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
		console.error(
			"usage: run-spend.ts <check|preflight-batch|estimate|record|raise-ceiling|confirm> ...",
		);
		process.exit(2);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
