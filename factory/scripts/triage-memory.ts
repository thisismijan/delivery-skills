import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { sanitizeHumanText } from "./human-text";
import { isSafePath } from "./review-memory";

// A durable, repo-committed rubric for repeated automated-reviewer findings. It
// complements the per-MR review memory: it never drops a thread, only suggests
// a route that still ends in a recorded reply.

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const TRIAGE_MEMORY_VALIDATE_INVOCATION =
	"scripts/triage-memory.ts validate <repoRoot|rubric-path>";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const TRIAGE_MEMORY_EVALUATE_INVOCATION =
	"scripts/triage-memory.ts evaluate <rubric-path> <comment.json>";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const TRIAGE_MEMORY_PROPOSE_INVOCATION =
	"scripts/triage-memory.ts propose <pattern.json>";

export const TRIAGE_RUBRIC_PATHS = [
	".agents/review-triage.md",
	".delivery/review-triage.md",
] as const;

export const TRIAGE_SAFETY_FLOOR_TOPICS = [
	"security",
	"auth",
	"privacy",
	"billing",
	"data",
	"migration",
	"schema",
	"idempotency",
	"concurrency",
] as const;
export type SafetyFloorTopic = (typeof TRIAGE_SAFETY_FLOOR_TOPICS)[number];

const FLOOR_TERMS: Record<SafetyFloorTopic, RegExp> = {
	security:
		/\b(?:security|secure|insecure|vulnerab\w*|exploit\w*|csrf|xss|ssrf|xxe|rce|injection|sqli|cve-\d+|encrypt\w*|decrypt\w*|crypto\w*|secrets?|credentials?|path traversal|directory traversal|traversal|remote code execution|arbitrary code execution|command injection|privilege escalation|deseriali[sz]\w*|saniti[sz]\w*|leak(?:s|ed|ing)?|unescaped)\b/i,
	auth: /\b(?:auth|authn|authz|(?:un|re|de)?authenticat\w*|(?:un)?authori[sz]\w*|login|logout|sessions?|tokens?|passwords?|permissions?|access control|oauth)\b/i,
	privacy:
		/\b(?:privacy|private data|pii|personal data|personally identifiable|gdpr|consent|anonymi[sz]\w*)\b/i,
	billing:
		/\b(?:billing|billed|invoices?|payments?|charges?|refunds?|pricing|subscriptions?)\b/i,
	data: /\b(?:data|databases?|datasets?|datastore|persist\w*|corrupt\w*|truncat\w*)\b/i,
	migration: /\b(?:migrations?|migrate[sd]?|migrating|backfill\w*)\b/i,
	schema: /\b(?:schemas?|columns?|ddl)\b/i,
	idempotency:
		/\b(?:idempoten\w*|retr(?:y|ies|ied)|duplicate (?:write|delivery|charge|event)s?|exactly[- ]once|at[- ]least[- ]once)\b/i,
	concurrency:
		/\b(?:concurren\w*|race conditions?|races?|racy|toctou|check[- ]then[- ]use|deadlocks?|mutex\w*|locks?|locking|atomic\w*|thread[- ]safe\w*|parallel writes?)\b/i,
};

export function safetyFloorTopics(text: string): SafetyFloorTopic[] {
	return TRIAGE_SAFETY_FLOOR_TOPICS.filter((topic) =>
		FLOOR_TERMS[topic].test(text),
	);
}

const MAX_PATTERN = 200;
const MAX_FIELD = 600;
const MAX_RUBRIC_BYTES = 64 * 1024;
const RULE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PLACEHOLDER = /TODO\(operator\)|^<[^>]*>$/i;

export interface TriageRule {
	id: string;
	pattern: string;
	topic?: string;
	skipWhen: string;
	doNotSkipWhen: string;
	reply?: string;
}

export interface RuleVerdict {
	ok: boolean;
	id: string;
	problems: string[];
	safetyFloorBlocked: boolean;
}

export interface RejectedRule {
	id: string;
	problems: string[];
	safetyFloorBlocked: boolean;
}

