import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	bunOptionsWithPreload,
	claudeSettingsCarryPreload,
	claudeSettingsContainGuard,
	claudeSettingsContainStopHook,
	claudeStopHookCommand,
	installClaudeMutationHook,
	mergeClaudeAgentSummaryPreload,
	mergeClaudeMutationHook,
	mergeClaudeStopHook,
	removeClaudeAgentSummaryPreload,
} from "./claude-settings";

test("merges the mutation hook without replacing unrelated settings", () => {
	const command = 'bun "/skills/_factory/scripts/commit-guard.ts"';
	const merged = mergeClaudeMutationHook(
		{
			theme: "dark",
			hooks: {
				PreToolUse: [
					{
						matcher: "Bash",
						hooks: [{ type: "command", command: "existing-guard" }],
					},
				],
			},
		},
		command,
	);
	expect(merged.theme).toBe("dark");
	expect(JSON.stringify(merged)).toContain("existing-guard");
	const hooks =
		(
			merged.hooks as {
				PreToolUse: Array<{
					matcher: string;
					hooks: Array<{ type: string; command: string }>;
				}>;
			}
		).PreToolUse[0]?.hooks ?? [];
	expect(hooks).toContainEqual({ type: "command", command });
	expect(
		JSON.stringify(mergeClaudeMutationHook(merged, command)).match(
			/commit-guard\.ts/g,
		),
	).toHaveLength(3);
});

