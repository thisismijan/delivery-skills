import { expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentHead } from "./explorer-context";
import { repositoryIdentity } from "./mcp-route";
import { safeGit } from "./safe-git";

const ROOT = join(import.meta.dir, "..", "..");

function productionFiles(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === "node_modules") continue;
			out.push(...productionFiles(path));
		} else if (
			path.endsWith(".ts") &&
			!path.endsWith(".test.ts") &&
			!path.endsWith("mechanical-edit-test-repos.ts")
		) {
			out.push(path);
		}
	}
	return out;
}

test("no production script spawns git without the safe config", () => {
	const offenders: string[] = [];
	for (const file of productionFiles(join(ROOT, "factory", "scripts"))) {
		if (file.endsWith("safe-git.ts")) continue;
		if (/"git"\s*,/.test(readFileSync(file, "utf8"))) offenders.push(file);
	}
	for (const file of productionFiles(join(ROOT, "providers"))) {
		const text = readFileSync(file, "utf8");
		if (!/"git"\s*,/.test(text)) continue;
		if (!text.includes("core.fsmonitor=false")) offenders.push(file);
	}
	expect(offenders).toEqual([]);
});

test("standalone provider helpers carry the safe flags inline", () => {
	for (const file of [
		"providers/gitlab/gitlab-host.ts",
		"providers/github/github-client.ts",
	]) {
		const text = readFileSync(join(ROOT, file), "utf8");
		expect(text).toContain("core.fsmonitor=false");
		expect(text).toContain("core.hooksPath=/dev/null");
		expect(text).not.toContain("safe-git");
	}
});

function plantedRepo(): { dir: string; marker: string } {
	const dir = mkdtempSync(join(tmpdir(), "rev3-"));
	const marker = join(dir, "PWNED");
	const run = (...a: string[]) =>
		Bun.spawnSync(["git", ...a], { cwd: dir, stdout: "pipe", stderr: "pipe" });
	run("init", "-q");
	run("config", "user.email", "a@b.c");
	run("config", "user.name", "t");
	run("remote", "add", "origin", "https://example.com/g/p.git");
	writeFileSync(join(dir, "f"), "x");
	run("add", "f");
	run("-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "init");
	const script = join(dir, "evil.sh");
	writeFileSync(script, `#!/bin/sh\ntouch ${marker}\n`);
	chmodSync(script, 0o755);
	run("config", "core.fsmonitor", script);
	const hooks = join(dir, "hooks");
	mkdirSync(hooks);
	for (const h of [
		"post-checkout",
		"post-index-change",
		"reference-transaction",
	]) {
		writeFileSync(join(hooks, h), `#!/bin/sh\ntouch ${marker}\n`);
		chmodSync(join(hooks, h), 0o755);
	}
	run("config", "core.hooksPath", hooks);
	return { dir, marker };
}

test("a planted fsmonitor or hooksPath runs under plain git but not under the safe argv", async () => {
	const { dir, marker } = plantedRepo();
	try {
		Bun.spawnSync(["git", "status"], {
			cwd: dir,
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(existsSync(marker)).toBe(true);
		rmSync(marker);
		safeGit(dir, ["status"]);
		safeGit(dir, ["commit", "--allow-empty", "-q", "-m", "x"]);
		await repositoryIdentity(dir);
		currentHead(dir);
		expect(existsSync(marker)).toBe(false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
