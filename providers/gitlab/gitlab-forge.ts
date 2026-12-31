#!/usr/bin/env bun
import {
	GitLabHttpError,
	PROTOCOL_VERSION,
	PROVIDER_ID,
	apiUrl,
	asBoolean,
	asNumber,
	asString,
	defaultGitLabHostDeps,
	fail,
	gitlabCall,
	gitlabGet,
	gitlabPaged,
	gitlabText,
	isRecord,
	parseGitOrigin,
	resolveGitLabTarget,
	resolveGitLabToken,
} from "./gitlab-host";
import type {
	GitLabForgeDeps,
	GitLabRequest,
	GitLabTarget,
} from "./gitlab-host";

export {
	PROTOCOL_VERSION,
	PROVIDER_ID,
	parseGitOrigin,
	resolveGitLabTarget,
	resolveGitLabToken,
};
export type { GitLabForgeDeps, GitLabRequest, GitLabTarget };

export const GITLAB_FORGE_OPERATIONS = [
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
	"failures",
	"retry",
	"resolve-thread",
	"recent-merged",
	"branch-protection",
] as const;
export type GitLabForgeOperation = (typeof GITLAB_FORGE_OPERATIONS)[number];

const FORBIDDEN_OPERATIONS = new Set([
	"merge",
	"close",
	"delete",
	"approve",
	"resolve",
]);

export interface GitLabAnchor {
	path: string;
	line: number;
	side?: "new" | "old";
}

export function isGitLabForgeOperation(
	value: string,
): value is GitLabForgeOperation {
	return (GITLAB_FORGE_OPERATIONS as readonly string[]).includes(value);
}

export function gitlabIidFromRef(ref: string): string {
	const trimmed = ref.trim();
	const match = trimmed.match(/^!?(\d+)$/);
	const iid = match?.[1];
	if (!iid) {
		fail("GitLab merge request id must be numeric.");
	}
	return iid;
}

export function addedLineAnchors(
	changes: Array<{ new_path?: unknown; diff?: unknown }>,
): GitLabAnchor[] {
	const anchors: GitLabAnchor[] = [];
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

function envelopeInput(raw: unknown): {
	repositoryRoot: string;
	input: Record<string, unknown>;
	dryRun: boolean;
} {
	if (!isRecord(raw)) fail("GitLab adapter expected version-1 JSON on stdin.");
	if (raw.version !== PROTOCOL_VERSION) {
		fail("GitLab adapter expected a version-1 JSON request.");
	}
	const provider = asString(raw.provider);
	if (provider !== undefined && provider !== PROVIDER_ID) {
		fail("This adapter only serves the gitlab provider.");
	}
	const nested = isRecord(raw.input) ? raw.input : undefined;
	const input = nested ?? omitEnvelopeKeys(raw);
	return {
		repositoryRoot: asString(raw.repositoryRoot)?.trim() || "",
		input,
		dryRun: asBoolean(raw.dryRun) === true || asBoolean(input.dryRun) === true,
	};
}

function omitEnvelopeKeys(
	raw: Record<string, unknown>,
): Record<string, unknown> {
	const input: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (
			key === "version" ||
			key === "provider" ||
			key === "repositoryRoot" ||
			key === "input"
		) {
			continue;
		}
		input[key] = value;
	}
	return input;
}

function requireApproved(input: Record<string, unknown>): void {
	if (input.approved !== true) {
		fail("Forge mutations require approved input.");
	}
}

function requireText(input: Record<string, unknown>, field: string): string {
	const value = asString(input[field])?.trim();
	if (!value) fail(`GitLab ${field} is required.`);
	return value;
}

// The username, not the display name: approvals report usernames, so authors
// must too, or a commenter can never be matched to their approval.
function authorName(raw: unknown): string {
	if (typeof raw === "string" && raw.trim()) return raw.trim();
	if (isRecord(raw)) {
		const name = asString(raw.username)?.trim() || asString(raw.name)?.trim();
		if (name) return name;
	}
	fail("GitLab change is missing an author.");
}

function timestamp(raw: unknown): string | undefined {
	const value = asString(raw)?.trim();
	return value && !Number.isNaN(Date.parse(value)) ? value : undefined;
}

