import { afterEach, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	OpenSessionResult,
	type PeekableSession,
	SessionPeek,
	openSessionTarget,
	parseGitShortstat,
	readSessionPeek,
	validateLocalDirectory,
} from "./monitor-peek";
import { AgentSession } from "./monitor-types";
import { safeGit } from "./safe-git";

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempDir(prefix = "monitor-peek-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

function makeSession(
	over: Partial<PeekableSession> & { id: string },
): PeekableSession {
	return {
		provider: "claude-code",
		runtime: "local",
		status: "active",
		startedAt: "2026-10-29T11:00:00.000Z",
		durationSeconds: 300,
		task: "Fix auth token refresh",
		currentActivity: "Running tests",
		tokens: { available: false, reason: "none" },
		capabilities: {
			canKill: true,
			hasTokens: false,
			hasLiveActivity: true,
		},
		...over,
	};
}

test("readSessionPeek extracts last 5 events from a Claude Code JSONL transcript", async () => {
	const claudeDir = tempDir("claude-");
	const cwd = tempDir("repo-");
	const encoded = cwd.replace(/[^A-Za-z0-9]/g, "-");
	const sessionId = "sess-123";

	mkdirSync(join(claudeDir, "sessions"), { recursive: true });
	writeFileSync(
		join(claudeDir, "sessions", `${sessionId}.json`),
		JSON.stringify({ pid: 9999, sessionId, cwd }),
	);
	mkdirSync(join(claudeDir, "projects", encoded), { recursive: true });
	const lines = [
		JSON.stringify({
			type: "user",
			timestamp: "2026-10-29T11:00:00.000Z",
			message: { content: "First prompt" },
		}),
		JSON.stringify({
			type: "assistant",
			timestamp: "2026-10-29T11:01:00.000Z",
			message: { content: [{ type: "text", text: "Reading files" }] },
		}),
		JSON.stringify({
			type: "assistant",
			timestamp: "2026-10-29T11:02:00.000Z",
			message: { content: [{ type: "tool_use", name: "Read" }] },
		}),
		JSON.stringify({
			type: "assistant",
			timestamp: "2026-10-29T11:03:00.000Z",
			message: { content: [{ type: "tool_use", name: "Edit" }] },
		}),
		JSON.stringify({
			type: "assistant",
			timestamp: "2026-10-29T11:04:00.000Z",
			message: { content: [{ type: "tool_use", name: "Bash" }] },
		}),
		JSON.stringify({
			type: "assistant",
			timestamp: "2026-10-29T11:05:00.000Z",
			message: { content: [{ type: "text", text: "All tests pass" }] },
		}),
	];
	writeFileSync(
		join(claudeDir, "projects", encoded, `${sessionId}.jsonl`),
		`${lines.join("\n")}\n`,
	);

	const peek = await readSessionPeek(
		makeSession({ id: `claude-code:${sessionId}`, provider: "claude-code" }),
		{
			claudeDir,
			runGit: (_dir, args) => {
				if (args[0] === "diff") {
					return {
						code: 0,
						stdout: " 3 files changed, 42 insertions(+), 7 deletions(-)\n",
						stderr: "",
					};
				}
				return { code: 0, stdout: "feat/mon-1\n", stderr: "" };
			},
		},
	);

	expect(SessionPeek.safeParse(peek).success).toBe(true);
	expect(peek.events).toHaveLength(5);
	expect(peek.events.map((e) => [e.kind, e.text])).toEqual([
		["assistant", "Reading files"],
		["tool", "Tool: Read"],
		["tool", "Tool: Edit"],
		["tool", "Tool: Bash"],
		["assistant", "All tests pass"],
	]);
	expect(peek.diffStat).toEqual({
		filesChanged: 3,
		insertions: 42,
		deletions: 7,
		summary: "+42 / -7 across 3 files",
	});
	expect(peek.branch).toBe("feat/mon-1");
	expect(peek.cwd).toBe(cwd);
	expect(peek.pendingQuestion).toBeUndefined();
});

test("readSessionPeek extracts events from Codex CLI rollout JSONL and respects maxEvents", async () => {
	const codexDir = tempDir("codex-");
	const cwd = tempDir("codex-cwd-");
	const sessionId = "abc12345";
	const sessionsDir = join(codexDir, "sessions", "2026", "10", "29");
	mkdirSync(sessionsDir, { recursive: true });
	const rollout = [
		JSON.stringify({
			type: "session_meta",
			payload: { id: sessionId, cwd },
		}),
		JSON.stringify({
			type: "event_msg",
			timestamp: "2026-10-29T11:01:00.000Z",
			payload: { type: "user_message", message: "Audit diff" },
		}),
		JSON.stringify({
			type: "response_item",
			timestamp: "2026-10-29T11:02:00.000Z",
			payload: {
				type: "function_call",
				name: "shell",
				arguments: '{"cmd":"bun test"}',
			},
		}),
		JSON.stringify({
			type: "event_msg",
			timestamp: "2026-10-29T11:03:00.000Z",
			payload: { type: "agent_message", message: "Found 2 issues" },
		}),
		JSON.stringify({
			type: "event_msg",
			timestamp: "2026-10-29T11:04:00.000Z",
			payload: { type: "turn_complete" },
		}),
	];
	writeFileSync(
		join(sessionsDir, `rollout-2026-10-29-${sessionId}.jsonl`),
		`${rollout.join("\n")}\n`,
	);

	const peek = await readSessionPeek(
		makeSession({ id: `codex-cli:${sessionId}`, provider: "codex-cli" }),
		{
			codexDir,
			maxEvents: 3,
			runGit: () => ({ code: 1, stdout: "", stderr: "not a git repo" }),
		},
	);

	expect(peek.events).toHaveLength(3);
	expect(peek.events.map((e) => e.kind)).toEqual([
		"tool",
		"assistant",
		"activity",
	]);
	expect(peek.events[0]?.text).toContain("shell");
	expect(peek.events[1]?.text).toBe("Found 2 issues");
	expect(peek.events[2]?.text).toBe("Turn complete");
	expect(peek.diffStat).toBeUndefined();
});

test("readSessionPeek extracts events from a delivery worker journal", async () => {
	const repoRoot = tempDir("delivery-repo-");
	const stateRoot = join(repoRoot, ".delivery");
	mkdirSync(join(stateRoot, "workers", "run1"), { recursive: true });
	writeFileSync(
		join(stateRoot, "workers", "run1", "MON-1.md"),
		[
			"# MON-1 journal",
			"| Key | Title | MR | Status |",
			"| --- | --- | --- | --- |",
			"- Wrote monitor-peek tests",
			"- Implemented readSessionPeek",
			"- Wired server endpoints",
			"- All local checks green",
		].join("\n"),
	);

	const peek = await readSessionPeek(
		makeSession({
			id: "delivery:run1:MON-1",
			provider: "delivery",
			delivery: {
				runId: "run1",
				key: "MON-1",
				mr: "https://gitlab.com/example/delivery/-/merge_requests/99",
				sandboxed: true,
			},
		}),
		{
			repoRoot,
			stateRoot,
			runGit: (_dir, args) =>
				args[0] === "diff"
					? { code: 0, stdout: "", stderr: "" }
					: { code: 0, stdout: "main\n", stderr: "" },
		},
	);

	expect(peek.events.map((e) => e.text)).toEqual([
		"Wrote monitor-peek tests",
		"Implemented readSessionPeek",
		"Wired server endpoints",
		"All local checks green",
	]);
	expect(peek.diffStat).toEqual({
		filesChanged: 0,
		insertions: 0,
		deletions: 0,
		summary: "+0 / -0 across 0 files",
	});
	expect(peek.mrUrl).toBe(
		"https://gitlab.com/example/delivery/-/merge_requests/99",
	);
	expect(peek.branch).toBe("main");
});

test("readSessionPeek computes live git diff --shortstat on a real git repository", async () => {
	const repo = tempDir("real-git-");
	expect(safeGit(repo, ["init", "-b", "feat/peek-test"]).code).toBe(0);
	expect(safeGit(repo, ["config", "user.email", "test@example.com"]).code).toBe(
		0,
	);
	expect(safeGit(repo, ["config", "user.name", "Test User"]).code).toBe(0);
	writeFileSync(join(repo, "a.txt"), "line1\nline2\n");
	expect(safeGit(repo, ["add", "a.txt"]).code).toBe(0);
	expect(safeGit(repo, ["commit", "-m", "initial"]).code).toBe(0);
	writeFileSync(join(repo, "a.txt"), "line1\nchanged\nadded\n");

	const peek = await readSessionPeek(
		makeSession({
			id: "cursor-cli:42",
			provider: "cursor-cli",
			cwd: repo,
		}),
		{ repoRoot: repo },
	);

	expect(peek.branch).toBe("feat/peek-test");
	expect(peek.diffStat).toEqual({
		filesChanged: 1,
		insertions: 2,
		deletions: 1,
		summary: "+2 / -1 across 1 file",
	});
});

test("readSessionPeek surfaces pendingQuestion only when attention.state is needs_input", async () => {
	const needsInput = await readSessionPeek(
		makeSession({
			id: "cursor-cloud:bc-1",
			provider: "cursor-cloud",
			runtime: "cloud",
			currentActivity:
				"waiting (branch feat/mon-1, PR https://gitlab.com/org/repo/-/merge_requests/7)",
			attention: {
				state: "needs_input",
				question: "Approve database migration?\n\u0007(y/n)",
			},
		}),
	);

	expect(needsInput.pendingQuestion).toBe("Approve database migration? (y/n)");
	expect(needsInput.branch).toBe("feat/mon-1");
	expect(needsInput.mrUrl).toBe(
		"https://gitlab.com/org/repo/-/merge_requests/7",
	);
	expect(needsInput.events).toHaveLength(1);
	expect(needsInput.events[0]?.kind).toBe("activity");

	const running = await readSessionPeek(
		makeSession({
			id: "cursor-cloud:bc-2",
			provider: "cursor-cloud",
			runtime: "cloud",
			attention: {
				state: "running",
				question: "Should not appear",
			},
		}),
	);
	expect(running.pendingQuestion).toBeUndefined();
});

test("readSessionPeek rejects unsafe MR URLs and path-traversal session IDs", async () => {
	const claudeDir = tempDir("claude-sec-");
	const peek = await readSessionPeek(
		makeSession({
			id: "claude-code:../../etc/passwd",
			provider: "claude-code",
			mrUrl: "javascript:alert(1)",
			url: "file:///etc/passwd",
		}),
		{
			claudeDir,
			runGit: () => ({ code: 1, stdout: "", stderr: "" }),
		},
	);
	expect(peek.mrUrl).toBeUndefined();
	expect(peek.events).toHaveLength(1);
});

test("openSessionTarget launches cursor <workspace> for Cursor IDE and Cursor CLI sessions", async () => {
	const workspace = tempDir("cursor-ws-");
	const calls: string[][] = [];
	const launcher = (argv: readonly string[]) => {
		calls.push([...argv]);
		return { ok: true };
	};

	const ideRes = await openSessionTarget(
		makeSession({
			id: "cursor-ide:c1",
			provider: "cursor-ide",
			runtime: "ide",
			workspacePath: workspace,
		}),
		{ launcher, platform: "darwin" },
	);
	expect(OpenSessionResult.safeParse(ideRes).success).toBe(true);
	expect(ideRes.ok).toBe(true);
	expect(ideRes.targetKind).toBe("cursor-workspace");
	expect(calls[0]).toEqual(["cursor", workspace]);

	const cliRes = await openSessionTarget(
		makeSession({
			id: "cursor-cli:101:chat-1",
			provider: "cursor-cli",
			runtime: "local",
			cwd: workspace,
		}),
		{ launcher, platform: "linux" },
	);
	expect(cliRes.ok).toBe(true);
	expect(cliRes.targetKind).toBe("cursor-workspace");
	expect(calls[1]).toEqual(["cursor", workspace]);
});

test("openSessionTarget opens https URL for Cursor Cloud sessions on darwin and linux", async () => {
	const calls: string[][] = [];
	const launcher = (argv: readonly string[]) => {
		calls.push([...argv]);
		return { ok: true };
	};

	const withPr = await openSessionTarget(
		makeSession({
			id: "cursor-cloud:bc-123",
			provider: "cursor-cloud",
			runtime: "cloud",
			mrUrl: "https://gitlab.com/example/delivery/-/merge_requests/12",
		}),
		{ launcher, platform: "darwin" },
	);
	expect(withPr.ok).toBe(true);
	expect(withPr.targetKind).toBe("url");
	expect(calls[0]).toEqual([
		"open",
		"https://gitlab.com/example/delivery/-/merge_requests/12",
	]);

	const fallbackAgentUrl = await openSessionTarget(
		makeSession({
			id: "cursor-cloud:bc-456",
			provider: "cursor-cloud",
			runtime: "cloud",
		}),
		{ launcher, platform: "linux" },
	);
	expect(fallbackAgentUrl.ok).toBe(true);
	expect(calls[1]).toEqual(["xdg-open", "https://cursor.com/agents/bc-456"]);
});

test("openSessionTarget opens Claude Desktop and local terminal targets safely", async () => {
	const workspace = tempDir("term-ws-");
	const calls: string[][] = [];
	const launcher = (argv: readonly string[]) => {
		calls.push([...argv]);
		return { ok: true };
	};

	const desktop = await openSessionTarget(
		makeSession({
			id: "claude-desktop:1",
			provider: "claude-desktop",
			runtime: "local",
		}),
		{ launcher, platform: "darwin" },
	);
	expect(desktop.ok).toBe(true);
	expect(desktop.targetKind).toBe("claude-desktop");
	expect(calls[0]).toEqual(["open", "-a", "Claude"]);

	const localCli = await openSessionTarget(
		makeSession({
			id: "claude-code:sess-1",
			provider: "claude-code",
			runtime: "local",
			cwd: workspace,
		}),
		{ launcher, platform: "darwin" },
	);
	expect(localCli.ok).toBe(true);
	expect(localCli.targetKind).toBe("terminal");
	expect(calls[1]).toEqual(["open", "-a", "Terminal", workspace]);
});

test("openSessionTarget rejects invalid URLs, option-injection paths, and nonexistent directories", async () => {
	const calls: string[][] = [];
	const launcher = (argv: readonly string[]) => {
		calls.push([...argv]);
		return { ok: true };
	};

	for (const badUrl of [
		"javascript:alert(1)",
		"file:///etc/passwd",
		"http://insecure.example/mr/1",
		"https://user:pass@gitlab.com/mr/1",
	]) {
		const res = await openSessionTarget(
			makeSession({
				id: "cloud:bad",
				provider: "other-cloud",
				runtime: "cloud",
				url: badUrl,
			}),
			{ launcher, platform: "darwin" },
		);
		expect(res.ok).toBe(false);
	}

	const dashPath = await openSessionTarget(
		makeSession({
			id: "cursor-ide:bad",
			provider: "cursor-ide",
			runtime: "ide",
			workspacePath: "--evil-flag",
		}),
		{ launcher, platform: "darwin" },
	);
	expect(dashPath.ok).toBe(false);

	const missingPath = await openSessionTarget(
		makeSession({
			id: "cursor-ide:missing",
			provider: "cursor-ide",
			runtime: "ide",
			workspacePath: "/nonexistent/path/that/does/not/exist",
		}),
		{ launcher, platform: "darwin" },
	);
	expect(missingPath.ok).toBe(false);
	expect(calls).toEqual([]);
});

test("openSessionTarget sanitizes launcher errors", async () => {
	const workspace = tempDir("err-ws-");
	const res = await openSessionTarget(
		makeSession({
			id: "cursor-ide:err",
			provider: "cursor-ide",
			runtime: "ide",
			workspacePath: workspace,
		}),
		{
			platform: "darwin",
			launcher: () => {
				throw new Error("spawn cursor failed\n\u0007ENOENT");
			},
		},
	);
	expect(res.ok).toBe(false);
	expect(res.message).toBe("spawn cursor failed ENOENT");
});

test("readSessionPeek extracts events from Cursor CLI JSONL transcript and parseGitShortstat handles insertions-only and deletions-only", async () => {
	const cursorHome = tempDir("cursor-home-");
	const txDir = join(cursorHome, "projects", "my-proj", "agent-transcripts");
	mkdirSync(txDir, { recursive: true });
	writeFileSync(
		join(txDir, "chat-9.jsonl"),
		[
			JSON.stringify({ role: "user", content: "Refactor server" }),
			JSON.stringify({ role: "tool", tool_name: "Grep", content: "3 hits" }),
			JSON.stringify({ role: "assistant", content: "Updated route handler" }),
		].join("\n"),
	);

	const peek = await readSessionPeek(
		makeSession({
			id: "cursor-cli:55:chat-9",
			provider: "cursor-cli",
			runtime: "local",
		}),
		{
			cursorHome,
			runGit: () => ({ code: 1, stdout: "", stderr: "" }),
		},
	);
	expect(peek.events.map((e) => [e.kind, e.text])).toEqual([
		["user", "Refactor server"],
		["tool", "Tool: Grep"],
		["assistant", "Updated route handler"],
	]);

	expect(parseGitShortstat(" 1 file changed, 5 insertions(+)\n")).toEqual({
		filesChanged: 1,
		insertions: 5,
		deletions: 0,
		summary: "+5 / -0 across 1 file",
	});
	expect(parseGitShortstat(" 2 files changed, 3 deletions(-)\n")).toEqual({
		filesChanged: 2,
		insertions: 0,
		deletions: 3,
		summary: "+0 / -3 across 2 files",
	});
});

test("openSessionTarget discovers workspace for plain AgentSession objects without falling back to repoRoot", async () => {
	const monitorRepo = tempDir("monitor-repo-");
	const claudeDir = tempDir("claude-open-");
	const claudeWorkspace = tempDir("claude-ws-");
	const codexHome = tempDir("codex-open-");
	const codexWorkspace = tempDir("codex-ws-");
	const cursorHome = tempDir("cursor-open-");
	const cursorWorkspace = tempDir("cursor-ws-");
	const deliveryStateRoot = tempDir("delivery-state-");
	const deliveryWorktree = join(deliveryStateRoot, "worktrees", "MON-7");

	mkdirSync(join(claudeDir, "sessions"), { recursive: true });
	writeFileSync(
		join(claudeDir, "sessions", "s1.json"),
		JSON.stringify({ pid: 4242, sessionId: "s1", cwd: claudeWorkspace }),
	);

	mkdirSync(join(codexHome, "sessions", "2026"), { recursive: true });
	writeFileSync(
		join(codexHome, "sessions", "2026", "rollout-2026-cx1.jsonl"),
		`${JSON.stringify({
			type: "session_meta",
			payload: { id: "cx1", cwd: codexWorkspace },
		})}\n`,
	);

	mkdirSync(join(cursorHome, "projects", "p1", "agent-transcripts"), {
		recursive: true,
	});
	writeFileSync(
		join(cursorHome, "projects", "p1", "agent-transcripts", "chat-7.jsonl"),
		`${JSON.stringify({ role: "user", cwd: cursorWorkspace, content: "hi" })}\n`,
	);

	mkdirSync(deliveryWorktree, { recursive: true });

	const calls: string[][] = [];
	const launcher = (argv: readonly string[]) => {
		calls.push([...argv]);
		return { ok: true };
	};

	const plainClaude = AgentSession.parse(
		makeSession({ id: "claude-code:s1", provider: "claude-code" }),
	);
	const claudeOpen = await openSessionTarget(plainClaude, {
		repoRoot: monitorRepo,
		claudeDir,
		platform: "darwin",
		launcher,
	});
	expect(claudeOpen.ok).toBe(true);
	expect(claudeOpen.target).toBe(claudeWorkspace);
	expect(calls[0]).toEqual(["open", "-a", "Terminal", claudeWorkspace]);

	const plainCodex = AgentSession.parse(
		makeSession({ id: "codex-cli:cx1", provider: "codex-cli" }),
	);
	const codexOpen = await openSessionTarget(plainCodex, {
		repoRoot: monitorRepo,
		codexHome,
		platform: "darwin",
		launcher,
	});
	expect(codexOpen.ok).toBe(true);
	expect(codexOpen.target).toBe(codexWorkspace);
	expect(calls[1]).toEqual(["open", "-a", "Terminal", codexWorkspace]);

	const plainCursor = AgentSession.parse(
		makeSession({ id: "cursor-cli:99:chat-7", provider: "cursor-cli" }),
	);
	const cursorOpen = await openSessionTarget(plainCursor, {
		repoRoot: monitorRepo,
		cursorHome,
		platform: "darwin",
		launcher,
	});
	expect(cursorOpen.ok).toBe(true);
	expect(cursorOpen.targetKind).toBe("cursor-workspace");
	expect(cursorOpen.target).toBe(cursorWorkspace);
	expect(calls[2]).toEqual(["cursor", cursorWorkspace]);

	const plainDelivery = AgentSession.parse(
		makeSession({
			id: "delivery:run1:MON-7",
			provider: "delivery",
			delivery: { runId: "run1", key: "MON-7", sandboxed: true },
		}),
	);
	const deliveryOpen = await openSessionTarget(plainDelivery, {
		repoRoot: monitorRepo,
		stateRoot: deliveryStateRoot,
		platform: "darwin",
		launcher,
	});
	expect(deliveryOpen.ok).toBe(true);
	expect(deliveryOpen.target).toBe(deliveryWorktree);
	expect(calls[3]).toEqual(["open", "-a", "Terminal", deliveryWorktree]);

	const unknownLocal = AgentSession.parse(
		makeSession({ id: "claude-code:missing", provider: "claude-code" }),
	);
	const refused = await openSessionTarget(unknownLocal, {
		repoRoot: monitorRepo,
		claudeDir,
		platform: "darwin",
		launcher,
	});
	expect(refused.ok).toBe(false);
	expect(refused.targetKind).toBe("terminal");
	expect(refused.message).toBe("Workspace path unavailable for this session");

	const unknownIde = AgentSession.parse(
		makeSession({
			id: "cursor-ide:c-unknown",
			provider: "cursor-ide",
			runtime: "ide",
		}),
	);
	const focusedIde = await openSessionTarget(unknownIde, {
		repoRoot: monitorRepo,
		platform: "darwin",
		launcher,
	});
	expect(focusedIde.ok).toBe(true);
	expect(focusedIde.targetKind).toBe("cursor-app");
	expect(focusedIde.target).toBe("Cursor");
	expect(calls).toHaveLength(5);
	expect(calls[4]).toEqual(["open", "-a", "Cursor"]);
	// Never falls back to monitorRepo
	expect(calls[4]).not.toContain(monitorRepo);
});

test("readSessionPeek blocks symlinked parent directories and decoy traversal files across providers", async () => {
	const outsideDir = tempDir("outside-decoy-");
	const outsideWorkspace = tempDir("outside-ws-");

	// Claude decoy outside claudeDir via symlinked project subdir and symlinked sessions dir
	writeFileSync(
		join(outsideDir, "secret-sess.jsonl"),
		`${JSON.stringify({
			type: "user",
			message: { content: "SECRET_DECOY_CLAUDE" },
		})}\n`,
	);
	writeFileSync(
		join(outsideDir, "secret-sess.json"),
		JSON.stringify({
			pid: 1234,
			sessionId: "secret-sess",
			cwd: outsideWorkspace,
		}),
	);
	const claudeDir = tempDir("claude-symlink-");
	mkdirSync(join(claudeDir, "projects"), { recursive: true });
	symlinkSync(outsideDir, join(claudeDir, "projects", "evil-link"));
	symlinkSync(outsideDir, join(claudeDir, "sessions"));

	const claudePeek = await readSessionPeek(
		makeSession({
			id: "claude-code:secret-sess",
			provider: "claude-code",
			currentActivity: "Idle",
		}),
		{ claudeDir },
	);
	expect(claudePeek.events.map((e) => e.text)).not.toContain(
		"SECRET_DECOY_CLAUDE",
	);
	expect(claudePeek.cwd).toBeUndefined();

	// Cursor CLI decoy via symlinked project dir and symlinked agent-transcripts dir
	const cursorOutside = tempDir("cursor-decoy-");
	mkdirSync(join(cursorOutside, "agent-transcripts"), { recursive: true });
	writeFileSync(
		join(cursorOutside, "agent-transcripts", "secret-chat.jsonl"),
		`${JSON.stringify({
			role: "user",
			cwd: outsideWorkspace,
			content: "SECRET_DECOY_CURSOR",
		})}\n`,
	);
	writeFileSync(
		join(cursorOutside, "secret-chat2.jsonl"),
		`${JSON.stringify({
			role: "user",
			cwd: outsideWorkspace,
			content: "SECRET_DECOY_CURSOR_SUB",
		})}\n`,
	);
	const cursorHome = tempDir("cursor-symlink-");
	mkdirSync(join(cursorHome, "projects", "real-proj"), { recursive: true });
	symlinkSync(cursorOutside, join(cursorHome, "projects", "evil-proj"));
	symlinkSync(
		cursorOutside,
		join(cursorHome, "projects", "real-proj", "agent-transcripts"),
	);

	const cursorPeek1 = await readSessionPeek(
		makeSession({
			id: "cursor-cli:77:secret-chat",
			provider: "cursor-cli",
			currentActivity: "Idle",
		}),
		{ cursorHome },
	);
	expect(cursorPeek1.events.map((e) => e.text)).not.toContain(
		"SECRET_DECOY_CURSOR",
	);
	expect(cursorPeek1.cwd).toBeUndefined();

	const cursorPeek2 = await readSessionPeek(
		makeSession({
			id: "cursor-cli:77:secret-chat2",
			provider: "cursor-cli",
			currentActivity: "Idle",
		}),
		{ cursorHome },
	);
	expect(cursorPeek2.events.map((e) => e.text)).not.toContain(
		"SECRET_DECOY_CURSOR_SUB",
	);
	expect(cursorPeek2.cwd).toBeUndefined();

	// Delivery decoy via symlinked workers/<runId> and symlinked worktrees/<key>
	const deliveryOutside = tempDir("delivery-decoy-");
	writeFileSync(join(deliveryOutside, "MON-9.md"), "- SECRET_DECOY_DELIVERY\n");
	const stateRoot = tempDir("delivery-symlink-state-");
	mkdirSync(join(stateRoot, "workers"), { recursive: true });
	mkdirSync(join(stateRoot, "worktrees"), { recursive: true });
	symlinkSync(deliveryOutside, join(stateRoot, "workers", "run1"));
	symlinkSync(outsideWorkspace, join(stateRoot, "worktrees", "MON-9"));

	const deliveryPeek = await readSessionPeek(
		makeSession({
			id: "delivery:run1:MON-9",
			provider: "delivery",
			currentActivity: "Running",
			delivery: { runId: "run1", key: "MON-9", sandboxed: true },
		}),
		{ stateRoot },
	);
	expect(deliveryPeek.events.map((e) => e.text)).not.toContain(
		"SECRET_DECOY_DELIVERY",
	);
	expect(deliveryPeek.cwd).toBeUndefined();
});

test("readSessionPeek reads >256KB Codex rollout head for session_meta.cwd, resolves delivery worktrees, and omits git state for unrelated local sessions", async () => {
	const codexDir = tempDir("codex-large-");
	const codexRepo = tempDir("codex-large-cwd-");
	const monitorRepo = tempDir("monitor-unrelated-");
	const sessionId = "large99";
	const sessionsDir = join(codexDir, "sessions", "2026", "10", "29");
	mkdirSync(sessionsDir, { recursive: true });

	const padding = "x".repeat(4000);
	const lines = [
		JSON.stringify({
			type: "session_meta",
			payload: { id: sessionId, cwd: codexRepo },
		}),
	];
	for (let i = 0; i < 80; i++) {
		lines.push(
			JSON.stringify({
				type: "event_msg",
				payload: { type: "agent_message", message: `pad-${i}-${padding}` },
			}),
		);
	}
	lines.push(
		JSON.stringify({
			type: "event_msg",
			payload: { type: "agent_message", message: "Final tail event" },
		}),
	);
	writeFileSync(
		join(sessionsDir, `rollout-2026-10-29-${sessionId}.jsonl`),
		`${lines.join("\n")}\n`,
	);

	const codexPeek = await readSessionPeek(
		makeSession({ id: `codex-cli:${sessionId}`, provider: "codex-cli" }),
		{
			codexDir,
			repoRoot: monitorRepo,
			runGit: (dir, args) => {
				expect(dir).toBe(codexRepo);
				return args[0] === "diff"
					? {
							code: 0,
							stdout: " 1 file changed, 3 insertions(+)\n",
							stderr: "",
						}
					: { code: 0, stdout: "feat/large-codex\n", stderr: "" };
			},
		},
	);
	expect(codexPeek.cwd).toBe(codexRepo);
	expect(codexPeek.branch).toBe("feat/large-codex");
	expect(codexPeek.events.at(-1)?.text).toBe("Final tail event");

	// Delivery worker resolves <stateRoot>/worktrees/<key> over repoRoot
	const stateRoot = tempDir("delivery-wt-state-");
	const worktreeDir = join(stateRoot, "worktrees", "MON-5");
	mkdirSync(worktreeDir, { recursive: true });
	mkdirSync(join(stateRoot, "workers", "run2"), { recursive: true });
	writeFileSync(
		join(stateRoot, "workers", "run2", "MON-5.md"),
		"- Built feature\n",
	);

	const gitDirs: string[] = [];
	const deliveryPeek = await readSessionPeek(
		makeSession({
			id: "delivery:run2:MON-5",
			provider: "delivery",
			delivery: { runId: "run2", key: "MON-5", sandboxed: true },
		}),
		{
			repoRoot: monitorRepo,
			stateRoot,
			runGit: (dir, args) => {
				gitDirs.push(dir);
				return args[0] === "diff"
					? { code: 0, stdout: "", stderr: "" }
					: { code: 0, stdout: "cursor/mon-5\n", stderr: "" };
			},
		},
	);
	expect(deliveryPeek.cwd).toBe(worktreeDir);
	expect(deliveryPeek.branch).toBe("cursor/mon-5");
	expect(gitDirs).toEqual([worktreeDir, worktreeDir]);

	// Unrelated local session with unknown cwd must NOT inherit monitorRepo git state
	let unrelatedGitCalled = false;
	const unrelatedPeek = await readSessionPeek(
		makeSession({
			id: "claude-code:no-such-session",
			provider: "claude-code",
			currentActivity: "Working",
		}),
		{
			claudeDir: tempDir("empty-claude-"),
			repoRoot: monitorRepo,
			runGit: () => {
				unrelatedGitCalled = true;
				return { code: 0, stdout: "main\n", stderr: "" };
			},
		},
	);
	expect(unrelatedGitCalled).toBe(false);
	expect(unrelatedPeek.cwd).toBeUndefined();
	expect(unrelatedPeek.branch).toBeUndefined();
	expect(unrelatedPeek.diffStat).toBeUndefined();
});

test("extractActivityHttpsUrl only extracts structured PR/MR URLs, rejects truncated ... URLs, and strips trailing punctuation", async () => {
	const attackerSummary = await readSessionPeek(
		makeSession({
			id: "cursor-cloud:bc-attacker",
			provider: "cursor-cloud",
			runtime: "cloud",
			currentActivity:
				"RUNNING - See https://evil.example/phish for details without PR marker",
		}),
	);
	expect(attackerSummary.mrUrl).toBeUndefined();

	const attackerOpenCalls: string[][] = [];
	const attackerOpen = await openSessionTarget(
		makeSession({
			id: "other-cloud:oc-1",
			provider: "other-cloud",
			runtime: "cloud",
			currentActivity: "RUNNING - Click https://evil.example/phish right now",
		}),
		{
			platform: "darwin",
			launcher: (argv) => {
				attackerOpenCalls.push([...argv]);
				return { ok: true };
			},
		},
	);
	expect(attackerOpen.ok).toBe(false);
	expect(attackerOpenCalls).toEqual([]);

	const attackerPlusRealPr = await readSessionPeek(
		makeSession({
			id: "cursor-cloud:bc-mixed",
			provider: "cursor-cloud",
			runtime: "cloud",
			currentActivity:
				"RUNNING - Visit https://evil.example/phish (branch feat/x, PR https://gitlab.com/org/repo/-/merge_requests/42)",
		}),
	);
	expect(attackerPlusRealPr.mrUrl).toBe(
		"https://gitlab.com/org/repo/-/merge_requests/42",
	);

	const truncated = await readSessionPeek(
		makeSession({
			id: "cursor-cloud:bc-trunc",
			provider: "cursor-cloud",
			runtime: "cloud",
			currentActivity:
				"RUNNING - Long summary (PR https://gitlab.com/org/repo/-/merge_requests/42...",
		}),
	);
	expect(truncated.mrUrl).toBeUndefined();

	const withPunctuation = await readSessionPeek(
		makeSession({
			id: "cursor-cloud:bc-punct",
			provider: "cursor-cloud",
			runtime: "cloud",
			currentActivity:
				"Updated MR https://gitlab.com/org/repo/-/merge_requests/55.",
		}),
	);
	expect(withPunctuation.mrUrl).toBe(
		"https://gitlab.com/org/repo/-/merge_requests/55",
	);

	const withSemicolon = await readSessionPeek(
		makeSession({
			id: "cursor-cloud:bc-semi",
			provider: "cursor-cloud",
			runtime: "cloud",
			currentActivity:
				"Updated MR https://gitlab.com/org/repo/-/merge_requests/56; ready",
		}),
	);
	expect(withSemicolon.mrUrl).toBe(
		"https://gitlab.com/org/repo/-/merge_requests/56",
	);
});

test("readSessionPeek runs async git with GIT_OPTIONAL_LOCKS=0, safe flags, and degrades gracefully on 2s timeout", async () => {
	const workspace = tempDir("git-env-ws-");
	const binDir = tempDir("fake-git-bin-");
	const logPath = join(binDir, "git-invocations.log");
	const fakeGitPath = join(binDir, "git");
	writeFileSync(
		fakeGitPath,
		`#!/bin/sh
echo "LOCKS=$GIT_OPTIONAL_LOCKS ARGS=$*" >> "${logPath}"
case "$*" in
  *"diff --shortstat"*) echo " 2 files changed, 9 insertions(+), 1 deletion(-)" ;;
  *"rev-parse --abbrev-ref HEAD"*) echo "feat/async-git" ;;
esac
`,
	);
	chmodSync(fakeGitPath, 0o755);

	const envWithFakeGit = {
		...process.env,
		PATH: `${binDir}:${process.env.PATH ?? ""}`,
	};
	const peekOk = await readSessionPeek(
		makeSession({
			id: "claude-code:async-ok",
			provider: "claude-code",
			cwd: workspace,
		}),
		{ env: envWithFakeGit },
	);
	expect(peekOk.branch).toBe("feat/async-git");
	expect(peekOk.diffStat?.summary).toBe("+9 / -1 across 2 files");

	const logged = readFileSync(logPath, "utf8");
	expect(logged).toContain("LOCKS=0");
	expect(logged).toContain("--no-optional-locks");
	expect(logged).toContain("core.fsmonitor=false");
	expect(logged).toContain("core.hooksPath=/dev/null");

	// Async injectable runGit works too
	const peekAsyncMock = await readSessionPeek(
		makeSession({
			id: "claude-code:async-mock",
			provider: "claude-code",
			cwd: workspace,
		}),
		{
			runGit: async (_dir, args) =>
				args[0] === "diff"
					? {
							code: 0,
							stdout: " 1 file changed, 1 insertion(+)\n",
							stderr: "",
						}
					: { code: 0, stdout: "feat/mock\n", stderr: "" },
		},
	);
	expect(peekAsyncMock.branch).toBe("feat/mock");
	expect(peekAsyncMock.diffStat?.summary).toBe("+1 / -0 across 1 file");

	// Hung git process is killed at the 2s timeout and degrades gracefully
	const hungBinDir = tempDir("hung-git-bin-");
	const hungGitPath = join(hungBinDir, "git");
	writeFileSync(hungGitPath, "#!/bin/sh\nexec sleep 15\n");
	chmodSync(hungGitPath, 0o755);

	const startedAt = Date.now();
	const peekTimedOut = await readSessionPeek(
		makeSession({
			id: "claude-code:async-timeout",
			provider: "claude-code",
			cwd: workspace,
			currentActivity: "Still running",
		}),
		{
			env: {
				...process.env,
				PATH: `${hungBinDir}:${process.env.PATH ?? ""}`,
			},
		},
	);
	const elapsedMs = Date.now() - startedAt;
	expect(elapsedMs).toBeLessThan(5000);
	expect(peekTimedOut.events).toHaveLength(1);
	expect(peekTimedOut.diffStat).toBeUndefined();
	expect(peekTimedOut.branch).toBeUndefined();
});

test("validateLocalDirectory and openSessionTarget reject relative and dash-prefixed paths", async () => {
	expect(validateLocalDirectory("..")).toBeUndefined();
	expect(validateLocalDirectory(".")).toBeUndefined();
	expect(validateLocalDirectory("./scripts")).toBeUndefined();
	expect(validateLocalDirectory("--evil-flag")).toBeUndefined();
	expect(validateLocalDirectory("-rf")).toBeUndefined();

	const validDir = tempDir("abs-valid-");
	expect(validateLocalDirectory(validDir)).toBe(validDir);

	const calls: string[][] = [];
	const launcher = (argv: readonly string[]) => {
		calls.push([...argv]);
		return { ok: true };
	};
	for (const badPath of ["..", ".", "./scripts", "-flag", "--evil"]) {
		const res = await openSessionTarget(
			makeSession({
				id: "cursor-ide:rel",
				provider: "cursor-ide",
				runtime: "ide",
				workspacePath: badPath,
			}),
			{ platform: "darwin", launcher },
		);
		expect(res.ok).toBe(false);
	}
	expect(calls).toEqual([]);
});

test("readSessionPeek extracts last 5 user, assistant, and tool events from Cursor IDE transcripts (flat, nested, subagent, and >256KB tail)", async () => {
	const cursorHome = tempDir("cursor-ide-home-");
	const workspace = tempDir("cursor-ide-ws-");
	const txDir = join(
		cursorHome,
		"projects",
		"Users-dev-repo",
		"agent-transcripts",
	);
	mkdirSync(txDir, { recursive: true });

	// 1. Flat <composerId>.jsonl with >5 events across real Cursor IDE message.content & flat rows
	const flatId = "comp-flat-01";
	const flatLines = [
		JSON.stringify({
			role: "user",
			timestamp: "2026-10-29T11:00:00.000Z",
			message: {
				content: [
					{
						type: "text",
						text: "<timestamp>Tue</timestamp>\n<user_query>\nInspect monitor peek\n</user_query>",
					},
				],
			},
		}),
		JSON.stringify({
			role: "assistant",
			timestamp: "2026-10-29T11:01:00.000Z",
			message: {
				content: [
					{ type: "thinking", thinking: "internal reasoning skipped" },
					{ type: "text", text: "Checking provider code" },
					{
						type: "tool_use",
						name: "Read",
						input: { path: "monitor-peek.ts" },
					},
				],
			},
		}),
		JSON.stringify({
			role: "tool",
			timestamp: "2026-10-29T11:02:00.000Z",
			tool_name: "Grep",
			content: "matched 4 lines",
		}),
		JSON.stringify({
			role: "user",
			timestamp: "2026-10-29T11:03:00.000Z",
			content: "Add tests too\n\u0007please",
		}),
		JSON.stringify({
			role: "assistant",
			timestamp: "2026-10-29T11:04:00.000Z",
			message: {
				content: [
					{ type: "tool_use", name: "StrReplace", input: {} },
					{ type: "text", text: "Updated tests and handler" },
				],
			},
		}),
	];
	writeFileSync(join(txDir, `${flatId}.jsonl`), `${flatLines.join("\n")}\n`);

	const flatPeek = await readSessionPeek(
		makeSession({
			id: `cursor-ide:${flatId}`,
			provider: "cursor-ide",
			runtime: "ide",
			workspacePath: workspace,
		}),
		{
			cursorHome,
			runGit: (_dir, args) =>
				args[0] === "diff"
					? {
							code: 0,
							stdout: " 2 files changed, 14 insertions(+), 3 deletions(-)\n",
							stderr: "",
						}
					: { code: 0, stdout: "feat/mux-6\n", stderr: "" },
		},
	);
	expect(SessionPeek.safeParse(flatPeek).success).toBe(true);
	expect(flatPeek.events).toHaveLength(5);
	expect(flatPeek.events.map((e) => [e.kind, e.text])).toEqual([
		["tool", "Tool: Read"],
		["tool", "Tool: Grep"],
		["user", "Add tests too please"],
		["tool", "Tool: StrReplace"],
		["assistant", "Updated tests and handler"],
	]);
	expect(flatPeek.cwd).toBe(workspace);
	expect(flatPeek.branch).toBe("feat/mux-6");
	expect(flatPeek.diffStat?.summary).toBe("+14 / -3 across 2 files");

	// maxEvents respects explicit smaller cap
	const cappedPeek = await readSessionPeek(
		makeSession({
			id: `cursor-ide:${flatId}`,
			provider: "cursor-ide",
			runtime: "ide",
		}),
		{
			cursorHome,
			maxEvents: 2,
			runGit: () => ({ code: 1, stdout: "", stderr: "" }),
		},
	);
	expect(cappedPeek.events.map((e) => [e.kind, e.text])).toEqual([
		["tool", "Tool: StrReplace"],
		["assistant", "Updated tests and handler"],
	]);

	// 2. Nested <composerId>/<composerId>.jsonl layout
	const nestedId = "48aea331-7139-4862-8ba0-fcfe6c3c474b";
	mkdirSync(join(txDir, nestedId), { recursive: true });
	writeFileSync(
		join(txDir, nestedId, `${nestedId}.jsonl`),
		[
			JSON.stringify({
				role: "user",
				message: {
					content: [
						{ type: "text", text: "<user_query>\nNested turn\n</user_query>" },
					],
				},
			}),
			JSON.stringify({
				role: "assistant",
				message: {
					content: [
						{ type: "tool_use", name: "Shell" },
						{ type: "text", text: "Nested reply" },
					],
				},
			}),
		].join("\n"),
	);

	const nestedPeek = await readSessionPeek(
		makeSession({
			id: `cursor-ide:${nestedId}`,
			provider: "cursor-ide",
			runtime: "ide",
		}),
		{
			cursorHome,
			runGit: () => ({ code: 1, stdout: "", stderr: "" }),
		},
	);
	expect(nestedPeek.events.map((e) => [e.kind, e.text])).toEqual([
		["user", "Nested turn"],
		["tool", "Tool: Shell"],
		["assistant", "Nested reply"],
	]);

	// 3. Subagent <parentId>/subagents/<subagentId>.jsonl layout
	const subId = "619e815a-819d-4f2f-965a-8318ac0bd84c";
	mkdirSync(join(txDir, nestedId, "subagents"), { recursive: true });
	writeFileSync(
		join(txDir, nestedId, "subagents", `${subId}.jsonl`),
		[
			JSON.stringify({ role: "user", content: "Subagent prompt" }),
			JSON.stringify({ role: "assistant", content: "Subagent result" }),
		].join("\n"),
	);
	const subPeek = await readSessionPeek(
		makeSession({
			id: `cursor-ide:${subId}`,
			provider: "cursor-ide",
			runtime: "ide",
		}),
		{
			cursorHome,
			runGit: () => ({ code: 1, stdout: "", stderr: "" }),
		},
	);
	expect(subPeek.events.map((e) => [e.kind, e.text])).toEqual([
		["user", "Subagent prompt"],
		["assistant", "Subagent result"],
	]);

	// 4. Bounded >256KB tail read returns last events without reading full file
	const bigId = "comp-large-tail";
	const pad = "z".repeat(4000);
	const bigLines: string[] = [];
	for (let i = 0; i < 85; i++) {
		bigLines.push(
			JSON.stringify({ role: "assistant", content: `chunk-${i}-${pad}` }),
		);
	}
	bigLines.push(
		JSON.stringify({ role: "user", content: "Tail user prompt" }),
		JSON.stringify({ role: "assistant", content: "Tail final answer" }),
	);
	writeFileSync(join(txDir, `${bigId}.jsonl`), `${bigLines.join("\n")}\n`);

	const bigPeek = await readSessionPeek(
		makeSession({
			id: `cursor-ide:${bigId}`,
			provider: "cursor-ide",
			runtime: "ide",
		}),
		{
			cursorHome,
			runGit: () => ({ code: 1, stdout: "", stderr: "" }),
		},
	);
	expect(bigPeek.events).toHaveLength(5);
	expect(bigPeek.events.slice(-2).map((e) => [e.kind, e.text])).toEqual([
		["user", "Tail user prompt"],
		["assistant", "Tail final answer"],
	]);
});

test("readSessionPeek refuses symlinks, paths outside cursorHome, and traversal IDs for Cursor IDE sessions", async () => {
	const outsideDir = tempDir("cursor-ide-outside-");
	mkdirSync(join(outsideDir, "agent-transcripts"), { recursive: true });
	writeFileSync(
		join(outsideDir, "agent-transcripts", "sym-proj.jsonl"),
		`${JSON.stringify({ role: "user", content: "SECRET_SYM_PROJ" })}\n`,
	);
	writeFileSync(
		join(outsideDir, "sym-tx.jsonl"),
		`${JSON.stringify({ role: "user", content: "SECRET_SYM_TX" })}\n`,
	);
	writeFileSync(
		join(outsideDir, "sym-file.jsonl"),
		`${JSON.stringify({ role: "user", content: "SECRET_SYM_FILE" })}\n`,
	);
	writeFileSync(
		join(outsideDir, "sym-nested.jsonl"),
		`${JSON.stringify({ role: "user", content: "SECRET_SYM_NESTED" })}\n`,
	);
	writeFileSync(
		join(outsideDir, "escape.jsonl"),
		`${JSON.stringify({ role: "user", content: "SECRET_TRAVERSAL" })}\n`,
	);

	const cursorHome = tempDir("cursor-ide-sec-");
	mkdirSync(join(cursorHome, "projects", "real-proj", "agent-transcripts"), {
		recursive: true,
	});
	mkdirSync(join(cursorHome, "projects", "sym-tx-proj"), { recursive: true });

	// Symlinked project directory
	symlinkSync(outsideDir, join(cursorHome, "projects", "evil-proj"));
	// Symlinked agent-transcripts directory
	symlinkSync(
		outsideDir,
		join(cursorHome, "projects", "sym-tx-proj", "agent-transcripts"),
	);
	// Symlinked transcript file directly inside valid agent-transcripts
	symlinkSync(
		join(outsideDir, "sym-file.jsonl"),
		join(
			cursorHome,
			"projects",
			"real-proj",
			"agent-transcripts",
			"sym-file.jsonl",
		),
	);
	// Symlinked composer subdirectory inside valid agent-transcripts
	symlinkSync(
		outsideDir,
		join(
			cursorHome,
			"projects",
			"real-proj",
			"agent-transcripts",
			"sym-nested",
		),
	);

	for (const [id, secret] of [
		["cursor-ide:sym-proj", "SECRET_SYM_PROJ"],
		["cursor-ide:sym-tx", "SECRET_SYM_TX"],
		["cursor-ide:sym-file", "SECRET_SYM_FILE"],
		["cursor-ide:sym-nested", "SECRET_SYM_NESTED"],
		["cursor-ide:../../escape", "SECRET_TRAVERSAL"],
		["cursor-ide:../escape", "SECRET_TRAVERSAL"],
		["cursor-ide:a/b", "SECRET_TRAVERSAL"],
		["cursor-ide:a\\b", "SECRET_TRAVERSAL"],
		["cursor-ide:a..b", "SECRET_TRAVERSAL"],
		["cursor-ide:bad\0id", "SECRET_TRAVERSAL"],
	] as const) {
		const peek = await readSessionPeek(
			makeSession({
				id,
				provider: "cursor-ide",
				runtime: "ide",
				currentActivity: "Idle fallback",
			}),
			{ cursorHome },
		);
		expect(peek.events.map((e) => e.text)).not.toContain(secret);
		expect(peek.events).toEqual([{ kind: "activity", text: "Idle fallback" }]);
	}
});

test("openSessionTarget opens cursor-workspace for Cursor IDE workspace sessions and focuses cursor-app for workspace-less task-* subagents without falling back to repoRoot", async () => {
	const monitorRepo = tempDir("monitor-repo-root-");
	const sessionWorkspace = tempDir("ide-session-ws-");
	const calls: string[][] = [];
	const launcher = (argv: readonly string[]) => {
		calls.push([...argv]);
		return { ok: true };
	};

	const withWorkspace = AgentSession.parse(
		makeSession({
			id: "cursor-ide:parent-chat-1",
			provider: "cursor-ide",
			runtime: "ide",
			workspacePath: sessionWorkspace,
		}),
	);
	const wsRes = await openSessionTarget(withWorkspace, {
		repoRoot: monitorRepo,
		platform: "darwin",
		launcher,
	});
	expect(wsRes.ok).toBe(true);
	expect(wsRes.targetKind).toBe("cursor-workspace");
	expect(wsRes.target).toBe(sessionWorkspace);
	expect(calls[0]).toEqual(["cursor", sessionWorkspace]);

	const taskSubagent = AgentSession.parse(
		makeSession({
			id: "cursor-ide:task-0_tool_batch1234",
			provider: "cursor-ide",
			runtime: "ide",
		}),
	);
	const darwinRes = await openSessionTarget(taskSubagent, {
		repoRoot: monitorRepo,
		platform: "darwin",
		launcher,
	});
	expect(darwinRes.ok).toBe(true);
	expect(darwinRes.targetKind).toBe("cursor-app");
	expect(darwinRes.target).toBe("Cursor");
	expect(calls[1]).toEqual(["open", "-a", "Cursor"]);
	expect(calls[1]).not.toContain(monitorRepo);

	const linuxRes = await openSessionTarget(taskSubagent, {
		repoRoot: monitorRepo,
		platform: "linux",
		launcher,
	});
	expect(linuxRes.ok).toBe(true);
	expect(linuxRes.targetKind).toBe("cursor-app");
	expect(linuxRes.target).toBe("Cursor");
	expect(calls[2]).toEqual(["cursor"]);
	expect(calls[2]).not.toContain(monitorRepo);
});

test("readSessionPeek unwraps <user_query> in linear time without backtracking on unclosed whitespace-heavy tags", async () => {
	const cursorHome = tempDir("cursor-ide-redos-");
	const txDir = join(cursorHome, "projects", "redos-proj", "agent-transcripts");
	mkdirSync(txDir, { recursive: true });

	const id = "comp-unclosed-query";
	const lines = [
		JSON.stringify({
			role: "user",
			message: {
				content: [{ type: "text", text: `<user_query>${" ".repeat(20_000)}` }],
			},
		}),
		JSON.stringify({
			role: "user",
			content: `<user_query>${" ".repeat(20_000)}still typing`,
		}),
		JSON.stringify({
			role: "user",
			content: "<USER_QUERY>  Actual prompt  </USER_QUERY>",
		}),
	];
	writeFileSync(join(txDir, `${id}.jsonl`), `${lines.join("\n")}\n`);

	const startedAt = performance.now();
	const peek = await readSessionPeek(
		makeSession({
			id: `cursor-ide:${id}`,
			provider: "cursor-ide",
			runtime: "ide",
		}),
		{
			cursorHome,
			runGit: () => ({ code: 1, stdout: "", stderr: "" }),
		},
	);
	const elapsedMs = performance.now() - startedAt;

	expect(elapsedMs).toBeLessThan(50);
	expect(peek.events.map((e) => [e.kind, e.text])).toEqual([
		["user", "<user_query>"],
		["user", "<user_query> still typing"],
		["user", "Actual prompt"],
	]);
});

test("readSessionPeek bounds Cursor IDE project and subagent scans while enforcing symlink confinement", async () => {
	// 1. Project directory cap (256): proj-255 is scanned, proj-256 is skipped
	const projCapHome = tempDir("cursor-ide-proj-cap-");
	for (let i = 0; i <= 256; i++) {
		const name = `proj-${String(i).padStart(3, "0")}`;
		mkdirSync(join(projCapHome, "projects", name, "agent-transcripts"), {
			recursive: true,
		});
	}
	writeFileSync(
		join(
			projCapHome,
			"projects",
			"proj-255",
			"agent-transcripts",
			"at-proj-cap.jsonl",
		),
		`${JSON.stringify({ role: "user", content: "Inside project cap" })}\n`,
	);
	writeFileSync(
		join(
			projCapHome,
			"projects",
			"proj-256",
			"agent-transcripts",
			"beyond-proj-cap.jsonl",
		),
		`${JSON.stringify({ role: "user", content: "Beyond project cap" })}\n`,
	);

	const insideProjCap = await readSessionPeek(
		makeSession({
			id: "cursor-ide:at-proj-cap",
			provider: "cursor-ide",
			runtime: "ide",
			currentActivity: "Idle fallback",
		}),
		{ cursorHome: projCapHome },
	);
	expect(insideProjCap.events).toEqual([
		{ kind: "user", text: "Inside project cap" },
	]);

	const outsideProjCap = await readSessionPeek(
		makeSession({
			id: "cursor-ide:beyond-proj-cap",
			provider: "cursor-ide",
			runtime: "ide",
			currentActivity: "Idle fallback",
		}),
		{ cursorHome: projCapHome },
	);
	expect(outsideProjCap.events).toEqual([
		{ kind: "activity", text: "Idle fallback" },
	]);

	// 2. Subagent parent cap (512) + symlinked subagents directory confinement
	const subCapHome = tempDir("cursor-ide-sub-cap-");
	const outsideSubDir = tempDir("cursor-ide-sub-outside-");
	writeFileSync(
		join(outsideSubDir, "sym-sub.jsonl"),
		`${JSON.stringify({ role: "user", content: "SECRET_SYM_SUBAGENT" })}\n`,
	);

	const txDir = join(subCapHome, "projects", "p0", "agent-transcripts");
	mkdirSync(txDir, { recursive: true });
	for (let i = 0; i <= 512; i++) {
		mkdirSync(join(txDir, `parent-${String(i).padStart(3, "0")}`), {
			recursive: true,
		});
	}
	symlinkSync(outsideSubDir, join(txDir, "parent-000", "subagents"));

	mkdirSync(join(txDir, "parent-511", "subagents"), { recursive: true });
	writeFileSync(
		join(txDir, "parent-511", "subagents", "at-sub-cap.jsonl"),
		`${JSON.stringify({ role: "assistant", content: "Inside subagent cap" })}\n`,
	);
	mkdirSync(join(txDir, "parent-512", "subagents"), { recursive: true });
	writeFileSync(
		join(txDir, "parent-512", "subagents", "beyond-sub-cap.jsonl"),
		`${JSON.stringify({ role: "assistant", content: "Beyond subagent cap" })}\n`,
	);

	const symSubPeek = await readSessionPeek(
		makeSession({
			id: "cursor-ide:sym-sub",
			provider: "cursor-ide",
			runtime: "ide",
			currentActivity: "Idle fallback",
		}),
		{ cursorHome: subCapHome },
	);
	expect(symSubPeek.events.map((e) => e.text)).not.toContain(
		"SECRET_SYM_SUBAGENT",
	);
	expect(symSubPeek.events).toEqual([
		{ kind: "activity", text: "Idle fallback" },
	]);

	const insideSubCap = await readSessionPeek(
		makeSession({
			id: "cursor-ide:at-sub-cap",
			provider: "cursor-ide",
			runtime: "ide",
			currentActivity: "Idle fallback",
		}),
		{ cursorHome: subCapHome },
	);
	expect(insideSubCap.events).toEqual([
		{ kind: "assistant", text: "Inside subagent cap" },
	]);

	const beyondSubCap = await readSessionPeek(
		makeSession({
			id: "cursor-ide:beyond-sub-cap",
			provider: "cursor-ide",
			runtime: "ide",
			currentActivity: "Idle fallback",
		}),
		{ cursorHome: subCapHome },
	);
	expect(beyondSubCap.events).toEqual([
		{ kind: "activity", text: "Idle fallback" },
	]);
});
