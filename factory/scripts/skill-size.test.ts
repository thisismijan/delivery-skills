import { afterEach, describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	COLD_START_PATHS,
	FRONTMATTER_DESCRIPTIONS_KEY,
	PACK_ROOT,
	SKILL_SIZE_RAISE_INVOCATION,
	agentFiles,
	currentColdStartSizes,
	currentSizes,
	frontmatterDescriptionBytes,
	readCeilings,
	runSkillSizeCli,
	skillFiles,
	skillSizeIssues,
	workflowFiles,
} from "./skill-size";

const tempDirs: string[] = [];
afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function createTempPackCopy(): string {
	const dir = mkdtempSync(join(tmpdir(), "skill-size-pack-"));
	tempDirs.push(dir);
	cpSync(join(PACK_ROOT, "skills"), join(dir, "skills"), { recursive: true });
	mkdirSync(join(dir, "factory"), { recursive: true });
	cpSync(join(PACK_ROOT, "factory", "agents"), join(dir, "factory", "agents"), {
		recursive: true,
	});
	cpSync(
		join(PACK_ROOT, "factory", "RUNTIME.md"),
		join(dir, "factory", "RUNTIME.md"),
	);
	cpSync(
		join(PACK_ROOT, "factory", "skill-size-ceilings.json"),
		join(dir, "factory", "skill-size-ceilings.json"),
	);
	return dir;
}

