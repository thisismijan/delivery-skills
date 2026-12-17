import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	credentialState,
	evaluateProvider,
	githubCredentialPresent,
	gitlabCredentialPresent,
} from "./provider-contract";

const gitlab = {
	name: "gitlab",
	version: 1,
	kind: "forge" as const,
	tools: ["gitlab-forge", "gitlab-work-item"],
	capabilities: ["forge.change", "review.publish", "tracker.item"],
};

const setup = join(
	import.meta.dir,
	"..",
	"..",
	"providers",
	"gitlab",
	"setup.sh",
);

test("GitLab capabilities advertise exec:absolute path and provider gitlab", async () => {
	const root = await mkdtemp(join(tmpdir(), "provider-contract-"));
	try {
		await writeFile(join(root, "gitlab-forge"), "#!/usr/bin/env bun\n");
		await writeFile(join(root, "gitlab-work-item"), "#!/usr/bin/env bun\n");
		const ready = evaluateProvider(gitlab, {
			binDir: root,
			env: { GITLAB_TOKEN: "present-but-never-reported" },
			which: (name) => `/usr/bin/${name}`,
		});
		expect(ready.ready).toBe(true);
		expect(ready.runtime.capabilities["forge.change"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(root, "gitlab-forge")}`,
			provider: "gitlab",
		});
		expect(ready.runtime.capabilities["review.publish"]).toEqual(
			ready.runtime.capabilities["forge.change"],
		);
		expect(ready.runtime.capabilities["tracker.item"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(root, "gitlab-work-item")}`,
			provider: "gitlab",
		});
		expect(JSON.stringify(ready)).not.toContain("present-but-never-reported");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("missing GitLab setup stays unavailable and names remedies", async () => {
	const root = await mkdtemp(join(tmpdir(), "provider-contract-missing-"));
	try {
		const missing = evaluateProvider(gitlab, {
			binDir: root,
			env: {},
			which: () => null,
		});
		expect(missing.ready).toBe(false);
		expect(missing.runtime.capabilities["forge.change"]?.available).toBe(false);
		expect(missing.runtime.capabilities["review.publish"]?.available).toBe(
			false,
		);
		expect(missing.runtime.capabilities["tracker.item"]?.available).toBe(false);
		expect(missing.reasons.join("\n")).toMatch(/GITLAB_TOKEN/);
		expect(missing.reasons.join("\n")).toMatch(/gitlab-forge/);
		expect(missing.reasons.join("\n")).toMatch(/gitlab-work-item/);
		expect(missing.reasons.join("\n")).toMatch(/bun/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("GitLab setup installs forge and work-item executables without compatibility wrappers", async () => {
	const root = await mkdtemp(join(tmpdir(), "provider-contract-setup-"));
	try {
		const bin = join(root, "bin");
		await mkdir(bin, { recursive: true });
		const proc = Bun.spawn(["bash", setup], {
			env: {
				...process.env,
				DELIVERY_BIN_DIR: bin,
				HOME: root,
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(code).toBe(0);
		expect(`${stdout}\n${stderr}`).not.toMatch(/GITLAB_TOKEN=|glpat-/);
		for (const tool of ["gitlab-forge", "gitlab-work-item", "gitlab-host.ts"]) {
			const installed = Bun.file(join(bin, tool));
			expect(await installed.exists()).toBe(true);
		}
		expect(await Bun.file(join(bin, "gl-mr")).exists()).toBe(false);
		expect(await Bun.file(join(bin, "gl-note")).exists()).toBe(false);
		const source = await Bun.file(join(bin, "gitlab-forge")).text();
		expect(source.startsWith("#!/usr/bin/env bun")).toBe(true);
		expect(source).not.toContain("DELIVERY_PACK_ROOT");
		expect(source).toContain("./gitlab-host");
		const ready = evaluateProvider(gitlab, {
			binDir: bin,
			env: { GITLAB_TOKEN: "present-but-never-reported", HOME: root },
			which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
		});
		expect(ready.ready).toBe(true);
		expect(ready.runtime.capabilities["forge.change"]?.invocation).toBe(
			`exec:${join(bin, "gitlab-forge")}`,
		);
		expect(ready.runtime.capabilities["forge.change"]?.provider).toBe("gitlab");
		expect(ready.runtime.capabilities["review.publish"]?.invocation).toBe(
			ready.runtime.capabilities["forge.change"]?.invocation,
		);
		expect(ready.runtime.capabilities["tracker.item"]?.invocation).toBe(
			`exec:${join(bin, "gitlab-work-item")}`,
		);
		expect(JSON.stringify(ready)).not.toContain("present-but-never-reported");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("GitLab probes advertised capabilities independently", async () => {
	const root = await mkdtemp(
		join(tmpdir(), "provider-contract-gitlab-partial-"),
	);
	try {
		await writeFile(join(root, "gitlab-forge"), "#!/usr/bin/env bun\n");
		const partial = evaluateProvider(gitlab, {
			binDir: root,
			env: { GITLAB_TOKEN: "present-but-never-reported" },
			which: (name) => `/usr/bin/${name}`,
		});
		expect(partial.ready).toBe(false);
		expect(partial.runtime.capabilities["forge.change"]?.available).toBe(true);
		expect(partial.runtime.capabilities["review.publish"]?.available).toBe(
			true,
		);
		expect(partial.runtime.capabilities["tracker.item"]?.available).toBe(false);
		expect(partial.reasons.join("\n")).toMatch(/gitlab-work-item/);
		expect(JSON.stringify(partial)).not.toContain("present-but-never-reported");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

const jiraSetup = join(
	import.meta.dir,
	"..",
	"..",
	"providers",
	"jira",
	"setup.sh",
);

test("Jira stays unavailable until the tracker executable, site and credentials are present", () => {
	const jira = evaluateProvider(
		{ name: "jira", version: 1, kind: "tracker", tools: [] },
		{ binDir: "/unused", env: {}, which: () => null },
	);
	expect(jira.ready).toBe(false);
	expect(jira.runtime.capabilities["tracker.item"]?.available).toBe(false);
	expect(jira.reasons.join("\n")).toMatch(/jira-tracker/);
	expect(jira.reasons.join("\n")).toMatch(/bun/);
	expect(jira.reasons.join("\n")).toMatch(/JIRA_SITE/);
	// The project is per repository, so installing never asks for one.
	expect(jira.reasons.join("\n")).not.toMatch(/JIRA_PROJECT|project key/);
	expect(jira.reasons.join("\n")).toMatch(/JIRA_EMAIL/);
});

test("Jira capabilities advertise exec:absolute path and provider jira", async () => {
	const root = await mkdtemp(join(tmpdir(), "provider-contract-jira-"));
	try {
		await writeFile(join(root, "jira-tracker"), "#!/usr/bin/env bun\n");
		const ready = evaluateProvider(
			{ name: "jira", version: 1, kind: "tracker", tools: ["jira-tracker"] },
			{
				binDir: root,
				env: {
					JIRA_SITE: "https://acme.atlassian.net",
					JIRA_EMAIL: "ada@example.test",
					JIRA_API_TOKEN: "present-but-never-reported",
				},
				which: (name) => `/usr/bin/${name}`,
			},
		);
		expect(ready.ready).toBe(true);
		expect(ready.runtime.capabilities["tracker.item"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(root, "jira-tracker")}`,
			provider: "jira",
		});
		expect(JSON.stringify(ready)).not.toContain("present-but-never-reported");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("Jira setup installs jira-tracker and advertises tracker.item", async () => {
	const root = await mkdtemp(join(tmpdir(), "provider-contract-jira-setup-"));
	try {
		const bin = join(root, "bin");
		await mkdir(bin, { recursive: true });
		const proc = Bun.spawn(["bash", jiraSetup], {
			env: {
				...process.env,
				DELIVERY_BIN_DIR: bin,
				HOME: root,
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(code).toBe(0);
		expect(`${stdout}\n${stderr}`).not.toMatch(/JIRA_API_TOKEN=|ATATT/);
		const installed = Bun.file(join(bin, "jira-tracker"));
		expect(await installed.exists()).toBe(true);
		const source = await installed.text();
		expect(source.startsWith("#!/usr/bin/env bun")).toBe(true);
		expect(source).not.toContain("DELIVERY_PACK_ROOT");
		const ready = evaluateProvider(
			{ name: "jira", version: 1, kind: "tracker", tools: ["jira-tracker"] },
			{
				binDir: bin,
				env: {
					JIRA_SITE: "https://acme.atlassian.net",
					JIRA_EMAIL: "ada@example.test",
					JIRA_API_TOKEN: "present-but-never-reported",
					HOME: root,
				},
				which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
			},
		);
		expect(ready.ready).toBe(true);
		expect(ready.runtime.capabilities["tracker.item"]?.invocation).toBe(
			`exec:${join(bin, "jira-tracker")}`,
		);
		expect(ready.runtime.capabilities["tracker.item"]?.provider).toBe("jira");
		expect(JSON.stringify(ready)).not.toContain("present-but-never-reported");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

const github = {
	name: "github",
	version: 1,
	kind: "forge" as const,
	capabilities: ["forge.change", "review.publish", "tracker.item"] as const,
	tools: ["github-forge", "github-tracker"],
};
const githubSetup = join(
	import.meta.dir,
	"..",
	"..",
	"providers",
	"github",
	"setup.sh",
);

test("GitHub capabilities advertise forge, review, and tracker from one provider", async () => {
	const root = await mkdtemp(join(tmpdir(), "provider-contract-github-"));
	try {
		await writeFile(join(root, "github-forge"), "#!/usr/bin/env bun\n");
		await writeFile(join(root, "github-tracker"), "#!/usr/bin/env bun\n");
		const ready = evaluateProvider(github, {
			binDir: root,
			env: { GITHUB_TOKEN: "present-but-never-reported" },
			which: (name) => `/usr/bin/${name}`,
		});
		expect(ready.ready).toBe(true);
		expect(ready.runtime.capabilities["forge.change"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(root, "github-forge")}`,
			provider: "github",
		});
		expect(ready.runtime.capabilities["review.publish"]).toEqual(
			ready.runtime.capabilities["forge.change"],
		);
		expect(ready.runtime.capabilities["tracker.item"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(root, "github-tracker")}`,
			provider: "github",
		});
		expect(JSON.stringify(ready)).not.toContain("present-but-never-reported");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("GitHub probes advertised capabilities independently", async () => {
	const root = await mkdtemp(
		join(tmpdir(), "provider-contract-github-partial-"),
	);
	try {
		await writeFile(join(root, "github-forge"), "#!/usr/bin/env bun\n");
		const partial = evaluateProvider(github, {
			binDir: root,
			env: { GH_TOKEN: "present-but-never-reported" },
			which: (name) => `/usr/bin/${name}`,
		});
		expect(partial.ready).toBe(false);
		expect(partial.runtime.capabilities["forge.change"]?.available).toBe(true);
		expect(partial.runtime.capabilities["tracker.item"]?.available).toBe(false);
		expect(partial.reasons.join("\n")).toMatch(/github-tracker/);
		expect(JSON.stringify(partial)).not.toContain("present-but-never-reported");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("GitHub setup installs both adapters", async () => {
	const root = await mkdtemp(join(tmpdir(), "provider-contract-github-setup-"));
	try {
		const bin = join(root, "bin");
		await mkdir(bin, { recursive: true });
		const proc = Bun.spawn(["bash", githubSetup], {
			env: {
				...process.env,
				DELIVERY_BIN_DIR: bin,
				HOME: root,
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(code).toBe(0);
		expect(`${stdout}\n${stderr}`).not.toMatch(/GITHUB_TOKEN=|github_pat_/);
		for (const tool of ["github-forge", "github-tracker", "github-client.ts"]) {
			expect(await Bun.file(join(bin, tool)).exists()).toBe(true);
		}
		const source = await Bun.file(join(bin, "github-forge")).text();
		expect(source.startsWith("#!/usr/bin/env bun")).toBe(true);
		expect(source).toContain("./github-client");
		expect(source).not.toContain("DELIVERY_PACK_ROOT");
		const ready = evaluateProvider(github, {
			binDir: bin,
			env: { GITHUB_TOKEN: "present-but-never-reported", HOME: root },
			which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
		});
		expect(ready.ready).toBe(true);
		expect(ready.runtime.capabilities["tracker.item"]?.invocation).toBe(
			`exec:${join(bin, "github-tracker")}`,
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("unknown provider capabilities fail closed", async () => {
	const root = await mkdtemp(join(tmpdir(), "provider-contract-unknown-"));
	try {
		await writeFile(join(root, "gitlab-forge"), "#!/usr/bin/env bun\n");
		await writeFile(join(root, "gitlab-work-item"), "#!/usr/bin/env bun\n");
		const rejected = evaluateProvider(
			{
				...gitlab,
				capabilities: ["forge.change", "not-a-capability"],
			},
			{
				binDir: root,
				env: { GITLAB_TOKEN: "present-but-never-reported" },
				which: (name) => `/usr/bin/${name}`,
			},
		);
		expect(rejected.ready).toBe(false);
		expect(rejected.runtime.capabilities["forge.change"]?.available).toBe(
			false,
		);
		expect(rejected.reasons.join("\n")).toMatch(
			/forge\.change, review\.publish, tracker\.item, or observability\.signals/,
		);
		expect(JSON.stringify(rejected)).not.toContain(
			"present-but-never-reported",
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("OpenSpec readiness follows the installed CLI without inventing a runtime capability", async () => {
	const root = await mkdtemp(join(tmpdir(), "provider-contract-openspec-"));
	try {
		await mkdir(root, { recursive: true });
		const openspec = evaluateProvider(
			{ name: "openspec", version: 1, kind: "spec-tool", tools: [] },
			{
				binDir: root,
				env: {},
				which: (name) => (name === "openspec" ? "/bin/openspec" : null),
			},
		);
		expect(openspec.ready).toBe(true);
		expect(openspec.runtime.capabilities).toEqual({});
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("legacy ~/token does not satisfy either GitHub or GitLab credentials and dedicated files isolate them", async () => {
	const home = await mkdtemp(join(tmpdir(), "provider-contract-tokens-"));
	try {
		await writeFile(join(home, "token"), "ambiguous-secret\n");
		expect(githubCredentialPresent({ HOME: home })).toBe(false);
		expect(gitlabCredentialPresent({ HOME: home })).toBe(false);

		const ghMissing = credentialState("github", { HOME: home });
		expect(ghMissing.ready).toBe(false);
		expect(ghMissing.reasons.join("\n")).toContain("~/github-token");
		expect(ghMissing.reasons.join("\n")).not.toContain("~/token");

		const glMissing = credentialState("gitlab", { HOME: home });
		expect(glMissing.ready).toBe(false);
		expect(glMissing.reasons.join("\n")).toContain("~/gitlab-token");
		expect(glMissing.reasons.join("\n")).not.toContain("~/token");

		await writeFile(join(home, "github-token"), "gh-only\n");
		expect(githubCredentialPresent({ HOME: home })).toBe(true);
		expect(gitlabCredentialPresent({ HOME: home })).toBe(false);

		await writeFile(join(home, "gitlab-token"), "gl-only\n");
		expect(githubCredentialPresent({ HOME: home })).toBe(true);
		expect(gitlabCredentialPresent({ HOME: home })).toBe(true);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

test("authenticated gh and glab CLI sessions satisfy credential detection without leaking secrets", async () => {
	const root = await mkdtemp(join(tmpdir(), "provider-contract-cli-auth-"));
	try {
		const bin = join(root, "bin");
		await mkdir(bin, { recursive: true });
		const gh = join(bin, "gh");
		const glab = join(bin, "glab");
		await writeFile(
			gh,
			'#!/bin/sh\nif [ "$1" = "auth" ] && [ "$2" = "status" ]; then exit 0; fi\nexit 1\n',
		);
		await writeFile(
			glab,
			'#!/bin/sh\nif [ "$1" = "auth" ] && [ "$2" = "status" ]; then exit 1; fi\nexit 1\n',
		);
		await chmod(gh, 0o755);
		await chmod(glab, 0o755);
		const env = { HOME: root, PATH: bin };
		const which = (name: string) =>
			name === "gh" ? gh : name === "glab" ? glab : null;
		expect(githubCredentialPresent(env, { which })).toBe(true);
		expect(gitlabCredentialPresent(env, { which })).toBe(false);

		await writeFile(
			glab,
			'#!/bin/sh\nif [ "$1" = "auth" ] && [ "$2" = "status" ]; then exit 0; fi\nexit 1\n',
		);
		expect(gitlabCredentialPresent(env, { which })).toBe(true);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("arbitrary third-party v2 provider passes install overlay, doctor, and work-item-config with zero core edits", async () => {
	const root = await mkdtemp(join(tmpdir(), "provider-contract-v2-acme-"));
	try {
		const providersDir = join(root, "providers");
		const acmeDir = join(providersDir, "acme");
		const skillsDir = join(root, "skills");
		const binDir = join(root, "bin");
		const repoDir = join(root, "repo");
		await mkdir(acmeDir, { recursive: true });
		await mkdir(binDir, { recursive: true });
		await mkdir(repoDir, { recursive: true });

		const acmeManifest = {
			name: "acme",
			displayName: "Acme",
			version: 2,
			kind: "tracker",
			capabilities: ["tracker.item"],
			executables: { "tracker.item": "acme-tracker" },
			credentials: {
				anyOf: [{ env: ["ACME_TOKEN"] }],
			},
			requiredSettings: ["workspace"],
			optionalSettings: ["board"],
			mcpAliases: {
				servers: ["acme"],
				forbidden: ["delete_item"],
				operations: {
					read: { tools: ["get_item"], arguments: { id: "{{ref}}" } },
				},
			},
		};
		await writeFile(
			join(acmeDir, "provider.json"),
			`${JSON.stringify(acmeManifest, null, 2)}\n`,
		);
		await writeFile(
			join(acmeDir, "setup.sh"),
			`#!/usr/bin/env bash
set -euo pipefail
bin_dir="\${DELIVERY_BIN_DIR:-$HOME/.local/bin}"
mkdir -p "$bin_dir"
printf '#!/usr/bin/env bun\\nconsole.log("{}")\\n' > "$bin_dir/acme-tracker"
chmod 0755 "$bin_dir/acme-tracker"
`,
		);
		await chmod(join(acmeDir, "setup.sh"), 0o755);

		const secret = "acme_secret_token_never_print";
		const installer = join(import.meta.dir, "..", "..", "install.sh");
		const proc = Bun.spawn(
			["bash", installer, "--skills-dir", skillsDir, "--provider", "acme"],
			{
				cwd: join(import.meta.dir, "..", ".."),
				env: {
					...process.env,
					DELIVERY_INSTALL_SKIP_BUN: "1",
					DELIVERY_PROVIDERS_DIR: providersDir,
					DELIVERY_BIN_DIR: binDir,
					ACME_TOKEN: secret,
					PATH: `${binDir}:${process.env.PATH ?? ""}`,
				},
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(code, stderr).toBe(0);
		expect(stdout).toContain("Provider acme: ready");
		expect(`${stdout}\n${stderr}`).not.toContain(secret);

		// Persisted sanitized provider manifest inside installed _factory/providers/acme.json
		const persistedPath = join(skillsDir, "_factory", "providers", "acme.json");
		expect(await Bun.file(persistedPath).exists()).toBe(true);

		const runtime = JSON.parse(
			await Bun.file(
				join(skillsDir, "_factory", "runtime-manifest.json"),
			).text(),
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
			invocation: `exec:${join(binDir, "acme-tracker")}`,
			provider: "acme",
		});

		// Doctor probes the installed third-party provider dynamically
		const { remoteProviderDoctorChecks } = await import("./doctor");
		const { parseRuntimeManifest } = await import("./runtime-manifest");
		const parsedRuntime = parseRuntimeManifest(runtime);
		const readyChecks = remoteProviderDoctorChecks(
			parsedRuntime,
			{ ACME_TOKEN: secret },
			(name) => (name === "acme-tracker" ? join(binDir, name) : null),
			{ families: [] },
			undefined,
			undefined,
			{ factoryRoot: join(skillsDir, "_factory") },
		);
		expect(readyChecks).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: "acme-tracker", ok: true }),
				expect.objectContaining({ name: "Acme credential", ok: true }),
			]),
		);
		expect(JSON.stringify(readyChecks)).not.toContain(secret);

		const missingChecks = remoteProviderDoctorChecks(
			parsedRuntime,
			{},
			(name) => (name === "acme-tracker" ? join(binDir, name) : null),
			{ families: [] },
			undefined,
			undefined,
			{ factoryRoot: join(skillsDir, "_factory") },
		);
		expect(missingChecks).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					name: "Acme credential",
					ok: false,
					detail: expect.stringContaining("ACME_TOKEN"),
				}),
			]),
		);

		// work-item-config enforces requiredSettings: ["workspace"] from installed manifest
		const { configureWorkItemProvider, workItemSelectionStatus } = await import(
			"./work-item-config"
		);
		await configureWorkItemProvider({
			repositoryRoot: repoDir,
			providerId: "acme",
			runtime: parsedRuntime,
		});
		const missingSetting = await workItemSelectionStatus(
			repoDir,
			parsedRuntime,
			{
				factoryRoot: join(skillsDir, "_factory"),
			},
		);
		expect(missingSetting.state).toBe("unavailable");
		expect(missingSetting.remedy).toContain("--setting workspace=<value>");

		await configureWorkItemProvider({
			repositoryRoot: repoDir,
			providerId: "acme",
			runtime: parsedRuntime,
			settings: { workspace: "core" },
		});
		const readySetting = await workItemSelectionStatus(repoDir, parsedRuntime, {
			factoryRoot: join(skillsDir, "_factory"),
		});
		expect(readySetting.state).toBe("ready");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("malformed v2 provider manifest fails closed with non-zero exit and writes no overlay", async () => {
	const root = await mkdtemp(join(tmpdir(), "provider-contract-v2-bad-"));
	try {
		const binDir = join(root, "bin");
		await mkdir(binDir, { recursive: true });
		const contractScript = join(import.meta.dir, "provider-contract.ts");

		const badCases = [
			{
				dir: "badcap",
				manifest: {
					name: "badcap",
					version: 2,
					kind: "tracker",
					capabilities: ["tracker.item", "evil.capability"],
					executables: { "tracker.item": "badcap-tracker" },
				},
			},
			{
				dir: "traversal",
				manifest: {
					name: "traversal",
					version: 2,
					kind: "tracker",
					capabilities: ["tracker.item"],
					executables: { "tracker.item": "../evil" },
				},
			},
			{
				dir: "abspath",
				manifest: {
					name: "abspath",
					version: 2,
					kind: "tracker",
					capabilities: ["tracker.item"],
					executables: { "tracker.item": "/usr/bin/evil" },
				},
			},
		];

		for (const bad of badCases) {
			const providersDir = join(root, `providers-${bad.dir}`);
			const providerDir = join(providersDir, bad.dir);
			await mkdir(providerDir, { recursive: true });
			const manifestPath = join(providerDir, "provider.json");
			await writeFile(
				manifestPath,
				`${JSON.stringify(bad.manifest, null, 2)}\n`,
			);

			// Direct CLI invocation exits non-zero and writes no JSON overlay to stdout
			const cli = Bun.spawn(
				["bun", contractScript, "runtime", manifestPath, binDir],
				{ stdout: "pipe", stderr: "pipe" },
			);
			const [cliOut, cliErr, cliCode] = await Promise.all([
				new Response(cli.stdout).text(),
				new Response(cli.stderr).text(),
				cli.exited,
			]);
			expect(cliCode, bad.dir).not.toBe(0);
			expect(cliOut.trim(), bad.dir).toBe("");
			expect(cliErr.trim().length, bad.dir).toBeGreaterThan(0);

			// install.sh exits non-zero and leaves no partial overlay in runtime-manifest.json
			const skillsDir = join(root, `skills-${bad.dir}`);
			const installer = join(import.meta.dir, "..", "..", "install.sh");
			const inst = Bun.spawn(
				["bash", installer, "--skills-dir", skillsDir, "--provider", bad.dir],
				{
					cwd: join(import.meta.dir, "..", ".."),
					env: {
						...process.env,
						DELIVERY_INSTALL_SKIP_BUN: "1",
						DELIVERY_PROVIDERS_DIR: providersDir,
						DELIVERY_BIN_DIR: binDir,
					},
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			const instCode = await inst.exited;
			expect(instCode, bad.dir).not.toBe(0);
			expect(
				await Bun.file(
					join(skillsDir, "_factory", "runtime-manifest.json"),
				).exists(),
				bad.dir,
			).toBe(false);
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("built-in github, gitlab, jira, linear, sentry, and datadog manifests are valid v2 manifests", async () => {
	const providersRoot = join(import.meta.dir, "..", "..", "providers");
	for (const name of [
		"github",
		"gitlab",
		"jira",
		"linear",
		"sentry",
		"datadog",
	]) {
		const raw = (await Bun.file(
			join(providersRoot, name, "provider.json"),
		).json()) as {
			version: number;
			name: string;
			executables?: Record<string, string>;
		};
		expect(raw.name).toBe(name);
		expect(raw.version).toBe(2);
		expect(raw.executables).toBeDefined();
	}
});
