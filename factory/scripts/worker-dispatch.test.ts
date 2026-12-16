import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lintBrief } from "./brief-lint";
import { decideIdle } from "./idle-reconcile";
import { type RuntimeManifest, parseRuntimeManifest } from "./runtime-manifest";
import { type SandboxCheck, checkSandbox } from "./sandbox-run";
import {
	NO_DISPATCH_MESSAGE,
	REMOTE_UNVERIFIED_MESSAGE,
	VERIFIED_RECONCILIATION_ADAPTERS,
	resolveWorkerDispatch,
} from "./worker-dispatch";
import { watchWorkers } from "./worker-watch";
import { closeWorktree } from "./worktree-close";

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) {
		rmSync(root, { recursive: true, force: true });
	}
});

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), `dsk-8-${prefix}-`));
	roots.push(dir);
	return dir;
}

type Capabilities = Record<string, Record<string, unknown>>;

function manifest(capabilities: Capabilities): RuntimeManifest {
	return parseRuntimeManifest({ version: 1, capabilities });
}

const agentDispatch = {
	"agent.dispatch": {
		available: true,
		mode: "native",
		invocation: "host.agent.dispatch",
	},
};

const localDispatch = {
	"worker.dispatch": {
		available: true,
		mode: "native",
		invocation: "host.worker.dispatch",
		dispatch: "local-worktree",
	},
};

const remoteDispatch = (reconciliation?: Record<string, unknown>) => ({
	"worker.dispatch": {
		available: true,
		mode: "adapter",
		invocation: "host.worker.remote",
		dispatch: "remote-worker",
		...(reconciliation ? { reconciliation } : {}),
	},
});

const notConfigured: SandboxCheck = {
	state: "not-configured",
	reasons: ["No .delivery/sandbox.json was confirmed."],
};
const ready: SandboxCheck = {
	state: "ready",
	reasons: ["Workers run in containers with no network access."],
	engine: "docker",
	image: "worker:1",
	network: "none",
};
const unusable: SandboxCheck = {
	state: "unusable",
	reasons: ["docker is not on PATH."],
	engine: "docker",
	image: "worker:1",
};

describe("worker.dispatch manifest declarations", () => {
	test("a local-worktree declaration is accepted", () => {
		const runtime = manifest(localDispatch);
		expect(runtime.capabilities["worker.dispatch"]).toMatchObject({
			available: true,
			dispatch: "local-worktree",
		});
	});

	test("a malformed dispatch declaration is rejected with the field named", () => {
		expect(() =>
			manifest({
				"worker.dispatch": {
					available: true,
					mode: "native",
					invocation: "x",
				},
			}),
		).toThrow(/dispatch/);
		expect(() =>
			manifest({
				"worker.dispatch": {
					...localDispatch["worker.dispatch"],
					reconciliation: { adapter: "sample-adapter" },
				},
			}),
		).toThrow(/reconciliation/);
		expect(() =>
			manifest({
				"worker.dispatch": {
					available: false,
					mode: "unavailable",
					dispatch: "remote-worker",
				},
			}),
		).toThrow(/dispatch/);
		expect(() =>
			manifest({
				"agent.dispatch": {
					...agentDispatch["agent.dispatch"],
					dispatch: "local-worktree",
				},
			}),
		).toThrow(/dispatch/);
	});

	test("an empty or invalid reconciliation entry is rejected", () => {
		expect(() => manifest(remoteDispatch({}))).toThrow(/reconciliation/);
		expect(() => manifest(remoteDispatch({ adapter: "Not A Host" }))).toThrow(
			/reconciliation/,
		);
	});

	test("a manifest without the capability stays valid", () => {
		const runtime = manifest(agentDispatch);
		expect(runtime.capabilities["worker.dispatch"]).toBeUndefined();
	});
});

