import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, win32 } from "node:path";
import { z } from "zod";
import { assertBlindingHygiene } from "./blinding-hygiene";
import { UtilityScoring, judgeSeparationProblem } from "./judge-self-test";
import {
	type Blinding,
	type EvalCase,
	PairOrder,
	PairedEvaluationEvidence,
	PairwiseJudgment,
	RepeatedPairedEvidence,
} from "./paired-evaluation";
import { Usage } from "./routing-observation";

const Check = z.object({
	id: z.string().min(1),
	hidden: z.boolean(),
	passed: z.boolean(),
});

const RunResult = z.object({
	utility: z.number().finite().positive(),
	scoring: UtilityScoring.optional(),
	criticalMisses: z.number().int().nonnegative(),
	repairAttempts: z.number().int().nonnegative(),
	checks: z.array(Check).min(1),
	selectedWorkerModel: z.string().min(1).optional(),
	groundTruthVersion: z.string().min(1).optional(),
});

const RunArtifacts = z.object({
	managedTree: z.string().min(1),
	usage: z.string().min(1),
	result: z.string().min(1),
	outputs: z.array(z.string().min(1)).min(1),
});

const EvalCaseSchema = z.object({
	id: z.string().min(1),
	rationale: z.string().min(1),
});

const EvalCasesSchema = z
	.array(EvalCaseSchema)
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

const PlanBlinding = z
	.object({
		judgePrompts: z.array(z.string()).optional(),
		judgePromptFiles: z.array(z.string().min(1)).optional(),
		caseLabels: z.array(z.string()).optional(),
		artifactLabels: z.array(z.string()).optional(),
	})
	.strict();

