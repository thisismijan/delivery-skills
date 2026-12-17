import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(20_000);

const installer = join(import.meta.dir, "..", "..", "install.sh");
const rootDir = join(import.meta.dir, "..", "..");
const readme = readFileSync(join(rootDir, "README.md"), "utf8");

async function pathExists(path: string): Promise<boolean> {
	return lstat(path).then(
		() => true,
		() => false,
	);
}

async function runInstaller(
	args: string[],
	env: Record<string, string>,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
	const proc = Bun.spawn(["bash", installer, ...args], {
		cwd: rootDir,
		env: {
			...process.env,
			DELIVERY_INSTALL_SKIP_BUN: "1",
			...env,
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

async function withInstallRoot(
	fn: (root: string) => Promise<void>,
): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "delivery-packaging-"));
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

test("bun preflight fails closed with the pinned install command when bun is missing", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const { stdout, stderr, exitCode } = await runInstaller(
			["--skills-dir", dest],
			{
				DELIVERY_BIN_DIR: join(root, "bin"),
				DELIVERY_INSTALL_SKIP_BUN: "",
				PATH: "/usr/bin:/bin",
			},
		);
		expect(exitCode).not.toBe(0);
		expect(`${stdout}\n${stderr}`).toContain("bun-v1.4.2");
		expect(`${stdout}\n${stderr}`).toContain("https://bun.sh/install");
		expect(await pathExists(dest)).toBe(false);
	});
});

test("refuses to install without --skills-dir and does not infer a host", async () => {
	await withInstallRoot(async (root) => {
		const cursor = join(root, "cursor-skills");
		const claude = join(root, "claude-skills");
		const { stdout, stderr, exitCode } = await runInstaller([], {
			CURSOR_SKILLS_DIR: cursor,
			CLAUDE_SKILLS_DIR: claude,
			DELIVERY_BIN_DIR: join(root, "bin"),
		});
		expect(exitCode).not.toBe(0);
		expect(`${stdout}\n${stderr}`).toMatch(/--skills-dir/);
		expect(await pathExists(cursor)).toBe(false);
		expect(await pathExists(claude)).toBe(false);
	});
});

test("--skills-dir installs generic skills and runtime beside them", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const { stdout, stderr, exitCode } = await runInstaller(
			["--skills-dir", dest],
			{ DELIVERY_BIN_DIR: join(root, "bin") },
		);
		expect(stderr).toBe("");
		expect(exitCode).toBe(0);
		expect(stdout).toContain(`Skills -> ${dest}`);
		expect(stdout).toContain(`Runtime -> ${dest}/_factory`);
		expect(stdout).toContain("Reload the host session");
		expect(stdout).toContain(
			`From the target git repository, run: bun "${dest}/_factory/scripts/doctor.ts"`,
		);
		expect(stdout).not.toMatch(/Cursor|Claude/i);
		expect(await readFile(join(dest, "groom", "SKILL.md"), "utf8")).toContain(
			"name: groom",
		);
		expect(
			await readFile(join(dest, "_factory", "RUNTIME.md"), "utf8"),
		).toMatch(/runtime/i);
		expect(
			await readFile(
				join(dest, "_factory", "scripts", "find-change.ts"),
				"utf8",
			),
		).toContain("findChange");
		expect(await pathExists(join(dest, "_factory", "node_modules"))).toBe(
			false,
		);
		expect(await pathExists(join(root, "bin", "gl-mr"))).toBe(false);
		expect(await pathExists(join(dest, "mr-review", "gl-mr"))).toBe(false);
		expect(await pathExists(join(dest, "mr-review", "gl-note"))).toBe(false);
		expect(await pathExists(join(dest, "mr-review", "cloud-setup.sh"))).toBe(
			false,
		);
		expect(await pathExists(join(dest, "providers"))).toBe(false);
		const runtime = JSON.parse(
			await readFile(join(dest, "_factory", "runtime-manifest.json"), "utf8"),
		) as {
			capabilities: Record<
				string,
				{ available: boolean; enforcement?: string }
			>;
		};
		expect(Object.keys(runtime.capabilities)).toHaveLength(8);
		expect(runtime.capabilities["process.run"]?.available).toBe(false);
		expect(runtime.capabilities["usage.read"]?.available).toBe(false);
		expect(runtime.capabilities["mutation.guard"]).toMatchObject({
			available: false,
			enforcement: "unenforced",
		});
		const managed = (await readFile(join(dest, ".delivery-managed"), "utf8"))
			.trim()
			.split("\n");
		expect(managed).toContain("groom");
		expect(managed).toContain("delivery");
		expect(managed).toContain("_factory");
	});
});

