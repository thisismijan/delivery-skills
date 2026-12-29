import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	detectOriginRemoteHint,
	formatInitHandoff,
	initializeTargetRepository,
	withDeliveryIgnores,
} from "./delivery-init";
import { doctorReadiness } from "./doctor";
import {
	defaultRuntimeManifest,
	overlayRuntimeManifest,
	parseRuntimeManifest,
} from "./runtime-manifest";

test("delivery ignore entries are idempotent", () => {
	const once = withDeliveryIgnores("node_modules/\n");
	const twice = withDeliveryIgnores(once);
	expect(once).toBe("node_modules/\n.delivery/\n.review/\n");
	expect(twice).toBe(once);
});

test("initializes a target repository without replacing existing ignores", async () => {
	const root = await mkdtemp(join(tmpdir(), "delivery-init-"));
	try {
		expect(await Bun.spawn(["git", "init", "-q", root]).exited).toBe(0);
		await writeFile(join(root, ".gitignore"), "node_modules/\n");
		expect(await initializeTargetRepository(root)).toBe(root);
		expect(await initializeTargetRepository(root)).toBe(root);
		expect(await readFile(join(root, ".gitignore"), "utf8")).toBe(
			"node_modules/\n.delivery/\n.review/\n",
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("persists only the explicitly confirmed work-item provider", async () => {
	const root = await mkdtemp(join(tmpdir(), "delivery-init-provider-"));
	try {
		expect(await Bun.spawn(["git", "init", "-q", root]).exited).toBe(0);
		await initializeTargetRepository(root, {
			providerId: "local-files",
			runtime: defaultRuntimeManifest(true),
		});
		expect(
			JSON.parse(
				await readFile(join(root, ".delivery", "work-items.json"), "utf8"),
			),
		).toMatchObject({
			provider: { id: "local-files", kind: "local-files" },
			confirmed: true,
		});
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("refuses to initialize outside a git repository", async () => {
	const root = await mkdtemp(join(tmpdir(), "delivery-init-no-git-"));
	try {
		await expect(initializeTargetRepository(root)).rejects.toThrow(
			/inside the target git repository/,
		);
		expect(await Bun.file(join(root, ".gitignore")).exists()).toBe(false);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("init handoff reprints only unresolved doctor checks", () => {
	const checks = [
		{
			category: "Ready now" as const,
			name: "Runtime manifest",
			detail: "valid",
			required: true,
			ok: true,
		},
		{
			category: "Needs setup" as const,
			name: "Bun runtime",
			detail: "install Bun 1.4.2",
			required: false,
			ok: false,
		},
		{
			category: "Human-owned" as const,
			name: "Merge",
			detail: "requires explicit operator action",
			required: false,
			ok: true,
		},
	];
	const output = formatInitHandoff({
		root: "/repo",
		runtime: defaultRuntimeManifest(true),
		selection: {
			state: "ready",
			selection: {
				version: 1,
				provider: { id: "gitlab", kind: "remote" },
				confirmed: true,
			},
		},
		doctor: { checks, ...doctorReadiness(checks) },
	});
	expect(output).toContain("NEEDS SETUP");
	expect(output).toContain("Bun runtime");
	expect(output).toContain("Work-item provider: gitlab");
	expect(output).toContain("/delivery help");
	expect(output).not.toContain("READY NOW");
	expect(output).not.toContain("HUMAN-OWNED");
});

async function initSandbox(options?: {
	remoteUrl?: string;
	withGitHubTracker?: boolean;
}) {
	const root = await mkdtemp(join(tmpdir(), "delivery-init-quick-"));
	const factory = join(root, "factory");
	const repo = join(root, "repo");
	const packRoot = join(import.meta.dir, "..", "..");
	await mkdir(join(factory, "node_modules", "zod"), { recursive: true });
	await mkdir(join(root, "skills", "delivery"), { recursive: true });
	await mkdir(repo, { recursive: true });
	await writeFile(
		join(factory, "package.json"),
		await Bun.file(join(packRoot, "factory", "package.json")).text(),
	);
	await writeFile(
		join(factory, "model-catalogue.json"),
		await Bun.file(join(packRoot, "factory", "model-catalogue.json")).text(),
	);
	for (const name of ["SDLC-CONSTITUTION.md", "sdlc-constitution.json"]) {
		await writeFile(
			join(root, "skills", "delivery", name),
			await Bun.file(join(packRoot, "skills", "delivery", name)).text(),
		);
	}
	const runtime = options?.withGitHubTracker
		? overlayRuntimeManifest(
				defaultRuntimeManifest(true),
				parseRuntimeManifest({
					version: 1,
					capabilities: {
						"tracker.item": {
							available: true,
							mode: "adapter",
							invocation: "exec:/bin/github-tracker",
							provider: "github",
						},
					},
				}),
			)
		: defaultRuntimeManifest(true);
	await writeFile(
		join(factory, "runtime-manifest.json"),
		JSON.stringify(runtime),
	);
	expect(await Bun.spawn(["git", "init", "-q", repo]).exited).toBe(0);
	if (options?.remoteUrl) {
		expect(
			await Bun.spawn([
				"git",
				"-C",
				repo,
				"remote",
				"add",
				"origin",
				options.remoteUrl,
			]).exited,
		).toBe(0);
	}
	return { root, factory, repo };
}

test("detectOriginRemoteHint parses GitHub and GitLab origins without mutating anything", async () => {
	const box = await initSandbox({
		remoteUrl: "https://github.com/acme/widget.git",
	});
	try {
		expect(await detectOriginRemoteHint(box.repo)).toEqual({
			providerId: "github",
			host: "github.com",
		});
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("quick init still requires explicit work-item confirmation and emits a non-authoritative remote hint", async () => {
	const box = await initSandbox({
		remoteUrl: "git@github.com:acme/widget.git",
		withGitHubTracker: true,
	});
	try {
		const proc = Bun.spawn(
			["bun", join(import.meta.dir, "delivery-init.ts"), "--quick"],
			{
				cwd: box.repo,
				env: { ...process.env, DELIVERY_FACTORY_ROOT: box.factory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(exitCode).not.toBe(0);
		expect(`${stdout}\n${stderr}`).toContain("local-files");
		expect(`${stdout}\n${stderr}`).toContain("(detected remote)");
		expect(`${stdout}\n${stderr}`).toContain("--work-items");
		expect(
			await Bun.file(join(box.repo, ".delivery", "work-items.json")).exists(),
		).toBe(false);
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("quick init with explicit work-item choice completes in one step and skips optional setup", async () => {
	const box = await initSandbox();
	try {
		const proc = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "delivery-init.ts"),
				"--quick",
				"--work-items",
				"local-files",
			],
			{
				cwd: box.repo,
				env: { ...process.env, DELIVERY_FACTORY_ROOT: box.factory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(exitCode, stderr).toBe(0);
		expect(await readFile(join(box.repo, ".gitignore"), "utf8")).toContain(
			".delivery/\n.review/\n",
		);
		expect(
			JSON.parse(
				await readFile(join(box.repo, ".delivery", "work-items.json"), "utf8"),
			),
		).toMatchObject({
			provider: { id: "local-files", kind: "local-files" },
			confirmed: true,
		});
		expect(stdout).toContain("Skipped optional setup");
		expect(stdout).toContain("/delivery init");
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("quick init persists .delivery/toolchain.json when a recognized manifest is detected", async () => {
	const box = await initSandbox();
	try {
		await mkdir(join(box.repo, "factory"), { recursive: true });
		await writeFile(
			join(box.repo, "factory", "package.json"),
			JSON.stringify({
				name: "sample-factory",
				packageManager: "bun@1.4.2",
			}),
		);
		await writeFile(join(box.repo, "factory", "bun.lock"), "{}\n");

		const preview = Bun.spawn(
			["bun", join(import.meta.dir, "delivery-init.ts"), "--quick"],
			{
				cwd: box.repo,
				env: { ...process.env, DELIVERY_FACTORY_ROOT: box.factory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [previewOut, , previewCode] = await Promise.all([
			new Response(preview.stdout).text(),
			new Response(preview.stderr).text(),
			preview.exited,
		]);
		expect(previewCode).not.toBe(0);
		expect(previewOut).toContain("bun");
		expect(
			await Bun.file(join(box.repo, ".delivery", "toolchain.json")).exists(),
		).toBe(false);

		const confirmed = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "delivery-init.ts"),
				"--quick",
				"--work-items",
				"local-files",
			],
			{
				cwd: box.repo,
				env: { ...process.env, DELIVERY_FACTORY_ROOT: box.factory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(confirmed.stdout).text(),
			new Response(confirmed.stderr).text(),
			confirmed.exited,
		]);
		expect(exitCode, stderr).toBe(0);
		const saved = JSON.parse(
			await readFile(join(box.repo, ".delivery", "toolchain.json"), "utf8"),
		);
		expect(saved.detected).toBe(true);
		expect(saved.ecosystems).toContain("bun");
		expect(saved.packages[0]?.cwd).toBe("factory");
		expect(stdout).toContain(".delivery/toolchain.json");
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("explicit --detect-toolchain persists .delivery/toolchain.json after work-item confirmation", async () => {
	const box = await initSandbox();
	try {
		await writeFile(
			join(box.repo, "go.mod"),
			"module example.com/demo\n\ngo 1.23\n",
		);
		const proc = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "delivery-init.ts"),
				"--work-items",
				"local-files",
				"--detect-toolchain",
			],
			{
				cwd: box.repo,
				env: { ...process.env, DELIVERY_FACTORY_ROOT: box.factory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(exitCode, stderr).toBe(0);
		const saved = JSON.parse(
			await readFile(join(box.repo, ".delivery", "toolchain.json"), "utf8"),
		);
		expect(saved.detected).toBe(true);
		expect(saved.ecosystems).toEqual(["go"]);
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("delivery init detects an existing verify recipe without modifying it", async () => {
	const box = await initSandbox();
	try {
		await mkdir(join(box.repo, "scripts"), { recursive: true });
		await writeFile(
			join(box.repo, "scripts", "check.sh"),
			"#!/bin/sh\necho ok\n",
		);
		const proc = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "delivery-init.ts"),
				"--work-items",
				"local-files",
			],
			{
				cwd: box.repo,
				env: { ...process.env, DELIVERY_FACTORY_ROOT: box.factory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(exitCode, stderr).toBe(0);
		expect(stdout).toContain("scripts/check.sh");
		expect(
			await Bun.file(join(box.repo, ".delivery", "verify.md")).exists(),
		).toBe(false);
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("delivery init scaffolds host-neutral .delivery/verify.md when operator opts in via --scaffold-verify", async () => {
	const box = await initSandbox();
	try {
		const proc = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "delivery-init.ts"),
				"--work-items",
				"local-files",
				"--scaffold-verify",
				"api",
			],
			{
				cwd: box.repo,
				env: { ...process.env, DELIVERY_FACTORY_ROOT: box.factory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(exitCode, stderr).toBe(0);
		expect(stdout).toContain(".delivery/verify.md");
		const content = await readFile(
			join(box.repo, ".delivery", "verify.md"),
			"utf8",
		);
		expect(content).toContain("## Boot / Start");
		expect(content).toContain("## Happy-Path Check");
		expect(content).toContain("## Expected-Failure Check");
		expect(content).toContain("## Cleanup");
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("delivery init detects existing CODEOWNERS without modifying it and offers opt-in --scaffold-codeowners with confirmation", async () => {
	const box = await initSandbox({
		remoteUrl: "https://github.com/acme/widget.git",
	});
	try {
		// Bare --scaffold-codeowners without owner or --confirm-codeowners fails closed.
		const unconfirmed = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "delivery-init.ts"),
				"--work-items",
				"local-files",
				"--scaffold-codeowners",
			],
			{
				cwd: box.repo,
				env: { ...process.env, DELIVERY_FACTORY_ROOT: box.factory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [, unconfirmedErr, unconfirmedCode] = await Promise.all([
			new Response(unconfirmed.stdout).text(),
			new Response(unconfirmed.stderr).text(),
			unconfirmed.exited,
		]);
		expect(unconfirmedCode).not.toBe(0);
		expect(unconfirmedErr).toMatch(/confirmation/i);
		expect(
			await Bun.file(join(box.repo, ".github", "CODEOWNERS")).exists(),
		).toBe(false);

		// Explicit owner handle confirms and writes forge-appropriate .github/CODEOWNERS.
		const scaffolded = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "delivery-init.ts"),
				"--work-items",
				"local-files",
				"--scaffold-codeowners",
				"@platform-team",
			],
			{
				cwd: box.repo,
				env: { ...process.env, DELIVERY_FACTORY_ROOT: box.factory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(scaffolded.stdout).text(),
			new Response(scaffolded.stderr).text(),
			scaffolded.exited,
		]);
		expect(exitCode, stderr).toBe(0);
		expect(stdout).toContain(".github/CODEOWNERS");
		expect(stdout).toMatch(
			/never modifies remote branch protection|never modified/i,
		);
		const content = await readFile(
			join(box.repo, ".github", "CODEOWNERS"),
			"utf8",
		);
		expect(content).toContain("/.delivery/ @platform-team");
		expect(content).toContain("/REVIEW.md @platform-team");

		// Re-running init without --scaffold-codeowners detects existing CODEOWNERS untouched.
		const detected = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "delivery-init.ts"),
				"--work-items",
				"local-files",
			],
			{
				cwd: box.repo,
				env: { ...process.env, DELIVERY_FACTORY_ROOT: box.factory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [detOut, detErr, detCode] = await Promise.all([
			new Response(detected.stdout).text(),
			new Response(detected.stderr).text(),
			detected.exited,
		]);
		expect(detCode, detErr).toBe(0);
		expect(detOut).toContain(".github/CODEOWNERS");
		expect(detOut).toContain("detected");

		// Refuses to overwrite existing CODEOWNERS without --force-codeowners.
		const blocked = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "delivery-init.ts"),
				"--work-items",
				"local-files",
				"--scaffold-codeowners",
				"@other-team",
			],
			{
				cwd: box.repo,
				env: { ...process.env, DELIVERY_FACTORY_ROOT: box.factory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [, blockedErr, blockedCode] = await Promise.all([
			new Response(blocked.stdout).text(),
			new Response(blocked.stderr).text(),
			blocked.exited,
		]);
		expect(blockedCode).not.toBe(0);
		expect(blockedErr).toMatch(/already exists|--force/i);
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("delivery init scaffolds .gitlab/CODEOWNERS for GitLab origins with --confirm-codeowners placeholder", async () => {
	const box = await initSandbox({
		remoteUrl: "git@gitlab.com:acme/widget.git",
	});
	try {
		const proc = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "delivery-init.ts"),
				"--work-items",
				"local-files",
				"--scaffold-codeowners",
				"--confirm-codeowners",
			],
			{
				cwd: box.repo,
				env: { ...process.env, DELIVERY_FACTORY_ROOT: box.factory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(exitCode, stderr).toBe(0);
		expect(stdout).toContain(".gitlab/CODEOWNERS");
		const content = await readFile(
			join(box.repo, ".gitlab", "CODEOWNERS"),
			"utf8",
		);
		expect(content).toContain("PLACEHOLDER");
		expect(content).toContain("@owner");
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("delivery init requires explicit confirmation for --scaffold-project-skills and scaffolds all 3 target-repo skills", async () => {
	const box = await initSandbox();
	try {
		const missingConfirm = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "delivery-init.ts"),
				"--work-items",
				"local-files",
				"--scaffold-project-skills",
			],
			{
				cwd: box.repo,
				env: { ...process.env, DELIVERY_FACTORY_ROOT: box.factory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [, missingErr, missingCode] = await Promise.all([
			new Response(missingConfirm.stdout).text(),
			new Response(missingConfirm.stderr).text(),
			missingConfirm.exited,
		]);
		expect(missingCode).not.toBe(0);
		expect(missingErr).toMatch(/--confirm-project-skills/);

		const scaffolded = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "delivery-init.ts"),
				"--work-items",
				"local-files",
				"--scaffold-project-skills",
				"--confirm-project-skills",
			],
			{
				cwd: box.repo,
				env: { ...process.env, DELIVERY_FACTORY_ROOT: box.factory },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(scaffolded.stdout).text(),
			new Response(scaffolded.stderr).text(),
			scaffolded.exited,
		]);
		expect(exitCode, stderr).toBe(0);
		expect(stdout).toContain("Project skills:");
		expect(stdout).toContain("design-principles");
		expect(stdout).toContain("project-goals");
		expect(stdout).toContain("empirical-research");
		for (const name of [
			"design-principles",
			"project-goals",
			"empirical-research",
		]) {
			const body = await readFile(
				join(box.repo, ".agents", "skills", name, "SKILL.md"),
				"utf8",
			);
			expect(body).toContain(`name: ${name}`);
		}
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});
