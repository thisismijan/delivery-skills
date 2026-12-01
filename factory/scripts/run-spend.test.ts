import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
	usageCapabilityAvailable,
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
		expect(record.spent).toBe(3);
		expect(record.source).toBe("dispatch-estimate");
		expect(record.entries[0]?.label).toMatch(/dispatch estimate/i);
		expect(formatSpendBrief(checkBudget(record, "report"))).not.toMatch(
			/host-billed|billed total/i,
		);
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

	test("durable writes are generation-checked", async () => {
		const root = await mkdtemp(join(tmpdir(), "run-spend-"));
		const created = createSpendRecord({
			runId: "LOCAL-1",
			limit: 5,
			unit: "tokens",
		});
		const first = await writeSpend(root, "LOCAL-1", 0, created);
		expect(first.generation).toBe(0);
		const raw = await readFile(
			join(root, "runs", "LOCAL-1.spend.json"),
			"utf8",
		);
		expect(JSON.parse(raw).limit).toBe(5);
		await expect(writeSpend(root, "LOCAL-1", 5, first)).rejects.toThrow(
			/stale spend generation/,
		);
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
});
