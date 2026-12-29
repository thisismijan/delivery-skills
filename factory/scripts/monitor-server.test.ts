import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCursorCloudProvider } from "./cursor-cloud-provider";
import {
	CURSOR_IDE_KILL_REASON,
	createCursorIdeProvider,
} from "./cursor-ide-provider";
import { createDeliveryWorkerProvider } from "./delivery-worker-provider";
import { CollisionReport } from "./monitor-collisions";
import { CostSummary, SessionCostTelemetry } from "./monitor-cost";
import {
	DEFAULT_GUARDRAILS_CONFIG,
	GuardrailsConfig,
} from "./monitor-guardrails";
import {
	OpenSessionResult,
	SessionPeek,
	type SessionPeek as SessionPeekType,
} from "./monitor-peek";
import {
	type MonitorServerHandle,
	defaultProviders,
	startMonitorServer,
} from "./monitor-server";
import { TimelineReport } from "./monitor-timeline";
import {
	type AgentSession,
	MonitorSnapshot,
	type SessionProvider,
} from "./monitor-types";

const dirs: string[] = [];
const handles: MonitorServerHandle[] = [];

afterEach(() => {
	for (const handle of handles.splice(0)) handle.stop();
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const NOW = new Date("2026-10-29T12:00:00.000Z");

function tempRepo(): string {
	const dir = mkdtempSync(join(tmpdir(), "monitor-server-"));
	dirs.push(dir);
	return dir;
}

function session(id: string, over: Partial<AgentSession> = {}): AgentSession {
	return {
		id,
		provider: "fake",
		runtime: "local",
		status: "active",
		startedAt: "2026-10-29T11:00:00.000Z",
		durationSeconds: 3600,
		task: "task",
		currentActivity: "working",
		tokens: { available: false, reason: "none" },
		capabilities: { canKill: false, hasTokens: false, hasLiveActivity: true },
		...over,
	};
}

function fakeProvider(
	id: string,
	sessions: AgentSession[],
	mode: "available" | "absent" | "failed" = "available",
	message?: string,
): SessionProvider {
	return {
		id,
		listSessions: async () => ({
			mode,
			sessions,
			...(message === undefined ? {} : { message }),
		}),
	};
}

function start(providers: SessionProvider[]): MonitorServerHandle {
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	const handle = startMonitorServer({
		repoRoot,
		stateRoot,
		guardrailsPath: join(stateRoot, "monitor-guardrails.json"),
		providers,
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);
	return handle;
}

function rawGet(
	port: number,
	path: string,
	host: string,
): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		const req = request(
			{ host: "127.0.0.1", port, path, method: "GET", headers: { Host: host } },
			(res) => {
				let body = "";
				res.setEncoding("utf8");
				res.on("data", (chunk) => {
					body += chunk;
				});
				res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
			},
		);
		req.on("error", reject);
		req.end();
	});
}

test("the server binds 127.0.0.1 on an ephemeral port and reports its url", () => {
	const handle = start([]);
	expect(handle.hostname).toBe("127.0.0.1");
	expect(handle.port).toBeGreaterThan(0);
	expect(handle.url).toBe(`http://127.0.0.1:${handle.port}`);
});

test("GET / serves the dashboard HTML with CSP, nosniff and the monitor controls", async () => {
	const handle = start([]);
	const response = await fetch(`${handle.url}/`);
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
	expect(response.headers.get("content-security-policy")).toBe(
		"default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
	);
	expect(response.headers.get("x-content-type-options")).toBe("nosniff");
	const html = await response.text();
	expect(html).toContain("/api/sessions");
	expect(html).not.toContain('"cap "');
	expect(html).not.toContain(".cap{");
	expect(html).not.toContain("hasTokens");
	expect(html).not.toContain("hasLiveActivity");
	const headerMatch = /<header class="topbar">([\s\S]*?)<\/header>/.exec(html);
	expect(headerMatch).not.toBeNull();
	expect(headerMatch?.[1]).not.toContain("view-cards");
	expect(headerMatch?.[1]).not.toContain("view-timeline");
	const sessionsPanelMatch =
		/<div id="panel-sessions"[\s\S]*?(?=<div id="panel-runs")/.exec(html);
	expect(sessionsPanelMatch).not.toBeNull();
	expect(sessionsPanelMatch?.[0]).toContain('id="view-cards"');
	expect(sessionsPanelMatch?.[0]).toContain('id="view-timeline"');
	expect(html).toContain('id="provider-strip"');
	expect(html).toContain("aria-pressed");
	expect(html).toContain("Unavailable");
	expect(html).toContain("textContent");
	expect(html).not.toContain("innerHTML");
	for (const filter of ["provider", "runtime", "runId"]) {
		expect(html).toContain(filter);
	}
	expect(html.toLowerCase()).toContain("refresh");
});

test("GET /api/sessions returns a snapshot matching the schema with provider statuses", async () => {
	const handle = start([
		fakeProvider("fake", [
			session("fake:1", {
				tokens: { available: true, totalTokens: 9 },
				capabilities: {
					canKill: false,
					hasTokens: true,
					hasLiveActivity: true,
				},
			}),
		]),
		fakeProvider("gone", [], "absent", "not installed"),
	]);
	const response = await fetch(`${handle.url}/api/sessions`);
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toContain("application/json");
	expect(response.headers.get("cache-control")).toBe("no-store");
	const parsed = MonitorSnapshot.parse(await response.json());
	expect(parsed.generatedAt).toBe(NOW.toISOString());
	expect(parsed.sessions.map((s) => s.id)).toEqual(["fake:1"]);
	expect(parsed.providers).toEqual([
		{ provider: "fake", mode: "available", sessionCount: 1 },
		{
			provider: "gone",
			mode: "absent",
			message: "not installed",
			sessionCount: 0,
		},
	]);
});

test("query filters narrow sessions while preserving the full provider status list", async () => {
	const handle = start([
		fakeProvider("fake", [
			session("fake:1", {
				delivery: { runId: "r1", key: "WORK-1", sandboxed: false },
			}),
			session("fake:2", {
				delivery: { runId: "r2", key: "WORK-2", sandboxed: false },
			}),
		]),
		fakeProvider("cloudy", [
			session("cloudy:1", { provider: "cloudy", runtime: "cloud" }),
		]),
	]);
	const get = async (query: string) =>
		MonitorSnapshot.parse(
			await (await fetch(`${handle.url}/api/sessions${query}`)).json(),
		);

	const byRun = await get("?provider=fake&runId=r2");
	expect(byRun.sessions.map((s) => s.id)).toEqual(["fake:2"]);
	expect(byRun.providers.map((p) => p.provider)).toEqual(["fake", "cloudy"]);
	expect(byRun.providers.map((p) => p.sessionCount)).toEqual([2, 1]);

	const byRuntime = await get("?runtime=cloud");
	expect(byRuntime.sessions.map((s) => s.id)).toEqual(["cloudy:1"]);
	expect(byRuntime.providers).toHaveLength(2);

	const none = await get("?provider=nope");
	expect(none.sessions).toEqual([]);
	expect(none.providers).toHaveLength(2);
});

test("the default delivery provider serves workers from the state root", async () => {
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	mkdirSync(join(stateRoot, "workers", "run1"), { recursive: true });
	writeFileSync(
		join(stateRoot, "workers", "run1", "dispatch.json"),
		JSON.stringify({
			workers: [
				{
					key: "WORK-1",
					dispatchedAt: new Date(NOW.getTime() - 60_000).toISOString(),
				},
			],
		}),
	);
	const savedKey = process.env.CURSOR_API_KEY;
	// biome-ignore lint/performance/noDelete: unset env var must be truly absent
	delete process.env.CURSOR_API_KEY;
	let snapshot: MonitorSnapshot;
	try {
		const handle = startMonitorServer({ repoRoot, port: 0, now: () => NOW });
		handles.push(handle);
		snapshot = MonitorSnapshot.parse(
			await (await fetch(`${handle.url}/api/sessions?runId=run1`)).json(),
		);
	} finally {
		if (savedKey !== undefined) process.env.CURSOR_API_KEY = savedKey;
	}
	expect(snapshot.sessions.map((s) => s.id)).toEqual(["delivery:run1:WORK-1"]);
	expect(snapshot.providers.map((p) => p.provider)).toEqual([
		"delivery",
		"cursor-cloud",
		"claude-code",
		"claude-desktop",
		"codex-cli",
		"cursor-cli",
		"cursor-ide",
	]);
	expect(defaultProviders({ repoRoot }).map((p) => p.id)).toEqual([
		"delivery",
		"cursor-cloud",
		"claude-code",
		"claude-desktop",
		"codex-cli",
		"cursor-cli",
		"cursor-ide",
	]);
	expect(createDeliveryWorkerProvider({ repoRoot, env: {} }).id).toBe(
		"delivery",
	);
});

test("unknown routes return 404 JSON", async () => {
	const handle = start([]);
	const response = await fetch(`${handle.url}/nope`);
	expect(response.status).toBe(404);
	expect(response.headers.get("content-type")).toContain("application/json");
	await response.json();
});

test("binding any host other than 127.0.0.1 is refused synchronously", () => {
	for (const host of ["localhost", "0.0.0.0", "::1", "192.168.1.5", ""]) {
		expect(() =>
			startMonitorServer({
				repoRoot: tempRepo(),
				providers: [],
				host,
				port: 0,
			}),
		).toThrow(/127\.0\.0\.1|loopback/i);
	}
});

test("requests whose Host header is not 127.0.0.1 are rejected with 403", async () => {
	const handle = start([fakeProvider("fake", [session("fake:1")])]);
	for (const host of [
		"evil.example",
		"localhost",
		`localhost:${handle.port}`,
		"127.0.0.1.evil.example",
		"127.0.0.1:abc",
		"127.0.0.1:",
		"0.0.0.0",
	]) {
		for (const path of ["/", "/api/sessions"]) {
			const res = await rawGet(handle.port, path, host);
			expect(res.status).toBe(403);
			expect(res.body).not.toContain("fake:1");
		}
	}
});

test("loopback Host headers with and without a port are accepted", async () => {
	const handle = start([fakeProvider("fake", [session("fake:1")])]);
	for (const host of ["127.0.0.1", `127.0.0.1:${handle.port}`]) {
		const res = await rawGet(handle.port, "/api/sessions", host);
		expect(res.status).toBe(200);
		expect(JSON.parse(res.body).sessions[0].id).toBe("fake:1");
	}
});

test("unknown runtime query filter returns 400 JSON", async () => {
	const handle = start([fakeProvider("fake", [session("fake:1")])]);
	const response = await fetch(`${handle.url}/api/sessions?runtime=bogus`);
	expect(response.status).toBe(400);
	expect(response.headers.get("content-type")).toContain("application/json");
	expect(await response.json()).toEqual({ error: "Unknown runtime filter" });
});

test("dashboard refresh guards against out-of-order responses with sequence check and abort", async () => {
	const handle = start([]);
	const html = await (await fetch(`${handle.url}/`)).text();
	expect(html).toContain("AbortController");
	expect(html).toContain("reqId !== state.reqId");
	expect(html).not.toContain("setInterval");
	expect(html).toContain("AUTO_REFRESH_INTERVAL_MS = 10000");
	expect(html).toContain("visibilitychange");
});

