import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_SUMMARY_PRELOAD_RELATIVE } from "./claude-settings";
import { storeHookBootstrapCommand } from "./cursor-store-hook";
import {
	type DoctorReport,
	agentSummaryDoctorCheck,
	doctorReadiness,
	formatDoctorReport,
	formatDoctorVerdict,
	legacyTokenMigrationDoctorCheck,
	mutationGuardDoctorCheck,
	remoteProviderDoctorChecks,
	runDoctor,
	sessionToolDoctorChecks,
	usageReadDoctorCheck,
	workItemDoctorCheck,
} from "./doctor";
import {
	defaultRuntimeManifest,
	overlayRuntimeManifest,
	parseRuntimeManifest,
} from "./runtime-manifest";

function report(partial: Pick<DoctorReport, "checks">): DoctorReport {
	return { checks: partial.checks, ...doctorReadiness(partial.checks) };
}

test("groups partial readiness without hiding the safe subset", () => {
	const output = formatDoctorReport(
		report({
			checks: [
				{
					category: "Ready now",
					name: "Runtime manifest",
					detail: "valid",
					required: true,
					ok: true,
				},
				{
					category: "Needs setup",
					name: "OpenSpec CLI",
					detail: "install OpenSpec before archive",
					required: false,
					ok: false,
				},
				{
					category: "Host limitation",
					name: "Mutation guard",
					detail: "mutating stages stay blocked",
					required: false,
					ok: false,
				},
				{
					category: "Human-owned",
					name: "Merge",
					detail: "requires explicit operator action",
					required: false,
					ok: true,
				},
			],
		}),
	);
	for (const heading of [
		"READY NOW",
		"NEEDS SETUP",
		"HOST LIMITATION",
		"HUMAN-OWNED",
	]) {
		expect(output).toContain(heading);
	}
	expect(output).toContain("Read-only lifecycle is available");
	expect(output).toContain("Mutating stages need a verified denial hook");
	expect(output).not.toContain("Read-only lifecycle is not ready");
});

test("doctor output contains remedies but no supplied secret", () => {
	const secret = "glpat-never-print-this";
	const output = formatDoctorReport(
		report({
			checks: [
				{
					category: "Needs setup",
					name: "GitLab credential",
					detail: "set GITLAB_TOKEN, GL_TOKEN_FILE, or ~/token",
					required: false,
					ok: false,
				},
			],
		}),
	);
	expect(output).toContain("GITLAB_TOKEN");
	expect(output).not.toContain(secret);
});

test("work-item diagnosis distinguishes confirmed and unavailable choices", () => {
	expect(
		workItemDoctorCheck({
			state: "ready",
			selection: {
				version: 1,
				provider: { id: "local-files", kind: "local-files" },
				confirmed: true,
			},
		}),
	).toMatchObject({
		category: "Ready now",
		detail: "local-files",
	});
	expect(
		workItemDoctorCheck({
			state: "unavailable",
			remedy: "configure jira or explicitly select another provider",
		}),
	).toMatchObject({
		category: "Needs setup",
		detail: "configure jira or explicitly select another provider",
	});
	expect(
		workItemDoctorCheck({
			state: "ready",
			selection: {
				version: 1,
				provider: { id: "jira", kind: "remote", settings: { project: "ABC" } },
				confirmed: true,
			},
		}),
	).toMatchObject({ category: "Ready now", detail: "jira (project=ABC)" });
});

test("partial session tools remain a setup item", () => {
	const checks = sessionToolDoctorChecks({
		families: [
			{
				provider: "jira",
				kind: "tracker",
				authenticated: true,
				capabilities: ["tracker.item"],
				operations: {
					read: {
						transport: "mcp",
						provider: "jira",
						capability: "tracker.item",
						operation: "read",
						tool: { server: "Atlassian", name: "getJiraIssue" },
						arguments: {},
					},
				},
				missingOperations: ["list", "create", "link", "note"],
			},
		],
	});
	expect(checks[0]).toMatchObject({
		ok: false,
		name: "Jira session tools",
	});
	expect(checks[0]?.detail).toContain("read");
	expect(checks[0]?.detail).toContain("still need");
});

test("complete session tools satisfy remote tracker diagnosis", () => {
	const operations = Object.fromEntries(
		["list", "read", "create", "link", "note"].map((operation) => [
			operation,
			{
				transport: "mcp" as const,
				provider: "jira",
				capability: "tracker.item" as const,
				operation,
				tool: { server: "Atlassian", name: operation },
				arguments: {},
			},
		]),
	);
	const route = {
		families: [
			{
				provider: "jira",
				kind: "tracker" as const,
				authenticated: true,
				capabilities: ["tracker.item" as const],
				operations,
				missingOperations: [],
			},
		],
	};
	expect(sessionToolDoctorChecks(route)[0]).toMatchObject({
		ok: true,
		name: "Jira session tools",
	});
	const remote = remoteProviderDoctorChecks(
		defaultRuntimeManifest(true),
		{},
		() => null,
		route,
	);
	expect(remote.map((check) => check.name)).not.toContain("Remote work items");
});

