#!/usr/bin/env bun
import {
	type GitHubDeps,
	GitHubHttpError,
	type GitHubTarget,
	PROTOCOL_VERSION,
	PROVIDER_ID,
	asBoolean,
	asNumber,
	asString,
	authorName,
	defaultGitHubDeps,
	envelopeInput,
	fail,
	githubCall,
	githubGet,
	githubGraphql,
	githubNumberFromRef,
	githubPaged,
	isRecord,
	repoUrl,
	requireApproved,
	requireText,
	resolveGitHubTarget,
	resolveGitHubToken,
	withGitHubContext,
	withQuery,
} from "./github-client";

export {
	parseGitHubOrigin,
	resolveGitHubToken,
	resolveGitHubTarget,
	githubNumberFromRef,
	defaultGitHubDeps,
} from "./github-client";
export type { GitHubDeps, GitHubRequest } from "./github-client";

export const GITHUB_FORGE_OPERATIONS = [
	"find",
	"read",
	"pipeline",
	"files",
	"diff",
	"commits",
	"discussions",
	"anchors",
	"approvals",
	"create",
	"set-draft",
	"note",
	"reply",
	"land",
	"resolve-thread",
	"recent-merged",
	"branch-protection",
] as const;
export type GitHubForgeOperation = (typeof GITHUB_FORGE_OPERATIONS)[number];

const FORBIDDEN_OPERATIONS = new Set([
	"merge",
	"close",
	"delete",
	"approve",
	"resolve",
]);

export interface GitHubAnchor {
	path: string;
	line: number;
	side?: "new" | "old";
}

export function isGitHubForgeOperation(
	value: string,
): value is GitHubForgeOperation {
	return (GITHUB_FORGE_OPERATIONS as readonly string[]).includes(value);
}

export function addedLineAnchors(
	changes: Array<{ new_path?: unknown; diff?: unknown }>,
): GitHubAnchor[] {
	const anchors: GitHubAnchor[] = [];
	for (const change of changes) {
		const path = asString(change.new_path);
		if (!path) continue;
		let line = 0;
		for (const raw of asString(change.diff)?.split("\n") ?? []) {
			if (raw.startsWith("@@")) {
				const match = raw.match(/\+(\d+)/);
				line = match?.[1] ? Number(match[1]) : 0;
				continue;
			}
			if (line === 0) continue;
			if (raw.startsWith("\\")) continue;
			if (raw.startsWith("+")) {
				anchors.push({ path, line });
				line += 1;
				continue;
			}
			if (raw.startsWith("-")) continue;
			line += 1;
		}
	}
	return anchors;
}

function countDiffLines(diff: string, prefix: "+" | "-"): number {
	const header = prefix === "+" ? "+++" : "---";
	return diff.split("\n").filter((line) => {
		return line.startsWith(prefix) && !line.startsWith(header);
	}).length;
}

function requiredString(raw: Record<string, unknown>, field: string): string {
	const value = asString(raw[field])?.trim();
	if (!value) fail(`GitHub change is missing ${field}.`);
	return value;
}

function pullState(raw: Record<string, unknown>): "open" | "closed" | "merged" {
	if (asBoolean(raw.merged) === true || asString(raw.merged_at)?.trim()) {
		return "merged";
	}
	const state = asString(raw.state)?.trim();
	if (state === "open") return "open";
	if (state === "closed") return "closed";
	fail("GitHub change is missing a state.");
}

function revisionsOf(raw: Record<string, unknown>): {
	head: string;
	base?: string;
	start?: string;
	merged?: string;
} {
	const head = isRecord(raw.head) ? asString(raw.head.sha)?.trim() : undefined;
	if (!head) fail("GitHub change is missing a head revision.");
	const base = isRecord(raw.base) ? asString(raw.base.sha)?.trim() : undefined;
	const merged = asString(raw.merge_commit_sha)?.trim();
	return {
		head,
		...(base ? { base, start: base } : {}),
		...(merged ? { merged } : {}),
	};
}

function mergeabilityEvidence(
	raw: Record<string, unknown>,
):
	| { available: false }
	| { available: true; conflicts: boolean; status: string } {
	const mergeable = asBoolean(raw.mergeable);
	const status = asString(raw.mergeable_state)?.trim();
	if (mergeable === undefined || mergeable === null || !status) {
		return { available: false };
	}
	return {
		available: true,
		conflicts: mergeable === false || status === "dirty",
		status,
	};
}

function branchName(raw: unknown, field: string): string {
	if (isRecord(raw)) {
		const name = asString(raw.ref)?.trim();
		if (name) return name;
	}
	fail(`GitHub change is missing ${field}.`);
}

export function normalizeChange(
	raw: unknown,
	requestedRef?: string,
	pipeline?: Record<string, unknown>,
): Record<string, unknown> {
	if (!isRecord(raw)) fail("GitHub change is malformed.");
	const number = raw.number;
	const ref =
		typeof number === "number" || typeof number === "string"
			? String(number)
			: undefined;
	if (!ref) fail("GitHub change is missing a pull request number.");
	const revisions = revisionsOf(raw);
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		ref: requestedRef ?? ref,
		state: pullState(raw),
		draft: asBoolean(raw.draft) === true,
		branches: {
			source: branchName(raw.head, "source branch"),
			target: branchName(raw.base, "target branch"),
		},
		title: requiredString(raw, "title"),
		description: asString(raw.body) ?? "",
		author: authorName(raw.user),
		url: requiredString(raw, "html_url"),
		...(asString(raw.created_at)
			? { createdAt: asString(raw.created_at) }
			: {}),
		revisions,
		pipeline: pipeline ?? { available: false },
		mergeability: mergeabilityEvidence(raw),
	};
}

function headRevisionOf(change: Record<string, unknown>): string {
	const revisions = isRecord(change.revisions) ? change.revisions : undefined;
	const head = asString(revisions?.head)?.trim();
	if (!head) fail("GitHub change is missing a head revision.");
	return head;
}

function evidenceEnvelope(
	change: Record<string, unknown>,
	extra: Record<string, unknown>,
): Record<string, unknown> {
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		ref: change.ref,
		headRevision: headRevisionOf(change),
		...extra,
	};
}

