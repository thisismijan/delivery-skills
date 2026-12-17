import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type CollisionGitRunner,
	CollisionReport,
	detectFileCollisions,
	parseGitDiffNameOnly,
	parseGitStatusPorcelain,
	parseWorktreeListPorcelain,
	readOnlyGitArgv,
	readOnlyGitEnv,
	runReadOnlyGit,
} from "./monitor-collisions";
import type { AgentSession } from "./monitor-types";
import { safeGit } from "./safe-git";

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

const NOW = new Date("2026-10-29T12:00:00.000Z");

function tempDir(prefix = "monitor-collisions-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

function makeSession(
	id: string,
	over: Partial<AgentSession> = {},
): AgentSession {
	return {
		id,
		provider: "delivery",
		runtime: "local",
		status: "active",
		startedAt: "2026-10-29T11:00:00.000Z",
		durationSeconds: 3600,
		task: `Task for ${id}`,
		currentActivity: "working",
		tokens: { available: false, reason: "none" },
		capabilities: { canKill: false, hasTokens: false, hasLiveActivity: true },
		...over,
	};
}

test("parseWorktreeListPorcelain parses normal, bare, detached, and prunable worktrees", () => {
	const raw = [
		"worktree /repos/app",
		"HEAD 1111111",
		"branch refs/heads/main",
		"",
		"worktree /repos/app-wt-a",
		"HEAD 2222222",
		"branch refs/heads/feat/mon-4",
		"",
		"worktree /repos/app-bare",
		"bare",
		"",
		"worktree /repos/app-gone",
		"HEAD 3333333",
		"detached",
		"prunable gitdir file points to non-existent location",
		"",
	].join("\n");

	expect(parseWorktreeListPorcelain(raw)).toEqual([
		{
			path: "/repos/app",
			head: "1111111",
			branch: "main",
			bare: false,
			prunable: false,
		},
		{
			path: "/repos/app-wt-a",
			head: "2222222",
			branch: "feat/mon-4",
			bare: false,
			prunable: false,
		},
		{
			path: "/repos/app-bare",
			bare: true,
			prunable: false,
		},
		{
			path: "/repos/app-gone",
			head: "3333333",
			bare: false,
			prunable: true,
		},
	]);
});

test("parseGitStatusPorcelain and parseGitDiffNameOnly normalize modified, untracked, renamed, and quoted paths", () => {
	const status = [
		" M src/shared.ts",
		"M  src/staged.ts",
		"?? src/new-file.ts",
		'R  "src/old name.ts" -> "src/new name.ts"',
		"",
	].join("\n");
	expect(parseGitStatusPorcelain(status)).toEqual([
		"src/new name.ts",
		"src/new-file.ts",
		"src/old name.ts",
		"src/shared.ts",
		"src/staged.ts",
	]);
	expect(parseGitDiffNameOnly("./src/shared.ts\nsrc\\other.ts\n\n")).toEqual([
		"src/other.ts",
		"src/shared.ts",
	]);
});

test("detectFileCollisions flags overlapping dirty files across active sessions as high severity", async () => {
	const gitRunner: CollisionGitRunner = async (cwd, args) => {
		if (args[0] === "worktree") {
			return {
				code: 0,
				stdout: [
					"worktree /repos/delivery",
					"HEAD aaa",
					"branch refs/heads/feat/WORK-1",
					"",
					"worktree /repos/delivery-wt-2",
					"HEAD bbb",
					"branch refs/heads/feat/WORK-2",
					"",
				].join("\n"),
				stderr: "",
			};
		}
		if (args[0] === "status") {
			return cwd === "/repos/delivery"
				? {
						code: 0,
						stdout: " M factory/scripts/monitor-ui.ts\n M only-a.ts\n",
						stderr: "",
					}
				: {
						code: 0,
						stdout: " M factory/scripts/monitor-ui.ts\n M only-b.ts\n",
						stderr: "",
					};
		}
		return { code: 0, stdout: "", stderr: "" };
	};

	const sessions = [
		makeSession("delivery:r1:WORK-1", {
			status: "active",
			task: "UI radar banner",
			delivery: { runId: "r1", key: "WORK-1", sandboxed: false },
		}),
		makeSession("delivery:r1:WORK-2", {
			status: "active",
			task: "UI timeline view",
			delivery: { runId: "r1", key: "WORK-2", sandboxed: false },
		}),
	];

	const report = await detectFileCollisions({
		repoRoot: "/repos/delivery",
		sessions,
		gitRunner,
		now: NOW,
	});

	expect(CollisionReport.safeParse(report).success).toBe(true);
	expect(report.generatedAt).toBe(NOW.toISOString());
	expect(report.warnings).toEqual([]);
	expect(report.collisions).toEqual([
		{
			repo: "delivery",
			path: "factory/scripts/monitor-ui.ts",
			severity: "high",
			sessions: [
				{
					id: "delivery:r1:WORK-1",
					provider: "delivery",
					task: "UI radar banner",
					branch: "feat/WORK-1",
					worktree: "/repos/delivery",
				},
				{
					id: "delivery:r1:WORK-2",
					provider: "delivery",
					task: "UI timeline view",
					branch: "feat/WORK-2",
					worktree: "/repos/delivery-wt-2",
				},
			],
		},
	]);
});

test("detectFileCollisions assigns medium severity when only one colliding session is active", async () => {
	const gitRunner: CollisionGitRunner = async (cwd, args) => {
		if (args[0] === "worktree") {
			return {
				code: 0,
				stdout: [
					"worktree /repos/app-a",
					"HEAD aaa",
					"branch refs/heads/branch-a",
					"",
					"worktree /repos/app-b",
					"HEAD bbb",
					"branch refs/heads/branch-b",
					"",
				].join("\n"),
				stderr: "",
			};
		}
		if (args[0] === "diff") {
			return { code: 0, stdout: "src/config.ts\n", stderr: "" };
		}
		return { code: 0, stdout: "", stderr: "" };
	};

	const report = await detectFileCollisions({
		repoRoot: "/repos/app-a",
		sessions: [
			makeSession("claude:1", {
				provider: "claude-code",
				status: "active",
				task: "Working on branch-a",
			}),
			makeSession("codex:2", {
				provider: "codex-cli",
				status: "idle",
				task: "Paused on branch-b",
			}),
		],
		gitRunner,
		now: NOW,
	});

	expect(report.collisions).toHaveLength(1);
	expect(report.collisions[0]?.severity).toBe("medium");
	expect(report.collisions[0]?.sessions.map((s) => s.id)).toEqual([
		"claude:1",
		"codex:2",
	]);
});

test("detectFileCollisions gracefully handles missing repos, non-git dirs, and inaccessible worktrees", async () => {
	const missingPath = join(tmpdir(), `does-not-exist-${Date.now()}`);
	const nonGitDir = tempDir("non-git-");

	const report = await detectFileCollisions({
		repoRoots: [missingPath, nonGitDir],
		sessions: [],
		now: NOW,
	});

	expect(CollisionReport.safeParse(report).success).toBe(true);
	expect(report.collisions).toEqual([]);
	expect(report.warnings).toHaveLength(2);

	const throwingRunner: CollisionGitRunner = async (cwd, args) => {
		if (args[0] === "worktree") {
			return {
				code: 0,
				stdout: "worktree /repos/bad-wt\nHEAD 123\nbranch refs/heads/bad\n\n",
				stderr: "",
			};
		}
		throw new Error(`permission denied on ${cwd}`);
	};
	const wtReport = await detectFileCollisions({
		repoRoot: "/repos/bad-wt",
		gitRunner: throwingRunner,
		now: NOW,
	});
	expect(wtReport.collisions).toEqual([]);
	expect(wtReport.warnings[0]).toContain("permission denied");
});

test("detectFileCollisions detects real overlapping modifications across real git worktrees", async () => {
	const root = tempDir("real-git-");
	const repo = join(root, "repo");
	const wt2 = join(root, "repo-wt2");
	mkdirSync(repo, { recursive: true });

	const run = (cwd: string, args: string[]) => {
		const res = safeGit(cwd, args);
		if (res.code !== 0) {
			throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
		}
	};

	run(repo, ["init", "-b", "main"]);
	run(repo, ["config", "user.email", "test@example.com"]);
	run(repo, ["config", "user.name", "Test"]);
	writeFileSync(join(repo, "shared.ts"), "export const v = 1;\n");
	writeFileSync(join(repo, "other.ts"), "export const o = 1;\n");
	run(repo, ["add", "."]);
	run(repo, ["commit", "-m", "init"]);
	run(repo, ["worktree", "add", "-b", "feat/agent-b", wt2]);

	// Both worktrees modify shared.ts; only wt2 modifies other.ts
	writeFileSync(join(repo, "shared.ts"), "export const v = 2;\n");
	writeFileSync(join(wt2, "shared.ts"), "export const v = 3;\n");
	writeFileSync(join(wt2, "other.ts"), "export const o = 2;\n");

	const report = await detectFileCollisions({
		repoRoot: repo,
		sessions: [],
		now: NOW,
	});

	expect(report.warnings).toEqual([]);
	expect(report.collisions).toHaveLength(1);
	expect(report.collisions[0]?.path).toBe("shared.ts");
	expect(report.collisions[0]?.severity).toBe("high");
	expect(report.collisions[0]?.sessions).toHaveLength(2);
	expect(report.collisions[0]?.sessions.map((s) => s.branch).sort()).toEqual([
		"feat/agent-b",
		"main",
	]);
});

test("readOnlyGitArgv and readOnlyGitEnv enforce --no-optional-locks, core.quotepath=false, and GIT_OPTIONAL_LOCKS=0", () => {
	const statusArgv = readOnlyGitArgv(["status", "--porcelain"]);
	expect(statusArgv).toContain("--no-optional-locks");
	expect(statusArgv).toContain("core.quotepath=false");
	expect(statusArgv.slice(-2)).toEqual(["status", "--porcelain"]);

	const diffArgv = readOnlyGitArgv(["diff", "--name-only"]);
	expect(diffArgv).toContain("--no-optional-locks");
	expect(diffArgv).toContain("core.quotepath=false");
	expect(diffArgv.slice(-2)).toEqual(["diff", "--name-only"]);

	expect(readOnlyGitEnv().GIT_OPTIONAL_LOCKS).toBe("0");
});

test("runReadOnlyGit respects GIT_OPTIONAL_LOCKS=0, decodes non-ASCII paths, and rejects symlinked directories", async () => {
	const root = tempDir("readonly-git-");
	const repo = join(root, "repo");
	mkdirSync(repo, { recursive: true });

	const run = (cwd: string, args: string[]) => {
		const res = safeGit(cwd, args);
		if (res.code !== 0) {
			throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
		}
	};

	run(repo, ["init", "-b", "main"]);
	run(repo, ["config", "user.email", "test@example.com"]);
	run(repo, ["config", "user.name", "Test"]);
	writeFileSync(join(repo, "café.ts"), "export const a = 1;\n");
	run(repo, ["add", "."]);
	run(repo, ["commit", "-m", "init"]);
	writeFileSync(join(repo, "café.ts"), "export const a = 2;\n");

	// Plant .git/index.lock to prove read-only status does not acquire optional locks
	writeFileSync(join(repo, ".git", "index.lock"), "locked");
	const statusRes = await runReadOnlyGit(repo, ["status", "--porcelain"]);
	expect(statusRes.code).toBe(0);
	expect(parseGitStatusPorcelain(statusRes.stdout)).toEqual(["café.ts"]);

	// Symlinked directory and regular file must be rejected via lstatSync
	const symlinkRepo = join(root, "repo-link");
	symlinkSync(repo, symlinkRepo);
	const symlinkRes = await runReadOnlyGit(symlinkRepo, [
		"status",
		"--porcelain",
	]);
	expect(symlinkRes.code).not.toBe(0);
	expect(symlinkRes.stderr).toMatch(/symlink|symbolic link/i);

	const filePath = join(root, "not-a-dir.txt");
	writeFileSync(filePath, "hello");
	const fileRes = await runReadOnlyGit(filePath, ["status", "--porcelain"]);
	expect(fileRes.code).not.toBe(0);

	const report = await detectFileCollisions({
		repoRoot: symlinkRepo,
		sessions: [],
		now: NOW,
	});
	expect(report.collisions).toEqual([]);
	expect(report.warnings).toHaveLength(1);
});

test("parseGitStatusPorcelain only splits ' -> ' for rename (R) and copy (C) status codes", () => {
	const status = [
		" M docs/a -> b.md",
		"?? notes/x -> y.txt",
		"R  src/old.ts -> src/new.ts",
		"C  src/orig.ts -> src/copy.ts",
		"",
	].join("\n");

	expect(parseGitStatusPorcelain(status)).toEqual([
		"docs/a -> b.md",
		"notes/x -> y.txt",
		"src/copy.ts",
		"src/new.ts",
		"src/old.ts",
		"src/orig.ts",
	]);
});

test("detectFileCollisions matches session tokens appearing after an earlier prefix substring match", async () => {
	const gitRunner: CollisionGitRunner = async (_cwd, args) => {
		if (args[0] === "worktree") {
			return {
				code: 0,
				stdout: [
					"worktree /repos/mon-400/wt-a",
					"HEAD aaa",
					"branch refs/heads/feat/mon-4",
					"",
					"worktree /repos/app/wt-b",
					"HEAD bbb",
					"branch refs/heads/feat/mon-40",
					"",
				].join("\n"),
				stderr: "",
			};
		}
		if (args[0] === "status") {
			return { code: 0, stdout: " M shared.ts\n", stderr: "" };
		}
		return { code: 0, stdout: "", stderr: "" };
	};

	const report = await detectFileCollisions({
		repoRoot: "/repos/mon-400",
		sessions: [
			makeSession("delivery:r1:MON-4", {
				delivery: { runId: "r1", key: "MON-4", sandboxed: false },
			}),
			makeSession("delivery:r1:MON-40", {
				delivery: { runId: "r1", key: "MON-40", sandboxed: false },
			}),
		],
		gitRunner,
		now: NOW,
	});

	expect(report.collisions).toHaveLength(1);
	expect(report.collisions[0]?.sessions.map((s) => s.id)).toEqual([
		"delivery:r1:MON-4",
		"delivery:r1:MON-40",
	]);
	expect(report.collisions[0]?.sessions[0]?.branch).toBe("feat/mon-4");
	expect(report.collisions[0]?.sessions[1]?.branch).toBe("feat/mon-40");
});
