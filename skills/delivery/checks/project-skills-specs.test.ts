import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DELIVERY_ROOT =
	process.env.DELIVERY_SKILL_ROOT ?? join(import.meta.dir, "..");
const SKILLS_ROOT =
	process.env.DELIVERY_SKILLS_ROOT ?? join(import.meta.dir, "..", "..");
const PACK_ROOT = join(SKILLS_ROOT, "..");
const FACTORY_DIR = [
	join(PACK_ROOT, "factory"),
	join(SKILLS_ROOT, "_factory"),
].find((dir) => existsSync(join(dir, "agents")));

function workflow(name: string): string {
	return readFileSync(join(DELIVERY_ROOT, "workflows", name), "utf8");
}

function ref(name: string): string {
	return readFileSync(join(DELIVERY_ROOT, "reference", name), "utf8");
}

const PRODUCT_TOKENS =
	/\b(claude|cursor|codex|anthropic|grok|antigravity|gitlab|github|glab|jira|atlassian)\b/i;

describe("target-repo project skills and empirical-research integration", () => {
	test("setup.md checks project skills and offers opt-in --scaffold-project-skills with explicit confirmation", () => {
		const setupDoc = workflow("setup.md");
		expect(setupDoc).toContain('project-skills.ts" discover');
		expect(setupDoc).toContain("--scaffold-project-skills");
		expect(setupDoc).toContain("--confirm-project-skills");
		expect(setupDoc).toContain(
			".agents/skills/{design-principles,project-goals,empirical-research}/SKILL.md",
		);
		expect(setupDoc).not.toMatch(PRODUCT_TOKENS);
	});

	test("empirical-research.md enforces read-only grounding, falsifiable hypothesis, [UNVERIFIED] tagging, and max-6-line validated memo", () => {
		const researchDoc = workflow("empirical-research.md");
		expect(researchDoc).toContain('project-skills.ts" discover');
		expect(researchDoc).toContain('project-skills.ts" check-memo');
		expect(researchDoc).toContain("[UNVERIFIED]");
		expect(researchDoc).toContain("SHIP");
		expect(researchDoc).toContain("REJECT");
		expect(researchDoc).toContain("SPIKE MORE");
		expect(researchDoc).toMatch(/6 non-empty lines|max 6/i);
		expect(researchDoc).toContain("\n## Never\n");
		expect(researchDoc).toContain("\n## Terminal stops\n");
		expect(researchDoc).toContain("\n## Ledger writes\n");
		expect(researchDoc).not.toMatch(PRODUCT_TOKENS);
		expect(researchDoc).not.toMatch(/[\u2013\u2014]/);
	});

	test("conductor, help, entries, and constitution register the read-only research verb", () => {
		const skillDoc = readFileSync(join(DELIVERY_ROOT, "SKILL.md"), "utf8");
		const entriesDoc = ref("entries.md");
		const helpDoc = ref("help.md");
		const constitution = JSON.parse(
			readFileSync(join(DELIVERY_ROOT, "sdlc-constitution.json"), "utf8"),
		) as { stages: Record<string, { writes: string[]; outputs: string[] }> };

		expect(skillDoc).toContain("`^research\\s+.+`");
		expect(skillDoc).toContain("workflows/empirical-research.md");
		expect(entriesDoc).toContain("## Entry — Research");
		expect(entriesDoc).toContain("workflows/empirical-research.md");
		expect(helpDoc).toContain("/delivery research <idea>");
		expect(constitution.stages.research).toBeDefined();
		expect(constitution.stages.research?.writes).toEqual([]);
		expect(constitution.stages.research?.outputs).toContain("decision-memo");
	});

	test("discovery, groom, and retro consult target-repo project skills without auto-mutating them", () => {
		const discoveryDoc = workflow("discovery.md");
		const groomDoc = readFileSync(
			join(SKILLS_ROOT, "groom", "SKILL.md"),
			"utf8",
		);
		const retroDoc = workflow("retro.md");

		expect(discoveryDoc).toContain("project-skills.ts discover");
		expect(discoveryDoc).toContain(
			".agents/skills/{design-principles,project-goals}/SKILL.md",
		);
		expect(groomDoc).toContain(
			".agents/skills/{design-principles,project-goals}/SKILL.md",
		);
		expect(retroDoc).toContain(
			".agents/skills/{design-principles,project-goals}/SKILL.md",
		);
		expect(retroDoc).toContain("30-day pruning");
		expect(discoveryDoc).not.toMatch(PRODUCT_TOKENS);
		expect(groomDoc).not.toMatch(PRODUCT_TOKENS);
		expect(retroDoc).not.toMatch(PRODUCT_TOKENS);
	});

	test("draft, execute, review, ship, and verify consume default-branch project skills tamper-resistantly", () => {
		const draftDoc = readFileSync(
			join(SKILLS_ROOT, "draft", "SKILL.md"),
			"utf8",
		);
		const approachRef = readFileSync(
			join(SKILLS_ROOT, "draft", "reference", "approach-challenge.md"),
			"utf8",
		);
		const executeDoc = readFileSync(
			join(SKILLS_ROOT, "execute", "SKILL.md"),
			"utf8",
		);
		const quickDoc = workflow("quick.md");
		const reviewRulesRef = readFileSync(
			join(SKILLS_ROOT, "code-review-max", "reference", "review-rules.md"),
			"utf8",
		);
		const mrReviewDoc = readFileSync(
			join(SKILLS_ROOT, "mr-review", "SKILL.md"),
			"utf8",
		);
		const readinessDoc = workflow("release-readiness.md");
		const verifyDoc = workflow("post-merge-verify.md");

		expect(draftDoc).toContain('project-skills.ts" load-default');
		expect(approachRef).toContain('project-skills.ts" format-default');
		expect(executeDoc).toContain('project-skills.ts" format-default');
		expect(executeDoc).toContain("project-skills.md");
		expect(quickDoc).toContain('project-skills.ts" format-default');
		expect(quickDoc).toContain("project-skills.md");
		expect(reviewRulesRef).toContain('project-skills.ts" load-default');
		expect(reviewRulesRef).toContain('project-skills.ts" format-default');
		expect(reviewRulesRef).toMatch(/ignore merge-request branch/i);
		expect(mrReviewDoc).toContain('project-skills.ts" load-default');
		expect(readinessDoc).toContain('project-skills.ts" load-default');
		expect(readinessDoc).toContain("What the checks do not");
		expect(readinessDoc).toContain("Must fix before merging");
		expect(verifyDoc).toContain('project-skills.ts" load-default');
		expect(verifyDoc).toContain("Regressed");

		for (const doc of [
			draftDoc,
			approachRef,
			executeDoc,
			reviewRulesRef,
			mrReviewDoc,
			readinessDoc,
			verifyDoc,
		]) {
			expect(doc).not.toMatch(PRODUCT_TOKENS);
		}

		if (FACTORY_DIR) {
			const challenger = readFileSync(
				join(FACTORY_DIR, "agents", "approach-challenger.md"),
				"utf8",
			);
			const holdout = readFileSync(
				join(FACTORY_DIR, "agents", "holdout-reviewer.md"),
				"utf8",
			);
			expect(challenger).toContain("/design-principles");
			expect(challenger).toContain("/project-goals");
			expect(holdout).toContain("/design-principles");
			expect(holdout).toContain("/project-goals");
			expect(challenger).not.toMatch(PRODUCT_TOKENS);
			expect(holdout).not.toMatch(PRODUCT_TOKENS);
		}
	});
});

