// Checks text for people against the writing rules in reference/ste100.md, which
// adapt ASD-STE100 Simplified Technical English. Only rules a script can decide
// reliably are checked; the reference names the rest.

export type SteRule =
	| "sentence-length"
	| "paragraph-length"
	| "passive"
	| "progressive"
	| "contraction"
	| "phrasal-verb"
	| "word-choice"
	| "and-or"
	| "one-instruction"
	| "unslop-hype"
	| "unslop-filler"
	| "unslop-hedge";

export interface SteIssue {
	rule: SteRule;
	line: number;
	text: string;
	message: string;
}

export const INSTRUCTION_WORDS = 20;
export const DESCRIPTION_WORDS = 25;
export const PARAGRAPH_SENTENCES = 6;

const IMPERATIVES = new Set(
	"add apply ask check choose close commit confirm copy create delete do edit enter fix give install keep make merge move open push put read record remove rename replace reply restart retry revert review run select send set start stop tell try update use wait write".split(
		" ",
	),
);

const WORD_CHOICES: ReadonlyArray<[RegExp, string]> = [
	[/\butili[sz](e|es|ed|ing)\b/i, "use"],
	[/\bin order to\b/i, "to"],
	[/\bprior to\b/i, "before"],
	[/\bsubsequent to\b/i, "after"],
	[/\bcommenc(e|es|ed|ing)\b/i, "start"],
	[/\bterminat(e|es|ed|ing)\b/i, "stop"],
	[/\bapproximately\b/i, "about"],
	[/\bnumerous\b/i, "many"],
	[/\bfacilitat(e|es|ed|ing)\b/i, "help"],
	[/\bleverag(e|es|ed|ing)\b/i, "use"],
	[/\bregarding\b/i, "about"],
	[/\bin the event that\b/i, "if"],
	[/\bdue to the fact that\b/i, "because"],
	[/\bat this point in time\b/i, "now"],
	[/\be\.g\./i, "for example"],
	[/\bi\.e\./i, "that is"],
	[/\betc\./i, "the full list"],
	[/\bvia\b/i, "through, or with"],
];

export type UnslopRule = Extract<SteRule, `unslop-${string}`>;

export interface UnslopPattern {
	rule: UnslopRule;
	pattern: RegExp;
	use: string;
}

