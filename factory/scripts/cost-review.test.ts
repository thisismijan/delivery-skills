import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	COST_REVIEW_INVOCATION,
	COST_REVIEW_TRENDS_INVOCATION,
	PACKET_CHARS_FLAG,
	ledgerKeys,
	reviewCosts,
	reviewTrends,
	summarizePapercuts,
	trendOf,
} from "./cost-review";
import { filePapercut } from "./papercut";
import type { RoutingObservation } from "./routing-observation";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
});
function put(root: string, path: string, text: string) {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}

const LEDGER = [
	"# Run",
	"",
	"## Keys",
	"",
	"| Key | Title | Stage | MR | Blocked by | Status |",
	"|-----|-------|-------|----|------------|--------|",
	"| ABC-1 | Fees | 3 | !7 | - | [merged !7] |",
	"| ABC-2 | Copy | 2 | - | - | [stopped: scope] |",
	"",
	"## Decisions",
	"",
	"| ABC-9 | not a key row |",
].join("\n");

function repo() {
	const root = mkdtempSync(join(tmpdir(), "cost-review-"));
	roots.push(root);
	put(root, "openspec/changes/archive/2026-11-01-abc-1-fees/proposal.md", "x");
	for (const head of ["a1", "b2", "c3"]) {
		put(
			root,
			`.review/mr-7/${head}/lens-coverage.json`,
			JSON.stringify({ lenses: ["l1", "l2", "l3", "l4"] }),
		);
	}
	put(root, ".review/mr-7/c3/focused-pass-1.md", "pass");
	put(root, ".review/mr-7/rejected.json", "[]");
	for (const run of ["a", "b", "c"])
		put(root, `.review/abc-1-fees/green-gate-${run}.json`, "{}");
	put(
		root,
		".review/abc-1-fees/implement-packet.md",
		"x".repeat(PACKET_CHARS_FLAG + 5),
	);
	put(root, ".review/abc-1-fees/test-packet.md", "small");
	return root;
}

function observation(
	run: string,
	stage: string,
	work: string,
	tier: string,
	input: number,
	output: number,
	shadow = tier,
) {
	return {
		runId: run,
		currentTier: tier,
		shadowTier: shadow,
		floorApplied: false,
		profile: { stage, workType: work },
		context: {
			usage: {
				source: "tokens",
				inputTokens: input,
				outputTokens: output,
				costUsd: 0.5,
			},
		},
	} as unknown as RoutingObservation;
}

test("ledger keys come only from the Keys table, with their change refs", () => {
	expect(ledgerKeys(LEDGER)).toEqual([
		{ key: "ABC-1", mr: "7" },
		{ key: "ABC-2", mr: null },
	]);
});

test("an unmeasured run reports its cost drivers and says it was not measured", () => {
	const root = repo();
	const review = reviewCosts({
		repoRoot: root,
		ledger: LEDGER,
		observations: [],
		skipsByRun: new Map([["abc-1-fees", 2]]),
	});
	expect(review.keys[0]).toMatchObject({
		key: "ABC-1",
		change: "abc-1-fees",
		mr: "7",
		reviewRounds: 3,
		lensRuns: 12,
		focusedPasses: 1,
		greenAttempts: 3,
		workersAvoided: 2,
		measured: null,
	});
	expect(review.keys[0]?.largestPacket?.chars).toBe(PACKET_CHARS_FLAG + 5);
	expect(review.keys[1]).toMatchObject({
		key: "ABC-2",
		change: null,
		reviewRounds: 0,
		greenAttempts: 0,
	});
	expect(review.measuredTotal).toBeNull();
	expect(review.findings.map((finding) => finding.driver)).toEqual([
		"review-rounds",
		"repairs",
		"packet-size",
		"unmeasured",
	]);
});

test("measured usage is totalled, ranked by kind of work, and flags a dominant share and cheaper suggestions", () => {
	const root = repo();
	const review = reviewCosts({
		repoRoot: root,
		ledger: LEDGER,
		observations: [
			observation(
				"abc-1-fees",
				"execute",
				"implement",
				"frontier",
				80_000,
				10_000,
				"standard",
			),
			observation("review-mr-7", "review", "review", "standard", 8_000, 2_000),
			observation("other-run", "execute", "implement", "frontier", 1, 1),
		],
		skipsByRun: new Map(),
	});
	expect(review.measuredTotal).toEqual({
		tasks: 2,
		inputTokens: 88_000,
		outputTokens: 12_000,
		costUsd: 1,
		cheaperSuggested: 1,
	});
	expect(review.byWork[0]).toEqual({
		work: "execute implement on the frontier tier",
		tokens: 90_000,
		share: 0.9,
	});
	const drivers = review.findings.map((finding) => finding.driver);
	expect(drivers).toContain("measured-share");
	expect(drivers).toContain("cheaper-suggested");
	expect(drivers).not.toContain("unmeasured");
});

