import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	codexHookCommand,
	codexHooksContainGuard,
	codexHooksContainStopHook,
	codexStopHookCommand,
	installCodexMutationHook,
	mergeCodexMutationHook,
	mergeCodexStopHook,
} from "./codex-settings";

test("merges the mutation hook without replacing unrelated settings or hooks", () => {
	const command = codexHookCommand("/skills/_factory");
	const merged = mergeCodexMutationHook(
		{
			description: "workspace hooks",
			hooks: {
				SessionStart: [
					{
						matcher: "startup",
						hooks: [{ type: "command", command: "session-start.sh" }],
					},
				],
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
	expect(merged.description).toBe("workspace hooks");
	expect(JSON.stringify(merged)).toContain("existing-guard");
	expect(JSON.stringify(merged)).toContain("session-start.sh");
	expect(codexHooksContainGuard(merged, "/skills/_factory")).toBe(true);
	expect(
		JSON.stringify(mergeCodexMutationHook(merged, command)).match(
			/--protocol codex/g,
		),
	).toHaveLength(3);
});

test("installs atomically, backs up, and records verified evidence", async () => {
	const root = await mkdtemp(join(tmpdir(), "codex-settings-"));
	try {
		const hooks = join(root, ".codex", "hooks.json");
		const factory = join(root, "skills", "_factory");
		const evidence = join(factory, ".mutation-guard-enforced");
		await mkdir(join(root, ".codex"), { recursive: true });
		await mkdir(factory, { recursive: true });
		await writeFile(hooks, '{"description":"kept"}\n');
		await installCodexMutationHook(hooks, factory, evidence);
		expect(await readFile(`${hooks}.delivery-backup`, "utf8")).toBe(
			'{"description":"kept"}\n',
		);
		const persisted = JSON.parse(await readFile(hooks, "utf8")) as unknown;
		expect(codexHooksContainGuard(persisted, factory)).toBe(true);
		expect(await readFile(evidence, "utf8")).toBe("verified\n");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("malformed hooks fail without changing the original", async () => {
	const root = await mkdtemp(join(tmpdir(), "codex-settings-bad-"));
	try {
		const hooks = join(root, "hooks.json");
		const original = '{"hooks":{"PreToolUse":{}}}';
		await writeFile(hooks, original);
		await expect(
			installCodexMutationHook(
				hooks,
				join(root, "factory"),
				join(root, "evidence"),
			),
		).rejects.toThrow(/PreToolUse must be an array/);
		expect(await readFile(hooks, "utf8")).toBe(original);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("the mutation hook guards Bash and MCP tool calls idempotently", () => {
	const command = codexHookCommand("/skills/_factory");
	const merged = mergeCodexMutationHook({}, command);
	const entries = (
		merged.hooks as {
			PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }>;
		}
	).PreToolUse;
	expect(entries.map((entry) => entry.matcher)).toEqual([
		"Bash",
		"mcp__.*",
		"Edit|Write|apply_patch",
	]);
	for (const entry of entries) {
		expect(entry.hooks.map((hook) => hook.command)).toEqual([command]);
	}
	expect(mergeCodexMutationHook(merged, command)).toEqual(merged);
});

test("the shipped Codex template guards Bash and MCP tool calls with --protocol codex", () => {
	const template = JSON.parse(
		readFileSync(
			join(import.meta.dir, "..", "..", "adapters", "codex", "hooks.json"),
			"utf8",
		),
	) as {
		hooks: {
			PreToolUse: Array<{
				matcher: string;
				hooks: Array<{ type: string; command: string }>;
			}>;
		};
	};
	expect(template.hooks.PreToolUse.map((entry) => entry.matcher)).toEqual([
		"Bash",
		"mcp__.*",
		"Edit|Write|apply_patch",
	]);
	for (const entry of template.hooks.PreToolUse) {
		expect(entry.hooks[0]).toEqual({
			type: "command",
			command:
				'bun "$DELIVERY_FACTORY_ROOT/scripts/commit-guard.ts" --protocol codex',
		});
	}
});

test("verification requires --protocol codex on both Bash and MCP matchers", async () => {
	const factory = "/skills/_factory";
	const command = codexHookCommand(factory);
	const bashOnly = {
		hooks: {
			PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command }] }],
		},
	};
	expect(codexHooksContainGuard(bashOnly, factory)).toBe(false);
	expect(
		codexHooksContainGuard(mergeCodexMutationHook(bashOnly, command), factory),
	).toBe(true);
	const withoutProtocol = {
		hooks: {
			PreToolUse: [
				{
					matcher: "Bash",
					hooks: [
						{
							type: "command",
							command: `bun ${JSON.stringify(join(factory, "scripts", "commit-guard.ts"))}`,
						},
					],
				},
				{
					matcher: "mcp__.*",
					hooks: [
						{
							type: "command",
							command: `bun ${JSON.stringify(join(factory, "scripts", "commit-guard.ts"))}`,
						},
					],
				},
			],
		},
	};
	expect(codexHooksContainGuard(withoutProtocol, factory)).toBe(false);
});

test("merges the Codex stop-verification hook idempotently and install writes both PreToolUse and Stop", async () => {
	const factory = "/skills/_factory";
	const command = codexStopHookCommand(factory);
	const merged = mergeCodexStopHook(
		{
			hooks: {
				Stop: [{ hooks: [{ type: "command", command: "existing-stop.sh" }] }],
			},
		},
		command,
	);
	expect(codexHooksContainStopHook(merged, factory)).toBe(true);
	expect(JSON.stringify(merged)).toContain("existing-stop.sh");
	expect(mergeCodexStopHook(merged, command)).toEqual(merged);
	expect(codexHooksContainStopHook({ hooks: {} }, factory)).toBe(false);

	const template = JSON.parse(
		readFileSync(
			join(import.meta.dir, "..", "..", "adapters", "codex", "hooks.json"),
			"utf8",
		),
	) as {
		hooks: {
			Stop: Array<{ hooks: Array<{ type: string; command: string }> }>;
		};
	};
	expect(template.hooks.Stop[0]?.hooks[0]).toEqual({
		type: "command",
		command:
			'bun "$DELIVERY_FACTORY_ROOT/scripts/stop-verify.ts" --protocol codex',
	});

	const root = await mkdtemp(join(tmpdir(), "codex-settings-stop-"));
	try {
		const hooks = join(root, "hooks.json");
		const realFactory = join(root, "factory");
		await mkdir(realFactory, { recursive: true });
		await installCodexMutationHook(hooks, realFactory, join(root, "evidence"));
		const persisted = JSON.parse(await readFile(hooks, "utf8")) as unknown;
		expect(codexHooksContainGuard(persisted, realFactory)).toBe(true);
		expect(codexHooksContainStopHook(persisted, realFactory)).toBe(true);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