// Deterministic filler and hype phrases. "in order to" and "leverage" are
// already reported by the word-choice rule, so they are not repeated here.
export const UNSLOP_PATTERNS: ReadonlyArray<UnslopPattern> = [
	{ rule: "unslop-hype", pattern: /\bdelv(?:e|es|ed|ing)\b/i, use: "examine" },
	{ rule: "unslop-hype", pattern: /\btapestry\b/i, use: "the plain noun" },
	{
		rule: "unslop-hype",
		pattern: /\bgame[- ]changers?\b/i,
		use: "the measured effect",
	},
	{
		rule: "unslop-hype",
		pattern: /\bseamless(?:ly)?\b/i,
		use: "a statement of what works, or delete it",
	},
	{
		rule: "unslop-hype",
		pattern: /\bcutting[- ]edge\b/i,
		use: "new, or the exact feature",
	},
	{
		rule: "unslop-hype",
		pattern: /\brobust and scalable\b/i,
		use: "the measured property",
	},
	{ rule: "unslop-hype", pattern: /\bholistic(?:ally)?\b/i, use: "complete" },
	{
		rule: "unslop-hype",
		pattern: /\bsynerg(?:y|ies)\b/i,
		use: "the exact gain",
	},
	{
		rule: "unslop-hype",
		pattern: /\brevolutioni[sz](?:e|es|ed|ing)\b/i,
		use: "change",
	},
	{
		rule: "unslop-hype",
		pattern: /\bsupercharg(?:e|es|ed|ing)\b/i,
		use: "speed up, or improve",
	},
	{
		rule: "unslop-hype",
		pattern: /\bunlock(?:s|ed|ing)? the power\b/i,
		use: "what the reader can do",
	},
	{
		rule: "unslop-hype",
		pattern:
			/\belevat(?:e|es|ed|ing) (?:your|our|their|the (?:experience|quality|workflow))\b/i,
		use: "improve",
	},
	{
		rule: "unslop-filler",
		pattern:
			/\bit(?: is|['\u2019]s) (?:worth noting|important to note)(?: that)?\b/i,
		use: "the fact itself",
	},
	{
		rule: "unslop-filler",
		pattern: /\bin today['\u2019]s fast[- ]paced\b/i,
		use: "nothing: delete the opener",
	},
	{
		rule: "unslop-filler",
		pattern: /\bat the end of the day\b/i,
		use: "finally, or delete it",
	},
	{
		rule: "unslop-filler",
		pattern: /\bas a matter of fact\b/i,
		use: "nothing: delete the opener",
	},
	{
		rule: "unslop-filler",
		pattern: /\bneedless to say\b/i,
		use: "nothing: delete the opener",
	},
	{
		rule: "unslop-filler",
		pattern: /\b(?:with )?that being said\b/i,
		use: "but, or start a new sentence",
	},
	{
		rule: "unslop-hedge",
		pattern: /\bnot (?:just|only)\b[^.;:!?]{1,80}?,?\s+but also\b/i,
		use: "two plain statements",
	},
	{
		rule: "unslop-hedge",
		pattern: /\bcomprehensive overview\b/i,
		use: "overview, or the exact contents",
	},
	{
		rule: "unslop-hedge",
		pattern: /\bdeep dive\b/i,
		use: "the exact scope",
	},
	{
		rule: "unslop-hedge",
		pattern: /\blet(?:['\u2019]s| us) break (?:this|it) down\b/i,
		use: "the first step",
	},
];

const PHRASAL_VERBS: ReadonlyArray<[RegExp, string]> = [
	[/\b(carry|carries|carried|carrying) out\b/i, "do"],
	[/\b(find|finds|found|finding) out\b/i, "find"],
	[/\b(figure|figures|figured|figuring) out\b/i, "find"],
	[/\b(look|looks|looked|looking) into\b/i, "examine"],
	[/\b(point|points|pointed|pointing) out\b/i, "show"],
	[/\b(come|comes|came|coming) up with\b/i, "make"],
	[/\b(set|sets|setting) up\b/i, "prepare, or install"],
	[/\b(sort|sorts|sorted|sorting) out\b/i, "correct"],
	[/\b(fill|fills|filled|filling) in\b/i, "complete"],
	[/\b(end|ends|ended|ending) up\b/i, "a direct statement of the result"],
	[/\b(pick|picks|picked|picking) up\b/i, "take"],
	[/\b(go|goes|went|gone|going) through\b/i, "read, or examine"],
];

const BE = "(?:am|is|are|was|were|be|been|being)";
const IRREGULAR_PARTICIPLES =
	"built|chosen|done|drawn|driven|found|given|held|hidden|kept|known|left|lost|made|meant|paid|read|run|seen|sent|set|shown|taken|told|thrown|understood|written|broken|caught|led|split|put";
const PASSIVE_BY = new RegExp(
	`\\b${BE}\\s+(?:\\w+ly\\s+)?(?:\\w+ed|${IRREGULAR_PARTICIPLES})\\s+by\\b`,
	"i",
);
const PROGRESSIVE = /\b(?:am|is|are|was|were|be|been)\s+(\w{3,}ing)\b/i;
const NOT_PROGRESSIVE = new Set([
	"during",
	"nothing",
	"something",
	"anything",
	"everything",
	"thing",
	"string",
	"missing",
	"pending",
	"morning",
	"evening",
	"ceiling",
]);
const CONTRACTION =
	/\b(?:\w+n['’]t|\w+['’](?:re|ve|ll|d|m)|(?:it|that|there|here|what|who|let)['’]s)\b/i;
const AND_OR = /\band\/or\b/i;
const THEN_CHAIN = /(,\s*then\b|\band then\b)/i;
const ABBREVIATIONS = /\b(e\.g|i\.e|etc|vs|approx|no|fig)\./gi;

interface Unit {
	line: number;
	text: string;
	list: boolean;
}

function prose(raw: string): string {
	return raw
		.replace(/`[^`]*`/g, "CODE")
		.replace(/"[^"\n]{1,60}"|\u201c[^\u201d\n]{1,60}\u201d/g, "QUOTE")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/https?:\/\/\S+/g, "LINK")
		.replace(/[*_]{1,3}([^*_]+)[*_]{1,3}/g, "$1");
}

function units(markdown: string): Unit[] {
	const out: Unit[] = [];
	let fence: string | null = null;
	let current: Unit | null = null;
	const flush = () => {
		if (current?.text.trim()) out.push(current);
		current = null;
	};
	markdown.split(/\r?\n/).forEach((raw, index) => {
		const line = index + 1;
		const trimmed = raw.trim();
		const fenceMark = trimmed.match(/^(```|~~~)/)?.[1];
		if (fence) {
			if (fenceMark === fence) fence = null;
			return;
		}
		if (fenceMark) {
			flush();
			fence = fenceMark;
			return;
		}
		if (
			!trimmed ||
			trimmed.startsWith("#") ||
			trimmed.startsWith("|") ||
			trimmed.startsWith(">")
		) {
			flush();
			return;
		}
		const item = trimmed.match(/^(?:[-*+]|\d+[.)])\s+(.*)$/);
		if (item) {
			flush();
			current = { line, text: item[1] ?? "", list: true };
			return;
		}
		if (current) {
			current.text += ` ${trimmed}`;
			return;
		}
		current = { line, text: trimmed, list: false };
	});
	flush();
	return out;
}

export function sentences(text: string): string[] {
	const guarded = prose(text).replace(ABBREVIATIONS, (m) =>
		m.replaceAll(".", "\u0000"),
	);
	return guarded
		.split(/(?<=[.!?:])\s+(?=[A-Z0-9"(\u2018\u201c])/)
		.map((s) => s.replaceAll("\u0000", ".").trim())
		.filter(Boolean);
}

export function wordCount(sentence: string): number {
	return sentence.match(/[A-Za-z0-9][A-Za-z0-9'’-]*/g)?.length ?? 0;
}

function isInstruction(sentence: string): boolean {
	const first = sentence.match(/^[A-Za-z]+/)?.[0]?.toLowerCase();
	return first !== undefined && IMPERATIVES.has(first);
}

function clip(text: string): string {
	return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

export function steCheck(markdown: string): SteIssue[] {
	const issues: SteIssue[] = [];
	for (const unit of units(markdown)) {
		const parts = sentences(unit.text);
		const add = (rule: SteRule, text: string, message: string) =>
			issues.push({ rule, line: unit.line, text: clip(text), message });
		if (!unit.list && parts.length > PARAGRAPH_SENTENCES) {
			add(
				"paragraph-length",
				unit.text,
				`A paragraph has ${parts.length} sentences. Keep it to ${PARAGRAPH_SENTENCES} or fewer, with one topic.`,
			);
		}
		for (const sentence of parts) {
			const words = wordCount(sentence);
			const instruction = isInstruction(sentence);
			const limit = instruction ? INSTRUCTION_WORDS : DESCRIPTION_WORDS;
			if (words > limit) {
				add(
					"sentence-length",
					sentence,
					`${instruction ? "An instruction" : "A sentence"} has ${words} words. Keep it to ${limit} or fewer: split it, or use a list.`,
				);
			}
			if (instruction && THEN_CHAIN.test(sentence)) {
				add(
					"one-instruction",
					sentence,
					"Write one instruction in each sentence.",
				);
			}
			if (PASSIVE_BY.test(sentence)) {
				add(
					"passive",
					sentence,
					"Use the active voice: name who does the action first.",
				);
			}
			const progressive = sentence.match(PROGRESSIVE);
			if (
				progressive?.[1] &&
				!NOT_PROGRESSIVE.has(progressive[1].toLowerCase())
			) {
				add(
					"progressive",
					sentence,
					`Use a simple tense, not "${progressive[0]}".`,
				);
			}
			const contraction = sentence.match(CONTRACTION);
			if (contraction) {
				add("contraction", sentence, `Write "${contraction[0]}" in full.`);
			}
			if (AND_OR.test(sentence)) {
				add(
					"and-or",
					sentence,
					'Do not write "and/or". Write "A, B, or both".',
				);
			}
			for (const [pattern, use] of PHRASAL_VERBS) {
				const found = sentence.match(pattern);
				if (found)
					add(
						"phrasal-verb",
						sentence,
						`Do not use the phrasal verb "${found[0]}". Use ${use}.`,
					);
			}
			for (const { rule, pattern, use } of UNSLOP_PATTERNS) {
				const found = sentence.match(pattern);
				if (found)
					add(rule, sentence, `Do not write "${found[0]}". Use ${use}.`);
			}
			for (const [pattern, use] of WORD_CHOICES) {
				const found = sentence.match(pattern);
				if (found)
					add("word-choice", sentence, `Use ${use} instead of "${found[0]}".`);
			}
		}
	}
	return issues;
}

const USAGE =
	'usage: ste-check <file.md | -> \nPrints {"ok", "issues"} as JSON. Exits 0 when the text has no issues, 1 when it has some.';

if (import.meta.main) {
	const [target] = process.argv.slice(2);
	if (!target || target === "--help" || target === "-h") {
		console.log(USAGE);
		process.exit(target ? 0 : 2);
	}
	const text =
		target === "-" ? await Bun.stdin.text() : await Bun.file(target).text();
	const issues = steCheck(text);
	console.log(JSON.stringify({ ok: issues.length === 0, issues }, null, 2));
	process.exit(issues.length === 0 ? 0 : 1);
}
