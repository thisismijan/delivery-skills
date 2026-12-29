import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClaudeCodeProvider } from "./claude-code-provider";
import { createCodexCliProvider } from "./codex-cli-provider";
import {
	type CollisionCandidateSession,
	type CollisionGitRunner,
	CollisionReport,
	type GitWorktreeInfo,
	detectFileCollisions,
	matchSessionsToWorktree,
	parseGitDiffNameOnly,
	parseGitStatusPorcelain,
	parseWorktreeListPorcelain,
	readOnlyGitArgv,
	readOnlyGitEnv,
	runReadOnlyGit,
} from "./monitor-collisions";
import { aggregateSessions } from "./monitor-types";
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
	over: Partial<CollisionCandidateSession> = {},
): CollisionCandidateSession {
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
				workspacePath: "/repos/app-a",
			}),
			makeSession("codex:2", {
				provider: "codex-cli",
				status: "idle",
				task: "Paused on branch-b",
				workspacePath: "/repos/app-b",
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

test("detectFileCollisions excludes finished and cloud sessions referencing the same repository", async () => {
	const gitRunner: CollisionGitRunner = async (_cwd, args) => {
		if (args[0] === "worktree") {
			return {
				code: 0,
				stdout: [
					"worktree /repos/delivery",
					"HEAD aaa",
					"branch refs/heads/main",
					"",
				].join("\n"),
				stderr: "",
			};
		}
		if (args[0] === "status") {
			return {
				code: 0,
				stdout: " M factory/scripts/monitor-collisions.ts\n",
				stderr: "",
			};
		}
		return { code: 0, stdout: "", stderr: "" };
	};

	const sessions: CollisionCandidateSession[] = [
		makeSession("claude:active-local", {
			provider: "claude-code",
			runtime: "local",
			status: "active",
			repo: "delivery",
			workspacePath: "/repos/delivery",
			task: "Editing delivery main",
		}),
		makeSession("claude:finished-local", {
			provider: "claude-code",
			runtime: "local",
			status: "finished",
			repo: "delivery",
			workspacePath: "/repos/delivery",
			task: "Finished delivery main work",
		}),
		makeSession("cursor-cloud:active-remote", {
			provider: "cursor-cloud",
			runtime: "cloud",
			status: "active",
			repo: "delivery",
			workspacePath: "/repos/delivery",
			task: "Remote cloud agent on delivery main",
			currentActivity: "Working on delivery main",
		}),
		makeSession("cursor-cloud:finished-remote", {
			provider: "cursor-cloud",
			runtime: "cloud",
			status: "finished",
			repo: "delivery",
			task: "Finished remote agent on delivery",
		}),
	];

	const report = await detectFileCollisions({
		repoRoot: "/repos/delivery",
		sessions,
		sessionHints: {
			"claude:finished-local": {
				repo: "/repos/delivery",
				worktree: "/repos/delivery",
				files: ["factory/scripts/monitor-collisions.ts"],
			},
			"cursor-cloud:active-remote": {
				repo: "/repos/delivery",
				worktree: "/repos/delivery",
				files: ["factory/scripts/monitor-collisions.ts"],
			},
		},
		gitRunner,
		now: NOW,
	});

	expect(CollisionReport.safeParse(report).success).toBe(true);
	expect(report.warnings).toEqual([]);
	expect(report.collisions).toEqual([]);
});

test("detectFileCollisions reports collision when two active non-cloud sessions resolve to the same dirty local worktree", async () => {
	const gitRunner: CollisionGitRunner = async (_cwd, args) => {
		if (args[0] === "worktree") {
			return {
				code: 0,
				stdout: [
					"worktree /repos/delivery",
					"HEAD aaa",
					"branch refs/heads/feat/mux-2",
					"",
				].join("\n"),
				stderr: "",
			};
		}
		if (args[0] === "status") {
			return {
				code: 0,
				stdout:
					" M factory/scripts/monitor-collisions.ts\n?? factory/scripts/new-helper.ts\n",
				stderr: "",
			};
		}
		return { code: 0, stdout: "", stderr: "" };
	};

	const sessions: CollisionCandidateSession[] = [
		makeSession("cursor-ide:composer-1", {
			provider: "cursor-ide",
			runtime: "ide",
			status: "active",
			workspacePath: "/repos/delivery/",
			task: "Refactor collision radar",
		}),
		makeSession("claude-code:session-2", {
			provider: "claude-code",
			runtime: "local",
			status: "active",
			task: "Write collision tests",
		}),
	];

	const report = await detectFileCollisions({
		repoRoot: "/repos/delivery",
		sessions,
		sessionHints: {
			"claude-code:session-2": {
				worktree: "/repos/other/../delivery",
			},
		},
		gitRunner,
		now: NOW,
	});

	expect(CollisionReport.safeParse(report).success).toBe(true);
	expect(report.warnings).toEqual([]);
	expect(report.collisions).toHaveLength(2);
	expect(report.collisions.map((c) => c.path)).toEqual([
		"factory/scripts/monitor-collisions.ts",
		"factory/scripts/new-helper.ts",
	]);
	for (const collision of report.collisions) {
		expect(collision.repo).toBe("delivery");
		expect(collision.severity).toBe("high");
		expect(collision.sessions.map((s) => s.id)).toEqual([
			"claude-code:session-2",
			"cursor-ide:composer-1",
		]);
		expect(
			collision.sessions.every((s) => s.worktree === "/repos/delivery"),
		).toBe(true);
	}
});

test("matchSessionsToWorktree maps sessions strictly to their resolved local worktree despite cross-worktree task text", () => {
	const wtAlpha: GitWorktreeInfo = {
		path: "/repos/worktree-alpha",
		head: "111",
		branch: "feat/alpha",
		bare: false,
		prunable: false,
	};
	const wtBeta: GitWorktreeInfo = {
		path: "/repos/worktree-beta",
		head: "222",
		branch: "feat/beta",
		bare: false,
		prunable: false,
	};

	const sessions: CollisionCandidateSession[] = [
		makeSession("local:alpha", {
			provider: "claude-code",
			runtime: "local",
			status: "active",
			workspacePath: "/repos/worktree-alpha",
			task: "Compare worktree-beta and feat/beta against local changes",
			currentActivity: "Inspecting worktree-beta",
		}),
		makeSession("local:beta", {
			provider: "codex-cli",
			runtime: "local",
			status: "active",
			workspacePath: "/repos/worktree-beta",
			task: "Port fix from worktree-alpha and feat/alpha",
			currentActivity: "Reading worktree-alpha",
		}),
		makeSession("local:no-path", {
			provider: "claude-code",
			runtime: "local",
			status: "active",
			repo: "worktree-alpha",
			task: "Mentioning worktree-alpha and feat/alpha without a local path",
			currentActivity: "Talking about worktree-beta and feat/beta",
		}),
		makeSession("cloud:alpha", {
			provider: "cursor-cloud",
			runtime: "cloud",
			status: "active",
			workspacePath: "/repos/worktree-alpha",
			task: "Cloud run in worktree-alpha",
		}),
		makeSession("local:finished-alpha", {
			provider: "claude-code",
			runtime: "local",
			status: "finished",
			workspacePath: "/repos/worktree-alpha",
			task: "Finished run in worktree-alpha",
		}),
	];

	const alphaMatches = matchSessionsToWorktree(wtAlpha, sessions);
	expect(alphaMatches.map((p) => p.session.id)).toEqual(["local:alpha"]);
	expect(alphaMatches[0]?.session.worktree).toBe("/repos/worktree-alpha");

	const betaMatches = matchSessionsToWorktree(wtBeta, sessions);
	expect(betaMatches.map((p) => p.session.id)).toEqual(["local:beta"]);
	expect(betaMatches[0]?.session.worktree).toBe("/repos/worktree-beta");
});

test("matchSessionsToWorktree rejects symlinks, bare repo names, and nested worktree leakage while normalizing realpaths", () => {
	const root = tempDir("match-strict-");
	const mainCheckout = join(root, "delivery");
	const nestedWorktree = join(mainCheckout, ".delivery", "worktrees", "mux-2");
	const symlinkToMain = join(root, "delivery-symlink");
	mkdirSync(nestedWorktree, { recursive: true });
	symlinkSync(mainCheckout, symlinkToMain);

	const mainWt: GitWorktreeInfo = {
		path: mainCheckout,
		branch: "main",
		bare: false,
		prunable: false,
	};
	const nestedWt: GitWorktreeInfo = {
		path: nestedWorktree,
		branch: "feat/mux-2",
		bare: false,
		prunable: false,
	};
	const symlinkWt: GitWorktreeInfo = {
		path: symlinkToMain,
		branch: "main",
		bare: false,
		prunable: false,
	};

	const sessions: CollisionCandidateSession[] = [
		makeSession("local:main", {
			provider: "claude-code",
			runtime: "local",
			status: "active",
			workspacePath: mainCheckout,
		}),
		makeSession("local:nested", {
			provider: "claude-code",
			runtime: "local",
			status: "active",
			workspacePath: nestedWorktree,
		}),
		makeSession("local:symlink-session", {
			provider: "claude-code",
			runtime: "local",
			status: "active",
			workspacePath: symlinkToMain,
		}),
		makeSession("local:bare-repo-name", {
			provider: "claude-code",
			runtime: "local",
			status: "active",
			workspacePath: "delivery",
			repo: "delivery",
		}),
	];

	expect(
		matchSessionsToWorktree(mainWt, sessions).map((p) => p.session.id),
	).toEqual(["local:main"]);
	expect(
		matchSessionsToWorktree(nestedWt, sessions).map((p) => p.session.id),
	).toEqual(["local:nested"]);
	expect(matchSessionsToWorktree(symlinkWt, sessions)).toEqual([]);
	expect(
		matchSessionsToWorktree(mainWt, [
			makeSession("cloud:only", {
				provider: "cursor-cloud",
				runtime: "cloud",
				status: "active",
				workspacePath: mainCheckout,
			}),
			makeSession("finished:only", {
				provider: "claude-code",
				runtime: "local",
				status: "finished",
				workspacePath: mainCheckout,
			}),
		]),
	).toEqual([]);
});

test("detectFileCollisions normalizes real git worktree paths while rejecting symlinks, cloud, and finished sessions", async () => {
	const root = tempDir("real-active-local-");
	const repo = join(root, "delivery");
	const repoLink = join(root, "delivery-link");
	mkdirSync(repo, { recursive: true });
	symlinkSync(repo, repoLink);

	const run = (cwd: string, args: string[]) => {
		const res = safeGit(cwd, args);
		if (res.code !== 0) {
			throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
		}
	};

	run(repo, ["init", "-b", "main"]);
	run(repo, ["config", "user.email", "test@example.com"]);
	run(repo, ["config", "user.name", "Test"]);
	writeFileSync(join(repo, "app.ts"), "export const a = 1;\n");
	run(repo, ["add", "."]);
	run(repo, ["commit", "-m", "init"]);
	writeFileSync(join(repo, "app.ts"), "export const a = 2;\n");

	const realRepo = realpathSync(repo);

	// 1 active local session + finished + cloud + symlinked session => zero collisions
	const singleReport = await detectFileCollisions({
		repoRoot: repo,
		sessions: [
			makeSession("local:one", {
				provider: "claude-code",
				runtime: "local",
				status: "active",
				repo: "delivery",
				workspacePath: repo,
			}),
			makeSession("local:symlink", {
				provider: "codex-cli",
				runtime: "local",
				status: "active",
				repo: "delivery",
				workspacePath: repoLink,
			}),
			makeSession("local:done", {
				provider: "claude-code",
				runtime: "local",
				status: "finished",
				repo: "delivery",
				workspacePath: realRepo,
			}),
			makeSession("cloud:remote", {
				provider: "cursor-cloud",
				runtime: "cloud",
				status: "active",
				repo: "delivery",
				workspacePath: realRepo,
			}),
		],
		now: NOW,
	});
	expect(singleReport.warnings).toEqual([]);
	expect(singleReport.collisions).toEqual([]);

	// 2 active non-cloud sessions (raw tmpdir path + realpath hint) => 1 high-severity collision
	const pairReport = await detectFileCollisions({
		repoRoot: repo,
		sessions: [
			makeSession("local:one", {
				provider: "claude-code",
				runtime: "local",
				status: "active",
				workspacePath: repo,
			}),
			makeSession("ide:two", {
				provider: "cursor-ide",
				runtime: "ide",
				status: "active",
			}),
			makeSession("cloud:remote", {
				provider: "cursor-cloud",
				runtime: "cloud",
				status: "active",
				workspacePath: realRepo,
			}),
			makeSession("local:done", {
				provider: "claude-code",
				runtime: "local",
				status: "finished",
				workspacePath: realRepo,
			}),
		],
		sessionHints: {
			"ide:two": { worktree: realRepo },
		},
		now: NOW,
	});
	expect(pairReport.warnings).toEqual([]);
	expect(pairReport.collisions).toHaveLength(1);
	expect(pairReport.collisions[0]?.path).toBe("app.ts");
	expect(pairReport.collisions[0]?.severity).toBe("high");
	expect(pairReport.collisions[0]?.sessions.map((s) => s.id)).toEqual([
		"ide:two",
		"local:one",
	]);
});

function initRepo(repo: string): void {
	mkdirSync(join(repo, "src"), { recursive: true });
	writeFileSync(join(repo, "src", "app.ts"), "export const a = 1;\n");
	writeFileSync(join(repo, ".gitignore"), ".delivery/\n");
	for (const args of [
		["init", "-b", "main"],
		["config", "user.email", "test@example.com"],
		["config", "user.name", "Test"],
		["add", "."],
		["commit", "-m", "init"],
	]) {
		const res = safeGit(repo, args);
		if (res.code !== 0) {
			throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
		}
	}
	writeFileSync(join(repo, "src", "app.ts"), "export const a = 2;\n");
}

test("provider sessions keep workspacePath through aggregateSessions so a real collision is reported", async () => {
	const root = tempDir("provider-e2e-");
	const repo = join(root, "repo");
	initRepo(repo);
	const realRepo = realpathSync(repo);

	const claudeDir = join(root, ".claude");
	mkdirSync(join(claudeDir, "sessions"), { recursive: true });
	writeFileSync(
		join(claudeDir, "sessions", "1234.json"),
		JSON.stringify({
			pid: 1234,
			sessionId: "sess-a",
			cwd: realRepo,
			startedAt: NOW.getTime() - 60_000,
		}),
	);

	const codexId = "019b0000-aaaa-7000-8000-000000000001";
	const codexDir = join(root, ".codex");
	const rolloutDir = join(codexDir, "sessions", "2026", "10", "29");
	mkdirSync(rolloutDir, { recursive: true });
	const rollout = join(
		rolloutDir,
		`rollout-2026-10-29T11-00-00-${codexId}.jsonl`,
	);
	writeFileSync(
		rollout,
		`${JSON.stringify({
			timestamp: NOW.toISOString(),
			type: "session_meta",
			payload: { id: codexId, cwd: join(realRepo, "src") },
		})}\n`,
	);
	utimesSync(rollout, NOW, NOW);

	const snapshot = await aggregateSessions(
		[
			createClaudeCodeProvider({
				claudeDir,
				stateRoot: join(root, "state"),
				env: {},
				isPidAlive: (pid) => pid === 1234,
			}),
			createCodexCliProvider({
				codexDir,
				env: {},
				listProcesses: async () => [
					{ pid: 4242, command: "codex", cwd: join(realRepo, "src") },
				],
			}),
		],
		NOW,
	);
	expect(snapshot.sessions.map((s) => s.delivery)).toEqual([
		undefined,
		undefined,
	]);

	const report = await detectFileCollisions({
		repoRoot: repo,
		sessions: snapshot.sessions,
		now: NOW,
	});

	expect(report.warnings).toEqual([]);
	expect(report.collisions.map((c) => c.path)).toEqual(["src/app.ts"]);
	expect(report.collisions[0]?.severity).toBe("high");
	expect(report.collisions[0]?.sessions.map((s) => s.id)).toEqual([
		"claude-code:sess-a",
		`codex-cli:${codexId}`,
	]);
});

function virtualWorktree(path: string, branch: string): GitWorktreeInfo {
	return { path, branch, bare: false, prunable: false };
}

test("matchSessionsToWorktree binds a subdirectory session only to the innermost known worktree", () => {
	const parent = virtualWorktree("/repos/delivery", "main");
	const child = virtualWorktree(
		"/repos/delivery/.delivery/worktrees/mux-2",
		"feat/mux-2",
	);
	const all = [parent, child];
	const sessions = [
		makeSession("local:parent-sub", {
			workspacePath: "/repos/delivery/factory/scripts",
		}),
		makeSession("local:child-root", { workspacePath: child.path }),
		makeSession("local:child-sub", {
			workspacePath: `${child.path}/factory`,
		}),
		makeSession("local:sibling-prefix", {
			workspacePath: "/repos/delivery-2/factory",
		}),
		makeSession("local:dotdot-name", {
			workspacePath: "/repos/delivery/..cache",
		}),
	];

	expect(
		matchSessionsToWorktree(parent, sessions, undefined, all).map(
			(p) => p.session.id,
		),
	).toEqual(["local:parent-sub", "local:dotdot-name"]);
	expect(
		matchSessionsToWorktree(child, sessions, undefined, all).map(
			(p) => p.session.id,
		),
	).toEqual(["local:child-root", "local:child-sub"]);
});

test("detectFileCollisions passes the known worktrees so nested subdirectory sessions never collide with the parent", async () => {
	const childPath = "/repos/delivery/.delivery/worktrees/mux-2";
	const gitRunner: CollisionGitRunner = async (_cwd, args) => {
		if (args[0] === "worktree") {
			return {
				code: 0,
				stdout: [
					"worktree /repos/delivery",
					"branch refs/heads/main",
					"",
					`worktree ${childPath}`,
					"branch refs/heads/feat/mux-2",
					"",
				].join("\n"),
				stderr: "",
			};
		}
		return args[0] === "status"
			? { code: 0, stdout: " M shared.ts\n", stderr: "" }
			: { code: 0, stdout: "", stderr: "" };
	};

	const report = await detectFileCollisions({
		repoRoot: "/repos/delivery",
		sessions: [
			makeSession("local:parent", {
				workspacePath: "/repos/delivery/factory",
			}),
			makeSession("local:child", { workspacePath: `${childPath}/factory` }),
		],
		gitRunner,
		now: NOW,
	});

	expect(report.collisions).toHaveLength(1);
	expect(report.collisions[0]?.sessions.map((s) => [s.id, s.worktree])).toEqual(
		[
			["local:child", childPath],
			["local:parent", "/repos/delivery"],
		],
	);
});

const WT_A = virtualWorktree("/repos/wt-a", "feat/a");
const WT_B = virtualWorktree("/repos/wt-b", "feat/b");
const matchedIds = (
	worktree: GitWorktreeInfo,
	session: CollisionCandidateSession,
	hints?: Parameters<typeof matchSessionsToWorktree>[2],
) =>
	matchSessionsToWorktree(worktree, [session], hints, [WT_A, WT_B]).map(
		(p) => p.session.id,
	);

test("matchSessionsToWorktree prefers hint.worktree over session.workspacePath", () => {
	const session = makeSession("s", { workspacePath: WT_A.path });
	const hints = { s: { worktree: WT_B.path } };

	expect(matchedIds(WT_A, session, hints)).toEqual([]);
	expect(matchedIds(WT_B, session, hints)).toEqual(["s"]);
});

test("matchSessionsToWorktree lets an explicit workspacePath veto a delivery key naming another worktree", () => {
	const session = makeSession("s", {
		workspacePath: WT_B.path,
		delivery: { runId: "r1", key: "wt-a", sandboxed: false },
	});

	expect(matchedIds(WT_A, session)).toEqual([]);
	expect(matchedIds(WT_B, session)).toEqual(["s"]);
});

test("matchSessionsToWorktree falls back to session.cwd without a hint or workspacePath", () => {
	const session = makeSession("s", { cwd: WT_A.path });

	expect(matchedIds(WT_A, session)).toEqual(["s"]);
	expect(matchedIds(WT_B, session)).toEqual([]);
});

test("matchSessionsToWorktree matches hint.branch only when no explicit path is present", () => {
	const hints = { s: { branch: "feat/a" } };

	expect(matchedIds(WT_A, makeSession("s"), hints)).toEqual(["s"]);
	expect(matchedIds(WT_B, makeSession("s"), hints)).toEqual([]);
	const elsewhere = makeSession("s", { workspacePath: WT_B.path });
	expect(matchedIds(WT_A, elsewhere, hints)).toEqual([]);
});

test("detectFileCollisions does not scan a hint.repo named only by cloud or finished sessions", async () => {
	const scanned: string[] = [];
	const gitRunner: CollisionGitRunner = async (cwd) => {
		scanned.push(cwd);
		return { code: 0, stdout: "", stderr: "" };
	};

	await detectFileCollisions({
		repoRoot: "/repos/delivery",
		sessions: [
			makeSession("cloud:one", { runtime: "cloud" }),
			makeSession("local:done", { status: "finished" }),
		],
		sessionHints: {
			"cloud:one": { repo: "/repos/other" },
			"local:done": { repo: "/repos/other" },
		},
		gitRunner,
		now: NOW,
	});

	expect(scanned).toEqual(["/repos/delivery"]);
});

test("detectFileCollisions resolves a symlinked parent directory to the real git worktree", async () => {
	const root = tempDir("symlink-parent-");
	const repo = join(root, "real", "repo");
	initRepo(repo);
	symlinkSync(join(root, "real"), join(root, "link"));
	const linkedRepo = join(root, "link", "repo");

	const report = await detectFileCollisions({
		repoRoot: linkedRepo,
		sessions: [
			makeSession("local:linked", { workspacePath: linkedRepo }),
			makeSession("local:real", { workspacePath: realpathSync(repo) }),
		],
		now: NOW,
	});

	expect(report.warnings).toEqual([]);
	expect(report.collisions.map((c) => c.path)).toEqual(["src/app.ts"]);
	expect(report.collisions[0]?.sessions.map((s) => s.id)).toEqual([
		"local:linked",
		"local:real",
	]);
});