describe("rule-to-enforcement mapping in retro", () => {
	test("retro Step 7 records the mapping, prefers deterministic enforcement, and links the reference", () => {
		const retroDoc = workflow("retro.md");
		const step7 = retroDoc.slice(
			retroDoc.indexOf("### 7. Choose the fix level"),
			retroDoc.indexOf("### 8. Prove each proposal"),
		);
		expect(step7).toContain("rule-to-enforcement mapping");
		expect(step7).toContain("`type | test | lint | gate | prose`");
		expect(step7).toMatch(/deterministic enforcement/);
		expect(step7).toMatch(/over `prose`/);
		expect(step7).toContain("reference/rule-to-enforcement.md");
		expect(retroDoc).not.toMatch(PRODUCT_TOKENS);
		expect(retroDoc).not.toMatch(/[\u2013\u2014]/);
	});

	test("reference/rule-to-enforcement.md defines the five mechanisms, table format, and validator", () => {
		const doc = ref("rule-to-enforcement.md");
		for (const mechanism of ["type", "test", "lint", "gate", "prose"]) {
			expect(doc).toContain(`| \`${mechanism}\` |`);
		}
		expect(doc).toContain(
			"| Rule | Mechanism | Owner / Check Command | Promotion Criteria |",
		);
		expect(doc).toContain("Promotion Criteria");
		expect(doc).toContain('project-skills.ts" check-enforcement');
		expect(doc).toMatch(/never overwrites a calibrated skill/);
		expect(doc).not.toMatch(PRODUCT_TOKENS);
		expect(doc).not.toMatch(/[\u2013\u2014]/);
	});
});
