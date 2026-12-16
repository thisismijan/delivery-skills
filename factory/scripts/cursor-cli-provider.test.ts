import { Database } from "bun:sqlite";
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
	type ChatStoreRecord,
	type LocalProcessInfo,
	type ProcessTableEntry,
	createCursorCliProvider,
	defaultKillProcessTree,
	isCursorCliCommand,
	matchProcessesToStores,
	parseStoreDbReadOnly,
	parseTranscriptContent,
	slugifyProjectPath,
	workspaceHashForPath,
} from "./cursor-cli-provider";
import type { AgentSession } from "./monitor-types";

const dirs: string[] = [];
const spawnedPids: number[] = [];

afterEach(() => {
	for (const pid of spawnedPids.splice(0)) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// already dead
		}
	}
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

const NOW = new Date("2026-12-16T12:00:00.000Z");

const hasControlChar = (text: string | undefined): boolean =>
	[...(text ?? "")].some((c) => {
		const code = c.charCodeAt(0);
		return code < 32 || code === 127;
	});

function tempDir(prefix = "cursor-cli-provider-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

function snapshotTree(root: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (dir: string) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) {
				out[`${path}/`] = "dir";
				walk(path);
			} else {
				const st = statSync(path);
				out[path] =
					`${st.mtimeMs}:${st.size}:${readFileSync(path).toString("base64")}`;
			}
		}
	};
	walk(root);
	return out;
}

function createStoreDb(
	dbPath: string,
	options: {
		meta?: Record<string, unknown>;
		blobs?: Array<{ id: string; data: unknown }>;
		mtime?: Date;
	},
): void {
	rmSync(dbPath, { force: true });
	const db = new Database(dbPath);
	try {
		db.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)");
		db.run("CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB)");
		if (options.meta) {
			const hex = Buffer.from(JSON.stringify(options.meta), "utf8").toString(
				"hex",
			);
			db.run("INSERT INTO meta (key, value) VALUES (?, ?)", ["0", hex]);
		}
		for (const blob of options.blobs ?? []) {
			const raw =
				typeof blob.data === "string" ? blob.data : JSON.stringify(blob.data);
			db.run("INSERT INTO blobs (id, data) VALUES (?, ?)", [
				blob.id,
				Buffer.from(raw, "utf8"),
			]);
		}
	} finally {
		db.close();
	}
	if (options.mtime) {
		utimesSync(dbPath, options.mtime, options.mtime);
	}
}

function byId(sessions: AgentSession[], id: string): AgentSession {
	const found = sessions.find((s) => s.id === id);
	if (!found) {
		throw new Error(
			`missing session ${id}; got [${sessions.map((s) => s.id).join(", ")}]`,
		);
	}
	return found;
}

function isPidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code !== "ESRCH";
	}
	const ps = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const stat = ps.stdout.toString().trim();
	return stat !== "" && !stat.startsWith("Z");
}

test("isCursorCliCommand recognises live agent and cursor-agent sessions and excludes utility commands", () => {
	expect(isCursorCliCommand("agent")).toMatchObject({ binary: "agent" });
	expect(
		isCursorCliCommand('/usr/local/bin/cursor-agent -p "Fix parser bug"'),
	).toMatchObject({
		binary: "cursor-agent",
		inlinePrompt: "Fix parser bug",
	});
	expect(
		isCursorCliCommand("env FOO=bar /home/u/.local/bin/agent --resume chat-42"),
	).toMatchObject({
		binary: "agent",
		explicitChatId: "chat-42",
	});
	expect(
		isCursorCliCommand(
			"node /home/u/.cursor/bin/cursor-agent.js --session=sess-99",
		),
	).toMatchObject({
		binary: "cursor-agent",
		explicitChatId: "sess-99",
	});

	for (const ignored of [
		"agent login",
		"agent logout",
		"cursor-agent status",
		"agent mcp list",
		"cursor-agent about",
		"agent --version",
		"cursor-agent -v",
		"agent --help",
		"cursor-agent -h",
		"/usr/bin/ssh-agent -s",
		"gpg-agent --daemon",
		"/opt/datadog-agent/bin/agent-helper",
		"bun test",
	]) {
		expect(isCursorCliCommand(ignored)).toBeNull();
	}
});

