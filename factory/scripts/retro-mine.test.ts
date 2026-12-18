import { expect, test } from "bun:test";
import {
	chmod,
	mkdir,
	mkdtemp,
	readdir,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ForgeRecentMergedResult } from "./forge-provider";
import {
	RETRO_MINE_INVOCATION,
	isRevertChange,
	mineMergedChanges,
	runRetroMine,
} from "./retro-mine";
import {
	defaultRuntimeManifest,
	parseRuntimeManifest,
} from "./runtime-manifest";
import { safeGit } from "./safe-git";

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
	const dir = await mkdtemp(join(tmpdir(), "retro-mine-"));
	try {
		await fn(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

async function runCli(
	args: string[],
	cwd: string,
	env: Record<string, string | undefined> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
	const cleanEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined) cleanEnv[key] = value;
	}
	for (const [key, value] of Object.entries(env)) {
		if (value === undefined) delete cleanEnv[key];
		else cleanEnv[key] = value;
	}
	const proc = Bun.spawn(
		["bun", join(import.meta.dir, "retro-mine.ts"), ...args],
		{
			cwd,
			stdout: "pipe",
			stderr: "pipe",
			env: cleanEnv,
		},
	);
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, stdout, stderr };
}

test("isRevertChange detects revert titles, rollback prefixes, and revert labels", () => {
	expect(
		isRevertChange({
			title: 'Revert "feat(auth): refresh token rotation"',
		}),
	).toBe(true);
	expect(
		isRevertChange({
			title: "revert: drop cache warmup",
		}),
	).toBe(true);
	expect(
		isRevertChange({
			title: "Rollback checkout webhook change",
		}),
	).toBe(true);
	expect(
		isRevertChange({
			title: "chore: restore previous config",
			labels: ["Revert"],
		}),
	).toBe(true);
	expect(
		isRevertChange({
			title: "feat: add retry jitter",
			labels: ["enhancement"],
		}),
	).toBe(false);
});

