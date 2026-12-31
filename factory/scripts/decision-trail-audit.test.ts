import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	SUPERSEDING_PREFIX,
	appendSupersedingEntries,
	attentionFindings,
	auditDecisionTrail,
	formatAttentionSection,
	observedMutations,
	pathTokens,
	planCrossVendorAttentionScan,
} from "./decision-trail-audit";
import {
	ledgerGeneration,
	parseDecisionEntries,
	sectionEntries,
} from "./ledger-store";
import { loadModelCatalogue } from "./model-catalogue";
import type { ModelCatalogue, ModelInventory } from "./model-catalogue";
import type { ToolEvent } from "./transcript-cost";

const SCRIPT = join(import.meta.dir, "decision-trail-audit.ts");
const NOW = new Date("2026-12-31T12:00:00Z");
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);

const made: string[] = [];
afterAll(() => {
	for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "decision-trail-audit-"));
	made.push(dir);
	return dir;
}

function ledger(options?: {
	decisions?: string[];
	verdicts?: string[];
	stops?: string[];
	generation?: number;
}): string {
	return [
		"# Demo run",
		"",
		"Ids: demo-run, DEMO-1",
		"Created: 2026-12-30",
		`Generation: ${options?.generation ?? 3}`,
		"",
		"## Keys",
		"",
		"| Key | Title | Stage | MR | Blocked by | Status |",
		"|-----|-------|-------|----|------------|--------|",
		"| DEMO-1 | First change | Stage 5 | !740 | | [executing] |",
		"",
		"## Verdicts",
		"",
		"| Date | MR | Kind | Head | Base | Patch-id | Verdict | By | Host | Model |",
		"|------|----|------|------|------|----------|---------|----|------|-------|",
		...(options?.verdicts ?? []),
		"",
		"## Decisions",
		"",
		...(options?.decisions ?? []),
		"",
		"## Approvals",
		"",
		"## Stops",
		"",
		...(options?.stops ?? []),
		"",
	].join("\n");
}

function verdictRow(verdict = "PASS", head = HEAD): string {
	return `| 2026-12-30 | !740 | review | ${head} | ${BASE} | | ${verdict} | worker-a | host-a | model-a |`;
}

function shell(command: string, output = ""): ToolEvent {
	return { tool: "Shell", args: { command }, output };
}

function write(path: string): ToolEvent {
	return { tool: "Write", args: { path, contents: "x" }, output: "ok" };
}

function replace(path: string): ToolEvent {
	return {
		tool: "StrReplace",
		args: { path, old_string: "a", new_string: "b" },
		output: "ok",
	};
}

function read(path: string): ToolEvent {
	return { tool: "Read", args: { path }, output: "contents" };
}