describe("resolveWorkerDispatch", () => {
	test("host-managed same-VM dispatch needs no sandbox", () => {
		const decision = resolveWorkerDispatch({
			runtime: manifest(localDispatch),
			sandbox: notConfigured,
		});
		expect(decision).toMatchObject({
			ok: true,
			mode: "local-worktree",
			hostDispatch: true,
			invocation: "host.worker.dispatch",
		});
	});

	test("a confirmed sandbox keeps container dispatch", () => {
		for (const capabilities of [
			agentDispatch,
			{ ...agentDispatch, ...localDispatch },
			{},
		]) {
			const decision = resolveWorkerDispatch({
				runtime: manifest(capabilities),
				sandbox: ready,
			});
			expect(decision).toMatchObject({
				ok: true,
				mode: "container-sandbox",
				hostDispatch: false,
			});
		}
	});

	test("a confirmed but unusable sandbox stops the fan-out", () => {
		const decision = resolveWorkerDispatch({
			runtime: manifest({ ...agentDispatch, ...localDispatch }),
			sandbox: unusable,
		});
		expect(decision).toMatchObject({
			ok: false,
			kind: "sandbox",
			reasons: ["docker is not on PATH."],
		});
	});

	test("a legacy manifest with agent dispatch keeps plain worktrees", () => {
		const decision = resolveWorkerDispatch({
			runtime: manifest(agentDispatch),
			sandbox: notConfigured,
		});
		expect(decision).toMatchObject({
			ok: true,
			mode: "local-worktree",
			hostDispatch: false,
		});
	});

	test("an unavailable dispatch entry counts as absent", () => {
		const withEntry = resolveWorkerDispatch({
			runtime: manifest({
				...agentDispatch,
				"worker.dispatch": { available: false, mode: "unavailable" },
			}),
			sandbox: notConfigured,
		});
		const without = resolveWorkerDispatch({
			runtime: manifest(agentDispatch),
			sandbox: notConfigured,
		});
		expect(withEntry).toEqual(without);
	});

	test("no dispatch capability stops the fan-out", () => {
		const decision = resolveWorkerDispatch({
			runtime: manifest({}),
			sandbox: notConfigured,
		});
		expect(decision.ok).toBe(false);
		if (decision.ok) throw new Error("unreachable");
		expect(decision.kind).toBe("capability");
		expect(decision.reasons.join(" ")).toContain(
			"no worker dispatch capability",
		);
		expect(decision.reasons.join(" ")).toContain("worker.dispatch");
		expect(decision.reasons.join(" ")).toContain("agent.dispatch");
		expect(decision.reasons[0]).toBe(NO_DISPATCH_MESSAGE);
		expect(decision.remedy.length).toBeGreaterThan(0);
	});

	test("remote dispatch without an adapter fails closed whatever else is available", () => {
		for (const sandbox of [notConfigured, ready, unusable]) {
			const decision = resolveWorkerDispatch({
				runtime: manifest({ ...agentDispatch, ...remoteDispatch() }),
				sandbox,
			});
			expect(decision.ok).toBe(false);
			if (decision.ok) throw new Error("unreachable");
			expect(decision).toMatchObject({
				kind: "capability",
				mode: "remote-worker",
			});
			expect(decision.reasons[0]).toBe(REMOTE_UNVERIFIED_MESSAGE);
			expect(decision.reasons[0]).toContain(
				"remote-worker dispatch has no verified remote reconciliation adapter",
			);
			expect(decision.reasons[0]).toContain(
				"does not fall back to serial or local execution",
			);
		}
	});

	test("remote dispatch naming an unverified adapter fails closed", () => {
		const decision = resolveWorkerDispatch({
			runtime: manifest({
				...agentDispatch,
				...remoteDispatch({ adapter: "sample-adapter" }),
			}),
			sandbox: notConfigured,
		});
		expect(decision.ok).toBe(false);
		if (decision.ok) throw new Error("unreachable");
		expect(decision.kind).toBe("capability");
		expect(decision.reasons[0]).toBe(
			`${REMOTE_UNVERIFIED_MESSAGE}; adapter sample-adapter is unverified`,
		);
	});

	test("no declaration can verify an adapter and the shipped set is empty", () => {
		expect(VERIFIED_RECONCILIATION_ADAPTERS.size).toBe(0);
		expect(() =>
			manifest(remoteDispatch({ adapter: "sample-adapter", verified: true })),
		).toThrow(/reconciliation/);
		const decision = resolveWorkerDispatch({
			runtime: manifest(remoteDispatch({ adapter: "sample-adapter" })),
			sandbox: notConfigured,
		});
		expect(decision.ok).toBe(false);
	});

	test("remote dispatch with a verified adapter is selected", () => {
		const decision = resolveWorkerDispatch({
			runtime: manifest(remoteDispatch({ adapter: "sample-adapter" })),
			sandbox: notConfigured,
			verifiedAdapters: new Set(["sample-adapter"]),
		});
		expect(decision).toMatchObject({
			ok: true,
			mode: "remote-worker",
			hostDispatch: false,
			adapter: "sample-adapter",
			invocation: "host.worker.remote",
		});
	});
});

const GATE = join(import.meta.dir, "worker-dispatch.ts");

function runGate(args: string[]) {
	const proc = Bun.spawnSync(["bun", GATE, ...args], {
		stdout: "pipe",
		stderr: "pipe",
		env: {
			...process.env,
			FACTORY_ROOT: undefined,
			DELIVERY_FACTORY_ROOT: undefined,
		},
	});
	return {
		code: proc.exitCode,
		stdout: proc.stdout.toString(),
		stderr: proc.stderr.toString(),
	};
}