function receipt(options: {
	operation: GitHubForgeOperation;
	ref: string;
	noteId?: string;
	discussionId?: string;
	url?: string;
	draft?: boolean;
	mergedRevision?: string;
	queued?: true;
}): Record<string, unknown> {
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		operation: options.operation,
		ref: options.ref,
		...(options.queued ? { queued: true } : {}),
		...(options.noteId ? { noteId: options.noteId } : {}),
		...(options.discussionId ? { discussionId: options.discussionId } : {}),
		...(options.url ? { url: options.url } : {}),
		...(options.draft !== undefined ? { draft: options.draft } : {}),
		...(options.mergedRevision
			? { mergedRevision: options.mergedRevision }
			: {}),
	};
}

function fileStatus(status: string | undefined): string {
	if (status === "added") return "added";
	if (status === "removed") return "deleted";
	if (status === "renamed") return "renamed";
	return "modified";
}

function normalizeFiles(files: unknown[]): Record<string, unknown>[] {
	return files.map((entry) => {
		if (!isRecord(entry)) fail("GitHub file change is malformed.");
		const path = asString(entry.filename)?.trim();
		if (!path) fail("GitHub file change is missing a path.");
		const previous = asString(entry.previous_filename)?.trim();
		const status = fileStatus(asString(entry.status)?.trim());
		return {
			path,
			...(status === "renamed" && previous && previous !== path
				? { previousPath: previous }
				: {}),
			status,
			additions:
				asNumber(entry.additions) ??
				countDiffLines(asString(entry.patch) ?? "", "+"),
			deletions:
				asNumber(entry.deletions) ??
				countDiffLines(asString(entry.patch) ?? "", "-"),
		};
	});
}

function unifiedDiff(files: unknown[]): string {
	return files
		.map((entry) => {
			if (!isRecord(entry)) fail("GitHub diff is malformed.");
			const path = asString(entry.filename)?.trim() || "unknown";
			const diff = asString(entry.patch) ?? "";
			return `=== ${path} ===\n${diff}`.trimEnd();
		})
		.join("\n");
}

function assertCompleteDiff(
	pull: Record<string, unknown>,
	files: unknown[],
): void {
	const expected = asNumber(pull.changed_files);
	if (expected !== undefined && files.length < expected) {
		fail(
			"GitHub reports this diff is truncated. Review it in the UI or split the change; do not review a partial diff.",
		);
	}
	for (const entry of files) {
		if (!isRecord(entry)) fail("GitHub file change is malformed.");
		const additions = asNumber(entry.additions) ?? 0;
		const deletions = asNumber(entry.deletions) ?? 0;
		const changes = asNumber(entry.changes) ?? additions + deletions;
		const patch = asString(entry.patch);
		if (
			(additions > 0 || deletions > 0 || changes > 0) &&
			patch === undefined
		) {
			fail(
				"GitHub reports this diff is truncated. Review it in the UI or split the change; do not review a partial diff.",
			);
		}
	}
}

async function loadPull(
	deps: GitHubDeps,
	token: string,
	target: GitHubTarget,
	number: string,
	requestedRef = number,
): Promise<{
	raw: Record<string, unknown>;
	change: Record<string, unknown>;
}> {
	const raw = await githubGet(deps, token, repoUrl(target, `/pulls/${number}`));
	if (!isRecord(raw)) fail("GitHub pull request is malformed.");
	const pipeline = await loadPipeline(
		deps,
		token,
		target,
		revisionsOf(raw).head,
	);
	return {
		raw,
		change: normalizeChange(raw, requestedRef, pipeline),
	};
}

async function loadPipeline(
	deps: GitHubDeps,
	token: string,
	target: GitHubTarget,
	head: string,
): Promise<Record<string, unknown>> {
	const encoded = encodeURIComponent(head);
	const combined = await githubGet(
		deps,
		token,
		repoUrl(target, `/commits/${encoded}/status`),
	);
	if (isRecord(combined) && (asNumber(combined.total_count) ?? 0) > 0) {
		const status = asString(combined.state)?.trim();
		const revision = asString(combined.sha)?.trim() || head;
		if (!status)
			fail("GitHub pipeline evidence is missing status or revision.");
		const url = firstStatusUrl(combined);
		return {
			available: true,
			status,
			revision,
			current: revision === head,
			...(url ? { url } : {}),
		};
	}
	const checks = await githubGet(
		deps,
		token,
		repoUrl(target, `/commits/${encoded}/check-runs`),
	);
	if (isRecord(checks) && (asNumber(checks.total_count) ?? 0) > 0) {
		const runs = Array.isArray(checks.check_runs) ? checks.check_runs : [];
		const aggregate = aggregateCheckRuns(runs, head);
		return {
			available: true,
			status: aggregate.status,
			revision: head,
			current: true,
			...(aggregate.url ? { url: aggregate.url } : {}),
		};
	}
	return { available: false };
}

export function aggregateCheckRuns(
	raw: unknown[],
	revision: string,
): { status: "success" | "pending" | "failure"; url?: string } {
	const runs = raw.filter(isRecord);
	if (runs.length === 0) fail("GitHub check-runs response is malformed.");
	const failure = new Set([
		"failure",
		"cancelled",
		"timed_out",
		"action_required",
		"startup_failure",
		"stale",
	]);
	const success = new Set(["success", "neutral", "skipped"]);
	let pending = false;
	let firstUrl: string | undefined;
	for (const run of runs) {
		const head = asString(run.head_sha)?.trim();
		if (head && head !== revision) {
			fail("GitHub returned check evidence for a different revision.");
		}
		firstUrl ||= asString(run.html_url)?.trim();
		const status = asString(run.status)?.trim();
		const conclusion = asString(run.conclusion)?.trim();
		if (conclusion && failure.has(conclusion)) {
			return { status: "failure", ...(firstUrl ? { url: firstUrl } : {}) };
		}
		if (
			status !== "completed" ||
			!conclusion ||
			(!success.has(conclusion) && !failure.has(conclusion))
		) {
			pending = true;
		}
	}
	return {
		status: pending ? "pending" : "success",
		...(firstUrl ? { url: firstUrl } : {}),
	};
}

