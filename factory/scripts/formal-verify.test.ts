import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FAST_SAFETY_FLOORS } from "./fast-dispatch";
import {
	FORMAL_VERIFY_SAFETY_FLOOR_SUBSYSTEMS,
	FORMAL_VERIFY_SUBSYSTEMS,
	type FormalVerifyArtifact,
	FormalVerifyArtifactSchema,
	checkFormalSyncDrift,
	detectStatefulSubsystems,
	isSafeRepoRelativePath,
	validateFormalVerifyArtifact,
} from "./formal-verify";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
	const run = Bun.spawnSync(
		[
			"git",
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.test",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{ cwd, stdout: "pipe", stderr: "pipe" },
	);
	if (run.exitCode !== 0) throw new Error(run.stderr.toString());
	return run.stdout.toString().trim();
}

function write(root: string, path: string, text: string) {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}

function commit(root: string, message: string): string {
	git(root, "add", "-A");
	git(root, "commit", "-q", "-m", message);
	return git(root, "rev-parse", "HEAD");
}

function repo() {
	const root = mkdtempSync(join(tmpdir(), "formal-verify-"));
	roots.push(root);
	git(root, "init", "-q", "-b", "main");
	write(root, "src/queue/lease.ts", "export const lease = 1;\n");
	write(root, "src/queue/worker.ts", "export const worker = 1;\n");
	write(root, "src/ui/button.ts", "export const label = 'Pay';\n");
	write(root, "models/lease.tla", "---- MODULE lease ----\n");
	const sha = commit(root, "init");
	return { root, sha };
}

const SHA = "a".repeat(40);

function artifact(
	overrides: Partial<FormalVerifyArtifact> = {},
): FormalVerifyArtifact {
	return {
		modelPath: "models/lease.tla",
		coveredPaths: ["src/queue/lease.ts", "src/queue/worker.ts"],
		subsystem: "lease-dedupe",
		syncCommit: SHA,
		redProof: {
			brokenVariantDescription:
				"Renew without checking the lease holder, so two workers own the lease.",
			command: "tlc -config lease-broken.cfg models/lease.tla",
			failedAsExpected: true,
			observedCounterexample:
				"Invariant SingleOwner violated: w1 and w2 both hold lease L at step 4.",
		},
		greenProof: {
			command: "tlc -config lease.cfg models/lease.tla",
			passed: true,
		},
		...overrides,
	};
}

describe("vocabulary alignment", () => {
	test("safety-floor subsystems are named floors in fast-dispatch", () => {
		for (const name of FORMAL_VERIFY_SAFETY_FLOOR_SUBSYSTEMS) {
			expect(FAST_SAFETY_FLOORS as readonly string[]).toContain(name);
			expect(FORMAL_VERIFY_SUBSYSTEMS as readonly string[]).toContain(name);
		}
		for (const name of [
			"concurrency",
			"distributed-state",
			"retries",
			"state-machine",
		]) {
			expect(FORMAL_VERIFY_SUBSYSTEMS as readonly string[]).toContain(name);
		}
	});

	test("detects each stateful subsystem and ignores plain changes", () => {
		const names = (text: string, paths: string[] = []) =>
			detectStatefulSubsystems({ text, paths }).map((m) => m.subsystem);
		expect(names("a data race between threads")).toEqual(["concurrency"]);
		expect(names("replicate state across nodes")).toContain(
			"distributed-state",
		);
		expect(names("retry with backoff")).toEqual(["retries"]);
		expect(names("a state machine")).toEqual(["state-machine"]);
		expect(names("a quorum vote")).toEqual(["consensus"]);
		expect(names("dedupe events")).toEqual(["lease-dedupe"]);
		expect(names("idempotency keys")).toEqual(["idempotency"]);
		expect(names("", ["src/state-machine/order.ts"])).toEqual([
			"state-machine",
		]);
		expect(names("Restyle the button", ["src/ui/button.ts"])).toEqual([]);
		expect(names("update the lock file", ["package-lock.json"])).toEqual([]);
	});
});

