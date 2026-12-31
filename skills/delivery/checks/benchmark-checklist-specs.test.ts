import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DELIVERY_ROOT = join(import.meta.dir, "..");
const PACK_ROOT = join(import.meta.dir, "..", "..", "..");
const FACTORY_SCRIPTS = join(PACK_ROOT, "factory", "scripts");
const IN_CHECKOUT = ["README.md", "factory", "adapters"].every((name) =>
	existsSync(join(PACK_ROOT, name)),
);
const CHECKOUT_ONLY_REASON =
	"needs a delivery-skills checkout: README.md, factory/ and adapters/ are not installed";
function checkoutOnly(name: string, body: () => void): void {
	if (IN_CHECKOUT) describe(name, body);
	else test.skip(`${name} (${CHECKOUT_ONLY_REASON})`, () => {});
}

type ProjectSkills = typeof import("../../../factory/scripts/project-skills");
type SkillQuality = typeof import("../../../factory/scripts/skill-quality");
type SkillSize = typeof import("../../../factory/scripts/skill-size");
// The factory scripts need installed dependencies, so only a checkout loads them.
const projectSkills = (
	IN_CHECKOUT ? await import(join(FACTORY_SCRIPTS, "project-skills.ts")) : {}
) as ProjectSkills;
const skillQuality = (
	IN_CHECKOUT ? await import(join(FACTORY_SCRIPTS, "skill-quality.ts")) : {}
) as SkillQuality;
const skillSize = (
	IN_CHECKOUT ? await import(join(FACTORY_SCRIPTS, "skill-size.ts")) : {}
) as SkillSize;
const {
	BENCHMARK_CONTEXTS,
	BENCHMARK_FORCED_VERDICTS,
	BENCHMARK_QUESTION_IDS,
	validateBenchmarkChecklist,
	validateResearchMemo,
} = projectSkills;
const { workflowQualityIssues } = skillQuality;
const { currentSizes, readCeilings, skillSizeIssues } = skillSize;

function read(rel: string): string {
	return readFileSync(join(DELIVERY_ROOT, rel), "utf8");
}

const REFERENCE = read("reference/benchmark-checklist.md");
const WORKFLOWS = {
	research: read("workflows/empirical-research.md"),
	discovery: read("workflows/discovery.md"),
	verify: read("workflows/post-merge-verify.md"),
} as const;

const PRODUCT_TOKENS =
	/\b(claude|cursor|codex|anthropic|grok|antigravity|gitlab|github|glab|jira|atlassian)\b/i;

const EVIDENCE: Record<string, string> = {
	Limiter: "JSON parsing on one core",
	Tuning: "both sides release build, same warm cache",
	Ceiling: "12% of a 40% slice, under the Amdahl bound",
	Errors: "0 errors, 0 timeouts, 0 retries",
	Runs: "7 alternating runs, median 33 ms, range 32-35 ms",
	E2E: "slice is 40% of end-to-end latency",
	Ran: "60000 rows written, verified by count query",
};

function block(omitKey?: string): string {
	return Object.entries(EVIDENCE)
		.filter(([key]) => key !== omitKey)
		.map(([key, value]) => `${key}: ${value}`)
		.join("\n");
}

describe("benchmark checklist reference", () => {
	test("defines the seven questions in order", () => {
		const rows = REFERENCE.split("\n").filter((line) =>
			/^\| [1-7] \|/.test(line),
		);
		expect(rows).toHaveLength(7);
		const expected = [
			/Limiter.*bottleneck/i,
			/Tuning.*baseline and candidate.*no crippled baseline/i,
			/Ceiling.*physical hardware and Amdahl/i,
			/Errors.*errors, timeouts, and retries/i,
			/Runs.*at least 5 alternating A\/B runs.*median, and min-max range/i,
			/E2E.*share of total end-to-end latency or cost/i,
			/Ran.*not cached, dead-code-eliminated, or short-circuited/i,
		];
		rows.forEach((row, index) => {
			expect(row).toMatch(expected[index] as RegExp);
		});
	});

	test("states the deterministic fail-closed rule for all three surfaces", () => {
		expect(REFERENCE).toContain("## Fail closed");
		expect(REFERENCE).toMatch(/empirical-research\.md[\s\S]*`SPIKE MORE`/);
		expect(REFERENCE).toMatch(/discovery\.md[\s\S]*`\[UNVERIFIED\]`/);
		expect(REFERENCE).toMatch(/post-merge-verify\.md[\s\S]*`Inconclusive`/);
		expect(REFERENCE).toContain('project-skills.ts" check-benchmark');
		expect(REFERENCE).toContain("check-memo <memo-path> --benchmark");
		expect(REFERENCE).toContain("six-line memo contract is unchanged");
	});

	test("is generic and free of em or en dashes", () => {
		expect(REFERENCE).not.toMatch(PRODUCT_TOKENS);
		expect(REFERENCE).not.toMatch(/[\u2013\u2014]/);
	});
});

checkoutOnly("reference example and verdicts match the validator", () => {
	test("its example evidence block passes the validator in every context", () => {
		const example = REFERENCE.match(/```text\n([\s\S]*?)```/)?.[1] ?? "";
		expect(example).not.toBe("");
		for (const context of BENCHMARK_CONTEXTS) {
			expect(
				validateBenchmarkChecklist({ context, answers: example }).complete,
			).toBe(true);
		}
	});

	test("the validator forces the verdicts the reference documents", () => {
		expect(BENCHMARK_FORCED_VERDICTS).toEqual({
			research: "SPIKE MORE",
			discovery: "[UNVERIFIED]",
			verify: "Inconclusive",
		});
	});
});

