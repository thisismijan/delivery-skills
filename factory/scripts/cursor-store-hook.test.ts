import {
	afterEach,
	beforeEach,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import {
	copyFile,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cursorHooksContainGuard } from "./cursor-settings";
import {
	bootstrapStoreHook,
	isMountedStoreRoot,
	storeHookBootstrapCommand,
} from "./cursor-store-hook";
import { mutationGuardDoctorCheck } from "./doctor";
import {
	defaultRuntimeManifest,
	overlayRuntimeManifest,
} from "./runtime-manifest";

setDefaultTimeout(30_000);

const script = join(import.meta.dir, "cursor-store-hook.ts");
const realGuard = join(import.meta.dir, "commit-guard.ts");

let root: string;
let store: string;
let factory: string;
let hooks: string;

function cursorManifest(
	enforcement: "enforced" | "unenforced" = "enforced",
	invocation = "adapters/cursor/hooks.json",
) {
	return overlayRuntimeManifest(defaultRuntimeManifest(true), {
		version: 1,
		capabilities: {
			...defaultRuntimeManifest(true).capabilities,
			"mutation.guard": {
				available: true,
				mode: "native",
				enforcement,
				invocation,
			},
		},
	});
}

async function buildStore(
	options: {
		evidence?: boolean;
		manifest?: ReturnType<typeof cursorManifest> | null;
		guard?: "real" | "allow-all" | "deny-then-crash" | "missing";
	} = {},
): Promise<void> {
	await mkdir(join(factory, "scripts"), { recursive: true });
	if (options.manifest !== null) {
		await writeFile(
			join(factory, "runtime-manifest.json"),
			`${JSON.stringify(options.manifest ?? cursorManifest(), null, 2)}\n`,
		);
	}
	if (options.evidence !== false) {
		await writeFile(join(factory, ".mutation-guard-enforced"), "verified\n");
	}
	const guard = options.guard ?? "real";
	if (guard === "real") {
		await copyFile(realGuard, join(factory, "scripts", "commit-guard.ts"));
	} else if (guard === "allow-all") {
		await writeFile(
			join(factory, "scripts", "commit-guard.ts"),
			'console.log(JSON.stringify({ permission: "allow" }));\n',
		);
	}
	if (guard === "deny-then-crash") {
		await writeFile(
			join(factory, "scripts", "commit-guard.ts"),
			'console.log(JSON.stringify({ permission: "deny" }));\nprocess.exit(1);\n',
		);
	}
	await writeFile(join(store, "demo-skill.md"), "skill body\n");
}

async function snapshot(dir: string): Promise<Record<string, string>> {
	const found: Record<string, string> = {};
	async function walk(current: string, prefix: string): Promise<void> {
		for (const entry of await readdir(current, { withFileTypes: true })) {
			const path = join(current, entry.name);
			const key = `${prefix}${entry.name}`;
			if (entry.isDirectory()) await walk(path, `${key}/`);
			else {
				const info = await stat(path);
				found[key] = `${info.mtimeMs}:${await readFile(path, "utf8")}`;
			}
		}
	}
	await walk(dir, "");
	return found;
}

async function runCli(
	args: string[],
	env: Record<string, string> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
	const proc = Bun.spawn(["bun", script, ...args], {
		stdout: "pipe",
		stderr: "pipe",
		env: { ...process.env, ...env },
	});
	const [stdout, stderr] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	return { code: await proc.exited, stdout, stderr };
}

const unrelatedHooks = {
	version: 1,
	theme: "dark",
	hooks: {
		afterFileEdit: [{ command: "audit.sh" }],
		beforeShellExecution: [{ command: "existing-guard", failClosed: false }],
	},
};

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "store-hook-"));
	store = join(root, "skills");
	factory = join(store, "_factory");
	hooks = join(root, "home", ".cursor", "hooks.json");
	await mkdir(store, { recursive: true });
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

