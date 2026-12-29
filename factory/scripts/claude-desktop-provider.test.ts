import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CLAUDE_DESKTOP_KILL_REASON,
	CLAUDE_DESKTOP_PROVIDER_ID,
	createClaudeDesktopProvider,
	resolveClaudeDesktopDir,
} from "./claude-desktop-provider";

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

const NOW = new Date("2026-12-16T15:30:00.000Z");

test("resolves Claude Desktop storage directory across platforms and env override", () => {
	expect(
		resolveClaudeDesktopDir({
			platform: "darwin",
			homeDir: "/Users/me",
			env: {},
		}),
	).toBe("/Users/me/Library/Application Support/Claude");
	expect(
		resolveClaudeDesktopDir({
			platform: "linux",
			homeDir: "/home/me",
			env: { XDG_CONFIG_HOME: "/xdg" },
		}),
	).toBe("/xdg/Claude");
	expect(
		resolveClaudeDesktopDir({
			platform: "win32",
			homeDir: "C:\\Users\\me",
			env: { APPDATA: "C:\\AppData" },
		}),
	).toBe("C:\\AppData/Claude");
	expect(
		resolveClaudeDesktopDir({ env: { CLAUDE_DESKTOP_DIR: "/custom/claude" } }),
	).toBe("/custom/claude");
});

test("reads Claude Desktop Code and Cowork sessions with linked transcript tokens and repo", async () => {
	const desktopRoot = tempDir("claude-desktop-");
	const claudeDir = tempDir("claude-cfg-");
	const acctCode = join(desktopRoot, "claude-code-sessions", "org-1", "acct-1");
	const acctCowork = join(
		desktopRoot,
		"local-agent-mode-sessions",
		"org-1",
		"acct-1",
	);
	mkdirSync(acctCode, { recursive: true });
	mkdirSync(acctCowork, { recursive: true });

	const cwd = "/Users/me/code/delivery";
	const encodedCwd = cwd.replace(/[^A-Za-z0-9]/g, "-");
	const projDir = join(claudeDir, "projects", encodedCwd);
	mkdirSync(projDir, { recursive: true });
	writeFileSync(
		join(projDir, "cli-sess-1.jsonl"),
		`${JSON.stringify({
			type: "assistant",
			timestamp: "2026-12-16T15:25:00.000Z",
			message: {
				id: "msg-1",
				usage: {
					input_tokens: 1000,
					output_tokens: 250,
					cache_read_input_tokens: 5000,
					cache_creation_input_tokens: 500,
				},
				content: [{ type: "tool_use", name: "Edit" }],
			},
		})}\n`,
	);

	writeFileSync(
		join(acctCode, "local_code-1.json"),
		JSON.stringify({
			sessionId: "local_code-1",
			cliSessionId: "cli-sess-1",
			title: "Refactor desktop monitor",
			cwd,
			model: "claude-opus-4-7",
			createdAt: NOW.getTime() - 15 * 60_000,
			lastActivityAt: NOW.getTime() - 2 * 60_000,
		}),
	);

	writeFileSync(
		join(acctCowork, "local_cowork-1.json"),
		JSON.stringify({
			sessionId: "local_cowork-1",
			title: "Draft sprint update",
			cwd: "/Users/me/code/docs-hub",
			createdAt: NOW.getTime() - 90 * 60_000,
			lastActivityAt: NOW.getTime() - 50 * 60_000,
		}),
	);

	writeFileSync(
		join(acctCowork, "local_archived.json"),
		JSON.stringify({
			sessionId: "local_archived",
			title: "Archived chat",
			isArchived: true,
			lastActivityAt: NOW.getTime() - 60_000,
		}),
	);

	const provider = createClaudeDesktopProvider({
		storageRoot: desktopRoot,
		claudeDir,
		env: {},
	});
	expect(provider.id).toBe(CLAUDE_DESKTOP_PROVIDER_ID);
	expect(provider.stopSession).toBeUndefined();

	const res = await provider.listSessions(NOW);
	expect(res.mode).toBe("available");
	expect(res.sessions).toHaveLength(2);

	const code = res.sessions.find((s) => s.id === "claude-desktop:local_code-1");
	expect(code?.runtime).toBe("desktop");
	expect(code?.status).toBe("active");
	expect(code?.repo).toBe("delivery");
	expect(code?.currentActivity).toContain("Tool: Edit");
	expect(code?.tokens).toEqual({
		available: true,
		totalTokens: 6750,
		inputTokens: 1000,
		outputTokens: 250,
		cacheReadTokens: 5000,
		cacheWriteTokens: 500,
	});
	expect(code?.capabilities).toEqual({
		canKill: false,
		killReason: CLAUDE_DESKTOP_KILL_REASON,
		hasTokens: true,
		hasLiveActivity: true,
	});

	const cowork = res.sessions.find(
		(s) => s.id === "claude-desktop:local_cowork-1",
	);
	expect(cowork?.status).toBe("idle");
	expect(cowork?.repo).toBe("docs-hub");
	expect(cowork?.tokens.available).toBe(false);
});

test("reports absent when Claude Desktop directory does not exist", async () => {
	const res = await createClaudeDesktopProvider({
		storageRoot: join(tempDir("missing-cd-"), "nope"),
		env: {},
	}).listSessions(NOW);
	expect(res).toEqual({ mode: "absent", sessions: [] });
});

test("sessions carry workspacePath only for an absolute session cwd", async () => {
	const desktopRoot = tempDir("claude-desktop-");
	const acct = join(desktopRoot, "claude-code-sessions", "org-1", "acct-1");
	mkdirSync(acct, { recursive: true });
	for (const [sessionId, cwd] of [
		["local_abs", "/Users/me/code/delivery"],
		["local_rel", "code/delivery"],
	]) {
		writeFileSync(
			join(acct, `${sessionId}.json`),
			JSON.stringify({
				sessionId,
				cwd,
				lastActivityAt: NOW.getTime() - 60_000,
			}),
		);
	}

	const { sessions } = await createClaudeDesktopProvider({
		storageRoot: desktopRoot,
		claudeDir: tempDir("claude-cfg-"),
		env: {},
	}).listSessions(NOW);

	const paths = Object.fromEntries(
		sessions.map((s) => [s.id, s.workspacePath]),
	);
	expect(paths).toEqual({
		"claude-desktop:local_abs": "/Users/me/code/delivery",
		"claude-desktop:local_rel": undefined,
	});
});
