import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createClaudeCodeProvider,
	defaultKillProcessTree,
} from "./claude-code-provider";

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const NOW = new Date("2026-12-16T12:00:00.000Z");
const STARTED = new Date(NOW.getTime() - 90 * 60_000);

function temp(): string {
	const dir = mkdtempSync(join(tmpdir(), "claude-provider-"));
	dirs.push(dir);
	return dir;
}

const encode = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-");

function writeSession(
	claudeDir: string,
	name: string,
	body: Record<string, unknown>,
) {
	mkdirSync(join(claudeDir, "sessions"), { recursive: true });
	writeFileSync(
		join(claudeDir, "sessions", `${name}.json`),
		JSON.stringify(body),
	);
}

function transcriptDir(claudeDir: string, cwd: string): string {
	const dir = join(claudeDir, "projects", encode(cwd));
	mkdirSync(dir, { recursive: true });
	return dir;
}

const jsonl = (...rows: unknown[]) =>
	`${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;

const user = (text: string, extra: Record<string, unknown> = {}) => ({
	type: "user",
	timestamp: "2026-12-16T10:31:00.000Z",
	message: { role: "user", content: text },
	...extra,
});

const assistant = (
	id: string,
	usage: Record<string, number>,
	content: unknown[],
	timestamp = "2026-12-16T10:32:00.000Z",
) => ({
	type: "assistant",
	timestamp,
	message: { id, role: "assistant", content, usage },
});

const alive = (pids: number[]) => (pid: number) => pids.includes(pid);

function fixture() {
	const root = temp();
	const claudeDir = join(root, ".claude");
	mkdirSync(claudeDir, { recursive: true });
	return { root, claudeDir };
}

test("live session shows duration, task, activity, and deduplicated tokens", async () => {
	const { claudeDir } = fixture();
	const cwd = "/work/project-a";
	writeSession(claudeDir, "1234", {
		pid: 1234,
		sessionId: "sess-1",
		cwd,
		startedAt: STARTED.getTime(),
	});
	const dir = transcriptDir(claudeDir, cwd);
	writeFileSync(
		join(dir, "sess-1.jsonl"),
		jsonl(
			user("Fix the flaky login test\nwith detail"),
			assistant("msg_1", { input_tokens: 10, output_tokens: 1 }, [
				{ type: "text", text: "Looking" },
			]),
			assistant(
				"msg_1",
				{
					input_tokens: 10,
					output_tokens: 40,
					cache_read_input_tokens: 100,
					cache_creation_input_tokens: 5,
				},
				[{ type: "tool_use", name: "Bash", input: {} }],
			),
			assistant(
				"msg_2",
				{ input_tokens: 2, output_tokens: 3 },
				[{ type: "tool_use", name: "Edit", input: {} }],
				"2026-12-16T11:59:00.000Z",
			),
		),
	);
	const provider = createClaudeCodeProvider({
		claudeDir,
		isPidAlive: alive([1234]),
	});
	expect(provider.id).toBe("claude-code");
	const result = await provider.listSessions(NOW);
	expect(result.mode).toBe("available");
	expect(result.sessions).toHaveLength(1);
	const session = result.sessions[0];
	expect(session?.id).toBe("claude-code:sess-1");
	expect(session?.provider).toBe("claude-code");
	expect(session?.runtime).toBe("local");
	expect(session?.status).toBe("active");
	expect(session?.durationSeconds).toBe(90 * 60);
	expect(session?.startedAt).toBe(STARTED.toISOString());
	expect(session?.task).toBe("Fix the flaky login test with detail");
	expect(session?.currentActivity).toContain("Edit");
	expect(session?.tokens).toEqual({
		available: true,
		totalTokens: 10 + 40 + 100 + 5 + 2 + 3,
		inputTokens: 12,
		outputTokens: 43,
		cacheReadTokens: 100,
		cacheWriteTokens: 5,
	});
	expect(session?.capabilities.canKill).toBe(true);
	expect(session?.capabilities.hasTokens).toBe(true);
	expect(session?.capabilities.hasLiveActivity).toBe(true);
});

test("subagent transcripts aggregate into the session and long tasks truncate", async () => {
	const { claudeDir } = fixture();
	const cwd = "/work/project-b";
	writeSession(claudeDir, "55", {
		pid: 55,
		sessionId: "sess-2",
		cwd,
		startedAt: STARTED.toISOString(),
	});
	const dir = transcriptDir(claudeDir, cwd);
	writeFileSync(
		join(dir, "sess-2.jsonl"),
		jsonl(
			user(`Please ${"refactor ".repeat(100)}`),
			assistant("a", { input_tokens: 1, output_tokens: 1 }, [
				{ type: "text", text: "main" },
			]),
		),
	);
	mkdirSync(join(dir, "sess-2", "subagents"), { recursive: true });
	writeFileSync(
		join(dir, "sess-2", "subagents", "agent-1.jsonl"),
		jsonl(
			assistant("s1", { input_tokens: 5, output_tokens: 1 }, []),
			assistant("s1", { input_tokens: 5, output_tokens: 9 }, []),
		),
	);
	writeFileSync(
		join(dir, "sess-2", "subagents", "agent-2.jsonl"),
		jsonl(assistant("s2", { input_tokens: 7, output_tokens: 2 }, [])),
	);
	const result = await createClaudeCodeProvider({
		claudeDir,
		isPidAlive: alive([55]),
	}).listSessions(NOW);
	const session = result.sessions[0];
	expect(session?.tokens).toMatchObject({
		available: true,
		totalTokens: 2 + 14 + 9,
		inputTokens: 13,
		outputTokens: 12,
	});
	expect(session?.task.length).toBeLessThanOrEqual(200);
	expect(session?.task.endsWith("...")).toBe(true);
});

test("stale session file with a dead PID is hidden and not killable", async () => {
	const { claudeDir } = fixture();
	writeSession(claudeDir, "dead", {
		pid: 999_999,
		sessionId: "sess-dead",
		cwd: "/work/x",
		startedAt: STARTED.getTime(),
	});
	writeSession(claudeDir, "live", {
		pid: 7,
		sessionId: "sess-live",
		cwd: "/work/y",
		startedAt: STARTED.getTime(),
	});
	const kills: number[] = [];
	const provider = createClaudeCodeProvider({
		claudeDir,
		isPidAlive: alive([7]),
		killProcessTree: async (pid) => {
			kills.push(pid);
			return { ok: true, message: "stopped" };
		},
	});
	const result = await provider.listSessions(NOW);
	expect(result.sessions.map((s) => s.id)).toEqual(["claude-code:sess-live"]);
	const refused = await provider.stopSession?.("claude-code:sess-dead");
	expect(refused?.ok).toBe(false);
	expect(kills).toEqual([]);
});

test("default liveness check treats the current process as alive and a dead pid as gone", async () => {
	const { claudeDir } = fixture();
	writeSession(claudeDir, "self", {
		pid: process.pid,
		sessionId: "sess-self",
		cwd: "/work/z",
		startedAt: STARTED.getTime(),
	});
	writeSession(claudeDir, "gone", {
		pid: 2_147_483_000,
		sessionId: "sess-gone",
		cwd: "/work/z",
		startedAt: STARTED.getTime(),
	});
	const result = await createClaudeCodeProvider({ claudeDir }).listSessions(
		NOW,
	);
	expect(result.sessions.map((s) => s.id)).toEqual(["claude-code:sess-self"]);
});

test("missing claude directory reports absent", async () => {
	const root = temp();
	const result = await createClaudeCodeProvider({
		claudeDir: join(root, "nope"),
	}).listSessions(NOW);
	expect(result).toEqual({ mode: "absent", sessions: [] });
});

test("claude directory without sessions is available and empty", async () => {
	const { claudeDir } = fixture();
	const result = await createClaudeCodeProvider({ claudeDir }).listSessions(
		NOW,
	);
	expect(result.mode).toBe("available");
	expect(result.sessions).toEqual([]);
});

test("malformed session files and transcript lines are isolated with sanitized warnings", async () => {
	const { claudeDir } = fixture();
	mkdirSync(join(claudeDir, "sessions"), { recursive: true });
	writeFileSync(join(claudeDir, "sessions", "bad.json"), "{not json\n\u0007");
	writeFileSync(
		join(claudeDir, "sessions", "shape.json"),
		JSON.stringify({ pid: "x" }),
	);
	const cwd = "/work/project-c";
	writeSession(claudeDir, "9", {
		pid: 9,
		sessionId: "sess-9",
		cwd,
		startedAt: STARTED.getTime(),
	});
	const dir = transcriptDir(claudeDir, cwd);
	writeFileSync(
		join(dir, "sess-9.jsonl"),
		`${jsonl(
			user("Do the thing"),
			assistant("m1", { input_tokens: 4, output_tokens: 6 }, []),
		)}garbage line\n{"type":"assistant","message":{"id":"m2","usage":{"input_tok`,
	);
	const result = await createClaudeCodeProvider({
		claudeDir,
		isPidAlive: alive([9]),
	}).listSessions(NOW);
	expect(result.mode).toBe("available");
	expect(result.sessions).toHaveLength(1);
	expect(result.sessions[0]?.task).toBe("Do the thing");
	expect(result.sessions[0]?.tokens).toMatchObject({
		available: true,
		totalTokens: 10,
	});
	expect(result.message).toContain("bad.json");
	expect([...(result.message ?? "")].some((c) => c.charCodeAt(0) < 32)).toBe(
		false,
	);
});

