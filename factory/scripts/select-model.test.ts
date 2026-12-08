import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	COMPLEXITY_SIGNALS,
	DEFAULT_ESCALATE_AFTER_FIX_ATTEMPTS,
	DEFAULT_ESCALATE_AFTER_ROUNDS,
	type ModelSelectionInput,
	STEPS,
	parseSelectModelArgs,
	selectModel,
} from "./select-model";

const implement = (
	extra: Omit<ModelSelectionInput, "step">,
): ModelSelectionInput => ({ step: "implement", ...extra });

describe("selectModel", () => {
	test("review runs on opus", () => {
		const reviewer = selectModel({ step: "review" });
		expect(reviewer).toBe("opus");
	});

	test.each(["assess", "write-tests", "implement"] as const)(
		"%s runs on sonnet with nothing extra",
		(step) => {
			expect(selectModel({ step })).toBe("sonnet");
		},
	);

	test("high complexity with a written reason moves implementation to opus", () => {
		expect(
			selectModel(
				implement({
					complexitySignal: "high",
					frontierJustification: "lock ordering across two queues",
				}),
			),
		).toBe("opus");
	});

	test.each([
		["no reason", implement({ complexitySignal: "high" })],
		[
			"a blank reason",
			implement({ complexitySignal: "high", frontierJustification: "  \t " }),
		],
		[
			"complexity below high",
			implement({ complexitySignal: "low", frontierJustification: "because" }),
		],
	])("implementation stays on sonnet with %s", (_label, input) => {
		expect(selectModel(input)).toBe("sonnet");
	});

	test("a frontier implementer level raises implementation but no other step", () => {
		expect(selectModel(implement({ implementerTier: "frontier" }))).toBe(
			"opus",
		);
		expect(
			selectModel({ step: "write-tests", implementerTier: "frontier" }),
		).toBe("sonnet");
		expect(selectModel(implement({ implementerTier: "measured" }))).toBe(
			"sonnet",
		);
	});

	test("enough review rounds raise implementation to opus", () => {
		expect(
			selectModel(
				implement({ roundsTaken: DEFAULT_ESCALATE_AFTER_ROUNDS - 1 }),
			),
		).toBe("sonnet");
		expect(
			selectModel(implement({ roundsTaken: DEFAULT_ESCALATE_AFTER_ROUNDS })),
		).toBe("opus");
		expect(selectModel(implement({ roundsTaken: 5 }))).toBe("opus");
	});

	test("enough fix attempts raise implementation to opus", () => {
		expect(
			selectModel(
				implement({
					fixAttempt: DEFAULT_ESCALATE_AFTER_FIX_ATTEMPTS - 1,
				}),
			),
		).toBe("sonnet");
		expect(
			selectModel(
				implement({
					fixAttempt: DEFAULT_ESCALATE_AFTER_FIX_ATTEMPTS,
				}),
			),
		).toBe("opus");
	});

	test("a higher escalate threshold keeps early rounds on sonnet", () => {
		expect(
			selectModel(
				implement({
					roundsTaken: 2,
					escalateAfterRounds: 3,
				}),
			),
		).toBe("sonnet");
		expect(
			selectModel(
				implement({
					roundsTaken: 3,
					escalateAfterRounds: 3,
				}),
			),
		).toBe("opus");
	});

	test("round escalation does not raise non-implement steps", () => {
		expect(
			selectModel({
				step: "write-tests",
				roundsTaken: 5,
				fixAttempt: 5,
			}),
		).toBe("sonnet");
	});

	test("live selection only ever names sonnet or opus", () => {
		const picked = [
			selectModel({ step: "assess" }),
			selectModel(implement({})),
			selectModel(
				implement({ complexitySignal: "high", frontierJustification: "why" }),
			),
			selectModel(implement({ roundsTaken: 2 })),
			selectModel({ step: "review" }),
		];
		for (const model of picked) expect(["sonnet", "opus"]).toContain(model);
		for (const fast of ["composer-1", "haiku"]) {
			expect(picked).not.toContain(fast);
		}
	});
});