test("the bootstrap command names the store and appends the hook file only when given", () => {
	expect(storeHookBootstrapCommand("/cursor/stores/user/skills/_factory")).toBe(
		'bun "/cursor/stores/user/skills/_factory/scripts/cursor-store-hook.ts" bootstrap "/cursor/stores/user/skills/_factory"',
	);
	expect(
		storeHookBootstrapCommand("/store/_factory", "/home/a/.cursor/hooks.json"),
	).toBe(
		'bun "/store/_factory/scripts/cursor-store-hook.ts" bootstrap "/store/_factory" --hooks-file "/home/a/.cursor/hooks.json"',
	);
});

test("a factory root counts as mounted only when strictly inside the store folder", () => {
	const env = { CURSOR_AGENT_STORE: "/mnt/skills" };
	expect(isMountedStoreRoot("/mnt/skills/_factory", env)).toBe(true);
	expect(
		isMountedStoreRoot("/mnt/skills/_factory", {
			CURSOR_AGENT_STORE: "/mnt/skills/",
		}),
	).toBe(true);
	expect(isMountedStoreRoot("/mnt/skills-old/_factory", env)).toBe(false);
	expect(isMountedStoreRoot("/mnt/skills", env)).toBe(false);
	expect(isMountedStoreRoot("/home/a/.cursor/skills/_factory", env)).toBe(
		false,
	);
	expect(isMountedStoreRoot("/cursor/stores/user/skills/_factory", {})).toBe(
		true,
	);
});

test("bootstrap creates the local hook file, leaves the store untouched, and doctor reports ready", async () => {
	await buildStore();
	const before = await snapshot(store);
	const env = { CURSOR_AGENT_STORE: store, CURSOR_HOOKS_FILE: hooks };
	expect(
		await mutationGuardDoctorCheck({
			factoryRoot: factory,
			runtime: cursorManifest(),
			env,
		}),
	).toMatchObject({ ok: false, category: "Needs setup" });

	const cli = await runCli(["bootstrap", factory, "--hooks-file", hooks]);
	expect(cli.code).toBe(0);
	expect(cli.stdout).toContain("Reload Cursor so hooks.json is loaded.");

	const persisted = JSON.parse(await readFile(hooks, "utf8")) as {
		hooks: Record<string, { command: string; failClosed: boolean }[]>;
	};
	expect(cursorHooksContainGuard(persisted, factory)).toBe(true);
	for (const event of [
		"beforeShellExecution",
		"beforeMCPExecution",
		"preToolUse",
	]) {
		expect(persisted.hooks[event]).toEqual([
			{
				command: `bun ${JSON.stringify(join(factory, "scripts", "commit-guard.ts"))} --protocol cursor`,
				failClosed: true,
			},
		]);
	}
	expect(await snapshot(store)).toEqual(before);
	expect(
		await mutationGuardDoctorCheck({
			factoryRoot: factory,
			runtime: cursorManifest(),
			env,
		}),
	).toMatchObject({ ok: true, category: "Ready now" });
});

test("bootstrap reads the hook file from CURSOR_HOOKS_FILE when no flag is given", async () => {
	await buildStore();
	const cli = await runCli(["bootstrap", factory], {
		CURSOR_HOOKS_FILE: hooks,
	});
	expect(cli.code).toBe(0);
	expect(
		cursorHooksContainGuard(JSON.parse(await readFile(hooks, "utf8")), factory),
	).toBe(true);
});

test("bootstrap merges into an existing hook file and keeps unrelated hooks", async () => {
	await buildStore();
	await mkdir(join(root, "home", ".cursor"), { recursive: true });
	await writeFile(hooks, `${JSON.stringify(unrelatedHooks)}\n`);
	const result = await bootstrapStoreHook({
		factoryRoot: factory,
		hooksPath: hooks,
	});
	expect(result).toEqual({ status: "merged", hooksPath: hooks });
	const merged = JSON.parse(await readFile(hooks, "utf8")) as {
		theme: string;
		hooks: Record<string, unknown[]>;
	};
	expect(merged.theme).toBe("dark");
	expect(merged.hooks.afterFileEdit).toEqual([{ command: "audit.sh" }]);
	expect(merged.hooks.beforeShellExecution?.[0]).toEqual({
		command: "existing-guard",
		failClosed: false,
	});
	expect(cursorHooksContainGuard(merged, factory)).toBe(true);
	expect(await readFile(`${hooks}.delivery-backup`, "utf8")).toBe(
		`${JSON.stringify(unrelatedHooks)}\n`,
	);
});

