import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	checkBlindingHygiene,
	checkBlindingProblems,
} from "./blinding-hygiene";
import {
	type UtilityScoring,
	judgeProblem,
	judgeSeparationProblem,
	vendorOfModel,
} from "./judge-self-test";
import {
	PAIRWISE_VERBOSITY_RATIO,
	evaluatePairedEvidence,
	evaluateRepeatedPairs,
	expectedOrder,
	resolvePairwiseJudgments,
} from "./paired-evaluation";

const hash = (digit: string) => digit.repeat(64);

const selfTest = {
	model: "judge-a",
	goodReference: "fixtures/good.md",
	badReference: "fixtures/bad.md",
	goodScore: 0.9,
	badScore: 0.2,
};

function judgeScoring(extra: Record<string, unknown> = {}): UtilityScoring {
	return { scoredBy: "judge", selfTest, ...extra } as UtilityScoring;
}

function run(tree: string, utility: number, scoring?: UtilityScoring) {
	return {
		controls: {
			taskFixtureHash: hash("1"),
			model: "claude-opus-5.5",
			environmentHash: hash("2"),
			allowedContextHash: hash("3"),
			toolsHash: hash("4"),
			outputContractHash: hash("5"),
			timeoutMs: 60_000,
		},
		managedTreeHash: hash(tree),
		utility,
		...(scoring ? { scoring } : {}),
		criticalMisses: 0,
		checks: [
			{ id: "contract", hidden: false, passed: true },
			{ id: "security-boundary", hidden: true, passed: true },
		],
		metrics: {
			usage: { unit: "tokens" as const, input: 1_000, output: 500 },
			costUsd: 1.5,
			wallTimeMs: 20_000,
			repairAttempts: 0,
			deliveredCodeBytes: 800,
		},
	};
}

function repeated(
	extra: Record<string, unknown> = {},
	scoring?: UtilityScoring,
) {
	return {
		version: 2 as const,
		candidateId: "improve-20261018-smallest-complete-change",
		intendedEffect: "behaviour" as const,
		hiddenChecks: { available: true as const },
		mutation: {
			required: true as const,
			id: "remove-security-check",
			attempted: true as const,
			caught: true,
		},
		pairs: [0, 1, 2].map((index) => ({
			order: expectedOrder(index),
			baseline: run("a", 1, scoring),
			candidate: run("b", 1, scoring),
		})),
		...extra,
	};
}

describe("checkBlindingHygiene", () => {
	test("clean judge-facing text has no problems", () => {
		expect(
			checkBlindingHygiene(
				"Compare answer A with answer B and say which one is more helpful.",
			),
		).toEqual([]);
	});

	test.each(["eval", "candidate", "rubric", "judge"])(
		"the word %s is a leak, in any case",
		(word) => {
			for (const text of [
				`this is the ${word} arm`,
				`This is the ${word.toUpperCase()} arm`,
			]) {
				expect(checkBlindingHygiene(text)).toEqual([
					{ kind: "forbidden-word", match: word },
				]);
			}
		},
	);

	test("a longer word that contains a forbidden word is not a leak", () => {
		expect(
			checkBlindingHygiene("evaluate candidates, judgement, medieval"),
		).toEqual([]);
	});

	test("unstripped branch metadata is a leak", () => {
		expect(
			checkBlindingHygiene("built on refs/heads/feat/new-skill").map(
				(p) => p.kind,
			),
		).toContain("branch");
		expect(
			checkBlindingHygiene("Branch: improve-20261018").map((p) => p.kind),
		).toContain("branch");
	});

	test("full and short commit SHAs are leaks", () => {
		const full = "a".repeat(40);
		expect(checkBlindingHygiene(`output ${full}`).map((p) => p.kind)).toEqual([
			"commit-sha",
		]);
		expect(checkBlindingHygiene("commit 1a2b3c4").map((p) => p.kind)).toEqual([
			"commit-sha",
		]);
		expect(checkBlindingHygiene("sha: 1a2b3c4d5e").map((p) => p.kind)).toEqual([
			"commit-sha",
		]);
	});

	test("prose with an unrelated word after commit is not a SHA leak", () => {
		expect(checkBlindingHygiene("commit messages stay short")).toEqual([]);
	});

	test("reviewer and author notes are leaks", () => {
		expect(
			checkBlindingHygiene("Reviewer notes: looks fine").map((p) => p.kind),
		).toContain("note");
		expect(
			checkBlindingHygiene("Author: someone").map((p) => p.kind),
		).toContain("note");
	});
});