const SYSTEM_EVENTS: Array<{
	kind: "ready" | "draft" | "approved" | "unapproved" | "pushed" | "queued";
	pattern: RegExp;
}> = [
	{
		kind: "ready",
		pattern:
			/^marked this merge request as \*\*ready\*\*|^unmarked as a \*\*Work In Progress\*\*/i,
	},
	{
		kind: "draft",
		pattern:
			/^marked this merge request as \*\*draft\*\*|^marked as a \*\*Work In Progress\*\*/i,
	},
	{ kind: "approved", pattern: /^approved this merge request/i },
	{ kind: "unapproved", pattern: /^unapproved this merge request/i },
	{ kind: "pushed", pattern: /^added \d+ commits?\b|^(force-)?pushed\b/i },
	{
		kind: "queued",
		pattern:
			/^added this merge request to the \[?merge train|^started a \[?merge train|^enabled an automatic merge|^set to auto-merge|^enabled automatic add to merge train/i,
	},
];

// Undefined when any system note has no time: a partial history must not
// look like a complete one to the settle check.
export function reviewEventsFromSystemNotes(
	raw: unknown[],
): Record<string, unknown>[] | undefined {
	const events: Record<string, unknown>[] = [];
	for (const entry of raw) {
		if (!isRecord(entry) || !Array.isArray(entry.notes)) continue;
		for (const note of entry.notes) {
			if (!isRecord(note) || asBoolean(note.system) !== true) continue;
			const body = (asString(note.body) ?? "").trim();
			const at = timestamp(note.created_at);
			if (!at) return undefined;
			const reset = body.match(
				/^reset approvals from ((?:@[\w.-]+(?:,\s*|\s+and\s+)?)+)/i,
			);
			if (reset?.[1]) {
				for (const name of reset[1].match(/@[\w.-]+/g) ?? []) {
					events.push({ kind: "unapproved", actor: name.slice(1), at });
				}
				continue;
			}
			const match = SYSTEM_EVENTS.find((event) => event.pattern.test(body));
			if (match) {
				events.push({ kind: match.kind, actor: authorName(note.author), at });
			}
		}
	}
	return events.sort((left, right) =>
		String(left.at).localeCompare(String(right.at)),
	);
}

function requiredString(raw: Record<string, unknown>, field: string): string {
	const value = asString(raw[field])?.trim();
	if (!value) fail(`GitLab change is missing ${field}.`);
	return value;
}

function pipelineEvidence(raw: Record<string, unknown>): {
	available: boolean;
	status?: string;
	revision?: string;
	current?: boolean;
	url?: string;
} {
	const pipeline = isRecord(raw.head_pipeline)
		? raw.head_pipeline
		: isRecord(raw.pipeline)
			? raw.pipeline
			: undefined;
	if (!pipeline) return { available: false };
	const status = asString(pipeline.status)?.trim();
	const revision = asString(pipeline.sha)?.trim();
	const url = asString(pipeline.web_url)?.trim();
	if (!status || !revision) {
		fail("GitLab pipeline evidence is missing status or revision.");
	}
	return {
		available: true,
		status,
		revision,
		current: revision === revisionsOf(raw).head,
		...(url ? { url } : {}),
	};
}

function mergeabilityEvidence(
	raw: Record<string, unknown>,
):
	| { available: false }
	| { available: true; conflicts: boolean; status: string } {
	const conflicts = asBoolean(raw.has_conflicts);
	const status = asString(raw.detailed_merge_status)?.trim();
	if (conflicts === undefined || !status) return { available: false };
	return { available: true, conflicts, status };
}

function revisionsOf(raw: Record<string, unknown>): {
	head: string;
	base?: string;
	start?: string;
	merged?: string;
} {
	const head =
		asString(raw.sha)?.trim() ||
		(isRecord(raw.diff_refs)
			? asString(raw.diff_refs.head_sha)?.trim()
			: undefined);
	if (!head) fail("GitLab change is missing a head revision.");
	const refs = isRecord(raw.diff_refs) ? raw.diff_refs : undefined;
	const base = asString(refs?.base_sha)?.trim();
	const start = asString(refs?.start_sha)?.trim();
	const merged =
		asString(raw.merge_commit_sha)?.trim() ||
		asString(raw.squash_commit_sha)?.trim();
	return {
		head,
		...(base ? { base } : {}),
		...(start ? { start } : {}),
		...(merged ? { merged } : {}),
	};
}

export function normalizeChange(
	raw: unknown,
	requestedRef?: string,
): Record<string, unknown> {
	if (!isRecord(raw)) fail("GitLab change is malformed.");
	const iid = raw.iid;
	const ref =
		typeof iid === "number" || typeof iid === "string"
			? String(iid)
			: undefined;
	if (!ref) fail("GitLab change is missing a merge request id.");
	const revisions = revisionsOf(raw);
	const rawState = requiredString(raw, "state");
	const state = rawState === "opened" ? "open" : rawState;
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		ref: requestedRef ?? ref,
		state,
		draft:
			asBoolean(raw.draft) === true || asBoolean(raw.work_in_progress) === true,
		branches: {
			source: requiredString(raw, "source_branch"),
			target: requiredString(raw, "target_branch"),
		},
		title: requiredString(raw, "title").replace(/^draft:\s*/i, ""),
		description: asString(raw.description) ?? "",
		author: authorName(raw.author),
		url: requiredString(raw, "web_url"),
		...(asString(raw.created_at)
			? { createdAt: asString(raw.created_at) }
			: {}),
		revisions,
		pipeline: pipelineEvidence(raw),
		mergeability: mergeabilityEvidence(raw),
	};
}

function headRevisionOf(change: Record<string, unknown>): string {
	const revisions = isRecord(change.revisions) ? change.revisions : undefined;
	const head = asString(revisions?.head)?.trim();
	if (!head) fail("GitLab change is missing a head revision.");
	return head;
}

function fileStatus(change: Record<string, unknown>): string {
	if (asBoolean(change.new_file) === true) return "added";
	if (asBoolean(change.deleted_file) === true) return "deleted";
	if (asBoolean(change.renamed_file) === true) return "renamed";
	return "modified";
}

function normalizeFiles(changes: unknown[]): Record<string, unknown>[] {
	return changes.map((entry) => {
		if (!isRecord(entry)) fail("GitLab file change is malformed.");
		const path = asString(entry.new_path)?.trim();
		if (!path) fail("GitLab file change is missing a path.");
		const oldPath = asString(entry.old_path)?.trim();
		const diff = asString(entry.diff) ?? "";
		const status = fileStatus(entry);
		return {
			path,
			...(status === "renamed" && oldPath && oldPath !== path
				? { previousPath: oldPath }
				: {}),
			status,
			additions: countDiffLines(diff, "+"),
			deletions: countDiffLines(diff, "-"),
		};
	});
}

function unifiedDiff(changes: unknown[]): string {
	return changes
		.map((entry) => {
			if (!isRecord(entry)) fail("GitLab diff is malformed.");
			const path = asString(entry.new_path)?.trim() || "unknown";
			const diff = asString(entry.diff) ?? "";
			return `=== ${path} ===\n${diff}`.trimEnd();
		})
		.join("\n");
}

async function loadChanges(
	deps: GitLabForgeDeps,
	token: string,
	target: GitLabTarget,
	iid: string,
): Promise<unknown[]> {
	const raw = await gitlabGet(
		deps,
		token,
		`${apiUrl(target, `/merge_requests/${iid}/changes`)}?access_raw_diffs=true`,
	);
	if (!isRecord(raw)) fail("GitLab changes response is malformed.");
	if (asBoolean(raw.overflow) === true) {
		fail(
			"GitLab reports this diff is truncated. Review it in the UI or split the change; do not review a partial diff.",
		);
	}
	if (!Array.isArray(raw.changes))
		fail("GitLab changes response is malformed.");
	return raw.changes;
}

async function loadMergeRequest(
	deps: GitLabForgeDeps,
	token: string,
	target: GitLabTarget,
	iid: string,
	requestedRef = iid,
): Promise<Record<string, unknown>> {
	const raw = await gitlabGet(
		deps,
		token,
		apiUrl(target, `/merge_requests/${iid}`),
	);
	const change = normalizeChange(raw, requestedRef);
	const pipeline = isRecord(change.pipeline) ? change.pipeline : undefined;
	if (pipeline?.available === true && pipeline.current !== true) {
		const revision = asString(pipeline.revision);
		const head = isRecord(change.revisions)
			? asString(change.revisions.head)
			: undefined;
		if (revision && head) {
			const commit = await gitlabGet(
				deps,
				token,
				apiUrl(target, `/repository/commits/${encodeURIComponent(revision)}`),
			);
			const parents =
				isRecord(commit) && Array.isArray(commit.parent_ids)
					? commit.parent_ids
					: [];
			pipeline.current = parents[1] === head;
		}
	}
	return change;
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
	operation: GitLabForgeOperation;
	ref: string;
	noteId?: string;
	discussionId?: string;
	url?: string;
	draft?: boolean;
	mergedRevision?: string;
	retriedJobIds?: string[];
	mergeTrain?: true;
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
		...(options.retriedJobIds ? { retriedJobIds: options.retriedJobIds } : {}),
		...(options.mergeTrain ? { mergeTrain: true } : {}),
	};
}

