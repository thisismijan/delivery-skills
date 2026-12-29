import type { ForgeOperation } from "./forge-provider";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value)
		? value
		: undefined;
}

function asBoolean(value: unknown): boolean | undefined {
	return typeof value === "boolean" ? value : undefined;
}

function asIdentifier(value: unknown): string | undefined {
	return (
		asString(value) ??
		(typeof value === "number" && Number.isFinite(value)
			? String(value)
			: undefined)
	);
}

function unwrap(value: unknown): unknown {
	if (!isRecord(value)) return value;
	if (Array.isArray(value.content)) {
		const text = value.content
			.filter(isRecord)
			.map((entry) => asString(entry.text))
			.filter((entry): entry is string => entry !== undefined)
			.join("");
		if (text) {
			try {
				return unwrap(JSON.parse(text) as unknown);
			} catch {
				// Non-JSON text remains available to the operation-specific mapper.
			}
		}
	}
	for (const key of [
		"result",
		"data",
		"content",
		"issue",
		"workItem",
		"work_item",
		"merge_request",
		"mergeRequest",
		"pull_request",
		"pullRequest",
		"pipeline",
	]) {
		if (value[key] !== undefined) return unwrap(value[key]);
	}
	return value;
}

function textOf(value: unknown): string {
	if (typeof value === "string") return value;
	if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join("\n");
	if (!isRecord(value)) return "";
	if (typeof value.content === "string") return value.content;
	if (Array.isArray(value.content)) return textOf(value.content);
	if (typeof value.text === "string") return value.text;
	if (typeof value.summary === "string") return value.summary;
	if (isRecord(value.fields) && value.fields.description !== undefined) {
		return textOf(value.fields.description);
	}
	return "";
}

function authorOf(value: unknown): string {
	if (typeof value === "string") return value;
	if (!isRecord(value)) return "unknown";
	return (
		asString(value.name) ||
		asString(value.login) ||
		asString(value.username) ||
		asString(value.displayName) ||
		asString(value.author_name) ||
		"unknown"
	);
}

function changeState(value: unknown): "open" | "closed" | "merged" {
	const state = asString(value)?.toLowerCase();
	if (state === "merged" || state === "merge") return "merged";
	if (state === "closed" || state === "declined") return "closed";
	return "open";
}

function forgeChange(provider: string, raw: unknown): Record<string, unknown> {
	const value = unwrap(raw);
	if (!isRecord(value))
		throw new Error("Session tool output was not a change.");
	const iid =
		asString(value.iid) ||
		asString(value.ref) ||
		(asNumber(value.iid) !== undefined ? String(value.iid) : undefined) ||
		(asNumber(value.number) !== undefined ? String(value.number) : undefined);
	if (!iid) throw new Error("Session tool output is missing a change id.");
	const source =
		asString(value.source_branch) ||
		(isRecord(value.head) ? asString(value.head.ref) : undefined) ||
		(isRecord(value.branches) ? asString(value.branches.source) : undefined);
	const target =
		asString(value.target_branch) ||
		(isRecord(value.base) ? asString(value.base.ref) : undefined) ||
		(isRecord(value.branches) ? asString(value.branches.target) : undefined);
	const head =
		asString(value.sha) ||
		(isRecord(value.sha) ? asString(value.sha.head) : undefined) ||
		(isRecord(value.diff_refs)
			? asString(value.diff_refs.head_sha)
			: undefined) ||
		(isRecord(value.head) ? asString(value.head.sha) : undefined) ||
		(isRecord(value.revisions) ? asString(value.revisions.head) : undefined);
	const merged =
		asString(value.merge_commit_sha) ||
		(isRecord(value.revisions) ? asString(value.revisions.merged) : undefined);
	if (!source || !target || !head) {
		throw new Error(
			"Session tool output is missing branch or revision evidence.",
		);
	}
	const pipelineRaw = isRecord(value.head_pipeline)
		? value.head_pipeline
		: isRecord(value.pipeline)
			? value.pipeline
			: undefined;
	return {
		version: 1,
		provider,
		ref: iid,
		state: changeState(value.state || value.status),
		draft:
			asBoolean(value.draft) === true ||
			asBoolean(value.work_in_progress) === true ||
			asBoolean(value.isDraft) === true,
		branches: { source, target },
		revisions: {
			head,
			...(merged ? { merged } : {}),
		},
		title: (asString(value.title) ?? "Untitled").replace(/^draft:\s*/i, ""),
		description: asString(value.description) ?? asString(value.body) ?? "",
		author: authorOf(value.author ?? value.user),
		url:
			asString(value.web_url) ||
			asString(value.html_url) ||
			asString(value.url) ||
			`change://${provider}/${iid}`,
		...(asString(value.created_at) || asString(value.createdAt)
			? { createdAt: asString(value.created_at) ?? asString(value.createdAt) }
			: {}),
		pipeline:
			pipelineRaw && asString(pipelineRaw.status)
				? {
						available: true,
						status: asString(pipelineRaw.status),
						revision: asString(pipelineRaw.sha) ?? head,
						current: (asString(pipelineRaw.sha) ?? head) === head,
						...(asString(pipelineRaw.web_url)
							? { url: asString(pipelineRaw.web_url) }
							: {}),
					}
				: { available: false },
		mergeability:
			typeof value.mergeable === "boolean"
				? {
						available: true,
						conflicts: value.mergeable === false,
						status: value.mergeable ? "can_merge" : "cannot_merge",
					}
				: { available: false },
	};
}

