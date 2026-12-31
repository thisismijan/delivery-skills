import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { helpText, isHelpRequest } from "./cli-help";
import { loadConfig } from "./config";
import { TRUNK_IMPACT_CLASSES, decideLand } from "./land-gate";
import { loadMcpInventory, resolveHostId } from "./mcp-inventory";
import { mapMcpForgeResult } from "./mcp-normalize";
import {
	addMcpProviderContext,
	mcpFamily,
	planMcpOperation,
	repositoryIdentity,
	routeMcpInventory,
} from "./mcp-route";
import { checkNotePublication } from "./note-publication";
import { providerFailureMessage } from "./provider-error";
import { decideRetry } from "./retry-gate";
import { decideSettle, parseQuietHours } from "./reviewer-settle";
import {
	type RuntimeManifest,
	defaultRuntimeManifestPath,
	loadRuntimeManifest,
	lookupCapability,
	missingCapability,
} from "./runtime-manifest";
import { resolveGitRepositoryRoot } from "./safe-git";
import {
	type Autonomy,
	type ContractCheckResult,
	type FrozenRunContract,
	THREAD_RESOLVE_WRITE,
	checkPermissiveWrite,
	checkRunContract,
	effectiveAutonomy,
	loadConstitution,
	parseFrozenRunContract,
} from "./sdlc-constitution";

const PROVIDER_PROTOCOL_VERSION = 1;

const ProviderId = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);
const ChangeRef = z
	.string()
	.trim()
	.min(1)
	.max(500)
	.refine(
		(value) =>
			![...value].some((character) => {
				const code = character.charCodeAt(0);
				return code < 32 || code === 127;
			}),
		"change reference contains control characters",
	);
const Revision = z.string().trim().min(1);
const BranchName = z.string().trim().min(1);

// biome-ignore format: contract tests read each invocation constant as one literal
export const FORGE_PROVIDER_INVOCATION = 'bun "${FACTORY_ROOT}/scripts/forge-provider.ts"';
// biome-ignore format: contract tests read the regex source as one double-quoted literal
export const PROVIDER_NATIVE_FORGE_REGEX_SOURCE = "\\b(?:gl-mr|gl-note|glab)\\b";
export const PROVIDER_NATIVE_FORGE_PATTERN = new RegExp(
	PROVIDER_NATIVE_FORGE_REGEX_SOURCE,
);

