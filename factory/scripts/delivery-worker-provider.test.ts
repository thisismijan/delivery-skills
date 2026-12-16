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
	createDeliveryWorkerProvider,
	parseKeysTable,
} from "./delivery-worker-provider";
import type { AgentSession } from "./monitor-types";
import type { SandboxHost } from "./sandbox-run";

const hasControlChar = (text: string | undefined): boolean =>
	[...(text ?? "")].some((c) => {
		const code = c.charCodeAt(0);
		return code < 32 || code === 127;
	});

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const NOW = new Date("2026-10-29T12:00:00.000Z");
const minutesAgo = (minutes: number) =>
	new Date(NOW.getTime() - minutes * 60_000);

const VALID_SANDBOX = {
	version: 1,
	engine: "docker",
	image: "node:22",
	network: "none",
	env: [],
	setup: [],
	worker: ["claude", "{key}"],
	approval: { who: "op", words: "yes", at: "2026-10-29T10:00:00.000Z" },
};

function repo(): { repoRoot: string; stateRoot: string } {
	const repoRoot = mkdtempSync(join(tmpdir(), "monitor-provider-"));
	dirs.push(repoRoot);
	const stateRoot = join(repoRoot, ".delivery");
	mkdirSync(join(stateRoot, "workers"), { recursive: true });
	mkdirSync(join(stateRoot, "runs"), { recursive: true });
	mkdirSync(join(stateRoot, "packets"), { recursive: true });
	return { repoRoot, stateRoot };
}

function keysTable(
	rows: { key: string; title: string; mr?: string; status: string }[],
): string {
	return [
		"# Run",
		"",
		"## Keys",
		"| Key | Title | Stage | MR | Blocked by | Status |",
		"|---|---|---|---|---|---|",
		...rows.map(
			(r) =>
				`| ${r.key} | ${r.title} | execute | ${r.mr ?? "-"} | - | ${r.status} |`,
		),
		"",
	].join("\n");
}

function dispatch(
	stateRoot: string,
	runId: string,
	workers: { key: string; dispatchedAt: string; finishedAt?: string }[],
): void {
	mkdirSync(join(stateRoot, "workers", runId), { recursive: true });
	writeFileSync(
		join(stateRoot, "workers", runId, "dispatch.json"),
		JSON.stringify({ workers }),
	);
}

function journal(
	stateRoot: string,
	runId: string,
	key: string,
	content: string,
	mtime: Date,
): void {
	const path = join(stateRoot, "workers", runId, `${key}.md`);
	writeFileSync(path, content);
	utimesSync(path, mtime, mtime);
}

function ledger(stateRoot: string, runId: string, content: string): void {
	writeFileSync(join(stateRoot, "runs", `${runId}.md`), content);
}

function spend(
	stateRoot: string,
	runId: string,
	unit: "tokens" | "usd" | "dispatches",
	spent: number,
): void {
	writeFileSync(
		join(stateRoot, "runs", `${runId}.spend.json`),
		JSON.stringify({
			version: 1,
			runId,
			generation: 0,
			limit: 100000,
			unit,
			softFraction: 0.5,
			spent,
			source: "host-tokens",
			dispatchesByTier: { standard: 0, frontier: 0, lens: 0 },
			checkpoints: [],
			approvedCeiling: 100000,
			softArmed: true,
			entries: [],
		}),
	);
}

function byId(sessions: AgentSession[], id: string): AgentSession {
	const found = sessions.find((s) => s.id === id);
	if (!found) throw new Error(`missing session ${id}`);
	return found;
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
				out[path] = `${statSync(path).mtimeMs}:${readFileSync(path, "utf8")}`;
			}
		}
	};
	walk(root);
	return out;
}

