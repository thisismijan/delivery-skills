import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildObservation, persistObservation } from "./record-routing";
import { persistSkipBatch } from "./record-skip";
import { appendUsage, createSpendRecord, writeSpend } from "./run-spend";
import {
	finishSessionDispatch,
	formatSessionsReport,
	inspectSessions,
	loadRunSessionDispatches,
	recordSessionDispatch,
	runSessionsCli,
	startSessionDispatch,
} from "./sessions";

function withTempRepo(
	fn: (ctx: { repoRoot: string; stateRoot: string }) => Promise<void> | void,
): Promise<void> {
	const repoRoot = mkdtempSync(join(tmpdir(), "delivery-sessions-"));
	const stateRoot = join(repoRoot, ".delivery");
	mkdirSync(join(stateRoot, "runs"), { recursive: true });
	return Promise.resolve(fn({ repoRoot, stateRoot })).finally(() => {
		rmSync(repoRoot, { recursive: true, force: true });
	});
}

function sampleLedger(opts: {
	id: string;
	title: string;
	created?: string;
	keys: Array<{
		key: string;
		title: string;
		stage: string;
		mr?: string;
		status: string;
	}>;
	verdicts?: string[];
}): string {
	const keyRows = opts.keys
		.map(
			(k) =>
				`| ${k.key} | ${k.title} | ${k.stage} | ${k.mr ? `!${k.mr}` : ""} |  | ${k.status} |`,
		)
		.join("\n");
	const verdictRows = (opts.verdicts ?? []).join("\n");
	return [
		`# ${opts.title}`,
		"",
		`Ids: ${opts.id}, ${opts.keys.map((k) => k.key).join(", ")}`,
		"Target repo: /tmp/example",
		`Created: ${opts.created ?? "2026-12-16"}`,
		"Generation: 2",
		"",
		"## Keys",
		"",
		"| Key | Title | Stage | MR | Blocked by | Status |",
		"|-----|-------|-------|----|------------|--------|",
		keyRows,
		"",
		"## Verdicts",
		"",
		"| Date | MR | Kind | Head | Base | Patch-id | Verdict | By | Host | Model |",
		"|------|----|------|------|------|----------|---------|----|------|-------|",
		verdictRows,
		"",
		"## Decisions",
		"",
		"- 2026-12-16 run - level standard: maxParallelWorktrees=4 - default - none",
		"",
	].join("\n");
}

describe("session dispatch recording", () => {
	test("start and finish persist atomic dispatch lifecycle with measured tokens and computed wall time", async () => {
		await withTempRepo(async ({ stateRoot }) => {
			const started = await startSessionDispatch(
				stateRoot,
				"EPIC-1",
				{
					id: "d-exec-1",
					stage: "execute",
					subagent: "implementer",
					model: "claude-opus-4-7-thinking-high",
					tier: "frontier",
					key: "ABC-10",
					host: "cursor",
					sessionId: "sess-1",
				},
				{ now: () => new Date("2026-12-16T10:00:00.000Z") },
			);
			expect(started.record.status).toBe("running");
			expect(started.record.startedAt).toBe("2026-12-16T10:00:00.000Z");

			await expect(
				startSessionDispatch(stateRoot, "EPIC-1", {
					id: "d-exec-1",
					stage: "execute",
					subagent: "implementer",
					model: "claude-opus-4-7-thinking-high",
				}),
			).rejects.toThrow("already exists");

			const finished = await finishSessionDispatch(
				stateRoot,
				"EPIC-1",
				"d-exec-1",
				{
					status: "completed",
					usage: {
						inputTokens: 12000,
						outputTokens: 3500,
						cachedInputTokens: 4000,
						costUsd: 0.24,
					},
					note: "attempt 1",
				},
				{ now: () => new Date("2026-12-16T10:00:45.500Z") },
			);
			expect(finished.record.status).toBe("completed");
			expect(finished.record.wallTimeMs).toBe(45_500);
			expect(finished.record.usage?.source).toBe("tokens");
			expect(finished.record.usage?.inputTokens).toBe(12_000);
			expect(finished.record.usage?.outputTokens).toBe(3_500);
			expect(finished.record.usage?.cachedInputTokens).toBe(4_000);
			expect(finished.record.usage?.costUsd).toBe(0.24);

			const loaded = await loadRunSessionDispatches(stateRoot, "EPIC-1");
			expect(loaded.warnings).toEqual([]);
			expect(loaded.records).toHaveLength(1);
			expect(loaded.records[0]?.id).toBe("d-exec-1");
		});
	});

	test("rejects secret-like model identifiers, traversal ids, and state inside installed skill", async () => {
		await withTempRepo(async ({ stateRoot }) => {
			await expect(
				startSessionDispatch(stateRoot, "EPIC-1", {
					stage: "draft",
					subagent: "ticket-assessor",
					model: "sk-live-secret-12345",
				}),
			).rejects.toThrow("invalid or secret-like model identifier");

			await expect(
				startSessionDispatch(stateRoot, "../escape", {
					stage: "draft",
					subagent: "ticket-assessor",
					model: "gpt-5.6-sol-high",
				}),
			).rejects.toThrow("invalid runId");

			await expect(
				startSessionDispatch(
					join(stateRoot, "installed-factory", "runs"),
					"EPIC-1",
					{
						stage: "draft",
						subagent: "ticket-assessor",
						model: "gpt-5.6-sol-high",
					},
					{ factoryRoot: join(stateRoot, "installed-factory") },
				),
			).rejects.toThrow("inside the installed skill");
		});
	});

	test("finish fails cleanly when dispatch id does not exist", async () => {
		await withTempRepo(async ({ stateRoot }) => {
			await expect(
				finishSessionDispatch(stateRoot, "EPIC-1", "missing-id", {
					status: "completed",
				}),
			).rejects.toThrow("not found");
		});
	});
});