test("a production install ships dependencies and its primary CLIs run", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const installed = await runInstaller(["--skills-dir", dest], {
			DELIVERY_BIN_DIR: join(root, "bin"),
			DELIVERY_INSTALL_SKIP_BUN: "",
		});
		expect(installed.exitCode).toBe(0);
		expect(
			await pathExists(join(dest, "_factory", "node_modules", "zod")),
		).toBe(true);
		expect(
			await pathExists(join(dest, "_factory", "node_modules", "typescript")),
		).toBe(true);
		expect(
			JSON.parse(
				await readFile(join(dest, "_factory", "runtime-manifest.json"), "utf8"),
			),
		).toMatchObject({
			capabilities: {
				"process.run": { available: true, invocation: "bun" },
				"mutation.guard": {
					available: false,
					enforcement: "unenforced",
				},
			},
		});

		const next = Bun.spawn(
			[
				"bun",
				join(dest, "_factory", "scripts", "next-action.ts"),
				"WORK-1",
				"[drafted]",
			],
			{ stdout: "pipe", stderr: "pipe" },
		);
		expect(await next.exited).toBe(0);
		expect(JSON.parse(await new Response(next.stdout).text())).toMatchObject({
			kind: "run",
			verb: "execute",
		});

		const readyWave = Bun.spawn(
			[
				"bun",
				join(dest, "_factory", "scripts", "config.ts"),
				"ready-wave",
				JSON.stringify(["WORK-1", "WORK-2", "WORK-3"]),
			],
			{
				env: { ...process.env, MAX_PARALLEL_WORKTREES: "2" },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		expect(await readyWave.exited).toBe(0);
		expect(JSON.parse(await new Response(readyWave.stdout).text())).toEqual({
			dispatch: ["WORK-1", "WORK-2"],
			queued: ["WORK-3"],
			maxParallelWorktrees: 2,
		});

		const doctor = Bun.spawn(
			["bun", join(dest, "_factory", "scripts", "doctor.ts")],
			{
				cwd: rootDir,
				env: {
					...process.env,
					DELIVERY_FACTORY_ROOT: join(dest, "_factory"),
				},
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		expect(await doctor.exited).toBe(0);
		const doctorOutput = await new Response(doctor.stdout).text();
		expect(doctorOutput).toContain("READY NOW");
		expect(doctorOutput).toContain("NEEDS SETUP");
		expect(doctorOutput).toContain("HOST LIMITATION");
		expect(doctorOutput).toContain("HUMAN-OWNED");
	});
});

test("concurrent production installs serialize Bun dependency preparation", async () => {
	await withInstallRoot(async (root) => {
		const [first, second] = await Promise.all([
			runInstaller(["--skills-dir", join(root, "skills-a")], {
				DELIVERY_BIN_DIR: join(root, "bin-a"),
				DELIVERY_INSTALL_SKIP_BUN: "",
			}),
			runInstaller(["--skills-dir", join(root, "skills-b")], {
				DELIVERY_BIN_DIR: join(root, "bin-b"),
				DELIVERY_INSTALL_SKIP_BUN: "",
			}),
		]);
		expect(first.exitCode).toBe(0);
		expect(second.exitCode).toBe(0);
		expect(first.stderr).not.toContain("EEXIST");
		expect(second.stderr).not.toContain("EEXIST");
	});
});

test("reinstall replaces managed files and preserves unmanaged files and state", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const first = await runInstaller(["--skills-dir", dest], {
			DELIVERY_BIN_DIR: join(root, "bin"),
		});
		expect(first.exitCode).toBe(0);

		await writeFile(join(dest, "groom", "SKILL.md"), "stale-managed");
		await writeFile(join(dest, "operator-notes.md"), "keep-unmanaged");
		await mkdir(join(dest, "delivery", "runs"), { recursive: true });
		await mkdir(join(dest, "delivery", "candidates"), { recursive: true });
		await mkdir(join(dest, "delivery", "versions"), { recursive: true });
		await writeFile(join(dest, "delivery", "runs", "run.md"), "keep-run");
		await writeFile(
			join(dest, "delivery", "candidates", "candidate.md"),
			"keep-candidate",
		);
		await writeFile(
			join(dest, "delivery", "versions", "version.md"),
			"keep-version",
		);

		const second = await runInstaller(["--skills-dir", dest], {
			DELIVERY_BIN_DIR: join(root, "bin"),
		});
		expect(second.exitCode).toBe(0);
		expect(await readFile(join(dest, "groom", "SKILL.md"), "utf8")).toContain(
			"name: groom",
		);
		expect(await readFile(join(dest, "operator-notes.md"), "utf8")).toBe(
			"keep-unmanaged",
		);
		expect(
			await readFile(join(dest, "delivery", "runs", "run.md"), "utf8"),
		).toBe("keep-run");
		expect(
			await readFile(
				join(dest, "delivery", "candidates", "candidate.md"),
				"utf8",
			),
		).toBe("keep-candidate");
		expect(
			await readFile(join(dest, "delivery", "versions", "version.md"), "utf8"),
		).toBe("keep-version");
	});
});

test("unwritable destination fails without replacing an existing install", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		await mkdir(dest, { recursive: true });
		await writeFile(join(dest, "operator-notes.md"), "keep-existing");
		await chmod(dest, 0o555);

		const { stdout, stderr, exitCode } = await runInstaller(
			["--skills-dir", dest],
			{ DELIVERY_BIN_DIR: join(root, "bin") },
		);
		expect(exitCode).not.toBe(0);
		expect(`${stdout}\n${stderr}`).toMatch(/not writable|cannot be written/i);
		expect(`${stdout}\n${stderr}`).not.toMatch(
			/--cursor|--claude|--codex|--store|--all/,
		);
		expect(await readFile(join(dest, "operator-notes.md"), "utf8")).toBe(
			"keep-existing",
		);
		expect(await pathExists(join(dest, "groom"))).toBe(false);
		expect(await pathExists(join(dest, "_factory"))).toBe(false);
	});
});