function gateFixture(capabilities: Capabilities, sandboxFile?: string) {
	const repo = tempDir("gate");
	mkdirSync(join(repo, ".delivery"), { recursive: true });
	if (sandboxFile !== undefined) {
		writeFileSync(join(repo, ".delivery", "sandbox.json"), sandboxFile);
	}
	const manifestPath = join(repo, "runtime-manifest.json");
	writeFileSync(manifestPath, JSON.stringify({ version: 1, capabilities }));
	return { repo, manifestPath };
}

describe("worker-dispatch check command", () => {
	test("prints an ok decision and exits 0 for host-managed dispatch", () => {
		const { repo, manifestPath } = gateFixture(localDispatch);
		const result = runGate(["check", repo, manifestPath]);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			ok: true,
			mode: "local-worktree",
			hostDispatch: true,
		});
	});

	test("a legacy manifest keeps plain worktrees at exit 0", () => {
		const { repo, manifestPath } = gateFixture(agentDispatch);
		const result = runGate(["check", repo, manifestPath]);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			ok: true,
			mode: "local-worktree",
			hostDispatch: false,
		});
	});

	test("remote dispatch without an adapter exits 3 with the capability message", () => {
		const { repo, manifestPath } = gateFixture({
			...agentDispatch,
			...remoteDispatch(),
		});
		const result = runGate(["check", repo, manifestPath]);
		expect(result.code).toBe(3);
		const decision = JSON.parse(result.stdout);
		expect(decision.ok).toBe(false);
		expect(decision.reasons[0]).toContain(
			"remote-worker dispatch has no verified remote reconciliation adapter",
		);
		expect(decision.reasons[0]).toContain(
			"does not fall back to serial or local execution",
		);
	});

	test("remote dispatch naming an unverified adapter exits 3", () => {
		const { repo, manifestPath } = gateFixture({
			...agentDispatch,
			...remoteDispatch({ adapter: "sample-adapter" }),
		});
		const result = runGate(["check", repo, manifestPath]);
		expect(result.code).toBe(3);
		const decision = JSON.parse(result.stdout);
		expect(decision).toMatchObject({ ok: false, kind: "capability" });
		expect(decision.reasons[0]).toContain(
			"adapter sample-adapter is unverified",
		);
	});

	test("no dispatch capability exits 3", () => {
		const { repo, manifestPath } = gateFixture({});
		const result = runGate(["check", repo, manifestPath]);
		expect(result.code).toBe(3);
		expect(JSON.parse(result.stdout).reasons[0]).toContain(
			"no worker dispatch capability",
		);
	});

	test("a malformed sandbox file exits 1 with the sandbox reasons", () => {
		const { repo, manifestPath } = gateFixture(agentDispatch, "{ not json");
		const result = runGate(["check", repo, manifestPath]);
		expect(result.code).toBe(1);
		expect(JSON.parse(result.stdout)).toMatchObject({
			ok: false,
			kind: "sandbox",
		});
	});

	test("an unreadable manifest exits 1 with a stderr message and no stdout", () => {
		const { repo } = gateFixture(agentDispatch);
		const result = runGate(["check", repo, join(repo, "missing.json")]);
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr.length).toBeGreaterThan(0);
	});

	test("a manifest that does not parse exits 1 with a stderr message and no stdout", () => {
		const { repo } = gateFixture(agentDispatch);
		const broken = join(repo, "broken.json");
		writeFileSync(broken, "{ not json");
		const result = runGate(["check", repo, broken]);
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr.length).toBeGreaterThan(0);
	});

	test("a repository root that does not resolve exits 1 on stderr only", () => {
		const { repo, manifestPath } = gateFixture(agentDispatch);
		const result = runGate(["check", join(repo, "no-such-root"), manifestPath]);
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr.length).toBeGreaterThan(0);
	});

	test("a remote declaration exits 3 even when a sandbox file is present", () => {
		const { repo, manifestPath } = gateFixture(
			remoteDispatch({ adapter: "sample-adapter" }),
			"{ not json",
		);
		const result = runGate(["check", repo, manifestPath]);
		expect(result.code).toBe(3);
		expect(JSON.parse(result.stdout)).toMatchObject({
			ok: false,
			kind: "capability",
		});
	});

	test("an extra argument is a usage error", () => {
		const { repo, manifestPath } = gateFixture(localDispatch);
		expect(runGate(["check", repo, manifestPath, "--bogus"]).code).toBe(2);
	});

	test("a usage error exits 2", () => {
		expect(runGate([]).code).toBe(2);
		expect(runGate(["check"]).code).toBe(2);
	});
});