describe("path safety", () => {
	test("accepts repo-relative POSIX paths only", () => {
		expect(isSafeRepoRelativePath("src/a/b.ts")).toBe(true);
		for (const bad of [
			"",
			"/etc/passwd",
			"../x",
			"a/../../x",
			"a/./b",
			"a//b",
			"a\\b",
			"C:/x",
			"a\0b",
			"a/..",
		]) {
			expect(isSafeRepoRelativePath(bad), JSON.stringify(bad)).toBe(false);
		}
	});

	test("schema rejects traversal in modelPath and coveredPaths", () => {
		expect(
			FormalVerifyArtifactSchema.safeParse(artifact({ modelPath: "../m.tla" }))
				.success,
		).toBe(false);
		expect(
			FormalVerifyArtifactSchema.safeParse(
				artifact({ coveredPaths: ["src/ok.ts", "/abs/x.ts"] }),
			).success,
		).toBe(false);
	});
});

describe("schema", () => {
	test("accepts a complete artifact", () => {
		expect(FormalVerifyArtifactSchema.safeParse(artifact()).success).toBe(true);
	});

	test("rejects empty coveredPaths, short or non-hex syncCommit, unknown subsystem, and extra keys", () => {
		const bad: unknown[] = [
			artifact({ coveredPaths: [] }),
			artifact({ syncCommit: "abc1234" }),
			artifact({ syncCommit: "g".repeat(40) }),
			{ ...artifact(), subsystem: "ui" },
			{ ...artifact(), extra: true },
			{ ...artifact(), redProof: { ...artifact().redProof, extra: 1 } },
		];
		for (const item of bad) {
			expect(FormalVerifyArtifactSchema.safeParse(item).success).toBe(false);
		}
	});
});

describe("red-proof validation", () => {
	test("passes with a real counterexample and a passing green proof", () => {
		const result = validateFormalVerifyArtifact(artifact());
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.artifact.subsystem).toBe("lease-dedupe");
	});

	test("fails closed when redProof is missing", () => {
		const { redProof: _omit, ...rest } = artifact();
		const result = validateFormalVerifyArtifact(rest);
		expect(result.ok).toBe(false);
		expect(result.errors.join(" ")).toMatch(/redProof/);
	});

	test("fails closed when failedAsExpected is false", () => {
		const base = artifact();
		const result = validateFormalVerifyArtifact({
			...base,
			redProof: { ...base.redProof, failedAsExpected: false },
		});
		expect(result.ok).toBe(false);
		expect(result.errors.join(" ")).toMatch(/failedAsExpected/);
	});

	test("fails closed when the counterexample is empty or blank", () => {
		const base = artifact();
		for (const blank of ["", "   \n"]) {
			const result = validateFormalVerifyArtifact({
				...base,
				redProof: { ...base.redProof, observedCounterexample: blank },
			});
			expect(result.ok).toBe(false);
			expect(result.errors.join(" ")).toMatch(/observedCounterexample/);
		}
	});

	test("fails closed on a blank broken variant, blank commands, or a failing green proof", () => {
		const base = artifact();
		expect(
			validateFormalVerifyArtifact({
				...base,
				redProof: { ...base.redProof, brokenVariantDescription: " " },
			}).ok,
		).toBe(false);
		expect(
			validateFormalVerifyArtifact({
				...base,
				redProof: { ...base.redProof, command: "" },
			}).ok,
		).toBe(false);
		expect(
			validateFormalVerifyArtifact({
				...base,
				greenProof: { command: "tlc", passed: false },
			}).ok,
		).toBe(false);
		expect(
			validateFormalVerifyArtifact({
				...base,
				greenProof: { command: "", passed: true },
			}).ok,
		).toBe(false);
	});

	test("rejects non-object input", () => {
		for (const input of [null, undefined, 5, "x", []]) {
			expect(validateFormalVerifyArtifact(input).ok).toBe(false);
		}
	});

	test("with repoRoot, requires an existing regular model file and no symlinks", () => {
		const { root } = repo();
		expect(
			validateFormalVerifyArtifact(artifact(), { repoRoot: root }).ok,
		).toBe(true);
		const missing = validateFormalVerifyArtifact(
			artifact({ modelPath: "models/none.tla" }),
			{ repoRoot: root },
		);
		expect(missing.ok).toBe(false);

		symlinkSync(join(root, "src"), join(root, "linked"));
		const viaLink = validateFormalVerifyArtifact(
			artifact({ coveredPaths: ["linked/queue/lease.ts"] }),
			{ repoRoot: root },
		);
		expect(viaLink.ok).toBe(false);
		expect(viaLink.errors.join(" ")).toMatch(/symlink/);
	});
});

