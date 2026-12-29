import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createCodexCliProvider,
	defaultKillProcessTree,
	isCodexCommand,
	isUtilityCodexCommand,
	parseElapsed,
} from "./codex-cli-provider";
import { aggregateSessions } from "./monitor-types";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const NOW = new Date("2026-12-16T12:00:00.000Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);
const SID_A = "019b0000-aaaa-7000-8000-000000000001";
const SID_B = "019b0000-bbbb-7000-8000-000000000002";

function tmp(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

const line = (type: string, payload: unknown, at: Date = NOW) =>
	JSON.stringify({ timestamp: at.toISOString(), type, payload });

const meta = (id: string, cwd: string, at: Date) =>
	line("session_meta", { id, cwd, timestamp: at.toISOString() }, at);
const userMsg = (text: string, at: Date = NOW) =>
	line("event_msg", { type: "user_message", message: text }, at);
const tokens = (
	total: number,
	input: number,
	output: number,
	cached: number,
	at: Date = NOW,
) =>
	line(
		"event_msg",
		{
			type: "token_count",
			info: {
				total_token_usage: {
					input_tokens: input,
					cached_input_tokens: cached,
					output_tokens: output,
					reasoning_output_tokens: 0,
					total_tokens: total,
				},
			},
		},
		at,
	);

function rollout(
	codexDir: string,
	id: string,
	lines: string[],
	mtime: Date,
	day = "2026/12/16",
): string {
	const dir = join(codexDir, "sessions", day);
	mkdirSync(dir, { recursive: true });
	const path = join(dir, `rollout-2026-12-16T10-00-00-${id}.jsonl`);
	writeFileSync(path, `${lines.join("\n")}\n`);
	utimesSync(path, mtime, mtime);
	return path;
}

function snapshotTree(root: string): string[] {
	const out: string[] = [];
	const walk = (dir: string) => {
		for (const name of readdirSync(dir).sort()) {
			const path = join(dir, name);
			const stat = statSync(path);
			if (stat.isDirectory()) walk(path);
			else out.push(`${path}:${stat.mtimeMs}:${readFileSync(path, "utf8")}`);
		}
	};
	walk(root);
	return out;
}

const WORK = "/work/app";
const codexProc = (pid: number, cwd = WORK, args = "") => ({
	pid,
	command: `codex ${args}`.trim(),
	cwd,
});

test("Live codex process shows task, activity, and monotonic tokens across compaction", async () => {
	const codexDir = tmp("codex-home-");
	rollout(
		codexDir,
		SID_A,
		[
			meta(SID_A, WORK, minutesAgo(30)),
			userMsg("Fix the flaky login test", minutesAgo(29)),
			tokens(1000, 800, 200, 100, minutesAgo(25)),
			tokens(5000, 4000, 1000, 600, minutesAgo(20)),
			tokens(9000, 7000, 2000, 1000, minutesAgo(15)),
			tokens(1200, 1000, 200, 0, minutesAgo(10)),
			tokens(2200, 1800, 400, 50, minutesAgo(5)),
			line(
				"response_item",
				{
					type: "function_call",
					name: "shell",
					arguments: JSON.stringify({ command: ["bash", "-lc", "bun test"] }),
				},
				minutesAgo(2),
			),
		],
		minutesAgo(1),
	);
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [codexProc(4242)],
	});
	const result = await provider.listSessions(NOW);
	expect(result.mode).toBe("available");
	expect(result.sessions).toHaveLength(1);
	const session = result.sessions[0];
	expect(session?.id).toBe(`codex-cli:${SID_A}`);
	expect(session?.provider).toBe("codex-cli");
	expect(session?.runtime).toBe("local");
	expect(session?.status).toBe("active");
	expect(session?.durationSeconds).toBe(30 * 60);
	expect(session?.task).toBe("Fix the flaky login test");
	expect(session?.currentActivity).toContain("shell");
	expect(session?.currentActivity).toContain("bun test");
	expect(session?.capabilities.canKill).toBe(true);
	expect(session?.capabilities.hasTokens).toBe(true);
	expect(session?.capabilities.hasLiveActivity).toBe(true);
	expect(session?.tokens).toEqual({
		available: true,
		totalTokens: 9000 + 2200,
		inputTokens: 7000 + 1800,
		outputTokens: 2000 + 400,
		cacheReadTokens: 1000 + 50,
	});
});