function git(cwd: string, ...args: string[]): string {
	const proc = Bun.spawnSync(["git", ...args], {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@example.invalid",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@example.invalid",
		},
	});
	if (proc.exitCode !== 0) {
		throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`);
	}
	return proc.stdout.toString().trim();
}

const NOW = new Date("2026-12-16T12:00:00.000Z");
const minutesAgo = (minutes: number) =>
	new Date(NOW.getTime() - minutes * 60_000);

describe("host-dispatched wave", () => {
	test("a host-dispatched wave settles cleanly through watch, idle, and close", () => {
		const root = tempDir("wave");
		const remote = join(root, "remote.git");
		const primary = join(root, "primary repo");
		const stateRoot = join(primary, ".delivery");
		const workersDir = join(stateRoot, "workers", "run-1");
		git(root, "init", "--quiet", "--bare", "-b", "main", remote);
		git(root, "clone", "--quiet", remote, primary);
		git(primary, "config", "commit.gpgsign", "false");
		writeFileSync(join(primary, "a.txt"), "a\n");
		git(primary, "add", "a.txt");
		git(primary, "commit", "--quiet", "-m", "base");
		git(primary, "push", "--quiet", "origin", "HEAD:main");
		mkdirSync(workersDir, { recursive: true });

		const sandbox = checkSandbox(primary);
		expect(sandbox.state).toBe("not-configured");
		const decision = resolveWorkerDispatch({
			runtime: manifest(localDispatch),
			sandbox,
		});
		expect(decision).toMatchObject({ ok: true, hostDispatch: true });

		const keys = ["WAVE-1", "WAVE-2"];
		const trees: Record<string, string> = {};
		for (const key of keys) {
			const tree = join(root, `worker ${key}`);
			trees[key] = tree;
			git(primary, "worktree", "add", "--quiet", "--detach", tree, "HEAD");
			git(tree, "switch", "--quiet", "-c", key.toLowerCase());
			const brief = [
				`KEY         ${key} - title`,
				"GOAL        outcome",
				"SCOPE       in and out",
				"RULED-OUT   nothing else",
				`CONTEXT     ${stateRoot}/runs/run-1.md`,
				`WORKTREE    ${tree}`,
				`JOURNAL     ${join(workersDir, `${key}.md`)}`,
			].join("\n");
			expect(
				lintBrief(brief, {
					hostDispatch: true,
					workersDir,
					repoRoot: primary,
				}),
			).toEqual([]);
		}

		const first = trees["WAVE-1"] as string;
		writeFileSync(join(first, "one.txt"), "one\n");
		git(first, "add", "one.txt");
		git(first, "commit", "--quiet", "-m", "one");
		git(first, "push", "--quiet", "-u", "origin", "wave-1");
		const second = trees["WAVE-2"] as string;
		writeFileSync(join(second, "two.txt"), "two\n");
		git(second, "add", "two.txt");
		git(second, "commit", "--quiet", "-m", "two");
		const head = git(second, "rev-parse", "HEAD");

		const finished = join(workersDir, "WAVE-1.md");
		writeFileSync(finished, "| WAVE-1 | One | 2 | !1 | - | [go !1] |\n");
		utimesSync(finished, minutesAgo(1), minutesAgo(1));
		const idle = join(workersDir, "WAVE-2.md");
		writeFileSync(
			idle,
			`| WAVE-2 | Two | 2 | !2 | - | [executing] |\nhead ${head}\n`,
		);
		utimesSync(idle, minutesAgo(30), minutesAgo(30));

		const watch = watchWorkers({
			workersDir,
			dispatch: {
				workers: keys.map((key) => ({
					key,
					dispatchedAt: minutesAgo(40).toISOString(),
				})),
			},
			now: NOW,
			idleLimitMinutes: 20,
		});
		expect(watch.finished).toEqual(["WAVE-1"]);
		expect(watch.idle).toEqual(["WAVE-2"]);

		const reconcile = decideIdle({
			key: "WAVE-2",
			journal: `head ${head}\n`,
			find: {
				version: 1,
				provider: "sample-forge",
				changes: [
					{
						version: 1,
						provider: "sample-forge",
						ref: "change-2",
						state: "open",
						draft: true,
						branches: { source: "wave-2", target: "main" },
						revisions: { head },
						title: "Two",
						description: "",
						author: "factory",
						url: "https://example.invalid/changes/2",
						pipeline: { available: false },
						mergeability: { available: false },
					},
				],
			},
			greenGates: [],
		});
		expect(reconcile).toMatchObject({
			resume: "review",
			ref: "change-2",
			head,
		});

		expect(closeWorktree(first)).toMatchObject({ decision: "removed" });
		const kept = closeWorktree(second);
		expect(kept.decision).toBe("kept");
		expect(kept.reasons.length).toBeGreaterThan(0);
	});
});
