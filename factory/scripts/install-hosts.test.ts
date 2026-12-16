import { expect, setDefaultTimeout, test } from "bun:test";

setDefaultTimeout(20_000);
import {
	lstat,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const installer = join(import.meta.dir, "..", "..", "adapters", "compat.sh");
const genericInstaller = join(import.meta.dir, "..", "..", "install.sh");
const rootDir = join(import.meta.dir, "..", "..");

async function runInstaller(
	args: string[],
	env: Record<string, string>,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
	const proc = Bun.spawn(["bash", installer, ...args], {
		cwd: rootDir,
		env: {
			...process.env,
			...env,
			DELIVERY_INSTALL_SKIP_BUN: "1",
		},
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

test("--all skips an unwritable Cloud Agent store and still installs desktop hosts", async () => {
	const root = await mkdtemp(join(tmpdir(), "delivery-install-"));
	try {
		const cursor = join(root, "cursor-skills");
		const claude = join(root, "claude-skills");
		const codex = join(root, "codex-skills");
		const store = join(root, "missing-store", "skills");
		const { stdout, stderr, exitCode } = await runInstaller(["--all"], {
			CURSOR_SKILLS_DIR: cursor,
			CLAUDE_SKILLS_DIR: claude,
			CLAUDE_SETTINGS_FILE: join(root, "claude-settings.json"),
			CLAUDE_AGENTS_DIR: join(root, "claude-agents"),
			CODEX_SKILLS_DIR: codex,
			CODEX_HOOKS_FILE: join(root, "codex-hooks.json"),
			CODEX_AGENTS_DIR: join(root, "codex-agents"),
			CURSOR_HOOKS_FILE: join(root, "cursor-hooks.json"),
			CURSOR_AGENT_STORE: store,
			CURSOR_AGENT_STORE_PROBE: join(root, "missing-store"),
			DELIVERY_BIN_DIR: join(root, "bin"),
		});
		expect(exitCode).toBe(0);
		expect(stdout).toContain(`Cursor skills -> ${cursor}`);
		expect(stdout).toContain(`Claude Code skills -> ${claude}`);
		expect(stdout).toContain(`Codex skills -> ${codex}`);
		expect(stdout).toContain("Cursor mutation hook");
		expect(stdout).toContain("Claude mutation hook");
		expect(stdout).toContain("Codex mutation hook");
		expect(stdout).toContain(
			`Agent store skipped (not writable here): ${store}`,
		);
		expect(stderr).not.toMatch(/Read-only file system/);
		expect(
			await readFile(join(root, "claude-settings.json"), "utf8"),
		).toContain(join(claude, "_factory", "scripts", "commit-guard.ts"));
		const claudeSettings = JSON.parse(
			await readFile(join(root, "claude-settings.json"), "utf8"),
		) as { env?: { BUN_OPTIONS?: string } };
		const preload = join(claude, "_factory", "host", "no-agent-summary.js");
		expect(claudeSettings.env?.BUN_OPTIONS).toBe(`--preload ${preload}`);
		expect(await readFile(preload, "utf8")).toContain("IN_COMPILED_BUN");
		const reviewer = await readFile(
			join(root, "claude-agents", "holdout-reviewer.md"),
			"utf8",
		);
		expect(reviewer).toContain("tools: Read, Grep, Glob");
		expect(reviewer).toContain("model: inherit");
		expect(await readFile(join(root, "cursor-hooks.json"), "utf8")).toContain(
			"--protocol cursor",
		);
		expect(await readFile(join(root, "codex-hooks.json"), "utf8")).toContain(
			"--protocol codex",
		);
		const codexReviewer = Bun.TOML.parse(
			await readFile(
				join(root, "codex-agents", "holdout-reviewer.toml"),
				"utf8",
			),
		) as Record<string, unknown>;
		expect(codexReviewer.name).toBe("holdout-reviewer");
		expect("model" in codexReviewer).toBe(false);
		expect(
			JSON.parse(
				await readFile(
					join(claude, "_factory", "runtime-manifest.json"),
					"utf8",
				),
			),
		).toMatchObject({
			capabilities: {
				"mutation.guard": {
					available: true,
					enforcement: "enforced",
				},
			},
		});
		expect(
			JSON.parse(
				await readFile(
					join(cursor, "_factory", "runtime-manifest.json"),
					"utf8",
				),
			),
		).toMatchObject({
			capabilities: {
				"mutation.guard": {
					available: true,
					enforcement: "enforced",
				},
			},
		});
		expect(
			JSON.parse(
				await readFile(
					join(codex, "_factory", "runtime-manifest.json"),
					"utf8",
				),
			),
		).toMatchObject({
			adapter: "codex",
			capabilities: {
				"mutation.guard": {
					available: true,
					enforcement: "enforced",
				},
			},
		});
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("--store keeps the factory inside the synced tree and preserves delivery state", async () => {
	const root = await mkdtemp(join(tmpdir(), "delivery-store-"));
	try {
		const storeRoot = join(root, "store");
		const store = join(storeRoot, "skills");
		await mkdir(join(store, "delivery", "runs"), { recursive: true });
		await mkdir(join(store, "delivery", "candidates"), { recursive: true });
		await mkdir(join(store, "delivery", "versions"), { recursive: true });
		await writeFile(join(store, "delivery", "runs", "run.md"), "ledger");
		await writeFile(
			join(store, "delivery", "candidates", "candidate.md"),
			"candidate",
		);
		await writeFile(
			join(store, "delivery", "versions", "version.md"),
			"version",
		);

		const { stdout, stderr, exitCode } = await runInstaller(["--store"], {
			CURSOR_AGENT_STORE: store,
			CURSOR_AGENT_STORE_PROBE: storeRoot,
			CURSOR_HOOKS_FILE: join(root, "cursor-hooks.json"),
			DELIVERY_BIN_DIR: join(root, "bin"),
		});

		expect(exitCode).toBe(0);
		expect(stderr).toBe("");
		expect(stdout).toContain(`Factory -> ${store}/_factory`);
		expect(
			await readFile(join(store, "_factory", "RUNTIME.md"), "utf8"),
		).toContain("Factory runtime");
		expect(
			await readFile(
				join(store, "_factory", "scripts", "find-change.ts"),
				"utf8",
			),
		).toContain("findChange");
		expect(
			await readFile(join(store, "delivery", "runs", "run.md"), "utf8"),
		).toBe("ledger");
		expect(
			await readFile(
				join(store, "delivery", "candidates", "candidate.md"),
				"utf8",
			),
		).toBe("candidate");
		expect(
			await readFile(join(store, "delivery", "versions", "version.md"), "utf8"),
		).toBe("version");
		expect(
			await lstat(join(storeRoot, "factory")).then(
				() => true,
				() => false,
			),
		).toBe(false);
		expect(
			await lstat(join(store, "_factory", "node_modules")).then(
				() => true,
				() => false,
			),
		).toBe(false);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("reinstall leaves skill-local leftover candidates and versions untouched", async () => {
	const root = await mkdtemp(join(tmpdir(), "delivery-leftovers-"));
	try {
		const storeRoot = join(root, "store");
		const store = join(storeRoot, "skills");
		const leftoverCandidate = join(
			store,
			"delivery",
			"candidates",
			"improve-20261015-missing-rollback",
			"manifest.md",
		);
		const leftoverVersion = join(
			store,
			"delivery",
			"versions",
			"20261015T000000Z-deadbeef",
			"skill.md",
		);
		await mkdir(join(leftoverCandidate, ".."), { recursive: true });
		await mkdir(join(leftoverVersion, ".."), { recursive: true });
		await writeFile(leftoverCandidate, "keep-candidate");
		await writeFile(leftoverVersion, "keep-version");
		await mkdir(join(store, "delivery", "runs"), { recursive: true });
		await writeFile(join(store, "delivery", "runs", "run.md"), "keep-run");

		const first = await runInstaller(["--store"], {
			CURSOR_AGENT_STORE: store,
			CURSOR_AGENT_STORE_PROBE: storeRoot,
			CURSOR_HOOKS_FILE: join(root, "cursor-hooks.json"),
			DELIVERY_BIN_DIR: join(root, "bin"),
		});
		expect(first.exitCode).toBe(0);
		const second = await runInstaller(["--store"], {
			CURSOR_AGENT_STORE: store,
			CURSOR_AGENT_STORE_PROBE: storeRoot,
			CURSOR_HOOKS_FILE: join(root, "cursor-hooks.json"),
			DELIVERY_BIN_DIR: join(root, "bin"),
		});
		expect(second.exitCode).toBe(0);
		expect(await readFile(leftoverCandidate, "utf8")).toBe("keep-candidate");
		expect(await readFile(leftoverVersion, "utf8")).toBe("keep-version");
		expect(
			await readFile(join(store, "delivery", "runs", "run.md"), "utf8"),
		).toBe("keep-run");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("--cursor replaces a stale real skill directory with the managed pack copy", async () => {
	const root = await mkdtemp(join(tmpdir(), "delivery-cursor-"));
	try {
		const cursor = join(root, "cursor-skills");
		await mkdir(join(cursor, "groom"), { recursive: true });
		await writeFile(join(cursor, "groom", "SKILL.md"), "stale");

		const { exitCode } = await runInstaller(["--cursor"], {
			CURSOR_SKILLS_DIR: cursor,
			CURSOR_HOOKS_FILE: join(root, "cursor-hooks.json"),
			DELIVERY_BIN_DIR: join(root, "bin"),
		});

		expect(exitCode).toBe(0);
		expect((await lstat(join(cursor, "groom"))).isSymbolicLink()).toBe(false);
		expect((await lstat(join(cursor, "groom"))).isDirectory()).toBe(true);
		expect(await readFile(join(cursor, "groom", "SKILL.md"), "utf8")).toContain(
			"name: groom",
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("--codex installs skills, PreToolUse hooks, and custom agents", async () => {
	const root = await mkdtemp(join(tmpdir(), "delivery-codex-"));
	try {
		const codex = join(root, "codex-skills");
		const codexHome = join(root, ".codex");
		const { stdout, exitCode } = await runInstaller(["--codex"], {
			CODEX_SKILLS_DIR: codex,
			CODEX_HOME: codexHome,
			DELIVERY_BIN_DIR: join(root, "bin"),
		});

		expect(exitCode).toBe(0);
		expect(stdout).toContain(`Codex skills -> ${codex}`);
		expect(stdout).toContain("Codex mutation hook");
		expect(await readFile(join(codex, "groom", "SKILL.md"), "utf8")).toContain(
			"name: groom",
		);
		expect(await readFile(join(codexHome, "hooks.json"), "utf8")).toContain(
			"--protocol codex",
		);
		const implementer = Bun.TOML.parse(
			await readFile(join(codexHome, "agents", "implementer.toml"), "utf8"),
		) as Record<string, unknown>;
		expect(implementer.name).toBe("implementer");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("the installer avoids syntax macOS bash 3.2 cannot parse", async () => {
	for (const path of [installer, genericInstaller]) {
		const script = await readFile(path, "utf8");
		const substitutions = script.match(/\$\([\s\S]*?\)\}?"/g) ?? [];
		for (const body of substitutions) {
			expect(body).not.toMatch(/\bcase\b[\s\S]*\besac\b/);
		}
	}
});

test("a reinstall keeps a read-only profile declaration in the runtime manifest", async () => {
	const root = await mkdtemp(join(tmpdir(), "delivery-profile-"));
	try {
		const skills = join(root, "skills");
		const install = async () => {
			const proc = Bun.spawn(
				["bash", genericInstaller, "--skills-dir", skills],
				{
					cwd: rootDir,
					env: { ...process.env, DELIVERY_INSTALL_SKIP_BUN: "1" },
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			const [stdout, stderr, exitCode] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			return { stdout, stderr, exitCode };
		};
		const manifestPath = join(skills, "_factory", "runtime-manifest.json");

		const first = await install();
		expect(first.exitCode).toBe(0);
		const fresh = JSON.parse(await readFile(manifestPath, "utf8")) as {
			profile?: string;
			capabilities?: unknown;
		};
		expect(fresh.profile).toBeUndefined();

		const edited = { ...fresh, profile: "read-only" };
		await writeFile(manifestPath, `${JSON.stringify(edited, null, 2)}\n`);
		const second = await install();
		expect(second.exitCode).toBe(0);
		expect(second.stdout).toContain("read-only profile declaration");
		const kept = JSON.parse(await readFile(manifestPath, "utf8")) as {
			profile?: string;
			capabilities?: unknown;
		};
		expect(kept.profile).toBe("read-only");
		expect(kept.capabilities).toEqual(fresh.capabilities);

		await writeFile(manifestPath, `${JSON.stringify(fresh, null, 2)}\n`);
		const third = await install();
		expect(third.exitCode).toBe(0);
		const cleared = JSON.parse(await readFile(manifestPath, "utf8")) as {
			profile?: string;
		};
		expect(cleared.profile).toBeUndefined();
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
