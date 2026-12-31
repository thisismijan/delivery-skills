import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { FastSafetyFloor } from "./fast-dispatch";
import { safeGit } from "./safe-git";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const FORMAL_VERIFY_VALIDATE_INVOCATION = "scripts/formal-verify.ts validate <artifact.json>";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const FORMAL_VERIFY_DRIFT_INVOCATION = "scripts/formal-verify.ts drift <repoRoot> <artifact.json>";

// Stateful subsystems a formal model is worth its upkeep on. The first two are
// named safety floors in fast-dispatch; the rest are the same family of
// stateful hazards (retries, state machines, consensus, lock or lease or
// dedupe protocols, idempotency).
export const FORMAL_VERIFY_SUBSYSTEMS = [
	"concurrency",
	"distributed-state",
	"retries",
	"state-machine",
	"consensus",
	"lease-dedupe",
	"idempotency",
] as const;
export type FormalVerifySubsystem = (typeof FORMAL_VERIFY_SUBSYSTEMS)[number];

// Compile-time alignment: these subsystems must stay named safety floors.
export const FORMAL_VERIFY_SAFETY_FLOOR_SUBSYSTEMS = [
	"concurrency",
	"distributed-state",
] as const satisfies readonly FastSafetyFloor[];

const SUBSYSTEM_TEXT_PATTERNS: Array<{
	subsystem: FormalVerifySubsystem;
	pattern: RegExp;
}> = [
	{
		subsystem: "concurrency",
		pattern:
			/\b(concurren(?:t|cy)|race\s+conditions?|data\s+races?|dead-?locks?|live-?locks?|mutex(?:es)?|semaphores?|thread[- ]safe(?:ty)?|multi-?thread(?:ed|ing)?|lock\s+(?:ordering|contention|acquisition)|critical\s+sections?)\b/i,
	},
	{
		subsystem: "distributed-state",
		pattern:
			/\b(distributed\s+(?:state|system|lock|queue|transaction)s?|replicas?|replicat(?:e|es|ed|ing|ion)|eventual(?:ly)?\s+consisten(?:t|cy)|split[- ]brain|multi-?node|cross-?node|sharded\s+state)\b/i,
	},
	{
		subsystem: "retries",
		pattern:
			/\b(retr(?:y|ies|ied|ying)|backoff|redeliver(?:y|ies|ed)?|at-least-once|exactly-once)\b/i,
	},
	{
		subsystem: "state-machine",
		pattern: /\b(state\s+machines?|finite[- ]state|state\s+transitions?)\b/i,
	},
	{
		subsystem: "consensus",
		pattern:
			/\b(consensus|raft|paxos|quorum|leader\s+election|two-phase\s+commit)\b/i,
	},
	{
		subsystem: "lease-dedupe",
		pattern:
			/\b(leases?|lease\s+(?:expiry|renewal)|de-?dup(?:e|es|ed|lication|licate)?|distributed\s+lock)\b/i,
	},
	{
		subsystem: "idempotency",
		pattern: /\b(idempoten(?:t|cy)|idempotency[- ]keys?)\b/i,
	},
];

const SUBSYSTEM_PATH_PATTERNS: Array<{
	subsystem: FormalVerifySubsystem;
	pattern: RegExp;
}> = [
	{
		subsystem: "concurrency",
		pattern:
			/(^|[\/._-])(concurren(?:t|cy)|mutex|semaphore|locking|deadlock|race)([\/._-]|$)/i,
	},
	{
		subsystem: "distributed-state",
		pattern:
			/(^|[\/._-])(distributed|replica|replicas|replication)([\/._-]|$)/i,
	},
	{
		subsystem: "retries",
		pattern: /(^|[\/._-])(retry|retries|backoff|redelivery)([\/._-]|$)/i,
	},
	{
		subsystem: "state-machine",
		pattern: /(^|[\/._-])(state[-_]?machine|fsm)([\/._-]|$)/i,
	},
	{
		subsystem: "consensus",
		pattern: /(^|[\/._-])(consensus|raft|paxos|quorum)([\/._-]|$)/i,
	},
	{
		subsystem: "lease-dedupe",
		pattern: /(^|[\/._-])(lease|leases|dedupe|dedup|deduplication)([\/._-]|$)/i,
	},
	{
		subsystem: "idempotency",
		pattern: /(^|[\/._-])(idempotent|idempotency)([\/._-]|$)/i,
	},
];

export interface StatefulSubsystemMatch {
	subsystem: FormalVerifySubsystem;
	signals: string[];
}