function seedMixedRun(stateRoot: string): void {
	ledger(
		stateRoot,
		"run1",
		keysTable([
			{
				key: "WORK-1",
				title: "Fix a\\|b parser",
				mr: "!12",
				status: "[implementing]",
			},
			{ key: "WORK-2", title: "Idle task", status: "[waiting: review]" },
			{ key: "WORK-3", title: "Done task", mr: "none", status: "[go !5]" },
		]),
	);
	dispatch(stateRoot, "run1", [
		{ key: "WORK-1", dispatchedAt: minutesAgo(60).toISOString() },
		{ key: "WORK-2", dispatchedAt: minutesAgo(120).toISOString() },
		{
			key: "WORK-3",
			dispatchedAt: "2026-10-29T10:00:00.000Z",
			finishedAt: "2026-10-29T10:30:00.000Z",
		},
	]);
	journal(
		stateRoot,
		"run1",
		"WORK-1",
		keysTable([
			{ key: "WORK-1", title: "Fix a\\|b parser", status: "[implementing]" },
		]),
		minutesAgo(5),
	);
	journal(
		stateRoot,
		"run1",
		"WORK-2",
		keysTable([
			{ key: "WORK-2", title: "Idle task", status: "[waiting: review]" },
		]),
		minutesAgo(60),
	);
	journal(
		stateRoot,
		"run1",
		"WORK-3",
		keysTable([{ key: "WORK-3", title: "Done task", status: "[go !5]" }]),
		minutesAgo(90),
	);
}

test("parseKeysTable unescapes pipes, resolves columns by header and drops placeholder MRs", () => {
	const table = parseKeysTable(
		keysTable([
			{ key: "WORK-1", title: "a\\|b", mr: "!12", status: "[go !12]" },
			{ key: "WORK-2", title: "plain", mr: "#42", status: "[x]" },
			{ key: "WORK-3", title: "t3", mr: "-", status: "[x]" },
			{ key: "WORK-4", title: "t4", mr: "N/A", status: "[x]" },
			{ key: "WORK-5", title: "t5", mr: "None", status: "[x]" },
			{ key: "WORK-6", title: "t6", mr: "--", status: "[x]" },
			{ key: "WORK-7", title: "t7", mr: "", status: "[x]" },
		]),
	);
	expect(table.get("WORK-1")).toEqual({
		title: "a|b",
		mr: "!12",
		status: "[go !12]",
	});
	expect(table.get("WORK-2")).toEqual({
		title: "plain",
		mr: "#42",
		status: "[x]",
	});
	for (const key of ["WORK-3", "WORK-4", "WORK-5", "WORK-6", "WORK-7"]) {
		expect(table.get(key)?.mr).toBeUndefined();
	}
	expect(table.size).toBe(7);
});

test("parseKeysTable returns an empty map when there is no Keys section", () => {
	expect(parseKeysTable("# Run\n\nnothing here\n").size).toBe(0);
});

test("active, idle and reconciled finished workers render with accurate fields", async () => {
	const { repoRoot, stateRoot } = repo();
	seedMixedRun(stateRoot);
	const result = await createDeliveryWorkerProvider({
		repoRoot,
		env: {},
	}).listSessions(NOW);
	expect(result.mode).toBe("available");
	expect(result.message).toBeUndefined();
	expect(result.sessions).toHaveLength(3);

	const active = byId(result.sessions, "delivery:run1:WORK-1");
	expect(active.provider).toBe("delivery");
	expect(active.runtime).toBe("local");
	expect(active.status).toBe("active");
	expect(active.task).toBe("Fix a|b parser");
	expect(active.startedAt).toBe(minutesAgo(60).toISOString());
	expect(active.durationSeconds).toBe(3600);
	expect(active.currentActivity).toBe("[implementing]");
	expect(active.capabilities.hasLiveActivity).toBe(true);
	expect(active.delivery).toMatchObject({
		runId: "run1",
		key: "WORK-1",
		mr: "!12",
	});

	const idle = byId(result.sessions, "delivery:run1:WORK-2");
	expect(idle.status).toBe("idle");
	expect(idle.durationSeconds).toBe(7200);
	expect(idle.task).toBe("Idle task");
	expect(idle.currentActivity).toBe("[waiting: review] (idle 60m)");

	const finished = byId(result.sessions, "delivery:run1:WORK-3");
	expect(finished.status).toBe("finished");
	expect(finished.durationSeconds).toBe(1800);
	expect(finished.currentActivity).toBe("Finished ([go !5])");
	expect(finished.capabilities.hasLiveActivity).toBe(true);
	expect(finished.delivery?.mr).toBeUndefined();
});