describe("session inspection and multi-source aggregation", () => {
	test("aggregates direct dispatches, workers, spend, routing observations (deduplicated), skips, and review lenses", async () => {
		await withTempRepo(async ({ repoRoot, stateRoot }) => {
			writeFileSync(
				join(stateRoot, "runs", "EPIC-1.md"),
				sampleLedger({
					id: "EPIC-1",
					title: "Billing renewal flow",
					keys: [
						{
							key: "ABC-1",
							title: "Proration engine",
							stage: "execute",
							mr: "42",
							status: "[executing]",
						},
						{
							key: "ABC-2",
							title: "Receipt export",
							stage: "review",
							mr: "43",
							status: "[ready !43]",
						},
					],
					verdicts: [
						"| 2026-12-16 | !43 | review | abcdef123456 | 111111111111 | 222222222222 | ready | review | cursor | claude-opus-4-7-thinking-high |",
					],
				}),
			);
			writeFileSync(
				join(stateRoot, "runs", "EPIC-1.run-contract.json"),
				JSON.stringify({ level: "max" }),
			);

			// Direct session dispatches across stages: one running, two completed (one with taskId for dedup)
			await startSessionDispatch(
				stateRoot,
				"EPIC-1",
				{
					id: "d-draft-1",
					stage: "draft",
					subagent: "approach-challenger",
					model: "claude-opus-4-7-thinking-high",
					tier: "frontier",
					key: "ABC-1",
					taskId: "task-draft-1",
				},
				{ now: () => new Date("2026-12-16T09:00:00.000Z") },
			);
			await finishSessionDispatch(
				stateRoot,
				"EPIC-1",
				"d-draft-1",
				{ status: "completed" },
				{ now: () => new Date("2026-12-16T09:00:20.000Z") },
			);

			await recordSessionDispatch(
				stateRoot,
				"EPIC-1",
				{
					id: "d-exec-1",
					stage: "execute",
					subagent: "test-writer",
					model: "claude-sonnet-5-5-high",
					tier: "standard",
					key: "ABC-1",
					status: "completed",
					usage: {
						inputTokens: 15_000,
						outputTokens: 3_000,
						costUsd: 0.08,
						wallTimeMs: 25_000,
					},
				},
				{ now: () => new Date("2026-12-16T09:05:00.000Z") },
			);

			await startSessionDispatch(
				stateRoot,
				"EPIC-1",
				{
					id: "d-exec-2",
					stage: "execute",
					subagent: "implementer",
					model: "claude-opus-4-7-thinking-high",
					tier: "frontier",
					key: "ABC-1",
				},
				{ now: () => new Date("2026-12-16T09:10:00.000Z") },
			);

			// Parallel workers
			const workersDir = join(stateRoot, "workers", "EPIC-1");
			mkdirSync(workersDir, { recursive: true });
			writeFileSync(
				join(workersDir, "dispatch.json"),
				JSON.stringify({
					workers: [
						{ key: "ABC-1", dispatchedAt: "2026-12-16T09:00:00.000Z" },
						{
							key: "ABC-2",
							dispatchedAt: "2026-12-16T08:30:00.000Z",
							finishedAt: "2026-12-16T08:55:00.000Z",
						},
					],
				}),
			);
			writeFileSync(
				join(workersDir, "ABC-1.md"),
				"| ABC-1 | Proration engine | execute | !42 |  | [executing] |\n",
			);
			writeFileSync(
				join(workersDir, "ABC-2.md"),
				"| ABC-2 | Receipt export | review | !43 |  | [ready !43] |\n",
			);

			// Spend record
			let spend = createSpendRecord({
				runId: "EPIC-1",
				limit: 20,
				unit: "dispatches",
			});
			spend = appendUsage(spend, { tier: "standard" });
			spend = appendUsage(spend, { tier: "frontier" });
			await writeSpend(stateRoot, "EPIC-1", 0, spend);

			// Routing observations: one matches task-draft-1 (enriches tokens without duplicating), one is standalone
			const routingRoot = join(repoRoot, ".delivery", "routing");
			const obsMatched = buildObservation({
				runId: "ABC-1",
				currentModel: "opus",
				currentModelId: "claude-opus-4-7-thinking-high",
				profile: {
					version: 1,
					taskId: "task-draft-1",
					stage: "draft",
					workType: "design",
					reasoningDepth: "high",
					ambiguity: "medium",
					blastRadius: "subsystem",
					risk: "material",
					novelty: "adaptation",
					verificationStrength: "strong",
					contextSize: "medium",
					domains: [],
					reason: ["approach challenge"],
					promotionTriggers: [],
				},
				outcome: {
					gates: [{ name: "approach", passed: true }],
					gatesPassed: true,
					repairs: 0,
					escalations: 0,
					terminal: "continue",
				},
				usage: {
					source: "tokens",
					inputTokens: 9_000,
					outputTokens: 2_000,
					costUsd: 0.15,
					wallTimeMs: 20_000,
				},
			});
			await persistObservation(routingRoot, obsMatched);

			const obsStandalone = buildObservation({
				runId: "ABC-2",
				currentModel: "sonnet",
				currentModelId: "gpt-5.6-sol-high",
				profile: {
					version: 1,
					taskId: "task-exec-2",
					stage: "execute",
					workType: "implement",
					reasoningDepth: "medium",
					ambiguity: "low",
					blastRadius: "local",
					risk: "reversible",
					novelty: "known-pattern",
					verificationStrength: "strong",
					contextSize: "small",
					domains: [],
					reason: ["standard implementer"],
					promotionTriggers: [],
				},
				outcome: {
					gates: [{ name: "green", passed: true }],
					gatesPassed: true,
					repairs: 0,
					escalations: 0,
					terminal: "approve",
				},
				usage: {
					source: "characters",
					inputChars: 12_000,
					outputChars: 4_000,
					wallTimeMs: 18_000,
				},
			});
			await persistObservation(routingRoot, obsStandalone);

			// Skipped worker
			await persistSkipBatch(routingRoot, "ABC-1", {
				skipId: "skip-assessor-1",
				worker: "ticket-assessor",
				reason: "complete ordinary ticket",
			});

			// Review lens models from .review/mr-43/<head>/max.md
			const mr43Head = join(repoRoot, ".review", "mr-43", "abcdef123456");
			mkdirSync(mr43Head, { recursive: true });
			writeFileSync(
				join(mr43Head, "max.md"),
				[
					"# Code review",
					"",
					"### Lens models",
					"- correctness-security: claude-sonnet-5-5-high",
					"- tests-spec: gemini-4-neon-high",
					"",
					"### Coverage",
				].join("\n"),
			);

			const report = await inspectSessions({
				repoRoot,
				now: new Date("2026-12-16T09:15:00.000Z"),
			});

			expect(report.warnings).toEqual([]);
			expect(report.runs).toHaveLength(1);
			const run = report.runs[0];
			expect(run?.runId).toBe("EPIC-1");
			expect(run?.level).toBe("max");
			expect(run?.active).toBe(true);
			expect(run?.workers).toHaveLength(2);
			expect(run?.workers.find((w) => w.key === "ABC-1")?.state).toBe("active");
			expect(run?.workers.find((w) => w.key === "ABC-2")?.state).toBe(
				"finished",
			);

			// 3 direct dispatches + 1 standalone routing obs + 2 review lenses = 6 (task-draft-1 deduplicated!)
			expect(run?.totals.spawned).toBe(6);
			expect(run?.totals.running).toBe(1);
			expect(run?.totals.completed).toBe(5);
			expect(run?.totals.skipped).toBe(1);

			// Token measurement honesty: d-draft-1 (enriched: 9k/2k) + d-exec-1 (15k/3k) = 24k in / 5k out (2/6 measured)
			expect(run?.totals.tokens.input).toBe(24_000);
			expect(run?.totals.tokens.output).toBe(5_000);
			expect(run?.totals.tokens.total).toBe(29_000);
			expect(run?.totals.tokens.measuredCount).toBe(2);
			expect(run?.totals.tokens.unmeasuredCount).toBe(4);
			// Character-only observation kept in chars, never counted as tokens
			expect(run?.totals.chars.input).toBe(12_000);
			expect(run?.totals.chars.output).toBe(4_000);
			expect(run?.totals.costUsd).toBe(0.23);

			// Stage ordering: draft, execute, review
			expect(run?.byStage.map((s) => s.stage)).toEqual([
				"draft",
				"execute",
				"review",
			]);
			expect(run?.byStage[0]?.skipped).toBe(1);
			expect(run?.byStage[2]?.models.map((m) => m.model).sort()).toEqual([
				"claude-sonnet-5-5-high",
				"gemini-4-neon-high",
			]);

			// Human-readable output
			const formatted = formatSessionsReport(report);
			expect(formatted).toContain("Delivery sessions (1 active run)");
			expect(formatted).toContain("Run: EPIC-1 - Billing renewal flow");
			expect(formatted).toContain("By SDLC stage:");
			expect(formatted).toContain("By model:");
			expect(formatted).toContain("Subagents spawned (6):");
			expect(formatted).toContain("Workers avoided (1):");
			expect(formatted).toContain("claude-opus-4-7-thinking-high");
			expect(formatted).toContain("gemini-4-neon-high");
			expect(formatted).toContain("2/6 measured");
			expect(formatted).toContain("Unmeasured dispatches are never estimated.");
			expect(formatted).not.toContain("—");
			expect(formatted).not.toContain("–");
		});
	});

	test("default scope hides completed runs when active runs exist, and --all / target / --stage filter cleanly", async () => {
		await withTempRepo(async ({ repoRoot, stateRoot }) => {
			writeFileSync(
				join(stateRoot, "runs", "ACTIVE-1.md"),
				sampleLedger({
					id: "ACTIVE-1",
					title: "Active epic",
					keys: [
						{
							key: "ACT-1",
							title: "First",
							stage: "draft",
							status: "[drafted]",
						},
						{
							key: "ACT-2",
							title: "Second",
							stage: "execute",
							status: "[executing]",
						},
					],
				}),
			);
			writeFileSync(
				join(stateRoot, "runs", "DONE-1.md"),
				sampleLedger({
					id: "DONE-1",
					title: "Finished epic",
					keys: [
						{
							key: "FIN-1",
							title: "Shipped",
							stage: "verify",
							mr: "9",
							status: "[verified !9]",
						},
					],
				}),
			);

			await recordSessionDispatch(stateRoot, "ACTIVE-1", {
				id: "d1",
				stage: "draft",
				subagent: "feasibility-analyst",
				model: "claude-sonnet-5-5-high",
				key: "ACT-1",
			});
			await recordSessionDispatch(stateRoot, "ACTIVE-1", {
				id: "d2",
				stage: "execute",
				subagent: "implementer",
				model: "claude-opus-4-7-thinking-high",
				key: "ACT-2",
			});
			await recordSessionDispatch(stateRoot, "DONE-1", {
				id: "d3",
				stage: "review",
				subagent: "review-lens",
				model: "gemini-4-neon-high",
				key: "FIN-1",
			});

			const activeOnly = await inspectSessions({ repoRoot });
			expect(activeOnly.runs.map((r) => r.runId)).toEqual(["ACTIVE-1"]);
			expect(activeOnly.hiddenCompletedRuns).toBe(1);

			const allRuns = await inspectSessions({ repoRoot, includeAll: true });
			expect(allRuns.runs.map((r) => r.runId)).toEqual(["ACTIVE-1", "DONE-1"]);
			expect(allRuns.hiddenCompletedRuns).toBe(0);

			const byTicket = await inspectSessions({ repoRoot, target: "ACT-2" });
			expect(byTicket.runs).toHaveLength(1);
			expect(byTicket.runs[0]?.filterKey).toBe("ACT-2");
			expect(byTicket.runs[0]?.dispatches.map((d) => d.id)).toEqual(["d2"]);

			const byStage = await inspectSessions({
				repoRoot,
				includeAll: true,
				stage: "review",
			});
			expect(byStage.totals.spawned).toBe(1);
			expect(
				byStage.runs.flatMap((r) => r.dispatches).map((d) => d.id),
			).toEqual(["d3"]);
		});
	});

	test("surfaces warnings for corrupt session files without hiding valid records", async () => {
		await withTempRepo(async ({ repoRoot, stateRoot }) => {
			await recordSessionDispatch(stateRoot, "RUN-9", {
				id: "good-1",
				stage: "groom",
				subagent: "groom-explorer",
				model: "claude-sonnet-5-5-high",
			});
			writeFileSync(
				join(stateRoot, "runs", "RUN-9", "sessions", "broken.json"),
				"{not valid json",
			);

			const report = await inspectSessions({ repoRoot });
			expect(report.runs).toHaveLength(1);
			expect(report.runs[0]?.dispatches.map((d) => d.id)).toEqual(["good-1"]);
			expect(report.warnings.some((w) => w.includes("broken.json"))).toBe(true);
		});
	});
});