test("CLI rejects missing flag values, empty port, and unknown flags with exit code 2", () => {
	const script = join(import.meta.dir, "monitor-server.ts");
	for (const args of [
		["--state-root", "--port", "8080"],
		["--port", ""],
		["--unknown-flag"],
	]) {
		const proc = Bun.spawnSync(["bun", script, ...args], {
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(proc.exitCode).toBe(2);
		expect(proc.stderr.toString()).toContain("usage:");
	}
});

function killable(id: string, over: Partial<AgentSession> = {}): AgentSession {
	return session(id, {
		task: `task ${id}`,
		capabilities: { canKill: true, hasTokens: false, hasLiveActivity: true },
		...over,
	});
}

function stoppable(
	id: string,
	sessions: AgentSession[],
	stops: string[],
	reply: (sessionId: string) => { ok: boolean; message: string } = () => ({
		ok: true,
		message: "stopped",
	}),
): SessionProvider {
	return {
		...fakeProvider(id, sessions),
		stopSession: async (sessionId) => {
			stops.push(sessionId);
			return reply(sessionId);
		},
	};
}

const post = (
	handle: MonitorServerHandle,
	path: string,
	body: unknown,
	headers?: Record<string, string>,
) =>
	fetch(`${handle.url}${path}`, {
		method: "POST",
		headers: headers ?? {
			"Content-Type": "application/json",
			Origin: handle.url,
			"X-Delivery-CSRF": handle.csrfToken,
		},
		body: typeof body === "string" ? body : JSON.stringify(body),
	});

test("POST /api/sessions/:id/kill stops only that session and decodes the id", async () => {
	const stops: string[] = [];
	const handle = start([
		stoppable(
			"fake",
			[killable("fake:a b"), killable("fake:2"), session("fake:ro")],
			stops,
		),
	]);

	const res = await post(
		handle,
		`/api/sessions/${encodeURIComponent("fake:a b")}/kill`,
		{},
	);
	expect(res.status).toBe(200);
	expect(await res.json()).toEqual({
		id: "fake:a b",
		ok: true,
		status: "stopped",
		message: "stopped",
	});
	expect(stops).toEqual(["fake:a b"]);

	const ro = await post(handle, "/api/sessions/fake:ro/kill", {});
	expect(ro.status).toBe(200);
	const roBody = await ro.json();
	expect(roBody.status).toBe("skipped");
	expect(roBody.ok).toBe(false);
	expect(stops).toEqual(["fake:a b"]);

	const missing = await post(handle, "/api/sessions/fake:zzz/kill", {});
	expect(missing.status).toBe(404);
	expect(stops).toEqual(["fake:a b"]);
});

test("a single kill whose provider fails or throws reports failed with a sanitized message", async () => {
	const stops: string[] = [];
	const handle = start([
		{
			...stoppable("fake", [killable("fake:1"), killable("fake:2")], stops),
			stopSession: async (id) => {
				if (id === "fake:2") throw new Error("bad\nthing\u0007");
				return { ok: false, message: "engine said no" };
			},
		},
	]);
	const failed = await (
		await post(handle, "/api/sessions/fake:1/kill", {})
	).json();
	expect(failed).toMatchObject({
		status: "failed",
		ok: false,
		message: "engine said no",
	});
	const thrown = await (
		await post(handle, "/api/sessions/fake:2/kill", {})
	).json();
	expect(thrown.status).toBe("failed");
	expect(thrown.message).toBe("bad thing");
});

test("a canKill session whose provider has no stopSession is skipped, not stopped", async () => {
	const handle = start([fakeProvider("fake", [killable("fake:1")])]);
	const body = await (
		await post(handle, "/api/sessions/fake:1/kill", {})
	).json();
	expect(body.status).toBe("skipped");
});

test("kill-all stops only the confirmed target ids even when a new killable session appears mid-request", async () => {
	const stops: string[] = [];
	const sessions = [killable("fake:1"), killable("fake:2"), session("fake:ro")];
	const handle = start([stoppable("fake", sessions, stops)]);
	const targetIds = sessions.map((s) => s.id);
	sessions.push(killable("fake:new"));

	const res = await post(handle, "/api/sessions/kill-all", {
		targetIds: [...targetIds, "fake:1"],
	});
	expect(res.status).toBe(200);
	const body = await res.json();
	expect(stops.sort()).toEqual(["fake:1", "fake:2"]);
	expect(stops).not.toContain("fake:new");
	expect(body.stopped).toBe(2);
	expect(body.skipped).toBe(1);
	expect(body.failed).toBe(0);
	expect(body.results).toHaveLength(3);
	expect(
		body.results.map((r: { id: string; status: string }) => [r.id, r.status]),
	).toEqual([
		["fake:1", "stopped"],
		["fake:2", "stopped"],
		["fake:ro", "skipped"],
	]);
});

test("kill-all counts missing and read-only ids as skipped and false or throwing stops as failed", async () => {
	const stops: string[] = [];
	const handle = start([
		stoppable(
			"fake",
			[
				killable("fake:ok"),
				killable("fake:no"),
				killable("fake:boom"),
				session("fake:ro"),
			],
			stops,
			(id) => {
				if (id === "fake:boom") throw new Error("x\ny\u0000z");
				return id === "fake:no"
					? { ok: false, message: "nope" }
					: { ok: true, message: "done" };
			},
		),
	]);
	const body = await (
		await post(handle, "/api/sessions/kill-all", {
			targetIds: ["fake:ok", "fake:no", "fake:boom", "fake:ro", "fake:gone"],
		})
	).json();
	expect({
		stopped: body.stopped,
		skipped: body.skipped,
		failed: body.failed,
	}).toEqual({ stopped: 1, skipped: 2, failed: 2 });
	const boom = body.results.find((r: { id: string }) => r.id === "fake:boom");
	expect(boom.message).toBe("x y z");
	expect(boom.status).toBe("failed");
});

test("kill-all rejects invalid bodies with 400 and stops nothing", async () => {
	const stops: string[] = [];
	const handle = start([stoppable("fake", [killable("fake:1")], stops)]);
	for (const body of [
		"{",
		"[]",
		{},
		{ targetIds: "fake:1" },
		{ targetIds: [1] },
	]) {
		const res = await post(handle, "/api/sessions/kill-all", body);
		expect(res.status).toBe(400);
	}
	expect(stops).toEqual([]);
});

test("POST routes reject non-JSON content types and non-loopback Origin and Host without stopping anything", async () => {
	const stops: string[] = [];
	const handle = start([stoppable("fake", [killable("fake:1")], stops)]);

	for (const path of ["/api/sessions/fake:1/kill", "/api/sessions/kill-all"]) {
		const body = { targetIds: ["fake:1"] };
		const auth = {
			Origin: handle.url,
			"X-Delivery-CSRF": handle.csrfToken,
		};
		expect(
			(
				await post(handle, path, body, {
					...auth,
					"Content-Type": "text/plain",
				})
			).status,
		).toBe(415);
		expect((await post(handle, path, body, auth)).status).toBe(415);
		expect(
			(
				await post(handle, path, body, {
					"Content-Type": "application/json",
					Origin: handle.url,
				})
			).status,
		).toBe(403);
		for (const origin of [
			"http://evil.example",
			"http://localhost:3000",
			"null",
			"http://127.0.0.1.evil.example",
		]) {
			const res = await post(handle, path, body, {
				"Content-Type": "application/json",
				Origin: origin,
				"X-Delivery-CSRF": handle.csrfToken,
			});
			expect(res.status).toBe(403);
		}
		expect(stops).toEqual([]);
		const okOrigin = await post(handle, path, body, {
			"Content-Type": "application/json; charset=utf-8",
			Origin: handle.url,
			"X-Delivery-CSRF": handle.csrfToken,
		});
		expect(okOrigin.status).toBe(200);
		stops.length = 0;
	}
	const hostile = await rawPost(
		handle.port,
		"/api/sessions/fake:1/kill",
		"evil.example",
	);
	expect(hostile).toBe(403);
	expect(stops).toEqual([]);
});

function rawPost(port: number, path: string, host: string): Promise<number> {
	return new Promise((resolve, reject) => {
		const req = request(
			{
				host: "127.0.0.1",
				port,
				path,
				method: "POST",
				headers: { Host: host, "Content-Type": "application/json" },
			},
			(res) => {
				res.resume();
				res.on("end", () => resolve(res.statusCode ?? 0));
			},
		);
		req.on("error", reject);
		req.end("{}");
	});
}

test("POST to unknown routes and non-POST kill routes are not found or rejected", async () => {
	const handle = start([]);
	expect((await post(handle, "/api/nope", {})).status).toBe(404);
	const get = await fetch(`${handle.url}/api/sessions/kill-all`);
	expect([404, 405]).toContain(get.status);
});

test("the delivery sandbox stop through the server leaves ledgers untouched", async () => {
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	mkdirSync(join(stateRoot, "workers", "run1"), { recursive: true });
	mkdirSync(join(stateRoot, "runs"), { recursive: true });
	writeFileSync(join(stateRoot, "runs", "run1.md"), "# ledger\n");
	writeFileSync(
		join(stateRoot, "workers", "run1", "dispatch.json"),
		JSON.stringify({
			workers: [
				{
					key: "WORK-1",
					dispatchedAt: new Date(NOW.getTime() - 60_000).toISOString(),
				},
				{
					key: "WORK-2",
					dispatchedAt: new Date(NOW.getTime() - 60_000).toISOString(),
				},
			],
		}),
	);
	writeFileSync(
		join(stateRoot, "sandbox.json"),
		JSON.stringify({
			version: 1,
			engine: "docker",
			image: "node:22",
			network: "none",
			env: [],
			setup: [],
			worker: ["claude", "{key}"],
			approval: { who: "op", words: "yes", at: "2026-10-29T10:00:00.000Z" },
		}),
	);
	const calls: string[] = [];
	const handle = startMonitorServer({
		repoRoot,
		providers: [
			createDeliveryWorkerProvider({
				repoRoot,
				env: {},
				stopSandboxWorker: async (_root, runId, key) => {
					calls.push(`${runId}/${key}`);
					return { ok: true, message: "stopped" };
				},
			}),
		],
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);
	const res = await post(handle, "/api/sessions/delivery:run1:WORK-1/kill", {});
	expect((await res.json()).status).toBe("stopped");
	expect(calls).toEqual(["run1/WORK-1"]);
	expect(readFileSync(join(stateRoot, "runs", "run1.md"), "utf8")).toBe(
		"# ledger\n",
	);
});

test("dashboard script never uses HTML-injecting APIs", async () => {
	const handle = start([]);
	const html = await (await fetch(`${handle.url}/`)).text();
	for (const banned of [
		"innerHTML",
		"outerHTML",
		"insertAdjacentHTML",
		"document.write",
	]) {
		expect(html).not.toContain(banned);
	}
});

test("Cursor IDE sessions filter by runtime=ide and are skipped by both per-agent Kill and Kill All", async () => {
	const cursorDir = tempRepo();
	const dbPath = join(cursorDir, "globalStorage", "state.vscdb");
	mkdirSync(join(cursorDir, "globalStorage"), { recursive: true });
	const db = new Database(dbPath);
	db.exec(
		"CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);",
	);
	db.query("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(
		"composer.composerData",
		JSON.stringify({
			allComposers: [
				{
					composerId: "ide-1",
					name: "Cursor IDE composer chat",
					subtitle: "Reviewing diff",
					createdAt: NOW.getTime() - 10 * 60_000,
					lastUpdatedAt: NOW.getTime() - 60_000,
				},
			],
		}),
	);
	db.close();

	const stops: string[] = [];
	const handle = start([
		stoppable("fake", [killable("fake:1")], stops),
		createCursorIdeProvider({ storageRoot: cursorDir, env: {} }),
	]);

	const ideOnly = MonitorSnapshot.parse(
		await (await fetch(`${handle.url}/api/sessions?runtime=ide`)).json(),
	);
	expect(ideOnly.sessions).toHaveLength(1);
	expect(ideOnly.sessions[0]).toMatchObject({
		id: "cursor-ide:ide-1",
		provider: "cursor-ide",
		runtime: "ide",
		tokens: { available: false },
		capabilities: {
			canKill: false,
			killReason: CURSOR_IDE_KILL_REASON,
			hasTokens: false,
		},
	});

	const singleKill = await post(
		handle,
		`/api/sessions/${encodeURIComponent("cursor-ide:ide-1")}/kill`,
		{},
	);
	expect(singleKill.status).toBe(200);
	expect(await singleKill.json()).toEqual({
		id: "cursor-ide:ide-1",
		ok: false,
		status: "skipped",
		message: CURSOR_IDE_KILL_REASON,
	});
	expect(stops).toEqual([]);

	const killAllRes = await post(handle, "/api/sessions/kill-all", {
		targetIds: ["fake:1", "cursor-ide:ide-1"],
	});
	expect(killAllRes.status).toBe(200);
	const killAllBody = await killAllRes.json();
	expect(killAllBody.stopped).toBe(1);
	expect(killAllBody.skipped).toBe(1);
	expect(killAllBody.failed).toBe(0);
	expect(stops).toEqual(["fake:1"]);
});

test("GET /api/collisions returns a no-store CollisionReport and enforces the loopback Host guard", async () => {
	const repoRoot = tempRepo();
	const handle = startMonitorServer({
		repoRoot,
		providers: [
			fakeProvider("delivery", [
				session("delivery:r1:MON-4A", {
					provider: "delivery",
					task: "Collision radar",
					delivery: { runId: "r1", key: "MON-4A", sandboxed: false },
				}),
				session("delivery:r1:MON-4B", {
					provider: "delivery",
					task: "Timeline recorder",
					delivery: { runId: "r1", key: "MON-4B", sandboxed: false },
				}),
			]),
		],
		gitRunner: async (_cwd, args) => {
			if (args[0] === "worktree") {
				return {
					code: 0,
					stdout: [
						"worktree /wt/MON-4A",
						"HEAD 111",
						"branch refs/heads/feat/MON-4A",
						"",
						"worktree /wt/MON-4B",
						"HEAD 222",
						"branch refs/heads/feat/MON-4B",
						"",
					].join("\n"),
					stderr: "",
				};
			}
			if (args[0] === "status") {
				return { code: 0, stdout: " M scripts/monitor-ui.ts\n", stderr: "" };
			}
			return { code: 0, stdout: "", stderr: "" };
		},
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);

	const res = await fetch(`${handle.url}/api/collisions`);
	expect(res.status).toBe(200);
	expect(res.headers.get("cache-control")).toBe("no-store");
	const report = CollisionReport.parse(await res.json());
	expect(report.generatedAt).toBe(NOW.toISOString());
	expect(report.collisions).toHaveLength(1);
	expect(report.collisions[0]?.path).toBe("scripts/monitor-ui.ts");
	expect(report.collisions[0]?.severity).toBe("high");
	expect(report.collisions[0]?.sessions.map((s) => s.id)).toEqual([
		"delivery:r1:MON-4A",
		"delivery:r1:MON-4B",
	]);

	const hostile = await rawGet(handle.port, "/api/collisions", "evil.example");
	expect(hostile.status).toBe(403);
});

test("GET /api/timeline supports 24h and 7d windows, validates window param, and enforces loopback Host guard", async () => {
	let currentNow = new Date(NOW.getTime() - 5 * 60_000);
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	const handle = startMonitorServer({
		repoRoot,
		stateRoot,
		guardrailsPath: join(stateRoot, "monitor-guardrails.json"),
		providers: [
			fakeProvider("fake", [
				session("fake:idle", {
					status: "idle",
					startedAt: new Date(NOW.getTime() - 2 * 3_600_000).toISOString(),
					currentActivity: "Idle for 30m",
				}),
				session("fake:wait", {
					status: "active",
					startedAt: new Date(NOW.getTime() - 2 * 3_600_000).toISOString(),
					currentActivity: "Waiting for human approval",
				}),
			]),
		],
		port: 0,
		now: () => currentNow,
	});
	handles.push(handle);

	// First poll records samples at NOW - 5m
	await fetch(`${handle.url}/api/sessions`);
	currentNow = NOW;

	const res24 = await fetch(`${handle.url}/api/timeline?window=24h`);
	expect(res24.status).toBe(200);
	expect(res24.headers.get("cache-control")).toBe("no-store");
	const report24 = TimelineReport.parse(await res24.json());
	expect(report24.window).toBe("24h");
	expect(report24.windowHours).toBe(24);
	// Only observed 5m of needs_input counts; idle and pre-sample startedAt gap add 0
	expect(report24.totalHumanWaitMs).toBe(5 * 60_000);
	expect(report24.longestWaitSession?.id).toBe("fake:wait");

	const res7d = await fetch(`${handle.url}/api/timeline?window=7d`);
	expect(res7d.status).toBe(200);
	expect(res7d.headers.get("cache-control")).toBe("no-store");
	const report7d = TimelineReport.parse(await res7d.json());
	expect(report7d.window).toBe("7d");
	expect(report7d.windowHours).toBe(168);
	expect(report7d.totalHumanWaitMs).toBe(5 * 60_000);

	const bad = await fetch(`${handle.url}/api/timeline?window=30d`);
	expect(bad.status).toBe(400);
	expect(bad.headers.get("cache-control")).toBe("no-store");
	expect(await bad.json()).toEqual({ error: "Window must be 24h or 7d" });

	const hostile = await rawGet(
		handle.port,
		"/api/timeline?window=24h",
		"localhost",
	);
	expect(hostile.status).toBe(403);
});

test("POST /api/emergency-stop stops killable sessions and selected system targets, rejecting empty target sets", async () => {
	const stops: string[] = [];
	const systemCalls: unknown[] = [];
	const fake: SessionProvider = {
		id: "fake",
		async listSessions() {
			return {
				mode: "available",
				sessions: [
					session("fake:live", {
						capabilities: {
							canKill: true,
							hasTokens: false,
							hasLiveActivity: true,
						},
					}),
					session("fake:readonly", {
						capabilities: {
							canKill: false,
							hasTokens: false,
							hasLiveActivity: true,
						},
					}),
				],
			};
		},
		async stopSession(id) {
			stops.push(id);
			return { ok: true, message: `stopped ${id}` };
		},
	};
	const handle = startMonitorServer({
		repoRoot: tmpdir(),
		port: 0,
		providers: [fake],
		emergencyStopExecutor: {
			async stopSystemTargets(opts) {
				systemCalls.push(opts);
				return [
					{
						id: "worker:4242",
						category: "worker",
						ok: true,
						status: "stopped",
						message: "Stopped cursor-agent-worker (delivery)",
					},
				];
			},
		},
	});
	handles.push(handle);

	const emptyRes = await post(handle, "/api/emergency-stop", {
		sessions: false,
		workers: false,
		claudeDesktop: false,
		cursorIde: false,
	});
	expect(emptyRes.status).toBe(400);

	const res = await post(handle, "/api/emergency-stop", {
		sessions: true,
		workers: true,
		claudeDesktop: false,
		cursorIde: false,
		force: false,
	});
	expect(res.status).toBe(200);
	const body = await res.json();
	expect(body.stopped).toBe(2);
	expect(body.skipped).toBe(0);
	expect(body.failed).toBe(0);
	expect(stops).toEqual(["fake:live"]);
	expect(systemCalls).toHaveLength(1);
});

test("GET /api/sessions/:id/peek returns structured peek details, 404 for missing, 400 for malformed id, and 403 for bad Host", async () => {
	const peeked: string[] = [];
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers: [fakeProvider("fake", [session("fake:a b")])],
		port: 0,
		now: () => NOW,
		peekSession: async (s): Promise<SessionPeekType> => {
			peeked.push(s.id);
			return {
				sessionId: s.id,
				provider: s.provider,
				runtime: s.runtime,
				status: s.status,
				events: [{ kind: "tool", text: "Tool: Read" }],
				diffStat: {
					filesChanged: 2,
					insertions: 10,
					deletions: 3,
					summary: "+10 / -3 across 2 files",
				},
				branch: "feat/mon-1",
				mrUrl: "https://gitlab.com/example/delivery/-/merge_requests/1",
				pendingQuestion: "Approve deploy?",
			};
		},
	});
	handles.push(handle);

	const okRes = await fetch(
		`${handle.url}/api/sessions/${encodeURIComponent("fake:a b")}/peek`,
	);
	expect(okRes.status).toBe(200);
	expect(okRes.headers.get("cache-control")).toBe("no-store");
	const parsed = SessionPeek.parse(await okRes.json());
	expect(parsed.sessionId).toBe("fake:a b");
	expect(parsed.diffStat?.summary).toBe("+10 / -3 across 2 files");
	expect(parsed.pendingQuestion).toBe("Approve deploy?");
	expect(peeked).toEqual(["fake:a b"]);

	const missing = await fetch(`${handle.url}/api/sessions/fake:missing/peek`);
	expect(missing.status).toBe(404);

	const badId = await fetch(`${handle.url}/api/sessions/%E0%A4%A/peek`);
	expect(badId.status).toBe(400);

	const badHost = await rawGet(
		handle.port,
		`/api/sessions/${encodeURIComponent("fake:a b")}/peek`,
		"evil.example",
	);
	expect(badHost.status).toBe(403);
});

test("POST /api/sessions/:id/open enforces Host, Origin, and Content-Type guards and returns OpenSessionResult", async () => {
	const opened: string[] = [];
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers: [
			fakeProvider("fake", [session("fake:a b"), session("fake:err")]),
		],
		port: 0,
		now: () => NOW,
		openSession: async (s) => {
			opened.push(s.id);
			if (s.id === "fake:err") {
				throw new Error("launcher failed\n\u0007bad");
			}
			return {
				id: s.id,
				ok: true,
				targetKind: "cursor-workspace",
				target: "/tmp/ws",
				argv: ["cursor", "/tmp/ws"],
				message: "Opened /tmp/ws",
			};
		},
	});
	handles.push(handle);

	const openPath = `/api/sessions/${encodeURIComponent("fake:a b")}/open`;
	const auth = {
		Origin: handle.url,
		"X-Delivery-CSRF": handle.csrfToken,
	};

	expect(
		(
			await post(
				handle,
				openPath,
				{},
				{
					...auth,
					"Content-Type": "text/plain",
				},
			)
		).status,
	).toBe(415);
	expect((await post(handle, openPath, {}, auth)).status).toBe(415);
	expect(
		(
			await post(
				handle,
				openPath,
				{},
				{
					"Content-Type": "application/json",
					Origin: handle.url,
				},
			)
		).status,
	).toBe(403);
	for (const origin of [
		"http://evil.example",
		"http://localhost:3000",
		"null",
	]) {
		const res = await post(
			handle,
			openPath,
			{},
			{
				"Content-Type": "application/json",
				Origin: origin,
				"X-Delivery-CSRF": handle.csrfToken,
			},
		);
		expect(res.status).toBe(403);
	}
	expect(await rawPost(handle.port, openPath, "evil.example")).toBe(403);
	expect(opened).toEqual([]);

	const okRes = await post(
		handle,
		openPath,
		{},
		{
			"Content-Type": "application/json; charset=utf-8",
			...auth,
		},
	);
	expect(okRes.status).toBe(200);
	expect(okRes.headers.get("cache-control")).toBe("no-store");
	const okBody = OpenSessionResult.parse(await okRes.json());
	expect(okBody.ok).toBe(true);
	expect(okBody.id).toBe("fake:a b");
	expect(opened).toEqual(["fake:a b"]);

	const missing = await post(handle, "/api/sessions/fake:nope/open", {});
	expect(missing.status).toBe(404);

	const badId = await post(handle, "/api/sessions/%E0%A4%A/open", {});
	expect(badId.status).toBe(400);

	const errRes = await post(handle, "/api/sessions/fake:err/open", {});
	expect(errRes.status).toBe(200);
	const errBody = OpenSessionResult.parse(await errRes.json());
	expect(errBody.ok).toBe(false);
	expect(errBody.message).toBe("launcher failed bad");

	const getOpen = await fetch(`${handle.url}${openPath}`);
	expect(getOpen.status).toBe(404);
});