describe("checkBlindingProblems", () => {
	test("walks nested values and names where each leak was found", () => {
		const problems = checkBlindingProblems({
			judgePrompts: ["fine", "rate the candidate"],
			caseLabels: ["case-1"],
		});
		expect(problems).toEqual([
			'blinding leak in blinding.judgePrompts[1]: forbidden word "candidate"',
		]);
	});

	test("object keys are structure, not content", () => {
		expect(checkBlindingProblems({ candidate: "plain text" })).toEqual([]);
	});
});

describe("blinding in paired evidence", () => {
	test("evidence without a blinding section still evaluates", () => {
		expect(evaluateRepeatedPairs(repeated()).decision).toBe("pass");
	});

	test("clean judge-facing text passes", () => {
		const result = evaluateRepeatedPairs(
			repeated({
				blinding: {
					judgePrompts: ["Pick the better answer, A or B."],
					caseLabels: ["case-1"],
				},
			}),
		);
		expect(result.decision).toBe("pass");
	});

	test.each([
		["a forbidden word", "Score the candidate against the rubric"],
		["a branch name", "from refs/heads/improve-x"],
		["a labelled commit", "commit 0123abc"],
		["an author note", "author notes: see thread"],
	])("%s in a judge prompt fails closed before scoring", (_name, prompt) => {
		expect(() =>
			evaluateRepeatedPairs(repeated({ blinding: { judgePrompts: [prompt] } })),
		).toThrow("blinding leak in blinding.judgePrompts[0]");
	});

	test("a leaking case label fails closed", () => {
		expect(() =>
			evaluateRepeatedPairs(
				repeated({ blinding: { caseLabels: ["eval-case-1"] } }),
			),
		).toThrow("forbidden word");
		expect(() =>
			evaluateRepeatedPairs(
				repeated({ evalCases: [{ id: "judge-case", rationale: "routing" }] }),
			),
		).toThrow("evalCases ids");
	});

	test("single-pair evidence is checked the same way", () => {
		const pair = repeated().pairs[0];
		expect(() =>
			evaluatePairedEvidence({
				version: 1,
				candidateId: "c",
				intendedEffect: "behaviour",
				baseline: pair?.baseline,
				candidate: pair?.candidate,
				hiddenChecks: { available: true },
				mutation: { required: false, reason: "none" },
				blinding: { artifactLabels: ["branch: main"] },
			}),
		).toThrow("unstripped branch metadata");
	});
});

describe("cross-vendor judge separation", () => {
	test("the catalogue family is read from the model slug", () => {
		expect(vendorOfModel("claude-opus-5.5")).toBe("claude");
		expect(vendorOfModel("gpt-6.2-sol-high")).toBe("gpt");
		expect(vendorOfModel("not-a-real-model")).toBeUndefined();
	});

	test("judge scoring that names no judge or worker stays valid", () => {
		expect(judgeProblem(judgeScoring())).toBeUndefined();
	});

	test("a judge from the worker family is rejected", () => {
		const problem = judgeSeparationProblem(
			judgeScoring({
				workerModel: "claude-opus-5.5",
				judgeModel: "claude-sonnet-5-5-medium",
			}),
		);
		expect(problem).toContain("judge vendor claude matches the worker vendor");
		expect(problem).toContain("model-catalogue.ts second-family");
	});

	test("a judge from a second family is accepted", () => {
		expect(
			judgeSeparationProblem(
				judgeScoring({
					workerModel: "claude-opus-5.5",
					judgeModel: "gpt-6.2-sol-high",
				}),
			),
		).toBeUndefined();
	});

	test("explicit vendors are compared directly", () => {
		expect(
			judgeSeparationProblem(
				judgeScoring({ workerVendor: "acme", judgeVendor: "acme" }),
			),
		).toContain("matches the worker vendor");
		expect(
			judgeSeparationProblem(
				judgeScoring({ workerVendor: "acme", judgeVendor: "other" }),
			),
		).toBeUndefined();
	});

	test("a vendor label that contradicts the catalogue is refused", () => {
		expect(
			judgeSeparationProblem(
				judgeScoring({
					workerModel: "claude-opus-5.5",
					judgeModel: "claude-sonnet-5-5-medium",
					judgeVendor: "gpt",
				}),
			),
		).toContain("contradicts the catalogue family claude");
	});

	test("an unrecognised model cannot prove separation", () => {
		expect(
			judgeSeparationProblem(
				judgeScoring({
					workerModel: "claude-opus-5.5",
					judgeModel: "mystery-model",
				}),
			),
		).toContain("has no catalogue family");
	});

	test("a missing judge or worker fails when separation is required", () => {
		expect(
			judgeSeparationProblem(judgeScoring({ requireCrossVendorJudge: true })),
		).toContain("judge model judge-a has no catalogue family");
	});

	test("the run's worker model is used when the scoring omits it", () => {
		const scoring = judgeScoring({
			judgeModel: "claude-sonnet-5-5-medium",
		});
		expect(
			judgeSeparationProblem(scoring, { workerModel: "claude-opus-5.5" }),
		).toContain("matches the worker vendor");
		expect(
			judgeSeparationProblem(scoring, { workerModel: "gpt-6.2-sol-high" }),
		).toBeUndefined();
	});

	test("paired evaluation refuses a same-family judge and accepts a second family", () => {
		const same = judgeScoring({ judgeModel: "claude-sonnet-5-5-medium" });
		const second = judgeScoring({ judgeModel: "gpt-6.2-sol-high" });
		const refused = evaluateRepeatedPairs(repeated({}, same));
		expect(refused.decision).toBe("fail");
		expect(refused.reasons.join("\n")).toContain("second-family");
		expect(evaluateRepeatedPairs(repeated({}, second)).decision).toBe("pass");
	});

	test("requireCrossVendorJudge on evidence without a judge model fails", () => {
		const scoring = judgeScoring({ requireCrossVendorJudge: true });
		const result = evaluateRepeatedPairs(repeated({}, scoring));
		expect(result.decision).toBe("fail");
		expect(result.reasons.join("\n")).toContain(
			"judge separation cannot be checked",
		);
	});
});

