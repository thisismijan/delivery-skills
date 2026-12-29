import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { writeModelInventory } from "./model-catalogue";
import { createSpendRecord, writeSpend } from "./run-spend";
import { defaultRuntimeManifest } from "./runtime-manifest";
import { freezeAgainstLiveConstitution } from "./sdlc-constitution";
import { loadRunSessionDispatches } from "./sessions";
import {
	STEP_GATE_BUDGET_PAUSE_EXIT_CODE,
	StepGateResultSchema,
	evaluateStepGate,
	parseStepGateArgs,
} from "./step-gate";
import { configureWorkItemProvider } from "./work-item-config";

const script = join(import.meta.dir, "step-gate.ts");
const LIVE_FACTORY_ROOT = join(import.meta.dir, "..");

type Enforcement = "enforced" | "unenforced" | "unknown";

interface StepWorkspace {
	dir: string;
	repo: string;
	manifest: string;
}

function runtimeManifest(enforcement: Enforcement, adapter?: string) {
	return {
		version: 1,
		...(adapter ? { adapter } : {}),
		capabilities: {
			"process.run": {
				available: true,
				mode: "native",
				invocation: "bun",
			},
			"mutation.guard": {
				available: enforcement === "enforced",
				mode: enforcement === "enforced" ? "native" : "adapter",
				invocation: "hook.pre-mutation",
				enforcement,
			},
		},
	};
}

function contractDraft(
	runId: string,
	ticketKey: string,
	level?: "min" | "standard" | "max",
) {
	return {
		version: 1,
		runId,
		planVersion: 1,
		goal: "Ship atomic step gate",
		scope: ["Enforce stage-entry invariants atomically"],
		nonGoals: ["Drop backward-compatible scripts"],
		tickets: [
			{
				key: ticketKey,
				title: "Atomic step gate",
				acceptance: [
					"Given a healthy mutating stage, when delivery step runs, then one validated JSON object is returned",
				],
				blockedBy: [],
			},
		],
		permittedWrites: [
			"spec-branch",
			"tracker-comment",
			"board-status",
			"routing-artifacts",
			"implementation",
			"tests",
			"gates",
			"change-request",
			"draft-change-request",
			"review-artifacts",
			"review-notes",
			"addressed-change-request",
			"readiness-brief",
			"spec-archive",
			"verify-verdict",
		],
		humanOwned: [
			"merge",
			"tracker-close",
			"release-risk",
			"gate-override",
			"skill-install",
		],
		approval: {
			who: "operator",
			words: "yes, build it",
			at: "2026-11-01T00:00:00.000Z",
		},
		...(level ? { level } : {}),
	};
}

async function writeContract(
	path: string,
	runId: string,
	ticketKey: string,
	level?: "min" | "standard" | "max",
): Promise<ReturnType<typeof freezeAgainstLiveConstitution>> {
	const frozen = freezeAgainstLiveConstitution(
		contractDraft(runId, ticketKey, level),
		LIVE_FACTORY_ROOT,
	);
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, JSON.stringify(frozen));
	return frozen;
}

