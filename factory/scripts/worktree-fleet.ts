import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { resolveStateRoot } from "./improvement-state";
import {
	type CollisionCandidateSession,
	type GitWorktreeInfo,
	matchSessionsToWorktree,
	parseGitStatusPorcelain,
	parseWorktreeListPorcelain,
	runReadOnlyGit,
} from "./monitor-collisions";
import { AgentSession } from "./monitor-types";
import { resolveGitRepositoryRoot } from "./safe-git";
import { WorkerDispatch, liveWorkers } from "./worker-watch";
import { closeWorktree } from "./worktree-close";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const WORKTREE_FLEET_INVOCATION =
	"scripts/worktree-fleet.ts <repoRoot> [--apply] [--dispatch <dispatch.json>] [--sessions <sessions.json>] [--base <ref>]";

export type WorktreeFleetDecision =
	| "removed"
	| "would-remove"
	| "kept"
	| "paused";

export interface WorktreeFleetEntry {
	path: string;
	branch?: string;
	decision: WorktreeFleetDecision;
	reasons: string[];
	sessionIds?: string[];
	workerKeys?: string[];
}

export interface WorktreeFleetReport {
	repoRoot: string;
	mode: "dry-run" | "apply";
	baseRef?: string;
	summary: {
		scanned: number;
		removed: number;
		wouldRemove: number;
		kept: number;
		pausedDirty: number;
	};
	worktrees: WorktreeFleetEntry[];
}

export interface WorktreeFleetOptions {
	repoRoot: string;
	apply?: boolean;
	sessions?: readonly CollisionCandidateSession[];
	dispatches?: readonly WorkerDispatch[];
	base?: string;
}

const GIT_TIMEOUT_MS = 15_000;
const DEFAULT_BASE_CANDIDATES = [
	"origin/main",
	"origin/master",
	"main",
	"master",
] as const;

const SessionList = z.union([
	z.array(AgentSession.extend({ cwd: z.string().optional() })),
	z
		.object({
			sessions: z.array(AgentSession.extend({ cwd: z.string().optional() })),
		})
		.transform((value) => value.sessions),
]);

export function parseSessionList(raw: unknown): CollisionCandidateSession[] {
	return SessionList.parse(raw);
}

