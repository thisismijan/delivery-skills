import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { isHelpRequest } from "./cli-help";
import { loadConfig } from "./config";
import {
	DEFAULT_RECENT_MERGED_LIMIT,
	type ForgeMergedChange,
	ForgeRecentMergedResult,
	MAX_RECENT_MERGED_LIMIT,
	runForgeOperation,
} from "./forge-provider";
import {
	defaultRuntimeManifestPath,
	loadRuntimeManifest,
} from "./runtime-manifest";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const RETRO_MINE_INVOCATION = "scripts/retro-mine.ts mine <repoRoot> [--limit 50] [--input <normalized-json>]";

export const DEFAULT_MIN_OCCURRENCES = 2;

export type RetroFixLevel = "test" | "lint-rule" | "review-md";

export interface RetroSourceChange {
	ref: string;
	title: string;
	url: string;
	mergedAt: string;
	excerpt?: string;
}

export interface RetroMistakeClass {
	id: string;
	kind: "revert" | "review-comment";
	label: string;
	occurrences: number;
	fixLevel: RetroFixLevel;
	sources: RetroSourceChange[];
}

export interface RetroMiningProposal {
	classId: string;
	label: string;
	kind: "revert" | "review-comment";
	occurrences: number;
	fixLevel: RetroFixLevel;
	recommendation: string;
	rationale: string;
	sources: Array<{
		ref: string;
		title: string;
		url: string;
		mergedAt: string;
	}>;
}

export interface RetroMineSuccess {
	ok: true;
	provider: string;
	scanned: number;
	revertsScanned: number;
	classes: RetroMistakeClass[];
	proposals: RetroMiningProposal[];
}

export interface RetroMineFailure {
	ok: false;
	error: string;
	scanned: 0;
	revertsScanned: 0;
	classes: [];
	proposals: [];
}

export type RetroMineReport = RetroMineSuccess | RetroMineFailure;

export interface MineOptions {
	factoryAuthors?: readonly string[];
	minOccurrences?: number;
}

export interface RunRetroMineOptions {
	repositoryRoot: string;
	limit?: number;
	inputPath?: string;
	manifestPath?: string;
	factoryAuthors?: readonly string[];
	minOccurrences?: number;
}

const FIX_LEVEL_RANK: Record<RetroFixLevel, number> = {
	test: 1,
	"lint-rule": 2,
	"review-md": 3,
};

