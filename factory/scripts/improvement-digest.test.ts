import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildImprovementDigest } from "./improvement-digest";
import { filePapercut } from "./papercut";
import { createSpendRecord, writeSpend } from "./run-spend";

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempRepo(): { repoRoot: string; stateRoot: string } {
	const repoRoot = mkdtempSync(join(tmpdir(), "improvement-digest-"));
	dirs.push(repoRoot);
	const stateRoot = join(repoRoot, ".delivery");
	mkdirSync(join(stateRoot, "runs"), { recursive: true });
	return { repoRoot, stateRoot };
}

function snapshotTree(root: string): Map<string, string> {
	const out = new Map<string, string>();
	const walk = (dir: string) => {
		for (const name of readdirSync(dir).sort()) {
			const full = join(dir, name);
			const st = statSync(full);
			if (st.isDirectory()) {
				walk(full);
			} else {
				out.set(full.slice(root.length), readFileSync(full, "utf8"));
			}
		}
	};
	walk(root);
	return out;
}

function writeLedger(
	stateRoot: string,
	runId: string,
	created: string,
	key: string,
): void {
	writeFileSync(
		join(stateRoot, "runs", `${runId}.md`),
		[
			`# Delivery Run — ${runId}`,
			"",
			`Created: ${created}`,
			"Generation: 1",
			"",
			"## Keys",
			"",
			"| Key | Title | Stage | MR | Blocked by | Status |",
			"|-----|-------|-------|----|------------|--------|",
			`| ${key} | Sample task | execute | !1 | - | [merged] |`,
			"",
			"## Decisions",
			"",
			"## Approvals",
			"",
			"## Stops",
			"",
		].join("\n"),
	);
}

describe("buildImprovementDigest", () => {
	test("ranks recurring papercut clusters across multiple runs read-only and surfaces /delivery improve seed commands", async () => {
		const { repoRoot, stateRoot } = tempRepo();

		writeLedger(stateRoot, "run-1", "2026-10-20T10:00:00Z", "DIG-1");
		writeLedger(stateRoot, "run-2", "2026-10-22T10:00:00Z", "DIG-2");
		writeLedger(stateRoot, "run-3", "2026-10-24T10:00:00Z", "DIG-3");

		await filePapercut(
			stateRoot,
			"run-1",
			{
				id: "pc-1",
				stage: "execute",
				scriptOrSkill: "execute",
				tried: "run green gate after test-writer",
				expected: "green gate exits 0",
				actual: "green gate retried twice on stale cache",
				suggestedFix: "clear test cache before green gate",
				severity: "friction",
			},
			{ now: () => new Date("2026-10-20T11:00:00Z") },
		);

		await filePapercut(
			stateRoot,
			"run-2",
			{
				id: "pc-2",
				stage: "execute",
				scriptOrSkill: "execute",
				tried: "run green gate on wave 2",
				expected: "green gate exits 0",
				actual: "green gate timed out waiting on fixture",
				suggestedFix: "set explicit fixture timeout",
				severity: "bug",
			},
			{ now: () => new Date("2026-10-22T11:00:00Z") },
		);

		await filePapercut(
			stateRoot,
			"run-3",
			{
				id: "pc-3",
				stage: "draft",
				scriptOrSkill: "draft",
				tried: "draft change spec",
				expected: "one clear spec",
				actual: "needed extra clarification pass",
				suggestedFix: "surface missing constraint earlier",
				severity: "docs",
			},
			{ now: () => new Date("2026-10-24T11:00:00Z") },
		);

		// Recorded spend summaries (unmeasured dispatches — tokens must NOT be fabricated)
		await writeSpend(stateRoot, "run-1", 0, {
			...createSpendRecord({ runId: "run-1", limit: 20, unit: "dispatches" }),
			spent: 6,
		});
		await writeSpend(stateRoot, "run-2", 0, {
			...createSpendRecord({ runId: "run-2", limit: 20, unit: "dispatches" }),
			spent: 10,
		});

		const before = snapshotTree(stateRoot);
		const digest = await buildImprovementDigest({
			repoRoot,
			stateRoot,
			now: new Date("2026-10-29T12:00:00Z"),
		});
		const after = snapshotTree(stateRoot);

		expect(after).toEqual(before);
		expect(digest.runsAnalyzed).toBe(3);
		expect(digest.totalPapercuts).toBe(3);
		expect(digest.clusters).toHaveLength(2);

		// `execute` ranks first with count 2 across run-1 and run-2
		expect(digest.clusters[0]).toMatchObject({
			scriptOrSkill: "execute",
			count: 2,
			affectedRuns: ["run-1", "run-2"],
			severities: { friction: 1, bug: 1, docs: 0 },
		});
		expect(digest.clusters[0]?.seedCommand).toContain("/delivery improve");
		expect(digest.clusters[0]?.samples).toHaveLength(2);

		// `draft` ranks second with count 1
		expect(digest.clusters[1]).toMatchObject({
			scriptOrSkill: "draft",
			count: 1,
			affectedRuns: ["run-3"],
		});
		expect(digest.clusters[1]?.seedCommand).toBe("/delivery improve run-3");

		// Seed commands surfaced and read-only boundary preserved
		expect(digest.seedCommands.length).toBeGreaterThan(0);
		expect(
			digest.seedCommands.every((cmd) => cmd.startsWith("/delivery improve")),
		).toBe(true);

		// Recorded spend summaries included without fabricating tokens
		expect(digest.spendSummaries).toHaveLength(2);
		expect(digest.costTrends.averages.tokens.value).toBeNull();
		expect(digest.costTrends.measuredRuns).toBe(0);
		expect(digest.costTrends.unmeasuredRuns).toBe(3);
	});

	test("handles empty history gracefully without mutating the filesystem", async () => {
		const repoRoot = mkdtempSync(join(tmpdir(), "improvement-digest-empty-"));
		dirs.push(repoRoot);
		const digest = await buildImprovementDigest({
			repoRoot,
			now: new Date("2026-10-29T12:00:00Z"),
		});
		expect(digest.runsAnalyzed).toBe(0);
		expect(digest.totalPapercuts).toBe(0);
		expect(digest.clusters).toEqual([]);
		expect(digest.spendSummaries).toEqual([]);
		expect(digest.summary.length).toBeGreaterThan(0);
		expect(readdirSync(repoRoot)).toEqual([]);
	});

	test("CLI outputs valid JSON with --json and respects --limit", async () => {
		const { repoRoot, stateRoot } = tempRepo();
		writeLedger(stateRoot, "run-a", "2026-10-10T10:00:00Z", "LIM-1");
		writeLedger(stateRoot, "run-b", "2026-10-12T10:00:00Z", "LIM-2");
		await filePapercut(stateRoot, "run-a", {
			stage: "draft",
			scriptOrSkill: "draft",
			tried: "t",
			expected: "e",
			actual: "a",
			suggestedFix: "f",
			severity: "friction",
		});
		await filePapercut(stateRoot, "run-b", {
			stage: "execute",
			scriptOrSkill: "execute",
			tried: "t",
			expected: "e",
			actual: "a",
			suggestedFix: "f",
			severity: "bug",
		});

		const script = join(import.meta.dir, "improvement-digest.ts");
		const proc = Bun.spawnSync(
			["bun", script, repoRoot, "--limit", "1", "--json"],
			{
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		expect(proc.exitCode).toBe(0);
		const parsed = JSON.parse(proc.stdout.toString());
		expect(parsed.runsAnalyzed).toBe(1);
		expect(parsed.clusters[0]?.scriptOrSkill).toBe("execute");
	});
});