test("Token totals never decrease at any point across compaction resets", async () => {
	const codexDir = tmp("codex-home-");
	const series: [number, number, number, number][] = [
		[100, 80, 20, 0],
		[900, 700, 200, 10],
		[300, 250, 50, 0],
		[700, 600, 100, 20],
		[50, 40, 10, 0],
		[60, 45, 15, 0],
	];
	const seen: number[] = [];
	let lines = [meta(SID_A, WORK, minutesAgo(30)), userMsg("go")];
	const path = rollout(codexDir, SID_A, lines, minutesAgo(1));
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [codexProc(1)],
	});
	for (const [total, input, output, cached] of series) {
		lines = [...lines, tokens(total, input, output, cached)];
		writeFileSync(path, `${lines.join("\n")}\n`);
		utimesSync(path, minutesAgo(1), minutesAgo(1));
		const session = (await provider.listSessions(NOW)).sessions[0];
		if (session?.tokens.available) seen.push(session.tokens.totalTokens);
	}
	expect(seen).toHaveLength(series.length);
	for (let i = 1; i < seen.length; i++) {
		expect(seen[i] as number).toBeGreaterThanOrEqual(seen[i - 1] as number);
	}
	expect(seen.at(-1)).toBe(1660);
});

test("Process matched by session id in its arguments", async () => {
	const codexDir = tmp("codex-home-");
	rollout(
		codexDir,
		SID_A,
		[meta(SID_A, WORK, minutesAgo(60)), userMsg("older task")],
		minutesAgo(40),
		"2026/12/15",
	);
	rollout(
		codexDir,
		SID_B,
		[meta(SID_B, WORK, minutesAgo(10)), userMsg("newer task")],
		minutesAgo(1),
	);
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [
			{ pid: 7, command: `codex resume ${SID_A}`, cwd: "/elsewhere" },
		],
	});
	const result = await provider.listSessions(NOW);
	expect(result.sessions.map((s) => s.id)).toEqual([`codex-cli:${SID_A}`]);
	expect(result.sessions[0]?.task).toBe("older task");
});

test("Older rollout without a live process is excluded", async () => {
	const codexDir = tmp("codex-home-");
	rollout(
		codexDir,
		SID_A,
		[meta(SID_A, WORK, minutesAgo(600)), userMsg("old"), tokens(10, 5, 5, 0)],
		minutesAgo(500),
		"2026/12/15",
	);
	rollout(
		codexDir,
		SID_B,
		[meta(SID_B, "/other", minutesAgo(5)), userMsg("recent")],
		minutesAgo(1),
	);
	const none = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [],
	});
	expect((await none.listSessions(NOW)).sessions).toEqual([]);

	const unrelated = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [codexProc(9, "/no/match")],
	});
	const result = await unrelated.listSessions(NOW);
	expect(result.sessions).toEqual([]);

	const oneLive = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [codexProc(9, WORK)],
	});
	const matched = (await oneLive.listSessions(NOW)).sessions;
	expect(matched.map((s) => s.id)).toEqual([`codex-cli:${SID_A}`]);
	expect(matched.filter((s) => s.capabilities.canKill)).toHaveLength(1);
	const refused = await oneLive.stopSession?.(`codex-cli:${SID_B}`);
	expect(refused?.ok).toBe(false);
});

test("Two live processes in one directory claim the newest logs once each", async () => {
	const codexDir = tmp("codex-home-");
	const ids = [SID_A, SID_B, "019b0000-cccc-7000-8000-000000000003"];
	ids.forEach((id, index) => {
		rollout(
			codexDir,
			id,
			[meta(id, WORK, minutesAgo(90 - index)), userMsg(`task ${index}`)],
			minutesAgo(30 - index * 10),
		);
	});
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [codexProc(1), codexProc(2)],
	});
	const result = await provider.listSessions(NOW);
	expect(result.sessions.map((s) => s.task).sort()).toEqual([
		"task 1",
		"task 2",
	]);
});