// Pure signal matcher: which stateful safety-floor subsystems a change text or
// planned path list touches. Callers decide which paths count as code.
export function detectStatefulSubsystems(input: {
	text?: string;
	paths?: string[];
}): StatefulSubsystemMatch[] {
	const found = new Map<FormalVerifySubsystem, string[]>();
	const add = (subsystem: FormalVerifySubsystem, signal: string) => {
		found.set(subsystem, [...(found.get(subsystem) ?? []), signal]);
	};
	for (const rule of SUBSYSTEM_TEXT_PATTERNS) {
		const match = (input.text ?? "").match(rule.pattern);
		if (match) {
			add(rule.subsystem, `text:${rule.subsystem} (${match[0].trim()})`);
		}
	}
	for (const path of input.paths ?? []) {
		const stem = path.replace(/\.[^/.]+$/, "");
		for (const rule of SUBSYSTEM_PATH_PATTERNS) {
			if (rule.pattern.test(stem)) add(rule.subsystem, `path:${path}`);
		}
	}
	return FORMAL_VERIFY_SUBSYSTEMS.filter((name) => found.has(name)).map(
		(subsystem) => ({
			subsystem,
			signals: found.get(subsystem) as string[],
		}),
	);
}

// Lexical check: a repo-relative POSIX path with no traversal. Symlinks need a
// repository on disk and are checked by assertNoSymlinkSegments.
export function isSafeRepoRelativePath(path: string): boolean {
	if (
		typeof path !== "string" ||
		path.length === 0 ||
		path.includes("\0") ||
		path.includes("\\") ||
		path.startsWith("/") ||
		/^[A-Za-z]:/.test(path)
	) {
		return false;
	}
	const parts = path.split("/");
	return parts.every((part) => part !== "" && part !== "." && part !== "..");
}

const SafeRepoPath = z.string().refine(isSafeRepoRelativePath, {
	message:
		"must be a repo-relative POSIX path with no traversal, absolute, or backslash segments",
});

const NonBlank = z
	.string()
	.refine((value) => value.trim().length > 0, { message: "must not be blank" });

export const FormalVerifyArtifactSchema = z
	.object({
		modelPath: SafeRepoPath,
		coveredPaths: z.array(SafeRepoPath).min(1),
		subsystem: z.enum(FORMAL_VERIFY_SUBSYSTEMS),
		syncCommit: z
			.string()
			.regex(/^[0-9a-f]{40}$/i, "must be a full 40-character git SHA"),
		redProof: z
			.object({
				brokenVariantDescription: z.string(),
				command: z.string(),
				failedAsExpected: z.boolean(),
				observedCounterexample: z.string(),
			})
			.strict(),
		greenProof: z
			.object({
				command: z.string(),
				passed: z.boolean(),
			})
			.strict(),
	})
	.strict();
export type FormalVerifyArtifact = z.infer<typeof FormalVerifyArtifactSchema>;

export type FormalVerifyValidation =
	| { ok: true; artifact: FormalVerifyArtifact; errors: [] }
	| { ok: false; errors: string[] };

function symlinkSegment(repoRoot: string, relPath: string): string | null {
	let current = repoRoot;
	for (const segment of relPath.split("/")) {
		current = join(current, segment);
		try {
			if (lstatSync(current).isSymbolicLink()) return current;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			throw error;
		}
	}
	return null;
}

function assertNoSymlinkSegments(repoRoot: string, relPath: string): void {
	if (symlinkSegment(repoRoot, relPath) !== null) {
		throw new Error(`refusing symlinked path inside repository: "${relPath}"`);
	}
}

