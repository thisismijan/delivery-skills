import { z } from "zod";
import { checkBlindingProblems } from "./blinding-hygiene";
import { UtilityScoring, judgeProblem, scoringKind } from "./judge-self-test";

export const PAIRED_UTILITY_THRESHOLD = 0.9;

const Sha256 = z
	.string()
	.regex(/^[a-f0-9]{64}$/, "expected a lowercase SHA-256 digest");

const Controls = z.object({
	taskFixtureHash: Sha256,
	model: z.string().min(1),
	environmentHash: Sha256,
	allowedContextHash: Sha256,
	toolsHash: Sha256,
	outputContractHash: Sha256,
	timeoutMs: z.number().int().positive(),
	controllerModel: z.string().min(1).optional(),
	modelInventoryHash: Sha256.optional(),
});

const EvalCase = z.object({
	id: z.string().min(1),
	rationale: z.string().min(1),
});
export type EvalCase = z.infer<typeof EvalCase>;

const EvalCases = z
	.array(EvalCase)
	.min(1)
	.superRefine((cases, ctx) => {
		for (const c of cases) {
			if (c.id.trim().length === 0) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message: "eval case id must be non-empty after trimming",
				});
			}
			if (c.rationale.trim().length === 0) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message: "missing rationale",
				});
			}
		}
		const ids = cases.map((c) => c.id.trim());
		if (new Set(ids).size !== ids.length) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: "eval case ids must be unique",
			});
		}
	});

// Judge-facing text recorded for the blinding audit. Every string here is
// scanned for leaks before any score counts.
export const Blinding = z
	.object({
		judgePrompts: z.array(z.string()).optional(),
		caseLabels: z.array(z.string()).optional(),
		artifactLabels: z.array(z.string()).optional(),
	})
	.strict();
export type Blinding = z.infer<typeof Blinding>;

export const PairwiseWinner = z.enum(["baseline", "candidate", "tie"]);
export type PairwiseWinner = z.infer<typeof PairwiseWinner>;

export const PairwiseJudgment = z
	.object({
		caseId: z.string().min(1),
		orderABWinner: PairwiseWinner,
		orderBAWinner: PairwiseWinner,
		baselineChars: z.number().finite().positive().optional(),
		candidateChars: z.number().finite().positive().optional(),
	})
	.strict();
export type PairwiseJudgment = z.infer<typeof PairwiseJudgment>;

const PairwiseJudgments = z
	.array(PairwiseJudgment)
	.min(1)
	.superRefine((judgments, ctx) => {
		const ids = judgments.map((j) => j.caseId.trim());
		if (new Set(ids).size !== ids.length) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: "pairwise judgment case ids must be unique",
			});
		}
	});

function addBlindingIssues(
	evidence: {
		blinding?: Blinding;
		evalCases?: { id: string }[];
		pairwiseJudgments?: { caseId: string }[];
	},
	context: z.RefinementCtx,
): void {
	const problems = [
		...checkBlindingProblems(evidence.blinding, "blinding"),
		...checkBlindingProblems(
			evidence.evalCases?.map((c) => c.id),
			"evalCases ids",
		),
		...checkBlindingProblems(
			evidence.pairwiseJudgments?.map((j) => j.caseId),
			"pairwiseJudgments case ids",
		),
	];
	for (const message of problems) {
		context.addIssue({ code: z.ZodIssueCode.custom, message });
	}
}

const Usage = z.discriminatedUnion("unit", [
	z.object({
		unit: z.literal("tokens"),
		input: z.number().int().nonnegative(),
		output: z.number().int().nonnegative(),
	}),
	z.object({
		unit: z.literal("characters"),
		input: z.number().int().nonnegative(),
		output: z.number().int().nonnegative(),
	}),
]);

const Check = z.object({
	id: z.string().min(1),
	hidden: z.boolean(),
	passed: z.boolean(),
});

const Run = z.object({
	controls: Controls,
	managedTreeHash: Sha256,
	selectedWorkerModel: z.string().min(1).optional(),
	utility: z.number().finite().positive(),
	scoring: UtilityScoring.optional(),
	criticalMisses: z.number().int().nonnegative(),
	checks: z.array(Check).min(1),
	groundTruthVersion: z.string().min(1).optional(),
	metrics: z.object({
		usage: Usage,
		costUsd: z.number().finite().nonnegative().optional(),
		wallTimeMs: z.number().int().nonnegative(),
		repairAttempts: z.number().int().nonnegative(),
		deliveredCodeBytes: z.number().int().nonnegative(),
	}),
});

