import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	PLANNED_PATHS_COLLECT_INVOCATION,
	collectPlannedPaths,
	collectPlannedPathsFromRepo,
	normalizePlannedPath,
	normalizePlannedPaths,
	overlappingPaths,
	pathsOverlap,
	plannedPaths,
} from "./planned-paths";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
	const proc = Bun.spawnSync(
		[
			"git",
			"-c",
			"user.name=test",
			"-c",
			"user.email=test@example.invalid",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{ cwd, stdout: "pipe", stderr: "pipe" },
	);
	if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
}

function writeFile(root: string, rel: string, content: string): void {
	const full = join(root, rel);
	mkdirSync(dirname(full), { recursive: true });
	writeFileSync(full, content);
}

function initRepo(): string {
	const root = mkdtempSync(join(tmpdir(), "planned-paths-"));
	dirs.push(root);
	git(root, "init", "-q", "-b", "main");
	writeFile(root, "factory/scripts/a.ts", "export const a = 1;\n");
	writeFile(root, "factory/scripts/b.ts", "export const b = 2;\n");
	writeFile(root, "docs/guide.md", "# Guide\n");
	git(root, "add", ".");
	git(root, "commit", "-q", "-m", "init");
	return root;
}

describe("normalizePlannedPath and normalizePlannedPaths", () => {
	test("normalizes leading ./, backslashes, redundant slashes, and trailing slashes", () => {
		expect(normalizePlannedPath("./factory/scripts/a.ts")).toBe(
			"factory/scripts/a.ts",
		);
		expect(normalizePlannedPath("factory\\scripts\\a.ts")).toBe(
			"factory/scripts/a.ts",
		);
		expect(normalizePlannedPath("  ./factory//scripts/./a.ts/  ")).toBe(
			"factory/scripts/a.ts",
		);
		expect(normalizePlannedPath("factory/scripts/sub/../a.ts")).toBe(
			"factory/scripts/a.ts",
		);
		expect(normalizePlannedPath("factory/scripts/")).toBe("factory/scripts");
		expect(normalizePlannedPath("")).toBe("");
		expect(normalizePlannedPath("   ")).toBe("");
		expect(normalizePlannedPath("./")).toBe("");
		expect(normalizePlannedPath(".")).toBe("");
	});

	test("preserves original case while deduplicating and sorting", () => {
		expect(
			normalizePlannedPaths([
				"./README.md",
				"README.md",
				"src\\App.tsx",
				"src/App.tsx/",
				"  ",
			]),
		).toEqual(["README.md", "src/App.tsx"]);
	});
});

describe("overlappingPaths and pathsOverlap", () => {
	test("detects exact file overlap after normalization", () => {
		expect(
			overlappingPaths(["./factory/scripts/a.ts"], ["factory/scripts/a.ts"]),
		).toEqual(["factory/scripts/a.ts"]);
		expect(
			overlappingPaths(["factory\\scripts\\a.ts"], ["factory/scripts/a.ts/"]),
		).toEqual(["factory/scripts/a.ts"]);
		expect(
			pathsOverlap(["./factory/scripts/a.ts"], ["factory/scripts/a.ts"]),
		).toBe(true);
	});

	test("treats case-only differences as overlapping deterministically", () => {
		expect(overlappingPaths(["src/Config.ts"], ["src/config.ts"])).toEqual([
			"src/Config.ts",
		]);
		expect(overlappingPaths(["src/config.ts"], ["src/Config.ts"])).toEqual([
			"src/Config.ts",
		]);
	});

	test("detects directory-vs-file containment without false prefix collisions", () => {
		expect(
			overlappingPaths(["factory/scripts/"], ["factory/scripts/config.ts"]),
		).toEqual(["factory/scripts/config.ts"]);
		expect(
			overlappingPaths(["factory/scripts/config.ts"], ["factory/scripts"]),
		).toEqual(["factory/scripts/config.ts"]);
		expect(
			overlappingPaths(
				["factory/scripts/config.ts"],
				["factory/scripts/config-extra.ts"],
			),
		).toEqual([]);
		expect(
			pathsOverlap(["factory/scripts/a.ts"], ["factory/scripts/b.ts"]),
		).toBe(false);
	});
});