describe("transcript versus ledger: claims", () => {
	test("a ledger that matches the transcript has no discrepancy", () => {
		const text = ledger({
			decisions: [
				"- 2026-12-30T10:00:00Z edited factory/scripts/view-export.ts to add tsv",
				"- 2026-12-30T10:05:00Z bun test passed",
			],
			verdicts: [verdictRow()],
		});
		const events = [
			replace("/work/factory/scripts/view-export.ts"),
			shell(
				"cd factory && bun test scripts/view-export.test.ts",
				"5 pass\n0 fail",
			),
			shell("git show", `review of ${HEAD.slice(0, 7)} PASS`),
		];
		const report = auditDecisionTrail(text, events, { now: NOW });
		expect(report.discrepancies).toEqual([]);
		expect(report.superseding).toEqual([]);
		expect(report.checked).toMatchObject({
			decisions: 2,
			verdicts: 1,
			events: 3,
		});
	});

	test("a claimed file edit with no write in the transcript is a discrepancy", () => {
		const text = ledger({
			decisions: [
				"- 2026-12-30T10:00:00Z edited factory/scripts/ghost.ts to fix it",
			],
		});
		const report = auditDecisionTrail(
			text,
			[read("/work/factory/scripts/ghost.ts")],
			{ now: NOW },
		);
		expect(report.discrepancies.map((item) => item.code)).toEqual([
			"claimed-file-unobserved",
		]);
		expect(report.discrepancies[0]?.subject).toBe("factory/scripts/ghost.ts");
	});

	test("a claimed file edit matches a write by repo relative suffix or basename", () => {
		const text = ledger({
			decisions: [
				"- 2026-12-30T10:00:00Z created factory/scripts/new-thing.ts",
				"- 2026-12-30T10:01:00Z updated notes.md",
			],
		});
		const report = auditDecisionTrail(
			text,
			[
				write("/work/factory/scripts/new-thing.ts"),
				write("/work/docs/notes.md"),
			],
			{ now: NOW },
		);
		expect(report.discrepancies).toEqual([]);
	});

	test("a negated claim is not treated as a claim", () => {
		const text = ledger({
			decisions: [
				"- 2026-12-30T10:00:00Z did not change factory/scripts/untouched.ts",
				"- 2026-12-30T10:01:00Z tests not run",
			],
		});
		expect(auditDecisionTrail(text, [], { now: NOW }).discrepancies).toEqual(
			[],
		);
	});

	test("a claimed gate that never ran is a discrepancy", () => {
		const text = ledger({
			decisions: ["- 2026-12-30T10:00:00Z lint passed and tests passed"],
		});
		const report = auditDecisionTrail(text, [shell("ls", "a b")], { now: NOW });
		const gates = report.discrepancies.map(
			(item) => `${item.code}:${item.subject}`,
		);
		expect(gates).toEqual([
			"claimed-gate-unobserved:tests",
			"claimed-gate-unobserved:lint",
		]);
	});

	test("a claimed pass whose last matching command failed is a discrepancy", () => {
		const text = ledger({
			decisions: ["- 2026-12-30T10:00:00Z bun test passed"],
		});
		const report = auditDecisionTrail(
			text,
			[
				shell("bun test", "3 pass\n0 fail"),
				shell("bun test scripts/a.test.ts", "(fail) a\n 1 fail"),
			],
			{ now: NOW },
		);
		expect(report.discrepancies.map((item) => item.code)).toEqual([
			"claimed-gate-failed",
		]);
	});

	test("a claimed script run needs a matching command", () => {
		const text = ledger({
			decisions: [
				"- 2026-12-30T10:00:00Z ran scripts/skill-size.ts successfully",
			],
		});
		const missing = auditDecisionTrail(text, [shell("ls")], { now: NOW });
		expect(missing.discrepancies.map((item) => item.code)).toEqual([
			"claimed-script-unobserved",
		]);
		const found = auditDecisionTrail(
			text,
			[shell("bun scripts/skill-size.ts check")],
			{ now: NOW },
		);
		expect(found.discrepancies).toEqual([]);
	});

	test("a command heredoc body does not count as a command or a mutation", () => {
		const text = ledger({
			decisions: ["- 2026-12-30T10:00:00Z ran bun test"],
		});
		const events = [shell("cat <<'EOF' > /tmp/notes.txt\nbun test\nEOF")];
		const report = auditDecisionTrail(text, events, { now: NOW });
		expect(report.discrepancies.map((item) => item.code)).toContain(
			"claimed-gate-unobserved",
		);
	});
});