export interface TriageRubric {
	rules: TriageRule[];
	rejected: RejectedRule[];
}

function compilePattern(pattern: string): RegExp | null {
	const literal = /^\/(.+)\/([a-z]*)$/s.exec(pattern);
	try {
		if (literal?.[1] !== undefined) {
			const flags = (literal[2] ?? "").replace(/[gyi]/g, "");
			return new RegExp(literal[1], `${flags}i`);
		}
		return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
	} catch {
		return null;
	}
}

function boundProblem(name: string, value: unknown): string | null {
	if (typeof value !== "string" || value.trim().length === 0) {
		return `missing a non-empty "${name}:" bound`;
	}
	if (PLACEHOLDER.test(value.trim())) {
		return `"${name}:" is still a placeholder`;
	}
	if (value.length > MAX_FIELD) {
		return `"${name}:" is longer than ${MAX_FIELD} characters`;
	}
	return null;
}

export function validateTriageRule(rule: unknown): RuleVerdict {
	const record = (rule && typeof rule === "object" ? rule : {}) as Partial<
		Record<keyof TriageRule, unknown>
	>;
	const id = typeof record.id === "string" ? record.id.trim() : "";
	const problems: string[] = [];
	if (!RULE_ID.test(id)) {
		problems.push("needs a kebab-case id");
	}
	const pattern =
		typeof record.pattern === "string" ? record.pattern.trim() : "";
	if (pattern.length === 0) {
		problems.push('missing a "Pattern:" (or "Match:")');
	} else if (pattern.length > MAX_PATTERN) {
		problems.push(`"Pattern:" is longer than ${MAX_PATTERN} characters`);
	} else if (!compilePattern(pattern)) {
		problems.push('"Pattern:" is not a valid regular expression');
	}
	if (record.topic !== undefined && typeof record.topic !== "string") {
		problems.push('"Topic:" must be text');
	}
	for (const [name, value] of [
		["Skip when", record.skipWhen],
		["Do not skip when", record.doNotSkipWhen],
	] as const) {
		const problem = boundProblem(name, value);
		if (problem) problems.push(problem);
	}
	const targeted = safetyFloorTopics(
		[record.pattern, record.topic, record.skipWhen]
			.filter((value): value is string => typeof value === "string")
			.join("\n"),
	);
	if (targeted.length > 0) {
		problems.push(
			`targets the ask-by-default safety floor (${targeted.join(", ")}), which no rule may skip`,
		);
	}
	return {
		ok: problems.length === 0,
		id: id || "(no id)",
		problems,
		safetyFloorBlocked: targeted.length > 0,
	};
}

const FIELD_KEYS: Record<string, keyof TriageRule> = {
	pattern: "pattern",
	match: "pattern",
	topic: "topic",
	"skip when": "skipWhen",
	"do not skip when": "doNotSkipWhen",
	reply: "reply",
};

export function parseTriageRubric(markdown: string): TriageRubric {
	const blocks: Array<{ id: string; fields: Record<string, string> }> = [];
	let current: { id: string; fields: Record<string, string> } | null = null;
	for (const raw of markdown.split(/\r?\n/)) {
		const heading = /^#{2,3}\s+Rule:\s*(.*)$/i.exec(raw);
		if (heading) {
			current = { id: (heading[1] ?? "").trim(), fields: {} };
			blocks.push(current);
			continue;
		}
		if (/^#{1,3}\s/.test(raw)) {
			current = null;
			continue;
		}
		if (!current) continue;
		const field = /^\s*(?:[-*]\s+)?([A-Za-z][A-Za-z ]*?):\s*(.*)$/.exec(raw);
		const key = field?.[1] ? FIELD_KEYS[field[1].toLowerCase()] : undefined;
		if (field && key && current.fields[key] === undefined) {
			current.fields[key] = (field[2] ?? "").trim();
		}
	}

	const counts = new Map<string, number>();
	for (const block of blocks) {
		counts.set(block.id, (counts.get(block.id) ?? 0) + 1);
	}
	const rubric: TriageRubric = { rules: [], rejected: [] };
	for (const { id, fields } of blocks) {
		const candidate: TriageRule = {
			id,
			pattern: fields.pattern ?? "",
			skipWhen: fields.skipWhen ?? "",
			doNotSkipWhen: fields.doNotSkipWhen ?? "",
			...(fields.topic ? { topic: fields.topic } : {}),
			...(fields.reply ? { reply: fields.reply } : {}),
		};
		const verdict = validateTriageRule(candidate);
		const problems = [...verdict.problems];
		if ((counts.get(id) ?? 0) > 1) problems.push("duplicate rule id");
		if (problems.length === 0) {
			rubric.rules.push(candidate);
		} else {
			rubric.rejected.push({
				id: verdict.id,
				problems,
				safetyFloorBlocked: verdict.safetyFloorBlocked,
			});
		}
	}
	return rubric;
}

