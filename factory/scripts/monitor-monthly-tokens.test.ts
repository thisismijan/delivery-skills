import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createMonthlyTokenReader,
	summarizeSnapshotMonthlyTokens,
} from "./monitor-monthly-tokens";
import { type AgentSession, normalizeRepoName } from "./monitor-types";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

test("aggregates calendar-month tokens across Claude Code, Cursor IDE, and Codex while excluding prior months", () => {
	const now = new Date("2026-12-16T15:00:00.000Z");
	const claudeDir = tempDir("m-claude-");
	const cursorRoot = tempDir("m-cursor-");
	const codexHome = tempDir("m-codex-");
	const desktopDir = tempDir("m-desktop-");

	// 1. Claude Code JSONL with both December and November entries + duplicate message.id
	const claudeProj = join(claudeDir, "projects", "-repo");
	mkdirSync(claudeProj, { recursive: true });
	const claudeLog = join(claudeProj, "s1.jsonl");
	writeFileSync(
		claudeLog,
		[
			JSON.stringify({
				type: "assistant",
				timestamp: "2026-11-28T10:00:00.000Z",
				message: {
					id: "old-msg",
					usage: { input_tokens: 99999, output_tokens: 1 },
				},
			}),
			JSON.stringify({
				type: "assistant",
				timestamp: "2026-12-05T10:00:00.000Z",
				message: {
					id: "dec-msg",
					usage: { input_tokens: 100, output_tokens: 50 },
				},
			}),
			JSON.stringify({
				type: "assistant",
				timestamp: "2026-12-05T10:00:01.000Z",
				message: {
					id: "dec-msg",
					usage: {
						input_tokens: 100,
						output_tokens: 120,
						cache_read_input_tokens: 300,
					},
				},
			}),
		].join("\n"),
	);
	utimesSync(claudeLog, now, now);

	// 2. Cursor IDE globalStorage/state.vscdb with one Dec and one Nov composer
	const globalDir = join(cursorRoot, "globalStorage");
	mkdirSync(globalDir, { recursive: true });
	const db = new Database(join(globalDir, "state.vscdb"));
	db.exec(
		"CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);",
	);
	db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)").run(
		"composerData:dec-1",
		JSON.stringify({
			composerId: "dec-1",
			contextTokensUsed: 5000,
			lastUpdatedAt: Date.parse("2026-12-10T12:00:00.000Z"),
		}),
	);
	db.query("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)").run(
		"composerData:nov-1",
		JSON.stringify({
			composerId: "nov-1",
			contextTokensUsed: 77777,
			lastUpdatedAt: Date.parse("2026-11-20T12:00:00.000Z"),
		}),
	);
	db.close();

	// 3. Codex CLI session in 2026/12
	const codexMonthDir = join(codexHome, "sessions", "2026", "12", "10");
	mkdirSync(codexMonthDir, { recursive: true });
	const codexLog = join(codexMonthDir, "rollout-1.jsonl");
	writeFileSync(
		codexLog,
		`${JSON.stringify({
			type: "event_msg",
			payload: {
				type: "token_count",
				info: {
					total_token_usage: {
						input_tokens: 400,
						output_tokens: 100,
						total_tokens: 500,
					},
				},
			},
		})}\n`,
	);
	utimesSync(codexLog, now, now);

	const reader = createMonthlyTokenReader({
		claudeDir,
		claudeDesktopDir: desktopDir,
		cursorStorageRoot: cursorRoot,
		codexHome,
		env: {},
	});
	const summary = reader.read(now, []);
	expect(summary.month).toBe("2026-12");
	expect(summary.monthLabel).toBe("Dec 2026");
	expect(summary.totalTokens).toBe(520 + 5000 + 500);
	expect(summary.byProvider).toEqual([
		{ provider: "cursor-ide", totalTokens: 5000, sessionCount: 1 },
		{
			provider: "claude-code",
			totalTokens: 520,
			inputTokens: 100,
			outputTokens: 120,
			cacheReadTokens: 300,
			cacheWriteTokens: 0,
			sessionCount: 1,
		},
		{
			provider: "codex-cli",
			totalTokens: 500,
			inputTokens: 400,
			outputTokens: 100,
			cacheReadTokens: 0,
			sessionCount: 1,
		},
	]);
});

test("normalizeRepoName extracts clean repo names from git URLs, file URIs, and local paths", () => {
	expect(normalizeRepoName("https://gitlab.com/Sheikh.Ahmed1/delivery")).toBe(
		"Sheikh.Ahmed1/delivery",
	);
	expect(normalizeRepoName("https://github.com/org/repo.git")).toBe("org/repo");
	expect(normalizeRepoName("file:///Users/me/code/delivery")).toBe("delivery");
	expect(normalizeRepoName("/Users/me/code/neo-rs/")).toBe("neo-rs");
	expect(
		normalizeRepoName("vscode-remote://background-composer%2Bbc-123/workspace"),
	).toBeUndefined();
});

test("summarizeSnapshotMonthlyTokens sums per-provider token breakdowns and excludes prior months", () => {
	const now = new Date("2026-12-16T15:00:00.000Z");
	const base = (
		id: string,
		provider: string,
		startedAt: string,
		tokens: AgentSession["tokens"],
	): AgentSession => ({
		id,
		provider,
		runtime: "local",
		status: "active",
		task: "test task",
		startedAt,
		durationSeconds: 60,
		currentActivity: "running",
		tokens,
		capabilities: {
			canKill: false,
			hasTokens: tokens.available,
			hasLiveActivity: false,
		},
	});

	const summary = summarizeSnapshotMonthlyTokens(now, [
		base("s1", "claude-code", "2026-12-05T10:00:00.000Z", {
			available: true,
			totalTokens: 1_500,
			inputTokens: 400,
			outputTokens: 100,
			cacheReadTokens: 800,
			cacheWriteTokens: 200,
		}),
		base("s2", "claude-code", "2026-12-10T10:00:00.000Z", {
			available: true,
			totalTokens: 600,
			inputTokens: 350,
			outputTokens: 250,
		}),
		base("s3", "claude-code", "2026-11-29T10:00:00.000Z", {
			available: true,
			totalTokens: 9_999,
			inputTokens: 9_999,
		}),
		base("s4", "codex-cli", "2026-12-12T10:00:00.000Z", {
			available: false,
			reason: "not reported",
		}),
	]);

	expect(summary.month).toBe("2026-12");
	expect(summary.totalTokens).toBe(2_100);
	expect(summary.byProvider).toEqual([
		{
			provider: "claude-code",
			totalTokens: 2_100,
			inputTokens: 750,
			outputTokens: 350,
			cacheReadTokens: 800,
			cacheWriteTokens: 200,
			sessionCount: 2,
		},
	]);
});