const PlanShared = {
	strictHygiene: z.boolean().optional(),
	blinding: PlanBlinding.optional(),
	candidateId: z.string().min(1),
	intendedEffect: z.enum(["behaviour", "worker-selection"]),
	model: z.string().min(1),
	timeoutMs: z.number().int().positive(),
	controllerModel: z.string().min(1).optional(),
	groundTruthVersion: z.string().min(1).optional(),
	evalCases: EvalCasesSchema.optional(),
	fixed: z.object({
		taskFixture: z.string().min(1),
		environment: z.string().min(1),
		allowedContext: z.array(z.string().min(1)).min(1),
		tools: z.string().min(1),
		outputContract: z.string().min(1),
		modelInventory: z.string().min(1).optional(),
	}),
	hiddenChecks: z.discriminatedUnion("available", [
		z.object({ available: z.literal(true) }),
		z.object({ available: z.literal(false), reason: z.string().min(1) }),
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
};

export const PairedEvidencePlan = z.object({
	version: z.literal(1),
	...PlanShared,
	baseline: RunArtifacts,
	candidate: RunArtifacts,
	negativeControl: RunArtifacts.optional(),
});
export type PairedEvidencePlan = z.infer<typeof PairedEvidencePlan>;

export const RepeatedPairedEvidencePlan = z.object({
	version: z.literal(2),
	...PlanShared,
	pairwiseJudgments: z.array(PairwiseJudgment).min(1).optional(),
	pairs: z
		.array(
			z.object({
				order: PairOrder,
				baseline: RunArtifacts,
				candidate: RunArtifacts,
				ablation: RunArtifacts.optional(),
				heldOut: RunArtifacts.optional(),
				negativeControl: RunArtifacts.optional(),
			}),
		)
		.min(1),
});
export type RepeatedPairedEvidencePlan = z.infer<
	typeof RepeatedPairedEvidencePlan
>;

async function filesUnder(path: string): Promise<string[]> {
	const info = await lstat(path);
	if (info.isSymbolicLink())
		throw new Error(`refusing symlink artifact: ${path}`);
	if (info.isFile()) return [path];
	if (!info.isDirectory())
		throw new Error(`artifact is not a file or directory: ${path}`);
	const entries = await readdir(path, { withFileTypes: true });
	const nested: string[] = [];
	for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
		nested.push(...(await filesUnder(resolve(path, entry.name))));
	}
	return nested;
}

export async function hashArtifacts(paths: string[]): Promise<string> {
	const hash = createHash("sha256");
	for (let index = 0; index < paths.length; index += 1) {
		const root = paths[index];
		if (!root) continue;
		for (const file of await filesUnder(root)) {
			hash.update(`${index}:${relative(root, file).replaceAll("\\", "/")}\0`);
			hash.update(await readFile(file));
			hash.update("\0");
		}
	}
	return hash.digest("hex");
}

function assertRelativeArtifactPath(path: string): void {
	if (
		isAbsolute(path) ||
		win32.isAbsolute(path) ||
		path.split(/[\\/]/).includes("..")
	) {
		throw new Error(
			`artifact path must stay below the plan directory: ${path}`,
		);
	}
}

async function resolvePaths(base: string, paths: string[]): Promise<string[]> {
	const baseReal = await realpath(base);
	return Promise.all(
		paths.map(async (path) => {
			assertRelativeArtifactPath(path);
			const unresolved = resolve(baseReal, path);
			if ((await lstat(unresolved)).isSymbolicLink()) {
				throw new Error(`refusing symlink artifact: ${unresolved}`);
			}
			const candidate = await realpath(unresolved);
			const fromBase = relative(baseReal, candidate);
			if (
				fromBase.length === 0 ||
				fromBase === ".." ||
				fromBase.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
				isAbsolute(fromBase)
			) {
				throw new Error(
					`artifact path must stay below the plan directory: ${path}`,
				);
			}
			return candidate;
		}),
	);
}

function comparableUsage(input: z.infer<typeof Usage>) {
	if (
		input.source === "tokens" &&
		input.inputTokens !== undefined &&
		input.outputTokens !== undefined
	) {
		return {
			unit: "tokens" as const,
			input: input.inputTokens,
			output: input.outputTokens,
		};
	}
	if (
		input.source === "characters" &&
		input.inputChars !== undefined &&
		input.outputChars !== undefined
	) {
		return {
			unit: "characters" as const,
			input: input.inputChars,
			output: input.outputChars,
		};
	}
	throw new Error(
		"captured usage must contain both input and output tokens, or both character counts",
	);
}

async function outputBytes(paths: string[]): Promise<number> {
	let total = 0;
	for (const root of paths) {
		for (const file of await filesUnder(root)) {
			total += (await lstat(file)).size;
		}
	}
	return total;
}

// A judge-scored run must name its judge so separation can be checked. Under
// strictHygiene, or once any vendor field is configured, a judge from the
// worker's family is refused here, before the evidence is written.
function hygienicScoring(
	plan: { model: string; strictHygiene?: boolean },
	scoring: z.infer<typeof UtilityScoring> | undefined,
	selectedWorkerModel: string | undefined,
): z.infer<typeof UtilityScoring> | undefined {
	if (!scoring || scoring.scoredBy !== "judge") return scoring;
	const configured =
		plan.strictHygiene === true ||
		scoring.requireCrossVendorJudge === true ||
		scoring.judgeModel !== undefined ||
		scoring.workerModel !== undefined ||
		scoring.judgeVendor !== undefined ||
		scoring.workerVendor !== undefined;
	if (!configured) return scoring;
	if (scoring.judgeModel === undefined && scoring.judgeVendor === undefined) {
		throw new Error(
			"a judge-scored run must record judgeModel (or judgeVendor) so judge separation can be checked; pick a judge from another family with `model-catalogue.ts second-family`",
		);
	}
	const workerModel =
		scoring.workerModel ??
		(scoring.workerVendor === undefined
			? (selectedWorkerModel ?? plan.model)
			: undefined);
	const strict = {
		...scoring,
		...(workerModel === undefined ? {} : { workerModel }),
		requireCrossVendorJudge: true,
	};
	const problem = judgeSeparationProblem(strict);
	if (problem) throw new Error(problem);
	return strict;
}

async function buildBlinding(
	plan: { blinding?: z.infer<typeof PlanBlinding>; evalCases?: EvalCase[] },
	planDirectory: string,
): Promise<Blinding | undefined> {
	if (plan.evalCases) {
		assertBlindingHygiene(
			plan.evalCases.map((c) => c.id),
			"evalCases ids",
		);
	}
	if (!plan.blinding) return undefined;
	const base = resolve(planDirectory);
	const fromFiles: string[] = [];
	for (const path of await resolvePaths(
		base,
		plan.blinding.judgePromptFiles ?? [],
	)) {
		fromFiles.push(await readFile(path, "utf8"));
	}
	const blinding: Blinding = {
		...(plan.blinding.judgePrompts || fromFiles.length > 0
			? { judgePrompts: [...(plan.blinding.judgePrompts ?? []), ...fromFiles] }
			: {}),
		...(plan.blinding.caseLabels
			? { caseLabels: plan.blinding.caseLabels }
			: {}),
		...(plan.blinding.artifactLabels
			? { artifactLabels: plan.blinding.artifactLabels }
			: {}),
	};
	assertBlindingHygiene(blinding);
	return blinding;
}

function assertStrictBlinding(
	plan: { strictHygiene?: boolean },
	runs: { scoring?: z.infer<typeof UtilityScoring> }[],
	blinding: Blinding | undefined,
): void {
	if (
		plan.strictHygiene &&
		!blinding &&
		runs.some((run) => run.scoring?.scoredBy === "judge")
	) {
		throw new Error(
			"strictHygiene needs a blinding section recording the judge-facing prompts and case labels",
		);
	}
}

async function runBuilder(
	plan: PairedEvidencePlan | RepeatedPairedEvidencePlan,
	planDirectory: string,
) {
	const base = resolve(planDirectory);
	const fixed = plan.fixed;
	const controls = {
		taskFixtureHash: await hashArtifacts(
			await resolvePaths(base, [fixed.taskFixture]),
		),
		model: plan.model,
		environmentHash: await hashArtifacts(
			await resolvePaths(base, [fixed.environment]),
		),
		allowedContextHash: await hashArtifacts(
			await resolvePaths(base, fixed.allowedContext),
		),
		toolsHash: await hashArtifacts(await resolvePaths(base, [fixed.tools])),
		outputContractHash: await hashArtifacts(
			await resolvePaths(base, [fixed.outputContract]),
		),
		timeoutMs: plan.timeoutMs,
		...(plan.controllerModel ? { controllerModel: plan.controllerModel } : {}),
		...(fixed.modelInventory
			? {
					modelInventoryHash: await hashArtifacts(
						await resolvePaths(base, [fixed.modelInventory]),
					),
				}
			: {}),
	};

	const buildRun = async (artifacts: z.infer<typeof RunArtifacts>) => {
		const [usagePath] = await resolvePaths(base, [artifacts.usage]);
		const [resultPath] = await resolvePaths(base, [artifacts.result]);
		const [managedTreePath] = await resolvePaths(base, [artifacts.managedTree]);
		if (!usagePath || !resultPath || !managedTreePath) {
			throw new Error("run artifacts are incomplete");
		}
		const usage = Usage.parse(JSON.parse(await readFile(usagePath, "utf8")));
		if (usage.wallTimeMs === undefined) {
			throw new Error("captured usage must include wall time");
		}
		const result = RunResult.parse(
			JSON.parse(await readFile(resultPath, "utf8")),
		);
		const outputs = await resolvePaths(base, artifacts.outputs);
		const scoring = hygienicScoring(
			plan,
			result.scoring,
			result.selectedWorkerModel,
		);
		return {
			controls,
			managedTreeHash: await hashArtifacts([managedTreePath]),
			...(result.selectedWorkerModel
				? { selectedWorkerModel: result.selectedWorkerModel }
				: {}),
			utility: result.utility,
			...(scoring ? { scoring } : {}),
			criticalMisses: result.criticalMisses,
			checks: result.checks,
			...(result.groundTruthVersion
				? { groundTruthVersion: result.groundTruthVersion }
				: {}),
			metrics: {
				usage: comparableUsage(usage),
				...(usage.costUsd !== undefined ? { costUsd: usage.costUsd } : {}),
				wallTimeMs: usage.wallTimeMs,
				repairAttempts: result.repairAttempts,
				deliveredCodeBytes: await outputBytes(outputs),
			},
		};
	};

	return buildRun;
}

export async function generatePairedEvidence(
	input: unknown,
	planDirectory: string,
) {
	const plan = PairedEvidencePlan.parse(input);
	const blinding = await buildBlinding(plan, planDirectory);
	const buildRun = await runBuilder(plan, planDirectory);
	const baseline = await buildRun(plan.baseline);
	const candidate = await buildRun(plan.candidate);
	const negativeControl = plan.negativeControl
		? await buildRun(plan.negativeControl)
		: undefined;
	assertStrictBlinding(
		plan,
		[baseline, candidate, ...(negativeControl ? [negativeControl] : [])],
		blinding,
	);
	return PairedEvaluationEvidence.parse({
		version: 1,
		candidateId: plan.candidateId,
		intendedEffect: plan.intendedEffect,
		baseline,
		candidate,
		...(negativeControl ? { negativeControl } : {}),
		...(blinding ? { blinding } : {}),
		...(plan.groundTruthVersion
			? { groundTruthVersion: plan.groundTruthVersion }
			: {}),
		...(plan.evalCases ? { evalCases: plan.evalCases } : {}),
		hiddenChecks: plan.hiddenChecks,
		mutation: plan.mutation,
	});
}

export async function generateRepeatedPairedEvidence(
	input: unknown,
	planDirectory: string,
) {
	const plan = RepeatedPairedEvidencePlan.parse(input);
	const blinding = await buildBlinding(plan, planDirectory);
	const buildRun = await runBuilder(plan, planDirectory);
	const pairs = [];
	for (const pair of plan.pairs) {
		pairs.push({
			order: pair.order,
			baseline: await buildRun(pair.baseline),
			candidate: await buildRun(pair.candidate),
			...(pair.ablation ? { ablation: await buildRun(pair.ablation) } : {}),
			...(pair.heldOut ? { heldOut: await buildRun(pair.heldOut) } : {}),
			...(pair.negativeControl
				? { negativeControl: await buildRun(pair.negativeControl) }
				: {}),
		});
	}
	assertStrictBlinding(
		plan,
		pairs.flatMap((pair) => [pair.baseline, pair.candidate]),
		blinding,
	);
	return RepeatedPairedEvidence.parse({
		version: 2,
		candidateId: plan.candidateId,
		intendedEffect: plan.intendedEffect,
		hiddenChecks: plan.hiddenChecks,
		mutation: plan.mutation,
		...(plan.groundTruthVersion
			? { groundTruthVersion: plan.groundTruthVersion }
			: {}),
		...(plan.evalCases ? { evalCases: plan.evalCases } : {}),
		...(blinding ? { blinding } : {}),
		...(plan.pairwiseJudgments
			? { pairwiseJudgments: plan.pairwiseJudgments }
			: {}),
		pairs,
	});
}

if (import.meta.main) {
	const [planFile, evidenceFile] = process.argv.slice(2);
	if (!planFile || !evidenceFile) {
		console.error(
			"usage: generate-paired-evidence <paired-plan.json> <paired-evidence.json>",
		);
		process.exit(2);
	}
	try {
		const input = await Bun.file(planFile).json();
		const generate =
			input?.version === 2
				? generateRepeatedPairedEvidence
				: generatePairedEvidence;
		const evidence = await generate(input, dirname(resolve(planFile)));
		await Bun.write(evidenceFile, `${JSON.stringify(evidence, null, 2)}\n`);
		console.log(JSON.stringify({ evidence: resolve(evidenceFile) }));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