test("explicit --adapter applies that adapter and unknown adapters fail closed", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const adapters = join(root, "adapters");
		await mkdir(join(adapters, "sample"), { recursive: true });
		await writeFile(
			join(adapters, "sample", "setup.sh"),
			`#!/usr/bin/env bash
set -euo pipefail
printf 'sample-adapter\\n' >"$DELIVERY_SKILLS_DIR/.adapter-marker"
`,
		);
		await chmod(join(adapters, "sample", "setup.sh"), 0o755);
		await writeFile(
			join(adapters, "sample", "adapter.json"),
			JSON.stringify({
				name: "sample",
				version: 1,
				capabilities: [
					{
						id: "process.run",
						available: true,
						mode: "native",
					},
					{
						id: "agent.dispatch",
						available: false,
						mode: "unavailable",
					},
					{
						id: "model.inventory",
						available: false,
						mode: "unavailable",
					},
					{
						id: "forge.change",
						available: false,
						mode: "unavailable",
					},
					{
						id: "tracker.item",
						available: false,
						mode: "unavailable",
					},
					{
						id: "review.publish",
						available: false,
						mode: "unavailable",
					},
					{
						id: "usage.read",
						available: false,
						mode: "unavailable",
					},
					{
						id: "mutation.guard",
						available: false,
						mode: "unenforced",
					},
				],
			}),
		);

		const missing = await runInstaller(
			["--skills-dir", dest, "--adapter", "missing-adapter"],
			{
				DELIVERY_BIN_DIR: join(root, "bin"),
				DELIVERY_ADAPTERS_DIR: adapters,
			},
		);
		expect(missing.exitCode).not.toBe(0);
		expect(`${missing.stdout}\n${missing.stderr}`).toMatch(
			/unknown adapter|adapter not found/i,
		);
		expect(await pathExists(dest)).toBe(false);

		const applied = await runInstaller(
			["--skills-dir", dest, "--adapter", "sample"],
			{
				DELIVERY_BIN_DIR: join(root, "bin"),
				DELIVERY_ADAPTERS_DIR: adapters,
			},
		);
		expect(applied.exitCode).toBe(0);
		expect(applied.stdout).toContain("Adapter sample");
		expect(await readFile(join(dest, ".adapter-marker"), "utf8")).toBe(
			"sample-adapter\n",
		);
		expect(
			JSON.parse(
				await readFile(join(dest, "_factory", "runtime-manifest.json"), "utf8"),
			),
		).toMatchObject({
			version: 1,
			capabilities: {
				"mutation.guard": {
					available: false,
					enforcement: "unenforced",
				},
			},
		});
		expect(await readFile(join(dest, "groom", "SKILL.md"), "utf8")).toContain(
			"name: groom",
		);
	});
});

test("adapter setup failure restores the previous installation", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const adapters = join(root, "adapters");
		expect(
			(
				await runInstaller(["--skills-dir", dest], {
					DELIVERY_BIN_DIR: join(root, "bin"),
				})
			).exitCode,
		).toBe(0);
		await writeFile(join(dest, "operator-notes.md"), "preserve me");
		await mkdir(join(adapters, "broken"), { recursive: true });
		await writeFile(
			join(adapters, "broken", "setup.sh"),
			`#!/usr/bin/env bash
set -euo pipefail
printf 'partial\\n' >"$DELIVERY_SKILLS_DIR/.partial-adapter"
exit 1
`,
		);
		await chmod(join(adapters, "broken", "setup.sh"), 0o755);

		const failed = await runInstaller(
			["--skills-dir", dest, "--adapter", "broken"],
			{
				DELIVERY_BIN_DIR: join(root, "bin"),
				DELIVERY_ADAPTERS_DIR: adapters,
			},
		);
		expect(failed.exitCode).not.toBe(0);
		expect(await readFile(join(dest, "operator-notes.md"), "utf8")).toBe(
			"preserve me",
		);
		expect(await pathExists(join(dest, ".partial-adapter"))).toBe(false);
		expect(await readFile(join(dest, "groom", "SKILL.md"), "utf8")).toContain(
			"name: groom",
		);
	});
});

test("a direct cursor adapter install does not infer a forge provider", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const bin = join(root, "bin");
		const { stdout, exitCode } = await runInstaller(
			["--skills-dir", dest, "--adapter", "cursor"],
			{
				DELIVERY_BIN_DIR: bin,
				CURSOR_HOOKS_FILE: join(root, "cursor-hooks.json"),
			},
		);
		expect(exitCode).toBe(0);
		expect(stdout).toContain("Adapter cursor");
		expect(stdout).toContain("Cursor mutation hook");
		expect(await pathExists(join(bin, "gl-mr"))).toBe(false);
		expect(await pathExists(join(bin, "gl-note"))).toBe(false);
		expect(
			JSON.parse(
				await readFile(join(dest, "_factory", "runtime-manifest.json"), "utf8"),
			),
		).toMatchObject({
			capabilities: {
				"forge.change": { available: false },
				"review.publish": { available: false },
				"mutation.guard": {
					available: true,
					enforcement: "enforced",
				},
			},
		});
	});
});

test("a direct codex adapter install does not infer a forge provider", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const bin = join(root, "bin");
		const { stdout, exitCode } = await runInstaller(
			["--skills-dir", dest, "--adapter", "codex"],
			{
				DELIVERY_BIN_DIR: bin,
				CODEX_HOOKS_FILE: join(root, "codex-hooks.json"),
				CODEX_AGENTS_DIR: join(root, "codex-agents"),
			},
		);
		expect(exitCode).toBe(0);
		expect(stdout).toContain("Adapter codex");
		expect(stdout).toContain("Codex mutation hook");
		expect(await pathExists(join(bin, "gl-mr"))).toBe(false);
		expect(await pathExists(join(bin, "gl-note"))).toBe(false);
		expect(
			JSON.parse(
				await readFile(join(dest, "_factory", "runtime-manifest.json"), "utf8"),
			),
		).toMatchObject({
			adapter: "codex",
			capabilities: {
				"forge.change": { available: false },
				"review.publish": { available: false },
				"mutation.guard": {
					available: true,
					enforcement: "enforced",
				},
			},
		});
	});
});

