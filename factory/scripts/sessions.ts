import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import { helpText, isHelpRequest } from "./cli-help";
import { loadConfig } from "./config";
import { findChange } from "./find-change";
import {
	HostUsageSnapshotSchema,
	normalizeUsageHost,
	readHostUsage,
	snapshotFromHostUsage,
} from "./host-usage-reader";
import { sanitizeHumanText } from "./human-text";
import { resolveStateRoot } from "./improvement-state";
import {
	type ParsedVerdictRow,
	parseVerdictRows,
	resolveActiveHost,
	sanitizeAttributionHost,
	sanitizeAttributionModel,
} from "./ledger-store";
import {
	type ModelCatalogue,
	catalogueModels,
	classifyAdvertisedModel,
	familyOf,
	loadModelCatalogue,
	normalizeModelSlug,
} from "./model-catalogue";
import type { SessionProvider } from "./monitor-types";
import { loadRunObservations } from "./record-routing";
import {
	type SkippedDispatch,
	type SkippedWorker,
	loadRunSkips,
} from "./record-skip";
import type { RoutingObservation } from "./routing-observation";
import { tierRelation } from "./routing-report";
import {
	assertSafeRunId,
	readSpend,
	unmeasuredDispatches as spendUnmeasuredDispatches,
} from "./run-spend";
import { resolveGitRepositoryRoot } from "./safe-git";
import {
	type ModelTier,
	ModelTier as ModelTierSchema,
	SAFE_PATH_SEGMENT,
	SafePathSegment,
} from "./task-profile";
import {
	WorkerDispatch,
	type WorkerWatchEntry,
	journalStatus,
	watchWorkers,
} from "./worker-watch";

// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const SESSIONS_INSPECT_INVOCATION =
	"scripts/sessions.ts inspect [repo-root] [run-id-or-key] [--stage <stage>] [--all] [--json]";
// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const SESSIONS_EVALUATE_INVOCATION =
	"scripts/sessions.ts evaluate [repo-root] [run-id-or-key] [--stage <stage>] [--all] [--json]";
// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const SESSIONS_START_INVOCATION =
	"scripts/sessions.ts start <repo-root> <run-id> --stage <stage> --subagent <name> --model <model-id> [--tier <fast|standard|frontier>] [--key <KEY>] [--id <dispatch-id>] [--session <session-id>] [--host <host>] [--manifest <runtime-manifest.json>] [--note <text>]";
// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const SESSIONS_FINISH_INVOCATION =
	"scripts/sessions.ts finish <repo-root> <run-id> <dispatch-id> [--status <completed|failed|stopped>] [--usage <usage.json>] [--input-tokens <n>] [--output-tokens <n>] [--cost-usd <n>] [--wall-time-ms <n>] [--note <text>]";
// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const SESSIONS_RECORD_INVOCATION =
	"scripts/sessions.ts record <repo-root> <run-id> <record.json>";

export const SDLC_STAGES = [
	"discover",
	"triage",
	"groom",
	"draft",
	"execute",
	"review",
	"address",
	"ship",
	"archive",
	"verify",
	"retro",
	"improve",
] as const;
export type SdlcStage = (typeof SDLC_STAGES)[number];
export const SdlcStageSchema = z.enum(SDLC_STAGES);

export const SESSION_DISPATCH_STATUSES = [
	"running",
	"completed",
	"failed",
	"stopped",
] as const;
export type SessionDispatchStatus = (typeof SESSION_DISPATCH_STATUSES)[number];
export const SessionDispatchStatusSchema = z.enum(SESSION_DISPATCH_STATUSES);

const WORK_ITEM_KEY_PATTERN = /^[A-Z][A-Z0-9]+-\d+$/;

const ValidModelId = z
	.string()
	.trim()
	.min(1)
	.refine(
		(value) => sanitizeAttributionModel(value) !== undefined,
		"invalid or secret-like model identifier",
	);

const ValidHostId = z
	.string()
	.trim()
	.min(1)
	.refine(
		(value) => sanitizeAttributionHost(value) !== undefined,
		"invalid host identifier",
	);

export const SessionUsageSchema = z
	.object({
		source: z.enum(["tokens", "characters", "unavailable"]),
		inputTokens: z.number().int().nonnegative().optional(),
		outputTokens: z.number().int().nonnegative().optional(),
		cachedInputTokens: z.number().int().nonnegative().optional(),
		reasoningTokens: z.number().int().nonnegative().optional(),
		totalTokens: z.number().int().nonnegative().optional(),
		inputChars: z.number().int().nonnegative().optional(),
		outputChars: z.number().int().nonnegative().optional(),
		costUsd: z.number().finite().nonnegative().optional(),
		wallTimeMs: z.number().int().nonnegative().optional(),
		startedAt: z.string().min(1).optional(),
		endedAt: z.string().min(1).optional(),
	})
	.strict()
	.superRefine((usage, ctx) => {
		const hasTokens =
			usage.inputTokens !== undefined ||
			usage.outputTokens !== undefined ||
			usage.cachedInputTokens !== undefined ||
			usage.reasoningTokens !== undefined ||
			usage.totalTokens !== undefined;
		if (usage.source === "tokens" && !hasTokens) {
			ctx.addIssue({
				code: "custom",
				path: ["source"],
				message: "token usage must include at least one token count",
			});
		}
		const hasChars =
			usage.inputChars !== undefined || usage.outputChars !== undefined;
		if (usage.source === "characters" && !hasChars) {
			ctx.addIssue({
				code: "custom",
				path: ["source"],
				message: "character usage must include at least one character count",
			});
		}
	});
export type SessionUsage = z.infer<typeof SessionUsageSchema>;

const RawUsageInputSchema = z
	.object({
		source: z.enum(["tokens", "characters", "unavailable"]).optional(),
		inputTokens: z.number().int().nonnegative().optional(),
		outputTokens: z.number().int().nonnegative().optional(),
		cachedInputTokens: z.number().int().nonnegative().optional(),
		reasoningTokens: z.number().int().nonnegative().optional(),
		totalTokens: z.number().int().nonnegative().optional(),
		inputChars: z.number().int().nonnegative().optional(),
		outputChars: z.number().int().nonnegative().optional(),
		costUsd: z.number().finite().nonnegative().optional(),
		wallTimeMs: z.number().int().nonnegative().optional(),
		startedAt: z.string().min(1).optional(),
		endedAt: z.string().min(1).optional(),
	})
	.strict();

export function normalizeSessionUsage(raw: unknown): SessionUsage {
	const parsed = RawUsageInputSchema.parse(raw);
	const hasTokens =
		parsed.inputTokens !== undefined ||
		parsed.outputTokens !== undefined ||
		parsed.cachedInputTokens !== undefined ||
		parsed.reasoningTokens !== undefined ||
		parsed.totalTokens !== undefined;
	const hasChars =
		parsed.inputChars !== undefined || parsed.outputChars !== undefined;
	const source =
		parsed.source ??
		(hasTokens ? "tokens" : hasChars ? "characters" : "unavailable");
	return SessionUsageSchema.parse({
		...parsed,
		source,
	});
}

export const SessionDispatchRecordSchema = z
	.object({
		version: z.literal(1),
		id: SafePathSegment,
		runId: SafePathSegment,
		stage: SdlcStageSchema,
		subagent: z.string().trim().min(1),
		model: ValidModelId,
		tier: ModelTierSchema.optional(),
		key: z.string().trim().min(1).optional(),
		host: ValidHostId.optional(),
		sessionId: z.string().trim().min(1).optional(),
		status: SessionDispatchStatusSchema,
		startedAt: z.string().datetime(),
		endedAt: z.string().datetime().optional(),
		wallTimeMs: z.number().int().nonnegative().optional(),
		usage: SessionUsageSchema.optional(),
		startUsageSnapshot: HostUsageSnapshotSchema.optional(),
		taskId: SafePathSegment.optional(),
		note: z.string().trim().min(1).optional(),
	})
	.strict();
export type SessionDispatchRecord = z.infer<typeof SessionDispatchRecordSchema>;

export const SessionStartInputSchema = z
	.object({
		id: SafePathSegment.optional(),
		stage: SdlcStageSchema,
		subagent: z.string().trim().min(1),
		model: ValidModelId,
		tier: ModelTierSchema.optional(),
		key: z.string().trim().min(1).optional(),
		host: ValidHostId.optional(),
		sessionId: z.string().trim().min(1).optional(),
		startedAt: z.string().datetime().optional(),
		startUsageSnapshot: HostUsageSnapshotSchema.optional(),
		taskId: SafePathSegment.optional(),
		note: z.string().trim().min(1).optional(),
	})
	.strict();
export type SessionStartInput = z.infer<typeof SessionStartInputSchema>;

export const SessionFinishInputSchema = z
	.object({
		status: z.enum(["completed", "failed", "stopped"]).optional(),
		endedAt: z.string().datetime().optional(),
		wallTimeMs: z.number().int().nonnegative().optional(),
		usage: RawUsageInputSchema.optional(),
		note: z.string().trim().min(1).optional(),
	})
	.strict();
export type SessionFinishInput = z.infer<typeof SessionFinishInputSchema>;

export const SessionRecordInputSchema = SessionStartInputSchema.extend({
	status: SessionDispatchStatusSchema.optional(),
	endedAt: z.string().datetime().optional(),
	wallTimeMs: z.number().int().nonnegative().optional(),
	usage: RawUsageInputSchema.optional(),
}).strict();
export type SessionRecordInput = z.infer<typeof SessionRecordInputSchema>;

const SKIPPED_WORKER_STAGE: Readonly<Record<SkippedWorker, SdlcStage>> = {
	"groom-explorer": "groom",
	"groom-writer": "groom",
	"ticket-assessor": "draft",
	"feasibility-analyst": "draft",
	"approach-challenger": "draft",
	"first-pass-reviewer": "draft",
	"test-writer": "execute",
	implementer: "execute",
	"holdout-reviewer": "execute",
	"comment-assessor": "address",
	"review-lens": "review",
	"readiness-lens": "ship",
};

const DONE_KEY_STATUS =
	/^\[(merged !\d+|verified !\d+|retro done|triage: (wont-fix|duplicate [A-Z][A-Z0-9]+-\d+))\]$/;

export interface LedgerKeyRow {
	key: string;
	title: string;
	stage: string;
	mr: string | null;
	blockedBy: string;
	status: string;
}

export interface SessionDispatchRouting {
	shadowTier: ModelTier;
	floorApplied: boolean;
	gatesPassed: boolean;
	repairs: number;
	escalations: number;
	workType: string;
	domains: string[];
}

export interface SessionDispatchView {
	id: string;
	origin: "session-log" | "routing-observation" | "review-artifact";
	runId: string;
	stage: SdlcStage;
	subagent: string;
	model: string;
	tier: ModelTier | null;
	key: string | null;
	host: string | null;
	sessionId: string | null;
	status: SessionDispatchStatus;
	startedAt: string | null;
	endedAt: string | null;
	wallTimeMs: number | null;
	usage: SessionUsage | null;
	taskId: string | null;
	note: string | null;
	routing?: SessionDispatchRouting;
}

export interface SkippedSubagentView {
	skipId: string;
	runId: string;
	stage: SdlcStage;
	worker: SkippedWorker;
	reason: string;
	recordedAt: string;
}

export interface SessionWorkerView {
	key: string;
	state: "active" | "idle" | "finished";
	status: string | null;
	dispatchedAt: string;
	finishedAt: string | null;
	lastActivity: string | null;
	idleMinutes: number | null;
	journal: boolean;
}

export interface TokenTotals {
	input: number | null;
	output: number | null;
	cachedInput: number | null;
	reasoning: number | null;
	total: number | null;
	measuredCount: number;
	unmeasuredCount: number;
}

export interface CharTotals {
	input: number | null;
	output: number | null;
}

export interface StageSessionSummary {
	stage: SdlcStage;
	spawned: number;
	running: number;
	completed: number;
	failed: number;
	stopped: number;
	skipped: number;
	models: Array<{ model: string; count: number; tier: ModelTier | null }>;
	subagents: Array<{ subagent: string; count: number }>;
	tokens: TokenTotals;
	chars: CharTotals;
	costUsd: number | null;
	costMeasuredCount: number;
	wallTimeMs: number | null;
}

export interface ModelSessionSummary {
	model: string;
	tiers: ModelTier[];
	stages: SdlcStage[];
	spawned: number;
	tokens: TokenTotals;
	chars: CharTotals;
	costUsd: number | null;
	costMeasuredCount: number;
	wallTimeMs: number | null;
}

export interface SubagentSessionSummary {
	subagent: string;
	stages: SdlcStage[];
	models: string[];
	spawned: number;
	tokens: TokenTotals;
	costUsd: number | null;
	wallTimeMs: number | null;
}

export interface RunSpendSummary {
	spent: number;
	ceiling: number;
	unit: "usd" | "tokens" | "dispatches";
	source: "host-cost" | "host-tokens" | "dispatch-estimate" | "mixed";
	dispatchesByTier: Record<"standard" | "frontier" | "lens", number>;
	unmeasuredDispatches: number;
	entryCount: number;
}

export interface RunSessionReport {
	runId: string;
	title: string | null;
	ids: string[];
	created: string | null;
	level: string | null;
	active: boolean;
	filterKey: string | null;
	keys: LedgerKeyRow[];
	workers: SessionWorkerView[];
	dispatches: SessionDispatchView[];
	skipped: SkippedSubagentView[];
	verdicts: ParsedVerdictRow[];
	spend: RunSpendSummary | null;
	byStage: StageSessionSummary[];
	byModel: ModelSessionSummary[];
	bySubagent: SubagentSessionSummary[];
	totals: {
		spawned: number;
		running: number;
		completed: number;
		failed: number;
		stopped: number;
		skipped: number;
		tokens: TokenTotals;
		chars: CharTotals;
		costUsd: number | null;
		costMeasuredCount: number;
		wallTimeMs: number | null;
	};
}

export interface SessionsReport {
	repoRoot: string;
	stateRoot: string;
	scope: "active" | "all" | "target";
	target: string | null;
	stageFilter: SdlcStage | null;
	hiddenCompletedRuns: number;
	runs: RunSessionReport[];
	totals: {
		runs: number;
		activeRuns: number;
		workersActive: number;
		workersIdle: number;
		workersFinished: number;
		spawned: number;
		running: number;
		completed: number;
		failed: number;
		stopped: number;
		skipped: number;
		tokens: TokenTotals;
		chars: CharTotals;
		costUsd: number | null;
		costMeasuredCount: number;
		wallTimeMs: number | null;
	};
	warnings: string[];
}

export function sessionsDir(stateRoot: string, runId: string): string {
	return join(stateRoot, "runs", assertSafeRunId(runId), "sessions");
}

export function sessionDispatchPath(
	stateRoot: string,
	runId: string,
	dispatchId: string,
): string {
	const safeId = SafePathSegment.parse(dispatchId);
	return join(sessionsDir(stateRoot, runId), `${safeId}.json`);
}

function defaultFactoryRoot(): string {
	return process.env.FACTORY_ROOT?.trim() || resolve(import.meta.dir, "..");
}

