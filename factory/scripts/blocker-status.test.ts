import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	isMergedLedgerStatus,
	mergedBlockersFromChanges,
	mergedBlockersFromLedger,
	mergedRowsFromLedger,
	refusedBlockerSource,
	unmergedBlockers,
} from "./blocker-status";

function makeChange(ref: string, state: "open" | "closed" | "merged") {
	return {
		version: 1,
		provider: "gitlab",
		ref,
		state,
		draft: false,
		branches: { source: `key-${ref}-feature`, target: "main" },
		revisions: {
			head: "a".repeat(40),
			...(state === "merged" ? { merged: "b".repeat(40) } : {}),
		},
		title: `KEY-${ref} - Add feature`,
		description: "Summary",
		author: "alice",
		url: `https://forge.example/project/-/merge_requests/${ref}`,
		pipeline: { available: false as const },
		mergeability: { available: false as const },
	};
}

const SAMPLE_LEDGER = `# Epic delivery

Ids: EPIC-1
Generation: 3

## Keys

| Key | Title | Stage | MR | Blocked by | Status |
|-----|-------|-------|----|------------|--------|
| KEY-1 | Add schema | 4 | !10 | - | [merged !10] |
| KEY-2 | Add parser \\| formatter | 5 | !11 | - | [verified !11] |
| KEY-3 | Old slice | 6 | !12 | - | [retro done] |
| KEY-4 | Ready only | 3 | !13 | - | [ready !13] |
| KEY-5 | Go only | 4 | !14 | - | [go !14] |
| KEY-6 | Regressed deploy | 5 | !15 | - | [regressed !15] |
| KEY-7 | Dependent slice | 1 | | KEY-1, KEY-2 | [groomed] |

## Verdicts

| Date | MR | Kind | Head | Base | Patch-id | Verdict | By |
|------|----|------|------|------|----------|---------|----|
| 2026-12-01 | !13 | review | abc | def | 123 | ready | bob |
`;

const VALID_BODY = `# Build dependent view

## Context

Operators need the dependent view after the schema lands.

## User stories

- As an operator I want to see the dependent view so that I can inspect rows.

## What to build

Render the dependent view from the merged schema.

## Acceptance criteria

- [ ] Given the schema exists, When the operator opens the view, Then rows render

## Out of scope

Export.

## Blocked by

KEY-1, KEY-2.
`;

describe("isMergedLedgerStatus", () => {
	test("accepts merged, verified, and retro done status tags", () => {
		expect(isMergedLedgerStatus("[merged !10]")).toBe(true);
		expect(isMergedLedgerStatus("[verified !11]")).toBe(true);
		expect(isMergedLedgerStatus("[retro done]")).toBe(true);
	});

	test("rejects unmerged, regressed, and malformed status tags", () => {
		for (const status of [
			"[groomed]",
			"[drafted]",
			"[executing]",
			"[reviewed-blocked !10]",
			"[addressed !10]",
			"[ready !10]",
			"[go !10]",
			"[no-go !10]",
			"[regressed !10]",
			"[stopped: clarify]",
			"[waiting: pipeline]",
			"[paused: budget]",
			"[merged]",
			"merged !10",
			"",
		]) {
			expect(isMergedLedgerStatus(status)).toBe(false);
		}
	});
});