test("generic runtime does not demand a GitLab tool", () => {
	const checks = remoteProviderDoctorChecks(
		defaultRuntimeManifest(true),
		{},
		() => null,
	);
	expect(checks.map((check) => check.name).join("\n")).not.toMatch(
		/gitlab-forge|GitLab credential/,
	);
	expect(checks).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ name: "Forge and review", ok: false }),
			expect.objectContaining({ name: "Remote work items", ok: false }),
		]),
	);
});

test("GitHub runtime probes GitHub tools and credentials only", () => {
	const runtime = overlayRuntimeManifest(
		defaultRuntimeManifest(true),
		parseRuntimeManifest({
			version: 1,
			capabilities: {
				"forge.change": {
					available: true,
					mode: "adapter",
					invocation: "exec:/bin/github-forge",
					provider: "github",
				},
				"review.publish": {
					available: true,
					mode: "adapter",
					invocation: "exec:/bin/github-forge",
					provider: "github",
				},
				"tracker.item": {
					available: true,
					mode: "adapter",
					invocation: "exec:/bin/github-tracker",
					provider: "github",
				},
			},
		}),
	);
	const names = remoteProviderDoctorChecks(
		runtime,
		{ GITHUB_TOKEN: "ghp-not-printed" },
		(name) => (name.startsWith("github-") ? `/bin/${name}` : null),
	).map((check) => `${check.ok ? "ok" : "need"} ${check.name}`);
	expect(names).toContain("ok github-forge");
	expect(names).toContain("ok github-tracker");
	expect(names).toContain("ok GitHub credential");
	expect(names.join("\n")).not.toMatch(/gitlab|jira/i);
});

test("mixed GitHub forge and Jira tracker probes both", () => {
	const runtime = overlayRuntimeManifest(
		defaultRuntimeManifest(true),
		parseRuntimeManifest({
			version: 1,
			capabilities: {
				"forge.change": {
					available: true,
					mode: "adapter",
					invocation: "exec:/bin/github-forge",
					provider: "github",
				},
				"review.publish": {
					available: true,
					mode: "adapter",
					invocation: "exec:/bin/github-forge",
					provider: "github",
				},
				"tracker.item": {
					available: true,
					mode: "adapter",
					invocation: "exec:/bin/jira-tracker",
					provider: "jira",
				},
			},
		}),
	);
	const checks = remoteProviderDoctorChecks(
		runtime,
		{
			GITHUB_TOKEN: "secret-github",
			JIRA_SITE: "https://example.atlassian.net",
			JIRA_EMAIL: "ops@example.com",
			JIRA_API_TOKEN: "secret-jira",
		},
		(name) => `/bin/${name}`,
	);
	const output = formatDoctorReport(report({ checks }));
	expect(output).toContain("github-forge");
	expect(output).toContain("jira-tracker");
	expect(output).toContain("GitHub credential");
	expect(output).toContain("Jira credential");
	expect(output).not.toContain("gitlab-forge");
	expect(output).not.toContain("secret-github");
	expect(output).not.toContain("secret-jira");
});

test("an unpinned bun does not fail read-only readiness", () => {
	const checks: DoctorReport["checks"] = [
		{
			category: "Needs setup",
			name: "Bun runtime",
			detail:
				'curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.2"; found 1.3.14',
			required: false,
			ok: false,
		},
		{
			category: "Ready now",
			name: "Runtime dependencies",
			detail: "installed",
			required: true,
			ok: true,
		},
		{
			category: "Host limitation",
			name: "Mutation guard",
			detail: "mutating stages stay blocked",
			required: false,
			ok: false,
		},
	];
	expect(doctorReadiness(checks)).toMatchObject({
		readOnlyReady: true,
		fullLifecycleReady: false,
	});
	expect(formatDoctorVerdict(report({ checks }))).toContain(
		"Read-only lifecycle is available",
	);
});

test("unresolved formatting hides ready and human-owned rows", () => {
	const output = formatDoctorReport(
		report({
			checks: [
				{
					category: "Ready now",
					name: "Runtime manifest",
					detail: "valid",
					required: true,
					ok: true,
				},
				{
					category: "Needs setup",
					name: "Bun runtime",
					detail: "install Bun 1.4.2",
					required: false,
					ok: false,
				},
				{
					category: "Human-owned",
					name: "Merge",
					detail: "requires explicit operator action",
					required: false,
					ok: true,
				},
			],
		}),
		{ onlyUnresolved: true },
	);
	expect(output).toContain("NEEDS SETUP");
	expect(output).toContain("Bun runtime");
	expect(output).not.toContain("READY NOW");
	expect(output).not.toContain("HUMAN-OWNED");
});