test("mineMergedChanges clusters recurring comments and reverts at occurrences >= 2 and filters bots, LGTM, and single-offs", () => {
	const fixture: ForgeRecentMergedResult = {
		version: 1,
		provider: "github",
		changes: [
			{
				ref: "101",
				title: 'Revert "feat(auth): enforce strict session expiry"',
				url: "https://github.com/acme/app/pull/101",
				mergedAt: "2026-12-17T12:00:00Z",
				isRevert: true,
				labels: ["revert", "auth"],
				notes: [
					{
						author: "alice",
						body: "Missing null check when session.user is undefined during logout.",
						createdAt: "2026-12-17T11:30:00Z",
					},
					{
						author: "delivery-bot",
						body: "Missing null check when session.user is undefined.",
						createdAt: "2026-12-17T11:31:00Z",
					},
					{
						author: "renovate[bot]",
						body: "Missing null check on dependency bump.",
						createdAt: "2026-12-17T11:32:00Z",
					},
					{
						author: "bob",
						body: "LGTM!",
						createdAt: "2026-12-17T11:35:00Z",
					},
				],
			},
			{
				ref: "102",
				title: 'Revert "fix(auth): token refresh clock skew"',
				url: "https://github.com/acme/app/pull/102",
				mergedAt: "2026-12-16T15:00:00Z",
				isRevert: true,
				labels: ["auth"],
				notes: [
					{
						author: "carol",
						body: "Please handle undefined response.token before dereferencing it.",
						createdAt: "2026-12-16T14:00:00Z",
					},
				],
			},
			{
				ref: "103",
				title: "feat(ui): render invoice summary",
				url: "https://github.com/acme/app/pull/103",
				mergedAt: "2026-12-15T10:00:00Z",
				isRevert: false,
				labels: ["ui"],
				notes: [
					{
						author: "dave",
						body: "Avoid dangerouslySetInnerHTML here; use escaped text nodes instead.",
						createdAt: "2026-12-15T09:00:00Z",
					},
					{
						author: "eve",
						body: "Single-off race condition mention that only appears on this PR.",
						createdAt: "2026-12-15T09:05:00Z",
					},
					{
						author: "eve",
						body: "Second comment on the exact same PR about race condition locking.",
						createdAt: "2026-12-15T09:10:00Z",
					},
				],
			},
			{
				ref: "104",
				title: "feat(ui): render audit tooltip",
				url: "https://github.com/acme/app/pull/104",
				mergedAt: "2026-12-14T10:00:00Z",
				isRevert: false,
				labels: ["ui"],
				notes: [
					{
						author: "frank",
						body: "Do not use innerHTML or dangerouslySetInnerHTML for untrusted strings.",
						createdAt: "2026-12-14T09:00:00Z",
					},
				],
			},
			{
				ref: "105",
				title: "chore(db): add billing_cycles column",
				url: "https://github.com/acme/app/pull/105",
				mergedAt: "2026-12-13T10:00:00Z",
				isRevert: false,
				labels: ["db"],
				notes: [
					{
						author: "grace",
						body: "Remember backwards compatibility during rolling deploys: expand-and-contract migrations must keep the old column readable.",
						createdAt: "2026-12-13T09:00:00Z",
					},
				],
			},
			{
				ref: "106",
				title: "chore(db): rename ledger_status field",
				url: "https://github.com/acme/app/pull/106",
				mergedAt: "2026-12-12T10:00:00Z",
				isRevert: false,
				labels: ["db"],
				notes: [
					{
						author: "heidi",
						body: "Keep backwards compatibility for zero-downtime rollout when renaming columns across services.",
						createdAt: "2026-12-12T09:00:00Z",
					},
				],
			},
		],
	};

	const report = mineMergedChanges(fixture);
	expect(report.ok).toBe(true);
	expect(report.provider).toBe("github");
	expect(report.scanned).toBe(6);
	expect(report.revertsScanned).toBe(2);

	const byId = new Map(report.classes.map((entry) => [entry.id, entry]));

	// 1. Reverts grouped into test-level class with source refs and URLs
	const revertClass = report.classes.find((entry) => entry.kind === "revert");
	expect(revertClass).toBeDefined();
	expect(revertClass?.occurrences).toBe(2);
	expect(revertClass?.fixLevel).toBe("test");
	expect(revertClass?.sources.map((s) => s.ref)).toEqual(["101", "102"]);
	expect(revertClass?.sources.map((s) => s.url)).toEqual([
		"https://github.com/acme/app/pull/101",
		"https://github.com/acme/app/pull/102",
	]);

	// 2. Null/undefined boundary across 2 distinct changes -> test fix level
	const nullClass = byId.get("null-boundary");
	expect(nullClass).toBeDefined();
	expect(nullClass?.occurrences).toBe(2);
	expect(nullClass?.fixLevel).toBe("test");
	expect(nullClass?.sources.map((s) => s.ref)).toEqual(["101", "102"]);

	// 3. Static unsafe API pattern across 2 distinct changes -> lint-rule fix level
	const lintClass = byId.get("unsafe-api-pattern");
	expect(lintClass).toBeDefined();
	expect(lintClass?.occurrences).toBe(2);
	expect(lintClass?.fixLevel).toBe("lint-rule");
	expect(lintClass?.sources.map((s) => s.ref)).toEqual(["103", "104"]);

	// 4. Judgement-heavy domain/rollout rule across 2 distinct changes -> review-md fix level
	const reviewClass = byId.get("domain-judgement");
	expect(reviewClass).toBeDefined();
	expect(reviewClass?.occurrences).toBe(2);
	expect(reviewClass?.fixLevel).toBe("review-md");
	expect(reviewClass?.sources.map((s) => s.ref)).toEqual(["105", "106"]);

	// 5. Two comments on the SAME PR (#103) must NOT qualify (distinct changes = 1 < 2)
	expect(byId.get("race-concurrency")).toBeUndefined();

	// Every class has a matching proposal with source links and no file edits
	expect(report.proposals).toHaveLength(report.classes.length);
	const reviewProposal = report.proposals.find(
		(proposal) => proposal.classId === "domain-judgement",
	);
	expect(reviewProposal?.fixLevel).toBe("review-md");
	expect(reviewProposal?.recommendation).toMatch(/REVIEW\.md/);
});

