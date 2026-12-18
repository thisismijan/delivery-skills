import {
	afterEach,
	beforeEach,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	MAX_FEEDBACK_BYTES,
	discoverVerificationChecks,
	isStopVerificationActive,
	parseStopProtocol,
	runStopVerification,
	stateFilePath,
	truncateUtf8Bytes,
} from "./stop-verify";

setDefaultTimeout(20_000);

const script = join(import.meta.dir, "stop-verify.ts");

let root: string;
let repo: string;
let stateDir: string;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "stop-verify-test-"));
	repo = join(root, "repo");
	stateDir = join(root, "state");
	await mkdir(join(repo, ".git"), { recursive: true });
	await mkdir(stateDir, { recursive: true });
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

async function writeToolchain(
	repoDir: string,
	profile: Record<string, unknown>,
): Promise<void> {
	await mkdir(join(repoDir, ".delivery"), { recursive: true });
	await writeFile(
		join(repoDir, ".delivery", "toolchain.json"),
		`${JSON.stringify(profile, null, 2)}\n`,
		"utf8",
	);
}

async function writeCheckScript(
	repoDir: string,
	body: string,
	executable = true,
): Promise<string> {
	await mkdir(join(repoDir, "scripts"), { recursive: true });
	const checkPath = join(repoDir, "scripts", "check.sh");
	await writeFile(checkPath, `#!/usr/bin/env bash\n${body}\n`, "utf8");
	await chmod(checkPath, executable ? 0o755 : 0o644);
	return checkPath;
}