test("installs atomically, backs up, and records verified evidence", async () => {
	const root = await mkdtemp(join(tmpdir(), "claude-settings-"));
	try {
		const settings = join(root, ".claude", "settings.json");
		const factory = join(root, "skills", "_factory");
		const evidence = join(factory, ".mutation-guard-enforced");
		await mkdir(join(root, ".claude"), { recursive: true });
		await mkdir(factory, { recursive: true });
		await writeFile(settings, '{"theme":"dark"}\n');
		await installClaudeMutationHook(settings, factory, evidence);
		expect(await readFile(`${settings}.delivery-backup`, "utf8")).toBe(
			'{"theme":"dark"}\n',
		);
		expect(await readFile(settings, "utf8")).toContain("commit-guard.ts");
		expect(await readFile(evidence, "utf8")).toBe("verified\n");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("malformed settings fail without changing the original", async () => {
	const root = await mkdtemp(join(tmpdir(), "claude-settings-bad-"));
	try {
		const settings = join(root, "settings.json");
		const original = '{"hooks":{"PreToolUse":{}}}';
		await writeFile(settings, original);
		await expect(
			installClaudeMutationHook(
				settings,
				join(root, "factory"),
				join(root, "evidence"),
			),
		).rejects.toThrow(/PreToolUse must be an array/);
		expect(await readFile(settings, "utf8")).toBe(original);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("preload merge keeps other env and existing BUN_OPTIONS flags", () => {
	const path = "/skills/_factory/host/no-agent-summary.js";
	const merged = mergeClaudeAgentSummaryPreload(
		{
			theme: "dark",
			env: { ANTHROPIC_API_KEY: "kept", BUN_OPTIONS: "--smol" },
		},
		path,
	);
	expect(merged.theme).toBe("dark");
	expect(merged.env).toEqual({
		ANTHROPIC_API_KEY: "kept",
		BUN_OPTIONS: `--smol --preload ${path}`,
	});
	expect(
		mergeClaudeAgentSummaryPreload(merged, path).env as { BUN_OPTIONS: string },
	).toMatchObject({ BUN_OPTIONS: `--smol --preload ${path}` });
	expect(() => bunOptionsWithPreload("", "relative.js")).toThrow(
		/absolute file path/,
	);
	expect(claudeSettingsCarryPreload(merged, path)).toBe(true);
	expect(claudeSettingsCarryPreload(merged, "/other.js")).toBe(false);
});

test("install writes the preload into settings env", async () => {
	const root = await mkdtemp(join(tmpdir(), "claude-settings-preload-"));
	try {
		const settings = join(root, "settings.json");
		const factory = join(root, "factory");
		const evidence = join(factory, ".mutation-guard-enforced");
		const preload = join(factory, "host", "no-agent-summary.js");
		await mkdir(join(factory, "host"), { recursive: true });
		await writeFile(preload, "// hook\n");
		await writeFile(settings, '{"env":{"KEEP":"yes"}}\n');
		await installClaudeMutationHook(settings, factory, evidence, preload);
		const persisted = JSON.parse(await readFile(settings, "utf8")) as {
			env: { KEEP: string; BUN_OPTIONS: string };
		};
		expect(persisted.env.KEEP).toBe("yes");
		expect(persisted.env.BUN_OPTIONS).toBe(`--preload ${preload}`);
		expect(await readFile(settings, "utf8")).toContain("commit-guard.ts");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("the vendored preload only installs inside Claude Code's compiled image", () => {
	const source = readFileSync(
		join(
			import.meta.dir,
			"..",
			"..",
			"adapters",
			"claude-code",
			"no-agent-summary.js",
		),
		"utf8",
	);
	expect(source).toContain('Bun.main.startsWith("/$bunfs/")');
	expect(source).toContain("if (IN_COMPILED_BUN) install();");
	expect(source).toContain("[AgentSummary] Timer fired");
	expect(source).toContain("agent_summary");
	expect(source).toMatch(/SPDX-License-Identifier: MIT/);
});

test("the mutation hook also guards MCP tool calls, idempotently", () => {
	const command = 'bun "/skills/_factory/scripts/commit-guard.ts"';
	const merged = mergeClaudeMutationHook({}, command);
	const entries = (
		merged.hooks as {
			PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }>;
		}
	).PreToolUse;
	expect(entries.map((entry) => entry.matcher)).toEqual([
		"Bash",
		"mcp__.*",
		"Edit|Write|MultiEdit|NotebookEdit",
	]);
	for (const entry of entries) {
		expect(entry.hooks.map((hook) => hook.command)).toEqual([command]);
	}
	expect(mergeClaudeMutationHook(merged, command)).toEqual(merged);
});

test("the shipped Claude template guards Bash and MCP tool calls", () => {
	const template = JSON.parse(
		readFileSync(
			join(
				import.meta.dir,
				"..",
				"..",
				"adapters",
				"claude-code",
				"settings.json",
			),
			"utf8",
		),
	) as { hooks: { PreToolUse: Array<{ matcher: string }> } };
	expect(template.hooks.PreToolUse.map((entry) => entry.matcher)).toEqual([
		"Bash",
		"mcp__.*",
		"Edit|Write|MultiEdit|NotebookEdit",
	]);
});

test("preload paths with spaces are escaped and idempotent", () => {
	const path = "/home/a b/_factory/host/no-agent-summary.js";
	const options = bunOptionsWithPreload("--smol", path);
	expect(options).toBe(
		"--smol --preload /home/a\\ b/_factory/host/no-agent-summary.js",
	);
	expect(bunOptionsWithPreload(options, path)).toBe(options);
	const settings = mergeClaudeAgentSummaryPreload({}, path);
	expect(claudeSettingsCarryPreload(settings, path)).toBe(true);
	expect(
		claudeSettingsCarryPreload(
			{ env: { BUN_OPTIONS: "--preload /home/a" } },
			path,
		),
	).toBe(false);
});

test("bun runs a preload whose path contains a space", async () => {
	const root = await mkdtemp(join(tmpdir(), "claude settings preload "));
	try {
		const preload = join(root, "host dir", "preload.ts");
		const main = join(root, "main.ts");
		await mkdir(join(root, "host dir"), { recursive: true });
		await writeFile(preload, 'console.log("PRELOAD_RAN");\n');
		await writeFile(main, 'console.log("MAIN_RAN");\n');
		const result = Bun.spawnSync([process.execPath, main], {
			cwd: root,
			env: {
				...process.env,
				BUN_OPTIONS: bunOptionsWithPreload(undefined, preload),
			},
		});
		expect(result.exitCode).toBe(0);
		expect(result.stdout.toString()).toBe("PRELOAD_RAN\nMAIN_RAN\n");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("verification requires the guard on both Bash and MCP matchers", async () => {
	const factory = "/skills/_factory";
	const command = `bun ${JSON.stringify(join(factory, "scripts", "commit-guard.ts"))}`;
	const bashOnly = {
		hooks: {
			PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command }] }],
		},
	};
	expect(claudeSettingsContainGuard(bashOnly, factory)).toBe(false);
	expect(
		claudeSettingsContainGuard(
			mergeClaudeMutationHook(bashOnly, command),
			factory,
		),
	).toBe(true);
	expect(claudeSettingsContainGuard({ note: command }, factory)).toBe(false);

	const root = await mkdtemp(join(tmpdir(), "claude-settings-upgrade-"));
	try {
		const settings = join(root, "settings.json");
		const realFactory = join(root, "factory");
		const realCommand = `bun ${JSON.stringify(join(realFactory, "scripts", "commit-guard.ts"))}`;
		await writeFile(
			settings,
			JSON.stringify({
				hooks: {
					PreToolUse: [
						{
							matcher: "Bash",
							hooks: [{ type: "command", command: realCommand }],
						},
					],
				},
			}),
		);
		await installClaudeMutationHook(
			settings,
			realFactory,
			join(root, "evidence"),
		);
		const persisted = JSON.parse(await readFile(settings, "utf8")) as unknown;
		expect(claudeSettingsContainGuard(persisted, realFactory)).toBe(true);
		expect(JSON.stringify(persisted).match(/commit-guard\.ts/g)).toHaveLength(
			3,
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("upgrading an unescaped preload with spaces leaves a working BUN_OPTIONS", async () => {
	const root = await mkdtemp(join(tmpdir(), "claude settings upgrade "));
	try {
		const preload = join(root, "host dir", "no-agent-summary.ts");
		const main = join(root, "main.ts");
		await mkdir(join(root, "host dir"), { recursive: true });
		await writeFile(preload, 'console.log("PRELOAD_RAN");\n');
		await writeFile(main, 'console.log("MAIN_RAN");\n');
		const legacy = `--smol --preload ${preload}`;
		expect(
			claudeSettingsCarryPreload({ env: { BUN_OPTIONS: legacy } }, preload),
		).toBe(false);
		const options = bunOptionsWithPreload(legacy, preload);
		expect(options).toBe(`--smol ${bunOptionsWithPreload(undefined, preload)}`);
		expect(bunOptionsWithPreload(options, preload)).toBe(options);
		expect(
			bunOptionsWithPreload(`--preload "${preload}" --smol`, preload),
		).toBe(`--smol ${bunOptionsWithPreload(undefined, preload)}`);
		expect(
			claudeSettingsCarryPreload({ env: { BUN_OPTIONS: options } }, preload),
		).toBe(true);
		const result = Bun.spawnSync([process.execPath, main], {
			cwd: root,
			env: { ...process.env, BUN_OPTIONS: options },
		});
		expect(result.exitCode).toBe(0);
		expect(result.stdout.toString()).toBe("PRELOAD_RAN\nMAIN_RAN\n");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("removes the agent-summary preload in every written form and keeps other options", () => {
	const script = "/skills/_factory/host/no-agent-summary.js";
	const spaced = "/my skills/_factory/host/no-agent-summary.js";
	const forms: Array<[string, string, string | undefined]> = [
		[script, `--preload ${script}`, undefined],
		[script, `--preload "${script}"`, undefined],
		[script, `--smol --preload ${script} --inspect`, "--smol --inspect"],
		[spaced, `--preload ${spaced.replace(" ", "\\ ")} --smol`, "--smol"],
	];
	for (const [path, options, expected] of forms) {
		const result = removeClaudeAgentSummaryPreload(
			{ theme: "dark", env: { BUN_OPTIONS: options, KEEP: "1" } },
			path,
		);
		expect(result.changed).toBe(true);
		expect(result.settings.theme).toBe("dark");
		const env = result.settings.env as Record<string, string>;
		expect(env.KEEP).toBe("1");
		expect(env.BUN_OPTIONS).toBe(expected);
	}
});

test("drops an env block that held only the preload and leaves unrelated settings unchanged", () => {
	const script = "/skills/_factory/host/no-agent-summary.js";
	const only = removeClaudeAgentSummaryPreload(
		{ theme: "dark", env: { BUN_OPTIONS: `--preload ${script}` } },
		script,
	);
	expect(only).toEqual({ settings: { theme: "dark" }, changed: true });

	const other = removeClaudeAgentSummaryPreload(
		{ env: { BUN_OPTIONS: "--preload /elsewhere/other.js" } },
		script,
	);
	expect(other.changed).toBe(false);
	expect(removeClaudeAgentSummaryPreload({}, script).changed).toBe(false);
	expect(
		removeClaudeAgentSummaryPreload({ env: { BUN_OPTIONS: 3 } }, script)
			.changed,
	).toBe(false);
});

test("merges the stop-verification hook idempotently without disturbing PreToolUse or unrelated Stop hooks", () => {
	const factory = "/skills/_factory";
	const command = claudeStopHookCommand(factory);
	const merged = mergeClaudeStopHook(
		{
			hooks: {
				PreToolUse: [
					{
						matcher: "Bash",
						hooks: [{ type: "command", command: "existing-guard" }],
					},
				],
				Stop: [{ hooks: [{ type: "command", command: "other-stop.sh" }] }],
			},
		},
		command,
	);
	expect(claudeSettingsContainStopHook(merged, factory)).toBe(true);
	expect(JSON.stringify(merged)).toContain("existing-guard");
	expect(JSON.stringify(merged)).toContain("other-stop.sh");
	expect(mergeClaudeStopHook(merged, command)).toEqual(merged);
	expect(
		claudeSettingsContainStopHook({ hooks: { PreToolUse: [] } }, factory),
	).toBe(false);
});

test("installClaudeMutationHook writes both PreToolUse guard and Stop verification hook", async () => {
	const root = await mkdtemp(join(tmpdir(), "claude-settings-stop-"));
	try {
		const settings = join(root, "settings.json");
		const factory = join(root, "factory");
		await mkdir(factory, { recursive: true });
		await installClaudeMutationHook(settings, factory, join(root, "evidence"));
		const persisted = JSON.parse(await readFile(settings, "utf8")) as unknown;
		expect(claudeSettingsContainGuard(persisted, factory)).toBe(true);
		expect(claudeSettingsContainStopHook(persisted, factory)).toBe(true);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("shipped Claude Code and Claude Desktop templates wire Stop verification", () => {
	for (const adapter of ["claude-code", "claude-desktop"] as const) {
		const template = JSON.parse(
			readFileSync(
				join(import.meta.dir, "..", "..", "adapters", adapter, "settings.json"),
				"utf8",
			),
		) as {
			hooks: {
				Stop: Array<{ hooks: Array<{ type: string; command: string }> }>;
			};
		};
		expect(template.hooks.Stop[0]?.hooks[0]).toEqual({
			type: "command",
			command: 'bun "$DELIVERY_FACTORY_ROOT/scripts/stop-verify.ts"',
		});
	}
});