test("explicit --provider installs that provider and generic install includes none", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const bin = join(root, "bin");
		const generic = await runInstaller(["--skills-dir", dest], {
			DELIVERY_BIN_DIR: bin,
		});
		expect(generic.exitCode).toBe(0);
		expect(await pathExists(join(bin, "gl-mr"))).toBe(false);
		expect(await pathExists(join(dest, "mr-review", "gl-mr"))).toBe(false);

		const missing = await runInstaller(
			["--skills-dir", dest, "--provider", "missing-provider"],
			{ DELIVERY_BIN_DIR: bin },
		);
		expect(missing.exitCode).not.toBe(0);
		expect(`${missing.stdout}\n${missing.stderr}`).toMatch(
			/unknown provider|provider not found/i,
		);

		const selected = await runInstaller(
			["--skills-dir", dest, "--provider", "gitlab"],
			{
				DELIVERY_BIN_DIR: bin,
				GITLAB_TOKEN: "test-token",
				PATH: `${bin}:${process.env.PATH ?? ""}`,
			},
		);
		expect(selected.exitCode).toBe(0);
		expect(selected.stdout).toContain("Provider gitlab: ready");
		expect(selected.stdout).not.toContain("test-token");
		expect(await pathExists(join(bin, "gitlab-forge"))).toBe(true);
		expect(await pathExists(join(bin, "gitlab-work-item"))).toBe(true);
		expect(await pathExists(join(bin, "gitlab-host.ts"))).toBe(true);
		expect(await pathExists(join(bin, "gl-mr"))).toBe(false);
		expect(await pathExists(join(bin, "gl-note"))).toBe(false);
		for (const tool of ["gitlab-forge", "gitlab-work-item", "gitlab-host.ts"]) {
			const installed = await readFile(join(bin, tool), "utf8");
			expect(installed).not.toContain(rootDir);
			expect(installed).not.toContain("DELIVERY_PACK_ROOT");
		}
		const runtime = JSON.parse(
			await readFile(join(dest, "_factory", "runtime-manifest.json"), "utf8"),
		) as {
			capabilities: Record<
				string,
				{
					available: boolean;
					mode?: string;
					invocation?: string;
					provider?: string;
				}
			>;
		};
		expect(runtime.capabilities["forge.change"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(bin, "gitlab-forge")}`,
			provider: "gitlab",
		});
		expect(runtime.capabilities["review.publish"]).toEqual(
			runtime.capabilities["forge.change"],
		);
		expect(runtime.capabilities["tracker.item"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(bin, "gitlab-work-item")}`,
			provider: "gitlab",
		});
	});
});

