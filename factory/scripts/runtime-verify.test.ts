import { describe, expect, test } from "bun:test";
import {
	chmod,
	cp,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanText } from "./generic-boundary";
import {
	APP_KINDS,
	MAX_OUTPUT_BYTES,
	RuntimeVerifyArtifactSchema,
	boundVerifyOutput,
	checkRuntimeVerify,
	discoverVerifyRecipe,
	doctorVerifyContract,
	featureMapDirFor,
	findPlaceholders,
	formatReadinessSnippet,
	recordRuntimeVerify,
	runRuntimeVerifyCli,
	scaffoldVerifyContract,
	shouldRunRuntimeVerify,
} from "./runtime-verify";

async function withTempDir(
	prefix: string,
	fn: (root: string) => Promise<void>,
): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), prefix));
	try {
		await fn(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

describe("discoverVerifyRecipe", () => {
	test("follows strict priority order across canonical, shared skill, host skills, and scripts", async () => {
		await withTempDir("runtime-verify-discover-", async (root) => {
			expect(await discoverVerifyRecipe(root)).toEqual({
				ok: true,
				found: false,
				kind: "none",
				path: null,
				hostNeutral: false,
			});

			await mkdir(join(root, "scripts"), { recursive: true });
			await writeFile(join(root, "scripts", "check.sh"), "#!/bin/sh\nexit 0\n");
			expect(await discoverVerifyRecipe(root)).toEqual({
				ok: true,
				found: true,
				kind: "script",
				path: "scripts/check.sh",
				hostNeutral: true,
			});

			await writeFile(
				join(root, "scripts", "verify.sh"),
				"#!/bin/sh\nexit 0\n",
			);
			expect(await discoverVerifyRecipe(root)).toEqual({
				ok: true,
				found: true,
				kind: "script",
				path: "scripts/verify.sh",
				hostNeutral: true,
			});

			await mkdir(join(root, ".claude", "skills", "verify"), {
				recursive: true,
			});
			await writeFile(
				join(root, ".claude", "skills", "verify", "SKILL.md"),
				"# Verify\n",
			);
			expect(await discoverVerifyRecipe(root)).toEqual({
				ok: true,
				found: true,
				kind: "host-skill",
				path: ".claude/skills/verify/SKILL.md",
				hostNeutral: false,
			});

			await mkdir(join(root, ".cursor", "skills", "verify"), {
				recursive: true,
			});
			await writeFile(
				join(root, ".cursor", "skills", "verify", "SKILL.md"),
				"# Verify\n",
			);
			expect(await discoverVerifyRecipe(root)).toEqual({
				ok: true,
				found: true,
				kind: "host-skill",
				path: ".cursor/skills/verify/SKILL.md",
				hostNeutral: false,
			});

			await mkdir(join(root, ".agents", "skills", "verify"), {
				recursive: true,
			});
			await writeFile(
				join(root, ".agents", "skills", "verify", "SKILL.md"),
				"# Verify\n",
			);
			expect(await discoverVerifyRecipe(root)).toEqual({
				ok: true,
				found: true,
				kind: "agent-skill",
				path: ".agents/skills/verify/SKILL.md",
				hostNeutral: true,
			});

			await mkdir(join(root, ".delivery"), { recursive: true });
			await writeFile(
				join(root, ".delivery", "verify.md"),
				"# Canonical verify\n",
			);
			expect(await discoverVerifyRecipe(root)).toEqual({
				ok: true,
				found: true,
				kind: "delivery-verify",
				path: ".delivery/verify.md",
				hostNeutral: true,
			});
		});
	});

	test("ignores symlinked recipe targets and fails closed on symlinked repo root", async () => {
		await withTempDir("runtime-verify-symlink-", async (root) => {
			const outside = await mkdtemp(join(tmpdir(), "runtime-verify-outside-"));
			try {
				await writeFile(join(outside, "escape.md"), "# escaped\n");
				await mkdir(join(root, ".delivery"), { recursive: true });
				await symlink(
					join(outside, "escape.md"),
					join(root, ".delivery", "verify.md"),
				);
				expect(await discoverVerifyRecipe(root)).toEqual({
					ok: true,
					found: false,
					kind: "none",
					path: null,
					hostNeutral: false,
				});

				const linkRoot = join(outside, "repo-link");
				await symlink(root, linkRoot);
				await expect(discoverVerifyRecipe(linkRoot)).rejects.toThrow(
					/invalid repository root/i,
				);
			} finally {
				await rm(outside, { recursive: true, force: true });
			}
		});
	});
});

describe("scaffoldVerifyContract", () => {
	test("generates clean host-neutral templates for all app kinds with required sections", async () => {
		for (const appKind of APP_KINDS) {
			await withTempDir(`runtime-verify-scaffold-${appKind}-`, async (root) => {
				const result = await scaffoldVerifyContract(root, { appKind });
				expect(result).toMatchObject({
					ok: true,
					path: ".delivery/verify.md",
					appKind,
					overwritten: false,
					featureMapPath: ".delivery/verify/features/README.md",
				});
				expect(result.featurePaths.length).toBeGreaterThan(0);
				const content = await readFile(
					join(root, ".delivery", "verify.md"),
					"utf8",
				);
				expect(content).toContain("## Boot / Start");
				expect(content).toContain("## Happy-Path Check");
				expect(content).toContain("## Expected-Failure Check");
				expect(content).toContain("## Cleanup");
				expect(scanText(content, ".delivery/verify.md")).toEqual([]);
				expect(findPlaceholders(content)).toEqual([]);
				expect(content).toContain("## Self-proof");
				expect(content).toContain("## Evidence survives cleanup");
			});
		}
	});

	test("refuses to overwrite existing .delivery/verify.md unless --force is passed", async () => {
		await withTempDir("runtime-verify-overwrite-", async (root) => {
			await mkdir(join(root, ".delivery"), { recursive: true });
			await writeFile(
				join(root, ".delivery", "verify.md"),
				"# Custom recipe\n",
			);

			await expect(scaffoldVerifyContract(root)).rejects.toThrow(/--force/);
			expect(await readFile(join(root, ".delivery", "verify.md"), "utf8")).toBe(
				"# Custom recipe\n",
			);

			const overwritten = await scaffoldVerifyContract(root, {
				appKind: "api",
				force: true,
			});
			expect(overwritten.overwritten).toBe(true);
			expect(
				await readFile(join(root, ".delivery", "verify.md"), "utf8"),
			).toContain("## Boot / Start");
		});
	});

	test("fails closed on path traversal and symlinked .delivery paths", async () => {
		await withTempDir("runtime-verify-traversal-", async (root) => {
			await expect(
				scaffoldVerifyContract(root, { targetPath: "../escape.md" }),
			).rejects.toThrow(/traversal|inside repository/i);

			const outside = await mkdtemp(join(tmpdir(), "runtime-verify-sym-"));
			try {
				await symlink(outside, join(root, ".delivery"));
				await expect(scaffoldVerifyContract(root)).rejects.toThrow(/symlink/i);
			} finally {
				await rm(outside, { recursive: true, force: true });
			}
		});
	});
});

describe("shouldRunRuntimeVerify", () => {
	test("evaluates explicit surfaces case-insensitively", async () => {
		const hit = await shouldRunRuntimeVerify({
			surfaces: ["Config", "User-facing"],
		});
		expect(hit.shouldRun).toBe(true);
		expect(hit.matchedSurfaces).toEqual(["user-facing"]);

		const contract = await shouldRunRuntimeVerify({
			surfaces: ["contract"],
		});
		expect(contract.shouldRun).toBe(true);
		expect(contract.matchedSurfaces).toEqual(["contract"]);

		const internal = await shouldRunRuntimeVerify({
			surfaces: ["internal", "docs"],
		});
		expect(internal.shouldRun).toBe(false);
		expect(internal.matchedSurfaces).toEqual([]);
	});

	test("reads proposal.md and design.md while ignoring Out of Scope and negated phrases", async () => {
		await withTempDir("runtime-verify-surfaces-", async (root) => {
			const userFacingDir = join(root, "change-ui");
			await mkdir(userFacingDir, { recursive: true });
			await writeFile(
				join(userFacingDir, "proposal.md"),
				"# Proposal\n\n## What Changes\n- Adds a User-facing dashboard view and public Contract endpoint.\n",
			);
			const uiResult = await shouldRunRuntimeVerify({
				changeDir: userFacingDir,
			});
			expect(uiResult.shouldRun).toBe(true);
			expect(uiResult.matchedSurfaces).toEqual(["user-facing", "contract"]);

			const docOnlyDir = join(root, "change-docs");
			await mkdir(docOnlyDir, { recursive: true });
			await writeFile(
				join(docOnlyDir, "proposal.md"),
				[
					"# Proposal",
					"",
					"## What Changes",
					"- Refactors internal helper naming; no user-facing or contract surface changes.",
					"",
					"## Out of Scope",
					"- User-facing UI changes or Contract API routes.",
				].join("\n"),
			);
			await writeFile(
				join(docOnlyDir, "design.md"),
				"# Design\n\nInternal refactor only.\n",
			);
			const docResult = await shouldRunRuntimeVerify({
				changeDir: docOnlyDir,
			});
			expect(docResult.shouldRun).toBe(false);
			expect(docResult.matchedSurfaces).toEqual([]);
		});
	});
});

describe("boundVerifyOutput and recordRuntimeVerify", () => {
	test("scrubs secrets and bounds output strictly within 8 KiB including multi-byte UTF-8", () => {
		const secretLine = "Authorization: Bearer supersecret_token_1234567890\n";
		const repeated = `${secretLine}${"🔥".repeat(4000)}`;
		const { output, truncated } = boundVerifyOutput(repeated);
		expect(truncated).toBe(true);
		expect(Buffer.byteLength(output, "utf8")).toBeLessThanOrEqual(
			MAX_OUTPUT_BYTES,
		);
		expect(output).not.toContain("supersecret_token_1234567890");
		expect(output).toContain("[REDACTED]");
	});

	test("records valid evidence atomically and rejects contradictory passed status or unsafe change names", async () => {
		await withTempDir("runtime-verify-record-", async (root) => {
			const recorded = await recordRuntimeVerify(root, "local-10-verify", {
				head: "ecc1a4b30f981ef495dcd279c954a18cdab5e9d4",
				recipePath: ".delivery/verify.md",
				happyPathPassed: true,
				failureCasePassed: true,
				output: "happy path ok\nexpected failure 400 ok\n",
				status: "passed",
			});
			expect(recorded.ok).toBe(true);
			expect(recorded.path).toBe(".review/local-10-verify/runtime-verify.json");

			const saved = JSON.parse(
				await readFile(
					join(root, ".review", "local-10-verify", "runtime-verify.json"),
					"utf8",
				),
			);
			expect(saved).toMatchObject({
				head: "ecc1a4b30f981ef495dcd279c954a18cdab5e9d4",
				recipePath: ".delivery/verify.md",
				happyPathPassed: true,
				failureCasePassed: true,
				status: "passed",
			});

			await expect(
				recordRuntimeVerify(root, "local-10-verify", {
					head: "ecc1a4b",
					recipePath: ".delivery/verify.md",
					happyPathPassed: true,
					failureCasePassed: false,
					output: "failure case failed",
					status: "passed",
				}),
			).rejects.toThrow(/passed/i);

			await expect(
				recordRuntimeVerify(root, "../escape", {
					head: "ecc1a4b",
					recipePath: ".delivery/verify.md",
					happyPathPassed: true,
					failureCasePassed: true,
					output: "ok",
					status: "passed",
				}),
			).rejects.toThrow(/change name/i);
		});
	});
});

describe("checkRuntimeVerify and CLI", () => {
	test("formats Verified snippet when passed at matching head and gap lines when missing, stale, skipped, or failed", async () => {
		await withTempDir("runtime-verify-check-", async (root) => {
			await scaffoldVerifyContract(root, { appKind: "cli" });

			const missing = await checkRuntimeVerify({
				repoRoot: root,
				changeName: "local-10-demo",
				surfaces: ["user-facing"],
			});
			expect(missing.ok).toBe(true);
			expect(missing.status).toBe("missing");
			expect(missing.briefSection).toBe("What the checks do not prove");
			expect(missing.briefSnippet).toContain(
				".review/local-10-demo/runtime-verify.json",
			);
			expect(missing.briefSnippet).toContain(".delivery/verify.md");

			await recordRuntimeVerify(root, "local-10-demo", {
				head: "1111111aaaaaaa",
				recipePath: ".delivery/verify.md",
				happyPathPassed: true,
				failureCasePassed: true,
				output: "ok",
				status: "passed",
			});

			const verified = await checkRuntimeVerify({
				repoRoot: root,
				changeName: "local-10-demo",
				head: "1111111aaaaaaa",
				surfaces: ["contract"],
			});
			expect(verified.ok).toBe(true);
			expect(verified.status).toBe("passed");
			expect(verified.stale).toBe(false);
			expect(verified.briefSection).toBe("Verified");
			expect(verified.briefSnippet).toContain("Verified");
			expect(verified.briefSnippet).toContain(
				".review/local-10-demo/runtime-verify.json",
			);

			const stale = await checkRuntimeVerify({
				repoRoot: root,
				changeName: "local-10-demo",
				head: "2222222bbbbbbb",
				surfaces: ["contract"],
			});
			expect(stale.ok).toBe(true);
			expect(stale.stale).toBe(true);
			expect(stale.status).toBe("missing");
			expect(stale.briefSection).toBe("What the checks do not prove");
			expect(stale.briefSnippet).toContain("stale");

			await recordRuntimeVerify(root, "local-10-demo", {
				head: "2222222bbbbbbb",
				recipePath: ".delivery/verify.md",
				happyPathPassed: false,
				failureCasePassed: true,
				output: "boot error",
				status: "failed",
				reason: "server failed health check",
			});
			const failed = await checkRuntimeVerify({
				repoRoot: root,
				changeName: "local-10-demo",
				head: "2222222bbbbbbb",
				surfaces: ["user-facing"],
			});
			expect(failed.status).toBe("failed");
			expect(failed.briefSection).toBe("What the checks do not prove");
			expect(failed.briefSnippet).toContain("failed");
		});
	});

	test("fails closed when an artifact has corrupt JSON or exceeds 8 KiB", async () => {
		await withTempDir("runtime-verify-corrupt-", async (root) => {
			await mkdir(join(root, ".review", "bad-change"), { recursive: true });
			await writeFile(
				join(root, ".review", "bad-change", "runtime-verify.json"),
				JSON.stringify({
					version: 1,
					head: "1111111",
					recipePath: ".delivery/verify.md",
					happyPathPassed: true,
					failureCasePassed: true,
					output: "x".repeat(MAX_OUTPUT_BYTES + 10),
					status: "passed",
				}),
			);
			const oversized = await checkRuntimeVerify({
				repoRoot: root,
				changeName: "bad-change",
				surfaces: ["user-facing"],
			});
			expect(oversized.ok).toBe(false);
			expect(oversized.errors.length).toBeGreaterThan(0);

			const cliRes = await runRuntimeVerifyCli([
				"check",
				root,
				"--change",
				"bad-change",
				"--surfaces",
				"user-facing",
			]);
			expect(cliRes.exitCode).toBe(1);
		});
	});

	test("CLI supports discover, scaffold, record, and check end-to-end", async () => {
		await withTempDir("runtime-verify-cli-", async (root) => {
			const discoverNone = await runRuntimeVerifyCli(["discover", root]);
			expect(discoverNone.exitCode).toBe(0);
			expect(JSON.parse(discoverNone.stdout)).toEqual({
				ok: true,
				found: false,
				kind: "none",
				path: null,
				hostNeutral: false,
			});

			const scaffolded = await runRuntimeVerifyCli([
				"scaffold",
				root,
				"--app-kind",
				"web",
			]);
			expect(scaffolded.exitCode).toBe(0);
			expect(JSON.parse(scaffolded.stdout)).toMatchObject({
				ok: true,
				path: ".delivery/verify.md",
				appKind: "web",
				overwritten: false,
			});

			const refuseOverwrite = await runRuntimeVerifyCli(["scaffold", root]);
			expect(refuseOverwrite.exitCode).toBe(1);

			const discoverFound = await runRuntimeVerifyCli(["discover", root]);
			expect(discoverFound.exitCode).toBe(0);
			expect(JSON.parse(discoverFound.stdout)).toMatchObject({
				ok: true,
				found: true,
				kind: "delivery-verify",
				path: ".delivery/verify.md",
				hostNeutral: true,
			});

			const missingRequired = await runRuntimeVerifyCli([
				"check",
				root,
				"--change",
				"cli-demo",
				"--surfaces",
				"user-facing",
				"--require-passed",
			]);
			expect(missingRequired.exitCode).toBe(1);

			const recorded = await runRuntimeVerifyCli([
				"record",
				root,
				"--change",
				"cli-demo",
				"--head",
				"abcdef1234",
				"--recipe",
				".delivery/verify.md",
				"--happy-path",
				"true",
				"--failure-case",
				"true",
				"--status",
				"passed",
				"--output",
				"all flows verified",
			]);
			expect(recorded.exitCode, recorded.stderr).toBe(0);

			const checkBrief = await runRuntimeVerifyCli([
				"check",
				root,
				"--change",
				"cli-demo",
				"--head",
				"abcdef1234",
				"--surfaces",
				"user-facing",
				"--format",
				"brief",
				"--require-passed",
			]);
			expect(checkBrief.exitCode, checkBrief.stderr).toBe(0);
			expect(checkBrief.stdout.trim()).toContain("Verified:");
			expect(checkBrief.stdout.trim()).toContain(
				".review/cli-demo/runtime-verify.json",
			);
		});
	});
});

async function writeFiles(
	root: string,
	files: Record<string, string>,
): Promise<void> {
	for (const [rel, content] of Object.entries(files)) {
		await mkdir(join(root, rel, ".."), { recursive: true });
		await writeFile(join(root, rel), content);
	}
}

async function snapshotTree(
	root: string,
): Promise<Record<string, { content: string; mtimeMs: number }>> {
	const out: Record<string, { content: string; mtimeMs: number }> = {};
	async function walk(dir: string): Promise<void> {
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				await walk(full);
			} else {
				out[full.slice(root.length)] = {
					content: await readFile(full, "utf8"),
					mtimeMs: (await stat(full)).mtimeMs,
				};
			}
		}
	}
	await walk(root);
	return out;
}

