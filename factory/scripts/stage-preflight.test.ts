import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { defaultRuntimeManifest } from "./runtime-manifest";
import { freezeAgainstLiveConstitution } from "./sdlc-constitution";
import {
	type PreflightCheckId,
	type StagePreflightResult,
	parseStagePreflightArgs,
	runStagePreflight,
} from "./stage-preflight";
import { configureWorkItemProvider } from "./work-item-config";

const script = join(import.meta.dir, "stage-preflight.ts");
const LIVE_FACTORY_ROOT = join(import.meta.dir, "..");
const CHECK_ORDER: PreflightCheckId[] = [
	"constitution",
	"mutationGate",
	"runContract",
	"workItemConfig",
];

type Enforcement = "enforced" | "unenforced" | "unknown";
type WorkItems = "local" | "none" | "unavailable";

interface Workspace {
	dir: string;
	repo: string;
	manifest: string;
}

interface PreflightOptions {
	contract?: string;
	runId?: string;
	ticket?: string;
	factoryRoot?: string;
	manifest?: string;
	env?: Record<string, string>;
}

interface Outcome {
	result: StagePreflightResult;
	exitCode: number | undefined;
}

function runtimeManifest(enforcement: Enforcement) {
	return {
		version: 1,
		capabilities: {
			"mutation.guard": {
				available: true,
				mode: enforcement === "enforced" ? "native" : "adapter",
				invocation: "hook.pre-mutation",
				enforcement,
			},
		},
	};
}

