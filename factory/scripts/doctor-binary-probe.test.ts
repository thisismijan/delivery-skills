import { afterEach, expect, test } from "bun:test";
import { statSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunInstallCommand, bunRuntimeDetail } from "./bun-runtime";
import { type DoctorReport, runDoctor } from "./doctor";
import {
	defaultRuntimeManifest,
	overlayRuntimeManifest,
	parseRuntimeManifest,
} from "./runtime-manifest";

const FACTORY_ROOT = join(import.meta.dir, "..");
const REPO_ROOT = join(FACTORY_ROOT, "..");
const PINNED = (
	JSON.parse(await Bun.file(join(FACTORY_ROOT, "package.json")).text()) as {
		packageManager: string;
	}
).packageManager.replace(/^bun@/, "");
const OTHER_PIN = "9.9.9";
const DESKTOP_PATH = "/usr/bin:/bin";

const roots: string[] = [];

afterEach(async () => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) await rm(root, { recursive: true, force: true });
	}
});

interface Box {
	root: string;
	home: string;
	factory: string;
	repo: string;
}

async function box(pin: string = PINNED, invocationDir = "/bin"): Promise<Box> {
	const root = await mkdtemp(join(tmpdir(), "doctor-probe-"));
	roots.push(root);
	const home = join(root, "home");
	const factory = join(root, "factory");
	const repo = join(root, "repo");
	await mkdir(home, { recursive: true });
	await mkdir(join(factory, "node_modules", "zod"), { recursive: true });
	await mkdir(repo, { recursive: true });
	const pkg = JSON.parse(
		await Bun.file(join(FACTORY_ROOT, "package.json")).text(),
	) as Record<string, unknown>;
	pkg.packageManager = `bun@${pin}`;
	await writeFile(join(factory, "package.json"), JSON.stringify(pkg));
	await mkdir(join(root, "skills", "delivery"), { recursive: true });
	await writeFile(
		join(factory, "model-catalogue.json"),
		await Bun.file(join(FACTORY_ROOT, "model-catalogue.json")).text(),
	);
	for (const name of ["SDLC-CONSTITUTION.md", "sdlc-constitution.json"]) {
		await writeFile(
			join(root, "skills", "delivery", name),
			await Bun.file(join(REPO_ROOT, "skills", "delivery", name)).text(),
		);
	}
	const runtime = overlayRuntimeManifest(
		defaultRuntimeManifest(true),
		parseRuntimeManifest({
			version: 1,
			capabilities: {
				"forge.change": {
					available: true,
					mode: "adapter",
					invocation: `exec:${invocationDir}/gitlab-forge`,
					provider: "gitlab",
				},
				"review.publish": {
					available: true,
					mode: "adapter",
					invocation: `exec:${invocationDir}/gitlab-forge`,
					provider: "gitlab",
				},
			},
		}),
	);
	await writeFile(
		join(factory, "runtime-manifest.json"),
		JSON.stringify(runtime),
	);
	const init = Bun.spawn(["git", "init", "-q", repo], {
		stdout: "ignore",
		stderr: "ignore",
	});
	await init.exited;
	return { root, home, factory, repo };
}

function inside(b: Box) {
	return (path: string) =>
		path.startsWith(b.root) &&
		(statSync(path, { throwIfNoEntry: false })?.isFile() ?? false);
}

async function install(dir: string, name: string): Promise<string> {
	await mkdir(dir, { recursive: true });
	const path = join(dir, name);
	await writeFile(path, "#!/bin/sh\necho stub\n");
	await chmod(path, 0o755);
	return path;
}

function run(options: Parameters<typeof runDoctor>[0]) {
	return runDoctor({ versionOf: () => null, ...options });
}

function row(report: DoctorReport, name: string) {
	const found = report.checks.find((check) => check.name === name);
	if (!found)
		throw new Error(
			`no ${name} check in ${JSON.stringify(report.checks.map((c) => c.name))}`,
		);
	return found;
}

function allOnPath(path: string) {
	return (name: string) =>
		name === "bun" ? "/usr/bin/bun" : `${path}/${name}`;
}

