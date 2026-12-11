import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type GateEvidence,
	type TestGateResult,
	evaluateGate,
	gateSummary,
	outputExcerpt,
	runTestGate,
	verifyGateEvidence,
} from "./test-gate";

const SAMPLE = "sample.test.ts";

function result(changes: Partial<TestGateResult> = {}): TestGateResult {
	return {
		passed: false,
		exitCode: 1,
		output: `${SAMPLE} assertion failed`,
		timedOut: false,
		executedExpectedTests: true,
		...changes,
	};
}

const passing: Partial<TestGateResult> = {
	passed: true,
	exitCode: 0,
	output: `${SAMPLE} passed`,
};

function recorded(changes: Partial<GateEvidence> = {}): GateEvidence {
	return {
		commit: "a".repeat(40),
		argv: ["bun", "test", SAMPLE],
		cwd: "/repo",
		expectedTestPaths: [SAMPLE],
		testHashes: { [SAMPLE]: "hash-sample" },
		...changes,
	};
}

const printAndExit = (text: string, code: number) => [
	"bun",
	"-e",
	`console.log(${JSON.stringify(text)}); process.exit(${code})`,
];

describe("runTestGate", () => {
	test("a command that exits 0 and names the test passes", async () => {
		const run = await runTestGate({
			argv: printAndExit(import.meta.path, 0),
			expectedTestPaths: [import.meta.path],
		});
		expect(run.passed).toBe(true);
		expect(run.exitCode).toBe(0);
		expect(run.executedExpectedTests).toBe(true);
	});

	test("a non-zero exit is reported and does not pass", async () => {
		const run = await runTestGate({
			argv: ["bun", "-e", "process.exit(3)"],
			expectedTestPaths: [import.meta.path],
		});
		expect(run.passed).toBe(false);
		expect(run.exitCode).toBe(3);
	});

	test("the command's output is returned", async () => {
		const run = await runTestGate({
			argv: ["bun", "-e", "console.log('hello-gate')"],
			expectedTestPaths: [import.meta.path],
		});
		expect(run.output).toContain("hello-gate");
	});

	test("evidence holds the commit, argv, normalized paths and file hashes", async () => {
		const dir = await mkdtemp(join(tmpdir(), "test-gate-ev-"));
		const file = join(dir, SAMPLE);
		const body = "test('sample', () => { throw new Error('red'); });\n";
		await writeFile(file, body);
		const argv = printAndExit(file, 0);
		try {
			const { evidence } = await runTestGate({
				argv,
				expectedTestPaths: [file],
			});
			const key = file.replaceAll("\\", "/");
			expect(evidence).toBeDefined();
			expect(evidence?.commit).toMatch(/^[0-9a-f]{40}$/);
			expect(evidence?.argv).toEqual(argv);
			expect(evidence?.expectedTestPaths).toEqual([key]);
			expect(evidence?.testHashes[key]).toBe(
				createHash("sha256").update(body).digest("hex"),
			);
		} finally {
			await rm(dir, { recursive: true });
		}
	});
});

describe("the red gate", () => {
	test("is satisfied by the expected test failing", () => {
		expect(evaluateGate(result(), "red").ok).toBe(true);
	});

	test("is not satisfied when the tests pass", () => {
		expect(evaluateGate(result(passing), "red").ok).toBe(false);
	});

	test.each<[string, Partial<TestGateResult>]>([
		["a missing command (exit 127)", { exitCode: 127 }],
		["a timeout", { timedOut: true }],
		["the expected test not running", { executedExpectedTests: false }],
		["a run of zero tests", { output: "0 tests" }],
	])("is not satisfied by %s", (_label, changes) => {
		expect(evaluateGate(result(changes), "red").ok).toBe(false);
	});

	test("an empty expected path list is refused", () => {
		const verdict = evaluateGate(result({ expectedTestPaths: [] }), "red");
		expect(verdict.ok).toBe(false);
		expect(verdict.reason).toMatch(/no expected tests were given/i);
	});

	test.each([`other/${SAMPLE}`, `${SAMPLE}.bak`])(
		"output naming only %s does not prove the expected test ran",
		(printed) => {
			const run = result({
				output: `${printed} assertion failed`,
				expectedTestPaths: [SAMPLE],
			});
			expect(evaluateGate(run, "red").ok).toBe(false);
		},
	);

	test("output naming the exact path proves it ran", () => {
		const run = result({ expectedTestPaths: [SAMPLE] });
		expect(evaluateGate(run, "red").ok).toBe(true);
	});

	test.each(["./foo/bar.test.ts", "foo\\bar.test.ts"])(
		"the printed path %s matches foo/bar.test.ts after normalizing",
		(printed) => {
			const run = result({
				output: `${printed} assertion failed`,
				executedExpectedTests: false,
				expectedTestPaths: ["foo/bar.test.ts"],
			});
			expect(evaluateGate(run, "red").ok).toBe(true);
		},
	);
});