test("matchProcessesToStores matches whole-token IDs first, then newest-first cwd with start-time skew guard", () => {
	const cwd = "/work/repo";
	const hash = workspaceHashForPath(cwd);
	const t0 = NOW.getTime() - 600_000;

	const stores: ChatStoreRecord[] = [
		{
			chatId: "chat-1",
			workspaceHash: hash,
			mtimeMs: t0 - 60_000,
			task: "Resumed explicit chat",
			hasLiveActivity: true,
		},
		{
			chatId: "chat-10",
			workspaceHash: hash,
			mtimeMs: t0 + 10_000,
			task: "Newer chat ten",
			hasLiveActivity: true,
		},
		{
			chatId: "chat-stale",
			workspaceHash: hash,
			mtimeMs: NOW.getTime() - 30_000,
			task: "Stale session",
			hasLiveActivity: true,
		},
		{
			chatId: "chat-newer",
			workspaceHash: hash,
			mtimeMs: NOW.getTime() - 5_000,
			task: "Concurrent newer",
			hasLiveActivity: true,
		},
		{
			chatId: "chat-older",
			workspaceHash: hash,
			mtimeMs: NOW.getTime() - 12_000,
			task: "Concurrent older",
			hasLiveActivity: true,
		},
	];

	const processes: LocalProcessInfo[] = [
		{
			pid: 2001,
			command: "agent --resume chat-1",
			cwd,
			startedAtMs: NOW.getTime() - 2_000,
		},
		{
			pid: 2002,
			command: "agent",
			cwd,
			startedAtMs: NOW.getTime() - 15_000,
		},
		{
			pid: 2003,
			command: "cursor-agent",
			cwd,
			startedAtMs: NOW.getTime() - 8_000,
		},
		{
			pid: 2004,
			command: "agent",
			cwd: "/work/other-repo",
			startedAtMs: NOW.getTime() - 1_000,
		},
	];

	const matched = matchProcessesToStores(processes, stores);
	// Whole-token match gets chat-1 (not chat-10)
	expect(matched.get(2001)?.chatId).toBe("chat-1");
	// Newest process in same cwd (2003, started -8s) gets newest eligible store (-5s >= -10s)
	expect(matched.get(2003)?.chatId).toBe("chat-newer");
	// Older concurrent process (2002, started -15s) gets chat-older (-12s >= -17s), never swapping with 2003
	expect(matched.get(2002)?.chatId).toBe("chat-older");
	// Different cwd does not claim anything
	expect(matched.get(2004)).toBeUndefined();

	// Reversed input order produces identical assignment (no PID swapping)
	const matchedReversed = matchProcessesToStores(
		[...processes].reverse(),
		[...stores].reverse(),
	);
	expect(matchedReversed.get(2001)?.chatId).toBe("chat-1");
	expect(matchedReversed.get(2003)?.chatId).toBe("chat-newer");
	expect(matchedReversed.get(2002)?.chatId).toBe("chat-older");

	// Stale store older than startedAtMs - 2000 must not be claimed by a brand-new process
	const skewMatched = matchProcessesToStores(
		[
			{
				pid: 3001,
				command: "agent",
				cwd,
				startedAtMs: NOW.getTime(),
			},
		],
		[
			{
				chatId: "too-old",
				workspaceHash: hash,
				mtimeMs: NOW.getTime() - 2_001,
				task: "Old",
				hasLiveActivity: true,
			},
		],
	);
	expect(skewMatched.get(3001)).toBeUndefined();

	// Within the 2000ms skew window IS eligible
	const withinSkew = matchProcessesToStores(
		[
			{
				pid: 3002,
				command: "agent",
				cwd,
				startedAtMs: NOW.getTime(),
			},
		],
		[
			{
				chatId: "just-in-time",
				workspaceHash: hash,
				mtimeMs: NOW.getTime() - 1_500,
				task: "Fresh",
				hasLiveActivity: true,
			},
		],
	);
	expect(withinSkew.get(3002)?.chatId).toBe("just-in-time");
});