test("session without a transcript still lists with unavailable tokens", async () => {
	const { claudeDir } = fixture();
	writeSession(claudeDir, "3", {
		pid: 3,
		sessionId: "sess-3",
		cwd: "/work/none",
		startedAt: STARTED.getTime(),
	});
	const result = await createClaudeCodeProvider({
		claudeDir,
		isPidAlive: alive([3]),
	}).listSessions(NOW);
	const session = result.sessions[0];
	expect(session?.tokens.available).toBe(false);
	expect(session?.capabilities.hasTokens).toBe(false);
	expect(session?.capabilities.hasLiveActivity).toBe(false);
	expect(session?.task.length).toBeGreaterThan(0);
});

test("session id with path separators never escapes the projects directory", async () => {
	const { root, claudeDir } = fixture();
	writeFileSync(join(root, "secret.jsonl"), jsonl(user("leaked")));
	writeSession(claudeDir, "evil", {
		pid: 4,
		sessionId: "../../secret",
		cwd: "/work/evil",
		startedAt: STARTED.getTime(),
	});
	const result = await createClaudeCodeProvider({
		claudeDir,
		isPidAlive: alive([4]),
	}).listSessions(NOW);
	expect(result.sessions.map((s) => s.task)).not.toContain("leaked");
});

test("transcript quiet past the idle limit marks the session idle", async () => {
	const { claudeDir } = fixture();
	const cwd = "/work/idle";
	writeSession(claudeDir, "6", {
		pid: 6,
		sessionId: "sess-6",
		cwd,
		startedAt: STARTED.getTime(),
	});
	const file = join(transcriptDir(claudeDir, cwd), "sess-6.jsonl");
	writeFileSync(file, jsonl(user("wait")));
	const old = new Date(NOW.getTime() - 45 * 60_000);
	utimesSync(file, old, old);
	const result = await createClaudeCodeProvider({
		claudeDir,
		isPidAlive: alive([6]),
		idleLimitMinutes: 20,
	}).listSessions(NOW);
	expect(result.sessions[0]?.status).toBe("idle");
});