describe("transcript versus ledger: verdicts", () => {
	test("a verdict for a head the transcript never touched is unobserved", () => {
		const text = ledger({ verdicts: [verdictRow()] });
		const report = auditDecisionTrail(text, [shell("ls", "nothing")], {
			now: NOW,
		});
		expect(report.discrepancies.map((item) => item.code)).toEqual([
			"verdict-unobserved",
		]);
	});

	test("a verdict is observed when the head appears in a tool call or its output", () => {
		const text = ledger({ verdicts: [verdictRow()] });
		const viaArgs = auditDecisionTrail(
			text,
			[shell(`git diff ${BASE.slice(0, 7)}..${HEAD.slice(0, 7)}`)],
			{ now: NOW },
		);
		expect(viaArgs.discrepancies).toEqual([]);
		const viaOutput = auditDecisionTrail(
			text,
			[shell("cat max.md", `**Head:** \`${HEAD}\`\n**Verdict:** PASS`)],
			{ now: NOW },
		);
		expect(viaOutput.discrepancies).toEqual([]);
	});

	test("a good verdict against a blocking transcript verdict is contradicted", () => {
		const text = ledger({ verdicts: [verdictRow("PASS")] });
		const report = auditDecisionTrail(
			text,
			[shell("cat max.md", `**Head:** \`${HEAD}\`\n**Verdict:** BLOCK`)],
			{ now: NOW },
		);
		expect(report.discrepancies.map((item) => item.code)).toEqual([
			"verdict-contradicted",
		]);
	});

	test("a blocking recorded verdict is not flagged as contradicted", () => {
		const text = ledger({ verdicts: [verdictRow("BLOCK")] });
		const report = auditDecisionTrail(
			text,
			[shell("cat max.md", `**Head:** \`${HEAD}\`\n**Verdict:** BLOCK`)],
			{ now: NOW },
		);
		expect(report.discrepancies).toEqual([]);
	});
});

describe("transcript versus ledger: unrecorded changes", () => {
	test("a write the Decisions never mention is reported", () => {
		const text = ledger({
			decisions: ["- 2026-12-30T10:00:00Z started DEMO-1"],
		});
		const report = auditDecisionTrail(
			text,
			[
				write("/work/factory/scripts/secret-change.ts"),
				write("/work/.delivery/runs/demo-run.md"),
				write("/work/.review/mr-740/aaaaaaa/max.md"),
			],
			{ now: NOW },
		);
		expect(report.discrepancies.map((item) => item.code)).toEqual([
			"mutation-unrecorded",
		]);
		expect(report.discrepancies[0]?.subject).toBe(
			"/work/factory/scripts/secret-change.ts",
		);
	});

	test("shell writes, edits, and patches count as changes", () => {
		const events: ToolEvent[] = [
			shell("echo hi > out/result.txt"),
			shell("sed -i 's/a/b/' src/app.ts"),
			shell("rm old/legacy.js"),
			{
				tool: "ApplyPatch",
				args: {
					input:
						"*** Begin Patch\n*** Update File: src/patched.ts\n@@\n*** End Patch",
				},
				output: "ok",
			},
			shell("cat README.md"),
		];
		const paths = observedMutations(events).map((item) => item.path);
		expect(paths).toEqual(
			expect.arrayContaining([
				"out/result.txt",
				"src/app.ts",
				"old/legacy.js",
				"src/patched.ts",
			]),
		);
		expect(paths).not.toContain("README.md");
	});

	test("many unrecorded changes are capped and summarised", () => {
		const text = ledger();
		const events = Array.from({ length: 14 }, (_, index) =>
			write(`/work/src/file-${index}.ts`),
		);
		const report = auditDecisionTrail(text, events, { now: NOW });
		expect(report.discrepancies).toHaveLength(14);
		expect(report.superseding).toHaveLength(11);
		expect(report.superseding.at(-1)).toContain("4 more unrecorded changes");
	});

	test("path tokens skip words, urls, and plain fractions", () => {
		expect(
			pathTokens(
				"see https://example.test/a/b.ts and/or pass/fail, edit src/a.ts, ./x/y, notes.md. v1.2",
			).sort(),
		).toEqual(["notes.md", "src/a.ts", "x/y"]);
	});
});