test("live Cursor CLI session with read-only store.db renders normalized metrics without mutating ~/.cursor/", async () => {
	const root = tempDir();
	const cursorHome = join(root, ".cursor");
	const cwd = join(root, "workspace");
	mkdirSync(cwd, { recursive: true });
	const hash = workspaceHashForPath(cwd);
	const chatDir = join(cursorHome, "chats", hash, "chat-abc123");
	mkdirSync(chatDir, { recursive: true });
	const dbPath = join(chatDir, "store.db");

	const dbMtime = new Date(NOW.getTime() - 30_000);
	createStoreDb(dbPath, {
		meta: {
			agentId: "chat-abc123",
			name: "Implement Cursor CLI provider",
			createdAt: NOW.getTime() - 300_000,
			workspacePath: cwd,
		},
		blobs: [
			{
				id: "b1",
				data: {
					role: "user",
					content: "Implement the local Cursor CLI provider",
				},
			},
			{
				id: "b2",
				data: {
					role: "assistant",
					tool_calls: [{ function: { name: "Shell" } }],
					usage: {
						input_tokens: 1200,
						output_tokens: 350,
						cache_read_input_tokens: 400,
					},
				},
			},
		],
		mtime: dbMtime,
	});

	const before = snapshotTree(cursorHome);
	const provider = createCursorCliProvider({
		cursorHome,
		hasBinary: () => true,
		listProcesses: async () => [
			{
				pid: 4100,
				command: "cursor-agent --resume chat-abc123",
				cwd,
				startedAtMs: NOW.getTime() - 180_000,
			},
		],
	});

	const result = await provider.listSessions(NOW);
	expect(result.mode).toBe("available");
	expect(result.message).toBeUndefined();
	expect(result.sessions).toHaveLength(1);

	const session = byId(result.sessions, "cursor-cli:4100:chat-abc123");
	expect(session.provider).toBe("cursor-cli");
	expect(session.runtime).toBe("local");
	expect(session.status).toBe("active");
	expect(session.startedAt).toBe(
		new Date(NOW.getTime() - 180_000).toISOString(),
	);
	expect(session.durationSeconds).toBe(180);
	expect(session.task).toBe("Implement Cursor CLI provider");
	expect(session.currentActivity).toContain("Shell");
	expect(session.tokens).toEqual({
		available: true,
		totalTokens: 1950,
		inputTokens: 1200,
		outputTokens: 350,
		cacheReadTokens: 400,
	});
	expect(session.capabilities).toEqual({
		canKill: true,
		hasTokens: true,
		hasLiveActivity: true,
	});

	// Strict read-only verification on ~/.cursor/
	expect(snapshotTree(cursorHome)).toEqual(before);
});

test("project JSONL transcript renders task, activity, idle state, and honest Unavailable tokens when absent", async () => {
	const root = tempDir();
	const cursorHome = join(root, ".cursor");
	const cwd = join(root, "my-project");
	mkdirSync(cwd, { recursive: true });
	const slug = slugifyProjectPath(cwd);
	const transcriptDir = join(cursorHome, "projects", slug, "agent-transcripts");
	mkdirSync(transcriptDir, { recursive: true });
	const transcriptPath = join(transcriptDir, "sess-77.jsonl");
	writeFileSync(
		transcriptPath,
		[
			JSON.stringify({
				role: "user",
				content: "<user_query>Audit authentication middleware</user_query>",
			}),
			JSON.stringify({
				role: "assistant",
				content: "Checking session verification in auth.ts",
			}),
		].join("\n"),
	);
	const idleMtime = new Date(NOW.getTime() - 25 * 60_000);
	utimesSync(transcriptPath, idleMtime, idleMtime);

	const provider = createCursorCliProvider({
		cursorHome,
		idleLimitMinutes: 20,
		hasBinary: () => true,
		listProcesses: async () => [
			{
				pid: 4200,
				command: "agent --session sess-77",
				cwd,
				startedAtMs: NOW.getTime() - 30 * 60_000,
			},
			{
				pid: 4201,
				command: 'agent -p "Quick inline task"',
				cwd: join(root, "untracked"),
				startedAtMs: NOW.getTime() - 60_000,
			},
		],
	});

	const result = await provider.listSessions(NOW);
	expect(result.mode).toBe("available");
	expect(result.sessions).toHaveLength(2);

	const idleSession = byId(result.sessions, "cursor-cli:4200:sess-77");
	expect(idleSession.status).toBe("idle");
	expect(idleSession.task).toBe("Audit authentication middleware");
	expect(idleSession.currentActivity).toContain(
		"Checking session verification",
	);
	expect(idleSession.tokens.available).toBe(false);
	if (!idleSession.tokens.available) {
		expect(idleSession.tokens.reason.length).toBeGreaterThan(0);
	}
	expect(idleSession.capabilities.hasTokens).toBe(false);
	expect(idleSession.capabilities.hasLiveActivity).toBe(true);

	const unmatched = byId(result.sessions, "cursor-cli:4201");
	expect(unmatched.status).toBe("active");
	expect(unmatched.task).toBe("Quick inline task");
	expect(unmatched.capabilities.hasLiveActivity).toBe(false);
	expect(unmatched.tokens.available).toBe(false);
});

