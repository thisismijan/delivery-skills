import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const DELIVERY_ROOT =
	process.env.DELIVERY_SKILL_ROOT ?? join(import.meta.dir, "..");
const SKILLS_ROOT =
	process.env.DELIVERY_SKILLS_ROOT ?? join(import.meta.dir, "..", "..");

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
});