test("explicit --provider jira installs jira-tracker and advertises tracker.item", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const bin = join(root, "bin");
		const selected = await runInstaller(
			["--skills-dir", dest, "--provider", "jira"],
			{
				DELIVERY_BIN_DIR: bin,
				JIRA_SITE: "https://acme.atlassian.net",
				JIRA_EMAIL: "ada@example.test",
				JIRA_API_TOKEN: "test-token",
				PATH: `${bin}:${process.env.PATH ?? ""}`,
			},
		);
		expect(selected.exitCode).toBe(0);
		expect(selected.stdout).toContain("Provider jira: ready");
		expect(selected.stdout).not.toContain("test-token");
		expect(await pathExists(join(bin, "jira-tracker"))).toBe(true);
		const installed = await readFile(join(bin, "jira-tracker"), "utf8");
		expect(installed).not.toContain(rootDir);
		expect(installed).not.toContain("DELIVERY_PACK_ROOT");
		expect(installed.startsWith("#!/usr/bin/env bun")).toBe(true);
		const runtime = JSON.parse(
			await readFile(join(dest, "_factory", "runtime-manifest.json"), "utf8"),
		) as {
			capabilities: Record<
				string,
				{
					available: boolean;
					mode?: string;
					invocation?: string;
					provider?: string;
				}
			>;
		};
		expect(runtime.capabilities["tracker.item"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(bin, "jira-tracker")}`,
			provider: "jira",
		});
	});
});

test("explicit --provider github substantiates forge, review, and tracker", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const bin = join(root, "bin");
		const selected = await runInstaller(
			["--skills-dir", dest, "--provider", "github"],
			{
				DELIVERY_BIN_DIR: bin,
				GITHUB_TOKEN: "test-token",
				PATH: `${bin}:${process.env.PATH ?? ""}`,
			},
		);
		expect(selected.exitCode).toBe(0);
		expect(selected.stdout).toContain("Provider github: ready");
		expect(selected.stdout).not.toContain("test-token");
		expect(await pathExists(join(bin, "github-forge"))).toBe(true);
		expect(await pathExists(join(bin, "github-tracker"))).toBe(true);
		expect(await pathExists(join(bin, "github-client.ts"))).toBe(true);
		for (const tool of ["github-forge", "github-tracker", "github-client.ts"]) {
			const installed = await readFile(join(bin, tool), "utf8");
			expect(installed).not.toContain(rootDir);
			expect(installed).not.toContain("DELIVERY_PACK_ROOT");
		}
		const runtime = JSON.parse(
			await readFile(join(dest, "_factory", "runtime-manifest.json"), "utf8"),
		) as {
			capabilities: Record<
				string,
				{
					available: boolean;
					mode?: string;
					invocation?: string;
					provider?: string;
				}
			>;
		};
		expect(runtime.capabilities["forge.change"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(bin, "github-forge")}`,
			provider: "github",
		});
		expect(runtime.capabilities["review.publish"]).toEqual(
			runtime.capabilities["forge.change"],
		);
		expect(runtime.capabilities["tracker.item"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(bin, "github-tracker")}`,
			provider: "github",
		});
	});
});

test("README documents --skills-dir and optional --adapter without named hosts", () => {
	expect(readme).toContain("./install.sh --skills-dir");
	expect(readme).toContain("--adapter");
	expect(readme).toContain("--provider");
	expect(readme).toContain("docs/README.md");
	expect(readme).not.toMatch(/\bCursor\b/);
	expect(readme).not.toMatch(/\bClaude\b/);
	expect(readme).not.toMatch(/\bCodex\b/);
});

test("installer help lists adapters and repeatable providers", async () => {
	const { stdout, stderr, exitCode } = await runInstaller(["--help"], {
		DELIVERY_BIN_DIR: "/tmp",
	});
	expect(exitCode).toBe(0);
	expect(stderr).toBe("");
	expect(stdout).toContain("--skills-dir");
	expect(stdout).toContain("--provider may be repeated");
	expect(stdout).toMatch(/adapters:.*cursor/);
	expect(stdout).toMatch(/adapters:.*codex/);
	expect(stdout).toMatch(/providers:.*github/);
	expect(stdout).toMatch(/providers:.*gitlab/);
	expect(stdout).toMatch(/providers:.*jira/);
	expect(stdout).toMatch(/providers:.*linear/);
	expect(stdout).toMatch(/providers:.*sentry/);
	expect(stdout).toMatch(/providers:.*datadog/);
});

test("the installed runtime carries its libraries without node_modules/.bin links", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const { exitCode, stderr } = await runInstaller(["--skills-dir", dest], {
			DELIVERY_BIN_DIR: join(root, "bin"),
			DELIVERY_INSTALL_SKIP_BUN: "",
		});
		expect([exitCode, stderr]).toEqual([0, expect.any(String)]);
		expect(
			await pathExists(
				join(dest, "_factory", "node_modules", "zod", "package.json"),
			),
		).toBe(true);
		expect(
			await pathExists(join(dest, "_factory", "node_modules", ".bin")),
		).toBe(false);
	});
});

test("the installed runtime omits evaluations, tests, fixtures, and development dependencies", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const { exitCode, stderr } = await runInstaller(["--skills-dir", dest], {
			DELIVERY_BIN_DIR: join(root, "bin"),
			DELIVERY_INSTALL_SKIP_BUN: "",
		});
		expect([exitCode, stderr]).toEqual([0, expect.any(String)]);
		const factory = join(dest, "_factory");
		expect(await pathExists(join(factory, "evaluations"))).toBe(false);
		expect(await pathExists(join(factory, "scripts", "fixtures"))).toBe(false);
		expect(await pathExists(join(factory, ".delivery-bun-install.lock"))).toBe(
			false,
		);
		const tests = Array.from(
			new Bun.Glob("scripts/**/*.test.ts").scanSync({ cwd: factory }),
		);
		expect(tests).toEqual([]);
		expect(await pathExists(join(factory, "node_modules", "@biomejs"))).toBe(
			false,
		);
		expect(await pathExists(join(factory, "node_modules", "@types"))).toBe(
			false,
		);
		expect(await pathExists(join(factory, "node_modules", "zod"))).toBe(true);
		const env = { ...process.env };
		for (const name of [
			"DELIVERY_LEVEL",
			"DELIVERY_STATE_ROOT",
			"DELIVERY_WORKER_JOURNAL",
			"FACTORY_ROOT",
		]) {
			delete env[name];
		}
		const help = Bun.spawnSync(
			["bun", join(factory, "scripts", "doctor.ts"), "--help"],
			{ cwd: root, env, stdout: "pipe", stderr: "pipe" },
		);
		expect(help.stderr.toString()).not.toMatch(/Cannot find (module|package)/);
		const config = Bun.spawnSync(
			["bun", join(factory, "scripts", "config.ts")],
			{ cwd: root, env, stdout: "pipe", stderr: "pipe" },
		);
		const configErr = config.stderr.toString();
		expect(configErr).not.toMatch(/Cannot find (module|package)/);
		expect(config.exitCode, configErr).toBe(0);
		expect(JSON.parse(config.stdout.toString()).level).toBe("standard");
	});
});

test("an offline install copies production modules from the checkout without the package cache", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const cache = join(root, "empty-cache");
		await mkdir(cache, { recursive: true });
		const { exitCode, stderr } = await runInstaller(["--skills-dir", dest], {
			DELIVERY_BIN_DIR: join(root, "bin"),
			DELIVERY_INSTALL_SKIP_BUN: "",
			BUN_INSTALL_CACHE_DIR: cache,
			NPM_CONFIG_REGISTRY: "http://127.0.0.1:9/",
		});
		expect(exitCode, stderr).toBe(0);
		const modules = join(dest, "_factory", "node_modules");
		expect(await pathExists(join(modules, "zod", "package.json"))).toBe(true);
		expect(await pathExists(join(modules, "typescript", "package.json"))).toBe(
			true,
		);
		expect(await pathExists(join(modules, "@biomejs"))).toBe(false);
		expect(await pathExists(join(modules, "@types"))).toBe(false);
		expect(await pathExists(join(modules, ".bin"))).toBe(false);
	});
});

async function leftovers(parent: string): Promise<string[]> {
	return (await readdir(parent)).filter(
		(name) =>
			name.startsWith(".delivery-backup.") ||
			name.startsWith(".delivery-install."),
	);
}

test("a failed swap restores the previous skills directory", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		await mkdir(dest, { recursive: true });
		await writeFile(join(dest, "keep.txt"), "prior");
		const shim = join(root, "shim");
		await mkdir(shim, { recursive: true });
		const realMv = Bun.which("mv") ?? "/bin/mv";
		await writeFile(
			join(shim, "mv"),
			`#!/usr/bin/env bash\nif [[ "$1" == *.delivery-install.* && "$2" == "${dest}" ]]; then exit 1; fi\nexec ${realMv} "$@"\n`,
		);
		await chmod(join(shim, "mv"), 0o755);
		const { exitCode } = await runInstaller(["--skills-dir", dest], {
			DELIVERY_BIN_DIR: join(root, "bin"),
			PATH: `${shim}:${process.env.PATH}`,
		});
		expect(exitCode).not.toBe(0);
		expect(await readFile(join(dest, "keep.txt"), "utf8")).toBe("prior");
		expect(await pathExists(join(dest, "_factory"))).toBe(false);
		expect(await leftovers(root)).toEqual([]);
	});
});

