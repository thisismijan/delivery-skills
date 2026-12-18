import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	auditRemoteSessionBlindSpot,
	classifyBroadAllowRule,
	hygieneDoctorChecks,
	isSecretLikeFilename,
	matchesReadDenyPattern,
	runHygieneAudit,
} from "./hygiene-audit";

async function git(cwd: string, ...args: string[]): Promise<void> {
	const proc = Bun.spawn(["git", ...args], {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
	});
	const exitCode = await proc.exited;
	if (exitCode !== 0) {
		throw new Error(
			`git ${args.join(" ")} failed: ${await new Response(proc.stderr).text()}`,
		);
	}
}

async function withTempFixture(
	fn: (ctx: { root: string; home: string; repo: string }) => Promise<void>,
): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "hygiene-audit-"));
	const home = join(root, "home");
	const repo = join(root, "repo");
	await mkdir(home, { recursive: true });
	await mkdir(repo, { recursive: true });
	await git(repo, "init", "-q");
	try {
		await fn({ root, home, repo });
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

test("isSecretLikeFilename matches secret files and ignores example/sample/template files", () => {
	const shouldMatch = [
		".env",
		".env.local",
		".env.production",
		"apps/api/.env",
		"apps/api/.env.staging",
		"server.pem",
		"certs/ca.pem",
		"private.key",
		"certs/tls.key",
		"credentials.json",
		"gcp/credentials.json",
		"service.credentials.json",
		"secrets.json",
		"secrets.yaml",
		"config/secrets.toml",
		".npmrc",
		"packages/web/.npmrc",
		".netrc",
		"keystore.p12",
		"cert.pfx",
	];
	for (const candidate of shouldMatch) {
		expect(isSecretLikeFilename(candidate), candidate).toBe(true);
	}

	const shouldIgnore = [
		".env.example",
		".env.sample",
		".env.template",
		".env.dist",
		".env.defaults",
		"apps/api/.env.example",
		"apps/api/.env.SAMPLE",
		"secrets.example.json",
		"secrets.sample.yaml",
		"secrets.template.toml",
		"credentials.example.json",
		"README.md",
		"package.json",
		"src/env.ts",
		"node_modules/",
	];
	for (const candidate of shouldIgnore) {
		expect(isSecretLikeFilename(candidate), candidate).toBe(false);
	}
});

test("matchesReadDenyPattern matches repo globs and home key paths cleanly", () => {
	expect(matchesReadDenyPattern(".env*", ".env")).toBe(true);
	expect(matchesReadDenyPattern(".env*", ".env.local")).toBe(true);
	expect(matchesReadDenyPattern(".env*", "apps/api/.env.local")).toBe(true);
	expect(matchesReadDenyPattern("./.env", ".env")).toBe(true);
	expect(matchesReadDenyPattern("./.env", "apps/api/.env")).toBe(false);
	expect(matchesReadDenyPattern("**/.env*", "a/b/.env.prod")).toBe(true);
	expect(matchesReadDenyPattern("*.pem", "certs/server.pem")).toBe(true);
	expect(matchesReadDenyPattern(".env.*", ".env")).toBe(false);
	expect(matchesReadDenyPattern(".env.*", ".env.local")).toBe(true);

	expect(
		matchesReadDenyPattern("~/.ssh/*", "~/.ssh/id_rsa", { home: "/home/dev" }),
	).toBe(true);
	expect(
		matchesReadDenyPattern("~/.ssh/**", "~/.ssh/id_rsa", { home: "/home/dev" }),
	).toBe(true);
	expect(
		matchesReadDenyPattern("/home/dev/.aws/*", "~/.aws/credentials", {
			home: "/home/dev",
		}),
	).toBe(true);
	expect(
		matchesReadDenyPattern("$HOME/.ssh/*", "~/.ssh/id_rsa", {
			home: "/home/dev",
		}),
	).toBe(true);
});

test("classifyBroadAllowRule flags dangerous shell rules with sanitized canonical labels and ignores safe narrow rules", () => {
	const embeddedSecret = "sk-live-SUPER-SECRET-99999";
	const flagged = [
		{ rule: "Bash(git push *)", category: "git-push" },
		{ rule: "Bash(git push:*)", category: "git-push" },
		{ rule: "Bash(rm *)", category: "destructive-shell" },
		{
			rule: `Bash(curl -H "Authorization: Bearer ${embeddedSecret}" https://example.com/*)`,
			category: "network-shell",
		},
		{ rule: "Bash(*)", category: "unrestricted-shell" },
		{ rule: "Bash", category: "unrestricted-shell" },
		{ rule: "Bash(sudo *)", category: "privilege-escalation" },
		{
			rule: "Bash(claude --dangerously-skip-permissions)",
			category: "bypass-permissions",
		},
		{ rule: "Shell(*)", category: "unrestricted-shell" },
		{ rule: "*", category: "unrestricted-shell" },
	] as const;

	for (const item of flagged) {
		const result = classifyBroadAllowRule(item.rule, "claude");
		expect(result, item.rule).not.toBeNull();
		expect(result?.category, item.rule).toBe(item.category);
		expect(result?.patternLabel, item.rule).not.toContain(embeddedSecret);
	}

	const safeRules = [
		"Bash(git status)",
		"Bash(git diff *)",
		"Bash(bun test)",
		"Bash(npm run lint)",
		"Read(src/**)",
	];
	for (const rule of safeRules) {
		expect(classifyBroadAllowRule(rule, "claude"), rule).toBeNull();
	}
});

test("audits broad allow rules and disabled native sandboxes across Claude, Cursor, and Codex fixtures without leaking secrets", async () => {
	await withTempFixture(async ({ root, home, repo }) => {
		const claudeSettings = join(root, "claude-settings.json");
		const cursorSettings = join(root, "cursor-settings.json");
		const codexConfig = join(root, "codex-config.toml");
		const envSecret = "ANTHROPIC_CANARY_SECRET_777";
		const ruleSecret = "BEARER_CANARY_TOKEN_888";

		await writeFile(
			claudeSettings,
			JSON.stringify({
				env: { ANTHROPIC_API_KEY: envSecret },
				sandbox: { enabled: false },
				permissions: {
					allow: [
						"Bash(git push *)",
						"Bash(rm *)",
						`Bash(curl -H "Authorization: Bearer ${ruleSecret}" *)`,
						"Bash(*)",
						"Bash(sudo *)",
						"Bash(git status)",
					],
					defaultMode: "bypassPermissions",
				},
			}),
		);
		await writeFile(
			cursorSettings,
			JSON.stringify({
				sandbox: { enabled: false },
				yoloMode: true,
				permissions: {
					allow: ["Shell(git push *)", "Shell(*)"],
				},
			}),
		);
		await writeFile(
			codexConfig,
			[
				'approval_policy = "never"',
				'sandbox_mode = "danger-full-access"',
				"",
				"[permissions]",
				'allow = ["Bash(curl *)"]',
			].join("\n"),
		);

		const env = {
			HOME: home,
			CLAUDE_SETTINGS_FILE: claudeSettings,
			CURSOR_SETTINGS_FILE: cursorSettings,
			CODEX_CONFIG_FILE: codexConfig,
		};
		const report = await runHygieneAudit({ cwd: repo, env, home, inGit: true });

		expect(report.broadAllowRules.length).toBeGreaterThanOrEqual(8);
		expect(report.broadAllowRules.map((f) => f.host)).toEqual(
			expect.arrayContaining(["claude", "cursor", "codex"]),
		);
		expect(
			report.broadAllowRules.some(
				(f) => f.host === "codex" && f.category === "unrestricted-approval",
			),
		).toBe(true);
		expect(
			report.broadAllowRules.some(
				(f) => f.host === "claude" && f.category === "git-push",
			),
		).toBe(true);
		expect(
			report.broadAllowRules.some(
				(f) => f.host === "cursor" && f.category === "bypass-permissions",
			),
		).toBe(true);

		expect(report.nativeSandbox).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ host: "claude", state: "disabled" }),
				expect.objectContaining({ host: "cursor", state: "disabled" }),
				expect.objectContaining({ host: "codex", state: "disabled" }),
			]),
		);

		const checks = await hygieneDoctorChecks({
			cwd: repo,
			env,
			home,
			inGit: true,
		});
		const allowCheck = checks.find(
			(check) => check.name === "Host allow-rule hygiene",
		);
		const sandboxCheck = checks.find(
			(check) => check.name === "Host native OS sandbox",
		);
		expect(allowCheck).toMatchObject({
			category: "Needs setup",
			required: false,
			ok: false,
		});
		expect(sandboxCheck).toMatchObject({
			category: "Needs setup",
			required: false,
			ok: false,
		});
		expect(sandboxCheck?.detail).toContain("sandbox-run.ts");

		const serialized = JSON.stringify({ report, checks });
		expect(serialized).not.toContain(envSecret);
		expect(serialized).not.toContain(ruleSecret);
	});
});