test("bootstrap adds the exact guard entry when an existing command only mentions the store path", async () => {
	await buildStore();
	const guardPath = join(factory, "scripts", "commit-guard.ts");
	const mention = {
		command: `echo ${guardPath} --protocol cursor`,
		failClosed: true,
	};
	await mkdir(join(root, "home", ".cursor"), { recursive: true });
	await writeFile(
		hooks,
		JSON.stringify({
			version: 1,
			hooks: {
				beforeShellExecution: [mention],
				beforeMCPExecution: [mention],
				preToolUse: [mention],
			},
		}),
	);
	const result = await bootstrapStoreHook({
		factoryRoot: factory,
		hooksPath: hooks,
	});
	expect(result.status).toBe("merged");
	const merged = JSON.parse(await readFile(hooks, "utf8")) as {
		hooks: Record<string, { command: string }[]>;
	};
	const exact = `bun ${JSON.stringify(guardPath)} --protocol cursor`;
	for (const event of [
		"beforeShellExecution",
		"beforeMCPExecution",
		"preToolUse",
	]) {
		const commands = merged.hooks[event]?.map((entry) => entry.command);
		expect(commands).toEqual([mention.command, exact]);
	}
});

test("bootstrap refuses a store that lacks enforced guard evidence and writes no hook file", async () => {
	const cases: {
		name: string;
		options: Parameters<typeof buildStore>[0];
		message: RegExp;
	}[] = [
		{
			name: "no evidence file",
			options: { evidence: false },
			message: /\.mutation-guard-enforced/,
		},
		{
			name: "unenforced manifest",
			options: { manifest: cursorManifest("unenforced") },
			message: /does not mark mutation\.guard enforced/,
		},
		{
			name: "missing manifest",
			options: { manifest: null },
			message: /runtime-manifest\.json is missing or invalid/,
		},
		{
			name: "non-Cursor guard invocation",
			options: {
				manifest: cursorManifest(
					"enforced",
					"adapters/claude-code/settings.json",
				),
			},
			message: /cursor/i,
		},
		{
			name: "missing guard script",
			options: { guard: "missing" },
			message: /commit-guard\.ts/,
		},
		{
			name: "guard that allows a merge",
			options: { guard: "allow-all" },
			message: /did not deny a merge command/,
		},
		{
			name: "guard that denies and then crashes",
			options: { guard: "deny-then-crash" },
			message: /crashed with exit code 1/,
		},
	];
	for (const entry of cases) {
		await rm(store, { recursive: true, force: true });
		await mkdir(store, { recursive: true });
		await buildStore(entry.options);
		const cli = await runCli(["bootstrap", factory, "--hooks-file", hooks]);
		expect(cli.code, entry.name).toBe(1);
		expect(cli.stderr, entry.name).toMatch(entry.message);
		await expect(stat(hooks), entry.name).rejects.toThrow();
	}
});

test("bootstrap exits non-zero on a malformed hook file and leaves it unchanged", async () => {
	await buildStore();
	await mkdir(join(root, "home", ".cursor"), { recursive: true });
	const bad = [
		"{not json",
		'{"version":2}',
		'{"version":1,"hooks":{"preToolUse":{}}}',
	];
	for (const text of bad) {
		await writeFile(hooks, text);
		const cli = await runCli(["bootstrap", factory, "--hooks-file", hooks]);
		expect(cli.code, text).toBe(1);
		expect(cli.stderr.trim(), text).not.toBe("");
		expect(await readFile(hooks, "utf8"), text).toBe(text);
		await expect(stat(`${hooks}.delivery-backup`), text).rejects.toThrow();
	}
});