test("read-only .delivery/ linkage enriches matching Cursor CLI sessions without mutating .delivery/", async () => {
	const root = tempDir();
	const repoRoot = join(root, "repo");
	const stateRoot = join(repoRoot, ".delivery");
	const cursorHome = join(root, ".cursor");
	const worktreeCwd = join(root, "worktrees", "work-42");
	mkdirSync(join(stateRoot, "workers", "run-alpha"), { recursive: true });
	mkdirSync(join(stateRoot, "runs"), { recursive: true });
	mkdirSync(join(cursorHome, "chats"), { recursive: true });
	mkdirSync(worktreeCwd, { recursive: true });

	writeFileSync(
		join(stateRoot, "workers", "run-alpha", "dispatch.json"),
		JSON.stringify({
			workers: [
				{
					key: "WORK-42",
					dispatchedAt: new Date(NOW.getTime() - 120_000).toISOString(),
				},
			],
		}),
	);
	writeFileSync(
		join(stateRoot, "runs", "run-alpha.md"),
		[
			"# Run",
			"",
			"## Keys",
			"| Key | Title | Stage | MR | Blocked by | Status |",
			"|---|---|---|---|---|---|",
			"| WORK-42 | Build Cursor CLI provider | execute | !99 | - | [implementing] |",
			"",
		].join("\n"),
	);
	writeFileSync(
		join(stateRoot, "runs", "run-alpha.spend.json"),
		JSON.stringify({
			version: 1,
			runId: "run-alpha",
			generation: 0,
			limit: 100000,
			unit: "tokens",
			softFraction: 0.5,
			spent: 8400,
			source: "host-tokens",
			dispatchesByTier: { standard: 1, frontier: 0, lens: 0 },
			checkpoints: [],
			approvedCeiling: 100000,
			softArmed: true,
			entries: [],
		}),
	);

	const beforeDelivery = snapshotTree(stateRoot);
	const provider = createCursorCliProvider({
		repoRoot,
		stateRoot,
		cursorHome,
		hasBinary: () => true,
		listProcesses: async () => [
			{
				pid: 5100,
				command: "agent",
				cwd: worktreeCwd,
				startedAtMs: NOW.getTime() - 90_000,
			},
		],
	});

	const result = await provider.listSessions(NOW);
	const session = byId(result.sessions, "cursor-cli:5100");
	expect(session.delivery).toEqual({
		runId: "run-alpha",
		key: "WORK-42",
		mr: "!99",
		sandboxed: false,
		runTokens: 8400,
	});
	expect(session.task).toBe("Build Cursor CLI provider");
	expect(snapshotTree(stateRoot)).toEqual(beforeDelivery);
});

test("corrupt store.db and malformed JSONL degrade safely with sanitized single-line warnings", async () => {
	const root = tempDir();
	const cursorHome = join(root, ".cursor");
	const cwd = join(root, "ws");
	mkdirSync(cwd, { recursive: true });
	const hash = workspaceHashForPath(cwd);
	const badDbDir = join(cursorHome, "chats", hash, "corrupt-chat");
	mkdirSync(badDbDir, { recursive: true });
	writeFileSync(
		join(badDbDir, "store.db"),
		"not a valid sqlite database\n\x07",
	);

	const slug = slugifyProjectPath(cwd);
	const txDir = join(cursorHome, "projects", slug, "agent-transcripts");
	mkdirSync(txDir, { recursive: true });
	writeFileSync(
		join(txDir, "partial-chat.jsonl"),
		[
			"{bad json line",
			JSON.stringify({
				role: "user",
				content: "Recovered valid prompt",
			}),
			JSON.stringify({
				role: "assistant",
				content: "Still running",
				usage: { total_tokens: 42 },
			}),
		].join("\n"),
	);
	const freshMtime = new Date(NOW.getTime() - 5_000);
	utimesSync(join(txDir, "partial-chat.jsonl"), freshMtime, freshMtime);

	const directDb = parseStoreDbReadOnly(join(badDbDir, "store.db"));
	expect(directDb.warnings.length).toBeGreaterThan(0);

	const directTx = parseTranscriptContent(
		readFileSync(join(txDir, "partial-chat.jsonl"), "utf8"),
		"jsonl",
	);
	expect(directTx.warnings.length).toBeGreaterThan(0);
	expect(directTx.task).toBe("Recovered valid prompt");
	expect(directTx.tokens).toEqual({ available: true, totalTokens: 42 });

	const provider = createCursorCliProvider({
		cursorHome,
		hasBinary: () => true,
		listProcesses: async () => [
			{
				pid: 6100,
				command: "agent --resume partial-chat",
				cwd,
				startedAtMs: NOW.getTime() - 10_000,
			},
		],
	});

	const result = await provider.listSessions(NOW);
	expect(result.mode).toBe("available");
	expect(result.sessions).toHaveLength(1);
	expect(byId(result.sessions, "cursor-cli:6100:partial-chat").tokens).toEqual({
		available: true,
		totalTokens: 42,
	});
	expect(result.message).toBeTruthy();
	expect(hasControlChar(result.message)).toBe(false);
});

