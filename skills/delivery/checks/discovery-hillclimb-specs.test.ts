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
const flat = (text: string) =>
	text.replace(/[*`\n]+/g, " ").replace(/\s+/g, " ");
const bytes = (text: string) => Buffer.byteLength(text, "utf8");

const DISCOVERY = "skills/delivery/workflows/discovery.md";
const HILLCLIMB = "skills/delivery/workflows/hillclimb.md";
const AUTO = "skills/delivery/workflows/auto.md";
const PROTOTYPING = "skills/delivery/reference/discovery-prototyping.md";
const ENTRIES = "skills/delivery/reference/entries.md";
const TOUCHED = [DISCOVERY, HILLCLIMB, PROTOTYPING];
const DASH_FREE_FILES = [HILLCLIMB, PROTOTYPING];

const PRODUCT_NAMES =
	/\b(github|gitlab|glab|jira|atlassian|linear|bitbucket|claude|cursor|codex|anthropic)\b|\b(PRs?|MRs?)\b/i;
const DASHES = /[\u2013\u2014]/;

function section(text: string, heading: string): string {
	const start = text.indexOf(heading);
	if (start < 0) return "";
	const level = (heading.match(/^#+/) as RegExpMatchArray)[0].length;
	const rest = text.slice(start + heading.length);
	const next = rest.search(new RegExp(`\\n#{1,${level}} `));
	return next < 0 ? rest : rest.slice(0, next);
}

describe("LOCAL-18 discovery prototyping in Step 4", () => {
	const discovery = read(DISCOVERY);
	const step4 = section(discovery, "### 4. Widen, then narrow");

	test("Step 4 points to the prototyping reference, which exists", () => {
		expect(step4).toContain("`reference/discovery-prototyping.md`");
		expect(() => read(PROTOTYPING)).not.toThrow();
	});

	test("the pointer sits before the decision brief and the recommendation reveal", () => {
		const pointer = step4.indexOf("reference/discovery-prototyping.md");
		expect(pointer).toBeGreaterThan(step4.indexOf("solution-shape check"));
		expect(pointer).toBeLessThan(step4.indexOf("**Human decision brief**"));
		expect(pointer).toBeLessThan(step4.indexOf("reveal your recommendation"));
	});

	test("existing Step 4 contract is intact", () => {
		const text = flat(step4);
		expect(text).toMatch(/Write 5 to 8 variations/);
		expect(text).toMatch(/Group them into 2 or 3 real directions/);
		expect(text).toMatch(/After they choose, reveal your recommendation/);
	});

	test("discovery.md stays under its byte ceiling and the ceiling is unchanged", () => {
		expect(readCeilings()[DISCOVERY]).toBe(8748);
		expect(bytes(discovery)).toBeLessThanOrEqual(8748);
	});
});

describe("LOCAL-18 discovery prototyping reference", () => {
	const text = read(PROTOTYPING);
	const plain = flat(text);

	test("builds 2 or 3 isolated variants behind an explicit switcher", () => {
		expect(plain).toMatch(/2 or 3 concrete variants/);
		expect(plain).toMatch(/explicit switcher/);
		expect(plain).toMatch(/scratch directory outside the repo/);
		expect(plain).toMatch(/Build a fourth variant/);
	});

	test("compares variants on one task and records pros, cons, and trade-offs", () => {
		expect(plain).toMatch(/same task/);
		expect(plain).toMatch(/pros, cons, and trade-offs/);
	});

	test("feeds the settled choice into the one-pager through the Human decision brief", () => {
		expect(plain).toContain("Human decision brief");
		expect(plain).toMatch(/one-pager/);
		expect(plain).toContain("## Direction");
	});

	test("prototype code is throwaway and never shipped", () => {
		expect(plain).toMatch(/Ship, commit, or push prototype code/);
		expect(plain).toMatch(/throwaway/);
	});

	test("stays compact", () => {
		expect(bytes(text)).toBeLessThan(3500);
	});
});

describe("LOCAL-18 hillclimb workflow", () => {
	const text = read(HILLCLIMB);
	const plain = flat(text);
	const steps = text.split("## Steps")[1]?.split("## Error recovery")[0] ?? "";
	const stepBody = (n: number) =>
		flat(
			steps.split(new RegExp(`### ${n}\\. `))[1]?.split(/\n### \d+\. /)[0] ??
				"",
		);

	test("has five numbered steps in the required order", () => {
		const titles = [...steps.matchAll(/^### (\d+)\. (.+)$/gm)].map(
			(m) => `${m[1]}:${m[2]}`,
		);
		expect(titles).toHaveLength(5);
		expect(titles[0]).toMatch(/^1:Pin the baseline/);
		expect(titles[1]).toMatch(/^2:Set the stop condition/);
		expect(titles[2]).toMatch(/^3:Change one lever/);
		expect(titles[3]).toMatch(/^4:Re-measure/);
		expect(titles[4]).toMatch(/^5:Lock each win/);
	});

	test("every step carries a Verify cue", () => {
		for (let n = 1; n <= 5; n++) expect(stepBody(n)).toContain("Verify:");
	});

	test("pins the baseline and fixture against the benchmark checklist", () => {
		const step = stepBody(1);
		expect(step).toMatch(/baseline/);
		expect(step).toMatch(/fixture/);
		expect(step).toContain("reference/benchmark-checklist.md");
		expect(step).toMatch(/all seven questions/);
		expect(step).toContain("check-benchmark");
		expect(step).toContain("Inconclusive");
		expect(step).toContain("SPIKE MORE");
		expect(step).toMatch(/before any edit/);
	});

	test("sets a stop condition with target, iteration budget, and safety floor", () => {
		const step = stepBody(2);
		expect(step).toMatch(/target value/);
		expect(step).toMatch(/maximum number of iterations/);
		expect(step).toMatch(/safety floor/);
		expect(step).toMatch(/must not regress/);
	});

	test("changes one lever at a time with no bundled edits", () => {
		expect(stepBody(3)).toMatch(/one lever/i);
		expect(stepBody(3)).toMatch(/one hypothesis/);
		expect(plain).toMatch(/Never bundle unrelated edits/);
	});

	test("re-measures with 5 or more alternating runs and keeps only verified wins", () => {
		const step = stepBody(4);
		expect(step).toMatch(/at least 5 alternating runs/);
		expect(step).toMatch(/median/);
		expect(step).toMatch(/min-max range/);
		expect(step).toMatch(/error count/);
		expect(step).toContain("check-benchmark");
		expect(step).toMatch(/revert the lever now/i);
		expect(plain).toMatch(/Keep only verified wins/);
	});

	test("locks every kept win with a durable regression test or eval", () => {
		const step = stepBody(5);
		expect(step).toMatch(/durable regression test or eval/);
		expect(step).toMatch(/fails on the old behavior and passes on the new one/);
		expect(plain).toMatch(/never keep an unlocked win/i);
	});

	test("is opt-in, never started from auto, and writes no ledger", () => {
		expect(plain).toMatch(/Opt-in only/);
		expect(plain).toMatch(/never part of `?\/delivery auto`?/i);
		expect(plain).toMatch(/Never add this workflow to \/delivery auto/);
		expect(text).toContain("## Ledger writes");
	});

	test("has an Error recovery table that passes skill-quality", () => {
		expect(text).toContain("## Error recovery");
		expect(text).toMatch(/\| Failure \| Fix \|/);
		const spec = SKILL_QUALITY_ALLOWLIST.find((e) => e.file === HILLCLIMB);
		expect(spec).toBeDefined();
		expect(workflowQualityIssues(spec as never, text)).toEqual([]);
	});

	test("has its own recorded ceiling and stays under it", () => {
		const ceiling = readCeilings()[HILLCLIMB];
		expect(ceiling).toBeDefined();
		expect(bytes(text)).toBeLessThanOrEqual(ceiling as number);
	});
});

describe("LOCAL-18 hillclimb stays out of the mandatory loop", () => {
	test("auto.md does not mention hillclimb", () => {
		expect(read(AUTO)).not.toMatch(/hillclimb/i);
	});

	test("no cold-start path includes hillclimb.md", () => {
		const sizes = runSkillSizeCli(["check"]);
		expect([sizes.exitCode, sizes.stderr]).toEqual([0, ""]);
		for (const key of Object.keys(readCeilings()))
			if (key.startsWith("cold-start:")) expect(key).not.toMatch(/hillclimb/);
	});

	test("other workflows do not reference hillclimb.md", () => {
		for (const file of [
			"auto",
			"ticket-to-mr",
			"mr-review-to-ready",
			"epic-to-backlog",
			"discovery",
		])
			expect(read(`skills/delivery/workflows/${file}.md`)).not.toMatch(
				/hillclimb/i,
			);
	});
});

describe("LOCAL-18 entries registration", () => {
	const entries = read(ENTRIES);
	const entry = flat(section(entries, "## Entry — Hillclimb"));

	test("registers an optional hillclimb entry", () => {
		expect(entries).toContain("## Entry — Hillclimb");
		expect(entry).toContain("/delivery hillclimb");
		expect(entry).toContain("workflows/hillclimb.md");
		expect(entry).toMatch(/Optional and operator-invoked only/);
		expect(entry).toMatch(/never part of \/delivery auto/i);
		expect(entry).toContain("reference/benchmark-checklist.md");
	});
});

describe("LOCAL-18 pack-wide checks", () => {
	test("skill-size check passes with the new ceiling recorded", () => {
		const result = runSkillSizeCli(["check"]);
		expect([result.exitCode, result.stderr]).toEqual([0, ""]);
	});

	for (const file of TOUCHED) {
		test(`${file} has no host, forge, tracker, or product names`, () => {
			expect(scanText(read(file), file)).toEqual([]);
			expect(read(file)).not.toMatch(PRODUCT_NAMES);
		});
	}
});

describe("LOCAL-18 generic boundary for the hillclimb entry", () => {
	test("the entry body names no host, forge, tracker, or product", () => {
		const body = section(read(ENTRIES), "## Entry — Hillclimb");
		expect(body.length).toBeGreaterThan(0);
		expect(scanText(body, ENTRIES)).toEqual([]);
		expect(body).not.toMatch(PRODUCT_NAMES);
	});
});

describe("LOCAL-18 dash-free prose", () => {
	for (const file of DASH_FREE_FILES) {
		test(`${file} has no em or en dashes`, () => {
			expect(read(file)).not.toMatch(DASHES);
		});
	}

	test("discovery.md Step 4 has no em or en dashes", () => {
		const step4 = section(read(DISCOVERY), "### 4. Widen, then narrow");
		expect(step4.length).toBeGreaterThan(0);
		expect(step4).not.toMatch(DASHES);
	});

	test("the hillclimb entry body has no em or en dashes", () => {
		const body = section(read(ENTRIES), "## Entry — Hillclimb");
		expect(body.length).toBeGreaterThan(0);
		expect(body).not.toMatch(DASHES);
	});
});