// Fail closed: the artifact must record that the model caught a broken variant
// (red) and passes on the real design (green). A model never seen to fail
// proves nothing. With repoRoot, paths must also be free of symlinks and the
// model file must exist as a regular file.
export function validateFormalVerifyArtifact(
	input: unknown,
	options: { repoRoot?: string } = {},
): FormalVerifyValidation {
	const parsed = FormalVerifyArtifactSchema.safeParse(input);
	if (!parsed.success) {
		return {
			ok: false,
			errors: parsed.error.issues.map(
				(issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
			),
		};
	}
	const artifact = parsed.data;
	const errors: string[] = [];
	const red = artifact.redProof;
	if (red.failedAsExpected !== true) {
		errors.push(
			"redProof.failedAsExpected: the model must fail on the broken variant",
		);
	}
	if (red.observedCounterexample.trim() === "") {
		errors.push(
			"redProof.observedCounterexample: must record the counterexample",
		);
	}
	if (red.brokenVariantDescription.trim() === "") {
		errors.push("redProof.brokenVariantDescription: must describe the variant");
	}
	if (red.command.trim() === "")
		errors.push("redProof.command: must not be blank");
	if (artifact.greenProof.command.trim() === "") {
		errors.push("greenProof.command: must not be blank");
	}
	if (artifact.greenProof.passed !== true) {
		errors.push("greenProof.passed: the model must pass on the real design");
	}
	if (options.repoRoot !== undefined) {
		for (const path of [artifact.modelPath, ...artifact.coveredPaths]) {
			if (symlinkSegment(options.repoRoot, path) !== null) {
				errors.push(`path "${path}" passes through a symlink`);
			}
		}
		try {
			if (!lstatSync(join(options.repoRoot, artifact.modelPath)).isFile()) {
				errors.push(`modelPath "${artifact.modelPath}" is not a regular file`);
			}
		} catch {
			errors.push(`modelPath "${artifact.modelPath}" does not exist`);
		}
	}
	return errors.length > 0
		? { ok: false, errors }
		: { ok: true, artifact, errors: [] };
}

export interface FormalSyncDrift {
	drifted: boolean;
	syncCommit: string;
	headCommit: string;
	driftedFiles: string[];
}

export interface FormalSyncDriftOptions {
	// Pure-test seams: skip git and use these instead.
	changedFiles?: string[];
	headCommit?: string;
}

function touches(changed: string, covered: string): boolean {
	return changed === covered || changed.startsWith(`${covered}/`);
}

// Compares the commit the model last matched against HEAD and lists covered
// files modified since. Throws (fails closed) when the artifact is malformed,
// a covered path is unsafe, or syncCommit is not a commit reachable from HEAD.
export function checkFormalSyncDrift(
	repoRoot: string,
	artifact: FormalVerifyArtifact,
	options: FormalSyncDriftOptions = {},
): FormalSyncDrift {
	const parsed = FormalVerifyArtifactSchema.safeParse(artifact);
	if (!parsed.success) {
		throw new Error(
			`invalid formal verification artifact: ${parsed.error.issues
				.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
				.join("; ")}`,
		);
	}
	const { syncCommit, coveredPaths, modelPath } = parsed.data;
	for (const path of [modelPath, ...coveredPaths]) {
		assertNoSymlinkSegments(repoRoot, path);
	}

	const run = (args: string[]) => safeGit(repoRoot, args);
	let headCommit = options.headCommit;
	if (headCommit === undefined) {
		const head = run(["rev-parse", "--verify", "HEAD^{commit}"]);
		if (head.code !== 0) {
			throw new Error(head.stderr.trim() || "cannot resolve HEAD");
		}
		headCommit = head.stdout.trim();
	}

	let changed: string[];
	if (options.changedFiles !== undefined) {
		changed = options.changedFiles.map((path) => path.replaceAll("\\", "/"));
	} else {
		const exists = run(["cat-file", "-e", `${syncCommit}^{commit}`]);
		if (exists.code !== 0) {
			throw new Error(
				`syncCommit ${syncCommit} is not a commit in this repository`,
			);
		}
		const ancestor = run(["merge-base", "--is-ancestor", syncCommit, "HEAD"]);
		if (ancestor.code !== 0) {
			throw new Error(`syncCommit ${syncCommit} is not an ancestor of HEAD`);
		}
		const diff = run([
			"diff",
			"--name-only",
			"--no-renames",
			"-z",
			`${syncCommit}..HEAD`,
			"--",
		]);
		if (diff.code !== 0) {
			throw new Error(diff.stderr.trim() || "git diff failed");
		}
		changed = diff.stdout.split("\0").filter(Boolean);
	}

	const driftedFiles = [
		...new Set(
			changed.filter((file) =>
				coveredPaths.some((covered) => touches(file, covered)),
			),
		),
	].sort();
	return {
		drifted: driftedFiles.length > 0,
		syncCommit,
		headCommit,
		driftedFiles,
	};
}

function readArtifact(path: string): unknown {
	return JSON.parse(readFileSync(path, "utf8"));
}

if (import.meta.main) {
	const [command, ...rest] = process.argv.slice(2);
	const usage = `usage: ${FORMAL_VERIFY_VALIDATE_INVOCATION}\n       ${FORMAL_VERIFY_DRIFT_INVOCATION}`;
	try {
		if (command === "validate" && rest.length === 1) {
			const result = validateFormalVerifyArtifact(
				readArtifact(rest[0] as string),
			);
			console.log(JSON.stringify(result, null, 2));
			process.exit(result.ok ? 0 : 1);
		}
		if (command === "drift" && rest.length === 2) {
			const [repoRoot, artifactPath] = rest as [string, string];
			const validation = validateFormalVerifyArtifact(
				readArtifact(artifactPath),
				{
					repoRoot,
				},
			);
			if (!validation.ok) {
				console.log(JSON.stringify(validation, null, 2));
				process.exit(1);
			}
			const report = checkFormalSyncDrift(repoRoot, validation.artifact);
			console.log(JSON.stringify(report, null, 2));
			process.exit(report.drifted ? 3 : 0);
		}
		console.error(usage);
		process.exit(2);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
