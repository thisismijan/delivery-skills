import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import {
	CONCURRENCY_CONFLICT_EXIT_CODE,
	ConcurrencyConflict,
} from "./ledger-store";
import {
	appendUsage,
	assertSafeRunId,
	checkBudget,
	confirmContinuation,
	createSpendRecord,
	estimateFromPlan,
	formatSpendBrief,
	preflightBatch,
	raiseCeiling,
	readSpend,
	recordCheckpoint,
	recoverSpendLock,
	spendPath,
	unmeasuredDispatches,
	usageCapabilityAvailable,
	writeAtomic,
	writeSpend,
} from "./run-spend";

describe("run spend accumulator", () => {
	test("a new record starts empty with the configured ceiling", () => {
		const record = createSpendRecord({
			runId: "LOCAL-1",
			limit: 100,
			unit: "dispatches",
		});
		expect(record.spent).toBe(0);
		expect(record.softFraction).toBe(0.5);
		expect(record.approvedCeiling).toBe(100);
		expect(record.source).toBe("dispatch-estimate");
		expect(record.checkpoints).toEqual([]);
		expect(record.dispatchesByTier).toEqual({
			standard: 0,
			frontier: 0,
			lens: 0,
		});
	});

	test("host cost is preferred and labelled", () => {
		const record = appendUsage(
			createSpendRecord({ runId: "r", limit: 10, unit: "usd" }),
			{ tier: "standard", usage: { costUsd: 1.5 } },
		);
		expect(record.spent).toBe(1.5);
		expect(record.source).toBe("host-cost");
		expect(record.entries[0]?.label).toContain("costUsd");
	});

	test("missing host signals use a labelled dispatch estimate", () => {
		const record = appendUsage(
			createSpendRecord({ runId: "r", limit: 10, unit: "usd" }),
			{ tier: "frontier" },
		);
		expect(record.spent).toBe(0);
		expect(record.source).toBe("dispatch-estimate");
		expect(record.dispatchesByTier.frontier).toBe(1);
		expect(record.entries[0]?.label).toMatch(/dispatch count only/i);
		expect(unmeasuredDispatches(record)).toBe(1);
		const report = formatSpendBrief(checkBudget(record, "report"));
		expect(report).not.toMatch(/host-billed|billed total/i);
		expect(report).toMatch(/1 dispatch\(es\) have no measured usd figure/);
	});

	test("enforce fails closed on a usd budget with unmeasured dispatches", () => {
		const record = appendUsage(
			createSpendRecord({ runId: "r", limit: 10, unit: "usd" }),
			{ tier: "standard" },
		);
		const gate = checkBudget(record, "enforce");
		expect(gate).toMatchObject({
			action: "pause",
			kind: "unmeasured",
			status: "[paused: budget]",
			unmeasuredDispatches: 1,
		});
		const brief = formatSpendBrief(gate);
		expect(brief).toMatch(
			/1 dispatch\(es\) have no measured usd figure; cannot enforce a usd budget without host usage/,
		);
		expect(brief).toMatch(
			/Continue with unmeasured dispatches \(`scripts\/run-spend\.ts confirm <repo-root> <run-id>`\), or stop\?/,
		);
		expect(
			preflightBatch(record, "enforce", [], { usageAvailable: true }),
		).toMatchObject({ action: "pause", kind: "unmeasured" });
		const checkpointed = recordCheckpoint(
			record,
			gate as Extract<typeof gate, { action: "pause" }>,
		);
		expect(checkpointed.checkpoints.at(-1)?.kind).toBe("unmeasured");
		expect(
			recordCheckpoint(
				checkpointed,
				gate as Extract<typeof gate, { action: "pause" }>,
			),
		).toBe(checkpointed);
	});

	test("confirm clears only the unmeasured dispatches seen so far", () => {
		let record = appendUsage(
			createSpendRecord({ runId: "r", limit: 10, unit: "usd" }),
			{ tier: "standard" },
		);
		record = confirmContinuation(record);
		expect(record.unmeasuredAcknowledged).toBe(1);
		expect(record.softArmed).toBe(true);
		expect(checkBudget(record, "enforce")).toEqual({ action: "continue" });
		expect(preflightBatch(record, "enforce", ["frontier"])).toEqual({
			action: "continue",
		});
		record = appendUsage(record, { tier: "lens" });
		expect(checkBudget(record, "enforce")).toMatchObject({
			action: "pause",
			kind: "unmeasured",
			unmeasuredDispatches: 1,
		});
		record = appendUsage(confirmContinuation(record), {
			tier: "standard",
			usage: { costUsd: 6 },
		});
		expect(checkBudget(record, "enforce")).toMatchObject({
			action: "pause",
			kind: "soft",
		});
	});

	test("unmeasured dispatches do not change a measured source", () => {
		const base = createSpendRecord({ runId: "r", limit: 10, unit: "usd" });
		const measuredFirst = appendUsage(
			appendUsage(base, { tier: "standard", usage: { costUsd: 1 } }),
			{ tier: "standard" },
		);
		expect(measuredFirst.source).toBe("host-cost");
		const unmeasuredFirst = appendUsage(appendUsage(base, { tier: "lens" }), {
			tier: "standard",
			usage: { costUsd: 1 },
		});
		expect(unmeasuredFirst.source).toBe("host-cost");
		expect(unmeasuredFirst.spent).toBe(1);
		expect(unmeasuredDispatches(unmeasuredFirst)).toBe(1);
	});

	test("soft pause fires once until the ceiling rises", () => {
		let record = createSpendRecord({
			runId: "r",
			limit: 10,
			unit: "dispatches",
			softFraction: 0.5,
		});
		record = appendUsage(record, { tier: "standard" });
		record = appendUsage(record, { tier: "standard" });
		record = appendUsage(record, { tier: "standard" });
		record = appendUsage(record, { tier: "standard" });
		record = appendUsage(record, { tier: "standard" });
		expect(record.spent).toBe(5);
		const soft = checkBudget(record, "enforce");
		expect(soft).toMatchObject({
			action: "pause",
			kind: "soft",
			status: "[paused: budget]",
		});
		record = recordCheckpoint(
			record,
			soft as Extract<typeof soft, { action: "pause" }>,
		);
		expect(record.softArmed).toBe(false);
		expect(checkBudget(record, "enforce")).toEqual({ action: "continue" });
		record = appendUsage(record, { tier: "standard" });
		record = raiseCeiling(record, 11);
		expect(record.softArmed).toBe(true);
		expect(record.spent).toBeGreaterThanOrEqual(record.softFraction * 11);
		const again = checkBudget(record, "enforce");
		expect(again).toMatchObject({ action: "pause", kind: "soft" });
	});

	test("hard ceiling pauses even after soft was confirmed", () => {
		let record = createSpendRecord({
			runId: "r",
			limit: 4,
			unit: "dispatches",
		});
		for (let i = 0; i < 4; i++) {
			record = appendUsage(record, { tier: "standard" });
		}
		record = confirmContinuation(record);
		const hard = checkBudget(record, "enforce");
		expect(hard).toMatchObject({ action: "pause", kind: "hard" });
	});

	test("report and off modes never pause", () => {
		let record = createSpendRecord({
			runId: "r",
			limit: 2,
			unit: "dispatches",
		});
		record = appendUsage(record, { tier: "frontier" });
		record = appendUsage(record, { tier: "frontier" });
		expect(checkBudget(record, "report").action).toBe("report");
		expect(checkBudget(record, "off")).toEqual({ action: "continue" });
	});

	test("pre-fan-out pauses before a batch that would cross the ceiling", () => {
		const record = createSpendRecord({
			runId: "r",
			limit: 10,
			unit: "dispatches",
		});
		const tiers = Array.from({ length: 18 }, () => "frontier" as const);
		const gate = preflightBatch(record, "enforce", tiers);
		expect(gate).toMatchObject({
			action: "pause",
			kind: "preflight",
			batchCount: 18,
		});
		expect(formatSpendBrief(gate)).toMatch(/batch of 18/);
	});

	test("tokens unit never absorbs dispatch estimates", () => {
		const record = appendUsage(
			createSpendRecord({ runId: "r", limit: 100, unit: "tokens" }),
			{ tier: "frontier" },
		);
		expect(record.spent).toBe(0);
		const measured = appendUsage(record, {
			tier: "standard",
			usage: { inputTokens: 10, outputTokens: 5 },
		});
		expect(measured.spent).toBe(15);
	});

	test("preflight never compares dispatch counts to usd or tokens ceilings", () => {
		const tiers = Array.from({ length: 18 }, () => "frontier" as const);
		for (const unit of ["usd", "tokens"] as const) {
			const record = createSpendRecord({ runId: "r", limit: 5, unit });
			expect(
				preflightBatch(record, "enforce", tiers, { usageAvailable: true }),
			).toEqual({ action: "continue" });
			const unpriced = preflightBatch(record, "enforce", tiers);
			expect(unpriced).toMatchObject({
				action: "pause",
				kind: "unmeasured",
				batchCount: 18,
			});
			expect(unpriced).not.toHaveProperty("batchEstimate");
			expect(preflightBatch(record, "report", tiers).action).toBe("report");
		}
		const over = appendUsage(
			createSpendRecord({ runId: "r", limit: 5, unit: "usd" }),
			{ tier: "standard", usage: { costUsd: 6 } },
		);
		expect(preflightBatch(over, "enforce", tiers)).toMatchObject({
			action: "pause",
			kind: "hard",
		});
	});

	test("a held lock fails closed without overwriting the spend file", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-lock-"));
		const created = createSpendRecord({
			runId: "LOCK-1",
			limit: 5,
			unit: "dispatches",
		});
		const first = await writeSpend(root, "LOCK-1", 0, created);
		const lockDir = `${spendPath(root, "LOCK-1")}.lock`;
		await mkdir(lockDir);
		await writeFile(
			join(lockDir, "owner.json"),
			JSON.stringify({ pid: 4242, host: "other-host", timestamp: "x" }),
		);
		const updated = appendUsage(first, { tier: "standard" });
		const held = writeSpend(root, "LOCK-1", 0, updated);
		await expect(held).rejects.toBeInstanceOf(ConcurrencyConflict);
		await expect(held).rejects.toThrow(
			/locked by another writer \(pid 4242 on other-host/,
		);
		expect(await readSpend(root, "LOCK-1")).toMatchObject({
			generation: 0,
			spent: 0,
		});
		await rm(lockDir, { recursive: true });
		const second = await writeSpend(root, "LOCK-1", 0, updated);
		expect(second.generation).toBe(1);
		expect(await Bun.file(lockDir).exists()).toBe(false);
	});

	test("recover clears only a dead owner's spend lock on this host", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-recover-"));
		expect(await recoverSpendLock(root, "REC-1")).toEqual({
			cleared: false,
			reason: "no lock",
		});
		const lockDir = `${spendPath(root, "REC-1")}.lock`;
		await mkdir(lockDir, { recursive: true });
		expect((await recoverSpendLock(root, "REC-1")).reason).toBe(
			"owner record is unreadable",
		);
		const owner = { pid: 4242, host: hostname(), timestamp: "t" };
		await writeFile(join(lockDir, "owner.json"), JSON.stringify(owner));
		const alive = await recoverSpendLock(root, "REC-1", {
			isAlive: () => true,
		});
		expect(alive).toMatchObject({ cleared: false, owner });
		expect(await Bun.file(join(lockDir, "owner.json")).exists()).toBe(true);
		await writeFile(
			join(lockDir, "owner.json"),
			JSON.stringify({ ...owner, host: "elsewhere" }),
		);
		expect(
			(await recoverSpendLock(root, "REC-1", { isAlive: () => false })).cleared,
		).toBe(false);
		await writeFile(join(lockDir, "owner.json"), JSON.stringify(owner));
		const dead = await recoverSpendLock(root, "REC-1", {
			isAlive: () => false,
		});
		expect(dead).toMatchObject({ cleared: true, owner });
		expect(await Bun.file(join(lockDir, "owner.json")).exists()).toBe(false);
	});

	test("a lock held by a dead local writer points at recover", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-dead-"));
		const first = await writeSpend(
			root,
			"DEAD-1",
			0,
			createSpendRecord({ runId: "DEAD-1", limit: 5, unit: "dispatches" }),
		);
		const finished = Bun.spawn(["true"]);
		await finished.exited;
		const lockDir = `${spendPath(root, "DEAD-1")}.lock`;
		await mkdir(lockDir);
		await writeFile(
			join(lockDir, "owner.json"),
			JSON.stringify({ pid: finished.pid, host: hostname(), timestamp: "t" }),
		);
		await expect(
			writeSpend(root, "DEAD-1", 0, appendUsage(first, { tier: "lens" })),
		).rejects.toThrow(
			/inactive owner pid .*run scripts\/run-spend\.ts recover/,
		);
	});

	test("a failed atomic write leaves no temp file", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-tmp-"));
		const target = join(root, "occupied");
		await mkdir(join(target, "child"), { recursive: true });
		await expect(writeAtomic(target, "{}")).rejects.toThrow();
		expect(await Bun.file(`${target}.${process.pid}.tmp`).exists()).toBe(false);
	});

	test("plan estimate rejects invalid stage counts", () => {
		for (const stages of [Number.NaN, -1, 1.5]) {
			expect(() =>
				estimateFromPlan({ ticketCount: 1, level: "standard", stages }),
			).toThrow(/stages must be a whole number/);
		}
	});

	test("plan estimate max never falls below min", () => {
		const estimate = estimateFromPlan({
			ticketCount: 3,
			level: "standard",
			stages: 0,
		});
		expect(estimate.workerCount.max).toBeGreaterThanOrEqual(
			estimate.workerCount.min,
		);
	});

	test("durable writes are generation-checked", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-"));
		const created = createSpendRecord({
			runId: "LOCAL-1",
			limit: 5,
			unit: "dispatches",
		});
		const first = await writeSpend(root, "LOCAL-1", 0, created);
		expect(first.generation).toBe(0);
		const raw = await readFile(
			join(root, "runs", "LOCAL-1.spend.json"),
			"utf8",
		);
		expect(JSON.parse(raw).limit).toBe(5);
		const stale = writeSpend(root, "LOCAL-1", 5, first);
		await expect(stale).rejects.toBeInstanceOf(ConcurrencyConflict);
		await expect(stale).rejects.toThrow(/stale spend generation/);
		const updated = appendUsage(first, { tier: "lens" });
		const second = await writeSpend(root, "LOCAL-1", 0, updated);
		expect(second.generation).toBe(1);
		expect(await readSpend(root, "LOCAL-1")).toMatchObject({ spent: 1 });
	});

	test("dry-run estimate is labelled as a dispatch estimate", () => {
		const estimate = estimateFromPlan({
			ticketCount: 2,
			level: "standard",
		});
		expect(estimate.source).toBe("dispatch-estimate");
		expect(estimate.label).toMatch(/not a host-billed total/i);
		expect(estimate.workerCount.min).toBeGreaterThan(0);
		expect(estimate.spendRange.max).toBeGreaterThanOrEqual(
			estimate.spendRange.min,
		);
	});

	test("unavailable usage.read falls back to a labelled dispatch estimate", () => {
		expect(
			usageCapabilityAvailable({
				capabilities: { "usage.read": { available: false } },
			}),
		).toBe(false);
		const record = appendUsage(
			createSpendRecord({ runId: "r", limit: 10, unit: "dispatches" }),
			{ tier: "standard" },
		);
		expect(record.source).toBe("dispatch-estimate");
		expect(record.entries[0]?.label).toMatch(/dispatch estimate/i);
	});

	test("hard and preflight pause briefs do not offer carry on", () => {
		let record = createSpendRecord({
			runId: "r",
			limit: 2,
			unit: "dispatches",
		});
		record = appendUsage(record, { tier: "standard" });
		record = appendUsage(record, { tier: "standard" });
		const hard = checkBudget(record, "enforce");
		expect(hard).toMatchObject({ action: "pause", kind: "hard" });
		expect(formatSpendBrief(hard)).toMatch(/Raise the limit, or stop/);
		expect(formatSpendBrief(hard)).not.toMatch(/Carry on/);
		const fresh = createSpendRecord({
			runId: "r2",
			limit: 2,
			unit: "dispatches",
		});
		const preflight = preflightBatch(fresh, "enforce", [
			"frontier",
			"frontier",
		]);
		expect(preflight).toMatchObject({ action: "pause", kind: "preflight" });
		expect(formatSpendBrief(preflight)).toMatch(/Raise the limit, or stop/);
		expect(formatSpendBrief(preflight)).not.toMatch(/Carry on/);
	});

	test("runId rejects path traversal", () => {
		expect(() => assertSafeRunId("../outside")).toThrow(/invalid runId/);
		expect(() => assertSafeRunId("ok-id")).not.toThrow();
	});
});

