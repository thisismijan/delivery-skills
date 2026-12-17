import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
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
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	adapterRuntimeManifest,
	validateAdapterManifest,
} from "./adapter-contract";
import {
	claudeSettingsContainGuard,
	mergeClaudeMutationHook,
} from "./claude-settings";
import {
	type DoctorCheck,
	type DoctorReport,
	mutationGuardDoctorCheck,
	runDoctor,
} from "./doctor";
import {
	PACK_ROOT,
	listGenericBoundaryFiles,
	scanGenericBoundary,
} from "./generic-boundary";
import { parseRuntimeManifest } from "./runtime-manifest";

setDefaultTimeout(30_000);

const syncScript = join(PACK_ROOT, "adapters", "sync-hosts.sh");
const stageGating = join(PACK_ROOT, "factory", "scripts", "stage-gating.ts");
const isRoot = process.getuid?.() === 0;

interface Box {
	root: string;
	skills: string;
	factory: string;
	hooks: string;
	agents: string;
	repo: string;
	pack: string;
	env: Record<string, string>;
}

interface Run {
	stdout: string;
	stderr: string;
	exitCode: number;
}

async function exists(path: string): Promise<boolean> {
	return lstat(path).then(
		() => true,
		() => false,
	);
}

async function git(cwd: string, ...args: string[]): Promise<void> {
	await Bun.spawn(["git", ...args], {
		cwd,
		stdout: "ignore",
		stderr: "ignore",
	}).exited;
}

async function makeBox(): Promise<Box> {
	const root = await mkdtemp(join(tmpdir(), "delivery-claude-desktop-"));
	const skills = join(root, "desktop-skills");
	const bin = join(root, "bin");
	const repo = join(root, "repo");
	await mkdir(bin, { recursive: true });
	await mkdir(repo, { recursive: true });
	await git(repo, "init", "-q");
	await writeFile(
		join(bin, "claude"),
		`#!/usr/bin/env bash\necho "$@" >> "${join(root, "claude-called")}"\n`,
	);
	await chmod(join(bin, "claude"), 0o755);
	return {
		root,
		skills,
		factory: join(skills, "_factory"),
		hooks: join(root, "code-hooks", "settings.json"),
		agents: join(root, "agents"),
		repo,
		pack: PACK_ROOT,
		env: {
			HOME: root,
			DELIVERY_DESKTOP_SKILLS_DIR: skills,
			CLAUDE_DESKTOP_HOOKS_FILE: join(root, "code-hooks", "settings.json"),
			CLAUDE_DESKTOP_AGENTS_DIR: join(root, "agents"),
			DELIVERY_BIN_DIR: bin,
			PATH: `${bin}:${process.env.PATH ?? ""}`,
		},
	};
}

async function cleanup(box: Box): Promise<void> {
	await Bun.spawn(["chmod", "-R", "u+w", box.root], {
		stdout: "ignore",
		stderr: "ignore",
	}).exited;
	await rm(box.root, { recursive: true, force: true });
}

async function withBox(fn: (box: Box) => Promise<void>): Promise<void> {
	const box = await makeBox();
	try {
		await fn(box);
	} finally {
		await cleanup(box);
	}
}

function baseEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (
			value !== undefined &&
			!key.startsWith("DELIVERY_") &&
			!key.startsWith("CLAUDE_") &&
			!key.startsWith("CURSOR_")
		) {
			env[key] = value;
		}
	}
	env.DELIVERY_INSTALL_SKIP_BUN = "1";
	return env;
}