test("a finished worker without a journal reports finishedAt and no live activity", async () => {
	const { repoRoot, stateRoot } = repo();
	dispatch(stateRoot, "run1", [
		{
			key: "WORK-9",
			dispatchedAt: "2026-10-29T10:00:00.000Z",
			finishedAt: "2026-10-29T10:10:00.000Z",
		},
	]);
	const result = await createDeliveryWorkerProvider({
		repoRoot,
		env: {},
	}).listSessions(NOW);
	const session = byId(result.sessions, "delivery:run1:WORK-9");
	expect(session.status).toBe("finished");
	expect(session.task).toBe("WORK-9");
	expect(session.durationSeconds).toBe(600);
	expect(session.currentActivity).toBe("Finished at 2026-10-29T10:10:00.000Z");
	expect(session.capabilities.hasLiveActivity).toBe(false);
});

test("a live worker whose journal status is terminal is finished", async () => {
	const { repoRoot, stateRoot } = repo();
	dispatch(stateRoot, "run1", [
		{ key: "WORK-4", dispatchedAt: minutesAgo(30).toISOString() },
	]);
	journal(
		stateRoot,
		"run1",
		"WORK-4",
		keysTable([{ key: "WORK-4", title: "t", status: "[go !7]" }]),
		minutesAgo(1),
	);
	const result = await createDeliveryWorkerProvider({
		repoRoot,
		env: {},
	}).listSessions(NOW);
	const session = byId(result.sessions, "delivery:run1:WORK-4");
	expect(session.status).toBe("finished");
	expect(session.currentActivity).toBe("Finished ([go !7])");
	expect(session.durationSeconds).toBe(1800);
});

test("a live worker with no journal waits for the worker journal", async () => {
	const { repoRoot, stateRoot } = repo();
	dispatch(stateRoot, "run1", [
		{ key: "WORK-5", dispatchedAt: minutesAgo(2).toISOString() },
	]);
	const result = await createDeliveryWorkerProvider({
		repoRoot,
		env: {},
	}).listSessions(NOW);
	const session = byId(result.sessions, "delivery:run1:WORK-5");
	expect(session.status).toBe("active");
	expect(session.currentActivity).toBe("Waiting for worker journal");
	expect(session.capabilities.hasLiveActivity).toBe(false);
});

test("single-worker token spend is reported on the row while multi-worker spend is not double-counted", async () => {
	const { repoRoot, stateRoot } = repo();
	dispatch(stateRoot, "solo", [
		{ key: "WORK-1", dispatchedAt: minutesAgo(10).toISOString() },
	]);
	spend(stateRoot, "solo", "tokens", 500);
	dispatch(stateRoot, "pair", [
		{ key: "WORK-2", dispatchedAt: minutesAgo(10).toISOString() },
		{ key: "WORK-3", dispatchedAt: minutesAgo(10).toISOString() },
	]);
	spend(stateRoot, "pair", "tokens", 1000);
	const { sessions } = await createDeliveryWorkerProvider({
		repoRoot,
		env: {},
	}).listSessions(NOW);

	const solo = byId(sessions, "delivery:solo:WORK-1");
	expect(solo.tokens).toEqual({ available: true, totalTokens: 500 });
	expect(solo.capabilities.hasTokens).toBe(true);
	expect(solo.delivery?.runTokens).toBe(500);

	for (const id of ["delivery:pair:WORK-2", "delivery:pair:WORK-3"]) {
		const row = byId(sessions, id);
		expect(row.tokens).toEqual({
			available: false,
			reason: "Run token spend is shared across multiple workers",
		});
		expect(row.capabilities.hasTokens).toBe(false);
		expect(row.delivery?.runTokens).toBe(1000);
	}
	const summed = sessions.reduce(
		(sum, s) => sum + (s.tokens.available ? s.tokens.totalTokens : 0),
		0,
	);
	expect(summed).toBe(500);
});