describe("the red gate's verdict kind", () => {
	const pytestCollection = [
		"collecting ... collected 0 items / 1 error",
		"___________________ ERROR collecting tests/test_discounts.py ___________________",
		"E   ImportError: cannot import name 'DiscountError' from 'ledgerlite'",
		"!!!!!!!!!!!!!!!!!!!! Interrupted: 1 error during collection !!!!!!!!!!!!!!!!!!!!",
	].join("\n");
	const mavenCompile = [
		"[ERROR] COMPILATION ERROR : ",
		"[ERROR] /repo/src/test/java/com/example/library/HoldTest.java:[29,23] cannot find symbol",
		"[ERROR]   symbol:   method holdOn(java.lang.String)",
		"[INFO] BUILD FAILURE",
	].join("\n");
	const bunLoad = [
		"test/query.test.ts:",
		"",
		"# Unhandled error between tests",
		"-------------------------------",
		"SyntaxError: Export named 'matchesQuery' not found in module '/repo/src/index.ts'.",
		"-------------------------------",
		" 0 pass",
		" 1 fail",
		" 1 error",
	].join("\n");

	test.each<[string, string, number, string]>([
		["pytest collection error", pytestCollection, 2, "tests/test_discounts.py"],
		[
			"pytest collection error behind --continue-on-collection-errors",
			`${pytestCollection}\nFAILED tests/test_discounts.py::test_x - assert 1 == 2`,
			1,
			"tests/test_discounts.py",
		],
		[
			"javac compile failure",
			mavenCompile,
			1,
			"src/test/java/com/example/library/HoldTest.java",
		],
		["bun module load failure", bunLoad, 1, "test/query.test.ts"],
	])("a %s is refused as did-not-load", (_label, output, exitCode, path) => {
		const verdict = evaluateGate(
			result({ output, exitCode, expectedTestPaths: [path] }),
			"red",
		);
		expect(verdict).toMatchObject({ ok: false, kind: "did-not-load" });
		expect(verdict.reason).toMatch(/no assertion ran/);
		expect(verdict.reason).toMatch(/not-implemented/);
	});

	test("a loading test that fails an assertion is satisfied", () => {
		const output = [
			"tests/test_discounts.py::test_rejects_negative FAILED",
			"E   AssertionError: assert 0 == 5",
			"========================= 1 failed in 0.03s =========================",
		].join("\n");
		const verdict = evaluateGate(
			result({ output, expectedTestPaths: ["tests/test_discounts.py"] }),
			"red",
		);
		expect(verdict).toMatchObject({ ok: true, kind: "satisfied" });
	});

	test("a test that throws an ordinary SyntaxError from an assertion still counts", () => {
		const output = [
			"test/parse.test.ts:",
			"(fail) parse > rejects bad input",
			"error: expect(received).toThrow(SyntaxError)",
			" 0 pass",
			" 1 fail",
		].join("\n");
		const verdict = evaluateGate(
			result({ output, expectedTestPaths: ["test/parse.test.ts"] }),
			"red",
		);
		expect(verdict).toMatchObject({ ok: true, kind: "satisfied" });
	});

	test("an assertion message ending in 0 followed by a FAIL line is satisfied", () => {
		const output = [
			"FAIL tests/a.spec.luau :: x: expected 8 species, found 0",
			"FAIL tests/a.spec.luau :: y: expected non-empty roster",
		].join("\n");
		const verdict = evaluateGate(
			result({ output, expectedTestPaths: ["tests/a.spec.luau"] }),
			"red",
		);
		expect(verdict).toMatchObject({ ok: true, kind: "satisfied" });
	});

	test.each([
		"FAIL tests/a.spec.luau :: x: expected 0 fail, found 2",
		"FAIL tests/a.spec.luau :: x: expected 0 failed checks, found 3",
		"FAIL tests/a.spec.luau :: x: expected 0 failures, found 1",
		"FAIL tests/a.spec.luau :: x: expected 0 tests skipped, found 1",
	])(
		"an assertion message mentioning zero counts (%s) is still satisfied",
		(output) => {
			const verdict = evaluateGate(
				result({ output, expectedTestPaths: ["tests/a.spec.luau"] }),
				"red",
			);
			expect(verdict).toMatchObject({ ok: true, kind: "satisfied" });
		},
	);

	test.each([
		`${SAMPLE}\n0 tests`,
		`${SAMPLE}\n  0 tests`,
		`${SAMPLE}\n0 failed`,
		`${SAMPLE}\n  0 failures`,
		`${SAMPLE}:\n 0 pass\n 0 fail`,
		`${SAMPLE}:\r\n 0 pass\r\n 0 fail\r\n`,
		`${SAMPLE}:\nRan 0 tests across 1 file. [1.00ms]`,
	])("nothing-ran summary output (%j) is refused as no-assertion", (output) => {
		const verdict = evaluateGate(
			result({ output, expectedTestPaths: [SAMPLE] }),
			"red",
		);
		expect(verdict).toMatchObject({ ok: false, kind: "no-assertion" });
	});

	test.each<[string, Partial<TestGateResult>, string]>([
		["passing tests", passing, "passed-without-implementation"],
		["a timeout", { timedOut: true }, "timed-out"],
		["exit 127", { exitCode: 127 }, "unexpected-exit"],
		["an unnamed test file", { output: "assertion failed" }, "unnamed"],
		["no assertion", { output: `${SAMPLE}\n0 tests` }, "no-assertion"],
		["no expected paths", { expectedTestPaths: [] }, "no-expected-tests"],
	])("%s gets kind %s", (_label, changes, kind) => {
		const verdict = evaluateGate(
			result({ expectedTestPaths: [SAMPLE], ...changes }),
			"red",
		);
		expect(verdict).toMatchObject({ ok: false, kind });
	});

	test("the green gate's verdict carries no kind", () => {
		expect(evaluateGate(result(passing), "green")).not.toHaveProperty("kind");
		expect(evaluateGate(result(), "green")).not.toHaveProperty("kind");
	});
});