test("Idle session when its log has not changed within the idle limit", async () => {
	const codexDir = tmp("codex-home-");
	rollout(
		codexDir,
		SID_A,
		[meta(SID_A, WORK, minutesAgo(90)), userMsg("slow")],
		minutesAgo(45),
	);
	const provider = createCodexCliProvider({
		codexDir,
		idleLimitMinutes: 20,
		listProcesses: async () => [codexProc(3)],
	});
	const session = (await provider.listSessions(NOW)).sessions[0];
	expect(session?.status).toBe("idle");
	expect(session?.capabilities.canKill).toBe(true);
});

test("Stopping a live session stops its process tree", async () => {
	const codexDir = tmp("codex-home-");
	rollout(
		codexDir,
		SID_A,
		[meta(SID_A, WORK, minutesAgo(5)), userMsg("t")],
		minutesAgo(1),
	);
	const killed: number[] = [];
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [codexProc(555)],
		killProcessTree: async (pid) => {
			killed.push(pid);
			return { ok: true, message: `stopped ${pid}` };
		},
	});
	const result = await provider.stopSession?.(`codex-cli:${SID_A}`);
	expect(killed).toEqual([555]);
	expect(result?.ok).toBe(true);
	expect(result?.message).toContain("555");

	const failing = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [codexProc(555)],
		killProcessTree: async () => ({ ok: false, message: "EPERM" }),
	});
	const failed = await failing.stopSession?.(`codex-cli:${SID_A}`);
	expect(failed?.ok).toBe(false);
	expect(failed?.message).toContain("EPERM");
});

test("Unknown or dead session is refused", async () => {
	const codexDir = tmp("codex-home-");
	rollout(
		codexDir,
		SID_A,
		[meta(SID_A, WORK, minutesAgo(5)), userMsg("t")],
		minutesAgo(1),
	);
	const killed: number[] = [];
	let alive = true;
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => (alive ? [codexProc(10)] : []),
		killProcessTree: async (pid) => {
			killed.push(pid);
			return { ok: true, message: "ok" };
		},
	});
	for (const id of [
		SID_B,
		`delivery:${SID_A}`,
		"codex-cli:",
		"codex-cli:../../etc/passwd",
		"codex-cli:a b",
		SID_A,
	]) {
		const result = await provider.stopSession?.(id);
		expect(result?.ok).toBe(false);
	}
	alive = false;
	const dead = await provider.stopSession?.(`codex-cli:${SID_A}`);
	expect(dead?.ok).toBe(false);
	expect(killed).toEqual([]);
});

test("Missing codex directory is absent", async () => {
	const base = tmp("codex-none-");
	const provider = createCodexCliProvider({
		codexDir: join(base, "missing"),
		listProcesses: async () => [codexProc(1)],
	});
	expect(await provider.listSessions(NOW)).toEqual({
		mode: "absent",
		sessions: [],
	});
	const home = createCodexCliProvider({
		env: { CODEX_HOME: join(base, "also-missing") },
		listProcesses: async () => [],
	});
	expect((await home.listSessions(NOW)).mode).toBe("absent");
});

test("CODEX_HOME selects the codex directory", async () => {
	const codexDir = tmp("codex-home-");
	rollout(
		codexDir,
		SID_A,
		[meta(SID_A, WORK, minutesAgo(5)), userMsg("from env")],
		minutesAgo(1),
	);
	const provider = createCodexCliProvider({
		env: { CODEX_HOME: ` ${codexDir} ` },
		listProcesses: async () => [codexProc(1)],
	});
	expect((await provider.listSessions(NOW)).sessions[0]?.task).toBe("from env");
});

test("Malformed log lines degrade safely", async () => {
	const codexDir = tmp("codex-home-");
	rollout(
		codexDir,
		SID_A,
		[
			meta(SID_A, WORK, minutesAgo(20)),
			"{not json",
			userMsg("survive garbage"),
			"null",
			"42",
			line("event_msg", { type: "token_count", info: null }),
			line("event_msg", {
				type: "token_count",
				info: { total_token_usage: "x" },
			}),
			tokens(300, 200, 100, 0),
			"",
			"\u0000\u0001 binary",
		],
		minutesAgo(1),
	);
	rollout(codexDir, SID_B, ["garbage only", "{"], minutesAgo(1), "2026/12/14");
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [codexProc(1)],
	});
	const result = await provider.listSessions(NOW);
	expect(result.mode).toBe("available");
	expect(result.sessions).toHaveLength(1);
	expect(result.sessions[0]?.task).toBe("survive garbage");
	expect(result.sessions[0]?.tokens).toMatchObject({
		available: true,
		totalTokens: 300,
	});
	const snapshot = await aggregateSessions([provider], NOW);
	expect(snapshot.providers[0]?.mode).toBe("available");
});