export const FORGE_OPERATIONS = [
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
export type ForgeOperation = (typeof FORGE_OPERATIONS)[number];

const FORGE_OPERATION_SET = new Set<string>(FORGE_OPERATIONS);
const HUMAN_OWNED_OPERATIONS = new Set([
	"merge",
	"close",
	"delete",
	"approve",
	"resolve",
]);
const MUTATION_OPERATIONS = new Set<ForgeOperation>([
	"create",
	"set-draft",
	"note",
	"reply",
	"land",
	"retry",
	"resolve-thread",
]);
// Gated mutations: the provider decides from fresh evidence before the
// adapter is asked to act, so session tools never run them.
const GATED_OPERATIONS = new Set<ForgeOperation>([
	"land",
	"retry",
	"resolve-thread",
]);
const PUBLICATION_OPERATIONS = new Set<ForgeOperation>(["note", "reply"]);

export const ForgeAnchor = z
	.object({
		path: z.string().trim().min(1),
		line: z.number().int().positive(),
		side: z.enum(["new", "old"]).optional(),
	})
	.strict();
export type ForgeAnchor = z.infer<typeof ForgeAnchor>;

export const ForgeChange = z
	.object({
		version: z.literal(1),
		provider: ProviderId,
		ref: ChangeRef,
		state: z.enum(["open", "closed", "merged"]),
		draft: z.boolean(),
		branches: z
			.object({
				source: BranchName,
				target: BranchName,
			})
			.strict(),
		revisions: z
			.object({
				head: Revision,
				base: Revision.optional(),
				start: Revision.optional(),
				merged: Revision.optional(),
			})
			.strict(),
		title: z.string().trim().min(1),
		description: z.string(),
		author: z.string().trim().min(1),
		url: z.string().trim().min(1),
		createdAt: z.string().datetime({ offset: true }).optional(),
		pipeline: z.discriminatedUnion("available", [
			z.object({ available: z.literal(false) }).strict(),
			z
				.object({
					available: z.literal(true),
					status: z.string().trim().min(1),
					revision: Revision,
					current: z.boolean(),
					url: z.string().trim().min(1).optional(),
				})
				.strict(),
		]),
		mergeability: z.discriminatedUnion("available", [
			z.object({ available: z.literal(false) }).strict(),
			z
				.object({
					available: z.literal(true),
					conflicts: z.boolean(),
					status: z.string().trim().min(1),
				})
				.strict(),
		]),
	})
	.strict();
export type ForgeChange = z.infer<typeof ForgeChange>;

export const ForgePipeline = z
	.object({
		version: z.literal(1),
		provider: ProviderId,
		revision: Revision,
		pipeline: z.discriminatedUnion("available", [
			z.object({ available: z.literal(false) }).strict(),
			z
				.object({
					available: z.literal(true),
					status: z.string().trim().min(1),
					revision: Revision,
					url: z.string().trim().min(1).optional(),
				})
				.strict(),
		]),
	})
	.strict()
	.superRefine((result, ctx) => {
		if (
			result.pipeline.available &&
			result.pipeline.revision !== result.revision
		) {
			ctx.addIssue({
				code: "custom",
				path: ["pipeline", "revision"],
				message: "pipeline evidence must match the requested revision",
			});
		}
	});
export type ForgePipeline = z.infer<typeof ForgePipeline>;

export const ForgeFindResult = z
	.object({
		version: z.literal(1),
		provider: ProviderId,
		changes: z.array(ForgeChange),
	})
	.strict();
export type ForgeFindResult = z.infer<typeof ForgeFindResult>;

export const DEFAULT_RECENT_MERGED_LIMIT = 50;
export const MAX_RECENT_MERGED_LIMIT = 100;

export const ForgeMergedChangeNote = z
	.object({
		author: z.string().trim().min(1),
		body: z.string(),
		createdAt: z.string().datetime({ offset: true }).optional(),
	})
	.strict();
export type ForgeMergedChangeNote = z.infer<typeof ForgeMergedChangeNote>;

export const ForgeMergedChange = z
	.object({
		ref: ChangeRef,
		title: z.string().trim().min(1),
		description: z.string().optional(),
		url: z.string().trim().min(1),
		mergedAt: z.string().datetime({ offset: true }),
		isRevert: z.boolean(),
		labels: z.array(z.string().trim().min(1)),
		notes: z.array(ForgeMergedChangeNote),
	})
	.strict();
export type ForgeMergedChange = z.infer<typeof ForgeMergedChange>;

export const ForgeRecentMergedResult = z
	.object({
		version: z.literal(1),
		provider: ProviderId,
		changes: z.array(ForgeMergedChange),
	})
	.strict();
export type ForgeRecentMergedResult = z.infer<typeof ForgeRecentMergedResult>;

export const ForgeBranchProtection = z
	.object({
		version: z.literal(1),
		provider: ProviderId,
		branch: BranchName,
		accessible: z.boolean(),
		protected: z.boolean(),
		directPushRestricted: z.boolean().nullable(),
		forcePushBlocked: z.boolean().nullable(),
		requiresReview: z.boolean().nullable(),
		requiresChecks: z.boolean().nullable(),
		note: z.string().trim().min(1).optional(),
	})
	.strict();
export type ForgeBranchProtection = z.infer<typeof ForgeBranchProtection>;

const EvidenceIdentity = {
	version: z.literal(1),
	provider: ProviderId,
	ref: ChangeRef,
	headRevision: Revision,
};

export const ForgeChangedFile = z
	.object({
		path: z.string().trim().min(1),
		status: z.enum(["added", "deleted", "modified", "renamed"]),
		additions: z.number().int().nonnegative(),
		deletions: z.number().int().nonnegative(),
		previousPath: z.string().trim().min(1).optional(),
	})
	.strict()
	.superRefine((file, ctx) => {
		if (file.status === "renamed" && !file.previousPath) {
			ctx.addIssue({
				code: "custom",
				path: ["previousPath"],
				message: "a renamed file needs its previous path",
			});
		}
	});

export const ForgeFiles = z
	.object({
		...EvidenceIdentity,
		files: z.array(ForgeChangedFile),
	})
	.strict();
export type ForgeFiles = z.infer<typeof ForgeFiles>;

export const ForgeDiff = z
	.object({
		...EvidenceIdentity,
		unifiedDiff: z.string(),
		complete: z.literal(true),
	})
	.strict();
export type ForgeDiff = z.infer<typeof ForgeDiff>;

export const ForgeCommit = z
	.object({
		sha: Revision,
		author: z.string().trim().min(1),
		title: z.string().trim().min(1),
	})
	.strict();

export const ForgeCommits = z
	.object({
		...EvidenceIdentity,
		commits: z.array(ForgeCommit),
	})
	.strict();
export type ForgeCommits = z.infer<typeof ForgeCommits>;

export const ForgeDiscussionNote = z
	.object({
		id: z.string().trim().min(1),
		author: z.string().trim().min(1),
		body: z.string(),
		anchor: ForgeAnchor.optional(),
		system: z.boolean(),
		resolved: z.boolean(),
		createdAt: z.string().datetime({ offset: true }).optional(),
	})
	.strict();

// Changes to a change's review state, read from its own history so the time it
// left draft cannot come from anywhere a later re-draft or push would not reset.
export const REVIEW_EVENT_KINDS = [
	"ready",
	"draft",
	"approved",
	"unapproved",
	"pushed",
	"queued",
] as const;

export const ForgeReviewEvent = z
	.object({
		kind: z.enum(REVIEW_EVENT_KINDS),
		actor: z.string().trim().min(1),
		at: z.string().datetime({ offset: true }),
	})
	.strict();
export type ForgeReviewEvent = z.infer<typeof ForgeReviewEvent>;

export const ForgeDiscussion = z
	.object({
		id: z.string().trim().min(1),
		resolved: z.boolean(),
		notes: z.array(ForgeDiscussionNote),
	})
	.strict();

export const ForgeDiscussions = z
	.object({
		...EvidenceIdentity,
		discussions: z.array(ForgeDiscussion),
		events: z.array(ForgeReviewEvent).optional(),
	})
	.strict();
export type ForgeDiscussions = z.infer<typeof ForgeDiscussions>;

export const ForgeAnchors = z
	.object({
		...EvidenceIdentity,
		anchors: z.array(ForgeAnchor),
	})
	.strict();
export type ForgeAnchors = z.infer<typeof ForgeAnchors>;

export const ForgeApprovals = z
	.object({
		...EvidenceIdentity,
		approval: z.discriminatedUnion("available", [
			z.object({ available: z.literal(false) }).strict(),
			z
				.object({
					available: z.literal(true),
					approvedBy: z.array(z.string().trim().min(1)),
					rulesMet: z.boolean(),
				})
				.strict(),
		]),
	})
	.strict();
export type ForgeApprovals = z.infer<typeof ForgeApprovals>;

export const PIPELINE_KINDS = [
	"merge-train",
	"merge-request",
	"branch",
] as const;

export const ForgeFailedJob = z
	.object({
		id: z.string().trim().min(1),
		name: z.string().trim().min(1),
		stage: z.string().trim().min(1).optional(),
		failureReason: z.string().trim().min(1).optional(),
		// How many times a job of this name has run in the pipeline, this run included.
		attempt: z.number().int().positive(),
		logTail: z.string().optional(),
	})
	.strict();
export type ForgeFailedJob = z.infer<typeof ForgeFailedJob>;

export const ForgeFailures = z
	.object({
		...EvidenceIdentity,
		pipeline: z.discriminatedUnion("available", [
			z.object({ available: z.literal(false) }).strict(),
			z
				.object({
					available: z.literal(true),
					id: z.string().trim().min(1),
					status: z.string().trim().min(1),
					kind: z.enum(PIPELINE_KINDS),
					// For a merge train, how many train pipelines in a row have failed
					// for this head. Otherwise 1.
					attempt: z.number().int().positive(),
					url: z.string().trim().min(1).optional(),
					failedJobs: z.array(ForgeFailedJob),
				})
				.strict(),
		]),
	})
	.strict();
export type ForgeFailures = z.infer<typeof ForgeFailures>;

const MutationBase = {
	approved: z.literal(true).optional(),
	dryRun: z.boolean().optional(),
};

function approvedMutation<T extends z.ZodRawShape>(shape: T) {
	return z
		.object({ ...MutationBase, ...shape })
		.strict()
		.superRefine((input, ctx) => {
			if (input.dryRun !== true && input.approved !== true) {
				ctx.addIssue({
					code: "custom",
					path: ["approved"],
					message: "live forge mutations require approved: true",
				});
			}
		});
}

export const FindForgeChangesInput = z
	.object({
		sourceBranch: BranchName,
	})
	.strict();
export type FindForgeChangesInput = z.infer<typeof FindForgeChangesInput>;

export const RecentMergedForgeChangesInput = z
	.object({
		limit: z
			.number()
			.int()
			.positive()
			.max(MAX_RECENT_MERGED_LIMIT)
			.default(DEFAULT_RECENT_MERGED_LIMIT),
	})
	.strict();
export type RecentMergedForgeChangesInput = z.input<
	typeof RecentMergedForgeChangesInput
>;

export const BranchProtectionForgeInput = z
	.object({
		branch: BranchName.optional(),
	})
	.strict();
export type BranchProtectionForgeInput = z.input<
	typeof BranchProtectionForgeInput
>;

export const ReadForgeChangeInput = z
	.object({
		ref: ChangeRef,
	})
	.strict();
export type ReadForgeChangeInput = z.infer<typeof ReadForgeChangeInput>;

export const ReadForgeEvidenceInput = z
	.object({
		ref: ChangeRef,
		headRevision: Revision.optional(),
	})
	.strict();
export type ReadForgeEvidenceInput = z.infer<typeof ReadForgeEvidenceInput>;

export const ReadForgePipelineInput = z
	.object({
		revision: Revision,
	})
	.strict();
export type ReadForgePipelineInput = z.infer<typeof ReadForgePipelineInput>;

export const CreateForgeChangeInput = approvedMutation({
	draft: z.boolean(),
	title: z.string().trim().min(1),
	sourceBranch: BranchName,
	targetBranch: BranchName,
	description: z.string().default(""),
});
export type CreateForgeChangeInput = z.input<typeof CreateForgeChangeInput>;

export const SetForgeDraftInput = approvedMutation({
	ref: ChangeRef,
	draft: z.boolean(),
});
export type SetForgeDraftInput = z.input<typeof SetForgeDraftInput>;

export const PublishForgeNoteInput = approvedMutation({
	ref: ChangeRef,
	bodyPath: z.string().trim().min(1),
	anchor: ForgeAnchor.optional(),
});
export type PublishForgeNoteInput = z.input<typeof PublishForgeNoteInput>;

export const ReplyForgeDiscussionInput = approvedMutation({
	ref: ChangeRef,
	discussionId: z.string().trim().min(1),
	bodyPath: z.string().trim().min(1),
});
export type ReplyForgeDiscussionInput = z.input<
	typeof ReplyForgeDiscussionInput
>;

export const LandForgeChangeInput = approvedMutation({
	ref: ChangeRef,
	headRevision: Revision,
	kind: z.enum(["change", "archive"]),
	ticketKey: z.string().regex(/^[A-Z][A-Z0-9]+-\d+$/),
	ledgerPath: z.string().trim().min(1),
	runContractPath: z.string().trim().min(1),
	readNoteIds: z.array(z.string().trim().min(1)),
	trunkImpact: z
		.object({
			kind: z.enum(TRUNK_IMPACT_CLASSES),
			requiresReReview: z.boolean(),
			reason: z.string().optional(),
		})
		.superRefine((impact, ctx) => {
			if (
				(impact.kind === "overlapping-or-ci-config" ||
					impact.kind === "caller-or-dependency") &&
				!impact.requiresReReview
			) {
				ctx.addIssue({
					code: "custom",
					path: ["requiresReReview"],
					message: `trunkImpact kind '${impact.kind}' always requires re-review`,
				});
			}
		})
		.optional(),
	rebaseAttempts: z.number().int().nonnegative().optional(),
	maxRebaseAttempts: z.number().int().positive().optional(),
});
export type LandForgeChangeInput = z.input<typeof LandForgeChangeInput>;

export const ForgeLandResult = z
	.object({
		version: z.literal(1),
		provider: ProviderId,
		ref: ChangeRef,
		operation: z.literal("land"),
		decision: z.enum(["landed", "queued", "wait", "stop"]),
		reasons: z.array(z.string().min(1)),
		url: z.string().trim().min(1).optional(),
		mergedRevision: Revision.optional(),
		merged: z.boolean().optional(),
		queued: z.boolean().optional(),
	})
	.strict()
	.superRefine((result, ctx) => {
		if (result.decision === "queued") {
			if (result.merged !== false || result.queued !== true) {
				ctx.addIssue({
					code: "custom",
					path: ["queued"],
					message: "a queued land result is merged: false and queued: true",
				});
			}
			if (result.mergedRevision !== undefined) {
				ctx.addIssue({
					code: "custom",
					path: ["mergedRevision"],
					message: "a queued land result has no merged revision yet",
				});
			}
		}
	});
export type ForgeLandResult = z.infer<typeof ForgeLandResult>;

export const RetryForgePipelineInput = approvedMutation({
	ref: ChangeRef,
	headRevision: Revision,
	ticketKey: z.string().regex(/^[A-Z][A-Z0-9]+-\d+$/),
	runContractPath: z.string().trim().min(1),
});
export type RetryForgePipelineInput = z.input<typeof RetryForgePipelineInput>;

export const ForgeRetryResult = z
	.object({
		version: z.literal(1),
		provider: ProviderId,
		ref: ChangeRef,
		operation: z.literal("retry"),
		decision: z.enum(["retried", "stop"]),
		reasons: z.array(z.string().min(1)),
		retriedJobs: z.array(z.string().min(1)).optional(),
		mergeTrain: z.boolean().optional(),
		url: z.string().trim().min(1).optional(),
	})
	.strict();
export type ForgeRetryResult = z.infer<typeof ForgeRetryResult>;

export const ResolveForgeThreadInput = approvedMutation({
	ref: ChangeRef,
	discussionId: z.string().trim().min(1),
	headRevision: Revision,
	ticketKey: z.string().regex(/^[A-Z][A-Z0-9]+-\d+$/),
	runContractPath: z.string().trim().min(1),
	evidencePath: z.string().trim().min(1),
});
export type ResolveForgeThreadInput = z.input<typeof ResolveForgeThreadInput>;

export const THREAD_RESOLVE_REVIEWERS = [
	"code-review-max",
	"mr-review",
] as const;

export const ThreadReviewPass = z
	.object({
		reviewer: z.enum(THREAD_RESOLVE_REVIEWERS),
		headRevision: Revision,
		verdict: z.enum(["ready", "not-ready"]),
		blockingFindings: z.number().int().nonnegative(),
		safetyFloorViolations: z.number().int().nonnegative(),
		at: z.string().datetime({ offset: true }),
	})
	.strict();
export type ThreadReviewPass = z.infer<typeof ThreadReviewPass>;

// Written by the conductor from the address-comments reply and the review
// passes that followed it; the gate re-reads the thread from the forge.
export const ThreadResolveEvidence = z
	.object({
		version: z.literal(1),
		discussionId: z.string().trim().min(1),
		headRevision: Revision,
		addressed: z
			.object({
				kind: z.enum(["fix", "answer", "dispute"]),
				revision: Revision,
				noteId: z.string().trim().min(1),
				at: z.string().datetime({ offset: true }),
			})
			.strict(),
		reviews: z.array(ThreadReviewPass),
	})
	.strict();
export type ThreadResolveEvidence = z.infer<typeof ThreadResolveEvidence>;

export const ForgeResolveThreadResult = z
	.object({
		version: z.literal(1),
		provider: ProviderId,
		ref: ChangeRef,
		operation: z.literal("resolve-thread"),
		discussionId: z.string().trim().min(1),
		decision: z.enum(["resolved", "stop"]),
		reasons: z.array(z.string().min(1)),
		url: z.string().trim().min(1).optional(),
	})
	.strict();
export type ForgeResolveThreadResult = z.infer<typeof ForgeResolveThreadResult>;

const MUTATION_RECEIPT_OPERATIONS = [
	"create",
	"set-draft",
	"note",
	"reply",
	"land",
	"retry",
	"resolve-thread",
] as const;

export const ForgeReceipt = z
	.object({
		version: z.literal(1),
		provider: ProviderId,
		ref: ChangeRef,
		operation: z.enum(MUTATION_RECEIPT_OPERATIONS),
		url: z.string().trim().min(1).optional(),
		noteId: z.string().trim().min(1).optional(),
		discussionId: z.string().trim().min(1).optional(),
		draft: z.boolean().optional(),
		mergedRevision: Revision.optional(),
		retriedJobIds: z.array(z.string().trim().min(1)).nonempty().optional(),
		mergeTrain: z.literal(true).optional(),
		queued: z.literal(true).optional(),
	})
	.strict()
	.superRefine((receipt, ctx) => {
		if (receipt.queued && receipt.operation !== "land") {
			ctx.addIssue({
				code: "custom",
				path: ["queued"],
				message: "only a land receipt can be queued",
			});
		}
		if (receipt.operation === "land" && receipt.queued) {
			if (receipt.mergedRevision !== undefined) {
				ctx.addIssue({
					code: "custom",
					path: ["mergedRevision"],
					message: "a queued land receipt has no merged revision yet",
				});
			}
			return;
		}
		if (receipt.operation === "retry") {
			if (!receipt.retriedJobIds === !receipt.mergeTrain) {
				ctx.addIssue({
					code: "custom",
					path: ["retriedJobIds"],
					message:
						"retry receipt needs either the retried job ids or mergeTrain, not both",
				});
			}
			return;
		}
		const required: Array<keyof typeof receipt> =
			receipt.operation === "create"
				? ["url"]
				: receipt.operation === "set-draft"
					? ["draft"]
					: receipt.operation === "land"
						? ["mergedRevision"]
						: receipt.operation === "reply"
							? ["noteId", "discussionId"]
							: receipt.operation === "resolve-thread"
								? ["discussionId"]
								: ["noteId"];
		for (const field of required) {
			if (receipt[field] === undefined) {
				ctx.addIssue({
					code: "custom",
					path: [field],
					message: `${receipt.operation} receipt needs ${field}`,
				});
			}
		}
	});
export type ForgeReceipt = z.infer<typeof ForgeReceipt>;

export const ForgeDryRun = z
	.object({
		version: z.literal(1),
		provider: ProviderId,
		operation: z.enum(MUTATION_RECEIPT_OPERATIONS),
		dryRun: z.literal(true),
		input: z.unknown(),
	})
	.strict();
export type ForgeDryRun = z.infer<typeof ForgeDryRun>;

export type ForgeOperationResult =
	| ForgeFindResult
	| ForgeRecentMergedResult
	| ForgeBranchProtection
	| ForgeChange
	| ForgePipeline
	| ForgeFiles
	| ForgeDiff
	| ForgeCommits
	| ForgeDiscussions
	| ForgeAnchors
	| ForgeApprovals
	| ForgeFailures
	| ForgeReceipt
	| ForgeLandResult
	| ForgeRetryResult
	| ForgeResolveThreadResult
	| ForgeDryRun;

export function isForgeOperation(value: string): value is ForgeOperation {
	return FORGE_OPERATION_SET.has(value);
}

export function parseForgeOperationInput(
	operation: ForgeOperation,
	input: unknown,
): unknown {
	return operationSchema(operation).parse(input ?? {});
}

export function parseForgeOperationResult(
	operation: ForgeOperation,
	output: unknown,
): Exclude<ForgeOperationResult, ForgeDryRun> {
	const parsed = resultSchema(operation).parse(output) as Exclude<
		ForgeOperationResult,
		ForgeDryRun
	>;
	if (
		MUTATION_OPERATIONS.has(operation) &&
		"operation" in parsed &&
		parsed.operation !== operation
	) {
		throw new Error(
			"The forge provider returned a result for a different operation.",
		);
	}
	return parsed;
}

function operationSchema(operation: ForgeOperation): z.ZodType {
	switch (operation) {
		case "find":
			return FindForgeChangesInput;
		case "read":
			return ReadForgeChangeInput;
		case "pipeline":
			return ReadForgePipelineInput;
		case "files":
		case "diff":
		case "commits":
		case "discussions":
		case "anchors":
		case "approvals":
		case "failures":
			return ReadForgeEvidenceInput;
		case "create":
			return CreateForgeChangeInput;
		case "set-draft":
			return SetForgeDraftInput;
		case "note":
			return PublishForgeNoteInput;
		case "reply":
			return ReplyForgeDiscussionInput;
		case "land":
			return LandForgeChangeInput;
		case "retry":
			return RetryForgePipelineInput;
		case "resolve-thread":
			return ResolveForgeThreadInput;
		case "recent-merged":
			return RecentMergedForgeChangesInput;
		case "branch-protection":
			return BranchProtectionForgeInput;
	}
}

function resultSchema(operation: ForgeOperation): z.ZodType {
	switch (operation) {
		case "find":
			return ForgeFindResult;
		case "recent-merged":
			return ForgeRecentMergedResult;
		case "branch-protection":
			return ForgeBranchProtection;
		case "read":
			return ForgeChange;
		case "pipeline":
			return ForgePipeline;
		case "files":
			return ForgeFiles;
		case "diff":
			return ForgeDiff;
		case "commits":
			return ForgeCommits;
		case "discussions":
			return ForgeDiscussions;
		case "anchors":
			return ForgeAnchors;
		case "approvals":
			return ForgeApprovals;
		case "failures":
			return ForgeFailures;
		case "create":
		case "set-draft":
		case "note":
		case "reply":
		case "land":
		case "retry":
		case "resolve-thread":
			return ForgeReceipt;
	}
}

function requestedRef(
	operation: ForgeOperation,
	input: unknown,
): string | undefined {
	if (
		operation === "find" ||
		operation === "create" ||
		operation === "recent-merged" ||
		operation === "branch-protection"
	) {
		return undefined;
	}
	if (
		typeof input === "object" &&
		input !== null &&
		"ref" in input &&
		typeof input.ref === "string"
	) {
		return input.ref;
	}
	return undefined;
}

function assertRequestedRevision(
	operation: ForgeOperation,
	input: unknown,
	result: Exclude<ForgeOperationResult, ForgeDryRun>,
): void {
	if (operation !== "pipeline" || !("revision" in result)) return;
	if (
		typeof input === "object" &&
		input !== null &&
		"revision" in input &&
		input.revision !== result.revision
	) {
		throw new Error(
			"The forge provider returned pipeline evidence for a different revision.",
		);
	}
}

function assertBoundResult(
	result: Exclude<ForgeOperationResult, ForgeDryRun>,
	provider: string,
	ref: string | undefined,
): void {
	if (result.provider !== provider) {
		throw new Error(
			"The forge provider returned a result for a different provider.",
		);
	}
	if ("changes" in result) {
		for (const change of result.changes) {
			if ("provider" in change && change.provider !== provider) {
				throw new Error(
					"The forge provider returned a result for a different provider.",
				);
			}
		}
		return;
	}
	if (ref !== undefined && "ref" in result && result.ref !== ref) {
		throw new Error(
			"The forge provider returned a result for a different change.",
		);
	}
}

function requireCapability(
	runtime: RuntimeManifest,
	id: "forge.change" | "review.publish",
): { provider: string; invocation: string } {
	const descriptor = lookupCapability(runtime, id);
	if (
		!descriptor?.available ||
		!descriptor.provider ||
		!descriptor.invocation
	) {
		throw new Error(missingCapability(id).remedy);
	}
	return {
		provider: descriptor.provider,
		invocation: descriptor.invocation,
	};
}

function executablePath(invocation: string): string {
	if (!invocation.startsWith("exec:")) {
		throw new Error(
			"The forge provider needs an executable bridge invocation.",
		);
	}
	const executable = invocation.slice("exec:".length);
	if (!isAbsolute(executable)) {
		throw new Error("The forge adapter executable must be an absolute path.");
	}
	return executable;
}

function resolvePublicationBody(
	bodyPath: string,
	repositoryRoot: string,
): string {
	const resolved = isAbsolute(bodyPath)
		? bodyPath
		: join(repositoryRoot, bodyPath);
	const check = checkNotePublication(
		{ bodyPath: resolved, repoRoot: repositoryRoot },
		{
			realpath: realpathSync,
			readFile: (path) => readFileSync(path, "utf8"),
		},
	);
	if (!check.allowed) {
		throw new Error(check.reason ?? "Note publication refused.");
	}
	const body = readFileSync(realpathSync(resolved), "utf8");
	if (body.trim().length === 0) {
		throw new Error("The note body is empty.");
	}
	return body;
}

function adapterInput(
	operation: ForgeOperation,
	parsed: unknown,
	body?: string,
): unknown {
	if (typeof parsed !== "object" || parsed === null) return parsed;
	const rest = Object.fromEntries(
		Object.entries(parsed as Record<string, unknown>).filter(
			([key]) => key !== "dryRun" && key !== "bodyPath",
		),
	);
	if (PUBLICATION_OPERATIONS.has(operation)) {
		return { ...rest, body };
	}
	return rest;
}

async function invokeForgeAdapter(options: {
	provider: string;
	executable: string;
	operation: ForgeOperation;
	repositoryRoot: string;
	input: unknown;
}): Promise<Exclude<ForgeOperationResult, ForgeDryRun>> {
	const proc = Bun.spawn([options.executable, options.operation], {
		cwd: options.repositoryRoot,
		stdin: "pipe",
		stdout: "pipe",
		stderr: "pipe",
	});
	proc.stdin.write(
		JSON.stringify({
			version: PROVIDER_PROTOCOL_VERSION,
			provider: options.provider,
			repositoryRoot: options.repositoryRoot,
			input: options.input,
		}),
	);
	proc.stdin.end();
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0) {
		throw new Error(
			providerFailureMessage({
				subject: "The forge provider",
				operation: options.operation,
				code,
				stderr,
			}),
		);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(stdout) as unknown;
	} catch {
		throw new Error("The forge provider returned invalid JSON.");
	}
	const result = parseForgeOperationResult(options.operation, parsed);
	assertBoundResult(
		result,
		options.provider,
		requestedRef(options.operation, options.input),
	);
	assertRequestedRevision(options.operation, options.input, result);
	return result;
}

