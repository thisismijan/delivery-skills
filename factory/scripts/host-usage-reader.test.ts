import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type HostUsageSnapshot,
	probeHostUsageStore,
	readHostUsage,
} from "./host-usage-reader";
import type { AgentSession, SessionProvider } from "./monitor-types";

function fakeSession(overrides: Partial<AgentSession> = {}): AgentSession {
	return {
		id: "claude-code:sess-1",
		provider: "claude-code",
		runtime: "local",
		status: "active",
		startedAt: "2026-12-17T10:00:00.000Z",
		durationSeconds: 60,
		task: "implement ROAD-7",
		currentActivity: "Running tests",
		repo: "delivery",
		tokens: {
			available: true,
			totalTokens: 3400,
			inputTokens: 2000,
			outputTokens: 900,
			cacheReadTokens: 500,
		},
		capabilities: {
			canKill: true,
			hasTokens: true,
			hasLiveActivity: true,
		},
		...overrides,
	};
}

function fakeProvider(
	id: string,
	sessions: AgentSession[],
	mode: "available" | "degraded" | "absent" | "failed" = "available",
	message?: string,
): SessionProvider {
	return {
		id,
		async listSessions() {
			return {
				mode,
				...(message !== undefined ? { message } : {}),
				sessions,
			};
		},
	};
}