function listOf(value: unknown, keys: string[]): unknown[] {
	const unwrapped = unwrap(value);
	if (Array.isArray(unwrapped)) return unwrapped;
	if (!isRecord(unwrapped)) return [];
	for (const key of keys) {
		if (Array.isArray(unwrapped[key])) return unwrapped[key] as unknown[];
	}
	return [];
}

function pipelineStatus(raw: unknown, revision: string, provider: string) {
	const value = unwrap(raw);
	const runs = listOf(value, [
		"check_runs",
		"statuses",
		"workflows",
		"pipelines",
		"jobs",
	]);
	const first = isRecord(value)
		? value
		: isRecord(runs[0])
			? runs[0]
			: undefined;
	const status =
		asString(first?.conclusion) ||
		asString(first?.status) ||
		asString(first?.state) ||
		(runs.length === 0 ? undefined : "unknown");
	if (!status) {
		return {
			version: 1,
			provider,
			revision,
			pipeline: { available: false },
		};
	}
	const namedRevision =
		asString(first?.head_sha) ?? asString(first?.sha) ?? revision;
	return {
		version: 1,
		provider,
		revision,
		pipeline: {
			available: true,
			status,
			revision: namedRevision,
			...(asString(first?.html_url) || asString(first?.web_url)
				? { url: asString(first?.html_url) ?? asString(first?.web_url) }
				: {}),
		},
	};
}

function filesResult(
	provider: string,
	ref: string,
	head: string,
	raw: unknown,
) {
	const files = listOf(raw, ["files", "changes", "diffs"]).map((entry) => {
		if (!isRecord(entry))
			throw new Error("Session tool file list was malformed.");
		const path =
			asString(entry.filename) ||
			asString(entry.new_path) ||
			asString(entry.path);
		if (!path) throw new Error("Session tool file list is missing a path.");
		const previous =
			asString(entry.previous_filename) || asString(entry.old_path);
		const statusRaw = asString(entry.status) ?? "";
		const status =
			statusRaw === "added" || asBoolean(entry.new_file)
				? "added"
				: statusRaw === "removed" || asBoolean(entry.deleted_file)
					? "deleted"
					: previous && previous !== path
						? "renamed"
						: "modified";
		return {
			path,
			status,
			additions: asNumber(entry.additions) ?? 0,
			deletions: asNumber(entry.deletions) ?? 0,
			...(status === "renamed" && previous ? { previousPath: previous } : {}),
		};
	});
	return {
		version: 1,
		provider,
		ref,
		headRevision: head,
		files,
	};
}