test("a second bootstrap leaves a valid hook file with unrelated hooks untouched and exits cleanly", async () => {
	await buildStore();
	await mkdir(join(root, "home", ".cursor"), { recursive: true });
	await writeFile(hooks, `${JSON.stringify(unrelatedHooks)}\n`);
	await bootstrapStoreHook({ factoryRoot: factory, hooksPath: hooks });
	const bytes = await readFile(hooks, "utf8");
	const backup = await readFile(`${hooks}.delivery-backup`, "utf8");
	const modified = (await stat(hooks)).mtimeMs;

	const cli = await runCli(["bootstrap", factory, "--hooks-file", hooks]);
	expect(cli.code).toBe(0);
	expect(cli.stdout).toMatch(/unchanged/i);
	expect(await readFile(hooks, "utf8")).toBe(bytes);
	expect(await readFile(`${hooks}.delivery-backup`, "utf8")).toBe(backup);
	expect((await stat(hooks)).mtimeMs).toBe(modified);
	expect(JSON.parse(bytes).hooks.afterFileEdit).toEqual([
		{ command: "audit.sh" },
	]);
	expect(
		await bootstrapStoreHook({ factoryRoot: factory, hooksPath: hooks }),
	).toEqual({ status: "unchanged", hooksPath: hooks });
});

test("the command line rejects a missing factory root with a usage error", async () => {
	const cli = await runCli(["bootstrap"]);
	expect(cli.code).toBe(2);
	expect(cli.stderr).toMatch(/usage/i);
});

test("the hook file flag wins over CURSOR_HOOKS_FILE", async () => {
	await buildStore();
	const other = join(root, "other", "hooks.json");
	const cli = await runCli(["bootstrap", factory, "--hooks-file", hooks], {
		CURSOR_HOOKS_FILE: other,
	});
	expect(cli.code).toBe(0);
	expect(
		cursorHooksContainGuard(JSON.parse(await readFile(hooks, "utf8")), factory),
	).toBe(true);
	await expect(stat(other)).rejects.toThrow();
});

test("an empty CURSOR_HOOKS_FILE falls back to the home hook file", async () => {
	await buildStore();
	const home = join(root, "fake-home");
	const cli = await runCli(["bootstrap", factory], {
		CURSOR_HOOKS_FILE: "",
		HOME: home,
	});
	expect(cli.code).toBe(0);
	expect(
		cursorHooksContainGuard(
			JSON.parse(await readFile(join(home, ".cursor", "hooks.json"), "utf8")),
			factory,
		),
	).toBe(true);
});

test("the bootstrap command quotes paths that a shell would expand", () => {
	expect(
		storeHookBootstrapCommand("/store/_factory", "/tmp/$(id)/hooks.json"),
	).toBe(
		`bun "/store/_factory/scripts/cursor-store-hook.ts" bootstrap "/store/_factory" --hooks-file '/tmp/$(id)/hooks.json'`,
	);
	expect(storeHookBootstrapCommand('/store/a"b/_factory')).toBe(
		`bun '/store/a"b/_factory/scripts/cursor-store-hook.ts' bootstrap '/store/a"b/_factory'`,
	);
	expect(storeHookBootstrapCommand("/store/a$b/it's/_factory")).toContain(
		`'/store/a$b/it'\\''s/_factory'`,
	);
});

test("a relative factory root is written to the hook file as an absolute path", async () => {
	await buildStore();
	const previous = process.cwd();
	process.chdir(store);
	try {
		await bootstrapStoreHook({ factoryRoot: "_factory", hooksPath: hooks });
	} finally {
		process.chdir(previous);
	}
	expect(
		cursorHooksContainGuard(JSON.parse(await readFile(hooks, "utf8")), factory),
	).toBe(true);
});

test("the bootstrap command resolves a relative factory root and hook file to absolute paths", () => {
	expect(storeHookBootstrapCommand("_factory", "hooks.json")).toBe(
		`bun "${resolve("_factory")}/scripts/cursor-store-hook.ts" bootstrap "${resolve("_factory")}" --hooks-file "${resolve("hooks.json")}"`,
	);
});
