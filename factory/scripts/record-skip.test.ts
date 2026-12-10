import { expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadObservations, persistObservation } from "./record-routing";
import {
	SKIPPED_WORKERS,
	buildSkippedDispatch,
	loadSkips,
	parseSkipInput,
	persistSkipBatch,
	persistSkipWithScorecard,
} from "./record-skip";
import { representativeObservations } from "./representative-routing-runs";

const skip = {
	skipId: "mechanical-test-writer",
	worker: "test-writer" as const,
	reason: "mechanical-edit apply is script",
};

const RUN_ID = "run-execute-abc-sample";

async function withDir(
	prefix: string,
	fn: (dir: string) => Promise<void>,
): Promise<void> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	try {
		await fn(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

async function persistSampleObservations(root: string): Promise<void> {
	for (const observation of representativeObservations().filter(
		(item) => item.runId === RUN_ID,
	)) {
		await persistObservation(root, observation);
	}
}

async function runPersistCli(
	dir: string,
	runId: string,
	input: unknown,
	profiling: string | undefined,
): Promise<{ code: number; stdout: string; stderr: string }> {
	const file = join(dir, "skips.json");
	await writeFile(file, `${JSON.stringify(input)}\n`);
	const { ROUTING_PROFILING: _inherited, ...inherited } = process.env;
	const proc = Bun.spawn(
		[
			"bun",
			join(import.meta.dir, "record-skip.ts"),
			"persist",
			join(dir, "routing"),
			runId,
			file,
		],
		{
			env:
				profiling === undefined
					? inherited
					: { ...inherited, ROUTING_PROFILING: profiling },
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, stdout, stderr };
}

const refusedInputs = [
	{
		name: "an unknown worker",
		runId: RUN_ID,
		input: { skips: [{ ...skip, skipId: "other-skip", worker: "composer" }] },
		message: /worker/,
	},
	{
		name: "a hostile skip id",
		runId: RUN_ID,
		input: { ...skip, skipId: "../escape" },
		message: /expected a simple file-safe name/,
	},
	{
		name: "a hostile run id",
		runId: "../escape",
		input: skip,
		message: /expected a simple file-safe name/,
	},
	{
		name: "a duplicate skip id",
		runId: RUN_ID,
		input: skip,
		message: /skip id already recorded/,
	},
];

test("persist stores a skip without token or cost fields", async () => {
	const dir = await mkdtemp(join(tmpdir(), "record-skip-"));
	try {
		const paths = await persistSkipBatch(dir, "change-one", {
			skips: [
				skip,
				{ ...skip, skipId: "mechanical-implementer", worker: "implementer" },
			],
		});
		expect(paths).toHaveLength(2);
		const loaded = await loadSkips(dir);
		expect(loaded.map((item) => item.worker).sort()).toEqual([
			"implementer",
			"test-writer",
		]);
		expect(loaded[0]).not.toHaveProperty("inputTokens");
		expect(loaded[0]).not.toHaveProperty("costUsd");
		expect(await loadObservations(dir)).toEqual([]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("a duplicate skip id is refused", async () => {
	const dir = await mkdtemp(join(tmpdir(), "record-skip-dup-"));
	try {
		await persistSkipBatch(dir, "change-one", skip);
		await expect(persistSkipBatch(dir, "change-one", skip)).rejects.toThrow(
			"skip id already recorded",
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("an unknown worker is refused", () => {
	expect(() =>
		parseSkipInput({ skipId: "x", worker: "composer", reason: "no" }),
	).toThrow();
	expect(SKIPPED_WORKERS).toContain("comment-assessor");
});

test("a hostile skip id cannot escape the run directory", async () => {
	const dir = await mkdtemp(join(tmpdir(), "record-skip-hostile-"));
	try {
		await expect(
			persistSkipBatch(dir, "change-one", {
				skipId: "../escape",
				worker: "test-writer",
				reason: "no",
			}),
		).rejects.toThrow("expected a simple file-safe name");
		expect(await Bun.file(join(dir, "escape.json")).exists()).toBe(false);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("the CLI persists a skip batch", async () => {
	const dir = await mkdtemp(join(tmpdir(), "record-skip-cli-"));
	try {
		const input = join(dir, "skips.json");
		await writeFile(input, `${JSON.stringify({ skips: [skip] })}\n`);
		const proc = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "record-skip.ts"),
				"persist",
				dir,
				"change-one",
				input,
			],
			{ stdout: "pipe", stderr: "pipe" },
		);
		expect(await proc.exited).toBe(0);
		const loaded = await loadSkips(dir);
		expect(loaded).toHaveLength(1);
		expect(loaded[0]?.reason).toBe("mechanical-edit apply is script");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("buildSkippedDispatch strips dashes from the reason", () => {
	const record = buildSkippedDispatch({
		runId: "change-one",
		skip: { ...skip, reason: "scripted — no worker" },
		recordedAt: "2026-10-28T15:00:00.000Z",
	});
	expect(record.reason).toBe("scripted - no worker");
});

test("persistSkipWithScorecard saves the skip and writes both scorecard files for a run with no observations", async () => {
	await withDir("record-skip-scorecard-", async (dir) => {
		const root = join(dir, "routing");
		const result = await persistSkipWithScorecard(root, "change-one", skip);
		expect(result.paths).toEqual([
			join(root, "change-one", "skips", "mechanical-test-writer.json"),
		]);
		expect(result.scorecard).toBe(join(root, "change-one", "scorecard.md"));
		expect(result.scorecardJson).toBe(
			join(root, "change-one", "scorecard.json"),
		);
		expect(result.workersAvoided).toEqual({
			count: 1,
			byWorker: { "test-writer": 1 },
		});
		const scorecard = JSON.parse(await readFile(result.scorecardJson, "utf8"));
		expect(scorecard).toMatchObject({
			runId: "change-one",
			taskCount: 0,
			workersAvoided: { count: 1, byWorker: { "test-writer": 1 } },
			actual: { inputTokens: null, outputTokens: null, costUsd: null },
		});
		expect(JSON.stringify(scorecard)).not.toMatch(/saved|savings/i);
		const text = await readFile(result.scorecard, "utf8");
		expect(text).toContain(
			"Workers avoided: 1 (test-writer). Token savings are not estimated.",
		);
		expect(text).not.toMatch(/tokens saved/i);
		expect((await loadSkips(root)).map((item) => item.skipId)).toEqual([
			"mechanical-test-writer",
		]);
	});
});

for (const [label, profiling] of [
	["off", "off"],
	["unset", undefined],
] as const) {
	test(`the CLI persists a skip and refreshes the scorecard in one call with ROUTING_PROFILING ${label}`, async () => {
		await withDir("record-skip-cli-scorecard-", async (dir) => {
			const root = join(dir, "routing");
			const result = await runPersistCli(
				dir,
				"change-one",
				{ skips: [skip] },
				profiling,
			);
			const runRoot = join(root, "change-one");
			expect(result.code).toBe(0);
			expect(JSON.parse(result.stdout)).toEqual({
				paths: [join(runRoot, "skips", "mechanical-test-writer.json")],
				scorecard: join(runRoot, "scorecard.md"),
			});
			expect(await Bun.file(join(runRoot, "scorecard.json")).exists()).toBe(
				true,
			);
			const text = await readFile(join(runRoot, "scorecard.md"), "utf8");
			expect(text).toContain(
				"Workers avoided: 1 (test-writer). Token savings are not estimated.",
			);
		});
	});
}

test("the refreshed scorecard keeps existing routing observations and a later skip updates it", async () => {
	await withDir("record-skip-observations-", async (dir) => {
		const root = join(dir, "routing");
		await persistSampleObservations(root);
		const first = await persistSkipWithScorecard(root, RUN_ID, skip);
		expect(first.workersAvoided.count).toBe(1);
		const scorecardPath = join(root, RUN_ID, "scorecard.json");
		expect(JSON.parse(await readFile(scorecardPath, "utf8"))).toMatchObject({
			runId: RUN_ID,
			taskCount: 2,
			workersAvoided: { count: 1, byWorker: { "test-writer": 1 } },
			actual: { repairs: 1, inputTokens: 40_000, outputTokens: 5_800 },
		});
		const second = await persistSkipWithScorecard(root, RUN_ID, {
			...skip,
			skipId: "mechanical-implementer",
			worker: "implementer",
		});
		expect(second.workersAvoided).toEqual({
			count: 2,
			byWorker: { implementer: 1, "test-writer": 1 },
		});
		expect(JSON.parse(await readFile(scorecardPath, "utf8"))).toMatchObject({
			taskCount: 2,
			workersAvoided: { count: 2 },
			actual: { inputTokens: 40_000 },
		});
		expect(await readFile(second.scorecard, "utf8")).toContain(
			"Workers avoided: 2 (implementer, test-writer).",
		);
	});
});

test("scorecard files are never loaded as routing observations", async () => {
	await withDir("record-skip-ignore-scorecard-", async (dir) => {
		const root = join(dir, "routing");
		await persistSampleObservations(root);
		const before = await loadObservations(root);
		expect(before).toHaveLength(2);
		await persistSkipWithScorecard(root, RUN_ID, skip);
		expect(await Bun.file(join(root, RUN_ID, "scorecard.json")).exists()).toBe(
			true,
		);
		expect(await loadObservations(root)).toEqual(before);
	});
});

test("a refused first skip of a run writes no scorecard", async () => {
	await withDir("record-skip-refused-new-", async (dir) => {
		const root = join(dir, "routing");
		await persistSampleObservations(root);
		for (const refused of refusedInputs.filter(
			(item) => item.name !== "a duplicate skip id",
		)) {
			await expect(
				persistSkipWithScorecard(root, refused.runId, refused.input),
			).rejects.toThrow(refused.message);
		}
		expect(await Bun.file(join(root, RUN_ID, "scorecard.json")).exists()).toBe(
			false,
		);
		expect(await Bun.file(join(root, RUN_ID, "scorecard.md")).exists()).toBe(
			false,
		);
	});
});

for (const refused of refusedInputs) {
	test(`persistSkipWithScorecard refuses ${refused.name} and leaves the scorecard untouched`, async () => {
		await withDir("record-skip-refused-", async (dir) => {
			const root = join(dir, "routing");
			await persistSkipWithScorecard(root, RUN_ID, skip);
			const scorecardPath = join(root, RUN_ID, "scorecard.json");
			const before = await readFile(scorecardPath, "utf8");
			expect(JSON.parse(before).taskCount).toBe(0);
			await persistSampleObservations(root);
			await expect(
				persistSkipWithScorecard(root, refused.runId, refused.input),
			).rejects.toThrow(refused.message);
			expect(await readFile(scorecardPath, "utf8")).toBe(before);
			expect(
				await Bun.file(join(dir, "escape", "scorecard.json")).exists(),
			).toBe(false);
		});
	});

	test(`the CLI exits non-zero for ${refused.name} and leaves the scorecard untouched`, async () => {
		await withDir("record-skip-cli-refused-", async (dir) => {
			const root = join(dir, "routing");
			const seeded = await runPersistCli(dir, RUN_ID, skip, "off");
			expect(seeded.code).toBe(0);
			const scorecardPath = join(root, RUN_ID, "scorecard.json");
			const before = await readFile(scorecardPath, "utf8");
			expect(JSON.parse(before).taskCount).toBe(0);
			await persistSampleObservations(root);
			const result = await runPersistCli(
				dir,
				refused.runId,
				refused.input,
				"off",
			);
			expect(result.code).not.toBe(0);
			expect(result.stdout).toBe("");
			expect(result.stderr).toMatch(refused.message);
			expect(await readFile(scorecardPath, "utf8")).toBe(before);
			expect(
				await Bun.file(join(dir, "escape", "scorecard.json")).exists(),
			).toBe(false);
		});
	});
}

const unrelatedSiblings = [
	{
		name: "an unsafe directory name",
		seed: async (root: string) => {
			await mkdir(join(root, "Bad Name"), { recursive: true });
			await writeFile(join(root, "Bad Name", "task.json"), "{}\n");
		},
	},
	{
		name: "a corrupt observation file",
		seed: async (root: string) => {
			await mkdir(join(root, "other-run"), { recursive: true });
			await writeFile(join(root, "other-run", "bad.json"), "{not-json");
		},
	},
	{
		name: "a corrupt skip file",
		seed: async (root: string) => {
			await mkdir(join(root, "other-run", "skips"), { recursive: true });
			await writeFile(
				join(root, "other-run", "skips", "bad.json"),
				"{not-json",
			);
		},
	},
];

async function runScorecardCli(
	root: string,
	runId: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
	const proc = Bun.spawn(
		["bun", join(import.meta.dir, "routing-scorecard.ts"), root, runId],
		{ stdout: "pipe", stderr: "pipe" },
	);
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, stdout, stderr };
}

for (const sibling of unrelatedSiblings) {
	test(`persistSkipWithScorecard writes the target run scorecard despite an unrelated sibling with ${sibling.name}`, async () => {
		await withDir("record-skip-sibling-", async (dir) => {
			const root = join(dir, "routing");
			await persistSampleObservations(root);
			await sibling.seed(root);
			const result = await persistSkipWithScorecard(root, RUN_ID, skip);
			expect(result.paths).toEqual([
				join(root, RUN_ID, "skips", "mechanical-test-writer.json"),
			]);
			expect(result.workersAvoided).toEqual({
				count: 1,
				byWorker: { "test-writer": 1 },
			});
			expect(
				JSON.parse(
					await readFile(join(root, RUN_ID, "scorecard.json"), "utf8"),
				),
			).toMatchObject({
				runId: RUN_ID,
				taskCount: 2,
				workersAvoided: { count: 1, byWorker: { "test-writer": 1 } },
				actual: { inputTokens: 40_000, outputTokens: 5_800 },
			});
			expect(
				await readFile(join(root, RUN_ID, "scorecard.md"), "utf8"),
			).toContain("Workers avoided: 1 (test-writer).");
		});
	});

	test(`the persist CLI exits 0 and writes both scorecard files despite an unrelated sibling with ${sibling.name}`, async () => {
		await withDir("record-skip-cli-sibling-", async (dir) => {
			const root = join(dir, "routing");
			await persistSampleObservations(root);
			await sibling.seed(root);
			const result = await runPersistCli(dir, RUN_ID, { skips: [skip] }, "off");
			const runRoot = join(root, RUN_ID);
			expect(result.stderr).toBe("");
			expect(result.code).toBe(0);
			expect(JSON.parse(result.stdout)).toEqual({
				paths: [join(runRoot, "skips", "mechanical-test-writer.json")],
				scorecard: join(runRoot, "scorecard.md"),
			});
			expect(
				JSON.parse(await readFile(join(runRoot, "scorecard.json"), "utf8")),
			).toMatchObject({
				runId: RUN_ID,
				taskCount: 2,
				workersAvoided: { count: 1, byWorker: { "test-writer": 1 } },
			});
			expect(await Bun.file(join(runRoot, "scorecard.md")).exists()).toBe(true);
		});
	});

	test(`the routing-scorecard CLI refreshes the target run scorecard despite an unrelated sibling with ${sibling.name}`, async () => {
		await withDir("routing-scorecard-cli-sibling-", async (dir) => {
			const root = join(dir, "routing");
			await persistSampleObservations(root);
			await persistSkipBatch(root, RUN_ID, skip);
			await sibling.seed(root);
			const result = await runScorecardCli(root, RUN_ID);
			const runRoot = join(root, RUN_ID);
			expect(result.stderr).toBe("");
			expect(result.code).toBe(0);
			expect(JSON.parse(result.stdout)).toEqual({
				scorecard: join(runRoot, "scorecard.md"),
			});
			expect(
				JSON.parse(await readFile(join(runRoot, "scorecard.json"), "utf8")),
			).toMatchObject({
				runId: RUN_ID,
				taskCount: 2,
				workersAvoided: { count: 1, byWorker: { "test-writer": 1 } },
				actual: { inputTokens: 40_000, outputTokens: 5_800 },
			});
			expect(await readFile(join(runRoot, "scorecard.md"), "utf8")).toContain(
				"Workers avoided: 1 (test-writer).",
			);
		});
	});
}

const otherSkip = {
	skipId: "mechanical-implementer",
	worker: "implementer" as const,
	reason: "mechanical-edit apply is script",
};

const atomicBatches = [
	{
		name: "a batch whose later skip is already recorded",
		batch: { skips: [otherSkip, skip] },
		recorded: [skip],
		unwritten: [otherSkip.skipId],
		message: /skip id already recorded/,
	},
	{
		name: "a batch with a duplicate skip id",
		batch: { skips: [otherSkip, otherSkip] },
		recorded: [],
		unwritten: [otherSkip.skipId],
		message: /skip id/,
	},
];

async function skipFileNames(root: string): Promise<string[]> {
	return (await readdir(join(root, RUN_ID, "skips"))).sort();
}

for (const atomic of atomicBatches) {
	test(`persistSkipWithScorecard refuses ${atomic.name} and writes no skip file or scorecard`, async () => {
		await withDir("record-skip-atomic-", async (dir) => {
			const root = join(dir, "routing");
			await persistSampleObservations(root);
			for (const recorded of atomic.recorded) {
				await persistSkipBatch(root, RUN_ID, recorded);
			}
			const filesBefore = atomic.recorded.length
				? await skipFileNames(root)
				: [];
			await expect(
				persistSkipWithScorecard(root, RUN_ID, atomic.batch),
			).rejects.toThrow(atomic.message);
			for (const skipId of atomic.unwritten) {
				expect(
					await Bun.file(
						join(root, RUN_ID, "skips", `${skipId}.json`),
					).exists(),
				).toBe(false);
			}
			if (atomic.recorded.length) {
				expect(await skipFileNames(root)).toEqual(filesBefore);
			}
			expect(
				await Bun.file(join(root, RUN_ID, "scorecard.json")).exists(),
			).toBe(false);
			expect(await Bun.file(join(root, RUN_ID, "scorecard.md")).exists()).toBe(
				false,
			);
		});
	});

	test(`the persist CLI exits non-zero for ${atomic.name} and writes no skip file or scorecard`, async () => {
		await withDir("record-skip-cli-atomic-", async (dir) => {
			const root = join(dir, "routing");
			await persistSampleObservations(root);
			for (const recorded of atomic.recorded) {
				await persistSkipBatch(root, RUN_ID, recorded);
			}
			const filesBefore = atomic.recorded.length
				? await skipFileNames(root)
				: [];
			const result = await runPersistCli(dir, RUN_ID, atomic.batch, "off");
			expect(result.code).not.toBe(0);
			expect(result.stdout).toBe("");
			expect(result.stderr).toMatch(atomic.message);
			for (const skipId of atomic.unwritten) {
				expect(
					await Bun.file(
						join(root, RUN_ID, "skips", `${skipId}.json`),
					).exists(),
				).toBe(false);
			}
			if (atomic.recorded.length) {
				expect(await skipFileNames(root)).toEqual(filesBefore);
			}
			expect(
				await Bun.file(join(root, RUN_ID, "scorecard.json")).exists(),
			).toBe(false);
			expect(await Bun.file(join(root, RUN_ID, "scorecard.md")).exists()).toBe(
				false,
			);
		});
	});
}