test("the command prints the review as JSON", () => {
	const root = repo();
	put(root, ".delivery/runs/run-1.md", LEDGER);
	const run = Bun.spawnSync(
		[
			process.execPath,
			join(import.meta.dir, "cost-review.ts"),
			root,
			join(root, ".delivery/runs/run-1.md"),
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	expect(run.exitCode).toBe(0);
	expect(JSON.parse(run.stdout.toString()).keys).toHaveLength(2);
});

test("retro reviews token cost before Present and never trades a gate for a saving", () => {
	const retro = readFileSync(
		join(import.meta.dir, "../../skills/delivery/workflows/retro.md"),
		"utf8",
	);
	const flat = retro.replace(/\s+/g, " ");
	const step = retro.indexOf("### 11. Review token cost");
	expect(step).toBeGreaterThan(retro.indexOf("### 10. Measure look-away"));
	expect(step).toBeLessThan(retro.indexOf("### 12. Present"));
	expect(
		retro
			.replaceAll('"${FACTORY_ROOT}/scripts/', "scripts/")
			.replaceAll('.ts"', ".ts"),
	).toContain(COST_REVIEW_INVOCATION);
	expect(flat).toContain("Never estimate a token figure.");
	expect(flat).toContain(
		"may never remove or weaken a gate, a review, a holdout, or a quality check",
	);
	expect(flat).toContain(
		"Show the look-away figures from step 10 and the token cost from step 11 first",
	);
	expect(flat).toContain(
		"Lessons: one line per token-cost finding presented, with its decision.",
	);
	expect(flat).toContain(
		"Trade a gate, a review, a holdout, or a quality check for a token saving.",
	);
});

const cut = (scriptOrSkill: string, severity: "friction" | "bug" | "docs") => ({
	stage: "execute",
	scriptOrSkill,
	tried: "a",
	expected: "b",
	actual: "c",
	suggestedFix: "d",
	severity,
});

test("papercuts are counted and grouped by script, with no token figure", async () => {
	const state = mkdtempSync(join(tmpdir(), "cost-pc-"));
	roots.push(state);
	const opts = { factoryRoot: "/nonexistent-factory" };
	const reports = [
		await filePapercut(
			state,
			"A-1",
			cut("scripts/red-gate.ts", "friction"),
			opts,
		),
		await filePapercut(state, "A-1", cut("scripts/red-gate.ts", "bug"), opts),
		await filePapercut(state, "A-1", cut("scripts/other.ts", "docs"), opts),
	];
	const summary = summarizePapercuts(reports);
	expect(summary.count).toBe(3);
	expect(summary.topGroups[0]).toMatchObject({
		scriptOrSkill: "scripts/red-gate.ts",
		count: 2,
	});
	expect(summary.line).toContain("3 papercuts filed");
	expect(summary.line).toContain(
		"scripts/red-gate.ts: 2 papercuts (1 bug, 1 friction)",
	);
	expect(summary.line).not.toMatch(/token|saving|\$/i);
	const review = reviewCosts({
		repoRoot: repo(),
		ledger: LEDGER,
		observations: [],
		skipsByRun: new Map(),
		papercuts: reports,
	});
	expect(review.papercuts.count).toBe(3);
	expect(review.measuredTotal).toBeNull();
});

test("no papercuts is a single plain line", () => {
	expect(summarizePapercuts([])).toEqual({
		count: 0,
		topGroups: [],
		line: "No papercuts were filed.",
	});
});

test("the command reads papercuts filed under a ledger key", async () => {
	const root = repo();
	put(root, ".delivery/runs/run-1.md", LEDGER);
	const key = ledgerKeys(LEDGER)[0]?.key as string;
	await filePapercut(
		join(root, ".delivery"),
		key,
		cut("scripts/red-gate.ts", "friction"),
		{ factoryRoot: "/nonexistent-factory" },
	);
	const run = Bun.spawnSync(
		[
			process.execPath,
			join(import.meta.dir, "cost-review.ts"),
			root,
			join(root, ".delivery/runs/run-1.md"),
		],
		{
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, DELIVERY_STATE_ROOT: "" },
		},
	);
	expect(run.exitCode).toBe(0);
	expect(JSON.parse(run.stdout.toString()).papercuts.count).toBe(1);
});

test("retro presents papercut counts without turning them into token savings", () => {
	const flat = readFileSync(
		join(import.meta.dir, "../../skills/delivery/workflows/retro.md"),
		"utf8",
	).replace(/\s+/g, " ");
	expect(flat).toContain("**Papercuts.**");
	expect(flat).toContain("No papercuts were filed.");
	expect(flat).toContain("never as a token figure or a saving");
	expect(flat).toContain(
		"When the script says they could not be read, say that and which file, count none, and present the rest of the cost review as usual.",
	);
});

test("an unreadable papercut is named and the rest of the review still prints", async () => {
	const root = repo();
	put(root, ".delivery/runs/run-1.md", LEDGER);
	const key = ledgerKeys(LEDGER)[0]?.key as string;
	await filePapercut(
		join(root, ".delivery"),
		key,
		cut("scripts/red-gate.ts", "friction"),
		{ factoryRoot: "/nonexistent-factory" },
	);
	put(root, `.delivery/runs/${key}/papercuts/pc-broken.json`, '{"id":"pc-');
	const run = Bun.spawnSync(
		[
			process.execPath,
			join(import.meta.dir, "cost-review.ts"),
			root,
			join(root, ".delivery/runs/run-1.md"),
		],
		{
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, DELIVERY_STATE_ROOT: "" },
		},
	);
	expect(run.exitCode).toBe(0);
	const review = JSON.parse(run.stdout.toString());
	expect(review.papercuts.count).toBeNull();
	expect(review.papercuts.topGroups).toEqual([]);
	expect(review.papercuts.line).toStartWith(
		"Papercuts could not be read, so none are counted.",
	);
	expect(review.papercuts.line).toContain("pc-broken.json");
	expect(review.keys.map((k: { key: string }) => k.key)).toEqual(
		ledgerKeys(LEDGER).map((k) => k.key),
	);
});