test("Codex approval_policy = never inside workspace-write sandbox is not flagged as outside-sandbox approval", async () => {
	await withTempFixture(async ({ root, home, repo }) => {
		const codexConfig = join(root, "codex-config.toml");
		await writeFile(
			codexConfig,
			[
				'approval_policy = "never"',
				'sandbox_mode = "workspace-write"',
				"",
				"[permissions]",
				'deny = ["Read(.env*)", "Read(~/.ssh/*)", "Read(~/.aws/*)"]',
			].join("\n"),
		);

		const env = { HOME: home, CODEX_CONFIG_FILE: codexConfig };
		const report = await runHygieneAudit({ cwd: repo, env, home, inGit: true });

		expect(report.broadAllowRules).toEqual([]);
		expect(report.nativeSandbox).toEqual([
			expect.objectContaining({ host: "codex", state: "enabled" }),
		]);

		const checks = await hygieneDoctorChecks({
			cwd: repo,
			env,
			home,
			inGit: true,
		});
		expect(
			checks.find((c) => c.name === "Host allow-rule hygiene"),
		).toMatchObject({ category: "Ready now", ok: true, required: false });
		expect(
			checks.find((c) => c.name === "Host native OS sandbox"),
		).toMatchObject({ category: "Ready now", ok: true, required: false });
	});
});