function repositoryPath(path: string, repositoryRoot: string): string {
	return isAbsolute(path) ? path : join(repositoryRoot, path);
}

function readRunContract(options: {
	path: string;
	repositoryRoot: string;
	stage: string;
	ticketKey: string;
}): {
	contract: { ok: boolean; reason?: string };
	frozen?: FrozenRunContract;
} {
	try {
		const frozen = parseFrozenRunContract(
			JSON.parse(
				readFileSync(
					repositoryPath(options.path, options.repositoryRoot),
					"utf8",
				),
			),
		);
		return {
			frozen,
			contract: checkRunContract({
				frozen,
				constitution: loadConstitution(),
				stage: options.stage,
				ticketKey: options.ticketKey,
			}),
		};
	} catch (error) {
		return {
			contract: {
				ok: false,
				reason: error instanceof Error ? error.message : String(error),
			},
		};
	}
}

function retryOutcome(
	provider: string,
	ref: string,
	decision: "retried" | "stop",
	reasons: string[],
	extra: { retriedJobs?: string[]; mergeTrain?: boolean; url?: string } = {},
): ForgeRetryResult {
	return ForgeRetryResult.parse({
		version: 1,
		provider,
		ref,
		operation: "retry",
		decision,
		reasons,
		...extra,
	});
}

