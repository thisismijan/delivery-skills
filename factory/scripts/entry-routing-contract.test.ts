import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ENTRY_ROUTE_INVOCATION } from "./entry-route";
import { scanGenericBoundary } from "./generic-boundary";
import { currentSizes, readCeilings, skillSizeIssues } from "./skill-size";
import {
	WORKSPACE_DISCOVER_INVOCATION,
	WORKSPACE_RESOLVE_INVOCATION,
} from "./workspace-repos";

const root = join(import.meta.dir, "..", "..");
const skill = readFileSync(join(root, "skills/delivery/SKILL.md"), "utf8");
const entries = readFileSync(
	join(root, "skills/delivery/reference/entries.md"),
	"utf8",
);
const reference = readFileSync(join(root, "docs/reference.md"), "utf8");

function between(doc: string, from: string, to: string): string {
	const start = doc.indexOf(from);
	expect(start).toBeGreaterThanOrEqual(0);
	const end = doc.indexOf(to, start + from.length);
	return doc.slice(start, end < 0 ? undefined : end);
}

function normalised(doc: string): string {
	return doc
		.replaceAll('"${FACTORY_ROOT}/scripts/', "scripts/")
		.replaceAll('.ts"', ".ts");
}

describe("the conductor points at routing and workspace resolution", () => {
	test("The conductor instructions order resolution before repository checks", () => {
		const text = normalised(skill);
		expect(text).toContain("scripts/workspace-repos.ts discover");
		expect(text.indexOf("scripts/workspace-repos.ts")).toBeLessThan(
			text.indexOf("scripts/work-item-config.ts"),
		);
		const phase1 = between(skill, "## Phase 1", "\n## Capabilities");
		const step = between(phase1, "\n1. ", "\n2. ");
		expect(step).toContain("workspace-repos.ts");
		expect(step).toMatch(/\bHelp\b/);
		expect(step).not.toMatch(/doctor/i);
		expect(step).toContain("pack's own clone");
		expect(step).toContain("Workspace resolution");

		const section = between(entries, "## Workspace resolution", "\n## ");
		expect(normalised(section)).toContain(
			"scripts/workspace-repos.ts discover",
		);
		expect(normalised(section)).toContain("scripts/workspace-repos.ts resolve");
		expect(section).toMatch(/only once|once per session|ask once/i);
		expect(section).toMatch(/never clones?/i);
		expect(section).toContain("working directory");
		expect(section).toContain("listId");
		expect(section).toMatch(/original arguments/);
		expect(section).toMatch(/stops/);
		expect(section).not.toMatch(/exempt.*doctor|doctor.*exempt/i);

		const routingChecks = between(entries, "## Routing checks", "\n## ");
		expect(routingChecks).toContain("Workspace resolution");
		expect(routingChecks.indexOf("Workspace resolution")).toBeLessThan(
			routingChecks.indexOf("Bug"),
		);
	});

	test("The conductor points at routing and stays within its ceiling", () => {
		const text = normalised(skill);
		expect(text).toContain("scripts/entry-route.ts");
		expect(skill).toContain("Natural-language entries");
		const phase0 = between(skill, "## Phase 0", "## Phase 1");
		expect(phase0.indexOf("entry-route.ts")).toBeLessThan(
			phase0.indexOf("| Match | Entry | Runs |"),
		);

		const section = between(entries, "## Natural-language entries", "\n## ");
		expect(normalised(section)).toContain(ENTRY_ROUTE_INVOCATION);
		expect(section).toMatch(/canonical/);
		expect(section).toMatch(/clarify/);
		expect(section).toMatch(/typing the slash verb|slash command/i);
		for (const word of ["status", "review", "ship", "doctor", "sessions"]) {
			expect(section).toContain(word);
		}

		expect(between(skill, "## Phase 0", "## Phase 1")).toMatch(
			/`prose` reply to a `clarify` asks again/,
		);
		expect(section).toMatch(/reply to a\s+`clarify`/);
		expect(section).toMatch(/never\s+starts an entry/);
		expect(section).toMatch(/Any other exit code/);
		const header = between(entries, "# Entry details", "## Routing checks");
		expect(header).toContain("Natural-language entries");
		expect(header).toMatch(/before the\s+Phase 0 table/);

		const sizes = currentSizes();
		const ceilings = readCeilings();
		expect(skillSizeIssues(ceilings, sizes)).toEqual([]);
		expect(sizes["skills/delivery/SKILL.md"]).toBeLessThanOrEqual(
			ceilings["skills/delivery/SKILL.md"] ?? 0,
		);
		expect(scanGenericBoundary()).toEqual([]);
	});

	test("The orchestration reference keeps the model naming rule", () => {
		const orchestration = readFileSync(
			join(root, "skills/delivery/reference/orchestration.md"),
			"utf8",
		);
		expect(orchestration.replace(/\s+/g, " ")).toContain(
			"never infer a name from the catalogue",
		);
	});

	test("The reference documents both scripts", () => {
		const text = normalised(reference);
		expect(text).toContain(WORKSPACE_DISCOVER_INVOCATION);
		expect(text).toContain(WORKSPACE_RESOLVE_INVOCATION);
		expect(text).toContain(ENTRY_ROUTE_INVOCATION);
	});
});
