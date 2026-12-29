import { lstatSync, realpathSync } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { type AgentSession, sanitizeMessage } from "./monitor-types";
import { type GitRun, safeGitArgv } from "./safe-git";

export const CollisionSeverity = z.enum(["high", "medium"]);
export type CollisionSeverity = z.infer<typeof CollisionSeverity>;

export const CollisionSession = z.object({
	id: z.string(),
	provider: z.string(),
	task: z.string(),
	branch: z.string().optional(),
	worktree: z.string().optional(),
});
export type CollisionSession = z.infer<typeof CollisionSession>;

export const FileCollision = z.object({
	repo: z.string(),
	path: z.string(),
	severity: CollisionSeverity,
	sessions: z.array(CollisionSession).min(2),
});
export type FileCollision = z.infer<typeof FileCollision>;

export const CollisionReport = z.object({
	generatedAt: z.string(),
	collisions: z.array(FileCollision),
	warnings: z.array(z.string()),
});
export type CollisionReport = z.infer<typeof CollisionReport>;

export interface GitWorktreeInfo {
	path: string;
	head?: string;
	branch?: string;
	bare: boolean;
	prunable: boolean;
}

export interface SessionWorktreeHint {
	repo?: string;
	worktree?: string;
	branch?: string;
	files?: readonly string[];
}

export type CollisionGitRunner = (
	cwd: string,
	args: readonly string[],
	timeoutMs: number,
) => Promise<GitRun> | GitRun;

export type CollisionCandidateSession = AgentSession & {
	cwd?: string;
};

export interface WorktreeParticipant {
	session: CollisionSession;
	isActive: boolean;
}

export interface DetectCollisionsOptions {
	repoRoot?: string;
	repoRoots?: readonly string[];
	sessions?: readonly CollisionCandidateSession[];
	sessionHints?: Readonly<Record<string, SessionWorktreeHint>>;
	gitRunner?: CollisionGitRunner;
	timeoutMs?: number;
	now?: Date;
}

const DEFAULT_GIT_TIMEOUT_MS = 3_000;

export const READ_ONLY_GIT_FLAGS = [
	"--no-optional-locks",
	"-c",
	"core.quotepath=false",
] as const;

export function readOnlyGitArgv(args: readonly string[]): string[] {
	return safeGitArgv([...READ_ONLY_GIT_FLAGS, ...args]);
}

export function readOnlyGitEnv(
	baseEnv: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
	return { ...baseEnv, GIT_OPTIONAL_LOCKS: "0" };
}

export async function runReadOnlyGit(
	cwd: string,
	args: readonly string[],
	timeoutMs = DEFAULT_GIT_TIMEOUT_MS,
): Promise<GitRun> {
	let stat: ReturnType<typeof lstatSync>;
	try {
		stat = lstatSync(cwd);
	} catch {
		return {
			code: 1,
			stdout: "",
			stderr: `Path does not exist: ${cwd}`,
		};
	}
	if (stat.isSymbolicLink() || !stat.isDirectory()) {
		return {
			code: 1,
			stdout: "",
			stderr: `Refusing symbolic link or non-directory path: ${cwd}`,
		};
	}
	try {
		const proc = Bun.spawn(readOnlyGitArgv(args), {
			cwd,
			env: readOnlyGitEnv(),
			stdout: "pipe",
			stderr: "pipe",
		});
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			try {
				proc.kill();
			} catch {
				// Process may have already exited.
			}
		}, timeoutMs);
		try {
			const [stdout, stderr, code] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			if (timedOut) {
				return {
					code: 124,
					stdout: "",
					stderr: `git ${args[0] ?? ""} timed out after ${timeoutMs}ms`,
				};
			}
			return { code, stdout, stderr };
		} finally {
			clearTimeout(timer);
		}
	} catch (error) {
		return {
			code: 1,
			stdout: "",
			stderr: error instanceof Error ? error.message : String(error),
		};
	}
}