function checkArmShape(
	label: "ablation" | "heldOut" | "negativeControl",
	baseline: z.infer<typeof Run>,
	arm: z.infer<typeof Run>,
	fail: (message: string) => void,
): void {
	if (JSON.stringify(baseline.controls) !== JSON.stringify(arm.controls)) {
		fail(
			`baseline and ${label} controls must match exactly; only the managed skill tree may vary`,
		);
	}
	if (baseline.managedTreeHash === arm.managedTreeHash) {
		fail(`baseline and ${label} managed tree hashes must differ`);
	}
	if (scoringKind(baseline.scoring) !== scoringKind(arm.scoring)) {
		fail(`baseline and ${label} utility must be scored the same way`);
	}
	if (baseline.metrics.usage.unit !== arm.metrics.usage.unit) {
		fail(`baseline and ${label} usage units must match`);
	}
	const wanted = new Map(baseline.checks.map((c) => [c.id, c.hidden]));
	if (
		arm.checks.length !== wanted.size ||
		arm.checks.some((c) => wanted.get(c.id) !== c.hidden)
	) {
		fail(
			`baseline and ${label} must run the same checks with the same visibility`,
		);
	}
}

function validateGroundTruthVersion(
	evidence: {
		baseline: z.infer<typeof Run>;
		candidate: z.infer<typeof Run>;
		ablation?: z.infer<typeof Run>;
		heldOut?: z.infer<typeof Run>;
		negativeControl?: z.infer<typeof Run>;
		groundTruthVersion?: string;
		evalCases?: z.infer<typeof EvalCases>;
	},
	context: z.RefinementCtx,
): void {
	const arms = [
		["baseline", evidence.baseline],
		["candidate", evidence.candidate],
		...(evidence.ablation ? [["ablation", evidence.ablation] as const] : []),
		...(evidence.heldOut ? [["heldOut", evidence.heldOut] as const] : []),
		...(evidence.negativeControl
			? [["negativeControl", evidence.negativeControl] as const]
			: []),
	] as const;

	const topVersion = evidence.groundTruthVersion;
	const hasEvalCases =
		evidence.evalCases !== undefined && evidence.evalCases.length > 0;
	const anyArmHasVersion = arms.some(
		([, run]) => run.groundTruthVersion !== undefined,
	);

	if (anyArmHasVersion || hasEvalCases || topVersion !== undefined) {
		for (const [name, run] of arms) {
			if (run.groundTruthVersion === undefined) {
				context.addIssue({
					code: z.ZodIssueCode.custom,
					message: `missing groundTruthVersion on ${name}`,
				});
			}
		}
		const versions = new Set(
			arms
				.map(([, run]) => run.groundTruthVersion)
				.filter((v) => v !== undefined),
		);
		if (topVersion !== undefined) versions.add(topVersion);
		if (versions.size > 1) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "groundTruthVersion mismatch",
			});
		}
	}
}

