import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	DEFAULT_MONITOR_URL,
	type MenubarState,
	emergencyStopSessions,
	formatJson,
	formatPill,
	formatSwiftBar,
	installSwiftBarPlugin,
	parseCliArgs,
	pollMonitor,
	sanitizeSwiftBarText,
	sessionCompletionMs,
	validateLoopbackUrl,
} from "./monitor-menubar";
import { startMonitorServer } from "./monitor-server";
import type { AgentSession, SessionProvider } from "./monitor-types";

const NOW = new Date("2026-12-16T23:00:00.000Z");

function makeSession(
	over: Partial<AgentSession> & { id: string },
): AgentSession {
	return {
		provider: "delivery",
		runtime: "local",
		status: "active",
		startedAt: "2026-12-16T22:50:00.000Z",
		durationSeconds: 600,
		task: "Implement MON-5 menubar companion",
		currentActivity: "Running tests",
		tokens: { available: true, totalTokens: 12450 },
		capabilities: { canKill: true, hasTokens: true, hasLiveActivity: true },
		...over,
	};
}

function makeProvider(
	id: string,
	sessions: AgentSession[],
	opts?: {
		mode?: "available" | "degraded" | "absent" | "failed";
		message?: string;
		onStop?: (sessionId: string) => { ok: boolean; message: string };
	},
): SessionProvider {
	const onStop = opts?.onStop;
	return {
		id,
		listSessions: async () => ({
			mode: opts?.mode ?? "available",
			...(opts?.message === undefined ? {} : { message: opts.message }),
			sessions,
		}),
		...(onStop
			? {
					stopSession: async (sessionId: string) => onStop(sessionId),
				}
			: {}),
	};
}

async function runCli(
	cmd: string[],
	env?: Record<string, string | undefined>,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	const proc = Bun.spawn(cmd, {
		stdout: "pipe",
		stderr: "pipe",
		...(env ? { env } : {}),
	});
	const [exitCode, stdout, stderr] = await Promise.all([
		proc.exited,
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	return { exitCode, stdout, stderr };
}

test("validateLoopbackUrl accepts 127.0.0.1 and localhost http URLs and normalizes localhost", () => {
	expect(validateLoopbackUrl(DEFAULT_MONITOR_URL)).toBe(
		"http://127.0.0.1:4319",
	);
	expect(validateLoopbackUrl("http://127.0.0.1:4319/")).toBe(
		"http://127.0.0.1:4319",
	);
	expect(validateLoopbackUrl("http://127.0.0.1:4319/api/sessions")).toBe(
		"http://127.0.0.1:4319",
	);
	expect(validateLoopbackUrl("http://localhost:4319")).toBe(
		"http://127.0.0.1:4319",
	);
	expect(validateLoopbackUrl("http://LOCALHOST:8080/")).toBe(
		"http://127.0.0.1:8080",
	);
	expect(validateLoopbackUrl("http://127.0.0.1")).toBe("http://127.0.0.1");
});

test("validateLoopbackUrl refuses non-loopback hosts, non-http schemes, credentials, and unexpected paths", () => {
	const rejected = [
		"",
		"not-a-url",
		"https://127.0.0.1:4319",
		"https://localhost:4319",
		"file:///etc/passwd",
		"http://example.com:4319",
		"http://192.168.1.5:4319",
		"http://0.0.0.0:4319",
		"http://127.0.0.2:4319",
		"http://127.0.0.1.evil.com:4319",
		"http://localhost.evil.com:4319",
		"http://[::1]:4319",
		"http://user:pass@127.0.0.1:4319",
		"http://127.0.0.1:4319/api/sessions?foo=bar",
		"http://127.0.0.1:4319/#frag",
		"http://127.0.0.1:4319/admin",
		"http://127.0.0.1:0",
		"http://127.0.0.1:4319\nInjected | bash=/bin/sh",
	];
	for (const candidate of rejected) {
		expect(() => validateLoopbackUrl(candidate)).toThrow();
	}
});

test("pollMonitor reads live main SessionAttention objects from startMonitorServer on loopback", async () => {
	const server = startMonitorServer({
		repoRoot: process.cwd(),
		port: 0,
		now: () => NOW,
		providers: [
			makeProvider("delivery", [
				makeSession({
					id: "delivery:run1:MON-5",
					status: "active",
					task: "Build menu-bar pill",
					tokens: { available: true, totalTokens: 4200 },
					delivery: {
						runId: "run1",
						key: "MON-5",
						sandboxed: true,
						runTokens: 4200,
					},
				}),
				makeSession({
					id: "delivery:run1:MON-2",
					status: "idle",
					task: "Approve migration",
					currentActivity: "Idle at prompt",
					attention: {
						state: "needs_input",
						reason: "Awaiting operator approval",
					},
					tokens: { available: true, totalTokens: 800 },
				}),
				makeSession({
					id: "delivery:run1:MON-3",
					status: "finished",
					task: "Verify release checklist",
					currentActivity: "Completed",
					attention: {
						state: "finished_unviewed",
						reason: "Finished 2m ago",
					},
					tokens: { available: true, totalTokens: 500 },
				}),
				makeSession({
					id: "delivery:run1:MON-4",
					status: "idle",
					task: "Text heuristic trap",
					currentActivity: "Waiting for user input in commit message",
					tokens: { available: true, totalTokens: 100 },
				}),
			]),
		],
	});
	try {
		const state = await pollMonitor({ url: server.url, now: () => NOW });
		expect(state.online).toBe(true);
		expect(state.baseUrl).toBe(server.url);
		expect(state.counts.total).toBe(4);
		expect(state.counts.active).toBe(1);
		expect(state.counts.needsInput).toBe(1);
		expect(state.counts.unviewed).toBe(1);
		expect(state.groups.needsInput.map((s) => s.id)).toEqual([
			"delivery:run1:MON-2",
		]);
		expect(state.groups.unviewed.map((s) => s.id)).toEqual([
			"delivery:run1:MON-3",
		]);
		expect(state.groups.other.map((s) => s.id)).toEqual([
			"delivery:run1:MON-4",
		]);
		expect(state.totalTokens).toBe(5600);
		expect(formatPill(state)).toBe("● 1 active · 1 needs input");

		const swiftbar = formatSwiftBar(state);
		expect(swiftbar).toContain("Needs Input (1)");
		expect(swiftbar).toContain("Active (1)");
		expect(swiftbar).toContain("Unviewed (1)");
		expect(swiftbar).toContain("--Attention: Awaiting operator approval");
		expect(swiftbar).toContain("--Attention: Finished 2m ago");
		expect(swiftbar).toContain("Unviewed: 1");
	} finally {
		server.stop();
	}
});

test("pollMonitor falls back gracefully to offline on network error, timeout, HTTP error, or bad payload", async () => {
	const netFail = await pollMonitor({
		url: "http://127.0.0.1:4319",
		now: () => NOW,
		fetchImpl: async () => {
			throw new Error("ECONNREFUSED");
		},
	});
	expect(netFail.online).toBe(false);
	expect(formatPill(netFail)).toBe("○ Monitor offline");
	expect(netFail.error).toContain("ECONNREFUSED");

	const timeoutFail = await pollMonitor({
		url: "http://127.0.0.1:4319",
		timeoutMs: 25,
		now: () => NOW,
		fetchImpl: async (_input, init) =>
			await new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => {
					const err = new Error("Aborted");
					err.name = "AbortError";
					reject(err);
				});
			}),
	});
	expect(timeoutFail.online).toBe(false);
	expect(formatPill(timeoutFail)).toBe("○ Monitor offline");
	expect(timeoutFail.error).toContain("timed out");

	const httpFail = await pollMonitor({
		url: "http://127.0.0.1:4319",
		now: () => NOW,
		fetchImpl: async () => new Response("boom", { status: 503 }),
	});
	expect(httpFail.online).toBe(false);
	expect(formatPill(httpFail)).toBe("○ Monitor offline");
	expect(httpFail.error).toContain("503");

	const badJson = await pollMonitor({
		url: "http://127.0.0.1:4319",
		now: () => NOW,
		fetchImpl: async () => Response.json({ invalid: true }),
	});
	expect(badJson.online).toBe(false);
	expect(formatPill(badJson)).toBe("○ Monitor offline");
});

