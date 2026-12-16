import { expect, test } from "bun:test";
import {
	bunInstallCommand,
	bunRuntimeDetail,
	expectedBunVersion,
} from "./bun-runtime";

test("reads the pinned bun version from packageManager", () => {
	expect(expectedBunVersion('{"packageManager":"bun@1.4.2"}')).toBe("1.4.2");
	expect(expectedBunVersion("{")).toBe("");
});

test("install command names the exact pinned version", () => {
	expect(bunInstallCommand("1.4.2")).toBe(
		'curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.2"',
	);
});

test("a present but unpinned runtime is usable and still names the install command", () => {
	const mismatch = bunRuntimeDetail("1.4.2", "1.3.14");
	expect(mismatch.present).toBe(true);
	expect(mismatch.exact).toBe(false);
	expect(mismatch.detail).toContain("bun-v1.4.2");
	expect(mismatch.detail).toContain("1.3.14");
	expect(bunRuntimeDetail("1.4.2", "1.4.2")).toEqual({
		present: true,
		exact: true,
		detail: "1.4.2",
	});
});

const guiContext = {
	guiLaunched: true,
	installDir: "/home/u/.bun/bin",
	runningOnPath: true,
};

test("a missing runtime on a GUI-launched host prints the install command and desktop reload guidance", () => {
	const missing = bunRuntimeDetail("1.4.2", "", guiContext);
	expect(missing.present).toBe(false);
	expect(missing.detail).toContain(bunInstallCommand("1.4.2"));
	expect(missing.detail).toContain("/home/u/.bun/bin");
	expect(missing.detail).toContain("desktop application");
	expect(missing.detail).toMatch(/reload/i);
	expect(missing.detail).not.toMatch(/restart the shell/i);
});

test("an unpinned runtime on a GUI-launched host prints the install command, the version found, and reload guidance", () => {
	const unpinned = bunRuntimeDetail("1.4.2", "1.3.14", guiContext);
	expect(unpinned.present).toBe(true);
	expect(unpinned.exact).toBe(false);
	expect(unpinned.detail).toContain(bunInstallCommand("1.4.2"));
	expect(unpinned.detail).toContain("1.3.14");
	expect(unpinned.detail).toContain("desktop application");
	expect(unpinned.detail).toMatch(/reload/i);
	expect(unpinned.detail).not.toMatch(/restart the shell/i);
});

test("a pinned runtime found off PATH on a GUI-launched host is reported with its exact path and remedy", () => {
	const located = bunRuntimeDetail("1.4.2", "1.3.14", {
		...guiContext,
		pinnedOffPath: { path: "/home/u/.bun/bin/bun", dir: "/home/u/.bun/bin" },
	});
	expect(located.exact).toBe(false);
	expect(located.detail).toContain("/home/u/.bun/bin/bun");
	expect(located.detail).toContain("desktop application");
	expect(located.detail).not.toMatch(/restart the shell/i);
});

test("a pinned runtime that is running off PATH stays exact and names its path", () => {
	const running = bunRuntimeDetail("1.4.2", "1.4.2", {
		guiLaunched: true,
		installDir: "/home/u/.bun/bin",
		runningOnPath: false,
		runningPath: "/home/u/.bun/bin/bun",
	});
	expect(running.exact).toBe(true);
	expect(running.detail).toContain("1.4.2");
	expect(running.detail).toContain("/home/u/.bun/bin/bun");
	expect(running.detail).toContain("desktop application");
});

test("a CLI shell keeps the existing text with or without a context", () => {
	const cli = {
		guiLaunched: false,
		installDir: "/home/u/.bun/bin",
		runningOnPath: true,
	};
	expect(bunRuntimeDetail("1.4.2", "1.3.14", cli)).toEqual(
		bunRuntimeDetail("1.4.2", "1.3.14"),
	);
	expect(bunRuntimeDetail("1.4.2", "1.3.14").detail).toContain(
		"Restart the shell",
	);
	expect(bunRuntimeDetail("1.4.2", "", cli)).toEqual(
		bunRuntimeDetail("1.4.2", ""),
	);
	expect(bunRuntimeDetail("1.4.2", "1.4.2", cli)).toEqual({
		present: true,
		exact: true,
		detail: "1.4.2",
	});
});

test("a pinned runtime shadowed by another bun on PATH names both and says to put it first", () => {
	const shadowed = bunRuntimeDetail("1.4.2", "1.4.2", {
		guiLaunched: true,
		installDir: "/home/u/.bun/bin",
		runningOnPath: false,
		runningPath: "/home/u/.bun/bin/bun",
		pathBun: "/usr/local/bin/bun",
	});
	expect(shadowed.exact).toBe(true);
	expect(shadowed.detail).toContain("/home/u/.bun/bin/bun");
	expect(shadowed.detail).toContain("/usr/local/bin/bun");
	expect(shadowed.detail).toMatch(
		/put \/home\/u\/\.bun\/bin before \/usr\/local\/bin/,
	);
	expect(shadowed.detail).toContain("desktop application");
});

test("a pinned bun in a directory already on PATH behind another bun says to reorder PATH", () => {
	const detail = bunRuntimeDetail("1.4.2", "1.3.14", {
		guiLaunched: true,
		installDir: "/home/u/.bun/bin",
		runningOnPath: true,
		pathBun: "/usr/bin/bun",
		pinnedOffPath: {
			path: "/usr/local/bin/bun",
			dir: "/usr/local/bin",
			shadowed: true,
		},
	}).detail;
	expect(detail).toContain("/usr/local/bin/bun");
	expect(detail).toMatch(/put \/usr\/local\/bin before \/usr\/bin/);
	expect(detail).not.toMatch(/add \/usr\/local\/bin/);
});

test("a pinned bun that PATH already resolves says to start doctor with it", () => {
	const detail = bunRuntimeDetail("1.4.2", "1.3.14", {
		guiLaunched: true,
		installDir: "/home/u/.bun/bin",
		runningOnPath: true,
		pathBun: "/opt/homebrew/bin/bun",
		pinnedOffPath: {
			path: "/opt/homebrew/bin/bun",
			dir: "/opt/homebrew/bin",
			shadowed: true,
		},
	}).detail;
	expect(detail).toContain("start doctor with that bun");
	expect(detail).not.toMatch(
		/put \/opt\/homebrew\/bin before \/opt\/homebrew\/bin/,
	);
});
