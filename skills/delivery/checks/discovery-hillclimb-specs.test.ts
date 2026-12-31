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
const flat = (text: string) =>
	text.replace(/[*`\n]+/g, " ").replace(/\s+/g, " ");
const bytes = (text: string) => Buffer.byteLength(text, "utf8");

const DISCOVERY = "skills/delivery/workflows/discovery.md";
const HILLCLIMB = "skills/delivery/workflows/hillclimb.md";
const PROTOTYPING = "skills/delivery/reference/discovery-prototyping.md";
const ENTRIES = "skills/delivery/reference/entries.md";
const TOUCHED = [DISCOVERY, HILLCLIMB, PROTOTYPING];
const DASH_FREE_FILES = [
	"workflows/hillclimb.md",
	"reference/discovery-prototyping.md",
];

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
	const discovery = readDelivery("workflows/discovery.md");
	const step4 = section(discovery, "### 4. Widen, then narrow");

	test("Step 4 points to the prototyping reference, which exists", () => {
		expect(step4).toContain("`reference/discovery-prototyping.md`");
		expect(() =>
			readDelivery("reference/discovery-prototyping.md"),
		).not.toThrow();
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
});

describe("LOCAL-18 discovery prototyping reference", () => {
	const text = readDelivery("reference/discovery-prototyping.md");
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
	const text = readDelivery("workflows/hillclimb.md");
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
		expect(text).toContain("## Error recovery");
		expect(text).toMatch(/\| Failure \| Fix \|/);
	});
});

describe("LOCAL-18 hillclimb stays out of the mandatory loop", () => {
	test("auto.md does not mention hillclimb", () => {
		expect(readDelivery("workflows/auto.md")).not.toMatch(/hillclimb/i);
	});

	test("other workflows do not reference hillclimb.md", () => {
		for (const file of [
			"auto",
			"ticket-to-mr",
			"mr-review-to-ready",
			"epic-to-backlog",
			"discovery",
		])
			expect(readDelivery(`workflows/${file}.md`)).not.toMatch(/hillclimb/i);
	});
});

describe("LOCAL-18 entries registration and dash-free prose", () => {
	const entries = readDelivery("reference/entries.md");
	const entry = flat(section(entries, "## Entry — Hillclimb"));

	test("registers an optional hillclimb entry", () => {
		expect(entries).toContain("## Entry — Hillclimb");
		expect(entry).toContain("/delivery hillclimb");
		expect(entry).toContain("workflows/hillclimb.md");
		expect(entry).toMatch(/Optional and operator-invoked only/);
		expect(entry).toMatch(/never part of \/delivery auto/i);
		expect(entry).toContain("reference/benchmark-checklist.md");
	});

	for (const rel of DASH_FREE_FILES) {
		test(`${rel} has no em or en dashes or product names`, () => {
			const content = readDelivery(rel);
			expect(content).not.toMatch(DASHES);
			expect(content).not.toMatch(PRODUCT_NAMES);
		});
	}

	test("discovery.md Step 4 and hillclimb entry have no em or en dashes", () => {
		const step4 = section(
			readDelivery("workflows/discovery.md"),
			"### 4. Widen, then narrow",
		);
		expect(step4).not.toMatch(DASHES);
		const body = section(entries, "## Entry — Hillclimb");
		expect(body.length).toBeGreaterThan(0);
		expect(body).not.toMatch(DASHES);
		expect(body).not.toMatch(PRODUCT_NAMES);
	});
});

checkoutOnly(
	"LOCAL-18 checkout-only quality, ceiling, and boundary checks",
	() => {
		test("discovery.md stays under its byte ceiling and the ceiling is unchanged", () => {
			expect(readCeilings()[DISCOVERY]).toBe(8748);
			expect(bytes(readPack(DISCOVERY))).toBeLessThanOrEqual(8748);
		});

		test("hillclimb.md passes skill-quality and stays under its recorded ceiling", () => {
			const text = readPack(HILLCLIMB);
			const spec = SKILL_QUALITY_ALLOWLIST.find((e) => e.file === HILLCLIMB);
			expect(spec).toBeDefined();
			expect(workflowQualityIssues(spec as never, text)).toEqual([]);
			const ceiling = readCeilings()[HILLCLIMB];
			expect(ceiling).toBeDefined();
			expect(bytes(text)).toBeLessThanOrEqual(ceiling as number);
		});

		test("no cold-start path includes hillclimb.md and skill-size check passes", () => {
			const sizes = runSkillSizeCli(["check"]);
			expect([sizes.exitCode, sizes.stderr]).toEqual([0, ""]);
			for (const key of Object.keys(readCeilings()))
				if (key.startsWith("cold-start:")) expect(key).not.toMatch(/hillclimb/);
		});

		for (const file of TOUCHED) {
			test(`${file} passes generic-boundary scanText`, () => {
				expect(scanText(readPack(file), file)).toEqual([]);
				expect(readPack(file)).not.toMatch(PRODUCT_NAMES);
			});
		}

		test("the hillclimb entry body passes generic-boundary scanText", () => {
			const body = section(readPack(ENTRIES), "## Entry — Hillclimb");
			expect(scanText(body, ENTRIES)).toEqual([]);
		});
	},
);