function firstStatusUrl(combined: Record<string, unknown>): string | undefined {
	if (!Array.isArray(combined.statuses)) return undefined;
	for (const status of combined.statuses) {
		if (!isRecord(status)) continue;
		const url =
			asString(status.target_url)?.trim() || asString(status.url)?.trim();
		if (url) return url;
	}
	return undefined;
}

async function loadFiles(
	deps: GitHubDeps,
	token: string,
	target: GitHubTarget,
	number: string,
	rawPull: Record<string, unknown>,
): Promise<unknown[]> {
	const files = await githubPaged(
		deps,
		token,
		repoUrl(target, `/pulls/${number}/files`),
	);
	assertCompleteDiff(rawPull, files);
	return files;
}

function normalizeCommits(raw: unknown[]): Record<string, unknown>[] {
	return raw.map((entry) => {
		if (!isRecord(entry)) fail("GitHub commit is malformed.");
		const sha = asString(entry.sha)?.trim();
		if (!sha) fail("GitHub commit is missing a revision.");
		const commit = isRecord(entry.commit) ? entry.commit : undefined;
		const message = asString(commit?.message)?.trim() ?? "";
		const title = message.split("\n")[0]?.trim() || "(untitled commit)";
		const author =
			asString(
				isRecord(commit?.author) ? commit.author.name : undefined,
			)?.trim() || authorName(entry.author ?? commit?.author);
		return { sha, title, author };
	});
}

function discussionSide(side: string | undefined): "new" | "old" | undefined {
	if (side === "LEFT") return "old";
	if (side === "RIGHT") return "new";
	return undefined;
}

function reviewCommentAnchor(
	note: Record<string, unknown>,
): GitHubAnchor | undefined {
	const path = asString(note.path)?.trim();
	const line = asNumber(note.line) ?? asNumber(note.original_line);
	if (!path || line === undefined) return undefined;
	const side = discussionSide(asString(note.side)?.trim());
	return { path, line, ...(side ? { side } : {}) };
}

function numericId(raw: unknown): string | undefined {
	if (typeof raw === "number" || typeof raw === "string") {
		const value = String(raw).trim();
		return value.length > 0 ? value : undefined;
	}
	return undefined;
}

function normalizeDiscussions(
	issueComments: unknown[],
	reviewComments: unknown[],
): Record<string, unknown>[] {
	const discussions: Record<string, unknown>[] = [];
	for (const entry of issueComments) {
		if (!isRecord(entry)) fail("GitHub discussion is malformed.");
		const id = numericId(entry.id);
		if (!id) fail("GitHub discussion is missing an id.");
		discussions.push({
			id: `issue-comment:${id}`,
			resolved: false,
			notes: [normalizeNote(entry)],
		});
	}
	const threads = new Map<string, Record<string, unknown>[]>();
	const order: string[] = [];
	for (const entry of reviewComments) {
		if (!isRecord(entry)) fail("GitHub discussion is malformed.");
		const id = numericId(entry.id);
		if (!id) fail("GitHub discussion is missing an id.");
		const root = numericId(entry.in_reply_to_id) ?? id;
		if (!threads.has(root)) {
			threads.set(root, []);
			order.push(root);
		}
		threads.get(root)?.push(normalizeNote(entry, reviewCommentAnchor(entry)));
	}
	for (const root of order) {
		discussions.push({
			id: root,
			resolved: false,
			notes: threads.get(root) ?? [],
		});
	}
	return discussions;
}

function timestamp(raw: unknown): string | undefined {
	const value = asString(raw)?.trim();
	return value && !Number.isNaN(Date.parse(value)) ? value : undefined;
}

function loginOf(raw: unknown): string | undefined {
	return isRecord(raw) ? asString(raw.login)?.trim() || undefined : undefined;
}

// Undefined when an event the settle check needs has no actor or time, so a
// partial timeline never reads as a complete one.
export function reviewEventsFromTimeline(
	timeline: unknown[],
): Record<string, unknown>[] | undefined {
	const events: Record<string, unknown>[] = [];
	for (const entry of timeline) {
		if (!isRecord(entry)) return undefined;
		const name = asString(entry.event);
		let kind: string | undefined;
		let actor: string | undefined;
		let at: string | undefined;
		if (name === "ready_for_review" || name === "convert_to_draft") {
			kind = name === "ready_for_review" ? "ready" : "draft";
			actor = loginOf(entry.actor);
			at = timestamp(entry.created_at);
		} else if (
			name === "reviewed" &&
			asString(entry.state)?.toLowerCase() === "approved"
		) {
			kind = "approved";
			actor = loginOf(entry.user);
			at = timestamp(entry.submitted_at);
		} else if (name === "head_ref_force_pushed") {
			kind = "pushed";
			actor = loginOf(entry.actor);
			at = timestamp(entry.created_at);
		} else if (name === "committed") {
			kind = "pushed";
			actor = isRecord(entry.author)
				? asString(entry.author.name)?.trim()
				: undefined;
			at = isRecord(entry.committer)
				? timestamp(entry.committer.date)
				: undefined;
		} else if (
			name === "added_to_merge_queue" ||
			name === "auto_merge_enabled"
		) {
			kind = "queued";
			actor = loginOf(entry.actor);
			at = timestamp(entry.created_at);
		} else {
			continue;
		}
		if (!actor || !at) return undefined;
		events.push({ kind, actor, at });
	}
	return events.sort((left, right) =>
		String(left.at).localeCompare(String(right.at)),
	);
}

function normalizeNote(
	note: Record<string, unknown>,
	anchor?: GitHubAnchor,
): Record<string, unknown> {
	const id = numericId(note.id);
	if (!id) fail("GitHub discussion note is missing an id.");
	const createdAt = timestamp(note.created_at);
	return {
		id,
		author: authorName(note.user),
		body: asString(note.body) ?? "",
		system: false,
		resolved: false,
		...(anchor ? { anchor } : {}),
		...(createdAt ? { createdAt } : {}),
	};
}