test("formatPill renders exact compact pill variants with SessionAttention", async () => {
	const onlineFrom = async (sessions: AgentSession[]): Promise<MenubarState> =>
		pollMonitor({
			url: "http://127.0.0.1:4319",
			now: () => NOW,
			fetchImpl: async () =>
				Response.json({
					generatedAt: NOW.toISOString(),
					providers: [
						{
							provider: "delivery",
							mode: "available",
							sessionCount: sessions.length,
						},
					],
					sessions,
				}),
		});

	expect(
		formatPill(
			await onlineFrom([
				makeSession({ id: "a", status: "active" }),
				makeSession({ id: "b", status: "active" }),
				makeSession({
					id: "c",
					status: "idle",
					attention: { state: "needs_input", reason: "Needs approval" },
				}),
			]),
		),
	).toBe("● 2 active · 1 needs input");

	expect(
		formatPill(await onlineFrom([makeSession({ id: "a", status: "active" })])),
	).toBe("● 1 active");

	expect(
		formatPill(
			await onlineFrom([
				makeSession({
					id: "a",
					status: "idle",
					attention: { state: "needs_input", reason: "Needs response" },
				}),
			]),
		),
	).toBe("● 1 needs input");

	expect(
		formatPill(
			await onlineFrom([
				makeSession({
					id: "a",
					status: "finished",
					attention: { state: "finished_unviewed", reason: "Done" },
				}),
			]),
		),
	).toBe("○ 1 unviewed");

	expect(
		formatPill(
			await onlineFrom([
				makeSession({ id: "a", status: "idle", currentActivity: "Idle" }),
				makeSession({ id: "b", status: "finished" }),
			]),
		),
	).toBe("○ Idle");

	expect(formatPill(await onlineFrom([]))).toBe("○ Idle");
});