function deliveryFixture() {
	const { root, claudeDir } = fixture();
	const stateRoot = join(root, "state");
	const run = join(stateRoot, "workers", "run-1");
	mkdirSync(run, { recursive: true });
	writeFileSync(
		join(run, "dispatch.json"),
		JSON.stringify({
			workers: [{ key: "LOCAL-4", dispatchedAt: STARTED.toISOString() }],
		}),
	);
	writeFileSync(join(run, "LOCAL-4.md"), "journal\n");
	mkdirSync(join(stateRoot, "runs"), { recursive: true });
	writeFileSync(join(stateRoot, "runs", "run-1.md"), "# ledger\n");
	return { root, claudeDir, stateRoot };
}

function snapshot(dir: string): string[] {
	const out: string[] = [];
	const walk = (path: string) => {
		for (const name of readdirSync(path).sort()) {
			const full = join(path, name);
			const stat = statSync(full);
			if (stat.isDirectory()) walk(full);
			else out.push(`${full}:${stat.mtimeMs}:${readFileSync(full, "utf8")}`);
		}
	};
	walk(dir);
	return out;
}

test("session in a delivery worktree links to its run read-only", async () => {
	const { root, claudeDir, stateRoot } = deliveryFixture();
	const cwd = join(root, "worktrees", "local-4");
	writeSession(claudeDir, "8", {
		pid: 8,
		sessionId: "sess-8",
		cwd,
		startedAt: STARTED.getTime(),
	});
	writeSession(claudeDir, "10", {
		pid: 10,
		sessionId: "sess-10",
		cwd: join(root, "unrelated"),
		startedAt: STARTED.getTime(),
	});
	const before = snapshot(stateRoot);
	const result = await createClaudeCodeProvider({
		claudeDir,
		repoRoot: join(root, "repo"),
		stateRoot,
		isPidAlive: alive([8, 10]),
	}).listSessions(NOW);
	const linked = result.sessions.find((s) => s.id === "claude-code:sess-8");
	const other = result.sessions.find((s) => s.id === "claude-code:sess-10");
	expect(linked?.delivery).toMatchObject({ runId: "run-1", key: "LOCAL-4" });
	expect(other?.delivery).toBeUndefined();
	expect(snapshot(stateRoot)).toEqual(before);
});