describe("mergedBlockersFromLedger", () => {
	test("reads merged, verified, and retro done keys and handles escaped pipes", () => {
		expect(mergedRowsFromLedger(SAMPLE_LEDGER)).toEqual([
			{ key: "KEY-1", status: "[merged !10]" },
			{ key: "KEY-2", status: "[verified !11]" },
			{ key: "KEY-3", status: "[retro done]" },
		]);
		expect([...mergedBlockersFromLedger(SAMPLE_LEDGER)]).toEqual([
			"KEY-1",
			"KEY-2",
			"KEY-3",
		]);
	});

	test("reads compact two-column extracted Keys tables", () => {
		const compact =
			"## Keys\n\n| Key | Status |\n|-----|--------|\n| KEY-1 | [merged !10] |\n";
		expect([...mergedBlockersFromLedger(compact)]).toEqual(["KEY-1"]);
	});

	test("fails closed when duplicate rows for the same key disagree", () => {
		const conflicting = [
			"## Keys",
			"",
			"| Key | Status |",
			"|-----|--------|",
			"| KEY-1 | [merged !10] |",
			"| KEY-1 | [ready !10] |",
		].join("\n");
		expect([...mergedBlockersFromLedger(conflicting)]).toEqual([]);
	});

	test("ignores tables outside the Keys section and malformed rows", () => {
		const markdown = [
			"## Decisions",
			"",
			"| Key | Status |",
			"|-----|--------|",
			"| KEY-9 | [merged !9] |",
			"",
			"## Keys",
			"",
			"| Key | Status |",
			"|-----|--------|",
			"| KEY-1 | [merged !1] | extra |",
		].join("\n");
		expect([...mergedBlockersFromLedger(markdown)]).toEqual([]);
	});
});

describe("mergedBlockersFromChanges", () => {
	test("counts only normalized forge changes whose state is merged", () => {
		const merged = mergedBlockersFromChanges({
			"KEY-1": makeChange("10", "merged"),
			"KEY-2": makeChange("11", "open"),
			"KEY-3": makeChange("12", "closed"),
		});
		expect([...merged]).toEqual(["KEY-1"]);
	});

	test("rejects unvalidated shapes", () => {
		expect(() => mergedBlockersFromChanges({ "KEY-1": true })).toThrow();
		expect(() =>
			mergedBlockersFromChanges({ "KEY-1": { state: "merged" } }),
		).toThrow();
		expect(() => mergedBlockersFromChanges(["KEY-1"])).toThrow();
	});
});

describe("unmergedBlockers", () => {
	test("removes merged blockers and deduplicates remaining blockers", () => {
		expect(
			unmergedBlockers(
				["KEY-1", "KEY-4", "KEY-2", "KEY-4", "KEY-9"],
				new Set(["KEY-1", "KEY-2"]),
			),
		).toEqual(["KEY-4", "KEY-9"]);
	});
});

describe("refusedBlockerSource", () => {
	const journal = "/state/workers/EPIC-1/KEY-7.md";

	test("refuses the run ledger and the worker's own journal", () => {
		expect(
			refusedBlockerSource("/state/runs/EPIC-1.md", journal),
		).not.toBeNull();
		expect(refusedBlockerSource(journal, journal)).not.toBeNull();
	});

	test("accepts a coordinator-extracted blocker file for a worker", () => {
		expect(
			refusedBlockerSource("/state/workers/EPIC-1/KEY-7.blockers.md", journal),
		).toBeNull();
	});

	test("accepts the run ledger outside a worker", () => {
		expect(refusedBlockerSource("/state/runs/EPIC-1.md", undefined)).toBeNull();
	});
});