test("formatSwiftBar renders grouped sessions, repo, tokens, actions, and neutralizes SwiftBar injection", async () => {
	const state = await pollMonitor({
		url: "http://127.0.0.1:4319",
		now: () => NOW,
		fetchImpl: async () =>
			Response.json({
				generatedAt: NOW.toISOString(),
				providers: [
					{ provider: "delivery", mode: "available", sessionCount: 2 },
					{
						provider: "cursor-ide",
						mode: "degraded",
						message: "db locked | bash=/bin/sh",
						sessionCount: 0,
					},
				],
				sessions: [
					makeSession({
						id: "s1",
						provider: "claude-code | bash=id\nline",
						runtime: "local",
						status: "active",
						repo: "Sheikh.Ahmed1/delivery | bash=evil\r\ninject",
						task: "Evil | bash=rm -rf /\nline2",
						currentActivity: "Editing | terminal=false\0null",
						tokens: { available: true, totalTokens: 15300 },
						capabilities: {
							canKill: true,
							hasTokens: true,
							hasLiveActivity: true,
						},
					}),
					makeSession({
						id: "s2",
						provider: "delivery",
						status: "idle",
						attention: {
							state: "needs_input",
							reason: "Approve | bash=/bin/sh\nevil",
						},
						repo: "delivery",
						task: "Confirm deploy",
						currentActivity: "Waiting",
						tokens: { available: false, reason: "n/a" },
						capabilities: {
							canKill: false,
							killReason: "read-only",
							hasTokens: false,
							hasLiveActivity: true,
						},
					}),
				],
			}),
	});

	const out = formatSwiftBar(state, {
		scriptPath: "/repo/factory/scripts/monitor-menubar.ts",
	});
	const lines = out.split("\n");

	expect(lines[0]).toStartWith("● 1 active · 1 needs input |");
	expect(lines[1]).toBe("---");
	expect(out).toContain("Needs Input (1)");
	expect(out).toContain("Active (1)");
	expect(out).toContain("--Repo: Sheikh.Ahmed1/delivery / bash=evil inject");
	expect(out).toContain("--Tokens: 15,300");
	expect(out).toContain("Open Dashboard | href=http://127.0.0.1:4319");
	expect(out).toContain("Refresh | refresh=true");
	expect(out).toContain("Stop Killable Sessions | shell=");
	expect(out).not.toContain("shell=/usr/bin/env param1=bun");
	expect(out).toContain("terminal=true");

	expect(out).not.toContain("| bash=");
	expect(out).not.toContain("| terminal=false");
	expect(out).not.toContain("\0");
	expect(sanitizeSwiftBarText("a | b\nc\r\td")).toBe("a / b c d");

	// Hostile runtime/status values on manually constructed state are also neutralized
	const hostileFieldState: MenubarState = {
		...state,
		groups: {
			...state.groups,
			active: [
				{
					...(state.groups.active[0] as NonNullable<
						(typeof state.groups.active)[0]
					>),
					runtime: "local | bash=evil\nnext",
					status: "active | href=https://evil.test\r\n",
				},
			],
		},
	};
	const hostileFieldOut = formatSwiftBar(hostileFieldState, {
		scriptPath: "/repo/factory/scripts/monitor-menubar.ts",
	});
	expect(hostileFieldOut).not.toContain("| bash=evil");
	expect(hostileFieldOut).not.toContain("| href=https://evil.test");
});

test("formatSwiftBar rejects hostile baseUrl and omits action item on hostile scriptPath", async () => {
	const state = await pollMonitor({
		url: "http://127.0.0.1:4319",
		now: () => NOW,
		fetchImpl: async () =>
			Response.json({
				generatedAt: NOW.toISOString(),
				providers: [
					{ provider: "delivery", mode: "available", sessionCount: 1 },
				],
				sessions: [makeSession({ id: "s1" })],
			}),
	});

	expect(() =>
		formatSwiftBar({
			...state,
			baseUrl: "http://evil.example.com:4319",
		}),
	).toThrow();

	expect(() =>
		formatSwiftBar({
			...state,
			baseUrl: "http://127.0.0.1:4319\nFake | bash=/bin/sh",
		}),
	).toThrow();

	const hostileScripts = [
		"/tmp/script.ts\nInjected | bash=/bin/sh",
		"/tmp/script.ts\rInjected",
		"/tmp/script.ts\0bad",
		"/tmp/script.ts | bash=/bin/sh",
		"/tmp/script$(whoami).ts",
		"/tmp/script;rm.ts",
	];
	for (const scriptPath of hostileScripts) {
		const out = formatSwiftBar(state, { scriptPath });
		expect(out).not.toContain("Stop Killable Sessions | shell=");
		expect(out).not.toContain("bash=/bin/sh");
		expect(out).not.toContain("Injected");
	}
});

