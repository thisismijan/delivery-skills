import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sanitizeHumanText } from "../../scripts/human-text";
import {
	type ModelCatalogue,
	catalogueModels,
	classifyAdvertisedModel,
	familyOf,
	loadModelCatalogue,
	normalizeModelSlug,
} from "../../scripts/model-catalogue";
import { tierRelation } from "../../scripts/routing-report";
import type { ModelTier } from "../../scripts/task-profile";
import {
	type RunSessionReport,
	SDLC_STAGES,
	type SdlcStage,
	type SessionDispatchRouting,
	type SessionDispatchView,
	type TokenTotals,
} from "./schema";
import {
	changeFor,
	fmtCost,
	fmtDuration,
	fmtInt,
	fmtTokens,
	inspectSessions,
	listDirs,
	listFiles,
	plural,
	sumCost,
	sumTokens,
	sumWallTime,
} from "./store";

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
