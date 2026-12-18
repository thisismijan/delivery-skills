import { afterEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	PACK_ROOT,
	SKILL_QUALITY_ALLOWLIST,
	SKILL_QUALITY_CHECK_INVOCATION,
	SKILL_QUALITY_HYGIENE_INVOCATION,
	auditPromptHygiene,
	checkAllowlist,
	classifyImperativeLine,
	hasInlineRationale,
	workflowQualityIssues,
} from "./skill-quality";

const SPEC = { file: "golden.md", stepSections: ["Steps"] };

const golden = `# Golden

## Steps

1. Read the change with \`scripts/find-change.ts\`.
2. Draft the plan. Verify: the plan file exists.

## Error recovery

| Failure | Fix |
|---------|-----|
| find-change exits 1 | Run \`scripts/find-change.ts\` again with the key, or escalate |
`;

describe("workflowQualityIssues", () => {
	test("a golden workflow passes", () => {
		expect(workflowQualityIssues(SPEC, golden)).toEqual([]);
	});

	test("a numbered step with no soft verify is named", () => {
		const text = golden.replace(
			"2. Draft the plan. Verify: the plan file exists.",
			"2. Draft the plan.",
		);
		expect(workflowQualityIssues(SPEC, text)).toEqual([
			"golden.md: step 2 (Draft the plan.) has no soft verify. Add a command, script, or `Verify:` cue.",
		]);
	});

	test("heading steps take their verify from the section body", () => {
		const text = `## Steps\n\n### 1. Draft\n\nJust do it.\n\n### 2. Build\n\nRun \`bun test\`.\n\n${golden.split("## Error recovery")[1]?.replace(/^/, "## Error recovery")}`;
		expect(workflowQualityIssues(SPEC, text)).toEqual([
			"golden.md: step 1 (Draft) has no soft verify. Add a command, script, or `Verify:` cue.",
		]);
	});

	test("a workflow with no numbered steps in the named section fails", () => {
		expect(
			workflowQualityIssues(SPEC, golden.replace("## Steps", "## Other")),
		).toContain('golden.md: section "Steps" has no numbered steps.');
	});

	test("a missing recovery section fails", () => {
		const text = golden.split("## Error recovery")[0] as string;
		expect(workflowQualityIssues(SPEC, text)).toEqual([
			"golden.md: no `## Error recovery` section with a Failure | Fix table.",
		]);
	});

	test("a recovery table without Failure and Fix headers fails", () => {
		const text = golden.replace("| Failure | Fix |", "| Condition | Action |");
		expect(workflowQualityIssues(SPEC, text)).toEqual([
			"golden.md: no `## Error recovery` section with a Failure | Fix table.",
		]);
	});

	test.each(["try again", "Try again.", "TRY AGAIN"])(
		"a row whose only fix is %p is named",
		(fix) => {
			const text = golden.replace(
				"Run `scripts/find-change.ts` again with the key, or escalate",
				fix,
			);
			expect(workflowQualityIssues(SPEC, text)).toEqual([
				'golden.md: recovery row "find-change exits 1" has only "try again" as its fix. Name a script, command, or escalate path.',
			]);
		},
	);
});