test("the command finds papercuts filed under the ledger's own run id", async () => {
	const root = repo();
	put(root, ".delivery/runs/epic-run.md", LEDGER);
	const keys = ledgerKeys(LEDGER).map((k) => k.key);
	expect(keys).not.toContain("epic-run");
	await filePapercut(
		join(root, ".delivery"),
		"epic-run",
		cut("scripts/red-gate.ts", "friction"),
		{ factoryRoot: "/nonexistent-factory" },
	);
	const run = Bun.spawnSync(
		[
			process.execPath,
			join(import.meta.dir, "cost-review.ts"),
			root,
			join(root, ".delivery/runs/epic-run.md"),
		],
		{
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, DELIVERY_STATE_ROOT: "" },
		},
	);
	expect(run.exitCode).toBe(0);
	expect(JSON.parse(run.stdout.toString()).papercuts.count).toBe(1);
});

// Cross-run trends

function runLedger(created: string | null, keys: [string, string | null][]) {
	return [
		"# Run",
		"",
		`Ids: ${keys.map(([key]) => key).join(", ")}`,
		...(created ? [`Created: ${created}`] : []),
		"",
		"## Keys",
		"",
		"| Key | Title | Stage | MR | Blocked by | Status |",
		"|-----|-------|-------|----|------------|--------|",
		...keys.map(
			([key, mr]) =>
				`| ${key} | Title | 3 | ${mr ? `!${mr}` : "-"} | - | [merged] |`,
		),
		"",
	].join("\n");
}

function trendRepo() {
	const root = mkdtempSync(join(tmpdir(), "cost-trends-"));
	roots.push(root);
	return root;
}

function addRun(
	root: string,
	runId: string,
	created: string | null,
	keys: [string, string | null][],
) {
	put(root, `.delivery/runs/${runId}.md`, runLedger(created, keys));
}