describe("host-usage-reader", () => {
	test("single matching host session returns measured token delta with exact breakdown fields", async () => {
		const startSnapshot: HostUsageSnapshot = {
			totalTokens: 1000,
			inputTokens: 600,
			outputTokens: 200,
			cachedInputTokens: 200,
			sessionId: "claude-code:sess-1",
			provider: "claude-code",
		};
		const provider = fakeProvider("claude-code", [
			fakeSession({
				id: "claude-code:sess-1",
				repo: "delivery",
				tokens: {
					available: true,
					totalTokens: 3400,
					inputTokens: 2000,
					outputTokens: 900,
					cacheReadTokens: 500,
				},
			}),
		]);

		const result = await readHostUsage({
			host: "claude-code",
			repoRoot: "/repos/delivery",
			startSnapshot,
			providers: [provider],
		});

		expect(result).toEqual({
			source: "tokens",
			totalTokens: 2400,
			inputTokens: 1400,
			outputTokens: 700,
			cachedInputTokens: 300,
			sessionId: "claude-code:sess-1",
			provider: "claude-code",
		});
	});

	test("delta computation clamps negative deltas to zero without fabricating estimates", async () => {
		const startSnapshot: HostUsageSnapshot = {
			totalTokens: 4000,
			inputTokens: 2500,
			outputTokens: 1500,
			sessionId: "codex-cli:rollout-1",
			provider: "codex-cli",
		};
		const provider = fakeProvider("codex-cli", [
			fakeSession({
				id: "codex-cli:rollout-1",
				provider: "codex-cli",
				repo: "delivery",
				tokens: {
					available: true,
					totalTokens: 1200,
					inputTokens: 800,
					outputTokens: 400,
				},
			}),
		]);

		const result = await readHostUsage({
			host: "codex",
			repoRoot: "/repos/delivery",
			sessionId: "codex-cli:rollout-1",
			startSnapshot,
			providers: [provider],
		});

		expect(result).toEqual({
			source: "tokens",
			totalTokens: 0,
			inputTokens: 0,
			outputTokens: 0,
			sessionId: "codex-cli:rollout-1",
			provider: "codex-cli",
		});
	});

	test("matches exact sessionId (full or raw) even when multiple sessions exist in the same repo", async () => {
		const provider = fakeProvider("claude-code", [
			fakeSession({
				id: "claude-code:sess-a",
				tokens: {
					available: true,
					totalTokens: 1100,
					inputTokens: 800,
					outputTokens: 300,
				},
			}),
			fakeSession({
				id: "claude-code:sess-b",
				tokens: {
					available: true,
					totalTokens: 2500,
					inputTokens: 1900,
					outputTokens: 600,
				},
			}),
		]);

		const byFull = await readHostUsage({
			host: "claude-code",
			repoRoot: "/repos/delivery",
			sessionId: "claude-code:sess-b",
			providers: [provider],
		});
		expect(byFull).toEqual({
			source: "tokens",
			totalTokens: 2500,
			inputTokens: 1900,
			outputTokens: 600,
			sessionId: "claude-code:sess-b",
			provider: "claude-code",
		});

		const byRaw = await readHostUsage({
			host: "claude-code",
			repoRoot: "/repos/delivery",
			sessionId: "sess-a",
			providers: [provider],
		});
		expect(byRaw).toEqual({
			source: "tokens",
			totalTokens: 1100,
			inputTokens: 800,
			outputTokens: 300,
			sessionId: "claude-code:sess-a",
			provider: "claude-code",
		});
	});

	test("filters by repoRoot and sinceIso to disambiguate newer dispatch sessions", async () => {
		const provider = fakeProvider("codex-cli", [
			fakeSession({
				id: "codex-cli:older",
				provider: "codex-cli",
				repo: "delivery",
				startedAt: "2026-12-17T08:00:00.000Z",
				tokens: {
					available: true,
					totalTokens: 900,
					inputTokens: 700,
					outputTokens: 200,
				},
			}),
			fakeSession({
				id: "codex-cli:newer",
				provider: "codex-cli",
				repo: "delivery",
				startedAt: "2026-12-17T10:05:00.000Z",
				tokens: {
					available: true,
					totalTokens: 1800,
					inputTokens: 1200,
					outputTokens: 500,
					cacheReadTokens: 100,
				},
			}),
			fakeSession({
				id: "codex-cli:other-repo",
				provider: "codex-cli",
				repo: "other-project",
				startedAt: "2026-12-17T10:06:00.000Z",
				tokens: {
					available: true,
					totalTokens: 9999,
					inputTokens: 9999,
					outputTokens: 0,
				},
			}),
		]);

		const result = await readHostUsage({
			host: "codex",
			repoRoot: "/repos/delivery",
			sinceIso: "2026-12-17T10:00:00.000Z",
			providers: [provider],
		});

		expect(result).toEqual({
			source: "tokens",
			totalTokens: 1800,
			inputTokens: 1200,
			outputTokens: 500,
			cachedInputTokens: 100,
			sessionId: "codex-cli:newer",
			provider: "codex-cli",
		});
	});

	test("ambiguous concurrent active sessions in the same repo fail closed to unavailable", async () => {
		const provider = fakeProvider("claude-code", [
			fakeSession({ id: "claude-code:sess-1", repo: "delivery" }),
			fakeSession({ id: "claude-code:sess-2", repo: "delivery" }),
		]);

		const result = await readHostUsage({
			host: "claude-code",
			repoRoot: "/repos/delivery",
			providers: [provider],
		});

		expect(result.source).toBe("unavailable");
		if (result.source === "unavailable") {
			expect(result.reason).toMatch(/ambiguous|concurrent|multiple/i);
		}
	});

	test("cursor host fails closed when cursor-cli and cursor-ide both have active sessions in the same repo", async () => {
		const cliProvider = fakeProvider("cursor-cli", [
			fakeSession({
				id: "cursor-cli:42:chat-1",
				provider: "cursor-cli",
				repo: "delivery",
			}),
		]);
		const ideProvider = fakeProvider("cursor-ide", [
			fakeSession({
				id: "cursor-ide:comp-1",
				provider: "cursor-ide",
				runtime: "ide",
				repo: "delivery",
				tokens: { available: true, totalTokens: 4500 },
			}),
		]);

		const result = await readHostUsage({
			host: "cursor",
			repoRoot: "/repos/delivery",
			providers: [cliProvider, ideProvider],
		});

		expect(result.source).toBe("unavailable");
		if (result.source === "unavailable") {
			expect(result.reason).toMatch(/ambiguous|concurrent|multiple/i);
		}
	});

	test("totalTokens-only provider (Cursor IDE) returns totalTokens without fabricating input/output breakdown", async () => {
		const ideProvider = fakeProvider("cursor-ide", [
			fakeSession({
				id: "cursor-ide:comp-1",
				provider: "cursor-ide",
				runtime: "ide",
				repo: "delivery",
				tokens: { available: true, totalTokens: 3400 },
			}),
		]);

		const result = await readHostUsage({
			host: "cursor",
			repoRoot: "/repos/delivery",
			startSnapshot: {
				totalTokens: 1000,
				sessionId: "cursor-ide:comp-1",
				provider: "cursor-ide",
			},
			providers: [fakeProvider("cursor-cli", [], "absent"), ideProvider],
		});

		expect(result).toEqual({
			source: "tokens",
			totalTokens: 2400,
			sessionId: "cursor-ide:comp-1",
			provider: "cursor-ide",
		});
		if (result.source === "tokens") {
			expect(result.inputTokens).toBeUndefined();
			expect(result.outputTokens).toBeUndefined();
			expect(result.cachedInputTokens).toBeUndefined();
		}
	});

	test("missing store or session without token fields returns unavailable with zero fabrication", async () => {
		const missingResult = await readHostUsage({
			host: "claude-code",
			repoRoot: "/repos/delivery",
			providers: [fakeProvider("claude-code", [], "absent")],
		});
		expect(missingResult.source).toBe("unavailable");

		const noTokensResult = await readHostUsage({
			host: "cursor",
			repoRoot: "/repos/delivery",
			providers: [
				fakeProvider("cursor-ide", [
					fakeSession({
						id: "cursor-ide:comp-2",
						provider: "cursor-ide",
						runtime: "ide",
						repo: "delivery",
						tokens: {
							available: false,
							reason:
								"Cursor IDE state.vscdb does not expose per-session token counts",
						},
					}),
				]),
			],
		});
		expect(noTokensResult).toEqual({
			source: "unavailable",
			reason: "Cursor IDE state.vscdb does not expose per-session token counts",
		});
	});

	test("delegates to real Claude Code provider on temp fixture store", async () => {
		const root = await mkdtemp(join(tmpdir(), "host-usage-claude-"));
		try {
			const repoRoot = join(root, "delivery-fixture");
			const claudeDir = join(root, ".claude");
			const encoded = repoRoot.replace(/[^A-Za-z0-9]/g, "-");
			await mkdir(repoRoot, { recursive: true });
			await mkdir(join(claudeDir, "sessions"), { recursive: true });
			await mkdir(join(claudeDir, "projects", encoded), { recursive: true });

			await writeFile(
				join(claudeDir, "sessions", "live.json"),
				JSON.stringify({
					pid: process.pid,
					sessionId: "sess-real-1",
					cwd: repoRoot,
					startedAt: "2026-12-17T10:00:00.000Z",
				}),
			);
			await writeFile(
				join(claudeDir, "projects", encoded, "sess-real-1.jsonl"),
				`${[
					JSON.stringify({
						type: "user",
						timestamp: "2026-12-17T10:00:01.000Z",
						message: { content: "run checks" },
					}),
					JSON.stringify({
						type: "assistant",
						timestamp: "2026-12-17T10:00:05.000Z",
						message: {
							id: "msg-1",
							content: [{ type: "text", text: "done" }],
							usage: {
								input_tokens: 2000,
								output_tokens: 900,
								cache_read_input_tokens: 500,
								cache_creation_input_tokens: 0,
							},
						},
					}),
				].join("\n")}\n`,
			);

			const result = await readHostUsage({
				host: "claude-code",
				repoRoot,
				env: { CLAUDE_CONFIG_DIR: claudeDir },
				now: new Date("2026-12-17T10:01:00.000Z"),
			});

			expect(result).toEqual({
				source: "tokens",
				totalTokens: 3400,
				inputTokens: 2000,
				outputTokens: 900,
				cachedInputTokens: 500,
				cacheWriteTokens: 0,
				sessionId: "claude-code:sess-real-1",
				provider: "claude-code",
			});

			const probe = await probeHostUsageStore({
				host: "claude-code",
				env: { CLAUDE_CONFIG_DIR: claudeDir },
			});
			expect(probe.readable).toBe(true);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("delegates to real Cursor IDE provider on temp SQLite fixture store", async () => {
		const root = await mkdtemp(join(tmpdir(), "host-usage-cursor-"));
		try {
			const repoRoot = join(root, "delivery-cursor");
			const userDir = join(root, "cursor-user");
			const wsDir = join(userDir, "workspaceStorage", "ws-1");
			await mkdir(repoRoot, { recursive: true });
			await mkdir(wsDir, { recursive: true });
			await writeFile(
				join(wsDir, "workspace.json"),
				JSON.stringify({ folder: `file://${repoRoot}` }),
			);

			const dbPath = join(wsDir, "state.vscdb");
			const db = new Database(dbPath);
			db.exec("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT);");
			const nowMs = Date.parse("2026-12-17T10:05:00.000Z");
			db.query("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(
				"composer.composerData",
				JSON.stringify({
					allComposers: [
						{
							composerId: "comp-real-1",
							createdAt: nowMs - 60_000,
							lastUpdatedAt: nowMs,
							name: "ROAD-7 test",
							contextTokensUsed: 5200,
						},
					],
				}),
			);
			db.close();

			const result = await readHostUsage({
				host: "cursor",
				repoRoot,
				env: {
					HOME: root,
					CURSOR_HOME: join(root, "missing-cursor-cli"),
					CURSOR_IDE_USER_DIR: userDir,
					PATH: "",
				},
				now: new Date(nowMs + 1000),
			});

			expect(result).toEqual({
				source: "tokens",
				totalTokens: 5200,
				sessionId: "cursor-ide:comp-real-1",
				provider: "cursor-ide",
			});

			const probe = await probeHostUsageStore({
				host: "cursor",
				env: {
					HOME: root,
					CURSOR_HOME: join(root, "missing-cursor-cli"),
					CURSOR_IDE_USER_DIR: userDir,
				},
				home: root,
			});
			expect(probe.readable).toBe(true);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("CLI invocation outputs verified token JSON and fails closed on missing store", async () => {
		const root = await mkdtemp(join(tmpdir(), "host-usage-cli-"));
		try {
			const repoRoot = join(root, "delivery-cli");
			const claudeDir = join(root, ".claude");
			const encoded = repoRoot.replace(/[^A-Za-z0-9]/g, "-");
			await mkdir(repoRoot, { recursive: true });
			await mkdir(join(claudeDir, "sessions"), { recursive: true });
			await mkdir(join(claudeDir, "projects", encoded), { recursive: true });

			await writeFile(
				join(claudeDir, "sessions", "live.json"),
				JSON.stringify({
					pid: process.pid,
					sessionId: "sess-cli-1",
					cwd: repoRoot,
					startedAt: "2026-12-17T10:00:00.000Z",
				}),
			);
			await writeFile(
				join(claudeDir, "projects", encoded, "sess-cli-1.jsonl"),
				`${JSON.stringify({
					type: "assistant",
					timestamp: "2026-12-17T10:00:05.000Z",
					message: {
						id: "m-cli",
						content: [{ type: "text", text: "ok" }],
						usage: {
							input_tokens: 1500,
							output_tokens: 500,
							cache_read_input_tokens: 400,
						},
					},
				})}\n`,
			);

			const okProc = Bun.spawn(
				[
					"bun",
					join(import.meta.dir, "host-usage-reader.ts"),
					repoRoot,
					"--host",
					"claude-code",
				],
				{
					env: { ...process.env, CLAUDE_CONFIG_DIR: claudeDir },
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			expect(await okProc.exited).toBe(0);
			const okJson = JSON.parse(await new Response(okProc.stdout).text());
			expect(okJson).toEqual({
				source: "tokens",
				totalTokens: 2400,
				inputTokens: 1500,
				outputTokens: 500,
				cachedInputTokens: 400,
				cacheWriteTokens: 0,
				sessionId: "claude-code:sess-cli-1",
				provider: "claude-code",
			});

			const missProc = Bun.spawn(
				[
					"bun",
					join(import.meta.dir, "host-usage-reader.ts"),
					repoRoot,
					"--host",
					"claude-code",
				],
				{
					env: {
						...process.env,
						CLAUDE_CONFIG_DIR: join(root, "does-not-exist"),
					},
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			expect(await missProc.exited).toBe(0);
			const missJson = JSON.parse(await new Response(missProc.stdout).text());
			expect(missJson.source).toBe("unavailable");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