describe("superseding entries are append only", () => {
	const text = ledger({
		decisions: [
			"- 2026-12-30T10:00:00Z edited factory/scripts/ghost.ts to fix it",
		],
		verdicts: [verdictRow()],
		stops: ["- 2026-12-30T11:00:00Z waiting on the operator"],
	});

	test("each discrepancy produces a timestamped superseding Decisions line", () => {
		const report = auditDecisionTrail(text, [], { now: NOW });
		expect(report.superseding.length).toBe(report.discrepancies.length);
		for (const entry of report.superseding) {
			expect(entry).toMatch(
				/^- 2026-12-31T12:00:00Z superseding audit: .+; treat the earlier record as unverified\.$/,
			);
		}
	});

	test("auditing never edits the ledger text it was given", () => {
		const before = text;
		auditDecisionTrail(text, [], { now: NOW });
		expect(text).toBe(before);
	});

	test("a second audit of a ledger that holds the entries adds nothing", async () => {
		const root = tmp();
		writeFileSync(join(root, "run-1.md"), text);
		const first = await appendSupersedingEntries(root, "run-1", 3, [], {
			host: "test-host",
			now: NOW,
			env: {},
		});
		expect(first.appended.length).toBeGreaterThan(0);
		const after = readFileSync(join(root, "run-1.md"), "utf8");
		const again = auditDecisionTrail(after, [], { now: NOW });
		expect(again.superseding).toEqual([]);
		expect(again.discrepancies.length).toBe(first.report.discrepancies.length);
	});

	test("appending keeps every earlier line byte for byte", async () => {
		const root = tmp();
		const original = text;
		writeFileSync(join(root, "run-2.md"), original);
		const result = await appendSupersedingEntries(root, "run-2", 3, [], {
			host: "test-host",
			model: "model-x",
			now: NOW,
			env: {},
		});
		const updated = readFileSync(join(root, "run-2.md"), "utf8");
		expect(ledgerGeneration(updated)).toBe(3 + result.appended.length);
		const oldLines = sectionEntries(original, "## decisions");
		const newLines = sectionEntries(updated, "## decisions");
		expect(newLines.slice(0, oldLines.length)).toEqual(oldLines);
		expect(newLines.length).toBe(oldLines.length + result.appended.length);
		for (const line of newLines.slice(oldLines.length)) {
			expect(line).toContain(SUPERSEDING_PREFIX);
			expect(line).toContain("[host=test-host model=model-x]");
		}
		for (const heading of ["## verdicts", "## stops", "## keys"]) {
			expect(sectionEntries(updated, heading)).toEqual(
				sectionEntries(original, heading),
			);
		}
		const parsed = parseDecisionEntries(updated);
		expect(parsed[0]?.body).toBe(oldLines[0] as string);
	});

	test("a stale expected generation refuses and writes nothing", async () => {
		const root = tmp();
		writeFileSync(join(root, "run-3.md"), text);
		await expect(
			appendSupersedingEntries(root, "run-3", 9, [], { host: "h", env: {} }),
		).rejects.toThrow("stale ledger generation");
		expect(readFileSync(join(root, "run-3.md"), "utf8")).toBe(text);
	});

	test("superseding lines are not themselves audited as claims", () => {
		const withEntries = ledger({
			decisions: [
				"- 2026-12-30T10:00:00Z edited factory/scripts/ghost.ts to fix it",
				`- 2026-12-31T12:00:00Z ${SUPERSEDING_PREFIX} the Decisions line "x" says factory/scripts/ghost.ts changed, but the transcript shows no write to it; treat the earlier record as unverified.`,
			],
		});
		const report = auditDecisionTrail(withEntries, [], { now: NOW });
		expect(report.checked.decisions).toBe(1);
		expect(
			report.discrepancies.every((item) => item.subject.includes("ghost")),
		).toBe(true);
	});
});

const INVENTORY = (models: string[]): ModelInventory => ({
	version: 1,
	recordedAt: "2026-12-31T00:00:00Z",
	models,
});

let catalogueCache: ModelCatalogue | undefined;
async function catalogue(): Promise<ModelCatalogue> {
	catalogueCache ??= await loadModelCatalogue();
	return catalogueCache;
}