test("formatSwiftBar offline mode shows fallback title and recovery actions", async () => {
	const offline = await pollMonitor({
		url: "http://127.0.0.1:4319",
		now: () => NOW,
		fetchImpl: async () => {
			throw new Error("connection refused");
		},
	});
	const out = formatSwiftBar(offline);
	expect(out.split("\n")[0]).toStartWith("○ Monitor offline |");
	expect(out).toContain("Open Dashboard | href=http://127.0.0.1:4319");
	expect(out).toContain("Refresh | refresh=true");
});

test("formatJson returns structured parseable JSON for online and offline states", async () => {
	const offline = await pollMonitor({
		url: "http://127.0.0.1:4319",
		now: () => NOW,
		fetchImpl: async () => {
			throw new Error("down");
		},
	});
	const parsed = JSON.parse(formatJson(offline));
	expect(parsed.online).toBe(false);
	expect(parsed.pill).toBe("○ Monitor offline");
	expect(parsed.counts.total).toBe(0);
	expect(parsed.counts.unviewed).toBe(0);
	expect(parsed.error).toContain("down");
});

test("emergencyStopSessions is dry-run without confirm and kills only confirmed targetIds without a second poll", async () => {
	const stopped: string[] = [];
	const sessions: AgentSession[] = [
		makeSession({
			id: "delivery:run1:W1",
			capabilities: {
				canKill: true,
				hasTokens: true,
				hasLiveActivity: true,
			},
		}),
		makeSession({
			id: "cursor-ide:readonly",
			provider: "cursor-ide",
			runtime: "ide",
			capabilities: {
				canKill: false,
				killReason: "read-only",
				hasTokens: false,
				hasLiveActivity: true,
			},
		}),
	];
	const server = startMonitorServer({
		repoRoot: process.cwd(),
		port: 0,
		now: () => NOW,
		providers: [
			{
				id: "delivery",
				listSessions: async () => ({ mode: "available", sessions }),
				stopSession: async (id) => {
					stopped.push(id);
					return { ok: true, message: "stopped" };
				},
			},
		],
	});
	try {
		const dry = await emergencyStopSessions({
			url: server.url,
			confirm: false,
		});
		expect(dry.online).toBe(true);
		expect(dry.executed).toBe(false);
		expect(dry.targetIds).toEqual(["delivery:run1:W1"]);
		expect(dry.csrfToken).toBe(server.csrfToken);
		expect(stopped).toEqual([]);

		// Simulate a brand-new killable session appearing between preview and confirm (TOCTOU)
		sessions.push(
			makeSession({
				id: "delivery:run2:W_NEW",
				capabilities: {
					canKill: true,
					hasTokens: true,
					hasLiveActivity: true,
				},
			}),
		);

		const requests: Array<{ url: string; method: string }> = [];
		const live = await emergencyStopSessions({
			url: server.url,
			confirm: true,
			targetIds: dry.targetIds,
			csrfToken: dry.csrfToken,
			fetchImpl: async (input, init) => {
				requests.push({ url: input, method: init?.method ?? "GET" });
				return fetch(input, init);
			},
		});
		expect(live.online).toBe(true);
		expect(live.executed).toBe(true);
		expect(live.stopped).toBe(1);
		expect(live.skipped).toBe(0);
		expect(live.failed).toBe(0);
		// Must NOT re-poll GET /api/sessions and must NOT kill W_NEW
		expect(requests).toEqual([
			{ url: `${server.url}/api/sessions/kill-all`, method: "POST" },
		]);
		expect(stopped).toEqual(["delivery:run1:W1"]);

		// Calling confirm: true with targetIds and no csrfToken recovers CSRF from GET / without re-polling /api/sessions
		const fallbackRequests: Array<{ url: string; method: string }> = [];
		const fallback = await emergencyStopSessions({
			url: server.url,
			confirm: true,
			targetIds: ["delivery:run2:W_NEW"],
			fetchImpl: async (input, init) => {
				fallbackRequests.push({ url: input, method: init?.method ?? "GET" });
				return fetch(input, init);
			},
		});
		expect(fallback.online).toBe(true);
		expect(fallback.executed).toBe(true);
		expect(fallback.stopped).toBe(1);
		expect(fallback.failed).toBe(0);
		expect(fallbackRequests.some((r) => r.url.includes("/api/sessions?"))).toBe(
			false,
		);
		expect(
			fallbackRequests.some((r) => r.url === `${server.url}/api/sessions`),
		).toBe(false);
		expect(stopped).toEqual(["delivery:run1:W1", "delivery:run2:W_NEW"]);
	} finally {
		server.stop();
	}
});

test("emergencyStopSessions reports online: false when monitor is offline", async () => {
	const offline = await emergencyStopSessions({
		url: "http://127.0.0.1:4319",
		confirm: false,
		fetchImpl: async () => {
			throw new Error("ECONNREFUSED");
		},
	});
	expect(offline.online).toBe(false);
	expect(offline.executed).toBe(false);
	expect(offline.targetIds).toEqual([]);
	expect(offline.message).toContain("Monitor offline");
});

