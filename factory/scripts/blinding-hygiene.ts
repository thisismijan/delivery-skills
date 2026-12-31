// A judge that can see which arm is the candidate, which branch produced an
// output, or who wrote it is no longer blind. These checks scan judge-facing
// text (prompts, artifact labels, case labels) for leaks before any score
// counts.

export type BlindingProblemKind =
	| "forbidden-word"
	| "branch"
	| "commit-sha"
	| "note";

export interface BlindingProblem {
	kind: BlindingProblemKind;
	match: string;
}

export const FORBIDDEN_BLINDING_WORDS = [
	"eval",
	"candidate",
	"rubric",
	"judge",
] as const;

const FORBIDDEN_WORD = new RegExp(
	`\\b(?:${FORBIDDEN_BLINDING_WORDS.join("|")})\\b`,
	"gi",
);

const METADATA_PATTERNS: readonly {
	kind: BlindingProblemKind;
	pattern: RegExp;
}[] = [
	{ kind: "branch", pattern: /\brefs\/(?:heads|remotes|tags)\/[^\s"'`]+/gi },
	{ kind: "branch", pattern: /\bbranch(?:\s+name)?\s*[:=]\s*\S+/gi },
	{
		kind: "commit-sha",
		pattern:
			/\b(?:commit|sha|rev(?:ision)?)\b[\s:=#"'`-]{0,4}[0-9a-f]{7,40}\b/gi,
	},
	{ kind: "commit-sha", pattern: /\b[0-9a-f]{40}\b/gi },
	{
		kind: "note",
		pattern:
			/\b(?:reviewer|author)(?:'s)?\s+notes?\b|\b(?:reviewer|author|reviewed[- ]by|authored[- ]by|co-authored-by|signed-off-by|written[- ]by)\s*[:=]/gi,
	},
];

export function checkBlindingHygiene(text: string): BlindingProblem[] {
	const problems: BlindingProblem[] = [];
	for (const match of text.matchAll(FORBIDDEN_WORD)) {
		problems.push({ kind: "forbidden-word", match: match[0].toLowerCase() });
	}
	for (const { kind, pattern } of METADATA_PATTERNS) {
		for (const match of text.matchAll(pattern)) {
			problems.push({ kind, match: match[0] });
		}
	}
	return problems;
}

function describe(problem: BlindingProblem): string {
	switch (problem.kind) {
		case "forbidden-word":
			return `forbidden word "${problem.match}"`;
		case "branch":
			return `unstripped branch metadata "${problem.match}"`;
		case "commit-sha":
			return `unstripped commit metadata "${problem.match}"`;
		case "note":
			return `unstripped reviewer or author note "${problem.match}"`;
	}
}

// Every string value under `input` is judge-facing. Returns one message per
// leak, naming where it was found. Object keys are structure, not content.
export function checkBlindingProblems(
	input: unknown,
	where = "blinding",
): string[] {
	const messages: string[] = [];
	const visit = (value: unknown, path: string): void => {
		if (typeof value === "string") {
			for (const problem of checkBlindingHygiene(value)) {
				messages.push(`blinding leak in ${path}: ${describe(problem)}`);
			}
		} else if (Array.isArray(value)) {
			value.forEach((item, index) => visit(item, `${path}[${index}]`));
		} else if (value !== null && typeof value === "object") {
			for (const [key, item] of Object.entries(value)) {
				visit(item, `${path}.${key}`);
			}
		}
	};
	visit(input, where);
	return [...new Set(messages)];
}

export function assertBlindingHygiene(input: unknown, where?: string): void {
	const problems = checkBlindingProblems(input, where);
	if (problems.length > 0) throw new Error(problems.join("; "));
}
