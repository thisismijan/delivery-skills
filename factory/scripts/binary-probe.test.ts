import { afterEach, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	bunInstallDir,
	createBinaryProbe,
	isGuiLaunchedHost,
	locateBinary,
	pathRemedy,
	pinnedBunOffPath,
	userBinaryDirs,
} from "./binary-probe";

const roots: string[] = [];

afterEach(async () => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) await rm(root, { recursive: true, force: true });
	}
});

async function home(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "binary-probe-"));
	roots.push(root);
	return root;
}

async function install(dir: string, name: string): Promise<string> {
	await mkdir(dir, { recursive: true });
	const path = join(dir, name);
	await writeFile(path, "#!/bin/sh\necho 1.4.2\n");
	await chmod(path, 0o755);
	return path;
}

test("user binary directories are ordered, absolute, and free of duplicates", () => {
	const dirs = userBinaryDirs(
		{ DELIVERY_BIN_DIR: "/opt/tools", BUN_INSTALL: "/opt/bun" },
		"/home/u",
	);
	expect(dirs.slice(0, 3)).toEqual([
		"/opt/tools",
		"/opt/bun/bin",
		"/home/u/.bun/bin",
	]);
	expect(dirs).toContain("/home/u/.local/bin");
	expect(dirs).toContain("/home/u/bin");
	expect(new Set(dirs).size).toBe(dirs.length);
	expect(userBinaryDirs({}, "/home/u")[0]).toBe("/home/u/.bun/bin");
	expect(
		userBinaryDirs(
			{ DELIVERY_BIN_DIR: "/home/u/.local/bin" },
			"/home/u",
		).filter((dir) => dir === "/home/u/.local/bin"),
	).toHaveLength(1);
});

test("the Bun install directory follows BUN_INSTALL and defaults under home", () => {
	expect(bunInstallDir({ BUN_INSTALL: "/opt/bun" }, "/home/u")).toBe(
		"/opt/bun/bin",
	);
	expect(bunInstallDir({}, "/home/u")).toBe("/home/u/.bun/bin");
});

test("a binary on PATH is reported where which found it and never probed", async () => {
	const root = await home();
	await install(join(root, ".local", "bin"), "tool");
	expect(
		locateBinary("tool", {
			env: { PATH: "/usr/bin" },
			home: root,
			which: () => "/usr/bin/tool",
		}),
	).toEqual({ state: "on-path", path: "/usr/bin/tool" });
});

test("a binary off PATH is found in a user directory with its exact path", async () => {
	const root = await home();
	const path = await install(join(root, ".local", "bin"), "tool");
	expect(
		locateBinary("tool", {
			env: { PATH: "/usr/bin:/bin" },
			home: root,
			which: () => null,
		}),
	).toEqual({ state: "off-path", path, dir: join(root, ".local", "bin") });
});

test("a file without the execute bit or a directory is not a binary", async () => {
	const root = await home();
	const dir = join(root, ".local", "bin");
	await mkdir(join(dir, "dirtool"), { recursive: true });
	await writeFile(join(dir, "plain"), "data");
	await chmod(join(dir, "plain"), 0o644);
	for (const name of ["plain", "dirtool"]) {
		const located = locateBinary(name, {
			env: { PATH: "/usr/bin" },
			home: root,
			which: () => null,
		});
		expect(located.state).toBe("absent");
	}
});

test("an absent binary lists every directory searched", async () => {
	const root = await home();
	const located = locateBinary("tool", {
		env: { PATH: "/usr/bin" },
		home: root,
		which: () => null,
	});
	expect(located.state).toBe("absent");
	if (located.state === "absent") {
		expect(located.searched).toContain(join(root, ".bun", "bin"));
		expect(located.searched).toContain(join(root, ".local", "bin"));
	}
});

test("directories already on PATH are not probed again", async () => {
	const root = await home();
	const dir = join(root, ".local", "bin");
	await install(dir, "tool");
	const located = locateBinary("tool", {
		env: { PATH: `/usr/bin:${dir}` },
		home: root,
		which: () => null,
	});
	expect(located.state).toBe("absent");
	if (located.state === "absent") expect(located.searched).not.toContain(dir);
});