describe("sessions CLI", () => {
	test("supports --help, start, finish, record, and inspect --json end-to-end", async () => {
		await withTempRepo(async ({ repoRoot }) => {
			const help = await runSessionsCli(["--help"]);
			expect(help.exitCode).toBe(0);
			expect(help.stdout).toContain("scripts/sessions.ts inspect");
			expect(help.stdout).toContain("SDLC stages:");

			const started = await runSessionsCli([
				"start",
				repoRoot,
				"RUN-1",
				"--stage",
				"execute",
				"--subagent",
				"implementer",
				"--model",
				"claude-opus-4-7-thinking-high",
				"--tier",
				"frontier",
				"--key",
				"ABC-77",
				"--id",
				"disp-1",
			]);
			expect(started.exitCode).toBe(0);
			expect(JSON.parse(started.stdout).id).toBe("disp-1");

			const finished = await runSessionsCli([
				"finish",
				repoRoot,
				"RUN-1",
				"disp-1",
				"--status",
				"completed",
				"--input-tokens",
				"5000",
				"--output-tokens",
				"1200",
				"--cost-usd",
				"0.11",
				"--wall-time-ms",
				"9400",
			]);
			expect(finished.exitCode).toBe(0);
			expect(JSON.parse(finished.stdout).status).toBe("completed");

			const inspected = await runSessionsCli([
				"inspect",
				repoRoot,
				"RUN-1",
				"--json",
			]);
			expect(inspected.exitCode).toBe(0);
			const parsed = JSON.parse(inspected.stdout);
			expect(parsed.totals.spawned).toBe(1);
			expect(parsed.totals.tokens.total).toBe(6200);
			expect(parsed.totals.costUsd).toBe(0.11);

			const badFlag = await runSessionsCli(["inspect", repoRoot, "--bogus"]);
			expect(badFlag.exitCode).toBe(2);
		});
	});

	test("respects DELIVERY_STATE_ROOT override", async () => {
		await withTempRepo(async ({ repoRoot }) => {
			const externalState = mkdtempSync(join(tmpdir(), "delivery-ext-state-"));
			try {
				const env = { DELIVERY_STATE_ROOT: externalState };
				const rec = await runSessionsCli(
					[
						"record",
						repoRoot,
						"EXT-1",
						"--stage",
						"review",
						"--subagent",
						"review-lens",
						"--model",
						"gemini-4-neon-high",
						"--input-tokens",
						"3200",
						"--output-tokens",
						"800",
					],
					{ env },
				);
				expect(rec.exitCode).toBe(0);

				const inspect = await runSessionsCli(["inspect", repoRoot, "--json"], {
					env,
				});
				expect(inspect.exitCode).toBe(0);
				const data = JSON.parse(inspect.stdout);
				expect(data.stateRoot).toBe(externalState);
				expect(data.totals.spawned).toBe(1);
				expect(data.totals.tokens.total).toBe(4000);
			} finally {
				rmSync(externalState, { recursive: true, force: true });
			}
		});
	});
});