describe("pack size ceilings", () => {
	test("every tracked skill, delivery workflow, subagent prompt, cold-start budget, and frontmatter description total is within its recorded ceiling", () => {
		const ceilings = readCeilings();
		const sizes = currentSizes();
		expect(skillSizeIssues(ceilings, sizes)).toEqual([]);
		expect(skillFiles().length).toBeGreaterThanOrEqual(8);
		expect(workflowFiles().length).toBeGreaterThanOrEqual(14);
		expect(agentFiles().length).toBeGreaterThanOrEqual(14);
		expect(COLD_START_PATHS).toEqual({
			"cold-start:single-step": [
				"skills/delivery/SDLC-CONSTITUTION.md",
				"factory/RUNTIME.md",
				"skills/delivery/SKILL.md",
				"skills/delivery/workflows/delivery-ledger.md",
				"skills/delivery/reference/next-step-table.md",
			],
			"cold-start:auto": [
				"skills/delivery/SDLC-CONSTITUTION.md",
				"factory/RUNTIME.md",
				"skills/delivery/SKILL.md",
				"skills/delivery/workflows/delivery-ledger.md",
				"skills/delivery/reference/next-step-table.md",
				"skills/delivery/workflows/auto.md",
			],
			"cold-start:draft": [
				"skills/delivery/SDLC-CONSTITUTION.md",
				"factory/RUNTIME.md",
				"skills/draft/SKILL.md",
			],
			"cold-start:execute": [
				"skills/delivery/SDLC-CONSTITUTION.md",
				"factory/RUNTIME.md",
				"skills/execute/SKILL.md",
			],
			"cold-start:review": [
				"skills/delivery/SDLC-CONSTITUTION.md",
				"factory/RUNTIME.md",
				"skills/delivery/workflows/mr-review-to-ready.md",
				"skills/code-review-max/SKILL.md",
				"skills/mr-review/SKILL.md",
			],
		});
		expect(FRONTMATTER_DESCRIPTIONS_KEY in ceilings).toBe(true);
		expect(frontmatterDescriptionBytes()).toBeGreaterThan(0);
		for (const [key, constituents] of Object.entries(COLD_START_PATHS)) {
			expect(key in ceilings).toBe(true);
			const expectedSum = constituents.reduce(
				(sum, rel) => sum + statSync(join(PACK_ROOT, rel)).size,
				0,
			);
			expect(sizes[key], key).toBe(expectedSum);
		}
		// ROAD-5: cold-start:auto must stay at least 30% below its prior 69423 ceiling.
		expect(ceilings["cold-start:auto"]).toBeLessThanOrEqual(
			Math.floor(69423 * 0.7),
		);
	});

	test("a skill, workflow, agent, cold-start budget, or frontmatter description sum larger than its ceiling fails and is named", () => {
		expect(
			skillSizeIssues(
				{
					"skills/execute/SKILL.md": 100,
					"skills/delivery/workflows/auto.md": 200,
					"factory/agents/implementer.md": 300,
					"cold-start:auto": 500,
					[FRONTMATTER_DESCRIPTIONS_KEY]: 400,
				},
				{
					"skills/execute/SKILL.md": 101,
					"skills/delivery/workflows/auto.md": 205,
					"factory/agents/implementer.md": 309,
					"cold-start:auto": 510,
					[FRONTMATTER_DESCRIPTIONS_KEY]: 401,
				},
			),
		).toEqual([
			`skills/execute/SKILL.md is 101 bytes, over its ceiling of 100. Slim it, or raise the ceiling deliberately with ${SKILL_SIZE_RAISE_INVOCATION}.`,
			`skills/delivery/workflows/auto.md is 205 bytes, over its ceiling of 200. Slim it, or raise the ceiling deliberately with ${SKILL_SIZE_RAISE_INVOCATION}.`,
			`factory/agents/implementer.md is 309 bytes, over its ceiling of 300. Slim it, or raise the ceiling deliberately with ${SKILL_SIZE_RAISE_INVOCATION}.`,
			`cold-start:auto is 510 bytes, over its ceiling of 500. Slim it, or raise the ceiling deliberately with ${SKILL_SIZE_RAISE_INVOCATION}.`,
			`${FRONTMATTER_DESCRIPTIONS_KEY} is 401 bytes, over its ceiling of 400. Slim it, or raise the ceiling deliberately with ${SKILL_SIZE_RAISE_INVOCATION}.`,
		]);
	});

	test("a new target without a ceiling, or a ceiling for a removed target, is reported", () => {
		expect(
			skillSizeIssues(
				{ "skills/old/SKILL.md": 10 },
				{ "skills/new/SKILL.md": 5 },
			),
		).toEqual([
			`skills/new/SKILL.md has no recorded size ceiling. Record one with ${SKILL_SIZE_RAISE_INVOCATION}.`,
			"skills/old/SKILL.md has a ceiling but no such tracked target exists.",
		]);
	});

	test("a missing cold-start constituent file fails closed naming the budget and path", () => {
		const copy = createTempPackCopy();
		rmSync(join(copy, "factory", "RUNTIME.md"));
		expect(() => currentColdStartSizes(copy)).toThrow(/factory\/RUNTIME\.md/);
		const result = runSkillSizeCli(["check"], { packRoot: copy });
		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain("factory/RUNTIME.md");
	});
});