test("stopSession stops the live process tree and reports the result", async () => {
	const { claudeDir } = fixture();
	writeSession(claudeDir, "42", {
		pid: 42,
		sessionId: "sess-42",
		cwd: "/work/s",
		startedAt: STARTED.getTime(),
	});
	const kills: number[] = [];
	const provider = createClaudeCodeProvider({
		claudeDir,
		isPidAlive: alive([42]),
		killProcessTree: async (pid) => {
			kills.push(pid);
			return { ok: true, message: `Stopped process tree of ${pid}` };
		},
	});
	const result = await provider.stopSession?.("claude-code:sess-42");
	expect(result).toEqual({ ok: true, message: "Stopped process tree of 42" });
	expect(kills).toEqual([42]);
});

test("stopSession refuses unknown ids, foreign prefixes, invalid and dead pids", async () => {
	const { claudeDir } = fixture();
	writeSession(claudeDir, "neg", {
		pid: -5,
		sessionId: "sess-neg",
		cwd: "/w",
		startedAt: STARTED.getTime(),
	});
	writeSession(claudeDir, "zero", {
		pid: 0,
		sessionId: "sess-zero",
		cwd: "/w",
		startedAt: STARTED.getTime(),
	});
	writeSession(claudeDir, "dead", {
		pid: 77,
		sessionId: "sess-dead",
		cwd: "/w",
		startedAt: STARTED.getTime(),
	});
	const kills: number[] = [];
	const provider = createClaudeCodeProvider({
		claudeDir,
		isPidAlive: () => false,
		killProcessTree: async (pid) => {
			kills.push(pid);
			return { ok: true, message: "stopped" };
		},
	});
	for (const id of [
		"claude-code:sess-unknown",
		"claude-code:sess-neg",
		"claude-code:sess-zero",
		"claude-code:sess-dead",
		"delivery:run:KEY-1",
		"claude-code:",
		"claude-code:../x",
	]) {
		const result = await provider.stopSession?.(id);
		expect(result?.ok).toBe(false);
		expect(result?.message.length).toBeGreaterThan(0);
	}
	expect(kills).toEqual([]);
});

test("stopSession reports a failed process tree kill", async () => {
	const { claudeDir } = fixture();
	writeSession(claudeDir, "5", {
		pid: 5,
		sessionId: "sess-5",
		cwd: "/w",
		startedAt: STARTED.getTime(),
	});
	const provider = createClaudeCodeProvider({
		claudeDir,
		isPidAlive: alive([5]),
		killProcessTree: async () => {
			throw new Error("EPERM\nnot allowed");
		},
	});
	const result = await provider.stopSession?.("claude-code:sess-5");
	expect(result?.ok).toBe(false);
	expect(result?.message).toContain("EPERM");
	expect(result?.message).not.toContain("\n");
});