describe("syncCommit drift", () => {
	test("reports clean when covered paths are untouched after syncCommit", () => {
		const { root, sha } = repo();
		write(root, "src/ui/button.ts", "export const label = 'Buy';\n");
		const head = commit(root, "ui only");
		const report = checkFormalSyncDrift(root, artifact({ syncCommit: sha }));
		expect(report).toEqual({
			drifted: false,
			syncCommit: sha,
			headCommit: head,
			driftedFiles: [],
		});
	});

	test("reports clean when syncCommit is HEAD", () => {
		const { root, sha } = repo();
		const report = checkFormalSyncDrift(root, artifact({ syncCommit: sha }));
		expect(report.drifted).toBe(false);
		expect(report.headCommit).toBe(sha);
	});

	test("detects real commits touching covered paths after syncCommit", () => {
		const { root, sha } = repo();
		write(root, "src/queue/lease.ts", "export const lease = 2;\n");
		commit(root, "change lease");
		write(root, "src/ui/button.ts", "export const label = 'Buy';\n");
		commit(root, "ui");
		write(root, "src/queue/worker.ts", "export const worker = 2;\n");
		const head = commit(root, "change worker");
		const report = checkFormalSyncDrift(root, artifact({ syncCommit: sha }));
		expect(report.drifted).toBe(true);
		expect(report.syncCommit).toBe(sha);
		expect(report.headCommit).toBe(head);
		expect(report.driftedFiles).toEqual([
			"src/queue/lease.ts",
			"src/queue/worker.ts",
		]);
	});

	test("counts deletions, directory coverage, and ignores changes before syncCommit", () => {
		const { root } = repo();
		write(root, "src/queue/lease.ts", "export const lease = 5;\n");
		const mid = commit(root, "before sync");
		git(root, "rm", "-q", "src/queue/worker.ts");
		commit(root, "delete worker");
		const dir = checkFormalSyncDrift(
			root,
			artifact({ syncCommit: mid, coveredPaths: ["src/queue"] }),
		);
		expect(dir.driftedFiles).toEqual(["src/queue/worker.ts"]);
		const fileOnly = checkFormalSyncDrift(
			root,
			artifact({ syncCommit: mid, coveredPaths: ["src/queue/lease.ts"] }),
		);
		expect(fileOnly.drifted).toBe(false);
	});

	test("fails closed on a syncCommit that is not a commit in the repo", () => {
		const { root } = repo();
		expect(() =>
			checkFormalSyncDrift(root, artifact({ syncCommit: "f".repeat(40) })),
		).toThrow(/not a commit/);
		expect(() =>
			checkFormalSyncDrift(root, artifact({ syncCommit: "abc123" })),
		).toThrow(/invalid formal verification artifact/);
	});

	test("fails closed when syncCommit is not an ancestor of HEAD", () => {
		const { root, sha } = repo();
		git(root, "checkout", "-q", "-b", "side");
		write(root, "src/queue/lease.ts", "export const lease = 9;\n");
		const side = commit(root, "side");
		git(root, "checkout", "-q", "main");
		write(root, "src/ui/button.ts", "export const label = 'x';\n");
		commit(root, "main ui");
		expect(side).not.toBe(sha);
		expect(() =>
			checkFormalSyncDrift(root, artifact({ syncCommit: side })),
		).toThrow(/not an ancestor/);
	});

	test("fails closed on traversal or symlinked covered paths", () => {
		const { root, sha } = repo();
		expect(() =>
			checkFormalSyncDrift(
				root,
				artifact({ syncCommit: sha, coveredPaths: ["../outside.ts"] }),
			),
		).toThrow(/invalid formal verification artifact/);
		symlinkSync(join(root, "src"), join(root, "linked"));
		expect(() =>
			checkFormalSyncDrift(
				root,
				artifact({ syncCommit: sha, coveredPaths: ["linked/queue/lease.ts"] }),
			),
		).toThrow(/symlink/);
		expect(() =>
			checkFormalSyncDrift(
				root,
				artifact({ syncCommit: sha, modelPath: "linked/x.tla" }),
				{ changedFiles: [], headCommit: sha },
			),
		).toThrow(/symlink/);
	});

	test("accepts an injected changed-files list without touching git", () => {
		const root = mkdtempSync(join(tmpdir(), "formal-verify-pure-"));
		roots.push(root);
		const report = checkFormalSyncDrift(root, artifact(), {
			changedFiles: ["src/queue/worker.ts", "README.md", "src/queue/worker.ts"],
			headCommit: "b".repeat(40),
		});
		expect(report).toEqual({
			drifted: true,
			syncCommit: SHA,
			headCommit: "b".repeat(40),
			driftedFiles: ["src/queue/worker.ts"],
		});
		const clean = checkFormalSyncDrift(root, artifact(), {
			changedFiles: ["README.md"],
			headCommit: "b".repeat(40),
		});
		expect(clean.drifted).toBe(false);
		expect(clean.driftedFiles).toEqual([]);
	});

	test("fails closed when HEAD cannot be resolved", () => {
		const root = mkdtempSync(join(tmpdir(), "formal-verify-nogit-"));
		roots.push(root);
		expect(() => checkFormalSyncDrift(root, artifact())).toThrow();
	});
});