test("createBinaryProbe closes over its context", async () => {
	const root = await home();
	const path = await install(join(root, "bin"), "tool");
	const probe = createBinaryProbe({
		env: { PATH: "/usr/bin" },
		home: root,
		which: () => null,
	});
	expect(probe("tool")).toMatchObject({ state: "off-path", path });
});

test("a desktop host with no user directory on PATH is GUI-launched", () => {
	expect(isGuiLaunchedHost({ PATH: "/usr/bin:/bin" }, "/home/u", true)).toBe(
		true,
	);
	expect(isGuiLaunchedHost({}, "/home/u", true)).toBe(true);
	expect(isGuiLaunchedHost({ PATH: "/usr/local/bin" }, "/home/u", true)).toBe(
		true,
	);
});

test("an interactive shell with a user directory on PATH is a CLI shell", () => {
	expect(
		isGuiLaunchedHost({ PATH: "/usr/bin:/home/u/.bun/bin" }, "/home/u", true),
	).toBe(false);
	expect(
		isGuiLaunchedHost({ PATH: "/usr/bin:/home/u/.local/bin" }, "/home/u", true),
	).toBe(false);
});

test("a non-interactive CLI host where bun resolves keeps CLI wording", () => {
	expect(
		isGuiLaunchedHost(
			{ PATH: "/usr/bin:/home/u/.local/bin" },
			"/home/u",
			false,
			true,
		),
	).toBe(false);
});

test("a non-interactive host missing the Bun directory is GUI-launched even with another user directory", () => {
	const env = { PATH: "/usr/bin:/home/u/.local/bin" };
	expect(isGuiLaunchedHost(env, "/home/u", false)).toBe(true);
	expect(
		isGuiLaunchedHost(
			{ PATH: `${env.PATH}:/home/u/.bun/bin` },
			"/home/u",
			false,
		),
	).toBe(false);
});

test("the remedy names every directory, the desktop application, and a reload, never a shell restart", () => {
	const remedy = pathRemedy(["/home/u/.bun/bin", "/home/u/.local/bin"]);
	expect(remedy).toContain("/home/u/.bun/bin");
	expect(remedy).toContain("/home/u/.local/bin");
	expect(remedy).toContain("desktop application");
	expect(remedy).toMatch(/reload/i);
	expect(remedy).not.toMatch(/restart/i);
});

test("a pinned bun is found by version in a user directory", async () => {
	const root = await home();
	const wrong = await install(join(root, ".bun", "bin"), "bun");
	const right = await install(join(root, ".local", "bin"), "bun");
	const found = pinnedBunOffPath("1.4.2", {
		env: { PATH: "/usr/bin" },
		home: root,
		which: () => null,
		versionOf: (path) =>
			path === right ? "1.4.2" : path === wrong ? "1.3.0" : null,
	});
	expect(found).toEqual({
		path: right,
		dir: join(root, ".local", "bin"),
		shadowed: false,
	});
	expect(
		pinnedBunOffPath("9.9.9", {
			env: { PATH: "/usr/bin" },
			home: root,
			which: () => null,
			versionOf: () => "1.3.0",
		}),
	).toBeNull();
});

test("relative or empty directories are never probed", async () => {
	const dirs = userBinaryDirs(
		{ DELIVERY_BIN_DIR: "rel", BUN_INSTALL: "rel2" },
		"",
	);
	expect(dirs.every((dir) => dir.startsWith("/"))).toBe(true);
	expect(dirs).not.toContain("rel");
});

test("a pinned bun in a directory already on PATH is marked shadowed", async () => {
	const root = await home();
	const dir = join(root, ".local", "bin");
	const path = await install(dir, "bun");
	expect(
		pinnedBunOffPath("1.4.2", {
			env: { PATH: `/usr/bin:${dir}` },
			home: root,
			which: () => "/usr/bin/bun",
			versionOf: () => "1.4.2",
		}),
	).toEqual({ path, dir, shadowed: true });
});

test("extra directories are probed first", async () => {
	const root = await home();
	const extra = join(root, "manifest-bin");
	const path = await install(extra, "tool");
	expect(
		locateBinary(
			"tool",
			{ env: { PATH: "/usr/bin" }, home: root, which: () => null },
			[extra],
		),
	).toEqual({ state: "off-path", path, dir: extra });
});
