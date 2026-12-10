import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
	readFile,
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
		if (value !== undefined) mergedEnv[key] = value;
	}
	mergedEnv.DELIVERY_INSTALL_SKIP_BUN = "1";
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