function diffResult(provider: string, ref: string, head: string, raw: unknown) {
	const value = unwrap(raw);
	const unified =
		asString(value) ||
		(isRecord(value)
			? asString(value.unifiedDiff) || asString(value.diff)
			: undefined) ||
		listOf(value, ["files", "changes", "diffs"])
			.map((entry) => {
				if (!isRecord(entry)) return "";
				const path =
					asString(entry.filename) ||
					asString(entry.new_path) ||
					asString(entry.path) ||
					"unknown";
				const patch = asString(entry.patch) || asString(entry.diff) || "";
				return `=== ${path} ===\n${patch}`.trimEnd();
			})
			.filter(Boolean)
			.join("\n");
	if (unified === undefined) {
		throw new Error("Session tool output did not include a complete diff.");
	}
	return {
		version: 1,
		provider,
		ref,
		headRevision: head,
		unifiedDiff: unified,
		complete: true,
	};
}

function commitsResult(
	provider: string,
	ref: string,
	head: string,
	raw: unknown,
) {
	const commits = listOf(raw, ["commits"]).map((entry) => {
		const value = unwrap(entry);
		if (!isRecord(value))
			throw new Error("Session tool commit list was malformed.");
		const sha =
			asString(value.sha) ||
			asString(value.id) ||
			(isRecord(value.commit) ? asString(value.sha) : undefined);
		const title =
			asString(value.title) ||
			asString(value.message)?.split("\n")[0] ||
			(isRecord(value.commit)
				? asString(value.commit.message)?.split("\n")[0]
				: undefined);
		if (!sha || !title) {
			throw new Error("Session tool commit list is missing a sha or title.");
		}
		return {
			sha,
			author: authorOf(
				value.author ??
					value.author_name ??
					(isRecord(value.commit) ? value.commit.author : undefined) ??
					value.committer,
			),
			title,
		};
	});
	return {
		version: 1,
		provider,
		ref,
		headRevision: head,
		commits,
	};
}

function discussionsResult(
	provider: string,
	ref: string,
	head: string,
	raw: unknown,
) {
	const items = listOf(raw, [
		"discussions",
		"notes",
		"comments",
		"review_comments",
	]);
	const discussions = items.map((entry, index) => {
		const value = unwrap(entry);
		if (!isRecord(value)) {
			throw new Error("Session tool discussion list was malformed.");
		}
		const notes = Array.isArray(value.notes) ? value.notes : [value];
		const id =
			asIdentifier(value.id) ??
			asIdentifier(value.node_id) ??
			`discussion-${index + 1}`;
		return {
			id: String(id),
			resolved: asBoolean(value.resolved) === true,
			notes: notes.map((note, noteIndex) => {
				if (!isRecord(note)) {
					throw new Error("Session tool discussion note was malformed.");
				}
				const noteId = asIdentifier(note.id) ?? `${id}:${noteIndex + 1}`;
				const position = isRecord(note.position) ? note.position : undefined;
				const anchorPath =
					asString(note.path) ||
					asString(note.file_path) ||
					asString(position?.new_path);
				const line =
					asNumber(note.line) ??
					asNumber(note.new_line) ??
					asNumber(position?.new_line);
				return {
					id: String(noteId),
					author: authorOf(note.author ?? note.user),
					body: asString(note.body) ?? asString(note.note) ?? "",
					system: asBoolean(note.system) === true,
					resolved: asBoolean(note.resolved) === true,
					...(anchorPath && line
						? { anchor: { path: anchorPath, line, side: "new" as const } }
						: {}),
				};
			}),
		};
	});
	return {
		version: 1,
		provider,
		ref,
		headRevision: head,
		discussions,
	};
}

function anchorsResult(
	provider: string,
	ref: string,
	head: string,
	raw: unknown,
) {
	const files = listOf(raw, ["files", "changes", "diffs"]);
	const anchors: Array<{ path: string; line: number; side: "new" }> = [];
	for (const entry of files) {
		if (!isRecord(entry)) continue;
		const path =
			asString(entry.filename) ||
			asString(entry.new_path) ||
			asString(entry.path);
		const patch = asString(entry.patch) || asString(entry.diff) || "";
		if (!path || !patch) continue;
		let line = 0;
		for (const rawLine of patch.split("\n")) {
			if (rawLine.startsWith("@@")) {
				const match = rawLine.match(/\+(\d+)/);
				line = match ? Number(match[1]) - 1 : line;
				continue;
			}
			if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
				line += 1;
				anchors.push({ path, line, side: "new" });
				continue;
			}
			if (!rawLine.startsWith("-")) line += 1;
		}
	}
	return {
		version: 1,
		provider,
		ref,
		headRevision: head,
		anchors,
	};
}