describe("parseSelectModelArgs", () => {
	test("reads rounds and fix-attempt flags", () => {
		expect(
			parseSelectModelArgs([
				"implement",
				"medium",
				"why not",
				"--rounds",
				"2",
				"--fix-attempt",
				"3",
			]),
		).toEqual({
			step: "implement",
			complexitySignal: "medium",
			frontierJustification: "why not",
			roundsTaken: 2,
			fixAttempt: 3,
		});
	});

	test("treats dash placeholders as absent", () => {
		expect(
			parseSelectModelArgs(["implement", "-", "-", "--rounds", "2"]),
		).toEqual({
			step: "implement",
			complexitySignal: undefined,
			frontierJustification: undefined,
			roundsTaken: 2,
			fixAttempt: undefined,
		});
	});

	test("rejects an unknown step", () => {
		expect(() => parseSelectModelArgs(["implment"])).toThrow(
			'unknown step "implment"',
		);
	});

	test("rejects an invalid complexitySignal", () => {
		expect(() => parseSelectModelArgs(["implement", "huge"])).toThrow(
			'invalid complexitySignal "huge"',
		);
	});

	test.each([...STEPS])("accepts step %s", (step) => {
		expect(parseSelectModelArgs([step]).step).toBe(step);
	});

	test.each([...COMPLEXITY_SIGNALS])("accepts complexitySignal %s", (c) => {
		expect(parseSelectModelArgs(["implement", c]).complexitySignal).toBe(c);
	});
});

describe("select-model command", () => {
	const script = join(import.meta.dir, "select-model.ts");

	test("prints the model for a step and exits 2 without one", () => {
		const review = Bun.spawnSync(["bun", script, "review"], { stdout: "pipe" });
		expect(review.exitCode).toBe(0);
		expect(review.stdout.toString().trim()).toBe("opus");
		const bare = Bun.spawnSync(["bun", script], { stderr: "pipe" });
		expect(bare.exitCode).toBe(2);
		expect(bare.stderr.toString()).toContain("usage: select-model");
	});

	test("prints opus for implement once rounds hit the escalate threshold", () => {
		const early = Bun.spawnSync(
			["bun", script, "implement", "-", "-", "--rounds", "1"],
			{ stdout: "pipe", env: { ...process.env, DELIVERY_LEVEL: "standard" } },
		);
		expect(early.exitCode).toBe(0);
		expect(early.stdout.toString().trim()).toBe("sonnet");
		const late = Bun.spawnSync(
			["bun", script, "implement", "-", "-", "--rounds", "2"],
			{ stdout: "pipe", env: { ...process.env, DELIVERY_LEVEL: "standard" } },
		);
		expect(late.exitCode).toBe(0);
		expect(late.stdout.toString().trim()).toBe("opus");
	});

	test("exits non-zero with an error for an unknown step", () => {
		const r = Bun.spawnSync(["bun", script, "bogus"], { stderr: "pipe" });
		expect(r.exitCode).toBe(1);
		expect(r.stderr.toString()).toContain('unknown step "bogus"');
	});

	test("exits non-zero with an error for an invalid complexitySignal", () => {
		const r = Bun.spawnSync(["bun", script, "implement", "huge"], {
			stderr: "pipe",
		});
		expect(r.exitCode).toBe(1);
		expect(r.stderr.toString()).toContain("invalid complexitySignal");
	});

	test("accepts dash placeholders and both flags", () => {
		const r = Bun.spawnSync(
			[
				"bun",
				script,
				"implement",
				"-",
				"-",
				"--rounds",
				"1",
				"--fix-attempt",
				"1",
			],
			{ stdout: "pipe", env: { ...process.env, DELIVERY_LEVEL: "standard" } },
		);
		expect(r.exitCode).toBe(0);
		expect(r.stdout.toString().trim()).toBe("sonnet");
	});
});