test("detects uncovered gitignored .env without opening it or printing its canary secret, and ignores .env.example", async () => {
	await withTempFixture(async ({ root, home, repo }) => {
		const canary = "CANARY_SUPER_SECRET_12345";
		const envPath = join(repo, ".env");
		await writeFile(join(repo, ".gitignore"), ".env\n.env.*\n*.pem\n");
		await writeFile(envPath, `API_KEY=${canary}\n`);
		await writeFile(join(repo, ".env.example"), "API_KEY=changeme\n");
		await writeFile(join(repo, "server.pem"), `-----BEGIN-----\n${canary}\n`);
		// Remove read permission on .env to prove hygiene-audit never opens the file.
		await chmod(envPath, 0o000);

		const claudeSettings = join(root, "claude-settings.json");
		await writeFile(
			claudeSettings,
			JSON.stringify({
				sandbox: { enabled: true },
				permissions: { deny: [] },
			}),
		);

		try {
			const env = { HOME: home, CLAUDE_SETTINGS_FILE: claudeSettings };
			const report = await runHygieneAudit({
				cwd: repo,
				env,
				home,
				inGit: true,
			});

			expect(report.secretRead.secretFiles).toEqual([".env", "server.pem"]);
			expect(report.secretRead.uncoveredFiles).toEqual([".env", "server.pem"]);
			expect(report.secretRead.missingHomeKeyDenies).toEqual([
				"~/.ssh/*",
				"~/.aws/*",
			]);

			const checks = await hygieneDoctorChecks({
				cwd: repo,
				env,
				home,
				inGit: true,
			});
			const secretCheck = checks.find(
				(c) => c.name === "Secret-file read-deny hygiene",
			);
			expect(secretCheck).toMatchObject({
				category: "Needs setup",
				required: false,
				ok: false,
			});
			expect(secretCheck?.detail).toContain(".env");
			expect(secretCheck?.detail).toContain("server.pem");
			expect(secretCheck?.detail).not.toContain(".env.example");
			expect(secretCheck?.detail).toContain("~/.ssh/*");
			expect(secretCheck?.detail).toContain("~/.aws/*");

			const serialized = JSON.stringify({ report, checks });
			expect(serialized).not.toContain(canary);
		} finally {
			await chmod(envPath, 0o600).catch(() => {});
		}
	});
});

