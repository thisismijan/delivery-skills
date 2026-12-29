import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	chmod,
	cp,
	lstat,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	readlink,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeSettingsContainGuard } from "./claude-settings";
import { codexHooksContainGuard } from "./codex-settings";
import { cursorHooksContainGuard } from "./cursor-settings";
import { loadConstitution } from "./sdlc-constitution";

setDefaultTimeout(20_000);

const rootDir = join(import.meta.dir, "..", "..");
const syncScript = join(rootDir, "adapters", "sync-hosts.sh");

function sha256File(content: Buffer): string {
	return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

async function pathExists(path: string): Promise<boolean> {
	return lstat(path).then(
		() => true,
		() => false,
	);
}

async function withTempRoot(
	fn: (root: string) => Promise<void>,
): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "delivery-sync-hosts-"));
	try {
		await fn(root);
	} finally {
		await Bun.spawn(["chmod", "-R", "u+w", root], {
			stdout: "ignore",
			stderr: "ignore",
		}).exited;
		await rm(root, { recursive: true, force: true });
	}
}

async function runSync(
	args: string[],
	env: Record<string, string | undefined>,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
	const mergedEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && key !== "DELIVERY_DESKTOP_SKILLS_DIR") {
			mergedEnv[key] = value;
		}
	}
	mergedEnv.DELIVERY_INSTALL_SKIP_BUN = "1";
	mergedEnv.BUN_RUNTIME_TRANSPILER_CACHE_PATH = "0";
	// The store default lies outside HOME and a Cloud Agent VM has a real store
	// there, so isolate every non-CLI discovery root unless a test overrides it.
	const home = env.HOME ?? join(tmpdir(), "delivery-sync-hosts-no-home");
	mergedEnv.CURSOR_PLUGIN_DIR = join(home, ".isolated-plugin");
	mergedEnv.CURSOR_AGENT_STORE = join(home, ".isolated-store");
	for (const [key, value] of Object.entries(env)) {
		if (value === undefined) {
			delete mergedEnv[key];
		} else {
			mergedEnv[key] = value;
		}
	}
	const proc = Bun.spawn(["bash", syncScript, ...args], {
		cwd: rootDir,
		env: mergedEnv,
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { stdout, stderr, exitCode };
}

test("syncs cursor, claude-code, and codex from the same commit with matching constitution hashes and verified hooks", async () => {
	await withTempRoot(async (root) => {
		const cursorDir = join(root, "cursor-skills");
		const claudeDir = join(root, "claude-skills");
		const codexDir = join(root, "codex-skills");
		const cursorHooks = join(root, "cursor-hooks.json");
		const claudeSettings = join(root, "claude-settings.json");
		const claudeAgents = join(root, "claude-agents");
		const codexHooks = join(root, "codex-hooks.json");
		const codexAgents = join(root, "codex-agents");

		const result = await runSync(
			[
				"--target",
				`cursor:${cursorDir}`,
				"--target",
				`claude-code:${claudeDir}`,
				"--target",
				`codex:${codexDir}`,
			],
			{
				HOME: root,
				DELIVERY_BIN_DIR: join(root, "bin"),
				CURSOR_HOOKS_FILE: cursorHooks,
				CLAUDE_SETTINGS_FILE: claudeSettings,
				CLAUDE_AGENTS_DIR: claudeAgents,
				CODEX_HOOKS_FILE: codexHooks,
				CODEX_AGENTS_DIR: codexAgents,
			},
		);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain("Post-sync verification:");
		expect(result.stdout).toContain("Synced 3/3 targets");

		const checkoutConstitution = loadConstitution(join(rootDir, "factory"));
		const cursorConstitution = loadConstitution(join(cursorDir, "_factory"));
		const claudeConstitution = loadConstitution(join(claudeDir, "_factory"));
		const codexConstitution = loadConstitution(join(codexDir, "_factory"));
		expect(cursorConstitution.hash).toBe(checkoutConstitution.hash);
		expect(claudeConstitution.hash).toBe(checkoutConstitution.hash);
		expect(codexConstitution.hash).toBe(checkoutConstitution.hash);

		const checkoutMdHash = sha256File(
			await readFile(
				join(rootDir, "skills", "delivery", "SDLC-CONSTITUTION.md"),
			),
		);
		const cursorMdHash = sha256File(
			await readFile(join(cursorDir, "delivery", "SDLC-CONSTITUTION.md")),
		);
		const claudeMdHash = sha256File(
			await readFile(join(claudeDir, "delivery", "SDLC-CONSTITUTION.md")),
		);
		const codexMdHash = sha256File(
			await readFile(join(codexDir, "delivery", "SDLC-CONSTITUTION.md")),
		);
		expect(cursorMdHash).toBe(checkoutMdHash);
		expect(claudeMdHash).toBe(checkoutMdHash);
		expect(codexMdHash).toBe(checkoutMdHash);

		const cursorManifest = JSON.parse(
			await readFile(
				join(cursorDir, "_factory", "runtime-manifest.json"),
				"utf8",
			),
		);
		const claudeManifest = JSON.parse(
			await readFile(
				join(claudeDir, "_factory", "runtime-manifest.json"),
				"utf8",
			),
		);
		const codexManifest = JSON.parse(
			await readFile(
				join(codexDir, "_factory", "runtime-manifest.json"),
				"utf8",
			),
		);
		expect(cursorManifest.adapter).toBe("cursor");
		expect(claudeManifest.adapter).toBe("claude-code");
		expect(codexManifest.adapter).toBe("codex");
		expect(cursorManifest.capabilities["mutation.guard"]).toMatchObject({
			available: true,
			enforcement: "enforced",
		});
		expect(claudeManifest.capabilities["mutation.guard"]).toMatchObject({
			available: true,
			enforcement: "enforced",
		});
		expect(codexManifest.capabilities["mutation.guard"]).toMatchObject({
			available: true,
			enforcement: "enforced",
		});

		expect(
			cursorHooksContainGuard(
				JSON.parse(await readFile(cursorHooks, "utf8")),
				join(cursorDir, "_factory"),
			),
		).toBe(true);
		expect(
			claudeSettingsContainGuard(
				JSON.parse(await readFile(claudeSettings, "utf8")),
				join(claudeDir, "_factory"),
			),
		).toBe(true);
		expect(
			codexHooksContainGuard(
				JSON.parse(await readFile(codexHooks, "utf8")),
				join(codexDir, "_factory"),
			),
		).toBe(true);
	});
});

test("auto-discovers only pre-installed cursor, claude-code, and codex targets when no --target is given", async () => {
	await withTempRoot(async (root) => {
		const cursorDir = join(root, ".cursor", "skills");
		const claudeDir = join(root, ".claude", "skills");
		const codexDir = join(root, ".agents", "skills");
		await mkdir(join(cursorDir, "_factory"), { recursive: true });
		await mkdir(join(claudeDir, "_factory"), { recursive: true });
		await mkdir(join(codexDir, "_factory"), { recursive: true });
		await writeFile(
			join(cursorDir, "_factory", "runtime-manifest.json"),
			JSON.stringify({ version: 1, adapter: "cursor", capabilities: {} }),
		);
		await writeFile(
			join(claudeDir, "_factory", "runtime-manifest.json"),
			JSON.stringify({ version: 1, adapter: "claude-code", capabilities: {} }),
		);
		await writeFile(
			join(codexDir, "_factory", "runtime-manifest.json"),
			JSON.stringify({ version: 1, adapter: "codex", capabilities: {} }),
		);

		const result = await runSync([], {
			HOME: root,
			CURSOR_SKILLS_DIR: undefined,
			CLAUDE_SKILLS_DIR: undefined,
			CODEX_SKILLS_DIR: undefined,
			CODEX_HOME: join(root, ".codex"),
			DELIVERY_BIN_DIR: join(root, "bin"),
			CURSOR_HOOKS_FILE: join(root, ".cursor", "hooks.json"),
			CLAUDE_SETTINGS_FILE: join(root, ".claude", "settings.json"),
			CLAUDE_AGENTS_DIR: join(root, ".claude", "agents"),
			CODEX_HOOKS_FILE: join(root, ".codex", "hooks.json"),
			CODEX_AGENTS_DIR: join(root, ".codex", "agents"),
		});
		expect(result.exitCode, result.stderr).toBe(0);
		expect(loadConstitution(join(cursorDir, "_factory")).hash).toBe(
			loadConstitution(join(claudeDir, "_factory")).hash,
		);
		expect(loadConstitution(join(codexDir, "_factory")).hash).toBe(
			loadConstitution(join(cursorDir, "_factory")).hash,
		);
		expect(
			JSON.parse(
				await readFile(
					join(cursorDir, "_factory", "runtime-manifest.json"),
					"utf8",
				),
			).adapter,
		).toBe("cursor");
		expect(
			JSON.parse(
				await readFile(
					join(claudeDir, "_factory", "runtime-manifest.json"),
					"utf8",
				),
			).adapter,
		).toBe("claude-code");
		expect(
			JSON.parse(
				await readFile(
					join(codexDir, "_factory", "runtime-manifest.json"),
					"utf8",
				),
			).adapter,
		).toBe("codex");
	});
});

test("does not silently install into bare ~/.cursor, ~/.claude, ~/.agents, or ~/.codex without a prior delivery install", async () => {
	await withTempRoot(async (root) => {
		await mkdir(join(root, ".cursor"), { recursive: true });
		await mkdir(join(root, ".claude"), { recursive: true });
		await mkdir(join(root, ".agents", "skills", "_factory"), {
			recursive: true,
		});
		await mkdir(join(root, ".codex"), { recursive: true });
		// A generic ~/.agents/skills install without adapter: "codex" is not claimed by codex.
		await writeFile(
			join(root, ".agents", "skills", "_factory", "runtime-manifest.json"),
			JSON.stringify({ version: 1, capabilities: {} }),
		);

		const result = await runSync([], {
			HOME: root,
			CURSOR_SKILLS_DIR: undefined,
			CLAUDE_SKILLS_DIR: undefined,
			CODEX_SKILLS_DIR: undefined,
			CODEX_HOME: join(root, ".codex"),
			DELIVERY_BIN_DIR: join(root, "bin"),
			CURSOR_HOOKS_FILE: join(root, ".cursor", "hooks.json"),
			CLAUDE_SETTINGS_FILE: join(root, ".claude", "settings.json"),
			CLAUDE_AGENTS_DIR: join(root, ".claude", "agents"),
			CODEX_HOOKS_FILE: join(root, ".codex", "hooks.json"),
			CODEX_AGENTS_DIR: join(root, ".codex", "agents"),
		});
		expect(result.exitCode).toBe(2);
		expect(result.stderr).toContain("no configured host targets found");
		expect(await pathExists(join(root, ".cursor", "skills"))).toBe(false);
		expect(await pathExists(join(root, ".claude", "skills"))).toBe(false);
		expect(await pathExists(join(root, ".codex", "skills"))).toBe(false);
	});
});

test("re-sync without --provider preserves already-installed providers on a target", async () => {
	await withTempRoot(async (root) => {
		const cursorDir = join(root, "cursor-skills");
		const binDir = join(root, "bin");
		const env = {
			HOME: root,
			DELIVERY_BIN_DIR: binDir,
			CURSOR_HOOKS_FILE: join(root, "cursor-hooks.json"),
			GITLAB_TOKEN: "test-token",
			PATH: `${binDir}:${process.env.PATH ?? ""}`,
		};

		const first = await runSync(
			["--target", `cursor:${cursorDir}`, "--provider", "gitlab"],
			env,
		);
		expect(first.exitCode, first.stderr).toBe(0);

		const resync = await runSync(["--target", `cursor:${cursorDir}`], env);
		expect(resync.exitCode, resync.stderr).toBe(0);

		const manifest = JSON.parse(
			await readFile(
				join(cursorDir, "_factory", "runtime-manifest.json"),
				"utf8",
			),
		);
		expect(manifest.adapter).toBe("cursor");
		expect(manifest.capabilities["forge.change"]).toMatchObject({
			available: true,
			provider: "gitlab",
		});
		expect(manifest.capabilities["review.publish"]).toMatchObject({
			available: true,
			provider: "gitlab",
		});
	});
});

test("forwards --provider to every target while preserving each target adapter", async () => {
	await withTempRoot(async (root) => {
		const cursorDir = join(root, "cursor-skills");
		const claudeDir = join(root, "claude-skills");
		const binDir = join(root, "bin");

		const result = await runSync(
			[
				"--target",
				`cursor:${cursorDir}`,
				"--target",
				`claude-code:${claudeDir}`,
				"--provider",
				"github",
			],
			{
				HOME: root,
				DELIVERY_BIN_DIR: binDir,
				CURSOR_HOOKS_FILE: join(root, "cursor-hooks.json"),
				CLAUDE_SETTINGS_FILE: join(root, "claude-settings.json"),
				CLAUDE_AGENTS_DIR: join(root, "claude-agents"),
				GITHUB_TOKEN: "test-token",
				PATH: `${binDir}:${process.env.PATH ?? ""}`,
			},
		);
		expect(result.exitCode, result.stderr).toBe(0);
		for (const [dir, adapter] of [
			[cursorDir, "cursor"],
			[claudeDir, "claude-code"],
		] as const) {
			const manifest = JSON.parse(
				await readFile(join(dir, "_factory", "runtime-manifest.json"), "utf8"),
			);
			expect(manifest.adapter).toBe(adapter);
			expect(manifest.capabilities["forge.change"]).toMatchObject({
				available: true,
				provider: "github",
			});
		}
	});
});

test("--dry-run validates targets and prints commands without writing files", async () => {
	await withTempRoot(async (root) => {
		const cursorDir = join(root, "cursor-skills");
		const claudeDir = join(root, "claude-skills");

		const result = await runSync(
			[
				"--dry-run",
				"--target",
				`cursor:${cursorDir}`,
				"--target",
				`claude-code:${claudeDir}`,
				"--provider",
				"gitlab",
			],
			{
				HOME: root,
				DELIVERY_BIN_DIR: join(root, "bin"),
			},
		);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain("[dry-run] cursor");
		expect(result.stdout).toContain("[dry-run] claude-code");
		expect(result.stdout).toContain("--provider gitlab");
		expect(await pathExists(cursorDir)).toBe(false);
		expect(await pathExists(claudeDir)).toBe(false);
	});
});

test("rejects invalid target specs, unknown adapters, unknown providers, and duplicate paths before installing anything", async () => {
	await withTempRoot(async (root) => {
		const validDir = join(root, "valid-cursor");
		const cases: Array<{ args: string[]; pattern: RegExp }> = [
			{
				args: ["--target", `cursor:${validDir}`, "--target", "cursor"],
				pattern: /invalid target/i,
			},
			{
				args: ["--target", `:${validDir}`],
				pattern: /invalid target/i,
			},
			{
				args: ["--target", "cursor:"],
				pattern: /invalid target/i,
			},
			{
				args: ["--target", `Bad_Name:${validDir}`],
				pattern: /invalid adapter name/i,
			},
			{
				args: ["--target", `../evil:${validDir}`],
				pattern: /invalid adapter name/i,
			},
			{
				args: [
					"--target",
					`cursor:${validDir}`,
					"--target",
					`unknown-host:${join(root, "other")}`,
				],
				pattern: /unknown adapter/i,
			},
			{
				args: [
					"--target",
					`cursor:${validDir}`,
					"--provider",
					"does-not-exist",
				],
				pattern: /unknown provider/i,
			},
			{
				args: [
					"--target",
					`cursor:${validDir}`,
					"--target",
					`claude-code:${validDir}`,
				],
				pattern: /duplicate target/i,
			},
		];

		for (const testCase of cases) {
			const result = await runSync(testCase.args, {
				HOME: root,
				DELIVERY_BIN_DIR: join(root, "bin"),
				CURSOR_HOOKS_FILE: join(root, "cursor-hooks.json"),
			});
			expect(result.exitCode).toBe(2);
			expect(`${result.stdout}\n${result.stderr}`).toMatch(testCase.pattern);
			expect(await pathExists(validDir)).toBe(false);
		}
	});
});

test("reports failure and exits non-zero when a target's hook setup fails", async () => {
	await withTempRoot(async (root) => {
		const cursorDir = join(root, "cursor-skills");
		const claudeDir = join(root, "claude-skills");
		const brokenHooks = join(root, "broken-hooks.json");
		await writeFile(brokenHooks, "{not valid json");

		const result = await runSync(
			[
				"--target",
				`cursor:${cursorDir}`,
				"--target",
				`claude-code:${claudeDir}`,
			],
			{
				HOME: root,
				DELIVERY_BIN_DIR: join(root, "bin"),
				CURSOR_HOOKS_FILE: brokenHooks,
				CLAUDE_SETTINGS_FILE: join(root, "claude-settings.json"),
				CLAUDE_AGENTS_DIR: join(root, "claude-agents"),
			},
		);
		expect(result.exitCode).not.toBe(0);
		expect(`${result.stdout}\n${result.stderr}`).toContain("cursor");
		expect(`${result.stdout}\n${result.stderr}`).toMatch(/failed/i);
	});
});

test("reports failure and exits non-zero when post-sync hook verification fails", async () => {
	await withTempRoot(async (root) => {
		const adaptersDir = join(root, "adapters");
		const brokenAdapterDir = join(adaptersDir, "broken-host");
		await mkdir(brokenAdapterDir, { recursive: true });
		await writeFile(
			join(brokenAdapterDir, "adapter.json"),
			JSON.stringify(
				{
					name: "broken-host",
					version: 1,
					capabilities: [
						{ id: "process.run", available: true, mode: "native" },
						{ id: "agent.dispatch", available: true, mode: "native" },
						{ id: "model.inventory", available: true, mode: "native" },
						{ id: "forge.change", available: false, mode: "unavailable" },
						{ id: "tracker.item", available: false, mode: "unavailable" },
						{ id: "review.publish", available: false, mode: "unavailable" },
						{
							id: "mutation.guard",
							available: true,
							mode: "native",
							invocation: "adapters/broken-host/hooks.json",
						},
						{ id: "usage.read", available: false, mode: "unavailable" },
					],
				},
				null,
				2,
			),
		);
		// setup.sh exits 0 without writing .mutation-guard-enforced so hooks remain unverified.
		await writeFile(
			join(brokenAdapterDir, "setup.sh"),
			"#!/usr/bin/env bash\nexit 0\n",
		);
		await chmod(join(brokenAdapterDir, "setup.sh"), 0o755);

		const dest = join(root, "broken-skills");
		const result = await runSync(["--target", `broken-host:${dest}`], {
			HOME: root,
			DELIVERY_BIN_DIR: join(root, "bin"),
			DELIVERY_ADAPTERS_DIR: adaptersDir,
		});
		expect(result.exitCode).not.toBe(0);
		expect(`${result.stdout}\n${result.stderr}`).toContain("broken-host");
		expect(`${result.stdout}\n${result.stderr}`).toMatch(
			/hook|mutation guard/i,
		);
	});
});

test("exits 2 when no --target is given and no default hosts are configured", async () => {
	await withTempRoot(async (root) => {
		const result = await runSync([], {
			HOME: root,
			CURSOR_SKILLS_DIR: undefined,
			CLAUDE_SKILLS_DIR: undefined,
			CODEX_SKILLS_DIR: undefined,
			CODEX_HOME: join(root, ".codex"),
		});
		expect(result.exitCode).toBe(2);
		expect(result.stderr).toContain("no configured host targets found");
	});
});

test("--help prints usage to stdout and exits 0", async () => {
	const result = await runSync(["--help"], {});
	expect(result.exitCode).toBe(0);
	expect(result.stderr).toBe("");
	expect(result.stdout).toContain("--target <adapter>:<skills-dir>");
	expect(result.stdout).toContain("--dry-run");
	expect(result.stdout).toContain("--provider <name>");
});

async function seedInstall(skillsDir: string, adapter?: string): Promise<void> {
	await mkdir(join(skillsDir, "_factory"), { recursive: true });
	await writeFile(
		join(skillsDir, "_factory", "runtime-manifest.json"),
		JSON.stringify(
			adapter === undefined
				? { version: 1, capabilities: {} }
				: { version: 1, adapter, capabilities: {} },
		),
	);
}

async function snapshotTree(root: string): Promise<string[]> {
	const lines: string[] = [];
	async function walk(dir: string): Promise<void> {
		for (const name of (await readdir(dir)).sort()) {
			// The Bun runtime keeps its own transpiler cache under HOME.
			if (name === ".bun") continue;
			const path = join(dir, name);
			const info = await lstat(path);
			if (info.isDirectory()) {
				lines.push(`d ${path}`);
				await walk(path);
			} else if (info.isSymbolicLink()) {
				lines.push(`l ${path} ${await readlink(path)}`);
			} else {
				lines.push(`f ${path} ${sha256File(await readFile(path))}`);
			}
		}
	}
	await walk(root);
	return lines;
}

interface HostLayout {
	cli: string;
	plugin: string;
	pluginSkills: string;
	store: string;
	desktop: string;
	env: Record<string, string | undefined>;
}

async function layoutHosts(root: string): Promise<HostLayout> {
	const layout: HostLayout = {
		cli: join(root, ".cursor", "skills"),
		plugin: join(root, "plugin"),
		pluginSkills: join(root, "plugin", "skills"),
		store: join(root, "store"),
		desktop: join(root, "desktop", "skills"),
		env: {
			HOME: root,
			CURSOR_SKILLS_DIR: undefined,
			CLAUDE_SKILLS_DIR: undefined,
			CODEX_SKILLS_DIR: undefined,
			CODEX_HOME: join(root, ".codex"),
			DELIVERY_BIN_DIR: join(root, "bin"),
			CURSOR_HOOKS_FILE: join(root, "cursor-hooks.json"),
			CLAUDE_SETTINGS_FILE: join(root, "claude-settings.json"),
			CLAUDE_AGENTS_DIR: join(root, "claude-agents"),
			CODEX_HOOKS_FILE: join(root, "codex-hooks.json"),
			CODEX_AGENTS_DIR: join(root, "codex-agents"),
			CURSOR_PLUGIN_DIR: join(root, "plugin"),
			CURSOR_AGENT_STORE: join(root, "store"),
			DELIVERY_DESKTOP_SKILLS_DIR: join(root, "desktop", "skills"),
			TMPDIR: join(root, "tmp"),
		},
	};
	await mkdir(join(root, "tmp"), { recursive: true });
	await seedInstall(layout.cli, "cursor");
	await seedInstall(layout.pluginSkills, "cursor");
	await seedInstall(layout.store, "cursor");
	await seedInstall(layout.desktop, "claude-code");
	return layout;
}

test("dry-run without --target lists installed cli, plugin, store, and desktop targets and writes nothing", async () => {
	await withTempRoot(async (root) => {
		const hosts = await layoutHosts(root);
		const before = await snapshotTree(root);

		const result = await runSync(["--dry-run"], hosts.env);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain("Targets: 4");
		expect(result.stdout).toContain(`[dry-run] cursor -> ${hosts.cli}`);
		expect(result.stdout).toContain(
			`[dry-run] cursor (plugin) -> ${hosts.pluginSkills}`,
		);
		expect(result.stdout).toContain(
			`[dry-run] cursor (store) -> ${hosts.store}`,
		);
		expect(result.stdout).toContain(
			`[dry-run] claude-code (desktop) -> ${hosts.desktop}`,
		);
		expect(result.stdout).toContain(
			"CURSOR_HOOKS_FILE=<temporary-folder>/hooks.json",
		);
		expect(result.stdout).toContain("cursor-plugin.ts build");
		expect(result.stdout).toContain("store-sync.ts");
		expect(result.stdout).toContain(
			"Dry run complete. No files were modified.",
		);
		expect(await snapshotTree(root)).toEqual(before);
	});
});

test("a directory found by two rules is listed once as the most specific kind", async () => {
	await withTempRoot(async (root) => {
		const hosts = await layoutHosts(root);
		const result = await runSync(["--dry-run"], {
			...hosts.env,
			CURSOR_SKILLS_DIR: hosts.store,
		});
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain(
			`[dry-run] cursor (store) -> ${hosts.store}`,
		);
		expect(result.stdout).not.toContain(`[dry-run] cursor -> ${hosts.store}`);
		expect(result.stdout).toMatch(
			new RegExp(`store-sync\\.ts \\S+ ${hosts.store}\\n`),
		);
		expect(result.stdout).not.toMatch(
			new RegExp(`install\\.sh --skills-dir ${hosts.store}( |\\n)`),
		);
		expect(result.stdout).toContain("Targets: 3");
		expect(result.stderr).toContain(
			`skipped skills ${hosts.store}: already claimed by store`,
		);

		const storeInode = (await lstat(hosts.store)).ino;
		const real = await runSync([], {
			...hosts.env,
			CURSOR_SKILLS_DIR: hosts.store,
		});
		expect(real.exitCode, real.stderr).toBe(0);
		expect(real.stdout).toContain("Synced 3/3 targets");
		expect((await lstat(hosts.store)).ino).toBe(storeInode);
		expect(
			cursorHooksContainGuard(
				JSON.parse(
					await readFile(hosts.env.CURSOR_HOOKS_FILE as string, "utf8"),
				),
				join(hosts.store, "_factory"),
			),
		).toBe(true);
		expect(await readdir(join(root, "tmp"))).toEqual([]);
	});
});

test("the default plugin directory under HOME is discovered when no plugin variable is set", async () => {
	await withTempRoot(async (root) => {
		const hosts = await layoutHosts(root);
		const defaultSkills = join(
			root,
			".cursor",
			"plugins",
			"local",
			"delivery",
			"skills",
		);
		await seedInstall(defaultSkills, "cursor");
		const result = await runSync(["--dry-run"], {
			...hosts.env,
			CURSOR_PLUGIN_DIR: undefined,
		});
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain(
			`[dry-run] cursor (plugin) -> ${defaultSkills}`,
		);
		expect(result.stdout).not.toContain(hosts.pluginSkills);
	});
});

test("a store installed before manifests recorded an adapter is still synced and now records cursor", async () => {
	await withTempRoot(async (root) => {
		const hosts = await layoutHosts(root);
		await seedInstall(hosts.store);
		const result = await runSync([], hosts.env);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain("Synced 4/4 targets");
		const manifest = JSON.parse(
			await readFile(
				join(hosts.store, "_factory", "runtime-manifest.json"),
				"utf8",
			),
		);
		expect(manifest.adapter).toBe("cursor");
		expect(loadConstitution(join(hosts.store, "_factory")).hash).toBe(
			loadConstitution(join(rootDir, "factory")).hash,
		);
	});
});

test("a nested reconciliation adapter name never replaces the manifest adapter", async () => {
	await withTempRoot(async (root) => {
		const hosts = await layoutHosts(root);
		const nested = {
			"worker.dispatch": {
				available: true,
				mode: "adapter",
				invocation: "host.worker.remote",
				dispatch: "remote-worker",
				reconciliation: { adapter: "codex" },
			},
		};
		await writeFile(
			join(hosts.store, "_factory", "runtime-manifest.json"),
			JSON.stringify({ version: 1, capabilities: nested }),
		);
		await writeFile(
			join(hosts.desktop, "_factory", "runtime-manifest.json"),
			JSON.stringify({
				version: 1,
				adapter: "claude-code",
				capabilities: nested,
			}),
		);
		const result = await runSync(["--dry-run"], hosts.env);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).not.toContain("manifest adapter is codex");
		expect(result.stdout).toContain("Targets: 4");
		expect(result.stdout).toMatch(/claude-code.*desktop/);
	});
});