describe("the allowlist", () => {
	test("names real workflow files, each once", () => {
		const files = SKILL_QUALITY_ALLOWLIST.map((spec) => spec.file);
		expect(new Set(files).size).toBe(files.length);
		for (const file of files)
			expect(existsSync(join(PACK_ROOT, file))).toBe(true);
	});

	test("every allowlisted workflow passes the check", () => {
		expect(checkAllowlist()).toEqual([]);
	});

	test("a planted missing recovery table fails the allowlist check", () => {
		const first = SKILL_QUALITY_ALLOWLIST[0];
		if (!first) throw new Error("allowlist is empty");
		const real = readFileSync(join(PACK_ROOT, first.file), "utf8");
		const planted = real.replace(/^## Error recovery$/m, "## Notes");
		expect(checkAllowlist(() => planted)).not.toEqual([]);
	});
});

test("the CLI exits zero on the real pack and non-zero on a failing one", () => {
	const ok = Bun.spawnSync([
		"bun",
		join(import.meta.dir, "skill-quality.ts"),
		"check",
	]);
	expect(ok.exitCode).toBe(0);
	const usage = Bun.spawnSync([
		"bun",
		join(import.meta.dir, "skill-quality.ts"),
	]);
	expect(usage.exitCode).toBe(2);
	expect(SKILL_QUALITY_CHECK_INVOCATION).toBe("scripts/skill-quality.ts check");
});

describe("verify cues", () => {
	const withStep = (step: string) =>
		golden.replace("2. Draft the plan. Verify: the plan file exists.", step);

	test("a slash command alone is not a soft verify", () => {
		const issues = workflowQualityIssues(
			SPEC,
			withStep("2. Resume with `/delivery auto` when ready."),
		);
		expect(issues).toHaveLength(1);
		expect(issues[0]).toContain("step 2");
	});

	test("bare require or confirm wording is not a soft verify", () => {
		for (const step of [
			"2. Confirm the plan with the operator.",
			"2. The plan is required before building.",
		]) {
			expect(workflowQualityIssues(SPEC, withStep(step))).toHaveLength(1);
		}
	});

	test("a script or explicit Verify cue still passes", () => {
		for (const step of [
			"2. Run `scripts/find-change.ts` for the key.",
			"2. Draft. Verify: the file exists.",
		]) {
			expect(workflowQualityIssues(SPEC, withStep(step))).toEqual([]);
		}
	});
});

describe("prompt hygiene audit", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	function createTempRepo(): string {
		const dir = mkdtempSync(join(tmpdir(), "skill-hygiene-"));
		tempDirs.push(dir);
		mkdirSync(join(dir, "skills", "sample"), { recursive: true });
		return dir;
	}

	test("classifies hook-enforced imperatives across known deterministic guards", () => {
		const cases: Array<[string, string]> = [
			["NEVER force-push to main.", "commit-guard.ts"],
			["You MUST NOT run git reset --hard.", "commit-guard.ts"],
			[
				"NEVER include AI attribution or Co-Authored-By trailers.",
				"commit-guard.ts",
			],
			[
				"The worker MUST NOT merge or close a merge request.",
				"commit-guard.ts",
			],
			["NEVER delete existing assertions or skip tests.", "bar-guard.ts"],
			["ALWAYS run delivery step before mutating stages.", "step-gate.ts"],
			[
				"Every ticket MUST have at most 3 acceptance criteria.",
				"verify-ticket.ts",
			],
			["Worker brief CONTEXT MUST NOT paste log bodies.", "brief-lint.ts"],
			[
				"You MUST deliver only the approved scope in the run-contract.",
				"sdlc-constitution.ts",
			],
			["ALWAYS check ledger generation CAS before writes.", "ledger-store.ts"],
			[
				"CRITICAL: allowlisted workflows MUST include an error recovery table.",
				"skill-quality.ts",
			],
		];
		for (const [line, expectedGuard] of cases) {
			const result = classifyImperativeLine(line);
			expect(result.category, line).toBe("hook-enforced");
			expect(result.guard, line).toBe(expectedGuard);
		}
	});

	test("classifies deterministically-enforceable imperatives and flags them as enforceable-in-code", () => {
		const cases = [
			"ALWAYS run biome formatting on every changed TypeScript file.",
			"Files MUST stay under 300 lines.",
			"Output MUST be valid JSON matching the schema.",
			"CLI commands MUST exit code 0 on clean input.",
			"Branch names MUST follow conventional commits and lowercase branch naming.",
			"NEVER commit hardcoded secrets or API keys.",
		];
		for (const line of cases) {
			const result = classifyImperativeLine(line);
			expect(result.category, line).toBe("deterministically-enforceable");
		}
	});

	test("classifies contextual guidance as judgement", () => {
		const cases = [
			"IMPORTANT: ask clarifying questions when product intent is ambiguous.",
			"Every grilling question MUST cite concrete domain terminology from the report.",
			"ALWAYS explain design tradeoffs clearly before handing off.",
		];
		for (const line of cases) {
			const result = classifyImperativeLine(line);
			expect(result.category, line).toBe("judgement");
		}
	});

	test("detects inline rationale across causal conjunctions, verbs, and explanatory parentheticals", () => {
		expect(
			hasInlineRationale(
				"NEVER force-push because it rewrites shared history.",
			),
		).toBe(true);
		expect(
			hasInlineRationale(
				"MUST cite a module path so that reviewers can verify claims.",
			),
		).toBe(true);
		expect(
			hasInlineRationale(
				"ALWAYS keep diffs small, otherwise review quality drops.",
			),
		).toBe(true);
		expect(
			hasInlineRationale(
				"IMPORTANT: pin the commit SHA (prevents reviewing a moving branch).",
			),
		).toBe(true);
		expect(
			hasInlineRationale(
				"NEVER skip verification (avoids shipping broken builds).",
			),
		).toBe(true);
		expect(
			hasInlineRationale(
				"MUST isolate worker state (shared state corrupts parallel worker runs).",
			),
		).toBe(true);

		expect(hasInlineRationale("NEVER force-push.")).toBe(false);
		expect(
			hasInlineRationale("IMPORTANT: cite the module name (e.g., foo)."),
		).toBe(false);
		expect(
			hasInlineRationale("CRITICAL: verify local mode (stage3-readiness.ts)."),
		).toBe(false);
		expect(hasInlineRationale("REQUIRED: run the review first.")).toBe(false);
	});

	test("emits all three advisory finding kinds and leaves justified hook/judgement rules clean", () => {
		const repo = createTempRepo();
		writeFileSync(
			join(repo, "skills", "sample", "SKILL.md"),
			[
				"# Sample skill",
				"",
				"NEVER force-push to shared branches.",
				"NEVER force-push to shared branches because it rewrites history.",
				"ALWAYS keep files under 200 lines so that reviews stay focused.",
				"IMPORTANT: state assumptions before proposing architecture.",
				"IMPORTANT: state assumptions before proposing architecture so that reviewers catch hidden constraints.",
				"",
				"```markdown",
				"NEVER merge MRs inside fenced backtick code.",
				"MUST NOT pass through fences.",
				"```",
				"",
				"~~~bash",
				"CRITICAL: ignored inside tilde fences too.",
				"~~~",
				"",
				"Valid enum tokens are `MUST`, `NEVER`, and `IMPORTANT`.",
				"",
			].join("\n"),
		);

		const report = auditPromptHygiene({ repoRoot: repo });
		expect(report.ok).toBe(true);
		expect(report.scannedFiles).toEqual(["skills/sample/SKILL.md"]);
		expect(report.totalImperatives).toBe(5);
		expect(report.counts).toEqual({
			hookEnforced: 2,
			deterministicallyEnforceable: 1,
			judgement: 2,
		});
		expect(report.findings).toHaveLength(3);
		expect(report.findings[0]).toMatchObject({
			file: "skills/sample/SKILL.md",
			line: 3,
			keyword: "NEVER",
			category: "hook-enforced",
			finding: "duplicate-without-rationale",
			hasRationale: false,
			guard: "commit-guard.ts",
		});
		expect(report.findings[1]).toMatchObject({
			file: "skills/sample/SKILL.md",
			line: 5,
			keyword: "ALWAYS",
			category: "deterministically-enforceable",
			finding: "enforceable-in-code",
			hasRationale: true,
		});
		expect(report.findings[2]).toMatchObject({
			file: "skills/sample/SKILL.md",
			line: 6,
			keyword: "IMPORTANT",
			category: "judgement",
			finding: "judgement-missing-rationale",
			hasRationale: false,
		});
	});

	test("scans optional CLAUDE.md and AGENTS.md by default and supports explicit --files", () => {
		const repo = createTempRepo();
		writeFileSync(
			join(repo, "skills", "sample", "SKILL.md"),
			"MUST NOT run git reset --hard.\n",
		);
		writeFileSync(
			join(repo, "AGENTS.md"),
			"ALWAYS format code with biome before committing.\n",
		);
		writeFileSync(
			join(repo, "CLAUDE.md"),
			"CRITICAL: explain every architectural tradeoff.\n",
		);
		writeFileSync(
			join(repo, "EXTRA.md"),
			"REQUIRED: follow conventional commits.\n",
		);

		const defaultReport = auditPromptHygiene({ repoRoot: repo });
		expect(defaultReport.ok).toBe(true);
		expect(defaultReport.scannedFiles).toEqual([
			"AGENTS.md",
			"CLAUDE.md",
			"skills/sample/SKILL.md",
		]);
		expect(defaultReport.totalImperatives).toBe(3);
		expect(defaultReport.counts).toEqual({
			hookEnforced: 1,
			deterministicallyEnforceable: 1,
			judgement: 1,
		});

		const filteredReport = auditPromptHygiene({
			repoRoot: repo,
			files: ["EXTRA.md", "AGENTS.md"],
		});
		expect(filteredReport.ok).toBe(true);
		expect(filteredReport.scannedFiles).toEqual(["AGENTS.md", "EXTRA.md"]);
		expect(filteredReport.totalImperatives).toBe(2);
		expect(filteredReport.counts).toEqual({
			hookEnforced: 0,
			deterministicallyEnforceable: 2,
			judgement: 0,
		});
	});

	test("captures MUST NOT as a single keyword rather than MUST", () => {
		const repo = createTempRepo();
		writeFileSync(
			join(repo, "skills", "sample", "SKILL.md"),
			"Workers MUST NOT include AI attribution.\n",
		);
		const report = auditPromptHygiene({ repoRoot: repo });
		expect(report.findings).toHaveLength(1);
		expect(report.findings[0]?.keyword).toBe("MUST NOT");
		expect(report.findings[0]?.keywords).toEqual(["MUST NOT"]);
	});

	test("CLI hygiene subcommand emits deterministic JSON, exits 0, supports --files, and keeps check green", () => {
		const repo = createTempRepo();
		writeFileSync(
			join(repo, "skills", "sample", "SKILL.md"),
			"NEVER merge MRs directly.\n",
		);
		writeFileSync(join(repo, "AGENTS.md"), "ALWAYS use valid JSON output.\n");

		const script = join(import.meta.dir, "skill-quality.ts");
		const run1 = Bun.spawnSync(["bun", script, "hygiene", repo]);
		const run2 = Bun.spawnSync(["bun", script, "hygiene", repo]);
		expect(run1.exitCode).toBe(0);
		expect(run2.exitCode).toBe(0);
		expect(run1.stdout.toString()).toBe(run2.stdout.toString());

		const parsed = JSON.parse(run1.stdout.toString());
		expect(parsed).toMatchObject({
			ok: true,
			scannedFiles: ["AGENTS.md", "skills/sample/SKILL.md"],
			totalImperatives: 2,
			counts: {
				hookEnforced: 1,
				deterministicallyEnforceable: 1,
				judgement: 0,
			},
		});
		expect(parsed.findings).toHaveLength(2);

		const onlyAgents = Bun.spawnSync([
			"bun",
			script,
			"hygiene",
			repo,
			"--files",
			"AGENTS.md",
		]);
		expect(onlyAgents.exitCode).toBe(0);
		expect(JSON.parse(onlyAgents.stdout.toString()).scannedFiles).toEqual([
			"AGENTS.md",
		]);

		const missingFile = Bun.spawnSync([
			"bun",
			script,
			"hygiene",
			repo,
			"--files",
			"does-not-exist.md",
		]);
		expect(missingFile.exitCode).toBe(1);

		const emptyFilesFlag = Bun.spawnSync([
			"bun",
			script,
			"hygiene",
			repo,
			"--files",
		]);
		expect(emptyFilesFlag.exitCode).toBe(2);

		const realPackHygiene = Bun.spawnSync(["bun", script, "hygiene"]);
		expect(realPackHygiene.exitCode).toBe(0);
		const realParsed = JSON.parse(realPackHygiene.stdout.toString());
		expect(realParsed.ok).toBe(true);
		expect(realParsed.scannedFiles.length).toBeGreaterThan(0);

		const realPackCheck = Bun.spawnSync(["bun", script, "check"]);
		expect(realPackCheck.exitCode).toBe(0);
		expect(SKILL_QUALITY_HYGIENE_INVOCATION).toBe(
			"scripts/skill-quality.ts hygiene [repo-root] [--files <path>...]",
		);
	});
});