export const PairedEvaluationEvidence = z
	.object({
		version: z.literal(1),
		candidateId: z.string().min(1),
		intendedEffect: z.enum(["behaviour", "worker-selection"]),
		baseline: Run,
		candidate: Run,
		ablation: Run.optional(),
		heldOut: Run.optional(),
		negativeControl: Run.optional(),
		groundTruthVersion: z.string().min(1).optional(),
		evalCases: EvalCases.optional(),
		blinding: Blinding.optional(),
		hiddenChecks: z.discriminatedUnion("available", [
			z.object({ available: z.literal(true) }),
			z.object({
				available: z.literal(false),
				reason: z.string().min(1),
			}),
		]),
		mutation: z.discriminatedUnion("required", [
			z.object({
				required: z.literal(true),
				id: z.string().min(1),
				attempted: z.literal(true),
				caught: z.boolean(),
			}),
			z.object({
				required: z.literal(false),
				reason: z.string().min(1),
				attempted: z.boolean().optional(),
				caught: z.boolean().optional(),
			}),
		]),
	})
	.superRefine((evidence, context) => {
		if (
			JSON.stringify(evidence.baseline.controls) !==
			JSON.stringify(evidence.candidate.controls)
		) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"baseline and candidate controls must match exactly; only the managed skill tree may vary",
			});
		}
		if (
			evidence.baseline.managedTreeHash === evidence.candidate.managedTreeHash
		) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "baseline and candidate managed tree hashes must differ",
			});
		}
		if (
			scoringKind(evidence.baseline.scoring) !==
			scoringKind(evidence.candidate.scoring)
		) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"baseline and candidate utility must be scored the same way, both by checks or both by a judge",
			});
		}
		if (
			evidence.baseline.metrics.usage.unit !==
			evidence.candidate.metrics.usage.unit
		) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "baseline and candidate usage units must match",
			});
		}
		if (
			(evidence.baseline.metrics.costUsd === undefined) !==
			(evidence.candidate.metrics.costUsd === undefined)
		) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "cost must be recorded for both runs or neither run",
			});
		}
		const baselineChecks = new Map(
			evidence.baseline.checks.map((check) => [check.id, check]),
		);
		const candidateChecks = new Map(
			evidence.candidate.checks.map((check) => [check.id, check]),
		);
		if (
			baselineChecks.size !== evidence.baseline.checks.length ||
			candidateChecks.size !== evidence.candidate.checks.length
		) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "check ids must be unique within each run",
			});
		}
		if (
			baselineChecks.size !== candidateChecks.size ||
			[...baselineChecks].some(
				([id, check]) => candidateChecks.get(id)?.hidden !== check.hidden,
			)
		) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"baseline and candidate must run the same checks with the same visibility",
			});
		}
		if (evidence.ablation) {
			checkArmShape(
				"ablation",
				evidence.baseline,
				evidence.ablation,
				(message) => context.addIssue({ code: z.ZodIssueCode.custom, message }),
			);
		}
		if (evidence.heldOut) {
			checkArmShape("heldOut", evidence.baseline, evidence.heldOut, (message) =>
				context.addIssue({ code: z.ZodIssueCode.custom, message }),
			);
		}
		if (evidence.negativeControl) {
			checkArmShape(
				"negativeControl",
				evidence.baseline,
				evidence.negativeControl,
				(message) => context.addIssue({ code: z.ZodIssueCode.custom, message }),
			);
			if (
				evidence.negativeControl.managedTreeHash ===
				evidence.candidate.managedTreeHash
			) {
				context.addIssue({
					code: z.ZodIssueCode.custom,
					message:
						"the negative control must differ from the candidate managed tree",
				});
			}
		}
		addBlindingIssues(evidence, context);
		validateGroundTruthVersion(evidence, context);
		if (evidence.baseline.checks.some((check) => !check.passed)) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "the baseline must pass every required check",
			});
		}
		if (evidence.baseline.criticalMisses !== 0) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: "the baseline must have zero Critical misses",
			});
		}
		const hiddenCount = evidence.baseline.checks.filter(
			(check) => check.hidden,
		).length;
		if (evidence.hiddenChecks.available && hiddenCount === 0) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"hidden checks marked available require at least one hidden check",
			});
		}
		if (!evidence.hiddenChecks.available && hiddenCount > 0) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"hidden checks marked unavailable cannot include a hidden check",
			});
		}
		if (
			evidence.intendedEffect === "worker-selection" &&
			(!evidence.baseline.selectedWorkerModel ||
				!evidence.candidate.selectedWorkerModel)
		) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"worker-selection evidence must record both selected worker models",
			});
		}
	});
export type PairedEvaluationEvidence = z.infer<typeof PairedEvaluationEvidence>;

export interface HeldOutArmResult {
	relativeUtility: number;
	criticalMisses: number;
	checksPassed: number;
	checksTotal: number;
}

export interface AblationArmResult {
	relativeUtility: number;
	relativeToCandidate: number;
	criticalMisses: number;
	checksPassed: number;
	checksTotal: number;
}

export interface AblationVerdict extends AblationArmResult {
	preferred: boolean;
	reason: string;
}

export interface NegativeControlResult {
	relativeUtility: number;
	beatsBaseline: boolean;
	clearsBar: boolean;
	broken: boolean;
}

function negativeControlVerdict(
	utility: number,
	baselineUtility: number,
): NegativeControlResult {
	const relativeUtility = utility / baselineUtility;
	const beatsBaseline = utility > baselineUtility;
	const clearsBar = relativeUtility >= PAIRED_UTILITY_THRESHOLD;
	return {
		relativeUtility,
		beatsBaseline,
		clearsBar,
		broken: beatsBaseline || clearsBar,
	};
}

function negativeControlReason(verdict: NegativeControlResult): string {
	const detail = verdict.beatsBaseline
		? `beat the baseline (relative utility ${verdict.relativeUtility.toFixed(3)})`
		: `scored relative utility ${verdict.relativeUtility.toFixed(3)}, at or above ${PAIRED_UTILITY_THRESHOLD.toFixed(1)}`;
	return `negative control ${detail}; the eval is broken or gameable`;
}

export interface PairedEvaluationResult {
	candidateId: string;
	passed: boolean;
	relativeUtility: number;
	criticalMisses: number;
	checksPassed: number;
	checksTotal: number;
	mutationCaught: boolean | null;
	reasons: string[];
	ablation: AblationArmResult | null;
	heldOut: HeldOutArmResult | null;
	negativeControl: NegativeControlResult | null;
	efficiency: {
		usageUnit: "tokens" | "characters";
		inputDelta: number;
		outputDelta: number;
		costUsdDelta: number | null;
		wallTimeMsDelta: number;
		repairAttemptsDelta: number;
		deliveredCodeBytesDelta: number;
	};
}

