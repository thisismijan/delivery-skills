import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildObservation, persistObservation } from "./record-routing";
import { persistSkipBatch } from "./record-skip";
import { appendUsage, createSpendRecord, writeSpend } from "./run-spend";
import {
	evaluateSessions,
	expectedTierFor,
	finishSessionDispatch,
	formatSessionEvaluation,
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

	test("start snapshots host baseline tokens and finish --from-host records exact per-dispatch delta", async () => {
		await withTempRepo(async ({ repoRoot, stateRoot }) => {
			const claudeDir = mkdtempSync(join(tmpdir(), "sessions-claude-"));
			try {
				const encoded = repoRoot.replace(/[^A-Za-z0-9]/g, "-");
				mkdirSync(join(claudeDir, "sessions"), { recursive: true });
				mkdirSync(join(claudeDir, "projects", encoded), { recursive: true });
				writeFileSync(
					join(claudeDir, "sessions", "live.json"),
					JSON.stringify({
						pid: process.pid,
						sessionId: "sess-disp-1",
						cwd: repoRoot,
						startedAt: "2026-12-17T09:50:00.000Z",
					}),
				);
				const transcriptPath = join(
					claudeDir,
					"projects",
					encoded,
					"sess-disp-1.jsonl",
				);
				writeFileSync(
					transcriptPath,
					`${JSON.stringify({
						type: "assistant",
						timestamp: "2026-12-17T09:55:00.000Z",
						message: {
							id: "m-start",
							content: [{ type: "text", text: "baseline" }],
							usage: {
								input_tokens: 600,
								output_tokens: 200,
								cache_read_input_tokens: 200,
							},
						},
					})}\n`,
				);

				const env = {
					DELIVERY_HOST: "claude-code",
					CLAUDE_CONFIG_DIR: claudeDir,
				};
				const started = await runSessionsCli(
					[
						"start",
						repoRoot,
						"RUN-HOST-1",
						"--stage",
						"execute",
						"--subagent",
						"implementer",
						"--model",
						"claude-sonnet-5-5",
						"--id",
						"disp-host-1",
					],
					{ env, now: () => new Date("2026-12-17T10:00:00.000Z") },
				);
				expect(started.exitCode).toBe(0);

				writeFileSync(
					transcriptPath,
					`${[
						JSON.stringify({
							type: "assistant",
							timestamp: "2026-12-17T09:55:00.000Z",
							message: {
								id: "m-start",
								content: [{ type: "text", text: "baseline" }],
								usage: {
									input_tokens: 600,
									output_tokens: 200,
									cache_read_input_tokens: 200,
								},
							},
						}),
						JSON.stringify({
							type: "assistant",
							timestamp: "2026-12-17T10:03:00.000Z",
							message: {
								id: "m-end",
								content: [{ type: "text", text: "done" }],
								usage: {
									input_tokens: 1400,
									output_tokens: 700,
									cache_read_input_tokens: 300,
								},
							},
						}),
					].join("\n")}\n`,
				);

				const finished = await runSessionsCli(
					["finish", repoRoot, "RUN-HOST-1", "disp-host-1", "--from-host"],
					{ env, now: () => new Date("2026-12-17T10:04:00.000Z") },
				);
				expect(finished.exitCode).toBe(0);

				const loaded = await loadRunSessionDispatches(stateRoot, "RUN-HOST-1");
				expect(loaded.records).toHaveLength(1);
				expect(loaded.records[0]?.usage).toMatchObject({
					source: "tokens",
					totalTokens: 2400,
					inputTokens: 1400,
					outputTokens: 700,
					cachedInputTokens: 300,
				});
			} finally {
				rmSync(claudeDir, { recursive: true, force: true });
			}
		});
	});

	test("finish --from-host degrades safely to source unavailable with zero fabrication when store is missing", async () => {
		await withTempRepo(async ({ repoRoot, stateRoot }) => {
			const env = {
				DELIVERY_HOST: "claude-code",
				CLAUDE_CONFIG_DIR: join(repoRoot, "missing-claude-store"),
			};
			const started = await runSessionsCli(
				[
					"start",
					repoRoot,
					"RUN-HOST-MISS",
					"--stage",
					"execute",
					"--subagent",
					"implementer",
					"--model",
					"claude-sonnet-5-5",
					"--id",
					"disp-miss-1",
				],
				{ env, now: () => new Date("2026-12-17T10:00:00.000Z") },
			);
			expect(started.exitCode).toBe(0);

			const finished = await runSessionsCli(
				["finish", repoRoot, "RUN-HOST-MISS", "disp-miss-1", "--from-host"],
				{ env, now: () => new Date("2026-12-17T10:02:00.000Z") },
			);
			expect(finished.exitCode).toBe(0);

			const loaded = await loadRunSessionDispatches(stateRoot, "RUN-HOST-MISS");
			expect(loaded.records).toHaveLength(1);
			expect(loaded.records[0]?.usage?.source).toBe("unavailable");
			expect(loaded.records[0]?.usage?.inputTokens).toBeUndefined();
			expect(loaded.records[0]?.usage?.outputTokens).toBeUndefined();
			expect(loaded.records[0]?.usage?.totalTokens).toBeUndefined();
		});
	});

	test("finish --from-host fails closed to unavailable when concurrent sessions are ambiguous", async () => {
		await withTempRepo(async ({ repoRoot, stateRoot }) => {
			const claudeDir = mkdtempSync(join(tmpdir(), "sessions-claude-ambig-"));
			try {
				const encoded = repoRoot.replace(/[^A-Za-z0-9]/g, "-");
				mkdirSync(join(claudeDir, "sessions"), { recursive: true });
				mkdirSync(join(claudeDir, "projects", encoded), { recursive: true });
				for (const sid of ["sess-ambig-1", "sess-ambig-2"]) {
					writeFileSync(
						join(claudeDir, "sessions", `${sid}.json`),
						JSON.stringify({
							pid: process.pid,
							sessionId: sid,
							cwd: repoRoot,
							startedAt: "2026-12-17T10:00:00.000Z",
						}),
					);
					writeFileSync(
						join(claudeDir, "projects", encoded, `${sid}.jsonl`),
						`${JSON.stringify({
							type: "assistant",
							timestamp: "2026-12-17T10:01:00.000Z",
							message: {
								id: `m-${sid}`,
								content: [{ type: "text", text: "work" }],
								usage: { input_tokens: 1000, output_tokens: 500 },
							},
						})}\n`,
					);
				}

				const env = {
					DELIVERY_HOST: "claude-code",
					CLAUDE_CONFIG_DIR: claudeDir,
				};
				const started = await runSessionsCli(
					[
						"start",
						repoRoot,
						"RUN-HOST-AMBIG",
						"--stage",
						"execute",
						"--subagent",
						"implementer",
						"--model",
						"claude-sonnet-5-5",
						"--id",
						"disp-ambig-1",
					],
					{ env, now: () => new Date("2026-12-17T10:00:00.000Z") },
				);
				expect(started.exitCode).toBe(0);

				const finished = await runSessionsCli(
					["finish", repoRoot, "RUN-HOST-AMBIG", "disp-ambig-1", "--from-host"],
					{ env, now: () => new Date("2026-12-17T10:02:00.000Z") },
				);
				expect(finished.exitCode).toBe(0);

				const loaded = await loadRunSessionDispatches(
					stateRoot,
					"RUN-HOST-AMBIG",
				);
				expect(loaded.records).toHaveLength(1);
				expect(loaded.records[0]?.usage?.source).toBe("unavailable");
				expect(loaded.records[0]?.usage?.totalTokens).toBeUndefined();
			} finally {
				rmSync(claudeDir, { recursive: true, force: true });
			}
		});
	});
});