test("mineMergedChanges clusters repo-specific recurring comments via token overlap across distinct changes", () => {
	const fixture: ForgeRecentMergedResult = {
		version: 1,
		provider: "gitlab",
		changes: [
			{
				ref: "201",
				title: "feat: invoice export job",
				url: "https://gitlab.example/acme/app/-/merge_requests/201",
				mergedAt: "2026-12-17T10:00:00Z",
				isRevert: false,
				labels: [],
				notes: [
					{
						author: "alice",
						body: "Our warehouse snowflake partition watermark must include tenant currency suffix.",
						createdAt: "2026-12-17T09:00:00Z",
					},
				],
			},
			{
				ref: "202",
				title: "feat: payout export job",
				url: "https://gitlab.example/acme/app/-/merge_requests/202",
				mergedAt: "2026-12-16T10:00:00Z",
				isRevert: false,
				labels: [],
				notes: [
					{
						author: "bob",
						body: "Please include tenant currency suffix on the snowflake partition watermark.",
						createdAt: "2026-12-16T09:00:00Z",
					},
				],
			},
		],
	};

	const report = mineMergedChanges(fixture);
	expect(report.ok).toBe(true);
	expect(report.classes).toHaveLength(1);
	expect(report.classes[0]).toMatchObject({
		kind: "review-comment",
		occurrences: 2,
		fixLevel: "review-md",
	});
	expect(report.classes[0]?.sources.map((s) => s.ref)).toEqual(["201", "202"]);
});

test("empty merged history returns ok: true with zero classes and zero invented findings", async () => {
	await withTempDir(async (dir) => {
		const repo = join(dir, "repo");
		await mkdir(repo, { recursive: true });
		const inputPath = join(dir, "empty.json");
		await writeFile(
			inputPath,
			JSON.stringify({
				version: 1,
				provider: "gitlab",
				changes: [],
			}),
		);

		const cli = await runCli(["mine", repo, "--input", inputPath], dir);
		expect(cli.code).toBe(0);
		expect(JSON.parse(cli.stdout)).toEqual({
			ok: true,
			provider: "gitlab",
			scanned: 0,
			revertsScanned: 0,
			classes: [],
			proposals: [],
		});
		// Strictly read-only: repo stays empty
		expect(await readdir(repo)).toEqual([]);
	});
});

test("forge errors and malformed inputs fail closed with non-zero exit and zero invented findings", async () => {
	await withTempDir(async (dir) => {
		const repo = join(dir, "repo");
		await mkdir(repo, { recursive: true });
		expect(safeGit(repo, ["init"]).code).toBe(0);

		// 1. Malformed JSON input fails closed
		const badJson = join(dir, "bad.json");
		await writeFile(badJson, "{ not valid json");
		const badJsonCli = await runCli(["mine", repo, "--input", badJson], dir);
		expect(badJsonCli.code).toBe(1);
		expect(JSON.parse(badJsonCli.stdout)).toMatchObject({
			ok: false,
			scanned: 0,
			classes: [],
			proposals: [],
		});

		// 2. Schema-invalid input fails closed
		const badSchema = join(dir, "bad-schema.json");
		await writeFile(badSchema, JSON.stringify({ version: 1, changes: "nope" }));
		const badSchemaCli = await runCli(
			["mine", repo, "--input", badSchema],
			dir,
		);
		expect(badSchemaCli.code).toBe(1);
		expect(JSON.parse(badSchemaCli.stdout)).toMatchObject({
			ok: false,
			scanned: 0,
			classes: [],
			proposals: [],
		});

		// 3. Failing forge adapter fails closed
		const failingAdapter = join(dir, "failing-forge.ts");
		await writeFile(
			failingAdapter,
			`#!/usr/bin/env bun\nawait Bun.stderr.write("forge upstream 503");\nprocess.exit(1);\n`,
		);
		await chmod(failingAdapter, 0o755);
		const manifestPath = join(dir, "runtime-manifest.json");
		const base = defaultRuntimeManifest(true);
		const runtime = parseRuntimeManifest({
			version: 1,
			capabilities: {
				...base.capabilities,
				"forge.change": {
					available: true,
					mode: "adapter",
					provider: "github",
					invocation: `exec:${failingAdapter}`,
				},
			},
		});
		await writeFile(manifestPath, JSON.stringify(runtime));

		const failedForge = await runRetroMine({
			repositoryRoot: repo,
			manifestPath,
		});
		expect(failedForge.ok).toBe(false);
		expect(failedForge.scanned).toBe(0);
		expect(failedForge.classes).toEqual([]);
		expect(failedForge.proposals).toEqual([]);
		if (!failedForge.ok) {
			expect(failedForge.error).toMatch(/forge provider|exit 1/i);
		}
	});
});