test("default monitor-server peek and open wiring uses stateRoot/provider overrides and returns 500 when peek throws", async () => {
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	const worktreeDir = join(stateRoot, "worktrees", "WORK-7");
	mkdirSync(worktreeDir, { recursive: true });
	mkdirSync(join(stateRoot, "workers", "run1"), { recursive: true });
	writeFileSync(
		join(stateRoot, "workers", "run1", "WORK-7.md"),
		"- Wired default peek\n- Verified worktree discovery\n",
	);

	const claudeDir = tempRepo();
	const cursorHome = tempRepo();
	const cursorTxDir = join(
		cursorHome,
		"projects",
		"Users-dev-repo",
		"agent-transcripts",
	);
	mkdirSync(cursorTxDir, { recursive: true });
	writeFileSync(
		join(cursorTxDir, "ide-wired-1.jsonl"),
		`${[
			JSON.stringify({ role: "user", content: "Check server peek" }),
			JSON.stringify({
				role: "assistant",
				message: {
					content: [
						{ type: "tool_use", name: "Read" },
						{ type: "text", text: "Server peek ready" },
					],
				},
			}),
		].join("\n")}\n`,
	);
	const defaultHandle = startMonitorServer({
		repoRoot,
		stateRoot,
		claudeDir,
		cursorHome,
		providers: [
			fakeProvider("delivery", [
				session("delivery:run1:WORK-7", {
					provider: "delivery",
					runtime: "local",
					delivery: { runId: "run1", key: "WORK-7", sandboxed: true },
				}),
			]),
			fakeProvider("claude-code", [
				session("claude-code:unknown-session", {
					provider: "claude-code",
					runtime: "local",
				}),
			]),
			fakeProvider("cursor-ide", [
				session("cursor-ide:ide-wired-1", {
					provider: "cursor-ide",
					runtime: "ide",
				}),
			]),
		],
		port: 0,
		now: () => NOW,
	});
	handles.push(defaultHandle);

	const peekRes = await fetch(
		`${defaultHandle.url}/api/sessions/${encodeURIComponent("delivery:run1:WORK-7")}/peek`,
	);
	expect(peekRes.status).toBe(200);
	const peekBody = SessionPeek.parse(await peekRes.json());
	expect(peekBody.cwd).toBe(worktreeDir);
	expect(peekBody.events.map((e) => e.text)).toEqual([
		"Wired default peek",
		"Verified worktree discovery",
	]);

	// Default peekSession wires cursorHome into readSessionPeek for cursor-ide transcripts
	const idePeekRes = await fetch(
		`${defaultHandle.url}/api/sessions/${encodeURIComponent("cursor-ide:ide-wired-1")}/peek`,
	);
	expect(idePeekRes.status).toBe(200);
	const idePeekBody = SessionPeek.parse(await idePeekRes.json());
	expect(idePeekBody.events.map((e) => [e.kind, e.text])).toEqual([
		["user", "Check server peek"],
		["tool", "Tool: Read"],
		["assistant", "Server peek ready"],
	]);

	// Default openSession on an unknown non-delivery local session refuses instead of opening repoRoot
	const openRes = await post(
		defaultHandle,
		`/api/sessions/${encodeURIComponent("claude-code:unknown-session")}/open`,
		{},
	);
	expect(openRes.status).toBe(200);
	const openBody = OpenSessionResult.parse(await openRes.json());
	expect(openBody.ok).toBe(false);
	expect(openBody.message).toBe("Workspace path unavailable for this session");

	// 500 error path when peekSession throws
	const errHandle = startMonitorServer({
		repoRoot,
		providers: [fakeProvider("fake", [session("fake:boom")])],
		port: 0,
		now: () => NOW,
		peekSession: async () => {
			throw new Error("disk\nfailure\u0007");
		},
	});
	handles.push(errHandle);

	const errRes = await fetch(`${errHandle.url}/api/sessions/fake:boom/peek`);
	expect(errRes.status).toBe(500);
	expect(errRes.headers.get("cache-control")).toBe("no-store");
	expect(await errRes.json()).toEqual({ error: "disk failure" });
});