test("a provider tool outside PATH is located with its exact path and a desktop environment remedy", async () => {
	const b = await box();
	const dir = join(b.home, ".local", "bin");
	const tool = await install(dir, "gitlab-forge");
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: { HOME: b.home, PATH: DESKTOP_PATH },
		which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
		home: b.home,
		interactive: false,
	});
	const check = row(report, "gitlab-forge");
	expect(check.ok).toBe(false);
	expect(check.required).toBe(false);
	expect(check.detail).toContain(tool);
	expect(check.detail).toContain(dir);
	expect(check.detail).toContain("desktop application");
	expect(check.detail).toMatch(/reload/i);
	expect(check.detail).not.toMatch(/install gitlab-forge/);
	expect(report.readOnlyReady).toBe(true);
});

test("a provider tool under a custom install directory is located", async () => {
	const b = await box();
	const dir = join(b.root, "custom-bin");
	const tool = await install(dir, "gitlab-forge");
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: { HOME: b.home, PATH: DESKTOP_PATH, DELIVERY_BIN_DIR: dir },
		which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
		home: b.home,
		interactive: false,
	});
	const check = row(report, "gitlab-forge");
	expect(check.detail).toContain(tool);
	expect(check.detail).toContain(dir);
});

test("a provider tool that exists nowhere keeps the existing install text", async () => {
	const b = await box();
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: { HOME: b.home, PATH: DESKTOP_PATH },
		which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
		home: b.home,
		interactive: false,
	});
	expect(row(report, "gitlab-forge").detail).toBe(
		"install gitlab-forge and add its directory to PATH",
	);
	expect(row(report, "OpenSpec CLI").detail).toBe(
		"install OpenSpec before archive",
	);
});

test("the OpenSpec CLI outside PATH is located with its exact path", async () => {
	const b = await box();
	const dir = join(b.home, ".bun", "bin");
	const path = await install(dir, "openspec");
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: { HOME: b.home, PATH: DESKTOP_PATH },
		which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
		home: b.home,
		interactive: false,
	});
	const check = row(report, "OpenSpec CLI");
	expect(check.ok).toBe(false);
	expect(check.required).toBe(false);
	expect(check.detail).toContain(path);
	expect(check.detail).toContain(dir);
	expect(check.detail).not.toContain("install OpenSpec");
});

test("a pinned bun outside PATH is located with its exact path on a GUI-launched host", async () => {
	const b = await box(OTHER_PIN);
	const dir = join(b.home, ".bun", "bin");
	const bun = await install(dir, "bun");
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: { HOME: b.home, PATH: DESKTOP_PATH },
		which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
		home: b.home,
		interactive: false,
		versionOf: (path) => (path === bun ? OTHER_PIN : null),
	});
	const check = row(report, "Bun runtime");
	expect(check.ok).toBe(false);
	expect(check.required).toBe(false);
	expect(check.detail).toContain(bun);
	expect(check.detail).toContain(dir);
	expect(check.detail).toContain("desktop application");
	expect(check.detail).not.toMatch(/restart the shell/i);
	expect(report.readOnlyReady).toBe(true);
});

test("an unpinned bun on a GUI-launched host prints the install command and reload guidance", async () => {
	const b = await box(OTHER_PIN);
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: { HOME: b.home, PATH: DESKTOP_PATH },
		which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
		home: b.home,
		interactive: false,
		versionOf: () => null,
	});
	const check = row(report, "Bun runtime");
	expect(check.detail).toContain(bunInstallCommand(OTHER_PIN));
	expect(check.detail).toContain(Bun.version);
	expect(check.detail).toContain(join(b.home, ".bun", "bin"));
	expect(check.detail).toContain("desktop application");
	expect(check.detail).toMatch(/reload/i);
	expect(check.detail).not.toMatch(/restart the shell/i);
});

