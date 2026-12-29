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
	PROJECT_SKILL_NAMES,
	checkProjectSkills,
	discoverProjectSkills,
	extractUnfilledPlaceholders,
	formatDefaultBranchProjectSkills,
	formatProjectSkillsInitLine,
	loadDefaultBranchProjectSkills,
	parseProjectSkillSelection,
	parseScorecardRows,
	projectSkillRelativePath,
	renderProjectSkillTemplate,
	runProjectSkillsCli,
	scaffoldProjectSkills,
	validateResearchMemo,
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