function receiptResult(
	provider: string,
	operation: ForgeOperation,
	ref: string | undefined,
	raw: unknown,
) {
	const value = unwrap(raw);
	if (!isRecord(value))
		throw new Error("Session tool mutation output was malformed.");
	const resultRef =
		ref ||
		asString(value.iid) ||
		(asNumber(value.iid) !== undefined ? String(value.iid) : undefined) ||
		(asNumber(value.number) !== undefined ? String(value.number) : undefined) ||
		asString(value.ref);
	if (!resultRef)
		throw new Error("Session tool mutation output is missing a change id.");
	return {
		version: 1,
		provider,
		ref: resultRef,
		operation,
		url:
			asString(value.web_url) ||
			asString(value.html_url) ||
			asString(value.url),
		noteId:
			asString(value.noteId) ||
			asString(value.id) ||
			(asNumber(value.id) !== undefined ? String(value.id) : undefined),
		discussionId: asString(value.discussionId) || asString(value.discussion_id),
		draft: asBoolean(value.draft),
	};
}

function requestedString(input: unknown, key: string): string | undefined {
	if (!isRecord(input)) return undefined;
	return asString(input[key]);
}

function requestedNumber(input: unknown, key: string): number | undefined {
	if (!isRecord(input)) return undefined;
	return asNumber(input[key]);
}

function isRevertMetadata(title: string, labels: readonly string[]): boolean {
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
			const name = asString(entry.name);
			if (name) labels.push(name);
		}
	}
	return labels;
}

function extractMergedNotes(raw: unknown): Array<{
	author: string;
	body: string;
	createdAt?: string;
}> {
	if (!Array.isArray(raw)) return [];
	const notes: Array<{ author: string; body: string; createdAt?: string }> = [];
	for (const entry of raw) {
		if (!isRecord(entry)) continue;
		if (Array.isArray(entry.notes)) {
			notes.push(...extractMergedNotes(entry.notes));
			continue;
		}
		if (asBoolean(entry.system) === true) continue;
		const body = asString(entry.body) ?? asString(entry.note) ?? "";
		const createdAt = asString(entry.createdAt) ?? asString(entry.created_at);
		notes.push({
			author: authorOf(entry.author ?? entry.user),
			body,
			...(createdAt && !Number.isNaN(Date.parse(createdAt))
				? { createdAt }
				: {}),
		});
	}
	return notes;
}

function recentMergedResult(
	provider: string,
	raw: unknown,
	limit?: number,
): Record<string, unknown> {
	const unwrapped = unwrap(raw);
	const listKeys = [
		"changes",
		"merge_requests",
		"pull_requests",
		"items",
		"issues",
	];
	const hasList =
		Array.isArray(unwrapped) ||
		(isRecord(unwrapped) &&
			listKeys.some((key) => Array.isArray(unwrapped[key])));
	if (!hasList) {
		throw new Error(
			"Session tool output did not contain a merged-changes listing.",
		);
	}
	const entries = listOf(unwrapped, listKeys);
	const changes: Array<Record<string, unknown>> = [];
	for (const entry of entries) {
		const value = unwrap(entry);
		if (!isRecord(value)) continue;
		const mergedAt = asString(value.mergedAt) ?? asString(value.merged_at);
		if (!mergedAt || Number.isNaN(Date.parse(mergedAt))) continue;
		const ref =
			asIdentifier(value.ref) ??
			asIdentifier(value.iid) ??
			asIdentifier(value.number);
		const title = asString(value.title);
		const url =
			asString(value.web_url) ??
			asString(value.html_url) ??
			asString(value.url);
		if (!ref || !title || !url) continue;
		const labels = extractLabels(value.labels);
		const description = asString(value.description) ?? asString(value.body);
		const rawNotes = value.notes ?? value.comments ?? value.discussions;
		changes.push({
			ref,
			title,
			...(description !== undefined ? { description } : {}),
			url,
			mergedAt,
			isRevert: asBoolean(value.isRevert) ?? isRevertMetadata(title, labels),
			labels,
			notes: extractMergedNotes(rawNotes),
		});
	}
	changes.sort(
		(left, right) =>
			Date.parse(String(right.mergedAt)) - Date.parse(String(left.mergedAt)),
	);
	const capped =
		limit !== undefined && limit > 0 ? changes.slice(0, limit) : changes;
	return {
		version: 1,
		provider,
		changes: capped,
	};
}

