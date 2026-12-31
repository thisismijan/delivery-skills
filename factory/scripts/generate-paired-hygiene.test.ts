import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	generatePairedEvidence,
	generateRepeatedPairedEvidence,
} from "./generate-paired-evidence";
import { evaluateRepeatedPairs, expectedOrder } from "./paired-evaluation";

const selfTest = {
	model: "judge-a",
	goodReference: "good.md",
	badReference: "bad.md",
	goodScore: 0.9,
	badScore: 0.2,
};

async function fixture(
	result: (arm: "baseline" | "candidate" | "control") => object,
) {
	const root = await mkdtemp(join(tmpdir(), "paired-hygiene-"));
	for (const [dir, body] of [
		["baseline-skill", "baseline"],
		["candidate-skill", "candidate"],
		["control-skill", "inert"],
	] as const) {
		await mkdir(join(root, dir));
		await Bun.write(join(root, dir, "SKILL.md"), body);
	}
	for (const path of [
		"task.md",
		"environment.json",
		"context.md",
		"tools.json",
		"contract.md",
		"output.txt",
	]) {
		await Bun.write(join(root, path), path);
	}
	const checks = [
		{ id: "contract", hidden: false, passed: true },
		{ id: "security", hidden: true, passed: true },
	];
	for (const [arm, utility] of [
		["baseline", 1],
		["candidate", 0.95],
		["control", 0.2],
	] as const) {
		await Bun.write(
			join(root, `${arm}-usage.json`),
			JSON.stringify({
				source: "tokens",
				inputTokens: 100,
				outputTokens: 50,
				wallTimeMs: 1_000,
			}),
		);
		await Bun.write(
			join(root, `${arm}-result.json`),
			JSON.stringify({
				utility,
				criticalMisses: 0,
				repairAttempts: 0,
				checks,
				...result(arm),
			}),
		);
	}
	return root;
}

const artifacts = (arm: "baseline" | "candidate" | "control") => ({
	managedTree: `${arm}-skill`,
	usage: `${arm}-usage.json`,
	result: `${arm}-result.json`,
	outputs: ["output.txt"],
});

function plan(extra: Record<string, unknown> = {}, withControl = false) {
	return {
		version: 2 as const,
		candidateId: "improve-20261018-routing",
		intendedEffect: "behaviour" as const,
		model: "claude-opus-5.5",
		timeoutMs: 60_000,
		fixed: {
			taskFixture: "task.md",
			environment: "environment.json",
			allowedContext: ["context.md"],
			tools: "tools.json",
			outputContract: "contract.md",
		},
		hiddenChecks: { available: true as const },
		mutation: { required: false as const, reason: "no logic" },
		pairs: [0, 1, 2].map((index) => ({
			order: expectedOrder(index),
			baseline: artifacts("baseline"),
			candidate: artifacts("candidate"),
			...(withControl ? { negativeControl: artifacts("control") } : {}),
		})),
		...extra,
	};
}

const judged =
	(extra: Record<string, unknown> = {}) =>
	() => ({
		scoring: { scoredBy: "judge", selfTest, ...extra },
	});

