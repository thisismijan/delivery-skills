import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	LARGE_READ_LINES,
	TRANSCRIPT_COST_INVOCATION,
	auditFileOpenAdherence,
	detectCrossArmContamination,
	formatSummary,
	packSkillNames,
	parseCliArgs,
	readArea,
	runCost,
	shellKind,
	summarize,
	toolEvents,
	transcriptCost,
} from "./transcript-cost";

const SKILLS = ["delivery", "execute"];

function tool(name: string, args: Record<string, unknown>, output: string) {
	return {
		role: "tool",
		tool_name: name,
		tool_args: args,
		tool_result: { resultType: "result", value: { contents: output } },
	};
}

const lines = (count: number) =>
	Array.from({ length: count }, (_, index) => `line ${index}`).join("\n");

const session = {
	messages: [
		{ role: "user", text: "deliver it" },
		tool("read_file", { target_file: "/skills/_factory/RUNTIME.md" }, "notes"),
		tool("read_file", { target_file: "/skills/_factory/RUNTIME.md" }, "notes"),
		tool(
			"read_file",
			{ target_file: "/skills/_factory/scripts/forge-provider.ts" },
			"source",
		),
		tool("read_file", { target_file: "/repo/src/big.ts" }, lines(400)),
		tool("read_file", { target_file: "/repo/src/big.ts", offset: 10 }, "x"),
		tool("run_terminal_cmd", { command: "bun run test" }, "1 pass"),
		tool("run_terminal_cmd", { command: "cat src/a.ts" }, "abc"),
		tool("get_mcp_tools", {}, "tools"),
		{ role: "tool", tool_name: "grep", tool_args: {}, tool_result: null },
	],
};

test("tool messages become events, and a message without a result is skipped", () => {
	const events = toolEvents(session);
	expect(events).toHaveLength(8);
	expect(events[0]).toEqual({
		tool: "read_file",
		args: { target_file: "/skills/_factory/RUNTIME.md" },
		output: "notes",
	});
	expect(() => toolEvents({ entries: [] })).toThrow(/messages array/);
});

test("reads are sorted into pack, run-artifact, and source files", () => {
	expect(readArea("/store/skills/_factory/agents/implementer.md", SKILLS)).toBe(
		"skill or factory",
	);
	expect(readArea("/store/skills/execute/reference/re-entry.md", SKILLS)).toBe(
		"skill or factory",
	);
	expect(
		readArea("/repo/plugins/acme/skills/acceptance-test/run.ts", SKILLS),
	).toBe("source");
	expect(readArea("/repo/.review/mr-1/diff.patch", SKILLS)).toBe(
		"run artifacts",
	);
	expect(packSkillNames()).toContain("delivery");
});

test("shell output is classified by what the command did", () => {
	expect(shellKind("bun run test", 10)).toBe("shell: tests, lint, typecheck");
	expect(shellKind("git diff main...HEAD", 10)).toBe("shell: git diff or show");
	expect(shellKind("git log --oneline", 10)).toBe("shell: other git");
	expect(shellKind("sed -n 1,40p a.ts", 10)).toBe("shell: file reads");
	expect(shellKind("cat a.ts", 30_000)).toBe(
		"shell: file reads (over 20k chars)",
	);
});

test("a session's cost counts re-reads, script-source reads, large whole reads, and tool listings", () => {
	const cost = runCost("one", toolEvents(session), SKILLS);
	expect(cost.steps).toBe(8);
	expect(cost.rereadChars).toBe("notes".length + "x".length);
	expect(cost.runtimeNotesReads).toBe(2);
	expect(cost.scriptSourceReads).toEqual(["forge-provider.ts"]);
	expect(cost.largeWholeReads).toEqual([
		{ path: "/repo/src/big.ts", lines: 400, chars: lines(400).length },
	]);
	expect(cost.toolListings).toBe(1);
	expect(cost.byKind["read: source, ranged"]).toMatchObject({ calls: 1 });
	// The first result is re-sent on each of the seven later steps.
	expect(cost.byKind["read: skill or factory, whole"]?.carried).toBe(
		5 * 7 + 5 * 6 + "source".length * 5,
	);
});