test("covered gitignored .env and home key deny rules report clean secret-read hygiene", async () => {
	await withTempFixture(async ({ root, home, repo }) => {
		const canary = "CANARY_SUPER_SECRET_12345";
		await writeFile(join(repo, ".gitignore"), ".env\n.env.*\n");
		await writeFile(join(repo, ".env"), `TOKEN=${canary}\n`);
		await writeFile(join(repo, ".env.local"), `TOKEN=${canary}\n`);
		await writeFile(join(repo, ".env.example"), "TOKEN=example\n");

		const claudeSettings = join(root, "claude-settings.json");
		await writeFile(
			claudeSettings,
			JSON.stringify({
				sandbox: { enabled: true },
				permissions: {
					deny: ["Read(.env*)", "Read(~/.ssh/*)", "Read(~/.aws/*)"],
				},
			}),
		);

		const env = { HOME: home, CLAUDE_SETTINGS_FILE: claudeSettings };
		const report = await runHygieneAudit({ cwd: repo, env, home, inGit: true });

		expect(report.secretRead.secretFiles).toEqual([".env", ".env.local"]);
		expect(report.secretRead.uncoveredFiles).toEqual([]);
		expect(report.secretRead.missingHomeKeyDenies).toEqual([]);

		const checks = await hygieneDoctorChecks({
			cwd: repo,
			env,
			home,
			inGit: true,
		});
		const secretCheck = checks.find(
			(c) => c.name === "Secret-file read-deny hygiene",
		);
		expect(secretCheck).toMatchObject({
			category: "Ready now",
			required: false,
			ok: true,
		});
		expect(JSON.stringify({ report, checks })).not.toContain(canary);
	});
});

test("detects cloud and remote session hook blind spot without echoing env values", async () => {
	const secretVal = "remote-session-secret-token-42";
	const remoteResult = auditRemoteSessionBlindSpot({
		CURSOR_CLOUD_AGENT: secretVal,
		DELIVERY_REMOTE_SESSION: "1",
		CI: "false",
	});
	expect(remoteResult.isRemote).toBe(true);
	expect(remoteResult.signals).toEqual([
		"CURSOR_CLOUD_AGENT",
		"DELIVERY_REMOTE_SESSION",
	]);
	expect(JSON.stringify(remoteResult)).not.toContain(secretVal);

	const localResult = auditRemoteSessionBlindSpot({
		CI: "0",
		CURSOR_CLOUD_AGENT: "",
		CLAUDE_CODE_REMOTE: "false",
	});
	expect(localResult.isRemote).toBe(false);
	expect(localResult.signals).toEqual([]);

	await withTempFixture(async ({ home, repo }) => {
		const checks = await hygieneDoctorChecks({
			cwd: repo,
			env: { HOME: home, CLAUDE_CODE_REMOTE: secretVal },
			home,
			inGit: true,
		});
		const remoteCheck = checks.find(
			(c) => c.name === "Remote session hook coverage",
		);
		expect(remoteCheck).toMatchObject({
			category: "Needs setup",
			required: false,
			ok: false,
		});
		expect(remoteCheck?.detail).toContain("CLAUDE_CODE_REMOTE");
		expect(remoteCheck?.detail).toContain("branch protection");
		expect(remoteCheck?.detail).toContain("CODEOWNERS");
		expect(remoteCheck?.detail).not.toContain(secretVal);
	});
});