async function withWorkspace(
	options: {
		enforcement?: Enforcement;
		workItems?: "local" | "none";
		models?: string[] | null;
		adapter?: string;
	},
	fn: (workspace: StepWorkspace) => Promise<void>,
): Promise<void> {
	const dir = await mkdtemp(join(tmpdir(), "step-gate-"));
	try {
		const repo = join(dir, "repo");
		await mkdir(repo, { recursive: true });
		const manifest = join(dir, "runtime-manifest.json");
		await writeFile(
			manifest,
			JSON.stringify(
				runtimeManifest(options.enforcement ?? "enforced", options.adapter),
			),
		);
		if ((options.workItems ?? "local") === "local") {
			await configureWorkItemProvider({
				repositoryRoot: repo,
				providerId: "local-files",
				runtime: defaultRuntimeManifest(true),
			});
		}
		const models =
			options.models === undefined
				? ["claude-sonnet-4-6", "claude-opus-4-6", "gpt-5.4-medium"]
				: options.models;
		if (models !== null) {
			await writeModelInventory(
				repo,
				{
					version: 1,
					recordedAt: "2026-11-01T00:00:00.000Z",
					models,
					...(options.adapter ? { host: options.adapter } : {}),
				},
				options.adapter,
			);
		}
		await fn({ dir, repo, manifest });
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

function cleanEnv(overrides: Record<string, string> = {}) {
	const env = { ...process.env };
	for (const key of [
		"DELIVERY_FACTORY_ROOT",
		"DELIVERY_STATE_ROOT",
		"DELIVERY_LEVEL",
		"DELIVERY_HOST",
		"DELIVERY_FRONTIER_MODEL",
		"DELIVERY_STANDARD_MODEL",
		"PREFERRED_MODEL_FAMILY",
		"BUDGET_MODE",
		"BUDGET_LIMIT",
		"BUDGET_UNIT",
		"FACTORY_ROOT",
	]) {
		delete env[key];
	}
	return { ...env, ...overrides };
}

async function runCli(
	args: string[],
	env: Record<string, string> = {},
	cwd?: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
	const proc = Bun.spawn(["bun", script, ...args], {
		cwd,
		env: cleanEnv(env),
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, stdout, stderr };
}

describe("step-gate (1.2 healthy mutating stage)", () => {
	test("returns complete Zod-validated transition state in one call with exit 0", async () => {
		await withWorkspace({}, async (workspace) => {
			const contractPath = join(
				workspace.repo,
				".delivery",
				"runs",
				"run-1.run-contract.json",
			);
			const frozen = await writeContract(contractPath, "run-1", "ABC-12");
			const stateRoot = join(workspace.repo, ".delivery");
			await writeSpend(
				stateRoot,
				"run-1",
				0,
				createSpendRecord({
					runId: "run-1",
					limit: 20,
					unit: "dispatches",
				}),
			);

			const out = await runCli(
				[
					"execute",
					"--repo",
					workspace.repo,
					"--manifest",
					workspace.manifest,
					"--ticket",
					"ABC-12",
					"--run-id",
					"run-1",
					"--args",
					"ABC-12",
					"--status",
					"[drafted]",
				],
				{
					BUDGET_MODE: "report",
					BUDGET_LIMIT: "20",
				},
			);

			expect(out.code, out.stderr).toBe(0);
			const parsed = StepGateResultSchema.parse(JSON.parse(out.stdout));
			expect(parsed.ok).toBe(true);
			expect(parsed.stage).toBe("execute");
			expect(parsed.repoRoot).toBe(workspace.repo);
			expect(parsed.level).toBe("standard");
			expect(parsed.config?.level).toBe("standard");
			expect(parsed.contract).toMatchObject({
				path: contractPath,
				hash: frozen.contractHash,
				runId: "run-1",
				level: "standard",
			});
			expect(parsed.nextAction).toMatchObject({
				kind: "run",
				verb: "execute",
			});
			expect(parsed.spend).toMatchObject({
				mode: "report",
				recorded: true,
				spent: 0,
				ceiling: 20,
				gate: "report",
			});
			expect(parsed.models?.standard).toBe("claude-sonnet-4-6");
			expect(parsed.models?.frontier).toBe("claude-opus-4-6");
			expect(parsed.models?.secondFamily).toBe("gpt-5.4-medium");
			expect(parsed.sessionDispatch).toBeNull();
			expect(parsed.failures).toEqual([]);
		});
	});

	test("optionally starts a session dispatch only when every invariant passes", async () => {
		await withWorkspace({}, async (workspace) => {
			const contractPath = join(
				workspace.repo,
				".delivery",
				"runs",
				"run-1.run-contract.json",
			);
			await writeContract(contractPath, "run-1", "ABC-12");

			const out = await runCli(
				[
					"execute",
					"--repo",
					workspace.repo,
					"--manifest",
					workspace.manifest,
					"--ticket",
					"ABC-12",
					"--run-id",
					"run-1",
					"--start-session",
					"--subagent",
					"implementer",
					"--tier",
					"standard",
				],
				{ BUDGET_MODE: "off" },
			);

			expect(out.code, out.stderr).toBe(0);
			const parsed = StepGateResultSchema.parse(JSON.parse(out.stdout));
			expect(parsed.ok).toBe(true);
			expect(parsed.sessionDispatch).toMatchObject({
				status: "running",
				subagent: "implementer",
				tier: "standard",
				model: "claude-sonnet-4-6",
			});
			expect(existsSync(parsed.sessionDispatch?.path ?? "")).toBe(true);
			const loaded = await loadRunSessionDispatches(
				join(workspace.repo, ".delivery"),
				"run-1",
			);
			expect(loaded.records).toHaveLength(1);
			expect(loaded.records[0]?.subagent).toBe("implementer");
		});
	});
});

describe("step-gate (1.3 fail-closed with zero side effects)", () => {
	test("stops closed with exit 1 and zero session writes when mutation guard is unenforced", async () => {
		await withWorkspace({ enforcement: "unenforced" }, async (workspace) => {
			const contractPath = join(
				workspace.repo,
				".delivery",
				"runs",
				"run-1.run-contract.json",
			);
			await writeContract(contractPath, "run-1", "ABC-12");

			const out = await runCli(
				[
					"execute",
					"--repo",
					workspace.repo,
					"--manifest",
					workspace.manifest,
					"--ticket",
					"ABC-12",
					"--run-id",
					"run-1",
					"--start-session",
					"--subagent",
					"implementer",
					"--tier",
					"standard",
				],
				{ BUDGET_MODE: "off" },
			);

			expect(out.code).toBe(1);
			const parsed = StepGateResultSchema.parse(JSON.parse(out.stdout));
			expect(parsed.ok).toBe(false);
			expect(parsed.failures.some((f) => f.startsWith("mutationGate:"))).toBe(
				true,
			);
			expect(parsed.sessionDispatch).toBeNull();
			const loaded = await loadRunSessionDispatches(
				join(workspace.repo, ".delivery"),
				"run-1",
			);
			expect(loaded.records).toEqual([]);
		});
	});

	test("stops closed with exit 1 when requested level disagrees with frozen contract level", async () => {
		await withWorkspace({}, async (workspace) => {
			const contractPath = join(
				workspace.repo,
				".delivery",
				"runs",
				"run-1.run-contract.json",
			);
			await writeContract(contractPath, "run-1", "ABC-12", "standard");

			const out = await runCli(
				[
					"execute",
					"--repo",
					workspace.repo,
					"--manifest",
					workspace.manifest,
					"--ticket",
					"ABC-12",
					"--run-id",
					"run-1",
					"--level",
					"max",
					"--start-session",
					"--subagent",
					"implementer",
					"--tier",
					"standard",
				],
				{ BUDGET_MODE: "off" },
			);

			expect(out.code).toBe(1);
			const parsed = StepGateResultSchema.parse(JSON.parse(out.stdout));
			expect(parsed.ok).toBe(false);
			expect(parsed.failures.some((f) => f.startsWith("level:"))).toBe(true);
			expect(parsed.sessionDispatch).toBeNull();
			expect(
				(
					await loadRunSessionDispatches(
						join(workspace.repo, ".delivery"),
						"run-1",
					)
				).records,
			).toEqual([]);
		});
	});

	test("stops closed with exit 1 when ticket is absent from frozen run contract", async () => {
		await withWorkspace({}, async (workspace) => {
			const contractPath = join(
				workspace.repo,
				".delivery",
				"runs",
				"run-1.run-contract.json",
			);
			await writeContract(contractPath, "run-1", "ABC-99");

			const out = await runCli(
				[
					"execute",
					"--repo",
					workspace.repo,
					"--manifest",
					workspace.manifest,
					"--ticket",
					"ABC-12",
					"--run-id",
					"run-1",
					"--start-session",
					"--subagent",
					"implementer",
					"--tier",
					"standard",
				],
				{ BUDGET_MODE: "off" },
			);

			expect(out.code).toBe(1);
			const parsed = StepGateResultSchema.parse(JSON.parse(out.stdout));
			expect(parsed.ok).toBe(false);
			expect(parsed.failures.some((f) => f.startsWith("runContract:"))).toBe(
				true,
			);
			expect(parsed.sessionDispatch).toBeNull();
			expect(
				(
					await loadRunSessionDispatches(
						join(workspace.repo, ".delivery"),
						"run-1",
					)
				).records,
			).toEqual([]);
		});
	});

	test("stops closed with exit 1 when required frontier model tier is missing from inventory", async () => {
		await withWorkspace(
			{ models: ["claude-sonnet-4-6"] },
			async (workspace) => {
				const out = await runCli(
					[
						"execute",
						"--repo",
						workspace.repo,
						"--manifest",
						workspace.manifest,
						"--ticket",
						"ABC-12",
					],
					{ BUDGET_MODE: "off" },
				);

				expect(out.code).toBe(1);
				const parsed = StepGateResultSchema.parse(JSON.parse(out.stdout));
				expect(parsed.ok).toBe(false);
				expect(parsed.failures.some((f) => f.startsWith("models:"))).toBe(true);
			},
		);
	});
});

describe("step-gate (1.4 enforced budget ceiling pause)", () => {
	test("exits 3 with spend.gate === 'pause' and zero session dispatch when ceiling is reached", async () => {
		await withWorkspace({}, async (workspace) => {
			const contractPath = join(
				workspace.repo,
				".delivery",
				"runs",
				"run-1.run-contract.json",
			);
			await writeContract(contractPath, "run-1", "ABC-12");
			const stateRoot = join(workspace.repo, ".delivery");
			const record = createSpendRecord({
				runId: "run-1",
				limit: 10,
				unit: "dispatches",
			});
			await writeSpend(stateRoot, "run-1", 0, {
				...record,
				spent: 10,
			});

			const out = await runCli(
				[
					"execute",
					"--repo",
					workspace.repo,
					"--manifest",
					workspace.manifest,
					"--ticket",
					"ABC-12",
					"--run-id",
					"run-1",
					"--start-session",
					"--subagent",
					"implementer",
					"--tier",
					"standard",
				],
				{
					BUDGET_MODE: "enforce",
					BUDGET_LIMIT: "10",
				},
			);

			expect(out.code).toBe(STEP_GATE_BUDGET_PAUSE_EXIT_CODE);
			expect(out.code).toBe(3);
			const parsed = StepGateResultSchema.parse(JSON.parse(out.stdout));
			expect(parsed.ok).toBe(false);
			expect(parsed.spend?.gate).toBe("pause");
			expect(parsed.spend?.status).toBe("[paused: budget]");
			expect(parsed.failures).toEqual([]);
			expect(parsed.sessionDispatch).toBeNull();
			expect(
				(await loadRunSessionDispatches(stateRoot, "run-1")).records,
			).toEqual([]);
		});
	});
});

describe("parseStepGateArgs and module seam", () => {
	test("parses stage and flags cleanly and rejects unknown flags", () => {
		expect(
			parseStepGateArgs([
				"execute",
				"--repo",
				"/tmp/repo",
				"--run-id",
				"run-1",
				"--ticket",
				"ABC-12",
				"--level",
				"standard",
			]),
		).toMatchObject({
			stage: "execute",
			repoRoot: "/tmp/repo",
			runId: "run-1",
			ticketKey: "ABC-12",
			level: "standard",
		});
		expect(() => parseStepGateArgs([])).toThrow();
		expect(() => parseStepGateArgs(["execute", "--bogus", "x"])).toThrow();
	});

	test("evaluateStepGate returns exitCode directly for in-process callers", async () => {
		await withWorkspace({}, async (workspace) => {
			const outcome = await evaluateStepGate({
				stage: "groom",
				repoRoot: workspace.repo,
				manifestPath: workspace.manifest,
				factoryRoot: LIVE_FACTORY_ROOT,
				env: { BUDGET_MODE: "off" },
			});
			expect(outcome.exitCode).toBe(0);
			expect(outcome.result.ok).toBe(true);
		});
	});
});

describe("ROAD-6 fast-track quick and debug step-gate enforcement", () => {
	test("1.4: /delivery quick stops closed without an enforced mutation guard", async () => {
		for (const enforcement of ["unenforced", "unknown"] as const) {
			await withWorkspace(
				{ enforcement, workItems: "none" },
				async (workspace) => {
					const out = await runCli(
						[
							"quick",
							"--repo",
							workspace.repo,
							"--manifest",
							workspace.manifest,
							"--args",
							"quick fix date typo",
						],
						{ BUDGET_MODE: "off" },
					);
					expect(out.code, enforcement).toBe(1);
					const parsed = StepGateResultSchema.parse(JSON.parse(out.stdout));
					expect(parsed.ok).toBe(false);
					expect(
						parsed.failures.some((f) => f.startsWith("mutationGate:")),
					).toBe(true);
					expect(parsed.sessionDispatch).toBeNull();
				},
			);
		}
	});

	test("quick passes step-gate with enforced mutation guard and frontier model without work-item init", async () => {
		await withWorkspace(
			{ enforcement: "enforced", workItems: "none" },
			async (workspace) => {
				const out = await runCli(
					[
						"quick",
						"--repo",
						workspace.repo,
						"--manifest",
						workspace.manifest,
						"--args",
						"quick fix date typo",
					],
					{ BUDGET_MODE: "off" },
				);
				expect(out.code, out.stderr).toBe(0);
				const parsed = StepGateResultSchema.parse(JSON.parse(out.stdout));
				expect(parsed.ok).toBe(true);
				expect(parsed.models?.frontier).toBe("claude-opus-4-6");
				expect(
					parsed.preflight.checks.find((c) => c.id === "workItemConfig")
						?.status,
				).toBe("skipped");
			},
		);
	});

	test("quick stops closed when frontier model is unavailable for independent holdout review", async () => {
		await withWorkspace(
			{
				enforcement: "enforced",
				workItems: "none",
				models: ["claude-sonnet-4-6"],
			},
			async (workspace) => {
				const out = await runCli(
					["quick", "--repo", workspace.repo, "--manifest", workspace.manifest],
					{ BUDGET_MODE: "off" },
				);
				expect(out.code).toBe(1);
				const parsed = StepGateResultSchema.parse(JSON.parse(out.stdout));
				expect(parsed.ok).toBe(false);
				expect(parsed.failures.some((f) => f.startsWith("models:"))).toBe(true);
			},
		);
	});

	test("1.5: /delivery debug passes step-gate cleanly without mutation guard, work-item init, or model inventory", async () => {
		await withWorkspace(
			{ enforcement: "unenforced", workItems: "none", models: null },
			async (workspace) => {
				const out = await runCli(
					[
						"debug",
						"--repo",
						workspace.repo,
						"--manifest",
						workspace.manifest,
						"--args",
						'debug "checkout returns 500 on empty cart"',
					],
					{ BUDGET_MODE: "off" },
				);
				expect(out.code, out.stderr).toBe(0);
				const parsed = StepGateResultSchema.parse(JSON.parse(out.stdout));
				expect(parsed.ok).toBe(true);
				expect(parsed.nextAction).toMatchObject({
					kind: "run",
					verb: "debug",
					singleStep: true,
				});
				expect(
					parsed.preflight.checks.find((c) => c.id === "mutationGate")?.status,
				).toBe("passed");
				expect(
					parsed.preflight.checks.find((c) => c.id === "workItemConfig")
						?.status,
				).toBe("skipped");
			},
		);
	});

	test("1.6: /delivery research passes step-gate cleanly without mutation guard, work-item init, or model inventory", async () => {
		await withWorkspace(
			{ enforcement: "unenforced", workItems: "none", models: null },
			async (workspace) => {
				const out = await runCli(
					[
						"research",
						"--repo",
						workspace.repo,
						"--manifest",
						workspace.manifest,
						"--args",
						'research "evaluate sqlite backing store"',
					],
					{ BUDGET_MODE: "off" },
				);
				expect(out.code, out.stderr).toBe(0);
				const parsed = StepGateResultSchema.parse(JSON.parse(out.stdout));
				expect(parsed.ok).toBe(true);
				expect(parsed.nextAction).toMatchObject({
					kind: "run",
					verb: "research",
					singleStep: true,
				});
				expect(
					parsed.preflight.checks.find((c) => c.id === "mutationGate")?.status,
				).toBe("passed");
				expect(
					parsed.preflight.checks.find((c) => c.id === "workItemConfig")
						?.status,
				).toBe("skipped");
			},
		);
	});
});