export const ReviewerComment = z.object({
	id: z.string().min(1).optional(),
	body: z.string().min(1),
	automatedReviewer: z.boolean().default(false),
	anchor: z.object({ path: z.string() }).passthrough().optional(),
});
export type ReviewerComment = z.input<typeof ReviewerComment>;

export type TriageAction =
	| "normal-review"
	| "test-first-shortcut"
	| "candidate-skip-with-reply";

export interface TriageResult {
	action: TriageAction;
	ruleId?: string;
	safetyFloorTriggered: boolean;
	reason: string;
	testCommandHint?: string;
}

const DRIFT_CLAIMS = [
	/\bcontract[- ]tests?\b/i,
	/\btests?\s+(?:drift|mismatch)\b/i,
	/\b(?:assertions?|expectations?|snapshots?|fixtures?)\b(?:[^.\n]|\.(?=\S)){0,80}\b(?:fail\w*|broken|break\w*|wrong|stale|outdated|out of date|no longer|mismatch\w*|drift\w*)\b/i,
	/\b(?:tests?|specs?)\b(?:[^.\n]|\.(?=\S)){0,60}\b(?:will|would|now|still)\s+(?:fail|break)\w*/i,
	/\b(?:tests?|specs?)\s+(?:is|are)\s+(?:now\s+)?(?:broken|failing|stale|outdated|out of date)\b/i,
];