function workerOf(run: z.infer<typeof Run>): { workerModel: string } {
	return { workerModel: run.selectedWorkerModel ?? run.controls.model };
}

export function evaluatePairedEvidence(input: unknown): PairedEvaluationResult {
	const evidence = PairedEvaluationEvidence.parse(input);
	const relativeUtility =
		evidence.candidate.utility / evidence.baseline.utility;
	const candidateChecksPassed = evidence.candidate.checks.filter(
		(check) => check.passed,
	).length;
	const reasons: string[] = [];
	for (const [arm, run] of [
		["baseline", evidence.baseline],
		["candidate", evidence.candidate],
	] as const) {
		const problem = judgeProblem(run.scoring, workerOf(run));
		if (problem) reasons.push(`${arm} utility: ${problem}`);
	}
	if (relativeUtility < PAIRED_UTILITY_THRESHOLD) {
		reasons.push(
			`relative utility ${relativeUtility.toFixed(3)} is below ${PAIRED_UTILITY_THRESHOLD.toFixed(1)}`,
		);
	}
	if (evidence.candidate.criticalMisses > 0) {
		reasons.push(
			`candidate has ${evidence.candidate.criticalMisses} Critical miss(es)`,
		);
	}
	if (candidateChecksPassed !== evidence.candidate.checks.length) {
		reasons.push(
			`candidate passed ${candidateChecksPassed}/${evidence.candidate.checks.length} required checks`,
		);
	}
	if (evidence.mutation.required && !evidence.mutation.caught) {
		reasons.push("required mutation was not caught");
	}
	let ablation: AblationArmResult | null = null;
	if (evidence.ablation) {
		const arm = evidence.ablation;
		const problem = judgeProblem(arm.scoring, workerOf(arm));
		if (problem) reasons.push(`ablation utility: ${problem}`);
		if (arm.criticalMisses > 0) {
			reasons.push(`ablation has ${arm.criticalMisses} Critical miss(es)`);
		}
		const passedChecks = arm.checks.filter((check) => check.passed).length;
		if (passedChecks !== arm.checks.length) {
			reasons.push(
				`ablation passed ${passedChecks}/${arm.checks.length} required checks`,
			);
		}
		ablation = {
			relativeUtility: arm.utility / evidence.baseline.utility,
			relativeToCandidate: arm.utility / evidence.candidate.utility,
			criticalMisses: arm.criticalMisses,
			checksPassed: passedChecks,
			checksTotal: arm.checks.length,
		};
	}
	let heldOut: HeldOutArmResult | null = null;
	if (evidence.heldOut) {
		const arm = evidence.heldOut;
		const problem = judgeProblem(arm.scoring, workerOf(arm));
		if (problem) reasons.push(`heldOut utility: ${problem}`);
		if (arm.criticalMisses > 0) {
			reasons.push(`heldOut has ${arm.criticalMisses} Critical miss(es)`);
		}
		const passedChecks = arm.checks.filter((check) => check.passed).length;
		if (passedChecks !== arm.checks.length) {
			reasons.push(
				`heldOut passed ${passedChecks}/${arm.checks.length} required checks`,
			);
		}
		const heldOutRelative = arm.utility / evidence.baseline.utility;
		if (heldOutRelative < PAIRED_UTILITY_THRESHOLD) {
			reasons.push(
				`heldOut relative utility ${heldOutRelative.toFixed(3)} is below ${PAIRED_UTILITY_THRESHOLD.toFixed(1)}`,
			);
		}
		heldOut = {
			relativeUtility: heldOutRelative,
			criticalMisses: arm.criticalMisses,
			checksPassed: passedChecks,
			checksTotal: arm.checks.length,
		};
	}
	let negativeControl: NegativeControlResult | null = null;
	if (evidence.negativeControl) {
		const arm = evidence.negativeControl;
		const problem = judgeProblem(arm.scoring, workerOf(arm));
		if (problem) reasons.push(`negative control utility: ${problem}`);
		negativeControl = negativeControlVerdict(
			arm.utility,
			evidence.baseline.utility,
		);
		if (negativeControl.broken) {
			reasons.push(negativeControlReason(negativeControl));
		}
	}
	const baselineUsage = evidence.baseline.metrics.usage;
	const candidateUsage = evidence.candidate.metrics.usage;
	return {
		candidateId: evidence.candidateId,
		passed: reasons.length === 0,
		ablation,
		heldOut,
		negativeControl,
		relativeUtility,
		criticalMisses: evidence.candidate.criticalMisses,
		checksPassed: candidateChecksPassed,
		checksTotal: evidence.candidate.checks.length,
		mutationCaught: evidence.mutation.required
			? evidence.mutation.caught
			: null,
		reasons,
		efficiency: {
			usageUnit: baselineUsage.unit,
			inputDelta: candidateUsage.input - baselineUsage.input,
			outputDelta: candidateUsage.output - baselineUsage.output,
			costUsdDelta:
				evidence.baseline.metrics.costUsd === undefined ||
				evidence.candidate.metrics.costUsd === undefined
					? null
					: evidence.candidate.metrics.costUsd -
						evidence.baseline.metrics.costUsd,
			wallTimeMsDelta:
				evidence.candidate.metrics.wallTimeMs -
				evidence.baseline.metrics.wallTimeMs,
			repairAttemptsDelta:
				evidence.candidate.metrics.repairAttempts -
				evidence.baseline.metrics.repairAttempts,
			deliveredCodeBytesDelta:
				evidence.candidate.metrics.deliveredCodeBytes -
				evidence.baseline.metrics.deliveredCodeBytes,
		},
	};
}