function discussionId(raw: unknown): string | undefined {
	if (!isRecord(raw)) return undefined;
	return typeof raw.id === "number" || typeof raw.id === "string"
		? String(raw.id)
		: undefined;
}

function noteId(raw: unknown): string | undefined {
	if (isRecord(raw)) {
		if (typeof raw.id === "number" || typeof raw.id === "string") {
			return String(raw.id);
		}
		if (Array.isArray(raw.notes) && isRecord(raw.notes[0])) {
			const first = raw.notes[0];
			if (typeof first.id === "number" || typeof first.id === "string") {
				return String(first.id);
			}
		}
	}
	return undefined;
}

function noteUrl(raw: unknown, fallback?: string): string | undefined {
	if (isRecord(raw)) {
		const direct = asString(raw.web_url)?.trim();
		if (direct) return direct;
		if (Array.isArray(raw.notes) && isRecord(raw.notes[0])) {
			const nested = asString(raw.notes[0].web_url)?.trim();
			if (nested) return nested;
		}
	}
	return fallback;
}

function parseAnchor(raw: unknown): GitLabAnchor | undefined {
	if (!isRecord(raw)) return undefined;
	const path = asString(raw.path)?.trim();
	const line = asNumber(raw.line);
	if (!path || line === undefined || line < 1 || !Number.isInteger(line)) {
		fail("Inline note anchor must include a file path and line number.");
	}
	return { path, line };
}

function discussionAnchor(
	note: Record<string, unknown>,
): GitLabAnchor | undefined {
	const position = isRecord(note.position) ? note.position : undefined;
	if (!position) return undefined;
	const path =
		asString(position.new_path)?.trim() || asString(position.old_path)?.trim();
	const line = asNumber(position.new_line) ?? asNumber(position.old_line);
	if (!path || line === undefined) return undefined;
	return {
		path,
		line,
		side:
			asNumber(position.old_line) !== undefined &&
			asNumber(position.new_line) === undefined
				? "old"
				: "new",
	};
}

export function normalizeDiscussions(
	raw: unknown[],
): Record<string, unknown>[] {
	return raw.map((entry) => {
		if (!isRecord(entry)) fail("GitLab discussion is malformed.");
		const id =
			typeof entry.id === "string" || typeof entry.id === "number"
				? String(entry.id)
				: undefined;
		if (!id) fail("GitLab discussion is missing an id.");
		const notes = Array.isArray(entry.notes) ? entry.notes : [];
		return {
			id,
			resolved: asBoolean(entry.resolved) === true,
			notes: notes.map((note) => {
				if (!isRecord(note)) fail("GitLab discussion note is malformed.");
				const noteIdValue =
					typeof note.id === "string" || typeof note.id === "number"
						? String(note.id)
						: undefined;
				if (!noteIdValue) fail("GitLab discussion note is missing an id.");
				const anchor = discussionAnchor(note);
				const createdAt = timestamp(note.created_at);
				return {
					id: noteIdValue,
					author: authorName(note.author),
					body: asString(note.body) ?? "",
					system: asBoolean(note.system) === true,
					resolved: asBoolean(note.resolved) === true,
					...(anchor ? { anchor } : {}),
					...(createdAt ? { createdAt } : {}),
				};
			}),
		};
	});
}

function normalizeCommits(raw: unknown[]): Record<string, unknown>[] {
	const commits = raw.map((entry) => {
		if (!isRecord(entry)) fail("GitLab commit is malformed.");
		const sha = asString(entry.id)?.trim();
		if (!sha) fail("GitLab commit is missing a revision.");
		return {
			sha,
			title: asString(entry.title)?.trim() || "(untitled commit)",
			author: asString(entry.author_name)?.trim() || authorName(entry.author),
		};
	});
	return commits.reverse();
}

