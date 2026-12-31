import { readFileSync } from "node:fs";
import { z } from "zod";
import { CATALOGUE_PATH, ModelCatalogue, familyOf } from "./model-catalogue";

// How a utility score was produced. A model asked for its opinion is only
// trusted once it has shown it can tell a known-good output from a known-bad
// one on the same task.
export const JudgeSelfTest = z
	.object({
		model: z.string().min(1),
		goodReference: z.string().min(1),
		badReference: z.string().min(1),
		goodScore: z.number().finite(),
		badScore: z.number().finite(),
	})
	.strict();
export type JudgeSelfTest = z.infer<typeof JudgeSelfTest>;

export const UtilityScoring = z.discriminatedUnion("scoredBy", [
	z.object({ scoredBy: z.literal("checks") }).strict(),
	z
		.object({
			scoredBy: z.literal("judge"),
			selfTest: JudgeSelfTest,
			workerModel: z.string().min(1).optional(),
			judgeModel: z.string().min(1).optional(),
			workerVendor: z.string().min(1).optional(),
			judgeVendor: z.string().min(1).optional(),
			requireCrossVendorJudge: z.boolean().optional(),
		})
		.strict(),
]);
export type UtilityScoring = z.infer<typeof UtilityScoring>;

export function scoringKind(
	scoring: UtilityScoring | undefined,
): "checks" | "judge" {
	return scoring?.scoredBy ?? "checks";
}

// Why a score must be refused, or undefined when it may count.
export function judgeSelfTestProblem(
	scoring: UtilityScoring | undefined,
): string | undefined {
	if (!scoring || scoring.scoredBy === "checks") return undefined;
	const test = scoring.selfTest;
	if (test.goodReference === test.badReference) {
		return `the judge ${test.model} was self-tested on the same reference twice, so its scores are refused`;
	}
	if (test.goodScore <= test.badScore) {
		return `the judge ${test.model} scored the known-bad reference ${test.badReference} (${test.badScore}) at or above the known-good reference ${test.goodReference} (${test.goodScore}), so its scores are refused`;
	}
	return undefined;
}

let catalogueCache: ModelCatalogue | undefined;

function loadCatalogue(): ModelCatalogue {
	catalogueCache ??= ModelCatalogue.parse(
		JSON.parse(readFileSync(CATALOGUE_PATH, "utf8")),
	);
	return catalogueCache;
}

// The family the catalogue records for a model slug, in any tier.
export function vendorOfModel(model: string): string | undefined {
	const catalogue = loadCatalogue();
	for (const tier of ["frontier", "standard", "fast"] as const) {
		const family = familyOf(catalogue, tier, model);
		if (family) return family;
	}
	return undefined;
}

export interface JudgeSeparationOptions {
	// The model that produced the scored output, when the run records it.
	workerModel?: string;
}

const PICK_SECOND_FAMILY =
	"pick a judge from another family with `model-catalogue.ts second-family`";

// A judge from the worker's own family shares its training and blind spots, so
// its preference for the worker's output is not independent evidence. Applies
// when the scoring names a judge or worker model or vendor, or asks for
// separation explicitly; older judge scoring without any of those stays valid.
export function judgeSeparationProblem(
	scoring: UtilityScoring | undefined,
	options: JudgeSeparationOptions = {},
): string | undefined {
	if (!scoring || scoring.scoredBy !== "judge") return undefined;
	const declared =
		scoring.judgeModel !== undefined ||
		scoring.workerModel !== undefined ||
		scoring.judgeVendor !== undefined ||
		scoring.workerVendor !== undefined;
	const required = scoring.requireCrossVendorJudge === true;
	if (!declared && !required) return undefined;

	const judgeModel =
		scoring.judgeModel ?? (required ? scoring.selfTest.model : undefined);
	const workerModel = scoring.workerModel ?? options.workerModel;

	const resolve = (
		role: "judge" | "worker",
		vendor: string | undefined,
		model: string | undefined,
	): { vendor?: string; problem?: string } => {
		const derived = model === undefined ? undefined : vendorOfModel(model);
		if (vendor !== undefined) {
			if (derived !== undefined && derived !== vendor) {
				return {
					problem: `${role}Vendor ${vendor} contradicts the catalogue family ${derived} of ${model}`,
				};
			}
			return { vendor };
		}
		if (model === undefined) {
			return {
				problem: `the ${role} model or vendor is not recorded, so judge separation cannot be checked`,
			};
		}
		if (derived === undefined) {
			return {
				problem: `the ${role} model ${model} has no catalogue family, so judge separation cannot be checked`,
			};
		}
		return { vendor: derived };
	};

	const judge = resolve("judge", scoring.judgeVendor, judgeModel);
	const worker = resolve("worker", scoring.workerVendor, workerModel);
	const missing = [judge.problem, worker.problem].filter(
		(problem) => problem !== undefined,
	);
	if (missing.length > 0) return `${missing.join("; ")}; ${PICK_SECOND_FAMILY}`;
	if (judge.vendor === worker.vendor) {
		return `the judge vendor ${judge.vendor} matches the worker vendor, so its scores are refused; ${PICK_SECOND_FAMILY}`;
	}
	return undefined;
}

// Every reason a judge's scores must be refused for one run.
export function judgeProblem(
	scoring: UtilityScoring | undefined,
	options: JudgeSeparationOptions = {},
): string | undefined {
	return (
		judgeSelfTestProblem(scoring) ?? judgeSeparationProblem(scoring, options)
	);
}