test("GET /api/runs aggregates ticket DAG, budget gauge, and pending inbox items read-only", async () => {
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	mkdirSync(join(stateRoot, "runs"), { recursive: true });
	const ledgerPath = join(stateRoot, "runs", "run-1.md");
	const originalLedger = [
		"# Delivery Run — Mission Control",
		"",
		"Created: 2026-10-29T10:00:00Z",
		"Generation: 4",
		"",
		"## Keys",
		"",
		"| Key | Title | Stage | MR | Blocked by | Status |",
		"|-----|-------|-------|----|------------|--------|",
		"| MC-1 | Core API | review | !7 | - | [waiting: needs-validation NV-deadbeef] |",
		"| MC-2 | UI wiring | draft | - | MC-1 | [pending] |",
		"",
		"## Approvals",
		"",
		"## Stops",
		"",
		"- 2026-10-29T11:00:00Z !7 — needs-validation NV-deadbeef — missing fact: rate limit — owner check: verify prod tier",
		"",
	].join("\n");
	writeFileSync(ledgerPath, originalLedger);
	const spendPath = join(stateRoot, "runs", "run-1.spend.json");
	const originalSpend = JSON.stringify(
		{
			version: 1,
			runId: "run-1",
			generation: 1,
			limit: 50,
			unit: "dispatches",
			softFraction: 0.5,
			spent: 15,
			source: "dispatch-estimate",
			dispatchesByTier: { standard: 15, frontier: 0, lens: 0 },
			checkpoints: [],
			approvedCeiling: 50,
			softArmed: true,
			entries: [],
		},
		null,
		2,
	);
	writeFileSync(spendPath, originalSpend);

	const handle = startMonitorServer({
		repoRoot,
		stateRoot,
		providers: [],
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);

	const res = await fetch(`${handle.url}/api/runs`);
	expect(res.status).toBe(200);
	expect(res.headers.get("cache-control")).toBe("no-store");
	const data = (await res.json()) as {
		runs: {
			runId: string;
			generation: number;
			tickets: { key: string; blockedBy: string[]; wave: number }[];
			budget: { spent: number; ceiling: number; unit: string } | null;
			inboxItems: { kind: string; targetId: string; requiredPhrase: string }[];
		}[];
	};

	expect(data.runs).toHaveLength(1);
	const run = data.runs[0];
	expect(run).toBeDefined();
	if (!run) throw new Error("expected run");
	expect(run.runId).toBe("run-1");
	expect(run.generation).toBe(4);
	expect(
		run.tickets.map((t) => ({
			key: t.key,
			blockedBy: t.blockedBy,
			wave: t.wave,
		})),
	).toEqual([
		{ key: "MC-1", blockedBy: [], wave: 0 },
		{ key: "MC-2", blockedBy: ["MC-1"], wave: 1 },
	]);
	expect(run.budget).toMatchObject({
		spent: 15,
		ceiling: 50,
		unit: "dispatches",
	});
	expect(run.inboxItems).toContainEqual(
		expect.objectContaining({
			kind: "needs-validation",
			targetId: "NV-deadbeef",
			requiredPhrase: "acknowledged needs-validation NV-deadbeef",
		}),
	);

	// Verify read-only guarantee: files under .delivery/ are byte-for-byte unchanged
	expect(readFileSync(ledgerPath, "utf8")).toBe(originalLedger);
	expect(readFileSync(spendPath, "utf8")).toBe(originalSpend);

	// Host header enforcement also applies to /api/runs
	const badHost = await rawGet(handle.port, "/api/runs", "evil.example");
	expect(badHost.status).toBe(403);
});

test("POST /api/runs/:runId/approve writes red-zone approval via CAS and rejects stale generation replay with 409", async () => {
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	mkdirSync(join(stateRoot, "runs"), { recursive: true });
	const ledgerPath = join(stateRoot, "runs", "run-auth.md");
	writeFileSync(
		ledgerPath,
		[
			"# Delivery Run — Auth",
			"",
			"Created: 2026-10-29T10:00:00Z",
			"Generation: 4",
			"",
			"## Keys",
			"",
			"| Key | Title | Stage | MR | Blocked by | Status |",
			"|-----|-------|-------|----|------------|--------|",
			"| ABC-1 | Auth change | execute | - | - | [waiting: red-zone abc-1-auth] |",
			"",
			"## Approvals",
			"",
			'- 2026-10-29T10:15:00Z plan approved — operator — "proceed"',
			"",
			"## Stops",
			"",
			"- 2026-10-29T11:00:00Z ABC-1 execute — red-zone abc-1-auth — touches auth middleware",
			"",
		].join("\n"),
	);

	const handle = startMonitorServer({
		repoRoot,
		stateRoot,
		providers: [],
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);

	const payload = {
		kind: "red-zone",
		expectedGeneration: 4,
		targetId: "abc-1-auth",
		operatorWords: "Reviewed auth diff; approving red-zone abc-1-auth",
	};

	const first = await post(handle, "/api/runs/run-auth/approve", payload);
	expect(first.status).toBe(200);
	const firstBody = (await first.json()) as {
		ok: boolean;
		generation: number;
		line: string;
	};
	expect(firstBody.ok).toBe(true);
	expect(firstBody.generation).toBe(5);
	expect(firstBody.line).toContain("red-zone abc-1-auth");

	const afterFirst = readFileSync(ledgerPath, "utf8");
	expect(afterFirst).toContain("Generation: 5");
	expect(afterFirst).toContain("red-zone abc-1-auth");
	expect(afterFirst).toContain("plan approved");

	// Stale replay with expectedGeneration: 4 must fail with 409 Conflict and leave ledger unchanged
	const replay = await post(handle, "/api/runs/run-auth/approve", payload);
	expect(replay.status).toBe(409);
	expect(readFileSync(ledgerPath, "utf8")).toBe(afterFirst);
});

test("POST /api/runs/:runId/approve supports needs-validation and budget-raise via CAS", async () => {
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	mkdirSync(join(stateRoot, "runs"), { recursive: true });
	const ledgerPath = join(stateRoot, "runs", "run-nv-bud.md");
	writeFileSync(
		ledgerPath,
		[
			"# Delivery Run — NV & Budget",
			"",
			"Created: 2026-10-29T10:00:00Z",
			"Generation: 2",
			"",
			"## Keys",
			"",
			"| Key | Title | Stage | MR | Blocked by | Status |",
			"|-----|-------|-------|----|------------|--------|",
			"| NB-1 | Payments | review | !9 | - | [paused: budget] |",
			"",
			"## Approvals",
			"",
			"## Stops",
			"",
			"- 2026-10-29T11:00:00Z !9 — needs-validation NV-cafebabe — missing fact: retry cap — owner check: verify ops",
			"",
		].join("\n"),
	);
	writeFileSync(
		join(stateRoot, "runs", "run-nv-bud.spend.json"),
		JSON.stringify(
			{
				version: 1,
				runId: "run-nv-bud",
				generation: 0,
				limit: 10,
				unit: "dispatches",
				softFraction: 0.5,
				spent: 10,
				source: "dispatch-estimate",
				dispatchesByTier: { standard: 10, frontier: 0, lens: 0 },
				checkpoints: [],
				approvedCeiling: 10,
				softArmed: true,
				entries: [],
			},
			null,
			2,
		),
	);

	const handle = startMonitorServer({
		repoRoot,
		stateRoot,
		providers: [],
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);

	const nvRes = await post(handle, "/api/runs/run-nv-bud/approve", {
		kind: "needs-validation",
		expectedGeneration: 2,
		targetId: "NV-cafebabe",
		operatorWords:
			"Verified ops runbook; acknowledged needs-validation NV-cafebabe",
	});
	expect(nvRes.status).toBe(200);
	const nvBody = (await nvRes.json()) as { generation: number; line: string };
	expect(nvBody.generation).toBe(3);
	expect(nvBody.line).toContain(
		"!9 — acknowledged needs-validation NV-cafebabe",
	);

	const budgetRes = await post(handle, "/api/runs/run-nv-bud/approve", {
		kind: "budget-raise",
		expectedGeneration: 3,
		targetId: "run-nv-bud",
		newCeiling: 25,
		operatorWords: "Raise budget ceiling to 25 for final review wave",
	});
	expect(budgetRes.status).toBe(200);
	const budgetBody = (await budgetRes.json()) as {
		generation: number;
		approvedCeiling: number;
	};
	expect(budgetBody.generation).toBe(4);
	expect(budgetBody.approvedCeiling).toBe(25);

	// Stale generation 3 replay rejected with 409
	const stale = await post(handle, "/api/runs/run-nv-bud/approve", {
		kind: "budget-raise",
		expectedGeneration: 3,
		targetId: "run-nv-bud",
		newCeiling: 40,
		operatorWords: "Raise budget ceiling to 40",
	});
	expect(stale.status).toBe(409);

	// Unknown run returns 404
	const missing = await post(handle, "/api/runs/no-such-run/approve", {
		kind: "red-zone",
		expectedGeneration: 0,
		targetId: "abc-1",
		operatorWords: "Approving red-zone abc-1",
	});
	expect(missing.status).toBe(404);
});

test("POST /api/runs/:runId/approve rejects missing CSRF, non-loopback Origin, forbidden kinds, and canned words fail-closed", async () => {
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	mkdirSync(join(stateRoot, "runs"), { recursive: true });
	const ledgerPath = join(stateRoot, "runs", "run-guard.md");
	const original = [
		"# Delivery Run — Guard",
		"",
		"Created: 2026-10-29T10:00:00Z",
		"Generation: 4",
		"",
		"## Keys",
		"",
		"| Key | Title | Stage | MR | Blocked by | Status |",
		"|-----|-------|-------|----|------------|--------|",
		"| G-1 | Guard test | execute | !3 | - | [waiting: red-zone g-1-auth] |",
		"",
		"## Approvals",
		"",
		"## Stops",
		"",
		"- 2026-10-29T11:00:00Z G-1 — red-zone g-1-auth",
		"",
	].join("\n");
	writeFileSync(ledgerPath, original);

	const handle = startMonitorServer({
		repoRoot,
		stateRoot,
		providers: [],
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);

	// Per-boot CSRF token must be 64 hex chars, embedded in HTML, and exposed on /api/sessions without CORS headers
	expect(handle.csrfToken).toMatch(/^[a-f0-9]{64}$/);
	const html = await (await fetch(`${handle.url}/`)).text();
	expect(html).toContain(handle.csrfToken);
	const sessionsRes = await fetch(`${handle.url}/api/sessions`);
	expect(sessionsRes.status).toBe(200);
	expect(sessionsRes.headers.get("x-delivery-csrf")).toBe(handle.csrfToken);
	expect(sessionsRes.headers.get("access-control-allow-origin")).toBeNull();
	expect(sessionsRes.headers.get("access-control-expose-headers")).toBeNull();

	const validPayload = {
		kind: "red-zone",
		expectedGeneration: 4,
		targetId: "g-1-auth",
		operatorWords: "Approving red-zone g-1-auth",
	};

	// Missing X-Delivery-CSRF -> 403
	const noCsrf = await post(
		handle,
		"/api/runs/run-guard/approve",
		validPayload,
		{
			"Content-Type": "application/json",
			Origin: handle.url,
		},
	);
	expect(noCsrf.status).toBe(403);

	// Wrong X-Delivery-CSRF -> 403
	const badCsrf = await post(
		handle,
		"/api/runs/run-guard/approve",
		validPayload,
		{
			"Content-Type": "application/json",
			Origin: handle.url,
			"X-Delivery-CSRF": "0".repeat(64),
		},
	);
	expect(badCsrf.status).toBe(403);

	// Non-loopback Origin -> 403
	const badOrigin = await post(
		handle,
		"/api/runs/run-guard/approve",
		validPayload,
		{
			"Content-Type": "application/json",
			Origin: "https://evil.example",
			"X-Delivery-CSRF": handle.csrfToken,
		},
	);
	expect(badOrigin.status).toBe(403);

	// Missing Origin -> 403
	const noOrigin = await post(
		handle,
		"/api/runs/run-guard/approve",
		validPayload,
		{
			"Content-Type": "application/json",
			"X-Delivery-CSRF": handle.csrfToken,
		},
	);
	expect(noOrigin.status).toBe(403);

	// Forbidden action kinds ("merge", "land", "skill-install") -> 400
	for (const kind of ["merge", "land", "skill-install"]) {
		const res = await post(handle, "/api/runs/run-guard/approve", {
			kind,
			expectedGeneration: 4,
			targetId: "g-1-auth",
			operatorWords: `Trying forbidden ${kind}`,
		});
		expect(res.status).toBe(400);
	}

	// Empty or canned operatorWords without required phrase -> 400
	for (const operatorWords of ["", "   ", "yes", "ok", "approved"]) {
		const res = await post(handle, "/api/runs/run-guard/approve", {
			kind: "red-zone",
			expectedGeneration: 4,
			targetId: "g-1-auth",
			operatorWords,
		});
		expect(res.status).toBe(400);
	}

	// Zero filesystem mutations across all rejected requests
	expect(readFileSync(ledgerPath, "utf8")).toBe(original);
});

test("GET /api/digest ranks recurring papercut clusters across runs read-only", async () => {
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	mkdirSync(join(stateRoot, "runs", "r1", "papercuts"), { recursive: true });
	mkdirSync(join(stateRoot, "runs", "r2", "papercuts"), { recursive: true });
	mkdirSync(join(stateRoot, "runs", "r3", "papercuts"), { recursive: true });

	const makeLedger = (id: string, created: string, key: string) =>
		[
			`# Delivery Run — ${id}`,
			"",
			`Created: ${created}`,
			"Generation: 1",
			"",
			"## Keys",
			"",
			"| Key | Title | Stage | MR | Blocked by | Status |",
			"|-----|-------|-------|----|------------|--------|",
			`| ${key} | Task | execute | !1 | - | [merged] |`,
			"",
		].join("\n");

	writeFileSync(
		join(stateRoot, "runs", "r1.md"),
		makeLedger("r1", "2026-10-20T10:00:00Z", "D-1"),
	);
	writeFileSync(
		join(stateRoot, "runs", "r2.md"),
		makeLedger("r2", "2026-10-21T10:00:00Z", "D-2"),
	);
	writeFileSync(
		join(stateRoot, "runs", "r3.md"),
		makeLedger("r3", "2026-10-22T10:00:00Z", "D-3"),
	);

	const writePc = (
		runId: string,
		id: string,
		stage: string,
		scriptOrSkill: string,
	) =>
		writeFileSync(
			join(stateRoot, "runs", runId, "papercuts", `${id}.json`),
			JSON.stringify({
				id,
				at: "2026-10-25T10:00:00.000Z",
				stage,
				scriptOrSkill,
				tried: "run stage",
				expected: "clean pass",
				actual: "retried",
				suggestedFix: "fix script",
				severity: "friction",
			}),
		);

	writePc("r1", "pc-1", "execute", "execute");
	writePc("r2", "pc-2", "execute", "execute");
	writePc("r3", "pc-3", "draft", "draft");

	const handle = startMonitorServer({
		repoRoot,
		stateRoot,
		providers: [],
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);

	const res = await fetch(`${handle.url}/api/digest`);
	expect(res.status).toBe(200);
	expect(res.headers.get("cache-control")).toBe("no-store");
	const digest = (await res.json()) as {
		clusters: {
			scriptOrSkill: string;
			count: number;
			affectedRuns: string[];
			seedCommand: string;
		}[];
		seedCommands: string[];
	};

	expect(digest.clusters[0]).toMatchObject({
		scriptOrSkill: "execute",
		count: 2,
		affectedRuns: ["r1", "r2"],
	});
	expect(digest.clusters[1]).toMatchObject({
		scriptOrSkill: "draft",
		count: 1,
		affectedRuns: ["r3"],
	});
	expect(
		digest.seedCommands.some((c) => c.startsWith("/delivery improve")),
	).toBe(true);
});

test("GET /api/timeline does not double-record when buffer already has samples from GET /api/sessions", async () => {
	let listCalls = 0;
	let currentNow = new Date(NOW.getTime());
	const countingProvider: SessionProvider = {
		id: "fake",
		async listSessions() {
			listCalls += 1;
			return {
				mode: "available",
				sessions: [session("fake:1", { status: "active" })],
			};
		},
	};
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers: [countingProvider],
		port: 0,
		now: () => currentNow,
	});
	handles.push(handle);

	await fetch(`${handle.url}/api/sessions`);
	expect(listCalls).toBe(1);

	currentNow = new Date(NOW.getTime() + 120_000);
	const tlRes = await fetch(`${handle.url}/api/timeline?window=24h`);
	expect(tlRes.status).toBe(200);
	expect(listCalls).toBe(1);
});

test("GET /api/collisions deduplicates concurrent in-flight scans and serves cached results within TTL", async () => {
	let gitCalls = 0;
	let currentNow = new Date(NOW.getTime());
	let releaseWorktree: (() => void) | undefined;
	const worktreeGate = new Promise<void>((resolve) => {
		releaseWorktree = resolve;
	});

	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers: [fakeProvider("delivery", [session("delivery:r1:A")])],
		collisionsCacheTtlMs: 2_000,
		gitRunner: async (_cwd, args) => {
			gitCalls += 1;
			if (args[0] === "worktree") {
				await worktreeGate;
				return {
					code: 0,
					stdout: "worktree /wt/a\nHEAD 111\nbranch refs/heads/a\n\n",
					stderr: "",
				};
			}
			return { code: 0, stdout: "", stderr: "" };
		},
		port: 0,
		now: () => currentNow,
	});
	handles.push(handle);

	// Fire two concurrent requests -> should share one in-flight scan
	const p1 = fetch(`${handle.url}/api/collisions`);
	const p2 = fetch(`${handle.url}/api/collisions`);
	await new Promise((resolve) => setTimeout(resolve, 10));
	releaseWorktree?.();
	const [r1, r2] = await Promise.all([p1, p2]);
	expect(r1.status).toBe(200);
	expect(r2.status).toBe(200);
	const callsAfterFirst = gitCalls;
	expect(callsAfterFirst).toBe(3); // 1 worktree + 1 status + 1 diff

	// Within TTL (1s later) -> served from cache, no new git calls
	currentNow = new Date(NOW.getTime() + 1_000);
	const r3 = await fetch(`${handle.url}/api/collisions`);
	expect(r3.status).toBe(200);
	expect(gitCalls).toBe(callsAfterFirst);

	// After TTL (2.5s later) -> triggers fresh scan
	currentNow = new Date(NOW.getTime() + 2_500);
	const r4 = await fetch(`${handle.url}/api/collisions`);
	expect(r4.status).toBe(200);
	expect(gitCalls).toBe(callsAfterFirst * 2);
});

test("POST /api/sessions/:id/followup forwards valid cloud follow-ups, refuses unsupported providers, and 404s unknown ids", async () => {
	const forwarded: { url: string; body: unknown; auth: string }[] = [];
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers: [
			fakeProvider("cursor-cloud", [
				session("cursor-cloud:bc a", {
					provider: "cursor-cloud",
					runtime: "cloud",
					capabilities: {
						canKill: true,
						hasTokens: false,
						hasLiveActivity: true,
					},
				}),
			]),
			fakeProvider("fake", [session("fake:1")]),
		],
		followupDeps: {
			env: { CURSOR_API_KEY: "test-key" },
			fetchFn: (async (input: string | URL | Request, init?: RequestInit) => {
				forwarded.push({
					url: String(input),
					body: JSON.parse(String(init?.body ?? "{}")),
					auth:
						((init?.headers ?? {}) as Record<string, string>).Authorization ??
						"",
				});
				return new Response("{}", { status: 200 });
			}) as unknown as typeof fetch,
		},
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);

	const okRes = await post(
		handle,
		`/api/sessions/${encodeURIComponent("cursor-cloud:bc a")}/followup`,
		{ text: "  continue please  " },
	);
	expect(okRes.status).toBe(200);
	expect(okRes.headers.get("cache-control")).toBe("no-store");
	expect(await okRes.json()).toEqual({
		id: "cursor-cloud:bc a",
		ok: true,
		status: "sent",
		message: "Follow-up sent to bc a",
	});
	expect(forwarded).toHaveLength(1);
	expect(forwarded[0]?.url).toBe(
		"https://api.cursor.com/v0/agents/bc%20a/followup",
	);
	expect(forwarded[0]?.body).toEqual({ prompt: { text: "continue please" } });

	const unsupported = await post(handle, "/api/sessions/fake:1/followup", {
		text: "hello",
	});
	expect(unsupported.status).toBe(200);
	expect(await unsupported.json()).toEqual({
		id: "fake:1",
		ok: false,
		status: "unsupported",
		message: "Provider 'fake' does not support session follow-ups",
	});

	const missing = await post(handle, "/api/sessions/fake:missing/followup", {
		text: "hello",
	});
	expect(missing.status).toBe(404);
});