test("syncs every discovered target from one checkout and verifies manifest, constitution, and hooks", async () => {
	await withTempRoot(async (root) => {
		const hosts = await layoutHosts(root);
		const storeInode = (await lstat(hosts.store)).ino;
		const result = await runSync([], hosts.env);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain("Synced 4/4 targets");
		expect((await lstat(hosts.store)).ino).toBe(storeInode);

		const checkout = loadConstitution(join(rootDir, "factory")).hash;
		const expected: Array<[string, string]> = [
			[hosts.cli, "cursor"],
			[hosts.pluginSkills, "cursor"],
			[hosts.store, "cursor"],
			[hosts.desktop, "claude-code"],
		];
		for (const [dir, adapter] of expected) {
			expect(loadConstitution(join(dir, "_factory")).hash).toBe(checkout);
			const manifest = JSON.parse(
				await readFile(join(dir, "_factory", "runtime-manifest.json"), "utf8"),
			);
			expect(manifest.adapter).toBe(adapter);
			expect(manifest.capabilities["mutation.guard"]).toMatchObject({
				available: true,
				enforcement: "enforced",
			});
		}

		const cursorHooks = JSON.parse(
			await readFile(hosts.env.CURSOR_HOOKS_FILE as string, "utf8"),
		);
		for (const dir of [hosts.cli, hosts.pluginSkills, hosts.store]) {
			expect(cursorHooksContainGuard(cursorHooks, join(dir, "_factory"))).toBe(
				true,
			);
		}
		expect(
			claudeSettingsContainGuard(
				JSON.parse(
					await readFile(hosts.env.CLAUDE_SETTINGS_FILE as string, "utf8"),
				),
				join(hosts.desktop, "_factory"),
			),
		).toBe(true);

		expect(
			await pathExists(join(hosts.plugin, ".cursor-plugin", "plugin.json")),
		).toBe(true);
		expect(
			(await readdir(join(hosts.plugin, "agents"))).length,
		).toBeGreaterThan(0);
		expect(await pathExists(join(hosts.store, "delivery", "SKILL.md"))).toBe(
			true,
		);
		expect(await readdir(join(root, "tmp"))).toEqual([]);
	});
});

