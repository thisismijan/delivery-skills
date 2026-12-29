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
import { aggregateRuns, applyInboxApproval } from "./monitor-runs";
import { createSpendRecord, writeSpend } from "./run-spend";

const dirs: string[] = [];
const NOW = new Date("2026-10-29T12:00:00.000Z");

afterEach(() => {
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function tempRepo(): { repoRoot: string; stateRoot: string } {
	const repoRoot = mkdtempSync(join(tmpdir(), "monitor-runs-"));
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

describe("aggregateRuns", () => {
	test("extracts ticket dependency DAG, wave statuses, live budget gauge, and pending inbox items read-only", async () => {
		const { repoRoot, stateRoot } = tempRepo();
		const runId = "run-wave-1";
		const ledger = [
			"# Delivery Run — Wave 1",
			"",
			"Created: 2026-10-29T10:00:00Z",
			"Generation: 4",
			"",
			"## Keys",
			"",
			"| Key | Title | Stage | MR | Blocked by | Status |",
			"|-----|-------|-------|----|------------|--------|",
			"| ABC-1 | Auth foundation | execute | !12 | - | [waiting: red-zone abc-1-auth] |",
			"| ABC-2 | Billing UI | draft | - | ABC-1 | [pending] |",
			"| ABC-3 | Telemetry | review | !14 | - | [waiting: needs-validation NV-1234abcd] |",
			"",
			"## Decisions",
			"",
			"- 2026-10-29T10:05:00Z level max",
			"- 2026-10-29T10:06:00Z continuous-delivery: yes",
			"",
			"## Approvals",
			"",
			'- 2026-10-29T10:10:00Z plan approved — operator — "looks good"',
			"",
			"## Stops",
			"",
			"- 2026-10-29T11:00:00Z ABC-1 execute — red-zone abc-1-auth — touches src/auth",
			"- 2026-10-29T11:05:00Z !14 — needs-validation NV-1234abcd — missing fact: webhook retry TTL — owner check: confirm TTL in ops runbook",
			"",
		].join("\n");
		writeFileSync(join(stateRoot, "runs", `${runId}.md`), ledger);
		writeFileSync(
			join(stateRoot, "runs", `${runId}.run-contract.json`),
			JSON.stringify({ level: "max", continuousDelivery: true }),
		);

		const spend = {
			...createSpendRecord({
				runId,
				limit: 100,
				unit: "tokens",
				softFraction: 0.5,
			}),
			spent: 65,
			source: "host-tokens" as const,
		};
		await writeSpend(stateRoot, runId, 0, spend);

		// Add change dir + holdout verdict + diff containing a secret that must be scrubbed
		const changeDir = join(repoRoot, "openspec", "changes", "abc-1-auth");
		mkdirSync(changeDir, { recursive: true });
		const reviewDir = join(repoRoot, ".review", "abc-1-auth");
		mkdirSync(reviewDir, { recursive: true });
		writeFileSync(
			join(reviewDir, "holdout-verdict.json"),
			JSON.stringify({
				satisfied: "changes_requested",
				specFaithful: true,
				testsMeaningful: true,
				codeMatchesSpec: false,
				readyForMain: false,
				findings: ["Token check leaked glpat-abcdefghijklmnop12345 in test"],
				shouldEscalate: false,
				reasoning: "Needs secret redaction.",
			}),
		);
		writeFileSync(
			join(reviewDir, "diff.patch"),
			`diff --git a/src/auth.ts b/src/auth.ts\n+const token = "ghp_1234567890abcdefghijklmno";\n`,
		);

		const before = snapshotTree(stateRoot);
		const snapshot = await aggregateRuns({ repoRoot, stateRoot, now: NOW });
		const after = snapshotTree(stateRoot);

		expect(after).toEqual(before);
		expect(snapshot.generatedAt).toBe(NOW.toISOString());
		expect(snapshot.runs).toHaveLength(1);

		const run = snapshot.runs[0];
		expect(run).toBeDefined();
		if (!run) throw new Error("expected run");
		expect(run.runId).toBe(runId);
		expect(run.generation).toBe(4);
		expect(run.level).toBe("max");
		expect(run.continuousDelivery).toBe(true);

		// Ticket DAG & waves
		const byKey = new Map(run.tickets.map((t) => [t.key, t]));
		expect(byKey.get("ABC-1")?.blockedBy).toEqual([]);
		expect(byKey.get("ABC-1")?.wave).toBe(0);
		expect(byKey.get("ABC-2")?.blockedBy).toEqual(["ABC-1"]);
		expect(byKey.get("ABC-2")?.wave).toBe(1);
		expect(byKey.get("ABC-3")?.blockedBy).toEqual([]);
		expect(byKey.get("ABC-3")?.wave).toBe(0);
		expect(run.waves.map((w) => ({ wave: w.wave, keys: w.keys }))).toEqual([
			{ wave: 0, keys: ["ABC-1", "ABC-3"] },
			{ wave: 1, keys: ["ABC-2"] },
		]);

		// Budget gauge
		expect(run.budget).not.toBeNull();
		expect(run.budget?.spent).toBe(65);
		expect(run.budget?.ceiling).toBe(100);
		expect(run.budget?.unit).toBe("tokens");
		expect(run.budget?.percent).toBe(65);

		// Scrubbed read-only holdout verdict and diff excerpt
		const abc1 = byKey.get("ABC-1");
		expect(abc1?.holdoutVerdict?.satisfied).toBe("changes_requested");
		expect(abc1?.holdoutVerdict?.findings[0]).toContain("[REDACTED]");
		expect(abc1?.holdoutVerdict?.findings[0]).not.toContain(
			"glpat-abcdefghijklmnop12345",
		);
		expect(abc1?.diffExcerpt?.text).toContain("[REDACTED]");
		expect(abc1?.diffExcerpt?.text).not.toContain(
			"ghp_1234567890abcdefghijklmno",
		);

		// Pending inbox items
		const redZone = run.inboxItems.find(
			(item) => item.kind === "red-zone" && item.targetId === "abc-1-auth",
		);
		expect(redZone).toBeDefined();
		expect(redZone?.requiredPhrase).toBe("red-zone abc-1-auth");

		const nv = run.inboxItems.find(
			(item) =>
				item.kind === "needs-validation" && item.targetId === "NV-1234abcd",
		);
		expect(nv).toBeDefined();
		expect(nv?.mr).toBe("14");
		expect(nv?.requiredPhrase).toBe(
			"acknowledged needs-validation NV-1234abcd",
		);
		expect(nv?.missingFact).toContain("webhook retry TTL");
		expect(nv?.ownerCheck).toContain("ops runbook");
	});

	test("detects open needs-validation items from stamped .review/mr-<iid>/<head>/max.md and drops acknowledged items", async () => {
		const { repoRoot, stateRoot } = tempRepo();
		const runId = "run-nv";
		const head = "a".repeat(40);
		const mrDir = join(repoRoot, ".review", "mr-21", head);
		mkdirSync(mrDir, { recursive: true });
		writeFileSync(
			join(mrDir, "max.md"),
			[
				"# Code review",
				"",
				"**Verdict:** PASS",
				"",
				"### Needs validation",
				"",
				"1. **`src/payments.ts` — Retry backoff cap**",
				"   **Missing fact:** Production gateway timeout budget is not documented in this repo.",
				"   **Owner check:** Confirm gateway timeout exceeds 30s in production.",
				"",
				`<!-- code-review-max:mr=21 head=${head} -->`,
			].join("\n"),
		);

		const ledger = [
			"# Delivery Run — NV",
			"",
			"Created: 2026-10-29T10:00:00Z",
			"Generation: 2",
			"",
			"## Keys",
			"",
			"| Key | Title | Stage | MR | Blocked by | Status |",
			"|-----|-------|-------|----|------------|--------|",
			"| PAY-1 | Backoff | review | !21 | - | [waiting: needs-validation] |",
			"",
			"## Approvals",
			"",
			"## Stops",
			"",
		].join("\n");
		writeFileSync(join(stateRoot, "runs", `${runId}.md`), ledger);

		const first = await aggregateRuns({ repoRoot, stateRoot, now: NOW });
		const nvItem = first.runs[0]?.inboxItems.find(
			(item) => item.kind === "needs-validation",
		);
		expect(nvItem).toBeDefined();
		if (!nvItem) throw new Error("expected needs-validation item");
		expect(nvItem.targetId).toMatch(/^NV-[0-9a-f]{8}$/);
		expect(nvItem.mr).toBe("21");
		expect(nvItem.missingFact).toContain("gateway timeout budget");
		expect(nvItem.ownerCheck).toContain("exceeds 30s");

		// Apply CAS approval for that needs-validation item
		const applied = await applyInboxApproval({
			repoRoot,
			stateRoot,
			runId,
			kind: "needs-validation",
			expectedGeneration: 2,
			targetId: nvItem.targetId,
			operatorWords: `I checked ops docs: acknowledged needs-validation ${nvItem.targetId}`,
			now: NOW,
		});
		expect(applied.generation).toBe(3);

		// Re-aggregate: item is now acknowledged and no longer pending
		const second = await aggregateRuns({ repoRoot, stateRoot, now: NOW });
		expect(
			second.runs[0]?.inboxItems.filter((i) => i.kind === "needs-validation"),
		).toEqual([]);
	});

	test("detects [paused: budget] and raises ceiling via CAS ledger + spend update", async () => {
		const { repoRoot, stateRoot } = tempRepo();
		const runId = "run-budget";
		writeFileSync(
			join(stateRoot, "runs", `${runId}.md`),
			[
				"# Delivery Run — Budget",
				"",
				"Created: 2026-10-29T10:00:00Z",
				"Generation: 1",
				"",
				"## Keys",
				"",
				"| Key | Title | Stage | MR | Blocked by | Status |",
				"|-----|-------|-------|----|------------|--------|",
				"| BUD-1 | Work | execute | - | - | [paused: budget] |",
				"",
				"## Approvals",
				"",
				"## Stops",
				"",
				"- 2026-10-29T11:00:00Z BUD-1 — [paused: budget] hard ceiling 20 reached",
			].join("\n"),
		);
		const spend = {
			...createSpendRecord({
				runId,
				limit: 20,
				unit: "dispatches",
				softFraction: 0.5,
			}),
			spent: 20,
		};
		await writeSpend(stateRoot, runId, 0, spend);

		const snap = await aggregateRuns({ repoRoot, stateRoot, now: NOW });
		const run = snap.runs[0];
		expect(run).toBeDefined();
		if (!run) throw new Error("expected run");
		expect(run.status).toBe("paused");
		expect(run.budget?.paused).toBe(true);
		const budgetItem = run.inboxItems.find((i) => i.kind === "budget-raise");
		expect(budgetItem).toBeDefined();
		expect(budgetItem?.ceiling).toBe(20);

		const res = await applyInboxApproval({
			repoRoot,
			stateRoot,
			runId,
			kind: "budget-raise",
			expectedGeneration: 1,
			targetId: runId,
			operatorWords: "Raise budget ceiling to 40 for wave 2 completion",
			newCeiling: 40,
			now: NOW,
		});
		expect(res.generation).toBe(2);
		expect(res.approvedCeiling).toBe(40);
	});

	test("exposes scrubbed Target repo header as targetRepo and returns null when absent", async () => {
		const { repoRoot, stateRoot } = tempRepo();
		writeFileSync(
			join(stateRoot, "runs", "run-with-repo.md"),
			[
				"# Delivery Run — With Repo",
				"",
				"Ids: RUN-1",
				"Target repo: https://gitlab.com/Sheikh.Ahmed1/delivery",
				"Created: 2026-10-29T10:00:00Z",
				"Generation: 1",
				"",
				"## Keys",
				"",
				"| Key | Title | Stage | MR | Blocked by | Status |",
				"|-----|-------|-------|----|------------|--------|",
				"| RUN-1 | Feature | execute | !9 | - | [active] |",
				"",
			].join("\n"),
		);
		writeFileSync(
			join(stateRoot, "runs", "run-no-repo.md"),
			[
				"# Delivery Run — Without Repo",
				"",
				"Created: 2026-10-29T09:00:00Z",
				"Generation: 1",
				"",
				"## Keys",
				"",
				"| Key | Title | Stage | MR | Blocked by | Status |",
				"|-----|-------|-------|----|------------|--------|",
				"| RUN-2 | Local | execute | !10 | - | [active] |",
				"",
			].join("\n"),
		);

		const snap = await aggregateRuns({ repoRoot, stateRoot, now: NOW });
		const withRepo = snap.runs.find((r) => r.runId === "run-with-repo");
		const withoutRepo = snap.runs.find((r) => r.runId === "run-no-repo");
		expect(withRepo?.targetRepo).toBe(
			"https://gitlab.com/Sheikh.Ahmed1/delivery",
		);
		expect(withoutRepo?.targetRepo).toBeNull();
	});
});