test("bounded (path, mtimeMs, size) cache reuses unchanged files and invalidates on update", async () => {
	const root = tempDir();
	const cursorHome = join(root, ".cursor");
	const cwd = join(root, "ws");
	mkdirSync(cwd, { recursive: true });
	const hash = workspaceHashForPath(cwd);
	const chatDir = join(cursorHome, "chats", hash, "cached-chat");
	mkdirSync(chatDir, { recursive: true });
	const dbPath = join(chatDir, "store.db");

	createStoreDb(dbPath, {
		meta: { name: "Initial task" },
		blobs: [
			{
				id: "b1",
				data: {
					role: "assistant",
					content: "Step 1",
					usage: { totalTokens: 10 },
				},
			},
		],
		mtime: new Date(NOW.getTime() - 10_000),
	});

	const parsedPaths: string[] = [];
	const provider = createCursorCliProvider({
		cursorHome,
		maxCacheEntries: 2,
		hasBinary: () => true,
		onFileParse: (path) => parsedPaths.push(path),
		listProcesses: async () => [
			{
				pid: 7100,
				command: "agent --resume cached-chat",
				cwd,
				startedAtMs: NOW.getTime() - 60_000,
			},
		],
	});

	const first = await provider.listSessions(NOW);
	expect(first.sessions[0]?.task).toBe("Initial task");
	expect(parsedPaths).toEqual([dbPath]);

	// Second poll without file changes hits the cache
	const second = await provider.listSessions(new Date(NOW.getTime() + 3_000));
	expect(second.sessions[0]?.task).toBe("Initial task");
	expect(parsedPaths).toEqual([dbPath]);

	// Update store.db with new size and mtime -> cache invalidates and re-parses
	createStoreDb(dbPath, {
		meta: { name: "Updated task name" },
		blobs: [
			{
				id: "b2",
				data: {
					role: "assistant",
					content: "Step 2",
					usage: { totalTokens: 25 },
				},
			},
		],
		mtime: new Date(NOW.getTime() + 5_000),
	});

	const third = await provider.listSessions(new Date(NOW.getTime() + 6_000));
	expect(third.sessions[0]?.task).toBe("Updated task name");
	expect(third.sessions[0]?.tokens).toEqual({
		available: true,
		totalTokens: 25,
	});
	expect(parsedPaths).toEqual([dbPath, dbPath]);
});

test("missing Cursor CLI installation reports absent cleanly and installed with no live processes reports available empty", async () => {
	const root = tempDir();
	const missingHome = join(root, "does-not-exist", ".cursor");

	const absentProvider = createCursorCliProvider({
		cursorHome: missingHome,
		hasBinary: () => false,
		listProcesses: async () => [],
	});
	const absent = await absentProvider.listSessions(NOW);
	expect(absent.mode).toBe("absent");
	expect(absent.sessions).toEqual([]);
	// Must not create missing Cursor directory
	expect(() => statSync(missingHome)).toThrow();

	const emptyProvider = createCursorCliProvider({
		cursorHome: missingHome,
		hasBinary: () => true,
		listProcesses: async () => [],
	});
	const empty = await emptyProvider.listSessions(NOW);
	expect(empty.mode).toBe("available");
	expect(empty.sessions).toEqual([]);

	const failingProvider = createCursorCliProvider({
		cursorHome: missingHome,
		hasBinary: () => true,
		listProcesses: async () => {
			throw new Error("ps failed\nwith control\tchars");
		},
	});
	const failed = await failingProvider.listSessions(NOW);
	expect(failed.mode).toBe("failed");
	expect(failed.sessions).toEqual([]);
	expect(failed.message).toContain("ps failed");
	expect(hasControlChar(failed.message)).toBe(false);
});