test("POST /api/sessions/:id/followup rejects invalid bodies, non-JSON, and non-loopback Origin/Host", async () => {
	let called = 0;
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers: [
			fakeProvider("cursor-cloud", [
				session("cursor-cloud:bc-1", {
					provider: "cursor-cloud",
					runtime: "cloud",
				}),
			]),
		],
		followupDeps: {
			env: { CURSOR_API_KEY: "test-key" },
			fetchFn: (async () => {
				called++;
				return new Response("{}", { status: 200 });
			}) as unknown as typeof fetch,
		},
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);

	const path = "/api/sessions/cursor-cloud:bc-1/followup";
	for (const body of [
		"{",
		"[]",
		{},
		{ text: "" },
		{ text: "   " },
		{ text: 123 },
		{ text: "x".repeat(4001) },
	]) {
		const res = await post(handle, path, body);
		expect(res.status).toBe(400);
	}
	expect(
		(
			await post(
				handle,
				path,
				{ text: "hi" },
				{
					Origin: handle.url,
					"Content-Type": "text/plain",
					"X-Delivery-CSRF": handle.csrfToken,
				},
			)
		).status,
	).toBe(415);
	expect(
		(
			await post(
				handle,
				path,
				{ text: "hi" },
				{
					Origin: handle.url,
					"Content-Type": "application/json",
				},
			)
		).status,
	).toBe(403);
	expect(
		(
			await post(
				handle,
				path,
				{ text: "hi" },
				{
					"Content-Type": "application/json",
					Origin: "http://evil.example",
				},
			)
		).status,
	).toBe(403);
	expect(await rawPost(handle.port, path, "evil.example")).toBe(403);
	expect(called).toBe(0);
});

test("GET /api/sessions includes costSummary and per-session cost with live burn rate across polls", async () => {
	let clock = Date.parse("2026-10-29T12:00:00.000Z");
	let tokens = 10_000;
	const provider: SessionProvider = {
		id: "claude-code",
		listSessions: async () => ({
			mode: "available",
			sessions: [
				session("claude:1", {
					provider: "claude-code",
					startedAt: "2026-10-29T11:30:00.000Z",
					durationSeconds: 1800,
					tokens: {
						available: true,
						totalTokens: tokens,
						inputTokens: tokens,
					},
					capabilities: {
						canKill: true,
						hasTokens: true,
						hasLiveActivity: true,
					},
				}),
			],
		}),
	};
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	const handle = startMonitorServer({
		repoRoot,
		stateRoot,
		guardrailsPath: join(stateRoot, "monitor-guardrails.json"),
		providers: [provider],
		port: 0,
		now: () => new Date(clock),
	});
	handles.push(handle);

	const r1 = await (await fetch(`${handle.url}/api/sessions`)).json();
	const summary1 = CostSummary.parse(r1.costSummary);
	expect(summary1.month).toBe("2026-10");
	expect(summary1.monthlyUsd).toBeCloseTo(0.03, 4);
	const cost1 = SessionCostTelemetry.parse(r1.sessions[0].cost);
	expect(cost1.estimatedUsd).toBeCloseTo(0.03, 4);

	clock += 60_000;
	tokens += 12_000;
	const r2 = await (await fetch(`${handle.url}/api/sessions`)).json();
	const cost2 = SessionCostTelemetry.parse(r2.sessions[0].cost);
	expect(cost2.tokensPerMinute).toBe(12_000);
	expect(r2.costSummary.activeTokensPerMinute).toBe(12_000);
});

