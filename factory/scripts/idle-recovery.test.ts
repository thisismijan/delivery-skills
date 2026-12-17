import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDeliveryCli } from "../bin/delivery";
import {
	IDLE_RECOVERY_APPLY_INVOCATION,
	IDLE_RECOVERY_CHECK_INVOCATION,
	applyIdleRecovery,
	checkIdleRecovery,
} from "./idle-recovery";
import { ledgerGeneration } from "./ledger-store";
import { selectNextAction } from "./next-action";

async function git(cwd: string, ...args: string[]): Promise<string> {
	const proc = Bun.spawn(
		[
			"git",
			"-c",
			"core.hooksPath=/dev/null",
			"-c",
			"core.fsmonitor=false",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{
			cwd,
			env: {
				...process.env,
				GIT_CONFIG_GLOBAL: "/dev/null",
				GIT_CONFIG_NOSYSTEM: "1",
			},
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0) {
		throw new Error(`git ${args.join(" ")} failed (${code}): ${stderr}`);
	}
	return stdout.trim();
}

function sha256(content: string): string {
	return createHash("sha256").update(content).digest("hex");
}

function emptyFind() {
	return {
		version: 1,
		provider: "sample-forge",
		changes: [],
	};
}

function openFind(branch: string, ref: string, head: string) {
	return {
		version: 1,
		provider: "sample-forge",
		changes: [
			{
				version: 1,
				provider: "sample-forge",
				ref,
				state: "open",
				draft: true,
				branches: { source: branch, target: "main" },
				revisions: { head },
				title: `Draft: ${branch}`,
				description: "",
				author: "factory",
				url: "https://example.invalid/changes/42",
				pipeline: { available: false },
				mergeability: { available: false },
			},
		],
	};
}

interface FixtureOpts {
	runId?: string;
	key?: string;
	changeName?: string;
	status?: string;
	extraDecision?: string;
	createWorktree?: boolean;
	validSpec?: boolean;
}

async function createRepoFixture(opts: FixtureOpts = {}) {
	const runId = opts.runId ?? "discover-2026-12-10-catch-and-dash";
	const key = opts.key ?? "LOCAL-27";
	const changeName = opts.changeName ?? "local-27-fishing-cast";
	const status = opts.status ?? "[stopped: worker idle]";
	const root = await mkdtemp(join(tmpdir(), "idle-recovery-"));
	const repo = join(root, "repo");
	const worktree = join(root, "wt-local-27");
	await mkdir(repo, { recursive: true });
	await git(repo, "init", "-q", "-b", "main");
	await git(repo, "config", "user.name", "Test User");
	await git(repo, "config", "user.email", "test@example.com");

	await mkdir(join(repo, "src"), { recursive: true });
	await writeFile(
		join(repo, "src", "fish.ts"),
		"export const cast = () => 1;\n",
	);

	if (opts.validSpec !== false) {
		const changeDir = join(repo, "openspec", "changes", changeName);
		await mkdir(join(changeDir, "specs", "fishing"), { recursive: true });
		await writeFile(join(changeDir, "proposal.md"), "# Proposal\nAdd cast.\n");
		await writeFile(join(changeDir, "design.md"), "# Design\nSimple.\n");
		await writeFile(
			join(changeDir, "tasks.md"),
			"## 1. Tests\n- [ ] 1.1 Write failing test\n\n## 2. Implementation\n- [ ] 2.1 Implement cast\n",
		);
		await writeFile(
			join(changeDir, "specs", "fishing", "spec.md"),
			"## ADDED Requirements\n### Requirement: Cast\n#### Scenario: Works\n- **WHEN** cast\n- **THEN** ok\n",
		);
	}

	await git(repo, "add", ".");
	await git(repo, "commit", "-q", "-m", "chore: seed repo");
	const baseSha = await git(repo, "rev-parse", "HEAD");

	if (opts.createWorktree !== false) {
		await git(
			repo,
			"worktree",
			"add",
			"-q",
			"-b",
			changeName,
			worktree,
			baseSha,
		);
	}

	const runsDir = join(repo, ".delivery", "runs");
	const workersDir = join(repo, ".delivery", "workers", runId);
	await mkdir(runsDir, { recursive: true });
	await mkdir(workersDir, { recursive: true });

	const decisionLines = [
		"- auto started at execute for LOCAL-27, LOCAL-28",
		"- worker LOCAL-27 idle for 21 minutes; stopped",
		...(opts.createWorktree !== false
			? [
					`- kept worktree ${worktree} for ${key}: 1 file has uncommitted changes.`,
				]
			: []),
		...(opts.extraDecision ? [`- ${opts.extraDecision}`] : []),
	];

	const ledger = [
		"# Delivery Run: Catch and Dash",
		"",
		"Created: 2026-12-10",
		"Generation: 4",
		"",
		"## Approvals",
		'- 2026-12-10T10:00:00Z continuous-delivery: yes — operator: "approve full plan"',
		"",
		"## Decisions",
		...decisionLines,
		"",
		"## Keys",
		"| Key | Title | Stage | MR | Blocked by | Status |",
		"|-----|-------|-------|----|------------|--------|",
		`| ${key} | Fishing cast | execute | - | - | ${status} |`,
		"",
		"## Stops",
		`- 2026-12-17T10:30:00Z ${key} stopped: worker idle`,
		"",
	].join("\n");

	await writeFile(join(runsDir, `${runId}.md`), ledger);
	await writeFile(
		join(workersDir, "dispatch.json"),
		JSON.stringify(
			{
				workers: [
					{
						key,
						dispatchedAt: "2026-12-17T10:00:00Z",
						finishedAt: "2026-12-17T10:30:00Z",
					},
				],
			},
			null,
			2,
		),
	);

	return {
		root,
		repo,
		worktree,
		runId,
		key,
		changeName,
		baseSha,
		runsDir,
		workersDir,
	};
}

test("check classifies idle worker with verified satisfied red gate as resumeFrom: implement (LOCAL-27 case)", async () => {
	const fx = await createRepoFixture({
		key: "LOCAL-27",
		changeName: "local-27-fishing-cast",
	});
	try {
		const testRel = "src/fish.test.ts";
		const testContent =
			'import { expect, test } from "bun:test";\ntest("cast", () => expect(1).toBe(2));\n';
		await writeFile(join(fx.worktree, testRel), testContent);
		await git(fx.worktree, "add", testRel);
		await git(
			fx.worktree,
			"commit",
			"-q",
			"-m",
			"test(fishing): add red-gate test",
		);
		const testCommit = await git(fx.worktree, "rev-parse", "HEAD");

		const reviewDir = join(fx.worktree, ".review", fx.changeName);
		await mkdir(reviewDir, { recursive: true });
		await writeFile(
			join(reviewDir, `red-gate-${testCommit.slice(0, 7)}.json`),
			JSON.stringify(
				{
					passed: false,
					exitCode: 1,
					output: `${testRel}:\n(fail) cast\nExpected: 2\nReceived: 1\n1 fail`,
					timedOut: false,
					executedExpectedTests: true,
					expectedTestPaths: [testRel],
					evidence: {
						commit: testCommit,
						argv: ["bun", "test", testRel],
						cwd: fx.worktree,
						expectedTestPaths: [testRel],
						testHashes: { [testRel]: sha256(testContent) },
					},
				},
				null,
				2,
			),
		);

		const result = await checkIdleRecovery({
			repoRoot: fx.repo,
			runId: fx.runId,
			key: fx.key,
			find: emptyFind(),
		});

		expect(result.ok).toBe(true);
		expect(result.resumeFrom).toBe("implement");
		expect(result.worktree?.path).toContain("wt-local-27");
		expect(result.redGate?.commit).toBe(testCommit);
		expect(result.approvalRequired).toBe(true);
	} finally {
		await rm(fx.root, { recursive: true, force: true });
	}
});

test("check classifies idle worker with saved test changes and no red gate as resumeFrom: red-gate (LOCAL-28 case)", async () => {
	const fx = await createRepoFixture({
		key: "LOCAL-28",
		changeName: "local-28-reel-in",
	});
	try {
		await writeFile(
			join(fx.worktree, "src", "reel.test.ts"),
			'import { expect, test } from "bun:test";\ntest("reel", () => expect(true).toBe(false));\n',
		);

		const result = await checkIdleRecovery({
			repoRoot: fx.repo,
			runId: fx.runId,
			key: fx.key,
			find: emptyFind(),
		});

		expect(result.ok).toBe(true);
		expect(result.resumeFrom).toBe("red-gate");
		expect(result.worktree?.untrackedFiles).toContain("src/reel.test.ts");
		expect(result.redGate).toBeUndefined();
	} finally {
		await rm(fx.root, { recursive: true, force: true });
	}
});

test("check classifies idle worker with no preserved worktree as resumeFrom: execute-fresh", async () => {
	const fx = await createRepoFixture({
		key: "LOCAL-29",
		changeName: "local-29-bait",
		createWorktree: false,
	});
	try {
		const result = await checkIdleRecovery({
			repoRoot: fx.repo,
			runId: fx.runId,
			key: fx.key,
			find: emptyFind(),
		});

		expect(result.ok).toBe(true);
		expect(result.resumeFrom).toBe("execute-fresh");
		expect(result.worktree).toBeUndefined();
	} finally {
		await rm(fx.root, { recursive: true, force: true });
	}
});

test("check fails closed on non-idle stopped keys (preserving Never retry for failed stages)", async () => {
	const fx = await createRepoFixture({
		status: "[stopped: gate failed]",
		createWorktree: false,
	});
	try {
		const result = await checkIdleRecovery({
			repoRoot: fx.repo,
			runId: fx.runId,
			key: fx.key,
			find: emptyFind(),
		});

		expect(result.ok).toBe(false);
		expect(result.reasons.join(" ")).toContain("[stopped: worker idle]");
	} finally {
		await rm(fx.root, { recursive: true, force: true });
	}
});

test("check fails closed when a worker is still active in dispatch.json", async () => {
	const fx = await createRepoFixture();
	try {
		await writeFile(
			join(fx.workersDir, "dispatch.json"),
			JSON.stringify({
				workers: [{ key: fx.key, dispatchedAt: "2026-12-17T10:00:00Z" }],
			}),
		);

		const result = await checkIdleRecovery({
			repoRoot: fx.repo,
			runId: fx.runId,
			key: fx.key,
			find: emptyFind(),
		});

		expect(result.ok).toBe(false);
		expect(result.reasons.join(" ")).toMatch(/still active/i);
	} finally {
		await rm(fx.root, { recursive: true, force: true });
	}
});

test("check fails closed when an open PR/MR exists for the branch", async () => {
	const fx = await createRepoFixture();
	try {
		const result = await checkIdleRecovery({
			repoRoot: fx.repo,
			runId: fx.runId,
			key: fx.key,
			find: openFind(fx.changeName, "!42", fx.baseSha),
		});

		expect(result.ok).toBe(false);
		expect(result.reasons.join(" ")).toMatch(/open change/i);
	} finally {
		await rm(fx.root, { recursive: true, force: true });
	}
});

test("check fails closed when saved red-gate test hashes do not match current worktree files", async () => {
	const fx = await createRepoFixture();
	try {
		const testRel = "src/fish.test.ts";
		await writeFile(
			join(fx.worktree, testRel),
			"test('modified after gate', () => {});\n",
		);
		await git(fx.worktree, "add", testRel);
		await git(fx.worktree, "commit", "-q", "-m", "test: add");
		const commit = await git(fx.worktree, "rev-parse", "HEAD");

		const reviewDir = join(fx.worktree, ".review", fx.changeName);
		await mkdir(reviewDir, { recursive: true });
		await writeFile(
			join(reviewDir, `red-gate-${commit.slice(0, 7)}.json`),
			JSON.stringify({
				passed: false,
				exitCode: 1,
				output: `${testRel}:\n(fail) cast\n1 fail`,
				timedOut: false,
				executedExpectedTests: true,
				expectedTestPaths: [testRel],
				evidence: {
					commit,
					argv: ["bun", "test", testRel],
					cwd: fx.worktree,
					expectedTestPaths: [testRel],
					testHashes: { [testRel]: sha256("different original content") },
				},
			}),
		);

		const result = await checkIdleRecovery({
			repoRoot: fx.repo,
			runId: fx.runId,
			key: fx.key,
			find: emptyFind(),
		});

		expect(result.ok).toBe(false);
		expect(result.reasons.join(" ")).toMatch(/stale|hash|modified|tampered/i);
	} finally {
		await rm(fx.root, { recursive: true, force: true });
	}
});

test("check fails closed when approved spec artifacts are missing or worktree is the primary checkout", async () => {
	const missingSpec = await createRepoFixture({ validSpec: false });
	try {
		const res = await checkIdleRecovery({
			repoRoot: missingSpec.repo,
			runId: missingSpec.runId,
			key: missingSpec.key,
			find: emptyFind(),
		});
		expect(res.ok).toBe(false);
		expect(res.reasons.join(" ")).toMatch(/spec|change/i);
	} finally {
		await rm(missingSpec.root, { recursive: true, force: true });
	}

	const primaryWt = await createRepoFixture({ createWorktree: false });
	try {
		const res = await checkIdleRecovery({
			repoRoot: primaryWt.repo,
			runId: primaryWt.runId,
			key: primaryWt.key,
			find: emptyFind(),
			worktreePath: primaryWt.repo,
		});
		expect(res.ok).toBe(false);
		expect(res.reasons.join(" ")).toMatch(/primary checkout/i);
	} finally {
		await rm(primaryWt.root, { recursive: true, force: true });
	}
});

test("apply transitions [stopped: worker idle] -> [executing] via CAS with operator approval and rejects canned words or stale generation", async () => {
	const fx = await createRepoFixture();
	try {
		await writeFile(
			join(fx.worktree, "src", "fish.test.ts"),
			'test("cast", () => { throw new Error("fail"); });\n',
		);

		// Canned single-word confirmation is rejected
		const canned = await applyIdleRecovery({
			repoRoot: fx.repo,
			runId: fx.runId,
			expectedGeneration: 4,
			key: fx.key,
			find: emptyFind(),
			who: "operator",
			words: "yes",
		});
		expect(canned.ok).toBe(false);
		expect(canned.exitCode).toBe(3);

		// Stale generation is rejected with CAS exit 4
		const stale = await applyIdleRecovery({
			repoRoot: fx.repo,
			runId: fx.runId,
			expectedGeneration: 2,
			key: fx.key,
			find: emptyFind(),
			who: "operator",
			words: "resume LOCAL-27 from preserved worktree after idle stop",
		});
		expect(stale.ok).toBe(false);
		expect(stale.exitCode).toBe(4);

		// Valid approval transitions atomically
		const applied = await applyIdleRecovery({
			repoRoot: fx.repo,
			runId: fx.runId,
			expectedGeneration: 4,
			key: fx.key,
			find: emptyFind(),
			who: "operator",
			words: "resume LOCAL-27 from preserved worktree after idle stop",
		});
		expect(applied.ok).toBe(true);
		expect(applied.exitCode).toBe(0);
		expect(applied.generation).toBe(5);
		expect(applied.status).toBe("[executing]");
		expect(applied.resumeFrom).toBe("red-gate");

		const updated = await readFile(join(fx.runsDir, `${fx.runId}.md`), "utf8");
		expect(ledgerGeneration(updated)).toBe(5);
		expect(updated).toContain(
			`| ${fx.key} | Fishing cast | execute | - | - | [executing] |`,
		);
		expect(updated).toContain("recover-idle LOCAL-27");
		expect(updated).toContain(
			'operator: "resume LOCAL-27 from preserved worktree after idle stop"',
		);
		// Original Stops line is preserved intact
		expect(updated).toContain(
			`- 2026-12-17T10:30:00Z ${fx.key} stopped: worker idle`,
		);
		expect(updated).toContain("recovered idle LOCAL-27 -> [executing]");
	} finally {
		await rm(fx.root, { recursive: true, force: true });
	}
});

test("next-action gates [stopped: worker idle] on explicit operator approval while keeping other [stopped: *] terminal", () => {
	// Without approval, [stopped: worker idle] stops with recovery instructions (never auto-retries)
	const unapproved = selectNextAction({
		args: "execute LOCAL-27",
		status: "[stopped: worker idle]",
	});
	expect(unapproved.kind).toBe("stop");
	if (unapproved.kind === "stop") {
		expect(unapproved.reason).toContain("idle-recovery.ts");
	}

	// With operator approval + verified inactive recovery evidence, execute resumes safely
	const approved = selectNextAction({
		args: "execute LOCAL-27",
		status: "[stopped: worker idle]",
		idleRecoveryApproved: true,
		recovery: {
			key: "LOCAL-27",
			owner: { status: "inactive" },
			mergeRequest: { status: "none" },
			gate: { present: true, attributed: true },
		},
	});
	expect(approved).toEqual({
		kind: "run",
		verb: "execute",
		singleStep: true,
	});

	// Other stopped reasons NEVER unlock even if idleRecoveryApproved is true
	const gateFailed = selectNextAction({
		args: "execute LOCAL-27",
		status: "[stopped: gate failed]",
		idleRecoveryApproved: true,
		recovery: {
			key: "LOCAL-27",
			owner: { status: "inactive" },
			mergeRequest: { status: "none" },
		},
	});
	expect(gateFailed.kind).toBe("stop");
	if (gateFailed.kind === "stop") {
		expect(gateFailed.reason).not.toContain("idle-recovery.ts");
	}
});

test("delivery recover-idle CLI subcommand runs check cleanly", async () => {
	const fx = await createRepoFixture({ createWorktree: false });
	try {
		const findPath = join(fx.root, "find.json");
		await writeFile(findPath, JSON.stringify(emptyFind()));
		const res = await runDeliveryCli(
			["recover-idle", "check", fx.repo, fx.runId, fx.key, findPath],
			{ cwd: fx.repo },
		);
		expect(res.exitCode).toBe(0);
		const parsed = JSON.parse(res.stdout) as {
			ok: boolean;
			resumeFrom: string;
		};
		expect(parsed.ok).toBe(true);
		expect(parsed.resumeFrom).toBe("execute-fresh");
		expect(IDLE_RECOVERY_CHECK_INVOCATION).toContain(
			"scripts/idle-recovery.ts check",
		);
		expect(IDLE_RECOVERY_APPLY_INVOCATION).toContain(
			"scripts/idle-recovery.ts apply",
		);
	} finally {
		await rm(fx.root, { recursive: true, force: true });
	}
});