test("Rollout without token events reports tokens unavailable", async () => {
	const codexDir = tmp("codex-home-");
	rollout(
		codexDir,
		SID_A,
		[meta(SID_A, WORK, minutesAgo(5)), userMsg("no tokens yet")],
		minutesAgo(1),
	);
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [codexProc(1)],
	});
	const session = (await provider.listSessions(NOW)).sessions[0];
	expect(session?.tokens.available).toBe(false);
	expect(session?.capabilities.hasTokens).toBe(false);
});

test("Task skips injected context and activity follows the latest event", async () => {
	const codexDir = tmp("codex-home-");
	const respUser = (text: string) =>
		line("response_item", {
			type: "message",
			role: "user",
			content: [{ type: "input_text", text }],
		});
	rollout(
		codexDir,
		SID_A,
		[
			meta(SID_A, WORK, minutesAgo(5)),
			respUser(
				"<environment_context>\n<cwd>/work</cwd>\n</environment_context>",
			),
			respUser("Refactor the parser\nplease"),
			line("response_item", {
				type: "message",
				role: "assistant",
				content: [{ type: "output_text", text: "On it" }],
			}),
			line("event_msg", { type: "task_complete" }),
		],
		minutesAgo(1),
	);
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [codexProc(1)],
	});
	const session = (await provider.listSessions(NOW)).sessions[0];
	expect(session?.task).toBe("Refactor the parser please");
	expect(session?.currentActivity.toLowerCase()).toContain("complete");
});

test("Symlinked rollout files are ignored", async () => {
	const codexDir = tmp("codex-home-");
	const real = tmp("codex-real-");
	const target = join(real, "rollout-real.jsonl");
	writeFileSync(
		target,
		`${[meta(SID_A, WORK, minutesAgo(5)), userMsg("x")].join("\n")}\n`,
	);
	const dir = join(codexDir, "sessions", "2026", "12", "16");
	mkdirSync(dir, { recursive: true });
	symlinkSync(target, join(dir, `rollout-linked-${SID_A}.jsonl`));
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [codexProc(1)],
	});
	expect((await provider.listSessions(NOW)).sessions).toEqual([]);
});

test("A failing process scan reports failed instead of guessing", async () => {
	const codexDir = tmp("codex-home-");
	rollout(codexDir, SID_A, [meta(SID_A, WORK, minutesAgo(5))], minutesAgo(1));
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => {
			throw new Error("ps unavailable");
		},
	});
	const result = await provider.listSessions(NOW);
	expect(result.mode).toBe("failed");
	expect(result.sessions).toEqual([]);
});

test("Delivery linkage is read-only", async () => {
	const codexDir = tmp("codex-home-");
	const repoRoot = tmp("codex-repo-");
	const stateRoot = join(repoRoot, ".delivery");
	const runDir = join(stateRoot, "workers", "run-1");
	mkdirSync(runDir, { recursive: true });
	mkdirSync(join(stateRoot, "runs"), { recursive: true });
	writeFileSync(
		join(runDir, "dispatch.json"),
		JSON.stringify({
			workers: [{ key: "LOCAL-5", dispatchedAt: "2026-12-16T11:00:00.000Z" }],
		}),
	);
	writeFileSync(
		join(stateRoot, "runs", "run-1.md"),
		"## Keys\n\n| Key | Title | Stage | MR | Blocked by | Status |\n| --- | --- | --- | --- | --- | --- |\n| LOCAL-5 | Codex | build | !55 | - | [go !55] |\n",
	);
	const cwd = "/home/u/worktrees/local-5";
	rollout(
		codexDir,
		SID_A,
		[meta(SID_A, cwd, minutesAgo(5)), userMsg("build it")],
		minutesAgo(1),
	);
	rollout(
		codexDir,
		SID_B,
		[meta(SID_B, "/home/u/worktrees/other", minutesAgo(5)), userMsg("x")],
		minutesAgo(1),
	);
	const before = snapshotTree(repoRoot);
	const provider = createCodexCliProvider({
		codexDir,
		repoRoot,
		listProcesses: async () => [
			codexProc(1, cwd),
			codexProc(2, "/home/u/worktrees/other"),
		],
	});
	const sessions = (await provider.listSessions(NOW)).sessions;
	const linked = sessions.find((s) => s.id === `codex-cli:${SID_A}`);
	const other = sessions.find((s) => s.id === `codex-cli:${SID_B}`);
	expect(linked?.delivery).toMatchObject({
		runId: "run-1",
		key: "LOCAL-5",
		mr: "!55",
		sandboxed: false,
	});
	expect(other?.delivery).toBeUndefined();
	expect(snapshotTree(repoRoot)).toEqual(before);
});