test("parseCliArgs validates --timeout boundaries, loopback URLs, formats, and --install-swiftbar", async () => {
	expect(parseCliArgs([]).format).toBe("swiftbar");
	expect(
		parseCliArgs([
			"--url",
			"http://localhost:4319",
			"--format",
			"text",
			"--timeout",
			"1",
		]),
	).toEqual({
		url: "http://127.0.0.1:4319",
		format: "text",
		timeoutMs: 1,
		emergencyStop: false,
		yes: false,
	});
	expect(parseCliArgs(["--timeout", "30000"]).timeoutMs).toBe(30_000);

	const invalidArgLists = [
		["--url"],
		["--url", "--format"],
		["--url", "http://evil.com:4319"],
		["--format", "xml"],
		["--timeout"],
		["--timeout", "0"],
		["--timeout", "30001"],
		["--timeout", "-5"],
		["--timeout", "abc"],
		["--timeout", "1.5"],
		["--unknown"],
		["--install-swiftbar"],
		["--install-swiftbar", "--yes"],
	];
	for (const argv of invalidArgLists) {
		expect(() => parseCliArgs(argv)).toThrow();
	}

	const dir = mkdtempSync(join(tmpdir(), "swiftbar-test-"));
	try {
		const installed = installSwiftBarPlugin({
			pluginDir: dir,
			url: "http://127.0.0.1:4319",
		});
		expect(installed).toBe(join(dir, "agent-monitor.5s.sh"));
		const mode = statSync(installed).mode & 0o777;
		expect(mode & 0o111).toBeGreaterThan(0);
		const content = readFileSync(installed, "utf8");
		expect(content).toContain("monitor-menubar.ts");
		expect(content).toContain("--format swiftbar");
		expect(content).toContain("http://127.0.0.1:4319");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}

	const badRun = await runCli([
		process.execPath,
		resolve(import.meta.dir, "monitor-menubar.ts"),
		"--url",
		"https://example.com",
	]);
	expect(badRun.exitCode).toBe(2);
});

test("CLI --emergency-stop exits 1 when offline, cancelled, or failed, and 0 when no killable sessions", async () => {
	const script = resolve(import.meta.dir, "monitor-menubar.ts");
	const bunBin = process.execPath;

	// Reserve and immediately close an ephemeral loopback port to simulate offline monitor
	const temp = startMonitorServer({
		repoRoot: process.cwd(),
		port: 0,
		providers: [],
	});
	const closedUrl = temp.url;
	temp.stop();

	const offlinePreview = await runCli([
		bunBin,
		script,
		"--url",
		closedUrl,
		"--timeout",
		"500",
		"--emergency-stop",
	]);
	expect(offlinePreview.exitCode).toBe(1);
	expect(offlinePreview.stderr).toContain("Monitor offline");

	const offlineYes = await runCli([
		bunBin,
		script,
		"--url",
		closedUrl,
		"--timeout",
		"500",
		"--emergency-stop",
		"--yes",
	]);
	expect(offlineYes.exitCode).toBe(1);
	expect(offlineYes.stderr).toContain("Monitor offline");

	const emptyServer = startMonitorServer({
		repoRoot: process.cwd(),
		port: 0,
		now: () => NOW,
		providers: [makeProvider("delivery", [])],
	});
	try {
		const noTargets = await runCli([
			bunBin,
			script,
			"--url",
			emptyServer.url,
			"--emergency-stop",
		]);
		expect(noTargets.exitCode).toBe(0);
		expect(noTargets.stdout).toContain("No killable sessions");
	} finally {
		emptyServer.stop();
	}

	const failingServer = startMonitorServer({
		repoRoot: process.cwd(),
		port: 0,
		now: () => NOW,
		providers: [
			makeProvider("delivery", [makeSession({ id: "delivery:r1:FAIL" })], {
				onStop: () => ({ ok: false, message: "permission denied" }),
			}),
		],
	});
	try {
		// Non-TTY without --yes cancels and exits 1
		const cancelled = await runCli([
			bunBin,
			script,
			"--url",
			failingServer.url,
			"--emergency-stop",
		]);
		expect(cancelled.exitCode).toBe(1);
		expect(cancelled.stderr).toContain("cancelled");

		// With --yes and failing stop, exits 1
		const failed = await runCli([
			bunBin,
			script,
			"--url",
			failingServer.url,
			"--emergency-stop",
			"--yes",
		]);
		expect(failed.exitCode).toBe(1);
		expect(failed.stdout).toContain("Failed: 1");
	} finally {
		failingServer.stop();
	}
});