describe("run spend CLI", () => {
	async function runCli(
		args: string[],
		env: Record<string, string> = {},
	): Promise<{ code: number; stdout: string; stderr: string }> {
		const proc = Bun.spawn(
			["bun", join(import.meta.dir, "run-spend.ts"), ...args],
			{
				cwd: join(import.meta.dir, "../.."),
				env: { ...process.env, ...env },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		return { code, stdout, stderr };
	}

	test("report mode without a limit still prints a spend brief", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-cli-"));
		const result = await runCli(["check", root, "LOCAL-1"], {
			BUDGET_MODE: "report",
			DELIVERY_STATE_ROOT: root,
		});
		expect(result.code).toBe(0);
		const body = JSON.parse(result.stdout);
		expect(body.action).toBe("report");
		expect(body.spent).toBe(0);
		expect(body.brief).toMatch(/budget report/i);
	});

	test("record appends usage and check persists a soft pause once", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-cli-"));
		const env = {
			BUDGET_MODE: "enforce",
			BUDGET_LIMIT: "10",
			BUDGET_UNIT: "dispatches",
			BUDGET_SOFT_FRACTION: "0.5",
			DELIVERY_STATE_ROOT: root,
		};
		// Soft fires at 5 of 10; stay under the hard ceiling.
		for (let i = 0; i < 5; i++) {
			const recorded = await runCli(
				["record", root, "LOCAL-1", "standard"],
				env,
			);
			expect(recorded.code).toBe(0);
		}
		const first = await runCli(["check", root, "LOCAL-1"], env);
		expect(first.code).toBe(0);
		const firstBody = JSON.parse(first.stdout);
		expect(firstBody).toMatchObject({
			action: "pause",
			kind: "soft",
			status: "[paused: budget]",
		});
		const spent = await readSpend(root, "LOCAL-1");
		expect(spent?.softArmed).toBe(false);
		expect(spent?.checkpoints.length).toBeGreaterThan(0);
		const second = await runCli(["check", root, "LOCAL-1"], env);
		expect(JSON.parse(second.stdout).action).toBe("continue");
		const confirmed = await runCli(["confirm", root, "LOCAL-1"], env);
		expect(confirmed.code).toBe(0);
		expect(JSON.parse(confirmed.stdout).action).toBe("confirmed");
	});

	test("raise-ceiling re-arms soft pause and confirm refuses a hard ceiling", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-cli-"));
		const env = {
			BUDGET_MODE: "enforce",
			BUDGET_LIMIT: "2",
			BUDGET_UNIT: "dispatches",
			DELIVERY_STATE_ROOT: root,
		};
		await runCli(["record", root, "LOCAL-1", "standard"], env);
		await runCli(["record", root, "LOCAL-1", "standard"], env);
		const hard = await runCli(["check", root, "LOCAL-1"], env);
		expect(JSON.parse(hard.stdout).kind).toBe("hard");
		const refused = await runCli(["confirm", root, "LOCAL-1"], env);
		expect(refused.code).toBe(2);
		expect(refused.stderr).toMatch(/hard ceiling/i);
		const raised = await runCli(["raise-ceiling", root, "LOCAL-1", "4"], env);
		expect(raised.code).toBe(0);
		expect(JSON.parse(raised.stdout).approvedCeiling).toBe(4);
		const after = await readSpend(root, "LOCAL-1");
		expect(after?.softArmed).toBe(true);
	});

	test("a held spend lock exits with the concurrency conflict code", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-cli-"));
		const env = {
			BUDGET_MODE: "enforce",
			BUDGET_LIMIT: "10",
			BUDGET_UNIT: "dispatches",
			DELIVERY_STATE_ROOT: root,
		};
		expect(
			(await runCli(["record", root, "LOCAL-1", "standard"], env)).code,
		).toBe(0);
		await mkdir(`${spendPath(root, "LOCAL-1")}.lock`);
		const blocked = await runCli(["record", root, "LOCAL-1", "standard"], env);
		expect(blocked.code).toBe(CONCURRENCY_CONFLICT_EXIT_CODE);
		expect(blocked.stderr).toMatch(/locked by another writer/);
		expect(await readSpend(root, "LOCAL-1")).toMatchObject({ spent: 1 });
	});

	test("enforce preflight on a usd budget pauses without host usage", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-cli-"));
		const result = await runCli(
			["preflight-batch", root, "LOCAL-1", '["standard","frontier"]'],
			{
				BUDGET_MODE: "enforce",
				BUDGET_LIMIT: "5",
				BUDGET_UNIT: "usd",
				DELIVERY_STATE_ROOT: root,
				FACTORY_ROOT: join(root, "no-factory"),
			},
		);
		expect(result.code).toBe(0);
		const body = JSON.parse(result.stdout);
		expect(body).toMatchObject({
			action: "pause",
			kind: "unmeasured",
			batchCount: 2,
		});
		expect(body.brief).toMatch(
			/cannot enforce a usd budget without host usage/,
		);
	});

	test("estimate refuses a non-numeric or empty stage count", async () => {
		for (const stages of ["abc", "", "1.5", "-1"]) {
			const result = await runCli(["estimate", "2", "standard", stages]);
			expect(result.code).toBe(2);
			expect(result.stderr).toMatch(/stages must be a whole number/);
			expect(result.stdout).toBe("");
		}
	});

	test("confirm clears an unmeasured pause until the next unmeasured dispatch", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-cli-"));
		const env = {
			BUDGET_MODE: "enforce",
			BUDGET_LIMIT: "10",
			BUDGET_UNIT: "usd",
			DELIVERY_STATE_ROOT: root,
		};
		expect(
			(await runCli(["record", root, "LOCAL-1", "standard"], env)).code,
		).toBe(0);
		const paused = await runCli(["check", root, "LOCAL-1"], env);
		const pausedBody = JSON.parse(paused.stdout);
		expect(pausedBody).toMatchObject({ action: "pause", kind: "unmeasured" });
		expect(pausedBody.brief).toContain(
			"scripts/run-spend.ts confirm <repo-root> <run-id>",
		);
		await runCli(["check", root, "LOCAL-1"], env);
		const afterRepeat = await readSpend(root, "LOCAL-1");
		expect(
			afterRepeat?.checkpoints.filter((c) => c.kind === "unmeasured").length,
		).toBe(1);
		const confirmed = await runCli(["confirm", root, "LOCAL-1"], env);
		expect(confirmed.code).toBe(0);
		const resumed = await runCli(["check", root, "LOCAL-1"], env);
		expect(JSON.parse(resumed.stdout)).toMatchObject({ action: "continue" });
		expect((await runCli(["record", root, "LOCAL-1", "lens"], env)).code).toBe(
			0,
		);
		const again = await runCli(["check", root, "LOCAL-1"], env);
		expect(JSON.parse(again.stdout)).toMatchObject({
			action: "pause",
			kind: "unmeasured",
			unmeasuredDispatches: 1,
		});
	});

	test("recover reports a missing spend lock", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-cli-"));
		const result = await runCli(["recover", root, "LOCAL-1"], {
			DELIVERY_STATE_ROOT: root,
		});
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toEqual({
			cleared: false,
			reason: "no lock",
		});
	});

	test("record accepts a usage JSON file for host cost", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-cli-"));
		const usagePath = join(root, "usage.json");
		await writeFile(usagePath, `${JSON.stringify({ costUsd: 1.25 })}\n`);
		const result = await runCli(
			["record", root, "LOCAL-1", "standard", usagePath],
			{
				BUDGET_MODE: "report",
				BUDGET_LIMIT: "10",
				BUDGET_UNIT: "usd",
				DELIVERY_STATE_ROOT: root,
			},
		);
		expect(result.code).toBe(0);
		const body = JSON.parse(result.stdout);
		expect(body.recorded).toBe(true);
		expect(body.spent).toBe(1.25);
		expect(body.action).toBe("report");
	});

	test("record --from-host pauses enforced token budget using real host-read tokens with ROUTING_PROFILING=off", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-host-"));
		try {
			const repoRoot = join(root, "delivery-budget");
			const claudeDir = join(root, ".claude");
			const encoded = repoRoot.replace(/[^A-Za-z0-9]/g, "-");
			await mkdir(repoRoot, { recursive: true });
			await mkdir(join(claudeDir, "sessions"), { recursive: true });
			await mkdir(join(claudeDir, "projects", encoded), { recursive: true });

			await writeFile(
				join(claudeDir, "sessions", "live.json"),
				JSON.stringify({
					pid: process.pid,
					sessionId: "sess-budget-1",
					cwd: repoRoot,
					startedAt: "2026-12-17T10:00:00.000Z",
				}),
			);
			await writeFile(
				join(claudeDir, "projects", encoded, "sess-budget-1.jsonl"),
				`${JSON.stringify({
					type: "assistant",
					timestamp: "2026-12-17T10:00:05.000Z",
					message: {
						id: "msg-budget-1",
						content: [{ type: "text", text: "done" }],
						usage: {
							input_tokens: 3000,
							output_tokens: 2000,
							cache_read_input_tokens: 200,
						},
					},
				})}\n`,
			);

			const env = {
				BUDGET_MODE: "enforce",
				BUDGET_UNIT: "tokens",
				BUDGET_LIMIT: "5000",
				ROUTING_PROFILING: "off",
				DELIVERY_HOST: "claude-code",
				CLAUDE_CONFIG_DIR: claudeDir,
				DELIVERY_STATE_ROOT: root,
			};

			const result = await runCli(
				["record", repoRoot, "ROAD-7", "standard", "--from-host"],
				env,
			);
			expect(result.code).toBe(0);
			const body = JSON.parse(result.stdout);
			expect(body).toMatchObject({
				action: "pause",
				kind: "hard",
				status: "[paused: budget]",
				recorded: true,
				spent: 5200,
				source: "host-tokens",
				usageSource: "tokens",
			});

			const persisted = await readSpend(root, "ROAD-7");
			expect(persisted).not.toBeNull();
			expect(persisted?.spent).toBe(5200);
			expect(persisted?.source).toBe("host-tokens");
			expect(persisted?.entries[0]).toMatchObject({
				amount: 5200,
				source: "host-tokens",
				usageSource: "tokens",
			});
			expect(persisted?.checkpoints.at(-1)).toMatchObject({
				kind: "hard",
				spent: 5200,
				ceiling: 5000,
				source: "host-tokens",
			});
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("record --from-host degrades safely without fabricating tokens when host store is missing", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-host-missing-"));
		try {
			const repoRoot = join(root, "delivery-missing");
			await mkdir(repoRoot, { recursive: true });
			const env = {
				BUDGET_MODE: "report",
				BUDGET_UNIT: "tokens",
				BUDGET_LIMIT: "5000",
				ROUTING_PROFILING: "off",
				DELIVERY_HOST: "claude-code",
				CLAUDE_CONFIG_DIR: join(root, "missing-claude"),
				DELIVERY_STATE_ROOT: root,
			};
			const result = await runCli(
				["record", repoRoot, "ROAD-7-MISS", "standard", "--from-host"],
				env,
			);
			expect(result.code).toBe(0);
			const body = JSON.parse(result.stdout);
			expect(body).toMatchObject({
				action: "report",
				recorded: true,
				spent: 0,
				usageSource: "unavailable",
			});
			const persisted = await readSpend(root, "ROAD-7-MISS");
			expect(persisted?.spent).toBe(0);
			expect(persisted?.entries[0]?.usageSource).toBe("unavailable");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