test("agent status summaries are setup on Claude until the preload is live, and never a blocked stage", async () => {
	const root = await mkdtemp(join(tmpdir(), "doctor-summary-"));
	try {
		const factory = join(root, "factory");
		const settings = join(root, "settings.json");
		const preload = join(factory, AGENT_SUMMARY_PRELOAD_RELATIVE);
		await mkdir(join(factory, "host"), { recursive: true });
		const runtime = overlayRuntimeManifest(defaultRuntimeManifest(true), {
			version: 1,
			capabilities: {
				...defaultRuntimeManifest(true).capabilities,
				"mutation.guard": {
					available: true,
					mode: "native",
					enforcement: "enforced",
					invocation: "adapters/claude-code/settings.json",
				},
			},
		});
		const env = { CLAUDE_SETTINGS_FILE: settings };
		expect(
			await agentSummaryDoctorCheck({ factoryRoot: factory, runtime, env }),
		).toMatchObject({
			name: "Agent status summaries",
			category: "Needs setup",
			required: false,
			ok: false,
		});
		await writeFile(preload, "// hook\n");
		await writeFile(
			settings,
			JSON.stringify({ env: { BUN_OPTIONS: `--preload ${preload}` } }),
		);
		expect(
			await agentSummaryDoctorCheck({ factoryRoot: factory, runtime, env }),
		).toMatchObject({
			category: "Ready now",
			required: false,
			ok: true,
		});
		expect(
			await agentSummaryDoctorCheck({
				factoryRoot: factory,
				runtime: defaultRuntimeManifest(true),
				env,
			}),
		).toBeUndefined();
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("the Claude mutation guard is setup until both Bash and MCP entries are live", async () => {
	const root = await mkdtemp(join(tmpdir(), "doctor-guard-"));
	try {
		const factory = join(root, "factory");
		const settings = join(root, "settings.json");
		await mkdir(factory, { recursive: true });
		await writeFile(join(factory, ".mutation-guard-enforced"), "verified\n");
		const runtime = overlayRuntimeManifest(defaultRuntimeManifest(true), {
			version: 1,
			capabilities: {
				...defaultRuntimeManifest(true).capabilities,
				"mutation.guard": {
					available: true,
					mode: "native",
					enforcement: "enforced",
					invocation: "adapters/claude-code/settings.json",
				},
			},
		});
		const env = { CLAUDE_SETTINGS_FILE: settings };
		const command = `bun ${JSON.stringify(join(factory, "scripts", "commit-guard.ts"))}`;
		const entry = (matcher: string) => ({
			matcher,
			hooks: [{ type: "command", command }],
		});
		await writeFile(
			settings,
			JSON.stringify({ hooks: { PreToolUse: [entry("Bash")] } }),
		);
		expect(
			await mutationGuardDoctorCheck({ factoryRoot: factory, runtime, env }),
		).toMatchObject({ category: "Needs setup", ok: false });
		await writeFile(
			settings,
			JSON.stringify({
				hooks: {
					PreToolUse: [
						entry("Bash"),
						entry("mcp__.*"),
						entry("Edit|Write|MultiEdit|NotebookEdit"),
					],
				},
			}),
		);
		expect(
			await mutationGuardDoctorCheck({ factoryRoot: factory, runtime, env }),
		).toMatchObject({ category: "Ready now", ok: true });
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("the Codex mutation guard is setup until both Bash and MCP entries are live", async () => {
	const root = await mkdtemp(join(tmpdir(), "doctor-codex-guard-"));
	try {
		const factory = join(root, "factory");
		const codexHome = join(root, ".codex");
		const hooks = join(codexHome, "hooks.json");
		await mkdir(factory, { recursive: true });
		await mkdir(codexHome, { recursive: true });
		await writeFile(join(factory, ".mutation-guard-enforced"), "verified\n");
		const runtime = overlayRuntimeManifest(defaultRuntimeManifest(true), {
			version: 1,
			capabilities: {
				...defaultRuntimeManifest(true).capabilities,
				"mutation.guard": {
					available: true,
					mode: "native",
					enforcement: "enforced",
					invocation: "adapters/codex/hooks.json",
				},
			},
		});
		const env = { CODEX_HOME: codexHome };
		const command = `bun ${JSON.stringify(join(factory, "scripts", "commit-guard.ts"))} --protocol codex`;
		const entry = (matcher: string) => ({
			matcher,
			hooks: [{ type: "command", command }],
		});
		await writeFile(
			hooks,
			JSON.stringify({ hooks: { PreToolUse: [entry("Bash")] } }),
		);
		expect(
			await mutationGuardDoctorCheck({ factoryRoot: factory, runtime, env }),
		).toMatchObject({ category: "Needs setup", ok: false });
		await writeFile(
			hooks,
			JSON.stringify({
				hooks: {
					PreToolUse: [
						entry("Bash"),
						entry("mcp__.*"),
						entry("Edit|Write|apply_patch"),
					],
				},
			}),
		);
		expect(
			await mutationGuardDoctorCheck({ factoryRoot: factory, runtime, env }),
		).toMatchObject({ category: "Ready now", ok: true });
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

async function cursorStoreFixture(
	options: {
		sibling?: boolean;
		evidence?: boolean;
		enforcement?: "enforced" | "unenforced";
		script?: boolean;
	} = {},
) {
	const sibling = options.sibling ?? false;
	const root = await mkdtemp(join(tmpdir(), "doctor-store-guard-"));
	const store = join(root, "skills");
	const factory = join(sibling ? join(root, "skills-old") : store, "_factory");
	const hooks = join(root, "home", ".cursor", "hooks.json");
	await mkdir(factory, { recursive: true });
	await mkdir(join(root, "home", ".cursor"), { recursive: true });
	await mkdir(join(factory, "scripts"), { recursive: true });
	if (options.evidence !== false) {
		await writeFile(join(factory, ".mutation-guard-enforced"), "verified\n");
	}
	if (options.script !== false) {
		await writeFile(join(factory, "scripts", "cursor-store-hook.ts"), "\n");
	}
	const runtime = overlayRuntimeManifest(defaultRuntimeManifest(true), {
		version: 1,
		capabilities: {
			...defaultRuntimeManifest(true).capabilities,
			"mutation.guard": {
				available: true,
				mode: "native",
				enforcement: options.enforcement ?? "enforced",
				invocation: "adapters/cursor/hooks.json",
			},
		},
	});
	const env = { CURSOR_AGENT_STORE: store, CURSOR_HOOKS_FILE: hooks };
	return { root, factory, hooks, runtime, env };
}

test("a mounted store with enforced evidence and no local hook file fails closed with the exact bootstrap command", async () => {
	const { root, factory, hooks, runtime, env } = await cursorStoreFixture();
	try {
		const check = await mutationGuardDoctorCheck({
			factoryRoot: factory,
			runtime,
			env,
		});
		expect(check).toMatchObject({
			name: "Mutation guard",
			category: "Needs setup",
			ok: false,
		});
		expect(check.detail).toContain(storeHookBootstrapCommand(factory, hooks));
		expect(check.detail).toContain(
			`bun "${factory}/scripts/cursor-store-hook.ts" bootstrap "${factory}" --hooks-file "${hooks}"`,
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("a mounted store with stale local hook entries fails closed with the exact bootstrap command", async () => {
	const { root, factory, hooks, runtime, env } = await cursorStoreFixture();
	try {
		const stale = {
			command: `bun ${JSON.stringify("/old/_factory/scripts/commit-guard.ts")} --protocol cursor`,
			failClosed: true,
		};
		await writeFile(
			hooks,
			JSON.stringify({
				version: 1,
				hooks: {
					beforeShellExecution: [stale],
					beforeMCPExecution: [stale],
					preToolUse: [stale],
				},
			}),
		);
		const check = await mutationGuardDoctorCheck({
			factoryRoot: factory,
			runtime,
			env,
		});
		expect(check).toMatchObject({ category: "Needs setup", ok: false });
		expect(check.detail).toContain(storeHookBootstrapCommand(factory, hooks));
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("a mounted store with a store guard entry that is not fail closed fails closed with the exact bootstrap command", async () => {
	const { root, factory, hooks, runtime, env } = await cursorStoreFixture();
	try {
		const open = {
			command: `bun ${JSON.stringify(join(factory, "scripts", "commit-guard.ts"))} --protocol cursor`,
			failClosed: false,
		};
		await writeFile(
			hooks,
			JSON.stringify({
				version: 1,
				hooks: {
					beforeShellExecution: [open],
					beforeMCPExecution: [open],
					preToolUse: [open],
				},
			}),
		);
		const check = await mutationGuardDoctorCheck({
			factoryRoot: factory,
			runtime,
			env,
		});
		expect(check).toMatchObject({ category: "Needs setup", ok: false });
		expect(check.detail).toContain(storeHookBootstrapCommand(factory, hooks));
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("a mounted store keeps the generic remedy unless the guard evidence is enforced and the bootstrap script is present", async () => {
	const variants = [
		{ evidence: false },
		{ enforcement: "unenforced" as const },
		{ script: false },
	];
	for (const variant of variants) {
		const { root, factory, runtime, env } = await cursorStoreFixture(variant);
		try {
			const check = await mutationGuardDoctorCheck({
				factoryRoot: factory,
				runtime,
				env,
			});
			expect(check, JSON.stringify(variant)).toMatchObject({
				category: "Needs setup",
				ok: false,
			});
			expect(check.detail).toContain("rerun the Cursor adapter");
			expect(check.detail).not.toContain("cursor-store-hook");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	}
});

test("an empty CURSOR_HOOKS_FILE counts as unset and adds no hook file flag to the command", async () => {
	const { root, factory, runtime, env } = await cursorStoreFixture();
	try {
		const check = await mutationGuardDoctorCheck({
			factoryRoot: factory,
			runtime,
			env: { ...env, CURSOR_HOOKS_FILE: "" },
		});
		expect(check.detail).toContain(storeHookBootstrapCommand(factory));
		expect(check.detail).not.toContain("--hooks-file");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("a factory root outside the mounted store keeps the generic adapter remedy", async () => {
	const { root, factory, runtime, env } = await cursorStoreFixture({
		sibling: true,
	});
	try {
		const check = await mutationGuardDoctorCheck({
			factoryRoot: factory,
			runtime,
			env,
		});
		expect(check).toMatchObject({ category: "Needs setup", ok: false });
		expect(check.detail).toContain("rerun the Cursor adapter");
		expect(check.detail).not.toContain("cursor-store-hook");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("an empty CURSOR_HOOKS_FILE makes doctor read the home hook file", async () => {
	const { root, factory, runtime, env } = await cursorStoreFixture();
	try {
		const home = join(root, "fake-home");
		await mkdir(join(home, ".cursor"), { recursive: true });
		const command = `bun ${JSON.stringify(join(factory, "scripts", "commit-guard.ts"))} --protocol cursor`;
		const entry = [{ command, failClosed: true }];
		await writeFile(
			join(home, ".cursor", "hooks.json"),
			JSON.stringify({
				version: 1,
				hooks: {
					beforeShellExecution: entry,
					beforeMCPExecution: entry,
					preToolUse: entry,
				},
			}),
		);
		const program = `
			import { mutationGuardDoctorCheck } from ${JSON.stringify(join(import.meta.dir, "doctor.ts"))};
			const input = JSON.parse(process.env.CHECK_INPUT ?? "{}");
			console.log(JSON.stringify(await mutationGuardDoctorCheck(input)));
		`;
		const proc = Bun.spawn(["bun", "-e", program], {
			stdout: "pipe",
			stderr: "pipe",
			env: {
				...process.env,
				HOME: home,
				CHECK_INPUT: JSON.stringify({
					factoryRoot: factory,
					runtime,
					env: { ...env, CURSOR_HOOKS_FILE: "" },
				}),
			},
		});
		const stdout = await new Response(proc.stdout).text();
		await proc.exited;
		expect(JSON.parse(stdout)).toMatchObject({
			category: "Ready now",
			ok: true,
		});
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("usage.read doctor check reports ready when store is readable and non-blocking setup when missing", async () => {
	const root = await mkdtemp(join(tmpdir(), "doctor-usage-read-"));
	try {
		const factory = join(root, "factory");
		await mkdir(join(factory, "scripts"), { recursive: true });
		await writeFile(
			join(factory, "scripts", "host-usage-reader.ts"),
			"// stub\n",
		);
		const runtime = overlayRuntimeManifest(
			defaultRuntimeManifest(true),
			parseRuntimeManifest({
				version: 1,
				adapter: "claude-code",
				capabilities: {
					"usage.read": {
						available: true,
						mode: "native",
						invocation: "scripts/host-usage-reader.ts",
					},
				},
			}),
		);

		const missingCheck = await usageReadDoctorCheck({
			factoryRoot: factory,
			runtime,
			env: { CLAUDE_CONFIG_DIR: join(root, "does-not-exist") },
			home: root,
		});
		expect(missingCheck).toMatchObject({
			category: "Needs setup",
			name: "Host usage telemetry",
			required: false,
			ok: false,
		});
		const readiness = doctorReadiness([
			{
				category: "Ready now",
				name: "Runtime manifest",
				detail: "valid",
				required: true,
				ok: true,
			},
			{
				category: "Ready now",
				name: "Mutation guard",
				detail: "verified",
				required: false,
				ok: true,
			},
			missingCheck as NonNullable<typeof missingCheck>,
		]);
		expect(readiness.readOnlyReady).toBe(true);
		expect(readiness.fullLifecycleReady).toBe(true);

		const claudeDir = join(root, ".claude");
		await mkdir(claudeDir, { recursive: true });
		const readyCheck = await usageReadDoctorCheck({
			factoryRoot: factory,
			runtime,
			env: { CLAUDE_CONFIG_DIR: claudeDir },
			home: root,
		});
		expect(readyCheck).toMatchObject({
			category: "Ready now",
			name: "Host usage telemetry",
			required: false,
			ok: true,
		});
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

async function doctorSandbox(packageManager = "bun@1.4.2") {
	const root = await mkdtemp(join(tmpdir(), "doctor-semver-"));
	const home = join(root, "home");
	const factory = join(root, "factory");
	const repo = join(root, "repo");
	const packRoot = join(import.meta.dir, "..", "..");
	await mkdir(home, { recursive: true });
	await mkdir(join(factory, "node_modules", "zod"), { recursive: true });
	await mkdir(join(root, "skills", "delivery"), { recursive: true });
	await mkdir(repo, { recursive: true });
	await writeFile(
		join(factory, "package.json"),
		JSON.stringify({ name: "test", packageManager }),
	);
	await writeFile(
		join(factory, "model-catalogue.json"),
		await Bun.file(join(packRoot, "factory", "model-catalogue.json")).text(),
	);
	for (const name of ["SDLC-CONSTITUTION.md", "sdlc-constitution.json"]) {
		await writeFile(
			join(root, "skills", "delivery", name),
			await Bun.file(join(packRoot, "skills", "delivery", name)).text(),
		);
	}
	await writeFile(join(factory, ".mutation-guard-enforced"), "verified\n");
	const runtime = overlayRuntimeManifest(
		defaultRuntimeManifest(true),
		parseRuntimeManifest({
			version: 1,
			capabilities: {
				"mutation.guard": {
					available: true,
					mode: "native",
					enforcement: "enforced",
					invocation: "verified-hook",
				},
			},
		}),
	);
	await writeFile(
		join(factory, "runtime-manifest.json"),
		JSON.stringify(runtime),
	);
	expect(await Bun.spawn(["git", "init", "-q", repo]).exited).toBe(0);
	return { root, home, factory, repo };
}

test("newer compatible minor or patch Bun version passes doctor as Ready without blocking fullLifecycleReady", async () => {
	const box = await doctorSandbox("bun@1.4.2");
	try {
		for (const found of ["1.4.5", "1.6.0"]) {
			const result = await runDoctor({
				factoryRoot: box.factory,
				cwd: box.repo,
				env: { HOME: box.home, PATH: "/usr/bin:/bin" },
				home: box.home,
				interactive: true,
				which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
				runningBunPath: "/usr/bin/bun",
				bunVersion: found,
			});
			const bunCheck = result.checks.find((c) => c.name === "Bun runtime");
			expect(bunCheck).toMatchObject({
				category: "Ready now",
				ok: true,
			});
			expect(bunCheck?.detail).toContain(found);
			expect(result.fullLifecycleReady).toBe(true);
		}
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("older or next-major Bun version fails closed in doctor as Needs setup with the exact install command", async () => {
	const box = await doctorSandbox("bun@1.4.2");
	try {
		for (const found of ["1.4.1", "2.0.0"]) {
			const result = await runDoctor({
				factoryRoot: box.factory,
				cwd: box.repo,
				env: { HOME: box.home, PATH: "/usr/bin:/bin" },
				home: box.home,
				interactive: true,
				which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
				runningBunPath: "/usr/bin/bun",
				bunVersion: found,
			});
			const bunCheck = result.checks.find((c) => c.name === "Bun runtime");
			expect(bunCheck).toMatchObject({
				category: "Needs setup",
				ok: false,
			});
			expect(bunCheck?.detail).toContain(
				'curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.2"',
			);
			expect(result.fullLifecycleReady).toBe(false);
		}
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("doctor emits a non-secret migration notice when legacy ~/token exists", async () => {
	const box = await doctorSandbox("bun@1.4.2");
	const secret = "glpat-super-secret-legacy-value";
	try {
		expect(legacyTokenMigrationDoctorCheck(box.home)).toBeNull();
		await writeFile(join(box.home, "token"), `${secret}\n`);
		const direct = legacyTokenMigrationDoctorCheck(box.home);
		expect(direct).toMatchObject({
			category: "Needs setup",
			name: "Legacy token file",
			ok: false,
			required: false,
		});
		expect(direct?.detail).toContain("~/github-token");
		expect(direct?.detail).toContain("~/gitlab-token");
		expect(direct?.detail).not.toContain(secret);

		const result = await runDoctor({
			factoryRoot: box.factory,
			cwd: box.repo,
			env: { HOME: box.home, PATH: "/usr/bin:/bin" },
			home: box.home,
			interactive: true,
			which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
			runningBunPath: "/usr/bin/bun",
		});
		const output = formatDoctorReport(result);
		expect(output).toContain("Legacy token file");
		expect(output).toContain("~/github-token");
		expect(output).toContain("~/gitlab-token");
		expect(output).not.toContain(secret);
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("doctor probes a persisted third-party v2 provider manifest with allOf/anyOf credentials without leaking secrets", async () => {
	const box = await doctorSandbox("bun@1.4.2");
	const secret = "acme-secret-never-echo";
	try {
		const providersDir = join(box.factory, "providers");
		await mkdir(providersDir, { recursive: true });
		await writeFile(
			join(providersDir, "acme.json"),
			JSON.stringify({
				name: "acme",
				displayName: "Acme",
				version: 2,
				kind: "tracker",
				capabilities: ["tracker.item"],
				executables: { "tracker.item": "acme-tracker" },
				credentials: {
					allOf: [{ env: ["ACME_SITE"] }],
					anyOf: [
						{ env: ["ACME_TOKEN"] },
						{ fileEnv: "ACME_TOKEN_FILE" },
						{ homeFile: "acme-token" },
					],
				},
				requiredSettings: ["workspace"],
			}),
		);
		const runtime = overlayRuntimeManifest(
			defaultRuntimeManifest(true),
			parseRuntimeManifest({
				version: 1,
				capabilities: {
					"tracker.item": {
						available: true,
						mode: "adapter",
						invocation: "exec:/bin/acme-tracker",
						provider: "acme",
					},
				},
			}),
		);
		await writeFile(
			join(box.factory, "runtime-manifest.json"),
			JSON.stringify(runtime, null, 2),
		);

		const tokenFile = join(box.home, "custom-acme-token");
		await writeFile(tokenFile, `${secret}\n`);

		const missingSite = await runDoctor({
			factoryRoot: box.factory,
			cwd: box.repo,
			env: { HOME: box.home, ACME_TOKEN_FILE: tokenFile },
			home: box.home,
			interactive: true,
			which: (name) =>
				name === "bun" || name === "acme-tracker" ? `/bin/${name}` : null,
			runningBunPath: "/bin/bun",
		});
		const missingOutput = formatDoctorReport(missingSite);
		expect(missingOutput).toContain("acme-tracker");
		expect(missingOutput).toContain("Acme credential");
		expect(missingOutput).toContain("ACME_SITE");
		expect(missingOutput).not.toContain(secret);

		const readyReport = await runDoctor({
			factoryRoot: box.factory,
			cwd: box.repo,
			env: {
				HOME: box.home,
				ACME_SITE: "https://acme.example.test",
				ACME_TOKEN_FILE: tokenFile,
			},
			home: box.home,
			interactive: true,
			which: (name) =>
				name === "bun" || name === "acme-tracker" ? `/bin/${name}` : null,
			runningBunPath: "/bin/bun",
		});
		const credCheck = readyReport.checks.find(
			(check) => check.name === "Acme credential",
		);
		expect(credCheck).toMatchObject({ ok: true, category: "Ready now" });
		expect(formatDoctorReport(readyReport)).not.toContain(secret);
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("runDoctor reports advisory hygiene gaps for broad allow rules, disabled native sandboxes, uncovered canary .env, and remote sessions without blocking readiness or leaking secrets", async () => {
	const box = await doctorSandbox("bun@1.4.2");
	const canary = "CANARY_SUPER_SECRET_12345";
	const envSecret = "CLAUDE_API_CANARY_67890";
	try {
		const claudeSettings = join(box.root, "claude-settings.json");
		const cursorSettings = join(box.root, "cursor-settings.json");
		const codexConfig = join(box.root, "codex-config.toml");

		await writeFile(
			claudeSettings,
			JSON.stringify({
				env: { ANTHROPIC_API_KEY: envSecret },
				sandbox: { enabled: false },
				permissions: {
					allow: ["Bash(git push *)", "Bash(rm *)", "Bash(curl *)", "Bash(*)"],
					deny: [],
				},
			}),
		);
		await writeFile(
			cursorSettings,
			JSON.stringify({
				sandbox: { enabled: false },
				permissions: { allow: ["Shell(sudo *)"] },
			}),
		);
		await writeFile(
			codexConfig,
			['approval_policy = "never"', 'sandbox_mode = "danger-full-access"'].join(
				"\n",
			),
		);
		await writeFile(join(box.repo, ".gitignore"), ".env\n.env.*\n");
		await writeFile(join(box.repo, ".env"), `SECRET=${canary}\n`);
		await writeFile(join(box.repo, ".env.example"), "SECRET=placeholder\n");

		const result = await runDoctor({
			factoryRoot: box.factory,
			cwd: box.repo,
			env: {
				HOME: box.home,
				PATH: "/usr/bin:/bin",
				CLAUDE_SETTINGS_FILE: claudeSettings,
				CURSOR_SETTINGS_FILE: cursorSettings,
				CODEX_CONFIG_FILE: codexConfig,
				CURSOR_CLOUD_AGENT: "1",
			},
			home: box.home,
			interactive: true,
			which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
			runningBunPath: "/usr/bin/bun",
			bunVersion: "1.4.2",
		});

		expect(result.readOnlyReady).toBe(true);
		expect(result.fullLifecycleReady).toBe(true);

		const allowCheck = result.checks.find(
			(check) => check.name === "Host allow-rule hygiene",
		);
		const sandboxCheck = result.checks.find(
			(check) => check.name === "Host native OS sandbox",
		);
		const secretCheck = result.checks.find(
			(check) => check.name === "Secret-file read-deny hygiene",
		);
		const remoteCheck = result.checks.find(
			(check) => check.name === "Remote session hook coverage",
		);

		expect(allowCheck).toMatchObject({
			category: "Needs setup",
			required: false,
			ok: false,
		});
		expect(allowCheck?.detail).toContain("Bash(git push *)");
		expect(sandboxCheck).toMatchObject({
			category: "Needs setup",
			required: false,
			ok: false,
		});
		expect(sandboxCheck?.detail).toContain("sandbox-run.ts");
		expect(secretCheck).toMatchObject({
			category: "Needs setup",
			required: false,
			ok: false,
		});
		expect(secretCheck?.detail).toContain(".env");
		expect(secretCheck?.detail).not.toContain(".env.example");
		expect(remoteCheck).toMatchObject({
			category: "Needs setup",
			required: false,
			ok: false,
		});
		expect(remoteCheck?.detail).toContain("CURSOR_CLOUD_AGENT");
		expect(remoteCheck?.detail).toContain("branch protection");
		expect(remoteCheck?.detail).toContain("CODEOWNERS");

		const rendered = formatDoctorReport(result);
		expect(rendered).toContain("Full lifecycle is ready");
		expect(rendered).not.toContain(canary);
		expect(rendered).not.toContain(envSecret);

		// Verify covered .env and enabled native sandbox report Ready now.
		await writeFile(
			claudeSettings,
			JSON.stringify({
				sandbox: { enabled: true },
				permissions: {
					allow: ["Bash(git status)"],
					deny: ["Read(.env*)", "Read(~/.ssh/*)", "Read(~/.aws/*)"],
				},
			}),
		);
		const clean = await runDoctor({
			factoryRoot: box.factory,
			cwd: box.repo,
			env: {
				HOME: box.home,
				PATH: "/usr/bin:/bin",
				CLAUDE_SETTINGS_FILE: claudeSettings,
			},
			home: box.home,
			interactive: true,
			which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
			runningBunPath: "/usr/bin/bun",
			bunVersion: "1.4.2",
		});
		expect(
			clean.checks.find((c) => c.name === "Host allow-rule hygiene"),
		).toMatchObject({ category: "Ready now", ok: true });
		expect(
			clean.checks.find((c) => c.name === "Host native OS sandbox"),
		).toMatchObject({ category: "Ready now", ok: true });
		expect(
			clean.checks.find((c) => c.name === "Secret-file read-deny hygiene"),
		).toMatchObject({ category: "Ready now", ok: true });
		expect(
			clean.checks.find((c) => c.name === "Remote session hook coverage"),
		).toMatchObject({ category: "Ready now", ok: true });
		expect(formatDoctorReport(clean)).not.toContain(canary);
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("runDoctor reports advisory CODEOWNERS coverage and default-branch protection without blocking readiness", async () => {
	const box = await doctorSandbox("bun@1.4.2");
	try {
		// Missing CODEOWNERS and scope-restricted branch protection stay advisory.
		const advisory = await runDoctor({
			factoryRoot: box.factory,
			cwd: box.repo,
			env: { HOME: box.home, PATH: "/usr/bin:/bin" },
			home: box.home,
			interactive: true,
			which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
			runningBunPath: "/usr/bin/bun",
			bunVersion: "1.4.2",
			branchProtection: {
				version: 1,
				provider: "gitlab",
				branch: "main",
				accessible: false,
				protected: false,
				directPushRestricted: null,
				forcePushBlocked: null,
				requiresReview: null,
				requiresChecks: null,
				note: "GitLab token scope lacks permission to read protected branch rules (HTTP 403).",
			},
		});
		expect(advisory.readOnlyReady).toBe(true);
		expect(advisory.fullLifecycleReady).toBe(true);
		expect(
			advisory.checks.find((c) => c.name === "CODEOWNERS coverage"),
		).toMatchObject({
			category: "Needs setup",
			required: false,
			ok: false,
		});
		const bpAdvisory = advisory.checks.find(
			(c) => c.name === "Default-branch protection",
		);
		expect(bpAdvisory).toMatchObject({
			category: "Needs setup",
			required: false,
			ok: false,
		});
		expect(bpAdvisory?.detail).toContain("HTTP 403");

		// Complete CODEOWNERS and fully protected default branch report Ready now.
		await mkdir(join(box.repo, ".github"), { recursive: true });
		await writeFile(
			join(box.repo, ".github", "CODEOWNERS"),
			[
				"/.delivery/ @platform",
				"/.github/workflows/ @platform",
				"/.gitlab-ci.yml @platform",
				"/.claude/ @platform",
				"/.cursor/ @platform",
				"/.codex/ @platform",
				"/REVIEW.md @platform",
				"/scripts/ @platform",
			].join("\n"),
		);
		const healthy = await runDoctor({
			factoryRoot: box.factory,
			cwd: box.repo,
			env: { HOME: box.home, PATH: "/usr/bin:/bin" },
			home: box.home,
			interactive: true,
			which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
			runningBunPath: "/usr/bin/bun",
			bunVersion: "1.4.2",
			branchProtection: {
				version: 1,
				provider: "github",
				branch: "main",
				accessible: true,
				protected: true,
				directPushRestricted: true,
				forcePushBlocked: true,
				requiresReview: true,
				requiresChecks: true,
			},
		});
		expect(
			healthy.checks.find((c) => c.name === "CODEOWNERS coverage"),
		).toMatchObject({
			category: "Ready now",
			required: false,
			ok: true,
		});
		expect(
			healthy.checks.find((c) => c.name === "Default-branch protection"),
		).toMatchObject({
			category: "Ready now",
			required: false,
			ok: true,
		});
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});