test("a target that fails verification fails the sync while the other targets still update", async () => {
	await withTempRoot(async (root) => {
		const hosts = await layoutHosts(root);
		const fakeAdapters = join(root, "fake-adapters");
		await cp(join(rootDir, "adapters"), fakeAdapters, { recursive: true });
		await writeFile(
			join(fakeAdapters, "claude-code", "setup.sh"),
			"#!/usr/bin/env bash\nexit 0\n",
		);
		const result = await runSync([], {
			...hosts.env,
			DELIVERY_ADAPTERS_DIR: fakeAdapters,
		});
		expect(result.exitCode).not.toBe(0);
		const output = `${result.stdout}\n${result.stderr}`;
		expect(output).toMatch(
			new RegExp(
				`✗ claude-code \\(${hosts.desktop}\\).*hooks verification failed`,
			),
		);
		for (const dir of [hosts.cli, hosts.pluginSkills, hosts.store]) {
			expect(output).toContain(`✓ cursor (${dir})`);
		}
		expect(output).toMatch(/Sync failed: 1\/4/);
		const checkout = loadConstitution(join(rootDir, "factory")).hash;
		for (const dir of [hosts.cli, hosts.pluginSkills, hosts.store]) {
			expect(loadConstitution(join(dir, "_factory")).hash).toBe(checkout);
		}
	});
});