describe("retro session model evaluation", () => {
	test("evaluates completed runs by stage: catches floor breaches, rework, over-provisioning, cost share, review diversity, and unmeasured stages", async () => {
		await withTempRepo(async ({ repoRoot, stateRoot }) => {
			writeFileSync(
				join(stateRoot, "runs", "run-retro-1.md"),
				sampleLedger({
					id: "run-retro-1",
					title: "Retro Model Evaluation Run",
					keys: [
						{
							key: "RETRO-101",
							title: "Session eval slice",
							stage: "6",
							mr: "!55",
							status: "[verified !55]",
						},
					],
				}),
			);
			writeFileSync(
				join(stateRoot, "runs", "run-retro-1.run-contract.json"),
				JSON.stringify({ level: "standard" }),
			);

			// Create change + 3 green gate runs to trigger execute rework signal.
			mkdirSync(join(repoRoot, "openspec", "changes", "retro-101-eval"), {
				recursive: true,
			});
			mkdirSync(join(repoRoot, ".review", "retro-101-eval"), {
				recursive: true,
			});
			for (let i = 1; i <= 3; i += 1) {
				writeFileSync(
					join(repoRoot, ".review", "retro-101-eval", `green-gate-${i}.json`),
					JSON.stringify({ passed: i === 3 }),
				);
			}

			// 1. Draft: ticket-assessor (defaults to standard) ran cleanly on frontier -> over-provisioned candidate
			await recordSessionDispatch(stateRoot, "run-retro-1", {
				id: "eval-draft-assessor",
				stage: "draft",
				subagent: "ticket-assessor",
				model: "claude-opus-4-7",
				key: "RETRO-101",
				status: "completed",
				usage: {
					source: "tokens",
					inputTokens: 4000,
					outputTokens: 1000,
					costUsd: 0.12,
				},
			});

			// 2. Draft: approach-challenger (frontier floor) ran on frontier but failed -> frontier-rework
			await recordSessionDispatch(stateRoot, "run-retro-1", {
				id: "eval-draft-challenger",
				stage: "draft",
				subagent: "approach-challenger",
				model: "claude-opus-4-7",
				tier: "frontier",
				key: "RETRO-101",
				status: "failed",
				usage: {
					source: "tokens",
					inputTokens: 6000,
					outputTokens: 2000,
					costUsd: 0.18,
				},
			});

			// 3. Execute: implementer (standard) failed + 3 green gate runs -> under-provisioned-rework & cost concentration
			await recordSessionDispatch(stateRoot, "run-retro-1", {
				id: "eval-exec-impl",
				stage: "execute",
				subagent: "implementer",
				model: "claude-sonnet-4-6",
				tier: "standard",
				key: "RETRO-101",
				status: "failed",
				usage: {
					source: "tokens",
					inputTokens: 45000,
					outputTokens: 15000,
					costUsd: 0.55,
				},
			});

			// 4. Execute: holdout-reviewer (frontier floor) ran on standard -> HIGH severity floor-breach!
			await recordSessionDispatch(stateRoot, "run-retro-1", {
				id: "eval-exec-holdout",
				stage: "execute",
				subagent: "holdout-reviewer",
				model: "claude-sonnet-4-6",
				key: "RETRO-101",
				status: "completed",
			});

			// 5. Review: two review lenses in max.md on a single model family (no tokens) -> single-family-review + unmeasured-stage
			const reviewHeadDir = join(repoRoot, ".review", "mr-55", "aabbcc112233");
			mkdirSync(reviewHeadDir, { recursive: true });
			writeFileSync(
				join(reviewHeadDir, "max.md"),
				[
					"# Max review",
					"",
					"### Lens models",
					"- Lens 1 (Correctness): claude-sonnet-4-6",
					"- Lens 2 (Security): claude-sonnet-4-6",
				].join("\n"),
			);

			// 6. Routing observation with cheaper shadow recommendation and no safety floor on groom.
			const obs = buildObservation({
				runId: "run-retro-1",
				currentModel: "sonnet",
				currentModelId: "claude-sonnet-4-6",
				profile: {
					version: 1,
					taskId: "retro-groom-search",
					stage: "groom",
					workType: "search",
					risk: "reversible",
					ambiguity: "low",
					blastRadius: "local",
					novelty: "known-pattern",
					reasoningDepth: "low",
					verificationStrength: "strong",
					contextSize: "small",
					domains: [],
					reason: ["small reversible codebase lookup"],
					promotionTriggers: [],
				},
				outcome: {
					gates: [{ name: "search", passed: true }],
					gatesPassed: true,
					repairs: 0,
					escalations: 0,
					terminal: "continue",
				},
				usage: {
					source: "tokens",
					inputTokens: 1500,
					outputTokens: 500,
					costUsd: 0.02,
				},
			});
			await persistObservation(join(repoRoot, ".delivery", "routing"), obs);

			const report = await evaluateSessions(repoRoot, {
				target: "RETRO-101",
			});

			expect(report.runsEvaluated).toHaveLength(1);
			expect(report.runsEvaluated[0]?.runId).toBe("run-retro-1");
			expect(report.measurement).toBe("partial");
			expect(report.stages.map((s) => s.stage)).toEqual([
				"groom",
				"draft",
				"execute",
				"review",
			]);

			const kinds = report.findings.map(
				(f) => `${f.severity}:${f.kind}:${f.stage}`,
			);
			expect(kinds).toContain("high:floor-breach:execute");
			expect(kinds).toContain("medium:under-provisioned-rework:execute");
			expect(kinds).toContain("medium:frontier-rework:draft");
			expect(kinds).toContain("medium:over-provisioned-candidate:draft");
			expect(kinds).toContain("medium:over-provisioned-candidate:groom");
			expect(kinds).toContain("info:cost-concentration:execute");
			expect(kinds).toContain("info:single-family-review:review");
			expect(kinds).toContain("info:unmeasured-stage:review");

			// Findings are sorted high -> medium -> info
			expect(report.findings[0]?.severity).toBe("high");
			expect(report.findings[0]?.kind).toBe("floor-breach");
			// Every cheaper-model candidate requires a paired benchmark
			const candidates = report.findings.filter(
				(f) => f.kind === "over-provisioned-candidate",
			);
			expect(candidates.length).toBeGreaterThanOrEqual(2);
			for (const candidate of candidates) {
				expect(candidate.requiresBenchmark).toBe(true);
			}

			// Review lens tier was inferred from catalogue as standard (not floor-breached)
			const reviewStage = report.stages.find((s) => s.stage === "review");
			expect(reviewStage?.models[0]?.tier).toBe("standard");
			expect(reviewStage?.models[0]?.family).toBe("claude");
			expect(reviewStage?.tokens.total).toBeNull();

			const rendered = formatSessionEvaluation(report);
			expect(rendered).toContain("Session model evaluation (target RETRO-101)");
			expect(rendered).toContain("Stage-by-stage models:");
			expect(rendered).toContain("Evaluation findings:");
			expect(rendered).toContain("[requires paired benchmark]");
			expect(rendered).toContain("not measured");
		});
	});

	test("does not flag over-provisioning on max-level runs or multi-family reviews", async () => {
		await withTempRepo(async ({ repoRoot, stateRoot }) => {
			writeFileSync(
				join(stateRoot, "runs", "run-max-1.md"),
				sampleLedger({
					id: "run-max-1",
					title: "Max Level Run",
					keys: [
						{
							key: "MAX-1",
							title: "Hard slice",
							stage: "6",
							mr: "!77",
							status: "[merged !77]",
						},
					],
				}),
			);
			writeFileSync(
				join(stateRoot, "runs", "run-max-1.run-contract.json"),
				JSON.stringify({ level: "max" }),
			);

			await recordSessionDispatch(stateRoot, "run-max-1", {
				id: "max-assessor",
				stage: "draft",
				subagent: "ticket-assessor",
				model: "claude-opus-4-7",
				key: "MAX-1",
				status: "completed",
				usage: { source: "tokens", inputTokens: 2000, outputTokens: 500 },
			});
			await recordSessionDispatch(stateRoot, "run-max-1", {
				id: "max-lens-1",
				stage: "review",
				subagent: "review-lens",
				model: "claude-sonnet-4-6",
				key: "MAX-1",
				status: "completed",
				usage: { source: "tokens", inputTokens: 2000, outputTokens: 500 },
			});
			await recordSessionDispatch(stateRoot, "run-max-1", {
				id: "max-lens-2",
				stage: "review",
				subagent: "review-lens",
				model: "gemini-4-neon-medium",
				key: "MAX-1",
				status: "completed",
				usage: { source: "tokens", inputTokens: 2000, outputTokens: 500 },
			});

			const report = await evaluateSessions(repoRoot, { target: "run-max-1" });
			expect(report.measurement).toBe("measured");
			expect(report.totals.distinctFamilies).toBe(2);
			expect(
				report.findings.some((f) => f.kind === "over-provisioned-candidate"),
			).toBe(false);
			expect(
				report.findings.some((f) => f.kind === "single-family-review"),
			).toBe(false);
			expect(report.findings.some((f) => f.kind === "floor-breach")).toBe(
				false,
			);
			expect(report.summary.join(" ")).toContain(
				"No model floor breaches, rework mismatches, or over-provisioning candidates were found.",
			);
		});
	});

	test("reports missing session records honestly and works via CLI evaluate subcommand", async () => {
		await withTempRepo(async ({ repoRoot, stateRoot }) => {
			expect(expectedTierFor("execute", "holdout-reviewer")).toMatchObject({
				tier: "frontier",
				isFloor: true,
			});
			expect(expectedTierFor("review", "review-lens:security")).toMatchObject({
				tier: "standard",
				isFloor: true,
			});
			expect(expectedTierFor("execute", "custom-worker")).toBeNull();

			const empty = await runSessionsCli([
				"evaluate",
				repoRoot,
				"MISSING-9",
				"--json",
			]);
			expect(empty.exitCode).toBe(0);
			const emptyJson = JSON.parse(empty.stdout);
			expect(emptyJson.totals.dispatches).toBe(0);
			expect(emptyJson.measurement).toBe("not-measured");
			expect(emptyJson.summary[0]).toContain(
				"No session dispatches were recorded",
			);

			await recordSessionDispatch(stateRoot, "CLI-EVAL-1", {
				id: "cli-ev-1",
				stage: "execute",
				subagent: "holdout-reviewer",
				model: "claude-opus-4-7",
				status: "completed",
				usage: { source: "tokens", inputTokens: 3000, outputTokens: 1000 },
			});

			const textRun = await runSessionsCli([
				"evaluate",
				repoRoot,
				"CLI-EVAL-1",
			]);
			expect(textRun.exitCode).toBe(0);
			expect(textRun.stdout).toContain(
				"Session model evaluation (target CLI-EVAL-1)",
			);
			expect(textRun.stdout).toContain("claude-opus-4-7 (frontier, claude)");

			const help = await runSessionsCli(["--help"]);
			expect(help.stdout).toContain("scripts/sessions.ts evaluate");
		});
	});
});