describe("plannedPaths and collectPlannedPaths", () => {
	test("normalizes proposal Impact paths and affectedAreas while keeping tracked files", async () => {
		const repo = initRepo();
		const changeDir = join(repo, "openspec/changes/work-1-alpha");
		writeFile(
			repo,
			"openspec/changes/work-1-alpha/proposal.md",
			"## Impact\n\n- `./factory/scripts/a.ts`\n- `factory/scripts/new-file.ts`\n",
		);
		writeFile(
			repo,
			"openspec/changes/work-1-alpha/.delivery.json",
			JSON.stringify({
				workItemKey: "WORK-1",
				complexitySignal: "low",
				affectedAreas: ["./factory/scripts/a.ts/", "docs/guide.md"],
			}),
		);
		const result = await plannedPaths(repo, changeDir);
		expect(result.planned).toEqual([
			"docs/guide.md",
			"factory/scripts/a.ts",
			"factory/scripts/new-file.ts",
		]);
		expect(result.tracked).toEqual(["docs/guide.md", "factory/scripts/a.ts"]);
	});

	test("collectPlannedPaths collects normalized paths per key across change dirs", async () => {
		const repo = initRepo();
		const dir1 = join(repo, "openspec/changes/work-1-alpha");
		const dir2 = join(repo, "openspec/changes/work-2-beta");
		writeFile(
			repo,
			"openspec/changes/work-1-alpha/proposal.md",
			"## Impact\n\n- `./factory/scripts/a.ts`\n",
		);
		writeFile(
			repo,
			"openspec/changes/work-2-beta/brief.md",
			"## Impact\n\n- `factory/scripts/b.ts`\n",
		);
		const collected = await collectPlannedPaths(repo, {
			"WORK-1": dir1,
			"WORK-2": dir2,
		});
		expect(collected).toEqual({
			"WORK-1": ["factory/scripts/a.ts"],
			"WORK-2": ["factory/scripts/b.ts"],
		});
	});

	test("collectPlannedPathsFromRepo discovers active changes by workItemKey or slug prefix and ignores archive", async () => {
		const repo = initRepo();
		writeFile(
			repo,
			"openspec/changes/custom-dir/proposal.md",
			"## Impact\n\n- `factory/scripts/a.ts`\n",
		);
		writeFile(
			repo,
			"openspec/changes/custom-dir/.delivery.json",
			JSON.stringify({
				workItemKey: "WORK-1",
				complexitySignal: "medium",
				affectedAreas: ["docs/guide.md"],
			}),
		);
		writeFile(
			repo,
			"openspec/changes/work-2-slug-only/proposal.md",
			"## Impact\n\n- `./factory/scripts/b.ts`\n",
		);
		writeFile(
			repo,
			"openspec/changes/archive/2026-12-01-work-3-old/proposal.md",
			"## Impact\n\n- `factory/scripts/a.ts`\n",
		);

		const collected = await collectPlannedPathsFromRepo(repo, [
			"WORK-1",
			"WORK-2",
			"WORK-3",
		]);
		expect(collected).toEqual({
			"WORK-1": ["docs/guide.md", "factory/scripts/a.ts"],
			"WORK-2": ["factory/scripts/b.ts"],
			"WORK-3": [],
		});
	});

	test("the planned-paths.ts collect CLI prints the collected JSON map", () => {
		expect(PLANNED_PATHS_COLLECT_INVOCATION).toBe(
			"scripts/planned-paths.ts collect <repoRoot> <keys-json>",
		);
		const repo = initRepo();
		writeFile(
			repo,
			"openspec/changes/work-1-alpha/proposal.md",
			"## Impact\n\n- `./factory/scripts/a.ts`\n",
		);
		const proc = Bun.spawnSync(
			[
				"bun",
				join(import.meta.dir, "planned-paths.ts"),
				"collect",
				repo,
				JSON.stringify(["WORK-1", "WORK-2"]),
			],
			{ stdout: "pipe", stderr: "pipe" },
		);
		expect(proc.exitCode).toBe(0);
		expect(proc.stderr.toString()).toBe("");
		expect(JSON.parse(proc.stdout.toString())).toEqual({
			"WORK-1": ["factory/scripts/a.ts"],
			"WORK-2": [],
		});

		const badUsage = Bun.spawnSync(
			["bun", join(import.meta.dir, "planned-paths.ts"), "unknown"],
			{ stdout: "pipe", stderr: "pipe" },
		);
		expect(badUsage.exitCode).toBe(2);
	});
});