test("missing and non-token spend records report tokens as unavailable with a reason", async () => {
	const { repoRoot, stateRoot } = repo();
	dispatch(stateRoot, "nospend", [
		{ key: "WORK-1", dispatchedAt: minutesAgo(10).toISOString() },
	]);
	dispatch(stateRoot, "usd", [
		{ key: "WORK-2", dispatchedAt: minutesAgo(10).toISOString() },
	]);
	spend(stateRoot, "usd", "usd", 3);
	const { sessions } = await createDeliveryWorkerProvider({
		repoRoot,
		env: {},
	}).listSessions(NOW);
	expect(byId(sessions, "delivery:nospend:WORK-1").tokens).toEqual({
		available: false,
		reason: "No spend record for this run",
	});
	expect(byId(sessions, "delivery:usd:WORK-2").tokens).toEqual({
		available: false,
		reason: "Run spend is tracked in usd, not tokens",
	});
});

test("a malformed dispatch.json skips only that run and warns", async () => {
	const { repoRoot, stateRoot } = repo();
	dispatch(stateRoot, "good", [
		{ key: "WORK-1", dispatchedAt: minutesAgo(10).toISOString() },
	]);
	mkdirSync(join(stateRoot, "workers", "bad"), { recursive: true });
	writeFileSync(
		join(stateRoot, "workers", "bad", "dispatch.json"),
		"{not json",
	);
	mkdirSync(join(stateRoot, "workers", "badshape"), { recursive: true });
	writeFileSync(
		join(stateRoot, "workers", "badshape", "dispatch.json"),
		JSON.stringify({ workers: [{ key: "lowercase", dispatchedAt: "nope" }] }),
	);
	const result = await createDeliveryWorkerProvider({
		repoRoot,
		env: {},
	}).listSessions(NOW);
	expect(result.mode).toBe("available");
	expect(result.sessions.map((s) => s.id)).toEqual(["delivery:good:WORK-1"]);
	expect(result.message).toContain("Skipped run bad: ");
	expect(result.message).toContain("Skipped run badshape: ");
	expect(hasControlChar(result.message)).toBe(false);
});

test("a run whose watch fails is skipped while healthy runs still render", async () => {
	const { repoRoot, stateRoot } = repo();
	dispatch(stateRoot, "good", [
		{ key: "WORK-1", dispatchedAt: minutesAgo(10).toISOString() },
	]);
	journal(stateRoot, "good", "WORK-1", "status: working\n", minutesAgo(2));
	dispatch(stateRoot, "broken", [
		{ key: "WORK-2", dispatchedAt: minutesAgo(10).toISOString() },
	]);
	mkdirSync(join(stateRoot, "workers", "broken", "WORK-2.md"));
	const result = await createDeliveryWorkerProvider({
		repoRoot,
		env: {},
	}).listSessions(NOW);
	expect(result.mode).toBe("available");
	expect(result.sessions.map((s) => s.id)).toEqual(["delivery:good:WORK-1"]);
	expect(result.message).toContain("Skipped run broken: ");
	expect(hasControlChar(result.message)).toBe(false);
});

test("a malformed .spend.json degrades only that run's tokens and warns", async () => {
	const { repoRoot, stateRoot } = repo();
	dispatch(stateRoot, "broken", [
		{ key: "WORK-1", dispatchedAt: minutesAgo(10).toISOString() },
	]);
	writeFileSync(join(stateRoot, "runs", "broken.spend.json"), "{oops");
	dispatch(stateRoot, "fine", [
		{ key: "WORK-2", dispatchedAt: minutesAgo(10).toISOString() },
	]);
	spend(stateRoot, "fine", "tokens", 77);
	const result = await createDeliveryWorkerProvider({
		repoRoot,
		env: {},
	}).listSessions(NOW);
	expect(result.sessions).toHaveLength(2);
	expect(byId(result.sessions, "delivery:broken:WORK-1").tokens).toEqual({
		available: false,
		reason: "Run spend record could not be read",
	});
	expect(byId(result.sessions, "delivery:fine:WORK-2").tokens).toEqual({
		available: true,
		totalTokens: 77,
	});
	expect(result.message).toContain("Spend record error for run broken");
});

