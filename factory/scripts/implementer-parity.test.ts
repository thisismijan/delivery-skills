import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAgent } from "./cursor-plugin";

const ROOT = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");

const STANDARD = "factory/agents/implementer.md";
const FRONTIER = "factory/agents/implementer-opus.md";
const TEST_WRITER = "factory/agents/test-writer.md";
const IMPLEMENTERS = [STANDARD, FRONTIER];
const WRITERS = [STANDARD, FRONTIER, TEST_WRITER];

const bodyOf = (path: string) => parseAgent(read(path)).body;

function implementerParityIssues(
	standardText: string,
	frontierText: string,
): string[] {
	const standard = parseAgent(standardText);
	const frontier = parseAgent(frontierText);
	const issues: string[] = [];
	if (JSON.stringify(standard.tools) !== JSON.stringify(frontier.tools)) {
		issues.push(
			`tools differ: [${standard.tools.join(", ")}] vs [${frontier.tools.join(", ")}]`,
		);
	}
	if (standard.body !== frontier.body) {
		issues.push("prompt body differs between standard and frontier");
	}
	return issues;
}

function slice(text: string, from: string, to: string): string {
	const start = text.indexOf(from);
	if (start === -1) return "";
	const end = text.indexOf(to, start + from.length);
	return end === -1 ? "" : text.slice(start, end);
}

const bytes = (text: string) => Buffer.byteLength(text, "utf8");

function missingRules(text: string, rules: [string, RegExp][]): string[] {
	return rules.filter(([, pattern]) => !pattern.test(text)).map(([id]) => id);
}

function agentFile(fields: string[], body: string): string {
	return `---\n${fields.join("\n")}\n---\n${body}`;
}

const TOOLS_LINE = "tools: Read, Write, Edit, Grep, Glob";
const SAMPLE_BODY = "You build a change.\n\n## How to work\n\n- Be small.\n";

const NARRATIVE_HEADINGS = [
	/^## What happens next$/m,
	/^## Model$/m,
	/^## Why the frontier model$/m,
];

const TOOL_ALLOWLIST_PROSE = [
	/The tools you hold/,
	/no \*\*Bash\*\*|no `Bash`/,
	/no MCP tools/,
	/performs every git and tracker action/,
	/\/execute[^.]*(runs|performs)[^.]*(gate|git|tracker)/,
];