test("a rejected desktop directory does not hide the same directory from the CLI rule", async () => {
	for (const [recorded, reason] of [
		[undefined, "no adapter recorded"],
		["not-an-adapter", "unknown adapter not-an-adapter"],
	] as const) {
		await withTempRoot(async (root) => {
			const hosts = await layoutHosts(root);
			await seedInstall(hosts.cli, recorded);
			const result = await runSync(["--dry-run"], {
				...hosts.env,
				DELIVERY_DESKTOP_SKILLS_DIR: hosts.cli,
			});
			expect(result.exitCode, result.stderr).toBe(0);
			expect(result.stderr).toContain(
				`skipped desktop ${hosts.cli}: ${reason}`,
			);
			expect(result.stdout).toContain(`[dry-run] cursor -> ${hosts.cli}`);
			expect(result.stdout).toContain("Targets: 3");
		});
	}
});

test("a step after the base install that fails marks that target failed and leaves no temporary folder", async () => {
	await withTempRoot(async (root) => {
		const hosts = await layoutHosts(root);
		const fakeAdapters = join(root, "fake-adapters");
		await cp(join(rootDir, "adapters"), fakeAdapters, { recursive: true });
		const realSetup = join(rootDir, "adapters", "cursor", "setup.sh");
		await writeFile(
			join(fakeAdapters, "cursor", "setup.sh"),
			`#!/usr/bin/env bash\ncase "$DELIVERY_FACTORY_ROOT" in "${hosts.store}"/*) echo "forced store setup failure" >&2; exit 1;; esac\nexec bash "${realSetup}"\n`,
		);
		const result = await runSync([], {
			...hosts.env,
			DELIVERY_ADAPTERS_DIR: fakeAdapters,
		});
		expect(result.exitCode).not.toBe(0);
		const output = `${result.stdout}\n${result.stderr}`;
		expect(output).toContain(`✗ cursor (${hosts.store})`);
		expect(output).toContain(`✓ cursor (${hosts.cli})`);
		expect(output).toContain(`✓ cursor (${hosts.pluginSkills})`);
		expect(output).toContain(`✓ claude-code (${hosts.desktop})`);
		expect(output).toMatch(/Sync failed: 1\/4/);
		expect(await readdir(join(root, "tmp"))).toEqual([]);
	});
});

