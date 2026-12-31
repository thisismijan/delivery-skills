import {
	existsSync,
	lstatSync,
	readFileSync,
	readdirSync,
	statSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

// Critical stage workflows are the ones an operator or auto follows step by
// step. A step with no way to check its result, or a failure with only a blind
// retry, makes a run stall or loop. Growing or shrinking this list is a
// deliberate change.
export const PACK_ROOT = join(import.meta.dir, "..", "..");

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const SKILL_QUALITY_CHECK_INVOCATION = "scripts/skill-quality.ts check";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const SKILL_QUALITY_HYGIENE_INVOCATION = "scripts/skill-quality.ts hygiene [repo-root] [--files <path>...]";

export type WorkflowQualitySpec = {
	/** Path from the pack root. */
	file: string;
	/** Headings whose numbered items or numbered subheadings are the steps. */
	stepSections: string[];
};

export const SKILL_QUALITY_ALLOWLIST: WorkflowQualitySpec[] = [
	{
		file: "skills/delivery/workflows/auto.md",
		stepSections: ["Start", "The loop"],
	},
	{
		file: "skills/delivery/workflows/pipeline-monitoring.md",
		stepSections: ["Wait without polling"],
	},
	{
		file: "skills/delivery/workflows/ticket-to-mr.md",
		stepSections: ["Steps"],
	},
	{
		file: "skills/delivery/workflows/mr-review-to-ready.md",
		stepSections: ["Steps"],
	},
	{
		file: "skills/delivery/workflows/quick.md",
		stepSections: ["Steps"],
	},
	{
		file: "skills/delivery/workflows/debug.md",
		stepSections: ["Steps"],
	},
	{
		file: "skills/delivery/workflows/empirical-research.md",
		stepSections: ["Steps"],
	},
	{
		file: "skills/delivery/workflows/hillclimb.md",
		stepSections: ["Steps"],
	},
];

const VERIFY_CUE =
	/\bverify\b|\bcheck(?:s|ed)?\b|`[^`\n]*(?:\.ts|\.sh|\.json|\bbun\b)[^`\n]*`|```/i;

type Step = { number: string; title: string; body: string };

type Section = { level: number; title: string; body: string[] };

function sections(text: string): Section[] {
	const found: Section[] = [];
	let inFence = false;
	for (const line of text.split("\n")) {
		if (/^\s*```/.test(line)) inFence = !inFence;
		const heading = inFence ? null : line.match(/^(#{1,6})\s+(.*?)\s*$/);
		if (heading) {
			found.push({
				level: (heading[1] as string).length,
				title: heading[2] as string,
				body: [],
			});
		} else found.at(-1)?.body.push(line);
	}
	return found;
}

// A section's own text plus its subsections, up to the next heading of the
// same or a higher level.
function sectionText(all: Section[], index: number): string {
	const start = all[index] as Section;
	const lines = [...start.body];
	for (const next of all.slice(index + 1)) {
		if (next.level <= start.level) break;
		lines.push(`${"#".repeat(next.level)} ${next.title}`, ...next.body);
	}
	return lines.join("\n");
}