function insidePath(parent: string, child: string): boolean {
	const rel = relative(resolve(parent), resolve(child));
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function assertOutsideInstalledSkill(
	stateRoot: string,
	factoryRoot: string,
): void {
	const roots = [
		factoryRoot,
		join(resolve(factoryRoot), "..", "delivery"),
		join(resolve(factoryRoot), "..", "skills", "delivery"),
	];
	if (roots.some((root) => insidePath(root, stateRoot))) {
		throw new Error(
			`state root '${stateRoot}' is inside the installed skill; session records belong under the run's state root`,
		);
	}
}

function newDispatchId(now: Date): string {
	const stamp = now.toISOString().replace(/[-:.TZ]/g, "");
	const rand = crypto.randomUUID().slice(0, 8);
	return `disp-${stamp}-${rand}`;
}

export async function startSessionDispatch(
	stateRoot: string,
	runId: string,
	input: SessionStartInput,
	options: {
		factoryRoot?: string;
		manifestPath?: string;
		env?: Record<string, string | undefined>;
		now?: () => Date;
		repoRoot?: string;
		hostProviders?: readonly SessionProvider[];
	} = {},
): Promise<{ record: SessionDispatchRecord; path: string }> {
	const parsed = SessionStartInputSchema.parse(input);
	assertOutsideInstalledSkill(
		stateRoot,
		options.factoryRoot ?? defaultFactoryRoot(),
	);
	const safeRunId = assertSafeRunId(runId);
	const now = options.now?.() ?? new Date();
	const id = parsed.id ?? newDispatchId(now);
	const resolvedHost =
		parsed.host ??
		sanitizeAttributionHost(
			resolveActiveHost({
				manifestPath: options.manifestPath,
				env: options.env,
			}),
		);
	const startedAt = parsed.startedAt ?? now.toISOString();
	let startUsageSnapshot = parsed.startUsageSnapshot;
	if (
		startUsageSnapshot === undefined &&
		options.repoRoot !== undefined &&
		normalizeUsageHost(resolvedHost) !== undefined
	) {
		try {
			const baseline = await readHostUsage({
				host: resolvedHost as string,
				repoRoot: options.repoRoot,
				sessionId: parsed.sessionId,
				env: options.env,
				now,
				providers: options.hostProviders,
			});
			if (baseline.source === "tokens") {
				startUsageSnapshot = snapshotFromHostUsage(baseline, startedAt);
			}
		} catch {
			// Baseline snapshot is opportunistic; start never fails on an unreadable host store.
		}
	}
	const record = SessionDispatchRecordSchema.parse({
		version: 1,
		id,
		runId: safeRunId,
		stage: parsed.stage,
		subagent: parsed.subagent,
		model: parsed.model,
		...(parsed.tier !== undefined ? { tier: parsed.tier } : {}),
		...(parsed.key !== undefined ? { key: parsed.key } : {}),
		...(resolvedHost !== undefined ? { host: resolvedHost } : {}),
		...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
		status: "running",
		startedAt,
		...(startUsageSnapshot !== undefined ? { startUsageSnapshot } : {}),
		...(parsed.taskId !== undefined ? { taskId: parsed.taskId } : {}),
		...(parsed.note !== undefined
			? { note: sanitizeHumanText(parsed.note) }
			: {}),
	});
	const dir = sessionsDir(stateRoot, safeRunId);
	await mkdir(dir, { recursive: true });
	const target = join(dir, `${record.id}.json`);
	const staged = join(dir, `.${record.id}.${crypto.randomUUID()}.tmp`);
	await writeFile(staged, `${JSON.stringify(record, null, 2)}\n`, {
		flag: "wx",
	});
	try {
		await link(staged, target);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "EEXIST") {
			throw new Error(
				`session dispatch '${record.id}' already exists; not overwritten`,
			);
		}
		throw error;
	} finally {
		await rm(staged, { force: true }).catch(() => {});
	}
	return { record, path: target };
}

export async function finishSessionDispatch(
	stateRoot: string,
	runId: string,
	dispatchId: string,
	input: SessionFinishInput,
	options: {
		factoryRoot?: string;
		now?: () => Date;
		fromHost?: boolean;
		repoRoot?: string;
		host?: string;
		sessionId?: string;
		manifestPath?: string;
		env?: Record<string, string | undefined>;
		hostProviders?: readonly SessionProvider[];
	} = {},
): Promise<{ record: SessionDispatchRecord; path: string }> {
	const parsed = SessionFinishInputSchema.parse(input);
	assertOutsideInstalledSkill(
		stateRoot,
		options.factoryRoot ?? defaultFactoryRoot(),
	);
	const safeRunId = assertSafeRunId(runId);
	const path = sessionDispatchPath(stateRoot, safeRunId, dispatchId);
	let existing: SessionDispatchRecord;
	try {
		existing = SessionDispatchRecordSchema.parse(
			JSON.parse(await readFile(path, "utf8")),
		);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			throw new Error(
				`session dispatch '${dispatchId}' not found for run '${safeRunId}'`,
			);
		}
		throw error;
	}
	const now = options.now?.() ?? new Date();
	const endedAt = parsed.endedAt ?? parsed.usage?.endedAt ?? now.toISOString();
	const computedWall = Math.max(
		0,
		Date.parse(endedAt) - Date.parse(existing.startedAt),
	);
	let resolvedUsageInput = parsed.usage;
	let matchedSessionId = existing.sessionId;
	if (options.fromHost && resolvedUsageInput === undefined) {
		const resolvedHost =
			options.host ??
			existing.host ??
			resolveActiveHost({
				manifestPath: options.manifestPath,
				env: options.env,
			});
		const lookupSessionId =
			options.sessionId ??
			existing.sessionId ??
			existing.startUsageSnapshot?.sessionId;
		const sinceIso =
			lookupSessionId === undefined ? existing.startedAt : undefined;
		const hostResult = await readHostUsage({
			host: resolvedHost,
			repoRoot: options.repoRoot ?? stateRoot,
			sessionId: lookupSessionId,
			sinceIso,
			startSnapshot: existing.startUsageSnapshot,
			env: options.env,
			now,
			providers: options.hostProviders,
		});
		if (hostResult.source === "tokens") {
			matchedSessionId = matchedSessionId ?? hostResult.sessionId;
			resolvedUsageInput = {
				source: "tokens",
				totalTokens: hostResult.totalTokens,
				...(hostResult.inputTokens !== undefined
					? { inputTokens: hostResult.inputTokens }
					: {}),
				...(hostResult.outputTokens !== undefined
					? { outputTokens: hostResult.outputTokens }
					: {}),
				...(hostResult.cachedInputTokens !== undefined
					? { cachedInputTokens: hostResult.cachedInputTokens }
					: {}),
			};
		} else {
			resolvedUsageInput = { source: "unavailable" };
		}
	}
	const usage = resolvedUsageInput
		? normalizeSessionUsage({
				...resolvedUsageInput,
				startedAt: resolvedUsageInput.startedAt ?? existing.startedAt,
				endedAt: resolvedUsageInput.endedAt ?? endedAt,
				wallTimeMs:
					resolvedUsageInput.wallTimeMs ??
					parsed.wallTimeMs ??
					(Number.isFinite(computedWall) ? computedWall : undefined),
			})
		: existing.usage;
	const wallTimeMs =
		parsed.wallTimeMs ??
		usage?.wallTimeMs ??
		(Number.isFinite(computedWall) ? computedWall : undefined);
	const updated = SessionDispatchRecordSchema.parse({
		...existing,
		...(matchedSessionId !== undefined ? { sessionId: matchedSessionId } : {}),
		status: parsed.status ?? "completed",
		endedAt,
		...(wallTimeMs !== undefined ? { wallTimeMs } : {}),
		...(usage !== undefined ? { usage } : {}),
		...(parsed.note !== undefined
			? { note: sanitizeHumanText(parsed.note) }
			: {}),
	});
	const dir = sessionsDir(stateRoot, safeRunId);
	const temp = join(dir, `.${updated.id}.${crypto.randomUUID()}.tmp`);
	try {
		await writeFile(temp, `${JSON.stringify(updated, null, 2)}\n`, {
			flag: "wx",
		});
		await rename(temp, path);
	} catch (error) {
		await rm(temp, { force: true }).catch(() => {});
		throw error;
	}
	return { record: updated, path };
}

export async function recordSessionDispatch(
	stateRoot: string,
	runId: string,
	input: SessionRecordInput,
	options: {
		factoryRoot?: string;
		manifestPath?: string;
		env?: Record<string, string | undefined>;
		now?: () => Date;
	} = {},
): Promise<{ record: SessionDispatchRecord; path: string }> {
	const parsed = SessionRecordInputSchema.parse(input);
	assertOutsideInstalledSkill(
		stateRoot,
		options.factoryRoot ?? defaultFactoryRoot(),
	);
	const safeRunId = assertSafeRunId(runId);
	const now = options.now?.() ?? new Date();
	const id = parsed.id ?? newDispatchId(now);
	const status = parsed.status ?? "completed";
	const startedAt =
		parsed.startedAt ?? parsed.usage?.startedAt ?? now.toISOString();
	const endedAt =
		status === "running"
			? undefined
			: (parsed.endedAt ?? parsed.usage?.endedAt ?? now.toISOString());
	const computedWall =
		endedAt !== undefined
			? Math.max(0, Date.parse(endedAt) - Date.parse(startedAt))
			: undefined;
	const usage = parsed.usage
		? normalizeSessionUsage({
				...parsed.usage,
				startedAt: parsed.usage.startedAt ?? startedAt,
				...(endedAt !== undefined
					? { endedAt: parsed.usage.endedAt ?? endedAt }
					: {}),
				...(parsed.usage.wallTimeMs !== undefined
					? { wallTimeMs: parsed.usage.wallTimeMs }
					: parsed.wallTimeMs !== undefined
						? { wallTimeMs: parsed.wallTimeMs }
						: computedWall !== undefined && Number.isFinite(computedWall)
							? { wallTimeMs: computedWall }
							: {}),
			})
		: undefined;
	const wallTimeMs =
		parsed.wallTimeMs ??
		usage?.wallTimeMs ??
		(computedWall !== undefined && Number.isFinite(computedWall)
			? computedWall
			: undefined);
	const resolvedHost =
		parsed.host ??
		sanitizeAttributionHost(
			resolveActiveHost({
				manifestPath: options.manifestPath,
				env: options.env,
			}),
		);
	const record = SessionDispatchRecordSchema.parse({
		version: 1,
		id,
		runId: safeRunId,
		stage: parsed.stage,
		subagent: parsed.subagent,
		model: parsed.model,
		...(parsed.tier !== undefined ? { tier: parsed.tier } : {}),
		...(parsed.key !== undefined ? { key: parsed.key } : {}),
		...(resolvedHost !== undefined ? { host: resolvedHost } : {}),
		...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
		status,
		startedAt,
		...(endedAt !== undefined ? { endedAt } : {}),
		...(wallTimeMs !== undefined ? { wallTimeMs } : {}),
		...(usage !== undefined ? { usage } : {}),
		...(parsed.taskId !== undefined ? { taskId: parsed.taskId } : {}),
		...(parsed.note !== undefined
			? { note: sanitizeHumanText(parsed.note) }
			: {}),
	});
	const dir = sessionsDir(stateRoot, safeRunId);
	await mkdir(dir, { recursive: true });
	const target = join(dir, `${record.id}.json`);
	const staged = join(dir, `.${record.id}.${crypto.randomUUID()}.tmp`);
	await writeFile(staged, `${JSON.stringify(record, null, 2)}\n`, {
		flag: "wx",
	});
	try {
		await link(staged, target);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "EEXIST") {
			throw new Error(
				`session dispatch '${record.id}' already exists; not overwritten`,
			);
		}
		throw error;
	} finally {
		await rm(staged, { force: true }).catch(() => {});
	}
	return { record, path: target };
}