test("directories without an installed runtime manifest are skipped and left untouched", async () => {
	await withTempRoot(async (root) => {
		const hosts = await layoutHosts(root);
		await rm(join(hosts.pluginSkills, "_factory"), { recursive: true });
		await rm(join(hosts.store, "_factory"), { recursive: true });
		await rm(join(hosts.desktop, "_factory"), { recursive: true });
		const emptyClaude = join(root, "claude-empty");
		await mkdir(emptyClaude, { recursive: true });
		const before = await snapshotTree(root);

		const result = await runSync(["--dry-run"], {
			...hosts.env,
			CLAUDE_SKILLS_DIR: emptyClaude,
		});
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain("Targets: 1");
		expect(result.stdout).toContain(`[dry-run] cursor -> ${hosts.cli}`);
		for (const [kind, dir] of [
			["plugin", hosts.pluginSkills],
			["store", hosts.store],
			["desktop", hosts.desktop],
			["skills", emptyClaude],
		] as const) {
			expect(result.stderr).toContain(
				`skipped ${kind} ${dir}: no installed runtime manifest`,
			);
		}
		expect(await snapshotTree(root)).toEqual(before);

		const skipped = [
			hosts.plugin,
			hosts.store,
			join(root, "desktop"),
			emptyClaude,
		];
		const skippedBefore = await Promise.all(skipped.map(snapshotTree));
		const real = await runSync([], {
			...hosts.env,
			CLAUDE_SKILLS_DIR: emptyClaude,
		});
		expect(await Promise.all(skipped.map(snapshotTree))).toEqual(skippedBefore);
		expect(real.exitCode, real.stderr).toBe(0);
		expect(real.stdout).toContain("Synced 1/1 targets");
		for (const dir of [
			hosts.pluginSkills,
			hosts.store,
			hosts.desktop,
			emptyClaude,
		]) {
			expect(await pathExists(join(dir, "_factory"))).toBe(false);
			expect(await pathExists(join(dir, "delivery"))).toBe(false);
		}
	});
});