test("sandbox capability fails closed without a valid sandbox.json and finished workers cannot be killed", async () => {
	const { repoRoot, stateRoot } = repo();
	seedMixedRun(stateRoot);
	const provider = createDeliveryWorkerProvider({ repoRoot, env: {} });

	let sessions = (await provider.listSessions(NOW)).sessions;
	for (const id of ["delivery:run1:WORK-1", "delivery:run1:WORK-2"]) {
		const row = byId(sessions, id);
		expect(row.capabilities.canKill).toBe(false);
		expect(row.capabilities.killReason).toBe("Sandbox is not configured");
		expect(row.delivery?.sandboxed).toBe(false);
	}

	writeFileSync(join(stateRoot, "sandbox.json"), "{broken");
	sessions = (await provider.listSessions(NOW)).sessions;
	expect(byId(sessions, "delivery:run1:WORK-1").capabilities).toMatchObject({
		canKill: false,
		killReason: "Sandbox configuration is invalid",
	});

	writeFileSync(
		join(stateRoot, "sandbox.json"),
		JSON.stringify({ version: 1 }),
	);
	sessions = (await provider.listSessions(NOW)).sessions;
	expect(byId(sessions, "delivery:run1:WORK-2").capabilities).toMatchObject({
		canKill: false,
		killReason: "Sandbox configuration is invalid",
	});
	expect(byId(sessions, "delivery:run1:WORK-2").delivery?.sandboxed).toBe(
		false,
	);

	writeFileSync(join(stateRoot, "sandbox.json"), JSON.stringify(VALID_SANDBOX));
	sessions = (await provider.listSessions(NOW)).sessions;
	for (const id of ["delivery:run1:WORK-1", "delivery:run1:WORK-2"]) {
		const row = byId(sessions, id);
		expect(row.capabilities.canKill).toBe(true);
		expect(row.delivery?.sandboxed).toBe(true);
	}
	const finished = byId(sessions, "delivery:run1:WORK-3");
	expect(finished.capabilities.canKill).toBe(false);
	expect(finished.capabilities.killReason).toBe("Worker has already finished");
});

test("DELIVERY_STATE_ROOT overrides the state root and unrelated invalid env vars do not break listing", async () => {
	const { repoRoot } = repo();
	const shared = mkdtempSync(join(tmpdir(), "monitor-shared-"));
	dirs.push(shared);
	mkdirSync(join(shared, "runs"), { recursive: true });
	dispatch(shared, "shared-run", [
		{ key: "WORK-1", dispatchedAt: minutesAgo(30).toISOString() },
		{ key: "WORK-2", dispatchedAt: minutesAgo(30).toISOString() },
	]);
	journal(shared, "shared-run", "WORK-1", "# journal\n", minutesAgo(25));
	journal(shared, "shared-run", "WORK-2", "# journal\n", minutesAgo(15));
	const env = {
		DELIVERY_STATE_ROOT: shared,
		REVIEW_TIMEZONE: "Not/AZone",
		BUDGET_MODE: "bogus",
	};
	const result = await createDeliveryWorkerProvider({
		repoRoot,
		env,
	}).listSessions(NOW);
	expect(result.mode).toBe("available");
	expect(result.sessions.map((s) => s.id).sort()).toEqual([
		"delivery:shared-run:WORK-1",
		"delivery:shared-run:WORK-2",
	]);
	expect(byId(result.sessions, "delivery:shared-run:WORK-1").status).toBe(
		"idle",
	);
	expect(byId(result.sessions, "delivery:shared-run:WORK-2").status).toBe(
		"active",
	);
});

test("idle threshold prefers the explicit option, then WORKER_IDLE_MINUTES, then 20", async () => {
	const { repoRoot, stateRoot } = repo();
	dispatch(stateRoot, "run1", [
		{ key: "WORK-1", dispatchedAt: minutesAgo(30).toISOString() },
	]);
	journal(stateRoot, "run1", "WORK-1", "# journal\n", minutesAgo(10));
	const status = async (options: {
		env?: Record<string, string | undefined>;
		idleLimitMinutes?: number;
	}) =>
		byId(
			(
				await createDeliveryWorkerProvider({
					repoRoot,
					...options,
				}).listSessions(NOW)
			).sessions,
			"delivery:run1:WORK-1",
		).status;
	expect(await status({ env: {} })).toBe("active");
	expect(await status({ env: { WORKER_IDLE_MINUTES: "5" } })).toBe("idle");
	expect(await status({ env: { WORKER_IDLE_MINUTES: "0" } })).toBe("active");
	expect(await status({ env: { WORKER_IDLE_MINUTES: "abc" } })).toBe("active");
	expect(
		await status({ env: { WORKER_IDLE_MINUTES: "5" }, idleLimitMinutes: 60 }),
	).toBe("active");
	expect(await status({ env: {}, idleLimitMinutes: 5 })).toBe("idle");
});