describe("command line", () => {
	let root = "";
	let runLedger = "";
	let journal = "";
	let extracted = "";
	let changesJson = "";
	let invalidJson = "";
	let workItem = "";
	let crossRunWorkItem = "";

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "blocker-status-"));
		await mkdir(join(root, "runs"), { recursive: true });
		await mkdir(join(root, "workers", "EPIC-1"), { recursive: true });
		runLedger = join(root, "runs", "EPIC-1.md");
		journal = join(root, "workers", "EPIC-1", "KEY-7.md");
		extracted = join(root, "workers", "EPIC-1", "KEY-7.blockers.md");
		changesJson = join(root, "blocker-changes.json");
		invalidJson = join(root, "invalid-changes.json");
		workItem = join(root, "work-item.json");
		crossRunWorkItem = join(root, "cross-run-work-item.json");

		await writeFile(runLedger, SAMPLE_LEDGER);
		await writeFile(journal, SAMPLE_LEDGER);
		await writeFile(
			changesJson,
			JSON.stringify({ "OLD-9": makeChange("90", "merged") }),
		);
		await writeFile(invalidJson, JSON.stringify({ "OLD-9": true }));
		await writeFile(
			workItem,
			JSON.stringify({
				version: 1,
				provider: "sample",
				ref: "KEY-7",
				type: "story",
				title: "Build dependent view",
				body: VALID_BODY,
				blockedBy: ["KEY-1", "KEY-2"],
				notes: [],
			}),
		);
		await writeFile(
			crossRunWorkItem,
			JSON.stringify({
				version: 1,
				provider: "sample",
				ref: "KEY-8",
				type: "story",
				title: "Build dependent view",
				body: VALID_BODY,
				blockedBy: ["KEY-1", "OLD-9"],
				notes: [],
			}),
		);
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
	});

	async function run(
		script: string,
		args: string[],
		env: Record<string, string> = {},
	) {
		const base = Object.fromEntries(
			Object.entries(process.env).filter(
				(pair): pair is [string, string] =>
					pair[1] !== undefined && pair[0] !== "DELIVERY_WORKER_JOURNAL",
			),
		);
		const proc = Bun.spawn(["bun", join(import.meta.dir, script), ...args], {
			env: { ...base, ...env },
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		return { stdout, stderr, code };
	}

	test("extract prints only requested merged blocker rows", async () => {
		const result = await run("blocker-status.ts", [
			"extract",
			runLedger,
			"KEY-1",
			"KEY-2",
		]);
		expect(result.code).toBe(0);
		expect(result.stdout).toBe(
			"## Keys\n\n| Key | Status |\n|-----|--------|\n| KEY-1 | [merged !10] |\n| KEY-2 | [verified !11] |\n",
		);
	});

	test("extract with no blocker refs prints all merged keys", async () => {
		const result = await run("blocker-status.ts", ["extract", runLedger]);
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("| KEY-1 | [merged !10] |");
		expect(result.stdout).toContain("| KEY-2 | [verified !11] |");
		expect(result.stdout).toContain("| KEY-3 | [retro done] |");
		expect(result.stdout).not.toContain("KEY-4");
		expect(result.stdout).not.toContain("KEY-6");
	});

	test("extract exits 1 when a requested blocker is not merged", async () => {
		const result = await run("blocker-status.ts", [
			"extract",
			runLedger,
			"KEY-1",
			"KEY-4",
			"KEY-6",
		]);
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("KEY-4, KEY-6");
	});

	test("extract refuses to run inside a worker", async () => {
		const result = await run(
			"blocker-status.ts",
			["extract", runLedger, "KEY-1"],
			{ DELIVERY_WORKER_JOURNAL: journal },
		);
		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
	});

	test("a worker cannot pass the run ledger or its own journal to ticket-structure", async () => {
		for (const source of [runLedger, journal]) {
			const result = await run("ticket-structure.ts", [workItem, source], {
				DELIVERY_WORKER_JOURNAL: journal,
			});
			expect(result.code).toBe(2);
			expect(result.stdout).toBe("");
		}
	});

	test("a worker proceeds using the coordinator-extracted blocker status file", async () => {
		const extract = await run("blocker-status.ts", [
			"extract",
			runLedger,
			"KEY-1",
			"KEY-2",
		]);
		expect(extract.code).toBe(0);
		await writeFile(extracted, extract.stdout);
		const result = await run("ticket-structure.ts", [workItem, extracted], {
			DELIVERY_WORKER_JOURNAL: journal,
		});
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout).verdict.quality).toBe("good");
	});

	test("outside a worker ticket-structure reads the run ledger and combines forge change JSON", async () => {
		const withoutEvidence = await run("ticket-structure.ts", [workItem]);
		expect(withoutEvidence.code).toBe(0);
		expect(JSON.parse(withoutEvidence.stdout).verdict.quality).toBe(
			"needs_clarification",
		);

		const withLedger = await run("ticket-structure.ts", [workItem, runLedger]);
		expect(withLedger.code).toBe(0);
		expect(JSON.parse(withLedger.stdout).verdict.quality).toBe("good");

		const combined = await run("ticket-structure.ts", [
			crossRunWorkItem,
			runLedger,
			changesJson,
		]);
		expect(combined.code).toBe(0);
		expect(JSON.parse(combined.stdout).verdict.quality).toBe("good");

		const invalid = await run("ticket-structure.ts", [
			crossRunWorkItem,
			invalidJson,
		]);
		expect(invalid.code).toBe(1);
	});
});
