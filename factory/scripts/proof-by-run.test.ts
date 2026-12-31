import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	MAX_PROOF_OUTPUT,
	PROOF_BY_RUN_SURFACES,
	type ProofByRunCandidate,
	adjudicateProofByRunCandidate,
	checkWorktreeIsolation,
	scrubProofOutput,
	shouldEnableProofByRun,
	validateReproCommand,
} from "./proof-by-run";

const SCRIPT = join(import.meta.dir, "proof-by-run.ts");
const made: string[] = [];

function scratch(): { repoRoot: string; worktreePath: string; base: string } {
	const base = mkdtempSync(join(tmpdir(), "proof-by-run-"));
	made.push(base);
	const repoRoot = join(base, "repo");
	const worktreePath = join(base, "wt-proof");
	mkdirSync(repoRoot);
	mkdirSync(worktreePath);
	return { repoRoot, worktreePath, base };
}

afterEach(() => {
	for (const dir of made.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

describe("shouldEnableProofByRun", () => {
	test("the four high-risk surfaces are Auth, Crypto, Data, and Contract", () => {
		expect([...PROOF_BY_RUN_SURFACES]).toEqual([
			"Auth",
			"Crypto",
			"Data",
			"Contract",
		]);
	});

	test("an opted-in max-level change is enabled", () => {
		expect(shouldEnableProofByRun({ optIn: true, level: "max" })).toEqual({
			enabled: true,
			reasons: ["level max"],
		});
	});

	test("an opted-in red-zone change is enabled", () => {
		expect(
			shouldEnableProofByRun({ optIn: true, level: "standard", redZone: true }),
		).toEqual({ enabled: true, reasons: ["red zone"] });
	});

	test("each sensitive surface enables an opted-in change, in either case", () => {
		for (const surface of [
			"Auth",
			"Crypto",
			"Data",
			"Contract",
			"auth",
			"crypto",
			"data",
			"contract",
		]) {
			const result = shouldEnableProofByRun({
				optIn: true,
				surfaces: [surface],
			});
			expect(result.enabled, surface).toBe(true);
			expect(result.reasons[0]?.toLowerCase()).toBe(
				`surface ${surface.toLowerCase()}`,
			);
		}
	});

	test("every trigger present is listed once", () => {
		expect(
			shouldEnableProofByRun({
				optIn: true,
				level: "max",
				redZone: true,
				surfaces: ["auth", "Auth", "data", "user-facing"],
			}),
		).toEqual({
			enabled: true,
			reasons: ["level max", "red zone", "surface Auth", "surface Data"],
		});
	});

	test("an opted-in standard low-risk change stays disabled", () => {
		for (const input of [
			{ optIn: true },
			{ optIn: true, level: "standard" as const, surfaces: ["user-facing"] },
			{ optIn: true, level: "min" as const, surfaces: ["config", "infra"] },
		]) {
			const result = shouldEnableProofByRun(input);
			expect(result.enabled).toBe(false);
			expect(result.reasons[0]).toContain("no high-risk trigger");
		}
	});

	test("without opt-in even a max, red-zone, Auth change stays disabled", () => {
		for (const optIn of [false, undefined]) {
			const result = shouldEnableProofByRun({
				optIn,
				level: "max",
				redZone: true,
				surfaces: ["auth", "crypto"],
			});
			expect(result.enabled).toBe(false);
			expect(result.reasons[0]).toContain("not opted in");
		}
	});

	test("an unknown field or level is refused", () => {
		expect(() =>
			shouldEnableProofByRun({ optIn: true, extra: 1 } as never),
		).toThrow();
		expect(() =>
			shouldEnableProofByRun({ optIn: true, level: "huge" } as never),
		).toThrow();
	});
});

describe("validateReproCommand accepts bounded repo-local repros", () => {
	for (const command of [
		"bun test scripts/auth.test.ts",
		"bun test scripts/auth.test.ts -t 'rejects an expired token' 2>&1 | head -c 8000",
		"pytest tests/test_auth.py::test_expired_token",
		"go test ./pkg/auth/...",
		"timeout 60 node scripts/repro.mjs",
		"NODE_ENV=test bun run scripts/repro.ts",
		"./scripts/repro.sh",
		"bun test scripts/a.test.ts > /dev/null 2>&1",
		"psql -h localhost -f db/repro.sql",
		"bun run scripts/serve.ts && curl http://127.0.0.1:3000/health",
	]) {
		test(command, () => {
			expect(validateReproCommand(command)).toEqual({
				valid: true,
				liveProbe: false,
				reasons: [],
			});
		});
	}
});

describe("validateReproCommand refuses live probing", () => {
	for (const command of [
		"bun scripts/check.ts https://staging.example.com/login",
		"curl https://api.example.com/v1/users",
		"wget http://10.0.0.5/admin scripts/a.test.ts",
		"curl scripts/a.test.ts",
		"kubectl get pods",
		"kubectl --context prod exec api -- bun test scripts/a.test.ts",
		"terraform plan infra/main.tf",
		"aws s3 ls scripts/a.test.ts",
		"gcloud sql connect db scripts/a.test.ts",
		"ssh deploy@host bun test scripts/a.test.ts",
		"psql -h prod-db.internal -f db/repro.sql",
		"redis-cli -f scripts/repro.txt",
		"bun test scripts/a.test.ts --env=production",
		"API_URL=staging bun test scripts/a.test.ts",
		"bun scripts/probe.ts api.internal",
		"git fetch origin scripts/a.test.ts",
		"npm publish scripts/a.test.ts",
	]) {
		test(command, () => {
			const result = validateReproCommand(command);
			expect(result.valid).toBe(false);
			expect(result.liveProbe).toBe(true);
			expect(result.reasons.length).toBeGreaterThan(0);
		});
	}
});

describe("validateReproCommand refuses unsafe or untargeted commands", () => {
	for (const [command, reason] of [
		["", "empty"],
		["   ", "empty"],
		["bun test", "no repo-local target"],
		["git push origin main", "git push"],
		["git push scripts/a.test.ts", "git push"],
		["git reset --hard HEAD~1 && bun test scripts/a.test.ts", "reset --hard"],
		["git clean -fdx && bun test scripts/a.test.ts", "git clean"],
		["git -C scripts bun test scripts/a.test.ts", "outside the worktree"],
		["rm -rf / scripts/a.test.ts", "leaves the worktree"],
		["rm -rf scripts && bun test scripts/a.test.ts", "recursive rm"],
		["bun test ../other/a.test.ts", "traverses out"],
		["cat /etc/passwd scripts/a.test.ts", "leaves the worktree"],
		["bun test ~/a.test.ts", "leaves the worktree"],
		["bun test $(cat list) scripts/a.test.ts", "shell expansion"],
		["bun test `ls` scripts/a.test.ts", "shell expansion"],
		["bash -c 'bun test scripts/a.test.ts'", "hides what runs"],
		["eval bun test scripts/a.test.ts", "hides what runs"],
		["bun test scripts/a.test.ts &", "background"],
		["bun test --watch scripts/a.test.ts", "bounded"],
		["sudo bun test scripts/a.test.ts", "changes the system"],
		["bun test 'scripts/a.test.ts", "unbalanced quote"],
		["bun test scripts/a.test.ts\nrm x", "one line"],
		[`bun test scripts/${"a".repeat(1000)}.test.ts`, "longer than"],
	] as const) {
		test(JSON.stringify(command), () => {
			const result = validateReproCommand(command);
			expect(result.valid).toBe(false);
			expect(result.reasons.join("\n")).toContain(reason);
		});
	}
});

describe("checkWorktreeIsolation", () => {
	test("a sibling worktree is isolated", () => {
		const { repoRoot, worktreePath } = scratch();
		expect(checkWorktreeIsolation(worktreePath, repoRoot)).toEqual({
			isolated: true,
			reasons: [],
		});
	});

	test("the primary checkout is not isolated", () => {
		const { repoRoot } = scratch();
		const result = checkWorktreeIsolation(repoRoot, repoRoot);
		expect(result.isolated).toBe(false);
		expect(result.reasons[0]).toContain("primary checkout");
	});

	test("a trailing slash still names the primary checkout", () => {
		const { repoRoot } = scratch();
		expect(checkWorktreeIsolation(`${repoRoot}/`, repoRoot).isolated).toBe(
			false,
		);
	});

	test("a symlink to the primary checkout is refused", () => {
		const { repoRoot, base } = scratch();
		const link = join(base, "wt-link");
		symlinkSync(repoRoot, link);
		const result = checkWorktreeIsolation(link, repoRoot);
		expect(result.isolated).toBe(false);
		expect(result.reasons[0]).toContain("symlink");
	});

	test("a path through a symlinked parent that resolves to the checkout is refused", () => {
		const { repoRoot, base } = scratch();
		mkdirSync(join(repoRoot, "sub"));
		symlinkSync(repoRoot, join(base, "alias"));
		const result = checkWorktreeIsolation(join(base, "alias", "sub"), repoRoot);
		expect(result.isolated).toBe(false);
		expect(result.reasons[0]).toContain("inside the primary checkout");
	});

	test("traversal, relative paths, nesting, and containment are refused", () => {
		const { repoRoot, worktreePath, base } = scratch();
		for (const [path, reason] of [
			[`${worktreePath}/../repo`, ". or .. segment"],
			["wt-proof", "absolute path"],
			[join(repoRoot, "nested-wt"), "inside the primary checkout"],
			[base, "contains the primary checkout"],
		] as const) {
			const result = checkWorktreeIsolation(path, repoRoot);
			expect(result.isolated, path).toBe(false);
			expect(result.reasons.join("\n")).toContain(reason);
		}
	});
});

describe("scrubProofOutput", () => {
	test("strips escapes, local paths, and secrets, and keeps the tail", () => {
		const text = scrubProofOutput(
			"\u001b[31mFAIL\u001b[0m /w/t/a.test.ts token=abc123 Authorization: Bearer xyzxyzxyz AKIAABCDEFGHIJKLMNOP\n",
			{ worktreePath: "/w/t", repoRoot: "/r" },
		);
		expect(text).toBe(
			"FAIL <worktree>/a.test.ts token=[redacted] Authorization: [redacted] [redacted key id]",
		);
		const long = scrubProofOutput(`${"x".repeat(MAX_PROOF_OUTPUT)}END`);
		expect(long.length).toBe(MAX_PROOF_OUTPUT);
		expect(long.endsWith("END")).toBe(true);
	});
});

function candidate(
	overrides: Partial<ProofByRunCandidate> = {},
): ProofByRunCandidate {
	const { repoRoot, worktreePath } = scratch();
	return {
		id: "c1",
		title: "expired tokens are accepted",
		severity: "High",
		path: "src/auth/session.ts",
		reproCommand: "bun test tests/auth/session.test.ts -t 'expired token'",
		worktreePath,
		repoRoot,
		observedExitCode: 1,
		observedOutput: `FAIL ${worktreePath}/tests/auth/session.test.ts expected 401, received 200`,
		expectedFailureObserved: true,
		probedLiveEnv: false,
		...overrides,
	};
}

describe("adjudicateProofByRunCandidate", () => {
	test("a reproduced repo-local repro in an isolated worktree is verified and blocking", () => {
		const input = candidate();
		const verdict = adjudicateProofByRunCandidate(input);
		expect(verdict).toEqual({
			id: "c1",
			title: "expired tokens are accepted",
			path: "src/auth/session.ts",
			verdict: "verified-blocking",
			claimedSeverity: "High",
			severity: "High",
			blocking: true,
			reasons: [
				"a repo-local repro in an isolated worktree showed the claimed failure",
			],
			proof: {
				command: "bun test tests/auth/session.test.ts -t 'expired token'",
				exitCode: 1,
				output:
					"FAIL <worktree>/tests/auth/session.test.ts expected 401, received 200",
			},
		});
	});

	test("probedLiveEnv may be omitted on a verified candidate", () => {
		const { probedLiveEnv: _, ...rest } = candidate();
		expect(adjudicateProofByRunCandidate(rest).verdict).toBe(
			"verified-blocking",
		);
	});

	test("a verified Low candidate does not block", () => {
		const verdict = adjudicateProofByRunCandidate(
			candidate({ severity: "Low" }),
		);
		expect(verdict.verdict).toBe("verified-nonblocking");
		expect(verdict.blocking).toBe(false);
	});

	test("a repro that does not show the claimed failure is downgraded", () => {
		const verdict = adjudicateProofByRunCandidate(
			candidate({ expectedFailureObserved: false, observedExitCode: 0 }),
		);
		expect(verdict.verdict).toBe("unverified-downgraded");
		expect(verdict.severity).toBe("Low");
		expect(verdict.blocking).toBe(false);
		expect(verdict.proof).toBeUndefined();
	});

	test("a repro with no output left after scrubbing is downgraded", () => {
		for (const observedOutput of ["", "   \n", "\u001b[0m"]) {
			const verdict = adjudicateProofByRunCandidate(
				candidate({ observedOutput }),
			);
			expect(verdict.verdict).toBe("unverified-downgraded");
			expect(verdict.blocking).toBe(false);
		}
	});

	test("a repro run in the primary checkout is rejected", () => {
		const input = candidate();
		const verdict = adjudicateProofByRunCandidate({
			...input,
			worktreePath: input.repoRoot,
		});
		expect(verdict.verdict).toBe("rejected");
		expect(verdict.severity).toBeNull();
		expect(verdict.blocking).toBe(false);
		expect(verdict.reasons[0]).toContain("primary checkout");
	});

	test("a candidate that probed a live environment is rejected even when it reproduced", () => {
		const verdict = adjudicateProofByRunCandidate(
			candidate({ probedLiveEnv: true }),
		);
		expect(verdict.verdict).toBe("rejected");
		expect(verdict.reasons[0]).toContain("live external environment");
	});

	test("a repro command that probes a live host is rejected", () => {
		for (const reproCommand of [
			"curl https://api.example.com/v1/session",
			"bun scripts/check.ts https://staging.example.com",
			"kubectl exec api -- bun test tests/auth/session.test.ts",
			"git push origin HEAD tests/auth/session.test.ts",
		]) {
			const verdict = adjudicateProofByRunCandidate(
				candidate({ reproCommand }),
			);
			expect(verdict.verdict, reproCommand).toBe("rejected");
			expect(verdict.blocking).toBe(false);
		}
	});

	test("no failing check ever yields verified-blocking", () => {
		const bad: Partial<ProofByRunCandidate>[] = [
			{ probedLiveEnv: true },
			{ expectedFailureObserved: false },
			{ reproCommand: "" },
			{ reproCommand: "bun test" },
			{ observedOutput: "" },
		];
		for (const overrides of bad) {
			expect(
				adjudicateProofByRunCandidate(candidate(overrides)).verdict,
			).not.toBe("verified-blocking");
		}
	});

	test("a malformed candidate is refused", () => {
		const input = candidate();
		expect(() =>
			adjudicateProofByRunCandidate({ ...input, extra: true }),
		).toThrow("malformed");
		expect(() =>
			adjudicateProofByRunCandidate({ ...input, path: "../outside.ts" }),
		).toThrow("malformed");
		const { expectedFailureObserved: _, ...missing } = input;
		expect(() => adjudicateProofByRunCandidate(missing)).toThrow("malformed");
	});
});

describe("CLI", () => {
	function run(args: string[]) {
		const proc = Bun.spawnSync(["bun", SCRIPT, ...args], {
			stdout: "pipe",
			stderr: "pipe",
		});
		return {
			code: proc.exitCode,
			stdout: proc.stdout.toString(),
			stderr: proc.stderr.toString(),
		};
	}

	test("plan prints the eligibility", () => {
		const { base } = scratch();
		const file = join(base, "input.json");
		writeFileSync(file, JSON.stringify({ optIn: true, surfaces: ["crypto"] }));
		const result = run(["plan", file]);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toEqual({
			enabled: true,
			reasons: ["surface Crypto"],
		});
	});

	test("validate-command exits 0 on a repo-local repro and 3 on a live probe", () => {
		const ok = run(["validate-command", "bun test scripts/a.test.ts"]);
		expect(ok.code).toBe(0);
		expect(JSON.parse(ok.stdout).valid).toBe(true);
		const refused = run(["validate-command", "curl https://api.example.com"]);
		expect(refused.code).toBe(3);
		expect(JSON.parse(refused.stdout).liveProbe).toBe(true);
	});

	test("adjudicate prints the verdict", () => {
		const input = candidate();
		const file = join(input.worktreePath, "..", "candidate.json");
		writeFileSync(file, JSON.stringify(input));
		const result = run(["adjudicate", file]);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout).verdict).toBe("verified-blocking");
	});

	test("usage errors exit 2 and help exits 0", () => {
		expect(run([]).code).toBe(2);
		expect(run(["plan"]).code).toBe(2);
		const help = run(["--help"]);
		expect(help.code).toBe(0);
		expect(help.stdout).toContain("validate-command");
	});

	test("rejects hidden probes via piped shell, stdin redirect, xargs, find -exec, and inline interpreter flags", () => {
		const hiddenProbes = [
			"echo kubectl delete ns prod tests/a.test.ts | sh",
			"sh < tests/fixtures/probe.sh",
			"printf psql tests/a.ts | bash",
			"find tests -name x.test.ts -exec ssh deploybox true ;",
			"xargs -a tests/hosts.txt ssh",
			'python3 -c "import socket" tests/a.py',
			'node -e "console.log(1)" tests/a.ts',
		];
		for (const cmd of hiddenProbes) {
			const res = validateReproCommand(cmd);
			expect(res.valid, cmd).toBe(false);
		}
	});
});