test("Codex CLI processes are recognised and other commands are not", () => {
	expect(isCodexCommand("codex")).toBe(true);
	expect(isCodexCommand("/usr/bin/codex resume abc")).toBe(true);
	expect(
		isCodexCommand("node /usr/lib/node_modules/@openai/codex/bin/codex.js"),
	).toBe(true);
	expect(isCodexCommand("/x/vendor/codex-x86_64-unknown-linux-musl exec")).toBe(
		true,
	);
	expect(isCodexCommand("vim codex.md")).toBe(false);
	expect(isCodexCommand("grep codex")).toBe(false);
	expect(isCodexCommand("")).toBe(false);
});

test("Default process-tree stop ends a real parent and its grandchild", async () => {
	const child = Bun.spawn(["bash", "-c", "sleep 60 & echo $!; wait"], {
		stdout: "pipe",
		stderr: "ignore",
	});
	let grandchild = 0;
	try {
		const reader = child.stdout.getReader();
		const first = await reader.read();
		grandchild = Number(new TextDecoder().decode(first.value).trim());
		expect(Number.isInteger(grandchild) && grandchild > 1).toBe(true);
		const isAlive = (pid: number) => {
			try {
				process.kill(pid, 0);
				return true;
			} catch {
				return false;
			}
		};
		expect(isAlive(child.pid)).toBe(true);
		expect(isAlive(grandchild)).toBe(true);
		const result = await defaultKillProcessTree(child.pid);
		expect(result.ok).toBe(true);
		await child.exited;
		for (let i = 0; i < 20 && isAlive(grandchild); i++) await Bun.sleep(50);
		expect(isAlive(child.pid)).toBe(false);
		expect(isAlive(grandchild)).toBe(false);
		expect((await defaultKillProcessTree(1)).ok).toBe(false);
	} finally {
		for (const pid of [grandchild, child.pid]) {
			if (pid > 1) {
				try {
					process.kill(pid, "SIGKILL");
				} catch {
					// already gone
				}
			}
		}
	}
});

test("A process started after an old rollout does not claim it by cwd", async () => {
	const codexDir = tmp("codex-home-");
	rollout(
		codexDir,
		SID_A,
		[meta(SID_A, WORK, minutesAgo(600)), userMsg("old finished")],
		minutesAgo(500),
		"2026/12/15",
	);
	const fresh = {
		...codexProc(5),
		startedAtMs: minutesAgo(1).getTime(),
	};
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [fresh],
	});
	expect((await provider.listSessions(NOW)).sessions).toEqual([]);
	expect((await provider.stopSession?.(`codex-cli:${SID_A}`))?.ok).toBe(false);

	const owner = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [
			{ ...codexProc(5), startedAtMs: minutesAgo(501).getTime() },
		],
	});
	expect((await owner.listSessions(NOW)).sessions).toHaveLength(1);

	const byId = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [
			{
				...codexProc(5, "/x", `resume ${SID_A}`),
				startedAtMs: minutesAgo(1).getTime(),
			},
		],
	});
	expect((await byId.listSessions(NOW)).sessions).toHaveLength(1);
});

