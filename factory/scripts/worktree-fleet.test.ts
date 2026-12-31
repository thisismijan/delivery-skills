import { afterEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMonitorServer } from "./monitor-server";
import type { AgentSession } from "./monitor-types";
import {
	type WorktreeFleetEntry,
	auditWorktreeFleet,
	parseSessionList,
} from "./worktree-fleet";

const roots: string[] = [];
const servers: { stop: () => void }[] = [];

afterEach(() => {
	for (const server of servers.splice(0)) server.stop();
	for (const root of roots.splice(0)) {
		rmSync(root, { recursive: true, force: true });
	}
});

const GIT_ENV = {
	...process.env,
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@example.invalid",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@example.invalid",
};

function git(cwd: string, ...args: string[]): string {
	const proc = Bun.spawnSync(["git", ...args], {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
		env: GIT_ENV,
	});
	if (proc.exitCode !== 0) {
		throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`);
	}
	return proc.stdout.toString().trim();
}

function commit(dir: string, file: string): void {
	writeFileSync(join(dir, file), `${file}\n`);
	git(dir, "add", file);
	git(dir, "commit", "--quiet", "-m", file);
}

interface Fleet {
	root: string;
	primary: string;
	active: string;
	dirty: string;
	unpushed: string;
	pushedUnmerged: string;
	done: string;
}

// A primary checkout plus five linked worktrees. Four of them must be kept and
// `done` is the only clean, merged, inactive one.
function fixture(): Fleet {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "worktree-fleet-")));
	roots.push(root);
	const remote = join(root, "remote.git");
	const primary = join(root, "primary");
	git(root, "init", "--quiet", "--bare", "-b", "main", remote);
	git(root, "clone", "--quiet", remote, primary);
	git(primary, "config", "commit.gpgsign", "false");
	commit(primary, "a.txt");
	git(primary, "push", "--quiet", "origin", "HEAD:main");

	const add = (name: string) => {
		const path = join(root, name);
		git(primary, "worktree", "add", "--quiet", "--detach", path, "HEAD");
		return path;
	};
	const active = add("wt-active");
	const dirty = add("wt-dirty");
	writeFileSync(join(dirty, "scratch.txt"), "wip\n");
	const unpushed = add("wt-unpushed");
	git(unpushed, "switch", "--quiet", "-c", "unpushed");
	commit(unpushed, "u.txt");
	const pushedUnmerged = add("wt-pushed-unmerged");
	git(pushedUnmerged, "switch", "--quiet", "-c", "pushed-unmerged");
	commit(pushedUnmerged, "p.txt");
	git(pushedUnmerged, "push", "--quiet", "-u", "origin", "pushed-unmerged");
	const done = add("wt-done");
	return { root, primary, active, dirty, unpushed, pushedUnmerged, done };
}

function session(over: Partial<AgentSession> & { cwd?: string }) {
	return {
		id: "s-1",
		provider: "local-agent",
		runtime: "local" as const,
		status: "active" as const,
		startedAt: "2026-10-29T11:00:00.000Z",
		durationSeconds: 60,
		task: "work",
		currentActivity: "working",
		tokens: { available: false as const, reason: "none" },
		capabilities: { canKill: false, hasTokens: false, hasLiveActivity: true },
		...over,
	};
}

function byPath(
	entries: WorktreeFleetEntry[],
	path: string,
): WorktreeFleetEntry {
	const found = entries.find((entry) => entry.path === path);
	if (!found) throw new Error(`no entry for ${path}`);
	return found;
}

function snapshot(fleet: Fleet): string {
	const paths = [
		fleet.primary,
		fleet.active,
		fleet.dirty,
		fleet.unpushed,
		fleet.pushedUnmerged,
		fleet.done,
	];
	return JSON.stringify({
		list: git(fleet.primary, "worktree", "list", "--porcelain"),
		refs: git(fleet.primary, "for-each-ref"),
		trees: paths.map((path) => ({
			path,
			exists: existsSync(path),
			head: existsSync(path) ? git(path, "rev-parse", "HEAD") : null,
			status: existsSync(path)
				? git(path, "status", "--porcelain", "--untracked-files=all")
				: null,
		})),
	});
}

test("dry run selects only the clean, merged, inactive worktree and changes nothing", async () => {
	const fleet = fixture();
	const before = snapshot(fleet);
	const report = await auditWorktreeFleet({
		repoRoot: fleet.primary,
		sessions: [session({ workspacePath: fleet.active })],
	});
	expect(snapshot(fleet)).toBe(before);
	expect(report.mode).toBe("dry-run");
	expect(report.summary).toEqual({
		scanned: 5,
		removed: 0,
		wouldRemove: 1,
		kept: 3,
		pausedDirty: 1,
	});
	expect(byPath(report.worktrees, fleet.done).decision).toBe("would-remove");
	expect(byPath(report.worktrees, fleet.active)).toMatchObject({
		decision: "kept",
		reasons: ["active session"],
		sessionIds: ["s-1"],
	});
	const dirty = byPath(report.worktrees, fleet.dirty);
	expect(dirty.decision).toBe("paused");
	expect(dirty.reasons.join(" ")).toContain("uncommitted changes");
	expect(dirty.reasons.join(" ")).toContain("scratch.txt");
	expect(byPath(report.worktrees, fleet.unpushed)).toMatchObject({
		decision: "kept",
	});
	expect(byPath(report.worktrees, fleet.unpushed).reasons.join(" ")).toContain(
		"unmerged commits",
	);
	expect(
		byPath(report.worktrees, fleet.pushedUnmerged).reasons.join(" "),
	).toContain("not merged into");
	expect(report.worktrees.map((entry) => entry.path)).not.toContain(
		fleet.primary,
	);
});

test("apply removes only the clean, merged, inactive worktree and never the primary", async () => {
	const fleet = fixture();
	const report = await auditWorktreeFleet({
		repoRoot: fleet.primary,
		apply: true,
		sessions: [session({ workspacePath: fleet.active })],
	});
	expect(report.mode).toBe("apply");
	expect(report.summary).toEqual({
		scanned: 5,
		removed: 1,
		wouldRemove: 0,
		kept: 3,
		pausedDirty: 1,
	});
	expect(byPath(report.worktrees, fleet.done).decision).toBe("removed");
	expect(existsSync(fleet.done)).toBe(false);
	for (const kept of [
		fleet.active,
		fleet.dirty,
		fleet.unpushed,
		fleet.pushedUnmerged,
		fleet.primary,
	]) {
		expect(existsSync(kept)).toBe(true);
	}
	expect(readFileSync(join(fleet.dirty, "scratch.txt"), "utf8")).toBe("wip\n");
	expect(git(fleet.primary, "branch", "--show-current")).toBe("main");
	for (const entry of report.worktrees) {
		if (entry.decision !== "removed")
			expect(entry.reasons.length).toBeGreaterThan(0);
	}
});

test("running from a linked worktree still never targets the primary checkout", async () => {
	const fleet = fixture();
	const report = await auditWorktreeFleet({
		repoRoot: fleet.done,
		apply: true,
	});
	expect(report.worktrees.map((entry) => entry.path)).not.toContain(
		fleet.primary,
	);
	expect(existsSync(fleet.primary)).toBe(true);
});

test("a live worker in dispatch.json keeps its worktree, a finished one does not", async () => {
	const fleet = fixture();
	const dispatch = {
		workers: [
			{
				key: "WORK-1",
				dispatchedAt: "2026-10-29T11:00:00.000Z",
				worktree: fleet.done,
			},
		],
	};
	const live = await auditWorktreeFleet({
		repoRoot: fleet.primary,
		dispatches: [dispatch],
	});
	expect(byPath(live.worktrees, fleet.done)).toMatchObject({
		decision: "kept",
		reasons: ["live worker"],
		workerKeys: ["WORK-1"],
	});

	const finished = await auditWorktreeFleet({
		repoRoot: fleet.primary,
		dispatches: [
			{
				workers: [
					{
						...(dispatch.workers[0] as object),
						key: "WORK-1",
						dispatchedAt: "2026-10-29T11:00:00.000Z",
						finishedAt: "2026-10-29T11:30:00.000Z",
					},
				],
			},
		],
	});
	expect(byPath(finished.worktrees, fleet.done).decision).toBe("would-remove");
});

test("a live worker without a recorded worktree is matched by key in the folder name", async () => {
	const fleet = fixture();
	const keyed = join(fleet.root, "wt-WORK-7");
	git(fleet.primary, "worktree", "add", "--quiet", "--detach", keyed, "HEAD");
	const report = await auditWorktreeFleet({
		repoRoot: fleet.primary,
		dispatches: [
			{
				workers: [{ key: "WORK-7", dispatchedAt: "2026-10-29T11:00:00.000Z" }],
			},
		],
	});
	expect(byPath(report.worktrees, keyed).reasons).toEqual(["live worker"]);
	expect(byPath(report.worktrees, fleet.done).decision).toBe("would-remove");
});

test("a finished session does not keep a worktree", async () => {
	const fleet = fixture();
	const report = await auditWorktreeFleet({
		repoRoot: fleet.primary,
		sessions: [session({ workspacePath: fleet.done, status: "finished" })],
	});
	expect(byPath(report.worktrees, fleet.done).decision).toBe("would-remove");
});

test("an idle session still counts as live, and a dirty worktree reports every reason", async () => {
	const fleet = fixture();
	const report = await auditWorktreeFleet({
		repoRoot: fleet.primary,
		sessions: [
			session({ id: "idle-1", status: "idle", workspacePath: fleet.done }),
			session({ id: "dirty-1", workspacePath: fleet.dirty }),
		],
	});
	expect(byPath(report.worktrees, fleet.done).reasons).toEqual([
		"active session",
	]);
	const dirty = byPath(report.worktrees, fleet.dirty);
	expect(dirty.decision).toBe("paused");
	expect(dirty.reasons[0]).toBe("active session");
	expect(dirty.reasons.join(" ")).toContain("uncommitted changes");
});

test("an unresolvable base keeps everything instead of guessing", async () => {
	const fleet = fixture();
	await expect(
		auditWorktreeFleet({ repoRoot: fleet.primary, base: "no-such-ref" }),
	).rejects.toThrow("does not resolve");
});

test("a worktree behind an older base is unmerged", async () => {
	const fleet = fixture();
	commit(fleet.primary, "later.txt");
	git(fleet.primary, "push", "--quiet", "origin", "HEAD:main");
	git(fleet.primary, "fetch", "--quiet", "origin");
	commit(fleet.done, "ahead.txt");
	git(fleet.done, "push", "--quiet", "origin", "HEAD:refs/heads/ahead");
	const report = await auditWorktreeFleet({
		repoRoot: fleet.primary,
		base: "origin/main",
	});
	expect(byPath(report.worktrees, fleet.done).decision).toBe("kept");
	expect(byPath(report.worktrees, fleet.done).reasons.join(" ")).toContain(
		"not merged into origin/main",
	);
});

test("parseSessionList accepts a bare array or a monitor snapshot and rejects junk", () => {
	const one = session({});
	expect(parseSessionList([one])).toHaveLength(1);
	expect(parseSessionList({ sessions: [one] })).toHaveLength(1);
	expect(() => parseSessionList({ nope: true })).toThrow();
});

test("the CLI defaults to dry-run, honours --apply, and reads session and dispatch files", () => {
	const fleet = fixture();
	const sessionsFile = join(fleet.root, "sessions.json");
	const dispatchFile = join(fleet.root, "dispatch.json");
	writeFileSync(
		sessionsFile,
		JSON.stringify({ sessions: [session({ workspacePath: fleet.active })] }),
	);
	writeFileSync(
		dispatchFile,
		JSON.stringify({
			workers: [
				{
					key: "WORK-2",
					dispatchedAt: "2026-10-29T11:00:00.000Z",
					finishedAt: "2026-10-29T11:10:00.000Z",
				},
			],
		}),
	);
	const run = (...extra: string[]) =>
		Bun.spawnSync(
			[
				"bun",
				join(import.meta.dir, "worktree-fleet.ts"),
				fleet.primary,
				"--sessions",
				sessionsFile,
				"--dispatch",
				dispatchFile,
				...extra,
			],
			{ stdout: "pipe", stderr: "pipe", env: GIT_ENV },
		);
	const dry = run();
	expect(dry.exitCode).toBe(0);
	const dryReport = JSON.parse(dry.stdout.toString());
	expect(dryReport).toMatchObject({
		repoRoot: fleet.primary,
		mode: "dry-run",
		summary: {
			scanned: 5,
			removed: 0,
			wouldRemove: 1,
			kept: 3,
			pausedDirty: 1,
		},
	});
	expect(existsSync(fleet.done)).toBe(true);

	const applied = run("--apply");
	expect(applied.exitCode).toBe(0);
	expect(JSON.parse(applied.stdout.toString()).summary.removed).toBe(1);
	expect(existsSync(fleet.done)).toBe(false);
	expect(existsSync(fleet.dirty)).toBe(true);
});

test("the CLI rejects bad usage and malformed dispatch files without removing anything", () => {
	const fleet = fixture();
	const bad = join(fleet.root, "bad.json");
	writeFileSync(bad, "{}");
	const usage = Bun.spawnSync(
		["bun", join(import.meta.dir, "worktree-fleet.ts"), "--apply"],
		{ stdout: "pipe", stderr: "pipe", env: GIT_ENV },
	);
	expect(usage.exitCode).toBe(2);
	const malformed = Bun.spawnSync(
		[
			"bun",
			join(import.meta.dir, "worktree-fleet.ts"),
			fleet.primary,
			"--apply",
			"--dispatch",
			bad,
		],
		{ stdout: "pipe", stderr: "pipe", env: GIT_ENV },
	);
	expect(malformed.exitCode).toBe(1);
	expect(existsSync(fleet.done)).toBe(true);
});

test("the monitor exposes no worktree cleanup endpoint and never loads fleet cleanup", async () => {
	const source = readFileSync(
		join(import.meta.dir, "monitor-server.ts"),
		"utf8",
	);
	expect(source).not.toMatch(/worktree-fleet|worktree-close|closeWorktree/);
	expect(source).not.toMatch(/\/api\/[^"'`\s]*(worktree|cleanup|fleet)/i);

	const repoRoot = realpathSync(mkdtempSync(join(tmpdir(), "fleet-monitor-")));
	roots.push(repoRoot);
	const handle = startMonitorServer({
		repoRoot,
		stateRoot: join(repoRoot, ".delivery"),
		guardrailsPath: join(repoRoot, ".delivery", "monitor-guardrails.json"),
		providers: [],
		port: 0,
	});
	servers.push(handle);
	for (const path of [
		"/api/worktrees",
		"/api/worktrees/cleanup",
		"/api/worktrees/fleet",
		"/api/cleanup",
		"/api/fleet/cleanup",
	]) {
		for (const method of ["POST", "PUT", "DELETE", "GET"]) {
			const res = await fetch(`${handle.url}${path}`, {
				method,
				headers: {
					"Content-Type": "application/json",
					Origin: handle.url,
					"X-Delivery-CSRF": handle.csrfToken,
				},
				...(method === "GET" ? {} : { body: "{}" }),
			});
			expect(res.status).toBe(404);
		}
	}
});

test("--apply refuses to remove worktrees when session liveness is not supplied", async () => {
	const fleet = fixture();
	const report = await auditWorktreeFleet({
		repoRoot: fleet.primary,
		apply: true,
		dispatches: [],
	});
	expect(report.summary.removed).toBe(0);
	expect(existsSync(fleet.done)).toBe(true);
	const doneEntry = report.worktrees.find((w) => w.path === fleet.done);
	expect(doneEntry?.reasons.join(" ")).toMatch(/session liveness unproven/i);

	const cli = Bun.spawnSync(
		[
			"bun",
			join(import.meta.dir, "worktree-fleet.ts"),
			fleet.primary,
			"--apply",
		],
		{ stdout: "pipe", stderr: "pipe", env: GIT_ENV },
	);
	expect(cli.exitCode).toBe(1);
	expect(cli.stderr.toString()).toMatch(/--sessions/);
	expect(existsSync(fleet.done)).toBe(true);
});