test.skipIf(process.getuid?.() === 0)(
	"a backup that cannot be removed leaves the new install intact",
	async () => {
		await withInstallRoot(async (root) => {
			const dest = join(root, "skills");
			const locked = join(dest, "notes", "locked");
			await mkdir(locked, { recursive: true });
			await writeFile(join(locked, "keep.txt"), "prior");
			await chmod(locked, 0o555);
			const { exitCode, stderr } = await runInstaller(["--skills-dir", dest], {
				DELIVERY_BIN_DIR: join(root, "bin"),
			});
			expect(exitCode, stderr).toBe(0);
			expect(stderr).toContain(
				"could not remove the previous skills directory backup",
			);
			const backups = (await leftovers(root)).filter((name) =>
				name.startsWith(".delivery-backup."),
			);
			expect(backups.length).toBe(1);
			expect(stderr).toContain(join(root, backups[0] ?? ""));
			expect(
				await pathExists(join(dest, "_factory", "scripts", "doctor.ts")),
			).toBe(true);
			expect(await pathExists(join(dest, "delivery", "SKILL.md"))).toBe(true);
			expect(await readFile(join(locked, "keep.txt"), "utf8")).toBe("prior");
		});
	},
);

test("installer records the selected adapter name and omits it otherwise", async () => {
	await withInstallRoot(async (root) => {
		const read = async (dest: string) =>
			JSON.parse(
				await readFile(join(dest, "_factory", "runtime-manifest.json"), "utf8"),
			);
		const env = {
			DELIVERY_BIN_DIR: join(root, "bin"),
			CURSOR_HOOKS_FILE: join(root, "cursor-hooks.json"),
			CLAUDE_SETTINGS_FILE: join(root, "claude-settings.json"),
			CLAUDE_AGENTS_DIR: join(root, "claude-agents"),
			CODEX_HOOKS_FILE: join(root, "codex-hooks.json"),
			CODEX_AGENTS_DIR: join(root, "codex-agents"),
		};
		const plain = join(root, "plain");
		expect((await runInstaller(["--skills-dir", plain], env)).exitCode).toBe(0);
		expect("adapter" in (await read(plain))).toBe(false);
		for (const name of ["cursor", "claude-code", "codex"]) {
			const dest = join(root, name);
			const result = await runInstaller(
				["--skills-dir", dest, "--adapter", name],
				env,
			);
			expect(result.exitCode).toBe(0);
			expect((await read(dest)).adapter).toBe(name);
		}
	});
});

test("a provider overlay keeps the selected adapter name", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const bin = join(root, "bin");
		const { exitCode } = await runInstaller(
			["--skills-dir", dest, "--adapter", "cursor", "--provider", "gitlab"],
			{
				DELIVERY_BIN_DIR: bin,
				CURSOR_HOOKS_FILE: join(root, "cursor-hooks.json"),
				GITLAB_TOKEN: "test-token",
				PATH: `${bin}:${process.env.PATH ?? ""}`,
			},
		);
		expect(exitCode).toBe(0);
		expect(
			JSON.parse(
				await readFile(join(dest, "_factory", "runtime-manifest.json"), "utf8"),
			),
		).toMatchObject({
			adapter: "cursor",
			capabilities: { "forge.change": { available: true, provider: "gitlab" } },
		});
	});
});

