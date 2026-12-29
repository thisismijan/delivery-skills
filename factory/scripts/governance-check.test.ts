import { describe, expect, test } from "bun:test";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ForgeBranchProtection } from "./forge-provider";
import {
	CODEOWNERS_SEARCH_PATHS,
	auditCodeowners,
	evaluateBranchProtection,
	governanceDoctorChecks,
	parseCodeownersRules,
	resolveCodeownersScaffoldPath,
	scaffoldCodeowners,
} from "./governance-check";
import {
	defaultRuntimeManifest,
	overlayRuntimeManifest,
	parseRuntimeManifest,
} from "./runtime-manifest";

async function withRepo(fn: (root: string) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "governance-check-"));
	try {
		await fn(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

describe("CODEOWNERS discovery and rule parsing", () => {
	test("reports missing CODEOWNERS with all five sensitive governance categories uncovered", async () => {
		await withRepo(async (root) => {
			const audit = await auditCodeowners(root);
			expect(audit.found).toBe(false);
			expect(audit.path).toBeNull();
			expect(audit.allPaths).toEqual([]);
			expect(audit.coveredCategories).toEqual([]);
			expect(audit.missingCategories).toEqual([
				"delivery-state",
				"ci-config",
				"host-hooks-settings",
				"review-policy",
				"check-scripts",
			]);
			expect(audit.advisories.length).toBeGreaterThan(0);
		});
	});

	test("discovers CODEOWNERS at root, .github/, .gitlab/, and docs/", async () => {
		expect([...CODEOWNERS_SEARCH_PATHS]).toEqual([
			"CODEOWNERS",
			".github/CODEOWNERS",
			".gitlab/CODEOWNERS",
			"docs/CODEOWNERS",
		]);
		for (const candidate of CODEOWNERS_SEARCH_PATHS) {
			await withRepo(async (root) => {
				const full = join(root, candidate);
				await mkdir(join(full, ".."), { recursive: true });
				await writeFile(
					full,
					[
						"/.delivery/ @platform",
						"/.github/workflows/ @platform",
						"/.gitlab-ci.yml @platform",
						"/.claude/ @platform",
						"/.cursor/ @platform",
						"/.codex/ @platform",
						"/REVIEW.md @platform",
						"/scripts/ @platform",
					].join("\n"),
				);
				const audit = await auditCodeowners(root);
				expect(audit.found).toBe(true);
				expect(audit.path).toBe(candidate);
				expect(audit.missingCategories).toEqual([]);
				expect(audit.wildcardOnlyCategories).toEqual([]);
				expect(audit.categories.every((c) => c.covered && c.explicit)).toBe(
					true,
				);
			});
		}
	});

	test("parses comments, GitLab section default owners, and last-match ownerless unassignment", () => {
		const rules = parseCodeownersRules(
			[
				"# top-level comment",
				"",
				"[Governance] @sec-team",
				"/.delivery/",
				"REVIEW.md # inline comment",
				"^[CI & Hooks][2] @infra-team @lead",
				"/.gitlab-ci.yml",
				"/.cursor/ @override-team",
				"/REVIEW.md",
				"^[Empty]",
				"/REVIEW.md",
			].join("\n"),
		);
		expect(rules).toHaveLength(6);
		expect(rules[0]).toMatchObject({
			pattern: "/.delivery/",
			owners: ["@sec-team"],
			section: "Governance",
		});
		expect(rules[1]).toMatchObject({
			pattern: "REVIEW.md",
			owners: ["@sec-team"],
		});
		expect(rules[2]).toMatchObject({
			pattern: "/.gitlab-ci.yml",
			owners: ["@infra-team", "@lead"],
			section: "CI & Hooks",
		});
		expect(rules[3]).toMatchObject({
			pattern: "/.cursor/",
			owners: ["@override-team"],
		});
		expect(rules[5]).toMatchObject({
			pattern: "/REVIEW.md",
			owners: [],
			section: "Empty",
		});
	});

	test("distinguishes wildcard * fallback from explicit path coverage and respects last-match unassignment", async () => {
		await withRepo(async (root) => {
			await writeFile(join(root, "CODEOWNERS"), "* @default-team\n");
			const wildcardAudit = await auditCodeowners(root);
			expect(wildcardAudit.found).toBe(true);
			expect(wildcardAudit.hasWildcardFallback).toBe(true);
			expect(wildcardAudit.missingCategories).toEqual([]);
			expect(wildcardAudit.wildcardOnlyCategories).toEqual([
				"delivery-state",
				"ci-config",
				"host-hooks-settings",
				"review-policy",
				"check-scripts",
			]);

			// An ownerless rule later in the file clears REVIEW.md ownership.
			await writeFile(
				join(root, "CODEOWNERS"),
				["* @default-team", "/REVIEW.md"].join("\n"),
			);
			const unassignedAudit = await auditCodeowners(root);
			expect(unassignedAudit.missingCategories).toContain("review-policy");
		});
	});

	test("checks concrete repo folders when CI, host hook folders, or factory/scripts exist on disk", async () => {
		await withRepo(async (root) => {
			await writeFile(join(root, ".gitlab-ci.yml"), "stages: [test]\n");
			await mkdir(join(root, ".github", "workflows"), { recursive: true });
			await mkdir(join(root, "adapters"), { recursive: true });
			await mkdir(join(root, "factory", "scripts"), { recursive: true });
			await mkdir(join(root, ".gitlab"), { recursive: true });
			await writeFile(
				join(root, ".gitlab", "CODEOWNERS"),
				[
					"/.delivery/ @ops",
					"/.gitlab-ci.yml @ops",
					"/.claude/ @ops",
					"/REVIEW.md @ops",
					"/scripts/ @ops",
				].join("\n"),
			);
			const audit = await auditCodeowners(root);
			// .github/workflows/ exists on disk but is uncovered; adapters/ exists and is uncovered;
			// factory/scripts/ exists and is uncovered.
			expect(audit.missingCategories).toContain("ci-config");
			expect(audit.missingCategories).toContain("host-hooks-settings");
			expect(audit.missingCategories).toContain("check-scripts");
		});
	});

	test("ignores symlinked CODEOWNERS pointing outside the repository root", async () => {
		await withRepo(async (root) => {
			const outside = await mkdtemp(join(tmpdir(), "outside-co-"));
			try {
				await writeFile(join(outside, "CODEOWNERS"), "* @outside\n");
				await symlink(join(outside, "CODEOWNERS"), join(root, "CODEOWNERS"));
				const audit = await auditCodeowners(root);
				expect(audit.found).toBe(false);
				expect(audit.path).toBeNull();
			} finally {
				await rm(outside, { recursive: true, force: true });
			}
		});
	});
});

describe("CODEOWNERS scaffolding", () => {
	test("selects forge-appropriate scaffold paths for github, gitlab, and unknown forges", () => {
		expect(resolveCodeownersScaffoldPath("github")).toBe(".github/CODEOWNERS");
		expect(resolveCodeownersScaffoldPath("gitlab")).toBe(".gitlab/CODEOWNERS");
		expect(resolveCodeownersScaffoldPath("unknown")).toBe("CODEOWNERS");
		expect(resolveCodeownersScaffoldPath(undefined)).toBe("CODEOWNERS");
	});

	test("requires explicit confirmation, writes all 5 governance categories, and refuses overwrite without force", async () => {
		await withRepo(async (root) => {
			await expect(
				scaffoldCodeowners(root, { forge: "github", confirmed: false }),
			).rejects.toThrow(/confirmation/i);

			const created = await scaffoldCodeowners(root, {
				forge: "github",
				confirmed: true,
				owners: ["@platform-team"],
			});
			expect(created.relativePath).toBe(".github/CODEOWNERS");
			const text = await readFile(join(root, ".github", "CODEOWNERS"), "utf8");
			expect(text).toContain("/.delivery/ @platform-team");
			expect(text).toContain("/.github/workflows/ @platform-team");
			expect(text).toContain("/.gitlab-ci.yml @platform-team");
			expect(text).toContain("/REVIEW.md @platform-team");
			expect(text).toContain("/scripts/ @platform-team");
			expect(text).toContain("/factory/scripts/ @platform-team");

			const audit = await auditCodeowners(root);
			expect(audit.found).toBe(true);
			expect(audit.path).toBe(".github/CODEOWNERS");
			expect(audit.missingCategories).toEqual([]);
			expect(audit.wildcardOnlyCategories).toEqual([]);

			await expect(
				scaffoldCodeowners(root, {
					forge: "github",
					confirmed: true,
					owners: ["@other"],
				}),
			).rejects.toThrow(/already exists|--force/i);

			const forced = await scaffoldCodeowners(root, {
				forge: "github",
				confirmed: true,
				owners: ["@other"],
				force: true,
			});
			expect(forced.relativePath).toBe(".github/CODEOWNERS");
			expect(
				await readFile(join(root, ".github", "CODEOWNERS"), "utf8"),
			).toContain("@other");
		});
	});

	test("marks placeholder @owner clearly when no owner handles are provided", async () => {
		await withRepo(async (root) => {
			const created = await scaffoldCodeowners(root, {
				forge: "gitlab",
				confirmed: true,
			});
			expect(created.relativePath).toBe(".gitlab/CODEOWNERS");
			expect(created.usedPlaceholder).toBe(true);
			const text = await readFile(join(root, ".gitlab", "CODEOWNERS"), "utf8");
			expect(text).toContain("PLACEHOLDER");
			expect(text).toContain("@owner");
		});
	});

	test("fails closed on path traversal, invalid owner handles, and symlinked directories", async () => {
		await withRepo(async (root) => {
			await expect(
				scaffoldCodeowners(root, {
					confirmed: true,
					targetPath: "../CODEOWNERS",
					owners: ["@team"],
				}),
			).rejects.toThrow(/outside|traversal|relative/i);

			await expect(
				scaffoldCodeowners(root, {
					confirmed: true,
					owners: ["@team\n* @evil"],
				}),
			).rejects.toThrow(/owner/i);

			const outside = await mkdtemp(join(tmpdir(), "outside-dir-"));
			try {
				await symlink(outside, join(root, ".github"));
				await expect(
					scaffoldCodeowners(root, {
						forge: "github",
						confirmed: true,
						owners: ["@team"],
					}),
				).rejects.toThrow(/symlink/i);
			} finally {
				await rm(outside, { recursive: true, force: true });
			}
		});
	});
});

describe("default-branch protection evaluation and doctor checks", () => {
	test("evaluates protected, unprotected, partial, and scope-inaccessible results as non-blocking checks", () => {
		const full: ForgeBranchProtection = {
			version: 1,
			provider: "github",
			branch: "main",
			accessible: true,
			protected: true,
			directPushRestricted: true,
			forcePushBlocked: true,
			requiresReview: true,
			requiresChecks: true,
		};
		expect(evaluateBranchProtection(full)).toMatchObject({
			category: "Ready now",
			name: "Default-branch protection",
			required: false,
			ok: true,
		});

		const unprotected: ForgeBranchProtection = {
			...full,
			protected: false,
			directPushRestricted: false,
			forcePushBlocked: false,
			requiresReview: false,
			requiresChecks: false,
		};
		const unprotectedCheck = evaluateBranchProtection(unprotected);
		expect(unprotectedCheck).toMatchObject({
			category: "Needs setup",
			name: "Default-branch protection",
			required: false,
			ok: false,
		});
		expect(unprotectedCheck.detail).toMatch(/not protected/i);

		const partial: ForgeBranchProtection = {
			...full,
			directPushRestricted: false,
			forcePushBlocked: false,
			requiresReview: true,
			requiresChecks: false,
		};
		const partialCheck = evaluateBranchProtection(partial);
		expect(partialCheck).toMatchObject({
			category: "Needs setup",
			required: false,
			ok: false,
		});
		expect(partialCheck.detail).toContain("direct pushes");
		expect(partialCheck.detail).toContain("force-pushes");
		expect(partialCheck.detail).toContain("CI");

		const inaccessible: ForgeBranchProtection = {
			version: 1,
			provider: "gitlab",
			branch: "main",
			accessible: false,
			protected: false,
			directPushRestricted: null,
			forcePushBlocked: null,
			requiresReview: null,
			requiresChecks: null,
			note: "GitLab token scope cannot read protected branch rules (HTTP 403).",
		};
		const scopeCheck = evaluateBranchProtection(inaccessible);
		expect(scopeCheck).toMatchObject({
			category: "Needs setup",
			required: false,
			ok: false,
		});
		expect(scopeCheck.detail).toContain("HTTP 403");
	});

	test("governanceDoctorChecks queries a configured executable forge adapter and stays fast without credentials", async () => {
		await withRepo(async (root) => {
			// Fast no-credential path without forge adapter
			const noForge = await governanceDoctorChecks({
				cwd: root,
				runtime: defaultRuntimeManifest(true),
				env: {},
				inGit: true,
			});
			expect(noForge).toHaveLength(2);
			expect(noForge.every((c) => c.required === false)).toBe(true);
			expect(noForge[0]?.name).toBe("CODEOWNERS coverage");
			expect(noForge[1]?.name).toBe("Default-branch protection");

			// Live executable adapter fixture returning protected default branch
			const bin = join(root, "fake-github-forge");
			await writeFile(
				bin,
				`#!/usr/bin/env bun
const result = {
  version: 1,
  provider: "github",
  branch: "main",
  accessible: true,
  protected: true,
  directPushRestricted: true,
  forcePushBlocked: true,
  requiresReview: true,
  requiresChecks: true
};
process.stdout.write(JSON.stringify(result));
`,
			);
			await chmod(bin, 0o755);
			await scaffoldCodeowners(root, {
				forge: "github",
				confirmed: true,
				owners: ["@sec-team"],
			});
			const runtime = overlayRuntimeManifest(
				defaultRuntimeManifest(true),
				parseRuntimeManifest({
					version: 1,
					capabilities: {
						"forge.change": {
							available: true,
							mode: "adapter",
							invocation: `exec:${bin}`,
							provider: "github",
						},
					},
				}),
			);
			const readyChecks = await governanceDoctorChecks({
				cwd: root,
				runtime,
				env: { GITHUB_TOKEN: "test-token-never-print" },
				inGit: true,
			});
			expect(readyChecks[0]).toMatchObject({
				category: "Ready now",
				name: "CODEOWNERS coverage",
				ok: true,
				required: false,
			});
			expect(readyChecks[1]).toMatchObject({
				category: "Ready now",
				name: "Default-branch protection",
				ok: true,
				required: false,
			});
			expect(JSON.stringify(readyChecks)).not.toContain(
				"test-token-never-print",
			);
		});
	});

	test("CLI supports --help, audit, and opt-in scaffold with confirmation", async () => {
		await withRepo(async (root) => {
			const script = join(import.meta.dir, "governance-check.ts");
			const helpProc = Bun.spawn(["bun", script, "--help"], {
				stdout: "pipe",
				stderr: "pipe",
			});
			const [helpOut, helpCode] = await Promise.all([
				new Response(helpProc.stdout).text(),
				helpProc.exited,
			]);
			expect(helpCode).toBe(0);
			expect(helpOut).toContain("governance-check.ts");

			const auditProc = Bun.spawn(["bun", script, "audit", root], {
				stdout: "pipe",
				stderr: "pipe",
			});
			const [auditOut, auditCode] = await Promise.all([
				new Response(auditProc.stdout).text(),
				auditProc.exited,
			]);
			expect(auditCode).toBe(0);
			const parsedAudit = JSON.parse(auditOut) as {
				found: boolean;
				missingCategories: string[];
			};
			expect(parsedAudit.found).toBe(false);
			expect(parsedAudit.missingCategories).toHaveLength(5);

			const scaffoldProc = Bun.spawn(
				[
					"bun",
					script,
					"scaffold",
					root,
					"--forge",
					"gitlab",
					"--owner",
					"@maintainers",
					"--confirm",
				],
				{ stdout: "pipe", stderr: "pipe" },
			);
			const [scaffoldOut, scaffoldErr, scaffoldCode] = await Promise.all([
				new Response(scaffoldProc.stdout).text(),
				new Response(scaffoldProc.stderr).text(),
				scaffoldProc.exited,
			]);
			expect(scaffoldCode, scaffoldErr).toBe(0);
			expect(JSON.parse(scaffoldOut)).toMatchObject({
				relativePath: ".gitlab/CODEOWNERS",
				owners: ["@maintainers"],
			});
		});
	});
});