function addWork(
	root: string,
	change: string,
	mr: string | null,
	rounds: number,
	gates: number,
) {
	put(root, `openspec/changes/archive/2026-11-01-${change}/proposal.md`, "x");
	for (let round = 0; round < rounds; round++) {
		put(root, `.review/mr-${mr}/head${round}/lens-coverage.json`, "{}");
	}
	for (let gate = 0; gate < gates; gate++) {
		put(root, `.review/${change}/green-gate-${gate}.json`, "{}");
	}
}

test("a repository with no run ledgers reports none and prints no figures", async () => {
	const root = trendRepo();
	for (const prepare of [
		() => {},
		() => mkdirSync(join(root, ".delivery/runs"), { recursive: true }),
	]) {
		prepare();
		const report = await reviewTrends(root, { env: {}, observations: [] });
		expect(report.runs).toEqual([]);
		expect(report.unreadable).toEqual([]);
		expect(
			report.trends.every((t) => t.direction === "insufficient data"),
		).toBe(true);
		expect(report.summary).toEqual([
			"No run ledgers were found under .delivery/runs.",
		]);
	}
});

test("a single ledger is shown and says a trend needs two runs", async () => {
	const root = trendRepo();
	addRun(root, "run-1", "2026-11-01", [["AAA-1", "1"]]);
	addWork(root, "aaa-1-copy", "1", 2, 1);
	const report = await reviewTrends(root, { env: {}, observations: [] });
	expect(report.runs).toHaveLength(1);
	expect(report.runs[0]).toMatchObject({
		runId: "run-1",
		file: "run-1.md",
		created: "2026-11-01",
		keys: 1,
		reviewRounds: 2,
		greenGateRepairs: 1,
		papercuts: 0,
		measurement: "not measured",
		measured: null,
	});
	expect(report.runs[0]?.perTicket).toEqual({
		reviewRounds: 2,
		greenGateRepairs: 1,
		papercuts: 0,
		tokens: null,
		costUsd: null,
	});
	for (const trend of report.trends) {
		expect(trend.direction).toBe("insufficient data");
		expect(trend.delta).toBeNull();
	}
	expect(report.summary.join(" ")).toContain("a trend needs at least two runs");
});

test("trendOf compares the first half with the second half and says when there is too little data", () => {
	expect(trendOf([])).toMatchObject({
		runs: 0,
		direction: "insufficient data",
		delta: null,
	});
	expect(trendOf([4])).toMatchObject({
		runs: 1,
		direction: "insufficient data",
		delta: null,
	});
	expect(trendOf([1, 3])).toEqual({
		runs: 2,
		firstHalf: 1,
		secondHalf: 3,
		delta: 2,
		direction: "up",
	});
	expect(trendOf([3, 2])).toMatchObject({ delta: -1, direction: "down" });
	expect(trendOf([2, 2])).toMatchObject({ delta: 0, direction: "flat" });
	expect(trendOf([1, 100, 3])).toMatchObject({
		firstHalf: 1,
		secondHalf: 3,
		direction: "up",
	});
	expect(trendOf([1, 5, 5, 3])).toMatchObject({
		firstHalf: 3,
		secondHalf: 4,
		delta: 1,
		direction: "up",
	});
});