test("installer rejects an invalid adapter name before any adapter setup runs", async () => {
	await withInstallRoot(async (root) => {
		const adapters = join(root, "adapters");
		const marker = join(root, "setup-ran");
		for (const name of ["Bad_Name", "evil"]) {
			await mkdir(join(adapters, name), { recursive: true });
			await writeFile(
				join(adapters, name, "setup.sh"),
				`touch ${JSON.stringify(marker)}\n`,
			);
		}
		for (const name of ["Bad_Name", "../adapters/evil", "-lead"]) {
			const dest = join(root, "skills");
			const { stderr, exitCode } = await runInstaller(
				["--skills-dir", dest, "--adapter", name],
				{
					DELIVERY_BIN_DIR: join(root, "bin"),
					DELIVERY_ADAPTERS_DIR: adapters,
				},
			);
			expect(exitCode).toBe(2);
			expect(stderr).toContain(`invalid adapter name: ${name}`);
			expect(await pathExists(dest)).toBe(false);
			expect(await pathExists(marker)).toBe(false);
		}
	});
});

test("install.sh accepts compatible newer Bun versions and fails closed on older or next-major versions", async () => {
	await withInstallRoot(async (root) => {
		const realBun = Bun.which("bun");
		if (!realBun) throw new Error("bun must be on PATH");

		const makeShim = async (name: string, reportedVersion: string) => {
			const shimDir = join(root, `shim-${name}`);
			await mkdir(shimDir, { recursive: true });
			const bunShim = join(shimDir, "bun");
			await writeFile(
				bunShim,
				`#!/usr/bin/env bash
if [[ "\${1:-}" == "--version" ]]; then
  echo "${reportedVersion}"
  exit 0
fi
exec "${realBun}" "$@"
`,
			);
			await chmod(bunShim, 0o755);
			return shimDir;
		};

		for (const bad of ["1.4.1", "2.0.0"]) {
			const shimDir = await makeShim(`bad-${bad}`, bad);
			const dest = join(root, `skills-${bad}`);
			const { stdout, stderr, exitCode } = await runInstaller(
				["--skills-dir", dest],
				{
					DELIVERY_BIN_DIR: join(root, "bin"),
					DELIVERY_INSTALL_SKIP_BUN: "",
					PATH: `${shimDir}:${process.env.PATH ?? ""}`,
				},
			);
			expect(exitCode).not.toBe(0);
			expect(`${stdout}\n${stderr}`).toContain("bun-v1.4.2");
			expect(await pathExists(dest)).toBe(false);
		}

		const goodShim = await makeShim("good-1.4.5", "1.4.5");
		const goodDest = join(root, "skills-1.4.5");
		const good = await runInstaller(["--skills-dir", goodDest], {
			DELIVERY_BIN_DIR: join(root, "bin"),
			DELIVERY_INSTALL_SKIP_BUN: "",
			PATH: `${goodShim}:${process.env.PATH ?? ""}`,
		});
		expect(good.exitCode, good.stderr).toBe(0);
		expect(good.stderr).not.toContain("doctor will keep this as a setup item");
	});
});

test("host adapter wrappers install the generic pack without forcing gitlab when --provider is omitted", async () => {
	await withInstallRoot(async (root) => {
		const bin = join(root, "bin");
		const cases = [
			{
				name: "cursor",
				script: join(rootDir, "adapters", "cursor", "install.sh"),
				dest: join(root, "cursor-skills"),
				env: {
					CURSOR_SKILLS_DIR: join(root, "cursor-skills"),
					CURSOR_HOOKS_FILE: join(root, "cursor-hooks.json"),
				},
			},
			{
				name: "cursor-plugin",
				script: join(rootDir, "adapters", "cursor", "install-plugin.sh"),
				dest: join(root, "cursor-plugin", "skills"),
				env: {
					CURSOR_PLUGIN_DIR: join(root, "cursor-plugin"),
					CURSOR_HOOKS_FILE: join(root, "cursor-plugin-hooks.json"),
				},
			},
			{
				name: "claude-code",
				script: join(rootDir, "adapters", "claude-code", "install.sh"),
				dest: join(root, "claude-skills"),
				env: {
					CLAUDE_SKILLS_DIR: join(root, "claude-skills"),
					CLAUDE_SETTINGS_FILE: join(root, "claude-settings.json"),
					CLAUDE_AGENTS_DIR: join(root, "claude-agents"),
				},
			},
			{
				name: "claude-desktop",
				script: join(rootDir, "adapters", "claude-desktop", "install.sh"),
				dest: join(root, "claude-desktop-skills"),
				env: {
					DELIVERY_DESKTOP_SKILLS_DIR: join(root, "claude-desktop-skills"),
					CLAUDE_DESKTOP_HOOKS_FILE: join(root, "missing-desktop-hooks.json"),
				},
			},
			{
				name: "codex",
				script: join(rootDir, "adapters", "codex", "install.sh"),
				dest: join(root, "codex-skills"),
				env: {
					CODEX_SKILLS_DIR: join(root, "codex-skills"),
					CODEX_HOOKS_FILE: join(root, "codex-hooks.json"),
					CODEX_AGENTS_DIR: join(root, "codex-agents"),
				},
			},
		];

		for (const item of cases) {
			const proc = Bun.spawn(["bash", item.script], {
				cwd: rootDir,
				env: {
					...process.env,
					DELIVERY_INSTALL_SKIP_BUN: "1",
					DELIVERY_BIN_DIR: bin,
					GITLAB_TOKEN: "present-but-must-not-force-gitlab",
					...item.env,
				},
				stdout: "pipe",
				stderr: "pipe",
			});
			const [stdout, stderr, exitCode] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			expect(exitCode, `${item.name}: ${stderr}`).toBe(0);
			const manifest = JSON.parse(
				await readFile(
					join(item.dest, "_factory", "runtime-manifest.json"),
					"utf8",
				),
			) as {
				capabilities: Record<string, { available: boolean; provider?: string }>;
			};
			expect(
				manifest.capabilities["forge.change"]?.provider,
				item.name,
			).toBeUndefined();
			expect(manifest.capabilities["forge.change"]?.available, item.name).toBe(
				false,
			);
			expect(
				manifest.capabilities["review.publish"]?.provider,
				item.name,
			).toBeUndefined();
			expect(
				manifest.capabilities["tracker.item"]?.provider,
				item.name,
			).toBeUndefined();
			expect(stdout, item.name).toContain("--provider github");
		}
	});
});