function canonical(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

function tokenIn(haystack: string, token: string): boolean {
	const lower = haystack.toLowerCase();
	const needle = token.toLowerCase();
	let from = 0;
	while (from <= lower.length - needle.length) {
		const index = lower.indexOf(needle, from);
		if (index < 0) return false;
		const before = lower[index - 1];
		const after = lower[index + needle.length];
		if (!/[a-z0-9]/.test(before ?? "") && !/[a-z0-9]/.test(after ?? "")) {
			return true;
		}
		from = index + 1;
	}
	return false;
}

// Keys of the dispatch entries that are still running (no finishedAt) and
// belong to this worktree: either they recorded it, or their key names its
// folder or branch.
export function liveWorkerKeysFor(
	worktree: GitWorktreeInfo,
	dispatches: readonly WorkerDispatch[],
	repoRoot: string,
): string[] {
	const here = canonical(worktree.path);
	const keys = new Set<string>();
	for (const dispatch of dispatches) {
		for (const entry of liveWorkers(dispatch)) {
			if (entry.worktree !== undefined) {
				const recorded = isAbsolute(entry.worktree)
					? entry.worktree
					: resolve(repoRoot, entry.worktree);
				if (canonical(recorded) === here) keys.add(entry.key);
				continue;
			}
			if (tokenIn(`${here} ${worktree.branch ?? ""}`, entry.key)) {
				keys.add(entry.key);
			}
		}
	}
	return [...keys].sort();
}

export function discoverDispatches(
	repoRoot: string,
	env: Record<string, string | undefined> = process.env,
): WorkerDispatch[] {
	const workersDir = join(resolveStateRoot(env, repoRoot), "workers");
	if (!existsSync(workersDir)) return [];
	const found: WorkerDispatch[] = [];
	for (const run of readdirSync(workersDir).sort()) {
		const file = join(workersDir, run, "dispatch.json");
		if (!existsSync(file)) continue;
		found.push(WorkerDispatch.parse(JSON.parse(readFileSync(file, "utf8"))));
	}
	return found;
}

async function resolveBaseRef(
	repoRoot: string,
	requested: string | undefined,
): Promise<string | undefined> {
	const candidates = requested ? [requested] : [...DEFAULT_BASE_CANDIDATES];
	for (const ref of candidates) {
		const run = await runReadOnlyGit(
			repoRoot,
			["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
			GIT_TIMEOUT_MS,
		);
		if (run.code === 0) return ref;
	}
	return undefined;
}

async function uncommittedReasons(path: string): Promise<string[]> {
	const status = await runReadOnlyGit(
		path,
		["status", "--porcelain=v1", "--untracked-files=all"],
		GIT_TIMEOUT_MS,
	);
	if (status.code !== 0) {
		return [`git status failed: ${status.stderr.trim() || "unknown reason"}`];
	}
	const lines = status.stdout.split("\n").filter(Boolean);
	if (lines.length === 0) return [];
	const untracked = lines.filter((line) => line.startsWith("??")).length;
	const changed = lines.length - untracked;
	const parts: string[] = [];
	if (changed > 0) parts.push(`${changed} changed`);
	if (untracked > 0) parts.push(`${untracked} untracked`);
	const files = parseGitStatusPorcelain(status.stdout).slice(0, 5).join(", ");
	return [`uncommitted changes (${parts.join(", ")}): ${files}`];
}

async function unmergedReason(
	path: string,
	baseRef: string | undefined,
): Promise<string | null> {
	if (baseRef === undefined) {
		return "no base ref could be resolved, so merged status is unproven; pass --base <ref>";
	}
	const head = await runReadOnlyGit(
		path,
		["rev-parse", "--verify", "--quiet", "HEAD"],
		GIT_TIMEOUT_MS,
	);
	if (head.code !== 0) return "the worktree has no commit yet";
	const merged = await runReadOnlyGit(
		path,
		["merge-base", "--is-ancestor", "HEAD", baseRef],
		GIT_TIMEOUT_MS,
	);
	if (merged.code === 0) return null;
	if (merged.code === 1)
		return `unmerged commits: HEAD is not merged into ${baseRef}`;
	return `merged status unproven: ${merged.stderr.trim() || "git merge-base failed"}`;
}

export async function auditWorktreeFleet(
	options: WorktreeFleetOptions,
): Promise<WorktreeFleetReport> {
	const repoRoot = options.repoRoot;
	const apply = options.apply === true;
	const sessionsProvided = options.sessions !== undefined;
	const sessions = options.sessions ?? [];
	const dispatches = options.dispatches ?? [];

	const list = await runReadOnlyGit(
		repoRoot,
		["worktree", "list", "--porcelain"],
		GIT_TIMEOUT_MS,
	);
	if (list.code !== 0) {
		throw new Error(
			`git worktree list failed: ${list.stderr.trim() || "unknown reason"}`,
		);
	}
	const all = parseWorktreeListPorcelain(list.stdout);
	// Git lists the primary checkout first; it is never a candidate.
	const linked = all.slice(1).filter((worktree) => !worktree.bare);
	const baseRef = await resolveBaseRef(repoRoot, options.base);
	if (options.base !== undefined && baseRef === undefined) {
		throw new Error(`base ref ${options.base} does not resolve to a commit`);
	}

	const entries: WorktreeFleetEntry[] = [];
	for (const worktree of linked) {
		const reasons: string[] = [];
		const entry: WorktreeFleetEntry = {
			path: worktree.path,
			...(worktree.branch === undefined ? {} : { branch: worktree.branch }),
			decision: "kept",
			reasons,
		};
		entries.push(entry);

		if (worktree.prunable || !existsSync(worktree.path)) {
			reasons.push(
				"worktree folder is missing; prune it by hand with git worktree prune",
			);
			continue;
		}

		const participants = matchSessionsToWorktree(
			worktree,
			sessions,
			undefined,
			all,
		);
		if (participants.length > 0) {
			reasons.push("active session");
			entry.sessionIds = participants.map((p) => p.session.id);
		} else if (!sessionsProvided && apply) {
			reasons.push("session liveness unproven: pass --sessions for --apply");
		}
		const workerKeys = liveWorkerKeysFor(worktree, dispatches, repoRoot);
		if (workerKeys.length > 0) {
			reasons.push("live worker");
			entry.workerKeys = workerKeys;
		}

		const dirty = await uncommittedReasons(worktree.path);
		reasons.push(...dirty);
		const unmerged = await unmergedReason(worktree.path, baseRef);
		if (unmerged !== null) reasons.push(unmerged);

		if (reasons.length > 0) {
			if (dirty.length > 0) entry.decision = "paused";
			continue;
		}

		try {
			const closed = closeWorktree(worktree.path, { dryRun: !apply });
			entry.decision = closed.decision;
			reasons.push(...closed.reasons);
		} catch (error) {
			reasons.push(error instanceof Error ? error.message : String(error));
		}
	}

	const count = (decision: WorktreeFleetDecision) =>
		entries.filter((entry) => entry.decision === decision).length;
	return {
		repoRoot,
		mode: apply ? "apply" : "dry-run",
		...(baseRef === undefined ? {} : { baseRef }),
		summary: {
			scanned: entries.length,
			removed: count("removed"),
			wouldRemove: count("would-remove"),
			kept: count("kept"),
			pausedDirty: count("paused"),
		},
		worktrees: entries,
	};
}

function flagValue(args: string[], flag: string): string | undefined {
	const index = args.indexOf(flag);
	if (index < 0) return undefined;
	const value = args[index + 1];
	if (value === undefined || value.startsWith("--")) {
		throw new Error(`${flag} needs a value`);
	}
	return value;
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	try {
		const valueFlags = ["--dispatch", "--sessions", "--base"];
		const positional = args.filter(
			(arg, index) =>
				!arg.startsWith("--") && !valueFlags.includes(args[index - 1] ?? ""),
		);
		const known = new Set(["--apply", ...valueFlags]);
		const unknown = args.filter(
			(arg) => arg.startsWith("--") && !known.has(arg),
		);
		if (positional.length !== 1 || !positional[0] || unknown.length > 0) {
			console.error(`usage: ${WORKTREE_FLEET_INVOCATION}`);
			process.exit(2);
		}
		const repoRoot = resolveGitRepositoryRoot(positional[0]);
		const dispatchPath = flagValue(args, "--dispatch");
		const sessionsPath = flagValue(args, "--sessions");
		const dispatches =
			dispatchPath === undefined
				? discoverDispatches(repoRoot)
				: [WorkerDispatch.parse(await Bun.file(dispatchPath).json())];
		const apply = args.includes("--apply");
		if (apply && sessionsPath === undefined) {
			console.error(
				"session liveness unproven: --apply requires --sessions <sessions.json>",
			);
			process.exit(1);
		}
		const sessions =
			sessionsPath === undefined
				? undefined
				: parseSessionList(await Bun.file(sessionsPath).json());
		const report = await auditWorktreeFleet({
			repoRoot,
			apply,
			sessions,
			dispatches,
			base: flagValue(args, "--base"),
		});
		console.log(JSON.stringify(report, null, 2));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