test("GET /api/sessions derives costSummary.monthlyUsd from disk-backed monthlyTokens and trips monthly_usd_threshold", async () => {
	const repoRoot = tempRepo();
	const guardrailsPath = join(repoRoot, ".delivery", "monitor-guardrails.json");
	const handle = startMonitorServer({
		repoRoot,
		stateRoot: join(repoRoot, ".delivery"),
		guardrailsPath,
		providers: [],
		monthlyTokensReader: {
			read: () => ({
				month: "2026-10",
				monthLabel: "Oct 2026",
				totalTokens: 10_000_000,
				byProvider: [
					{
						provider: "claude-code",
						totalTokens: 10_000_000,
						inputTokens: 10_000_000, // $30.00
						sessionCount: 5,
					},
				],
			}),
		},
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);

	await post(handle, "/api/guardrails", {
		enabled: true,
		maxStalledMinutes: 15,
		autoStopSpinning: false,
		monthlyUsdAlertThreshold: 25,
		maxActiveCap: 10,
	});

	const body = await (await fetch(`${handle.url}/api/sessions`)).json();
	expect(body.costSummary.month).toBe("2026-10");
	expect(body.costSummary.monthlyUsd).toBeCloseTo(30.0, 4);
	expect(body.guardrails.alerts).toContainEqual(
		expect.objectContaining({ kind: "monthly_usd_threshold" }),
	);
});

test("GET and POST /api/guardrails load defaults, validate, persist, and enforce loopback guards", async () => {
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	const guardrailsPath = join(stateRoot, "monitor-guardrails.json");
	const handle = startMonitorServer({
		repoRoot,
		stateRoot,
		guardrailsPath,
		providers: [],
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);

	const initial = await fetch(`${handle.url}/api/guardrails`);
	expect(initial.status).toBe(200);
	expect(initial.headers.get("cache-control")).toBe("no-store");
	expect(GuardrailsConfig.parse(await initial.json())).toEqual(
		DEFAULT_GUARDRAILS_CONFIG,
	);

	// Rejects non-loopback Host on GET
	const badHostGet = await rawGet(
		handle.port,
		"/api/guardrails",
		"evil.example",
	);
	expect(badHostGet.status).toBe(403);

	// Rejects non-JSON Content-Type, non-loopback Origin, and non-loopback Host on POST
	const validBody = {
		enabled: true,
		maxStalledMinutes: 12,
		autoStopSpinning: false,
		monthlyUsdAlertThreshold: 75,
		maxActiveCap: 5,
	};
	expect(
		(
			await post(handle, "/api/guardrails", validBody, {
				"Content-Type": "text/plain",
				Origin: handle.url,
				"X-Delivery-CSRF": handle.csrfToken,
			})
		).status,
	).toBe(415);
	expect(
		(
			await post(handle, "/api/guardrails", validBody, {
				"Content-Type": "application/json",
				Origin: "http://evil.example",
			})
		).status,
	).toBe(403);
	expect(await rawPost(handle.port, "/api/guardrails", "evil.example")).toBe(
		403,
	);

	// Rejects invalid JSON and invalid schema
	expect((await post(handle, "/api/guardrails", "{")).status).toBe(400);
	expect(
		(
			await post(handle, "/api/guardrails", {
				...validBody,
				maxStalledMinutes: 0,
			})
		).status,
	).toBe(400);

	// Rejects missing CSRF token on POST
	expect(
		(
			await post(handle, "/api/guardrails", validBody, {
				"Content-Type": "application/json",
				Origin: handle.url,
			})
		).status,
	).toBe(403);

	// Persists valid config to explicit guardrailsPath
	const savedRes = await post(handle, "/api/guardrails", validBody, {
		"Content-Type": "application/json",
		Origin: handle.url,
		"X-Delivery-CSRF": handle.csrfToken,
	});
	expect(savedRes.status).toBe(200);
	expect(await savedRes.json()).toEqual(validBody);

	const persisted = JSON.parse(readFileSync(guardrailsPath, "utf8"));
	expect(persisted).toEqual(validBody);

	const reloaded = await (await fetch(`${handle.url}/api/guardrails`)).json();
	expect(reloaded).toEqual(validBody);
});

test("corrupt guardrails config recovers via GET /api/guardrails, alerts in GET /api/sessions, and repairs via POST", async () => {
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	const guardrailsPath = join(stateRoot, "monitor-guardrails.json");
	mkdirSync(stateRoot, { recursive: true });
	writeFileSync(guardrailsPath, "{ not valid json");

	const handle = startMonitorServer({
		repoRoot,
		stateRoot,
		guardrailsPath,
		providers: [],
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);

	const getRes = await fetch(`${handle.url}/api/guardrails`);
	expect(getRes.status).toBe(200);
	const getBody = await getRes.json();
	expect(getBody).toMatchObject(DEFAULT_GUARDRAILS_CONFIG);
	expect(typeof getBody.configError).toBe("string");
	expect(getBody.configError.length).toBeGreaterThan(0);

	const sessionsBody = await (await fetch(`${handle.url}/api/sessions`)).json();
	expect(sessionsBody.guardrails.alerts).toContainEqual(
		expect.objectContaining({
			kind: "config_error",
			severity: "critical",
		}),
	);

	// Repair by saving a valid config
	const repaired = { ...DEFAULT_GUARDRAILS_CONFIG, enabled: true };
	const saveRes = await post(handle, "/api/guardrails", repaired);
	expect(saveRes.status).toBe(200);
	const afterRepair = await (
		await fetch(`${handle.url}/api/guardrails`)
	).json();
	expect(afterRepair).toEqual(repaired);
});

test("GET /api/sessions is strictly read-only while POST /api/guardrails/enforce executes autoStopSpinning with lock and cooldown", async () => {
	let clock = Date.parse("2026-10-29T12:00:00.000Z");
	let tokens = 10_000;
	const stops: string[] = [];
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	const provider: SessionProvider = {
		id: "fake",
		listSessions: async () => ({
			mode: "available",
			sessions: [
				killable("fake:spin", {
					currentActivity: "Retrying same error",
					tokens: { available: true, totalTokens: tokens },
				}),
				session("fake:ro-spin", {
					currentActivity: "Retrying same error",
					tokens: { available: true, totalTokens: tokens },
				}),
				killable("fake:self", {
					currentActivity: "Retrying same error",
					tokens: { available: true, totalTokens: tokens },
				}),
			],
		}),
		stopSession: async (id) => {
			stops.push(id);
			return { ok: true, message: "stopped" };
		},
	};
	const handle = startMonitorServer({
		repoRoot,
		stateRoot,
		guardrailsPath: join(stateRoot, "monitor-guardrails.json"),
		providers: [provider],
		monitorSessionIds: new Set(["fake:self"]),
		guardrailSweepIntervalMs: 0,
		port: 0,
		now: () => new Date(clock),
	});
	handles.push(handle);

	await post(handle, "/api/guardrails", {
		enabled: true,
		maxStalledMinutes: 15,
		autoStopSpinning: true,
		monthlyUsdAlertThreshold: 500,
		maxActiveCap: 10,
	});

	// Loopback Origin and Content-Type guards protect POST /api/guardrails/enforce
	expect(
		(
			await post(
				handle,
				"/api/guardrails/enforce",
				{},
				{
					"Content-Type": "text/plain",
					Origin: handle.url,
					"X-Delivery-CSRF": handle.csrfToken,
				},
			)
		).status,
	).toBe(415);
	expect(
		(
			await post(
				handle,
				"/api/guardrails/enforce",
				{},
				{
					"Content-Type": "application/json",
					Origin: "http://evil.example",
				},
			)
		).status,
	).toBe(403);
	expect(
		await rawPost(handle.port, "/api/guardrails/enforce", "evil.example"),
	).toBe(403);

	// Poll 1, 2, 3 with high burn + identical activity across 2 minutes via GET /api/sessions
	await fetch(`${handle.url}/api/sessions`);
	clock += 60_000;
	tokens += 10_000;
	await fetch(`${handle.url}/api/sessions`);
	clock += 60_000;
	tokens += 10_000;
	const getRes = await (await fetch(`${handle.url}/api/sessions`)).json();

	// GET /api/sessions must NEVER call stopSession
	expect(stops).toEqual([]);
	expect(
		getRes.guardrails.alerts.map((a: { kind: string }) => a.kind),
	).toContain("spinning_session");
	expect(getRes.guardrails.actions).toEqual([]);

	// Explicit POST /api/guardrails/enforce triggers stop once and skips read-only & monitor self
	const enforceRes = await post(handle, "/api/guardrails/enforce", {});
	expect(enforceRes.status).toBe(200);
	const enforceBody = await enforceRes.json();
	expect(stops).toEqual(["fake:spin"]);
	expect(enforceBody.actions).toEqual([
		{ sessionId: "fake:spin", action: "stopped", reason: "stopped" },
		{
			sessionId: "fake:ro-spin",
			action: "skipped",
			reason: "Read-only session cannot be auto-stopped",
		},
		{
			sessionId: "fake:self",
			action: "skipped",
			reason: "Monitor self-protection: cannot stop monitor",
		},
	]);

	// Subsequent GET /api/sessions returns recent actions without triggering another stop
	const afterGet = await (await fetch(`${handle.url}/api/sessions`)).json();
	expect(stops).toEqual(["fake:spin"]);
	expect(afterGet.guardrails.actions).toEqual(enforceBody.actions);

	// Duplicate POST /api/guardrails/enforce within cooldown skips stopping fake:spin again
	const dupRes = await (
		await post(handle, "/api/guardrails/enforce", {})
	).json();
	expect(stops).toEqual(["fake:spin"]);
	expect(dupRes.actions[0]).toMatchObject({
		sessionId: "fake:spin",
		action: "skipped",
	});
	expect(dupRes.actions[0].reason).toMatch(/cooldown/i);
});

test("overlapping POST /api/guardrails/enforce calls respect in-flight lock and sweep timer stops cleanly", async () => {
	let clock = Date.parse("2026-10-29T12:00:00.000Z");
	let tokens = 10_000;
	let stopCalls = 0;
	let releaseStop!: () => void;
	const stopGate = new Promise<void>((resolve) => {
		releaseStop = resolve;
	});
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	const provider: SessionProvider = {
		id: "fake",
		listSessions: async () => ({
			mode: "available",
			sessions: [
				killable("fake:slow-spin", {
					currentActivity: "Looping",
					tokens: { available: true, totalTokens: tokens },
				}),
			],
		}),
		stopSession: async () => {
			stopCalls += 1;
			await stopGate;
			return { ok: true, message: "stopped" };
		},
	};
	const handle = startMonitorServer({
		repoRoot,
		stateRoot,
		guardrailsPath: join(stateRoot, "monitor-guardrails.json"),
		providers: [provider],
		guardrailSweepIntervalMs: 0,
		port: 0,
		now: () => new Date(clock),
	});
	handles.push(handle);

	await post(handle, "/api/guardrails", {
		enabled: true,
		maxStalledMinutes: 15,
		autoStopSpinning: true,
		monthlyUsdAlertThreshold: 500,
		maxActiveCap: 10,
	});

	await fetch(`${handle.url}/api/sessions`);
	clock += 60_000;
	tokens += 10_000;
	await fetch(`${handle.url}/api/sessions`);
	clock += 60_000;
	tokens += 10_000;
	await fetch(`${handle.url}/api/sessions`);

	// Trigger two overlapping enforcement requests concurrently
	const [resA, resB] = await Promise.all([
		post(handle, "/api/guardrails/enforce", {}),
		(async () => {
			await new Promise((r) => setTimeout(r, 10));
			const r = await post(handle, "/api/guardrails/enforce", {});
			releaseStop();
			return r;
		})(),
	]);
	const bodyA = await resA.json();
	const bodyB = await resB.json();
	expect(stopCalls).toBe(1);
	const allActions = [...bodyA.actions, ...bodyB.actions];
	expect(allActions).toContainEqual(
		expect.objectContaining({ sessionId: "fake:slow-spin", action: "stopped" }),
	);
	expect(allActions).toContainEqual(
		expect.objectContaining({
			sessionId: "fake:slow-spin",
			action: "skipped",
			reason: "Stop already in flight",
		}),
	);

	// Dedicated periodic sweep timer triggers enforcement and cleans up on stop()
	let timerStops = 0;
	const timerRoot = tempRepo();
	const timerStateRoot = join(timerRoot, ".delivery");
	let timerClock = Date.parse("2026-10-29T12:00:00.000Z");
	let timerTokens = 10_000;
	const timerProvider: SessionProvider = {
		id: "fake",
		listSessions: async () => ({
			mode: "available",
			sessions: [
				killable("fake:timer-spin", {
					currentActivity: "Looping",
					tokens: { available: true, totalTokens: timerTokens },
				}),
			],
		}),
		stopSession: async () => {
			timerStops += 1;
			return { ok: true, message: "stopped" };
		},
	};
	const timerHandle = startMonitorServer({
		repoRoot: timerRoot,
		stateRoot: timerStateRoot,
		guardrailsPath: join(timerStateRoot, "monitor-guardrails.json"),
		providers: [timerProvider],
		guardrailSweepIntervalMs: 25,
		guardrailCooldownMs: 1,
		port: 0,
		now: () => new Date(timerClock),
	});
	handles.push(timerHandle);

	await post(timerHandle, "/api/guardrails", {
		enabled: true,
		maxStalledMinutes: 15,
		autoStopSpinning: true,
		monthlyUsdAlertThreshold: 500,
		maxActiveCap: 10,
	});
	await fetch(`${timerHandle.url}/api/sessions`);
	timerClock += 60_000;
	timerTokens += 10_000;
	await fetch(`${timerHandle.url}/api/sessions`);
	timerClock += 60_000;
	timerTokens += 10_000;
	await fetch(`${timerHandle.url}/api/sessions`);

	await new Promise((r) => setTimeout(r, 70));
	expect(timerStops).toBeGreaterThanOrEqual(1);
	timerHandle.stop();
	const callsAfterStop = timerStops;
	await new Promise((r) => setTimeout(r, 70));
	expect(timerStops).toBe(callsAfterStop);
});

test("guardrail sweep timer does not leak on bind failure, skips overlapping ticks, and skips polling when autoStopSpinning is false", async () => {
	// 1. Bind failure must not leak sweepTimer
	const repoRoot = tempRepo();
	const stateRoot = join(repoRoot, ".delivery");
	const guardrailsFile = join(stateRoot, "monitor-guardrails.json");
	const occupied = startMonitorServer({
		repoRoot,
		stateRoot,
		guardrailsPath: guardrailsFile,
		providers: [],
		guardrailSweepIntervalMs: 0,
		port: 0,
	});
	handles.push(occupied);
	await post(occupied, "/api/guardrails", {
		enabled: true,
		maxStalledMinutes: 15,
		autoStopSpinning: true,
		monthlyUsdAlertThreshold: 500,
		maxActiveCap: 10,
	});

	let leakedPolls = 0;
	const leakProvider: SessionProvider = {
		id: "leak-check",
		listSessions: async () => {
			leakedPolls += 1;
			return { mode: "available", sessions: [] };
		},
	};
	expect(() =>
		startMonitorServer({
			repoRoot,
			stateRoot,
			guardrailsPath: guardrailsFile,
			providers: [leakProvider],
			guardrailSweepIntervalMs: 10,
			port: occupied.port,
		}),
	).toThrow();
	await new Promise((r) => setTimeout(r, 60));
	expect(leakedPolls).toBe(0);

	// 2. Overlapping sweep ticks are skipped while a slow sweep is in flight
	let slowPolls = 0;
	let releaseSlow!: () => void;
	const slowGate = new Promise<void>((resolve) => {
		releaseSlow = resolve;
	});
	const slowProvider: SessionProvider = {
		id: "slow-poll",
		listSessions: async () => {
			slowPolls += 1;
			await slowGate;
			return { mode: "available", sessions: [] };
		},
	};
	const slowHandle = startMonitorServer({
		repoRoot,
		stateRoot,
		guardrailsPath: guardrailsFile,
		providers: [slowProvider],
		guardrailSweepIntervalMs: 10,
		port: 0,
	});
	handles.push(slowHandle);
	await new Promise((r) => setTimeout(r, 65));
	expect(slowPolls).toBe(1);
	releaseSlow();
	slowHandle.stop();

	// 3. Background sweep skips provider polling when enabled=true but autoStopSpinning=false
	const alertOnlyRoot = tempRepo();
	const alertOnlyState = join(alertOnlyRoot, ".delivery");
	const alertOnlyFile = join(alertOnlyState, "monitor-guardrails.json");
	let alertOnlyPolls = 0;
	const alertOnlyProvider: SessionProvider = {
		id: "alert-only",
		listSessions: async () => {
			alertOnlyPolls += 1;
			return { mode: "available", sessions: [] };
		},
	};
	const alertOnlyHandle = startMonitorServer({
		repoRoot: alertOnlyRoot,
		stateRoot: alertOnlyState,
		guardrailsPath: alertOnlyFile,
		providers: [alertOnlyProvider],
		guardrailSweepIntervalMs: 10,
		port: 0,
	});
	handles.push(alertOnlyHandle);
	await post(alertOnlyHandle, "/api/guardrails", {
		enabled: true,
		maxStalledMinutes: 15,
		autoStopSpinning: false,
		monthlyUsdAlertThreshold: 500,
		maxActiveCap: 10,
	});
	await new Promise((r) => setTimeout(r, 60));
	expect(alertOnlyPolls).toBe(0);
});

test("GET /api/sessions caches provider results per provider TTL (30s cursor-cloud, 5s local) and refreshes after expiry", async () => {
	let clock = NOW.getTime();
	let cloudCalls = 0;
	let localCalls = 0;
	const cloudProvider: SessionProvider = {
		id: "cursor-cloud",
		listSessions: async () => {
			cloudCalls += 1;
			return {
				mode: "available",
				sessions: [
					session(`cursor-cloud:c${cloudCalls}`, {
						provider: "cursor-cloud",
						runtime: "cloud",
					}),
				],
			};
		},
	};
	const localProvider: SessionProvider = {
		id: "delivery",
		listSessions: async () => {
			localCalls += 1;
			return {
				mode: "available",
				sessions: [
					session(`delivery:l${localCalls}`, {
						provider: "delivery",
						runtime: "local",
					}),
				],
			};
		},
	};
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers: [cloudProvider, localProvider],
		guardrailSweepIntervalMs: 0,
		port: 0,
		now: () => new Date(clock),
	});
	handles.push(handle);

	// t = 0s: initial fetch polls both providers
	const r1 = MonitorSnapshot.parse(
		await (await fetch(`${handle.url}/api/sessions`)).json(),
	);
	expect(cloudCalls).toBe(1);
	expect(localCalls).toBe(1);
	expect(r1.sessions.map((s) => s.id).sort()).toEqual([
		"cursor-cloud:c1",
		"delivery:l1",
	]);

	// t = 4s: within both TTLs -> both served from cache
	clock += 4_000;
	const r2 = MonitorSnapshot.parse(
		await (await fetch(`${handle.url}/api/sessions`)).json(),
	);
	expect(cloudCalls).toBe(1);
	expect(localCalls).toBe(1);
	expect(r2.sessions.map((s) => s.id).sort()).toEqual([
		"cursor-cloud:c1",
		"delivery:l1",
	]);

	// t = 6s: local TTL (5s) expired, cursor-cloud TTL (30s) still warm
	clock += 2_000;
	const r3 = MonitorSnapshot.parse(
		await (await fetch(`${handle.url}/api/sessions`)).json(),
	);
	expect(cloudCalls).toBe(1);
	expect(localCalls).toBe(2);
	expect(r3.sessions.map((s) => s.id).sort()).toEqual([
		"cursor-cloud:c1",
		"delivery:l2",
	]);

	// t = 31s: cursor-cloud TTL (30s) expired -> both refresh
	clock += 25_000;
	const r4 = MonitorSnapshot.parse(
		await (await fetch(`${handle.url}/api/sessions`)).json(),
	);
	expect(cloudCalls).toBe(2);
	expect(localCalls).toBe(3);
	expect(r4.sessions.map((s) => s.id).sort()).toEqual([
		"cursor-cloud:c2",
		"delivery:l3",
	]);
});

test("startMonitorServer honors injectable providerCacheTtlMs and defaultProviderTtlMs", async () => {
	let clock = NOW.getTime();
	let cloudCalls = 0;
	let localCalls = 0;
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers: [
			{
				id: "cursor-cloud",
				listSessions: async () => {
					cloudCalls += 1;
					return { mode: "available", sessions: [] };
				},
			},
			{
				id: "claude-code",
				listSessions: async () => {
					localCalls += 1;
					return { mode: "available", sessions: [] };
				},
			},
		],
		providerCacheTtlMs: { "cursor-cloud": 10_000 },
		defaultProviderTtlMs: 0,
		guardrailSweepIntervalMs: 0,
		port: 0,
		now: () => new Date(clock),
	});
	handles.push(handle);

	await fetch(`${handle.url}/api/sessions`);
	expect(cloudCalls).toBe(1);
	expect(localCalls).toBe(1);

	// Same clock: local has TTL 0 so it re-polls; cursor-cloud has 10s TTL so it serves cache
	await fetch(`${handle.url}/api/sessions`);
	expect(cloudCalls).toBe(1);
	expect(localCalls).toBe(2);

	clock += 10_000;
	await fetch(`${handle.url}/api/sessions`);
	expect(cloudCalls).toBe(2);
	expect(localCalls).toBe(3);
});