test("README is a concise landing page linking to docs", () => {
	const lines = readme.split("\n").length;
	expect(lines).toBeLessThanOrEqual(250);
	expect(readme).toContain("docs/workflow.md");
	expect(readme).toContain("docs/reference.md");
	expect(readme).toContain("--quick");
});

test("explicit --provider linear installs linear-tracker, persists v2 manifest, and advertises tracker.item", async () => {
	await withInstallRoot(async (root) => {
		const dest = join(root, "skills");
		const bin = join(root, "bin");
		const selected = await runInstaller(
			["--skills-dir", dest, "--provider", "linear"],
			{
				DELIVERY_BIN_DIR: bin,
				LINEAR_API_KEY: "lin_api_install_test_secret",
				PATH: `${bin}:${process.env.PATH ?? ""}`,
			},
		);
		expect(selected.exitCode, selected.stderr).toBe(0);
		expect(selected.stdout).toContain("Provider linear: ready");
		expect(selected.stdout).not.toContain("lin_api_install_test_secret");
		expect(await pathExists(join(bin, "linear-tracker"))).toBe(true);
		expect(
			await pathExists(join(dest, "_factory", "providers", "linear.json")),
		).toBe(true);
		const installed = await readFile(join(bin, "linear-tracker"), "utf8");
		expect(installed).not.toContain(rootDir);
		expect(installed).not.toContain("DELIVERY_PACK_ROOT");
		expect(installed.startsWith("#!/usr/bin/env bun")).toBe(true);
		const runtime = JSON.parse(
			await readFile(join(dest, "_factory", "runtime-manifest.json"), "utf8"),
		) as {
			capabilities: Record<
				string,
				{
					available: boolean;
					mode?: string;
					invocation?: string;
					provider?: string;
				}
			>;
		};
		expect(runtime.capabilities["tracker.item"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(bin, "linear-tracker")}`,
			provider: "linear",
		});
	});
});

test("explicit --provider sentry and --provider datadog install standalone adapters and advertise observability.signals", async () => {
	await withInstallRoot(async (root) => {
		const sentryDest = join(root, "skills-sentry");
		const sentryBin = join(root, "bin-sentry");
		const sentry = await runInstaller(
			["--skills-dir", sentryDest, "--provider", "sentry"],
			{
				DELIVERY_BIN_DIR: sentryBin,
				SENTRY_AUTH_TOKEN: "sntrys_install_test_secret_never_print",
				PATH: `${sentryBin}:${process.env.PATH ?? ""}`,
			},
		);
		expect(sentry.exitCode, sentry.stderr).toBe(0);
		expect(sentry.stdout).toContain("Provider sentry: ready");
		expect(sentry.stdout).not.toContain(
			"sntrys_install_test_secret_never_print",
		);
		expect(await pathExists(join(sentryBin, "sentry-signals"))).toBe(true);
		expect(
			await pathExists(
				join(sentryDest, "_factory", "providers", "sentry.json"),
			),
		).toBe(true);
		const sentryRuntime = JSON.parse(
			await readFile(
				join(sentryDest, "_factory", "runtime-manifest.json"),
				"utf8",
			),
		) as {
			capabilities: Record<
				string,
				{
					available: boolean;
					mode?: string;
					invocation?: string;
					provider?: string;
				}
			>;
		};
		expect(sentryRuntime.capabilities["observability.signals"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(sentryBin, "sentry-signals")}`,
			provider: "sentry",
		});

		const ddDest = join(root, "skills-datadog");
		const ddBin = join(root, "bin-datadog");
		const dd = await runInstaller(
			["--skills-dir", ddDest, "--provider", "datadog"],
			{
				DELIVERY_BIN_DIR: ddBin,
				DD_API_KEY: "dd_api_install_secret_never_print",
				DD_APP_KEY: "dd_app_install_secret_never_print",
				PATH: `${ddBin}:${process.env.PATH ?? ""}`,
			},
		);
		expect(dd.exitCode, dd.stderr).toBe(0);
		expect(dd.stdout).toContain("Provider datadog: ready");
		expect(dd.stdout).not.toContain("dd_api_install_secret_never_print");
		expect(dd.stdout).not.toContain("dd_app_install_secret_never_print");
		expect(await pathExists(join(ddBin, "datadog-signals"))).toBe(true);
		expect(
			await pathExists(join(ddDest, "_factory", "providers", "datadog.json")),
		).toBe(true);
		const ddRuntime = JSON.parse(
			await readFile(join(ddDest, "_factory", "runtime-manifest.json"), "utf8"),
		) as {
			capabilities: Record<
				string,
				{
					available: boolean;
					mode?: string;
					invocation?: string;
					provider?: string;
				}
			>;
		};
		expect(ddRuntime.capabilities["observability.signals"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(ddBin, "datadog-signals")}`,
			provider: "datadog",
		});
	});
});