test("handles missing hosts, malformed configs, and empty HOME gracefully without crashing", async () => {
	await withTempFixture(async ({ root, repo }) => {
		const brokenJson = join(root, "broken-claude.json");
		const brokenToml = join(root, "broken-codex.toml");
		const secretLine = "SECRET_IN_MALFORMED_CONFIG_999";
		await writeFile(brokenJson, `{ invalid json "${secretLine}"`);
		await writeFile(brokenToml, `broken = = = "${secretLine}"`);

		const env = {
			HOME: "",
			CLAUDE_SETTINGS_FILE: brokenJson,
			CODEX_CONFIG_FILE: brokenToml,
		};
		const checks = await hygieneDoctorChecks({
			cwd: repo,
			env,
			home: "",
			inGit: true,
		});
		expect(checks.length).toBe(4);
		for (const check of checks) {
			expect(check.required).toBe(false);
		}
		expect(JSON.stringify(checks)).not.toContain(secretLine);
	});
});

test("repo-local Claude settings override user sandbox setting and hooks overrides are honored", async () => {
	await withTempFixture(async ({ root, home, repo }) => {
		const userClaude = join(root, "user-claude.json");
		const cursorHooks = join(root, "cursor-hooks.json");
		const codexHooks = join(root, "codex-hooks.json");
		await mkdir(join(repo, ".claude"), { recursive: true });
		await writeFile(
			userClaude,
			JSON.stringify({ sandbox: { enabled: false } }),
		);
		await writeFile(
			join(repo, ".claude", "settings.local.json"),
			JSON.stringify({ sandbox: { enabled: true } }),
		);
		await writeFile(
			cursorHooks,
			JSON.stringify({ version: 1, hooks: {}, sandbox: { enabled: true } }),
		);
		await writeFile(
			codexHooks,
			JSON.stringify({ hooks: {}, sandbox_mode: "read-only" }),
		);

		const report = await runHygieneAudit({
			cwd: repo,
			home,
			inGit: true,
			env: {
				HOME: home,
				CLAUDE_SETTINGS_FILE: userClaude,
				CURSOR_HOOKS_FILE: cursorHooks,
				CODEX_HOOKS_FILE: codexHooks,
			},
		});

		expect(report.nativeSandbox).toEqual([
			expect.objectContaining({ host: "claude", state: "enabled" }),
			expect.objectContaining({ host: "cursor", state: "enabled" }),
			expect.objectContaining({ host: "codex", state: "enabled" }),
		]);
	});
});

test("non-git directory skips git ls-files safely and CLI exits 0 with valid JSON", async () => {
	const dir = await mkdtemp(join(tmpdir(), "hygiene-nongit-"));
	try {
		const report = await runHygieneAudit({
			cwd: dir,
			home: dir,
			env: { HOME: dir },
			inGit: false,
		});
		expect(report.secretRead.secretFiles).toEqual([]);
		expect(report.secretRead.uncoveredFiles).toEqual([]);
		expect(report.secretRead.missingHomeKeyDenies).toEqual([
			"~/.ssh/*",
			"~/.aws/*",
		]);

		const proc = Bun.spawn(
			["bun", join(import.meta.dir, "hygiene-audit.ts"), dir],
			{
				stdout: "pipe",
				stderr: "pipe",
				env: { ...process.env, HOME: dir },
			},
		);
		const stdout = await new Response(proc.stdout).text();
		expect(await proc.exited).toBe(0);
		const parsed = JSON.parse(stdout) as {
			secretRead: { secretFiles: string[] };
		};
		expect(parsed.secretRead.secretFiles).toEqual([]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