test("Utility codex subcommands are not sessions and elapsed time parses", () => {
	for (const cmd of [
		"codex login",
		"codex mcp-server",
		"/usr/bin/codex app-server",
		"codex --version",
		"node /x/@openai/codex/bin/codex.js login",
	]) {
		expect(isUtilityCodexCommand(cmd)).toBe(true);
	}
	for (const cmd of [
		"codex",
		"codex exec fix it",
		"codex resume abc",
		"codex -m o3 hello",
	]) {
		expect(isUtilityCodexCommand(cmd)).toBe(false);
	}
	expect(parseElapsed("00:05")).toBe(5);
	expect(parseElapsed("01:02:03")).toBe(3723);
	expect(parseElapsed("2-01:00:00")).toBe(2 * 86400 + 3600);
	expect(parseElapsed("junk")).toBeUndefined();
});

test("Unchanged rollouts are not re-read and appended bytes are parsed incrementally", async () => {
	const codexDir = tmp("codex-home-");
	const path = rollout(
		codexDir,
		SID_A,
		[
			meta(SID_A, WORK, minutesAgo(30)),
			userMsg("first task"),
			tokens(1000, 800, 200, 0),
		],
		minutesAgo(1),
	);
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [codexProc(1)],
	});
	const first = (await provider.listSessions(NOW)).sessions[0];
	expect(first?.task).toBe("first task");

	// Same size and mtime with different bytes: a cache hit must not re-read.
	const original = readFileSync(path, "utf8");
	writeFileSync(path, original.replace("first task", "FIRST TASK"));
	utimesSync(path, minutesAgo(1), minutesAgo(1));
	expect(statSync(path).size).toBe(Buffer.byteLength(original));
	const cached = (await provider.listSessions(NOW)).sessions[0];
	expect(cached?.task).toBe("first task");

	// Appending (including a split final line) only adds the new events.
	const appended = `${tokens(300, 250, 50, 0)}\n${line("event_msg", { type: "task_complete" })}`;
	writeFileSync(
		path,
		original.replace("first task", "first task") + appended.slice(0, 40),
	);
	utimesSync(path, minutesAgo(1), minutesAgo(1));
	const partial = (await provider.listSessions(NOW)).sessions[0];
	expect(partial?.tokens).toMatchObject({ totalTokens: 1000 });

	writeFileSync(path, `${original}${appended}\n`);
	utimesSync(path, minutesAgo(1), minutesAgo(1));
	const grown = (await provider.listSessions(NOW)).sessions[0];
	expect(grown?.task).toBe("first task");
	expect(grown?.tokens).toMatchObject({ available: true, totalTokens: 1300 });
	expect(grown?.currentActivity.toLowerCase()).toContain("complete");
});

test("Rollout heads are cached by path, mtime and size", async () => {
	const codexDir = tmp("codex-home-");
	const path = rollout(
		codexDir,
		SID_A,
		[meta(SID_A, "/work/app", minutesAgo(5)), userMsg("t")],
		minutesAgo(1),
	);
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [codexProc(1, "/work/app")],
	});
	expect((await provider.listSessions(NOW)).sessions).toHaveLength(1);
	writeFileSync(
		path,
		readFileSync(path, "utf8").replace("/work/app", "/work/xyz"),
	);
	utimesSync(path, minutesAgo(1), minutesAgo(1));
	expect((await provider.listSessions(NOW)).sessions).toHaveLength(1);
	utimesSync(path, minutesAgo(0.5), minutesAgo(0.5));
	expect((await provider.listSessions(NOW)).sessions).toEqual([]);
});

test("Concurrent same-cwd processes bind to their own rollout logs", async () => {
	const codexDir = tmp("codex-home-");
	rollout(
		codexDir,
		SID_A,
		[meta(SID_A, WORK, minutesAgo(40)), userMsg("older task")],
		minutesAgo(10),
	);
	rollout(
		codexDir,
		SID_B,
		[meta(SID_B, WORK, minutesAgo(3)), userMsg("newer task")],
		minutesAgo(1),
	);
	const killed: number[] = [];
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [
			{ ...codexProc(100), startedAtMs: minutesAgo(30).getTime() },
			{ ...codexProc(200), startedAtMs: minutesAgo(2).getTime() },
		],
		killProcessTree: async (pid) => {
			killed.push(pid);
			return { ok: true, message: "ok" };
		},
	});
	const sessions = (await provider.listSessions(NOW)).sessions;
	expect(sessions.map((s) => `${s.id}:${s.task}`).sort()).toEqual([
		`codex-cli:${SID_A}:older task`,
		`codex-cli:${SID_B}:newer task`,
	]);
	await provider.stopSession?.(`codex-cli:${SID_A}`);
	await provider.stopSession?.(`codex-cli:${SID_B}`);
	expect(killed).toEqual([100, 200]);
});