describe("naming an expected test", () => {
	const surefire = [
		"[ERROR] Tests run: 9, Failures: 9, Errors: 0, Skipped: 0, Time elapsed: 0.1 s <<< FAILURE! -- in com.example.library.CatalogTest",
		"[ERROR]   CatalogTest.findsByAuthor:63 expected: <1> but was: <0>",
	].join("\n");

	test("a JVM test file is named by its fully qualified class", () => {
		const verdict = evaluateGate(
			result({
				output: surefire,
				expectedTestPaths: [
					"src/test/java/com/example/library/CatalogTest.java",
				],
			}),
			"red",
		);
		expect(verdict.ok).toBe(true);
	});

	test("a different class in the same package does not name it", () => {
		const verdict = evaluateGate(
			result({
				output: surefire.replaceAll("CatalogTest", "LoanTest"),
				expectedTestPaths: [
					"src/test/java/com/example/library/CatalogTest.java",
				],
			}),
			"red",
		);
		expect(verdict.kind).toBe("unnamed");
	});

	const withCwd = (output: string): TestGateResult =>
		result({
			output,
			expectedTestPaths: ["tests/test_fx.py"],
			evidence: { ...recorded(), cwd: "/repo" },
		});

	test("the absolute path under the gate's cwd names a relative expected path", () => {
		expect(
			evaluateGate(withCwd("/repo/tests/test_fx.py assertion failed"), "red")
				.ok,
		).toBe(true);
	});

	test("an absolute path outside the gate's cwd does not", () => {
		expect(
			evaluateGate(withCwd("/other/tests/test_fx.py assertion failed"), "red")
				.kind,
		).toBe("unnamed");
	});
});