export const PAIRED_RUNS_PER_ARM = 3;
export const PAIRED_MAX_RUNS_PER_ARM = 5;
export const PAIRED_CLOSE_MARGIN = 0.05;

export const PairOrder = z.enum(["baseline-first", "candidate-first"]);

// Pair i runs baseline first when i is even, so neither arm always runs on a
// warm or a cold machine.
export function expectedOrder(index: number): z.infer<typeof PairOrder> {
	return index % 2 === 0 ? "baseline-first" : "candidate-first";
}

export const RepeatedPairedEvidence = z
	.object({
		version: z.literal(2),
		candidateId: z.string().min(1),
		intendedEffect: z.enum(["behaviour", "worker-selection"]),
		hiddenChecks: PairedEvaluationEvidence.innerType().shape.hiddenChecks,
		mutation: PairedEvaluationEvidence.innerType().shape.mutation,
		groundTruthVersion: z.string().min(1).optional(),
		evalCases: EvalCases.optional(),
		blinding: Blinding.optional(),
		pairwiseJudgments: PairwiseJudgments.optional(),
		pairs: z
			.array(
				z.object({
					order: PairOrder,
					baseline: Run,
					candidate: Run,
					ablation: Run.optional(),
					heldOut: Run.optional(),
					negativeControl: Run.optional(),
				}),
			)
			.refine(
				(pairs) =>
					pairs.length === PAIRED_RUNS_PER_ARM ||
					pairs.length === PAIRED_MAX_RUNS_PER_ARM,
				`a paired evaluation has ${PAIRED_RUNS_PER_ARM} runs per arm, or ${PAIRED_MAX_RUNS_PER_ARM} after a close call`,
			),
	})
	.superRefine((evidence, context) => {
		const first = evidence.pairs[0];
		const withAblation = evidence.pairs.filter((pair) => pair.ablation).length;
		if (withAblation !== 0 && withAblation !== evidence.pairs.length) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"the ablation arm needs the same number of runs as every other arm",
			});
		}
		const withHeldOut = evidence.pairs.filter((pair) => pair.heldOut).length;
		if (withHeldOut !== 0 && withHeldOut !== evidence.pairs.length) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"the heldOut arm needs the same number of runs as every other arm",
			});
		}
		const withNegativeControl = evidence.pairs.filter(
			(pair) => pair.negativeControl,
		).length;
		if (
			withNegativeControl !== 0 &&
			withNegativeControl !== evidence.pairs.length
		) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"the negativeControl arm needs the same number of runs as every other arm",
			});
		}
		addBlindingIssues(evidence, context);
		evidence.pairs.forEach((pair, index) => {
			if (pair.order !== expectedOrder(index)) {
				context.addIssue({
					code: z.ZodIssueCode.custom,
					message: `run ${index + 1} must be ${expectedOrder(index)}; the arms alternate`,
				});
			}
			if (!first || index === 0) return;
			if (
				JSON.stringify(pair.baseline.controls) !==
				JSON.stringify(first.baseline.controls)
			) {
				context.addIssue({
					code: z.ZodIssueCode.custom,
					message: `run ${index + 1} controls differ from run 1`,
				});
			}
			for (const arm of [
				"baseline",
				"candidate",
				"ablation",
				"heldOut",
				"negativeControl",
			] as const) {
				const run = pair[arm];
				const firstRun = first[arm];
				if (
					run &&
					firstRun &&
					run.managedTreeHash !== firstRun.managedTreeHash
				) {
					context.addIssue({
						code: z.ZodIssueCode.custom,
						message: `run ${index + 1} ${arm} managed tree differs from run 1`,
					});
				}
			}
		});
	});
export type RepeatedPairedEvidence = z.infer<typeof RepeatedPairedEvidence>;