test("a missing state root is absent and an empty or workerless one is available with no sessions", async () => {
	const missing = mkdtempSync(join(tmpdir(), "monitor-missing-"));
	dirs.push(missing);
	const absent = await createDeliveryWorkerProvider({
		repoRoot: missing,
		env: {},
	}).listSessions(NOW);
	expect(absent.mode).toBe("absent");
	expect(absent.sessions).toEqual([]);

	mkdirSync(join(missing, ".delivery"));
	const noWorkersDir = await createDeliveryWorkerProvider({
		repoRoot: missing,
		env: {},
	}).listSessions(NOW);
	expect(noWorkersDir.mode).toBe("available");
	expect(noWorkersDir.sessions).toEqual([]);

	mkdirSync(join(missing, ".delivery", "workers"));
	const empty = await createDeliveryWorkerProvider({
		repoRoot: missing,
		env: {},
	}).listSessions(NOW);
	expect(empty.mode).toBe("available");
	expect(empty.sessions).toEqual([]);
});

test("listing never creates, modifies or deletes anything under runs, workers or packets", async () => {
	const { repoRoot, stateRoot } = repo();
	seedMixedRun(stateRoot);
	spend(stateRoot, "run1", "tokens", 10);
	writeFileSync(join(stateRoot, "packets", "run1.md"), "# resume packet\n");
	writeFileSync(join(stateRoot, "sandbox.json"), JSON.stringify(VALID_SANDBOX));
	mkdirSync(join(stateRoot, "workers", "broken"), { recursive: true });
	writeFileSync(join(stateRoot, "workers", "broken", "dispatch.json"), "{x");
	const before = snapshotTree(stateRoot);
	const provider = createDeliveryWorkerProvider({ repoRoot, env: {} });
	const first = await provider.listSessions(NOW);
	await provider.listSessions(new Date(NOW.getTime() + 60_000));
	expect(first.sessions.length).toBeGreaterThan(0);
	expect(snapshotTree(stateRoot)).toEqual(before);
});

test("a non-ENOENT workers directory read error returns mode failed with a sanitized message", async () => {
	const root = mkdtempSync(join(tmpdir(), "monitor-enotdir-"));
	dirs.push(root);
	mkdirSync(join(root, ".delivery"));
	writeFileSync(join(root, ".delivery", "workers"), "not a directory\n");

	const result = await createDeliveryWorkerProvider({
		repoRoot: root,
		env: {},
	}).listSessions(NOW);

	expect(result.mode).toBe("failed");
	expect(result.sessions).toEqual([]);
	expect(result.message).toBeTruthy();
});

type StopCall = { repoRoot: string; runId: string; key: string };

function stopHarness(
	reply: { ok: boolean; message: string } = { ok: true, message: "stopped" },
) {
	const calls: StopCall[] = [];
	const stopSandboxWorker = async (
		repoRoot: string,
		runId: string,
		key: string,
	) => {
		calls.push({ repoRoot, runId, key });
		return reply;
	};
	return { calls, stopSandboxWorker };
}

test("stopSession stops only the chosen sandbox worker and writes nothing under .delivery", async () => {
	const { repoRoot, stateRoot } = repo();
	seedMixedRun(stateRoot);
	writeFileSync(join(stateRoot, "sandbox.json"), JSON.stringify(VALID_SANDBOX));
	const before = snapshotTree(stateRoot);
	const { calls, stopSandboxWorker } = stopHarness();
	const provider = createDeliveryWorkerProvider({
		repoRoot,
		env: {},
		stopSandboxWorker,
	});

	const result = await provider.stopSession?.("delivery:run1:WORK-1");

	expect(result?.ok).toBe(true);
	expect(calls).toEqual([{ repoRoot, runId: "run1", key: "WORK-1" }]);
	expect(snapshotTree(stateRoot)).toEqual(before);

	const idle = await provider.stopSession?.("delivery:run1:WORK-2");
	expect(idle?.ok).toBe(true);
	expect(calls.map((c) => c.key)).toEqual(["WORK-1", "WORK-2"]);
});

