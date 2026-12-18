import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	cursorHookCommand,
	cursorHooksContainGuard,
	cursorHooksContainStopHook,
	cursorStopHookCommand,
	installCursorMutationHook,
	mergeCursorMutationHook,
	mergeCursorStopHook,
} from "./cursor-settings";

test("merges the denial hook without replacing unrelated hooks", () => {
	const command = cursorHookCommand("/skills/_factory");
	const merged = mergeCursorMutationHook(
		{
			version: 1,
			theme: "dark",
			hooks: {
				afterFileEdit: [{ command: "audit.sh" }],
				beforeShellExecution: [{ command: "existing-guard" }],
			},
		},
		command,
	);
	expect(merged.theme).toBe("dark");
	expect(JSON.stringify(merged)).toContain("existing-guard");
	expect(JSON.stringify(merged)).toContain("audit.sh");
	expect(cursorHooksContainGuard(merged, "/skills/_factory")).toBe(true);
	expect(
		JSON.stringify(mergeCursorMutationHook(merged, command)).match(
			/--protocol cursor/g,
		),
	).toHaveLength(3);
});

test("installs atomically, backs up, and records verified evidence", async () => {
	const root = await mkdtemp(join(tmpdir(), "cursor-settings-"));
	try {
		const hooks = join(root, ".cursor", "hooks.json");
		const factory = join(root, "skills", "_factory");
		const evidence = join(factory, ".mutation-guard-enforced");
		await mkdir(join(root, ".cursor"), { recursive: true });
		await mkdir(factory, { recursive: true });
		await writeFile(hooks, '{"version":1,"other":true}\n');
		await installCursorMutationHook(hooks, factory, evidence);
		expect(await readFile(`${hooks}.delivery-backup`, "utf8")).toBe(
			'{"version":1,"other":true}\n',
		);
		const persisted = JSON.parse(await readFile(hooks, "utf8")) as unknown;
		expect(cursorHooksContainGuard(persisted, factory)).toBe(true);
		expect(JSON.stringify(persisted)).toContain("failClosed");
		expect(await readFile(evidence, "utf8")).toBe("verified\n");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("malformed hooks fail without changing the original", async () => {
	const root = await mkdtemp(join(tmpdir(), "cursor-settings-bad-"));
	try {
		const hooks = join(root, "hooks.json");
		const original = '{"version":1,"hooks":{"beforeShellExecution":{}}}';
		await writeFile(hooks, original);
		await expect(
			installCursorMutationHook(
				hooks,
				join(root, "factory"),
				join(root, "evidence"),
			),
		).rejects.toThrow(/beforeShellExecution must be an array/);
		expect(await readFile(hooks, "utf8")).toBe(original);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("the guard check requires every event to carry the failClosed guard", () => {
	const root = "/skills/_factory";
	const command = cursorHookCommand(root);
	const good = mergeCursorMutationHook({}, command);
	expect(cursorHooksContainGuard(good, root)).toBe(true);
	const hooks = good.hooks as Record<string, unknown[]>;
	const missing = structuredClone(good);
	(missing.hooks as Record<string, unknown[]>).preToolUse = [
		{ command: "other" },
	];
	expect(cursorHooksContainGuard(missing, root)).toBe(false);
	const open = structuredClone(good);
	(open.hooks as Record<string, unknown[]>).beforeMCPExecution = [{ command }];
	expect(cursorHooksContainGuard(open, root)).toBe(false);
	expect(hooks.beforeShellExecution).toHaveLength(1);
	expect(cursorHooksContainGuard({ ...good, version: 2 }, root)).toBe(false);
});

test("reinstall repairs an existing guard entry that lacks failClosed", async () => {
	const root = await mkdtemp(join(tmpdir(), "cursor-settings-repair-"));
	try {
		const hooks = join(root, "hooks.json");
		const factory = join(root, "factory");
		const command = cursorHookCommand(factory);
		await writeFile(
			hooks,
			JSON.stringify({
				version: 1,
				hooks: {
					beforeShellExecution: [{ command, failClosed: true }],
					beforeMCPExecution: [{ command }],
					preToolUse: [{ command, failClosed: false }],
				},
			}),
		);
		await installCursorMutationHook(hooks, factory, join(root, "evidence"));
		const persisted = JSON.parse(await readFile(hooks, "utf8")) as {
			hooks: Record<string, unknown[]>;
		};
		expect(cursorHooksContainGuard(persisted, factory)).toBe(true);
		expect(cursorHooksContainStopHook(persisted, factory)).toBe(true);
		for (const event of [
			"beforeShellExecution",
			"beforeMCPExecution",
			"preToolUse",
		]) {
			expect(persisted.hooks[event]).toEqual([{ command, failClosed: true }]);
		}
		expect(persisted.hooks.stop).toEqual([
			{ command: cursorStopHookCommand(factory) },
		]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("merges the Cursor stop-verification hook idempotently and shipped template wires stop", () => {
	const factory = "/skills/_factory";
	const command = cursorStopHookCommand(factory);
	const merged = mergeCursorStopHook(
		{
			version: 1,
			hooks: {
				stop: [{ command: "existing-stop.sh" }],
			},
		},
		command,
	);
	expect(cursorHooksContainStopHook(merged, factory)).toBe(true);
	expect(JSON.stringify(merged)).toContain("existing-stop.sh");
	expect(mergeCursorStopHook(merged, command)).toEqual(merged);
	expect(cursorHooksContainStopHook({ version: 1, hooks: {} }, factory)).toBe(
		false,
	);

	const template = JSON.parse(
		readFileSync(
			join(import.meta.dir, "..", "..", "adapters", "cursor", "hooks.json"),
			"utf8",
		),
	) as {
		hooks: {
			stop: Array<{ command: string }>;
		};
	};
	expect(template.hooks.stop).toEqual([
		{
			command:
				'bun "$DELIVERY_FACTORY_ROOT/scripts/stop-verify.ts" --protocol cursor',
		},
	]);
});