describe("order-flip tie rule and verbosity bias", () => {
	const judgment = (
		caseId: string,
		orderABWinner: "baseline" | "candidate" | "tie",
		orderBAWinner: "baseline" | "candidate" | "tie",
		chars?: [number, number],
	) => ({
		caseId,
		orderABWinner,
		orderBAWinner,
		...(chars ? { baselineChars: chars[0], candidateChars: chars[1] } : {}),
	});

	test("a pair that flips with the order is a tie, never a candidate win", () => {
		const summary = resolvePairwiseJudgments([
			judgment("c1", "candidate", "baseline"),
			judgment("c2", "baseline", "candidate"),
			judgment("c3", "candidate", "tie"),
			judgment("c4", "candidate", "candidate"),
			judgment("c5", "baseline", "baseline"),
			judgment("c6", "tie", "tie"),
		]);
		expect(summary).toMatchObject({
			judgments: 6,
			candidateWins: 1,
			baselineWins: 1,
			ties: 4,
			orderFlipTies: ["c1", "c2", "c3"],
		});
	});

	test("evaluation records the flipped ties", () => {
		const result = evaluateRepeatedPairs(
			repeated({
				pairwiseJudgments: [
					judgment("c1", "candidate", "baseline"),
					judgment("c2", "candidate", "candidate"),
				],
			}),
		);
		expect(result.pairwise?.orderFlipTies).toEqual(["c1"]);
		expect(result.pairwise?.candidateWins).toBe(1);
		expect(result.decision).toBe("pass");
		expect(evaluateRepeatedPairs(repeated()).pairwise).toBeNull();
	});

	test("candidate wins with large length inflation are flagged", () => {
		const input = repeated({
			pairwiseJudgments: [
				judgment("c1", "candidate", "candidate", [100, 180]),
				judgment("c2", "candidate", "candidate", [200, 320]),
				judgment("c3", "baseline", "baseline", [100, 100]),
			],
		});
		const result = evaluateRepeatedPairs(input);
		expect(result.pairwise?.verbosityBiasWarning).toContain("verbosity bias");
		expect(result.pairwise?.medianCandidateLengthRatio).toBeGreaterThanOrEqual(
			PAIRWISE_VERBOSITY_RATIO,
		);
		expect(result.decision).toBe("fail");
		expect(result.reasons.join("\n")).toContain("verbosity bias");
	});

	test("candidate wins at similar length raise no warning", () => {
		const result = evaluateRepeatedPairs(
			repeated({
				pairwiseJudgments: [
					judgment("c1", "candidate", "candidate", [100, 110]),
					judgment("c2", "candidate", "candidate", [100, 120]),
				],
			}),
		);
		expect(result.pairwise?.verbosityBiasWarning).toBeNull();
		expect(result.decision).toBe("pass");
	});

	test("a flipped pair with an inflated candidate does not count as a win", () => {
		const summary = resolvePairwiseJudgments([
			judgment("c1", "candidate", "baseline", [100, 400]),
		]);
		expect(summary.candidateWins).toBe(0);
		expect(summary.verbosityBiasWarning).toBeNull();
	});

	test("duplicate case ids are refused", () => {
		expect(() =>
			evaluateRepeatedPairs(
				repeated({
					pairwiseJudgments: [
						judgment("c1", "tie", "tie"),
						judgment("c1", "tie", "tie"),
					],
				}),
			),
		).toThrow("case ids must be unique");
	});
});