test("stopSession rejects unsafe IDs, invalid PIDs, self-PID, and inactive PIDs without calling killProcessTree", async () => {
	const root = tempDir();
	const killed: number[] = [];
	const selfPid = 8888;
	const provider = createCursorCliProvider({
		cursorHome: join(root, ".cursor"),
		selfPid,
		hasBinary: () => true,
		listProcesses: async () => [
			{
				pid: selfPid,
				command: "agent",
				cwd: root,
				startedAtMs: NOW.getTime() - 10_000,
			},
			{
				pid: 9001,
				command: "cursor-agent",
				cwd: root,
				startedAtMs: NOW.getTime() - 10_000,
			},
		],
		killProcessTree: async (pid) => {
			killed.push(pid);
			return { ok: true, message: `Stopped ${pid}` };
		},
	});

	const listed = await provider.listSessions(NOW);
	const selfRow = byId(listed.sessions, `cursor-cli:${selfPid}`);
	expect(selfRow.capabilities.canKill).toBe(false);
	expect(selfRow.capabilities.killReason).toBeTruthy();

	const otherRow = byId(listed.sessions, "cursor-cli:9001");
	expect(otherRow.capabilities.canKill).toBe(true);

	for (const badId of [
		"delivery:run1:WORK-1",
		"cursor-cli:../etc/passwd",
		"cursor-cli:9001:../evil",
		"cursor-cli:0",
		"cursor-cli:1",
		"cursor-cli:-5",
		"cursor-cli:abc",
		"cursor-cli:12.5",
		`cursor-cli:${selfPid}`,
		"cursor-cli:99999",
	]) {
		const res = await provider.stopSession?.(badId);
		expect(res?.ok).toBe(false);
	}
	expect(killed).toEqual([]);

	const okRes = await provider.stopSession?.("cursor-cli:9001");
	expect(okRes?.ok).toBe(true);
	expect(killed).toEqual([9001]);
});

test("defaultKillProcessTree refuses self-PID, monitor ancestors, and shared pgid === pid without signalling", async () => {
	const signals: Array<{ pid: number; sig: NodeJS.Signals | 0 }> = [];
	const recordSignal = (pid: number, sig: NodeJS.Signals | 0) => {
		signals.push({ pid, sig });
	};

	const table: ProcessTableEntry[] = [
		{ pid: 100, ppid: 1, pgid: 100, stat: "Ss" },
		{ pid: 200, ppid: 100, pgid: 100, stat: "S" },
		{ pid: 300, ppid: 200, pgid: 300, stat: "S" },
		{ pid: 400, ppid: 1, pgid: 400, stat: "S" },
		{ pid: 401, ppid: 400, pgid: 400, stat: "S" },
	];

	// Invalid PIDs
	for (const badPid of [0, 1, -10, 1.5, Number.NaN]) {
		const res = await defaultKillProcessTree(badPid, {
			selfPid: 300,
			readProcessTable: () => table,
			signal: recordSignal,
		});
		expect(res.ok).toBe(false);
	}

	// Self PID
	const selfRes = await defaultKillProcessTree(300, {
		selfPid: 300,
		readProcessTable: () => table,
		signal: recordSignal,
	});
	expect(selfRes.ok).toBe(false);

	// Ancestor PID (100 -> 200 -> 300)
	const ancestorRes = await defaultKillProcessTree(100, {
		selfPid: 300,
		readProcessTable: () => table,
		signal: recordSignal,
	});
	expect(ancestorRes.ok).toBe(false);

	// Shared process group where self.pgid === target pid (target 400 has pgid 400, self 401 has pgid 400)
	const sharedPgidRes = await defaultKillProcessTree(400, {
		selfPid: 401,
		readProcessTable: () => table,
		signal: recordSignal,
	});
	expect(sharedPgidRes.ok).toBe(false);

	expect(signals).toEqual([]);
});