test("several ledgers are ordered by Created date, with unmeasured runs labelled and never estimated", async () => {
	const root = trendRepo();
	addRun(root, "run-c", "2026-11-20", [["CCC-1", "3"]]);
	addRun(root, "run-a", "2026-11-01", [["AAA-1", "1"]]);
	addRun(root, "run-b", "2026-11-10T09:00:00Z", [
		["BBB-1", "2"],
		["BBB-2", null],
	]);
	addRun(root, "run-d", null, [["DDD-1", null]]);
	addWork(root, "aaa-1-one", "1", 1, 1);
	addWork(root, "bbb-1-two", "2", 2, 2);
	addWork(root, "ccc-1-three", "3", 3, 3);
	put(root, ".delivery/runs/run-a.run-contract.json", "{}");
	put(root, ".delivery/runs/.spend.json", "{}");
	put(root, ".delivery/runs/run-a-postmortem.md", "# Postmortem\n");
	mkdirSync(join(root, ".delivery/runs/nested.md"), { recursive: true });
	put(root, ".delivery/runs/nested/other.md", "# nested\n");
	for (const reason of ["one", "two"]) {
		await filePapercut(
			join(root, ".delivery"),
			"CCC-1",
			cut(`scripts/${reason}.ts`, "friction"),
			{
				factoryRoot: "/nonexistent-factory",
			},
		);
	}
	const report = await reviewTrends(root, {
		env: {},
		observations: [
			observation("aaa-1-one", "execute", "implement", "standard", 600, 400),
			observation(
				"ccc-1-three",
				"execute",
				"implement",
				"standard",
				2_000,
				1_000,
			),
			observation("review-mr-3", "review", "review", "standard", 0, 0),
			observation("other-run", "execute", "implement", "standard", 9, 9),
		],
	});
	expect(report.unreadable).toEqual([]);
	expect(report.runs.map((run) => run.runId)).toEqual([
		"run-a",
		"run-b",
		"run-c",
		"run-d",
	]);
	const [a, b, c, d] = report.runs;
	expect(a).toMatchObject({
		keys: 1,
		reviewRounds: 1,
		greenGateRepairs: 1,
		papercuts: 0,
		measurement: "measured",
		measured: {
			inputTokens: 600,
			outputTokens: 400,
			totalTokens: 1_000,
			costUsd: 0.5,
		},
		perTicket: { tokens: 1_000, costUsd: 0.5 },
	});
	expect(b).toMatchObject({
		created: "2026-11-10T09:00:00Z",
		keys: 2,
		reviewRounds: 2,
		greenGateRepairs: 2,
		measurement: "not measured",
		measured: null,
		perTicket: {
			reviewRounds: 1,
			greenGateRepairs: 1,
			tokens: null,
			costUsd: null,
		},
	});
	expect(c).toMatchObject({
		papercuts: 2,
		perTicket: { papercuts: 2, tokens: 3_000 },
	});
	expect(d).toMatchObject({ created: null, measurement: "not measured" });
	const trend = (metric: string) =>
		report.trends.find((t) => t.metric === metric);
	expect(trend("reviewRounds")).toMatchObject({
		runs: 3,
		firstHalf: 1,
		secondHalf: 3,
		delta: 2,
		direction: "up",
	});
	expect(trend("greenGateRepairs")).toMatchObject({ runs: 3, direction: "up" });
	expect(trend("papercuts")).toMatchObject({
		runs: 3,
		firstHalf: 0,
		secondHalf: 2,
		direction: "up",
	});
	expect(trend("tokens")).toMatchObject({
		runs: 2,
		firstHalf: 1_000,
		secondHalf: 3_000,
		delta: 2_000,
		direction: "up",
	});
	expect(trend("costUsd")).toMatchObject({
		runs: 2,
		firstHalf: 0.5,
		secondHalf: 1,
		direction: "up",
	});
	expect(report.averages.tokens).toEqual({ value: 2_000, runs: 2 });
	expect(report.averages.reviewRounds.runs).toBe(4);
	expect(report.summary.join(" ")).toContain(
		"2 of 4 runs recorded token counts",
	);
	expect(report.summary.join(" ")).toContain("run-d");
	for (const run of [b, d]) {
		expect(run?.measured).toBeNull();
		expect(run?.perTicket.tokens).toBeNull();
		expect(run?.perTicket.costUsd).toBeNull();
	}
});

test("trends work with a single measured run among unmeasured ones without drawing a token trend", async () => {
	const root = trendRepo();
	addRun(root, "run-a", "2026-11-01", [["AAA-1", "1"]]);
	addRun(root, "run-b", "2026-11-02", [["BBB-1", "2"]]);
	addWork(root, "aaa-1-one", "1", 1, 1);
	const report = await reviewTrends(root, {
		env: {},
		observations: [
			observation("aaa-1-one", "execute", "implement", "standard", 5, 5),
		],
	});
	const tokens = report.trends.find((t) => t.metric === "tokens");
	expect(tokens).toMatchObject({
		runs: 1,
		direction: "insufficient data",
		delta: null,
	});
	expect(report.averages.tokens).toEqual({ value: 10, runs: 1 });
});