async function withWorkspace(
	options: { enforcement?: Enforcement; workItems?: WorkItems },
	fn: (workspace: Workspace) => Promise<void>,
): Promise<void> {
	const dir = await mkdtemp(join(tmpdir(), "stage-preflight-"));
	try {
		const repo = join(dir, "repo");
		await mkdir(repo, { recursive: true });
		const manifest = join(dir, "runtime-manifest.json");
		await writeFile(
			manifest,
			JSON.stringify(runtimeManifest(options.enforcement ?? "enforced")),
		);
		const workItems = options.workItems ?? "local";
		if (workItems === "local") {
			await configureWorkItemProvider({
				repositoryRoot: repo,
				providerId: "local-files",
				runtime: defaultRuntimeManifest(true),
			});
		}
		if (workItems === "unavailable") {
			await mkdir(join(repo, ".delivery"), { recursive: true });
			await writeFile(
				join(repo, ".delivery", "work-items.json"),
				JSON.stringify({
					version: 1,
					provider: { id: "jira", kind: "remote" },
					confirmed: true,
				}),
			);
		}
		await fn({ dir, repo, manifest });
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

function contractDraft(ticketKey: string) {
	return {
		version: 1,
		runId: "demo-run",
		planVersion: 1,
		goal: "Unify stage preflight",
		scope: ["Add a stage preflight command"],
		nonGoals: ["Replace the conductor bootstrap"],
		tickets: [
			{
				key: ticketKey,
				title: "Unify stage preflight",
				acceptance: [
					"Given a stage starts, when preflight runs, then every check is enforced",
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
			words: "yes, ship that plan",
			at: "2026-10-18T00:00:00.000Z",
		},
	};
}

async function writeContract(path: string, ticketKey: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(
		path,
		JSON.stringify(freezeAgainstLiveConstitution(contractDraft(ticketKey))),
	);
}

function cliEnv(overrides: Record<string, string>) {
	const {
		DELIVERY_FACTORY_ROOT: _factory,
		DELIVERY_STATE_ROOT: _state,
		...inherited
	} = process.env;
	return { ...inherited, ...overrides };
}

async function runCli(
	args: string[],
	env: Record<string, string> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
	const proc = Bun.spawn(["bun", script, ...args], {
		env: cliEnv(env),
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

async function preflight(
	mode: "module" | "cli",
	workspace: Workspace,
	stage: string,
	options: PreflightOptions = {},
): Promise<Outcome> {
	const manifest = options.manifest ?? workspace.manifest;
	if (mode === "module") {
		const result = await runStagePreflight({
			stage,
			repoRoot: workspace.repo,
			manifestPath: manifest,
			contractPath: options.contract,
			runId: options.runId,
			ticketKey: options.ticket,
			factoryRoot: options.factoryRoot ?? LIVE_FACTORY_ROOT,
			env: options.env ?? {},
		});
		return { result, exitCode: undefined };
	}
	const args = [stage, workspace.repo, manifest];
	if (options.contract) args.push("--contract", options.contract);
	if (options.runId) args.push("--run-id", options.runId);
	if (options.ticket) args.push("--ticket", options.ticket);
	const env = { ...options.env };
	if (options.factoryRoot) env.DELIVERY_FACTORY_ROOT = options.factoryRoot;
	const run = await runCli(args, env);
	return {
		result: JSON.parse(run.stdout) as StagePreflightResult,
		exitCode: run.code,
	};
}

function expectExit(outcome: Outcome, code: 0 | 1): void {
	if (outcome.exitCode !== undefined) expect(outcome.exitCode).toBe(code);
}

function statuses(result: StagePreflightResult) {
	return Object.fromEntries(
		result.checks.map((check) => [check.id, check.status]),
	);
}

function failedIds(result: StagePreflightResult): string[] {
	return result.failures.map((failure) =>
		failure.slice(0, failure.indexOf(":")),
	);
}

function expectFailClosed(outcome: Outcome, failed: PreflightCheckId[]): void {
	const { result } = outcome;
	expect(result.ok).toBe(false);
	expect(failedIds(result)).toEqual(failed);
	expect(result.checks.map((check) => check.id)).toEqual(CHECK_ORDER);
	expect(result.failures).toEqual(
		result.checks
			.filter((check) => !check.ok)
			.map((check) => `${check.id}: ${check.detail}`),
	);
	for (const failure of result.failures) {
		expect(failure).toMatch(/^\w+: \S/);
	}
	expect(
		result.checks
			.filter((check) => !check.ok)
			.every((check) => check.status === "failed"),
	).toBe(true);
	expectExit(outcome, 1);
}

for (const mode of ["module", "cli"] as const) {
	describe(`stage preflight through the ${mode}`, () => {
		test("a mutating work-item stage passes every check with a valid contract", async () => {
			await withWorkspace({}, async (workspace) => {
				const contract = join(workspace.dir, "demo-run.run-contract.json");
				await writeContract(contract, "LOCAL-3");
				const outcome = await preflight(mode, workspace, "draft", {
					contract,
					ticket: "LOCAL-3",
				});
				expect(outcome.result.ok).toBe(true);
				expect(outcome.result.stage).toBe("draft");
				expect(outcome.result.failures).toEqual([]);
				expect(outcome.result.checks.map((check) => check.id)).toEqual(
					CHECK_ORDER,
				);
				expect(statuses(outcome.result)).toEqual({
					constitution: "passed",
					mutationGate: "passed",
					runContract: "passed",
					workItemConfig: "passed",
				});
				expect(outcome.result.checks.every((check) => check.ok)).toBe(true);
				expect(
					outcome.result.checks.find((check) => check.id === "workItemConfig")
						?.detail,
				).toContain("local-files");
				expectExit(outcome, 0);
			});
		});

		test("execute and address-comments also pass with a valid contract", async () => {
			await withWorkspace({}, async (workspace) => {
				const contract = join(workspace.dir, "demo-run.run-contract.json");
				await writeContract(contract, "LOCAL-3");
				for (const stage of ["execute", "address-comments"]) {
					const outcome = await preflight(mode, workspace, stage, {
						contract,
						ticket: "LOCAL-3",
					});
					expect(outcome.result.ok).toBe(true);
					expect(outcome.result.stage).toBe(stage);
					expectExit(outcome, 0);
				}
			});
		});

		test("a read-only stage passes without a work-item configuration or contract", async () => {
			await withWorkspace(
				{ enforcement: "unenforced", workItems: "none" },
				async (workspace) => {
					const outcome = await preflight(mode, workspace, "groom");
					expect(outcome.result.ok).toBe(true);
					expect(outcome.result.failures).toEqual([]);
					expect(statuses(outcome.result)).toEqual({
						constitution: "passed",
						mutationGate: "passed",
						runContract: "skipped",
						workItemConfig: "skipped",
					});
					expect(
						outcome.result.checks
							.filter((check) => check.status === "skipped")
							.every((check) => check.ok),
					).toBe(true);
					expectExit(outcome, 0);
				},
			);
		});

		test("a run id with no contract under the state root skips the contract check", async () => {
			await withWorkspace({}, async (workspace) => {
				const outcome = await preflight(mode, workspace, "execute", {
					runId: "demo-run",
					ticket: "LOCAL-3",
				});
				expect(outcome.result.ok).toBe(true);
				expect(statuses(outcome.result).runContract).toBe("skipped");
				expect(
					outcome.result.checks.find((check) => check.id === "runContract")?.ok,
				).toBe(true);
				expectExit(outcome, 0);
			});
		});

		test("a run id validates the contract stored under the default state root", async () => {
			await withWorkspace({}, async (workspace) => {
				const stored = join(
					workspace.repo,
					".delivery",
					"runs",
					"demo-run.run-contract.json",
				);
				await writeContract(stored, "LOCAL-3");
				const passing = await preflight(mode, workspace, "execute", {
					runId: "demo-run",
					ticket: "LOCAL-3",
				});
				expect(passing.result.ok).toBe(true);
				expect(statuses(passing.result).runContract).toBe("passed");
				expectExit(passing, 0);
				await writeContract(stored, "LOCAL-9");
				const failing = await preflight(mode, workspace, "execute", {
					runId: "demo-run",
					ticket: "LOCAL-3",
				});
				expect(statuses(failing.result).runContract).toBe("failed");
				expectFailClosed(failing, ["runContract"]);
			});
		});

		test("a run id honors DELIVERY_STATE_ROOT when it is set", async () => {
			await withWorkspace({}, async (workspace) => {
				const stateRoot = join(workspace.dir, "state");
				await writeContract(
					join(stateRoot, "runs", "demo-run.run-contract.json"),
					"LOCAL-9",
				);
				const outcome = await preflight(mode, workspace, "execute", {
					runId: "demo-run",
					ticket: "LOCAL-3",
					env: { DELIVERY_STATE_ROOT: stateRoot },
				});
				expect(statuses(outcome.result).runContract).toBe("failed");
				expectFailClosed(outcome, ["runContract"]);
			});
		});

		test("an unsafe run id fails the contract check", async () => {
			await withWorkspace({}, async (workspace) => {
				const outcome = await preflight(mode, workspace, "execute", {
					runId: "../escape",
					ticket: "LOCAL-3",
				});
				expect(statuses(outcome.result).runContract).toBe("failed");
				expectFailClosed(outcome, ["runContract"]);
			});
		});

		test("a missing constitution fails closed and fails a requested contract check", async () => {
			await withWorkspace({}, async (workspace) => {
				const contract = join(workspace.dir, "demo-run.run-contract.json");
				await writeContract(contract, "LOCAL-3");
				const missing = join(workspace.dir, "no-factory", "factory");
				const withContract = await preflight(mode, workspace, "draft", {
					contract,
					ticket: "LOCAL-3",
					factoryRoot: missing,
				});
				expect(statuses(withContract.result).constitution).toBe("failed");
				expectFailClosed(withContract, ["constitution", "runContract"]);
				const withoutContract = await preflight(mode, workspace, "draft", {
					ticket: "LOCAL-3",
					factoryRoot: missing,
				});
				expectFailClosed(withoutContract, ["constitution"]);
			});
		});

		test("an unenforced or unknown mutation guard stops a mutating stage", async () => {
			for (const enforcement of ["unenforced", "unknown"] as const) {
				await withWorkspace({ enforcement }, async (workspace) => {
					const outcome = await preflight(mode, workspace, "execute", {
						ticket: "LOCAL-3",
					});
					expect(statuses(outcome.result).mutationGate).toBe("failed");
					expectFailClosed(outcome, ["mutationGate"]);
				});
			}
		});

		test("a read-only host refusal carries a handoff naming the ticket and an allowed stage carries none", async () => {
			await withWorkspace({ enforcement: "unenforced" }, async (workspace) => {
				const refused = await preflight(mode, workspace, "execute", {
					ticket: "LOCAL-3",
				});
				expectFailClosed(refused, ["mutationGate"]);
				expect(refused.result.handoff?.resumeCommand).toBe(
					"/delivery execute LOCAL-3",
				);
				const readOnly = await preflight(mode, workspace, "groom");
				expect(readOnly.result.ok).toBe(true);
				expect(readOnly.result.handoff).toBeUndefined();
			});
			await withWorkspace({ enforcement: "enforced" }, async (workspace) => {
				const allowed = await preflight(mode, workspace, "execute", {
					ticket: "LOCAL-3",
				});
				expect(allowed.result.handoff).toBeUndefined();
			});
		});

		test("an unknown stage fails the mutation gate", async () => {
			await withWorkspace({}, async (workspace) => {
				const outcome = await preflight(mode, workspace, "not-a-stage");
				expect(outcome.result.stage).toBe("not-a-stage");
				expectFailClosed(outcome, ["mutationGate"]);
			});
		});

		test("a missing explicit contract file fails the contract check", async () => {
			await withWorkspace({}, async (workspace) => {
				const outcome = await preflight(mode, workspace, "draft", {
					contract: join(workspace.dir, "absent.run-contract.json"),
					ticket: "LOCAL-3",
				});
				expect(statuses(outcome.result).runContract).toBe("failed");
				expectFailClosed(outcome, ["runContract"]);
			});
		});

		test("an invalid explicit contract file fails the contract check", async () => {
			await withWorkspace({}, async (workspace) => {
				const contract = join(workspace.dir, "demo-run.run-contract.json");
				await writeContract(contract, "LOCAL-3");
				const frozen = JSON.parse(await Bun.file(contract).text());
				await writeFile(
					contract,
					JSON.stringify({ ...frozen, goal: "also rebuild billing" }),
				);
				const tampered = await preflight(mode, workspace, "draft", {
					contract,
					ticket: "LOCAL-3",
				});
				expectFailClosed(tampered, ["runContract"]);
				await writeFile(contract, "not json");
				const garbage = await preflight(mode, workspace, "draft", {
					contract,
					ticket: "LOCAL-3",
				});
				expectFailClosed(garbage, ["runContract"]);
			});
		});

		test("a ticket outside the frozen contract fails the contract check", async () => {
			await withWorkspace({}, async (workspace) => {
				const contract = join(workspace.dir, "demo-run.run-contract.json");
				await writeContract(contract, "LOCAL-9");
				const outcome = await preflight(mode, workspace, "execute", {
					contract,
					ticket: "LOCAL-3",
				});
				expectFailClosed(outcome, ["runContract"]);
			});
		});

		test("a missing ticket on a ticket-scoped stage with a contract fails the contract check", async () => {
			await withWorkspace({}, async (workspace) => {
				const contract = join(workspace.dir, "demo-run.run-contract.json");
				await writeContract(contract, "LOCAL-3");
				const outcome = await preflight(mode, workspace, "draft", {
					contract,
				});
				expectFailClosed(outcome, ["runContract"]);
			});
		});

		test("a missing work-item configuration fails a work-item stage", async () => {
			await withWorkspace({ workItems: "none" }, async (workspace) => {
				for (const stage of ["draft", "execute", "address-comments"]) {
					const outcome = await preflight(mode, workspace, stage);
					expect(statuses(outcome.result).workItemConfig).toBe("failed");
					expectFailClosed(outcome, ["workItemConfig"]);
				}
			});
		});

		test("an unavailable work-item provider fails a work-item stage", async () => {
			await withWorkspace({ workItems: "unavailable" }, async (workspace) => {
				const outcome = await preflight(mode, workspace, "draft");
				expect(statuses(outcome.result).workItemConfig).toBe("failed");
				expectFailClosed(outcome, ["workItemConfig"]);
			});
		});

		test("a missing runtime manifest fails the mutation gate and the work-item check", async () => {
			await withWorkspace({}, async (workspace) => {
				const outcome = await preflight(mode, workspace, "draft", {
					manifest: join(workspace.dir, "absent-manifest.json"),
				});
				expectFailClosed(outcome, ["mutationGate", "workItemConfig"]);
			});
		});
	});
}

describe("stage preflight CLI handoff", () => {
	test("prints the handoff brief on stderr when a read-only host refuses a stage", async () => {
		await withWorkspace({ enforcement: "unenforced" }, async (workspace) => {
			const run = await runCli([
				"draft",
				workspace.repo,
				workspace.manifest,
				"--ticket",
				"LOCAL-3",
			]);
			expect(run.code).toBe(1);
			expect(run.stderr.split("\n")).toContain("  /delivery draft LOCAL-3");
			const unsafe = await runCli([
				"draft",
				workspace.repo,
				workspace.manifest,
				"--ticket",
				"LOCAL-3; rm -rf /",
			]);
			expect(unsafe.code).toBe(1);
			expect(unsafe.stderr).toContain("/delivery draft <work-item-key>");
			expect(unsafe.stderr).not.toContain("rm -rf");
		});
	});
});

describe("parseStagePreflightArgs", () => {
	const positional = ["draft", "/repo", "/manifest.json"];

	test("reads the positional arguments and every optional flag", () => {
		expect(parseStagePreflightArgs(positional)).toEqual({
			stage: "draft",
			repoRoot: "/repo",
			manifestPath: "/manifest.json",
		});
		expect(
			parseStagePreflightArgs([
				...positional,
				"--contract",
				"/run.run-contract.json",
				"--ticket",
				"LOCAL-3",
			]),
		).toEqual({
			stage: "draft",
			repoRoot: "/repo",
			manifestPath: "/manifest.json",
			contractPath: "/run.run-contract.json",
			ticketKey: "LOCAL-3",
		});
		expect(
			parseStagePreflightArgs([...positional, "--run-id", "demo-run"]),
		).toEqual({
			stage: "draft",
			repoRoot: "/repo",
			manifestPath: "/manifest.json",
			runId: "demo-run",
		});
	});

	test("rejects missing, conflicting, duplicate, unknown, and extra arguments", () => {
		expect(parseStagePreflightArgs(positional).stage).toBe("draft");
		const malformed = [
			[],
			["draft", "/repo"],
			[...positional, "--contract", "/a.json", "--run-id", "demo-run"],
			[...positional, "--ticket"],
			[...positional, "--contract"],
			[...positional, "--run-id"],
			[...positional, "--ticket", "LOCAL-3", "--ticket", "LOCAL-4"],
			[...positional, "--contract", "/a.json", "--contract", "/b.json"],
			[...positional, "--unknown", "value"],
			[...positional, "extra"],
		];
		for (const argv of malformed) {
			expect(() => parseStagePreflightArgs(argv), argv.join(" ")).toThrow();
		}
	});
});

describe("stage preflight CLI usage errors", () => {
	const usageCases = [
		{ name: "no arguments", args: [] },
		{ name: "a missing manifest argument", args: ["draft", "/repo"] },
		{
			name: "both --contract and --run-id",
			args: [
				"draft",
				"/repo",
				"/manifest.json",
				"--contract",
				"/a.json",
				"--run-id",
				"demo-run",
			],
		},
		{
			name: "an unknown flag",
			args: ["draft", "/repo", "/manifest.json", "--bogus", "x"],
		},
	];

	for (const usage of usageCases) {
		test(`exits 2 with a usage error on stderr for ${usage.name}`, async () => {
			const run = await runCli(usage.args);
			expect(run.code).toBe(2);
			expect(run.stdout).toBe("");
			expect(run.stderr).toMatch(/usage/i);
			expect(run.stderr).toContain("stage-preflight");
		});
	}
});