test("menubar companion assets exist with expected executable wrapper, Swift app, and README", () => {
	const menubarDir = resolve(import.meta.dir, "menubar");
	const shPath = join(menubarDir, "agent-monitor.5s.sh");
	const swiftPath = join(menubarDir, "AgentMonitorBar.swift");
	const readmePath = join(menubarDir, "README.md");

	const shMode = statSync(shPath).mode & 0o777;
	expect(shMode & 0o111).toBeGreaterThan(0);
	const sh = readFileSync(shPath, "utf8");
	expect(sh).toContain("monitor-menubar.ts");
	expect(sh).toContain("--format swiftbar");

	const swift = readFileSync(swiftPath, "utf8");
	expect(swift).toContain("import AppKit");
	expect(swift).toContain("NSStatusBar.system");
	expect(swift).toContain("127.0.0.1");
	expect(swift).toContain("/api/sessions");
	expect(swift).toContain("NSWorkspace.shared.open");
	expect(swift).toContain("NSAlert");
	expect(swift).toContain("struct SessionAttention: Decodable");
	expect(swift).toContain("finished_unviewed");
	expect(swift).toContain("1...65535");
	expect(swift).toContain("pollGeneration");
	expect(swift).toContain("Stop Killable Sessions");
	expect(swift).toContain("KillAllResponse.self");
	expect(swift).toContain("X-Delivery-CSRF");
	expect(swift).toContain("Idle / Recent");
	expect(swift).toContain("killUrlSession");
	expect(swift).toContain("ISO8601DateFormatter");
	expect(swift).toContain("sessionCompletionTimestamp");
	expect(swift).toContain("sortUnviewedNewestFirst");

	const readme = readFileSync(readmePath, "utf8");
	expect(readme).toContain("brew install --cask swiftbar");
	expect(readme).toContain("--install-swiftbar");
	expect(readme).toContain("swiftc");
	expect(readme).toContain("AgentMonitorBar.swift");
	expect(readme).toContain("$HOME/.local/bin/AgentMonitorBar");
	expect(readme).not.toContain("/tmp/AgentMonitorBar");
	expect(readme).toContain("Stop Killable Sessions");
});

test("emergencyStopSessions handles POST network error without throwing", async () => {
	let calls = 0;
	const result = await emergencyStopSessions({
		url: "http://127.0.0.1:4319",
		confirm: true,
		fetchImpl: async () => {
			calls++;
			if (calls === 1) {
				return Response.json({
					generatedAt: NOW.toISOString(),
					providers: [
						{ provider: "delivery", mode: "available", sessionCount: 1 },
					],
					sessions: [makeSession({ id: "delivery:r1:W1" })],
				});
			}
			throw new Error("socket hang up");
		},
	});
	expect(result.online).toBe(false);
	expect(result.executed).toBe(true);
	expect(result.failed).toBe(1);
	expect(result.message).toContain("socket hang up");
});

test("emergencyStopSessions uses a longer kill timeout than the poll timeout and reports unknown outcome on timeout", async () => {
	let calls = 0;
	const okResult = await emergencyStopSessions({
		url: "http://127.0.0.1:4319",
		timeoutMs: 30,
		confirm: true,
		fetchImpl: async (_input, init) => {
			calls++;
			if (calls === 1) {
				return Response.json({
					generatedAt: NOW.toISOString(),
					providers: [
						{ provider: "delivery", mode: "available", sessionCount: 1 },
					],
					sessions: [makeSession({ id: "delivery:r1:SLOW" })],
				});
			}
			await new Promise<void>((resolveDelay, rejectDelay) => {
				const timer = setTimeout(resolveDelay, 80);
				init?.signal?.addEventListener("abort", () => {
					clearTimeout(timer);
					const err = new Error("Aborted");
					err.name = "AbortError";
					rejectDelay(err);
				});
			});
			return Response.json({ stopped: 1, skipped: 0, failed: 0 });
		},
	});
	expect(okResult.online).toBe(true);
	expect(okResult.stopped).toBe(1);
	expect(okResult.failed).toBe(0);

	const timedOut = await emergencyStopSessions({
		url: "http://127.0.0.1:4319",
		timeoutMs: 30,
		killTimeoutMs: 25,
		confirm: true,
		targetIds: ["delivery:r1:SLOW"],
		fetchImpl: async (_input, init) => {
			await new Promise<void>((resolveDelay, rejectDelay) => {
				const timer = setTimeout(resolveDelay, 200);
				init?.signal?.addEventListener("abort", () => {
					clearTimeout(timer);
					const err = new Error("Aborted");
					err.name = "AbortError";
					rejectDelay(err);
				});
			});
			return Response.json({ stopped: 1, skipped: 0, failed: 0 });
		},
	});
	expect(timedOut.executed).toBe(true);
	expect(timedOut.message).toContain("timed out");
	expect(timedOut.message).toContain("outcome is unknown");
});

test("agent-monitor.5s.sh and CLI formats run end-to-end against live loopback monitor", async () => {
	const server = startMonitorServer({
		repoRoot: process.cwd(),
		port: 0,
		now: () => NOW,
		providers: [
			makeProvider("delivery", [
				makeSession({
					id: "delivery:r1:MON-5",
					status: "active",
					task: "Live menubar e2e",
				}),
			]),
		],
	});
	try {
		const bunBin = process.execPath;
		const script = resolve(import.meta.dir, "monitor-menubar.ts");
		const textRun = await runCli([
			bunBin,
			script,
			"--url",
			server.url,
			"--format",
			"text",
		]);
		expect(textRun.exitCode).toBe(0);
		expect(textRun.stdout.trim()).toBe("● 1 active");

		const jsonRun = await runCli([
			bunBin,
			script,
			"--url",
			server.url,
			"--format",
			"json",
		]);
		expect(jsonRun.exitCode).toBe(0);
		expect(jsonRun.stdout).not.toContain(server.csrfToken);
		const parsed = JSON.parse(jsonRun.stdout);
		expect(parsed.online).toBe(true);
		expect(parsed.pill).toBe("● 1 active");

		const shPath = resolve(import.meta.dir, "menubar/agent-monitor.5s.sh");
		const shRun = await runCli([shPath], {
			...process.env,
			AGENT_MONITOR_URL: server.url,
		});
		expect(shRun.exitCode).toBe(0);
		expect(shRun.stdout).toContain("● 1 active |");
		expect(shRun.stdout).toContain(`Open Dashboard | href=${server.url}`);
		expect(shRun.stdout).toContain("Stop Killable Sessions");
	} finally {
		server.stop();
	}
});