function stepsIn(all: Section[], index: number): Step[] {
	const start = all[index] as Section;
	const steps: Step[] = [];
	for (const [offset, sub] of all.slice(index + 1).entries()) {
		if (sub.level <= start.level) break;
		const numbered = sub.title.match(/^(\d+)\.\s+(.*)$/);
		if (numbered)
			steps.push({
				number: numbered[1] as string,
				title: numbered[2] as string,
				body: sectionText(all, index + 1 + offset),
			});
	}
	let current: Step | undefined;
	let inFence = false;
	for (const line of start.body) {
		const item = inFence ? null : line.match(/^(\d+)\.\s+(.*)$/);
		if (/^\s*```/.test(line)) inFence = !inFence;
		if (item) {
			current = {
				number: item[1] as string,
				title: item[2] as string,
				body: line,
			};
			steps.push(current);
		} else if (current && (inFence || /^\s+\S/.test(line) || line === "")) {
			current.body += `\n${line}`;
		} else if (current && !/^\d+\./.test(line)) {
			current.body += `\n${line}`;
			if (line.trim() === "") current = undefined;
		}
	}
	return steps;
}

function stepTitle(step: Step): string {
	const first = step.title.replace(/\*\*/g, "").trim();
	const sentence = first.match(/^.*?[.:](?=\s|$)/)?.[0] ?? first;
	return sentence.length > 60 ? `${sentence.slice(0, 57)}...` : sentence;
}

function recoveryIssues(file: string, all: Section[]): string[] {
	const missing = `${file}: no \`## Error recovery\` section with a Failure | Fix table.`;
	const index = all.findIndex(
		(s) => s.level === 2 && s.title.toLowerCase() === "error recovery",
	);
	if (index < 0) return [missing];
	const rows = sectionText(all, index)
		.split("\n")
		.filter((line) => line.trim().startsWith("|"))
		.map((line) =>
			line
				.trim()
				.replace(/^\||\|$/g, "")
				.split("|")
				.map((cell) => cell.trim()),
		);
	const [header, divider, ...body] = rows;
	const failureColumn = header?.findIndex((c) => c.toLowerCase() === "failure");
	const fixColumn = header?.findIndex((c) => c.toLowerCase() === "fix");
	const isDivider = divider?.every((c) => /^:?-+:?$/.test(c));
	if (
		failureColumn === undefined ||
		fixColumn === undefined ||
		failureColumn < 0 ||
		fixColumn < 0 ||
		!isDivider ||
		body.length === 0
	)
		return [missing];
	const issues: string[] = [];
	for (const row of body) {
		const failure = row[failureColumn] ?? "";
		const fix = (row[fixColumn] ?? "").replace(/[.!\s]+$/g, "").toLowerCase();
		if (fix === "try again" || fix === "")
			issues.push(
				`${file}: recovery row "${failure}" has only "${fix === "" ? "" : "try again"}" as its fix. Name a script, command, or escalate path.`,
			);
	}
	return issues;
}

export function workflowQualityIssues(
	spec: WorkflowQualitySpec,
	text: string,
): string[] {
	const all = sections(text);
	const issues: string[] = [];
	for (const name of spec.stepSections) {
		const index = all.findIndex(
			(s) => s.title.toLowerCase() === name.toLowerCase(),
		);
		const steps = index < 0 ? [] : stepsIn(all, index);
		if (steps.length === 0) {
			issues.push(`${spec.file}: section "${name}" has no numbered steps.`);
			continue;
		}
		for (const step of steps)
			if (!VERIFY_CUE.test(step.body))
				issues.push(
					`${spec.file}: step ${step.number} (${stepTitle(step)}) has no soft verify. Add a command, script, or \`Verify:\` cue.`,
				);
	}
	return [...issues, ...recoveryIssues(spec.file, all)];
}

export function checkAllowlist(
	read: (path: string) => string = (path) => readFileSync(path, "utf8"),
	allowlist = SKILL_QUALITY_ALLOWLIST,
): string[] {
	return allowlist.flatMap((spec) =>
		workflowQualityIssues(spec, read(join(PACK_ROOT, spec.file))),
	);
}

export const IMPERATIVE_KEYWORDS = [
	"MUST NOT",
	"MUST",
	"NEVER",
	"ALWAYS",
	"IMPORTANT",
	"CRITICAL",
	"REQUIRED",
] as const;

export type ImperativeKeyword = (typeof IMPERATIVE_KEYWORDS)[number];

export type HygieneCategory =
	| "hook-enforced"
	| "deterministically-enforceable"
	| "judgement";

export type HygieneFindingKind =
	| "duplicate-without-rationale"
	| "enforceable-in-code"
	| "judgement-missing-rationale";

export interface ImperativeClassification {
	category: HygieneCategory;
	guard?: string;
	rule?: string;
}

export interface PromptHygieneFinding {
	file: string;
	line: number;
	keyword: ImperativeKeyword;
	keywords: ImperativeKeyword[];
	category: HygieneCategory;
	finding: HygieneFindingKind;
	hasRationale: boolean;
	guard?: string;
	rule?: string;
	excerpt: string;
	suggestion: string;
}

export interface PromptHygieneReport {
	ok: true;
	scannedFiles: string[];
	totalImperatives: number;
	counts: {
		hookEnforced: number;
		deterministicallyEnforceable: number;
		judgement: number;
	};
	findings: PromptHygieneFinding[];
}

export interface PromptHygieneOptions {
	repoRoot?: string;
	files?: string[];
	read?: (path: string) => string;
}

const IMPERATIVE_PATTERN =
	/\b(MUST NOT|MUST|NEVER|ALWAYS|IMPORTANT|CRITICAL|REQUIRED)\b/g;

const OPTIONAL_INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

const HOOK_ENFORCED_RULES: ReadonlyArray<{
	guard: string;
	rule: string;
	pattern: RegExp;
}> = [
	{
		guard: "commit-guard.ts",
		rule: "no-force-push",
		pattern:
			/\bforce[- ]?push(?:ing|es|ed)?\b|--force(?:-with-lease|-if-includes)?\b|\bgit\s+push\s+[^\n]*-f\b/i,
	},
	{
		guard: "commit-guard.ts",
		rule: "no-hard-reset",
		pattern: /\bhard[- ]?reset\b|\breset\s+--hard\b|\bgit\s+reset\s+--hard\b/i,
	},
	{
		guard: "commit-guard.ts",
		rule: "no-ai-attribution",
		pattern:
			/\b(?:co-authored-by|ai[- ]attribution|generated with|credit(?:ing)?\s+(?:any\s+)?(?:ai|tool|claude|assistant))\b/i,
	},
	{
		guard: "commit-guard.ts",
		rule: "human-owned-actions",
		pattern:
			/\b(?:auto-?merg(?:e|ing|es)|auto-?land(?:ing)?|(?:merg(?:e|es|ing)|clos(?:e|es|ing)|approv(?:e|es|ing)|resolv(?:e|es|ing)\s+threads?)\b[^.\n]{0,45}\b(?:mrs?|prs?|merge requests?|pull requests?|changes?|work items?|tickets?|issues?)|never\s+(?:auto-?)?(?:merge|close|approve|resolve)|human[- ]owned\s+actions?|glab\s+mr\s+(?:merge|close|approve)|gh\s+pr\s+(?:merge|close)|forge-provider\.ts\s+land)\b/i,
	},
	{
		guard: "commit-guard.ts",
		rule: "human-owned-ticket-transitions",
		pattern:
			/\b(?:clos(?:e|es|ing)|delet(?:e|es|ing))\s+(?:a\s+|the\s+)?(?:work item|ticket|issue)\b|\b(?:moves?|transition(?:s|ing)?)\s+(?:the\s+)?(?:ticket|work item)\b|\bboard-status\.ts\s+sync\b/i,
	},
	{
		guard: "commit-guard.ts",
		rule: "no-cli-alias",
		pattern: /\b(?:git|gh|glab)\s+alias\b/i,
	},
	{
		guard: "bar-guard.ts",
		rule: "lowered-bar-test-guard",
		pattern:
			/\b(?:bar-guard\.ts|lowered[- ]?bar|bar\s+exemptions?|delet(?:e|ing)\s+(?:existing\s+)?(?:tests?|assertions?)|remov(?:e|ing)\s+(?:existing\s+)?assertions?|skip(?:ping|ped)?\s+tests?|weaken(?:ing)?\s+(?:a\s+)?(?:tests?|assertions?|thresholds?)|lower(?:ing)?\s+thresholds?)\b/i,
	},
	{
		guard: "step-gate.ts",
		rule: "step-gate",
		pattern:
			/\b(?:step-gate\.ts|delivery\s+step\b|stage\s+preflight|budget\s+(?:gate|pause|ceiling)|paused:\s*budget)\b/i,
	},
	{
		guard: "verify-ticket.ts",
		rule: "ticket-shape",
		pattern:
			/\b(?:verify-ticket\.ts|given\/when\/then|given\s+[^,\n]+,\s*when\s+[^,\n]+,\s*then\b|at\s+most\s+(?:three|3)\s+acceptance\s+criteria|(?:exactly\s+)?one\s+user\s+story)\b/i,
	},
	{
		guard: "brief-lint.ts",
		rule: "brief-lint",
		pattern:
			/\b(?:brief-lint\.ts|worker\s+brief\b|paste\s+log\s+bodies|CONTEXT\s+must\s+not|WORKTREE\s+must|JOURNAL\s+must)\b/i,
	},
	{
		guard: "sdlc-constitution.ts",
		rule: "constitution-contract",
		pattern:
			/\b(?:sdlc-constitution\.ts|run[- ]contract|approved\s+scope|constitution\s+(?:hash|check|freeze|preflight)|fail\s+closed\s+on\s+missing|weaken\s+security,\s*validation|prose\s+cannot\s+override\s+(?:a\s+)?gate|deviation\s+with\s+a\s+reason)\b/i,
	},
	{
		guard: "ledger-store.ts",
		rule: "ledger-cas",
		pattern:
			/\b(?:ledger-store\.ts|ledger\s+(?:cas|generation|lock|write)|stale\s+ledger\s+generation|resume\s+from\s+durable\s+artifacts|utc\s+timestamp\b[^.\n]{0,30}\bledger)\b/i,
	},
	{
		guard: "skill-quality.ts",
		rule: "workflow-quality",
		pattern:
			/\b(?:skill-quality\.ts|skill-size\.ts|skill-size-ceilings\.json|error\s+recovery\s+table|soft\s+verif(?:y|ied)|bare\s+"?try\s+again"?)\b/i,
	},
];

const DETERMINISTICALLY_ENFORCEABLE_RULES: ReadonlyArray<{
	rule: string;
	pattern: RegExp;
}> = [
	{
		rule: "formatting-or-lint",
		pattern:
			/\b(?:biome|eslint|prettier|ruff|gofmt|rustfmt|format(?:ting|ted)?|lint(?:er|ing|ed)?|indent(?:ation|ed)?|tabs?\s+vs\.?\s+spaces?|trailing\s+(?:whitespace|spaces?|commas?)|semicolons?|line\s+length|max\s+columns?|imports?\s+(?:sorted|order))\b/i,
	},
	{
		rule: "size-or-path-bounds",
		pattern:
			/\b(?:file\s+size|byte\s+(?:limit|ceiling|budget)|line\s+(?:limit|count|cap)|max(?:imum)?\s+\d+\s+(?:lines?|bytes?|chars?|characters?|files?)|under\s+\d+\s+(?:lines?|bytes?)|path\s+bounds?|only\s+(?:edit|write|touch)\s+files?\s+(?:under|in|inside)|outside\s+(?:the\s+)?(?:worktree|repo\s+root|directory))\b/i,
	},
	{
		rule: "schema-or-structure",
		pattern:
			/\b(?:valid\s+(?:json|yaml|toml|xml|schema)|json\s+schema|zod\s+schema|schema\s+valid(?:ation|ity)?|frontmatter|must\s+(?:not\s+)?contain\s+(?:these\s+)?sections?|required\s+(?:sections?|fields?|keys?|headers?)|strict\s+json|parseable\s+json)\b/i,
	},
	{
		rule: "exit-code-or-check",
		pattern:
			/\b(?:exit\s+(?:code|status)\s*(?:0|1|2|3|non-?zero|zero)|exit\s+(?:zero|non-?zero)|typecheck|tsc\b|compile\s+cleanly|zero\s+(?:warnings?|errors?)|pass\s+all\s+(?:unit\s+)?tests?)\b/i,
	},
	{
		rule: "git-naming",
		pattern:
			/\b(?:conventional\s+commits?|commit\s+message\s+(?:format|prefix|pattern)|branch\s+name\s+(?:format|prefix|pattern|must)|branch\s+prefix|lowercase\s+branch|ticket\s+key\s+in\s+(?:commit|branch))\b/i,
	},
	{
		rule: "forbidden-strings-or-secrets",
		pattern:
			/\b(?:forbidden\s+(?:strings?|tokens?|words?|patterns?)|hardcoded\s+(?:secrets?|passwords?|tokens?|keys?|urls?)|no\s+(?:console\.log|todo|fixme|debugger|secrets?)|never\s+(?:commit|log|print|include)\s+(?:secrets?|api\s+keys?|passwords?|tokens?|credentials?)|secret\s+scan(?:ning|ner)?)\b/i,
	},
];

const RATIONALE_CUE =
	/\b(?:because|since|so\s+that|in\s+order\s+to|otherwise|lest|or\s+else|which\s+(?:prevents?|avoids?|ensures?|guarantees?|keeps?|stops?|breaks?|causes?|allows?)|to\s+(?:prevent|avoid|ensure|preserve|protect|keep|guarantee|stop|catch|reduce|eliminate|separate))\b|\b(?:prevents?|avoids?)\s+[a-z0-9]|,\s*so\s+[a-z]|;\s*(?:humans?\s+own|(?:this|it)\s+(?:prevents?|avoids?|ensures?|keeps?|protects?|breaks?)|otherwise\b)|\b(?:reason|rationale|why)\s*:/i;

const NON_RATIONALE_PAREN =
	/^(?:e\.g\.|i\.e\.|see\b|for example\b|such as\b|optional\b|default\b|step\s+\d|stage\s+\d)/i;

function stripInlineCode(line: string): string {
	return line.replace(/``[^`\n]*``|`[^`\n]*`/g, "");
}

function asciiCompare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

function toPosix(path: string): string {
	return path.split(sep).join("/");
}

export function hasInlineRationale(line: string): boolean {
	const prose = stripInlineCode(line);
	if (RATIONALE_CUE.test(prose)) return true;
	for (const match of prose.matchAll(/\(([^()\n]+)\)/g)) {
		const inside = (match[1] ?? "").trim();
		if (!inside || NON_RATIONALE_PAREN.test(inside)) continue;
		const words = inside.split(/\s+/).filter((word) => /[A-Za-z]/.test(word));
		if (words.length >= 4) return true;
	}
	return false;
}

export function classifyImperativeLine(line: string): ImperativeClassification {
	for (const entry of HOOK_ENFORCED_RULES) {
		if (entry.pattern.test(line)) {
			return {
				category: "hook-enforced",
				guard: entry.guard,
				rule: entry.rule,
			};
		}
	}
	for (const entry of DETERMINISTICALLY_ENFORCEABLE_RULES) {
		if (entry.pattern.test(line)) {
			return {
				category: "deterministically-enforceable",
				rule: entry.rule,
			};
		}
	}
	return { category: "judgement" };
}

function walkMarkdownFiles(dir: string, out: string[]): void {
	for (const entry of readdirSync(dir).sort(asciiCompare)) {
		if (entry === "node_modules" || entry === ".git") continue;
		const full = join(dir, entry);
		const info = lstatSync(full);
		if (info.isSymbolicLink()) continue;
		if (info.isDirectory()) {
			walkMarkdownFiles(full, out);
		} else if (info.isFile() && entry.toLowerCase().endsWith(".md")) {
			out.push(full);
		}
	}
}

function displayPath(repoAbs: string, fileAbs: string): string {
	const rel = toPosix(relative(repoAbs, fileAbs));
	if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) return rel;
	return toPosix(fileAbs);
}

function resolveHygieneTargets(
	repoAbs: string,
	explicitFiles?: string[],
): Array<{ display: string; full: string }> {
	const seen = new Map<string, string>();
	if (explicitFiles !== undefined) {
		for (const raw of explicitFiles) {
			const full = isAbsolute(raw) ? resolve(raw) : resolve(repoAbs, raw);
			if (!existsSync(full) || !statSync(full).isFile()) {
				throw new Error(`hygiene target file not found: ${raw}`);
			}
			seen.set(displayPath(repoAbs, full), full);
		}
	} else {
		if (!existsSync(repoAbs) || !statSync(repoAbs).isDirectory()) {
			throw new Error(`hygiene repo root not found: ${repoAbs}`);
		}
		const skillsDir = join(repoAbs, "skills");
		if (existsSync(skillsDir) && statSync(skillsDir).isDirectory()) {
			const markdownFiles: string[] = [];
			walkMarkdownFiles(skillsDir, markdownFiles);
			for (const full of markdownFiles) {
				seen.set(displayPath(repoAbs, full), full);
			}
		}
		for (const name of OPTIONAL_INSTRUCTION_FILES) {
			const full = join(repoAbs, name);
			if (existsSync(full) && statSync(full).isFile()) {
				seen.set(displayPath(repoAbs, full), full);
			}
		}
	}
	return [...seen.entries()]
		.sort(([a], [b]) => asciiCompare(a, b))
		.map(([display, full]) => ({ display, full }));
}

function fenceDelimiter(
	line: string,
): { char: "`" | "~"; length: number; remainder: string } | null {
	const match = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
	if (!match?.[1]) return null;
	const char = match[1][0] as "`" | "~";
	const remainder = (match[2] ?? "").trim();
	// CommonMark backtick fences cannot contain backticks in their info string.
	if (char === "`" && remainder.includes("`")) return null;
	return {
		char,
		length: match[1].length,
		remainder,
	};
}

function suggestionFor(
	kind: HygieneFindingKind,
	classification: ImperativeClassification,
): string {
	if (kind === "duplicate-without-rationale") {
		return `Already enforced by ${classification.guard}; state why the rule exists or evaluate removing the redundant uppercase imperative via the ablation arm.`;
	}
	if (kind === "enforceable-in-code") {
		return "Move this mechanically checkable constraint into a deterministic linter, hook, or script instead of relying on uppercase prose.";
	}
	return "Add an inline rationale explaining why this judgement rule matters, or soften/remove it if newer models follow it without shouting.";
}

export function auditPromptHygiene(
	options: PromptHygieneOptions = {},
): PromptHygieneReport {
	const repoAbs = resolve(options.repoRoot ?? PACK_ROOT);
	const read = options.read ?? ((path: string) => readFileSync(path, "utf8"));
	const targets = resolveHygieneTargets(repoAbs, options.files);

	const counts = {
		hookEnforced: 0,
		deterministicallyEnforceable: 0,
		judgement: 0,
	};
	const findings: PromptHygieneFinding[] = [];
	let totalImperatives = 0;

	for (const target of targets) {
		const text = read(target.full);
		let openFence: { char: "`" | "~"; length: number } | null = null;
		const lines = text.split(/\r?\n/);

		for (const [index, rawLine] of lines.entries()) {
			const delim = fenceDelimiter(rawLine);
			if (delim !== null) {
				if (openFence === null) {
					openFence = { char: delim.char, length: delim.length };
				} else if (
					delim.char === openFence.char &&
					delim.length >= openFence.length &&
					delim.remainder === ""
				) {
					openFence = null;
				}
				continue;
			}
			if (openFence !== null) continue;

			const prose = stripInlineCode(rawLine);
			const matched: ImperativeKeyword[] = [];
			for (const match of prose.matchAll(IMPERATIVE_PATTERN)) {
				const token = match[1] as ImperativeKeyword;
				if (!matched.includes(token)) matched.push(token);
			}
			if (matched.length === 0) continue;

			totalImperatives += 1;
			const classification = classifyImperativeLine(rawLine);
			const rationale = hasInlineRationale(rawLine);

			if (classification.category === "hook-enforced") {
				counts.hookEnforced += 1;
			} else if (classification.category === "deterministically-enforceable") {
				counts.deterministicallyEnforceable += 1;
			} else {
				counts.judgement += 1;
			}

			let findingKind: HygieneFindingKind | null = null;
			if (classification.category === "hook-enforced" && !rationale) {
				findingKind = "duplicate-without-rationale";
			} else if (classification.category === "deterministically-enforceable") {
				findingKind = "enforceable-in-code";
			} else if (classification.category === "judgement" && !rationale) {
				findingKind = "judgement-missing-rationale";
			}

			if (findingKind !== null) {
				findings.push({
					file: target.display,
					line: index + 1,
					keyword: matched[0] as ImperativeKeyword,
					keywords: matched,
					category: classification.category,
					finding: findingKind,
					hasRationale: rationale,
					...(classification.guard ? { guard: classification.guard } : {}),
					...(classification.rule ? { rule: classification.rule } : {}),
					excerpt: rawLine.trim().slice(0, 200),
					suggestion: suggestionFor(findingKind, classification),
				});
			}
		}
	}

	return {
		ok: true,
		scannedFiles: targets.map((target) => target.display),
		totalImperatives,
		counts,
		findings,
	};
}

function parseHygieneCliArgs(
	args: string[],
): { repoRoot?: string; files?: string[] } | null {
	let repoRoot: string | undefined;
	let files: string[] | undefined;
	let readingFiles = false;

	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as string;
		if (arg === "--files") {
			readingFiles = true;
			if (files === undefined) files = [];
			const next = args[i + 1];
			if (!next || next.startsWith("-")) return null;
			continue;
		}
		if (arg.startsWith("-")) return null;
		if (readingFiles) {
			files?.push(arg);
			continue;
		}
		if (repoRoot === undefined) {
			repoRoot = arg;
			continue;
		}
		return null;
	}

	if (files !== undefined && files.length === 0) return null;
	return { repoRoot, files };
}

if (import.meta.main) {
	const [command, ...rest] = process.argv.slice(2);
	if (command === "check") {
		if (rest.length > 0) {
			console.error(`usage: ${SKILL_QUALITY_CHECK_INVOCATION}`);
			process.exit(2);
		}
		const issues = checkAllowlist();
		for (const issue of issues) console.error(issue);
		process.exit(issues.length > 0 ? 1 : 0);
	} else if (command === "hygiene") {
		const parsed = parseHygieneCliArgs(rest);
		if (parsed === null) {
			console.error(`usage: ${SKILL_QUALITY_HYGIENE_INVOCATION}`);
			process.exit(2);
		}
		try {
			const report = auditPromptHygiene(parsed);
			console.log(JSON.stringify(report, null, 2));
			process.exit(0);
		} catch (error) {
			console.error(error instanceof Error ? error.message : String(error));
			process.exit(1);
		}
	} else {
		console.error(
			`usage: ${SKILL_QUALITY_CHECK_INVOCATION} | ${SKILL_QUALITY_HYGIENE_INVOCATION}`,
		);
		process.exit(2);
	}
}