const TEST_FILE =
	/(?:^|[\s`'"(])((?:[\w.-]+\/)*(?:[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?|[\w.-]+_test\.(?:go|py|rb|exs?)|test_[\w.-]+\.py|[\w.-]+_spec\.rb|[\w.-]+Tests?\.(?:java|kt|cs|swift)))(?=$|[\s`'"),:;]|\.(?:\s|$))/;
const TEST_CASE =
	/\btest(?:\s+case)?\s+["\u201c'`]([^"\u201d'`\n]{1,120})["\u201d'`]/i;

function testHint(body: string): string {
	const file = TEST_FILE.exec(body)?.[1];
	const testCase = TEST_CASE.exec(body)?.[1];
	const target = [
		file ? `\`${file}\`` : null,
		testCase ? `test case "${testCase}"` : null,
	]
		.filter(Boolean)
		.join(", ");
	if (target) {
		return `Run ${target} with the repository's test runner first, before replying or patching, and quote the result in the reply.`;
	}
	return "Find the test the comment implied (grep for the asserted value or behaviour), run it with the repository's test runner first, and quote the result before replying or patching.";
}

export function evaluateReviewerComment(
	comment: unknown,
	rubric: TriageRubric,
): TriageResult {
	const parsed = ReviewerComment.parse(comment);
	const floor = safetyFloorTopics(
		[parsed.body, parsed.anchor?.path ?? ""].join("\n"),
	);
	if (floor.length > 0) {
		return {
			action: "normal-review",
			safetyFloorTriggered: true,
			reason: `Touches the ask-by-default safety floor (${floor.join(", ")}); no rule may skip it, so it gets a full review.`,
		};
	}
	if (DRIFT_CLAIMS.some((claim) => claim.test(parsed.body))) {
		return {
			action: "test-first-shortcut",
			safetyFloorTriggered: false,
			reason:
				"Claims test drift or a broken assertion; run the named test first to ground whether the claim is real.",
			testCommandHint: testHint(parsed.body),
		};
	}
	if (!parsed.automatedReviewer) {
		return {
			action: "normal-review",
			safetyFloorTriggered: false,
			reason: "Not from an automated reviewer; the rubric does not apply.",
		};
	}
	for (const rule of rubric.rules) {
		if (!validateTriageRule(rule).ok) continue;
		const pattern = compilePattern(rule.pattern.trim());
		if (!pattern?.test(parsed.body)) continue;
		return {
			action: "candidate-skip-with-reply",
			ruleId: rule.id,
			safetyFloorTriggered: false,
			reason: sanitizeHumanText(
				`Matches triage rule ${rule.id}. Confirm Skip when: ${rule.skipWhen} Check Do not skip when: ${rule.doNotSkipWhen} The thread still gets a recorded reply${rule.reply ? `: ${rule.reply}` : "."}`,
			),
		};
	}
	return {
		action: "normal-review",
		safetyFloorTriggered: false,
		reason: "No bounded triage rule matches.",
	};
}

const RetroPattern = z.object({
	pattern: z.string().trim().min(1).max(MAX_PATTERN),
	confidence: z.enum(["candidate", "recurring", "strong"]),
	occurrences: z.number().int().nonnegative(),
	topic: z.string().optional(),
	evidence: z.array(z.string()).max(20).optional(),
});

export type RetroProposal =
	| { ok: true; ruleId: string; markdown: string }
	| { ok: false; reason: string; safetyFloorBlocked: boolean };

export function proposeTriageRuleFromRetro(input: unknown): RetroProposal {
	const parsed = RetroPattern.safeParse(input);
	if (!parsed.success) {
		return {
			ok: false,
			reason: `Malformed dismissed-finding pattern: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"} ${issue.message}`).join("; ")}`,
			safetyFloorBlocked: false,
		};
	}
	const { pattern, confidence, occurrences, topic, evidence } = parsed.data;
	if (confidence !== "strong" || occurrences < 3) {
		return {
			ok: false,
			reason: `Only a strong pattern dismissed at least 3 times is promoted (got ${confidence}, ${occurrences}).`,
			safetyFloorBlocked: false,
		};
	}
	const floor = safetyFloorTopics([pattern, topic ?? ""].join("\n"));
	if (floor.length > 0) {
		return {
			ok: false,
			reason: `Touches the ask-by-default safety floor (${floor.join(", ")}); it stays under full review.`,
			safetyFloorBlocked: true,
		};
	}
	const slug =
		pattern
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 56)
			.replace(/-+$/, "") || "dismissed-pattern";
	const ruleId = `retro-${slug}`;
	const lines = [
		`## Rule: ${ruleId}`,
		`- Pattern: ${sanitizeHumanText(pattern)}`,
		...(topic ? [`- Topic: ${sanitizeHumanText(topic)}`] : []),
		"- Skip when: TODO(operator): name the exact condition that makes this finding a false positive.",
		"- Do not skip when: TODO(operator): name the condition under which this finding is real.",
		`- Evidence: dismissed ${occurrences} times${evidence?.length ? ` (${evidence.map(sanitizeHumanText).join(", ")})` : ""}.`,
		"",
	];
	return { ok: true, ruleId, markdown: lines.join("\n") };
}

export type DiscoveredRubric =
	| { found: true; path: string; absolutePath: string; markdown: string }
	| { found: false; refused: string[] };

class Refused extends Error {}

function assertNoSymlink(root: string, path: string): boolean {
	let at = root;
	for (const part of path.split("/")) {
		at = join(at, part);
		let stat: ReturnType<typeof lstatSync>;
		try {
			stat = lstatSync(at);
		} catch {
			return false;
		}
		if (stat.isSymbolicLink()) {
			throw new Refused(`${path}: refusing a symlink at ${relative(root, at)}`);
		}
	}
	return true;
}