function parseAnchor(raw: unknown): GitHubAnchor | undefined {
	if (!isRecord(raw)) return undefined;
	const path = asString(raw.path)?.trim();
	const line = asNumber(raw.line);
	if (!path || line === undefined || line < 1 || !Number.isInteger(line)) {
		fail("Inline note anchor must include a file path and line number.");
	}
	return { path, line };
}

function noteIdOf(raw: unknown): string | undefined {
	if (!isRecord(raw)) return undefined;
	return numericId(raw.id);
}

function noteUrlOf(raw: unknown, fallback?: string): string | undefined {
	if (isRecord(raw)) {
		const direct = asString(raw.html_url)?.trim();
		if (direct) return direct;
	}
	return fallback;
}

async function handleFind(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	const sourceBranch = requireText(input, "sourceBranch");
	const state = asString(input.state)?.trim() || "open";
	const listed = await githubPaged(
		deps,
		token,
		withQuery(repoUrl(target, "/pulls"), {
			head: `${target.owner}:${sourceBranch}`,
			state,
		}),
	);
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		changes: listed.map((entry) => normalizeChange(entry)),
	};
}

async function handleRead(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	const ref = requireText(input, "ref");
	const number = githubNumberFromRef(ref);
	return (await loadPull(deps, token, target, number, ref)).change;
}

async function handlePipeline(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	const revision = requireText(input, "revision");
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		revision,
		pipeline: await loadPipeline(deps, token, target, revision).then(
			(evidence) => {
				if (evidence.available !== true) return evidence;
				const { current: _, ...pipeline } = evidence;
				return pipeline;
			},
		),
	};
}

async function handleFiles(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	const ref = requireText(input, "ref");
	const number = githubNumberFromRef(ref);
	const loaded = await loadPull(deps, token, target, number, ref);
	const files = await loadFiles(deps, token, target, number, loaded.raw);
	return evidenceEnvelope(loaded.change, { files: normalizeFiles(files) });
}

async function handleDiff(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	const ref = requireText(input, "ref");
	const number = githubNumberFromRef(ref);
	const loaded = await loadPull(deps, token, target, number, ref);
	const files = await loadFiles(deps, token, target, number, loaded.raw);
	return evidenceEnvelope(loaded.change, {
		unifiedDiff: unifiedDiff(files),
		complete: true,
	});
}

async function handleCommits(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	const ref = requireText(input, "ref");
	const number = githubNumberFromRef(ref);
	const loaded = await loadPull(deps, token, target, number, ref);
	const commits = await githubPaged(
		deps,
		token,
		repoUrl(target, `/pulls/${number}/commits`),
	);
	return evidenceEnvelope(loaded.change, {
		commits: normalizeCommits(commits),
	});
}

async function handleDiscussions(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	const ref = requireText(input, "ref");
	const number = githubNumberFromRef(ref);
	const loaded = await loadPull(deps, token, target, number, ref);
	const issueComments = await githubPaged(
		deps,
		token,
		repoUrl(target, `/issues/${number}/comments`),
	);
	const reviewComments = await githubPaged(
		deps,
		token,
		repoUrl(target, `/pulls/${number}/comments`),
	);
	let events: Record<string, unknown>[] | undefined;
	try {
		events = reviewEventsFromTimeline(
			await githubPaged(
				deps,
				token,
				repoUrl(target, `/issues/${number}/timeline`),
			),
		);
	} catch {
		events = undefined;
	}
	return evidenceEnvelope(loaded.change, {
		discussions: normalizeDiscussions(issueComments, reviewComments),
		...(events ? { events } : {}),
	});
}

async function handleAnchors(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	const ref = requireText(input, "ref");
	const number = githubNumberFromRef(ref);
	const loaded = await loadPull(deps, token, target, number, ref);
	const files = await loadFiles(deps, token, target, number, loaded.raw);
	return evidenceEnvelope(loaded.change, {
		anchors: addedLineAnchors(
			files.filter(isRecord).map((entry) => ({
				new_path: entry.filename,
				diff: entry.patch,
			})),
		),
	});
}

export function approvalEvidence(reviews: unknown[]): Record<string, unknown> {
	const latest = new Map<string, string>();
	for (const review of reviews) {
		if (!isRecord(review) || !isRecord(review.user)) continue;
		const login = asString(review.user.login)?.trim();
		const state = asString(review.state)?.trim();
		if (!login || !state) continue;
		if (
			state !== "APPROVED" &&
			state !== "CHANGES_REQUESTED" &&
			state !== "DISMISSED"
		) {
			continue;
		}
		latest.set(login, state);
	}
	const approvedBy = [...latest]
		.filter(([, state]) => state === "APPROVED")
		.map(([login]) => login);
	const changesRequested = [...latest.values()].includes("CHANGES_REQUESTED");
	return {
		available: true,
		approvedBy,
		rulesMet: approvedBy.length > 0 && !changesRequested,
	};
}

async function handleApprovals(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	const ref = requireText(input, "ref");
	const number = githubNumberFromRef(ref);
	const loaded = await loadPull(deps, token, target, number, ref);
	const reviews = await githubPaged(
		deps,
		token,
		repoUrl(target, `/pulls/${number}/reviews`),
	);
	return evidenceEnvelope(loaded.change, {
		approval: approvalEvidence(reviews),
	});
}

async function handleLand(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	requireApproved(input);
	const ref = requireText(input, "ref");
	const headRevision = requireText(input, "headRevision");
	const number = githubNumberFromRef(ref);
	const loaded = await loadPull(deps, token, target, number, ref);
	if (headRevisionOf(loaded.change) !== headRevision) {
		fail("The change has new commits; it was not landed.");
	}
	const merged = await githubCall(
		deps,
		token,
		"PUT",
		repoUrl(target, `/pulls/${number}/merge`),
		{ sha: headRevision, merge_method: "squash" },
	);
	if (
		isRecord(merged) &&
		merged.merged !== true &&
		(merged.queued === true || merged.added_to_merge_queue === true)
	) {
		return receipt({
			operation: "land",
			ref,
			url: asString(loaded.change.url),
			queued: true,
		});
	}
	if (!isRecord(merged) || merged.merged !== true) {
		fail("GitHub did not merge the change.");
	}
	const mergedRevision = asString(merged.sha)?.trim();
	if (!mergedRevision) fail("GitHub did not report the merged commit.");
	return receipt({
		operation: "land",
		ref,
		url: asString(loaded.change.url),
		mergedRevision,
	});
}