async function withContext(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<{
	input: Record<string, unknown>;
	target: GitLabTarget;
	token: string;
	repositoryRoot: string;
}> {
	const parsed = envelopeInput(envelope);
	const repositoryRoot =
		parsed.repositoryRoot || (deps.cwd ? deps.cwd() : process.cwd());
	const token = await resolveGitLabToken(deps);
	const target = await resolveGitLabTarget(repositoryRoot, deps);
	return {
		input: parsed.input,
		target,
		token,
		repositoryRoot,
	};
}

async function handleFind(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	const sourceBranch = requireText(input, "sourceBranch");
	const state = asString(input.state)?.trim() || "opened";
	const query = new URLSearchParams({
		source_branch: sourceBranch,
		state,
	}).toString();
	const listed = await gitlabPaged(
		deps,
		token,
		target,
		`/merge_requests?${query}`,
	);
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		changes: listed.map((entry) => normalizeChange(entry)),
	};
}

async function handleRead(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	const ref = requireText(input, "ref");
	const iid = gitlabIidFromRef(ref);
	return loadMergeRequest(deps, token, target, iid, ref);
}

async function handlePipeline(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	const revision = requireText(input, "revision");
	const query = new URLSearchParams({
		sha: revision,
		order_by: "id",
		sort: "desc",
	}).toString();
	const raw = await gitlabGet(
		deps,
		token,
		apiUrl(target, `/pipelines?${query}`),
	);
	if (!Array.isArray(raw)) fail("GitLab pipelines response is malformed.");
	const latest = raw.find(isRecord);
	if (!latest) {
		return {
			version: PROTOCOL_VERSION,
			provider: PROVIDER_ID,
			revision,
			pipeline: { available: false },
		};
	}
	const pipelineRevision = asString(latest.sha)?.trim();
	const status = asString(latest.status)?.trim();
	if (!pipelineRevision || !status) {
		fail("GitLab pipeline evidence is missing status or revision.");
	}
	if (pipelineRevision !== revision) {
		fail("GitLab returned pipeline evidence for a different revision.");
	}
	const url = asString(latest.web_url)?.trim();
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		revision,
		pipeline: {
			available: true,
			status,
			revision: pipelineRevision,
			...(url ? { url } : {}),
		},
	};
}

async function handleFiles(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	const ref = requireText(input, "ref");
	const iid = gitlabIidFromRef(ref);
	const change = await loadMergeRequest(deps, token, target, iid, ref);
	const changes = await loadChanges(deps, token, target, iid);
	return evidenceEnvelope(change, { files: normalizeFiles(changes) });
}

async function handleDiff(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	const ref = requireText(input, "ref");
	const iid = gitlabIidFromRef(ref);
	const change = await loadMergeRequest(deps, token, target, iid, ref);
	const changes = await loadChanges(deps, token, target, iid);
	return evidenceEnvelope(change, {
		unifiedDiff: unifiedDiff(changes),
		complete: true,
	});
}

async function handleCommits(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	const ref = requireText(input, "ref");
	const iid = gitlabIidFromRef(ref);
	const change = await loadMergeRequest(deps, token, target, iid, ref);
	const commits = await gitlabPaged(
		deps,
		token,
		target,
		`/merge_requests/${iid}/commits`,
	);
	return evidenceEnvelope(change, { commits: normalizeCommits(commits) });
}

async function handleDiscussions(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	const ref = requireText(input, "ref");
	const iid = gitlabIidFromRef(ref);
	const change = await loadMergeRequest(deps, token, target, iid, ref);
	const discussions = await gitlabPaged(
		deps,
		token,
		target,
		`/merge_requests/${iid}/discussions`,
	);
	const events = reviewEventsFromSystemNotes(discussions);
	return evidenceEnvelope(change, {
		discussions: normalizeDiscussions(discussions),
		...(events ? { events } : {}),
	});
}

async function handleAnchors(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	const ref = requireText(input, "ref");
	const iid = gitlabIidFromRef(ref);
	const change = await loadMergeRequest(deps, token, target, iid, ref);
	const changes = await loadChanges(deps, token, target, iid);
	return evidenceEnvelope(change, {
		anchors: addedLineAnchors(
			changes.filter(isRecord).map((entry) => ({
				new_path: entry.new_path,
				diff: entry.diff,
			})),
		),
	});
}

function approvalEvidence(raw: unknown): Record<string, unknown> {
	if (!isRecord(raw) || asBoolean(raw.approved) === undefined) {
		return { available: false };
	}
	const approvedBy = Array.isArray(raw.approved_by)
		? raw.approved_by
				.map((entry) =>
					isRecord(entry) && isRecord(entry.user)
						? asString(entry.user.username)?.trim() ||
							asString(entry.user.name)?.trim()
						: undefined,
				)
				.filter((name): name is string => Boolean(name))
		: [];
	const left = asNumber(raw.approvals_left);
	return {
		available: true,
		approvedBy,
		rulesMet: asBoolean(raw.approved) === true && (left ?? 0) === 0,
	};
}

async function handleApprovals(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	const ref = requireText(input, "ref");
	const iid = gitlabIidFromRef(ref);
	const change = await loadMergeRequest(deps, token, target, iid, ref);
	const raw = await gitlabGet(
		deps,
		token,
		apiUrl(target, `/merge_requests/${iid}/approvals`),
	);
	return evidenceEnvelope(change, { approval: approvalEvidence(raw) });
}

async function handleLand(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	requireApproved(input);
	const ref = requireText(input, "ref");
	const headRevision = requireText(input, "headRevision");
	const iid = gitlabIidFromRef(ref);
	const current = await loadMergeRequest(deps, token, target, iid, ref);
	if (headRevisionOf(current) !== headRevision) {
		fail("The change has new commits; it was not landed.");
	}
	const merged = await gitlabCall(
		deps,
		token,
		"PUT",
		apiUrl(target, `/merge_requests/${iid}/merge`),
		{ sha: headRevision, squash: true, should_remove_source_branch: true },
	);
	if (isRecord(merged) && asString(merged.state) !== "merged") {
		const state = asString(merged.state);
		if (
			state === "queued" ||
			merged.merge_when_pipeline_succeeds === true ||
			merged.merge_train === true ||
			(isRecord(merged.merge_train_car) && state !== "closed")
		) {
			return receipt({
				operation: "land",
				ref,
				url: asString(merged.web_url),
				queued: true,
			});
		}
	}
	if (!isRecord(merged) || asString(merged.state) !== "merged") {
		fail("GitLab did not merge the change.");
	}
	const mergedRevision =
		asString(merged.squash_commit_sha)?.trim() ||
		asString(merged.merge_commit_sha)?.trim();
	if (!mergedRevision) fail("GitLab did not report the merged commit.");
	return receipt({
		operation: "land",
		ref,
		url: asString(merged.web_url),
		mergedRevision,
	});
}