// Retries a failed pipeline at most once, and only when every failed job is
// known infrastructure and the frozen run contract allows it. The attempt
// count comes from the forge, so a retry that fails again always stops.
async function runRetry(options: {
	provider: string;
	executable: string;
	repositoryRoot: string;
	input: z.output<typeof RetryForgePipelineInput>;
}): Promise<ForgeRetryResult | ForgeDryRun> {
	const { input, provider, executable, repositoryRoot } = options;
	const { contract, frozen } = readRunContract({
		path: input.runContractPath,
		repositoryRoot,
		stage: "auto",
		ticketKey: input.ticketKey,
	});
	const failures = (await invokeForgeAdapter({
		provider,
		executable,
		operation: "failures",
		repositoryRoot,
		input: { ref: input.ref, headRevision: input.headRevision },
	})) as ForgeFailures;
	const gate = decideRetry({
		headRevision: input.headRevision,
		failures,
		contract,
		allowedRetries: frozen?.ciRetry?.infrastructure ?? 0,
	});
	if (gate.decision === "stop") {
		return retryOutcome(provider, input.ref, "stop", gate.reasons);
	}
	const request = {
		ref: input.ref,
		headRevision: input.headRevision,
		...("mergeTrain" in gate ? { mergeTrain: true } : { jobIds: gate.jobIds }),
	};
	if (input.dryRun === true) {
		return ForgeDryRun.parse({
			version: 1,
			provider,
			operation: "retry",
			dryRun: true,
			input: request,
		});
	}
	const receipt = (await invokeForgeAdapter({
		provider,
		executable,
		operation: "retry",
		repositoryRoot,
		input: { ...request, approved: true },
	})) as ForgeReceipt;
	const asked = "mergeTrain" in gate ? [] : [...gate.jobIds].sort();
	const done = [...(receipt.retriedJobIds ?? [])].sort();
	if (
		"mergeTrain" in gate
			? receipt.mergeTrain !== true
			: done.join("\n") !== asked.join("\n")
	) {
		throw new Error(
			"The forge provider's retry receipt does not match what was asked for.",
		);
	}
	return retryOutcome(provider, input.ref, "retried", [], {
		retriedJobs: gate.jobNames,
		...("mergeTrain" in gate ? { mergeTrain: true } : {}),
		...(receipt.url ? { url: receipt.url } : {}),
	});
}