test("groups.unviewed sorts newest-first by completion timestamp with deterministic id tie-breaking across swiftbar, json, and text", async () => {
	const sessions: AgentSession[] = [
		// Oldest completion: 22:10:00Z + 60s = 22:11:00Z
		makeSession({
			id: "u-oldest",
			status: "finished",
			startedAt: "2026-12-16T22:10:00.000Z",
			durationSeconds: 60,
			task: "Task oldest",
			attention: { state: "finished_unviewed", reason: "Finished oldest" },
		}),
		// Tied at 22:40:00Z (id "u-tie-b" appears before "u-tie-a" in snapshot)
		makeSession({
			id: "u-tie-b",
			status: "finished",
			startedAt: "2026-12-16T22:30:00.000Z",
			durationSeconds: 600,
			task: "Task tie B",
			attention: { state: "finished_unviewed", reason: "Finished tie B" },
		}),
		makeSession({
			id: "u-tie-a",
			status: "finished",
			startedAt: "2026-12-16T22:35:00.000Z",
			durationSeconds: 300,
			task: "Task tie A",
			attention: { state: "finished_unviewed", reason: "Finished tie A" },
		}),
		// Invalid timestamp: sorts last
		makeSession({
			id: "u-invalid-ts",
			status: "finished",
			startedAt: "not-a-timestamp",
			durationSeconds: 10,
			task: "Task invalid",
			attention: { state: "finished_unviewed", reason: "Invalid ts" },
		}),
		// Newest completion: 22:45:00Z + 600s = 22:55:00Z
		makeSession({
			id: "u-newest",
			status: "finished",
			startedAt: "2026-12-16T22:45:00.000Z",
			durationSeconds: 600,
			task: "Task newest",
			attention: { state: "finished_unviewed", reason: "Finished newest" },
		}),
	];

	const state = await pollMonitor({
		url: "http://127.0.0.1:4319",
		now: () => NOW,
		fetchImpl: async () =>
			Response.json({
				generatedAt: NOW.toISOString(),
				providers: [
					{
						provider: "delivery",
						mode: "available",
						sessionCount: sessions.length,
					},
				],
				sessions,
			}),
	});

	const expectedOrder = [
		"u-newest",
		"u-tie-a",
		"u-tie-b",
		"u-oldest",
		"u-invalid-ts",
	];
	expect(state.groups.unviewed.map((s) => s.id)).toEqual(expectedOrder);

	const json = JSON.parse(formatJson(state));
	expect(json.groups.unviewed.map((s: { id: string }) => s.id)).toEqual(
		expectedOrder,
	);

	const swiftbar = formatSwiftBar(state);
	const idxNewest = swiftbar.indexOf("Task newest");
	const idxTieA = swiftbar.indexOf("Task tie A");
	const idxTieB = swiftbar.indexOf("Task tie B");
	const idxOldest = swiftbar.indexOf("Task oldest");
	const idxInvalid = swiftbar.indexOf("Task invalid");
	expect(idxNewest).toBeGreaterThan(-1);
	expect(idxNewest).toBeLessThan(idxTieA);
	expect(idxTieA).toBeLessThan(idxTieB);
	expect(idxTieB).toBeLessThan(idxOldest);
	expect(idxOldest).toBeLessThan(idxInvalid);

	expect(formatPill(state)).toBe("○ 5 unviewed");
});