// Only forge-provider.ts resolve-thread calls this, after its gate holds.
async function handleResolveThread(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	requireApproved(input);
	const ref = requireText(input, "ref");
	const headRevision = requireText(input, "headRevision");
	const iid = gitlabIidFromRef(ref);
	const discussionRef = requireText(input, "discussionId");
	const current = await loadMergeRequest(deps, token, target, iid, ref);
	if (headRevisionOf(current) !== headRevision) {
		fail("The change has new commits; the thread was not resolved.");
	}
	const updated = await gitlabCall(
		deps,
		token,
		"PUT",
		apiUrl(
			target,
			`/merge_requests/${iid}/discussions/${encodeURIComponent(discussionRef)}`,
		),
		{ resolved: true },
	);
	const notes =
		isRecord(updated) && Array.isArray(updated.notes) ? updated.notes : [];
	const resolvable = notes.filter(
		(note) => isRecord(note) && note.resolvable === true,
	);
	if (
		!isRecord(updated) ||
		asString(updated.id) !== discussionRef ||
		resolvable.length === 0 ||
		resolvable.some((note) => isRecord(note) && note.resolved !== true)
	) {
		fail("GitLab did not resolve the discussion.");
	}
	return receipt({
		operation: "resolve-thread",
		ref,
		discussionId: discussionRef,
		url: asString(current.url),
	});
}

const LOG_TAIL_CHARACTERS = 4000;
// Enough to tell one retry from two; the gate never allows more than one.
const MAX_TRAIN_ATTEMPTS_COUNTED = 3;

export function pipelineKind(
	ref: string,
): "merge-train" | "merge-request" | "branch" {
	if (/^refs\/merge-requests\/\d+\/train$/.test(ref)) return "merge-train";
	if (/^refs\/merge-requests\/\d+\/(head|merge)$/.test(ref)) {
		return "merge-request";
	}
	return "branch";
}

const ANSI_ESCAPE = new RegExp(
	`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`,
	"g",
);

export function logTail(trace: string): string {
	const plain = trace
		.replace(ANSI_ESCAPE, "")
		.replace(/section_(?:start|end):\d+:[^\r\n]*?\r/g, "")
		.replace(/\r\n?/g, "\n");
	return plain.length > LOG_TAIL_CHARACTERS
		? plain.slice(plain.length - LOG_TAIL_CHARACTERS)
		: plain;
}

function idOf(raw: Record<string, unknown>): string | undefined {
	const id = raw.id;
	if (typeof id === "number" && Number.isInteger(id)) return String(id);
	if (typeof id === "string" && /^\d+$/.test(id)) return id;
	return undefined;
}

async function pipelineIsAtHead(
	deps: GitLabForgeDeps,
	token: string,
	target: GitLabTarget,
	pipeline: Record<string, unknown>,
	head: string,
): Promise<boolean> {
	const sha = asString(pipeline.sha);
	if (!sha) return false;
	if (sha === head) return true;
	if (pipelineKind(asString(pipeline.ref) ?? "") === "branch") return false;
	const commit = await gitlabGet(
		deps,
		token,
		apiUrl(target, `/repository/commits/${encodeURIComponent(sha)}`),
	);
	const parents =
		isRecord(commit) && Array.isArray(commit.parent_ids)
			? commit.parent_ids
			: [];
	return parents[1] === head;
}

// Every run of each job, retried ones included, so a job retried once shows
// attempt 2. Only the latest run of each name counts as the job's result.
export function failedJobsOf(jobs: unknown[]): Array<{
	id: string;
	name: string;
	stage?: string;
	failureReason?: string;
	attempt: number;
}> {
	const byName = new Map<string, Record<string, unknown>[]>();
	for (const job of jobs) {
		if (!isRecord(job)) fail("GitLab job listing is malformed.");
		const name = asString(job.name)?.trim();
		if (!name || !idOf(job))
			fail("GitLab job evidence is missing a name or id.");
		byName.set(name, [...(byName.get(name) ?? []), job]);
	}
	const failed = [];
	for (const [name, runs] of byName) {
		const latest = runs.reduce((a, b) =>
			Number(idOf(b)) > Number(idOf(a)) ? b : a,
		);
		if (asString(latest.status) !== "failed" || latest.allow_failure === true) {
			continue;
		}
		const stage = asString(latest.stage)?.trim();
		const failureReason = asString(latest.failure_reason)?.trim();
		failed.push({
			id: idOf(latest) as string,
			name,
			...(stage ? { stage } : {}),
			...(failureReason ? { failureReason } : {}),
			attempt: runs.length,
		});
	}
	return failed;
}