function branchProtectionResult(
	provider: string,
	raw: unknown,
	requestedBranch?: string,
): Record<string, unknown> {
	const unwrapped = unwrap(raw);
	if (!isRecord(unwrapped)) {
		throw new Error(
			"Session tool output did not contain branch protection settings.",
		);
	}
	const branch =
		requestedBranch ||
		asString(unwrapped.branch) ||
		asString(unwrapped.name) ||
		"main";
	if (
		typeof unwrapped.accessible === "boolean" &&
		typeof unwrapped.protected === "boolean"
	) {
		const note = asString(unwrapped.note);
		return {
			version: 1,
			provider,
			branch,
			accessible: unwrapped.accessible,
			protected: unwrapped.protected,
			directPushRestricted:
				typeof unwrapped.directPushRestricted === "boolean"
					? unwrapped.directPushRestricted
					: null,
			forcePushBlocked:
				typeof unwrapped.forcePushBlocked === "boolean"
					? unwrapped.forcePushBlocked
					: null,
			requiresReview:
				typeof unwrapped.requiresReview === "boolean"
					? unwrapped.requiresReview
					: null,
			requiresChecks:
				typeof unwrapped.requiresChecks === "boolean"
					? unwrapped.requiresChecks
					: null,
			...(note ? { note } : {}),
		};
	}
	// GitLab protected branch payload
	if (
		Array.isArray(unwrapped.push_access_levels) ||
		unwrapped.allow_force_push !== undefined ||
		unwrapped.code_owner_approval_required !== undefined
	) {
		const pushLevels = Array.isArray(unwrapped.push_access_levels)
			? unwrapped.push_access_levels.filter(isRecord)
			: [];
		const directPushRestricted =
			pushLevels.length > 0
				? pushLevels.every((entry) => asNumber(entry.access_level) === 0)
				: null;
		const allowForcePush = asBoolean(unwrapped.allow_force_push);
		const forcePushBlocked =
			allowForcePush === undefined ? null : !allowForcePush;
		const codeOwner = asBoolean(unwrapped.code_owner_approval_required);
		const approvalsBefore = asNumber(unwrapped.approvals_before_merge);
		const requiresReview =
			codeOwner === true ||
			(approvalsBefore !== undefined && approvalsBefore > 0)
				? true
				: codeOwner === false &&
						(approvalsBefore === undefined || approvalsBefore === 0)
					? false
					: null;
		const pipelineSucceeds = asBoolean(
			unwrapped.only_allow_merge_if_pipeline_succeeds,
		);
		return {
			version: 1,
			provider,
			branch,
			accessible: true,
			protected: true,
			directPushRestricted,
			forcePushBlocked,
			requiresReview,
			requiresChecks: pipelineSucceeds ?? null,
		};
	}
	// GitHub classic branch protection payload
	if (
		unwrapped.required_pull_request_reviews !== undefined ||
		unwrapped.required_status_checks !== undefined ||
		unwrapped.allow_force_pushes !== undefined ||
		unwrapped.restrictions !== undefined ||
		unwrapped.lock_branch !== undefined
	) {
		const reviews = isRecord(unwrapped.required_pull_request_reviews)
			? unwrapped.required_pull_request_reviews
			: undefined;
		const reviewCount = asNumber(reviews?.required_approving_review_count);
		const requiresReview = Boolean(
			reviews &&
				(reviewCount === undefined ||
					reviewCount > 0 ||
					asBoolean(reviews.require_code_owner_reviews) === true),
		);
		const checks = isRecord(unwrapped.required_status_checks)
			? unwrapped.required_status_checks
			: undefined;
		const contexts = Array.isArray(checks?.contexts) ? checks.contexts : [];
		const checkList = Array.isArray(checks?.checks) ? checks.checks : [];
		const requiresChecks = contexts.length > 0 || checkList.length > 0;
		const allowForce = isRecord(unwrapped.allow_force_pushes)
			? asBoolean(unwrapped.allow_force_pushes.enabled)
			: asBoolean(unwrapped.allow_force_pushes);
		const forcePushBlocked = allowForce !== true;
		const lockBranch = isRecord(unwrapped.lock_branch)
			? asBoolean(unwrapped.lock_branch.enabled) === true
			: false;
		const directPushRestricted =
			lockBranch || Boolean(unwrapped.restrictions) || requiresReview;
		return {
			version: 1,
			provider,
			branch,
			accessible: true,
			protected: true,
			directPushRestricted,
			forcePushBlocked,
			requiresReview,
			requiresChecks,
		};
	}
	throw new Error(
		"Session tool output did not contain recognized branch protection settings.",
	);
}