test("concurrent requests across /api/sessions, /api/collisions, and /api/timeline deduplicate in-flight provider polls", async () => {
	let providerCalls = 0;
	let releasePoll!: () => void;
	const pollGate = new Promise<void>((resolve) => {
		releasePoll = resolve;
	});
	const slowProvider: SessionProvider = {
		id: "cursor-cloud",
		listSessions: async () => {
			providerCalls += 1;
			await pollGate;
			return {
				mode: "available",
				sessions: [
					session("cursor-cloud:shared", {
						provider: "cursor-cloud",
						runtime: "cloud",
					}),
				],
			};
		},
	};
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers: [slowProvider],
		gitRunner: async () => ({ code: 0, stdout: "", stderr: "" }),
		guardrailSweepIntervalMs: 0,
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);

	const pSessions = fetch(`${handle.url}/api/sessions`);
	const pCollisions = fetch(`${handle.url}/api/collisions`);
	const pTimeline = fetch(`${handle.url}/api/timeline?window=24h`);
	let results: Response[];
	try {
		await new Promise((r) => setTimeout(r, 15));
		expect(providerCalls).toBe(1);
	} finally {
		releasePoll();
		results = await Promise.all([pSessions, pCollisions, pTimeline]);
	}
	const [rSessions, rCollisions, rTimeline] = results as [
		Response,
		Response,
		Response,
	];
	expect(rSessions.status).toBe(200);
	expect(rCollisions.status).toBe(200);
	expect(rTimeline.status).toBe(200);
	expect(providerCalls).toBe(1);
});

