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

import type * as GenericBoundary from "../../../factory/scripts/generic-boundary";
import type * as SkillQuality from "../../../factory/scripts/skill-quality";
import type * as SkillSize from "../../../factory/scripts/skill-size";

const genericBoundary = (
	IN_CHECKOUT ? await import(join(FACTORY_SCRIPTS, "generic-boundary.ts")) : {}
) as typeof GenericBoundary;
const skillQuality = (
	IN_CHECKOUT ? await import(join(FACTORY_SCRIPTS, "skill-quality.ts")) : {}
) as typeof SkillQuality;
const skillSize = (
	IN_CHECKOUT ? await import(join(FACTORY_SCRIPTS, "skill-size.ts")) : {}
) as typeof SkillSize;

const { scanText } = genericBoundary;
const { SKILL_QUALITY_ALLOWLIST, workflowQualityIssues } = skillQuality;
const { readCeilings, runSkillSizeCli } = skillSize;

const readDelivery = (rel: string) =>
	readFileSync(join(DELIVERY_ROOT, rel), "utf8");
const readPack = (path: string) => readFileSync(join(PACK_ROOT, path), "utf8");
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
	const refRaw = readDelivery("reference/history-grounding.md");
	const ref = flat(refRaw);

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

	test("stays compact, dash-free, and product-neutral", () => {
		expect(Buffer.byteLength(refRaw, "utf8")).toBeLessThan(2500);
		expect(refRaw).not.toMatch(PRODUCT_NAMES);
		expect(refRaw).not.toMatch(DASHES);
	});
});

describe("LOCAL-17 debug workflow", () => {
	const text = readDelivery("workflows/debug.md");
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

	test("stays dash-free and product-neutral", () => {
		expect(text).not.toMatch(PRODUCT_NAMES);
		expect(text).not.toMatch(DASHES);
	});
});

checkoutOnly(
	"LOCAL-17 checkout-only agent, quality, and ceiling checks",
	() => {
		describe("read-only explorers", () => {
			const ceilings = readCeilings();

			for (const file of [EXPLORER, ANALYST]) {
				describe(file, () => {
					const text = readPack(file);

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
					const text = flat(readPack(file));
					for (const fragment of shared) expect(text).toContain(fragment);
				}
			});

			test("the explorer and analyst ceilings are unchanged", () => {
				expect(ceilings[EXPLORER]).toBe(3051);
				expect(Buffer.byteLength(readPack(EXPLORER), "utf8")).toBeLessThan(
					3051,
				);
				expect(ceilings[ANALYST]).toBe(6138);
				expect(Buffer.byteLength(readPack(ANALYST), "utf8")).toBeLessThan(6138);
			});
		});

		describe("debug quality, size, and generic boundary checks", () => {
			const debugText = readPack(DEBUG);

			test("passes the skill-quality allowlist with verify cues and an Error recovery table", () => {
				const spec = SKILL_QUALITY_ALLOWLIST.find(
					(entry) => entry.file === DEBUG,
				);
				expect(spec).toBeDefined();
				expect(debugText).toContain("## Error recovery");
				expect(debugText.match(/^### \d+\./gm)?.length).toBeGreaterThanOrEqual(
					5,
				);
				expect(workflowQualityIssues(spec as never, debugText)).toEqual([]);
			});

			test("stays under its ceiling, which was not raised", () => {
				expect(readCeilings()[DEBUG]).toBe(5251);
				expect(Buffer.byteLength(debugText, "utf8")).toBeLessThanOrEqual(5251);
			});

			test("skill-size check passes with no ceiling raised", () => {
				const result = runSkillSizeCli(["check"]);
				expect([result.exitCode, result.stderr]).toEqual([0, ""]);
			});

			for (const file of TOUCHED) {
				test(`${file} has no host, forge, tracker, or product names`, () => {
					expect(scanText(readPack(file), file)).toEqual([]);
					expect(readPack(file)).not.toMatch(PRODUCT_NAMES);
				});

				test(`${file} has no em or en dashes`, () => {
					expect(readPack(file)).not.toMatch(DASHES);
				});
			}
		});
	},
);