export function mapMcpForgeResult(options: {
	provider: string;
	operation: ForgeOperation;
	raw: unknown;
	input?: unknown;
}): unknown {
	const ref = requestedString(options.input, "ref");
	const revision = requestedString(options.input, "revision");
	const headRevision = requestedString(options.input, "headRevision");
	const requireHeadRevision = (): string => {
		if (!headRevision) {
			throw new Error(
				"Session-tool review evidence needs headRevision from the preceding normalized change read.",
			);
		}
		return headRevision;
	};
	switch (options.operation) {
		case "find":
			return {
				version: 1,
				provider: options.provider,
				changes: listOf(options.raw, [
					"changes",
					"merge_requests",
					"pull_requests",
					"items",
					"issues",
				]).map((entry) => forgeChange(options.provider, entry)),
			};
		case "recent-merged":
			return recentMergedResult(
				options.provider,
				options.raw,
				requestedNumber(options.input, "limit"),
			);
		case "branch-protection":
			return branchProtectionResult(
				options.provider,
				options.raw,
				requestedString(options.input, "branch"),
			);
		case "read":
			return forgeChange(options.provider, options.raw);
		case "pipeline":
			if (!revision) {
				throw new Error("Session-tool pipeline evidence needs a revision.");
			}
			return pipelineStatus(options.raw, revision, options.provider);
		case "files":
			return filesResult(
				options.provider,
				ref ?? "unknown",
				requireHeadRevision(),
				options.raw,
			);
		case "diff":
			return diffResult(
				options.provider,
				ref ?? "unknown",
				requireHeadRevision(),
				options.raw,
			);
		case "commits":
			return commitsResult(
				options.provider,
				ref ?? "unknown",
				requireHeadRevision(),
				options.raw,
			);
		case "discussions":
			return discussionsResult(
				options.provider,
				ref ?? "unknown",
				requireHeadRevision(),
				options.raw,
			);
		case "anchors":
			return anchorsResult(
				options.provider,
				ref ?? "unknown",
				requireHeadRevision(),
				options.raw,
			);
		case "create":
		case "set-draft":
		case "note":
		case "reply":
			return receiptResult(
				options.provider,
				options.operation,
				ref,
				options.raw,
			);
	}
}

function issueType(
	name: string | undefined,
): "bug" | "story" | "task" | "other" {
	const lowered = name?.toLowerCase() ?? "";
	if (lowered.includes("bug")) return "bug";
	if (lowered.includes("task")) return "task";
	if (lowered.includes("story")) return "story";
	return "other";
}