test("defaultKillProcessTree terminates a real parent shell and its backgrounded grandchild sleep process", async () => {
	const proc = Bun.spawn(["sh", "-c", "sleep 60 & echo $!; wait"], {
		stdout: "pipe",
		stderr: "pipe",
	});
	spawnedPids.push(proc.pid);

	const reader = proc.stdout.getReader();
	let output = "";
	while (!output.includes("\n")) {
		const chunk = await reader.read();
		if (chunk.done) break;
		output += new TextDecoder().decode(chunk.value);
	}
	reader.releaseLock();

	const grandchildPid = Number(output.trim());
	expect(Number.isInteger(grandchildPid)).toBe(true);
	expect(grandchildPid).toBeGreaterThan(1);
	spawnedPids.push(grandchildPid);

	expect(isPidAlive(proc.pid)).toBe(true);
	expect(isPidAlive(grandchildPid)).toBe(true);

	const result = await defaultKillProcessTree(proc.pid, {
		graceMs: 1000,
		pollMs: 25,
	});
	await proc.exited;

	expect(result.ok).toBe(true);
	expect(isPidAlive(proc.pid)).toBe(false);
	expect(isPidAlive(grandchildPid)).toBe(false);
});

test("defaultKillProcessTree escalates to SIGKILL when a process ignores SIGTERM", async () => {
	const proc = Bun.spawn(
		["sh", "-c", 'trap "" TERM; sleep 60 & echo $!; wait'],
		{
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	spawnedPids.push(proc.pid);

	const reader = proc.stdout.getReader();
	let output = "";
	while (!output.includes("\n")) {
		const chunk = await reader.read();
		if (chunk.done) break;
		output += new TextDecoder().decode(chunk.value);
	}
	reader.releaseLock();

	const grandchildPid = Number(output.trim());
	expect(Number.isInteger(grandchildPid)).toBe(true);
	spawnedPids.push(grandchildPid);

	const result = await defaultKillProcessTree(proc.pid, {
		graceMs: 120,
		pollMs: 25,
	});
	await proc.exited;

	expect(result.ok).toBe(true);
	expect(result.message).toContain("SIGKILL");
	expect(isPidAlive(proc.pid)).toBe(false);
	expect(isPidAlive(grandchildPid)).toBe(false);
});

test("bounded cache evicts oldest entries when maxCacheEntries is exceeded", async () => {
	const root = tempDir();
	const cursorHome = join(root, ".cursor");
	const cwd = join(root, "ws");
	mkdirSync(cwd, { recursive: true });
	const slug = slugifyProjectPath(cwd);
	const txDir = join(cursorHome, "projects", slug, "agent-transcripts");
	mkdirSync(txDir, { recursive: true });

	for (const id of ["c1", "c2", "c3"]) {
		const file = join(txDir, `${id}.jsonl`);
		writeFileSync(
			file,
			JSON.stringify({ role: "user", content: `Task ${id}` }),
		);
		const mt = new Date(NOW.getTime() - 5_000);
		utimesSync(file, mt, mt);
	}

	const parsed: string[] = [];
	const provider = createCursorCliProvider({
		cursorHome,
		maxCacheEntries: 2,
		hasBinary: () => true,
		onFileParse: (p) => parsed.push(p),
		listProcesses: async () => [
			{
				pid: 7200,
				command: "agent --resume c1",
				cwd,
				startedAtMs: NOW.getTime() - 10_000,
			},
		],
	});

	await provider.listSessions(NOW);
	expect(parsed).toHaveLength(3);

	// With maxCacheEntries=2 and 3 files, eviction forces re-parsing on the next poll
	parsed.length = 0;
	await provider.listSessions(new Date(NOW.getTime() + 3_000));
	expect(parsed.length).toBeGreaterThan(0);

	// With maxCacheEntries=3, all 3 files stay cached across polls
	const parsed3: string[] = [];
	const provider3 = createCursorCliProvider({
		cursorHome,
		maxCacheEntries: 3,
		hasBinary: () => true,
		onFileParse: (p) => parsed3.push(p),
		listProcesses: async () => [
			{
				pid: 7200,
				command: "agent --resume c1",
				cwd,
				startedAtMs: NOW.getTime() - 10_000,
			},
		],
	});
	await provider3.listSessions(NOW);
	expect(parsed3).toHaveLength(3);
	parsed3.length = 0;
	await provider3.listSessions(new Date(NOW.getTime() + 3_000));
	expect(parsed3).toHaveLength(0);
});
