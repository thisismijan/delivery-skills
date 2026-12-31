import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	DESCRIPTION_WORDS,
	INSTRUCTION_WORDS,
	UNSLOP_PATTERNS,
	sentences,
	steCheck,
	wordCount,
} from "./ste-check";

const rules = (text: string) => steCheck(text).map((i) => i.rule);
const words = (n: number, first = "The") =>
	[first, ...Array.from({ length: n - 1 }, () => "word")].join(" ");

describe("sentence length", () => {
	test(`a description of ${DESCRIPTION_WORDS} words passes and one more fails`, () => {
		expect(rules(`${words(DESCRIPTION_WORDS)}.`)).toEqual([]);
		expect(rules(`${words(DESCRIPTION_WORDS + 1)}.`)).toEqual([
			"sentence-length",
		]);
	});

	test(`an instruction is held to ${INSTRUCTION_WORDS} words`, () => {
		expect(rules(`${words(INSTRUCTION_WORDS, "Run")}.`)).toEqual([]);
		const [issue] = steCheck(`${words(INSTRUCTION_WORDS + 1, "Run")}.`);
		expect(issue?.rule).toBe("sentence-length");
		expect(issue?.message).toContain("An instruction has 21 words");
	});

	test("each list item is measured as its own sentence", () => {
		expect(rules(`- ${words(20)}\n- ${words(20)}`)).toEqual([]);
	});

	test("inline code counts as one word and abbreviations do not split a sentence", () => {
		expect(
			wordCount(
				sentences("Run `bun run test --parallel --bail` now.")[0] ?? "",
			),
		).toBe(3);
		expect(
			sentences("Use a test, for example e.g. a unit test. Then stop."),
		).toHaveLength(2);
	});
});

test("a paragraph of seven sentences is too long, but a list of seven items is not", () => {
	const seven = Array.from({ length: 7 }, (_, i) => `Sentence ${i} is short.`);
	expect(rules(seven.join(" "))).toEqual(["paragraph-length"]);
	expect(rules(seven.map((s) => `- ${s}`).join("\n"))).toEqual([]);
});

describe("verb forms", () => {
	test("a passive with an agent is flagged, a past participle used as an adjective is not", () => {
		expect(rules("The change was reviewed by the holdout reviewer.")).toEqual([
			"passive",
		]);
		expect(rules("The merge request is closed.")).toEqual([]);
	});

	test("a progressive tense is flagged, common adjectives in -ing are not", () => {
		expect(rules("The gate is running the tests.")).toEqual(["progressive"]);
		expect(rules("The spec is missing a scenario.")).toEqual([]);
	});

	test("contractions are flagged, possessives are not", () => {
		expect(rules("Don't merge it.")).toEqual(["contraction"]);
		expect(rules("It's ready.")).toEqual(["contraction"]);
		expect(rules("The reviewer's finding is valid.")).toEqual([]);
	});

	test("a phrasal verb is flagged with a plain alternative", () => {
		const [issue] = steCheck("The reviewer carried out the check.");
		expect(issue).toMatchObject({ rule: "phrasal-verb" });
		expect(issue?.message).toContain("Use do");
	});
});

test("word choices name the plain alternative", () => {
	const [issue] = steCheck("We utilize the gate in order to stop bad merges.");
	expect(issue?.message).toBe('Use use instead of "utilize".');
	expect(rules("We utilize the gate in order to stop bad merges.")).toEqual([
		"word-choice",
		"word-choice",
	]);
});

test("and/or and chained instructions are flagged", () => {
	expect(rules("Fix the test and/or the code.")).toEqual(["and-or"]);
	expect(rules("Run the gate, then commit the result.")).toEqual([
		"one-instruction",
	]);
});

test("code, links, headings, tables and quotes are not checked", () => {
	const text = [
		"# A heading that is being written by someone who didn't care about length at all here",
		"```",
		"we don't utilize this code block and/or check it",
		"```",
		"| a table cell that is being written by someone who didn't check |",
		"> A quoted error that is being shown by the tool.",
		"See [the guide](https://example.com/a-very-long-path) and `don't-utilize` for detail.",
	].join("\n");
	expect(steCheck(text)).toEqual([]);
});

test("a short quoted span is not checked, so a rule can name the word it forbids", () => {
	expect(rules('Do not write "and/or" or "carry out".')).toEqual([]);
	expect(rules("Do not write and/or here.")).toEqual(["and-or"]);
});

test("each issue names its line", () => {
	expect(steCheck("Fine text.\n\nDon't do this.")[0]?.line).toBe(3);
});