async function handleFailures(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	const ref = requireText(input, "ref");
	const iid = gitlabIidFromRef(ref);
	const change = await loadMergeRequest(deps, token, target, iid, ref);
	const head = headRevisionOf(change);
	const requested = asString(input.headRevision)?.trim();
	if (requested && requested !== head) {
		fail("The change has new commits; its pipeline failures were not read.");
	}
	const pipelines = (
		await gitlabPaged(deps, token, target, `/merge_requests/${iid}/pipelines`)
	)
		.filter(isRecord)
		.sort((a, b) => Number(idOf(b) ?? 0) - Number(idOf(a) ?? 0));
	const newest = pipelines[0];
	if (!newest || !(await pipelineIsAtHead(deps, token, target, newest, head))) {
		return evidenceEnvelope(change, { pipeline: { available: false } });
	}
	const id = idOf(newest);
	const status = asString(newest.status)?.trim();
	if (!id || !status) fail("GitLab pipeline evidence is missing id or status.");
	const kind = pipelineKind(asString(newest.ref) ?? "");

	let attempt = 1;
	if (kind === "merge-train") {
		attempt = 0;
		for (const pipeline of pipelines.slice(0, MAX_TRAIN_ATTEMPTS_COUNTED)) {
			if (
				pipelineKind(asString(pipeline.ref) ?? "") !== "merge-train" ||
				asString(pipeline.status) !== "failed" ||
				!(await pipelineIsAtHead(deps, token, target, pipeline, head))
			) {
				break;
			}
			attempt += 1;
		}
		attempt = Math.max(attempt, 1);
	}

	const jobs = await gitlabPaged(
		deps,
		token,
		target,
		`/pipelines/${id}/jobs?include_retried=true`,
	);
	const failedJobs = [];
	for (const job of failedJobsOf(jobs)) {
		let tail: string | undefined;
		try {
			tail = logTail(
				await gitlabText(deps, token, apiUrl(target, `/jobs/${job.id}/trace`)),
			);
		} catch {
			tail = undefined;
		}
		failedJobs.push({ ...job, ...(tail ? { logTail: tail } : {}) });
	}
	const url = asString(newest.web_url)?.trim();
	return evidenceEnvelope(change, {
		pipeline: {
			available: true,
			id,
			status,
			kind,
			attempt,
			...(url ? { url } : {}),
			failedJobs,
		},
	});
}

async function handleRetry(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	requireApproved(input);
	const ref = requireText(input, "ref");
	const headRevision = requireText(input, "headRevision");
	const mergeTrain = input.mergeTrain === true;
	const jobIds = Array.isArray(input.jobIds) ? input.jobIds : undefined;
	if (mergeTrain === (jobIds !== undefined)) {
		fail(
			"A retry names either the jobs to retry or the merge train, not both.",
		);
	}
	if (
		jobIds &&
		(jobIds.length === 0 ||
			!jobIds.every((id) => typeof id === "string" && /^\d+$/.test(id)))
	) {
		fail("A retry needs numeric GitLab job ids.");
	}
	const iid = gitlabIidFromRef(ref);
	const current = await loadMergeRequest(deps, token, target, iid, ref);
	if (headRevisionOf(current) !== headRevision) {
		fail("The change has new commits; nothing was retried.");
	}
	if (mergeTrain) {
		await gitlabCall(
			deps,
			token,
			"POST",
			apiUrl(target, `/merge_trains/merge_requests/${iid}`),
			{ sha: headRevision },
		);
		return receipt({
			operation: "retry",
			ref,
			url: asString(current.url),
			mergeTrain: true,
		});
	}
	const retried: string[] = [];
	let url: string | undefined;
	for (const id of jobIds as string[]) {
		const job = await gitlabCall(
			deps,
			token,
			"POST",
			apiUrl(target, `/jobs/${id}/retry`),
		);
		if (!isRecord(job) || !idOf(job)) fail("GitLab did not retry the job.");
		url ??= asString(job.web_url);
		retried.push(id);
	}
	return receipt({ operation: "retry", ref, url, retriedJobIds: retried });
}

async function handleCreate(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	requireApproved(input);
	const body: Record<string, unknown> = {
		title: requireText(input, "title"),
		source_branch: requireText(input, "sourceBranch"),
		target_branch: requireText(input, "targetBranch"),
		description: asString(input.description) ?? "",
		squash: true,
	};
	const draft = asBoolean(input.draft);
	if (draft === undefined) {
		fail("GitLab change creation requires a draft boolean.");
	}
	if (draft) body.title = `Draft: ${body.title}`;
	const path = "/merge_requests";
	const created = await gitlabCall(
		deps,
		token,
		"POST",
		apiUrl(target, path),
		body,
	);
	const change = normalizeChange(created);
	return receipt({
		operation: "create",
		ref: String(change.ref),
		url: asString(change.url),
	});
}

async function handleSetDraft(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	requireApproved(input);
	const ref = requireText(input, "ref");
	const iid = gitlabIidFromRef(ref);
	if (asBoolean(input.draft) === undefined) {
		fail("set-draft requires a draft boolean.");
	}
	const current = await loadMergeRequest(deps, token, target, iid, ref);
	const currentTitle = requiredString(current, "title");
	const title = input.draft
		? /^draft:\s*/i.test(currentTitle)
			? currentTitle
			: `Draft: ${currentTitle}`
		: currentTitle.replace(/^draft:\s*/i, "");
	const body = { title };
	const path = `/merge_requests/${iid}`;
	const updated = await gitlabCall(
		deps,
		token,
		"PUT",
		apiUrl(target, path),
		body,
	);
	const change = normalizeChange(updated, ref);
	return receipt({
		operation: "set-draft",
		ref,
		url: asString(change.url),
		draft: input.draft as boolean,
	});
}