// A description the tracker rendered as markdown arrives with every markdown
// character escaped: a checkbox line reads `\- \[ \]`. Undo backslash escapes of
// ASCII punctuation, as markdown itself reads them, so the ticket checks see the
// text the author wrote. Code spans and fenced blocks keep their backslashes,
// because markdown does not read escapes there either.
const MARKDOWN_ESCAPE = /\\([!-/:-@[-`{-~])/g;

function unescapeMarkdown(text: string): string {
	let inFence = false;
	return text
		.split("\n")
		.map((line) => {
			if (/^\s*(```|~~~)/.test(line)) {
				inFence = !inFence;
				return line;
			}
			if (inFence) return line;
			return line
				.split(/(`+[^`]*`+)/)
				.map((part, index) =>
					index % 2 === 1 ? part : part.replace(MARKDOWN_ESCAPE, "$1"),
				)
				.join("");
		})
		.join("\n");
}

function workItemFromUnknown(provider: string, raw: unknown): unknown {
	const value = unwrap(raw);
	if (!isRecord(value))
		throw new Error("Session tool output was not a work item.");
	if (isRecord(value.fields)) {
		const key = asString(value.key);
		const summary = asString(value.fields.summary);
		const typeName = isRecord(value.fields.issuetype)
			? asString(value.fields.issuetype.name)
			: undefined;
		if (!key || !summary) {
			throw new Error(
				"Session tool output is missing a work-item key or title.",
			);
		}
		const links = Array.isArray(value.fields.issuelinks)
			? value.fields.issuelinks
			: [];
		const blockedBy = links.flatMap((link) => {
			if (!isRecord(link) || !isRecord(link.inwardIssue)) return [];
			const typeName = isRecord(link.type)
				? asString(link.type.inward)
				: undefined;
			if (typeName && !/block/i.test(typeName)) return [];
			return asString(link.inwardIssue.key)
				? [asString(link.inwardIssue.key)]
				: [];
		});
		const description = textOf(value.fields.description);
		return {
			version: 1,
			provider,
			ref: key,
			type: issueType(typeName),
			title: summary,
			body:
				(value.appliedContentFormat === "markdown"
					? unescapeMarkdown(description)
					: description) || summary,
			blockedBy,
			notes: [],
		};
	}
	const ref =
		asString(value.ref) ||
		asString(value.identifier) ||
		asString(value.iid) ||
		(asNumber(value.iid) !== undefined ? String(value.iid) : undefined) ||
		(asNumber(value.number) !== undefined ? String(value.number) : undefined);
	const title = asString(value.title);
	if (!ref || !title) {
		throw new Error(
			"Session tool output is missing a work-item reference or title.",
		);
	}
	return {
		version: 1,
		provider,
		ref,
		type: issueType(asString(value.type)),
		title,
		body: asString(value.body) || asString(value.description) || title,
		blockedBy: Array.isArray(value.blockedBy)
			? value.blockedBy.filter(
					(item): item is string => typeof item === "string",
				)
			: [],
		notes: Array.isArray(value.notes) ? value.notes : [],
	};
}

function workItemReceipt(
	provider: string,
	operation: "create" | "link" | "note",
	raw: unknown,
	input: unknown,
): unknown {
	const value = unwrap(raw);
	const record = isRecord(value) ? value : {};
	const ref =
		operation === "create"
			? (asIdentifier(record.key) ??
				asIdentifier(record.identifier) ??
				asIdentifier(record.ref) ??
				asIdentifier(record.iid) ??
				requestedString(input, "ref"))
			: (requestedString(input, "ref") ??
				asIdentifier(record.key) ??
				asIdentifier(record.identifier) ??
				asIdentifier(record.ref));
	if (!ref) {
		throw new Error(
			"Session tool mutation output is missing the affected work-item reference.",
		);
	}
	const noteId =
		asIdentifier(record.commentId) ??
		asIdentifier(record.comment_id) ??
		(operation === "note" ? asIdentifier(record.id) : undefined);
	return {
		version: 1,
		provider,
		operation,
		ref,
		...(noteId ? { noteId } : {}),
	};
}

export function mapMcpWorkItemResult(options: {
	provider: string;
	operation: "list" | "read" | "create" | "link" | "note";
	raw: unknown;
	input?: unknown;
}): unknown {
	if (options.operation === "list") {
		return listOf(options.raw, ["issues", "items", "values", "workItems"]).map(
			(item) => workItemFromUnknown(options.provider, item),
		);
	}
	if (
		options.operation === "create" ||
		options.operation === "link" ||
		options.operation === "note"
	) {
		return workItemReceipt(
			options.provider,
			options.operation,
			options.raw,
			options.input,
		);
	}
	return workItemFromUnknown(options.provider, options.raw);
}