test("exits 2 and creates nothing when only directories without a runtime manifest exist", async () => {
	await withTempRoot(async (root) => {
		const hosts = await layoutHosts(root);
		for (const dir of [
			hosts.cli,
			hosts.pluginSkills,
			hosts.store,
			hosts.desktop,
		]) {
			await rm(join(dir, "_factory"), { recursive: true });
		}
		const before = await snapshotTree(root);
		const result = await runSync([], hosts.env);
		expect(result.exitCode).toBe(2);
		expect(result.stderr).toContain("no configured host targets found");
		expect(await snapshotTree(root)).toEqual(before);
	});
});

test("a manifest that records the wrong or no adapter is skipped", async () => {
	await withTempRoot(async (root) => {
		const hosts = await layoutHosts(root);
		await seedInstall(hosts.pluginSkills, "claude-code");
		await seedInstall(hosts.desktop);
		await rm(join(hosts.store, "_factory"), { recursive: true });
		const skipped = [hosts.plugin, join(root, "desktop")];
		const before = await Promise.all(skipped.map(snapshotTree));

		const result = await runSync([], hosts.env);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain("Synced 1/1 targets");
		expect(result.stderr).toContain(
			`skipped plugin ${hosts.pluginSkills}: manifest adapter is claude-code, expected cursor`,
		);
		expect(result.stderr).toContain(
			`skipped desktop ${hosts.desktop}: no adapter recorded`,
		);
		expect(await Promise.all(skipped.map(snapshotTree))).toEqual(before);
	});
});