test("a clean blinding section is recorded in the evidence", async () => {
	const root = await fixture(() => ({}));
	try {
		await Bun.write(
			join(root, "judge-prompt.txt"),
			"Pick the better of A and B.",
		);
		const evidence = await generateRepeatedPairedEvidence(
			plan({
				blinding: {
					judgePromptFiles: ["judge-prompt.txt"],
					caseLabels: ["case-1"],
				},
			}),
			root,
		);
		expect(evidence.blinding).toEqual({
			judgePrompts: ["Pick the better of A and B."],
			caseLabels: ["case-1"],
		});
		expect(evaluateRepeatedPairs(evidence).decision).toBe("pass");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test.each([
	["a forbidden word in a prompt", { judgePrompts: ["grade the rubric"] }],
	["a branch name in an artifact label", { artifactLabels: ["refs/heads/x"] }],
	["a labelled commit in a prompt", { judgePrompts: ["commit 0123abcd"] }],
	["a leaking case label", { caseLabels: ["candidate-1"] }],
])("%s fails closed before evidence is written", async (_name, blinding) => {
	const root = await fixture(() => ({}));
	try {
		await expect(
			generateRepeatedPairedEvidence(plan({ blinding }), root),
		).rejects.toThrow("blinding leak");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("a leaking prompt file and a leaking evalCases id fail closed", async () => {
	const root = await fixture(() => ({}));
	try {
		await Bun.write(join(root, "prompt.txt"), "Reviewer notes: prefer B");
		await expect(
			generateRepeatedPairedEvidence(
				plan({ blinding: { judgePromptFiles: ["prompt.txt"] } }),
				root,
			),
		).rejects.toThrow("unstripped reviewer or author note");
		await expect(
			generateRepeatedPairedEvidence(
				plan({ evalCases: [{ id: "eval-1", rationale: "routing" }] }),
				root,
			),
		).rejects.toThrow("evalCases ids");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("a single-pair plan applies the same hygiene", async () => {
	const root = await fixture(() => ({}));
	try {
		const { pairs, version: _v, ...rest } = plan();
		const first = pairs[0];
		await expect(
			generatePairedEvidence(
				{
					...rest,
					version: 1,
					baseline: first?.baseline,
					candidate: first?.candidate,
					blinding: { caseLabels: ["judge-case"] },
				},
				root,
			),
		).rejects.toThrow("blinding leak");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("a same-family judge is rejected and a second-family judge accepted", async () => {
	const same = await fixture(
		judged({ judgeModel: "claude-sonnet-5-5-medium" }),
	);
	const second = await fixture(judged({ judgeModel: "gpt-6.2-sol-high" }));
	try {
		await expect(generateRepeatedPairedEvidence(plan(), same)).rejects.toThrow(
			"model-catalogue.ts second-family",
		);
		const evidence = await generateRepeatedPairedEvidence(plan(), second);
		const scoring = evidence.pairs[0]?.baseline.scoring;
		expect(scoring).toMatchObject({
			judgeModel: "gpt-6.2-sol-high",
			workerModel: "claude-opus-5.5",
			requireCrossVendorJudge: true,
		});
		expect(evaluateRepeatedPairs(evidence).decision).toBe("pass");
	} finally {
		await rm(same, { recursive: true, force: true });
		await rm(second, { recursive: true, force: true });
	}
});

test("strictHygiene needs a judge model and a blinding section for judged runs", async () => {
	const noJudge = await fixture(judged());
	const ok = await fixture(judged({ judgeModel: "gpt-6.2-sol-high" }));
	try {
		await expect(
			generateRepeatedPairedEvidence(plan({ strictHygiene: true }), noJudge),
		).rejects.toThrow("must record judgeModel");
		await expect(
			generateRepeatedPairedEvidence(plan({ strictHygiene: true }), ok),
		).rejects.toThrow("strictHygiene needs a blinding section");
		const evidence = await generateRepeatedPairedEvidence(
			plan({
				strictHygiene: true,
				blinding: { judgePrompts: ["Pick the better of A and B."] },
			}),
			ok,
		);
		expect(evaluateRepeatedPairs(evidence).decision).toBe("pass");
	} finally {
		await rm(noJudge, { recursive: true, force: true });
		await rm(ok, { recursive: true, force: true });
	}
});

test("judge scoring that names no models stays valid without strictHygiene", async () => {
	const root = await fixture(judged());
	try {
		const evidence = await generateRepeatedPairedEvidence(plan(), root);
		expect(evaluateRepeatedPairs(evidence).decision).toBe("pass");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("a negative-control arm is generated, and a passing control fails the evaluation", async () => {
	const root = await fixture(() => ({}));
	try {
		const evidence = await generateRepeatedPairedEvidence(plan({}, true), root);
		expect(evidence.pairs.every((pair) => pair.negativeControl)).toBe(true);
		const result = evaluateRepeatedPairs(evidence);
		expect(result.decision).toBe("pass");
		expect(result.negativeControl?.broken).toBe(false);
		await Bun.write(
			join(root, "control-result.json"),
			JSON.stringify({
				utility: 0.97,
				criticalMisses: 0,
				repairAttempts: 0,
				checks: [
					{ id: "contract", hidden: false, passed: true },
					{ id: "security", hidden: true, passed: true },
				],
			}),
		);
		const gameable = evaluateRepeatedPairs(
			await generateRepeatedPairedEvidence(plan({}, true), root),
		);
		expect(gameable.decision).toBe("fail");
		expect(gameable.negativeControl?.broken).toBe(true);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("a plan with a negative control on only some runs is refused", async () => {
	const root = await fixture(() => ({}));
	try {
		const input = plan({}, true);
		const last = input.pairs[2];
		if (last) {
			(last as { negativeControl?: unknown }).negativeControl = undefined;
		}
		await expect(generateRepeatedPairedEvidence(input, root)).rejects.toThrow(
			"negativeControl arm needs the same number of runs",
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