export function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? (sorted[middle] as number)
		: ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

// One-sided sign test: the chance of at least `wins` of `n` pairs clearing the
// bar if each were a coin flip. Diagnostic only; 3 to 5 pairs cannot reach
// conventional significance.
export function signTestP(wins: number, n: number): number {
	let total = 0;
	for (let k = wins; k <= n; k += 1) {
		let ways = 1;
		for (let i = 0; i < k; i += 1) ways = (ways * (n - i)) / (i + 1);
		total += ways;
	}
	return total / 2 ** n;
}

export const PAIRWISE_VERBOSITY_RATIO = 1.5;

export interface PairwiseSummary {
	judgments: number;
	baselineWins: number;
	candidateWins: number;
	ties: number;
	orderFlipTies: string[];
	medianCandidateLengthRatio: number | null;
	verbosityBiasWarning: string | null;
}

// A preference that changes when the answers swap places is position bias, not
// a preference, so a flipped pair is a tie and never a candidate win. Wins
// that arrive with a large length inflation are flagged as verbosity bias.
export function resolvePairwiseJudgments(
	judgments: PairwiseJudgment[],
): PairwiseSummary {
	const summary: PairwiseSummary = {
		judgments: judgments.length,
		baselineWins: 0,
		candidateWins: 0,
		ties: 0,
		orderFlipTies: [],
		medianCandidateLengthRatio: null,
		verbosityBiasWarning: null,
	};
	const winRatios: number[] = [];
	for (const judgment of judgments) {
		if (judgment.orderABWinner !== judgment.orderBAWinner) {
			summary.ties += 1;
			summary.orderFlipTies.push(judgment.caseId);
			continue;
		}
		if (judgment.orderABWinner === "baseline") summary.baselineWins += 1;
		else if (judgment.orderABWinner === "tie") summary.ties += 1;
		else {
			summary.candidateWins += 1;
			if (
				judgment.baselineChars !== undefined &&
				judgment.candidateChars !== undefined
			) {
				winRatios.push(judgment.candidateChars / judgment.baselineChars);
			}
		}
	}
	if (winRatios.length > 0) {
		const ratio = median(winRatios);
		summary.medianCandidateLengthRatio = ratio;
		if (ratio >= PAIRWISE_VERBOSITY_RATIO - 1e-9) {
			summary.verbosityBiasWarning = `verbosity bias: candidate wins are ${ratio.toFixed(2)}x the baseline length (median over ${winRatios.length} win(s)), at or above ${PAIRWISE_VERBOSITY_RATIO.toFixed(1)}x; a length-controlled judgment is needed`;
		}
	}
	return summary;
}

export interface HeldOutVerdict {
	relativeUtility: number;
	criticalMisses: number;
	checksPassed: number;
	checksTotal: number;
	passed: boolean;
	reasons: string[];
}

export interface RepeatedPairedResult {
	candidateId: string;
	decision: "pass" | "fail" | "extend";
	passed: boolean;
	runsPerArm: number;
	extendToRunsPerArm: number | null;
	relativeUtility: number;
	pairsClearingBar: number;
	signTestP: number;
	criticalMisses: number;
	reasons: string[];
	ablation: AblationVerdict | null;
	heldOut: HeldOutVerdict | null;
	negativeControl: NegativeControlResult | null;
	pairwise: PairwiseSummary | null;
	efficiency: PairedEvaluationResult["efficiency"];
	pairs: {
		order: z.infer<typeof PairOrder>;
		relativeUtility: number;
		passed: boolean;
	}[];
}