async function runCli(
	args: string[],
	stdin: string,
	env: Record<string, string | undefined> = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	const cleanEnv: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) {
		if (
			v !== undefined &&
			k !== "DELIVERY_WORKER_JOURNAL" &&
			k !== "DELIVERY_REMOTE_VERIFY" &&
			k !== "CLAUDE_CODE_REMOTE" &&
			k !== "CURSOR_CLOUD_AGENT" &&
			k !== "CODEX_REMOTE" &&
			k !== "DELIVERY_STOP_VERIFY_STATE_DIR" &&
			k !== "DELIVERY_STOP_VERIFY_TIMEOUT_MS"
		) {
			cleanEnv[k] = v;
		}
	}
	for (const [k, v] of Object.entries(env)) {
		if (v !== undefined) cleanEnv[k] = v;
	}
	const proc = Bun.spawn(["bun", script, ...args], {
		cwd: repo,
		env: cleanEnv,
		stdin: new Blob([stdin]).stream(),
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { exitCode, stdout, stderr };
}

test("parseStopProtocol defaults to claude and accepts cursor and codex", () => {
	expect(parseStopProtocol([])).toBe("claude");
	expect(parseStopProtocol(["--protocol", "claude"])).toBe("claude");
	expect(parseStopProtocol(["--protocol", "cursor"])).toBe("cursor");
	expect(parseStopProtocol(["--protocol", "codex"])).toBe("codex");
	expect(parseStopProtocol(["--protocol", "unknown"])).toBe("claude");
});

test("Option B gating activates only for worker journal or remote signals", () => {
	expect(isStopVerificationActive({})).toBe(false);
	expect(isStopVerificationActive({ DELIVERY_WORKER_JOURNAL: "   " })).toBe(
		false,
	);
	expect(isStopVerificationActive({ DELIVERY_REMOTE_VERIFY: "0" })).toBe(false);
	expect(isStopVerificationActive({ CLAUDE_CODE_REMOTE: "false" })).toBe(false);

	expect(
		isStopVerificationActive({ DELIVERY_WORKER_JOURNAL: "/tmp/worker.md" }),
	).toBe(true);
	expect(isStopVerificationActive({ DELIVERY_REMOTE_VERIFY: "1" })).toBe(true);
	expect(isStopVerificationActive({ CLAUDE_CODE_REMOTE: "true" })).toBe(true);
	expect(isStopVerificationActive({ CURSOR_CLOUD_AGENT: "1" })).toBe(true);
	expect(isStopVerificationActive({ CODEX_REMOTE: "1" })).toBe(true);
});

test("local interactive session without worker or remote context exits cleanly without running checks", async () => {
	const marker = join(root, "should-not-run");
	await writeCheckScript(
		repo,
		`echo "RAN" > ${JSON.stringify(marker)}\nexit 1`,
		true,
	);

	const claude = await runCli([], JSON.stringify({ cwd: repo }), {
		DELIVERY_STOP_VERIFY_STATE_DIR: stateDir,
	});
	expect(claude.exitCode).toBe(0);
	expect(claude.stdout).toBe("");
	expect(claude.stderr).toBe("");

	const cursor = await runCli(
		["--protocol", "cursor"],
		JSON.stringify({ cwd: repo }),
		{ DELIVERY_STOP_VERIFY_STATE_DIR: stateDir },
	);
	expect(cursor.exitCode).toBe(0);
	expect(JSON.parse(cursor.stdout)).toEqual({});
	expect(cursor.stderr).toBe("");

	const codex = await runCli(
		["--protocol", "codex"],
		JSON.stringify({ cwd: repo }),
		{ DELIVERY_STOP_VERIFY_STATE_DIR: stateDir },
	);
	expect(codex.exitCode).toBe(0);
	expect(codex.stdout).toBe("");
	expect(codex.stderr).toBe("");

	await expect(stat(marker)).rejects.toThrow();
});

test("check discovery prefers .delivery/toolchain.json fast checks over scripts/check.sh and skips formatArgv", async () => {
	await writeCheckScript(repo, "exit 1", true);
	await writeToolchain(repo, {
		version: 1,
		repoRoot: repo,
		detected: true,
		ecosystems: ["bun"],
		packages: [
			{
				ecosystem: "bun",
				cwd: ".",
				manifest: "package.json",
				testAllArgv: ["bun", "test"],
				testFileArgvTemplate: ["bun", "test", "{path}"],
				lintArgv: ["bunx", "biome", "check", "."],
				formatArgv: ["bunx", "biome", "check", "--write", "."],
				typecheckArgv: ["bunx", "tsc", "--noEmit"],
			},
		],
		primary: {
			ecosystem: "bun",
			cwd: ".",
			manifest: "package.json",
			testAllArgv: ["bun", "test"],
			testFileArgvTemplate: ["bun", "test", "{path}"],
			lintArgv: ["bunx", "biome", "check", "."],
			formatArgv: ["bunx", "biome", "check", "--write", "."],
			typecheckArgv: ["bunx", "tsc", "--noEmit"],
		},
		testAllArgv: ["bun", "test"],
		testFileArgvTemplate: ["bun", "test", "{path}"],
		lintArgv: ["bunx", "biome", "check", "."],
		formatArgv: ["bunx", "biome", "check", "--write", "."],
		typecheckArgv: ["bunx", "tsc", "--noEmit"],
	});

	const discovered = await discoverVerificationChecks(repo);
	expect(discovered.ok).toBe(true);
	if (!discovered.ok) return;
	expect(discovered.source).toBe("toolchain");
	expect(discovered.checks.map((c) => c.name)).toEqual([
		"lint",
		"typecheck",
		"test",
	]);
	expect(discovered.checks.some((c) => c.argv.includes("--write"))).toBe(false);
});

test("check discovery falls back to executable scripts/check.sh and ignores non-executable scripts/check.sh", async () => {
	await writeCheckScript(repo, "exit 0", false);
	const nonExec = await discoverVerificationChecks(repo);
	expect(nonExec).toEqual({ ok: true, source: "none", checks: [] });

	const scriptPath = await writeCheckScript(repo, "exit 0", true);
	const execDiscovered = await discoverVerificationChecks(repo);
	expect(execDiscovered.ok).toBe(true);
	if (!execDiscovered.ok) return;
	expect(execDiscovered.source).toBe("check-script");
	expect(execDiscovered.checks).toEqual([
		{ name: "scripts/check.sh", argv: [scriptPath], cwd: repo },
	]);
});

test("missing checks exits cleanly as a no-op in active worker session", async () => {
	const result = await runCli([], JSON.stringify({ cwd: repo }), {
		DELIVERY_WORKER_JOURNAL: join(root, "worker.md"),
		DELIVERY_STOP_VERIFY_STATE_DIR: stateDir,
	});
	expect(result.exitCode).toBe(0);
	expect(result.stdout).toBe("");
	expect(result.stderr).toBe("");
});

test("truncateUtf8Bytes bounds multi-byte UTF-8 text strictly to 8192 bytes without splitting code points", () => {
	const repeated = "🔥漢字é".repeat(2500);
	expect(Buffer.byteLength(repeated, "utf8")).toBeGreaterThan(
		MAX_FEEDBACK_BYTES,
	);
	const truncated = truncateUtf8Bytes(repeated, MAX_FEEDBACK_BYTES);
	expect(Buffer.byteLength(truncated, "utf8")).toBeLessThanOrEqual(
		MAX_FEEDBACK_BYTES,
	);
	expect(truncated).toContain("truncated");
	// Round-tripping through Buffer must produce the exact same string (no replacement chars)
	expect(Buffer.from(truncated, "utf8").toString("utf8")).toBe(truncated);
	expect(truncated).not.toContain("\uFFFD");
});

test("attempts 1..3 fail with exit 2 and 8 KiB bounded stderr on claude/codex, and attempt 4 clears counter and exits 0 with non-blocking notice", async () => {
	await writeCheckScript(
		repo,
		`bun -e 'process.stderr.write("ERR_MARKER: " + "🔥漢字A".repeat(3000) + "\\n"); process.exit(1);'`,
		true,
	);

	const env = {
		DELIVERY_WORKER_JOURNAL: join(root, "worker.md"),
		DELIVERY_STOP_VERIFY_STATE_DIR: stateDir,
	};
	const sessionPayload = (active: boolean) =>
		JSON.stringify({
			cwd: repo,
			session_id: "sess-claude-1",
			stop_hook_active: active,
		});

	for (const attempt of [1, 2, 3]) {
		const res = await runCli([], sessionPayload(attempt > 1), env);
		expect(res.exitCode).toBe(2);
		expect(res.stdout).toBe("");
		expect(res.stderr).toContain(`attempt ${attempt}/3`);
		expect(res.stderr).toContain("scripts/check.sh");
		expect(res.stderr).toContain("ERR_MARKER:");
		expect(Buffer.byteLength(res.stderr, "utf8")).toBeLessThanOrEqual(
			MAX_FEEDBACK_BYTES,
		);
		expect(res.stderr).not.toContain("\uFFFD");
	}

	const stateFile = stateFilePath(repo, "sess-claude-1", stateDir);
	expect(await stat(stateFile)).toBeDefined();

	// Attempt 4 exceeds max 3 retries: clears counter, emits non-blocking notice, exits 0
	const fourth = await runCli([], sessionPayload(true), env);
	expect(fourth.exitCode).toBe(0);
	expect(fourth.stderr).toBe("");
	expect(Buffer.byteLength(fourth.stdout, "utf8")).toBeLessThanOrEqual(
		MAX_FEEDBACK_BYTES,
	);
	const parsed = JSON.parse(fourth.stdout) as { systemMessage?: string };
	expect(parsed.systemMessage).toContain("scripts/check.sh");
	expect(parsed.systemMessage).toMatch(/3/);
	await expect(stat(stateFile)).rejects.toThrow();

	// Verify no state file was created inside the git worktree
	await expect(
		stat(join(repo, ".delivery", "stop-verify-state.json")),
	).rejects.toThrow();
});

test("codex protocol emits exit 2 + bounded stderr on attempts 1..3 and exit 0 notice on attempt 4", async () => {
	await writeCheckScript(repo, 'echo "codex lint failed" >&2\nexit 1', true);
	const env = {
		CODEX_REMOTE: "1",
		DELIVERY_STOP_VERIFY_STATE_DIR: stateDir,
	};
	const payload = JSON.stringify({ cwd: repo, session_id: "sess-codex-1" });

	for (const attempt of [1, 2, 3]) {
		const res = await runCli(["--protocol", "codex"], payload, env);
		expect(res.exitCode).toBe(2);
		expect(res.stderr).toContain(`attempt ${attempt}/3`);
		expect(res.stderr).toContain("codex lint failed");
	}

	const fourth = await runCli(["--protocol", "codex"], payload, env);
	expect(fourth.exitCode).toBe(0);
	const parsed = JSON.parse(fourth.stdout) as { systemMessage?: string };
	expect(parsed.systemMessage).toContain("scripts/check.sh");
});

test("cursor protocol returns followup_message bounded to 8 KiB on attempts 1..3 and user_message without followup_message on attempt 4", async () => {
	await writeCheckScript(
		repo,
		`bun -e 'process.stdout.write("CURSOR_FAIL: " + "x".repeat(12000) + "\\n"); process.exit(1);'`,
		true,
	);
	const env = {
		CURSOR_CLOUD_AGENT: "1",
		DELIVERY_STOP_VERIFY_STATE_DIR: stateDir,
	};

	for (const attempt of [1, 2, 3]) {
		const payload = JSON.stringify({
			workspace_roots: [repo],
			conversation_id: "conv-cursor-1",
			loop_count: attempt - 1,
		});
		const res = await runCli(["--protocol", "cursor"], payload, env);
		expect(res.exitCode).toBe(0);
		expect(res.stderr).toBe("");
		expect(Buffer.byteLength(res.stdout, "utf8")).toBeLessThanOrEqual(
			MAX_FEEDBACK_BYTES,
		);
		const body = JSON.parse(res.stdout) as {
			followup_message?: string;
			user_message?: string;
		};
		expect(typeof body.followup_message).toBe("string");
		expect(body.followup_message).toContain(`attempt ${attempt}/3`);
		expect(body.followup_message).toContain("CURSOR_FAIL:");
		expect(
			Buffer.byteLength(body.followup_message ?? "", "utf8"),
		).toBeLessThanOrEqual(MAX_FEEDBACK_BYTES);
	}

	const fourth = await runCli(
		["--protocol", "cursor"],
		JSON.stringify({
			workspace_roots: [repo],
			conversation_id: "conv-cursor-1",
			loop_count: 3,
		}),
		env,
	);
	expect(fourth.exitCode).toBe(0);
	expect(Buffer.byteLength(fourth.stdout, "utf8")).toBeLessThanOrEqual(
		MAX_FEEDBACK_BYTES,
	);
	const body = JSON.parse(fourth.stdout) as {
		followup_message?: string;
		user_message?: string;
	};
	expect(body.followup_message).toBeUndefined();
	expect(body.user_message).toContain("scripts/check.sh");
});

test("passing checks clear prior retry counter and exit cleanly", async () => {
	const flagFile = join(root, "should-pass");
	await writeToolchain(repo, {
		version: 1,
		repoRoot: repo,
		detected: true,
		ecosystems: ["bun"],
		packages: [
			{
				ecosystem: "bun",
				cwd: ".",
				manifest: "package.json",
				testAllArgv: [
					process.execPath,
					"-e",
					`const fs = require("node:fs"); if (!fs.existsSync(${JSON.stringify(flagFile)})) { console.error("failing test"); process.exit(1); }`,
				],
				testFileArgvTemplate: ["bun", "test", "{path}"],
			},
		],
		primary: {
			ecosystem: "bun",
			cwd: ".",
			manifest: "package.json",
			testAllArgv: [
				process.execPath,
				"-e",
				`const fs = require("node:fs"); if (!fs.existsSync(${JSON.stringify(flagFile)})) { console.error("failing test"); process.exit(1); }`,
			],
			testFileArgvTemplate: ["bun", "test", "{path}"],
		},
	});

	const env = {
		DELIVERY_REMOTE_VERIFY: "1",
		DELIVERY_STOP_VERIFY_STATE_DIR: stateDir,
	};
	const payload = JSON.stringify({ cwd: repo, session_id: "sess-pass-reset" });

	const first = await runCli([], payload, env);
	expect(first.exitCode).toBe(2);
	expect(first.stderr).toContain("attempt 1/3");

	const stateFile = stateFilePath(repo, "sess-pass-reset", stateDir);
	expect(await stat(stateFile)).toBeDefined();

	await writeFile(flagFile, "ok\n");
	const second = await runCli([], payload, env);
	expect(second.exitCode).toBe(0);
	expect(second.stdout).toBe("");
	expect(second.stderr).toBe("");
	await expect(stat(stateFile)).rejects.toThrow();

	// Next failure starts fresh at attempt 1/3
	await rm(flagFile);
	const third = await runCli([], payload, env);
	expect(third.exitCode).toBe(2);
	expect(third.stderr).toContain("attempt 1/3");
});

test("honors host loop_count >= 3 even without prior state file to prevent recursive loops", async () => {
	await writeCheckScript(repo, 'echo "still failing" >&2\nexit 1', true);
	const res = await runStopVerification(
		JSON.stringify({
			cwd: repo,
			conversation_id: "fresh-loop-3",
			loop_count: 3,
			stop_hook_active: true,
		}),
		{
			protocol: "cursor",
			env: { CURSOR_CLOUD_AGENT: "1" },
			stateDir,
		},
	);
	expect(res.action).toBe("exhausted");
	expect(res.exitCode).toBe(0);
	const parsed = JSON.parse(res.stdout) as {
		followup_message?: string;
		user_message?: string;
	};
	expect(parsed.followup_message).toBeUndefined();
	expect(parsed.user_message).toContain("scripts/check.sh");
});

test("hung verification check times out cleanly without waiting on grandchild pipes", async () => {
	await writeCheckScript(repo, "sleep 5", true);
	const started = Date.now();
	const res = await runStopVerification(
		JSON.stringify({ cwd: repo, session_id: "sess-timeout" }),
		{
			protocol: "claude",
			env: { CLAUDE_CODE_REMOTE: "true" },
			stateDir,
			timeoutMs: 150,
		},
	);
	const elapsedMs = Date.now() - started;
	expect(res.action).toBe("retry");
	expect(res.exitCode).toBe(2);
	expect(res.stderr).toMatch(/timed out/i);
	expect(res.stderr).toContain("attempt 1/3");
	expect(elapsedMs).toBeLessThan(1500);
});

test("resolves repo root from nested subdirectory cwd and isolates retry counters per session", async () => {
	const nested = join(repo, "packages", "app");
	await mkdir(nested, { recursive: true });
	await writeCheckScript(repo, 'echo "nested fail" >&2\nexit 1', true);

	const env = { DELIVERY_WORKER_JOURNAL: join(root, "worker.md") };
	const a1 = await runStopVerification(
		JSON.stringify({ cwd: nested, session_id: "sess-A" }),
		{ protocol: "claude", env, stateDir },
	);
	const a2 = await runStopVerification(
		JSON.stringify({ cwd: nested, session_id: "sess-A" }),
		{ protocol: "claude", env, stateDir },
	);
	const b1 = await runStopVerification(
		JSON.stringify({ cwd: nested, session_id: "sess-B" }),
		{ protocol: "claude", env, stateDir },
	);

	expect(a1.attempt).toBe(1);
	expect(a2.attempt).toBe(2);
	expect(b1.attempt).toBe(1);
});

test("malformed .delivery/toolchain.json reports bounded failure and respects 3-retry ceiling", async () => {
	await mkdir(join(repo, ".delivery"), { recursive: true });
	await writeFile(join(repo, ".delivery", "toolchain.json"), "{not-json");
	const env = { DELIVERY_REMOTE_VERIFY: "1" };
	const payload = JSON.stringify({ cwd: repo, session_id: "sess-bad-tc" });

	for (const expectedAttempt of [1, 2, 3]) {
		const res = await runStopVerification(payload, {
			protocol: "claude",
			env,
			stateDir,
		});
		expect(res.action).toBe("retry");
		expect(res.exitCode).toBe(2);
		expect(res.attempt).toBe(expectedAttempt);
		expect(res.stderr).toContain(".delivery/toolchain.json");
	}
	const fourth = await runStopVerification(payload, {
		protocol: "claude",
		env,
		stateDir,
	});
	expect(fourth.action).toBe("exhausted");
	expect(fourth.exitCode).toBe(0);
	expect(JSON.parse(fourth.stdout).systemMessage).toContain(
		".delivery/toolchain.json",
	);
});

test("unwritable state dir with stop_hook_active=true refuses to loop infinitely", async () => {
	await writeCheckScript(repo, "exit 1", true);
	const blockingFile = join(root, "not-a-dir");
	await writeFile(blockingFile, "file\n");
	const res = await runStopVerification(
		JSON.stringify({
			cwd: repo,
			session_id: "sess-unwritable",
			stop_hook_active: true,
		}),
		{
			protocol: "claude",
			env: { DELIVERY_WORKER_JOURNAL: join(root, "worker.md") },
			stateDir: join(blockingFile, "child"),
		},
	);
	expect(res.action).toBe("exhausted");
	expect(res.exitCode).toBe(0);
	expect(JSON.parse(res.stdout).systemMessage).toContain("scripts/check.sh");
});