checkoutOnly(
	"benchmark evidence across research, discovery, and verify",
	() => {
		for (const context of BENCHMARK_CONTEXTS) {
			test(`${context}: complete seven-question evidence passes`, () => {
				const result = validateBenchmarkChecklist({
					context,
					answers: block(),
				});
				expect(result.complete).toBe(true);
				expect(result.forcedVerdict).toBeNull();
			});

			for (const key of Object.keys(EVIDENCE)) {
				test(`${context}: dropping ${key} forces ${BENCHMARK_FORCED_VERDICTS[context]}`, () => {
					const result = validateBenchmarkChecklist({
						context,
						answers: block(key),
					});
					expect(result.complete).toBe(false);
					expect(result.forcedVerdict).toBe(BENCHMARK_FORCED_VERDICTS[context]);
					expect(result.missing).toHaveLength(1);
				});
			}
		}

		test("each of the seven keys maps to exactly one question", () => {
			const missing = Object.keys(EVIDENCE).map(
				(key) =>
					validateBenchmarkChecklist({
						context: "research",
						answers: block(key),
					}).missing[0],
			);
			expect(new Set(missing)).toEqual(new Set(BENCHMARK_QUESTION_IDS));
		});
	},
);

checkoutOnly("six-line research memo stays backward compatible", () => {
	const memo = [
		"SHIP: p50 41 ms to 33 ms on the real fixture.",
		"Principle fit: honors Simplicity and the latency goal.",
		"Measured delta: -19% versus baseline.",
		"Risk/cost: one extra cache path.",
	].join("\n");

	test("memo validation without a benchmark is unchanged", () => {
		expect(validateResearchMemo(memo)).toEqual({
			valid: true,
			verdict: "SHIP",
			lineCount: 4,
			hasUnverifiedTag: false,
			issues: [],
		});
	});

	test("a six-line memo passes with complete evidence and a seventh line fails", () => {
		const six = [memo, "Extra 1.", "Extra 2."].join("\n");
		expect(validateResearchMemo(six, { benchmark: block() }).valid).toBe(true);
		expect(
			validateResearchMemo(`${six}\nExtra 3.`, { benchmark: block() }).valid,
		).toBe(false);
	});

	test("incomplete evidence forces SPIKE MORE for every missing question", () => {
		for (const key of Object.keys(EVIDENCE)) {
			const result = validateResearchMemo(memo, { benchmark: block(key) });
			expect(result.valid).toBe(false);
			expect(result.verdict).toBe("SPIKE MORE");
		}
	});
});

describe("workflows wire the checklist within quality and size gates", () => {
	for (const [name, text] of Object.entries(WORKFLOWS)) {
		test(`${name} workflow references benchmark-checklist.md and stays generic`, () => {
			expect(text).toContain("reference/benchmark-checklist.md");
			expect(text).not.toMatch(PRODUCT_TOKENS);
		});
	}

	test("empirical-research forces SPIKE MORE and names the error recovery row", () => {
		const text = WORKFLOWS.research;
		expect(text).toMatch(/seven questions[\s\S]*forces `SPIKE MORE`/);
		expect(text).toContain("--benchmark");
		expect(text).toContain("\n## Error recovery\n");
		expect(text).toMatch(
			/\| A benchmark misses any of the 7 checklist answers \|/,
		);
	});

	test("discovery marks an incomplete benchmark baseline [UNVERIFIED] under ## Baseline", () => {
		const baseline =
			WORKFLOWS.discovery.match(/## Baseline\n([\s\S]*?)\n## /)?.[1] ?? "";
		expect(baseline).toContain("reference/benchmark-checklist.md");
		expect(baseline).toContain("`[UNVERIFIED]`");
		expect(baseline).toMatch(/seven questions/);
	});

	test("post-merge verify forces Inconclusive in the Step 2 watch list", () => {
		const step2 =
			WORKFLOWS.verify.match(
				/### 2\. Check the watch list\n([\s\S]*?)\n### 2a/,
			)?.[1] ?? "";
		expect(step2).toContain("reference/benchmark-checklist.md");
		expect(step2).toMatch(/seven\s+questions/);
		expect(step2).toMatch(/forces\s+`Inconclusive`/);
	});

	test("the workflows use no em or en dash in prose added for the checklist", () => {
		for (const text of [WORKFLOWS.research, WORKFLOWS.verify]) {
			expect(text).not.toMatch(/[\u2013\u2014]/);
		}
	});
});

checkoutOnly(
	"workflow quality and size gates still pass with the checklist",
	() => {
		test("empirical-research keeps numbered steps with Verify cues and the error recovery table", () => {
			expect(
				workflowQualityIssues(
					{
						file: "skills/delivery/workflows/empirical-research.md",
						stepSections: ["Steps"],
					},
					WORKFLOWS.research,
				),
			).toEqual([]);
		});

		test("the three workflows are within their recorded size ceilings", () => {
			const ceilings = readCeilings();
			const sizes = currentSizes();
			const keys = [
				"skills/delivery/workflows/empirical-research.md",
				"skills/delivery/workflows/discovery.md",
				"skills/delivery/workflows/post-merge-verify.md",
			];
			for (const key of keys) {
				expect(ceilings[key]).toBeDefined();
				expect(sizes[key] as number).toBeLessThanOrEqual(
					ceilings[key] as number,
				);
			}
			expect(
				skillSizeIssues(
					Object.fromEntries(keys.map((k) => [k, ceilings[k] as number])),
					Object.fromEntries(keys.map((k) => [k, sizes[k] as number])),
				),
			).toEqual([]);
			expect(skillSizeIssues(ceilings, sizes)).toEqual([]);
		});
	},
);
