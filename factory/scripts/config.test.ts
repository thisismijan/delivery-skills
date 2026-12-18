import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	DEFAULT_BUDGET_MODE,
	DEFAULT_BUDGET_SOFT_FRACTION,
	DEFAULT_MAX_FIX_ATTEMPTS,
	DEFAULT_MAX_PARALLEL_WORKTREES,
	DEFAULT_ROUTING_PROFILING,
	loadConfig,
	selectReadyWave,
} from "./config";

const script = join(import.meta.dir, "config.ts");
const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "config-wave-"));
	dirs.push(dir);
	return dir;
}

async function readyWave(args: string[], env: Record<string, string> = {}) {
	const child = Bun.spawn(["bun", script, "ready-wave", ...args], {
		stdout: "pipe",
		stderr: "pipe",
		env: { ...process.env, ...env },
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	return { stdout, stderr, code };
}

describe("loadConfig", () => {
	test("an empty environment yields the standard values", () => {
		const config = loadConfig({});
		expect(config.maxFixAttempts).toBe(DEFAULT_MAX_FIX_ATTEMPTS);
		expect(config.maxParallelWorktrees).toBe(DEFAULT_MAX_PARALLEL_WORKTREES);
		expect(config.maxParallelWorktrees).toBe(4);
		expect(config.modelEscalateAfterRounds).toBe(2);
		expect(config.modelEscalateAfterFixAttempts).toBe(2);
		expect(config.modelDefault).toBe("sonnet");
		expect(config.routingProfiling).toBe(DEFAULT_ROUTING_PROFILING);
		expect(config.budgetMode).toBe(DEFAULT_BUDGET_MODE);
		expect(config.budgetMode).toBe("report");
		expect(config.budgetSoftFraction).toBe(DEFAULT_BUDGET_SOFT_FRACTION);
		expect(config.budgetLimit).toBeUndefined();
		expect(config.budgetUnit).toBeUndefined();
		expect(config.codeHost).toBeUndefined();
		expect(config.specTool).toBeUndefined();
	});

	test("budget modes load and refuse unknowns", () => {
		expect(loadConfig({ BUDGET_MODE: "off" }).budgetMode).toBe("off");
		expect(
			loadConfig({ BUDGET_MODE: "enforce", BUDGET_LIMIT: "10" }).budgetMode,
		).toBe("enforce");
		expect(() => loadConfig({ BUDGET_MODE: "maybe" })).toThrow();
	});

	test("enforce without a positive limit is refused", () => {
		expect(() => loadConfig({ BUDGET_MODE: "enforce" })).toThrow(
			/BUDGET_LIMIT/,
		);
	});

	test("budget unit and soft fraction validate", () => {
		const config = loadConfig({
			BUDGET_UNIT: "tokens",
			BUDGET_SOFT_FRACTION: "0.25",
			BUDGET_LIMIT: "100",
		});
		expect(config.budgetUnit).toBe("tokens");
		expect(config.budgetSoftFraction).toBe(0.25);
		expect(config.budgetLimit).toBe(100);
		expect(() => loadConfig({ BUDGET_UNIT: "euros" })).toThrow();
		expect(() => loadConfig({ BUDGET_SOFT_FRACTION: "0" })).toThrow();
		expect(() => loadConfig({ BUDGET_SOFT_FRACTION: "1.5" })).toThrow();
		expect(() => loadConfig({ BUDGET_LIMIT: "0" })).toThrow();
	});

	test("provider ids pass through untouched", () => {
		const config = loadConfig({ CODE_HOST: "forge-b", SPEC_TOOL: "spec-c" });
		expect(config.codeHost).toBe("forge-b");
		expect(config.specTool).toBe("spec-c");
	});

	test("PREFERRED_MODEL_FAMILY and DELIVERY_HOST validate slugs and default to undefined", () => {
		expect(loadConfig({}).preferredModelFamily).toBeUndefined();
		expect(
			loadConfig({ PREFERRED_MODEL_FAMILY: "   " }).preferredModelFamily,
		).toBeUndefined();
		expect(
			loadConfig({ PREFERRED_MODEL_FAMILY: "gemini" }).preferredModelFamily,
		).toBe("gemini");
		expect(() => loadConfig({ PREFERRED_MODEL_FAMILY: "Gemini" })).toThrow();
		expect(() => loadConfig({ PREFERRED_MODEL_FAMILY: "../evil" })).toThrow();

		expect(loadConfig({}).deliveryHost).toBeUndefined();
		expect(loadConfig({ DELIVERY_HOST: "cursor" }).deliveryHost).toBe("cursor");
		expect(loadConfig({ DELIVERY_HOST: "claude-code" }).deliveryHost).toBe(
			"claude-code",
		);
		expect(() => loadConfig({ DELIVERY_HOST: "Bad Host" })).toThrow();

		expect(loadConfig({}).frontierModel).toBeUndefined();
		expect(loadConfig({}).standardModel).toBeUndefined();
		expect(
			loadConfig({
				DELIVERY_FRONTIER_MODEL: "  corp-frontier  ",
				DELIVERY_STANDARD_MODEL: "corp-standard",
			}),
		).toMatchObject({
			frontierModel: "corp-frontier",
			standardModel: "corp-standard",
		});
	});

	test("MAX_FIX_ATTEMPTS replaces the level's value", () => {
		const config = loadConfig({ MAX_FIX_ATTEMPTS: "3" });
		expect(config.maxFixAttempts).toBe(3);
	});

	test.each(["0", "abc"])("MAX_FIX_ATTEMPTS=%p is refused", (value) => {
		expect(() => loadConfig({ MAX_FIX_ATTEMPTS: value })).toThrow();
	});

	test("routing profiling turns on only when asked for", () => {
		const config = loadConfig({ ROUTING_PROFILING: "always" });
		expect(config.routingProfiling).toBe("always");
	});

	test("an unrecognised routing profiling mode is refused", () => {
		expect(() => loadConfig({ ROUTING_PROFILING: "sometimes" })).toThrow();
	});

	test("MAX_PARALLEL_WORKTREES replaces the level's value", () => {
		const config = loadConfig({ MAX_PARALLEL_WORKTREES: "2" });
		expect(config.maxParallelWorktrees).toBe(2);
	});

	test.each([
		"0",
		"abc",
		"0x10",
		"1e2",
		"+4",
		" 4 ",
		"4.0",
		"9007199254740992",
	])("MAX_PARALLEL_WORKTREES=%p is refused", (value) => {
		expect(() => loadConfig({ MAX_PARALLEL_WORKTREES: value })).toThrow();
	});
});

describe("selectReadyWave", () => {
	test("sends keys in order up to the limit and queues the rest", () => {
		expect(selectReadyWave(["A", "B", "C", "D", "E"], 4)).toEqual({
			dispatch: ["A", "B", "C", "D"],
			queued: ["E"],
		});
		expect(selectReadyWave(["A", "B"], 4)).toEqual({
			dispatch: ["A", "B"],
			queued: [],
		});
		expect(selectReadyWave([], 4)).toEqual({ dispatch: [], queued: [] });
	});

	test("a limit below one is an error", () => {
		expect(() => selectReadyWave(["A"], 0)).toThrow(/positive safe integer/);
	});

	test("a repeated key is an error", () => {
		expect(() => selectReadyWave(["A", "A"], 4)).toThrow(/unique/);
	});

	test("holds overlapping ready keys while still dispatching disjoint later keys", () => {
		const wave = selectReadyWave(
			["KEY-1", "KEY-2", "KEY-3"],
			4,
			[],
			undefined,
			{
				"KEY-1": ["factory/scripts/a.ts"],
				"KEY-2": ["./factory/scripts/a.ts", "factory/scripts/c.ts"],
				"KEY-3": ["factory/scripts/b.ts"],
			},
		);
		expect(wave).toEqual({
			dispatch: ["KEY-1", "KEY-3"],
			queued: ["KEY-2"],
			heldForOverlap: [
				{
					key: "KEY-2",
					conflictsWith: ["KEY-1"],
					overlappingPaths: ["factory/scripts/a.ts"],
					reason:
						"held KEY-2 for file overlap with KEY-1: factory/scripts/a.ts",
				},
			],
		});
	});

	test("holds a ready key whose planned paths overlap an already-running worker", () => {
		const wave = selectReadyWave(
			["KEY-2", "KEY-3"],
			4,
			["KEY-1"],
			undefined,
			new Map([
				["KEY-1", ["src/shared.ts"]],
				["KEY-2", ["./src/shared.ts"]],
				["KEY-3", ["src/independent.ts"]],
			]),
		);
		expect(wave).toEqual({
			dispatch: ["KEY-3"],
			queued: ["KEY-2"],
			heldForOverlap: [
				{
					key: "KEY-2",
					conflictsWith: ["KEY-1"],
					overlappingPaths: ["src/shared.ts"],
					reason: "held KEY-2 for file overlap with KEY-1: src/shared.ts",
				},
			],
		});
	});

	test("reports multiple conflicts and normalized paths when a key overlaps several active keys", () => {
		const wave = selectReadyWave(["KEY-2", "KEY-3"], 4, ["KEY-1"], undefined, {
			"KEY-1": ["src\\a.ts"],
			"KEY-2": ["src/b.ts/"],
			"KEY-3": ["./src/a.ts", "src/b.ts"],
		});
		expect(wave).toEqual({
			dispatch: ["KEY-2"],
			queued: ["KEY-3"],
			heldForOverlap: [
				{
					key: "KEY-3",
					conflictsWith: ["KEY-1", "KEY-2"],
					overlappingPaths: ["src/a.ts", "src/b.ts"],
					reason:
						"held KEY-3 for file overlap with KEY-1, KEY-2: src/a.ts, src/b.ts",
				},
			],
		});
	});

	test("omits heldForOverlap when planned paths are disjoint or absent", () => {
		expect(
			selectReadyWave(["KEY-1", "KEY-2"], 4, [], undefined, {
				"KEY-1": ["src/a.ts"],
				"KEY-2": ["src/b.ts"],
			}),
		).toEqual({
			dispatch: ["KEY-1", "KEY-2"],
			queued: [],
		});
		expect(selectReadyWave(["KEY-1", "KEY-2"], 4, [], undefined, {})).toEqual({
			dispatch: ["KEY-1", "KEY-2"],
			queued: [],
		});
	});

	test("respects maxParallelWorktrees and maxAwaitingReview alongside overlap checks", () => {
		// Capacity = 2 via maxParallelWorktrees: KEY-1 and KEY-3 fill both slots, KEY-2 held for overlap, KEY-4 queued by cap.
		expect(
			selectReadyWave(["KEY-1", "KEY-2", "KEY-3", "KEY-4"], 2, [], undefined, {
				"KEY-1": ["src/a.ts"],
				"KEY-2": ["src/a.ts"],
				"KEY-3": ["src/b.ts"],
				"KEY-4": ["src/c.ts"],
			}),
		).toEqual({
			dispatch: ["KEY-1", "KEY-3"],
			queued: ["KEY-2", "KEY-4"],
			heldForOverlap: [
				{
					key: "KEY-2",
					conflictsWith: ["KEY-1"],
					overlappingPaths: ["src/a.ts"],
					reason: "held KEY-2 for file overlap with KEY-1: src/a.ts",
				},
			],
		});

		// Review queue full -> 0 capacity -> heldForReview wins and heldForOverlap is omitted.
		expect(
			selectReadyWave(
				["KEY-1", "KEY-2"],
				4,
				[],
				{ awaiting: 5, maxAwaitingReview: 5 },
				{
					"KEY-1": ["src/a.ts"],
					"KEY-2": ["src/a.ts"],
				},
			),
		).toEqual({
			dispatch: [],
			queued: ["KEY-1", "KEY-2"],
			heldForReview: true,
		});

		// Review queue has 2 slots (less than worker cap 4), only 2 keys and second overlaps first ->
		// second is held for overlap, NOT falsely marked heldForReview.
		expect(
			selectReadyWave(
				["KEY-1", "KEY-2"],
				4,
				[],
				{ awaiting: 3, maxAwaitingReview: 5 },
				{
					"KEY-1": ["src/a.ts"],
					"KEY-2": ["src/a.ts"],
				},
			),
		).toEqual({
			dispatch: ["KEY-1"],
			queued: ["KEY-2"],
			heldForOverlap: [
				{
					key: "KEY-2",
					conflictsWith: ["KEY-1"],
					overlappingPaths: ["src/a.ts"],
					reason: "held KEY-2 for file overlap with KEY-1: src/a.ts",
				},
			],
		});

		// Review queue has 1 slot, KEY-1 takes it, KEY-2 overlaps KEY-1, KEY-3 is disjoint ->
		// capacity is full after KEY-1 so KEY-2 and KEY-3 wait for review.
		expect(
			selectReadyWave(
				["KEY-1", "KEY-2", "KEY-3"],
				4,
				[],
				{ awaiting: 4, maxAwaitingReview: 5 },
				{
					"KEY-1": ["src/a.ts"],
					"KEY-2": ["src/a.ts"],
					"KEY-3": ["src/b.ts"],
				},
			),
		).toEqual({
			dispatch: ["KEY-1"],
			queued: ["KEY-2", "KEY-3"],
			heldForReview: true,
		});
	});
});

describe("the ready-wave command", () => {
	test("batches by the limit taken from the environment", async () => {
		const keys = JSON.stringify(["K1", "K2", "K3", "K4", "K5"]);
		const run = await readyWave([keys], { MAX_PARALLEL_WORKTREES: "2" });
		expect(run.code).toBe(0);
		expect(JSON.parse(run.stdout)).toEqual({
			dispatch: ["K1", "K2"],
			queued: ["K3", "K4", "K5"],
			maxParallelWorktrees: 2,
		});
	});

	test("exits 1 when no key list is given", async () => {
		const run = await readyWave([]);
		expect(run.code).toBe(1);
		expect(run.stderr).toContain("requires a JSON array of keys");
	});

	test("trims each key before batching", async () => {
		const run = await readyWave([JSON.stringify([" WORK-1 ", "WORK-2"])]);
		expect(run.code).toBe(0);
		expect(JSON.parse(run.stdout)).toMatchObject({
			dispatch: ["WORK-1", "WORK-2"],
			queued: [],
		});
	});

	test.each([[[" "]], [["WORK-1", " WORK-1 "]]])(
		"exits 1 for the keys %j",
		async (keys) => {
			expect((await readyWave([JSON.stringify(keys)])).code).toBe(1);
		},
	);

	test("accepts --planned-paths inline JSON and holds overlapping keys while dispatching disjoint later keys", async () => {
		const run = await readyWave(
			[
				JSON.stringify(["KEY-1", "KEY-2", "KEY-3"]),
				"--planned-paths",
				JSON.stringify({
					"KEY-1": ["factory/scripts/a.ts"],
					"KEY-2": ["./factory/scripts/a.ts"],
					"KEY-3": ["factory/scripts/b.ts"],
				}),
			],
			{ MAX_PARALLEL_WORKTREES: "4" },
		);
		expect(run.code).toBe(0);
		expect(run.stderr).toBe("");
		expect(JSON.parse(run.stdout)).toEqual({
			dispatch: ["KEY-1", "KEY-3"],
			queued: ["KEY-2"],
			heldForOverlap: [
				{
					key: "KEY-2",
					conflictsWith: ["KEY-1"],
					overlappingPaths: ["factory/scripts/a.ts"],
					reason:
						"held KEY-2 for file overlap with KEY-1: factory/scripts/a.ts",
				},
			],
			maxParallelWorktrees: 4,
		});
	});

	test("accepts --planned-paths file and live worker plannedPaths from dispatch.json", async () => {
		const dir = tempDir();
		const dispatchPath = join(dir, "dispatch.json");
		const plannedPath = join(dir, "planned-paths.json");
		writeFileSync(
			dispatchPath,
			JSON.stringify({
				workers: [
					{
						key: "WORK-1",
						dispatchedAt: "2026-12-18T10:00:00Z",
						plannedPaths: ["./factory/scripts/config.ts"],
					},
					{
						key: "WORK-9",
						dispatchedAt: "2026-12-18T09:00:00Z",
						finishedAt: "2026-12-18T09:30:00Z",
						plannedPaths: ["factory/scripts/b.ts"],
					},
				],
			}),
		);
		writeFileSync(
			plannedPath,
			JSON.stringify({
				"WORK-2": ["factory/scripts/config.ts"],
				"WORK-3": ["factory/scripts/b.ts"],
			}),
		);

		const run = await readyWave(
			[
				JSON.stringify(["WORK-2", "WORK-3"]),
				dispatchPath,
				"--planned-paths",
				plannedPath,
			],
			{ MAX_PARALLEL_WORKTREES: "4" },
		);
		expect(run.code).toBe(0);
		expect(run.stderr).toBe("");
		expect(JSON.parse(run.stdout)).toEqual({
			dispatch: ["WORK-3"],
			queued: ["WORK-2"],
			heldForOverlap: [
				{
					key: "WORK-2",
					conflictsWith: ["WORK-1"],
					overlappingPaths: ["factory/scripts/config.ts"],
					reason:
						"held WORK-2 for file overlap with WORK-1: factory/scripts/config.ts",
				},
			],
			maxParallelWorktrees: 4,
			live: ["WORK-1"],
		});
	});

	test("exits 1 when --planned-paths is malformed or missing", async () => {
		expect(
			(
				await readyWave([
					JSON.stringify(["WORK-1"]),
					"--planned-paths",
					"{not-json",
				])
			).code,
		).toBe(1);
		expect(
			(await readyWave([JSON.stringify(["WORK-1"]), "--planned-paths"])).code,
		).toBe(1);
		expect(
			(
				await readyWave([
					JSON.stringify(["WORK-1"]),
					"--planned-paths",
					join(tempDir(), "missing.json"),
				])
			).code,
		).toBe(1);
	});

	test("auto-fan-out documents planned-path collection, --planned-paths, and Decisions logging", () => {
		const root = join(import.meta.dir, "..", "..");
		const fanOut = readFileSync(
			join(root, "skills/delivery/reference/auto-fan-out.md"),
			"utf8",
		);
		expect(fanOut).toContain('scripts/planned-paths.ts" collect');
		expect(fanOut).toContain("--planned-paths");
		expect(fanOut).toContain("heldForOverlap");
		expect(fanOut).toContain(
			"held <KEY> for file overlap with <other>: <paths>",
		);
	});
});