test("GET /api/sessions?refresh=1 bypasses cache TTL for healthy providers while respecting active cursor-cloud 429 backoff", async () => {
	let clock = NOW.getTime();
	let localCalls = 0;
	let cloudUpstreamCalls = 0;
	let cloudStatus: 200 | 429 = 200;

	const cloudFetch = (async (input: unknown) => {
		const url = new URL(String(input));
		if (url.pathname !== "/v0/agents") {
			return new Response("{}", { status: 404 });
		}
		cloudUpstreamCalls += 1;
		if (cloudStatus === 429) {
			return new Response(JSON.stringify({ error: "rate limited" }), {
				status: 429,
				headers: {
					"Content-Type": "application/json",
					"Retry-After": "15",
				},
			});
		}
		return new Response(
			JSON.stringify({
				agents: [
					{
						id: "bc-keep",
						name: "Cloud task",
						status: "RUNNING",
						createdAt: "2026-10-29T11:50:00.000Z",
					},
				],
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	}) as unknown as typeof fetch;

	const cloudProvider = createCursorCloudProvider({
		env: { CURSOR_API_KEY: "crsr_test_key_999" },
		apiBaseUrl: "https://api.example.test",
		fetchFn: cloudFetch,
	});
	const localProvider: SessionProvider = {
		id: "delivery",
		listSessions: async () => {
			localCalls += 1;
			return {
				mode: "available",
				sessions: [session(`delivery:r${localCalls}`)],
			};
		},
	};
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers: [cloudProvider, localProvider],
		guardrailSweepIntervalMs: 0,
		port: 0,
		now: () => new Date(clock),
	});
	handles.push(handle);

	// 1. Initial load succeeds for both providers
	const first = MonitorSnapshot.parse(
		await (await fetch(`${handle.url}/api/sessions`)).json(),
	);
	expect(localCalls).toBe(1);
	expect(cloudUpstreamCalls).toBe(1);
	expect(first.sessions.map((s) => s.id)).toContain("cursor-cloud:bc-keep");

	// 2. Within TTL, ?refresh=1 bypasses cache for both healthy providers; cloud hits 429 (15s backoff)
	clock += 2_000;
	cloudStatus = 429;
	const second = MonitorSnapshot.parse(
		await (await fetch(`${handle.url}/api/sessions?refresh=1`)).json(),
	);
	expect(localCalls).toBe(2);
	expect(cloudUpstreamCalls).toBe(2);
	const cloudRow = second.providers.find((p) => p.provider === "cursor-cloud");
	expect(cloudRow?.mode).toBe("degraded");
	expect(cloudRow?.message).toContain("429");
	expect(second.sessions.map((s) => s.id)).toContain("cursor-cloud:bc-keep");

	// 3. Still inside 15s backoff window (+5s): ?refresh=1 re-polls local, but cloud skips upstream fetch!
	clock += 5_000;
	cloudStatus = 200;
	const third = MonitorSnapshot.parse(
		await (await fetch(`${handle.url}/api/sessions?refresh=1`)).json(),
	);
	expect(localCalls).toBe(3);
	expect(cloudUpstreamCalls).toBe(2);
	expect(third.providers.find((p) => p.provider === "cursor-cloud")?.mode).toBe(
		"degraded",
	);
	expect(third.sessions.map((s) => s.id)).toContain("cursor-cloud:bc-keep");

	// 4. After 15s backoff expires (+10s more = 15s since 429), normal GET /api/sessions recovers cloud
	clock += 10_000;
	const fourth = MonitorSnapshot.parse(
		await (await fetch(`${handle.url}/api/sessions`)).json(),
	);
	expect(cloudUpstreamCalls).toBe(3);
	expect(
		fourth.providers.find((p) => p.provider === "cursor-cloud")?.mode,
	).toBe("available");
});

function deferred() {
	let release: () => void = () => {};
	const promise = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { promise, release };
}

/** Fails the test fast instead of hanging when a request joins a stuck poll. */
function soon<T>(promise: Promise<T>, label: string): Promise<T> {
	return Promise.race([
		promise,
		new Promise<never>((_, reject) =>
			setTimeout(() => reject(new Error(`timed out: ${label}`)), 1_000),
		),
	]);
}

async function until(condition: () => boolean): Promise<void> {
	for (let i = 0; i < 500 && !condition(); i++) {
		await new Promise((resolve) => setTimeout(resolve, 2));
	}
	expect(condition()).toBe(true);
}

/** A killable provider whose live session list and poll timing the test controls. */
function liveProvider(id = "fake") {
	const state = {
		live: [`${id}:1`],
		polls: 0,
		stops: [] as string[],
		holdPoll: new Map<number, Promise<void>>(),
		holdStop: undefined as Promise<void> | undefined,
	};
	const provider: SessionProvider = {
		id,
		listSessions: async () => {
			state.polls += 1;
			const sessions = state.live.map((s) => killable(s, { provider: id }));
			await state.holdPoll.get(state.polls);
			return { mode: "available", sessions };
		},
		stopSession: async (sessionId) => {
			state.stops.push(sessionId);
			await state.holdStop;
			state.live = state.live.filter((s) => s !== sessionId);
			return { ok: true, message: "stopped" };
		},
	};
	return { state, provider };
}

const sessionIds = async (handle: MonitorServerHandle, query = "") =>
	MonitorSnapshot.parse(
		await (await fetch(`${handle.url}/api/sessions${query}`)).json(),
	).sessions.map((s) => s.id);

test("every stop route discovers a session started inside the cache TTL", async () => {
	const routes = [
		{
			path: "/api/emergency-stop",
			body: {
				sessions: true,
				workers: false,
				claudeDesktop: false,
				cursorIde: false,
			},
		},
		{ path: "/api/sessions/kill-all", body: { targetIds: ["fake:new"] } },
		{ path: "/api/sessions/fake:new/kill", body: {} },
	];
	for (const route of routes) {
		const { state, provider } = liveProvider();
		const handle = start([provider]);
		expect(await sessionIds(handle)).toEqual(["fake:1"]);

		state.live.push("fake:new");
		const res = await post(handle, route.path, route.body);
		expect(res.status).toBe(200);
		expect(state.stops).toContain("fake:new");
	}
});

test("a stop route starts a fresh poll instead of joining one already in flight", async () => {
	const { state, provider } = liveProvider();
	const handle = start([provider]);
	const stuck = deferred();
	state.holdPoll.set(1, stuck.promise);

	const pending = fetch(`${handle.url}/api/sessions`);
	try {
		await until(() => state.polls === 1);
		state.live.push("fake:new");
		const res = await soon(
			post(handle, "/api/sessions/fake:new/kill", {}),
			"kill",
		);
		expect(res.status).toBe(200);
		expect(state.stops).toEqual(["fake:new"]);
	} finally {
		stuck.release();
		await pending;
	}
});

test("a poll in flight across a stop is neither joined afterwards nor cached", async () => {
	const { state, provider } = liveProvider();
	const handle = start([provider]);
	const stop = deferred();
	const stale = deferred();
	state.holdStop = stop.promise;
	state.holdPoll.set(2, stale.promise);

	const kill = post(handle, "/api/sessions/fake:1/kill", {});
	await until(() => state.stops.length === 1);
	const preStop = sessionIds(handle, "?refresh=1");
	try {
		await until(() => state.polls === 2);
		stop.release();
		expect((await kill).status).toBe(200);

		expect(await soon(sessionIds(handle), "post-stop GET")).toEqual([]);
		expect(state.polls).toBe(3);
	} finally {
		stale.release();
	}
	expect(await preStop).toEqual(["fake:1"]);
	expect(await sessionIds(handle)).toEqual([]);
	expect(state.polls).toBe(3);
});

test("a transient failed poll is not cached", async () => {
	let polls = 0;
	const handle = start([
		{
			id: "fake",
			listSessions: async () => {
				polls += 1;
				return polls === 1
					? { mode: "failed", message: "HTTP 500", sessions: [] }
					: { mode: "available", sessions: [session("fake:1")] };
			},
		},
	]);

	expect(await sessionIds(handle)).toEqual([]);
	expect(await sessionIds(handle)).toEqual(["fake:1"]);
	expect(await sessionIds(handle)).toEqual(["fake:1"]);
	expect(polls).toBe(2);
});

test("a successful follow-up invalidates the provider cache and a failed one does not", async () => {
	let status = 500;
	const { state, provider } = liveProvider("cursor-cloud");
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers: [provider],
		followupDeps: {
			env: { CURSOR_API_KEY: "test-key" },
			fetchFn: (async () =>
				new Response("{}", { status })) as unknown as typeof fetch,
		},
		guardrailSweepIntervalMs: 0,
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);
	const followup = () =>
		post(handle, "/api/sessions/cursor-cloud:1/followup", { text: "go" });

	await sessionIds(handle);
	await followup();
	await sessionIds(handle);
	expect(state.polls).toBe(1);

	status = 200;
	await followup();
	await sessionIds(handle);
	expect(state.polls).toBe(2);
});

test("a stopped system target invalidates every provider cache", async () => {
	const cloud = liveProvider("cursor-cloud");
	const local = liveProvider("delivery");
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers: [cloud.provider, local.provider],
		emergencyStopExecutor: {
			stopSystemTargets: async () => [
				{
					id: "worker:42",
					category: "worker",
					ok: true,
					status: "stopped",
					message: "stopped",
				},
			],
		},
		guardrailSweepIntervalMs: 0,
		port: 0,
		now: () => NOW,
	});
	handles.push(handle);

	await sessionIds(handle);
	await post(handle, "/api/emergency-stop", {
		sessions: false,
		workers: true,
		claudeDesktop: false,
		cursorIde: false,
	});
	await sessionIds(handle);
	expect([cloud.state.polls, local.state.polls]).toEqual([2, 2]);
});

test("cursor-cloud default TTL serves cache at 29,999 ms and re-polls at 30,000 ms", async () => {
	let clock = NOW.getTime();
	const { state, provider } = liveProvider("cursor-cloud");
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers: [provider],
		guardrailSweepIntervalMs: 0,
		port: 0,
		now: () => new Date(clock),
	});
	handles.push(handle);

	await sessionIds(handle);
	clock += 29_999;
	await sessionIds(handle);
	expect(state.polls).toBe(1);
	clock += 1;
	await sessionIds(handle);
	expect(state.polls).toBe(2);
});

test("cached cursor-cloud replays do not distort burn rates while local providers re-poll", async () => {
	let clock = NOW.getTime();
	let tokens = 10_000;
	let localPolls = 0;
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
		providers: [
			{
				id: "cursor-cloud",
				listSessions: async () => ({
					mode: "available",
					sessions: [
						session("cursor-cloud:burn", {
							provider: "cursor-cloud",
							tokens: { available: true, totalTokens: tokens },
						}),
					],
				}),
			},
			{
				id: "delivery",
				listSessions: async () => {
					localPolls += 1;
					return { mode: "available", sessions: [] };
				},
			},
		],
		guardrailSweepIntervalMs: 0,
		port: 0,
		now: () => new Date(clock),
	});
	handles.push(handle);
	const rate = async () => {
		const body = await (await fetch(`${handle.url}/api/sessions`)).json();
		return body.sessions[0].cost.tokensPerMinute;
	};

	const initial = await rate();
	tokens += 6_000;
	clock += 10_000;
	expect(await rate()).toBe(initial);
	clock += 10_000;
	expect(await rate()).toBe(initial);
	expect(localPolls).toBe(3);
	clock += 10_000;
	// 6,000 new tokens over the 30 s between the two real cloud observations.
	expect(await rate()).toBe(12_000);
});

async function stalledCloudGuardrails() {
	let clock = NOW.getTime();
	const state = {
		retryAfter: undefined as string | undefined,
		polls: 0,
		stopCalls: [] as string[],
	};
	const cloud = createCursorCloudProvider({
		env: { CURSOR_API_KEY: "crsr_test_key_999" },
		apiBaseUrl: "https://api.example.test",
		fetchFn: (async (input: unknown) => {
			const url = new URL(String(input));
			if (url.pathname.endsWith("/stop")) {
				state.stopCalls.push(url.pathname);
				return new Response("{}", { status: 200 });
			}
			state.polls += 1;
			if (state.retryAfter !== undefined) {
				return new Response("limited", {
					status: 429,
					headers: { "Retry-After": state.retryAfter },
				});
			}
			return new Response(
				JSON.stringify({
					agents: [
						{
							id: "bc-healthy",
							status: "RUNNING",
							createdAt: "2026-10-29T11:50:00.000Z",
							usage: { totalTokens: 500 },
						},
					],
				}),
				{ status: 200 },
			);
		}) as unknown as typeof fetch,
	});
	const repoRoot = tempRepo();
	const handle = startMonitorServer({
		repoRoot,
		guardrailsPath: join(repoRoot, ".delivery", "monitor-guardrails.json"),
		providers: [cloud],
		guardrailSweepIntervalMs: 0,
		port: 0,
		now: () => new Date(clock),
	});
	handles.push(handle);
	await post(handle, "/api/guardrails", {
		enabled: true,
		maxStalledMinutes: 2,
		autoStopSpinning: true,
		monthlyUsdAlertThreshold: 500,
		maxActiveCap: 10,
	});
	const sweepAt = async (seconds: number) => {
		clock = NOW.getTime() + seconds * 1000;
		return handle.enforceGuardrailsNow();
	};
	return { handle, state, sweepAt };
}

const BC_HEALTHY_STOP = "/v0/agents/bc-healthy/stop";

test("guardrail auto-stop ignores degraded cursor-cloud data past the stall threshold", async () => {
	const { state, sweepAt } = await stalledCloudGuardrails();

	for (const seconds of [0, 60, 110]) await sweepAt(seconds);
	state.retryAfter = "90";
	const degraded = await sweepAt(140);
	expect(state.polls).toBe(4);
	expect(degraded.alerts).toEqual([]);
	expect(state.stopCalls).toEqual([]);
});

test("guardrail stall clock restarts when cursor-cloud recovers from a 429 backoff", async () => {
	const { state, sweepAt } = await stalledCloudGuardrails();

	await sweepAt(0);
	await sweepAt(60);
	state.retryAfter = "20";
	await sweepAt(90);
	state.retryAfter = undefined;
	// Recovery inside the 2 minute polling gap, so only degradation can reset.
	await sweepAt(115);
	expect(state.polls).toBe(4);
	// 145 s after the first sample, but only 30 s after recovery.
	await sweepAt(145);
	await sweepAt(175);
	expect(state.stopCalls).toEqual([]);
	await sweepAt(235);
	expect(state.stopCalls).toEqual([BC_HEALTHY_STOP]);
});

test("a guardrail auto-stop evicts the provider cache at the same clock time", async () => {
	const { handle, state, sweepAt } = await stalledCloudGuardrails();

	for (const seconds of [0, 60, 120]) await sweepAt(seconds);
	expect(state.stopCalls).toEqual([BC_HEALTHY_STOP]);
	const polls = state.polls;
	await sessionIds(handle);
	expect(state.polls).toBe(polls + 1);
});

test("POST /api/emergency-stop reports degraded and failed providers as skipped", async () => {
	const degraded: SessionProvider = {
		id: "limited",
		listSessions: async () => ({ mode: "degraded", sessions: [] }),
	};
	const handle = start([
		degraded,
		fakeProvider("broken", [], "failed", "boom"),
		fakeProvider("missing", [], "absent"),
		fakeProvider("healthy", []),
	]);

	const res = await post(handle, "/api/emergency-stop", {
		sessions: true,
		workers: false,
		claudeDesktop: false,
		cursorIde: false,
	});
	const body = await res.json();
	expect(body.skipped).toBe(2);
	expect(body.results).toEqual(
		["limited:degraded", "broken:failed"].map((entry) => {
			const [id, mode] = entry.split(":");
			return {
				id,
				category: "session",
				ok: false,
				status: "skipped",
				message: `Provider ${id} is ${mode}; session discovery may be incomplete`,
			};
		}),
	);
});