function judgeAblation(
	evidence: RepeatedPairedEvidence,
	results: PairedEvaluationResult[],
	decision: RepeatedPairedResult["decision"],
): AblationVerdict | null {
	const arms = evidence.pairs.flatMap((pair) =>
		pair.ablation ? [pair.ablation] : [],
	);
	if (arms.length === 0) return null;
	const baselineMedian = median(evidence.pairs.map((p) => p.baseline.utility));
	const candidateMedian = median(
		evidence.pairs.map((p) => p.candidate.utility),
	);
	const ablationMedian = median(arms.map((arm) => arm.utility));
	const relativeUtility = ablationMedian / baselineMedian;
	const relativeToCandidate = ablationMedian / candidateMedian;
	const verdict = {
		relativeUtility,
		relativeToCandidate,
		criticalMisses: Math.max(
			...results.map((r) => r.ablation?.criticalMisses ?? 0),
		),
		checksPassed: Math.min(
			...results.map((r) => r.ablation?.checksPassed ?? 0),
		),
		checksTotal: results[0]?.ablation?.checksTotal ?? 0,
	};
	const gatesFailed = results.some((result) =>
		result.reasons.some((reason) => reason.startsWith("ablation ")),
	);
	if (gatesFailed) {
		return {
			...verdict,
			preferred: false,
			reason: "ablation failed a hard gate",
		};
	}
	if (decision !== "pass") {
		return {
			...verdict,
			preferred: false,
			reason: `candidate evaluation is ${decision}; ablation is not preferred`,
		};
	}
	if (relativeUtility < PAIRED_UTILITY_THRESHOLD) {
		return {
			...verdict,
			preferred: false,
			reason: `ablation relative utility ${relativeUtility.toFixed(3)} is below ${PAIRED_UTILITY_THRESHOLD.toFixed(1)}`,
		};
	}
	// Epsilon keeps a ratio exactly one margin below the candidate a tie.
	if (relativeToCandidate < 1 - PAIRED_CLOSE_MARGIN - 1e-9) {
		return {
			...verdict,
			preferred: false,
			reason: `ablation utility ${relativeToCandidate.toFixed(3)} of the candidate is below the ${PAIRED_CLOSE_MARGIN} margin`,
		};
	}
	return {
		...verdict,
		preferred: true,
		reason:
			relativeToCandidate > 1
				? "ablation beat the candidate with every hard gate passing"
				: "ablation tied the candidate within the margin with every hard gate passing",
	};
}

function judgeHeldOut(
	evidence: RepeatedPairedEvidence,
	results: PairedEvaluationResult[],
): HeldOutVerdict | null {
	const arms = evidence.pairs.flatMap((pair) =>
		pair.heldOut ? [pair.heldOut] : [],
	);
	if (arms.length === 0) return null;
	const reasons: string[] = [];
	const baselineMedian = median(evidence.pairs.map((p) => p.baseline.utility));
	const heldOutMedian = median(arms.map((arm) => arm.utility));
	const relativeUtility = heldOutMedian / baselineMedian;
	if (relativeUtility < PAIRED_UTILITY_THRESHOLD) {
		reasons.push(
			`heldOut relative utility ${relativeUtility.toFixed(3)} is below ${PAIRED_UTILITY_THRESHOLD.toFixed(1)}`,
		);
	}
	const maxCritical = Math.max(
		...results.map((r) => r.heldOut?.criticalMisses ?? 0),
	);
	if (maxCritical > 0) {
		reasons.push(`heldOut has ${maxCritical} Critical miss(es)`);
	}
	const minPassed = Math.min(
		...results.map((r) => r.heldOut?.checksPassed ?? 0),
	);
	const totalChecks = results[0]?.heldOut?.checksTotal ?? 0;
	if (minPassed < totalChecks) {
		reasons.push(`heldOut passed ${minPassed}/${totalChecks} required checks`);
	}
	for (const result of results) {
		if (result.heldOut) {
			for (const r of result.reasons) {
				if (r.startsWith("heldOut ") && !reasons.includes(r)) {
					reasons.push(r);
				}
			}
		}
	}
	return {
		relativeUtility,
		criticalMisses: maxCritical,
		checksPassed: minPassed,
		checksTotal: totalChecks,
		passed: reasons.length === 0,
		reasons,
	};
}

const UTILITY_REASON = /^(?:relative utility |heldOut )/;