describe("negative-control arm", () => {
	function withNegativeControl(utility: number, count = 3) {
		const input = repeated();
		type ControlPair = (typeof input.pairs)[number] & {
			negativeControl?: ReturnType<typeof run>;
		};
		const pairs: ControlPair[] = input.pairs.map((pair, index) =>
			index < count ? { ...pair, negativeControl: run("e", utility) } : pair,
		);
		return { ...input, pairs };
	}

	test("an inert control that scores low passes and is reported", () => {
		const result = evaluateRepeatedPairs(withNegativeControl(0.3));
		expect(result.decision).toBe("pass");
		expect(result.negativeControl).toMatchObject({
			beatsBaseline: false,
			clearsBar: false,
			broken: false,
		});
	});

	test("a control that clears the utility bar marks the eval broken", () => {
		const result = evaluateRepeatedPairs(withNegativeControl(0.95));
		expect(result.decision).toBe("fail");
		expect(result.negativeControl?.broken).toBe(true);
		expect(result.reasons.join("\n")).toContain(
			"the eval is broken or gameable",
		);
	});

	test("a control that beats the baseline marks the eval broken", () => {
		const result = evaluateRepeatedPairs(withNegativeControl(1.4));
		expect(result.decision).toBe("fail");
		expect(result.negativeControl?.beatsBaseline).toBe(true);
		expect(result.reasons.join("\n")).toContain("beat the baseline");
	});

	test("the control needs the same run count as every other arm", () => {
		expect(() => evaluateRepeatedPairs(withNegativeControl(0.3, 2))).toThrow(
			"negativeControl arm needs the same number of runs",
		);
	});

	test("the control must run the same tree in every run", () => {
		const input = withNegativeControl(0.3);
		const pair = input.pairs[1];
		if (pair?.negativeControl) pair.negativeControl.managedTreeHash = hash("f");
		expect(() => evaluateRepeatedPairs(input)).toThrow(
			"negativeControl managed tree differs from run 1",
		);
	});

	test("a control identical to the baseline or candidate tree is refused", () => {
		const sameAsCandidate = withNegativeControl(0.3);
		for (const pair of sameAsCandidate.pairs) {
			if (pair.negativeControl)
				pair.negativeControl.managedTreeHash = hash("b");
		}
		expect(() => evaluateRepeatedPairs(sameAsCandidate)).toThrow(
			"must differ from the candidate managed tree",
		);
		const sameAsBaseline = withNegativeControl(0.3);
		for (const pair of sameAsBaseline.pairs) {
			if (pair.negativeControl)
				pair.negativeControl.managedTreeHash = hash("a");
		}
		expect(() => evaluateRepeatedPairs(sameAsBaseline)).toThrow(
			"baseline and negativeControl managed tree hashes must differ",
		);
	});

	test("a plain close call still extends and keeps exit-3 semantics", () => {
		const input = withNegativeControl(0.3);
		for (const pair of input.pairs) pair.candidate.utility = 0.92;
		const middle = input.pairs[1];
		if (middle) middle.candidate.utility = 0.88;
		const result = evaluateRepeatedPairs(input);
		expect(result.decision).toBe("extend");
	});
});

describe("improve points at the eval hygiene reference", () => {
	const root = join(import.meta.dir, "..", "..", "skills", "delivery");
	const improve = readFileSync(join(root, "workflows", "improve.md"), "utf8");
	const reference = readFileSync(
		join(root, "reference", "eval-hygiene.md"),
		"utf8",
	);

	test("improve links the reference and the reference states each rule", () => {
		expect(improve).toContain("`reference/eval-hygiene.md`");
		for (const phrase of [
			"checkBlindingHygiene",
			"second-family",
			"order-flip",
			"negativeControl",
			"verbosity",
		]) {
			expect(reference).toContain(phrase);
		}
	});

	test("the reference has no em or en dashes", () => {
		expect(reference).not.toMatch(/[\u2013\u2014]/);
	});
});