const REVIEW_THREADS_QUERY = `query ReviewThreads($owner: String!, $name: String!, $number: Int!, $after: String) {
	repository(owner: $owner, name: $name) {
		pullRequest(number: $number) {
			reviewThreads(first: 100, after: $after) {
				pageInfo {
					hasNextPage
					endCursor
				}
				nodes {
					id
					isResolved
					comments(first: 1) {
						nodes {
							databaseId
						}
					}
				}
			}
		}
	}
}`;

const RESOLVE_REVIEW_THREAD_MUTATION = `mutation ResolveReviewThread($threadId: ID!) {
	resolveReviewThread(input: { threadId: $threadId }) {
		thread {
			id
			isResolved
		}
	}
}`;

async function findReviewThread(
	deps: GitHubDeps,
	token: string,
	target: GitHubTarget,
	number: string,
	rootCommentId: string,
): Promise<{ id: string; isResolved: boolean }> {
	const [owner, name] = target.repository.split("/");
	let after: string | undefined;
	for (;;) {
		const data = await githubGraphql(
			deps,
			token,
			target,
			REVIEW_THREADS_QUERY,
			{
				owner,
				name,
				number: Number(number),
				...(after ? { after } : {}),
			},
		);
		const repository = isRecord(data.repository) ? data.repository : undefined;
		const pull = isRecord(repository?.pullRequest)
			? repository.pullRequest
			: undefined;
		const threads = isRecord(pull?.reviewThreads)
			? pull.reviewThreads
			: undefined;
		if (!threads || !Array.isArray(threads.nodes)) {
			fail("GitHub did not return the pull request's review threads.");
		}
		for (const node of threads.nodes) {
			if (!isRecord(node)) continue;
			const comments = isRecord(node.comments) ? node.comments.nodes : [];
			const first = Array.isArray(comments) ? comments[0] : undefined;
			if (isRecord(first) && numericId(first.databaseId) === rootCommentId) {
				const id = asString(node.id)?.trim();
				const isResolved = asBoolean(node.isResolved);
				if (!id || isResolved === undefined) {
					fail("GitHub review thread is malformed.");
				}
				return { id, isResolved };
			}
		}
		const page = isRecord(threads.pageInfo) ? threads.pageInfo : undefined;
		const cursor = asString(page?.endCursor);
		if (page?.hasNextPage !== true || !cursor) break;
		after = cursor;
	}
	fail("GitHub has no review thread with that discussion id.");
}

// Only forge-provider.ts resolve-thread calls this, after its gate holds.
async function handleResolveThread(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	requireApproved(input);
	const ref = requireText(input, "ref");
	const headRevision = requireText(input, "headRevision");
	const number = githubNumberFromRef(ref);
	const discussionRef = requireText(input, "discussionId");
	if (!/^[1-9]\d*$/.test(discussionRef)) {
		fail("discussionId must be a positive integer review comment id.");
	}
	const loaded = await loadPull(deps, token, target, number, ref);
	if (headRevisionOf(loaded.change) !== headRevision) {
		fail("The change has new commits; the thread was not resolved.");
	}
	const thread = await findReviewThread(
		deps,
		token,
		target,
		number,
		discussionRef,
	);
	if (thread.isResolved) fail("The review thread is already resolved.");
	const data = await githubGraphql(
		deps,
		token,
		target,
		RESOLVE_REVIEW_THREAD_MUTATION,
		{ threadId: thread.id },
	);
	const payload = isRecord(data.resolveReviewThread)
		? data.resolveReviewThread
		: undefined;
	const resolved = isRecord(payload?.thread) ? payload.thread : undefined;
	if (asString(resolved?.id) !== thread.id || resolved?.isResolved !== true) {
		fail("GitHub did not resolve the review thread.");
	}
	return receipt({
		operation: "resolve-thread",
		ref,
		discussionId: discussionRef,
		url: asString(loaded.change.url),
	});
}

async function handleCreate(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	requireApproved(input);
	const draft = asBoolean(input.draft);
	if (draft === undefined) {
		fail("GitHub change creation requires a draft boolean.");
	}
	const created = await githubCall(
		deps,
		token,
		"POST",
		repoUrl(target, "/pulls"),
		{
			title: requireText(input, "title"),
			head: requireText(input, "sourceBranch"),
			base: requireText(input, "targetBranch"),
			body: asString(input.description) ?? "",
			draft,
		},
	);
	const change = normalizeChange(created);
	return receipt({
		operation: "create",
		ref: String(change.ref),
		url: asString(change.url),
	});
}

const MARK_PULL_REQUEST_READY_MUTATION = `mutation MarkPullRequestReadyForReview($pullRequestId: ID!) {
	markPullRequestReadyForReview(input: { pullRequestId: $pullRequestId }) {
		pullRequest {
			isDraft
			url
		}
	}
}`;

const CONVERT_PULL_REQUEST_TO_DRAFT_MUTATION = `mutation ConvertPullRequestToDraft($pullRequestId: ID!) {
	convertPullRequestToDraft(input: { pullRequestId: $pullRequestId }) {
		pullRequest {
			isDraft
			url
		}
	}
}`;

