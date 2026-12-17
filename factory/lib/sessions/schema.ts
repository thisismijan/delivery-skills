import { z } from "zod";
import { HostUsageSnapshotSchema } from "../../scripts/host-usage-reader";
import {
	type ParsedVerdictRow,
	sanitizeAttributionHost,
	sanitizeAttributionModel,
} from "../../scripts/ledger-store";
import type { SkippedWorker } from "../../scripts/record-skip";
import {
	type ModelTier,
	ModelTier as ModelTierSchema,
	SafePathSegment,
} from "../../scripts/task-profile";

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

export const WORK_ITEM_KEY_PATTERN = /^[A-Z][A-Z0-9]+-\d+$/;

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

export const RawUsageInputSchema = z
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

export const SKIPPED_WORKER_STAGE: Readonly<Record<SkippedWorker, SdlcStage>> =
	{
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

export const DONE_KEY_STATUS =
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
