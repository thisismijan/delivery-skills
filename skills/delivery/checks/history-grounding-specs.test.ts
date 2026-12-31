import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scanText } from "../../../factory/scripts/generic-boundary";
import {
	SKILL_QUALITY_ALLOWLIST,
	workflowQualityIssues,
} from "../../../factory/scripts/skill-quality";
import {
	readCeilings,
	runSkillSizeCli,
} from "../../../factory/scripts/skill-size";

const PACK_ROOT = join(import.meta.dir, "..", "..", "..");
const read = (path: string) => readFileSync(join(PACK_ROOT, path), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");

const EXPLORER = "factory/agents/groom-explorer.md";
const ANALYST = "factory/agents/feasibility-analyst.md";
const DEBUG = "skills/delivery/workflows/debug.md";
const REFERENCE = "skills/delivery/reference/history-grounding.md";
const TOUCHED = [EXPLORER, ANALYST, DEBUG, REFERENCE];

const PRODUCT_NAMES =
	/\b(github|gitlab|glab|jira|atlassian|linear|bitbucket|claude|cursor|codex|anthropic)\b|\b(PRs?|MRs?)\b/i;
const DASHES = /[\u2013\u2014]/;

function pastDecisionsParagraph(text: string): string {
	const match = text.match(/## Read past decisions first\n\n([^\n]+)/);
	return match?.[1] ?? "";
}

function frontmatterTools(text: string): string {
	return text.match(/^tools:\s*(.+)$/m)?.[1]?.trim() ?? "";
}

describe("LOCAL-17 history-first grounding reference", () => {
	const ref = flat(read(REFERENCE));

	test("defines the three read-only sources in order", () => {
		const specs = ref.indexOf("`openspec/specs/`");
		const archive = ref.indexOf("`openspec/changes/archive/`");
		const commits = ref.indexOf("`git log`");
		const discussion = ref.search(/change discussion/i);
		expect(specs).toBeGreaterThan(-1);
		expect(archive).toBeGreaterThan(-1);
		expect(commits).toBeGreaterThan(archive);
		expect(ref.indexOf("`git blame`")).toBeGreaterThan(-1);
		expect(ref.search(/\*\*Change discussion:\*\*/)).toBeGreaterThan(commits);
		expect(discussion).toBeGreaterThan(-1);
		expect(ref).toMatch(/read-only/i);
	});

	test("surfaces trade-offs explicitly and forbids guessing or undoing intentional decisions", () => {
		expect(ref).toMatch(/trade-offs/i);
		expect(ref).toMatch(/constraints/i);
		expect(ref).toMatch(/Do not guess a rationale/);
		expect(ref).toMatch(/Do not recommend undoing a decision/);
		expect(ref).toMatch(
			/Do not form a hypothesis that history already disproved/,
		);
	});

	test("keeps tool boundaries strict and grants no write tool", () => {
		expect(ref).toMatch(/grants no tool/i);
		expect(ref).toMatch(/Never add a write tool to an explorer or debugger/);
		expect(ref).toMatch(/never edits files, commits, posts a comment/i);
	});

	test("stays compact", () => {
		expect(Buffer.byteLength(read(REFERENCE), "utf8")).toBeLessThan(2500);
	});
});

describe("LOCAL-17 read-only explorers", () => {
	const ceilings = readCeilings();

	for (const file of [EXPLORER, ANALYST]) {
		describe(file, () => {
			const text = read(file);

			test("stays strictly read-only with Read, Grep, Glob", () => {
				expect(frontmatterTools(text)).toBe("Read, Grep, Glob");
				expect(text).toMatch(/\*\*no\*\* `Bash`/);
				expect(text).toContain("**no MCP tools**");
			});

			test("keeps the past-decisions section and adds change discussion rationale", () => {
				const paragraph = flat(pastDecisionsParagraph(text));
				expect(paragraph).toContain("`openspec/specs/*/spec.md`");
				expect(paragraph).toContain("`openspec/changes/archive/`");
				expect(paragraph).toContain(
					"Use any change discussion rationale in your context, such as review notes on past change requests.",
				);
				expect(paragraph).toContain(
					"Cite its trade-offs and constraints before you recommend a change.",
				);
				expect(paragraph).toContain("You cannot fetch it.");
			});

			test("stays within its recorded ceiling and the ceiling was not raised", () => {
				const size = Buffer.byteLength(text, "utf8");
				expect(size).toBeLessThanOrEqual(ceilings[file] as number);
			});
		});
	}

	test("both agents keep the shared past-decisions paragraph in parity", () => {
		const shared = [
			"## Read past decisions first",
			"Before reading code, look for decisions already made about this area, so that nobody reopens a question that was settled.",
			"Glob `openspec/specs/*/spec.md`, and for each capability whose name or text shares the input's domain terms, read its Purpose and its requirement titles.",
			"Read only the ones that bear on this input. Use any change discussion rationale in your context, such as review notes on past change requests. Cite its trade-offs and constraints before you recommend a change. You cannot fetch it.",
		];
		for (const file of [EXPLORER, ANALYST]) {
			const text = flat(read(file));
			for (const fragment of shared) expect(text).toContain(fragment);
		}
	});

	test("the explorer ceiling is still 3051 bytes and the file is under it", () => {
		expect(ceilings[EXPLORER]).toBe(3051);
		expect(Buffer.byteLength(read(EXPLORER), "utf8")).toBeLessThan(3051);
	});

	test("the analyst ceiling is still 6138 bytes and the file is under it", () => {
		expect(ceilings[ANALYST]).toBe(6138);
		expect(Buffer.byteLength(read(ANALYST), "utf8")).toBeLessThan(6138);
	});
});

describe("LOCAL-17 debug workflow", () => {
	const text = read(DEBUG);
	const plain = flat(text);

	test("wires the history grounding reference into step 1 before hypotheses", () => {
		const step1 = text.split("### 2.")[0] ?? "";
		expect(step1).toContain("### 1. Capture the reproduction");
		expect(step1).toContain("`reference/history-grounding.md`");
		expect(flat(step1)).toMatch(/recent commit and change discussion history/);
		expect(flat(step1)).toMatch(
			/Verify:[^.]*history findings[^.]*before forming any hypothesis/,
		);
	});

	test("keeps the 3-hypothesis cap and read-only constraint", () => {
		expect(plain).toMatch(/at most 3 ranked, falsifiable/);
		expect(plain).toMatch(/Hard stop after 3 disproved hypotheses/);
		expect(plain).toMatch(/Never run a fourth hypothesis/);
		expect(plain).toMatch(/Read-only until explicit handoff/);
		expect(plain).toMatch(
			/Never edit tracked repository files, commit, push, or mutate tracker or forge state/,
		);
	});

	test("the referenced file exists", () => {
		expect(() => read(REFERENCE)).not.toThrow();
	});

	test("passes the skill-quality allowlist with verify cues and an Error recovery table", () => {
		const spec = SKILL_QUALITY_ALLOWLIST.find((entry) => entry.file === DEBUG);
		expect(spec).toBeDefined();
		expect(text).toContain("## Error recovery");
		expect(text.match(/^### \d+\./gm)?.length).toBeGreaterThanOrEqual(5);
		expect(workflowQualityIssues(spec as never, text)).toEqual([]);
	});

	test("stays under its ceiling, which was not raised", () => {
		expect(readCeilings()[DEBUG]).toBe(5251);
		expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(5251);
	});
});

describe("LOCAL-17 pack-wide checks", () => {
	test("skill-size check passes with no ceiling raised", () => {
		const result = runSkillSizeCli(["check"]);
		expect([result.exitCode, result.stderr]).toEqual([0, ""]);
	});

	for (const file of TOUCHED) {
		test(`${file} has no host, forge, tracker, or product names`, () => {
			expect(scanText(read(file), file)).toEqual([]);
			expect(read(file)).not.toMatch(PRODUCT_NAMES);
		});

		test(`${file} has no em or en dashes`, () => {
			expect(read(file)).not.toMatch(DASHES);
		});
	}
});