export function parseWorktreeListPorcelain(output: string): GitWorktreeInfo[] {
	const worktrees: GitWorktreeInfo[] = [];
	let current: GitWorktreeInfo | null = null;

	const flush = () => {
		if (current && current.path !== "") {
			worktrees.push(current);
		}
		current = null;
	};

	for (const rawLine of output.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (line === "") {
			flush();
			continue;
		}
		if (line.startsWith("worktree ")) {
			flush();
			current = {
				path: line.slice("worktree ".length).trim(),
				bare: false,
				prunable: false,
			};
			continue;
		}
		if (!current) continue;
		if (line.startsWith("HEAD ")) {
			current.head = line.slice("HEAD ".length).trim();
		} else if (line.startsWith("branch ")) {
			const ref = line.slice("branch ".length).trim();
			current.branch = ref.startsWith("refs/heads/")
				? ref.slice("refs/heads/".length)
				: ref;
		} else if (line === "bare") {
			current.bare = true;
		} else if (line === "prunable" || line.startsWith("prunable ")) {
			current.prunable = true;
		}
	}
	flush();
	return worktrees;
}

function normalizeGitPath(raw: string): string {
	let text = raw.trim();
	if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
		text = text.slice(1, -1).replace(/\\(["\\])/g, "$1");
	}
	text = text.replaceAll("\\", "/");
	while (text.startsWith("./")) {
		text = text.slice(2);
	}
	return text;
}

export function parseGitStatusPorcelain(output: string): string[] {
	const files = new Set<string>();
	for (const rawLine of output.split(/\r?\n/)) {
		if (rawLine.length < 4) continue;
		const isRenameOrCopy =
			rawLine[0] === "R" ||
			rawLine[1] === "R" ||
			rawLine[0] === "C" ||
			rawLine[1] === "C";
		const payload = rawLine.slice(3);
		const arrowIndex = isRenameOrCopy ? payload.indexOf(" -> ") : -1;
		if (arrowIndex >= 0) {
			const oldPath = normalizeGitPath(payload.slice(0, arrowIndex));
			const newPath = normalizeGitPath(payload.slice(arrowIndex + 4));
			if (oldPath) files.add(oldPath);
			if (newPath) files.add(newPath);
		} else {
			const path = normalizeGitPath(payload);
			if (path) files.add(path);
		}
	}
	return [...files].sort();
}

export function parseGitDiffNameOnly(output: string): string[] {
	const files = new Set<string>();
	for (const rawLine of output.split(/\r?\n/)) {
		const path = normalizeGitPath(rawLine);
		if (path) files.add(path);
	}
	return [...files].sort();
}

export function isCollisionEligibleSession(
	session: CollisionCandidateSession,
): boolean {
	return session.runtime !== "cloud" && session.status !== "finished";
}

function resolveLocalWorktreePath(rawPath: string | undefined): string | null {
	if (typeof rawPath !== "string") return null;
	const trimmed = rawPath.trim();
	if (!trimmed || !isAbsolute(trimmed)) return null;
	const normalized = resolve(trimmed);
	try {
		const stat = lstatSync(normalized);
		if (stat.isSymbolicLink() || !stat.isDirectory()) {
			return null;
		}
		return realpathSync(normalized);
	} catch (error) {
		const code =
			error && typeof error === "object" && "code" in error
				? String((error as { code?: unknown }).code)
				: "";
		if (code === "ENOENT") {
			return normalized;
		}
		return null;
	}
}

function containsPath(root: string, path: string): boolean {
	const rel = relative(root, path);
	return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function innermostRoot(
	path: string,
	roots: readonly string[],
): string | undefined {
	let innermost: string | undefined;
	for (const root of roots) {
		if (containsPath(root, path) && root.length > (innermost?.length ?? 0)) {
			innermost = root;
		}
	}
	return innermost;
}

function isWordChar(ch: string | undefined): boolean {
	return ch !== undefined && /[a-z0-9]/.test(ch);
}

function containsToken(haystack: string, needle: string): boolean {
	if (!needle || needle.length < 3) return false;
	const lowerHaystack = haystack.toLowerCase();
	const lowerNeedle = needle.toLowerCase();
	let fromIndex = 0;
	while (fromIndex <= lowerHaystack.length - lowerNeedle.length) {
		const index = lowerHaystack.indexOf(lowerNeedle, fromIndex);
		if (index < 0) return false;
		const before = index > 0 ? lowerHaystack[index - 1] : undefined;
		const after =
			index + lowerNeedle.length < lowerHaystack.length
				? lowerHaystack[index + lowerNeedle.length]
				: undefined;
		if (!isWordChar(before) && !isWordChar(after)) {
			return true;
		}
		fromIndex = index + 1;
	}
	return false;
}

export function matchSessionsToWorktree(
	worktree: GitWorktreeInfo,
	sessions: readonly CollisionCandidateSession[],
	sessionHints?: Readonly<Record<string, SessionWorktreeHint>>,
	allWorktrees?: readonly GitWorktreeInfo[],
): WorktreeParticipant[] {
	const resolvedWt = resolveLocalWorktreePath(worktree.path);
	if (resolvedWt === null) return [];

	// Without the known worktrees a subdirectory could belong to a nested one,
	// so only an exact root match is safe.
	const knownRoots = allWorktrees
		?.map((known) => resolveLocalWorktreePath(known.path))
		.filter((root): root is string => root !== null);

	const matched: WorktreeParticipant[] = [];
	const seen = new Set<string>();

	for (const session of sessions) {
		if (!isCollisionEligibleSession(session)) continue;

		const hint = sessionHints?.[session.id];
		const explicitPath =
			hint?.worktree !== undefined
				? hint.worktree
				: session.workspacePath !== undefined
					? session.workspacePath
					: session.cwd;

		let isMatch = false;
		if (explicitPath !== undefined) {
			const resolvedSessionPath = resolveLocalWorktreePath(explicitPath);
			isMatch =
				resolvedSessionPath !== null &&
				(resolvedSessionPath === resolvedWt ||
					(knownRoots !== undefined &&
						innermostRoot(resolvedSessionPath, knownRoots) === resolvedWt));
		} else if (
			hint?.branch &&
			worktree.branch &&
			hint.branch === worktree.branch
		) {
			isMatch = true;
		} else if (session.delivery?.key) {
			const wtHaystack = `${resolvedWt} ${worktree.branch ?? ""}`;
			if (containsToken(wtHaystack, session.delivery.key)) {
				isMatch = true;
			}
		}

		if (isMatch && !seen.has(session.id)) {
			seen.add(session.id);
			matched.push({
				session: {
					id: session.id,
					provider: session.provider,
					task: session.task,
					...(worktree.branch === undefined ? {} : { branch: worktree.branch }),
					worktree: worktree.path,
				},
				isActive: session.status === "active",
			});
		}
	}

	return matched;
}

function syntheticWorktreeParticipant(
	worktree: GitWorktreeInfo,
): WorktreeParticipant {
	const resolvedWt = resolve(worktree.path);
	const wtBase = basename(resolvedWt);
	const label = worktree.branch ?? (wtBase || worktree.path);
	return {
		session: {
			id: `worktree:${label}`,
			provider: "git-worktree",
			task: worktree.branch ? `worktree (${worktree.branch})` : wtBase,
			...(worktree.branch === undefined ? {} : { branch: worktree.branch }),
			worktree: worktree.path,
		},
		isActive: true,
	};
}

function addParticipant(
	buckets: Map<string, Map<string, WorktreeParticipant>>,
	repo: string,
	filePath: string,
	participant: WorktreeParticipant,
): void {
	const key = `${repo}\0${filePath}`;
	let participants = buckets.get(key);
	if (!participants) {
		participants = new Map();
		buckets.set(key, participants);
	}
	const existing = participants.get(participant.session.id);
	if (!existing || (participant.isActive && !existing.isActive)) {
		participants.set(participant.session.id, participant);
	}
}

export async function detectFileCollisions(
	options: DetectCollisionsOptions,
): Promise<CollisionReport> {
	const now = options.now ?? new Date();
	const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
	const gitRunner = options.gitRunner ?? runReadOnlyGit;
	const sessions = options.sessions ?? [];
	const eligibleSessions = sessions.filter(isCollisionEligibleSession);
	const warnings: string[] = [];
	const buckets = new Map<string, Map<string, WorktreeParticipant>>();

	const repoSet = new Set<string>();
	if (options.repoRoot) repoSet.add(resolve(options.repoRoot));
	for (const root of options.repoRoots ?? []) {
		if (root) repoSet.add(resolve(root));
	}
	if (options.sessionHints) {
		const allSessionsById = new Map(sessions.map((s) => [s.id, s]));
		for (const [sessionId, hint] of Object.entries(options.sessionHints)) {
			const session = allSessionsById.get(sessionId);
			if (session && !isCollisionEligibleSession(session)) continue;
			if (hint.repo && !hint.files) repoSet.add(resolve(hint.repo));
		}
	}

	for (const repoRoot of [...repoSet].sort()) {
		let wtResult: GitRun;
		try {
			wtResult = await gitRunner(
				repoRoot,
				["worktree", "list", "--porcelain"],
				timeoutMs,
			);
		} catch (error) {
			warnings.push(
				sanitizeMessage(
					`Could not inspect worktrees in ${repoRoot}: ${error instanceof Error ? error.message : String(error)}`,
				),
			);
			continue;
		}
		if (wtResult.code !== 0) {
			warnings.push(
				sanitizeMessage(
					`Skipped ${repoRoot}: ${wtResult.stderr.trim() || "not a git repository"}`,
				),
			);
			continue;
		}

		const knownWorktrees = parseWorktreeListPorcelain(wtResult.stdout);
		const worktrees = knownWorktrees.filter((wt) => !wt.bare && !wt.prunable);
		const repoLabel = basename(repoRoot) || repoRoot;

		for (const wt of worktrees) {
			let statusRun: GitRun;
			let diffRun: GitRun;
			try {
				[statusRun, diffRun] = await Promise.all([
					gitRunner(wt.path, ["status", "--porcelain"], timeoutMs),
					gitRunner(wt.path, ["diff", "--name-only"], timeoutMs),
				]);
			} catch (error) {
				warnings.push(
					sanitizeMessage(
						`Could not inspect worktree ${wt.path}: ${error instanceof Error ? error.message : String(error)}`,
					),
				);
				continue;
			}
			if (statusRun.code !== 0 && diffRun.code !== 0) {
				const reason =
					statusRun.stderr.trim() ||
					diffRun.stderr.trim() ||
					"worktree inaccessible";
				warnings.push(
					sanitizeMessage(`Skipped worktree ${wt.path}: ${reason}`),
				);
				continue;
			}

			const dirtyFiles = new Set<string>([
				...(statusRun.code === 0
					? parseGitStatusPorcelain(statusRun.stdout)
					: []),
				...(diffRun.code === 0 ? parseGitDiffNameOnly(diffRun.stdout) : []),
			]);
			if (dirtyFiles.size === 0) continue;
			if (resolveLocalWorktreePath(wt.path) === null) continue;

			const matched = matchSessionsToWorktree(
				wt,
				eligibleSessions,
				options.sessionHints,
				knownWorktrees,
			);
			const participants =
				matched.length > 0 ? matched : [syntheticWorktreeParticipant(wt)];
			for (const filePath of dirtyFiles) {
				for (const participant of participants) {
					addParticipant(buckets, repoLabel, filePath, participant);
				}
			}
		}
	}

	if (options.sessionHints) {
		const sessionById = new Map(eligibleSessions.map((s) => [s.id, s]));
		for (const [sessionId, hint] of Object.entries(options.sessionHints)) {
			if (!hint.files || hint.files.length === 0) continue;
			const session = sessionById.get(sessionId);
			if (!session) continue;
			if (
				hint.worktree !== undefined &&
				resolveLocalWorktreePath(hint.worktree) === null
			) {
				continue;
			}
			const repoLabel = hint.repo
				? basename(resolve(hint.repo)) || hint.repo
				: options.repoRoot
					? basename(resolve(options.repoRoot)) || options.repoRoot
					: "unknown";
			const participant: WorktreeParticipant = {
				session: {
					id: session.id,
					provider: session.provider,
					task: session.task,
					...(hint.branch === undefined ? {} : { branch: hint.branch }),
					...(hint.worktree === undefined ? {} : { worktree: hint.worktree }),
				},
				isActive: session.status === "active",
			};
			for (const rawFile of hint.files) {
				const filePath = normalizeGitPath(rawFile);
				if (filePath) addParticipant(buckets, repoLabel, filePath, participant);
			}
		}
	}

	const collisions: FileCollision[] = [];
	for (const [key, participantsMap] of buckets.entries()) {
		if (participantsMap.size < 2) continue;
		const sep = key.indexOf("\0");
		const repo = key.slice(0, sep);
		const filePath = key.slice(sep + 1);
		const participants = [...participantsMap.values()].sort((a, b) =>
			a.session.id.localeCompare(b.session.id),
		);
		const activeCount = participants.filter((p) => p.isActive).length;
		const severity: CollisionSeverity =
			activeCount >= 2 || participants.length >= 3 ? "high" : "medium";
		collisions.push({
			repo,
			path: filePath,
			severity,
			sessions: participants.map((p) => p.session),
		});
	}

	collisions.sort(
		(a, b) =>
			(a.severity === b.severity ? 0 : a.severity === "high" ? -1 : 1) ||
			a.repo.localeCompare(b.repo) ||
			a.path.localeCompare(b.path),
	);

	return CollisionReport.parse({
		generatedAt: now.toISOString(),
		collisions,
		warnings,
	});
}