test("a GUI host whose PATH has a user directory but not the Bun directory still gets reload guidance", async () => {
	const b = await box(OTHER_PIN);
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: {
			HOME: b.home,
			PATH: `${DESKTOP_PATH}:${join(b.home, ".local", "bin")}`,
		},
		which: () => null,
		home: b.home,
		interactive: false,
		versionOf: () => null,
	});
	const check = row(report, "Bun runtime");
	expect(check.detail).toContain(bunInstallCommand(OTHER_PIN));
	expect(check.detail).toContain("desktop application");
	expect(check.detail).not.toMatch(/restart the shell/i);
});

test("doctor started by absolute bun path stays ready and reports the interpreter path and remedy", async () => {
	const b = await box();
	const dir = join(b.home, ".bun", "bin");
	const bun = await install(dir, "bun");
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: { HOME: b.home, PATH: DESKTOP_PATH },
		which: () => null,
		home: b.home,
		interactive: false,
		runningBunPath: bun,
	});
	const check = row(report, "Bun runtime");
	expect(check.ok).toBe(true);
	expect(check.required).toBe(true);
	expect(check.detail).toContain(Bun.version);
	expect(check.detail).toContain(bun);
	expect(check.detail).toContain("desktop application");
});

test("a provider tool and the running bun both outside PATH name both directories", async () => {
	const b = await box();
	const bunDir = join(b.home, ".bun", "bin");
	const toolDir = join(b.home, ".local", "bin");
	const bun = await install(bunDir, "bun");
	await install(toolDir, "gitlab-forge");
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: { HOME: b.home, PATH: DESKTOP_PATH },
		which: () => null,
		home: b.home,
		interactive: false,
		runningBunPath: bun,
	});
	const check = row(report, "gitlab-forge");
	expect(check.detail).toContain(toolDir);
	expect(check.detail).toContain(bunDir);
});

test("a standard CLI shell with bun and provider tools on PATH keeps its checks and exit status", async () => {
	const b = await box();
	const bunDir = join(b.home, ".bun", "bin");
	const toolDir = join(b.home, ".local", "bin");
	await install(bunDir, "bun");
	await install(toolDir, "gitlab-forge");
	await install(toolDir, "openspec");
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: { HOME: b.home, PATH: `${bunDir}:${toolDir}:${DESKTOP_PATH}` },
		which: (name) =>
			name === "bun" ? join(bunDir, "bun") : join(toolDir, name),
		home: b.home,
		interactive: true,
		runningBunPath: join(bunDir, "bun"),
	});
	expect(row(report, "Bun runtime")).toEqual({
		category: "Ready now",
		name: "Bun runtime",
		detail: Bun.version,
		required: true,
		ok: true,
	});
	expect(row(report, "gitlab-forge")).toEqual({
		category: "Ready now",
		name: "gitlab-forge",
		detail: join(toolDir, "gitlab-forge"),
		required: false,
		ok: true,
	});
	expect(row(report, "OpenSpec CLI")).toEqual({
		category: "Ready now",
		name: "OpenSpec CLI",
		detail: join(toolDir, "openspec"),
		required: false,
		ok: true,
	});
	for (const check of report.checks) {
		expect(check.detail).not.toContain("desktop application");
		expect(check.detail).not.toContain("not on PATH");
	}
	expect(report.readOnlyReady).toBe(true);
});

test("a CLI shell with an unpinned bun on PATH keeps the shell restart text", async () => {
	const b = await box(OTHER_PIN);
	const bunDir = join(b.home, ".bun", "bin");
	await install(bunDir, "bun");
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: { HOME: b.home, PATH: `${bunDir}:${DESKTOP_PATH}` },
		which: allOnPath(bunDir),
		home: b.home,
		interactive: true,
		runningBunPath: join(bunDir, "bun"),
	});
	expect(row(report, "Bun runtime").detail).toBe(
		bunRuntimeDetail(OTHER_PIN, Bun.version).detail,
	);
	expect(row(report, "Bun runtime").detail).toContain("Restart the shell");
});