export interface ThreadResolveGateInput {
	request: { discussionId: string; headRevision: string };
	contract: ContractCheckResult;
	autonomy: Autonomy;
	permittedWrites: readonly string[];
	change: {
		state: "open" | "closed" | "merged";
		revisions: { head: string };
	};
	discussions: {
		headRevision: string;
		discussions: Array<{
			id: string;
			resolved: boolean;
			notes: Array<{
				id: string;
				author: string;
				body: string;
				system: boolean;
				createdAt?: string;
			}>;
		}>;
	};
	evidence?: ThreadResolveEvidence;
	// The operator and factory identities; a later note from anyone else is a dispute.
	trustedAuthors: readonly string[];
}

export type ThreadResolveDecision =
	| { decision: "resolve"; reasons: [] }
	| { decision: "stop"; reasons: string[] };

const DISPUTE_REPLY = /\bdisputed\b[^\n]*\bhuman decides\b/i;

// Every check must hold at one head; any missing, stale, or contrary
// evidence stops and leaves the thread for a person.
export function decideThreadResolve(
	input: ThreadResolveGateInput,
): ThreadResolveDecision {
	const stop: string[] = [];
	const head = input.request.headRevision;
	if (input.autonomy !== "permissive") {
		stop.push(
			'This run is strict, so threads stay with a person. Only a run contract approved with autonomy "permissive" lets the factory resolve one.',
		);
	}
	if (!input.permittedWrites.includes(THREAD_RESOLVE_WRITE)) {
		stop.push(
			`The run contract does not permit the '${THREAD_RESOLVE_WRITE}' write.`,
		);
	}
	if (!input.contract.ok) {
		stop.push(
			`The run contract does not allow resolving threads: ${input.contract.reason ?? "it could not be checked"}.`,
		);
	}
	if (input.change.state !== "open") stop.push("The change is not open.");
	if (input.change.revisions.head !== head) {
		stop.push("The change has new commits since the thread was addressed.");
	}
	if (input.discussions.headRevision !== head) {
		stop.push("The thread was not read at the head being resolved.");
	}
	const thread = input.discussions.discussions.find(
		(discussion) => discussion.id === input.request.discussionId,
	);
	if (!thread) {
		stop.push("The thread is not on the change.");
	} else if (thread.resolved) {
		stop.push("The thread is already resolved.");
	}

	const evidence = input.evidence;
	if (!evidence) {
		stop.push("There is no valid evidence that the thread was addressed.");
		return { decision: "stop", reasons: stop };
	}
	if (evidence.discussionId !== input.request.discussionId) {
		stop.push("The evidence is for a different thread.");
	}
	if (evidence.headRevision !== head) {
		stop.push("The evidence was recorded at a different head.");
	}
	const addressed = evidence.addressed;
	if (addressed.kind === "dispute") {
		stop.push("The reply disputes the comment, so a person decides.");
	}
	if (addressed.revision !== head) {
		stop.push("The thread was addressed at a different commit.");
	}

	const notes = thread?.notes ?? [];
	const replyAt = notes.findIndex((note) => note.id === addressed.noteId);
	const reply = replyAt >= 0 ? notes[replyAt] : undefined;
	if (!reply || reply.system) {
		stop.push("The thread has no reply that addressed it.");
	} else if (DISPUTE_REPLY.test(reply.body)) {
		stop.push("The reply disputes the comment, so a person decides.");
	}
	const trusted = new Set(input.trustedAuthors);
	const later = replyAt >= 0 ? notes.slice(replyAt + 1) : [];
	if (later.some((note) => !note.system && !trusted.has(note.author))) {
		stop.push("A person replied after the fix, so the thread stays open.");
	}

	const addressedAt = Math.max(
		Date.parse(addressed.at),
		reply?.createdAt ? Date.parse(reply.createdAt) : Number.NEGATIVE_INFINITY,
	);
	for (const reviewer of THREAD_RESOLVE_REVIEWERS) {
		const passes = evidence.reviews.filter(
			(pass) =>
				pass.reviewer === reviewer &&
				pass.headRevision === head &&
				Date.parse(pass.at) > addressedAt,
		);
		if (passes.length === 0) {
			stop.push(`No ${reviewer} pass ran at this head after the reply.`);
			continue;
		}
		if (passes.some((pass) => pass.verdict !== "ready")) {
			stop.push(`The ${reviewer} pass at this head is not ready.`);
		}
		if (passes.some((pass) => pass.blockingFindings > 0)) {
			stop.push(`The ${reviewer} pass at this head has blocking findings.`);
		}
	}
	if (
		evidence.reviews.some(
			(pass) => pass.headRevision === head && pass.safetyFloorViolations > 0,
		)
	) {
		stop.push(
			"A review at this head found a safety-floor violation, so a person decides.",
		);
	}
	if (stop.length > 0) return { decision: "stop", reasons: stop };
	return { decision: "resolve", reasons: [] };
}