async function handleSetDraft(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	requireApproved(input);
	const ref = requireText(input, "ref");
	const number = githubNumberFromRef(ref);
	const draft = asBoolean(input.draft);
	if (draft === undefined) fail("set-draft requires a draft boolean.");
	const raw = await githubGet(deps, token, repoUrl(target, `/pulls/${number}`));
	if (!isRecord(raw)) fail("GitHub pull request is malformed.");
	const pullRequestId = asString(raw.node_id)?.trim();
	if (!pullRequestId) fail("GitHub pull request is missing a node_id.");
	const mutation = draft
		? CONVERT_PULL_REQUEST_TO_DRAFT_MUTATION
		: MARK_PULL_REQUEST_READY_MUTATION;
	const field = draft
		? "convertPullRequestToDraft"
		: "markPullRequestReadyForReview";
	const data = await githubGraphql(deps, token, target, mutation, {
		pullRequestId,
	});
	const payload = data[field];
	const pullRequest = isRecord(payload) ? payload.pullRequest : undefined;
	if (!isRecord(pullRequest)) {
		fail("GitHub did not update the pull request draft state.");
	}
	const updatedDraft = asBoolean(pullRequest.isDraft);
	if (updatedDraft === undefined) {
		fail("GitHub did not report the pull request draft state.");
	}
	if (updatedDraft !== draft) {
		fail(
			draft
				? "GitHub did not convert the pull request to draft."
				: "GitHub did not mark the pull request ready for review.",
		);
	}
	return receipt({
		operation: "set-draft",
		ref,
		url: asString(pullRequest.url)?.trim() || asString(raw.html_url)?.trim(),
		draft: updatedDraft,
	});
}

async function handleNote(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	requireApproved(input);
	const ref = requireText(input, "ref");
	const number = githubNumberFromRef(ref);
	const bodyText = requireText(input, "body");
	const anchor = parseAnchor(input.anchor);
	if (anchor) {
		const loaded = await loadPull(deps, token, target, number, ref);
		const files = await loadFiles(deps, token, target, number, loaded.raw);
		const valid = addedLineAnchors(
			files.filter(isRecord).map((entry) => ({
				new_path: entry.filename,
				diff: entry.patch,
			})),
		);
		if (
			!valid.some(
				(item) => item.path === anchor.path && item.line === anchor.line,
			)
		) {
			fail(
				`${anchor.path}:${anchor.line} is not an added line in this change.`,
			);
		}
		const created = await githubCall(
			deps,
			token,
			"POST",
			repoUrl(target, `/pulls/${number}/comments`),
			{
				body: bodyText,
				commit_id: headRevisionOf(loaded.change),
				path: anchor.path,
				line: anchor.line,
				side: "RIGHT",
			},
		);
		return receipt({
			operation: "note",
			ref,
			noteId: noteIdOf(created),
			discussionId: noteIdOf(created),
			url: noteUrlOf(created, asString(loaded.change.url)),
		});
	}
	const created = await githubCall(
		deps,
		token,
		"POST",
		repoUrl(target, `/issues/${number}/comments`),
		{ body: bodyText },
	);
	return receipt({
		operation: "note",
		ref,
		noteId: noteIdOf(created),
		url: noteUrlOf(created),
	});
}

async function handleReply(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	requireApproved(input);
	const ref = requireText(input, "ref");
	const number = githubNumberFromRef(ref);
	const discussionRef = requireText(input, "discussionId");
	if (discussionRef.startsWith("issue-comment:")) {
		fail("GitHub issue comments are not review threads.");
	}
	const replyTo = Number(discussionRef);
	if (!/^[1-9]\d*$/.test(discussionRef) || !Number.isSafeInteger(replyTo)) {
		fail("discussionId must be a positive integer review comment id.");
	}
	const created = await githubCall(
		deps,
		token,
		"POST",
		repoUrl(target, `/pulls/${number}/comments`),
		{
			body: requireText(input, "body"),
			in_reply_to: replyTo,
		},
	);
	return receipt({
		operation: "reply",
		ref,
		noteId: noteIdOf(created),
		discussionId: discussionRef,
		url: noteUrlOf(created),
	});
}

const RECENT_MERGED_DEFAULT_LIMIT = 50;
const RECENT_MERGED_MAX_LIMIT = 100;

function parseRecentMergedLimit(raw: unknown): number {
	if (raw === undefined) return RECENT_MERGED_DEFAULT_LIMIT;
	if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) {
		fail("recent-merged limit must be a positive integer.");
	}
	return Math.min(raw, RECENT_MERGED_MAX_LIMIT);
}

