import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	PACK_ROOT,
	SKILL_QUALITY_ALLOWLIST,
	SKILL_QUALITY_CHECK_INVOCATION,
	checkAllowlist,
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