test("a provider tool is found in the directory its runtime manifest records", async () => {
	const dir = join(tmpdir(), `manifest-bin-${process.pid}-${Date.now()}`);
	const b = await box(PINNED, dir);
	roots.push(dir);
	const tool = await install(dir, "gitlab-forge");
	const report = await run({
		isExecutable: (path) => path === tool,
		factoryRoot: b.factory,
		cwd: b.repo,
		env: { HOME: b.home, PATH: DESKTOP_PATH },
		which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
		home: b.home,
		interactive: false,
	});
	const check = row(report, "gitlab-forge");
	expect(check.detail).toContain(tool);
	expect(check.detail).toContain(dir);
	expect(check.detail).not.toContain("install gitlab-forge");
});

test("a pinned doctor launched by absolute path while PATH resolves an older bun names both and the reorder remedy", async () => {
	const b = await box();
	const dir = join(b.home, ".bun", "bin");
	const bun = await install(dir, "bun");
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: { HOME: b.home, PATH: `${DESKTOP_PATH}:/usr/local/bin` },
		which: (name) => (name === "bun" ? "/usr/local/bin/bun" : null),
		home: b.home,
		interactive: false,
		runningBunPath: bun,
	});
	const check = row(report, "Bun runtime");
	expect(check.ok).toBe(true);
	expect(check.detail).toContain(bun);
	expect(check.detail).toContain("/usr/local/bin/bun");
	expect(check.detail).toContain(`put ${dir} before /usr/local/bin`);
});

test("an empty HOME never makes doctor probe or run binaries under the working directory", async () => {
	const b = await box(OTHER_PIN);
	const marker = join(b.repo, "ran");
	await install(join(b.repo, "bin"), "bun");
	let ran = false;
	const report = await run({
		isExecutable: () => true,
		factoryRoot: b.factory,
		cwd: b.repo,
		env: { HOME: "", PATH: DESKTOP_PATH },
		which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
		interactive: false,
		versionOf: (path) => {
			ran = path.startsWith(b.repo);
			return null;
		},
	});
	expect(ran).toBe(false);
	expect(await Bun.file(marker).exists()).toBe(false);
	expect(row(report, "Bun runtime").detail).not.toMatch(/(^|[ (])\.?bin\/bun/);
});

test("an interactive terminal resolving an unpinned bun from a system directory keeps the shell restart text", async () => {
	const b = await box(OTHER_PIN);
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: { HOME: b.home, PATH: "/opt/homebrew/bin:/usr/bin:/bin" },
		which: (name) => (name === "bun" ? "/opt/homebrew/bin/bun" : null),
		home: b.home,
		interactive: true,
	});
	expect(row(report, "Bun runtime").detail).toBe(
		bunRuntimeDetail(OTHER_PIN, Bun.version).detail,
	);
});

test("a non-interactive CLI host resolving an unpinned bun with a user directory on PATH keeps the shell restart text", async () => {
	const b = await box(OTHER_PIN);
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: {
			HOME: b.home,
			PATH: `/opt/homebrew/bin:${join(b.home, ".local", "bin")}:/usr/bin`,
		},
		which: (name) => (name === "bun" ? "/opt/homebrew/bin/bun" : null),
		home: b.home,
		interactive: false,
	});
	expect(row(report, "Bun runtime").detail).toBe(
		bunRuntimeDetail(OTHER_PIN, Bun.version).detail,
	);
});

test("a version-manager shim that resolves to the same runtime version keeps CLI details unchanged", async () => {
	const b = await box();
	const bunDir = join(b.home, ".bun", "bin");
	const bun = await install(bunDir, "bun");
	const shim = await install(join(b.home, "shims"), "bun");
	const report = await run({
		isExecutable: inside(b),
		factoryRoot: b.factory,
		cwd: b.repo,
		env: {
			HOME: b.home,
			PATH: `${join(b.home, "shims")}:${DESKTOP_PATH}:${bunDir}`,
		},
		which: (name) => (name === "bun" ? shim : null),
		home: b.home,
		interactive: true,
		runningBunPath: bun,
		versionOf: (path) => (path === shim ? Bun.version : null),
	});
	expect(row(report, "Bun runtime").detail).toBe(Bun.version);
});
