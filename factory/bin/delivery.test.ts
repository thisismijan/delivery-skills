import { describe, expect, setDefaultTimeout, test } from "bun:test";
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
import { dirname, join } from "node:path";
import { resolveFactoryRoot, runDeliveryCli } from "./delivery";

setDefaultTimeout(30_000);

const packRoot = join(import.meta.dir, "..", "..");
const installer = join(packRoot, "install.sh");

async function pathExists(path: string): Promise<boolean> {
	return lstat(path).then(
		() => true,
		() => false,
	);
}

function zeroFactoryEnv(overrides: Record<string, string> = {}) {
	const env = { ...process.env };
	for (const key of [
		"FACTORY_ROOT",
		"DELIVERY_FACTORY_ROOT",
		"DELIVERY_STATE_ROOT",
		"DELIVERY_LEVEL",
		"BUDGET_MODE",
		"BUDGET_LIMIT",
	]) {
		delete env[key];
	}
	return { ...env, ...overrides };
}

async function initTempGitRepo(root: string): Promise<string> {
	const repo = join(root, "target-repo");
	await mkdir(repo, { recursive: true });
	const init = Bun.spawnSync(["git", "init", "-q"], { cwd: repo });
	if (init.exitCode !== 0) {
		throw new Error(`git init failed: ${init.stderr.toString()}`);
	}
	return repo;
}