function resolveThreadOutcome(
	provider: string,
	ref: string,
	discussionId: string,
	decision: "resolved" | "stop",
	reasons: string[],
	extra: { url?: string } = {},
): ForgeResolveThreadResult {
	return ForgeResolveThreadResult.parse({
		version: 1,
		provider,
		ref,
		operation: "resolve-thread",
		discussionId,
		decision,
		reasons,
		...extra,
	});
}

function readThreadEvidence(
	path: string,
	repositoryRoot: string,
): ThreadResolveEvidence | undefined {
	try {
		const parsed = ThreadResolveEvidence.safeParse(
			JSON.parse(readFileSync(repositoryPath(path, repositoryRoot), "utf8")),
		);
		return parsed.success ? parsed.data : undefined;
	} catch {
		return undefined;
	}
}

async function runResolveThread(options: {
	provider: string;
	executable: string;
	repositoryRoot: string;
	input: z.output<typeof ResolveForgeThreadInput>;
}): Promise<ForgeResolveThreadResult | ForgeDryRun> {
	const { input, provider, executable, repositoryRoot } = options;
	const read = (operation: ForgeOperation, request: unknown) =>
		invokeForgeAdapter({
			provider,
			executable,
			operation,
			repositoryRoot,
			input: request,
		});
	const { contract, frozen } = readRunContract({
		path: input.runContractPath,
		repositoryRoot,
		stage: "address-comments",
		ticketKey: input.ticketKey,
	});
	const permissive =
		frozen && contract.ok
			? checkPermissiveWrite({
					frozen,
					constitution: loadConstitution(),
					stage: "address-comments",
					write: THREAD_RESOLVE_WRITE,
				})
			: contract;
	const change = (await read("read", { ref: input.ref })) as ForgeChange;
	const discussions = (await read("discussions", {
		ref: input.ref,
		headRevision: input.headRevision,
	})) as ForgeDiscussions;
	const gate = decideThreadResolve({
		request: input,
		contract: permissive,
		autonomy: frozen ? effectiveAutonomy(frozen) : "strict",
		permittedWrites: frozen?.permittedWrites ?? [],
		change,
		discussions,
		evidence: readThreadEvidence(input.evidencePath, repositoryRoot),
		trustedAuthors: [change.author, ...loadConfig().factoryAuthors],
	});
	if (gate.decision === "stop") {
		return resolveThreadOutcome(
			provider,
			input.ref,
			input.discussionId,
			"stop",
			gate.reasons,
		);
	}
	const request = {
		ref: input.ref,
		discussionId: input.discussionId,
		headRevision: input.headRevision,
	};
	if (input.dryRun === true) {
		return ForgeDryRun.parse({
			version: 1,
			provider,
			operation: "resolve-thread",
			dryRun: true,
			input: request,
		});
	}
	const receipt = (await read("resolve-thread", {
		...request,
		approved: true,
	})) as ForgeReceipt;
	if (receipt.discussionId !== input.discussionId) {
		throw new Error(
			"The forge provider resolved a different thread than was asked for.",
		);
	}
	return resolveThreadOutcome(
		provider,
		input.ref,
		input.discussionId,
		"resolved",
		[],
		receipt.url ? { url: receipt.url } : {},
	);
}

function landOutcome(
	provider: string,
	ref: string,
	decision: "landed" | "queued" | "wait" | "stop",
	reasons: string[],
	extra: {
		url?: string;
		mergedRevision?: string;
		merged?: boolean;
		queued?: boolean;
	} = {},
): ForgeLandResult {
	return ForgeLandResult.parse({
		version: 1,
		provider,
		ref,
		operation: "land",
		decision,
		reasons,
		...extra,
	});
}