test("default process tree killer stops the parent and its grandchild", async () => {
	const { claudeDir } = fixture();
	const child = Bun.spawn(["sh", "-c", "sleep 60 & echo $!; wait"], {
		stdout: "pipe",
		stderr: "ignore",
	});
	let grandchild = 0;
	try {
		const reader = child.stdout.getReader();
		const first = await reader.read();
		grandchild = Number(new TextDecoder().decode(first.value).trim());
		expect(Number.isInteger(grandchild) && grandchild > 0).toBe(true);
		expect(() => process.kill(grandchild, 0)).not.toThrow();
		writeSession(claudeDir, "real", {
			pid: child.pid,
			sessionId: "sess-real",
			cwd: "/w",
			startedAt: STARTED.getTime(),
		});
		const provider = createClaudeCodeProvider({ claudeDir });
		const result = await provider.stopSession?.("claude-code:sess-real");
		expect(result?.ok).toBe(true);
		await child.exited;
		expect(() => process.kill(child.pid, 0)).toThrow();
		expect(() => process.kill(grandchild, 0)).toThrow();
	} finally {
		child.kill("SIGKILL");
		if (grandchild > 0) {
			try {
				process.kill(grandchild, "SIGKILL");
			} catch {
				// already gone
			}
		}
	}
});

test("stopSession picks the live record when a stale file shares the session id", async () => {
	const { claudeDir } = fixture();
	writeSession(claudeDir, "100", {
		pid: 100,
		sessionId: "sess-resumed",
		cwd: "/w",
		startedAt: STARTED.getTime(),
	});
	writeSession(claudeDir, "200", {
		pid: 200,
		sessionId: "sess-resumed",
		cwd: "/w",
		startedAt: STARTED.getTime(),
	});
	const kills: number[] = [];
	const provider = createClaudeCodeProvider({
		claudeDir,
		isPidAlive: alive([200]),
		killProcessTree: async (pid) => {
			kills.push(pid);
			return { ok: true, message: "stopped" };
		},
	});
	expect((await provider.stopSession?.("claude-code:sess-resumed"))?.ok).toBe(
		true,
	);
	expect(kills).toEqual([200]);
});

test("PID 1 and the monitor's own pid are not killable and stop is refused", async () => {
	const { claudeDir } = fixture();
	writeSession(claudeDir, "init", {
		pid: 1,
		sessionId: "sess-init",
		cwd: "/w",
		startedAt: STARTED.getTime(),
	});
	writeSession(claudeDir, "self", {
		pid: process.pid,
		sessionId: "sess-self",
		cwd: "/w",
		startedAt: STARTED.getTime(),
	});
	const kills: number[] = [];
	const provider = createClaudeCodeProvider({
		claudeDir,
		isPidAlive: () => true,
		killProcessTree: async (pid) => {
			kills.push(pid);
			return { ok: true, message: "stopped" };
		},
	});
	const result = await provider.listSessions(NOW);
	expect(result.sessions).toHaveLength(2);
	for (const session of result.sessions) {
		expect(session.capabilities.canKill).toBe(false);
		expect(session.capabilities.killReason).toBeDefined();
	}
	for (const id of ["claude-code:sess-init", "claude-code:sess-self"]) {
		expect((await provider.stopSession?.(id))?.ok).toBe(false);
	}
	expect(kills).toEqual([]);
});

test("default killer refuses pid 1, the monitor, and the monitor's ancestor", async () => {
	expect((await defaultKillProcessTree(1)).ok).toBe(false);
	const self = await defaultKillProcessTree(process.pid);
	expect(self.ok).toBe(false);
	expect(self.message).toContain("monitor");
	const ancestor = await defaultKillProcessTree(process.ppid);
	expect(ancestor.ok).toBe(false);
	if (process.ppid > 1) expect(ancestor.message).toContain("monitor");
});

test("sessions carry workspacePath only for an absolute session cwd", async () => {
	const { claudeDir } = fixture();
	writeSession(claudeDir, "1", {
		pid: 1,
		sessionId: "abs",
		cwd: "/work/project-a",
	});
	writeSession(claudeDir, "2", {
		pid: 2,
		sessionId: "rel",
		cwd: "project-a",
	});
	writeSession(claudeDir, "3", { pid: 3, sessionId: "none" });

	const { sessions } = await createClaudeCodeProvider({
		claudeDir,
		isPidAlive: alive([1, 2, 3]),
	}).listSessions(NOW);

	const paths = Object.fromEntries(
		sessions.map((s) => [s.id, s.workspacePath]),
	);
	expect(paths).toEqual({
		"claude-code:abs": "/work/project-a",
		"claude-code:rel": undefined,
		"claude-code:none": undefined,
	});
});