export async function loadRunSessionDispatches(
	stateRoot: string,
	runId: string,
): Promise<{ records: SessionDispatchRecord[]; warnings: string[] }> {
	const safeRunId = assertSafeRunId(runId);
	const dir = sessionsDir(stateRoot, safeRunId);
	if (!existsSync(dir)) return { records: [], warnings: [] };
	const records: SessionDispatchRecord[] = [];
	const warnings: string[] = [];
	let entries: string[];
	try {
		entries = readdirSync(dir)
			.filter((name) => name.endsWith(".json"))
			.sort();
	} catch (error) {
		warnings.push(
			`could not list session records for ${safeRunId}: ${error instanceof Error ? error.message : String(error)}`,
		);
		return { records, warnings };
	}
	for (const name of entries) {
		const id = name.slice(0, -".json".length);
		if (!SAFE_PATH_SEGMENT.test(id)) {
			warnings.push(`skipped unsafe session file ${name} in run ${safeRunId}`);
			continue;
		}
		try {
			const parsed = SessionDispatchRecordSchema.parse(
				JSON.parse(await readFile(join(dir, name), "utf8")),
			);
			if (parsed.runId !== safeRunId || parsed.id !== id) {
				warnings.push(
					`session file ${name} identity does not match run ${safeRunId}`,
				);
				continue;
			}
			records.push(parsed);
		} catch (error) {
			warnings.push(
				`could not read session file ${name} in run ${safeRunId}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
	records.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
	return { records, warnings };
}

function listDirs(path: string): string[] {
	if (!existsSync(path)) return [];
	try {
		return readdirSync(path)
			.filter((name) => {
				try {
					return statSync(join(path, name)).isDirectory();
				} catch {
					return false;
				}
			})
			.sort();
	} catch {
		return [];
	}
}

function listFiles(path: string): string[] {
	if (!existsSync(path)) return [];
	try {
		return readdirSync(path)
			.filter((name) => {
				try {
					return statSync(join(path, name)).isFile();
				} catch {
					return false;
				}
			})
			.sort();
	} catch {
		return [];
	}
}

function parseLedger(markdown: string): {
	title: string | null;
	ids: string[];
	created: string | null;
	levelFromDecisions: string | null;
	keys: LedgerKeyRow[];
	verdicts: ParsedVerdictRow[];
} {
	const lines = markdown.split(/\r?\n/);
	let title: string | null = null;
	let ids: string[] = [];
	let created: string | null = null;
	for (const line of lines) {
		if (/^## /.test(line)) break;
		if (title === null && line.startsWith("# ")) {
			title = line.slice(2).trim() || null;
		}
		const idsMatch = line.match(/^Ids:\s*(.+)$/);
		if (idsMatch?.[1]) {
			ids = idsMatch[1]
				.split(",")
				.map((item) => item.trim())
				.filter((item) => item.length > 0);
		}
		const createdMatch = line.match(/^Created:\s*(\S+)/);
		if (createdMatch?.[1]) {
			created = createdMatch[1];
		}
	}

	const keys: LedgerKeyRow[] = [];
	let inKeys = false;
	for (const line of lines) {
		if (/^## /.test(line)) {
			inKeys = line.trim() === "## Keys";
			continue;
		}
		if (!inKeys || !line.trim().startsWith("|")) continue;
		const cells = line.split("|").map((cell) => cell.trim());
		const key = cells[1] ?? "";
		if (!WORK_ITEM_KEY_PATTERN.test(key)) continue;
		const mr = (cells[4] ?? "").match(/!?(\d+)/)?.[1] ?? null;
		keys.push({
			key,
			title: cells[2] ?? "",
			stage: cells[3] ?? "",
			mr,
			blockedBy: cells[5] ?? "",
			status: cells[6] ?? "",
		});
	}

	let levelFromDecisions: string | null = null;
	const levelMatch = markdown.match(/\blevel\s+(min|standard|max)\b/);
	if (levelMatch?.[1]) {
		levelFromDecisions = levelMatch[1];
	}

	const verdicts = parseVerdictRows(markdown);
	return { title, ids, created, levelFromDecisions, keys, verdicts };
}

function readContractLevel(stateRoot: string, runId: string): string | null {
	const path = join(stateRoot, "runs", `${runId}.run-contract.json`);
	if (!existsSync(path)) return null;
	try {
		const raw = JSON.parse(readFileSync(path, "utf8")) as { level?: unknown };
		return typeof raw.level === "string" && raw.level.trim() !== ""
			? raw.level.trim()
			: null;
	} catch {
		return null;
	}
}

function changeFor(repoRoot: string, key: string): string | null {
	const changes = join(repoRoot, "openspec", "changes");
	const names = [
		...listDirs(changes).filter((name) => name !== "archive"),
		...listDirs(join(changes, "archive")).map((name) =>
			name.replace(/^\d{4}-\d{2}-\d{2}-/, ""),
		),
	];
	if (names.length === 0) return null;
	const found = findChange(key, [...new Set(names)]);
	return found.match;
}

function hasTokens(usage: SessionUsage | null | undefined): boolean {
	if (!usage) return false;
	return (
		usage.inputTokens !== undefined ||
		usage.outputTokens !== undefined ||
		usage.cachedInputTokens !== undefined ||
		usage.reasoningTokens !== undefined ||
		usage.totalTokens !== undefined
	);
}

function sumTokens(dispatches: readonly SessionDispatchView[]): TokenTotals {
	let input = 0;
	let output = 0;
	let cachedInput = 0;
	let reasoning = 0;
	let total = 0;
	let hasInput = false;
	let hasOutput = false;
	let hasCached = false;
	let hasReasoning = false;
	let measuredCount = 0;
	let unmeasuredCount = 0;
	for (const dispatch of dispatches) {
		const usage = dispatch.usage;
		if (!hasTokens(usage)) {
			unmeasuredCount += 1;
			continue;
		}
		measuredCount += 1;
		if (usage?.inputTokens !== undefined) {
			input += usage.inputTokens;
			hasInput = true;
		}
		if (usage?.outputTokens !== undefined) {
			output += usage.outputTokens;
			hasOutput = true;
		}
		if (usage?.cachedInputTokens !== undefined) {
			cachedInput += usage.cachedInputTokens;
			hasCached = true;
		}
		if (usage?.reasoningTokens !== undefined) {
			reasoning += usage.reasoningTokens;
			hasReasoning = true;
		}
		total +=
			usage?.totalTokens ??
			(usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);
	}
	return {
		input: hasInput ? input : null,
		output: hasOutput ? output : null,
		cachedInput: hasCached ? cachedInput : null,
		reasoning: hasReasoning ? reasoning : null,
		total: measuredCount > 0 ? total : null,
		measuredCount,
		unmeasuredCount,
	};
}

function sumChars(dispatches: readonly SessionDispatchView[]): CharTotals {
	let input = 0;
	let output = 0;
	let hasInput = false;
	let hasOutput = false;
	for (const dispatch of dispatches) {
		if (dispatch.usage?.inputChars !== undefined) {
			input += dispatch.usage.inputChars;
			hasInput = true;
		}
		if (dispatch.usage?.outputChars !== undefined) {
			output += dispatch.usage.outputChars;
			hasOutput = true;
		}
	}
	return {
		input: hasInput ? input : null,
		output: hasOutput ? output : null,
	};
}

function sumCost(dispatches: readonly SessionDispatchView[]): {
	costUsd: number | null;
	measuredCount: number;
} {
	let total = 0;
	let measuredCount = 0;
	for (const dispatch of dispatches) {
		const cost = dispatch.usage?.costUsd;
		if (cost !== undefined) {
			total += cost;
			measuredCount += 1;
		}
	}
	return {
		costUsd:
			measuredCount > 0 ? Math.round(total * 1_000_000) / 1_000_000 : null,
		measuredCount,
	};
}

function sumWallTime(
	dispatches: readonly SessionDispatchView[],
): number | null {
	let total = 0;
	let count = 0;
	for (const dispatch of dispatches) {
		const ms = dispatch.wallTimeMs ?? dispatch.usage?.wallTimeMs;
		if (ms !== undefined && ms !== null) {
			total += ms;
			count += 1;
		}
	}
	return count > 0 ? total : null;
}

function routingMetadataOf(obs: RoutingObservation): SessionDispatchRouting {
	return {
		shadowTier: obs.shadowTier,
		floorApplied: obs.floorApplied,
		gatesPassed: obs.currentOutcome.gatesPassed,
		repairs: obs.currentOutcome.repairs,
		escalations: obs.currentOutcome.escalations,
		workType: obs.profile.workType,
		domains: [...obs.profile.domains],
	};
}

function mapObservationToDispatch(
	obs: RoutingObservation,
	inferredKey: string | null,
): SessionDispatchView {
	const model = obs.currentModelId ?? obs.currentModel;
	const status: SessionDispatchStatus = obs.currentOutcome.gatesPassed
		? "completed"
		: obs.currentOutcome.terminal === "stop"
			? "stopped"
			: "failed";
	return {
		id: `routing:${obs.runId}:${obs.profile.taskId}`,
		origin: "routing-observation",
		runId: obs.runId,
		stage: obs.profile.stage,
		subagent: obs.profile.workType,
		model,
		tier: obs.currentTier,
		key: inferredKey,
		host: null,
		sessionId: null,
		status,
		startedAt: obs.context.usage.startedAt ?? obs.recordedAt,
		endedAt: obs.context.usage.endedAt ?? obs.recordedAt,
		wallTimeMs: obs.context.usage.wallTimeMs ?? null,
		usage: normalizeSessionUsage(obs.context.usage),
		taskId: obs.profile.taskId,
		note: null,
		routing: routingMetadataOf(obs),
	};
}

function parseReviewLensDispatches(
	repoRoot: string,
	runId: string,
	mr: string,
	key: string,
): SessionDispatchView[] {
	const mrDir = join(repoRoot, ".review", `mr-${mr}`);
	const heads = listDirs(mrDir);
	const out: SessionDispatchView[] = [];
	for (const head of heads) {
		const headDir = join(mrDir, head);
		const maxPath = join(headDir, "max.md");
		const lensModels: Array<{ lens: string; model: string }> = [];
		if (existsSync(maxPath)) {
			try {
				const text = readFileSync(maxPath, "utf8");
				const lines = text.split(/\r?\n/);
				let inLensModels = false;
				for (const line of lines) {
					if (/^###\s+Lens models\s*$/i.test(line.trim())) {
						inLensModels = true;
						continue;
					}
					if (inLensModels && /^#{1,3}\s+/.test(line.trim())) {
						inLensModels = false;
						continue;
					}
					if (!inLensModels) continue;
					const match = line.match(/^-\s+([^:]+):\s*(.+)$/);
					if (!match?.[1] || !match[2]) continue;
					const lens = match[1].trim();
					const model = sanitizeAttributionModel(match[2].trim());
					if (lens && model) {
						lensModels.push({ lens, model });
					}
				}
			} catch {
				// Ignore unreadable max.md here; review-artifact extraction is best-effort.
			}
		}
		if (lensModels.length === 0) {
			const coveragePath = join(headDir, "lens-coverage.json");
			if (existsSync(coveragePath)) {
				try {
					const parsed = JSON.parse(readFileSync(coveragePath, "utf8")) as {
						lenses?: unknown;
					};
					if (Array.isArray(parsed.lenses)) {
						for (const item of parsed.lenses) {
							if (typeof item === "string" && item.trim() !== "") {
								lensModels.push({ lens: item.trim(), model: "unknown" });
							} else if (
								item &&
								typeof item === "object" &&
								"name" in item &&
								typeof (item as { name?: unknown }).name === "string"
							) {
								const rawModel =
									"model" in item &&
									typeof (item as { model?: unknown }).model === "string"
										? sanitizeAttributionModel(
												(item as { model: string }).model,
											)
										: undefined;
								lensModels.push({
									lens: (item as { name: string }).name.trim(),
									model: rawModel ?? "unknown",
								});
							}
						}
					}
				} catch {
					// Ignore malformed lens-coverage.json.
				}
			}
		}
		for (const { lens, model } of lensModels) {
			out.push({
				id: `review:mr-${mr}:${head.slice(0, 12)}:${lens}`,
				origin: "review-artifact",
				runId,
				stage: "review",
				subagent: "review-lens",
				model,
				tier: null,
				key,
				host: null,
				sessionId: null,
				status: "completed",
				startedAt: null,
				endedAt: null,
				wallTimeMs: null,
				usage: null,
				taskId: null,
				note: `${lens} (!${mr} @ ${head.slice(0, 8)})`,
			});
		}
	}
	return out;
}

function loadWorkers(
	stateRoot: string,
	runId: string,
	now: Date,
	idleLimitMinutes: number,
	warnings: string[],
): SessionWorkerView[] {
	const workersDir = join(stateRoot, "workers", runId);
	const dispatchPath = join(workersDir, "dispatch.json");
	if (!existsSync(dispatchPath)) return [];
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(dispatchPath, "utf8"));
	} catch (error) {
		warnings.push(
			`could not read worker dispatch for ${runId}: ${error instanceof Error ? error.message : String(error)}`,
		);
		return [];
	}
	const parsed = WorkerDispatch.safeParse(raw);
	if (!parsed.success) {
		warnings.push(`invalid worker dispatch for ${runId}`);
		return [];
	}
	const liveByKey = new Map<string, WorkerWatchEntry>();
	try {
		const watched = watchWorkers({
			workersDir,
			dispatch: parsed.data,
			now,
			idleLimitMinutes,
		});
		for (const entry of watched.workers) {
			liveByKey.set(entry.key, entry);
		}
	} catch (error) {
		warnings.push(
			`could not watch workers for ${runId}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	return parsed.data.workers.map((worker): SessionWorkerView => {
		const watched = liveByKey.get(worker.key);
		if (watched) {
			return {
				key: worker.key,
				state: watched.state,
				status: watched.status ?? null,
				dispatchedAt: worker.dispatchedAt,
				finishedAt: worker.finishedAt ?? null,
				lastActivity: watched.lastActivity,
				idleMinutes: watched.idleMinutes,
				journal: watched.journal,
			};
		}
		const journalPath = join(workersDir, `${worker.key}.md`);
		const hasJournal = existsSync(journalPath);
		const status = hasJournal
			? journalStatus(readFileSync(journalPath, "utf8"), worker.key)
			: null;
		return {
			key: worker.key,
			state: "finished",
			status,
			dispatchedAt: worker.dispatchedAt,
			finishedAt: worker.finishedAt ?? null,
			lastActivity: worker.finishedAt ?? null,
			idleMinutes: null,
			journal: hasJournal,
		};
	});
}

function summarizeByStage(
	dispatches: readonly SessionDispatchView[],
	skipped: readonly SkippedSubagentView[],
): StageSessionSummary[] {
	const stageSet = new Set<SdlcStage>();
	for (const d of dispatches) stageSet.add(d.stage);
	for (const s of skipped) stageSet.add(s.stage);
	const orderedStages = SDLC_STAGES.filter((stage) => stageSet.has(stage));
	return orderedStages.map((stage) => {
		const mine = dispatches.filter((d) => d.stage === stage);
		const mySkips = skipped.filter((s) => s.stage === stage);
		const modelCounts = new Map<
			string,
			{ count: number; tier: ModelTier | null }
		>();
		const subagentCounts = new Map<string, number>();
		for (const item of mine) {
			const prev = modelCounts.get(item.model);
			modelCounts.set(item.model, {
				count: (prev?.count ?? 0) + 1,
				tier: prev?.tier ?? item.tier,
			});
			subagentCounts.set(
				item.subagent,
				(subagentCounts.get(item.subagent) ?? 0) + 1,
			);
		}
		const cost = sumCost(mine);
		return {
			stage,
			spawned: mine.length,
			running: mine.filter((d) => d.status === "running").length,
			completed: mine.filter((d) => d.status === "completed").length,
			failed: mine.filter((d) => d.status === "failed").length,
			stopped: mine.filter((d) => d.status === "stopped").length,
			skipped: mySkips.length,
			models: [...modelCounts.entries()]
				.map(([model, info]) => ({
					model,
					count: info.count,
					tier: info.tier,
				}))
				.sort((a, b) => b.count - a.count || a.model.localeCompare(b.model)),
			subagents: [...subagentCounts.entries()]
				.map(([subagent, count]) => ({ subagent, count }))
				.sort(
					(a, b) => b.count - a.count || a.subagent.localeCompare(b.subagent),
				),
			tokens: sumTokens(mine),
			chars: sumChars(mine),
			costUsd: cost.costUsd,
			costMeasuredCount: cost.measuredCount,
			wallTimeMs: sumWallTime(mine),
		};
	});
}

function summarizeByModel(
	dispatches: readonly SessionDispatchView[],
): ModelSessionSummary[] {
	const groups = new Map<string, SessionDispatchView[]>();
	for (const d of dispatches) {
		const list = groups.get(d.model) ?? [];
		list.push(d);
		groups.set(d.model, list);
	}
	return [...groups.entries()]
		.map(([model, items]) => {
			const tiers = [
				...new Set(
					items
						.map((item) => item.tier)
						.filter((tier): tier is ModelTier => tier !== null),
				),
			];
			const stages = SDLC_STAGES.filter((stage) =>
				items.some((item) => item.stage === stage),
			);
			const cost = sumCost(items);
			return {
				model,
				tiers,
				stages,
				spawned: items.length,
				tokens: sumTokens(items),
				chars: sumChars(items),
				costUsd: cost.costUsd,
				costMeasuredCount: cost.measuredCount,
				wallTimeMs: sumWallTime(items),
			};
		})
		.sort((a, b) => b.spawned - a.spawned || a.model.localeCompare(b.model));
}

function summarizeBySubagent(
	dispatches: readonly SessionDispatchView[],
): SubagentSessionSummary[] {
	const groups = new Map<string, SessionDispatchView[]>();
	for (const d of dispatches) {
		const list = groups.get(d.subagent) ?? [];
		list.push(d);
		groups.set(d.subagent, list);
	}
	return [...groups.entries()]
		.map(([subagent, items]) => {
			const stages = SDLC_STAGES.filter((stage) =>
				items.some((item) => item.stage === stage),
			);
			const models = [...new Set(items.map((item) => item.model))].sort();
			const cost = sumCost(items);
			return {
				subagent,
				stages,
				models,
				spawned: items.length,
				tokens: sumTokens(items),
				costUsd: cost.costUsd,
				wallTimeMs: sumWallTime(items),
			};
		})
		.sort(
			(a, b) => b.spawned - a.spawned || a.subagent.localeCompare(b.subagent),
		);
}

function computeTotals(
	dispatches: readonly SessionDispatchView[],
	skipped: readonly SkippedSubagentView[],
): RunSessionReport["totals"] {
	const cost = sumCost(dispatches);
	return {
		spawned: dispatches.length,
		running: dispatches.filter((d) => d.status === "running").length,
		completed: dispatches.filter((d) => d.status === "completed").length,
		failed: dispatches.filter((d) => d.status === "failed").length,
		stopped: dispatches.filter((d) => d.status === "stopped").length,
		skipped: skipped.length,
		tokens: sumTokens(dispatches),
		chars: sumChars(dispatches),
		costUsd: cost.costUsd,
		costMeasuredCount: cost.measuredCount,
		wallTimeMs: sumWallTime(dispatches),
	};
}

function runIdFromRoutingDir(name: string): boolean {
	return name !== "corpus" && SAFE_PATH_SEGMENT.test(name);
}

export async function inspectSessions(options: {
	repoRoot: string;
	target?: string;
	stage?: SdlcStage;
	includeAll?: boolean;
	env?: Record<string, string | undefined>;
	now?: Date;
}): Promise<SessionsReport> {
	const env = options.env ?? process.env;
	const repoRoot = resolve(options.repoRoot);
	const stateRoot = resolveStateRoot(env, repoRoot);
	const runsDir = join(stateRoot, "runs");
	const workersRoot = join(stateRoot, "workers");
	const routingRoot = join(repoRoot, ".delivery", "routing");
	const now = options.now ?? new Date();
	const idleLimitMinutes = (() => {
		try {
			return loadConfig(env).workerIdleMinutes;
		} catch {
			return 20;
		}
	})();
	const warnings: string[] = [];

	const discoveredRunIds = new Set<string>();
	const ledgerFiles = new Map<string, string>();
	if (existsSync(runsDir)) {
		for (const entry of readdirSync(runsDir).sort()) {
			const full = join(runsDir, entry);
			let stat: ReturnType<typeof statSync>;
			try {
				stat = statSync(full);
			} catch {
				continue;
			}
			if (stat.isFile()) {
				if (entry.endsWith(".md") && !entry.endsWith("-postmortem.md")) {
					const runId = basename(entry, ".md");
					if (SAFE_PATH_SEGMENT.test(runId)) {
						discoveredRunIds.add(runId);
						ledgerFiles.set(runId, full);
					}
				} else if (entry.endsWith(".spend.json")) {
					const runId = entry.slice(0, -".spend.json".length);
					if (SAFE_PATH_SEGMENT.test(runId)) {
						discoveredRunIds.add(runId);
					}
				}
			} else if (stat.isDirectory()) {
				if (
					SAFE_PATH_SEGMENT.test(entry) &&
					existsSync(join(full, "sessions"))
				) {
					discoveredRunIds.add(entry);
				}
			}
		}
	}
	for (const workerRunId of listDirs(workersRoot)) {
		if (SAFE_PATH_SEGMENT.test(workerRunId)) {
			discoveredRunIds.add(workerRunId);
		}
	}

	const allRoutingDirs = new Set(
		listDirs(routingRoot).filter(runIdFromRoutingDir),
	);
	const claimedRoutingDirs = new Set<string>();

	const routingCache = new Map<
		string,
		{ observations: RoutingObservation[]; skips: SkippedDispatch[] }
	>();
	async function readRoutingDir(dirName: string) {
		const cached = routingCache.get(dirName);
		if (cached) return cached;
		let observations: RoutingObservation[] = [];
		let skips: SkippedDispatch[] = [];
		try {
			observations = await loadRunObservations(routingRoot, dirName);
		} catch (error) {
			warnings.push(
				`could not read routing observations for ${dirName}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		try {
			skips = await loadRunSkips(routingRoot, dirName);
		} catch (error) {
			warnings.push(
				`could not read skipped dispatches for ${dirName}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		const value = { observations, skips };
		routingCache.set(dirName, value);
		return value;
	}

	async function buildRunReport(
		runId: string,
		isStandaloneRouting: boolean,
	): Promise<RunSessionReport | null> {
		const ledgerPath = ledgerFiles.get(runId);
		let parsedLedger: ReturnType<typeof parseLedger> | null = null;
		if (ledgerPath) {
			try {
				parsedLedger = parseLedger(readFileSync(ledgerPath, "utf8"));
			} catch (error) {
				warnings.push(
					`could not read ledger for ${runId}: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}

		const { records: directRecords, warnings: sessionWarnings } =
			isStandaloneRouting
				? { records: [], warnings: [] }
				: await loadRunSessionDispatches(stateRoot, runId);
		warnings.push(...sessionWarnings);

		const workers = isStandaloneRouting
			? []
			: loadWorkers(stateRoot, runId, now, idleLimitMinutes, warnings);

		let spendSummary: RunSpendSummary | null = null;
		if (!isStandaloneRouting) {
			try {
				const spendRecord = await readSpend(stateRoot, runId);
				if (spendRecord) {
					spendSummary = {
						spent: spendRecord.spent,
						ceiling: spendRecord.approvedCeiling,
						unit: spendRecord.unit,
						source: spendRecord.source,
						dispatchesByTier: {
							standard: spendRecord.dispatchesByTier.standard ?? 0,
							frontier: spendRecord.dispatchesByTier.frontier ?? 0,
							lens: spendRecord.dispatchesByTier.lens ?? 0,
						},
						unmeasuredDispatches: spendUnmeasuredDispatches(spendRecord),
						entryCount: spendRecord.entries.length,
					};
				}
			} catch (error) {
				warnings.push(
					`could not read spend record for ${runId}: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}

		const routingCandidates = new Map<string, string | null>();
		if (allRoutingDirs.has(runId)) {
			routingCandidates.set(
				runId,
				WORK_ITEM_KEY_PATTERN.test(runId) ? runId : null,
			);
		}
		for (const id of parsedLedger?.ids ?? []) {
			if (allRoutingDirs.has(id)) {
				routingCandidates.set(id, WORK_ITEM_KEY_PATTERN.test(id) ? id : null);
			}
		}
		for (const keyRow of parsedLedger?.keys ?? []) {
			if (allRoutingDirs.has(keyRow.key)) {
				routingCandidates.set(keyRow.key, keyRow.key);
			}
			const change = changeFor(repoRoot, keyRow.key);
			if (change && allRoutingDirs.has(change)) {
				routingCandidates.set(change, keyRow.key);
			}
			if (keyRow.mr) {
				for (const mrRun of [`review-mr-${keyRow.mr}`, `mr-${keyRow.mr}`]) {
					if (allRoutingDirs.has(mrRun)) {
						routingCandidates.set(mrRun, keyRow.key);
					}
				}
			}
		}
		for (const dirName of routingCandidates.keys()) {
			claimedRoutingDirs.add(dirName);
		}

		const dispatches: SessionDispatchView[] = directRecords.map((rec) => ({
			id: rec.id,
			origin: "session-log",
			runId: rec.runId,
			stage: rec.stage,
			subagent: rec.subagent,
			model: rec.model,
			tier: rec.tier ?? null,
			key: rec.key ?? null,
			host: rec.host ?? null,
			sessionId: rec.sessionId ?? null,
			status: rec.status,
			startedAt: rec.startedAt,
			endedAt: rec.endedAt ?? null,
			wallTimeMs: rec.wallTimeMs ?? rec.usage?.wallTimeMs ?? null,
			usage: rec.usage ?? null,
			taskId: rec.taskId ?? null,
			note: rec.note ?? null,
		}));

		const byTaskId = new Map<string, SessionDispatchView>();
		for (const item of dispatches) {
			if (item.taskId) byTaskId.set(item.taskId, item);
		}

		const skipped: SkippedSubagentView[] = [];
		const seenSkips = new Set<string>();
		for (const [dirName, inferredKey] of routingCandidates.entries()) {
			const { observations, skips } = await readRoutingDir(dirName);
			for (const obs of observations) {
				const existing = byTaskId.get(obs.profile.taskId);
				if (existing) {
					if (!hasTokens(existing.usage) && hasTokens(obs.context.usage)) {
						existing.usage = normalizeSessionUsage(obs.context.usage);
					}
					if (
						existing.wallTimeMs === null &&
						obs.context.usage.wallTimeMs !== undefined
					) {
						existing.wallTimeMs = obs.context.usage.wallTimeMs;
					}
					if (existing.tier === null) {
						existing.tier = obs.currentTier;
					}
					if (!existing.routing) {
						existing.routing = routingMetadataOf(obs);
					}
					continue;
				}
				dispatches.push(mapObservationToDispatch(obs, inferredKey));
			}
			for (const skip of skips) {
				const skipKey = `${skip.runId}:${skip.skipId}`;
				if (seenSkips.has(skipKey)) continue;
				seenSkips.add(skipKey);
				skipped.push({
					skipId: skip.skipId,
					runId: skip.runId,
					stage: SKIPPED_WORKER_STAGE[skip.worker],
					worker: skip.worker,
					reason: skip.reason,
					recordedAt: skip.recordedAt,
				});
			}
		}

		const hasLoggedReviewLens = new Set<string>();
		for (const item of dispatches) {
			if (item.stage === "review" && item.subagent === "review-lens") {
				hasLoggedReviewLens.add(item.key ?? "*");
			}
		}
		for (const keyRow of parsedLedger?.keys ?? []) {
			if (!keyRow.mr) continue;
			if (hasLoggedReviewLens.has(keyRow.key) || hasLoggedReviewLens.has("*")) {
				continue;
			}
			dispatches.push(
				...parseReviewLensDispatches(repoRoot, runId, keyRow.mr, keyRow.key),
			);
		}

		const hasAnyData =
			parsedLedger !== null ||
			dispatches.length > 0 ||
			skipped.length > 0 ||
			workers.length > 0 ||
			spendSummary !== null;
		if (!hasAnyData) return null;

		const ids = parsedLedger?.ids.length ? parsedLedger.ids : [runId];
		const keys = parsedLedger?.keys ?? [];
		const hasOpenKey = keys.some((row) => !DONE_KEY_STATUS.test(row.status));
		const hasRunningDispatch = dispatches.some((d) => d.status === "running");
		const hasActiveWorker = workers.some(
			(w) => w.state === "active" || w.state === "idle",
		);
		const active =
			hasRunningDispatch ||
			hasActiveWorker ||
			hasOpenKey ||
			(parsedLedger === null &&
				(dispatches.length > 0 || spendSummary !== null));

		const level =
			readContractLevel(stateRoot, runId) ??
			parsedLedger?.levelFromDecisions ??
			null;

		return {
			runId,
			title: parsedLedger?.title ?? null,
			ids,
			created: parsedLedger?.created ?? null,
			level,
			active,
			filterKey: null,
			keys,
			workers,
			dispatches,
			skipped,
			verdicts: parsedLedger?.verdicts ?? [],
			spend: spendSummary,
			byStage: [],
			byModel: [],
			bySubagent: [],
			totals: computeTotals(dispatches, skipped),
		};
	}

	const allRuns: RunSessionReport[] = [];
	for (const runId of [...discoveredRunIds].sort()) {
		const built = await buildRunReport(runId, false);
		if (built) allRuns.push(built);
	}
	for (const dirName of [...allRoutingDirs].sort()) {
		if (claimedRoutingDirs.has(dirName)) continue;
		const built = await buildRunReport(dirName, true);
		if (built) allRuns.push(built);
	}

	let selectedRuns = allRuns;
	let scope: SessionsReport["scope"] = options.includeAll ? "all" : "active";
	let hiddenCompletedRuns = 0;

	if (options.target) {
		scope = "target";
		const target = options.target.trim();
		selectedRuns = allRuns
			.filter((run) => {
				if (run.runId === target) return true;
				if (run.ids.includes(target)) return true;
				if (run.keys.some((k) => k.key === target)) return true;
				if (run.workers.some((w) => w.key === target)) return true;
				if (run.dispatches.some((d) => d.key === target || d.runId === target))
					return true;
				if (run.skipped.some((s) => s.runId === target)) return true;
				return false;
			})
			.map((run) => {
				const narrowToKey =
					target !== run.runId &&
					WORK_ITEM_KEY_PATTERN.test(target) &&
					run.keys.length > 1;
				if (!narrowToKey) return run;
				const keyRow = run.keys.find((k) => k.key === target);
				const change = changeFor(repoRoot, target);
				const matchingRunIds = new Set<string>([
					target,
					...(change ? [change] : []),
					...(keyRow?.mr ? [`review-mr-${keyRow.mr}`, `mr-${keyRow.mr}`] : []),
				]);
				const dispatches = run.dispatches.filter(
					(d) => d.key === target || matchingRunIds.has(d.runId),
				);
				const skipped = run.skipped.filter((s) => matchingRunIds.has(s.runId));
				const workers = run.workers.filter((w) => w.key === target);
				const keys = run.keys.filter((k) => k.key === target);
				return {
					...run,
					filterKey: target,
					keys,
					workers,
					dispatches,
					skipped,
				};
			});
	} else if (!options.includeAll) {
		const activeRuns = allRuns.filter((run) => run.active);
		if (activeRuns.length > 0) {
			hiddenCompletedRuns = allRuns.length - activeRuns.length;
			selectedRuns = activeRuns;
		} else {
			selectedRuns = allRuns;
		}
	}

	const stageFilter = options.stage ?? null;
	const finalizedRuns = selectedRuns.map((run) => {
		const dispatches = stageFilter
			? run.dispatches.filter((d) => d.stage === stageFilter)
			: run.dispatches;
		const skipped = stageFilter
			? run.skipped.filter((s) => s.stage === stageFilter)
			: run.skipped;
		return {
			...run,
			dispatches,
			skipped,
			byStage: summarizeByStage(dispatches, skipped),
			byModel: summarizeByModel(dispatches),
			bySubagent: summarizeBySubagent(dispatches),
			totals: computeTotals(dispatches, skipped),
		};
	});

	finalizedRuns.sort((a, b) => {
		if (a.active !== b.active) return a.active ? -1 : 1;
		return a.runId.localeCompare(b.runId);
	});

	const allDispatches = finalizedRuns.flatMap((r) => r.dispatches);
	const allSkipped = finalizedRuns.flatMap((r) => r.skipped);
	const allWorkers = finalizedRuns.flatMap((r) => r.workers);
	const grandTotals = computeTotals(allDispatches, allSkipped);

	return {
		repoRoot,
		stateRoot,
		scope,
		target: options.target?.trim() ?? null,
		stageFilter,
		hiddenCompletedRuns,
		runs: finalizedRuns,
		totals: {
			runs: finalizedRuns.length,
			activeRuns: finalizedRuns.filter((r) => r.active).length,
			workersActive: allWorkers.filter((w) => w.state === "active").length,
			workersIdle: allWorkers.filter((w) => w.state === "idle").length,
			workersFinished: allWorkers.filter((w) => w.state === "finished").length,
			...grandTotals,
		},
		warnings,
	};
}

function fmtInt(value: number): string {
	return value.toLocaleString("en-GB");
}

function fmtDuration(ms: number | null): string | null {
	if (ms === null) return null;
	if (ms < 1000) return `${ms}ms`;
	const totalSeconds = ms / 1000;
	if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = Math.round(totalSeconds % 60);
	return `${minutes}m ${seconds}s`;
}

function fmtCost(costUsd: number | null): string | null {
	if (costUsd === null) return null;
	return `$${costUsd.toFixed(costUsd < 0.01 && costUsd > 0 ? 4 : 2)}`;
}

function fmtTokens(tokens: TokenTotals, totalCount: number): string {
	if (tokens.measuredCount === 0) {
		return totalCount === 0
			? "none"
			: `not measured (0/${totalCount} measured)`;
	}
	const parts: string[] = [];
	if (tokens.input !== null) parts.push(`${fmtInt(tokens.input)} in`);
	if (tokens.output !== null) parts.push(`${fmtInt(tokens.output)} out`);
	const extras: string[] = [];
	if (tokens.cachedInput !== null && tokens.cachedInput > 0) {
		extras.push(`${fmtInt(tokens.cachedInput)} cached`);
	}
	if (tokens.reasoning !== null && tokens.reasoning > 0) {
		extras.push(`${fmtInt(tokens.reasoning)} reasoning`);
	}
	const detail =
		tokens.total !== null ? `${fmtInt(tokens.total)} total` : "partial";
	const ratio = `${tokens.measuredCount}/${totalCount} measured`;
	const extraText = extras.length > 0 ? `, ${extras.join(", ")}` : "";
	return `${parts.join(" / ")} (${detail}${extraText}; ${ratio})`;
}

function fmtSingleDispatchTokens(dispatch: SessionDispatchView): string {
	const u = dispatch.usage;
	if (!hasTokens(u)) {
		if (
			u &&
			u.source === "characters" &&
			(u.inputChars !== undefined || u.outputChars !== undefined)
		) {
			const cParts: string[] = [];
			if (u.inputChars !== undefined)
				cParts.push(`${fmtInt(u.inputChars)} in chars`);
			if (u.outputChars !== undefined)
				cParts.push(`${fmtInt(u.outputChars)} out chars`);
			return `not measured (${cParts.join(" / ")})`;
		}
		return "not measured";
	}
	const parts: string[] = [];
	if (u?.inputTokens !== undefined) parts.push(`${fmtInt(u.inputTokens)} in`);
	if (u?.outputTokens !== undefined)
		parts.push(`${fmtInt(u.outputTokens)} out`);
	const total =
		u?.totalTokens ?? (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0);
	if (parts.length === 0) return `${fmtInt(total)} total`;
	return `${parts.join(" / ")} (${fmtInt(total)} total)`;
}

function plural(count: number, word: string): string {
	return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function formatSessionsReport(report: SessionsReport): string {
	const lines: string[] = [];
	const scopeLabel =
		report.target !== null
			? `target ${report.target}`
			: report.scope === "all"
				? `${plural(report.runs.length, "run")}`
				: report.totals.activeRuns > 0
					? `${plural(report.totals.activeRuns, "active run")}`
					: `${plural(report.runs.length, "recorded run")}, 0 active`;
	const stageLabel = report.stageFilter ? `, stage: ${report.stageFilter}` : "";
	lines.push(`Delivery sessions (${scopeLabel}${stageLabel})`);

	if (report.runs.length === 0) {
		lines.push("");
		lines.push(
			report.target
				? `No delivery sessions or runs matched '${report.target}'.`
				: "No delivery sessions or runs found under .delivery/.",
		);
		if (report.warnings.length > 0) {
			lines.push("");
			lines.push("Warnings:");
			for (const warning of report.warnings) {
				lines.push(`  - ${warning}`);
			}
		}
		return sanitizeHumanText(lines.join("\n"));
	}

	for (const run of report.runs) {
		lines.push("");
		const meta: string[] = [run.active ? "active" : "completed"];
		if (run.level) meta.push(`level: ${run.level}`);
		if (run.created) meta.push(`created: ${run.created}`);
		if (run.filterKey) meta.push(`filtered to ${run.filterKey}`);
		const title = run.title ? ` - ${run.title}` : "";
		lines.push(`Run: ${run.runId}${title} (${meta.join(", ")})`);

		if (run.keys.length > 0) {
			const keySummary = run.keys
				.map((k) => `${k.key} ${k.status || "[unknown]"}`)
				.join(", ");
			lines.push(`Keys (${run.keys.length}): ${keySummary}`);
		}

		if (run.workers.length > 0) {
			const workerSummary = run.workers
				.map((w) => {
					const status = w.status ? ` ${w.status}` : "";
					const idle =
						w.state !== "finished" && w.idleMinutes !== null
							? `, idle ${w.idleMinutes}m`
							: "";
					return `${w.key} (${w.state}${status}${idle})`;
				})
				.join(", ");
			lines.push(`Workers (${run.workers.length}): ${workerSummary}`);
		}

		if (run.spend) {
			const tiers = Object.entries(run.spend.dispatchesByTier)
				.filter(([, count]) => count > 0)
				.map(([tier, count]) => `${tier}: ${count}`)
				.join(", ");
			const tierText = tiers ? `; ${tiers}` : "";
			const unmeasuredText =
				run.spend.unmeasuredDispatches > 0
					? `; ${run.spend.unmeasuredDispatches} unmeasured`
					: "";
			lines.push(
				`Spend: ${run.spend.spent} of ${run.spend.ceiling} ${run.spend.unit} (${run.spend.source}${tierText}${unmeasuredText})`,
			);
		}

		if (run.byStage.length > 0) {
			lines.push("By SDLC stage:");
			for (const stage of run.byStage) {
				const statusParts: string[] = [];
				if (stage.running > 0) statusParts.push(`${stage.running} running`);
				if (stage.completed > 0)
					statusParts.push(`${stage.completed} completed`);
				if (stage.failed > 0) statusParts.push(`${stage.failed} failed`);
				if (stage.stopped > 0) statusParts.push(`${stage.stopped} stopped`);
				const statusText =
					statusParts.length > 0 ? ` (${statusParts.join(", ")})` : "";
				const skipText = stage.skipped > 0 ? `, ${stage.skipped} avoided` : "";
				const modelsText =
					stage.models.length > 0
						? ` | models: ${stage.models.map((m) => `${m.model} (${m.count})`).join(", ")}`
						: "";
				const tokensText =
					stage.spawned > 0
						? ` | tokens: ${fmtTokens(stage.tokens, stage.spawned)}`
						: "";
				const costText = fmtCost(stage.costUsd);
				const timeText = fmtDuration(stage.wallTimeMs);
				const tail = [
					costText ? `cost: ${costText}` : null,
					timeText ? `time: ${timeText}` : null,
				]
					.filter((item): item is string => item !== null)
					.join(" | ");
				lines.push(
					`  ${stage.stage.padEnd(10)} ${stage.spawned} spawned${statusText}${skipText}${modelsText}${tokensText}${tail ? ` | ${tail}` : ""}`,
				);
			}
		} else {
			lines.push("By SDLC stage: no subagent dispatches recorded yet.");
		}

		if (run.byModel.length > 0) {
			lines.push("By model:");
			for (const item of run.byModel) {
				const costText = fmtCost(item.costUsd);
				const timeText = fmtDuration(item.wallTimeMs);
				const tail = [
					costText ? `cost: ${costText}` : null,
					timeText ? `time: ${timeText}` : null,
				]
					.filter((part): part is string => part !== null)
					.join(" | ");
				lines.push(
					`  ${item.model}: ${plural(item.spawned, "dispatch")} (${item.stages.join(", ")}) | tokens: ${fmtTokens(item.tokens, item.spawned)}${tail ? ` | ${tail}` : ""}`,
				);
			}
		}

		if (run.dispatches.length > 0) {
			lines.push(`Subagents spawned (${run.dispatches.length}):`);
			for (const d of run.dispatches) {
				const keyLabel = d.key ? ` (${d.key})` : "";
				const tierLabel = d.tier ? ` (${d.tier})` : "";
				const noteLabel = d.note ? ` [${d.note}]` : "";
				const costText = fmtCost(d.usage?.costUsd ?? null);
				const timeText = fmtDuration(d.wallTimeMs);
				const tail = [
					`tokens: ${fmtSingleDispatchTokens(d)}`,
					costText ? `cost: ${costText}` : null,
					timeText ? `time: ${timeText}` : null,
				]
					.filter((part): part is string => part !== null)
					.join(" | ");
				lines.push(
					`  [${d.status}] ${d.stage} / ${d.subagent}${keyLabel}${noteLabel} | model: ${d.model}${tierLabel} | ${tail}`,
				);
			}
		}

		if (run.skipped.length > 0) {
			lines.push(`Workers avoided (${run.skipped.length}):`);
			for (const s of run.skipped) {
				lines.push(`  ${s.stage} / ${s.worker}: ${s.reason}`);
			}
		}
	}

	lines.push("");
	const totalStatusParts: string[] = [];
	if (report.totals.running > 0)
		totalStatusParts.push(`${report.totals.running} running`);
	if (report.totals.completed > 0)
		totalStatusParts.push(`${report.totals.completed} completed`);
	if (report.totals.failed > 0)
		totalStatusParts.push(`${report.totals.failed} failed`);
	if (report.totals.stopped > 0)
		totalStatusParts.push(`${report.totals.stopped} stopped`);
	const totalStatus =
		totalStatusParts.length > 0 ? ` (${totalStatusParts.join(", ")})` : "";
	const totalCost = fmtCost(report.totals.costUsd);
	const totalTime = fmtDuration(report.totals.wallTimeMs);
	const totalTail = [
		totalCost ? `cost: ${totalCost}` : null,
		totalTime ? `time: ${totalTime}` : null,
	]
		.filter((part): part is string => part !== null)
		.join(" | ");
	lines.push(
		`Totals: ${report.totals.spawned} spawned${totalStatus}, ${report.totals.skipped} avoided | tokens: ${fmtTokens(report.totals.tokens, report.totals.spawned)}${totalTail ? ` | ${totalTail}` : ""}`,
	);
	if (report.totals.tokens.unmeasuredCount > 0) {
		lines.push(
			`Note: ${plural(report.totals.tokens.unmeasuredCount, "dispatch")} have no host token counts. Unmeasured dispatches are never estimated.`,
		);
	}
	if (report.hiddenCompletedRuns > 0) {
		lines.push(
			`Note: ${plural(report.hiddenCompletedRuns, "completed run")} hidden. Pass --all (or /delivery sessions all) to include them.`,
		);
	}
	if (report.warnings.length > 0) {
		lines.push("");
		lines.push("Warnings:");
		for (const warning of report.warnings) {
			lines.push(`  - ${warning}`);
		}
	}
	return sanitizeHumanText(lines.join("\n"));
}

export interface ExpectedSubagentTier {
	tier: ModelTier;
	isFloor: boolean;
	basis: string;
}

export const EXPECTED_SUBAGENT_TIERS: Readonly<
	Record<string, ExpectedSubagentTier>
> = {
	"holdout-reviewer": {
		tier: "frontier",
		isFloor: true,
		basis: "independent holdout gate requires a frontier model",
	},
	"approach-challenger": {
		tier: "frontier",
		isFloor: true,
		basis: "pre-spec approach challenge requires a frontier model",
	},
	"first-pass-reviewer": {
		tier: "frontier",
		isFloor: true,
		basis: "first-pass reviewer requires a frontier model",
	},
	"task-profile-controller": {
		tier: "frontier",
		isFloor: true,
		basis: "stage boundary routing controller requires a frontier model",
	},
	"review-lens": {
		tier: "standard",
		isFloor: true,
		basis:
			"parallel review lenses default to standard (with a second family when available)",
	},
	"groom-explorer": {
		tier: "standard",
		isFloor: false,
		basis: "grooming exploration defaults to standard",
	},
	"groom-writer": {
		tier: "standard",
		isFloor: false,
		basis: "grooming draft writing defaults to standard",
	},
	"ticket-assessor": {
		tier: "standard",
		isFloor: false,
		basis: "ticket assessment defaults to standard",
	},
	"feasibility-analyst": {
		tier: "standard",
		isFloor: false,
		basis: "feasibility analysis defaults to standard",
	},
	"explain-back-reader": {
		tier: "standard",
		isFloor: false,
		basis: "explain-back reading defaults to standard",
	},
	"test-writer": {
		tier: "standard",
		isFloor: false,
		basis: "test authoring defaults to standard",
	},
	implementer: {
		tier: "standard",
		isFloor: false,
		basis:
			"implementation defaults to standard unless complexity or repair escalates it",
	},
	"implementer-opus": {
		tier: "frontier",
		isFloor: false,
		basis: "explicitly escalated frontier implementer",
	},
	"comment-assessor": {
		tier: "standard",
		isFloor: false,
		basis: "review comment assessment defaults to standard",
	},
	"conflict-resolver": {
		tier: "standard",
		isFloor: false,
		basis: "merge conflict resolution defaults to standard",
	},
};

const TIER_RANK: Record<ModelTier, number> = {
	fast: 0,
	standard: 1,
	frontier: 2,
};

const EVAL_REWORK_ROUNDS_FLAG = 3;
const EVAL_GREEN_ATTEMPTS_FLAG = 3;
const EVAL_SHARE_FLAG = 0.5;

export function expectedTierFor(
	_stage: SdlcStage,
	subagent: string,
): ExpectedSubagentTier | null {
	const key = subagent.trim().toLowerCase();
	if (key in EXPECTED_SUBAGENT_TIERS) {
		return EXPECTED_SUBAGENT_TIERS[key] ?? null;
	}
	if (key.startsWith("review-lens")) {
		return EXPECTED_SUBAGENT_TIERS["review-lens"] ?? null;
	}
	return null;
}

function inferModelTierAndFamily(
	model: string,
	recordedTier: ModelTier | null,
	catalogue: ModelCatalogue | null,
): {
	tier: ModelTier | null;
	tierSource: "recorded" | "catalogue" | "unknown";
	family: string | null;
} {
	const trimmed = model.trim();
	if (!trimmed || trimmed === "unknown") {
		return {
			tier: recordedTier,
			tierSource: recordedTier ? "recorded" : "unknown",
			family: null,
		};
	}

	let catalogueTier: ModelTier | null = null;
	let family: string | null = null;

	if (catalogue) {
		const norm = normalizeModelSlug(trimmed);
		for (const tier of ["fast", "frontier", "standard"] as const) {
			const match = catalogueModels(catalogue, tier).find(
				(candidate) =>
					candidate.id === trimmed ||
					candidate.aliases.includes(trimmed) ||
					normalizeModelSlug(candidate.id) === norm ||
					candidate.aliases.some((alias) => normalizeModelSlug(alias) === norm),
			);
			if (match) {
				catalogueTier = tier;
				family = match.family ?? null;
				break;
			}
		}
		if (!family && recordedTier) {
			family = familyOf(catalogue, recordedTier, trimmed) ?? null;
		}
	}

	if (!catalogueTier || !family) {
		const classified = classifyAdvertisedModel(trimmed, catalogue ?? undefined);
		if (classified) {
			if (!family) family = classified.family;
			if (!catalogueTier) {
				catalogueTier = classified.frontier
					? "frontier"
					: classified.standard
						? "standard"
						: null;
			}
		}
	}

	if (recordedTier !== null) {
		return { tier: recordedTier, tierSource: "recorded", family };
	}
	if (catalogueTier !== null) {
		return { tier: catalogueTier, tierSource: "catalogue", family };
	}
	return { tier: null, tierSource: "unknown", family };
}

export interface StageModelRoutingOutcomes {
	tasks: number;
	gatesPassed: number;
	gatesFailed: number;
	repairs: number;
	escalations: number;
	cheaperShadow: number;
	sameShadow: number;
	strongerShadow: number;
	floorRaised: number;
}

export interface StageModelBreakdown {
	model: string;
	tier: ModelTier | null;
	tierSource: "recorded" | "catalogue" | "unknown";
	family: string | null;
	subagents: string[];
	dispatches: number;
	completed: number;
	failed: number;
	stopped: number;
	running: number;
	tokens: TokenTotals;
	tokenShare: number | null;
	costUsd: number | null;
	wallTimeMs: number | null;
	routing: StageModelRoutingOutcomes | null;
}

export interface StageSubagentEvaluation {
	subagent: string;
	expectedTier: ModelTier | null;
	isFloor: boolean;
	models: string[];
	tiers: ModelTier[];
	dispatches: number;
	failed: number;
	stopped: number;
	tokens: TokenTotals;
	costUsd: number | null;
	wallTimeMs: number | null;
}

export interface StageOutcomeSignals {
	reviewRounds: number;
	focusedPasses: number;
	greenGateAttempts: number;
	voidedVerdicts: number;
}

export interface StageModelEvaluation {
	stage: SdlcStage;
	dispatches: number;
	completed: number;
	failed: number;
	stopped: number;
	running: number;
	skipped: number;
	measurement: "measured" | "partial" | "not-measured";
	tokens: TokenTotals;
	tokenShare: number | null;
	costUsd: number | null;
	wallTimeMs: number | null;
	models: StageModelBreakdown[];
	subagents: StageSubagentEvaluation[];
	outcomes: StageOutcomeSignals;
}

export type SessionModelFindingKind =
	| "floor-breach"
	| "under-provisioned-rework"
	| "frontier-rework"
	| "over-provisioned-candidate"
	| "cost-concentration"
	| "single-family-review"
	| "unmeasured-stage";

export interface SessionModelFinding {
	stage: SdlcStage;
	subagent: string | null;
	model: string | null;
	kind: SessionModelFindingKind;
	severity: "high" | "medium" | "info";
	requiresBenchmark: boolean;
	evidence: string;
	recommendation: string;
}

export interface CrossStageModelSummary {
	model: string;
	tier: ModelTier | null;
	family: string | null;
	stages: SdlcStage[];
	dispatches: number;
	failed: number;
	stopped: number;
	tokens: TokenTotals;
	tokenShare: number | null;
	costUsd: number | null;
	wallTimeMs: number | null;
}

export interface EvaluatedRunRef {
	runId: string;
	title: string | null;
	level: string | null;
	active: boolean;
	keys: string[];
	filterKey: string | null;
}

export interface SessionEvaluationReport {
	repoRoot: string;
	stateRoot: string;
	target: string | null;
	stageFilter: SdlcStage | null;
	runsEvaluated: EvaluatedRunRef[];
	measurement: "measured" | "partial" | "not-measured";
	totals: {
		dispatches: number;
		completed: number;
		failed: number;
		stopped: number;
		running: number;
		skipped: number;
		tokens: TokenTotals;
		costUsd: number | null;
		wallTimeMs: number | null;
		distinctModels: number;
		distinctFamilies: number;
	};
	stages: StageModelEvaluation[];
	models: CrossStageModelSummary[];
	findings: SessionModelFinding[];
	summary: string[];
	warnings: string[];
}

function collectRunStageOutcomes(
	repoRoot: string,
	runs: readonly RunSessionReport[],
): Map<SdlcStage, StageOutcomeSignals> {
	const map = new Map<SdlcStage, StageOutcomeSignals>();
	const ensure = (stage: SdlcStage): StageOutcomeSignals => {
		let entry = map.get(stage);
		if (!entry) {
			entry = {
				reviewRounds: 0,
				focusedPasses: 0,
				greenGateAttempts: 0,
				voidedVerdicts: 0,
			};
			map.set(stage, entry);
		}
		return entry;
	};

	const seenMrs = new Set<string>();
	const seenChanges = new Set<string>();

	for (const run of runs) {
		const scopedKeys = run.filterKey
			? run.keys.filter((k) => k.key === run.filterKey)
			: run.keys;
		for (const keyRow of scopedKeys) {
			if (keyRow.mr && !seenMrs.has(keyRow.mr)) {
				seenMrs.add(keyRow.mr);
				const mrDir = join(repoRoot, ".review", `mr-${keyRow.mr}`);
				const heads = listDirs(mrDir);
				if (heads.length > 0) {
					const rev = ensure("review");
					rev.reviewRounds += heads.length;
					for (const head of heads) {
						const files = listFiles(join(mrDir, head));
						rev.focusedPasses += files.filter((name) =>
							/^focused-pass-\d+\.md$/.test(name),
						).length;
					}
				}
			}
			const change = changeFor(repoRoot, keyRow.key);
			if (change && !seenChanges.has(change)) {
				seenChanges.add(change);
				const execDir = join(repoRoot, ".review", change);
				const attempts = listFiles(execDir).filter((name) =>
					/^green-gate-.*\.json$/.test(name),
				).length;
				if (attempts > 0) {
					ensure("execute").greenGateAttempts += attempts;
				}
			}
		}

		const scopedMrs = new Set(
			scopedKeys.map((k) => k.mr).filter((mr): mr is string => mr !== null),
		);
		for (const verdict of run.verdicts) {
			const normalizedMr = verdict.mr.replace(/^!/, "");
			if (run.filterKey && scopedMrs.size > 0 && !scopedMrs.has(normalizedMr)) {
				continue;
			}
			if (!/\bvoid/i.test(verdict.verdict)) continue;
			const kindName = verdict.kind.toLowerCase();
			if (kindName.includes("review")) ensure("review").voidedVerdicts += 1;
			else if (kindName.includes("ready") || kindName.includes("ship"))
				ensure("ship").voidedVerdicts += 1;
			else if (kindName.includes("execute") || kindName.includes("holdout"))
				ensure("execute").voidedVerdicts += 1;
			else if (kindName.includes("draft")) ensure("draft").voidedVerdicts += 1;
		}
	}

	return map;
}

function summarizeRoutingOutcomes(
	dispatches: readonly SessionDispatchView[],
): StageModelRoutingOutcomes | null {
	const withRouting = dispatches.filter(
		(d): d is SessionDispatchView & { routing: SessionDispatchRouting } =>
			d.routing !== undefined,
	);
	if (withRouting.length === 0) return null;
	const out: StageModelRoutingOutcomes = {
		tasks: withRouting.length,
		gatesPassed: 0,
		gatesFailed: 0,
		repairs: 0,
		escalations: 0,
		cheaperShadow: 0,
		sameShadow: 0,
		strongerShadow: 0,
		floorRaised: 0,
	};
	for (const item of withRouting) {
		if (item.routing.gatesPassed) out.gatesPassed += 1;
		else out.gatesFailed += 1;
		out.repairs += item.routing.repairs;
		out.escalations += item.routing.escalations;
		if (item.routing.floorApplied) out.floorRaised += 1;
		if (item.tier) {
			const rel = tierRelation(item.tier, item.routing.shadowTier);
			if (rel === "cheaper") out.cheaperShadow += 1;
			else if (rel === "stronger") out.strongerShadow += 1;
			else out.sameShadow += 1;
		}
	}
	return out;
}

function measurementLabel(
	tokens: TokenTotals,
	total: number,
): "measured" | "partial" | "not-measured" {
	if (total === 0 || tokens.measuredCount === 0) return "not-measured";
	return tokens.unmeasuredCount === 0 ? "measured" : "partial";
}

function severityRank(severity: SessionModelFinding["severity"]): number {
	return { high: 0, medium: 1, info: 2 }[severity];
}

export interface EvaluateSessionsOptions {
	target?: string;
	stage?: SdlcStage;
	includeAll?: boolean;
	env?: Record<string, string | undefined>;
	now?: () => Date;
	catalogue?: ModelCatalogue | null;
}

export async function evaluateSessions(
	repoRoot: string,
	options: EvaluateSessionsOptions = {},
): Promise<SessionEvaluationReport> {
	// Retro evaluates finished runs too, so includeAll defaults to true here.
	const inspected = await inspectSessions({
		repoRoot,
		target: options.target,
		stage: options.stage,
		includeAll: options.includeAll ?? true,
		env: options.env,
		now: options.now?.() ?? new Date(),
	});

	let catalogue: ModelCatalogue | null = options.catalogue ?? null;
	const warnings = [...inspected.warnings];
	if (options.catalogue === undefined) {
		try {
			catalogue = await loadModelCatalogue();
		} catch (error) {
			warnings.push(
				`could not load bundled model catalogue: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	const runsEvaluated: EvaluatedRunRef[] = inspected.runs.map((run) => ({
		runId: run.runId,
		title: run.title,
		level: run.level,
		active: run.active,
		keys: (run.filterKey
			? run.keys.filter((k) => k.key === run.filterKey)
			: run.keys
		).map((k) => k.key),
		filterKey: run.filterKey,
	}));

	const runLevelById = new Map<string, string | null>();
	for (const run of inspected.runs) {
		runLevelById.set(run.runId, run.level);
	}

	const allDispatches = inspected.runs.flatMap((run) => run.dispatches);
	const allSkipped = inspected.runs.flatMap((run) => run.skipped);
	const stageOutcomes = collectRunStageOutcomes(repoRoot, inspected.runs);

	const enriched = allDispatches.map((dispatch) => ({
		dispatch,
		resolved: inferModelTierAndFamily(dispatch.model, dispatch.tier, catalogue),
		runLevel: runLevelById.get(dispatch.runId) ?? null,
	}));

	const grandTokens = sumTokens(allDispatches);
	const grandTotalTokens = grandTokens.total;
	const grandCost = sumCost(allDispatches).costUsd;
	const grandWall = sumWallTime(allDispatches);
	const grandMeasurement = measurementLabel(grandTokens, allDispatches.length);

	const distinctModels = new Set(
		allDispatches
			.map((d) => d.model)
			.filter((m) => m.trim() !== "" && m !== "unknown"),
	);
	const distinctFamilies = new Set(
		enriched
			.map((e) => e.resolved.family)
			.filter((f): f is string => f !== null),
	);

	const stages: StageModelEvaluation[] = [];
	const findings: SessionModelFinding[] = [];

	for (const stage of SDLC_STAGES) {
		const stageItems = enriched.filter((item) => item.dispatch.stage === stage);
		const stageSkips = allSkipped.filter((s) => s.stage === stage);
		if (stageItems.length === 0 && stageSkips.length === 0) continue;

		const stageDispatches = stageItems.map((item) => item.dispatch);
		const stageTokens = sumTokens(stageDispatches);
		const stageCost = sumCost(stageDispatches).costUsd;
		const stageWall = sumWallTime(stageDispatches);
		const outcomes = stageOutcomes.get(stage) ?? {
			reviewRounds: 0,
			focusedPasses: 0,
			greenGateAttempts: 0,
			voidedVerdicts: 0,
		};

		// Group by model within this stage.
		const modelGroups = new Map<string, typeof stageItems>();
		for (const item of stageItems) {
			const group = modelGroups.get(item.dispatch.model) ?? [];
			group.push(item);
			modelGroups.set(item.dispatch.model, group);
		}

		const models: StageModelBreakdown[] = [...modelGroups.entries()]
			.map(([model, items]) => {
				const ds = items.map((i) => i.dispatch);
				const tokens = sumTokens(ds);
				const firstResolved = items.find((i) => i.resolved.tier !== null)
					?.resolved ??
					items[0]?.resolved ?? {
						tier: null,
						tierSource: "unknown" as const,
						family: null,
					};
				const subagents = [...new Set(ds.map((d) => d.subagent))].sort();
				return {
					model,
					tier: firstResolved.tier,
					tierSource: firstResolved.tierSource,
					family: firstResolved.family,
					subagents,
					dispatches: ds.length,
					completed: ds.filter((d) => d.status === "completed").length,
					failed: ds.filter((d) => d.status === "failed").length,
					stopped: ds.filter((d) => d.status === "stopped").length,
					running: ds.filter((d) => d.status === "running").length,
					tokens,
					tokenShare:
						grandTotalTokens && grandTotalTokens > 0 && tokens.total !== null
							? Math.round((tokens.total / grandTotalTokens) * 1000) / 1000
							: null,
					costUsd: sumCost(ds).costUsd,
					wallTimeMs: sumWallTime(ds),
					routing: summarizeRoutingOutcomes(ds),
				};
			})
			.sort((a, b) => {
				const tokDiff = (b.tokens.total ?? -1) - (a.tokens.total ?? -1);
				if (tokDiff !== 0) return tokDiff;
				return b.dispatches - a.dispatches || a.model.localeCompare(b.model);
			});

		// Group by subagent within this stage.
		const subagentGroups = new Map<string, typeof stageItems>();
		for (const item of stageItems) {
			const group = subagentGroups.get(item.dispatch.subagent) ?? [];
			group.push(item);
			subagentGroups.set(item.dispatch.subagent, group);
		}

		const subagents: StageSubagentEvaluation[] = [...subagentGroups.entries()]
			.map(([subagent, items]) => {
				const ds = items.map((i) => i.dispatch);
				const expected = expectedTierFor(stage, subagent);
				const tiers = [
					...new Set(
						items
							.map((i) => i.resolved.tier)
							.filter((t): t is ModelTier => t !== null),
					),
				];
				return {
					subagent,
					expectedTier: expected?.tier ?? null,
					isFloor: expected?.isFloor ?? false,
					models: [...new Set(ds.map((d) => d.model))].sort(),
					tiers,
					dispatches: ds.length,
					failed: ds.filter((d) => d.status === "failed").length,
					stopped: ds.filter((d) => d.status === "stopped").length,
					tokens: sumTokens(ds),
					costUsd: sumCost(ds).costUsd,
					wallTimeMs: sumWallTime(ds),
				};
			})
			.sort(
				(a, b) =>
					b.dispatches - a.dispatches || a.subagent.localeCompare(b.subagent),
			);

		const stageEval: StageModelEvaluation = {
			stage,
			dispatches: stageDispatches.length,
			completed: stageDispatches.filter((d) => d.status === "completed").length,
			failed: stageDispatches.filter((d) => d.status === "failed").length,
			stopped: stageDispatches.filter((d) => d.status === "stopped").length,
			running: stageDispatches.filter((d) => d.status === "running").length,
			skipped: stageSkips.length,
			measurement: measurementLabel(stageTokens, stageDispatches.length),
			tokens: stageTokens,
			tokenShare:
				grandTotalTokens && grandTotalTokens > 0 && stageTokens.total !== null
					? Math.round((stageTokens.total / grandTotalTokens) * 1000) / 1000
					: null,
			costUsd: stageCost,
			wallTimeMs: stageWall,
			models,
			subagents,
			outcomes,
		};
		stages.push(stageEval);

		// --- Evaluate stage findings ---

		// 1. Safety / capability floor breaches per subagent.
		for (const [subagent, items] of subagentGroups.entries()) {
			const expected = expectedTierFor(stage, subagent);
			for (const item of items) {
				const actualTier = item.resolved.tier;
				if (!actualTier) continue;
				const floorFromSubagent =
					expected?.isFloor === true &&
					TIER_RANK[actualTier] < TIER_RANK[expected.tier];
				const floorFromRouting =
					item.dispatch.routing?.floorApplied === true &&
					TIER_RANK[actualTier] < TIER_RANK[item.dispatch.routing.shadowTier];
				if (floorFromSubagent || floorFromRouting) {
					const requiredTier = floorFromSubagent
						? (expected as ExpectedSubagentTier).tier
						: (item.dispatch.routing as SessionDispatchRouting).shadowTier;
					const basis = floorFromSubagent
						? (expected as ExpectedSubagentTier).basis
						: "a routing safety floor applied to this task";
					const duplicate = findings.some(
						(f) =>
							f.kind === "floor-breach" &&
							f.stage === stage &&
							f.subagent === subagent &&
							f.model === item.dispatch.model,
					);
					if (!duplicate) {
						findings.push({
							stage,
							subagent,
							model: item.dispatch.model,
							kind: "floor-breach",
							severity: "high",
							requiresBenchmark: false,
							evidence: `${subagent} in ${stage} ran on ${item.dispatch.model} (${actualTier}), below the ${requiredTier} floor (${basis}).`,
							recommendation: `Restore a live ${requiredTier} model for ${subagent} in ${stage}; never lower a review or safety floor.`,
						});
					}
				}
			}
		}

		// 2. Rework / failure signals per model in this stage.
		const stageHasHeavyRework =
			(stage === "execute" &&
				outcomes.greenGateAttempts >= EVAL_GREEN_ATTEMPTS_FLAG) ||
			(stage === "review" && outcomes.reviewRounds >= EVAL_REWORK_ROUNDS_FLAG);

		for (const m of models) {
			const routingFailed = m.routing?.gatesFailed ?? 0;
			const routingRepairs = m.routing?.repairs ?? 0;
			const routingEscalations = m.routing?.escalations ?? 0;
			const hasDirectFailure =
				m.failed > 0 ||
				m.stopped > 0 ||
				routingFailed > 0 ||
				routingEscalations > 0 ||
				routingRepairs >= 2;
			const hasRework = hasDirectFailure || stageHasHeavyRework;

			if (hasRework && m.tier !== null) {
				const signalBits: string[] = [];
				if (m.failed > 0) signalBits.push(plural(m.failed, "failed dispatch"));
				if (m.stopped > 0)
					signalBits.push(plural(m.stopped, "stopped dispatch"));
				if (routingFailed > 0)
					signalBits.push(plural(routingFailed, "gate failure"));
				if (routingRepairs > 0)
					signalBits.push(plural(routingRepairs, "repair"));
				if (routingEscalations > 0)
					signalBits.push(plural(routingEscalations, "escalation"));
				if (
					stage === "execute" &&
					outcomes.greenGateAttempts >= EVAL_GREEN_ATTEMPTS_FLAG
				) {
					signalBits.push(`${outcomes.greenGateAttempts} green gate runs`);
				}
				if (
					stage === "review" &&
					outcomes.reviewRounds >= EVAL_REWORK_ROUNDS_FLAG
				) {
					signalBits.push(`${outcomes.reviewRounds} review rounds`);
				}

				if (m.tier === "frontier") {
					findings.push({
						stage,
						subagent:
							m.subagents.length === 1 ? (m.subagents[0] ?? null) : null,
						model: m.model,
						kind: "frontier-rework",
						severity: "medium",
						requiresBenchmark: false,
						evidence: `${stage} on ${m.model} (frontier) for ${m.subagents.join(", ")} still recorded ${signalBits.join(", ")}.`,
						recommendation:
							"A frontier model did not prevent rework here; inspect the spec, test seam, packet size, or check stability rather than switching models.",
					});
				} else {
					findings.push({
						stage,
						subagent:
							m.subagents.length === 1 ? (m.subagents[0] ?? null) : null,
						model: m.model,
						kind: "under-provisioned-rework",
						severity: "medium",
						requiresBenchmark: false,
						evidence: `${stage} on ${m.model} (${m.tier}) for ${m.subagents.join(", ")} recorded ${signalBits.join(", ")}.`,
						recommendation:
							"Check whether task complexity exceeded this tier (candidate for frontier escalation with justification) or whether a spec, test, or packet gap drove the retries.",
					});
				}
			}

			// 3. Shadow-routing cheaper-tier candidates on clean passes without safety floors.
			const cleanShadowCheaper = stageItems.filter(
				(item) =>
					item.dispatch.model === m.model &&
					item.dispatch.routing !== undefined &&
					!item.dispatch.routing.floorApplied &&
					item.resolved.tier !== null &&
					TIER_RANK[item.dispatch.routing.shadowTier] <
						TIER_RANK[item.resolved.tier] &&
					item.dispatch.status === "completed" &&
					item.dispatch.routing.gatesPassed &&
					item.dispatch.routing.escalations === 0,
			);
			if (cleanShadowCheaper.length > 0) {
				const tokenNote =
					m.tokens.total !== null
						? ` (${fmtInt(m.tokens.total)} measured tokens)`
						: "";
				findings.push({
					stage,
					subagent: m.subagents.length === 1 ? (m.subagents[0] ?? null) : null,
					model: m.model,
					kind: "over-provisioned-candidate",
					severity: "medium",
					requiresBenchmark: true,
					evidence: `${plural(cleanShadowCheaper.length, "clean dispatch")} in ${stage} on ${m.model} (${m.tier ?? "unknown"})${tokenNote} had a cheaper shadow recommendation with no safety floor.`,
					recommendation:
						"Candidate only: run a paired benchmark before changing to a cheaper model, and never weaken a gate or safety floor.",
				});
			}

			// 4. Cost concentration when tokens are measured.
			if (
				m.tokenShare !== null &&
				m.tokenShare >= EVAL_SHARE_FLAG &&
				allDispatches.length >= 2 &&
				m.tokens.total !== null
			) {
				findings.push({
					stage,
					subagent: m.subagents.length === 1 ? (m.subagents[0] ?? null) : null,
					model: m.model,
					kind: "cost-concentration",
					severity: "info",
					requiresBenchmark: true,
					evidence: `${stage} on ${m.model} used ${fmtInt(m.tokens.total)} tokens (${Math.round(m.tokenShare * 100)}% of measured run tokens).`,
					recommendation:
						"Most measured spend sits in this stage and model; trimming its packet or benchmarking a cheaper model (where no floor forbids it) has the highest leverage.",
				});
			}
		}

		// 5. Standard-default subagents running on frontier in a non-max run with clean outcomes.
		for (const [subagent, items] of subagentGroups.entries()) {
			const expected = expectedTierFor(stage, subagent);
			if (!expected || expected.tier !== "standard") continue;
			const frontierClean = items.filter(
				(item) =>
					item.resolved.tier === "frontier" &&
					item.runLevel !== "max" &&
					item.dispatch.status === "completed" &&
					(item.dispatch.routing === undefined ||
						(!item.dispatch.routing.floorApplied &&
							item.dispatch.routing.gatesPassed &&
							item.dispatch.routing.repairs === 0 &&
							item.dispatch.routing.escalations === 0)),
			);
			if (frontierClean.length > 0 && !stageHasHeavyRework) {
				const usedModels = [
					...new Set(frontierClean.map((item) => item.dispatch.model)),
				];
				const alreadyFlagged = findings.some(
					(f) =>
						f.kind === "over-provisioned-candidate" &&
						f.stage === stage &&
						f.subagent === subagent,
				);
				if (!alreadyFlagged) {
					const tok = sumTokens(frontierClean.map((i) => i.dispatch));
					const tokNote =
						tok.total !== null ? ` (${fmtInt(tok.total)} measured tokens)` : "";
					findings.push({
						stage,
						subagent,
						model: usedModels.length === 1 ? (usedModels[0] ?? null) : null,
						kind: "over-provisioned-candidate",
						severity: "medium",
						requiresBenchmark: true,
						evidence: `${subagent} in ${stage} defaults to standard (${expected.basis}) but ran ${plural(frontierClean.length, "clean dispatch")} on frontier (${usedModels.join(", ")})${tokNote}.`,
						recommendation:
							"Verify whether frontier was justified for this stage; if not, keep it on standard after confirming with a paired benchmark.",
					});
				}
			}
		}

		// 6. Review family diversity check (2+ review lenses/reviewers on a single family).
		if (stage === "review") {
			const reviewItems = stageItems.filter(
				(item) =>
					item.dispatch.subagent === "review-lens" ||
					item.dispatch.subagent.startsWith("review-lens") ||
					item.dispatch.subagent === "first-pass-reviewer",
			);
			const families = [
				...new Set(
					reviewItems
						.map((item) => item.resolved.family)
						.filter((f): f is string => f !== null),
				),
			];
			if (reviewItems.length >= 2 && families.length === 1) {
				const modelsUsed = [
					...new Set(reviewItems.map((i) => i.dispatch.model)),
				];
				findings.push({
					stage: "review",
					subagent: "review-lens",
					model: modelsUsed.length === 1 ? (modelsUsed[0] ?? null) : null,
					kind: "single-family-review",
					severity: "info",
					requiresBenchmark: false,
					evidence: `${plural(reviewItems.length, "review dispatch")} ran on a single model family (${families[0]}: ${modelsUsed.join(", ")}).`,
					recommendation:
						"When a second model family is advertised, using two families across review seats reduces correlated blind spots.",
				});
			}
		}

		// 7. Honest reporting for unmeasured token counts in this stage.
		if (stageTokens.unmeasuredCount > 0) {
			findings.push({
				stage,
				subagent: null,
				model: null,
				kind: "unmeasured-stage",
				severity: "info",
				requiresBenchmark: false,
				evidence: `${stageTokens.unmeasuredCount} of ${stageDispatches.length} dispatches in ${stage} recorded no token counts.`,
				recommendation:
					"Token efficiency for unmeasured dispatches cannot be judged; never estimate missing token counts.",
			});
		}
	}

	// Cross-stage model summary.
	const crossModelGroups = new Map<string, typeof enriched>();
	for (const item of enriched) {
		const group = crossModelGroups.get(item.dispatch.model) ?? [];
		group.push(item);
		crossModelGroups.set(item.dispatch.model, group);
	}
	const crossModels: CrossStageModelSummary[] = [...crossModelGroups.entries()]
		.map(([model, items]) => {
			const ds = items.map((i) => i.dispatch);
			const tokens = sumTokens(ds);
			const firstResolved = items.find((i) => i.resolved.tier !== null)
				?.resolved ??
				items[0]?.resolved ?? {
					tier: null,
					tierSource: "unknown" as const,
					family: null,
				};
			const stageOrder = new Map(SDLC_STAGES.map((s, idx) => [s, idx]));
			const usedStages = [...new Set(ds.map((d) => d.stage))].sort(
				(a, b) => (stageOrder.get(a) ?? 99) - (stageOrder.get(b) ?? 99),
			);
			return {
				model,
				tier: firstResolved.tier,
				family: firstResolved.family,
				stages: usedStages,
				dispatches: ds.length,
				failed: ds.filter((d) => d.status === "failed").length,
				stopped: ds.filter((d) => d.status === "stopped").length,
				tokens,
				tokenShare:
					grandTotalTokens && grandTotalTokens > 0 && tokens.total !== null
						? Math.round((tokens.total / grandTotalTokens) * 1000) / 1000
						: null,
				costUsd: sumCost(ds).costUsd,
				wallTimeMs: sumWallTime(ds),
			};
		})
		.sort((a, b) => {
			const tokDiff = (b.tokens.total ?? -1) - (a.tokens.total ?? -1);
			if (tokDiff !== 0) return tokDiff;
			return b.dispatches - a.dispatches || a.model.localeCompare(b.model);
		});

	findings.sort((a, b) => {
		const sevDiff = severityRank(a.severity) - severityRank(b.severity);
		if (sevDiff !== 0) return sevDiff;
		const stageOrder = new Map(SDLC_STAGES.map((s, idx) => [s, idx]));
		return (
			(stageOrder.get(a.stage) ?? 99) - (stageOrder.get(b.stage) ?? 99) ||
			a.kind.localeCompare(b.kind)
		);
	});

	const summary: string[] = [];
	if (allDispatches.length === 0) {
		summary.push(
			options.target
				? `No session dispatches were recorded for '${options.target}', so stage model selection could not be evaluated from session records.`
				: "No session dispatches were recorded, so stage model selection could not be evaluated from session records.",
		);
	} else {
		summary.push(
			`Evaluated ${plural(allDispatches.length, "dispatch")} across ${plural(stages.length, "SDLC stage")} using ${plural(distinctModels.size, "model")} (${plural(distinctFamilies.size, "family")}).`,
		);
		if (grandMeasurement === "not-measured") {
			summary.push(
				"No dispatches recorded token counts. Token efficiency is not measured and no token figures are estimated.",
			);
		} else if (grandMeasurement === "partial") {
			summary.push(
				`${grandTokens.measuredCount} of ${allDispatches.length} dispatches recorded token counts (${fmtInt(grandTokens.total ?? 0)} measured tokens); unmeasured dispatches are never estimated.`,
			);
		} else {
			const costNote = grandCost !== null ? `, ${fmtCost(grandCost)}` : "";
			summary.push(
				`All ${allDispatches.length} dispatches recorded token counts (${fmtInt(grandTokens.total ?? 0)} tokens${costNote}).`,
			);
		}
		const actionable = findings.filter((f) => f.severity !== "info");
		if (actionable.length === 0) {
			summary.push(
				"No model floor breaches, rework mismatches, or over-provisioning candidates were found.",
			);
		} else {
			summary.push(
				`Found ${plural(actionable.length, "actionable model finding")} (${actionable.filter((f) => f.severity === "high").length} high, ${actionable.filter((f) => f.severity === "medium").length} medium).`,
			);
		}
	}

	return {
		repoRoot,
		stateRoot: inspected.stateRoot,
		target: options.target?.trim() ?? null,
		stageFilter: options.stage ?? null,
		runsEvaluated,
		measurement: grandMeasurement,
		totals: {
			dispatches: allDispatches.length,
			completed: allDispatches.filter((d) => d.status === "completed").length,
			failed: allDispatches.filter((d) => d.status === "failed").length,
			stopped: allDispatches.filter((d) => d.status === "stopped").length,
			running: allDispatches.filter((d) => d.status === "running").length,
			skipped: allSkipped.length,
			tokens: grandTokens,
			costUsd: grandCost,
			wallTimeMs: grandWall,
			distinctModels: distinctModels.size,
			distinctFamilies: distinctFamilies.size,
		},
		stages,
		models: crossModels,
		findings,
		summary,
		warnings,
	};
}

export function formatSessionEvaluation(
	report: SessionEvaluationReport,
): string {
	const lines: string[] = [];
	const scopeLabel = report.target
		? `target ${report.target}`
		: plural(report.runsEvaluated.length, "run");
	const stageLabel = report.stageFilter ? `, stage: ${report.stageFilter}` : "";
	lines.push(`Session model evaluation (${scopeLabel}${stageLabel})`);

	for (const line of report.summary) {
		lines.push(line);
	}

	if (report.runsEvaluated.length > 0) {
		const runNames = report.runsEvaluated
			.map((r) => {
				const extra = [
					r.level ? `level: ${r.level}` : null,
					r.filterKey ? `key: ${r.filterKey}` : null,
				]
					.filter((part): part is string => part !== null)
					.join(", ");
				return extra ? `${r.runId} (${extra})` : r.runId;
			})
			.join(", ");
		lines.push(`Runs: ${runNames}`);
	}

	if (report.stages.length > 0) {
		lines.push("");
		lines.push("Stage-by-stage models:");
		for (const stage of report.stages) {
			const shareText =
				stage.tokenShare !== null
					? ` (${Math.round(stage.tokenShare * 100)}% of measured tokens)`
					: "";
			const costText = fmtCost(stage.costUsd);
			const timeText = fmtDuration(stage.wallTimeMs);
			const extras = [
				costText ? `cost: ${costText}` : null,
				timeText ? `time: ${timeText}` : null,
				stage.skipped > 0 ? `${stage.skipped} avoided` : null,
			]
				.filter((part): part is string => part !== null)
				.join(" | ");
			lines.push(
				`  - ${stage.stage}: ${plural(stage.dispatches, "dispatch")} (${stage.completed} completed${stage.failed > 0 ? `, ${stage.failed} failed` : ""}${stage.stopped > 0 ? `, ${stage.stopped} stopped` : ""}) | tokens: ${fmtTokens(stage.tokens, stage.dispatches)}${shareText}${extras ? ` | ${extras}` : ""}`,
			);
			for (const m of stage.models) {
				const tierLabel = m.tier ? m.tier : "unknown tier";
				const famLabel = m.family ? `, ${m.family}` : "";
				const mShare =
					m.tokenShare !== null ? ` (${Math.round(m.tokenShare * 100)}%)` : "";
				const outcomeParts: string[] = [];
				if (m.failed > 0) outcomeParts.push(`${m.failed} failed`);
				if (m.stopped > 0) outcomeParts.push(`${m.stopped} stopped`);
				if (m.routing) {
					if (m.routing.gatesFailed > 0)
						outcomeParts.push(`${m.routing.gatesFailed} gate failed`);
					if (m.routing.repairs > 0)
						outcomeParts.push(plural(m.routing.repairs, "repair"));
					if (m.routing.escalations > 0)
						outcomeParts.push(plural(m.routing.escalations, "escalation"));
					if (m.routing.cheaperShadow > 0)
						outcomeParts.push(`${m.routing.cheaperShadow} cheaper shadow`);
				}
				const outcomeText =
					outcomeParts.length > 0 ? ` | ${outcomeParts.join(", ")}` : "";
				lines.push(
					`      * ${m.model} (${tierLabel}${famLabel}): ${plural(m.dispatches, "dispatch")} [${m.subagents.join(", ")}] | tokens: ${fmtTokens(m.tokens, m.dispatches)}${mShare}${outcomeText}`,
				);
			}
			const stageSignals: string[] = [];
			if (stage.outcomes.greenGateAttempts > 0) {
				stageSignals.push(
					`${stage.outcomes.greenGateAttempts} green gate runs`,
				);
			}
			if (stage.outcomes.reviewRounds > 0) {
				stageSignals.push(plural(stage.outcomes.reviewRounds, "review round"));
			}
			if (stage.outcomes.focusedPasses > 0) {
				stageSignals.push(plural(stage.outcomes.focusedPasses, "focused pass"));
			}
			if (stage.outcomes.voidedVerdicts > 0) {
				stageSignals.push(
					plural(stage.outcomes.voidedVerdicts, "voided verdict"),
				);
			}
			if (stageSignals.length > 0) {
				lines.push(`      outcomes: ${stageSignals.join(", ")}`);
			}
		}
	}

	if (report.models.length > 0) {
		lines.push("");
		lines.push("Models across stages:");
		for (const m of report.models) {
			const tierLabel = m.tier ? m.tier : "unknown tier";
			const shareText =
				m.tokenShare !== null ? ` (${Math.round(m.tokenShare * 100)}%)` : "";
			const costText = fmtCost(m.costUsd);
			lines.push(
				`  - ${m.model} (${tierLabel}): ${plural(m.dispatches, "dispatch")} across ${m.stages.join(", ")} | tokens: ${fmtTokens(m.tokens, m.dispatches)}${shareText}${costText ? ` | cost: ${costText}` : ""}`,
			);
		}
	}

	if (report.findings.length > 0) {
		lines.push("");
		lines.push("Evaluation findings:");
		for (const finding of report.findings) {
			const tag = finding.severity.toUpperCase();
			const benchNote = finding.requiresBenchmark
				? " [requires paired benchmark]"
				: "";
			lines.push(`  - [${tag}] (${finding.stage}) ${finding.evidence}`);
			lines.push(`    -> ${finding.recommendation}${benchNote}`);
		}
	}

	if (report.warnings.length > 0) {
		lines.push("");
		lines.push("Warnings:");
		for (const warning of report.warnings) {
			lines.push(`  - ${warning}`);
		}
	}

	return sanitizeHumanText(lines.join("\n"));
}

function takeFlagValue(args: string[], flag: string): string | undefined {
	const index = args.indexOf(flag);
	if (index < 0) return undefined;
	const value = args[index + 1];
	if (!value || value.startsWith("--")) {
		throw new Error(`${flag} requires a value`);
	}
	args.splice(index, 2);
	return value;
}

function takeBoolFlag(args: string[], flag: string): boolean {
	const index = args.indexOf(flag);
	if (index < 0) return false;
	args.splice(index, 1);
	return true;
}

function parseNonNegInt(
	raw: string | undefined,
	flag: string,
): number | undefined {
	if (raw === undefined) return undefined;
	if (!/^\d+$/.test(raw)) {
		throw new Error(`${flag} must be a non-negative integer`);
	}
	return Number(raw);
}

function parseNonNegFloat(
	raw: string | undefined,
	flag: string,
): number | undefined {
	if (raw === undefined) return undefined;
	const value = Number(raw);
	if (!Number.isFinite(value) || value < 0) {
		throw new Error(`${flag} must be a non-negative number`);
	}
	return value;
}

function looksLikePath(value: string): boolean {
	return (
		value.includes("/") ||
		value.includes("\\") ||
		value === "." ||
		value === ".." ||
		value.startsWith(".") ||
		value.startsWith("~")
	);
}

function sessionsHelpText(): string {
	return helpText({
		usage: [
			SESSIONS_INSPECT_INVOCATION,
			SESSIONS_EVALUATE_INVOCATION,
			SESSIONS_START_INVOCATION,
			SESSIONS_FINISH_INVOCATION,
			SESSIONS_RECORD_INVOCATION,
		],
		inputs: {
			inspect: null,
			evaluate: null,
			start: SessionStartInputSchema,
			finish: SessionFinishInputSchema,
			record: SessionRecordInputSchema,
		},
		notes: [
			`SDLC stages: ${SDLC_STAGES.join(", ")}.`,
			"inspect and evaluate read local .delivery/ and .review/ artifacts only and never estimate missing tokens.",
		],
	});
}

async function loadUsageArg(
	usageFile: string | undefined,
	flags: {
		inputTokens?: number;
		outputTokens?: number;
		cachedInputTokens?: number;
		reasoningTokens?: number;
		costUsd?: number;
		wallTimeMs?: number;
	},
): Promise<z.infer<typeof RawUsageInputSchema> | undefined> {
	const fileUsage = usageFile
		? RawUsageInputSchema.parse(JSON.parse(await readFile(usageFile, "utf8")))
		: undefined;
	const hasFlagUsage =
		flags.inputTokens !== undefined ||
		flags.outputTokens !== undefined ||
		flags.cachedInputTokens !== undefined ||
		flags.reasoningTokens !== undefined ||
		flags.costUsd !== undefined;
	if (!fileUsage && !hasFlagUsage) return undefined;
	return {
		...fileUsage,
		...(flags.inputTokens !== undefined
			? { inputTokens: flags.inputTokens }
			: {}),
		...(flags.outputTokens !== undefined
			? { outputTokens: flags.outputTokens }
			: {}),
		...(flags.cachedInputTokens !== undefined
			? { cachedInputTokens: flags.cachedInputTokens }
			: {}),
		...(flags.reasoningTokens !== undefined
			? { reasoningTokens: flags.reasoningTokens }
			: {}),
		...(flags.costUsd !== undefined ? { costUsd: flags.costUsd } : {}),
		...(flags.wallTimeMs !== undefined ? { wallTimeMs: flags.wallTimeMs } : {}),
	};
}

export async function runSessionsCli(
	argv: readonly string[],
	options: {
		cwd?: string;
		env?: Record<string, string | undefined>;
		factoryRoot?: string;
		now?: () => Date;
	} = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	const env = options.env ?? process.env;
	if (isHelpRequest(argv)) {
		return { exitCode: 0, stdout: `${sessionsHelpText()}\n`, stderr: "" };
	}

	const rawArgs = [...argv];
	const knownCommands = new Set([
		"inspect",
		"evaluate",
		"start",
		"finish",
		"record",
	]);
	const first = rawArgs[0];
	const command =
		first && knownCommands.has(first) ? rawArgs.shift() : "inspect";

	try {
		if (command === "inspect" || command === "evaluate") {
			const usageLine =
				command === "evaluate"
					? SESSIONS_EVALUATE_INVOCATION
					: SESSIONS_INSPECT_INVOCATION;
			const json = takeBoolFlag(rawArgs, "--json");
			const includeAllFlag = takeBoolFlag(rawArgs, "--all");
			const stageRaw = takeFlagValue(rawArgs, "--stage");
			const runFlag = takeFlagValue(rawArgs, "--run");
			const repoFlag = takeFlagValue(rawArgs, "--repo");
			const unknownFlag = rawArgs.find((arg) => arg.startsWith("-"));
			if (unknownFlag) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `unknown flag '${unknownFlag}'\nusage: ${usageLine}\n`,
				};
			}
			if (rawArgs.length > 2) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `usage: ${usageLine}\n`,
				};
			}
			const stage = stageRaw ? SdlcStageSchema.parse(stageRaw) : undefined;
			let repoRoot: string;
			let target: string | undefined = runFlag;
			let includeAll = command === "evaluate" ? true : includeAllFlag;

			if (repoFlag) {
				repoRoot = repoFlag;
				if (rawArgs[0]) target = target ?? rawArgs[0];
			} else if (rawArgs.length === 0) {
				repoRoot = resolveGitRepositoryRoot(options.cwd);
			} else if (rawArgs.length === 2) {
				repoRoot = rawArgs[0] as string;
				target = target ?? rawArgs[1];
			} else {
				const only = rawArgs[0] as string;
				if (only === "all" && !existsSync(only)) {
					repoRoot = resolveGitRepositoryRoot(options.cwd);
					includeAll = true;
				} else if (existsSync(only) && statSync(only).isDirectory()) {
					repoRoot = only;
				} else if (looksLikePath(only)) {
					return {
						exitCode: 1,
						stdout: "",
						stderr: `repository root does not exist: ${only}\n`,
					};
				} else {
					repoRoot = resolveGitRepositoryRoot(options.cwd);
					target = target ?? only;
				}
			}

			if (target === "all") {
				target = undefined;
				includeAll = true;
			}

			if (command === "evaluate") {
				const report = await evaluateSessions(repoRoot, {
					target,
					stage,
					includeAll,
					env,
					now: options.now,
				});
				const output = json
					? JSON.stringify(report, null, 2)
					: formatSessionEvaluation(report);
				return { exitCode: 0, stdout: `${output}\n`, stderr: "" };
			}

			const report = await inspectSessions({
				repoRoot,
				target,
				stage,
				includeAll,
				env,
				now: options.now?.() ?? new Date(),
			});
			const output = json
				? JSON.stringify(report, null, 2)
				: formatSessionsReport(report);
			return { exitCode: 0, stdout: `${output}\n`, stderr: "" };
		}

		if (command === "start") {
			const stage = takeFlagValue(rawArgs, "--stage");
			const subagent = takeFlagValue(rawArgs, "--subagent");
			const model = takeFlagValue(rawArgs, "--model");
			const tier = takeFlagValue(rawArgs, "--tier");
			const key = takeFlagValue(rawArgs, "--key");
			const id = takeFlagValue(rawArgs, "--id");
			const sessionId = takeFlagValue(rawArgs, "--session");
			const host = takeFlagValue(rawArgs, "--host");
			const manifestPath = takeFlagValue(rawArgs, "--manifest");
			const taskId = takeFlagValue(rawArgs, "--task-id");
			const note = takeFlagValue(rawArgs, "--note");
			const unknownFlag = rawArgs.find((arg) => arg.startsWith("-"));
			if (unknownFlag) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `unknown flag '${unknownFlag}'\nusage: ${SESSIONS_START_INVOCATION}\n`,
				};
			}
			const [repoRoot, runId] = rawArgs;
			if (
				!repoRoot ||
				!runId ||
				rawArgs.length !== 2 ||
				!stage ||
				!subagent ||
				!model
			) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `usage: ${SESSIONS_START_INVOCATION}\n`,
				};
			}
			const stateRoot = resolveStateRoot(env, repoRoot);
			const result = await startSessionDispatch(
				stateRoot,
				runId,
				{
					stage: SdlcStageSchema.parse(stage),
					subagent,
					model,
					...(tier !== undefined ? { tier: ModelTierSchema.parse(tier) } : {}),
					...(key !== undefined ? { key } : {}),
					...(id !== undefined ? { id } : {}),
					...(sessionId !== undefined ? { sessionId } : {}),
					...(host !== undefined ? { host } : {}),
					...(taskId !== undefined ? { taskId } : {}),
					...(note !== undefined ? { note } : {}),
				},
				{
					factoryRoot: options.factoryRoot,
					manifestPath,
					env,
					now: options.now,
					repoRoot,
				},
			);
			return {
				exitCode: 0,
				stdout: `${JSON.stringify({ id: result.record.id, path: result.path, startedAt: result.record.startedAt })}\n`,
				stderr: "",
			};
		}

		if (command === "finish") {
			const status = takeFlagValue(rawArgs, "--status");
			const usageFile = takeFlagValue(rawArgs, "--usage");
			const fromHost = takeBoolFlag(rawArgs, "--from-host");
			const host = takeFlagValue(rawArgs, "--host");
			const sessionId = takeFlagValue(rawArgs, "--session");
			const manifestPath = takeFlagValue(rawArgs, "--manifest");
			const inputTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--input-tokens"),
				"--input-tokens",
			);
			const outputTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--output-tokens"),
				"--output-tokens",
			);
			const cachedInputTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--cached-input-tokens"),
				"--cached-input-tokens",
			);
			const reasoningTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--reasoning-tokens"),
				"--reasoning-tokens",
			);
			const costUsd = parseNonNegFloat(
				takeFlagValue(rawArgs, "--cost-usd"),
				"--cost-usd",
			);
			const wallTimeMs = parseNonNegInt(
				takeFlagValue(rawArgs, "--wall-time-ms"),
				"--wall-time-ms",
			);
			const note = takeFlagValue(rawArgs, "--note");
			const unknownFlag = rawArgs.find((arg) => arg.startsWith("-"));
			if (unknownFlag) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `unknown flag '${unknownFlag}'\nusage: ${SESSIONS_FINISH_INVOCATION}\n`,
				};
			}
			const [repoRoot, runId, dispatchId] = rawArgs;
			if (!repoRoot || !runId || !dispatchId || rawArgs.length !== 3) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `usage: ${SESSIONS_FINISH_INVOCATION}\n`,
				};
			}
			const usage = await loadUsageArg(usageFile, {
				inputTokens,
				outputTokens,
				cachedInputTokens,
				reasoningTokens,
				costUsd,
				wallTimeMs,
			});
			const stateRoot = resolveStateRoot(env, repoRoot);
			const result = await finishSessionDispatch(
				stateRoot,
				runId,
				dispatchId,
				{
					...(status !== undefined
						? {
								status: z
									.enum(["completed", "failed", "stopped"])
									.parse(status),
							}
						: {}),
					...(wallTimeMs !== undefined ? { wallTimeMs } : {}),
					...(usage !== undefined ? { usage } : {}),
					...(note !== undefined ? { note } : {}),
				},
				{
					factoryRoot: options.factoryRoot,
					now: options.now,
					fromHost,
					repoRoot,
					host,
					sessionId,
					manifestPath,
					env,
				},
			);
			return {
				exitCode: 0,
				stdout: `${JSON.stringify({ id: result.record.id, status: result.record.status, path: result.path, endedAt: result.record.endedAt })}\n`,
				stderr: "",
			};
		}

		if (command === "record") {
			const stage = takeFlagValue(rawArgs, "--stage");
			const subagent = takeFlagValue(rawArgs, "--subagent");
			const model = takeFlagValue(rawArgs, "--model");
			const tier = takeFlagValue(rawArgs, "--tier");
			const key = takeFlagValue(rawArgs, "--key");
			const id = takeFlagValue(rawArgs, "--id");
			const sessionId = takeFlagValue(rawArgs, "--session");
			const host = takeFlagValue(rawArgs, "--host");
			const manifestPath = takeFlagValue(rawArgs, "--manifest");
			const taskId = takeFlagValue(rawArgs, "--task-id");
			const status = takeFlagValue(rawArgs, "--status");
			const usageFile = takeFlagValue(rawArgs, "--usage");
			const inputTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--input-tokens"),
				"--input-tokens",
			);
			const outputTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--output-tokens"),
				"--output-tokens",
			);
			const cachedInputTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--cached-input-tokens"),
				"--cached-input-tokens",
			);
			const reasoningTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--reasoning-tokens"),
				"--reasoning-tokens",
			);
			const costUsd = parseNonNegFloat(
				takeFlagValue(rawArgs, "--cost-usd"),
				"--cost-usd",
			);
			const wallTimeMs = parseNonNegInt(
				takeFlagValue(rawArgs, "--wall-time-ms"),
				"--wall-time-ms",
			);
			const note = takeFlagValue(rawArgs, "--note");
			const unknownFlag = rawArgs.find((arg) => arg.startsWith("-"));
			if (unknownFlag) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `unknown flag '${unknownFlag}'\nusage: ${SESSIONS_RECORD_INVOCATION}\n`,
				};
			}
			const [repoRoot, runId, recordFile] = rawArgs;
			if (!repoRoot || !runId) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `usage: ${SESSIONS_RECORD_INVOCATION}\n`,
				};
			}
			const stateRoot = resolveStateRoot(env, repoRoot);
			let input: SessionRecordInput;
			if (recordFile) {
				if (rawArgs.length !== 3) {
					return {
						exitCode: 2,
						stdout: "",
						stderr: `usage: ${SESSIONS_RECORD_INVOCATION}\n`,
					};
				}
				input = SessionRecordInputSchema.parse(
					JSON.parse(await readFile(recordFile, "utf8")),
				);
			} else {
				if (!stage || !subagent || !model || rawArgs.length !== 2) {
					return {
						exitCode: 2,
						stdout: "",
						stderr: `usage: ${SESSIONS_RECORD_INVOCATION}\n`,
					};
				}
				const usage = await loadUsageArg(usageFile, {
					inputTokens,
					outputTokens,
					cachedInputTokens,
					reasoningTokens,
					costUsd,
					wallTimeMs,
				});
				input = SessionRecordInputSchema.parse({
					stage: SdlcStageSchema.parse(stage),
					subagent,
					model,
					...(tier !== undefined ? { tier: ModelTierSchema.parse(tier) } : {}),
					...(key !== undefined ? { key } : {}),
					...(id !== undefined ? { id } : {}),
					...(sessionId !== undefined ? { sessionId } : {}),
					...(host !== undefined ? { host } : {}),
					...(taskId !== undefined ? { taskId } : {}),
					...(status !== undefined
						? { status: SessionDispatchStatusSchema.parse(status) }
						: {}),
					...(wallTimeMs !== undefined ? { wallTimeMs } : {}),
					...(usage !== undefined ? { usage } : {}),
					...(note !== undefined ? { note } : {}),
				});
			}
			const result = await recordSessionDispatch(stateRoot, runId, input, {
				factoryRoot: options.factoryRoot,
				manifestPath,
				env,
				now: options.now,
			});
			return {
				exitCode: 0,
				stdout: `${JSON.stringify({ id: result.record.id, status: result.record.status, path: result.path })}\n`,
				stderr: "",
			};
		}

		return {
			exitCode: 2,
			stdout: "",
			stderr: `usage: ${SESSIONS_INSPECT_INVOCATION}\n`,
		};
	} catch (error) {
		return {
			exitCode: 1,
			stdout: "",
			stderr: `${error instanceof Error ? error.message : String(error)}\n`,
		};
	}
}

if (import.meta.main) {
	const result = await runSessionsCli(process.argv.slice(2));
	if (result.stdout) process.stdout.write(result.stdout);
	if (result.stderr) process.stderr.write(result.stderr);
	process.exit(result.exitCode);
}