function isRevertChangeRecord(
	title: string,
	labels: readonly string[],
): boolean {
	if (
		/^\s*(?:revert(?:\s*[:("'-]|\s+branch\b|\s+merge\b|\s+pr\b|\s+mr\b|\s+#|\s+!|\s+["'])|rollback\b|back\s*out\b)/i.test(
			title,
		) ||
		/\brevert\s+["'`]/i.test(title)
	) {
		return true;
	}
	return labels.some((label) => /^(?:revert|rollback)$/i.test(label.trim()));
}

function extractLabels(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const labels: string[] = [];
	for (const entry of raw) {
		if (typeof entry === "string" && entry.trim()) {
			labels.push(entry.trim());
		} else if (isRecord(entry)) {
			const name = asString(entry.name)?.trim();
			if (name) labels.push(name);
		}
	}
	return labels;
}

function safeNoteAuthor(raw: unknown): string {
	try {
		return authorName(raw);
	} catch {
		return "ghost";
	}
}

function normalizeRecentMergedNotes(
	issueComments: unknown[],
	reviewComments: unknown[],
): Array<Record<string, unknown>> {
	const notes: Array<Record<string, unknown>> = [];
	for (const entry of [...issueComments, ...reviewComments]) {
		if (!isRecord(entry)) fail("GitHub discussion note is malformed.");
		const createdAt = timestamp(entry.created_at);
		notes.push({
			author: safeNoteAuthor(entry.user),
			body: asString(entry.body) ?? "",
			...(createdAt ? { createdAt } : {}),
		});
	}
	return notes.sort((left, right) => {
		const leftTime = asString(left.createdAt) ?? "";
		const rightTime = asString(right.createdAt) ?? "";
		return leftTime.localeCompare(rightTime);
	});
}

async function handleRecentMerged(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const { input, target, token } = await withGitHubContext(envelope, deps);
	const limit = parseRecentMergedLimit(input.limit);
	const perPage = deps.perPage ?? 100;
	const maxPages = deps.maxPages ?? 50;
	const mergedRaw: Record<string, unknown>[] = [];
	for (let page = 1; page <= maxPages && mergedRaw.length < limit; page += 1) {
		const body = await githubGet(
			deps,
			token,
			withQuery(repoUrl(target, "/pulls"), {
				state: "closed",
				sort: "updated",
				direction: "desc",
				per_page: String(perPage),
				page: String(page),
			}),
		);
		if (!Array.isArray(body)) {
			fail("GitHub listing was not an array.");
		}
		for (const entry of body) {
			if (!isRecord(entry)) fail("GitHub pull request is malformed.");
			if (!timestamp(entry.merged_at)) continue;
			mergedRaw.push(entry);
			if (mergedRaw.length >= limit) break;
		}
		if (body.length < perPage) break;
	}
	mergedRaw.sort(
		(left, right) =>
			Date.parse(String(right.merged_at)) - Date.parse(String(left.merged_at)),
	);
	const selected = mergedRaw.slice(0, limit);
	const changes: Record<string, unknown>[] = [];
	for (const entry of selected) {
		const number = numericId(entry.number);
		if (!number) fail("GitHub change is missing a pull request number.");
		const title = requiredString(entry, "title");
		const url = requiredString(entry, "html_url");
		const mergedAt = timestamp(entry.merged_at);
		if (!mergedAt) fail("GitHub merged change is missing merged_at.");
		const labels = extractLabels(entry.labels);
		const issueComments = await githubPaged(
			deps,
			token,
			repoUrl(target, `/issues/${number}/comments`),
		);
		const reviewComments = await githubPaged(
			deps,
			token,
			repoUrl(target, `/pulls/${number}/comments`),
		);
		changes.push({
			ref: number,
			title,
			description: asString(entry.body) ?? "",
			url,
			mergedAt,
			isRevert: isRevertChangeRecord(title, labels),
			labels,
			notes: normalizeRecentMergedNotes(issueComments, reviewComments),
		});
	}
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		changes,
	};
}

function inaccessibleGitHubProtection(
	branch: string,
	note: string,
): Record<string, unknown> {
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		branch,
		accessible: false,
		protected: false,
		directPushRestricted: null,
		forcePushBlocked: null,
		requiresReview: null,
		requiresChecks: null,
		note,
	};
}

function githubErrorStatus(error: unknown): number | undefined {
	if (error instanceof GitHubHttpError) return error.status;
	if (error instanceof Error) {
		const match = error.message.match(/\bHTTP\s+(\d{3})\b/i);
		if (match?.[1]) return Number(match[1]);
		if (/authentication failed|forbidden/i.test(error.message)) return 403;
		if (/not found|not protected/i.test(error.message)) return 404;
	}
	return undefined;
}

function normalizeGitHubClassicProtection(
	branch: string,
	raw: Record<string, unknown>,
): Record<string, unknown> {
	const reviews = isRecord(raw.required_pull_request_reviews)
		? raw.required_pull_request_reviews
		: undefined;
	const reviewCount = asNumber(reviews?.required_approving_review_count);
	const requiresReview = Boolean(
		reviews &&
			(reviewCount === undefined ||
				reviewCount > 0 ||
				asBoolean(reviews.require_code_owner_reviews) === true),
	);
	const checks = isRecord(raw.required_status_checks)
		? raw.required_status_checks
		: undefined;
	const contexts = Array.isArray(checks?.contexts) ? checks.contexts : [];
	const checkList = Array.isArray(checks?.checks) ? checks.checks : [];
	const requiresChecks = contexts.length > 0 || checkList.length > 0;
	const allowForce = isRecord(raw.allow_force_pushes)
		? asBoolean(raw.allow_force_pushes.enabled)
		: asBoolean(raw.allow_force_pushes);
	const forcePushBlocked = allowForce !== true;
	const lockBranch = isRecord(raw.lock_branch)
		? asBoolean(raw.lock_branch.enabled) === true
		: false;
	const directPushRestricted =
		lockBranch || Boolean(raw.restrictions) || requiresReview;
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		branch,
		accessible: true,
		protected: true,
		directPushRestricted,
		forcePushBlocked,
		requiresReview,
		requiresChecks,
	};
}

function normalizeGitHubRulesetProtection(
	branch: string,
	rules: Record<string, unknown>[],
): Record<string, unknown> {
	let directPushRestricted = false;
	let forcePushBlocked = false;
	let requiresReview = false;
	let requiresChecks = false;
	for (const rule of rules) {
		const type = asString(rule.type)?.trim();
		const params = isRecord(rule.parameters) ? rule.parameters : undefined;
		if (type === "non_fast_forward") {
			forcePushBlocked = true;
		} else if (type === "update") {
			directPushRestricted = true;
			forcePushBlocked = true;
		} else if (type === "pull_request") {
			directPushRestricted = true;
			const count = asNumber(params?.required_approving_review_count);
			const codeOwners = asBoolean(params?.require_code_owner_review) === true;
			if (count === undefined || count > 0 || codeOwners) {
				requiresReview = true;
			}
		} else if (type === "required_status_checks") {
			const list = Array.isArray(params?.required_status_checks)
				? params.required_status_checks
				: [];
			if (list.length > 0) requiresChecks = true;
		} else if (type === "workflows" || type === "merge_queue") {
			requiresChecks = true;
		}
	}
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		branch,
		accessible: true,
		protected: true,
		directPushRestricted,
		forcePushBlocked,
		requiresReview,
		requiresChecks,
	};
}

async function readGitHubRulesets(
	deps: GitHubDeps,
	token: string,
	target: GitHubTarget,
	branch: string,
): Promise<{ ok: true; rules: Record<string, unknown>[] } | { ok: false }> {
	try {
		const raw = await githubGet(
			deps,
			token,
			repoUrl(target, `/rules/branches/${encodeURIComponent(branch)}`),
		);
		if (!Array.isArray(raw)) return { ok: false };
		return { ok: true, rules: raw.filter(isRecord) };
	} catch {
		return { ok: false };
	}
}