async function spawn(
	argv: string[],
	env: Record<string, string>,
	cwd = PACK_ROOT,
	stdin?: string,
): Promise<Run> {
	const proc = Bun.spawn(argv, {
		cwd,
		env,
		stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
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

function install(
	box: Box,
	extra: Record<string, string> = {},
	packRoot = PACK_ROOT,
	args: string[] = [],
): Promise<Run> {
	return spawn(
		[
			"bash",
			join(packRoot, "adapters", "claude-desktop", "install.sh"),
			...args,
		],
		{ ...baseEnv(), ...box.env, ...extra },
		packRoot,
	);
}

async function readJson(path: string): Promise<Record<string, unknown>> {
	return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
}

async function installedManifest(box: Box) {
	return readJson(join(box.factory, "runtime-manifest.json"));
}

async function diagnose(
	box: Box,
	env: Record<string, string> = { CLAUDE_DESKTOP_HOOKS_FILE: box.hooks },
): Promise<DoctorReport> {
	const modules = join(box.factory, "node_modules");
	if (!(await exists(modules))) {
		await symlink(join(PACK_ROOT, "factory", "node_modules"), modules);
	}
	return runDoctor({
		factoryRoot: box.factory,
		cwd: box.repo,
		env: { HOME: box.root, ...env },
		which: () => null,
	});
}

function check(report: DoctorReport, name: string): DoctorCheck | undefined {
	return report.checks.find((entry) => entry.name === name);
}

async function writeHooks(box: Box, content: string): Promise<void> {
	await mkdir(join(box.hooks, ".."), { recursive: true });
	await writeFile(box.hooks, content);
}

async function copyPack(box: Box): Promise<string> {
	const copy = join(box.root, "pack-copy");
	await mkdir(copy, { recursive: true });
	for (const name of ["skills", "adapters", "providers", "install.sh"]) {
		await cp(join(PACK_ROOT, name), join(copy, name), { recursive: true });
	}
	await mkdir(join(copy, "factory"), { recursive: true });
	for (const entry of await readdir(join(PACK_ROOT, "factory"))) {
		if (entry === "node_modules" || entry === ".review") continue;
		await cp(join(PACK_ROOT, "factory", entry), join(copy, "factory", entry), {
			recursive: true,
		});
	}
	return copy;
}

describe("install without a local Code hook file", () => {
	test("succeeds without daemon or preload steps and doctor reports the read-only profile ready", async () => {
		await withBox(async (box) => {
			const result = await install(box);
			expect(result.exitCode, result.stderr).toBe(0);
			expect(`${result.stdout}${result.stderr}`).not.toMatch(/daemon/i);
			expect(await exists(join(box.root, "claude-called"))).toBe(false);
			expect(await exists(box.hooks)).toBe(false);
			expect(await exists(join(box.root, ".claude"))).toBe(false);
			expect(await exists(box.agents)).toBe(false);
			expect(
				await exists(join(box.factory, "host", "no-agent-summary.js")),
			).toBe(false);
			expect(await exists(join(box.factory, ".mutation-guard-enforced"))).toBe(
				false,
			);

			const manifest = await installedManifest(box);
			expect(manifest.adapter).toBe("claude-desktop");
			expect(manifest.profile).toBeUndefined();
			expect(manifest.capabilities).toMatchObject({
				"mutation.guard": { available: true, enforcement: "unenforced" },
			});

			const report = await diagnose(box);
			expect(report.profile).toBe("read-only");
			expect(report.readOnlyReady).toBe(true);
			expect(report.fullLifecycleReady).toBe(false);
			expect(check(report, "Host profile")).toMatchObject({
				category: "Ready now",
				ok: true,
			});
			expect(check(report, "Host profile")?.detail).toContain(
				"read-only profile ready",
			);
			expect(check(report, "Mutation guard")).toMatchObject({
				category: "Host limitation",
				ok: false,
				readOnlyInstall: true,
			});
			expect(check(report, "Agent status summaries")).toBeUndefined();
		});
	});

	test("refuses a mutating stage with a handoff brief and allows a read-only stage", async () => {
		await withBox(async (box) => {
			expect((await install(box)).exitCode).toBe(0);
			const manifest = join(box.factory, "runtime-manifest.json");
			const refused = await spawn(
				["bun", stageGating, "execute", manifest, "DSK-6"],
				baseEnv(),
			);
			expect(refused.exitCode).toBe(1);
			expect(JSON.parse(refused.stdout.trim())).toMatchObject({
				allowed: false,
			});
			expect(refused.stderr).toContain("Handoff brief");
			expect(refused.stderr).toContain("/delivery execute DSK-6");
			const allowed = await spawn(
				["bun", stageGating, "status", manifest],
				baseEnv(),
			);
			expect(allowed.exitCode).toBe(0);
			expect(JSON.parse(allowed.stdout.trim())).toMatchObject({
				allowed: true,
			});
		});
	});
});

describe("install with a local Code hook file", () => {
	test("verifies the denial hook, keeps settings, adds no preload, and reports full-lifecycle", async () => {
		await withBox(async (box) => {
			await writeHooks(
				box,
				JSON.stringify({
					model: "keep-me",
					hooks: {
						PostToolUse: [
							{ matcher: "Edit", hooks: [{ type: "command", command: "x" }] },
						],
					},
				}),
			);
			const result = await install(box);
			expect(result.exitCode, result.stderr).toBe(0);
			expect(`${result.stdout}${result.stderr}`).not.toMatch(/daemon/i);
			expect(await exists(join(box.root, "claude-called"))).toBe(false);

			const settings = await readJson(box.hooks);
			expect(settings.model).toBe("keep-me");
			expect(
				(settings.hooks as Record<string, unknown>).PostToolUse,
			).toBeDefined();
			expect(settings.env).toBeUndefined();
			expect(claudeSettingsContainGuard(settings, box.factory)).toBe(true);
			expect(
				await readFile(join(box.factory, ".mutation-guard-enforced"), "utf8"),
			).toBe("verified\n");
			expect(
				await exists(join(box.factory, "host", "no-agent-summary.js")),
			).toBe(false);
			const reviewer = await readFile(
				join(box.agents, "holdout-reviewer.md"),
				"utf8",
			);
			expect(reviewer).toContain("tools: Read, Grep, Glob");

			const manifest = await installedManifest(box);
			expect(manifest.adapter).toBe("claude-desktop");
			expect(manifest.capabilities).toMatchObject({
				"mutation.guard": { available: true, enforcement: "enforced" },
			});

			const report = await diagnose(box);
			expect(report.profile).toBe("full-lifecycle");
			expect(report.readOnlyReady).toBe(true);
			expect(report.fullLifecycleReady).toBe(true);
			expect(check(report, "Mutation guard")).toMatchObject({
				category: "Ready now",
				ok: true,
			});
			expect(check(report, "Host profile")).toMatchObject({
				category: "Ready now",
				ok: true,
			});
		});
	});

	test("rerunning the adapter after a hook file appears upgrades a read-only install", async () => {
		await withBox(async (box) => {
			expect((await install(box)).exitCode).toBe(0);
			expect((await diagnose(box)).profile).toBe("read-only");
			await writeHooks(box, "{}\n");
			const result = await install(box);
			expect(result.exitCode, result.stderr).toBe(0);
			const report = await diagnose(box);
			expect(report.profile).toBe("full-lifecycle");
			expect(report.fullLifecycleReady).toBe(true);
		});
	});

	test("a guard script that does not deny fails the install and leaves the hook file unchanged", async () => {
		await withBox(async (box) => {
			const original = `${JSON.stringify({ keep: true })}\n`;
			await writeHooks(box, original);
			const pack = await copyPack(box);
			await writeFile(
				join(pack, "factory", "scripts", "commit-guard.ts"),
				"console.log('allow');\n",
			);
			const result = await install(box, {}, pack);
			expect(result.exitCode).not.toBe(0);
			expect(`${result.stdout}${result.stderr}`).toMatch(/did not deny/);
			expect(await readFile(box.hooks, "utf8")).toBe(original);
			expect(await exists(join(box.factory, ".mutation-guard-enforced"))).toBe(
				false,
			);
			expect(await exists(box.agents)).toBe(false);
		});
	});

	test("a hook file that is not valid settings fails the install", async () => {
		await withBox(async (box) => {
			await writeHooks(box, "{ not json");
			const result = await install(box);
			expect(result.exitCode).not.toBe(0);
			expect(await readFile(box.hooks, "utf8")).toBe("{ not json");
			expect(await exists(join(box.factory, ".mutation-guard-enforced"))).toBe(
				false,
			);
			expect(await exists(join(box.factory, "runtime-manifest.json"))).toBe(
				false,
			);
		});
	});

	test.skipIf(isRoot)(
		"a hook file that cannot be written fails the install",
		async () => {
			await withBox(async (box) => {
				const original = "{}\n";
				await writeHooks(box, original);
				await chmod(box.hooks, 0o444);
				const result = await install(box);
				expect(result.exitCode).not.toBe(0);
				expect(`${result.stdout}${result.stderr}`).toContain(box.hooks);
				expect(await readFile(box.hooks, "utf8")).toBe(original);
				expect(
					await exists(join(box.factory, ".mutation-guard-enforced")),
				).toBe(false);
			});
		},
	);

	test("an empty hook file is empty settings and a linked hook file stays a link", async () => {
		await withBox(async (box) => {
			await writeHooks(box, "");
			const empty = await install(box);
			expect(empty.exitCode, empty.stderr).toBe(0);
			expect(
				claudeSettingsContainGuard(await readJson(box.hooks), box.factory),
			).toBe(true);
			expect((await diagnose(box)).profile).toBe("full-lifecycle");
		});
		await withBox(async (box) => {
			const real = join(box.root, "managed-settings.json");
			await writeFile(real, `${JSON.stringify({ managed: true })}\n`);
			await mkdir(join(box.hooks, ".."), { recursive: true });
			await symlink(real, box.hooks);
			const result = await install(box);
			expect(result.exitCode, result.stderr).toBe(0);
			expect((await lstat(box.hooks)).isSymbolicLink()).toBe(true);
			expect(await readlink(box.hooks)).toBe(real);
			const settings = await readJson(real);
			expect(settings.managed).toBe(true);
			expect(claudeSettingsContainGuard(settings, box.factory)).toBe(true);
			expect((await diagnose(box)).profile).toBe("full-lifecycle");
		});
	});
});

describe("the default hook file location", () => {
	test("setup, diagnosis, and sync agree on the settings file in the home folder", async () => {
		await withBox(async (box) => {
			const home = join(box.root, "home");
			const hooks = join(home, ".claude", "settings.json");
			await mkdir(join(home, ".claude"), { recursive: true });
			await writeFile(hooks, "{}\n");
			const overrides = { HOME: home, CLAUDE_DESKTOP_HOOKS_FILE: "" };
			const result = await install(box, overrides);
			expect(result.exitCode, result.stderr).toBe(0);
			expect(
				claudeSettingsContainGuard(await readJson(hooks), box.factory),
			).toBe(true);
			const report = await diagnose(box, { HOME: home });
			expect(report.profile).toBe("full-lifecycle");
			expect(report.fullLifecycleReady).toBe(true);
			const sync = await runSync(box, [], {
				HOME: home,
				CLAUDE_DESKTOP_HOOKS_FILE: undefined,
			});
			expect(sync.exitCode, `${sync.stdout}${sync.stderr}`).toBe(0);
			expect(sync.stdout).toContain("hooks=verified");
		});
	});
});

describe("an enforced install never becomes read-only silently", () => {
	test("a missing hook file on an enforced install fails the reinstall and keeps the previous install", async () => {
		await withBox(async (box) => {
			await writeHooks(box, "{}\n");
			expect((await install(box)).exitCode).toBe(0);
			const before = await readFile(
				join(box.factory, "runtime-manifest.json"),
				"utf8",
			);
			await rm(box.hooks);
			const result = await install(box);
			expect(result.exitCode).not.toBe(0);
			expect(`${result.stdout}${result.stderr}`).toContain(box.hooks);
			expect(
				await readFile(join(box.factory, "runtime-manifest.json"), "utf8"),
			).toBe(before);
			expect(await exists(join(box.factory, ".mutation-guard-enforced"))).toBe(
				true,
			);
		});
	});

	test("a declared read-only profile is kept and the hook file is left alone", async () => {
		await withBox(async (box) => {
			expect((await install(box)).exitCode).toBe(0);
			const manifestPath = join(box.factory, "runtime-manifest.json");
			const declared = {
				...(await readJson(manifestPath)),
				profile: "read-only",
			};
			await writeFile(manifestPath, `${JSON.stringify(declared, null, 2)}\n`);
			const original = `${JSON.stringify({ untouched: true })}\n`;
			await writeHooks(box, original);

			const result = await install(box);
			expect(result.exitCode, result.stderr).toBe(0);
			expect(await readFile(box.hooks, "utf8")).toBe(original);
			expect(await exists(join(box.factory, ".mutation-guard-enforced"))).toBe(
				false,
			);
			expect((await installedManifest(box)).profile).toBe("read-only");
			const report = await diagnose(box);
			expect(report.profile).toBe("read-only");
			expect(report.readOnlyReady).toBe(true);
			expect(check(report, "Host profile")).toMatchObject({ ok: true });
			expect(check(report, "Mutation guard")).toMatchObject({
				ok: false,
				readOnlyInstall: true,
			});
		});
	});

	test("diagnosis flags a hook file that lost the denial hook or was deleted", async () => {
		await withBox(async (box) => {
			await writeHooks(box, "{}\n");
			expect((await install(box)).exitCode).toBe(0);
			expect((await diagnose(box)).fullLifecycleReady).toBe(true);

			await writeHooks(box, "{}\n");
			const stripped = await diagnose(box);
			expect(check(stripped, "Mutation guard")).toMatchObject({
				category: "Needs setup",
				ok: false,
			});
			expect(
				check(stripped, "Mutation guard")?.readOnlyInstall,
			).toBeUndefined();
			expect(stripped.profile).toBe("read-only");
			expect(stripped.fullLifecycleReady).toBe(false);

			await rm(box.hooks);
			const deleted = await diagnose(box);
			expect(check(deleted, "Mutation guard")).toMatchObject({
				category: "Needs setup",
				ok: false,
			});
			expect(check(deleted, "Mutation guard")?.readOnlyInstall).toBeUndefined();
			expect(deleted.profile).toBe("read-only");
		});
	});

	test("the guard check answers each state directly", async () => {
		await withBox(async (box) => {
			await mkdir(box.factory, { recursive: true });
			const runtime = (enforcement: "enforced" | "unenforced", extra = {}) =>
				parseRuntimeManifest({
					version: 1,
					adapter: "claude-desktop",
					...extra,
					capabilities: {
						"mutation.guard": {
							available: true,
							mode: "native",
							invocation: "adapters/claude-desktop/settings.json",
							enforcement,
						},
					},
				});
			const env = { HOME: box.root, CLAUDE_DESKTOP_HOOKS_FILE: box.hooks };
			const ask = (manifest: ReturnType<typeof runtime>) =>
				mutationGuardDoctorCheck({
					factoryRoot: box.factory,
					runtime: manifest,
					env,
				});

			expect(await ask(runtime("unenforced"))).toMatchObject({
				category: "Host limitation",
				readOnlyInstall: true,
			});
			expect(await ask(runtime("enforced"))).toMatchObject({
				category: "Needs setup",
				ok: false,
			});
			await writeHooks(
				box,
				`${JSON.stringify(
					mergeClaudeMutationHook(
						{},
						`bun ${JSON.stringify(join(box.factory, "scripts", "commit-guard.ts"))}`,
					),
				)}\n`,
			);
			expect(await ask(runtime("enforced"))).toMatchObject({
				category: "Needs setup",
				ok: false,
			});
			await writeFile(
				join(box.factory, ".mutation-guard-enforced"),
				"verified\n",
			);
			expect(await ask(runtime("enforced"))).toMatchObject({ ok: true });
			await rm(join(box.factory, ".mutation-guard-enforced"));
			await writeHooks(box, "{}\n");
			const upgrade = await ask(runtime("unenforced"));
			expect(upgrade).toMatchObject({ category: "Needs setup", ok: false });
			expect(upgrade.readOnlyInstall).toBeUndefined();
			expect(
				await ask(runtime("unenforced", { profile: "read-only" })),
			).toMatchObject({ category: "Host limitation", readOnlyInstall: true });
		});
	});
});

describe("a failed install leaves the hook file and the host as they were", () => {
	test("a failure after setup restores the hook file and removes a fresh install", async () => {
		await withBox(async (box) => {
			const original = `${JSON.stringify({ theme: "dark" })}\n`;
			await writeHooks(box, original);
			const blocker = join(box.root, "not-a-directory");
			await writeFile(blocker, "file");
			const result = await install(
				box,
				{
					DELIVERY_BIN_DIR: join(blocker, "bin"),
				},
				PACK_ROOT,
				["--provider", "gitlab"],
			);
			expect(result.exitCode).not.toBe(0);
			expect(result.stderr).toContain("Restored the local Code hook file");
			expect(await readFile(box.hooks, "utf8")).toBe(original);
			expect(await exists(box.skills)).toBe(false);
			const leftovers = (await readdir(box.root)).filter((name) =>
				name.startsWith(".delivery-"),
			);
			expect(leftovers).toEqual([]);
		});
	});

	test("a failure after setup keeps the previous read-only install and its hook file", async () => {
		await withBox(async (box) => {
			expect((await install(box)).exitCode).toBe(0);
			const original = `${JSON.stringify({ theme: "dark" })}\n`;
			await writeHooks(box, original);
			const blocker = join(box.root, "not-a-directory");
			await writeFile(blocker, "file");
			const result = await install(
				box,
				{
					DELIVERY_BIN_DIR: join(blocker, "bin"),
				},
				PACK_ROOT,
				["--provider", "gitlab"],
			);
			expect(result.exitCode).not.toBe(0);
			expect(await readFile(box.hooks, "utf8")).toBe(original);
			expect(await exists(join(box.factory, ".mutation-guard-enforced"))).toBe(
				false,
			);
			expect((await diagnose(box)).profile).toBe("read-only");
		});
	});

	test("a failure after setup restores the original hook file with its stale preload and mode", async () => {
		await withBox(async (box) => {
			const flag = `--preload ${join(box.factory, "host", "no-agent-summary.js")}`;
			const original = `${JSON.stringify({ env: { BUN_OPTIONS: `${flag} --smol` } })}\n`;
			await writeHooks(box, original);
			await chmod(box.hooks, 0o644);
			const blocker = join(box.root, "not-a-directory");
			await writeFile(blocker, "file");
			const result = await install(
				box,
				{
					DELIVERY_BIN_DIR: join(blocker, "bin"),
				},
				PACK_ROOT,
				["--provider", "gitlab"],
			);
			expect(result.exitCode).not.toBe(0);
			expect(await readFile(box.hooks, "utf8")).toBe(original);
			expect((await lstat(box.hooks)).mode & 0o777).toBe(0o644);
		});
	});

	test("a failure after setup puts the native agents folder back", async () => {
		await withBox(async (box) => {
			const blocker = join(box.root, "not-a-directory");
			await writeFile(blocker, "file");
			const fail = { DELIVERY_BIN_DIR: join(blocker, "bin") };

			await writeHooks(box, "{}\n");
			const fresh = await install(box, fail, PACK_ROOT, [
				"--provider",
				"gitlab",
			]);
			expect(fresh.exitCode).not.toBe(0);
			expect(await exists(box.agents)).toBe(false);

			await mkdir(box.agents, { recursive: true });
			await writeFile(join(box.agents, "mine.md"), "mine\n");
			const withOwn = await install(box, fail, PACK_ROOT, [
				"--provider",
				"gitlab",
			]);
			expect(withOwn.exitCode).not.toBe(0);
			expect(await readdir(box.agents)).toEqual(["mine.md"]);

			expect((await install(box)).exitCode).toBe(0);
			const installed = (await readdir(box.agents)).sort();
			await writeFile(
				join(box.agents, "implementer.md"),
				"locally edited, still managed\n",
			);
			const upgrade = await install(box, fail, PACK_ROOT, [
				"--provider",
				"gitlab",
			]);
			expect(upgrade.exitCode).not.toBe(0);
			expect((await readdir(box.agents)).sort()).toEqual(installed);
			expect(await readFile(join(box.agents, "implementer.md"), "utf8")).toBe(
				"locally edited, still managed\n",
			);
		});
	});

	test("a failed install keeps a linked hook file a link and restores its target", async () => {
		await withBox(async (box) => {
			const real = join(box.root, "managed-settings.json");
			const original = `${JSON.stringify({ managed: true })}\n`;
			await writeFile(real, original);
			await mkdir(join(box.hooks, ".."), { recursive: true });
			await symlink(real, box.hooks);
			const blocker = join(box.root, "not-a-directory");
			await writeFile(blocker, "file");
			const result = await install(
				box,
				{
					DELIVERY_BIN_DIR: join(blocker, "bin"),
				},
				PACK_ROOT,
				["--provider", "gitlab"],
			);
			expect(result.exitCode).not.toBe(0);
			expect((await lstat(box.hooks)).isSymbolicLink()).toBe(true);
			expect(await readlink(box.hooks)).toBe(real);
			expect(await readFile(real, "utf8")).toBe(original);
		});
	});

	test("a rollback that fails keeps the saved copies and names their folder", async () => {
		await withBox(async (box) => {
			const original = `${JSON.stringify({ theme: "dark" })}\n`;
			await writeHooks(box, original);
			const pack = await copyPack(box);
			await writeFile(
				join(pack, "adapters", "claude-desktop", "rollback.sh"),
				"#!/usr/bin/env bash\nexit 1\n",
			);
			const blocker = join(box.root, "not-a-directory");
			await writeFile(blocker, "file");
			const result = await install(
				box,
				{ DELIVERY_BIN_DIR: join(blocker, "bin") },
				pack,
			);
			expect(result.exitCode).not.toBe(0);
			const kept = (await readdir(box.root)).filter((name) =>
				name.startsWith(".delivery-scratch."),
			);
			expect(kept).toHaveLength(1);
			const folder = join(box.root, kept[0] as string);
			expect(result.stderr).toContain(folder);
			expect(await readFile(join(folder, "hooks-before"), "utf8")).toBe(
				original,
			);
		});
	});

	test("a successful install leaves no scratch folder behind", async () => {
		await withBox(async (box) => {
			await writeHooks(box, "{}\n");
			expect((await install(box)).exitCode).toBe(0);
			expect(
				(await readdir(box.root)).filter((name) =>
					name.startsWith(".delivery-"),
				),
			).toEqual([]);
		});
	});

	test("an agents path that is a file or a dangling link is never deleted", async () => {
		await withBox(async (box) => {
			const original = `${JSON.stringify({ theme: "dark" })}\n`;
			await writeHooks(box, original);
			await writeFile(box.agents, "USER DATA\n");
			const result = await install(box);
			expect(result.exitCode).not.toBe(0);
			expect(await readFile(box.agents, "utf8")).toBe("USER DATA\n");
			expect(await readFile(box.hooks, "utf8")).toBe(original);
		});
		await withBox(async (box) => {
			const original = `${JSON.stringify({ theme: "dark" })}\n`;
			await writeHooks(box, original);
			const missing = join(box.root, "unmounted-volume", "agents");
			await symlink(missing, box.agents);
			const result = await install(box);
			expect(result.exitCode).not.toBe(0);
			expect(await readlink(box.agents)).toBe(missing);
			expect(await readFile(box.hooks, "utf8")).toBe(original);
		});
	});

	test("a failed install keeps a linked agents folder a link and restores its target", async () => {
		await withBox(async (box) => {
			const original = `${JSON.stringify({ theme: "dark" })}\n`;
			await writeHooks(box, original);
			const real = join(box.root, "dotfiles-agents");
			await mkdir(real, { recursive: true });
			await writeFile(join(real, "my agent.md"), "user agent\n");
			await symlink(real, box.agents);

			expect((await install(box)).exitCode).toBe(0);
			const installed = (await readdir(real)).sort();
			await writeFile(
				join(real, "implementer.md"),
				"locally edited through symlink\n",
			);

			const blocker = join(box.root, "not-a-directory");
			await writeFile(blocker, "file");
			const upgrade = await install(
				box,
				{
					DELIVERY_BIN_DIR: join(blocker, "bin"),
				},
				PACK_ROOT,
				["--provider", "gitlab"],
			);
			expect(upgrade.exitCode).not.toBe(0);
			expect((await lstat(box.agents)).isSymbolicLink()).toBe(true);
			expect(await readlink(box.agents)).toBe(real);
			expect((await readdir(real)).sort()).toEqual(installed);
			expect(await readFile(join(real, "implementer.md"), "utf8")).toBe(
				"locally edited through symlink\n",
			);
			expect(await readFile(join(real, "my agent.md"), "utf8")).toBe(
				"user agent\n",
			);
		});
	});

	test.skipIf(isRoot)(
		"an agents folder that cannot be copied keeps every user agent file",
		async () => {
			await withBox(async (box) => {
				const original = `${JSON.stringify({ theme: "dark" })}\n`;
				await writeHooks(box, original);
				await mkdir(box.agents, { recursive: true });
				await writeFile(join(box.agents, "mine.md"), "mine\n");
				await writeFile(join(box.agents, "locked.md"), "locked\n");
				await chmod(join(box.agents, "locked.md"), 0o000);
				const result = await install(box);
				expect(result.exitCode).not.toBe(0);
				expect(await readFile(join(box.agents, "mine.md"), "utf8")).toBe(
					"mine\n",
				);
				expect((await readdir(box.agents)).sort()).toEqual([
					"locked.md",
					"mine.md",
				]);
				expect(await readFile(box.hooks, "utf8")).toBe(original);
			});
		},
	);

	test("an agent name conflict fails the install and leaves the hook file unchanged", async () => {
		await withBox(async (box) => {
			const original = `${JSON.stringify({ theme: "dark" })}\n`;
			await writeHooks(box, original);
			await mkdir(box.agents, { recursive: true });
			await writeFile(join(box.agents, "implementer.md"), "mine\n");
			const result = await install(box);
			expect(result.exitCode).not.toBe(0);
			expect(`${result.stdout}${result.stderr}`).toContain(
				"refusing to replace agents",
			);
			expect(await readFile(box.hooks, "utf8")).toBe(original);
			expect(await readFile(join(box.agents, "implementer.md"), "utf8")).toBe(
				"mine\n",
			);
		});
	});
});

describe("a stale agent-summary preload from the other Claude adapter", () => {
	test("is removed on a declared read-only install while the rest of the file is untouched", async () => {
		await withBox(async (box) => {
			expect((await install(box)).exitCode).toBe(0);
			const manifestPath = join(box.factory, "runtime-manifest.json");
			const manifest = await readJson(manifestPath);
			await writeFile(
				manifestPath,
				`${JSON.stringify({ ...manifest, profile: "read-only" }, null, 2)}\n`,
			);
			const flag = `--preload ${join(box.factory, "host", "no-agent-summary.js")}`;
			await writeHooks(
				box,
				`${JSON.stringify({ theme: "dark", env: { BUN_OPTIONS: flag } })}\n`,
			);
			const result = await install(box);
			expect(result.exitCode, result.stderr).toBe(0);
			const settings = await readJson(box.hooks);
			expect(settings).toEqual({ theme: "dark" });
			expect(claudeSettingsContainGuard(settings, box.factory)).toBe(false);
		});
	});

	test("is restored with the rest of the file when a later install step fails", async () => {
		await withBox(async (box) => {
			expect((await install(box)).exitCode).toBe(0);
			const manifestPath = join(box.factory, "runtime-manifest.json");
			const manifest = await readJson(manifestPath);
			await writeFile(
				manifestPath,
				`${JSON.stringify({ ...manifest, profile: "read-only" }, null, 2)}\n`,
			);
			const flag = `--preload ${join(box.factory, "host", "no-agent-summary.js")}`;
			const original = `${JSON.stringify({ env: { BUN_OPTIONS: flag } })}\n`;
			await writeHooks(box, original);
			const blocker = join(box.root, "not-a-directory");
			await writeFile(blocker, "file");
			const result = await install(
				box,
				{
					DELIVERY_BIN_DIR: join(blocker, "bin"),
				},
				PACK_ROOT,
				["--provider", "gitlab"],
			);
			expect(result.exitCode).not.toBe(0);
			expect(await readFile(box.hooks, "utf8")).toBe(original);
		});
	});

	test("is removed from the hook file and the other settings are kept", async () => {
		await withBox(async (box) => {
			const flag = `--preload ${join(box.factory, "host", "no-agent-summary.js")}`;
			await writeHooks(
				box,
				`${JSON.stringify({ env: { BUN_OPTIONS: `${flag} --smol`, KEEP: "1" } })}\n`,
			);
			const result = await install(box);
			expect(result.exitCode, result.stderr).toBe(0);
			const settings = await readJson(box.hooks);
			expect(settings.env).toEqual({ BUN_OPTIONS: "--smol", KEEP: "1" });
			expect(claudeSettingsContainGuard(settings, box.factory)).toBe(true);
		});
		await withBox(async (box) => {
			const flag = `--preload ${join(box.factory, "host", "no-agent-summary.js")}`;
			await writeHooks(
				box,
				`${JSON.stringify({ env: { BUN_OPTIONS: flag } })}\n`,
			);
			const result = await install(box);
			expect(result.exitCode, result.stderr).toBe(0);
			expect((await readJson(box.hooks)).env).toBeUndefined();
		});
	});
});

async function runSync(
	box: Box,
	args: string[],
	env: Record<string, string | undefined> = {},
): Promise<Run> {
	const merged: Record<string, string> = {
		...baseEnv(),
		...box.env,
		CURSOR_PLUGIN_DIR: join(box.root, ".isolated-plugin"),
		CURSOR_AGENT_STORE: join(box.root, ".isolated-store"),
	};
	for (const [key, value] of Object.entries(env)) {
		if (value === undefined) delete merged[key];
		else merged[key] = value;
	}
	return spawn(["bash", syncScript, ...args], merged);
}

describe("multi-host sync", () => {
	test("discovers and verifies a full-lifecycle desktop target", async () => {
		await withBox(async (box) => {
			await writeHooks(box, "{}\n");
			expect((await install(box)).exitCode).toBe(0);
			const dry = await runSync(box, ["--dry-run"]);
			expect(dry.exitCode, dry.stderr).toBe(0);
			expect(dry.stdout).toContain(`claude-desktop (desktop) -> ${box.skills}`);

			const result = await runSync(box, []);
			expect(result.exitCode, result.stderr).toBe(0);
			expect(result.stdout).toContain("==> Syncing claude-desktop (desktop)");
			expect(result.stdout).toContain("hooks=verified");
			expect(result.stdout).toContain("Synced 1/1 targets");
			expect(
				claudeSettingsContainGuard(await readJson(box.hooks), box.factory),
			).toBe(true);
		});
	});

	test("verifies a read-only desktop target without failing", async () => {
		await withBox(async (box) => {
			expect((await install(box)).exitCode).toBe(0);
			const result = await runSync(box, []);
			expect(result.exitCode, `${result.stdout}${result.stderr}`).toBe(0);
			expect(result.stdout).toContain("hooks=read-only");
			expect(result.stdout).toContain("Synced 1/1 targets");
			expect(await exists(box.hooks)).toBe(false);
		});
	});

	test("keeps the adapter a shared CLI skills directory records", async () => {
		await withBox(async (box) => {
			const shared = join(box.root, "shared-claude-skills");
			const install1 = await install(box, {
				DELIVERY_DESKTOP_SKILLS_DIR: shared,
			});
			expect(install1.exitCode, install1.stderr).toBe(0);
			const cliSettings = join(box.root, "cli-settings.json");
			const result = await runSync(box, [], {
				DELIVERY_DESKTOP_SKILLS_DIR: undefined,
				CLAUDE_SKILLS_DIR: shared,
				CLAUDE_SETTINGS_FILE: cliSettings,
				CLAUDE_AGENTS_DIR: join(box.root, "cli-agents"),
			});
			expect(result.exitCode, `${result.stdout}${result.stderr}`).toBe(0);
			expect(result.stdout).toContain("claude-desktop");
			expect(result.stdout).toContain("hooks=read-only");
			expect(
				(await readJson(join(shared, "_factory", "runtime-manifest.json")))
					.adapter,
			).toBe("claude-desktop");
			expect(await exists(cliSettings)).toBe(false);
			expect(await exists(join(box.root, "cli-agents"))).toBe(false);
			expect(
				await exists(join(shared, "_factory", "host", "no-agent-summary.js")),
			).toBe(false);
		});
	});

	test("fails a desktop target whose hook file cannot be verified", async () => {
		await withBox(async (box) => {
			await writeHooks(box, "{}\n");
			expect((await install(box)).exitCode).toBe(0);
			await writeHooks(box, "{ broken");
			const result = await runSync(box, []);
			expect(result.exitCode).not.toBe(0);
			expect(`${result.stdout}${result.stderr}`).toContain("claude-desktop");
			expect(result.stdout).toContain("✗ claude-desktop");
			expect(result.stdout).not.toContain("hooks=verified");
		});
	});

	test("keeps the verified label for other adapters", async () => {
		await withBox(async (box) => {
			const cursorDir = join(box.root, "cursor-skills");
			const result = await runSync(box, ["--target", `cursor:${cursorDir}`], {
				CURSOR_HOOKS_FILE: join(box.root, "cursor-hooks.json"),
			});
			expect(result.exitCode, `${result.stdout}${result.stderr}`).toBe(0);
			expect(result.stdout).toContain("hooks=verified");
		});
	});
});

describe("adapter declaration and generic boundary", () => {
	const raw = JSON.parse(
		readFileSync(
			join(PACK_ROOT, "adapters", "claude-desktop", "adapter.json"),
			"utf8",
		),
	) as unknown;

	test("routes diagnosis to the adapter-specific check", () => {
		expect(validateAdapterManifest(raw, "claude-desktop")).toEqual([]);
		const unenforced = adapterRuntimeManifest(raw, "claude-desktop");
		const enforced = adapterRuntimeManifest(raw, "claude-desktop", {
			mutationGuardVerified: true,
		});
		for (const manifest of [unenforced, enforced]) {
			expect(manifest.adapter).toBe("claude-desktop");
			expect(manifest.capabilities["mutation.guard"]).toMatchObject({
				available: true,
			});
			expect(manifest.capabilities["mutation.guard"]?.invocation).toContain(
				"claude-desktop",
			);
		}
		expect(unenforced.capabilities["mutation.guard"]?.enforcement).toBe(
			"unenforced",
		);
		expect(enforced.capabilities["mutation.guard"]?.enforcement).toBe(
			"enforced",
		);
	});

	test("keeps the product name out of generic text and lists the adapter in installer help", async () => {
		expect(scanGenericBoundary(PACK_ROOT)).toEqual([]);
		for (const file of listGenericBoundaryFiles(PACK_ROOT)) {
			const text = await readFile(join(PACK_ROOT, file), "utf8");
			expect(text, file).not.toMatch(/claude[\s-]*desktop/i);
		}
		const help = await spawn(
			["bash", join(PACK_ROOT, "install.sh"), "--help"],
			baseEnv(),
		);
		expect(help.exitCode).toBe(0);
		expect(help.stdout).toMatch(/adapters:.*claude-desktop/);
	});
});
