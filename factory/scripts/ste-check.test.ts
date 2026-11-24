import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	DESCRIPTION_WORDS,
	INSTRUCTION_WORDS,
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