describe("cross vendor attention planner", () => {
	test("a claude worker gets a fast model from another family", async () => {
		const plan = planCrossVendorAttentionScan({
			catalogue: await catalogue(),
			inventory: INVENTORY([
				"haiku",
				"muse-spark-1.3-medium",
				"claude-opus-5-5-high",
			]),
			workerModel: "claude-opus-5-5-high",
		});
		if (!plan.ok) throw new Error(plan.error);
		expect(plan.workerFamily).toBe("claude");
		expect(plan.auditor.family).not.toBe("claude");
		expect(plan.auditor.model).toBe("muse-spark-1.3-medium");
		expect(plan.auditor.tier).toBe("fast");
	});

	test("a gpt worker gets a different family even when it is not in the fast tier", async () => {
		const plan = planCrossVendorAttentionScan({
			catalogue: await catalogue(),
			inventory: INVENTORY([
				"haiku",
				"muse-spark-1.3-medium",
				"gpt-6.3-astra-high",
			]),
			workerModel: "gpt-6.3-astra-high",
		});
		if (!plan.ok) throw new Error(plan.error);
		expect(plan.workerFamily).toBe("gpt");
		expect(plan.auditor.family).not.toBe("gpt");
	});

	test("the plan never picks the worker family, over many workers", async () => {
		const cat = await catalogue();
		const workers = [
			"claude-opus-5-5-high",
			"claude-sonnet-5-5-medium",
			"haiku",
			"gemini-4-neon-xhigh",
			"gpt-6.2-sol-medium",
			"muse-spark-1.3-medium",
		];
		const inventory = INVENTORY([
			...workers,
			"muse-wonder-1.0-high",
			"gpt-6.3-astra-medium",
		]);
		for (const workerModel of workers) {
			const plan = planCrossVendorAttentionScan({
				catalogue: cat,
				inventory,
				workerModel,
			});
			if (!plan.ok) throw new Error(`${workerModel}: ${plan.error}`);
			expect(plan.auditor.family).not.toBe(plan.workerFamily);
			expect(plan.auditor.model).not.toBe(workerModel);
		}
	});

	test("a proposed auditor in the worker family is refused", async () => {
		const plan = planCrossVendorAttentionScan({
			catalogue: await catalogue(),
			inventory: INVENTORY([
				"haiku",
				"claude-opus-5-5-high",
				"muse-spark-1.3-medium",
			]),
			workerModel: "claude-opus-5-5-high",
			proposedAuditorModel: "haiku",
		});
		expect(plan.ok).toBe(false);
		if (plan.ok) return;
		expect(plan.error).toContain("same family");
	});

	test("a proposed auditor from another family is accepted when advertised", async () => {
		const cat = await catalogue();
		const plan = planCrossVendorAttentionScan({
			catalogue: cat,
			inventory: INVENTORY(["claude-opus-5-5-high", "gemini-4-argon-medium"]),
			workerModel: "claude-opus-5-5-high",
			proposedAuditorModel: "gemini-4-argon-medium",
		});
		if (!plan.ok) throw new Error(plan.error);
		expect(plan.auditor).toMatchObject({
			model: "gemini-4-argon-medium",
			family: "gemini",
			tier: "standard",
		});
		const unadvertised = planCrossVendorAttentionScan({
			catalogue: cat,
			inventory: INVENTORY(["claude-opus-5-5-high"]),
			workerModel: "claude-opus-5-5-high",
			proposedAuditorModel: "gemini-4-argon-medium",
		});
		expect(unadvertised.ok).toBe(false);
	});

	test("an unknown worker or auditor family fails closed", async () => {
		const cat = await catalogue();
		const unknownWorker = planCrossVendorAttentionScan({
			catalogue: cat,
			inventory: INVENTORY(["haiku", "muse-spark-1.3-medium"]),
			workerModel: "mystery-model-9",
		});
		expect(unknownWorker.ok).toBe(false);
		const unknownAuditor = planCrossVendorAttentionScan({
			catalogue: cat,
			inventory: INVENTORY(["claude-opus-5-5-high", "mystery-model-9"]),
			workerModel: "claude-opus-5-5-high",
			proposedAuditorModel: "mystery-model-9",
		});
		expect(unknownAuditor.ok).toBe(false);
	});

	test("an inventory with only the worker family fails closed", async () => {
		const plan = planCrossVendorAttentionScan({
			catalogue: await catalogue(),
			inventory: INVENTORY(["claude-opus-5-5-high", "haiku", "sonnet"]),
			workerModel: "claude-opus-5-5-high",
		});
		expect(plan.ok).toBe(false);
		if (plan.ok) return;
		expect(plan.error).toContain("no advertised fast or standard model");
	});
});