export function evaluateRepeatedPairs(input: unknown): RepeatedPairedResult {
	const evidence = RepeatedPairedEvidence.parse(input);
	const results = evidence.pairs.map((pair) =>
		evaluatePairedEvidence({
			version: 1,
			candidateId: evidence.candidateId,
			intendedEffect: evidence.intendedEffect,
			baseline: pair.baseline,
			candidate: pair.candidate,
			ablation: pair.ablation,
			heldOut: pair.heldOut,
			negativeControl: pair.negativeControl,
			groundTruthVersion: evidence.groundTruthVersion,
			evalCases: evidence.evalCases,
			blinding: evidence.blinding,
			hiddenChecks: evidence.hiddenChecks,
			mutation: evidence.mutation,
		}),
	);
	const n = results.length;
	const relativeUtility =
		median(evidence.pairs.map((pair) => pair.candidate.utility)) /
		median(evidence.pairs.map((pair) => pair.baseline.utility));
	const pairsClearingBar = results.filter(
		(result) => result.relativeUtility >= PAIRED_UTILITY_THRESHOLD,
	).length;
	const reasons = [
		...new Set(
			results.flatMap((result, index) =>
				result.reasons
					.filter((reason) => !UTILITY_REASON.test(reason))
					.map((reason) => `run ${index + 1}: ${reason}`),
			),
		),
	];
	const negativeControls = evidence.pairs.flatMap((pair) =>
		pair.negativeControl ? [pair.negativeControl] : [],
	);
	let negativeControl: NegativeControlResult | null = null;
	if (negativeControls.length > 0) {
		negativeControl = negativeControlVerdict(
			median(negativeControls.map((arm) => arm.utility)),
			median(evidence.pairs.map((pair) => pair.baseline.utility)),
		);
		if (negativeControl.broken) {
			reasons.push(negativeControlReason(negativeControl));
		}
	}
	const pairwise = evidence.pairwiseJudgments
		? resolvePairwiseJudgments(evidence.pairwiseJudgments)
		: null;
	if (pairwise?.verbosityBiasWarning) {
		reasons.push(pairwise.verbosityBiasWarning);
	}
	const medianClears = relativeUtility >= PAIRED_UTILITY_THRESHOLD;
	const majorityClears = pairsClearingBar * 2 > n;
	// The epsilon keeps a ratio exactly one margin from the bar clear despite
	// floating-point subtraction.
	const close =
		Math.abs(relativeUtility - PAIRED_UTILITY_THRESHOLD) <
			PAIRED_CLOSE_MARGIN - 1e-9 || medianClears !== majorityClears;
	let decision: RepeatedPairedResult["decision"];
	if (reasons.length > 0) {
		decision = "fail";
	} else if (close && n < PAIRED_MAX_RUNS_PER_ARM) {
		decision = "extend";
	} else if (medianClears && majorityClears) {
		decision = "pass";
	} else {
		decision = "fail";
		if (!medianClears) {
			reasons.push(
				`median relative utility ${relativeUtility.toFixed(3)} is below ${PAIRED_UTILITY_THRESHOLD.toFixed(1)}`,
			);
		}
		if (!majorityClears) {
			reasons.push(
				`only ${pairsClearingBar} of ${n} runs cleared ${PAIRED_UTILITY_THRESHOLD.toFixed(1)}`,
			);
		}
	}
	const ablation = judgeAblation(evidence, results, decision);
	const heldOutVerdict = judgeHeldOut(evidence, results);
	if (heldOutVerdict && !heldOutVerdict.passed) {
		for (const r of heldOutVerdict.reasons) {
			if (!reasons.includes(r)) reasons.push(r);
		}
		if (decision === "pass" || decision === "extend") decision = "fail";
	}
	const medianOf = (pick: (result: PairedEvaluationResult) => number) =>
		median(results.map(pick));
	const costs = results.map((result) => result.efficiency.costUsdDelta);
	return {
		candidateId: evidence.candidateId,
		decision,
		passed: decision === "pass",
		runsPerArm: n,
		extendToRunsPerArm: decision === "extend" ? PAIRED_MAX_RUNS_PER_ARM : null,
		relativeUtility,
		pairsClearingBar,
		signTestP: signTestP(pairsClearingBar, n),
		criticalMisses: Math.max(...results.map((result) => result.criticalMisses)),
		reasons,
		ablation,
		heldOut: heldOutVerdict,
		negativeControl,
		pairwise,
		efficiency: {
			usageUnit: results[0]?.efficiency.usageUnit ?? "tokens",
			inputDelta: medianOf((result) => result.efficiency.inputDelta),
			outputDelta: medianOf((result) => result.efficiency.outputDelta),
			costUsdDelta: costs.every((cost) => cost !== null)
				? median(costs as number[])
				: null,
			wallTimeMsDelta: medianOf((result) => result.efficiency.wallTimeMsDelta),
			repairAttemptsDelta: medianOf(
				(result) => result.efficiency.repairAttemptsDelta,
			),
			deliveredCodeBytesDelta: medianOf(
				(result) => result.efficiency.deliveredCodeBytesDelta,
			),
		},
		pairs: results.map((result, index) => ({
			order: evidence.pairs[index]?.order ?? expectedOrder(index),
			relativeUtility: result.relativeUtility,
			passed: result.relativeUtility >= PAIRED_UTILITY_THRESHOLD,
		})),
	};
}

if (import.meta.main) {
	const evidenceFile = process.argv[2];
	const resultFile = process.argv[3];
	if (!evidenceFile) {
		console.error(
			"usage: paired-evaluation <paired-evidence.json> [paired-result.json]",
		);
		process.exit(2);
	}
	try {
		const input = await Bun.file(evidenceFile).json();
		if (input?.version !== 2) {
			throw new Error(
				`a paired evaluation needs version 2 evidence with ${PAIRED_RUNS_PER_ARM} runs per arm; one run per arm is not evidence`,
			);
		}
		const result = evaluateRepeatedPairs(input);
		const output = `${JSON.stringify(result, null, 2)}\n`;
		if (resultFile) await Bun.write(resultFile, output);
		else process.stdout.write(output);
		if (result.decision === "extend") process.exit(3);
		if (!result.passed) process.exit(1);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