async function withTempRoot(
	fn: (root: string) => Promise<void>,
): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "delivery-cli-"));
	try {
		await fn(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

describe("delivery CLI (1.1 installed shim without FACTORY_ROOT)", () => {
	test("install.sh installs an executable delivery shim into DELIVERY_BIN_DIR that runs version and doctor with FACTORY_ROOT unset", async () => {
		await withTempRoot(async (root) => {
			const skillsDir = join(root, "skills");
			const binDir = join(root, "bin");
			const repo = await initTempGitRepo(root);

			const install = Bun.spawnSync(
				["bash", installer, "--skills-dir", skillsDir],
				{
					cwd: packRoot,
					env: zeroFactoryEnv({
						DELIVERY_BIN_DIR: binDir,
						DELIVERY_INSTALL_SKIP_BUN: "",
					}),
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			expect(install.exitCode, install.stderr.toString()).toBe(0);

			const shim = join(binDir, "delivery");
			expect(await pathExists(shim)).toBe(true);
			const shimContent = await readFile(shim, "utf8");
			expect(shimContent).toContain("_factory");
			expect(shimContent).toContain("DELIVERY_FACTORY_ROOT");

			const bunDir = dirname(Bun.which("bun") ?? "/usr/bin/bun");
			const cliPath = `${binDir}:${bunDir}:${process.env.PATH ?? ""}`;

			const versionProc = Bun.spawnSync(["delivery", "version"], {
				cwd: repo,
				env: zeroFactoryEnv({ PATH: cliPath }),
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(versionProc.exitCode, versionProc.stderr.toString()).toBe(0);
			const versionOut = versionProc.stdout.toString();
			expect(versionOut).toContain(join(skillsDir, "_factory"));
			expect(versionOut).toMatch(/sha256:[0-9a-f]{64}/);

			const versionFlagProc = Bun.spawnSync(["delivery", "--version"], {
				cwd: repo,
				env: zeroFactoryEnv({ PATH: cliPath }),
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(versionFlagProc.exitCode, versionFlagProc.stderr.toString()).toBe(
				0,
			);
			expect(versionFlagProc.stdout.toString()).toBe(versionOut);

			const doctorProc = Bun.spawnSync(["delivery", "doctor"], {
				cwd: repo,
				env: zeroFactoryEnv({ PATH: cliPath }),
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(doctorProc.exitCode, doctorProc.stderr.toString()).toBe(0);
			const doctorOut = doctorProc.stdout.toString();
			expect(doctorOut).toContain("Delivery doctor");
			expect(doctorOut).toContain("READY NOW");
		});
	});

	test("delivery init, status, sessions, step, monitor --help, and upgrade dispatch cleanly in-process", async () => {
		await withTempRoot(async (root) => {
			const skillsDir = join(root, "skills");
			const binDir = join(root, "bin");
			const repo = await initTempGitRepo(root);

			const install = Bun.spawnSync(
				["bash", installer, "--skills-dir", skillsDir],
				{
					cwd: packRoot,
					env: zeroFactoryEnv({
						DELIVERY_BIN_DIR: binDir,
						DELIVERY_INSTALL_SKIP_BUN: "",
					}),
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			expect(install.exitCode, install.stderr.toString()).toBe(0);

			const bunDir = dirname(Bun.which("bun") ?? "/usr/bin/bun");
			const cliPath = `${binDir}:${bunDir}:${process.env.PATH ?? ""}`;

			const initProc = Bun.spawnSync(
				["delivery", "init", "--quick", "--work-items", "local-files"],
				{
					cwd: repo,
					env: zeroFactoryEnv({ PATH: cliPath }),
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			expect(initProc.exitCode, initProc.stderr.toString()).toBe(0);
			expect(initProc.stdout.toString()).toContain(
				"Work-item provider: local-files",
			);

			const statusProc = Bun.spawnSync(["delivery", "status"], {
				cwd: repo,
				env: zeroFactoryEnv({ PATH: cliPath }),
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(statusProc.exitCode, statusProc.stderr.toString()).toBe(0);

			const sessionsProc = Bun.spawnSync(
				["delivery", "sessions", "inspect", repo],
				{
					cwd: repo,
					env: zeroFactoryEnv({ PATH: cliPath }),
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			expect(sessionsProc.exitCode, sessionsProc.stderr.toString()).toBe(0);

			const upgradeProc = Bun.spawnSync(["delivery", "upgrade", "--dry-run"], {
				cwd: repo,
				env: zeroFactoryEnv({ PATH: cliPath }),
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(upgradeProc.exitCode, upgradeProc.stderr.toString()).toBe(0);
			expect(upgradeProc.stdout.toString()).toContain("--skills-dir");

			const monitorHelp = Bun.spawnSync(["delivery", "monitor", "--help"], {
				cwd: repo,
				env: zeroFactoryEnv({ PATH: cliPath }),
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(monitorHelp.exitCode, monitorHelp.stderr.toString()).toBe(0);
			expect(monitorHelp.stdout.toString()).toContain("--port");

			const mcpHelp = Bun.spawnSync(["delivery", "mcp", "--help"], {
				cwd: repo,
				env: zeroFactoryEnv({ PATH: cliPath }),
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(mcpHelp.exitCode, mcpHelp.stderr.toString()).toBe(0);
			expect(mcpHelp.stdout.toString()).toContain("delivery mcp");

			// Mutating step on unenforced generic install fails closed with exit 1
			const stepProc = Bun.spawnSync(
				["delivery", "step", "execute", "--repo", repo, "--ticket", "ABC-1"],
				{
					cwd: repo,
					env: zeroFactoryEnv({ PATH: cliPath }),
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			expect(stepProc.exitCode).toBe(1);
			const stepJson = JSON.parse(stepProc.stdout.toString()) as {
				ok: boolean;
				failures: string[];
			};
			expect(stepJson.ok).toBe(false);
			expect(stepJson.failures.some((f) => f.startsWith("mutationGate:"))).toBe(
				true,
			);
		});
	});

	test("install.sh rolls back the delivery shim if adapter setup fails", async () => {
		await withTempRoot(async (root) => {
			const skillsDir = join(root, "skills");
			const binDir = join(root, "bin");
			const adapters = join(root, "adapters");
			await mkdir(binDir, { recursive: true });
			const priorShim = join(binDir, "delivery");
			await writeFile(priorShim, "#!/usr/bin/env sh\necho prior-shim\n");
			await chmod(priorShim, 0o755);

			await mkdir(join(adapters, "broken"), { recursive: true });
			await writeFile(
				join(adapters, "broken", "setup.sh"),
				"#!/usr/bin/env bash\nexit 1\n",
			);
			await chmod(join(adapters, "broken", "setup.sh"), 0o755);

			const failed = Bun.spawnSync(
				["bash", installer, "--skills-dir", skillsDir, "--adapter", "broken"],
				{
					cwd: packRoot,
					env: zeroFactoryEnv({
						DELIVERY_BIN_DIR: binDir,
						DELIVERY_ADAPTERS_DIR: adapters,
						DELIVERY_INSTALL_SKIP_BUN: "1",
					}),
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			expect(failed.exitCode).not.toBe(0);
			expect(await readFile(priorShim, "utf8")).toContain("prior-shim");
		});
	});

	test("resolveFactoryRoot honors DELIVERY_FACTORY_ROOT override and falls back to installed factory root", async () => {
		expect(
			resolveFactoryRoot({ DELIVERY_FACTORY_ROOT: "/custom/factory" }),
		).toBe("/custom/factory");
		expect(resolveFactoryRoot({})).toBe(join(import.meta.dir, ".."));
		const unknown = await runDeliveryCli(["not-a-subcommand"], {
			factoryRoot: join(import.meta.dir, ".."),
			cwd: packRoot,
			env: zeroFactoryEnv(),
		});
		expect(unknown.exitCode).toBe(2);
		expect(unknown.stderr).toContain("usage:");
	});
});