describe("the green gate", () => {
	test("is satisfied by a passing suite", () => {
		expect(evaluateGate(result(passing), "green").ok).toBe(true);
	});

	test("is not satisfied when the output never named the expected tests", () => {
		const run = result({
			...passing,
			output: "done",
			executedExpectedTests: false,
		});
		expect(evaluateGate(run, "green").ok).toBe(false);
	});

	test("an empty expected path list is refused", () => {
		const run = result({
			passed: true,
			exitCode: 0,
			output: "ok",
			expectedTestPaths: [],
		});
		const verdict = evaluateGate(run, "green");
		expect(verdict.ok).toBe(false);
		expect(verdict.reason).toMatch(/no expected tests were given/i);
	});
});

describe("verifyGateEvidence", () => {
	test("accepts evidence identical to the current state", () => {
		expect(verifyGateEvidence(recorded(), recorded()).ok).toBe(true);
	});

	test.each<[string, Partial<GateEvidence>]>([
		["commit", { commit: "b".repeat(40) }],
		["argv", { argv: ["bun", "test"] }],
		["cwd", { cwd: "/other" }],
		[
			"expected path set",
			{
				expectedTestPaths: ["other.test.ts"],
				testHashes: { "other.test.ts": "hash-sample" },
			},
		],
		["test hash", { testHashes: { [SAMPLE]: "hash-changed" } }],
	])("rejects a changed %s", (_label, changes) => {
		expect(verifyGateEvidence(recorded(), recorded(changes)).ok).toBe(false);
	});
});

describe("the gate summary", () => {
	const noisy = [
		...Array.from({ length: 300 }, (_, index) => `ok ${index} passes quietly`),
		"(fail) fees > rounds half up",
		"Expected: 3",
		"Received: 2",
		...Array.from(
			{ length: 300 },
			(_, index) => `ok ${index + 300} passes quietly`,
		),
		" 599 pass",
		" 1 fail",
	].join("\n");

	test("a failing run keeps the failure lines and the end of the run, marking the gaps", () => {
		const excerpt = outputExcerpt(noisy, false);
		expect(excerpt).toContain("(fail) fees > rounds half up");
		expect(excerpt).toContain("Expected: 3");
		expect(excerpt).toContain("Received: 2");
		expect(excerpt.slice(-2)).toEqual([" 599 pass", " 1 fail"]);
		expect(excerpt).toContain("…");
		expect(excerpt.length).toBeLessThan(30);
	});

	test("a passing run keeps only its last lines, and long lines are cut", () => {
		expect(outputExcerpt(noisy, true)).toEqual([
			"ok 597 passes quietly",
			"ok 598 passes quietly",
			"ok 599 passes quietly",
			" 599 pass",
			" 1 fail",
		]);
		const [line] = outputExcerpt("x".repeat(1000), true);
		expect(line).toHaveLength(301);
	});

	test("the summary names the report file and keeps the verdict", () => {
		const report = {
			...result({ output: noisy }),
			evaluation: { ok: true, reason: "RED GATE PASSED" },
		};
		expect(gateSummary(report, "/r/red-gate-abc.json")).toMatchObject({
			reportPath: "/r/red-gate-abc.json",
			evaluation: { ok: true },
			exitCode: 1,
			outputChars: noisy.length,
		});
	});
});