async function runLand(options: {
	provider: string;
	executable: string;
	repositoryRoot: string;
	input: z.output<typeof LandForgeChangeInput>;
}): Promise<ForgeLandResult | ForgeDryRun> {
	const { input, provider, executable, repositoryRoot } = options;
	const read = (operation: ForgeOperation, request: unknown) =>
		invokeForgeAdapter({
			provider,
			executable,
			operation,
			repositoryRoot,
			input: request,
		});
	const evidence = { ref: input.ref, headRevision: input.headRevision };
	const change = (await read("read", { ref: input.ref })) as ForgeChange;
	const approvals = (await read("approvals", evidence)) as ForgeApprovals;
	const discussions = (await read("discussions", evidence)) as ForgeDiscussions;
	const files =
		input.kind === "archive"
			? ((await read("files", evidence)) as ForgeFiles)
			: undefined;

	let ledger = "";
	try {
		ledger = readFileSync(
			repositoryPath(input.ledgerPath, repositoryRoot),
			"utf8",
		);
	} catch {
		ledger = "";
	}
	const { contract, frozen } = readRunContract({
		path: input.runContractPath,
		repositoryRoot,
		stage: "land",
		ticketKey: input.ticketKey,
	});
	const contractHash = frozen?.contractHash;

	const config = loadConfig();
	const settle = decideSettle({
		discussions,
		approvals,
		operators: [change.author, ...config.factoryAuthors],
		now: new Date(),
		windowMinutes: config.reviewSettleMinutes,
		quietHours: parseQuietHours(config.reviewQuietHours, config.reviewTimeZone),
	});
	const gate = decideLand({
		request: input,
		change,
		approvals,
		discussions,
		files,
		ledger,
		contract,
		contractHash,
		settle,
		...(input.trunkImpact ? { trunkImpact: input.trunkImpact } : {}),
		...(input.rebaseAttempts !== undefined
			? { rebaseAttempts: input.rebaseAttempts }
			: {}),
		...(input.maxRebaseAttempts !== undefined
			? { maxRebaseAttempts: input.maxRebaseAttempts }
			: {}),
	});
	if (gate.decision !== "land") {
		return landOutcome(provider, input.ref, gate.decision, gate.reasons);
	}
	const request = { ref: input.ref, headRevision: input.headRevision };
	if (input.dryRun === true) {
		return ForgeDryRun.parse({
			version: 1,
			provider,
			operation: "land",
			dryRun: true,
			input: request,
		});
	}
	const receipt = (await read("land", {
		...request,
		approved: true,
	})) as ForgeReceipt;
	if (receipt.queued === true) {
		return landOutcome(
			provider,
			input.ref,
			"queued",
			[
				"The forge accepted the change into its merge queue; it is not merged yet. Read the change until its state is merged before marking it merged or archiving.",
			],
			{
				merged: false,
				queued: true,
				...(receipt.url ? { url: receipt.url } : {}),
			},
		);
	}
	return landOutcome(provider, input.ref, "landed", [], {
		...(receipt.url ? { url: receipt.url } : {}),
		...(receipt.mergedRevision
			? { mergedRevision: receipt.mergedRevision }
			: {}),
	});
}

export async function planForgeOperation(options: {
	operation: string;
	repositoryRoot: string;
	runtime: RuntimeManifest;
	input?: unknown;
}): Promise<
	| {
			transport: "mcp";
			provider: string;
			operation: ForgeOperation;
			tool: { server: string; name: string };
			arguments: Record<string, unknown>;
	  }
	| { transport: "adapter"; provider: string; operation: ForgeOperation }
> {
	if (HUMAN_OWNED_OPERATIONS.has(options.operation)) {
		throw new Error(
			"Merge, close, and discussion resolution stay with a human.",
		);
	}
	if (!isForgeOperation(options.operation)) {
		throw new Error(`Unsupported forge operation '${options.operation}'.`);
	}
	const input = parseForgeOperationInput(options.operation, options.input);
	const advertised = lookupCapability(options.runtime, "forge.change");
	if (GATED_OPERATIONS.has(options.operation)) {
		if (
			!advertised?.available ||
			!advertised.provider ||
			!advertised.invocation
		) {
			throw new Error(
				options.operation === "land"
					? "Landing a change needs the executable forge adapter; session tools never merge. Leave the merge to a person."
					: options.operation === "retry"
						? "Retrying CI needs the executable forge adapter; session tools never retry. Leave the retry to a person."
						: "Resolving a thread needs the executable forge adapter; session tools never resolve threads. Leave the thread to a person.",
			);
		}
		executablePath(advertised.invocation);
		return {
			transport: "adapter",
			provider: advertised.provider,
			operation: options.operation,
		};
	}
	const inventory = await loadMcpInventory(
		options.repositoryRoot,
		resolveHostId({ runtime: options.runtime }),
	);
	const route = routeMcpInventory(inventory);
	const provider =
		advertised?.available && advertised.provider
			? advertised.provider
			: mcpFamily(route, "forge")?.provider;
	if (!provider) {
		throw new Error(missingCapability("forge.change").remedy);
	}
	if (PUBLICATION_OPERATIONS.has(options.operation)) {
		const review = lookupCapability(options.runtime, "review.publish");
		if (review?.available && review.provider && review.provider !== provider) {
			throw new Error(
				"Change inspection and review publication name different providers. Advertise the same provider on both capabilities in the runtime manifest.",
			);
		}
	}
	let body: string | undefined;
	if (options.operation === "note" || options.operation === "reply") {
		const publication = input as { bodyPath: string };
		body = resolvePublicationBody(publication.bodyPath, options.repositoryRoot);
	}
	const request = adapterInput(options.operation, input, body);
	const rawPlan = planMcpOperation({
		route,
		kind: "forge",
		operation: options.operation,
		provider,
		input: {
			...((typeof request === "object" && request !== null
				? request
				: {}) as Record<string, unknown>),
		},
	});
	const planned = rawPlan
		? addMcpProviderContext(rawPlan, {
				repository: await repositoryIdentity(options.repositoryRoot),
			})
		: undefined;
	if (planned) {
		return {
			transport: "mcp",
			provider,
			operation: options.operation,
			tool: planned.tool,
			arguments: planned.arguments,
		};
	}
	if (!advertised?.available || !advertised.invocation) {
		throw new Error(missingCapability("forge.change").remedy);
	}
	executablePath(advertised.invocation);
	return {
		transport: "adapter",
		provider,
		operation: options.operation,
	};
}

export function normalizeForgeSessionResult(options: {
	operation: string;
	provider: string;
	raw: unknown;
	input?: unknown;
}): Exclude<ForgeOperationResult, ForgeDryRun> {
	if (!isForgeOperation(options.operation)) {
		throw new Error(`Unsupported forge operation '${options.operation}'.`);
	}
	if (options.operation === "land") {
		throw new Error("Session tools never land a change.");
	}
	if (options.operation === "retry") {
		throw new Error("Session tools never retry CI.");
	}
	if (options.operation === "resolve-thread") {
		throw new Error("Session tools never resolve threads.");
	}
	try {
		return parseForgeOperationResult(options.operation, options.raw);
	} catch {
		const mapped = mapMcpForgeResult({
			provider: options.provider,
			operation: options.operation,
			raw: options.raw,
			input: options.input,
		});
		const result = parseForgeOperationResult(options.operation, mapped);
		assertBoundResult(
			result,
			options.provider,
			requestedRef(options.operation, options.input),
		);
		assertRequestedRevision(options.operation, options.input, result);
		return result;
	}
}