test("the command exits 1 with issues, 0 without, and prints JSON", async () => {
	const run = async (input: string) => {
		const child = Bun.spawn(
			["bun", join(import.meta.dir, "ste-check.ts"), "-"],
			{ stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" },
		);
		const [out, code] = await Promise.all([
			new Response(child.stdout).text(),
			child.exited,
		]);
		return { code, report: JSON.parse(out) };
	};
	expect(await run("The gate passed.")).toEqual({
		code: 0,
		report: { ok: true, issues: [] },
	});
	const bad = await run("Don't merge.");
	expect(bad.code).toBe(1);
	expect(bad.report.issues[0].rule).toBe("contraction");
});

describe("unslop prose rules", () => {
	const hype = [
		"We delve into the ledger.",
		"The ledger is a rich tapestry of state.",
		"This change is a game-changer for operators.",
		"This is a game changer for operators.",
		"The gate runs seamlessly.",
		"The handoff is seamless.",
		"It is a cutting-edge gate.",
		"The runner is robust and scalable.",
		"The tool takes a holistic view of the run.",
		"The two stages create synergy.",
		"This will revolutionize review.",
		"This will revolutionise review.",
		"The gate will supercharge delivery.",
		"Unlock the power of the ledger.",
		"Elevate your review process.",
	];
	const filler = [
		"It is worth noting that the gate ran.",
		"It's important to note that the gate ran.",
		"In today's fast-paced world, the gate ran.",
		"At the end of the day, the gate ran.",
		"As a matter of fact, the gate ran.",
		"Needless to say, the gate ran.",
		"With that being said, the gate ran.",
		"That being said, the gate ran.",
	];
	const hedge = [
		"The gate is not just fast, but also safe.",
		"The gate is not only fast but also safe.",
		"Read the comprehensive overview of the run.",
		"This is a deep dive into the ledger.",
		"Let's break this down.",
		"Let us break this down.",
	];

	for (const [rule, samples] of [
		["unslop-hype", hype],
		["unslop-filler", filler],
		["unslop-hedge", hedge],
	] as const) {
		for (const sample of samples) {
			test(`${rule} fires on: ${sample}`, () => {
				expect(rules(sample)).toContain(rule);
			});
		}
	}

	test("every unslop issue names the matched phrase and keeps its line", () => {
		const issue = steCheck("Fine text.\n\nThe gate runs seamlessly.").find(
			(i) => i.rule === "unslop-hype",
		);
		expect(issue?.line).toBe(3);
		expect(issue?.message).toContain("seamlessly");
	});

	test("clean technical prose raises no unslop issue", () => {
		const clean = [
			"The gate reads the ledger and prints the verdict.",
			"Run the check again after the fix.",
			"The ledger lists every key and its status tag.",
			"Do not merge before the review is ready.",
			"The deep module hides the lock logic.",
			"Raise the process privilege only for the install step.",
			"The elevated token expires after one hour.",
			"A robust parser rejects bad input.",
			"The overview lists each stage.",
			"Not every key is ready. The ledger shows which keys wait.",
			"The merge is not blocked, but the review is open.",
			"The tool is not fast. It is also not slow.",
		];
		for (const text of clean) {
			expect(
				rules(text).filter((r) => r.startsWith("unslop-")),
				text,
			).toEqual([]);
		}
	});

	test("code spans, fenced code, quoted names and tables are ignored", () => {
		const text = [
			"Search for `seamlessly` and `at the end of the day` in the log.",
			'Do not write "game-changer" or "delve" in a status.',
			"```",
			"It is worth noting that the code runs seamlessly.",
			"```",
			"| a cell with a holistic synergy phrase |",
		].join("\n");
		expect(rules(text).filter((r) => r.startsWith("unslop-"))).toEqual([]);
	});

	test("in order to and leverage stay reported through the word-choice rule", () => {
		expect(rules("We leverage the gate.")).toEqual(["word-choice"]);
		expect(rules("Run the gate in order to stop merges.")).toEqual([
			"word-choice",
		]);
	});

	test("UNSLOP_PATTERNS lists the deterministic rules with a message each", () => {
		expect(UNSLOP_PATTERNS.length).toBeGreaterThan(10);
		const seen = new Set(UNSLOP_PATTERNS.map((p) => p.rule));
		expect([...seen].sort()).toEqual([
			"unslop-filler",
			"unslop-hedge",
			"unslop-hype",
		]);
		for (const entry of UNSLOP_PATTERNS) {
			expect(entry.pattern).toBeInstanceOf(RegExp);
			expect(entry.use.length).toBeGreaterThan(0);
			expect(entry.use).not.toMatch(/[\u2013\u2014]/);
		}
	});

	test("the repo's own prose that passes STE today does not gain an unslop hit", async () => {
		const root = join(import.meta.dir, "..", "..");
		const files = [
			"factory/reference/ste100.md",
			"skills/delivery/reference/entries.md",
			"skills/delivery/workflows/auto.md",
			"skills/delivery/SKILL.md",
		];
		for (const file of files) {
			const text = await Bun.file(join(root, file)).text();
			const hits = steCheck(text).filter((i) => i.rule.startsWith("unslop-"));
			expect(hits, file).toEqual([]);
		}
	});
});
