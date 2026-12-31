import { describe, expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	BENCHMARK_CONTEXTS,
	BENCHMARK_FORCED_VERDICTS,
	BENCHMARK_QUESTION_IDS,
	type BenchmarkContext,
	type BenchmarkQuestionId,
	ENFORCEMENT_MECHANISMS,
	PROJECT_SKILL_NAMES,
	checkProjectSkills,
	discoverProjectSkills,
	extractUnfilledPlaceholders,
	formatDefaultBranchProjectSkills,
	formatProjectSkillsInitLine,
	loadDefaultBranchProjectSkills,
	parseProjectSkillSelection,
	parseRuleEnforcementTable,
	parseScorecardRows,
	projectSkillRelativePath,
	renderProjectSkillTemplate,
	runProjectSkillsCli,
	scaffoldProjectSkills,
	validateBenchmarkChecklist,
	validateResearchMemo,
	validateRuleEnforcementTable,
} from "./project-skills";
import { skillMetadataIssues } from "./skill-metadata";

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
	const dir = await mkdtemp(join(tmpdir(), "project-skills-"));
	try {
		await fn(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

const CALIBRATED_DESIGN_PRINCIPLES = `---
name: design-principles
description: Durable repository decision rules for autonomous engineering work.
---

## 1. Priority Ladder (When Good Ideas Collide)

- Rank tradeoffs in order: Correctness > Simplicity > Speed > Polish.
- Add abstractions only after 2+ real call sites share the same pain.

## 2. Non-Negotiable Invariants

- Every persisted ledger write uses compare-and-swap generations.
- Zero silent fallbacks on missing configuration.

## 3. Explicit Anti-Patterns (Never Do)

- No mocked-out failing tests or excuse comments.
- Convert any repeated human correction into a lint rule or invariant.

## 4. Autonomous vs Ask-Human Gate

- Reversible choices: decide autonomously and log the winning principle in 1 line.
- Irreversible choices: stop and ask the operator before data drops, auth edits, or deploys.

## 5. Calibration Loop

- On every review and retro, ask whether a missing principle caused the edit and prune unused rules after 30 days.
`;

const CALIBRATED_PROJECT_GOALS = `---
name: project-goals
description: Measurable project outcomes and subsystem pass bars.
---

## 1. North-Star Outcome

- Primary goal: 100% hidden acceptance test pass rate across all delivery tickets.
- Explicit non-goals: custom chat UIs, bespoke git hosting, runtime-specific plugins.

## 2. Subsystem Scorecards (Measure Every Layer)

| Subsystem | Target Metric | Pass Bar | Eval Command |
|-----------|---------------|----------|--------------|
| Factory scripts | Typecheck and unit tests | 0 errors, 100% pass | bun run check && bun run test |
| Skill contracts | Size ceilings and specs | 0 ceiling violations | bun run test:skills |

## 3. Observable Done Contract

- Never claim done without passing logs, benchmarks, or live verification output.

## 4. Zero-Regression Gate

- Reject any change that improves one subsystem while breaking another.

## 5. Autonomy Unlock Threshold

- Unlock unattended runs once automated evals cover the top 10 user flows cleanly.
`;

const CALIBRATED_EMPIRICAL_RESEARCH = `---
name: empirical-research
description: Evaluate new asks against design-principles and project-goals with empirical evidence.
---

## 1. Ground Against Standing Skills First

- Read \`/design-principles\`, \`/project-goals\`, and installed repo skills first.

## 2. Falsifiable Hypothesis

- State which subsystem metric should move by at least +10% and what result disproves the idea.

## 3. Empirical Check (Zero Training-Data Guesses)

- Verify docs, APIs, and benchmarks against live primary sources with dates; tag unmeasured claims \`[UNVERIFIED]\`.

## 4. Decision Memo Output (Max 6 Lines)

- Lead with verdict: \`SHIP\` / \`REJECT\` / \`SPIKE MORE\`, principle fit, measured delta vs baseline, and hidden risk or cost.

## 5. Close The Self-Improving Loop

- Propose a 1-line patch to \`/design-principles\` or \`/project-goals\` when a new tradeoff or benchmark bar emerges.
`;

describe("project-skills templates and generic boundary", () => {
	test("all 3 templates have valid portable frontmatter and zero host/product names or em/en dashes", () => {
		for (const name of PROJECT_SKILL_NAMES) {
			const body = renderProjectSkillTemplate(name);
			expect(skillMetadataIssues(body, projectSkillRelativePath(name))).toEqual(
				[],
			);
			expect(body).not.toMatch(
				/\b(claude|cursor|codex|anthropic|grok|antigravity|gitlab|github|glab|jira|atlassian)\b/i,
			);
			expect(body).not.toMatch(/[\u2013\u2014]/);
		}
	});

	test("extractUnfilledPlaceholders ignores [UNVERIFIED] and markdown links", () => {
		const sample = [
			"See [docs](https://example.invalid/doc) and [ref][id].",
			"Tag unknown claims as `[UNVERIFIED]`.",
			"Fill in [exact metric + target] here.",
		].join("\n");
		expect(extractUnfilledPlaceholders(sample)).toEqual([
			"[exact metric + target]",
		]);
	});

	test("parseScorecardRows extracts subsystem rows cleanly", () => {
		const rows = parseScorecardRows(CALIBRATED_PROJECT_GOALS);
		expect(rows).toHaveLength(2);
		expect(rows[0]).toEqual({
			subsystem: "Factory scripts",
			targetMetric: "Typecheck and unit tests",
			passBar: "0 errors, 100% pass",
			evalCommand: "bun run check && bun run test",
		});
	});
});

describe("discover, scaffold, and check", () => {
	test("discovers missing skills cleanly and check exits 3", async () => {
		await withTempDir(async (root) => {
			const discovery = await discoverProjectSkills(root);
			expect(discovery.ok).toBe(true);
			expect(discovery.foundCount).toBe(0);
			expect(discovery.missingCount).toBe(3);
			expect(discovery.allPresent).toBe(false);
			expect(discovery.allCalibrated).toBe(false);

			const checked = await checkProjectSkills(root);
			expect(checked.ok).toBe(false);
			expect(checked.exitCode).toBe(3);
			expect(checked.summary).toContain("missing:");
		});
	});

	test("scaffold requires explicit confirmation, writes templates without overwriting existing files unless forced", async () => {
		await withTempDir(async (root) => {
			await expect(
				scaffoldProjectSkills(root, { confirmed: false }),
			).rejects.toThrow(/explicit operator confirmation/i);

			const first = await scaffoldProjectSkills(root, { confirmed: true });
			expect(first.written).toEqual([
				".agents/skills/design-principles/SKILL.md",
				".agents/skills/project-goals/SKILL.md",
				".agents/skills/empirical-research/SKILL.md",
			]);
			expect(first.skipped).toEqual([]);

			const discovery = await discoverProjectSkills(root);
			expect(discovery.allPresent).toBe(true);
			expect(discovery.uncalibratedCount).toBe(3);
			expect(discovery.calibratedCount).toBe(0);

			const checked = await checkProjectSkills(root);
			expect(checked.exitCode).toBe(3);
			expect(checked.summary).toContain("uncalibrated placeholders");

			// Re-scaffolding without --force skips existing files.
			const second = await scaffoldProjectSkills(root, { confirmed: true });
			expect(second.written).toEqual([]);
			expect(second.skipped).toHaveLength(3);

			// Customizing a file and forcing overwrites it.
			const dpPath = join(
				root,
				".agents",
				"skills",
				"design-principles",
				"SKILL.md",
			);
			await writeFile(dpPath, CALIBRATED_DESIGN_PRINCIPLES, "utf8");
			const forced = await scaffoldProjectSkills(root, {
				confirmed: true,
				skills: ["design-principles"],
				force: true,
			});
			expect(forced.written).toEqual([
				".agents/skills/design-principles/SKILL.md",
			]);
			expect(await readFile(dpPath, "utf8")).toContain("[1. Correctness]");
		});
	});

	test("fully calibrated skills pass check with exit 0", async () => {
		await withTempDir(async (root) => {
			for (const [name, content] of [
				["design-principles", CALIBRATED_DESIGN_PRINCIPLES],
				["project-goals", CALIBRATED_PROJECT_GOALS],
				["empirical-research", CALIBRATED_EMPIRICAL_RESEARCH],
			] as const) {
				const dir = join(root, ".agents", "skills", name);
				await mkdir(dir, { recursive: true });
				await writeFile(join(dir, "SKILL.md"), content, "utf8");
			}
			const checked = await checkProjectSkills(root);
			expect(checked.ok).toBe(true);
			expect(checked.exitCode).toBe(0);
			expect(checked.discovery.allCalibrated).toBe(true);
			expect(formatProjectSkillsInitLine(checked.discovery)).toContain(
				"(calibrated)",
			);
		});
	});

	test("refuses symlinked paths and invalid frontmatter fail-closed with exit 1", async () => {
		await withTempDir(async (root) => {
			const outside = join(root, "outside.md");
			await writeFile(outside, CALIBRATED_DESIGN_PRINCIPLES, "utf8");
			await mkdir(join(root, ".agents", "skills", "design-principles"), {
				recursive: true,
			});
			await symlink(
				outside,
				join(root, ".agents", "skills", "design-principles", "SKILL.md"),
			);

			const checked = await checkProjectSkills(root);
			expect(checked.exitCode).toBe(1);
			expect(checked.discovery.skills["design-principles"].symlink).toBe(true);
			expect(checked.discovery.skills["design-principles"].status).toBe(
				"invalid",
			);

			await expect(
				scaffoldProjectSkills(root, {
					confirmed: true,
					skills: ["design-principles"],
					force: true,
				}),
			).rejects.toThrow(/symlink/i);
		});
	});

	test("detects wrong frontmatter name and missing required headings as invalid", async () => {
		await withTempDir(async (root) => {
			const dir = join(root, ".agents", "skills", "design-principles");
			await mkdir(dir, { recursive: true });
			await writeFile(
				join(dir, "SKILL.md"),
				"---\nname: wrong-name\ndescription: Missing sections.\n---\n\n## Only One Heading\n",
				"utf8",
			);
			const checked = await checkProjectSkills(root);
			expect(checked.exitCode).toBe(1);
			const dp = checked.discovery.skills["design-principles"];
			expect(dp.status).toBe("invalid");
			expect(dp.metadataIssues.join(" ")).toContain("design-principles");
			expect(dp.missingHeadings.length).toBeGreaterThan(0);
		});
	});
});

describe("research decision memo validation", () => {
	test("accepts a valid 6-line SHIP/REJECT/SPIKE MORE memo", () => {
		const validMemo = [
			"Verdict: SHIP",
			"Principle fit: aligns with Simplicity > Speed and avoids new dependencies.",
			"Measured delta: reduced cold-start latency by 18% (142ms -> 116ms) on real fixture.",
			"Risk/cost: adds one cache invalidation path covered by unit tests.",
		].join("\n");
		const result = validateResearchMemo(validMemo);
		expect(result.valid).toBe(true);
		expect(result.verdict).toBe("SHIP");
		expect(result.lineCount).toBe(4);
		expect(result.issues).toEqual([]);
	});

	test("rejects memos over 6 lines or missing verdict/metrics/risk", () => {
		const tooLong = Array.from({ length: 7 }, (_, i) => `Line ${i + 1}`).join(
			"\n",
		);
		const result = validateResearchMemo(tooLong);
		expect(result.valid).toBe(false);
		expect(result.issues).toContain(
			"decision memo has 7 non-empty lines; maximum allowed is 6",
		);
		expect(result.issues).toContain(
			"first line must lead with verdict: SHIP, REJECT, or SPIKE MORE",
		);
	});

	test("recognizes [UNVERIFIED] tag and SPIKE MORE verdict", () => {
		const memo = [
			"SPIKE MORE: upstream API rate limit unconfirmed.",
			"Principle fit: preserves strict invariants and avoids non-goals.",
			"Measured delta: [UNVERIFIED] pending sandbox quota spike.",
			"Hidden cost: potential per-call billing at 10x traffic.",
		].join("\n");
		const result = validateResearchMemo(memo);
		expect(result.valid).toBe(true);
		expect(result.verdict).toBe("SPIKE MORE");
		expect(result.hasUnverifiedTag).toBe(true);
	});
});

const FULL_BENCHMARK: Record<BenchmarkQuestionId, string> = {
	limiter: "JSON parsing on one core, 98% CPU in an unreported profile run",
	tuning: "both sides release build, same pool size, same warm cache",
	ceiling: "saves 12% of a 40% slice, under the 66% Amdahl bound",
	errors: "0 errors, 0 timeouts, 0 retries",
	runs: "7 alternating runs, median 33 ms, range 32-35 ms",
	e2e: "slice is 40% of end-to-end request latency",
	ran: "60000 rows written, verified by count query",
};

const BENCHMARK_LABELS: Record<BenchmarkQuestionId, string> = {
	limiter: "Limiter",
	tuning: "Tuning",
	ceiling: "Ceiling",
	errors: "Errors",
	runs: "Runs",
	e2e: "E2E",
	ran: "Ran",
};

function benchmarkBlock(
	omit?: BenchmarkQuestionId,
	override: Partial<Record<BenchmarkQuestionId, string>> = {},
): string {
	return BENCHMARK_QUESTION_IDS.filter((id) => id !== omit)
		.map(
			(id) => `${BENCHMARK_LABELS[id]}: ${override[id] ?? FULL_BENCHMARK[id]}`,
		)
		.join("\n");
}

const BENCHMARK_MEMO = [
	"SHIP: p50 down 41 ms to 33 ms on the real fixture.",
	"Principle fit: honors Simplicity and the latency goal.",
	"Measured delta: -19% versus baseline.",
	"Risk/cost: one extra cache path.",
].join("\n");

describe("benchmark checklist validation", () => {
	test("forced verdicts are SPIKE MORE, [UNVERIFIED], and Inconclusive", () => {
		expect(BENCHMARK_FORCED_VERDICTS).toEqual({
			research: "SPIKE MORE",
			discovery: "[UNVERIFIED]",
			verify: "Inconclusive",
		});
		expect(BENCHMARK_QUESTION_IDS).toHaveLength(7);
	});

	for (const context of BENCHMARK_CONTEXTS) {
		test(`complete evidence passes in the ${context} context (text and structured)`, () => {
			for (const answers of [benchmarkBlock(), FULL_BENCHMARK]) {
				const result = validateBenchmarkChecklist({ context, answers });
				expect(result).toEqual({
					complete: true,
					context,
					forcedVerdict: null,
					missing: [],
					issues: [],
				});
			}
		});

		for (const id of BENCHMARK_QUESTION_IDS) {
			test(`${context}: missing ${id} forces ${BENCHMARK_FORCED_VERDICTS[context]}`, () => {
				const fromText = validateBenchmarkChecklist({
					context,
					answers: benchmarkBlock(id),
				});
				const { [id]: _dropped, ...rest } = FULL_BENCHMARK;
				const fromObject = validateBenchmarkChecklist({
					context,
					answers: rest,
				});
				for (const result of [fromText, fromObject]) {
					expect(result.complete).toBe(false);
					expect(result.forcedVerdict).toBe(BENCHMARK_FORCED_VERDICTS[context]);
					expect(result.missing).toEqual([id]);
					expect(result.issues).toHaveLength(1);
				}
			});
		}
	}

	test("empty and placeholder answers count as missing", () => {
		for (const placeholder of [
			"",
			"   ",
			"TBD",
			"n/a",
			"unknown",
			"[UNVERIFIED]",
			"-",
			"unmeasured",
		]) {
			const result = validateBenchmarkChecklist({
				context: "discovery",
				answers: benchmarkBlock(undefined, { limiter: placeholder }),
			});
			expect(result.complete).toBe(false);
			expect(result.missing).toEqual(["limiter"]);
			expect(result.forcedVerdict).toBe("[UNVERIFIED]");
		}
	});

	test("an empty input misses all seven questions", () => {
		for (const context of BENCHMARK_CONTEXTS) {
			const result = validateBenchmarkChecklist({ context, answers: "" });
			expect(result.missing).toEqual([...BENCHMARK_QUESTION_IDS]);
			expect(result.forcedVerdict).toBe(BENCHMARK_FORCED_VERDICTS[context]);
		}
	});

	test("fewer than 5 runs, no median, or no range fails the runs question", () => {
		for (const runs of [
			"3 alternating runs, median 33 ms, range 32-35 ms",
			"7 alternating runs, range 32-35 ms",
			"7 alternating runs, median 33 ms",
			"alternating runs, median 33 ms, range 32-35 ms",
		]) {
			const result = validateBenchmarkChecklist({
				context: "verify",
				answers: benchmarkBlock(undefined, { runs }),
			});
			expect(result.missing).toEqual(["runs"]);
			expect(result.forcedVerdict).toBe("Inconclusive");
		}
		expect(
			validateBenchmarkChecklist({
				context: "verify",
				answers: benchmarkBlock(undefined, {
					runs: "5 alternating runs, median 10 s, min 9 s max 12 s",
				}),
			}).complete,
		).toBe(true);
	});

	test("an error answer without a count fails the errors question", () => {
		const result = validateBenchmarkChecklist({
			context: "research",
			answers: benchmarkBlock(undefined, { errors: "looked fine" }),
		});
		expect(result.missing).toEqual(["errors"]);
		expect(
			validateBenchmarkChecklist({
				context: "research",
				answers: benchmarkBlock(undefined, { errors: "zero" }),
			}).complete,
		).toBe(true);
	});

	test("accepts list, numbered, and bold label styles and label aliases", () => {
		const styled = [
			"1. **Limiter:** disk I/O wait",
			"- Tuning: both tuned",
			"* `Ceiling`: under Amdahl bound of 25%",
			"4) Error count: 0 errors",
			"Runs: 6 alternating runs, median 2 s, range 1.9 to 2.2 s",
			"End-to-end share: 30% of request",
			"Work ran: 1000 requests reached the server",
		].join("\n");
		expect(
			validateBenchmarkChecklist({ context: "research", answers: styled })
				.complete,
		).toBe(true);
	});

	test("rejects an unknown context", () => {
		expect(() =>
			validateBenchmarkChecklist({
				context: "ship" as BenchmarkContext,
				answers: benchmarkBlock(),
			}),
		).toThrow(/unknown benchmark context/);
	});
});

describe("research memo with benchmark checklist", () => {
	test("without a benchmark the result shape is unchanged", () => {
		const result = validateResearchMemo(BENCHMARK_MEMO);
		expect(result.valid).toBe(true);
		expect("benchmark" in result).toBe(false);
		expect(result.lineCount).toBe(4);
	});

	test("a complete benchmark keeps the memo valid and the verdict", () => {
		const result = validateResearchMemo(BENCHMARK_MEMO, {
			benchmark: benchmarkBlock(),
		});
		expect(result.valid).toBe(true);
		expect(result.verdict).toBe("SHIP");
		expect(result.lineCount).toBe(4);
		expect(result.benchmark?.complete).toBe(true);
	});

	for (const id of BENCHMARK_QUESTION_IDS) {
		test(`a benchmark missing ${id} forces SPIKE MORE on a SHIP memo`, () => {
			const result = validateResearchMemo(BENCHMARK_MEMO, {
				benchmark: benchmarkBlock(id),
			});
			expect(result.valid).toBe(false);
			expect(result.verdict).toBe("SPIKE MORE");
			expect(result.benchmark?.missing).toEqual([id]);
			expect(result.issues.join(" ")).toContain("forced to SPIKE MORE");
		});
	}

	test("a REJECT memo is also forced to SPIKE MORE by an incomplete benchmark", () => {
		const reject = BENCHMARK_MEMO.replace("SHIP", "REJECT");
		const result = validateResearchMemo(reject, { benchmark: "" });
		expect(result.valid).toBe(false);
		expect(result.verdict).toBe("SPIKE MORE");
	});

	test("a SPIKE MORE memo stays valid with an incomplete benchmark", () => {
		const spike = BENCHMARK_MEMO.replace("SHIP", "SPIKE MORE");
		const result = validateResearchMemo(spike, {
			benchmark: benchmarkBlock("ran"),
		});
		expect(result.valid).toBe(true);
		expect(result.verdict).toBe("SPIKE MORE");
		expect(result.benchmark?.missing).toEqual(["ran"]);
	});

	test("the 6-line memo cap still applies with a benchmark", () => {
		const tooLong = Array.from({ length: 7 }, (_, i) => `Line ${i + 1}`).join(
			"\n",
		);
		const result = validateResearchMemo(tooLong, {
			benchmark: benchmarkBlock(),
		});
		expect(result.valid).toBe(false);
		expect(result.issues).toContain(
			"decision memo has 7 non-empty lines; maximum allowed is 6",
		);
	});
});

describe("CLI interface", () => {
	test("runs discover, scaffold, check, and check-memo end to end", async () => {
		await withTempDir(async (root) => {
			const discoverMissing = await runProjectSkillsCli(["discover", root]);
			expect(discoverMissing.exitCode).toBe(0);
			expect(JSON.parse(discoverMissing.stdout).missingCount).toBe(3);

			const scaffoldNoConfirm = await runProjectSkillsCli(["scaffold", root]);
			expect(scaffoldNoConfirm.exitCode).toBe(1);

			const scaffoldOk = await runProjectSkillsCli([
				"scaffold",
				root,
				"--confirm",
				"--skills",
				"design-principles,project-goals",
			]);
			expect(scaffoldOk.exitCode).toBe(0);
			expect(JSON.parse(scaffoldOk.stdout).written).toHaveLength(2);

			const checkUncalibrated = await runProjectSkillsCli(["check", root]);
			expect(checkUncalibrated.exitCode).toBe(3);

			const memoPath = join(root, "memo.md");
			await writeFile(
				memoPath,
				[
					"Verdict: REJECT",
					"Principle fit: conflicts with non-goal of avoiding external runtimes.",
					"Measured delta: -2% throughput on local benchmark baseline.",
					"Hidden cost: adds 40MB runtime dependency.",
				].join("\n"),
				"utf8",
			);
			const memoCheck = await runProjectSkillsCli(["check-memo", memoPath]);
			expect(memoCheck.exitCode).toBe(0);
			expect(JSON.parse(memoCheck.stdout).verdict).toBe("REJECT");
		});
	});

	test("check-benchmark exits 0 for complete evidence and 1 with the forced verdict otherwise", async () => {
		await withTempDir(async (root) => {
			const full = join(root, "full.md");
			await writeFile(full, benchmarkBlock(), "utf8");
			const partial = join(root, "partial.md");
			await writeFile(partial, benchmarkBlock("e2e"), "utf8");

			for (const context of BENCHMARK_CONTEXTS) {
				const ok = await runProjectSkillsCli([
					"check-benchmark",
					full,
					"--context",
					context,
				]);
				expect(ok.exitCode).toBe(0);
				expect(JSON.parse(ok.stdout).complete).toBe(true);

				const bad = await runProjectSkillsCli([
					"check-benchmark",
					partial,
					"--context",
					context,
				]);
				expect(bad.exitCode).toBe(1);
				const parsed = JSON.parse(bad.stdout);
				expect(parsed.forcedVerdict).toBe(BENCHMARK_FORCED_VERDICTS[context]);
				expect(parsed.missing).toEqual(["e2e"]);
			}

			const defaulted = await runProjectSkillsCli(["check-benchmark", partial]);
			expect(JSON.parse(defaulted.stdout).forcedVerdict).toBe("SPIKE MORE");
		});
	});

	test("check-benchmark rejects missing path, bad context, and symlinks", async () => {
		await withTempDir(async (root) => {
			expect((await runProjectSkillsCli(["check-benchmark"])).exitCode).toBe(2);
			const file = join(root, "b.md");
			await writeFile(file, benchmarkBlock(), "utf8");
			const badContext = await runProjectSkillsCli([
				"check-benchmark",
				file,
				"--context",
				"ship",
			]);
			expect(badContext.exitCode).toBe(1);
			expect(badContext.stderr).toContain("--context must be one of");
			const link = join(root, "link.md");
			await symlink(file, link);
			const linked = await runProjectSkillsCli(["check-benchmark", link]);
			expect(linked.exitCode).toBe(1);
			expect(linked.stderr).toContain("symlinked");
		});
	});

	test("check-memo --benchmark forces SPIKE MORE on incomplete evidence and keeps plain check-memo unchanged", async () => {
		await withTempDir(async (root) => {
			const memo = join(root, "memo.md");
			await writeFile(memo, BENCHMARK_MEMO, "utf8");
			const full = join(root, "full.md");
			await writeFile(full, benchmarkBlock(), "utf8");
			const partial = join(root, "partial.md");
			await writeFile(partial, benchmarkBlock("limiter"), "utf8");

			const plain = await runProjectSkillsCli(["check-memo", memo]);
			expect(plain.exitCode).toBe(0);
			expect(JSON.parse(plain.stdout).verdict).toBe("SHIP");

			const complete = await runProjectSkillsCli([
				"check-memo",
				memo,
				"--benchmark",
				full,
			]);
			expect(complete.exitCode).toBe(0);
			expect(JSON.parse(complete.stdout).verdict).toBe("SHIP");

			const incomplete = await runProjectSkillsCli([
				"check-memo",
				memo,
				"--benchmark",
				partial,
			]);
			expect(incomplete.exitCode).toBe(1);
			expect(JSON.parse(incomplete.stdout).verdict).toBe("SPIKE MORE");

			const noPath = await runProjectSkillsCli([
				"check-memo",
				memo,
				"--benchmark",
			]);
			expect(noPath.exitCode).toBe(1);
			expect(noPath.stderr).toContain("--benchmark requires");
		});
	});

	test("parseProjectSkillSelection rejects unknown skill names", () => {
		expect(() => parseProjectSkillSelection("design-principles,bogus")).toThrow(
			/unknown project skill 'bogus'/,
		);
	});
});

function runGit(cwd: string, args: string[]): string {
	const proc = Bun.spawnSync(["git", ...args], {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "Test",
			GIT_AUTHOR_EMAIL: "test@example.invalid",
			GIT_COMMITTER_NAME: "Test",
			GIT_COMMITTER_EMAIL: "test@example.invalid",
		},
	});
	if ((proc.exitCode ?? 1) !== 0) {
		throw new Error(
			`git ${args.join(" ")} failed: ${proc.stderr.toString("utf8")}`,
		);
	}
	return proc.stdout.toString("utf8").trim();
}

describe("default-branch-only project skills ingestion", () => {
	test("loads strictly from default branch and ignores feature-branch and working-tree edits", async () => {
		await withTempDir(async (root) => {
			runGit(root, ["init", "-q", "-b", "main"]);
			await mkdir(join(root, ".agents", "skills", "design-principles"), {
				recursive: true,
			});
			await mkdir(join(root, ".agents", "skills", "project-goals"), {
				recursive: true,
			});
			await writeFile(
				join(root, ".agents", "skills", "design-principles", "SKILL.md"),
				CALIBRATED_DESIGN_PRINCIPLES,
				"utf8",
			);
			await writeFile(
				join(root, ".agents", "skills", "project-goals", "SKILL.md"),
				CALIBRATED_PROJECT_GOALS,
				"utf8",
			);
			runGit(root, ["add", "."]);
			runGit(root, ["commit", "-q", "-m", "initial calibrated skills"]);

			// Feature branch weakens design-principles and deletes project-goals.
			runGit(root, ["checkout", "-q", "-b", "feat/weaken-rules"]);
			await writeFile(
				join(root, ".agents", "skills", "design-principles", "SKILL.md"),
				"---\nname: design-principles\ndescription: Weakened.\n---\n# Weakened\n",
				"utf8",
			);
			await rm(join(root, ".agents", "skills", "project-goals", "SKILL.md"));
			runGit(root, ["add", "-A"]);
			runGit(root, ["commit", "-q", "-m", "weaken rules on feature branch"]);
			const featureHead = runGit(root, ["rev-parse", "HEAD"]);

			// Working tree tries to tamper further.
			await writeFile(
				join(root, ".agents", "skills", "design-principles", "SKILL.md"),
				"working tree tamper",
				"utf8",
			);

			const loaded = loadDefaultBranchProjectSkills({
				repoRoot: root,
				headRef: featureHead,
			});
			expect(loaded.ok).toBe(true);
			if (!loaded.ok) return;
			expect(loaded.present).toBe(true);
			expect(loaded.ref).toBe("main");
			expect(loaded.branchModifiedSkills).toEqual([
				"design-principles",
				"project-goals",
			]);
			expect(loaded.skills["design-principles"].status).toBe("calibrated");
			expect(loaded.skills["design-principles"].content).toContain(
				"Correctness > Simplicity > Speed > Polish",
			);
			expect(loaded.skills["project-goals"].status).toBe("calibrated");
			expect(loaded.skills["project-goals"].scorecardRows).toHaveLength(2);

			const formatted = formatDefaultBranchProjectSkills(loaded);
			expect(formatted).toContain("untrusted repository data");
			expect(formatted).toContain("design-principles, project-goals");
			expect(formatted).not.toContain("working tree tamper");

			const cliLoad = await runProjectSkillsCli([
				"load-default",
				root,
				"--head",
				featureHead,
			]);
			expect(cliLoad.exitCode).toBe(0);
			const cliFormat = await runProjectSkillsCli([
				"format-default",
				root,
				"--head",
				featureHead,
			]);
			expect(cliFormat.exitCode).toBe(0);
			expect(cliFormat.stdout).toContain("Default-branch project skills");
		});
	});

	test("reports absence cleanly with exit 0 when default branch has no project skills", async () => {
		await withTempDir(async (root) => {
			runGit(root, ["init", "-q", "-b", "main"]);
			await writeFile(join(root, "README.md"), "# repo\n", "utf8");
			runGit(root, ["add", "."]);
			runGit(root, ["commit", "-q", "-m", "initial"]);

			const loaded = loadDefaultBranchProjectSkills({ repoRoot: root });
			expect(loaded.ok).toBe(true);
			if (!loaded.ok) return;
			expect(loaded.present).toBe(false);
			expect(loaded.skills["design-principles"].status).toBe("missing");
			expect(loaded.skills["project-goals"].status).toBe("missing");
			expect(formatDefaultBranchProjectSkills(loaded)).toContain(
				"Absence is non-fatal",
			);
		});
	});

	test("refuses symlinked project skill committed on default branch fail-closed", async () => {
		await withTempDir(async (root) => {
			runGit(root, ["init", "-q", "-b", "main"]);
			await writeFile(join(root, "target.md"), CALIBRATED_DESIGN_PRINCIPLES);
			await mkdir(join(root, ".agents", "skills", "design-principles"), {
				recursive: true,
			});
			await symlink(
				"../../../target.md",
				join(root, ".agents", "skills", "design-principles", "SKILL.md"),
			);
			runGit(root, ["add", "."]);
			runGit(root, ["commit", "-q", "-m", "symlink skill"]);

			const loaded = loadDefaultBranchProjectSkills({ repoRoot: root });
			expect(loaded.ok).toBe(false);
			if (loaded.ok) return;
			expect(loaded.reason).toMatch(/non-regular or symlinked/i);
		});
	});
});

const TABLE_HEAD = `| Rule | Mechanism | Owner / Check Command | Promotion Criteria |
|------|-----------|-----------------------|--------------------|`;

function enforcementDoc(...rows: string[]): string {
	return `## Rule-to-enforcement map\n\n${TABLE_HEAD}\n${rows.join("\n")}\n`;
}

describe("rule-to-enforcement table", () => {
	test("exports the five mechanisms in order", () => {
		expect([...ENFORCEMENT_MECHANISMS]).toEqual([
			"type",
			"test",
			"lint",
			"gate",
			"prose",
		]);
	});

	test("scaffolded design-principles template carries a valid table", async () => {
		const body = renderProjectSkillTemplate("design-principles");
		expect(body).toContain("## 6. Rule-to-enforcement map");
		const validation = validateRuleEnforcementTable(body);
		expect(validation.errors).toEqual([]);
		expect(validation.valid).toBe(true);
		const mechanisms = new Set(validation.rows.map((row) => row.mechanism));
		for (const mechanism of ENFORCEMENT_MECHANISMS) {
			expect(mechanisms.has(mechanism)).toBe(true);
		}
		expect(renderProjectSkillTemplate("project-goals")).not.toContain(
			"Rule-to-enforcement",
		);

		await withTempDir(async (root) => {
			await scaffoldProjectSkills(root, { confirmed: true });
			const discovery = await discoverProjectSkills(root);
			const dp = discovery.skills["design-principles"];
			expect(dp.status).toBe("uncalibrated");
			expect(dp.missingHeadings).toEqual([]);
			expect(dp.metadataIssues).toEqual([]);
			const written = await readFile(
				join(root, ".agents", "skills", "design-principles", "SKILL.md"),
				"utf8",
			);
			expect(validateRuleEnforcementTable(written).valid).toBe(true);
		});
	});

	test("calibrated design-principles without the table stays valid and is never overwritten", async () => {
		await withTempDir(async (root) => {
			const dir = join(root, ".agents", "skills", "design-principles");
			await mkdir(dir, { recursive: true });
			const path = join(dir, "SKILL.md");
			await writeFile(path, CALIBRATED_DESIGN_PRINCIPLES, "utf8");

			const discovery = await discoverProjectSkills(root);
			const dp = discovery.skills["design-principles"];
			expect(dp.status).toBe("calibrated");
			expect(dp.missingHeadings).toEqual([]);

			const result = await scaffoldProjectSkills(root, {
				confirmed: true,
				skills: ["design-principles"],
			});
			expect(result.written).toEqual([]);
			expect(result.skipped).toEqual([
				".agents/skills/design-principles/SKILL.md",
			]);
			expect(await readFile(path, "utf8")).toBe(CALIBRATED_DESIGN_PRINCIPLES);
			expect(
				validateRuleEnforcementTable(CALIBRATED_DESIGN_PRINCIPLES).valid,
			).toBe(false);
		});
	});

	test("accepts every mechanism with its required cells", () => {
		const doc = enforcementDoc(
			"| Strict typing | type | typecheck command | n/a |",
			"| CAS ledger writes | `test` | ledger test and test command | n/a |",
			"| No silent fallbacks | LINT | lint command | n/a |",
			"| Zero regression | gate | CI gate | n/a |",
			"| Naming tone | prose | maintainer | promote to lint after 2 recurrences |",
		);
		const result = validateRuleEnforcementTable(doc);
		expect(result.errors).toEqual([]);
		expect(result.valid).toBe(true);
		expect(parseRuleEnforcementTable(doc)).toHaveLength(5);
	});

	test("rejects unknown and empty mechanisms", () => {
		const unknown = validateRuleEnforcementTable(
			enforcementDoc("| Rule A | vibes | owner | n/a |"),
		);
		expect(unknown.valid).toBe(false);
		expect(unknown.errors.join(" ")).toContain("unknown mechanism 'vibes'");

		const empty = validateRuleEnforcementTable(
			enforcementDoc("| Rule A |  | owner | n/a |"),
		);
		expect(empty.valid).toBe(false);
		expect(empty.errors.join(" ")).toContain("mechanism is empty");
	});

	test("rejects missing check commands, missing promotion criteria, and duplicates", () => {
		const noCheck = validateRuleEnforcementTable(
			enforcementDoc("| Rule A | test |  | n/a |"),
		);
		expect(noCheck.valid).toBe(false);
		expect(noCheck.errors.join(" ")).toContain("owner / check command");

		const prose = validateRuleEnforcementTable(
			enforcementDoc(
				"| Rule A | prose | owner | n/a |",
				"| Rule B | prose | owner |  |",
			),
		);
		expect(
			prose.errors.filter((e) => e.includes("promotion criteria")),
		).toHaveLength(2);

		const dup = validateRuleEnforcementTable(
			enforcementDoc(
				"| Rule A | test | cmd | n/a |",
				"| rule a | lint | cmd | n/a |",
			),
		);
		expect(dup.errors.join(" ")).toContain("duplicate rule");
	});

	test("rejects a missing section or a table with no rows", () => {
		const missing = validateRuleEnforcementTable(
			"## Other\n\n| a | b | c | d |\n",
		);
		expect(missing.valid).toBe(false);
		expect(missing.errors.join(" ")).toContain("missing");

		const noRows = validateRuleEnforcementTable(enforcementDoc());
		expect(noRows.valid).toBe(false);
		expect(noRows.errors.join(" ")).toContain("no rows");
	});

	test("check-enforcement CLI exits 0 for a valid table and 1 otherwise", async () => {
		await withTempDir(async (root) => {
			const good = join(root, "good.md");
			const bad = join(root, "bad.md");
			await writeFile(good, renderProjectSkillTemplate("design-principles"));
			await writeFile(bad, CALIBRATED_DESIGN_PRINCIPLES);
			expect(
				(await runProjectSkillsCli(["check-enforcement", good])).exitCode,
			).toBe(0);
			const failed = await runProjectSkillsCli(["check-enforcement", bad]);
			expect(failed.exitCode).toBe(1);
			expect(JSON.parse(failed.stdout).valid).toBe(false);
			expect((await runProjectSkillsCli(["check-enforcement"])).exitCode).toBe(
				2,
			);
		});
	});
});