async function fakeBinDir(names: readonly string[]): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "runtime-verify-bin-"));
	for (const name of names) {
		await writeFile(join(dir, name), "#!/bin/sh\nexit 0\n");
		await chmod(join(dir, name), 0o755);
	}
	return dir;
}

async function allGeneratedFiles(
	root: string,
	result: { path: string; featureMapPath: string; featurePaths: string[] },
): Promise<{ rel: string; text: string }[]> {
	const rels = [result.path, result.featureMapPath, ...result.featurePaths];
	return Promise.all(
		rels.map(async (rel) => ({
			rel,
			text: await readFile(join(root, rel), "utf8"),
		})),
	);
}

const VITE_WEB_FILES = {
	"package.json": JSON.stringify({
		name: "shop",
		scripts: { dev: "vite", build: "vite build" },
		dependencies: { vite: "^5.0.0", "react-dom": "^18.0.0" },
	}),
	"bun.lock": "",
	"app/page.tsx": "export default function Home() { return null; }\n",
	"app/dashboard/page.tsx": "export default function D() { return null; }\n",
	"app/dashboard/[id]/page.tsx":
		"export default function I() { return null; }\n",
};

describe("findPlaceholders", () => {
	test("rejects angle-bracket tokens, TODO, TBD, FIXME, REPLACE_ME, CHANGE_ME, and mustache tokens", () => {
		for (const bad of [
			"run `<command>` now",
			"curl <url>",
			"TODO: fill in",
			"status is TBD",
			"FIXME later",
			"set REPLACE_ME first",
			"set CHANGE_ME first",
			"port {{port}}",
			"open <your-app-url>",
		]) {
			expect(findPlaceholders(bad).length, bad).toBeGreaterThan(0);
		}
		const found = findPlaceholders("ok\n\nrun <command>\nTODO");
		expect(found).toEqual([
			{ token: "<command>", line: 3 },
			{ token: "TODO", line: 4 },
		]);
	});

	test("accepts concrete commands, redirections, comparisons, html tags, and lowercase todo", () => {
		for (const good of [
			'bun run dev > "$VERIFY_TMP/server.log" 2>&1 &',
			"bound is <= 8 KiB",
			"line one<br>line two",
			"cat <<EOF\nbody\nEOF",
			"a todo list app with a todo route",
			"for i in $(seq 1 60); do sleep 1; done",
			"curl -sS -o /dev/null -w '%{http_code}\\n' http://127.0.0.1:4173/",
		]) {
			expect(findPlaceholders(good), good).toEqual([]);
		}
	});
});