test("unreadable and corrupt ledger files are named and contribute nothing", async () => {
	const root = trendRepo();
	addRun(root, "run-good", "2026-11-01", [["AAA-1", null]]);
	put(root, ".delivery/runs/corrupt.md", "");
	writeFileSync(
		join(root, ".delivery/runs/corrupt.md"),
		Buffer.from([0xff, 0xfe, 0x00, 0x80]),
	);
	put(root, ".delivery/runs/notes.md", "just some notes, not a ledger\n");
	symlinkSync(
		join(root, "missing-target"),
		join(root, ".delivery/runs/broken.md"),
	);
	const report = await reviewTrends(root, { env: {}, observations: [] });
	expect(report.runs.map((run) => run.runId)).toEqual(["run-good"]);
	expect(report.unreadable.map((item) => item.file)).toEqual([
		"broken.md",
		"corrupt.md",
		"notes.md",
	]);
	for (const item of report.unreadable)
		expect(item.reason.length).toBeGreaterThan(0);
	expect(
		report.unreadable.find((i) => i.file === "notes.md")?.reason,
	).toContain("not a delivery ledger");
	expect(
		report.unreadable.find((i) => i.file === "corrupt.md")?.reason,
	).toContain("not valid text");
	expect(report.summary.join(" ")).toContain(
		"3 ledger files could not be read: broken.md, corrupt.md, notes.md",
	);
});

test("only unreadable ledgers still reports them without figures", async () => {
	const root = trendRepo();
	put(root, ".delivery/runs/notes.md", "nothing here\n");
	const report = await reviewTrends(root, { env: {}, observations: [] });
	expect(report.runs).toEqual([]);
	expect(report.unreadable.map((item) => item.file)).toEqual(["notes.md"]);
	expect(report.summary.join(" ")).toContain(
		"No readable run ledgers were found",
	);
});

test("an unreadable papercut degrades that run's papercut count only", async () => {
	const root = trendRepo();
	addRun(root, "run-a", "2026-11-01", [["AAA-1", "1"]]);
	addWork(root, "aaa-1-one", "1", 2, 0);
	put(root, ".delivery/runs/AAA-1/papercuts/pc-broken.json", '{"id":"pc-');
	const report = await reviewTrends(root, { env: {}, observations: [] });
	expect(report.runs[0]?.papercuts).toBeNull();
	expect(report.runs[0]?.papercutError).toContain("pc-broken.json");
	expect(report.runs[0]?.perTicket.papercuts).toBeNull();
	expect(report.runs[0]?.reviewRounds).toBe(2);
});

test("DELIVERY_STATE_ROOT moves where the ledgers are found", async () => {
	const root = trendRepo();
	const state = mkdtempSync(join(tmpdir(), "cost-trends-state-"));
	roots.push(state);
	addRun(root, "in-repo", "2026-11-01", [["AAA-1", null]]);
	put(state, "runs/shared.md", runLedger("2026-11-02", [["BBB-1", null]]));
	const report = await reviewTrends(root, {
		env: { DELIVERY_STATE_ROOT: state },
		observations: [],
	});
	expect(report.runs.map((run) => run.runId)).toEqual(["shared"]);
});

test("trends command prints the report as JSON and keeps the single-run form unchanged", () => {
	expect(COST_REVIEW_TRENDS_INVOCATION).toBe(
		"scripts/cost-review.ts trends <repoRoot>",
	);
	const root = trendRepo();
	addRun(root, "run-a", "2026-11-01", [["AAA-1", null]]);
	addRun(root, "run-b", "2026-11-02", [["BBB-1", null]]);
	put(root, ".delivery/runs/notes.md", "not a ledger\n");
	const spawn = (...args: string[]) =>
		Bun.spawnSync(
			[process.execPath, join(import.meta.dir, "cost-review.ts"), ...args],
			{
				stdout: "pipe",
				stderr: "pipe",
				env: { ...process.env, DELIVERY_STATE_ROOT: "" },
			},
		);
	const run = spawn("trends", root);
	expect(run.exitCode).toBe(0);
	const report = JSON.parse(run.stdout.toString());
	expect(report.runs.map((r: { runId: string }) => r.runId)).toEqual([
		"run-a",
		"run-b",
	]);
	expect(report.unreadable[0].file).toBe("notes.md");
	expect(report.runs[0].measurement).toBe("not measured");
	const missing = spawn("trends");
	expect(missing.exitCode).toBe(2);
	expect(missing.stderr.toString()).toContain(COST_REVIEW_TRENDS_INVOCATION);
	const single = spawn(root, join(root, ".delivery/runs/run-a.md"));
	expect(single.exitCode).toBe(0);
	expect(Object.keys(JSON.parse(single.stdout.toString()))).toEqual([
		"papercuts",
		"keys",
		"measuredTotal",
		"byWork",
		"findings",
	]);
});