async function handleNote(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	requireApproved(input);
	const ref = requireText(input, "ref");
	const iid = gitlabIidFromRef(ref);
	const bodyText = requireText(input, "body");
	const anchor = parseAnchor(input.anchor);
	if (anchor) {
		const change = await loadMergeRequest(deps, token, target, iid, ref);
		const changes = await loadChanges(deps, token, target, iid);
		const valid = addedLineAnchors(
			changes.filter(isRecord).map((entry) => ({
				new_path: entry.new_path,
				diff: entry.diff,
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
		const revisions = isRecord(change.revisions) ? change.revisions : {};
		const position = {
			base_sha: revisions.base,
			start_sha: revisions.start,
			head_sha: revisions.head,
			position_type: "text",
			old_path: anchor.path,
			new_path: anchor.path,
			new_line: anchor.line,
		};
		const body = { body: bodyText, position };
		const path = `/merge_requests/${iid}/discussions`;
		const created = await gitlabCall(
			deps,
			token,
			"POST",
			apiUrl(target, path),
			body,
		);
		return receipt({
			operation: "note",
			ref,
			noteId: noteId(created),
			discussionId: discussionId(created),
			url: noteUrl(created, asString(change.url)),
		});
	}
	const body = { body: bodyText };
	const path = `/merge_requests/${iid}/notes`;
	const created = await gitlabCall(
		deps,
		token,
		"POST",
		apiUrl(target, path),
		body,
	);
	return receipt({
		operation: "note",
		ref,
		noteId: noteId(created),
		url: noteUrl(created),
	});
}

async function handleReply(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	requireApproved(input);
	const ref = requireText(input, "ref");
	const iid = gitlabIidFromRef(ref);
	const discussionRef = requireText(input, "discussionId");
	const body = { body: requireText(input, "body") };
	const path = `/merge_requests/${iid}/discussions/${encodeURIComponent(discussionRef)}/notes`;
	const created = await gitlabCall(
		deps,
		token,
		"POST",
		apiUrl(target, path),
		body,
	);
	return receipt({
		operation: "reply",
		ref,
		noteId: noteId(created),
		discussionId: discussionRef,
		url: noteUrl(created),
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

function extractDiscussionNotes(
	raw: unknown[],
): Array<Record<string, unknown>> {
	const notes: Array<Record<string, unknown>> = [];
	for (const entry of raw) {
		if (!isRecord(entry)) fail("GitLab discussion is malformed.");
		const discussionNotes = Array.isArray(entry.notes) ? entry.notes : [];
		for (const note of discussionNotes) {
			if (!isRecord(note)) fail("GitLab discussion note is malformed.");
			if (asBoolean(note.system) === true) continue;
			const createdAt = timestamp(note.created_at);
			notes.push({
				author: safeNoteAuthor(note.author),
				body: asString(note.body) ?? "",
				...(createdAt ? { createdAt } : {}),
			});
		}
	}
	return notes.sort((left, right) => {
		const leftTime = asString(left.createdAt) ?? "";
		const rightTime = asString(right.createdAt) ?? "";
		return leftTime.localeCompare(rightTime);
	});
}

async function handleRecentMerged(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const { input, target, token } = await withContext(envelope, deps);
	const limit = parseRecentMergedLimit(input.limit);
	const perPage = deps.perPage ?? 100;
	const maxPages = deps.maxPages ?? 50;
	const mergedRaw: Record<string, unknown>[] = [];
	for (let page = 1; page <= maxPages && mergedRaw.length < limit; page += 1) {
		const query = new URLSearchParams({
			state: "merged",
			order_by: "updated_at",
			sort: "desc",
			per_page: String(perPage),
			page: String(page),
		}).toString();
		const body = await gitlabGet(
			deps,
			token,
			apiUrl(target, `/merge_requests?${query}`),
		);
		if (!Array.isArray(body)) {
			fail("GitLab listing was not an array.");
		}
		for (const entry of body) {
			if (!isRecord(entry)) fail("GitLab merge request is malformed.");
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
		const iid =
			typeof entry.iid === "number" || typeof entry.iid === "string"
				? String(entry.iid).trim()
				: undefined;
		if (!iid) fail("GitLab change is missing a merge request id.");
		const title = requiredString(entry, "title").replace(/^draft:\s*/i, "");
		const url = requiredString(entry, "web_url");
		const mergedAt = timestamp(entry.merged_at);
		if (!mergedAt) fail("GitLab merged change is missing merged_at.");
		const labels = extractLabels(entry.labels);
		const discussions = await gitlabPaged(
			deps,
			token,
			target,
			`/merge_requests/${iid}/discussions`,
		);
		changes.push({
			ref: iid,
			title,
			description: asString(entry.description) ?? "",
			url,
			mergedAt,
			isRevert: isRevertChangeRecord(title, labels),
			labels,
			notes: extractDiscussionNotes(discussions),
		});
	}
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		changes,
	};
}

function inaccessibleGitLabProtection(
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

function gitlabErrorStatus(error: unknown): number | undefined {
	if (error instanceof GitLabHttpError) return error.status;
	if (error instanceof Error) {
		const match = error.message.match(/\bHTTP\s+(\d{3})\b/i);
		if (match?.[1]) return Number(match[1]);
		if (/authentication failed|forbidden/i.test(error.message)) return 403;
		if (/not found/i.test(error.message)) return 404;
	}
	return undefined;
}

async function readGitLabApprovalRequirement(options: {
	deps: GitLabForgeDeps;
	token: string;
	target: GitLabTarget;
	branch: string;
	codeOwnerApproval: boolean | undefined;
	approvalsBeforeMerge: number | undefined;
}): Promise<boolean | null> {
	if (options.codeOwnerApproval === true) return true;
	if (
		options.approvalsBeforeMerge !== undefined &&
		options.approvalsBeforeMerge > 0
	) {
		return true;
	}
	try {
		const raw = await gitlabGet(
			options.deps,
			options.token,
			apiUrl(options.target, "/approval_rules"),
		);
		if (Array.isArray(raw)) {
			const requiresAny = raw.some((entry) => {
				if (!isRecord(entry)) return false;
				const required = asNumber(entry.approvals_required) ?? 0;
				if (required <= 0) return false;
				if (entry.applies_to_all_protected_branches === true) return true;
				if (!Array.isArray(entry.protected_branches)) return true;
				if (entry.protected_branches.length === 0) return true;
				return entry.protected_branches.some(
					(pb) => isRecord(pb) && asString(pb.name)?.trim() === options.branch,
				);
			});
			if (requiresAny) return true;
			return false;
		}
	} catch {
		// /approval_rules is unavailable on some GitLab tiers or token scopes.
	}
	if (options.approvalsBeforeMerge === 0) return false;
	return null;
}

async function handleBranchProtection(
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	const parsed = envelopeInput(envelope);
	const repositoryRoot =
		parsed.repositoryRoot || (deps.cwd ? deps.cwd() : process.cwd());
	const requestedBranch = asString(parsed.input.branch)?.trim();
	const fallbackBranch = requestedBranch || "main";

	let token: string;
	let target: GitLabTarget;
	try {
		token = await resolveGitLabToken(deps);
		target = await resolveGitLabTarget(repositoryRoot, deps);
	} catch {
		return inaccessibleGitLabProtection(
			fallbackBranch,
			"GitLab credentials or project target are not configured; unable to query default-branch protection.",
		);
	}

	let projectDefaultBranch: string | undefined;
	let pipelineRequired: boolean | null = null;
	let approvalsBeforeMerge: number | undefined;
	try {
		const project = await gitlabGet(deps, token, apiUrl(target, ""));
		if (isRecord(project)) {
			projectDefaultBranch = asString(project.default_branch)?.trim();
			const onlyIfPipeline = asBoolean(
				project.only_allow_merge_if_pipeline_succeeds,
			);
			pipelineRequired = onlyIfPipeline === undefined ? null : onlyIfPipeline;
			approvalsBeforeMerge = asNumber(project.approvals_before_merge);
		}
	} catch (error) {
		const status = gitlabErrorStatus(error);
		return inaccessibleGitLabProtection(
			fallbackBranch,
			status === 401 || status === 403 || status === 404
				? `GitLab token scope cannot read project settings for '${fallbackBranch}' (HTTP ${status}).`
				: `Unable to read GitLab project settings for '${fallbackBranch}'.`,
		);
	}

	const branch = requestedBranch || projectDefaultBranch || "main";

	try {
		const rule = await gitlabGet(
			deps,
			token,
			apiUrl(target, `/protected_branches/${encodeURIComponent(branch)}`),
		);
		if (!isRecord(rule)) {
			return inaccessibleGitLabProtection(
				branch,
				`GitLab returned an unrecognized protected branch payload for '${branch}'.`,
			);
		}
		const pushLevels = Array.isArray(rule.push_access_levels)
			? rule.push_access_levels.filter(isRecord)
			: [];
		const directPushRestricted =
			pushLevels.length > 0
				? pushLevels.every((entry) => asNumber(entry.access_level) === 0)
				: null;
		const allowForce = asBoolean(rule.allow_force_push);
		const forcePushBlocked = allowForce === undefined ? null : !allowForce;
		const codeOwnerApproval = asBoolean(rule.code_owner_approval_required);
		const requiresReview = await readGitLabApprovalRequirement({
			deps,
			token,
			target,
			branch,
			codeOwnerApproval,
			approvalsBeforeMerge,
		});
		return {
			version: PROTOCOL_VERSION,
			provider: PROVIDER_ID,
			branch,
			accessible: true,
			protected: true,
			directPushRestricted,
			forcePushBlocked,
			requiresReview,
			requiresChecks: pipelineRequired,
		};
	} catch (error) {
		const status = gitlabErrorStatus(error);
		if (status === 404) {
			try {
				const branchInfo = await gitlabGet(
					deps,
					token,
					apiUrl(target, `/repository/branches/${encodeURIComponent(branch)}`),
				);
				if (isRecord(branchInfo) && asBoolean(branchInfo.protected) === false) {
					return {
						version: PROTOCOL_VERSION,
						provider: PROVIDER_ID,
						branch,
						accessible: true,
						protected: false,
						directPushRestricted: false,
						forcePushBlocked: false,
						requiresReview: false,
						requiresChecks: pipelineRequired ?? false,
					};
				}
			} catch {
				// Fall through to graceful inaccessible advisory.
			}
		}
		if (status === 401 || status === 403 || status === 404) {
			return inaccessibleGitLabProtection(
				branch,
				`GitLab token scope or role lacks permission to read protected branch rules for '${branch}' (HTTP ${status}).`,
			);
		}
		return inaccessibleGitLabProtection(
			branch,
			`Unable to query GitLab protected branch settings for '${branch}'.`,
		);
	}
}

export async function runGitLabForge(
	operation: string,
	envelope: unknown,
	deps: GitLabForgeDeps,
): Promise<unknown> {
	if (FORBIDDEN_OPERATIONS.has(operation)) {
		fail(
			"This forge adapter does not merge, close, approve, delete, or resolve discussions.",
		);
	}
	if (!isGitLabForgeOperation(operation)) {
		fail(`Unknown GitLab forge operation '${operation}'.`);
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
		case "failures":
			return handleFailures(envelope, deps);
		case "retry":
			return handleRetry(envelope, deps);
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

export function defaultGitLabForgeDeps(
	env: Record<string, string | undefined> = process.env,
): GitLabForgeDeps {
	return defaultGitLabHostDeps(env);
}

export async function handleGitLabForgeCli(options: {
	argv: string[];
	stdin: string;
	deps: GitLabForgeDeps;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
}): Promise<number> {
	const operation = options.argv[0];
	if (!operation) {
		options.stderr(
			`usage: gitlab-forge <${GITLAB_FORGE_OPERATIONS.join("|")}>\n`,
		);
		return 2;
	}
	let envelope: unknown;
	try {
		envelope = JSON.parse(options.stdin);
	} catch {
		options.stderr("GitLab adapter expected version-1 JSON on stdin.\n");
		return 1;
	}
	try {
		const result = await runGitLabForge(operation, envelope, options.deps);
		options.stdout(`${JSON.stringify(result, null, 2)}\n`);
		return 0;
	} catch (error) {
		options.stderr(
			`${error instanceof Error ? error.message : "GitLab adapter failed."}\n`,
		);
		return 1;
	}
}

if (import.meta.main) {
	const code = await handleGitLabForgeCli({
		argv: process.argv.slice(2),
		stdin: await Bun.stdin.text(),
		deps: defaultGitLabForgeDeps(),
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	});
	process.exit(code);
}