describe("attention section", () => {
	test("a clean run says nothing needs attention", () => {
		const section = formatAttentionSection({
			discrepancies: [],
			unresolvedStops: [],
			highRiskDecisions: [],
		});
		expect(section).toBe(
			"### Attention\n\n- Nothing needs attention before handback.\n",
		);
	});

	test("it summarises discrepancies, stops, risk, auditor, and the export pointer", async () => {
		const text = ledger({
			decisions: [
				"- 2026-12-30T10:00:00Z edited factory/scripts/ghost.ts",
				"- 2026-12-30T10:10:00Z accepted the risk of a flaky retry \u2014 operator agreed",
				"- 2026-12-30T10:20:00Z ordinary choice",
			],
			stops: [
				"- 2026-12-30T11:00:00Z waiting on the operator",
				"- 2026-12-30T11:30:00Z network issue resolved",
			],
		});
		const report = auditDecisionTrail(text, [], { now: NOW });
		const plan = planCrossVendorAttentionScan({
			catalogue: await catalogue(),
			inventory: INVENTORY(["claude-opus-5-5-high", "muse-spark-1.3-medium"]),
			workerModel: "claude-opus-5-5-high",
		});
		const section = formatAttentionSection(
			attentionFindings(text, report, {
				auditor: plan,
				tsvPointer:
					"bun scripts/view-export.ts status <repo-root> --format tsv",
			}),
		);
		expect(section.startsWith("### Attention\n")).toBe(true);
		expect(section).toContain("- Ledger and transcript disagree: 1.");
		expect(section).toContain("ghost.ts");
		expect(section).toContain("- Unresolved stops: 1.");
		expect(section).toContain("waiting on the operator");
		expect(section).not.toContain("network issue resolved");
		expect(section).toContain("- High risk decisions: 1.");
		expect(section).toContain("accepted the risk of a flaky retry");
		expect(section).not.toContain("ordinary choice");
		expect(section).toContain(
			"- Auditor: muse-spark-1.3-medium (muse), a different vendor than the worker model claude-opus-5-5-high.",
		);
		expect(section).toContain(
			"- Spreadsheet safe export: bun scripts/view-export.ts",
		);
		expect(section).not.toMatch(/[\u2012-\u2015\u2212]/);
	});

	test("a refused plan is stated and long lists are truncated", () => {
		const items = Array.from({ length: 8 }, (_, index) => `stop ${index}`);
		const section = formatAttentionSection({
			discrepancies: [],
			unresolvedStops: items,
			highRiskDecisions: [],
			auditor: {
				ok: false,
				workerModel: "w",
				error:
					"the proposed auditor x is in the same family (claude) as the worker model w; refusing it",
			},
		});
		expect(section).toContain("- Unresolved stops: 8.");
		expect(section).toContain("  - 3 more not shown.");
		expect(section).toContain("- Auditor: none chosen.");
		expect(section).toContain("same family");
	});
});