const REVERT_TITLE_PATTERN =
	/^\s*(?:revert(?:\s*[:("'-]|\s+branch\b|\s+merge\b|\s+pr\b|\s+mr\b|\s+#|\s+!|\s+["'])|rollback\b|back\s*out\b)/i;
const REVERT_QUOTED_PATTERN = /\brevert\s+["'`]/i;
const REVERT_LABEL_PATTERN = /^(?:revert|rollback)$/i;

const BOT_AUTHOR_PATTERN =
	/(?:\[bot\]$|[-_]bot$|^bot$|^dependabot|^renovate|^github-actions|^gitlab-bot|^codecov|^sonarcloud|^mergify)/i;

const TRIVIAL_COMMENT_PATTERN =
	/^(?:lgtm|looks\s+good(?:\s+to\s+me)?|ship\s+it|approved?|nice|thanks|thank\s+you|done|fixed|resolved|ack|sgtm|\+1|👍|✅|\/(?:approve|merge|retest|rerun|rebase|lgtm)\b)[.!\s]*$/i;

const GENERIC_REVERT_LABELS = new Set([
	"revert",
	"rollback",
	"bug",
	"fix",
	"hotfix",
	"urgent",
	"regression",
	"p0",
	"p1",
	"p2",
]);

interface MistakeCategory {
	id: string;
	label: string;
	fixLevel: RetroFixLevel;
	pattern: RegExp;
	recommendation: string;
	rationale: string;
}

const MISTAKE_CATEGORIES: readonly MistakeCategory[] = [
	{
		id: "path-traversal",
		label: "Unvalidated filesystem path or traversal boundary",
		fixLevel: "test",
		pattern:
			/\b(?:path\s+traversal|directory\s+traversal|symlink\s+(?:escape|attack|traversal)|\.\.\/|relative\s+path\s+escape|unvalidated\s+(?:file\s+)?path|outside\s+(?:the\s+)?(?:repo|workspace|root)\s+dir)\b/i,
		recommendation:
			"Add a regression test asserting relative escapes (`../`) and symlinks outside the allowed root are rejected.",
		rationale:
			"Path-boundary invariants are behavioural and best enforced by automated tests.",
	},
	{
		id: "auth-permission",
		label: "Missing authentication, authorization, or tenant check",
		fixLevel: "test",
		pattern:
			/\b(?:auth(?:entication|orization)?\s+check|permission\s+check|access\s+control|missing\s+(?:auth|permission|role|tenant|ownership)\s+check|rbac|acl|idor|unauthorized|privilege\s+escalation|tenant\s+isolation|cross-tenant)\b/i,
		recommendation:
			"Add an automated authorization test covering both authorized callers and denied/cross-tenant requests.",
		rationale:
			"Authorization invariants require executable behavioural tests covering positive and negative cases.",
	},
	{
		id: "sql-security",
		label: "Injection or credential redaction hazard",
		fixLevel: "test",
		pattern:
			/\b(?:sql\s+injection|sqli|xss|csrf|ssrf|command\s+injection|shell\s+injection|secret\s+leak|credential\s+leak|token\s+leak|redact(?:ed|ion)?\s+(?:secret|token|credential)|parameterized\s+quer(?:y|ies))\b/i,
		recommendation:
			"Add a security regression test verifying untrusted input is parameterized/escaped and secrets never appear in output or logs.",
		rationale:
			"Security boundary invariants are verified reliably by adversarial regression tests.",
	},
	{
		id: "race-concurrency",
		label: "Race condition, concurrency, or idempotency hazard",
		fixLevel: "test",
		pattern:
			/\b(?:race\s+condition|data\s+race|concurrency|concurrent\s+(?:write|update|access)|deadlock|lock(?:ing)?\s+(?:issue|bug|missing)|atomic(?:ity)?|idempoten(?:t|cy)|compare-and-swap|\bcas\b|double[- ]submit|toctou)\b/i,
		recommendation:
			"Add a deterministic concurrency or idempotency regression test exercising overlapping or repeated calls.",
		rationale:
			"Concurrency and idempotency invariants require automated behavioural verification.",
	},
	{
		id: "null-boundary",
		label: "Missing null, undefined, or empty boundary handling",
		fixLevel: "test",
		pattern:
			/\b(?:null\s+check|undefined\s+check|null(?:able)?\s+(?:guard|handling|dereference)|handle\s+(?:null|undefined|empty)|when\s+[^\n.]{0,40}\bis\s+(?:null|undefined|empty|missing)|off[- ]by[- ]one|empty\s+(?:array|list|string|input)\s+(?:case|handling)|boundary\s+(?:case|check|condition)|optional\s+chaining)\b/i,
		recommendation:
			"Add unit tests covering null, undefined, empty, and boundary inputs for the affected module.",
		rationale:
			"Null and boundary regressions are directly caught by targeted unit tests.",
	},
	{
		id: "missing-error-handling",
		label: "Missing error handling or silent failure",
		fixLevel: "test",
		pattern:
			/\b(?:unhandled\s+(?:error|exception|rejection)|error\s+handling|missing\s+error\s+(?:check|handling)|swallow(?:s|ed|ing)?\s+(?:the\s+)?error|silent(?:ly)?\s+(?:catch|fail|ignore)|empty\s+catch|unchecked\s+error|fail\s+closed|propagate\s+(?:the\s+)?error)\b/i,
		recommendation:
			"Add failure-path tests asserting upstream errors propagate or fail closed instead of being swallowed.",
		rationale:
			"Error-propagation behaviour is best locked down with automated failure-path tests.",
	},
	{
		id: "input-validation",
		label: "Missing schema or input validation",
		fixLevel: "test",
		pattern:
			/\b(?:input\s+validation|schema\s+validation|validate\s+(?:the\s+)?(?:input|payload|request|params?|schema)|malformed\s+(?:input|json|payload|request)|missing\s+validation|sanitiz(?:e|ation)|bounds?\s+check)\b/i,
		recommendation:
			"Add schema-validation tests passing malformed and out-of-range payloads to verify rejection.",
		rationale:
			"Boundary validation contracts are enforced reliably by negative-case automated tests.",
	},
	{
		id: "resource-leak",
		label: "Resource leak, missing timeout, or unbounded loop",
		fixLevel: "test",
		pattern:
			/\b(?:memory\s+leak|resource\s+leak|file\s+descriptor\s+leak|unclosed\s+(?:handle|stream|connection|file)|missing\s+timeout|no\s+timeout|unbounded\s+(?:loop|pagination|retry|queue|cache|buffer)|missing\s+cleanup|abort\s+signal)\b/i,
		recommendation:
			"Add lifecycle and timeout tests verifying handles close cleanly and loops/pagination terminate within bounds.",
		rationale:
			"Resource-cleanup and timeout bounds are runtime invariants verified by automated tests.",
	},
	{
		id: "missing-tests",
		label: "Missing regression or edge-case test coverage",
		fixLevel: "test",
		pattern:
			/\b(?:missing\s+(?:unit\s+|regression\s+|integration\s+)?tests?|add\s+(?:a\s+)?(?:unit\s+|regression\s+)?tests?|test\s+coverage|untested\s+(?:edge\s+case|branch|path|code)|needs?\s+(?:a\s+)?(?:regression\s+)?test)\b/i,
		recommendation:
			"Add a regression test suite requirement covering the repeatedly untested code paths.",
		rationale:
			"Recurring test omissions are eliminated directly by adding automated regression tests.",
	},
	{
		id: "unsafe-api-pattern",
		label: "Unsafe or banned syntactic API pattern",
		fixLevel: "lint-rule",
		pattern:
			/\b(?:dangerouslySetInnerHTML|innerHTML|outerHTML|document\.write|eval\s*\(|new\s+Function|console\.log|@ts-ignore|@ts-nocheck|\bas\s+any\b|explicit\s+any|raw\s+sql|sql\s+interpolation|string\s+interpolation\s+in\s+(?:sql|query)|shell\s+interpolation|deprecated\s+(?:api|helper|import))\b/i,
		recommendation:
			"Add a static lint rule banning the unsafe API or pattern with an error message naming the safe replacement.",
		rationale:
			"Syntactic API usage can be blocked deterministically by a linter before review.",
	},
	{
		id: "import-boundary",
		label: "Forbidden or circular module import",
		fixLevel: "lint-rule",
		pattern:
			/\b(?:circular\s+(?:import|dependency)|forbidden\s+import|cross-layer\s+import|do\s+not\s+import\s+from|don't\s+import\s+from|barrel\s+import|restricted\s+import|layer\s+boundary\s+import)\b/i,
		recommendation:
			"Add a static lint import-restriction rule enforcing module boundaries automatically.",
		rationale:
			"Module import boundaries are statically verifiable by a linter on every edit.",
	},
	{
		id: "domain-judgement",
		label: "Backwards compatibility, rollout, or cross-file consistency",
		fixLevel: "review-md",
		pattern:
			/\b(?:backwards?\s+compatib(?:le|ility)|zero[- ]downtime|rolling\s+deploy|expand[- ]and[- ]contract|migration\s+(?:order|safety|rollback)|public\s+api\s+contract|breaking\s+change|cross[- ]file\s+consistency|keep\s+[^\n.]{0,30}\bin\s+sync|update\s+(?:the\s+)?(?:docs|documentation|runbook|changelog|adr))\b/i,
		recommendation:
			"Add a one-line REVIEW.md rule: verify backwards compatibility, zero-downtime rollout ordering, and synchronized documentation/contracts before approving.",
		rationale:
			"Rollout ordering and cross-artifact consistency require reviewer judgement that static linters or single unit tests cannot fully check.",
	},
];

const STOPWORDS = new Set([
	"this",
	"that",
	"with",
	"from",
	"have",
	"should",
	"would",
	"could",
	"please",
	"make",
	"sure",
	"here",
	"there",
	"when",
	"where",
	"what",
	"which",
	"about",
	"into",
	"need",
	"needs",
	"must",
	"also",
	"just",
	"only",
	"before",
	"after",
	"more",
	"less",
	"than",
	"then",
	"they",
	"them",
	"their",
	"your",
	"ours",
	"been",
	"being",
	"were",
	"will",
	"does",
	"dont",
	"cant",
	"wont",
	"instead",
	"change",
	"changes",
	"code",
	"line",
	"file",
	"function",
	"method",
	"value",
	"using",
	"used",
	"because",
	"since",
	"while",
	"still",
	"same",
	"other",
	"some",
	"each",
	"every",
	"many",
	"much",
	"very",
	"good",
	"better",
	"avoid",
	"keep",
	"include",
	"review",
	"comment",
	"check",
	"ensure",
]);

export function isRevertChange(change: {
	title: string;
	description?: string;
	labels?: readonly string[];
	isRevert?: boolean;
}): boolean {
	if (change.isRevert === true) return true;
	const title = change.title.trim();
	if (REVERT_TITLE_PATTERN.test(title) || REVERT_QUOTED_PATTERN.test(title)) {
		return true;
	}
	if (change.labels?.some((label) => REVERT_LABEL_PATTERN.test(label.trim()))) {
		return true;
	}
	const firstDescLine = (change.description ?? "")
		.split(/\r?\n/)
		.find((line) => line.trim().length > 0)
		?.trim();
	if (
		firstDescLine &&
		/^reverts\s+(?:[#!]|\w+\/\w+[#!])?\d+/i.test(firstDescLine)
	) {
		return true;
	}
	return false;
}

function cleanCommentBody(body: string): string {
	return body
		.replace(/<!--[\s\S]*?-->/g, " ")
		.split(/\r?\n/)
		.filter((line) => !/^\s*>/.test(line))
		.join(" ")
		.replace(/\s+/g, " ")
		.trim();
}

function isBotOrFactoryAuthor(
	author: string,
	factoryAuthors: ReadonlySet<string>,
): boolean {
	const lowered = author.trim().toLowerCase();
	if (!lowered) return true;
	if (factoryAuthors.has(lowered)) return true;
	return BOT_AUTHOR_PATTERN.test(lowered);
}

function isSubstantiveComment(cleaned: string): boolean {
	if (!cleaned) return false;
	if (TRIVIAL_COMMENT_PATTERN.test(cleaned)) return false;
	const alnum = cleaned.replace(/[^a-z0-9]/gi, "");
	return alnum.length >= 12;
}

function revertTopic(change: ForgeMergedChange): string | undefined {
	const stripped = change.title
		.replace(
			/^\s*(?:revert(?:\s*[:("'-]|\s+branch|\s+merge|\s+pr|\s+mr)?|rollback\s*:?|back\s*out\s*:?)\s*/i,
			"",
		)
		.replace(/^["'`]+|["'`]+$/g, "")
		.trim();
	const scope = stripped.match(/^[a-z]+\(([a-z0-9_-]{2,24})\):/i)?.[1];
	if (scope) return scope.toLowerCase();
	for (const label of change.labels) {
		const normalized = label.trim().toLowerCase();
		if (
			normalized.length >= 2 &&
			/^[a-z0-9][a-z0-9_-]*$/.test(normalized) &&
			!GENERIC_REVERT_LABELS.has(normalized)
		) {
			return normalized;
		}
	}
	return undefined;
}

function excerptOf(text: string): string {
	return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

function sortSources(sources: RetroSourceChange[]): RetroSourceChange[] {
	return [...sources].sort((left, right) => {
		const diff = Date.parse(right.mergedAt) - Date.parse(left.mergedAt);
		if (diff !== 0) return diff;
		return left.ref.localeCompare(right.ref);
	});
}

function tokenizeComment(text: string): string[] {
	const tokens = new Set<string>();
	for (const match of text.toLowerCase().matchAll(/[a-z][a-z0-9_-]{3,}/g)) {
		const token = match[0];
		if (!STOPWORDS.has(token)) tokens.add(token);
	}
	return [...tokens].sort();
}

function jaccardSimilarity(
	left: ReadonlySet<string>,
	right: ReadonlySet<string>,
): { shared: number; score: number } {
	let shared = 0;
	for (const token of left) {
		if (right.has(token)) shared += 1;
	}
	const union = left.size + right.size - shared;
	return { shared, score: union === 0 ? 0 : shared / union };
}

interface UnmatchedComment {
	change: ForgeMergedChange;
	cleaned: string;
	tokens: Set<string>;
}

function clusterUnmatchedComments(
	comments: readonly UnmatchedComment[],
	minOccurrences: number,
): Array<{
	mistakeClass: RetroMistakeClass;
	proposal: RetroMiningProposal;
}> {
	const visited = new Array<boolean>(comments.length).fill(false);
	const results: Array<{
		mistakeClass: RetroMistakeClass;
		proposal: RetroMiningProposal;
	}> = [];

	for (let i = 0; i < comments.length; i += 1) {
		if (visited[i]) continue;
		const seed = comments[i] as UnmatchedComment;
		if (seed.tokens.size < 2) continue;

		const clusterIndices: number[] = [i];
		visited[i] = true;
		const queue: number[] = [i];

		while (queue.length > 0) {
			const currentIdx = queue.shift() as number;
			const current = comments[currentIdx] as UnmatchedComment;
			for (let j = 0; j < comments.length; j += 1) {
				if (visited[j]) continue;
				const candidate = comments[j] as UnmatchedComment;
				const { shared, score } = jaccardSimilarity(
					current.tokens,
					candidate.tokens,
				);
				if (shared >= 2 && score >= 0.25) {
					visited[j] = true;
					clusterIndices.push(j);
					queue.push(j);
				}
			}
		}

		const byRef = new Map<string, RetroSourceChange>();
		const tokenDocFreq = new Map<string, Set<string>>();
		for (const idx of clusterIndices) {
			const entry = comments[idx] as UnmatchedComment;
			if (!byRef.has(entry.change.ref)) {
				byRef.set(entry.change.ref, {
					ref: entry.change.ref,
					title: entry.change.title,
					url: entry.change.url,
					mergedAt: entry.change.mergedAt,
					excerpt: excerptOf(entry.cleaned),
				});
			}
			for (const token of entry.tokens) {
				let refs = tokenDocFreq.get(token);
				if (!refs) {
					refs = new Set<string>();
					tokenDocFreq.set(token, refs);
				}
				refs.add(entry.change.ref);
			}
		}

		if (byRef.size < minOccurrences) continue;

		const topTokens = [...tokenDocFreq.entries()]
			.filter(([, refs]) => refs.size >= minOccurrences)
			.sort((left, right) => {
				const diff = right[1].size - left[1].size;
				if (diff !== 0) return diff;
				return left[0].localeCompare(right[0]);
			})
			.slice(0, 3)
			.map(([token]) => token);

		if (topTokens.length === 0) continue;

		const id = `recurring-${topTokens.join("-")}`;
		const topicLabel = topTokens.join(", ");
		const sources = sortSources([...byRef.values()]);
		const mistakeClass: RetroMistakeClass = {
			id,
			kind: "review-comment",
			label: `Recurring review pattern: ${topicLabel}`,
			occurrences: sources.length,
			fixLevel: "review-md",
			sources,
		};
		const proposal: RetroMiningProposal = {
			classId: id,
			label: mistakeClass.label,
			kind: "review-comment",
			occurrences: sources.length,
			fixLevel: "review-md",
			recommendation: `Add a one-line REVIEW.md rule covering recurring ${topicLabel} review feedback.`,
			rationale:
				"Repository-specific recurring feedback was observed across multiple merged changes and requires domain review judgement unless automated later.",
			sources: sources.map(({ ref, title, url, mergedAt }) => ({
				ref,
				title,
				url,
				mergedAt,
			})),
		};
		results.push({ mistakeClass, proposal });
	}

	return results;
}

export function mineMergedChanges(
	input: ForgeRecentMergedResult,
	options: MineOptions = {},
): RetroMineSuccess {
	const parsed = ForgeRecentMergedResult.parse(input);
	const minOccurrences = options.minOccurrences ?? DEFAULT_MIN_OCCURRENCES;

	if (parsed.changes.length === 0) {
		return {
			ok: true,
			provider: parsed.provider,
			scanned: 0,
			revertsScanned: 0,
			classes: [],
			proposals: [],
		};
	}

	const configuredAuthors =
		options.factoryAuthors ?? loadConfig().factoryAuthors;
	const factoryAuthorSet = new Set(
		configuredAuthors.map((author) => author.trim().toLowerCase()),
	);

	const revertChanges: ForgeMergedChange[] = [];
	const categorySources = new Map<string, Map<string, RetroSourceChange>>();
	const unmatched: UnmatchedComment[] = [];

	for (const change of parsed.changes) {
		if (isRevertChange(change)) {
			revertChanges.push(change);
		}
		for (const note of change.notes) {
			if (isBotOrFactoryAuthor(note.author, factoryAuthorSet)) continue;
			const cleaned = cleanCommentBody(note.body);
			if (!isSubstantiveComment(cleaned)) continue;

			const matchedCategory = MISTAKE_CATEGORIES.find((category) =>
				category.pattern.test(cleaned),
			);
			if (matchedCategory) {
				let byRef = categorySources.get(matchedCategory.id);
				if (!byRef) {
					byRef = new Map<string, RetroSourceChange>();
					categorySources.set(matchedCategory.id, byRef);
				}
				if (!byRef.has(change.ref)) {
					byRef.set(change.ref, {
						ref: change.ref,
						title: change.title,
						url: change.url,
						mergedAt: change.mergedAt,
						excerpt: excerptOf(cleaned),
					});
				}
			} else {
				unmatched.push({
					change,
					cleaned,
					tokens: new Set(tokenizeComment(cleaned)),
				});
			}
		}
	}

	const classes: RetroMistakeClass[] = [];
	const proposals: RetroMiningProposal[] = [];

	// 1. Group reverts by shared topic/area; aggregate remaining ungrouped reverts.
	const revertsByTopic = new Map<string, Map<string, RetroSourceChange>>();
	const ungroupedReverts = new Map<string, RetroSourceChange>();
	for (const change of revertChanges) {
		const source: RetroSourceChange = {
			ref: change.ref,
			title: change.title,
			url: change.url,
			mergedAt: change.mergedAt,
		};
		const topic = revertTopic(change);
		if (topic) {
			let bucket = revertsByTopic.get(topic);
			if (!bucket) {
				bucket = new Map<string, RetroSourceChange>();
				revertsByTopic.set(topic, bucket);
			}
			bucket.set(change.ref, source);
		} else {
			ungroupedReverts.set(change.ref, source);
		}
	}

	for (const [topic, bucket] of revertsByTopic.entries()) {
		if (bucket.size >= minOccurrences) {
			const sources = sortSources([...bucket.values()]);
			const id = `revert-regression:${topic}`;
			const label = `Recurring reverts in ${topic}`;
			classes.push({
				id,
				kind: "revert",
				label,
				occurrences: sources.length,
				fixLevel: "test",
				sources,
			});
			proposals.push({
				classId: id,
				label,
				kind: "revert",
				occurrences: sources.length,
				fixLevel: "test",
				recommendation: `Add regression tests covering the reverted ${topic} invariants before merging further changes in this area.`,
				rationale:
					"Multiple merged changes in the same area were reverted; automated regression tests are the highest-leverage barrier against repeat regressions.",
				sources: sources.map(({ ref, title, url, mergedAt }) => ({
					ref,
					title,
					url,
					mergedAt,
				})),
			});
		} else {
			for (const [ref, source] of bucket.entries()) {
				ungroupedReverts.set(ref, source);
			}
		}
	}

	if (ungroupedReverts.size >= minOccurrences) {
		const sources = sortSources([...ungroupedReverts.values()]);
		const id = "revert-regression";
		const label = "Recurring merged-change reverts";
		classes.push({
			id,
			kind: "revert",
			label,
			occurrences: sources.length,
			fixLevel: "test",
			sources,
		});
		proposals.push({
			classId: id,
			label,
			kind: "revert",
			occurrences: sources.length,
			fixLevel: "test",
			recommendation:
				"Add pre-merge regression tests pinning the invariants broken by the reverted changes.",
			rationale:
				"Multiple merged changes required reverts; automated tests catch regressions before merge.",
			sources: sources.map(({ ref, title, url, mergedAt }) => ({
				ref,
				title,
				url,
				mergedAt,
			})),
		});
	}

	// 2. Emit qualifying taxonomy mistake classes (distinct changes >= minOccurrences).
	for (const category of MISTAKE_CATEGORIES) {
		const byRef = categorySources.get(category.id);
		if (!byRef || byRef.size < minOccurrences) continue;
		const sources = sortSources([...byRef.values()]);
		classes.push({
			id: category.id,
			kind: "review-comment",
			label: category.label,
			occurrences: sources.length,
			fixLevel: category.fixLevel,
			sources,
		});
		proposals.push({
			classId: category.id,
			label: category.label,
			kind: "review-comment",
			occurrences: sources.length,
			fixLevel: category.fixLevel,
			recommendation: category.recommendation,
			rationale: category.rationale,
			sources: sources.map(({ ref, title, url, mergedAt }) => ({
				ref,
				title,
				url,
				mergedAt,
			})),
		});
	}

	// 3. Emit qualifying token-overlap clusters for repo-specific recurring patterns.
	for (const entry of clusterUnmatchedComments(unmatched, minOccurrences)) {
		classes.push(entry.mistakeClass);
		proposals.push(entry.proposal);
	}

	const compareEntries = (
		left: {
			kind: "revert" | "review-comment";
			occurrences: number;
			fixLevel: RetroFixLevel;
			id: string;
		},
		right: {
			kind: "revert" | "review-comment";
			occurrences: number;
			fixLevel: RetroFixLevel;
			id: string;
		},
	): number => {
		if (left.kind !== right.kind) {
			return left.kind === "revert" ? -1 : 1;
		}
		if (left.occurrences !== right.occurrences) {
			return right.occurrences - left.occurrences;
		}
		if (FIX_LEVEL_RANK[left.fixLevel] !== FIX_LEVEL_RANK[right.fixLevel]) {
			return FIX_LEVEL_RANK[left.fixLevel] - FIX_LEVEL_RANK[right.fixLevel];
		}
		return left.id.localeCompare(right.id);
	};

	classes.sort(compareEntries);
	proposals.sort((left, right) =>
		compareEntries(
			{ ...left, id: left.classId },
			{ ...right, id: right.classId },
		),
	);

	return {
		ok: true,
		provider: parsed.provider,
		scanned: parsed.changes.length,
		revertsScanned: revertChanges.length,
		classes,
		proposals,
	};
}

function failClosed(error: unknown): RetroMineFailure {
	return {
		ok: false,
		error: error instanceof Error ? error.message : String(error),
		scanned: 0,
		revertsScanned: 0,
		classes: [],
		proposals: [],
	};
}

export async function runRetroMine(
	options: RunRetroMineOptions,
): Promise<RetroMineReport> {
	try {
		const repoRoot = resolve(options.repositoryRoot);
		if (!existsSync(repoRoot) || !statSync(repoRoot).isDirectory()) {
			return failClosed(`Repository root not found: ${options.repositoryRoot}`);
		}

		const requestedLimit = options.limit ?? DEFAULT_RECENT_MERGED_LIMIT;
		if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
			return failClosed("Limit must be a positive integer.");
		}
		const limit = Math.min(requestedLimit, MAX_RECENT_MERGED_LIMIT);

		let normalized: ForgeRecentMergedResult;
		if (options.inputPath !== undefined) {
			const rawText = readFileSync(resolve(options.inputPath), "utf8");
			let rawJson: unknown;
			try {
				rawJson = JSON.parse(rawText) as unknown;
			} catch {
				return failClosed("Normalized input file is not valid JSON.");
			}
			const parsed = ForgeRecentMergedResult.parse(rawJson);
			normalized = {
				...parsed,
				changes: parsed.changes.slice(0, limit),
			};
		} else {
			const manifestPath = options.manifestPath ?? defaultRuntimeManifestPath();
			const runtime = await loadRuntimeManifest(manifestPath);
			const result = await runForgeOperation({
				operation: "recent-merged",
				repositoryRoot: repoRoot,
				runtime,
				input: { limit },
			});
			normalized = ForgeRecentMergedResult.parse(result);
		}

		return mineMergedChanges(normalized, {
			factoryAuthors: options.factoryAuthors,
			minOccurrences: options.minOccurrences,
		});
	} catch (error) {
		return failClosed(error);
	}
}

export type RetroMineCliCommand =
	| { kind: "help" }
	| { kind: "usage"; message: string }
	| {
			kind: "mine";
			repositoryRoot: string;
			limit: number;
			inputPath?: string;
			manifestPath?: string;
	  };

const RETRO_MINE_USAGE =
	"usage: retro-mine.ts mine <repoRoot> [--limit 50] [--input <normalized-json>] [--manifest <runtime-manifest.json>]";

export function parseRetroMineCliArgs(
	argv: readonly string[],
): RetroMineCliCommand {
	if (isHelpRequest(argv)) {
		return { kind: "help" };
	}
	const [subcommand, repoRoot, ...rest] = argv;
	if (subcommand !== "mine" || !repoRoot || repoRoot.startsWith("-")) {
		return { kind: "usage", message: RETRO_MINE_USAGE };
	}
	let limit = DEFAULT_RECENT_MERGED_LIMIT;
	let inputPath: string | undefined;
	let manifestPath: string | undefined;

	for (let i = 0; i < rest.length; i += 1) {
		const arg = rest[i] as string;
		if (arg === "--limit") {
			const next = rest[i + 1];
			if (!next || !/^[1-9]\d*$/.test(next)) {
				return {
					kind: "usage",
					message: "--limit must be a positive integer.",
				};
			}
			limit = Math.min(Number(next), MAX_RECENT_MERGED_LIMIT);
			i += 1;
		} else if (arg === "--input") {
			const next = rest[i + 1];
			if (!next || next.startsWith("-")) {
				return { kind: "usage", message: "--input requires a file path." };
			}
			inputPath = next;
			i += 1;
		} else if (arg === "--manifest") {
			const next = rest[i + 1];
			if (!next || next.startsWith("-")) {
				return { kind: "usage", message: "--manifest requires a file path." };
			}
			manifestPath = next;
			i += 1;
		} else {
			return { kind: "usage", message: RETRO_MINE_USAGE };
		}
	}

	return {
		kind: "mine",
		repositoryRoot: repoRoot,
		limit,
		...(inputPath ? { inputPath } : {}),
		...(manifestPath ? { manifestPath } : {}),
	};
}

if (import.meta.main) {
	const command = parseRetroMineCliArgs(process.argv.slice(2));
	if (command.kind === "help") {
		console.log(
			[
				RETRO_MINE_USAGE,
				"",
				"Strictly read-only cold-start mining of recent merged changes and reverts.",
				`Defaults to --limit ${DEFAULT_RECENT_MERGED_LIMIT} (capped at ${MAX_RECENT_MERGED_LIMIT}).`,
			].join("\n"),
		);
		process.exit(0);
	}
	if (command.kind === "usage") {
		console.error(command.message);
		process.exit(2);
	}
	const report = await runRetroMine({
		repositoryRoot: command.repositoryRoot,
		limit: command.limit,
		inputPath: command.inputPath,
		manifestPath: command.manifestPath,
	});
	console.log(JSON.stringify(report, null, 2));
	if (!report.ok) {
		console.error(report.error);
		process.exit(1);
	}
	process.exit(0);
}