async function handleBranchProtection(
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	const parsed = envelopeInput(envelope);
	const repositoryRoot =
		parsed.repositoryRoot || (deps.cwd ? deps.cwd() : process.cwd());
	const requestedBranch = asString(parsed.input.branch)?.trim();
	const fallbackBranch = requestedBranch || "main";

	let token: string;
	let target: GitHubTarget;
	try {
		token = await resolveGitHubToken(deps);
		target = await resolveGitHubTarget(repositoryRoot, deps);
	} catch {
		return inaccessibleGitHubProtection(
			fallbackBranch,
			"GitHub credentials or repository target are not configured; unable to query default-branch protection.",
		);
	}

	let branch = requestedBranch;
	if (!branch) {
		try {
			const repo = await githubGet(deps, token, repoUrl(target, ""));
			if (isRecord(repo)) {
				branch = asString(repo.default_branch)?.trim();
			}
		} catch (error) {
			const status = githubErrorStatus(error);
			return inaccessibleGitHubProtection(
				fallbackBranch,
				status === 401 || status === 403 || status === 404
					? `GitHub token scope or plan cannot read repository metadata for '${fallbackBranch}' (HTTP ${status}).`
					: `Unable to read GitHub repository metadata for '${fallbackBranch}'.`,
			);
		}
		branch = branch || "main";
	}

	let branchProtectedFlag: boolean | undefined;
	try {
		const branchInfo = await githubGet(
			deps,
			token,
			repoUrl(target, `/branches/${encodeURIComponent(branch)}`),
		);
		if (isRecord(branchInfo)) {
			branchProtectedFlag = asBoolean(branchInfo.protected);
		}
	} catch (error) {
		const status = githubErrorStatus(error);
		return inaccessibleGitHubProtection(
			branch,
			status === 401 || status === 403 || status === 404
				? `GitHub token scope or plan cannot read branch '${branch}' (HTTP ${status}).`
				: `Unable to read GitHub branch '${branch}'.`,
		);
	}

	if (branchProtectedFlag === false) {
		const rulesets = await readGitHubRulesets(deps, token, target, branch);
		if (rulesets.ok && rulesets.rules.length > 0) {
			return normalizeGitHubRulesetProtection(branch, rulesets.rules);
		}
		return {
			version: PROTOCOL_VERSION,
			provider: PROVIDER_ID,
			branch,
			accessible: true,
			protected: false,
			directPushRestricted: false,
			forcePushBlocked: false,
			requiresReview: false,
			requiresChecks: false,
		};
	}

	try {
		const protection = await githubGet(
			deps,
			token,
			repoUrl(target, `/branches/${encodeURIComponent(branch)}/protection`),
		);
		if (isRecord(protection)) {
			return normalizeGitHubClassicProtection(branch, protection);
		}
	} catch (error) {
		const status = githubErrorStatus(error);
		if (status === 403 || status === 404 || status === 401) {
			const rulesets = await readGitHubRulesets(deps, token, target, branch);
			if (rulesets.ok && rulesets.rules.length > 0) {
				return normalizeGitHubRulesetProtection(branch, rulesets.rules);
			}
			return inaccessibleGitHubProtection(
				branch,
				`GitHub token scope or repository plan cannot read branch protection settings for '${branch}' (HTTP ${status}).`,
			);
		}
		return inaccessibleGitHubProtection(
			branch,
			`Unable to query GitHub branch protection for '${branch}'.`,
		);
	}

	return inaccessibleGitHubProtection(
		branch,
		`GitHub returned an unrecognized branch protection response for '${branch}'.`,
	);
}

export async function runGitHubForge(
	operation: string,
	envelope: unknown,
	deps: GitHubDeps,
): Promise<unknown> {
	if (FORBIDDEN_OPERATIONS.has(operation)) {
		fail(
			"This forge adapter does not merge, close, approve, delete, or resolve discussions.",
		);
	}
	if (!isGitHubForgeOperation(operation)) {
		fail(`Unknown GitHub forge operation '${operation}'.`);
	}
	switch (operation) {
		case "find":
			return handleFind(envelope, deps);
		case "read":
			return handleRead(envelope, deps);
		case "pipeline":
			return handlePipeline(envelope, deps);
		case "files":
			return handleFiles(envelope, deps);
		case "diff":
			return handleDiff(envelope, deps);
		case "commits":
			return handleCommits(envelope, deps);
		case "discussions":
			return handleDiscussions(envelope, deps);
		case "anchors":
			return handleAnchors(envelope, deps);
		case "approvals":
			return handleApprovals(envelope, deps);
		case "land":
			return handleLand(envelope, deps);
		case "resolve-thread":
			return handleResolveThread(envelope, deps);
		case "create":
			return handleCreate(envelope, deps);
		case "set-draft":
			return handleSetDraft(envelope, deps);
		case "note":
			return handleNote(envelope, deps);
		case "reply":
			return handleReply(envelope, deps);
		case "recent-merged":
			return handleRecentMerged(envelope, deps);
		case "branch-protection":
			return handleBranchProtection(envelope, deps);
	}
}

export async function handleGitHubForgeCli(options: {
	argv: string[];
	stdin: string;
	deps: GitHubDeps;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
}): Promise<number> {
	const operation = options.argv[0];
	if (!operation) {
		options.stderr(
			`usage: github-forge <${GITHUB_FORGE_OPERATIONS.join("|")}>\n`,
		);
		return 2;
	}
	let envelope: unknown;
	try {
		envelope = JSON.parse(options.stdin);
	} catch {
		options.stderr("GitHub adapter expected version-1 JSON on stdin.\n");
		return 1;
	}
	try {
		const result = await runGitHubForge(operation, envelope, options.deps);
		options.stdout(`${JSON.stringify(result, null, 2)}\n`);
		return 0;
	} catch (error) {
		options.stderr(
			`${error instanceof Error ? error.message : "GitHub adapter failed."}\n`,
		);
		return 1;
	}
}

if (import.meta.main) {
	const code = await handleGitHubForgeCli({
		argv: process.argv.slice(2),
		stdin: await Bun.stdin.text(),
		deps: defaultGitHubDeps(),
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	});
	process.exit(code);
}