describe("CLI", () => {
	const script = join(import.meta.dir, "formal-verify.ts");
	const run = (...args: string[]) => {
		const proc = Bun.spawnSync([process.execPath, script, ...args], {
			stdout: "pipe",
			stderr: "pipe",
		});
		return {
			code: proc.exitCode,
			out: proc.stdout.toString(),
			err: proc.stderr.toString(),
		};
	};

	test("validate exits 0 for a good artifact and 1 when red-proof is missing", () => {
		const dir = mkdtempSync(join(tmpdir(), "formal-verify-cli-"));
		roots.push(dir);
		write(dir, "good.json", JSON.stringify(artifact()));
		const { redProof: _omit, ...noRed } = artifact();
		write(dir, "bad.json", JSON.stringify(noRed));
		write(dir, "garbage.json", "{not json");
		const good = run("validate", join(dir, "good.json"));
		expect(good.code).toBe(0);
		expect(JSON.parse(good.out).ok).toBe(true);
		const bad = run("validate", join(dir, "bad.json"));
		expect(bad.code).toBe(1);
		expect(JSON.parse(bad.out).ok).toBe(false);
		expect(run("validate", join(dir, "garbage.json")).code).toBe(1);
		expect(run("validate", join(dir, "missing.json")).code).toBe(1);
	});

	test("drift exits 3 with drifted files, 0 when clean, 1 on invalid syncCommit", () => {
		const { root, sha } = repo();
		write(
			root,
			"art/clean.json",
			JSON.stringify(artifact({ syncCommit: sha })),
		);
		const clean = run("drift", root, join(root, "art/clean.json"));
		expect(clean.code).toBe(0);
		expect(JSON.parse(clean.out).drifted).toBe(false);

		write(root, "src/queue/lease.ts", "export const lease = 3;\n");
		commit(root, "drift");
		const drifted = run("drift", root, join(root, "art/clean.json"));
		expect(drifted.code).toBe(3);
		expect(JSON.parse(drifted.out).driftedFiles).toEqual([
			"src/queue/lease.ts",
		]);

		write(
			root,
			"art/bogus.json",
			JSON.stringify(artifact({ syncCommit: "e".repeat(40) })),
		);
		expect(run("drift", root, join(root, "art/bogus.json")).code).toBe(1);

		const base = artifact({ syncCommit: sha });
		write(
			root,
			"art/norom.json",
			JSON.stringify({
				...base,
				redProof: { ...base.redProof, failedAsExpected: false },
			}),
		);
		expect(run("drift", root, join(root, "art/norom.json")).code).toBe(1);
	});

	test("prints usage and exits 2 on unknown or malformed invocations", () => {
		expect(run().code).toBe(2);
		expect(run("validate").code).toBe(2);
		expect(run("drift", "only-one").code).toBe(2);
		expect(run("bogus", "a", "b").err).toContain("usage:");
	});
});