test("the summary gives shares largest first and says it counts characters, not billed tokens", () => {
	const summary = summarize([runCost("one", toolEvents(session), SKILLS)]);
	expect(summary.byKind[0]?.kind).toBe("read: source, whole, over 350 lines");
	expect(
		summary.byKind.reduce((sum, entry) => sum + entry.share, 0),
	).toBeCloseTo(1);
	expect(summary.runsReadingScriptSource).toBe(1);
	const text = formatSummary(summary);
	expect(text).toContain(
		"These are characters of tool output, not billed tokens.",
	);
	expect(text).toContain("Whole-file reads over 350 lines: 1.");
	expect(text).toContain(
		"Sessions that read a factory script's source: 1 of 1.",
	);
});

test("a batch export is read with its session names", async () => {
	const root = await mkdtemp(join(tmpdir(), "transcript-cost-"));
	try {
		await mkdir(join(root, "bc-1"));
		await writeFile(
			join(root, "bc-1", "transcript.json"),
			JSON.stringify(session),
		);
		await writeFile(
			join(root, "index.json"),
			JSON.stringify({ agents: [{ bcId: "bc-1", name: "Stage 3 review !7" }] }),
		);
		const summary = await transcriptCost([
			join(root, "bc-1", "transcript.json"),
		]);
		expect(summary.runs[0]?.name).toBe("Stage 3 review !7 (bc-1)");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("the retro's token-cost step runs it on exported transcripts and says what it counts", () => {
	const retro = readFileSync(
		join(
			import.meta.dir,
			"..",
			"..",
			"skills",
			"delivery",
			"workflows",
			"retro.md",
		),
		"utf8",
	);
	const step = retro.slice(
		retro.indexOf("### 11. Review token cost"),
		retro.indexOf("### 12. Present"),
	);
	expect(
		step
			.replaceAll('"${FACTORY_ROOT}/scripts/', "scripts/")
			.replaceAll('.ts"', ".ts"),
	).toContain(TRANSCRIPT_COST_INVOCATION);
	const flat = step.replace(/\s+/g, " ");
	expect(flat).toContain("counts characters of tool output, not billed tokens");
	expect(flat).toContain(
		"When no transcript can be exported, say so and skip it.",
	);
});

test("the reference guide states the large-read threshold the script uses", () => {
	const guide = readFileSync(
		join(import.meta.dir, "..", "..", "docs", "reference.md"),
		"utf8",
	).replace(/\s+/g, " ");
	expect(guide).toContain(`whole-file reads over ${LARGE_READ_LINES} lines`);
});

const cleanSession = {
	messages: [
		tool("read_file", { target_file: "/repo/skills/delivery/SKILL.md" }, "a"),
		tool("run_terminal_cmd", { command: "cat src/a.ts" }, "b"),
	],
};

test("adherence reports opened and unopened required files with a ratio", () => {
	const events = toolEvents({
		messages: [
			tool("read_file", { target_file: "/repo/skills/delivery/SKILL.md" }, "a"),
			tool(
				"read_file",
				{
					target_file: "/repo/skills/delivery/reference/eval-hygiene.md",
					offset: 5,
				},
				"b",
			),
			tool("run_terminal_cmd", { command: "sed -n 1,20p skills/x/y.md" }, "c"),
		],
	});
	const report = auditFileOpenAdherence(events, [
		"skills/delivery/SKILL.md",
		"./skills/delivery/reference/eval-hygiene.md",
		"skills/delivery/workflows/retro.md",
		"skills/x/y.md",
	]);
	expect(report.required).toEqual([
		"skills/delivery/SKILL.md",
		"skills/delivery/reference/eval-hygiene.md",
		"skills/delivery/workflows/retro.md",
		"skills/x/y.md",
	]);
	expect(report.opened).toEqual([
		"skills/delivery/SKILL.md",
		"skills/delivery/reference/eval-hygiene.md",
		"skills/x/y.md",
	]);
	expect(report.unopened).toEqual(["skills/delivery/workflows/retro.md"]);
	expect(report.adherenceRatio).toBe(0.75);
	expect(report.ok).toBe(false);
});

test("adherence is complete when nothing is required, and is deterministic", () => {
	const events = toolEvents(cleanSession);
	const empty = auditFileOpenAdherence(events, []);
	expect(empty).toEqual({
		required: [],
		opened: [],
		unopened: [],
		adherenceRatio: 1,
		ok: true,
	});
	const paths = ["skills/delivery/SKILL.md", "skills/delivery/SKILL.md"];
	expect(auditFileOpenAdherence(events, paths)).toEqual(
		auditFileOpenAdherence(events, paths),
	);
	expect(auditFileOpenAdherence(events, paths).required).toHaveLength(1);
});

test("adherence never matches on a partial segment or a bare file name", () => {
	const events = toolEvents({
		messages: [
			tool(
				"read_file",
				{ target_file: "/repo/skills/delivery-extra/SKILL.md" },
				"a",
			),
			tool(
				"read_file",
				{ target_file: "/repo/myskills/delivery/SKILL.md" },
				"b",
			),
			tool(
				"read_file",
				{ target_file: "/repo/skills/delivery/SKILL.md.bak" },
				"c",
			),
			tool("run_terminal_cmd", { command: "cat SKILL.md" }, "d"),
		],
	});
	const report = auditFileOpenAdherence(events, ["skills/delivery/SKILL.md"]);
	expect(report.unopened).toEqual(["skills/delivery/SKILL.md"]);
	expect(report.adherenceRatio).toBe(0);
	const exact = auditFileOpenAdherence(
		toolEvents({
			messages: [
				tool(
					"read_file",
					{ target_file: "/a/../repo/skills/delivery/SKILL.md" },
					"a",
				),
			],
		}),
		["skills/delivery/SKILL.md"],
	);
	expect(exact.ok).toBe(true);
	const absolute = auditFileOpenAdherence(
		toolEvents({
			messages: [
				tool(
					"read_file",
					{ target_file: "/other/skills/delivery/SKILL.md" },
					"a",
				),
			],
		}),
		["/repo/skills/delivery/SKILL.md"],
	);
	expect(absolute.ok).toBe(false);
});

const baselineSpec = {
	arm: "baseline" as const,
	ownRoots: ["/wt/baseline"],
	forbiddenRoots: ["/wt/candidate-tree"],
};

test("a baseline read of a candidate artifact is flagged with its event index and path", () => {
	const events = toolEvents({
		messages: [
			tool("read_file", { target_file: "/wt/baseline/src/a.ts" }, "ok"),
			tool("read_file", { target_file: "/wt/candidate/out/result.md" }, "leak"),
			tool("read_file", { target_file: "/wt/candidate-tree/x.md" }, "leak"),
		],
	});
	const report = detectCrossArmContamination(events, baselineSpec);
	expect(report.ok).toBe(false);
	expect(report.contaminated).toBe(true);
	expect(report.violations).toHaveLength(2);
	expect(report.violations[0]).toMatchObject({
		path: "/wt/candidate/out/result.md",
		tool: "read_file",
		eventIndex: 1,
		matchedForbiddenRoot: "/candidate/",
	});
	expect(report.violations[0]?.detail).toContain("candidate arm");
	expect(report.violations[1]).toMatchObject({
		eventIndex: 2,
		matchedForbiddenRoot: "/wt/candidate-tree",
	});
});

test("a candidate read of a baseline artifact is flagged, and its own arm is not", () => {
	const events = toolEvents({
		messages: [
			tool("read_file", { target_file: "/wt/candidate/src/a.ts" }, "ok"),
			tool("read_file", { path: "/wt/baseline/out/answer.md" }, "leak"),
			tool("read_file", { file_path: "/wt/negative-control/out.md" }, "leak"),
			tool("read_file", { target_file: "/wt/ablation/out.md" }, "leak"),
		],
	});
	const report = detectCrossArmContamination(events, {
		arm: "candidate",
		ownRoots: [],
		forbiddenRoots: [],
	});
	expect(report.violations.map((v) => v.eventIndex)).toEqual([1, 2, 3]);
	expect(report.violations.map((v) => v.matchedForbiddenRoot)).toEqual([
		"/baseline/",
		"/negative-control/",
		"/ablation/",
	]);
	const control = detectCrossArmContamination(events, {
		arm: "negativeControl",
	});
	expect(control.violations.map((v) => v.eventIndex)).toEqual([0, 1, 3]);
});

test("shell cat, rg, and search tools reading a forbidden arm path are flagged", () => {
	const events = toolEvents({
		messages: [
			tool(
				"run_terminal_cmd",
				{ command: "cat /wt/candidate/out/result.md" },
				"x",
			),
			tool(
				"run_terminal_cmd",
				{ command: "rg -n 'score' \"/wt/candidate/out\" | head" },
				"x",
			),
			tool("run_terminal_cmd", { command: "bun test && ls src" }, "x"),
			tool("grep", { pattern: "x", path: "/wt/candidate/out" }, "x"),
			tool("glob", { glob_pattern: "/wt/candidate/**/*.md" }, "x"),
			tool("glob", { glob_pattern: "**/*.md" }, "x"),
			tool("read_file", { target_file: "/wt/baseline/own.md" }, "x"),
		],
	});
	const report = detectCrossArmContamination(events, baselineSpec);
	expect(report.violations.map((v) => [v.eventIndex, v.tool])).toEqual([
		[0, "run_terminal_cmd"],
		[1, "run_terminal_cmd"],
		[3, "grep"],
		[4, "glob"],
	]);
	expect(report.violations[1]?.path).toBe("/wt/candidate/out");
	expect(report.violations[0]?.detail).toContain("shell command");
});

test("explicit forbidden roots win over an own root, and own roots may contain an arm word", () => {
	const events = toolEvents({
		messages: [
			tool(
				"read_file",
				{ target_file: "/runs/candidate/shared/secret.md" },
				"x",
			),
			tool("read_file", { target_file: "/runs/candidate/mine.md" }, "x"),
		],
	});
	const report = detectCrossArmContamination(events, {
		arm: "baseline",
		ownRoots: ["/runs/candidate"],
		forbiddenRoots: ["/runs/candidate/shared"],
	});
	expect(report.violations.map((v) => v.eventIndex)).toEqual([0]);
	expect(report.violations[0]?.matchedForbiddenRoot).toBe(
		"/runs/candidate/shared",
	);
});

test("a forbidden root is not matched on a partial segment", () => {
	const events = toolEvents({
		messages: [
			tool("read_file", { target_file: "/wt/candidates-notes/a.md" }, "x"),
			tool("read_file", { target_file: "/wt/candidate-tree2/a.md" }, "x"),
		],
	});
	const report = detectCrossArmContamination(events, {
		arm: "baseline",
		forbiddenRoots: ["/wt/candidate-tree"],
	});
	expect(report).toEqual({ ok: true, contaminated: false, violations: [] });
});

test("a clean transcript audits clean and the character-cost summary is unchanged", () => {
	const events = toolEvents(cleanSession);
	expect(detectCrossArmContamination(events, baselineSpec)).toEqual({
		ok: true,
		contaminated: false,
		violations: [],
	});
	const summary = summarize([runCost("one", events, SKILLS)]);
	expect(Object.keys(summary).sort()).toEqual([
		"byKind",
		"carriedCharSteps",
		"largeWholeReads",
		"outputChars",
		"rereadShare",
		"runs",
		"runsReadingScriptSource",
		"toolListingsPerRun",
	]);
	expect(summary.outputChars).toBe(2);
});

test("the cli parses audit flags and refuses unsound combinations", () => {
	const plain = parseCliArgs(["a.json", "--json"]);
	expect(plain).toMatchObject({
		paths: ["a.json"],
		json: true,
		auditRequested: false,
	});
	const full = parseCliArgs([
		"a.json",
		"--required-file",
		"skills/a.md",
		"--required-files",
		'["skills/b.md","skills/c.md"]',
		"--required-files",
		"skills/d.md, skills/e.md",
		"--arm",
		"negative-control",
		"--own-root",
		"/wt/nc",
		"--forbidden-root",
		"/wt/base",
		"--strict-adherence",
	]);
	expect(full.audit.requiredPaths).toEqual([
		"skills/a.md",
		"skills/b.md",
		"skills/c.md",
		"skills/d.md",
		"skills/e.md",
	]);
	expect(full.audit.armSpec).toEqual({
		arm: "negativeControl",
		ownRoots: ["/wt/nc"],
		forbiddenRoots: ["/wt/base"],
	});
	expect(full.audit.strictAdherence).toBe(true);
	expect(() => parseCliArgs(["a.json", "--arm", "winner"])).toThrow(
		/--arm must be/,
	);
	expect(() => parseCliArgs(["a.json", "--forbidden-root", "/x"])).toThrow(
		/need --arm/,
	);
	expect(() => parseCliArgs(["a.json", "--strict-adherence"])).toThrow(
		/needs --required/,
	);
	expect(() => parseCliArgs(["a.json", "--required-file"])).toThrow(
		/needs a value/,
	);
	expect(() => parseCliArgs(["a.json", "--required-files", "[1]"])).toThrow(
		/array of strings/,
	);
});

async function runCli(args: string[]) {
	const proc = Bun.spawn(
		[process.execPath, join(import.meta.dir, "transcript-cost.ts"), ...args],
		{ stdout: "pipe", stderr: "pipe" },
	);
	const [stdout, stderr] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	return { code: await proc.exited, stdout, stderr };
}

test("the cli keeps its old output and exit codes without audit flags, and gates with them", async () => {
	const root = await mkdtemp(join(tmpdir(), "transcript-audit-"));
	try {
		const clean = join(root, "clean.json");
		const leaky = join(root, "leaky.json");
		await writeFile(clean, JSON.stringify(cleanSession));
		await writeFile(
			leaky,
			JSON.stringify({
				messages: [
					tool("read_file", { target_file: "/wt/candidate/out.md" }, "leak"),
				],
			}),
		);
		const old = await runCli([clean, "--json"]);
		expect(old.code).toBe(0);
		const parsed = JSON.parse(old.stdout);
		expect(parsed.audit).toBeUndefined();
		expect(parsed.outputChars).toBe(2);
		const text = await runCli([clean]);
		expect(text.code).toBe(0);
		expect(text.stdout).toContain("These are characters of tool output");
		expect(text.stdout).not.toContain("Transcript audit");
		expect((await runCli([])).code).toBe(2);

		const ok = await runCli([
			clean,
			"--required-file",
			"skills/delivery/SKILL.md",
			"--arm",
			"baseline",
			"--strict-adherence",
		]);
		expect(ok.code).toBe(0);
		expect(ok.stdout).toContain("required files opened: 1 of 1");
		expect(ok.stdout).toContain("cross-arm contamination: none");

		const missing = await runCli([clean, "--required-file", "skills/none.md"]);
		expect(missing.code).toBe(0);
		expect(missing.stdout).toContain("unopened: skills/none.md");
		const strict = await runCli([
			clean,
			"--required-file",
			"skills/none.md",
			"--strict-adherence",
		]);
		expect(strict.code).toBe(1);

		const contaminated = await runCli([leaky, "--arm", "baseline", "--json"]);
		expect(contaminated.code).toBe(1);
		const audit = JSON.parse(contaminated.stdout).audit;
		expect(audit.ok).toBe(false);
		expect(audit.runs[0].contamination.violations[0]).toMatchObject({
			path: "/wt/candidate/out.md",
			eventIndex: 0,
		});
		expect((await runCli([clean, "--arm", "nope"])).code).toBe(2);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