export async function runForgeOperation(options: {
	operation: string;
	repositoryRoot: string;
	runtime: RuntimeManifest;
	input?: unknown;
}): Promise<ForgeOperationResult> {
	if (HUMAN_OWNED_OPERATIONS.has(options.operation)) {
		throw new Error(
			"Merge, close, and discussion resolution stay with a human.",
		);
	}
	if (!isForgeOperation(options.operation)) {
		throw new Error(`Unsupported forge operation '${options.operation}'.`);
	}
	const input = parseForgeOperationInput(options.operation, options.input);
	const forge = requireCapability(options.runtime, "forge.change");
	const review = PUBLICATION_OPERATIONS.has(options.operation)
		? requireCapability(options.runtime, "review.publish")
		: undefined;
	if (review && review.provider !== forge.provider) {
		throw new Error(
			"Change inspection and review publication name different providers. Advertise the same provider on both capabilities in the runtime manifest.",
		);
	}
	const invocation = review?.invocation ?? forge.invocation;
	const executable = executablePath(invocation);
	if (review) executablePath(forge.invocation);

	let body: string | undefined;
	if (options.operation === "note" || options.operation === "reply") {
		const publication = input as { bodyPath: string };
		body = resolvePublicationBody(publication.bodyPath, options.repositoryRoot);
	}

	if (options.operation === "land") {
		return runLand({
			provider: forge.provider,
			executable,
			repositoryRoot: options.repositoryRoot,
			input: input as z.output<typeof LandForgeChangeInput>,
		});
	}
	if (options.operation === "retry") {
		return runRetry({
			provider: forge.provider,
			executable,
			repositoryRoot: options.repositoryRoot,
			input: input as z.output<typeof RetryForgePipelineInput>,
		});
	}
	if (options.operation === "resolve-thread") {
		return runResolveThread({
			provider: forge.provider,
			executable,
			repositoryRoot: options.repositoryRoot,
			input: input as z.output<typeof ResolveForgeThreadInput>,
		});
	}

	const request = adapterInput(options.operation, input, body);
	const dryRun =
		MUTATION_OPERATIONS.has(options.operation) &&
		typeof input === "object" &&
		input !== null &&
		"dryRun" in input &&
		input.dryRun === true;
	if (dryRun) {
		return ForgeDryRun.parse({
			version: 1,
			provider: forge.provider,
			operation: options.operation,
			dryRun: true,
			input: request,
		});
	}

	return invokeForgeAdapter({
		provider: forge.provider,
		executable,
		operation: options.operation,
		repositoryRoot: options.repositoryRoot,
		input: request,
	});
}

export type ForgeCliCommand =
	| { kind: "help"; operation?: string }
	| { kind: "usage"; message: string }
	| {
			kind: "plan";
			operation: string;
			repositoryRoot?: string;
			manifestPath?: string;
			inputPath: string;
	  }
	| {
			kind: "normalize";
			operation: string;
			provider: string;
			rawPath: string;
			inputPath?: string;
	  }
	| {
			kind: "run";
			operation: string;
			repositoryRoot?: string;
			manifestPath?: string;
			inputPath: string;
	  };

const FORGE_DIRECT_USAGE = `usage: forge-provider.ts <${FORGE_OPERATIONS.join("|")}> [<repository-root> <runtime-manifest>] <input.json>`;
const FORGE_PLAN_USAGE =
	"usage: forge-provider.ts plan <operation> [<repository-root> <runtime-manifest>] <input.json>";
const FORGE_NORMALIZE_USAGE =
	"usage: forge-provider.ts normalize <operation> <provider> <raw.json> [input.json]";

export function parseForgeCliArgs(argv: readonly string[]): ForgeCliCommand {
	if (isHelpRequest(argv)) {
		return { kind: "help", operation: argv[1] };
	}
	const [first, ...rest] = argv;
	if (!first || rest.some((arg) => arg === "")) {
		return { kind: "usage", message: FORGE_DIRECT_USAGE };
	}
	if (first === "plan") {
		if (rest.length === 2) {
			const [operation, inputPath] = rest as [string, string];
			return { kind: "plan", operation, inputPath };
		}
		if (rest.length === 4) {
			const [operation, repositoryRoot, manifestPath, inputPath] = rest as [
				string,
				string,
				string,
				string,
			];
			return {
				kind: "plan",
				operation,
				repositoryRoot,
				manifestPath,
				inputPath,
			};
		}
		return { kind: "usage", message: FORGE_PLAN_USAGE };
	}
	if (first === "normalize") {
		if (rest.length === 3) {
			const [operation, provider, rawPath] = rest as [string, string, string];
			return { kind: "normalize", operation, provider, rawPath };
		}
		if (rest.length === 4) {
			const [operation, provider, rawPath, inputPath] = rest as [
				string,
				string,
				string,
				string,
			];
			return { kind: "normalize", operation, provider, rawPath, inputPath };
		}
		return { kind: "usage", message: FORGE_NORMALIZE_USAGE };
	}
	if (rest.length === 1) {
		const [inputPath] = rest as [string];
		return { kind: "run", operation: first, inputPath };
	}
	if (rest.length === 3) {
		const [repositoryRoot, manifestPath, inputPath] = rest as [
			string,
			string,
			string,
		];
		return {
			kind: "run",
			operation: first,
			repositoryRoot,
			manifestPath,
			inputPath,
		};
	}
	return { kind: "usage", message: FORGE_DIRECT_USAGE };
}

export function forgeProviderHelp(operation?: string): string {
	return helpText({
		usage: [
			"forge-provider.ts <operation> [<repository-root> <runtime-manifest>] <input.json>",
			"forge-provider.ts plan <operation> [<repository-root> <runtime-manifest>] <input.json>",
			"forge-provider.ts normalize <operation> <provider> <raw.json> [input.json]",
			"forge-provider.ts --help [operation]",
		],
		inputs: Object.fromEntries(
			FORGE_OPERATIONS.map((name) => [name, operationSchema(name)]),
		),
		notes: [
			"Omit <repository-root> and <runtime-manifest> to resolve the current git repository and FACTORY_ROOT/runtime-manifest.json (falling back to DELIVERY_FACTORY_ROOT or the script root).",
			"A field marked ? is optional. Mutations also need approved: true; a dry run sets dryRun: true instead.",
		],
		operation,
	});
}

if (import.meta.main) {
	const command = parseForgeCliArgs(process.argv.slice(2));
	try {
		if (command.kind === "help") {
			console.log(forgeProviderHelp(command.operation));
			process.exit(0);
		}
		if (command.kind === "usage") {
			console.error(command.message);
			process.exit(2);
		}
		if (command.kind === "plan") {
			const repositoryRoot =
				command.repositoryRoot ?? resolveGitRepositoryRoot();
			const manifestPath = command.manifestPath ?? defaultRuntimeManifestPath();
			const result = await planForgeOperation({
				operation: command.operation,
				repositoryRoot,
				runtime: await loadRuntimeManifest(manifestPath),
				input: await Bun.file(command.inputPath).json(),
			});
			console.log(JSON.stringify(result, null, 2));
		} else if (command.kind === "normalize") {
			const result = normalizeForgeSessionResult({
				operation: command.operation,
				provider: command.provider,
				raw: await Bun.file(command.rawPath).json(),
				input: command.inputPath
					? await Bun.file(command.inputPath).json()
					: undefined,
			});
			console.log(JSON.stringify(result, null, 2));
		} else {
			const repositoryRoot =
				command.repositoryRoot ?? resolveGitRepositoryRoot();
			const manifestPath = command.manifestPath ?? defaultRuntimeManifestPath();
			const result = await runForgeOperation({
				operation: command.operation,
				repositoryRoot,
				runtime: await loadRuntimeManifest(manifestPath),
				input: await Bun.file(command.inputPath).json(),
			});
			console.log(JSON.stringify(result, null, 2));
			if ("decision" in result && result.operation === "land") {
				process.exit(
					result.decision === "landed"
						? 0
						: result.decision === "wait" || result.decision === "queued"
							? 3
							: 1,
				);
			}
			if ("decision" in result && result.operation === "retry") {
				process.exit(result.decision === "retried" ? 0 : 1);
			}
			if ("decision" in result && result.operation === "resolve-thread") {
				process.exit(result.decision === "resolved" ? 0 : 1);
			}
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