describe("decision trail audit command line", () => {
	function run(args: string[]) {
		const proc = Bun.spawnSync(["bun", SCRIPT, ...args], {
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, DELIVERY_MODEL: undefined },
		});
		return {
			code: proc.exitCode ?? 1,
			stdout: proc.stdout.toString(),
			stderr: proc.stderr.toString(),
		};
	}

	function transcript(events: ToolEvent[]): string {
		return JSON.stringify({
			messages: events.map((event) => ({
				role: "tool",
				tool_name: event.tool,
				tool_args: event.args,
				tool_result: event.output === "" ? "ok" : event.output,
			})),
		});
	}

	test("check exits 0 when the trail agrees and 3 when it does not", () => {
		const dir = tmp();
		const agree = join(dir, "agree.md");
		const differ = join(dir, "differ.md");
		const events = join(dir, "t.json");
		writeFileSync(
			agree,
			ledger({ decisions: ["- 2026-12-30T10:00:00Z created src/a.ts"] }),
		);
		writeFileSync(
			differ,
			ledger({ decisions: ["- 2026-12-30T10:00:00Z created src/zzz.ts"] }),
		);
		writeFileSync(events, transcript([write("/work/src/a.ts")]));
		const ok = run(["check", agree, events]);
		expect(ok.code).toBe(0);
		expect(ok.stdout).toContain("agree");
		const bad = run(["check", differ, events, "--json"]);
		expect(bad.code).toBe(3);
		const report = JSON.parse(bad.stdout);
		expect(
			report.discrepancies.map((item: { code: string }) => item.code),
		).toEqual(
			expect.arrayContaining([
				"claimed-file-unobserved",
				"mutation-unrecorded",
			]),
		);
	});

	test("attention-plan prints the plan and exits 3 when it fails closed", () => {
		const dir = tmp();
		const good = join(dir, "good.json");
		const same = join(dir, "same.json");
		writeFileSync(
			good,
			JSON.stringify(
				INVENTORY(["claude-opus-5-5-high", "muse-spark-1.3-medium"]),
			),
		);
		writeFileSync(
			same,
			JSON.stringify(INVENTORY(["claude-opus-5-5-high", "haiku"])),
		);
		const ok = run(["attention-plan", "claude-opus-5-5-high", good]);
		expect(ok.code).toBe(0);
		expect(JSON.parse(ok.stdout).auditor.family).toBe("muse");
		const refused = run([
			"attention-plan",
			"claude-opus-5-5-high",
			same,
			"--auditor",
			"haiku",
		]);
		expect(refused.code).toBe(3);
		expect(JSON.parse(refused.stdout).ok).toBe(false);
	});

	test("attention prints the section", () => {
		const dir = tmp();
		const file = join(dir, "run.md");
		const events = join(dir, "t.json");
		const inventory = join(dir, "inventory.json");
		writeFileSync(
			file,
			ledger({ stops: ["- 2026-12-30T11:00:00Z waiting on the operator"] }),
		);
		writeFileSync(events, transcript([]));
		writeFileSync(
			inventory,
			JSON.stringify(
				INVENTORY(["claude-opus-5-5-high", "muse-spark-1.3-medium"]),
			),
		);
		const result = run([
			"attention",
			file,
			events,
			"claude-opus-5-5-high",
			inventory,
			"--tsv-pointer",
			"bun scripts/view-export.ts status <repo-root> --format tsv",
		]);
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("### Attention");
		expect(result.stdout).toContain("Unresolved stops: 1.");
		expect(result.stdout).toContain("muse-spark-1.3-medium");
	});

	test("append-superseding adds lines and a repeat adds none", () => {
		const root = tmp();
		mkdirSync(root, { recursive: true });
		const events = join(root, "t.json");
		writeFileSync(
			join(root, "run-9.md"),
			ledger({ decisions: ["- 2026-12-30T10:00:00Z created src/zzz.ts"] }),
		);
		writeFileSync(events, transcript([]));
		const first = run([
			"append-superseding",
			root,
			"run-9",
			"3",
			events,
			"--host",
			"test-host",
		]);
		expect(first.code).toBe(0);
		expect(JSON.parse(first.stdout)).toMatchObject({
			appended: 1,
			generation: 4,
		});
		const text = readFileSync(join(root, "run-9.md"), "utf8");
		expect(text).toContain("created src/zzz.ts");
		expect(text).toContain(SUPERSEDING_PREFIX);
		const second = run([
			"append-superseding",
			root,
			"run-9",
			"4",
			events,
			"--host",
			"test-host",
		]);
		expect(JSON.parse(second.stdout)).toMatchObject({
			appended: 0,
			generation: 4,
		});
		const stale = run(["append-superseding", root, "run-9", "1", events]);
		expect(stale.code).toBe(4);
	});

	test("bad usage exits 2", () => {
		expect(run([]).code).toBe(2);
		expect(run(["check", "only-one"]).code).toBe(2);
	});
});