export function readTriageRubricAt(
	repoRoot: string,
	path: string,
): DiscoveredRubric {
	if (!isSafePath(path)) {
		throw new Refused(`${path}: refusing an absolute or traversing path`);
	}
	if (path.split("/").includes(".review")) {
		throw new Refused(
			`${path}: the rubric must be repo-committed, never under .review/`,
		);
	}
	const root = realpathSync(resolve(repoRoot));
	if (!assertNoSymlink(root, path)) return { found: false, refused: [] };
	const absolutePath = join(root, path);
	const real = realpathSync(absolutePath);
	if (real !== absolutePath || !real.startsWith(`${root}${sep}`)) {
		throw new Refused(`${path}: resolves outside the repository`);
	}
	const stat = lstatSync(real);
	if (!stat.isFile()) throw new Refused(`${path}: not a regular file`);
	if (stat.size > MAX_RUBRIC_BYTES) {
		throw new Refused(`${path}: larger than ${MAX_RUBRIC_BYTES} bytes`);
	}
	return {
		found: true,
		path,
		absolutePath: real,
		markdown: readFileSync(real, "utf8"),
	};
}

export function discoverTriageRubric(repoRoot: string): DiscoveredRubric {
	for (const path of TRIAGE_RUBRIC_PATHS) {
		try {
			const found = readTriageRubricAt(repoRoot, path);
			if (found.found) return found;
		} catch (error) {
			if (!(error instanceof Refused)) throw error;
			// A refused higher-priority rubric must not be shadowed by a lower one.
			return { found: false, refused: [error.message] };
		}
	}
	return { found: false, refused: [] };
}

function readRubricArgument(target: string): DiscoveredRubric {
	const absolute = resolve(target);
	const stat = lstatSync(absolute);
	if (stat.isDirectory()) return discoverTriageRubric(absolute);
	if (stat.isSymbolicLink()) {
		throw new Refused(`${target}: refusing a symlink`);
	}
	if (absolute.split(sep).includes(".review")) {
		throw new Refused(
			`${target}: the rubric must be repo-committed, never under .review/`,
		);
	}
	return {
		found: true,
		path: target,
		absolutePath: absolute,
		markdown: readFileSync(absolute, "utf8"),
	};
}

if (import.meta.main) {
	const [command, first, second] = process.argv.slice(2);
	const usage = [
		TRIAGE_MEMORY_VALIDATE_INVOCATION,
		TRIAGE_MEMORY_EVALUATE_INVOCATION,
		TRIAGE_MEMORY_PROPOSE_INVOCATION,
	].join("\n");
	const known =
		(command === "validate" && first) ||
		(command === "evaluate" && first && second) ||
		(command === "propose" && first);
	if (!known) {
		console.error(`usage:\n${usage}`);
		process.exit(2);
	}
	try {
		if (command === "validate" && first) {
			const found = readRubricArgument(first);
			if (!found.found) {
				console.log(JSON.stringify(found, null, 2));
				process.exit(found.refused.length > 0 ? 3 : 0);
			}
			const rubric = parseTriageRubric(found.markdown);
			console.log(
				JSON.stringify(
					{
						found: true,
						path: found.path,
						valid: rubric.rules.map((rule) => rule.id),
						rejected: rubric.rejected,
					},
					null,
					2,
				),
			);
			process.exit(rubric.rejected.length > 0 ? 3 : 0);
		}
		if (command === "evaluate" && first && second) {
			const found = readRubricArgument(first);
			const rubric = found.found
				? parseTriageRubric(found.markdown)
				: { rules: [], rejected: [] };
			const comment: unknown = JSON.parse(readFileSync(second, "utf8"));
			console.log(
				JSON.stringify(evaluateReviewerComment(comment, rubric), null, 2),
			);
			process.exit(0);
		}
		if (command === "propose" && first) {
			const proposal = proposeTriageRuleFromRetro(
				JSON.parse(readFileSync(first, "utf8")),
			);
			if (!proposal.ok) {
				console.error(proposal.reason);
				process.exit(3);
			}
			process.stdout.write(proposal.markdown);
			process.exit(0);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(error instanceof Refused ? 3 : 1);
	}
}