test("Session ids match whole command-line tokens only", async () => {
	const codexDir = tmp("codex-home-");
	rollout(
		codexDir,
		"xec",
		[meta("xec", "/elsewhere", minutesAgo(5)), userMsg("hijack bait")],
		minutesAgo(1),
	);
	rollout(
		codexDir,
		SID_A,
		[meta(SID_A, WORK, minutesAgo(5)), userMsg("real")],
		minutesAgo(1),
	);
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [
			{ pid: 8, command: "codex exec fix the tests", cwd: WORK },
		],
	});
	const ids = (await provider.listSessions(NOW)).sessions.map((s) => s.id);
	expect(ids).toEqual([`codex-cli:${SID_A}`]);

	const flag = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [
			{ pid: 8, command: `codex --resume=${SID_A}`, cwd: "/nowhere" },
		],
	});
	expect((await flag.listSessions(NOW)).sessions).toHaveLength(1);
});

test("Unsafe pids and the monitor itself can never be stopped", async () => {
	const codexDir = tmp("codex-home-");
	rollout(
		codexDir,
		SID_A,
		[meta(SID_A, WORK, minutesAgo(5)), userMsg("a")],
		minutesAgo(1),
	);
	rollout(
		codexDir,
		SID_B,
		[meta(SID_B, "/other", minutesAgo(5)), userMsg("b")],
		minutesAgo(1),
	);
	const killed: number[] = [];
	const provider = createCodexCliProvider({
		codexDir,
		listProcesses: async () => [
			codexProc(1, WORK),
			codexProc(process.pid, "/other"),
		],
		killProcessTree: async (pid) => {
			killed.push(pid);
			return { ok: true, message: "ok" };
		},
	});
	const sessions = (await provider.listSessions(NOW)).sessions;
	expect(sessions).toHaveLength(2);
	for (const session of sessions) {
		expect(session.capabilities.canKill).toBe(false);
		expect(session.capabilities.killReason).toBeDefined();
		expect((await provider.stopSession?.(session.id))?.ok).toBe(false);
	}
	expect(killed).toEqual([]);
	for (const pid of [0, 1, -5, process.pid, 1.5]) {
		expect((await defaultKillProcessTree(pid)).ok).toBe(false);
	}
});

test("Default stop refuses an ancestor of the monitor", async () => {
	const result = await defaultKillProcessTree(process.ppid);
	expect(result.ok).toBe(false);
	expect(result.message).toContain("monitor");
});

test("Sessions carry an absolute workspacePath from the process cwd, else the rollout cwd", async () => {
	const codexDir = tmp("codex-home-");
	const sidC = "019b0000-cccc-7000-8000-000000000003";
	for (const [id, cwd] of [
		[SID_A, "/logged/a"],
		[SID_B, "/logged/b"],
		[sidC, "relative/c"],
	] as const) {
		rollout(codexDir, id, [meta(id, cwd, minutesAgo(5))], minutesAgo(1));
	}

	const { sessions } = await createCodexCliProvider({
		codexDir,
		listProcesses: async () => [
			{ pid: 11, command: `codex resume ${SID_A}`, cwd: "/live/a" },
			{ pid: 12, command: `codex resume ${SID_B}` },
			{ pid: 13, command: `codex resume ${sidC}` },
		],
	}).listSessions(NOW);

	const paths = Object.fromEntries(
		sessions.map((s) => [s.id, s.workspacePath]),
	);
	expect(paths).toEqual({
		[`codex-cli:${SID_A}`]: "/live/a",
		[`codex-cli:${SID_B}`]: "/logged/b",
		[`codex-cli:${sidC}`]: undefined,
	});
});