test("stopSession refuses malformed ids, unsafe run ids, unknown or finished workers, and missing sandbox", async () => {
	const { repoRoot, stateRoot } = repo();
	seedMixedRun(stateRoot);
	writeFileSync(join(stateRoot, "sandbox.json"), JSON.stringify(VALID_SANDBOX));
	const { calls, stopSandboxWorker } = stopHarness();
	const provider = createDeliveryWorkerProvider({
		repoRoot,
		env: {},
		stopSandboxWorker,
	});

	for (const id of [
		"nope",
		"delivery:run1",
		"delivery:run1:WORK-1:extra",
		"delivery:../etc:WORK-1",
		"delivery:run1:WORK-9",
		"delivery:run1:WORK-3",
		"cloud:run1:WORK-1",
		"delivery::",
	]) {
		const result = await provider.stopSession?.(id);
		expect(result?.ok).toBe(false);
		expect(result?.message).toBeTruthy();
	}
	expect(calls).toEqual([]);

	rmSync(join(stateRoot, "sandbox.json"));
	const noSandbox = await provider.stopSession?.("delivery:run1:WORK-1");
	expect(noSandbox?.ok).toBe(false);
	writeFileSync(join(stateRoot, "sandbox.json"), "{broken");
	const broken = await provider.stopSession?.("delivery:run1:WORK-1");
	expect(broken?.ok).toBe(false);
	expect(calls).toEqual([]);
});

test("stopSession reports the injected stop failure and a thrown stop as sanitized not-ok", async () => {
	const { repoRoot, stateRoot } = repo();
	seedMixedRun(stateRoot);
	writeFileSync(join(stateRoot, "sandbox.json"), JSON.stringify(VALID_SANDBOX));
	const failing = createDeliveryWorkerProvider({
		repoRoot,
		env: {},
		stopSandboxWorker: async () => ({ ok: false, message: "engine said no" }),
	});
	expect(await failing.stopSession?.("delivery:run1:WORK-1")).toEqual({
		ok: false,
		message: "engine said no",
	});
	const throwing = createDeliveryWorkerProvider({
		repoRoot,
		env: {},
		stopSandboxWorker: async () => {
			throw new Error("boom\nline2");
		},
	});
	const result = await throwing.stopSession?.("delivery:run1:WORK-1");
	expect(result?.ok).toBe(false);
	expect(result?.message).toContain("boom");
	expect(hasControlChar(result?.message)).toBe(false);
});

test("the default stop path removes the confirmed container through the injected sandbox host and maps outcomes", async () => {
	const { repoRoot, stateRoot } = repo();
	seedMixedRun(stateRoot);
	writeFileSync(join(stateRoot, "sandbox.json"), JSON.stringify(VALID_SANDBOX));
	const engineCalls: string[][] = [];
	let code = 0;
	let enginePath: string | null = "/fake/bin/docker";
	const sandboxHost: SandboxHost = {
		which: () => enginePath,
		engine: (argv) => {
			engineCalls.push(argv);
			return { code, stdout: "", stderr: "" };
		},
		attached: async () => 0,
		uid: () => 1000,
		gid: () => 1000,
	};
	const provider = createDeliveryWorkerProvider({
		repoRoot,
		env: {},
		sandboxHost,
	});

	const stopped = await provider.stopSession?.("delivery:run1:WORK-1");
	expect(stopped?.ok).toBe(true);
	expect(engineCalls).toEqual([
		["/fake/bin/docker", "rm", "--force", "delivery-run1-work-1"],
	]);

	code = 1;
	const failed = await provider.stopSession?.("delivery:run1:WORK-1");
	expect(failed?.ok).toBe(false);
	expect(failed?.message).toBeTruthy();

	enginePath = null;
	engineCalls.length = 0;
	const missing = await provider.stopSession?.("delivery:run1:WORK-1");
	expect(missing?.ok).toBe(false);
	expect(missing?.message).toContain("docker");
	expect(engineCalls).toEqual([]);
});