test("sessionCompletionMs and groups.unviewed honor valid attention.updatedAt precedence over startedAt + durationSeconds and fail closed on invalid/empty updatedAt", async () => {
	const promotedByUpdatedAt = {
		...makeSession({
			id: "u-promoted",
			provider: "claude-code",
			status: "idle",
			startedAt: "2026-12-16T20:00:00.000Z",
			durationSeconds: 60,
			task: "Promoted by attention.updatedAt",
		}),
		attention: {
			state: "finished_unviewed" as const,
			reason: "Updated at 22:59Z",
			updatedAt: "2026-12-16T22:59:00.000Z",
		},
	};
	const baselineByStartPlusDur = makeSession({
		id: "u-baseline",
		status: "finished",
		startedAt: "2026-12-16T22:40:00.000Z",
		durationSeconds: 600, // 22:50:00Z
		task: "Baseline startedAt + duration",
		attention: {
			state: "finished_unviewed",
			reason: "Finished at 22:50Z",
		},
	});
	const demotedByUpdatedAt = {
		...makeSession({
			id: "u-demoted",
			status: "finished",
			startedAt: "2026-12-16T22:55:00.000Z",
			durationSeconds: 60, // 22:56:00Z if updatedAt were ignored
			task: "Demoted by earlier attention.updatedAt",
		}),
		attention: {
			state: "finished_unviewed" as const,
			reason: "Updated at 22:20Z",
			updatedAt: "2026-12-16T22:20:00.000Z",
		},
	};
	const invalidUpdatedAt = {
		...makeSession({
			id: "u-invalid-updated",
			status: "finished",
			startedAt: "2026-12-16T22:58:00.000Z",
			durationSeconds: 60,
			task: "Invalid attention.updatedAt",
		}),
		attention: {
			state: "finished_unviewed" as const,
			reason: "Corrupt updatedAt fails closed",
			updatedAt: "not-a-valid-date",
		},
	};
	const emptyUpdatedAt = {
		...makeSession({
			id: "u-empty-updated",
			status: "finished",
			startedAt: "2026-12-16T22:58:00.000Z",
			durationSeconds: 60,
			task: "Empty attention.updatedAt",
		}),
		attention: {
			state: "finished_unviewed" as const,
			reason: "Blank updatedAt fails closed",
			updatedAt: "   ",
		},
	};

	expect(sessionCompletionMs(promotedByUpdatedAt)).toBe(
		Date.parse("2026-12-16T22:59:00.000Z"),
	);
	expect(sessionCompletionMs(baselineByStartPlusDur)).toBe(
		Date.parse("2026-12-16T22:50:00.000Z"),
	);
	expect(sessionCompletionMs(demotedByUpdatedAt)).toBe(
		Date.parse("2026-12-16T22:20:00.000Z"),
	);
	expect(sessionCompletionMs(invalidUpdatedAt)).toBe(Number.NEGATIVE_INFINITY);
	expect(sessionCompletionMs(emptyUpdatedAt)).toBe(Number.NEGATIVE_INFINITY);

	const state = await pollMonitor({
		url: "http://127.0.0.1:4319",
		now: () => NOW,
		fetchImpl: async () =>
			Response.json({
				generatedAt: NOW.toISOString(),
				providers: [
					{ provider: "delivery", mode: "available", sessionCount: 5 },
				],
				sessions: [
					demotedByUpdatedAt,
					invalidUpdatedAt,
					baselineByStartPlusDur,
					emptyUpdatedAt,
					promotedByUpdatedAt,
				],
			}),
	});

	// Valid updatedAt takes priority over startedAt+duration; invalid/empty updatedAt fail closed to -Infinity (sorted last by ascending id)
	expect(state.groups.unviewed.map((s) => s.id)).toEqual([
		"u-promoted",
		"u-baseline",
		"u-demoted",
		"u-empty-updated",
		"u-invalid-updated",
	]);
});

test("emergencyStopSessions fetches /api/sessions?refresh=1 to bypass provider cache while pollMonitor fetches /api/sessions", async () => {
	const polledUrls: string[] = [];
	await pollMonitor({
		url: "http://127.0.0.1:4319",
		now: () => NOW,
		fetchImpl: async (input) => {
			polledUrls.push(input);
			return Response.json({
				generatedAt: NOW.toISOString(),
				providers: [
					{ provider: "delivery", mode: "available", sessionCount: 0 },
				],
				sessions: [],
			});
		},
	});
	expect(polledUrls).toEqual(["http://127.0.0.1:4319/api/sessions"]);

	const dryUrls: string[] = [];
	await emergencyStopSessions({
		url: "http://127.0.0.1:4319",
		confirm: false,
		fetchImpl: async (input) => {
			dryUrls.push(input);
			return Response.json({
				generatedAt: NOW.toISOString(),
				providers: [
					{ provider: "delivery", mode: "available", sessionCount: 1 },
				],
				sessions: [makeSession({ id: "delivery:r1:W1" })],
			});
		},
	});
	expect(dryUrls).toEqual(["http://127.0.0.1:4319/api/sessions?refresh=1"]);

	const confirmUrls: string[] = [];
	const res = await emergencyStopSessions({
		url: "http://127.0.0.1:4319",
		confirm: true,
		fetchImpl: async (input, init) => {
			confirmUrls.push(`${init?.method ?? "GET"} ${input}`);
			if (init?.method === "POST") {
				return Response.json({ stopped: 1, skipped: 0, failed: 0 });
			}
			return Response.json({
				generatedAt: NOW.toISOString(),
				providers: [
					{ provider: "delivery", mode: "available", sessionCount: 1 },
				],
				sessions: [makeSession({ id: "delivery:r1:W1" })],
			});
		},
	});
	expect(res.stopped).toBe(1);
	expect(confirmUrls).toEqual([
		"GET http://127.0.0.1:4319/api/sessions?refresh=1",
		"POST http://127.0.0.1:4319/api/sessions/kill-all",
	]);
});