const COMMENT_RULES: [string, RegExp][] = [
	[
		"no comment unless needed",
		/## comment discipline\s+write\W+no\W+comment\W+unless/i,
	],
	[
		"one or two lines",
		/a comment is\W+(one or two|1 (or|to) 2|one to two|1-2) lines?/i,
	],
	[
		"never longer than the code",
		/it is\W+never\W+a block longer than the code/i,
	],
	["never a file header", /and\W+never\W+a header at the top of a file/i],
	[
		"add a comment only where a reader would ask why",
		/(?:^|[.\n]\s*)add one only where a reader would ask\W+why\b/i,
	],
	[
		"prefer a clearer name first",
		/((?:^|[.\n]\s*)prefer a clearer name|,\s*so rename a case instead of annotating)/i,
	],
	["follow repository habits", /(?:^|[.\n]\s*)match the repository's habits:/i],
	[
		"leave existing comments alone",
		/((?:^|[.\n]\s*)\*{0,2}never\*{0,2} remove or rewrite existing comments|and leave the comments in an existing test file alone)/i,
	],
];

const COMMENT_BAN_RULES: [string, RegExp][] = [
	[
		"no repeating code or test names",
		/- comments that repeat the (code|test name)/i,
	],
	["no copied spec text", /- text copied or paraphrased from the spec/i],
	[
		"at most one line naming the spec file",
		/at most one line naming the spec file/i,
	],
	[
		"no history, ticket, task, or MR ids",
		/- history: ticket keys, task numbers, review-comment or MR ids/i,
	],
];

const IMPLEMENTER_ONLY_BAN_RULES: [string, RegExp][] = [
	["no edit narration", /or narration of the edit/i],
];

const IMPLEMENTER_ONLY_COMMENT_RULES: [string, RegExp][] = [
	[
		"keep exported API doc comments",
		/match the repository's habits:\s*keep writing doc comments[^.]*exported symbols/i,
	],
];

const TEST_WRITER_ONLY_COMMENT_RULES: [string, RegExp][] = [
	[
		"never comment more densely than repository tests",
		/match the repository's habits:\s*never comment more densely/i,
	],
];

const DURABILITY_RULES: [string, RegExp][] = [
	[
		"guard future behaviour, never a point-in-time migration state",
		/guard\W+future\W+behaviour,\s*never a\W+point-in-time migration state/i,
	],
	[
		"never commit absence, file-shape, or deleted-route 404 tests",
		/\.\s*\*{0,2}never\*{0,2} commit a test whose only assertion is that removed code, files, or dependencies are\W+absent\W*, that a file or config is\W+present or has a certain shape\W*, or that a\W+deleted\W+route returns `404`/i,
	],
	[
		"test the steady-state behavioural form",
		/\.\s*test the steady-state behavioural form when one exists/i,
	],
	[
		"skip and report inherently transient scenarios with a reason",
		/if a scenario is inherently transient with no durable form,\s*skip it and report the scenario and the reason/i,
	],
	[
		"never skip real functional behaviour",
		/\.\s*never skip real functional behaviour\./i,
	],
];

const IMPLEMENTER_HANDOFF = [
	"Files changed",
	"Reused",
	"Skipped",
	"Decisions",
	"Not checked",
	"Residual risks",
	"Test contradicts spec",
];

const TEST_WRITER_HANDOFF = [
	"Files changed",
	"Scaffold",
	"Scenarios covered",
	"Reused",
	"Skipped",
	"Decisions",
	"Not checked",
	"Residual risks",
];

describe("implementer prompts carry review-findings rules and identical bodies", () => {
	test.each(IMPLEMENTERS)(
		"%s places the review-findings section between the inputs and the working rules",
		(path) => {
			const body = bodyOf(path);
			const given = body.indexOf("## What you are given");
			const findings = body.indexOf("## Answering review findings");
			const work = body.indexOf("## How to work");
			expect(given).toBeGreaterThanOrEqual(0);
			expect(findings).toBeGreaterThan(given);
			expect(work).toBeGreaterThan(findings);
		},
	);

	test.each(IMPLEMENTERS)(
		"%s tells the worker to add a delta-spec scenario and test the public interface only",
		(path) => {
			const section = flat(
				slice(bodyOf(path), "## Answering review findings", "## How to work"),
			);
			expect(section).toMatch(/behaviour the spec does not define/);
			expect(section).toMatch(/one scenario[^.]*delta spec/);
			expect(section).toMatch(/exercises the public interface only/);
			expect(section).toMatch(/Never prove a fix by reaching into private/);
		},
	);

	test.each(IMPLEMENTERS)(
		"%s keeps the no-self-downgrade rule inside How to work",
		(path) => {
			const work = flat(
				slice(bodyOf(path), "## How to work", "## Smallest complete change"),
			);
			expect(work).toContain(
				"Never decide that the work left is menial, and never ask for a cheaper model",
			);
		},
	);

	test.each(IMPLEMENTERS)(
		"%s keeps the least-code rules and the smallest-complete-change section",
		(path) => {
			const body = flat(bodyOf(path));
			expect(body).toContain("Write the **least code**");
			expect(body).toContain("**Never** edit the tests to get them passing");
			expect(body).toContain("## Smallest complete change");
			expect(body).toContain("Small never means unfinished.");
		},
	);

	test("both implementer prompts declare the same tool allowlist", () => {
		const expected = ["Read", "Write", "Edit", "Grep", "Glob"];
		expect(parseAgent(read(STANDARD)).tools).toEqual(expected);
		expect(parseAgent(read(FRONTIER)).tools).toEqual(expected);
	});

	test("both implementer prompts have byte-identical bodies", () => {
		expect(bodyOf(FRONTIER)).toBe(bodyOf(STANDARD));
	});

	test("implementerParityIssues finds no issue in the live implementer prompts", () => {
		expect(implementerParityIssues(read(STANDARD), read(FRONTIER))).toEqual([]);
	});
});

describe("implementerParityIssues reports divergence", () => {
	const standardFields = [
		"name: implementer",
		"description: standard tier",
		"model: sonnet",
		TOOLS_LINE,
	];

	test("returns no issue when only name, description, and model differ", () => {
		const frontierFields = [
			"name: implementer-opus",
			"description: frontier tier",
			"model: opus",
			TOOLS_LINE,
		];
		expect(
			implementerParityIssues(
				agentFile(standardFields, SAMPLE_BODY),
				agentFile(frontierFields, SAMPLE_BODY),
			),
		).toEqual([]);
	});

	test("returns an issue naming the body when the bodies differ", () => {
		const issues = implementerParityIssues(
			agentFile(standardFields, SAMPLE_BODY),
			agentFile(standardFields, `${SAMPLE_BODY}- Extra rule.\n`),
		);
		expect(issues).toHaveLength(1);
		expect(issues[0]).toMatch(/body/i);
	});

	test("returns an issue naming the tools when the allowlists differ", () => {
		const issues = implementerParityIssues(
			agentFile(standardFields, SAMPLE_BODY),
			agentFile(
				[...standardFields.slice(0, 3), "tools: Read, Grep, Glob"],
				SAMPLE_BODY,
			),
		);
		expect(issues).toHaveLength(1);
		expect(issues[0]).toMatch(/tools/i);
	});

	test("returns one issue for each divergence when body and tools both differ", () => {
		const issues = implementerParityIssues(
			agentFile(standardFields, SAMPLE_BODY),
			agentFile(
				[...standardFields.slice(0, 3), "tools: Read, Grep, Glob, Bash"],
				"Different.\n",
			),
		);
		expect(issues.map((issue) => /body|tools/i.test(issue))).toEqual([
			true,
			true,
		]);
	});

	test("flags a body edit to the live standard prompt", () => {
		const standard = read(STANDARD);
		expect(
			implementerParityIssues(`${standard}\n- Extra rule.\n`, standard),
		).not.toEqual([]);
	});

	test("flags a dropped section in the live frontier prompt", () => {
		const frontier = read(FRONTIER);
		const dropped = frontier.replace(
			/## Smallest complete change[\s\S]*?\n## /,
			"## ",
		);
		expect(dropped).not.toBe(frontier);
		expect(implementerParityIssues(read(STANDARD), dropped)).not.toEqual([]);
	});

	test("flags a changed tool allowlist on the live frontier prompt", () => {
		const frontier = read(FRONTIER);
		const narrowed = frontier.replace(TOOLS_LINE, "tools: Read, Grep, Glob");
		expect(narrowed).not.toBe(frontier);
		expect(implementerParityIssues(read(STANDARD), narrowed)).not.toEqual([]);
	});

	test("ignores a changed name, description, or model on the live frontier prompt", () => {
		const changed = read(FRONTIER)
			.replace(/^name: .*$/m, "name: implementer-renamed")
			.replace(/^description: .*$/m, "description: Another description.")
			.replace(/^model: .*$/m, "model: haiku");
		expect(implementerParityIssues(read(FRONTIER), changed)).toEqual([]);
	});
});

describe("writer prompts omit non-behavioral narrative", () => {
	test.each(WRITERS)("%s has no narrative sections", (path) => {
		const body = bodyOf(path);
		const found = NARRATIVE_HEADINGS.filter((heading) => heading.test(body));
		expect(found).toEqual([]);
	});

	test.each(WRITERS)("%s has no tool-allowlist prose", (path) => {
		const body = flat(bodyOf(path));
		const found = TOOL_ALLOWLIST_PROSE.filter((prose) => prose.test(body));
		expect(found).toEqual([]);
	});

	test("test-writer keeps the failing-assertion rule inside How to work", () => {
		const work = flat(
			slice(bodyOf(TEST_WRITER), "## How to work", "## Comment discipline"),
		);
		expect(work).toMatch(
			/outside characterization mode,\s*write tests that truly depend[^.]*so they fail on their assertions before the implementation exists/i,
		);
	});

	test("test-writer keeps the load-error scaffold rule inside How to work", () => {
		const work = flat(
			slice(bodyOf(TEST_WRITER), "## How to work", "## Comment discipline"),
		);
		expect(work).toContain(
			"add or complete only the scaffold and change no assertion",
		);
	});

	test("test-writer keeps its concise opening action line", () => {
		expect(bodyOf(TEST_WRITER).trimStart()).toStartWith(
			"You write **only tests** for an approved OpenSpec change, before any implementation exists.",
		);
	});

	test.each(IMPLEMENTERS)(
		"%s keeps its concise opening action line",
		(path) => {
			expect(bodyOf(path).trimStart()).toStartWith(
				"You build an approved OpenSpec change. Failing tests are waiting for you.",
			);
		},
	);
});

describe("compressed rubrics keep every hard rule and handoff heading", () => {
	test.each(WRITERS)(
		"%s keeps Comment discipline within 1100 bytes",
		(path) => {
			const next =
				path === TEST_WRITER ? "## Characterization mode" : "## Handoff";
			const section = slice(bodyOf(path), "## Comment discipline", `\n${next}`);
			expect(bytes(section)).toBeGreaterThan(0);
			expect(bytes(section)).toBeLessThanOrEqual(1100);
		},
	);

	test.each(WRITERS)("%s keeps every Comment discipline hard rule", (path) => {
		const next =
			path === TEST_WRITER ? "## Characterization mode" : "## Handoff";
		const rawSection = slice(
			bodyOf(path),
			"## Comment discipline",
			`\n${next}`,
		);
		const section = flat(rawSection);
		const banList = flat(
			slice(rawSection, "Do not write:", "\nAdd one only where"),
		);
		const rules =
			path === TEST_WRITER
				? [...COMMENT_RULES, ...TEST_WRITER_ONLY_COMMENT_RULES]
				: [...COMMENT_RULES, ...IMPLEMENTER_ONLY_COMMENT_RULES];
		const banRules =
			path === TEST_WRITER
				? COMMENT_BAN_RULES
				: [...COMMENT_BAN_RULES, ...IMPLEMENTER_ONLY_BAN_RULES];
		expect(missingRules(section, rules)).toEqual([]);
		expect(missingRules(banList, banRules)).toEqual([]);
	});

	test("test-writer keeps the test-durability bullet within 700 bytes", () => {
		const bullet = slice(
			bodyOf(TEST_WRITER),
			"- Tests must be **durable**",
			"\n- ",
		);
		expect(bytes(bullet)).toBeGreaterThan(0);
		expect(bytes(bullet)).toBeLessThanOrEqual(700);
	});

	test("test-writer keeps every test-durability hard rule", () => {
		const bullet = flat(
			slice(bodyOf(TEST_WRITER), "- Tests must be **durable**", "\n- "),
		);
		expect(missingRules(bullet, DURABILITY_RULES)).toEqual([]);
	});

	test.each(IMPLEMENTERS)(
		"%s keeps its handoff headings under Handoff",
		(path) => {
			const body = bodyOf(path);
			const handoff = body.slice(body.indexOf("\n## Handoff\n"));
			expect(handoff).toContain(
				"## Handoff\n\nReport a short handoff under exactly these headings:",
			);
			expect(
				IMPLEMENTER_HANDOFF.filter(
					(heading) => !handoff.includes(`- **${heading}:**`),
				),
			).toEqual([]);
			expect(handoff).toContain("Never claim that the green gate passed");
		},
	);

	test("test-writer keeps its handoff headings under Handoff", () => {
		const body = bodyOf(TEST_WRITER);
		const handoff = body.slice(body.indexOf("\n## Handoff\n"));
		expect(handoff).toContain(
			"## Handoff\n\nReport a short handoff under exactly these headings:",
		);
		expect(
			TEST_WRITER_HANDOFF.filter(
				(heading) => !handoff.includes(`- **${heading}:**`),
			),
		).toEqual([]);
		expect(handoff).toContain("Never claim that the red gate passed");
	});

	test("test-writer keeps the characterization and sent-back sections", () => {
		const body = bodyOf(TEST_WRITER);
		expect(body).toContain("## Characterization mode");
		expect(body).toContain("## A test sent back");
		expect(body.indexOf("## Characterization mode")).toBeLessThan(
			body.indexOf("## A test sent back"),
		);
		expect(body.indexOf("## A test sent back")).toBeLessThan(
			body.indexOf("## Handoff"),
		);
	});

	test.each(IMPLEMENTERS)(
		"%s places Smallest complete change before Comment discipline and Handoff",
		(path) => {
			const body = bodyOf(path);
			const order = [
				"## How to work",
				"## Smallest complete change",
				"## Comment discipline",
				"## Handoff",
			].map((heading) => body.indexOf(heading));
			expect(order.every((index) => index >= 0)).toBe(true);
			expect([...order].sort((a, b) => a - b)).toEqual(order);
		},
	);
});

describe("conventions document implementer parity and concise rubric copies", () => {
	const conventions = read("factory/CONVENTIONS.md");
	const section = (heading: string) =>
		flat(slice(`${conventions}\n## END`, heading, "\n## "));

	test("Hardening names the parity test and the shared body and allowlist", () => {
		const hardening = section("## Hardening (N6)");
		expect(hardening).toContain("scripts/implementer-parity.test.ts");
		expect(hardening).toContain("agents/implementer.md");
		expect(hardening).toContain("agents/implementer-opus.md");
		expect(hardening).toMatch(/identical[^.]*(prompt )?bod/i);
		expect(hardening).toMatch(/identical[^.]*allowlists?/i);
	});

	test.each(["## Test durability", "## Comment discipline"])(
		"%s says writer prompts carry concise copies keeping every hard rule",
		(heading) => {
			expect(section(heading)).toMatch(
				/concise cop(y|ies)[^.]*every hard rule/i,
			);
		},
	);
});