describe("skill-size CLI check and raise", () => {
	test("growing a workflow fails check naming the workflow and affected cold-start budget, and raise updates only the named target", () => {
		const copy = createTempPackCopy();
		const autoPath = join(copy, "skills", "delivery", "workflows", "auto.md");
		const priorAutoCeiling =
			readCeilings(join(copy, "factory", "skill-size-ceilings.json"))[
				"skills/delivery/workflows/auto.md"
			] ?? 0;
		writeFileSync(autoPath, `${readFileSync(autoPath, "utf8")}\nextra bytes\n`);

		const failed = runSkillSizeCli(["check"], { packRoot: copy });
		expect(failed.exitCode).toBe(1);
		expect(failed.stderr).toContain("skills/delivery/workflows/auto.md");
		expect(failed.stderr).toContain("cold-start:auto");

		const raisedWorkflow = runSkillSizeCli(
			["raise", "skills/delivery/workflows/auto.md"],
			{ packRoot: copy },
		);
		expect(raisedWorkflow.exitCode).toBe(0);
		expect(
			JSON.parse(raisedWorkflow.stdout)["skills/delivery/workflows/auto.md"],
		).toBeGreaterThan(priorAutoCeiling);

		const stillFailedBudget = runSkillSizeCli(["check"], { packRoot: copy });
		expect(stillFailedBudget.exitCode).toBe(1);
		expect(stillFailedBudget.stderr).not.toContain(
			"skills/delivery/workflows/auto.md",
		);
		expect(stillFailedBudget.stderr).toContain("cold-start:auto");

		const raisedBudget = runSkillSizeCli(["raise", "cold-start:auto"], {
			packRoot: copy,
		});
		expect(raisedBudget.exitCode).toBe(0);
		expect(JSON.parse(raisedBudget.stdout)).toHaveProperty("cold-start:auto");

		const passed = runSkillSizeCli(["check"], { packRoot: copy });
		expect(passed.exitCode, passed.stderr).toBe(0);
	});

	test("growing an agent prompt or frontmatter description fails check and raise updates each target", () => {
		const copy = createTempPackCopy();
		const agentPath = join(copy, "factory", "agents", "implementer.md");
		writeFileSync(agentPath, `${readFileSync(agentPath, "utf8")}\nextra\n`);

		const failedAgent = runSkillSizeCli(["check"], { packRoot: copy });
		expect(failedAgent.exitCode).toBe(1);
		expect(failedAgent.stderr).toContain("factory/agents/implementer.md");

		expect(
			runSkillSizeCli(["raise", "factory/agents/implementer.md"], {
				packRoot: copy,
			}).exitCode,
		).toBe(0);
		expect(runSkillSizeCli(["check"], { packRoot: copy }).exitCode).toBe(0);

		const skillPath = join(copy, "skills", "openspec-archive", "SKILL.md");
		writeFileSync(
			skillPath,
			readFileSync(skillPath, "utf8").replace(
				"after merge.",
				"after merge with extra description text.",
			),
		);
		const failedDesc = runSkillSizeCli(["check"], { packRoot: copy });
		expect(failedDesc.exitCode).toBe(1);
		expect(failedDesc.stderr).toContain(FRONTMATTER_DESCRIPTIONS_KEY);
		expect(failedDesc.stderr).toContain("skills/openspec-archive/SKILL.md");

		expect(
			runSkillSizeCli(["raise", "skills/openspec-archive/SKILL.md"], {
				packRoot: copy,
			}).exitCode,
		).toBe(0);
		expect(
			runSkillSizeCli(["raise", FRONTMATTER_DESCRIPTIONS_KEY], {
				packRoot: copy,
			}).exitCode,
		).toBe(0);
		expect(runSkillSizeCli(["check"], { packRoot: copy }).exitCode).toBe(0);
	});

	test("raise rejects an untracked target and invalid arguments exit 2", () => {
		const copy = createTempPackCopy();
		const badTarget = runSkillSizeCli(["raise", "skills/nope/SKILL.md"], {
			packRoot: copy,
		});
		expect(badTarget.exitCode).toBe(1);
		expect(badTarget.stderr).toContain("skills/nope/SKILL.md");

		const badUsage = runSkillSizeCli(["unknown"], { packRoot: copy });
		expect(badUsage.exitCode).toBe(2);
		expect(badUsage.stderr).toContain(SKILL_SIZE_RAISE_INVOCATION);
	});
});

test("the conventions say how a ceiling is raised", () => {
	const conventions = readFileSync(
		join(import.meta.dir, "..", "CONVENTIONS.md"),
		"utf8",
	).replace(/\s+/g, " ");
	expect(conventions).toContain("`factory/skill-size-ceilings.json`");
	expect(conventions).toContain(
		SKILL_SIZE_RAISE_INVOCATION.replace("scripts/", ""),
	);
	expect(SKILL_SIZE_RAISE_INVOCATION).toBe(
		"scripts/skill-size.ts raise <target>",
	);
});
