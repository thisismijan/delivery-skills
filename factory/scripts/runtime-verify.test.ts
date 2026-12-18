import { describe, expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanText } from "./generic-boundary";
import {
	APP_KINDS,
	MAX_OUTPUT_BYTES,
	boundVerifyOutput,
	checkRuntimeVerify,
	discoverVerifyRecipe,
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
				expect(result).toEqual({
					ok: true,
					path: ".delivery/verify.md",
					appKind,
					overwritten: false,
				});
				const content = await readFile(
					join(root, ".delivery", "verify.md"),
					"utf8",
				);
				expect(content).toContain("## Boot / Start");
				expect(content).toContain("## Happy-Path Check");
				expect(content).toContain("## Expected-Failure Check");
				expect(content).toContain("## Cleanup");
				expect(scanText(content, ".delivery/verify.md")).toEqual([]);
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
