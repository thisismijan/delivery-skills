import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDeliveryWorkerProvider } from "./delivery-worker-provider";
import { type MonitorServerHandle, startMonitorServer } from "./monitor-server";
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
	const handle = startMonitorServer({
		repoRoot: tempRepo(),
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
	for (const badge of ["canKill", "hasTokens", "hasLiveActivity"]) {
		expect(html).toContain(badge);
	}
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
	const handle = startMonitorServer({ repoRoot, port: 0, now: () => NOW });
	handles.push(handle);
	const snapshot = MonitorSnapshot.parse(
		await (await fetch(`${handle.url}/api/sessions?runId=run1`)).json(),
	);
	expect(snapshot.sessions.map((s) => s.id)).toEqual(["delivery:run1:WORK-1"]);
	expect(snapshot.providers.map((p) => p.provider)).toEqual(["delivery"]);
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