describe("repo-interviewing scaffold", () => {
	test("derives a web contract from package.json scripts, frameworks, and app routes with zero placeholders", async () => {
		await withTempDir("runtime-verify-interview-web-", async (root) => {
			await writeFiles(root, VITE_WEB_FILES);
			const result = await scaffoldVerifyContract(root);
			expect(result.appKind).toBe("web");
			expect(result.launchDetected).toBe(true);
			const recipe = await readFile(join(root, result.path), "utf8");
			expect(recipe).toContain(
				"`bun run dev --port 4173 --strictPort`".slice(1, -1),
			);
			expect(recipe).toContain("bun install");
			expect(recipe).toContain("Requires on PATH: `bun`");
			expect(recipe).toContain("Requires on PATH: `curl`");
			expect(recipe).toContain("package.json scripts.dev");
			expect(recipe).toContain("http://127.0.0.1:4173/");
			expect(result.featureMapPath).toBe(".delivery/verify/features/README.md");
			expect(result.featurePaths).toEqual([
				".delivery/verify/features/route-root.md",
				".delivery/verify/features/route-dashboard.md",
			]);
			const files = await allGeneratedFiles(root, result);
			for (const file of files) {
				expect(findPlaceholders(file.text), file.rel).toEqual([]);
				expect(scanText(file.text, file.rel), file.rel).toEqual([]);
			}
			const index = await readFile(join(root, result.featureMapPath), "utf8");
			expect(index).toContain("(route-root.md)");
			expect(index).toContain("(route-dashboard.md)");
			const dashboard = await readFile(
				join(root, ".delivery/verify/features/route-dashboard.md"),
				"utf8",
			);
			for (const heading of [
				"## Sub-features",
				"## How to get to it (user POV)",
				"## Driving it with curl or a browser",
				"## Observable end state",
				"## Gotchas",
			]) {
				expect(dashboard).toContain(heading);
			}
			expect(dashboard).toContain("http://127.0.0.1:4173/dashboard");
		});
	});

	test("derives a CLI contract from package.json bin and commands directory", async () => {
		await withTempDir("runtime-verify-interview-cli-", async (root) => {
			await writeFiles(root, {
				"package.json": JSON.stringify({
					name: "tool",
					bin: { tool: "bin/tool.ts" },
				}),
				"bun.lock": "",
				"bin/tool.ts": "console.log('hi');\n",
				"commands/sync.ts": "export {};\n",
				"commands/init.ts": "export {};\n",
				"commands/init.test.ts": "export {};\n",
			});
			const result = await scaffoldVerifyContract(root);
			expect(result.appKind).toBe("cli");
			const recipe = await readFile(join(root, result.path), "utf8");
			expect(recipe).toContain("bun bin/tool.ts --help");
			expect(recipe).toContain("bun bin/tool.ts --definitely-invalid-flag");
			expect(result.featurePaths.map((p) => p.split("/").pop())).toEqual([
				"help-and-usage.md",
				"command-init.md",
				"command-sync.md",
			]);
			const sync = await readFile(
				join(root, ".delivery/verify/features/command-sync.md"),
				"utf8",
			);
			expect(sync).toContain("bun bin/tool.ts sync --help");
			for (const file of await allGeneratedFiles(root, result)) {
				expect(findPlaceholders(file.text), file.rel).toEqual([]);
			}
		});
	});

	test("derives an API contract from express dependency and routes directory", async () => {
		await withTempDir("runtime-verify-interview-api-", async (root) => {
			await writeFiles(root, {
				"package.json": JSON.stringify({
					name: "svc",
					scripts: { start: "node server.js" },
					dependencies: { express: "^4.0.0" },
				}),
				"package-lock.json": "{}",
				"server.js": "",
				"routes/index.js": "",
				"routes/users.js": "",
				"routes/[id].js": "",
			});
			const result = await scaffoldVerifyContract(root);
			expect(result.appKind).toBe("api");
			const recipe = await readFile(join(root, result.path), "utf8");
			expect(recipe).toContain("PORT=4080 npm run start");
			expect(recipe).toContain("npm install");
			expect(recipe).toContain("Requires on PATH: `npm`");
			expect(result.featurePaths).toEqual([
				".delivery/verify/features/route-root.md",
				".delivery/verify/features/route-users.md",
			]);
		});
	});

	test("derives a service contract from a worker script and queue dependency", async () => {
		await withTempDir("runtime-verify-interview-service-", async (root) => {
			await writeFiles(root, {
				"package.json": JSON.stringify({
					name: "jobs",
					scripts: { worker: "node worker.js" },
					dependencies: { bullmq: "^5.0.0" },
				}),
				"worker.js": "",
			});
			const result = await scaffoldVerifyContract(root);
			expect(result.appKind).toBe("service");
			const recipe = await readFile(join(root, result.path), "utf8");
			expect(recipe).toContain("npm run worker >");
			expect(recipe).toContain("npm run worker -- --definitely-invalid-flag");
			expect(recipe).toContain('kill "$SERVICE_PID"');
			expect(result.featurePaths).toEqual([
				".delivery/verify/features/service-startup.md",
			]);
		});
	});

	test("derives commands from pyproject, Cargo, go, Makefile, and README quickstart signals", async () => {
		await withTempDir("runtime-verify-interview-py-", async (root) => {
			await writeFiles(root, {
				"pyproject.toml":
					'[project]\nname = "acme"\n\n[project.scripts]\nacme = "acme.cli:main"\n',
				"uv.lock": "",
			});
			const result = await scaffoldVerifyContract(root);
			expect(result.appKind).toBe("cli");
			const recipe = await readFile(join(root, result.path), "utf8");
			expect(recipe).toContain("uv sync");
			expect(recipe).toContain("uv run acme --help");
		});
		await withTempDir("runtime-verify-interview-rs-", async (root) => {
			await writeFiles(root, {
				"Cargo.toml":
					'[package]\nname = "rusty"\nversion = "0.1.0"\n\n[[bin]]\nname = "rusty-cli"\npath = "src/main.rs"\n',
				"src/main.rs": "fn main() {}\n",
			});
			const recipe = await readFile(
				join(root, (await scaffoldVerifyContract(root)).path),
				"utf8",
			);
			expect(recipe).toContain("cargo run --quiet --bin rusty-cli -- --help");
		});
		await withTempDir("runtime-verify-interview-go-", async (root) => {
			await writeFiles(root, {
				"go.mod": "module example.test/app\n\ngo 1.22\n",
				"cmd/app/main.go": "package main\n",
			});
			const recipe = await readFile(
				join(root, (await scaffoldVerifyContract(root)).path),
				"utf8",
			);
			expect(recipe).toContain("go run ./cmd/app --help");
		});
		await withTempDir("runtime-verify-interview-make-", async (root) => {
			await writeFiles(root, {
				Makefile: "build:\n\tcc main.c\n\nrun:\n\t./a.out\n",
			});
			const result = await scaffoldVerifyContract(root, { appKind: "service" });
			const recipe = await readFile(join(root, result.path), "utf8");
			expect(recipe).toContain("make run >");
			expect(recipe).toContain("Makefile target run");
		});
		await withTempDir("runtime-verify-interview-readme-", async (root) => {
			await writeFiles(root, {
				"README.md":
					"# App\n\n```sh\nnpm run serve-everything\ncurl <url>\nrm -rf /\n```\n",
			});
			const result = await scaffoldVerifyContract(root, { appKind: "api" });
			const recipe = await readFile(join(root, result.path), "utf8");
			expect(recipe).toContain("npm run serve-everything");
			expect(recipe).not.toContain("rm -rf /");
			expect(findPlaceholders(recipe)).toEqual([]);
		});
	});

	test("an empty repository still emits zero placeholders but states the launch gap and fails doctor closed", async () => {
		await withTempDir("runtime-verify-interview-empty-", async (root) => {
			const result = await scaffoldVerifyContract(root, { appKind: "web" });
			expect(result.launchDetected).toBe(false);
			for (const file of await allGeneratedFiles(root, result)) {
				expect(findPlaceholders(file.text), file.rel).toEqual([]);
			}
			const recipe = await readFile(join(root, result.path), "utf8");
			expect(recipe).toContain("No launch command was detected");
			const doctor = await doctorVerifyContract(root, { pathEnv: "" });
			expect(doctor.ok).toBe(false);
			expect(doctor.problems.join("\n")).toContain(
				"no concrete launch command",
			);
		});
	});

	test("places the feature map beside custom and skill-style recipe targets", async () => {
		expect(featureMapDirFor(".delivery/verify.md")).toBe(
			".delivery/verify/features",
		);
		expect(featureMapDirFor(".agents/skills/verify/SKILL.md")).toBe(
			".agents/skills/verify/features",
		);
		expect(featureMapDirFor("docs/check.md")).toBe("docs/check/features");
		await withTempDir("runtime-verify-interview-skill-", async (root) => {
			await writeFiles(root, VITE_WEB_FILES);
			const skill = await scaffoldVerifyContract(root, {
				targetPath: ".agents/skills/verify/SKILL.md",
			});
			expect(skill.featureMapPath).toBe(
				".agents/skills/verify/features/README.md",
			);
			expect((await discoverVerifyRecipe(root)).kind).toBe("agent-skill");
			const canonical = await scaffoldVerifyContract(root);
			expect(canonical.path).toBe(".delivery/verify.md");
			expect(await discoverVerifyRecipe(root)).toMatchObject({
				kind: "delivery-verify",
				path: ".delivery/verify.md",
			});
			const pathEnv = await fakeBinDir(["bun", "curl"]);
			try {
				const doctorSkill = await doctorVerifyContract(root, { pathEnv });
				expect(doctorSkill.ok, doctorSkill.problems.join("; ")).toBe(true);
			} finally {
				await rm(pathEnv, { recursive: true, force: true });
			}
		});
	});

	test("refuses overwrite of any target including feature files, writing nothing", async () => {
		await withTempDir("runtime-verify-interview-refuse-", async (root) => {
			await writeFiles(root, {
				...VITE_WEB_FILES,
				".delivery/verify/features/README.md": "# mine\n",
			});
			await expect(scaffoldVerifyContract(root)).rejects.toThrow(/--force/);
			expect(
				await Bun.file(join(root, ".delivery", "verify.md")).exists(),
			).toBe(false);
			expect(
				await readFile(
					join(root, ".delivery/verify/features/README.md"),
					"utf8",
				),
			).toBe("# mine\n");
			const forced = await scaffoldVerifyContract(root, { force: true });
			expect(forced.overwritten).toBe(false);
			expect(
				await readFile(
					join(root, ".delivery/verify/features/README.md"),
					"utf8",
				),
			).toContain("# Feature map");
			const again = await scaffoldVerifyContract(root, { force: true });
			expect(again.overwritten).toBe(true);
		});
	});

	test("refuses symlinked feature directories, path traversal, absolute targets, and the filesystem root", async () => {
		await withTempDir("runtime-verify-interview-safety-", async (root) => {
			const outside = await mkdtemp(join(tmpdir(), "runtime-verify-out-"));
			try {
				await mkdir(join(root, ".delivery", "verify"), { recursive: true });
				await symlink(outside, join(root, ".delivery", "verify", "features"));
				await expect(scaffoldVerifyContract(root)).rejects.toThrow(/symlink/i);
				expect(await readdir(outside)).toEqual([]);
				expect(
					await Bun.file(join(root, ".delivery", "verify.md")).exists(),
				).toBe(false);
			} finally {
				await rm(outside, { recursive: true, force: true });
			}
			for (const targetPath of [
				"../escape.md",
				"a/../../escape.md",
				"/etc/verify.md",
				"",
			]) {
				await expect(
					scaffoldVerifyContract(root, { targetPath }),
				).rejects.toThrow(/traversal|inside repository/i);
			}
			await expect(scaffoldVerifyContract("/")).rejects.toThrow(
				/invalid repository root/i,
			);
			await expect(
				scaffoldVerifyContract(join(root, "missing")),
			).rejects.toThrow(/invalid repository root/i);
		});
	});

	test("does not follow symlinked manifests when interviewing the repository", async () => {
		await withTempDir("runtime-verify-interview-link-", async (root) => {
			const outside = await mkdtemp(join(tmpdir(), "runtime-verify-secret-"));
			try {
				await writeFile(
					join(outside, "package.json"),
					JSON.stringify({ scripts: { dev: "echo leaked-script-name" } }),
				);
				await symlink(
					join(outside, "package.json"),
					join(root, "package.json"),
				);
				const result = await scaffoldVerifyContract(root, { appKind: "web" });
				expect(result.launchDetected).toBe(false);
				expect(await readFile(join(root, result.path), "utf8")).not.toContain(
					"leaked",
				);
			} finally {
				await rm(outside, { recursive: true, force: true });
			}
		});
	});

	test("generated Cleanup stops only the started pid and never removes evidence", async () => {
		await withTempDir("runtime-verify-interview-cleanup-", async (root) => {
			await writeFiles(root, VITE_WEB_FILES);
			const result = await scaffoldVerifyContract(root);
			const recipe = await readFile(join(root, result.path), "utf8");
			const cleanupBlock = /## Cleanup[\s\S]*?```sh\n([\s\S]*?)```/.exec(
				recipe,
			)?.[1];
			expect(cleanupBlock).toBeDefined();
			expect(cleanupBlock).not.toMatch(/\.review|EVIDENCE_DIR|pkill|killall/);
			expect(recipe).toContain("Cleanup never touches");

			const evidenceDir = join(root, ".review", "demo");
			await mkdir(evidenceDir, { recursive: true });
			await writeFile(join(evidenceDir, "happy-path.txt"), "proof\n");
			const scratch = await mkdtemp(join(tmpdir(), "runtime-verify-scratch-"));
			await writeFile(join(scratch, "server.log"), "log\n");
			const child = Bun.spawn(["sleep", "60"]);
			const proc = Bun.spawn(["sh", "-c", cleanupBlock as string], {
				env: {
					...process.env,
					VERIFY_TMP: scratch,
					SERVER_PID: String(child.pid),
					EVIDENCE_DIR: evidenceDir,
				},
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(await proc.exited).toBe(0);
			await child.exited;
			expect(await Bun.file(join(scratch, "server.log")).exists()).toBe(false);
			expect(await readFile(join(evidenceDir, "happy-path.txt"), "utf8")).toBe(
				"proof\n",
			);
		});
	});
});

describe("doctorVerifyContract", () => {
	async function healthyRepo(
		root: string,
	): Promise<{ pathEnv: string; recipe: string }> {
		await writeFiles(root, VITE_WEB_FILES);
		const result = await scaffoldVerifyContract(root);
		const pathEnv = await fakeBinDir(["bun", "curl"]);
		return { pathEnv, recipe: join(root, result.path) };
	}

	test("passes on a clean generated recipe with structured JSON and never mutates the repository or .review evidence", async () => {
		await withTempDir("runtime-verify-doctor-ok-", async (root) => {
			const { pathEnv } = await healthyRepo(root);
			try {
				await recordRuntimeVerify(root, "demo", {
					head: "abcdef1234",
					recipePath: ".delivery/verify.md",
					happyPathPassed: true,
					failureCasePassed: true,
					output: "evidence body",
					status: "passed",
				});
				const before = await snapshotTree(root);
				const result = await doctorVerifyContract(root, { pathEnv });
				expect(result.ok, result.problems.join("; ")).toBe(true);
				expect(result.recipePath).toBe(".delivery/verify.md");
				expect(result.appKind).toBe("web");
				expect(result.problems).toEqual([]);
				expect(result.checks.map((check) => check.id)).toEqual([
					"recipe-found",
					"app-kind",
					"sections",
					"launch-command",
					"launch-targets",
					"prerequisites",
					"feature-map",
					"placeholders",
				]);
				expect(result.checks.every((check) => check.ok)).toBe(true);
				expect(await snapshotTree(root)).toEqual(before);
				expect(
					await readFile(
						join(root, ".review/demo/runtime-verify.json"),
						"utf8",
					),
				).toContain("evidence body");
			} finally {
				await rm(pathEnv, { recursive: true, force: true });
			}
		});
	});

	test("fails closed with no recipe", async () => {
		await withTempDir("runtime-verify-doctor-none-", async (root) => {
			const result = await doctorVerifyContract(root, { pathEnv: "" });
			expect(result).toMatchObject({
				ok: false,
				recipePath: null,
				appKind: null,
			});
			expect(result.problems[0]).toMatch(/no runtime verification recipe/);
		});
	});

	test("fails closed on a missing feature map, an unlinked feature file, and an incomplete feature file", async () => {
		await withTempDir("runtime-verify-doctor-map-", async (root) => {
			const { pathEnv } = await healthyRepo(root);
			try {
				const featureDir = join(root, ".delivery/verify/features");
				await writeFile(
					join(featureDir, "route-dashboard.md"),
					"# Route\n\n## Sub-features\n\n- x\n",
				);
				let result = await doctorVerifyContract(root, { pathEnv });
				expect(result.ok).toBe(false);
				expect(
					result.checks.find((check) => check.id === "feature-map")?.detail,
				).toContain("route-dashboard.md is missing sections");

				await rm(join(featureDir, "route-root.md"));
				result = await doctorVerifyContract(root, { pathEnv });
				expect(result.problems.join("\n")).toContain(
					"feature file .delivery/verify/features/route-root.md is missing",
				);

				await writeFile(join(featureDir, "README.md"), "# Feature map\n");
				result = await doctorVerifyContract(root, { pathEnv });
				expect(result.problems.join("\n")).toContain("lists no feature files");

				await rm(featureDir, { recursive: true, force: true });
				const before = await snapshotTree(root);
				result = await doctorVerifyContract(root, { pathEnv });
				expect(result.ok).toBe(false);
				expect(result.problems.join("\n")).toContain(
					"feature map index .delivery/verify/features/README.md is missing",
				);
				expect(await snapshotTree(root)).toEqual(before);
			} finally {
				await rm(pathEnv, { recursive: true, force: true });
			}
		});
	});

	test("fails closed when the recipe does not link its feature map or lacks required sections", async () => {
		await withTempDir("runtime-verify-doctor-sections-", async (root) => {
			const { pathEnv, recipe } = await healthyRepo(root);
			try {
				const original = await readFile(recipe, "utf8");
				await writeFile(
					recipe,
					original.replace(/verify\/features\/README\.md/g, "elsewhere.md"),
				);
				let result = await doctorVerifyContract(root, { pathEnv });
				expect(result.problems.join("\n")).toContain(
					"Feature map section does not link verify/features/README.md",
				);

				await writeFile(
					recipe,
					original
						.replace("## Self-proof", "## Proof")
						.replace("## Evidence survives cleanup", "## Evidence"),
				);
				result = await doctorVerifyContract(root, { pathEnv });
				expect(
					result.checks.find((check) => check.id === "sections")?.detail,
				).toContain("self-proof, evidence survives cleanup");
			} finally {
				await rm(pathEnv, { recursive: true, force: true });
			}
		});
	});

	test("fails closed on placeholder tokens in the recipe or any feature file", async () => {
		for (const token of ["<command>", "TODO", "TBD", "REPLACE_ME", "<url>"]) {
			await withTempDir("runtime-verify-doctor-ph-", async (root) => {
				const { pathEnv, recipe } = await healthyRepo(root);
				try {
					const original = await readFile(recipe, "utf8");
					await writeFile(recipe, `${original}\nRun ${token} to continue.\n`);
					let result = await doctorVerifyContract(root, { pathEnv });
					expect(result.ok, token).toBe(false);
					expect(
						result.checks.find((check) => check.id === "placeholders")?.detail,
					).toContain(token);

					await writeFile(recipe, original);
					const feature = join(root, ".delivery/verify/features/route-root.md");
					await writeFile(
						feature,
						`${await readFile(feature, "utf8")}\n- ${token}\n`,
					);
					result = await doctorVerifyContract(root, { pathEnv });
					expect(result.ok, token).toBe(false);
					expect(
						result.checks.find((check) => check.id === "placeholders")?.detail,
					).toContain("route-root.md");
				} finally {
					await rm(pathEnv, { recursive: true, force: true });
				}
			});
		}
	});

	test("fails closed when a declared prerequisite binary is missing or unsafe, without executing anything", async () => {
		await withTempDir("runtime-verify-doctor-bin-", async (root) => {
			const { pathEnv, recipe } = await healthyRepo(root);
			try {
				const marker = join(root, "executed.marker");
				const original = await readFile(recipe, "utf8");
				const emptyBin = await fakeBinDir(["curl"]);
				try {
					const result = await doctorVerifyContract(root, {
						pathEnv: emptyBin,
					});
					expect(result.ok).toBe(false);
					expect(result.problems).toContain(
						'required command "bun" was not found on PATH',
					);
				} finally {
					await rm(emptyBin, { recursive: true, force: true });
				}

				await writeFile(
					recipe,
					`${original}\n- Requires on PATH: \`definitely-not-installed-xyz\`\n- Requires on PATH: \`../evil; touch ${marker}\`\n`,
				);
				const result = await doctorVerifyContract(root, { pathEnv });
				expect(result.problems.join("\n")).toContain(
					'required command "definitely-not-installed-xyz" was not found on PATH',
				);
				expect(result.problems.join("\n")).toContain(
					"invalid prerequisite name",
				);
				expect(await Bun.file(marker).exists()).toBe(false);
			} finally {
				await rm(pathEnv, { recursive: true, force: true });
			}
		});
	});

	test("fails closed when launch scripts or files named by Boot / Start no longer exist", async () => {
		await withTempDir("runtime-verify-doctor-targets-", async (root) => {
			const { pathEnv } = await healthyRepo(root);
			try {
				await writeFile(
					join(root, "package.json"),
					JSON.stringify({ name: "shop", scripts: { build: "vite build" } }),
				);
				const result = await doctorVerifyContract(root, { pathEnv });
				expect(result.ok).toBe(false);
				expect(result.problems.join("\n")).toContain(
					'package.json has no script "dev"',
				);
			} finally {
				await rm(pathEnv, { recursive: true, force: true });
			}
		});
		await withTempDir("runtime-verify-doctor-cli-targets-", async (root) => {
			await writeFiles(root, {
				"package.json": JSON.stringify({ name: "t", bin: { t: "bin/t.ts" } }),
				"bun.lock": "",
				"bin/t.ts": "",
			});
			await scaffoldVerifyContract(root);
			const pathEnv = await fakeBinDir(["bun"]);
			try {
				expect((await doctorVerifyContract(root, { pathEnv })).ok).toBe(true);
				await rm(join(root, "bin", "t.ts"));
				const result = await doctorVerifyContract(root, { pathEnv });
				expect(result.problems.join("\n")).toContain(
					'launch file "bin/t.ts" does not exist',
				);
			} finally {
				await rm(pathEnv, { recursive: true, force: true });
			}
		});
	});

	test("treats symlinked feature maps as missing and script recipes as placeholder-only checks", async () => {
		await withTempDir("runtime-verify-doctor-link-", async (root) => {
			const { pathEnv } = await healthyRepo(root);
			const outside = await mkdtemp(join(tmpdir(), "runtime-verify-doc-out-"));
			try {
				const featureDir = join(root, ".delivery/verify/features");
				await cp(featureDir, outside, { recursive: true });
				await rm(featureDir, { recursive: true, force: true });
				await symlink(outside, featureDir);
				const result = await doctorVerifyContract(root, { pathEnv });
				expect(result.ok).toBe(false);
				expect(result.problems.join("\n")).toContain("is missing");
			} finally {
				await rm(outside, { recursive: true, force: true });
				await rm(pathEnv, { recursive: true, force: true });
			}
		});
		await withTempDir("runtime-verify-doctor-script-", async (root) => {
			await writeFiles(root, { "scripts/check.sh": "#!/bin/sh\nexit 0\n" });
			const ok = await doctorVerifyContract(root, { pathEnv: "" });
			expect(ok.ok).toBe(true);
			expect(ok.appKind).toBeNull();
			await writeFile(join(root, "scripts/check.sh"), "#!/bin/sh\n# TODO\n");
			expect((await doctorVerifyContract(root, { pathEnv: "" })).ok).toBe(
				false,
			);
		});
	});

	test("CLI doctor prints JSON and exits 0 when healthy, 1 with problems on stderr", async () => {
		await withTempDir("runtime-verify-doctor-cli-", async (root) => {
			const { pathEnv } = await healthyRepo(root);
			const originalPath = process.env.PATH;
			try {
				process.env.PATH = pathEnv;
				const healthy = await runRuntimeVerifyCli(["doctor", root]);
				expect(healthy.exitCode, healthy.stderr).toBe(0);
				const parsed = JSON.parse(healthy.stdout);
				expect(Object.keys(parsed)).toEqual([
					"ok",
					"recipePath",
					"appKind",
					"checks",
					"problems",
				]);
				expect(parsed.ok).toBe(true);

				await rm(join(root, ".delivery/verify/features"), {
					recursive: true,
					force: true,
				});
				const broken = await runRuntimeVerifyCli(["doctor", root]);
				expect(broken.exitCode).toBe(1);
				expect(JSON.parse(broken.stdout).ok).toBe(false);
				expect(broken.stderr).toContain("feature map index");

				const usage = await runRuntimeVerifyCli(["doctor", root, "--fix"]);
				expect(usage.exitCode).toBe(2);
			} finally {
				process.env.PATH = originalPath;
				await rm(pathEnv, { recursive: true, force: true });
			}
		});
	});
});

describe("self-proof and evidence preservation artifacts", () => {
	const head = "ecc1a4b30f981ef495dcd279c954a18cdab5e9d4";
	const base = {
		head,
		recipePath: ".delivery/verify.md",
		happyPathPassed: true,
		failureCasePassed: true,
		output: "happy path ok\n404\n",
		status: "passed" as const,
	};

	test("round-trips selfProofPassed, evidencePreservedAfterCleanup, and featuresChecked through record and check", async () => {
		await withTempDir("runtime-verify-proof-", async (root) => {
			await recordRuntimeVerify(root, "proof", {
				...base,
				selfProofPassed: true,
				evidencePreservedAfterCleanup: true,
				featuresChecked: ["route-root", "route-dashboard"],
			});
			const saved = JSON.parse(
				await readFile(join(root, ".review/proof/runtime-verify.json"), "utf8"),
			);
			expect(saved).toMatchObject({
				selfProofPassed: true,
				evidencePreservedAfterCleanup: true,
				featuresChecked: ["route-root", "route-dashboard"],
			});
			const checked = await checkRuntimeVerify({
				repoRoot: root,
				changeName: "proof",
				head,
				surfaces: ["user-facing"],
			});
			expect(checked.ok).toBe(true);
			expect(checked.status).toBe("passed");
			expect(checked.artifact).toMatchObject({
				selfProofPassed: true,
				evidencePreservedAfterCleanup: true,
				featuresChecked: ["route-root", "route-dashboard"],
			});
			expect(checked.briefSection).toBe("Verified");
			expect(checked.briefSnippet).toContain(
				"(happy path and expected failure case; self-proof passed; evidence preserved after cleanup; features checked: route-root, route-dashboard; evidence: `.review/proof/runtime-verify.json`).",
			);
		});
	});

	test("legacy artifacts without the new fields stay valid and keep the exact readiness wording", async () => {
		await withTempDir("runtime-verify-legacy-", async (root) => {
			await mkdir(join(root, ".review", "legacy"), { recursive: true });
			await writeFile(
				join(root, ".review", "legacy", "runtime-verify.json"),
				JSON.stringify({
					version: 1,
					head,
					recipePath: ".delivery/verify.md",
					happyPathPassed: true,
					failureCasePassed: true,
					output: "ok",
					status: "passed",
				}),
			);
			const checked = await checkRuntimeVerify({
				repoRoot: root,
				changeName: "legacy",
				head,
				surfaces: ["contract"],
			});
			expect(checked.ok).toBe(true);
			expect(checked.status).toBe("passed");
			expect(checked.briefSnippet).toBe(
				`Verified: pre-MR runtime verification passed at \`${head.slice(0, 9)}\` using \`.delivery/verify.md\` (happy path and expected failure case; evidence: \`.review/legacy/runtime-verify.json\`).`,
			);
			const cli = await runRuntimeVerifyCli([
				"check",
				root,
				"--change",
				"legacy",
				"--head",
				head,
				"--surfaces",
				"contract",
				"--require-passed",
				"--require-self-proof",
			]);
			expect(cli.exitCode).toBe(1);
			expect(cli.stderr).toContain("self-proof required");
		});
	});

	test("rejects contradictory or malformed proof fields", async () => {
		await withTempDir("runtime-verify-proof-bad-", async (root) => {
			const bad: [string, Record<string, unknown>][] = [
				["selfProofPassed false", { selfProofPassed: false }],
				["evidence not preserved", { evidencePreservedAfterCleanup: false }],
				[
					"selfProof without features",
					{ selfProofPassed: true, featuresChecked: [] },
				],
				["selfProof without features key", { selfProofPassed: true }],
				[
					"preserved with empty output",
					{ evidencePreservedAfterCleanup: true, output: "  " },
				],
				["bad slug", { featuresChecked: ["../escape"] }],
				["duplicate slug", { featuresChecked: ["a", "a"] }],
			];
			for (const [, extra] of bad) {
				await expect(
					recordRuntimeVerify(root, "bad", { ...base, ...extra }),
				).rejects.toThrow();
			}
			await expect(
				recordRuntimeVerify(root, "bad", {
					...base,
					status: "failed",
					happyPathPassed: false,
					selfProofPassed: true,
					featuresChecked: ["a"],
				}),
			).rejects.toThrow(/selfProofPassed/);
			expect(
				RuntimeVerifyArtifactSchema.safeParse({
					version: 1,
					...base,
					unexpected: true,
				}).success,
			).toBe(false);
			await expect(readdir(join(root, ".review"))).rejects.toThrow();
		});
	});

	test("failed artifacts report a failed self-proof without changing the base wording", () => {
		const artifact = RuntimeVerifyArtifactSchema.parse({
			version: 1,
			head,
			recipePath: ".delivery/verify.md",
			happyPathPassed: true,
			failureCasePassed: false,
			output: "x",
			status: "failed",
			selfProofPassed: false,
			evidencePreservedAfterCleanup: false,
		});
		const { snippet } = formatReadinessSnippet({
			status: "failed",
			shouldRun: true,
			matchedSurfaces: ["user-facing"],
			discovery: {
				ok: true,
				found: true,
				kind: "delivery-verify",
				path: ".delivery/verify.md",
				hostNeutral: true,
			},
			artifactPath: ".review/x/runtime-verify.json",
			artifact,
			stale: false,
		});
		expect(snippet).toContain(
			"happy path: passed, expected failure case: failed",
		);
		expect(snippet).toContain("self-proof failed");
		expect(snippet).toContain("evidence was not preserved after cleanup");
	});

	test("CLI records proof flags, enforces --require-self-proof, and evidence survives a cleanup that deletes temp data", async () => {
		await withTempDir("runtime-verify-proof-cli-", async (root) => {
			await writeFiles(root, VITE_WEB_FILES);
			await scaffoldVerifyContract(root);
			const evidenceDir = join(root, ".review", "e2e");
			await mkdir(evidenceDir, { recursive: true });
			const rawLog = join(evidenceDir, "runtime-verify.raw.log");
			await writeFile(rawLog, "GET / 200\nGET /does-not-exist 404\n");
			const scratch = await mkdtemp(join(tmpdir(), "runtime-verify-e2e-tmp-"));
			await writeFile(join(scratch, "seed.db"), "temporary test data");
			await rm(scratch, { recursive: true, force: true });
			expect(await readFile(rawLog, "utf8")).toContain("404");

			const recorded = await runRuntimeVerifyCli([
				"record",
				root,
				"--change",
				"e2e",
				"--head",
				"abcdef1234",
				"--recipe",
				".delivery/verify.md",
				"--happy-path",
				"true",
				"--failure-case",
				"true",
				"--self-proof",
				"true",
				"--evidence-preserved",
				"true",
				"--features",
				"route-root, route-dashboard",
				"--status",
				"passed",
				"--output-file",
				rawLog,
			]);
			expect(recorded.exitCode, recorded.stderr).toBe(0);
			expect(JSON.parse(recorded.stdout).artifact).toMatchObject({
				selfProofPassed: true,
				evidencePreservedAfterCleanup: true,
				featuresChecked: ["route-root", "route-dashboard"],
			});
			const strict = await runRuntimeVerifyCli([
				"check",
				root,
				"--change",
				"e2e",
				"--head",
				"abcdef1234",
				"--surfaces",
				"user-facing",
				"--format",
				"brief",
				"--require-passed",
				"--require-self-proof",
			]);
			expect(strict.exitCode, strict.stderr).toBe(0);
			expect(strict.stdout).toContain("self-proof passed");

			const viaInput = join(root, "input.json");
			await writeFile(
				viaInput,
				JSON.stringify({
					change: "e2e-input",
					head: "abcdef1234",
					status: "passed",
					recipePath: ".delivery/verify.md",
					happyPathPassed: true,
					failureCasePassed: true,
					output: "ok",
					selfProofPassed: true,
					evidencePreservedAfterCleanup: true,
					featuresChecked: ["route-root"],
				}),
			);
			const input = await runRuntimeVerifyCli([
				"record",
				root,
				"--input",
				viaInput,
			]);
			expect(input.exitCode, input.stderr).toBe(0);

			const badFlag = await runRuntimeVerifyCli([
				"record",
				root,
				"--change",
				"e2e-bad",
				"--head",
				"abcdef1234",
				"--status",
				"passed",
				"--recipe",
				".delivery/verify.md",
				"--happy-path",
				"true",
				"--failure-case",
				"true",
				"--self-proof",
				"maybe",
			]);
			expect(badFlag.exitCode).toBe(1);
			expect(badFlag.stderr).toContain("--self-proof");

			const staleCheck = await runRuntimeVerifyCli([
				"check",
				root,
				"--change",
				"e2e-input",
				"--head",
				"9999999999",
				"--require-self-proof",
			]);
			expect(staleCheck.exitCode).toBe(1);
			expect(staleCheck.stderr).toContain("self-proof required");

			const noSurfacesMissing = await runRuntimeVerifyCli([
				"check",
				root,
				"--change",
				"missing-change",
				"--head",
				"abcdef1234",
				"--require-self-proof",
			]);
			expect(noSurfacesMissing.exitCode).toBe(1);
			expect(noSurfacesMissing.stderr).toContain("self-proof required");
		});
	});
});