test("a desktop directory whose manifest records an unknown adapter is skipped", async () => {
	await withTempRoot(async (root) => {
		const hosts = await layoutHosts(root);
		await seedInstall(hosts.desktop, "not-an-adapter");
		await rm(join(hosts.store, "_factory"), { recursive: true });
		await rm(join(hosts.pluginSkills, "_factory"), { recursive: true });
		const before = await snapshotTree(join(root, "desktop"));
		const result = await runSync([], hosts.env);
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain("Synced 1/1 targets");
		expect(result.stderr).toContain(
			`skipped desktop ${hosts.desktop}: unknown adapter not-an-adapter`,
		);
		expect(await snapshotTree(join(root, "desktop"))).toEqual(before);
	});
});

test.skipIf(process.getuid?.() === 0)(
	"a store that is not writable is skipped without failing the sync",
	async () => {
		await withTempRoot(async (root) => {
			const hosts = await layoutHosts(root);
			await chmod(hosts.store, 0o555);
			const result = await runSync([], hosts.env);
			expect(result.exitCode, result.stderr).toBe(0);
			expect(result.stderr).toContain(
				`skipped store ${hosts.store}: not writable`,
			);
			expect(result.stdout).toContain("Synced 3/3 targets");

			const alsoCli = await runSync([], {
				...hosts.env,
				CURSOR_SKILLS_DIR: hosts.store,
			});
			expect(alsoCli.exitCode, alsoCli.stderr).toBe(0);
			expect(alsoCli.stdout).toContain("Synced 2/2 targets");
			expect(alsoCli.stderr).toContain(
				`skipped skills ${hosts.store}: already claimed by store`,
			);
		});
	},
);

test("--help names the desktop skills variable", async () => {
	const result = await runSync(["--help"], {});
	expect(result.stdout).toContain("DELIVERY_DESKTOP_SKILLS_DIR");
});