test("with --out the full report goes to the file and only the summary is printed", async () => {
	const root = await mkdtemp(join(tmpdir(), "test-gate-out-"));
	try {
		const body = "test('sample', () => { throw new Error('red'); });\n";
		await writeFile(join(root, SAMPLE), body);
		for (const argv of [
			["git", "init", "-q"],
			["git", "add", SAMPLE],
			[
				"git",
				"-c",
				"user.name=Gate Test",
				"-c",
				"user.email=gate@example.test",
				"commit",
				"-q",
				"-m",
				"red test",
			],
		]) {
			expect(
				Bun.spawnSync(argv, { cwd: root, env: { ...process.env } }).exitCode,
			).toBe(0);
		}
		const command = join(root, "red-command.json");
		await writeFile(
			command,
			JSON.stringify({
				argv: printAndExit(`${join(root, SAMPLE)} (fail) assertion failed`, 1),
				cwd: root,
				expectedTestPaths: [join(root, SAMPLE)],
			}),
		);
		const out = join(root, "red-gate-abc.json");
		const child = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "test-gate.ts"),
				command,
				"red",
				"--out",
				out,
			],
			{ stdout: "pipe", stderr: "pipe", env: { ...process.env } },
		);
		const [stdout, code] = await Promise.all([
			new Response(child.stdout).text(),
			child.exited,
		]);
		expect(code).toBe(0);
		const summary = JSON.parse(stdout);
		expect(summary).toMatchObject({
			reportPath: out,
			evaluation: { ok: true },
		});
		expect(summary).not.toHaveProperty("output");
		const saved = JSON.parse(await Bun.file(out).text());
		expect(saved.evaluation.ok).toBe(true);
		expect(saved.output).toContain("assertion failed");
		expect(saved).toHaveProperty("evidence");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("runTestGate and --out scrub Maven debug env dumps, tokens, and secret env vars", async () => {
	const root = await mkdtemp(join(tmpdir(), "test-gate-scrub-"));
	const jfrogTok = `cmVmdG${"tu"}OjAxOjE3OTg3NjE2MDA6A1b2C3d4E5f6G7h8I9j0`;
	const gitlabTok = `glpat${"-"}AbCdEfGhIjKlMnOpQrStUvWxYz01234567890123456.01.171vwbyyi`;
	const jiraTok = `ATATT${"3x"}FfGF0AbCdEf0123456789_-=xyz987654321`;
	const customSecret = "opaque-bench-credential-44556677";
	try {
		const body = "test('sample', () => { throw new Error('red'); });\n";
		await writeFile(join(root, SAMPLE), body);
		for (const argv of [
			["git", "init", "-q"],
			["git", "add", SAMPLE],
			[
				"git",
				"-c",
				"user.name=Gate Test",
				"-c",
				"user.email=gate@example.test",
				"commit",
				"-q",
				"-m",
				"red test",
			],
		]) {
			expect(
				Bun.spawnSync(argv, { cwd: root, env: { ...process.env } }).exitCode,
			).toBe(0);
		}
		const emitScript = join(root, "emit-leaks.ts");
		await writeFile(
			emitScript,
			[
				`console.log(${JSON.stringify(`[DEBUG] env.IG_MAVEN_READ_TOKEN: ${jfrogTok}`)});`,
				`console.log(${JSON.stringify(`[DEBUG] env.GITLAB_TOKEN: ${gitlabTok}`)});`,
				`console.log(${JSON.stringify(`[DEBUG] env.JIRA_API_TOKEN: ${jiraTok}`)});`,
				'console.log("[DEBUG] env.JIRA_EMAIL: dev@example.internal");',
				"console.error(`stderr error: custom=${process.env.CUSTOM_VENDOR_TOKEN}`);",
				`console.log(${JSON.stringify(`${join(root, SAMPLE)} (fail) assertion failed`)});`,
				"process.exit(1);",
			].join("\n"),
		);
		const command = join(root, "red-command.json");
		await writeFile(
			command,
			JSON.stringify({
				argv: ["bun", emitScript, `-Dtoken=${jfrogTok}`],
				cwd: root,
				expectedTestPaths: [join(root, SAMPLE)],
			}),
		);
		const out = join(root, "red-gate-scrub.json");
		const child = Bun.spawn(
			[
				"bun",
				join(import.meta.dir, "test-gate.ts"),
				command,
				"red",
				"--out",
				out,
			],
			{
				stdout: "pipe",
				stderr: "pipe",
				env: { ...process.env, CUSTOM_VENDOR_TOKEN: customSecret },
			},
		);
		const [stdout, code] = await Promise.all([
			new Response(child.stdout).text(),
			child.exited,
		]);
		expect(code).toBe(0);
		const savedText = await Bun.file(out).text();
		for (const leaked of [
			jfrogTok,
			gitlabTok,
			"171vwbyyi",
			jiraTok,
			"dev@example.internal",
			customSecret,
		]) {
			expect(savedText).not.toContain(leaked);
			expect(stdout).not.toContain(leaked);
		}
		const saved = JSON.parse(savedText);
		expect(saved.evaluation.ok).toBe(true);
		expect(saved.output).toContain(
			"[DEBUG] env.IG_MAVEN_READ_TOKEN: [REDACTED]",
		);
		expect(saved.output).toContain("assertion failed");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