test("CLI runs live against forge adapter read-only without mutating repository files", async () => {
	await withTempDir(async (dir) => {
		const repo = join(dir, "repo");
		await mkdir(repo, { recursive: true });
		expect(safeGit(repo, ["init"]).code).toBe(0);
		await writeFile(join(repo, "README.md"), "# Sample\n");

		const adapter = join(dir, "mock-forge.ts");
		const payload: ForgeRecentMergedResult = {
			version: 1,
			provider: "gitlab",
			changes: [
				{
					ref: "11",
					title: "fix: check auth header",
					url: "https://gitlab.example/acme/app/-/merge_requests/11",
					mergedAt: "2026-12-17T10:00:00Z",
					isRevert: false,
					labels: [],
					notes: [
						{
							author: "alice",
							body: "Missing permission check for admin tenant endpoint.",
							createdAt: "2026-12-17T09:00:00Z",
						},
					],
				},
				{
					ref: "12",
					title: "fix: check billing permissions",
					url: "https://gitlab.example/acme/app/-/merge_requests/12",
					mergedAt: "2026-12-16T10:00:00Z",
					isRevert: false,
					labels: [],
					notes: [
						{
							author: "bob",
							body: "Add authorization check before updating billing tenant records.",
							createdAt: "2026-12-16T09:00:00Z",
						},
					],
				},
			],
		};
		await writeFile(
			adapter,
			`#!/usr/bin/env bun\nconst op = process.argv[2];\nif (op !== "recent-merged") process.exit(9);\nawait Bun.stdin.text();\nprocess.stdout.write(${JSON.stringify(JSON.stringify(payload))});\n`,
		);
		await chmod(adapter, 0o755);

		const manifestPath = join(dir, "runtime-manifest.json");
		const base = defaultRuntimeManifest(true);
		const runtime = parseRuntimeManifest({
			version: 1,
			capabilities: {
				...base.capabilities,
				"forge.change": {
					available: true,
					mode: "adapter",
					provider: "gitlab",
					invocation: `exec:${adapter}`,
				},
			},
		});
		await writeFile(manifestPath, JSON.stringify(runtime));

		const cli = await runCli(
			["mine", repo, "--limit", "50", "--manifest", manifestPath],
			dir,
		);
		expect(cli.code).toBe(0);
		const parsed = JSON.parse(cli.stdout) as {
			ok: boolean;
			scanned: number;
			classes: Array<{ id: string; fixLevel: string; occurrences: number }>;
			proposals: Array<{ classId: string }>;
		};
		expect(parsed.ok).toBe(true);
		expect(parsed.scanned).toBe(2);
		expect(parsed.classes).toEqual([
			expect.objectContaining({
				id: "auth-permission",
				fixLevel: "test",
				occurrences: 2,
			}),
		]);
		expect(parsed.proposals).toHaveLength(1);
		// Repository files remain untouched (no REVIEW.md or lint config created)
		expect((await readdir(repo)).sort()).toEqual([".git", "README.md"]);
	});
});

test("CLI prints help and rejects invalid usage cleanly", async () => {
	expect(RETRO_MINE_INVOCATION).toContain("scripts/retro-mine.ts mine");
	const help = await runCli(["--help"], import.meta.dir);
	expect(help.code).toBe(0);
	expect(help.stdout).toContain("retro-mine.ts mine");

	const bad = await runCli(["mine"], import.meta.dir);
	expect(bad.code).toBe(2);

	const badLimit = await runCli(
		["mine", import.meta.dir, "--limit", "0"],
		import.meta.dir,
	);
	expect(badLimit.code).toBe(2);
});

test("single revert does not qualify while two unrelated reverts aggregate into revert-regression", () => {
	const oneRevert: ForgeRecentMergedResult = {
		version: 1,
		provider: "github",
		changes: [
			{
				ref: "301",
				title: 'Revert "feat(auth): session cookie change"',
				url: "https://github.com/acme/app/pull/301",
				mergedAt: "2026-12-17T10:00:00Z",
				isRevert: true,
				labels: ["auth"],
				notes: [],
			},
		],
	};
	expect(mineMergedChanges(oneRevert).classes).toEqual([]);

	const twoUnrelatedReverts: ForgeRecentMergedResult = {
		version: 1,
		provider: "github",
		changes: [
			...oneRevert.changes,
			{
				ref: "302",
				title: 'Revert "feat(billing): invoice tax rounding"',
				url: "https://github.com/acme/app/pull/302",
				mergedAt: "2026-12-16T10:00:00Z",
				isRevert: true,
				labels: ["billing"],
				notes: [],
			},
		],
	};
	const report = mineMergedChanges(twoUnrelatedReverts);
	expect(report.classes).toHaveLength(1);
	expect(report.classes[0]).toMatchObject({
		id: "revert-regression",
		kind: "revert",
		occurrences: 2,
		fixLevel: "test",
	});
	expect(report.classes[0]?.sources.map((s) => s.ref)).toEqual(["301", "302"]);
});
