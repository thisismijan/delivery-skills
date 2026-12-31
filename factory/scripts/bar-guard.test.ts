import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	BAR_GUARD_INVOCATION,
	type BarGuardReport,
	checkBarGuard,
	parseBarExemptions,
} from "./bar-guard";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const SCRIPT = join(import.meta.dir, "bar-guard.ts");

function git(cwd: string, ...args: string[]): string {
	const proc = Bun.spawnSync(
		[
			"git",
			"-c",
			"user.name=tester",
			"-c",
			"user.email=tester@example.invalid",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{ cwd, stdout: "pipe", stderr: "pipe" },
	);
	if (proc.exitCode !== 0) {
		throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString()}`);
	}
	return proc.stdout.toString().trim();
}

function write(root: string, relPath: string, content: string): void {
	const full = join(root, relPath);
	mkdirSync(dirname(full), { recursive: true });
	writeFileSync(full, content);
}

function runCli(args: string[], cwd?: string) {
	const proc = Bun.spawnSync([process.execPath, SCRIPT, ...args], {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
	});
	return {
		exitCode: proc.exitCode,
		stdout: proc.stdout.toString(),
		stderr: proc.stderr.toString(),
	};
}

function initRepo(files: Record<string, string>): string {
	const root = mkdtempSync(join(tmpdir(), "bar-guard-"));
	dirs.push(root);
	git(root, "init", "-q", "-b", "main");
	for (const [path, body] of Object.entries(files)) write(root, path, body);
	git(root, "add", ".");
	git(root, "commit", "-qm", "base");
	return root;
}

describe("parseBarExemptions", () => {
	test("returns empty list when no Bar exemptions section is present", () => {
		expect(
			parseBarExemptions("# Design\n\n## Architecture\n\nDetails.\n"),
		).toEqual([]);
	});

	test("parses valid exemptions under ### Bar exemptions", () => {
		const md = [
			"# Design",
			"",
			"## Architecture",
			"",
			"### Bar exemptions",
			"",
			"- deleted-test tests/legacy.test.ts: replaces retired endpoint",
			"- suppression src/interop.ts: upstream types omit overload",
			"",
			"## Test Seams",
			"- ignored bullet outside section",
		].join("\n");
		expect(parseBarExemptions(md)).toEqual([
			{
				kind: "deleted-test",
				path: "tests/legacy.test.ts",
				reason: "replaces retired endpoint",
			},
			{
				kind: "suppression",
				path: "src/interop.ts",
				reason: "upstream types omit overload",
			},
		]);
	});

	test("fails closed on malformed exemption entries", () => {
		const malformed = [
			"### Bar exemptions\n\n- deleted-test tests/legacy.test.ts:\n",
			"### Bar exemptions\n\n- deleted-test tests/legacy.test.ts\n",
			"### Bar exemptions\n\n- made-up-kind tests/legacy.test.ts: reason\n",
			"### Bar exemptions\n\n- deleted-test /etc/passwd: reason\n",
			"### Bar exemptions\n\n- deleted-test ../escape.test.ts: reason\n",
			"### Bar exemptions\n\nPlain prose instead of bullet\n",
		];
		for (const doc of malformed) {
			expect(() => parseBarExemptions(doc)).toThrow();
		}
	});
});

describe("checkBarGuard & CLI", () => {
	test("exits 0 on a clean diff and writes structured JSON report", async () => {
		const root = initRepo({
			"src/orders.ts":
				"export const total = (a: number, b: number) => a + b;\n",
			"src/orders.test.ts":
				'import { expect, test } from "bun:test";\ntest("adds", () => {\n  expect(1 + 2).toBe(3);\n});\n',
		});
		git(root, "checkout", "-q", "-b", "feat-clean");
		const changeDir = "openspec/changes/feat-clean";
		write(root, `${changeDir}/design.md`, "# Design\n\nNo exemptions.\n");
		git(root, "add", ".");
		git(root, "commit", "-qm", "docs(openspec): draft feat-clean");

		write(
			root,
			"src/orders.ts",
			"export const total = (a: number, b: number) => a + b;\nexport const double = (n: number) => n * 2;\n",
		);
		write(
			root,
			"src/orders.test.ts",
			'import { expect, test } from "bun:test";\ntest("adds", () => {\n  expect(1 + 2).toBe(3);\n  expect(2 * 2).toBe(4);\n});\n',
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "feat: add double with test");

		const outFile = join(root, ".review/feat-clean/bar-guard.json");
		const res = runCli([root, changeDir, "main", "HEAD", "--out", outFile]);
		expect(res.exitCode, res.stderr).toBe(0);
		const report = JSON.parse(readFileSync(outFile, "utf8")) as BarGuardReport;
		expect(report.ok).toBe(true);
		expect(report.undeclared).toEqual([]);
		expect(report.matchedExemptions).toEqual([]);
		expect(report.rejectedExemptions).toEqual([]);
	});

	test("exits 0 when refactoring assertions in place across languages", async () => {
		const root = initRepo({
			"src/orders.test.ts": "expect(total).toBe(3);\n",
			"tests/test_orders.py": "def test_total():\n    assert total == 3\n",
			"src/test/java/OrderTest.java":
				"class OrderTest {\n  void t() { assertEquals(3, total); }\n}\n",
			"pkg/orders/orders_test.go":
				'package orders\nfunc TestTotal(t *testing.T) {\n  t.Fatal("boom")\n}\n',
		});
		git(root, "checkout", "-q", "-b", "refactor-tests");
		const changeDir = "openspec/changes/refactor-tests";
		write(root, `${changeDir}/design.md`, "# Design\n");
		git(root, "add", ".");
		git(root, "commit", "-qm", "docs(openspec): draft refactor-tests");

		write(root, "src/orders.test.ts", "expect(total).toEqual(3);\n");
		write(
			root,
			"tests/test_orders.py",
			"def test_total():\n    assert total == 3\n    assert total > 0\n",
		);
		write(
			root,
			"src/test/java/OrderTest.java",
			"class OrderTest {\n  void t() { assertThat(total).isEqualTo(3); }\n}\n",
		);
		write(
			root,
			"pkg/orders/orders_test.go",
			"package orders\nfunc TestTotal(t *testing.T) {\n  require.Equal(t, 3, total)\n}\n",
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "test: refactor assertions in place");

		const report = await checkBarGuard({
			repoRoot: root,
			changeDir,
			base: "main",
			head: "HEAD",
		});
		expect(report.ok).toBe(true);
		expect(report.undeclared).toEqual([]);
	});

	for (const langCase of [
		{
			name: "Java assertEquals",
			path: "src/test/java/OrderTest.java",
			before:
				"class OrderTest {\n  void t() {\n    assertEquals(3, total);\n    assertThrows(IllegalArgumentException.class, () -> parse(null));\n  }\n}\n",
			after:
				"class OrderTest {\n  void t() {\n    assertEquals(3, total);\n  }\n}\n",
		},
		{
			name: "Python assert",
			path: "tests/test_orders.py",
			before:
				"def test_total():\n    assert total == 3\n    assert count == 2\n",
			after: "def test_total():\n    assert total == 3\n",
		},
		{
			name: "Go t.Fatal",
			path: "pkg/orders/orders_test.go",
			before:
				"package orders\nfunc TestTotal(t *testing.T) {\n  if err != nil { t.Fatal(err) }\n}\n",
			after: "package orders\nfunc TestTotal(t *testing.T) {\n  _ = err\n}\n",
		},
		{
			name: "TypeScript expect(",
			path: "src/orders.test.ts",
			before: "expect(total).toBe(3);\nexpect(items).toHaveLength(2);\n",
			after: "expect(total).toBe(3);\n",
		},
	]) {
		test(`exits 3 on undeclared removed-assertions (${langCase.name})`, () => {
			const root = initRepo({ [langCase.path]: langCase.before });
			git(root, "checkout", "-q", "-b", "drop-assertion");
			const changeDir = "openspec/changes/drop-assertion";
			write(root, `${changeDir}/design.md`, "# Design\n");
			git(root, "add", ".");
			git(root, "commit", "-qm", "docs(openspec): draft");

			write(root, langCase.path, langCase.after);
			git(root, "add", ".");
			git(root, "commit", "-qm", "fix: drop assertion");

			const outFile = join(root, ".review/bar-guard.json");
			const res = runCli([root, changeDir, "main", "HEAD", "--out", outFile]);
			expect(res.exitCode).toBe(3);
			const report = JSON.parse(
				readFileSync(outFile, "utf8"),
			) as BarGuardReport;
			expect(report.ok).toBe(false);
			expect(report.undeclared).toEqual([
				expect.objectContaining({
					kind: "removed-assertions",
					path: langCase.path,
				}),
			]);
			expect(report.remedy).toBeTruthy();
		});
	}

	test("exits 3 on undeclared deleted-test, skipped-test, and suppression", () => {
		const root = initRepo({
			"tests/legacy.test.ts": "expect(1).toBe(1);\n",
			"src/app.test.ts": "test('ok', () => { expect(1).toBe(1); });\n",
			"src/app.ts": "export const x: number = 1;\n",
		});
		git(root, "checkout", "-q", "-b", "lowered-bar");
		const changeDir = "openspec/changes/lowered-bar";
		write(root, `${changeDir}/design.md`, "# Design\n");
		git(root, "add", ".");
		git(root, "commit", "-qm", "docs(openspec): draft");

		unlinkSync(join(root, "tests/legacy.test.ts"));
		const skipMarker = ["test", "skip"].join(".");
		const suppressMarker = ["@", "ts-ignore"].join("");
		write(
			root,
			"src/app.test.ts",
			`${skipMarker}('ok', () => { expect(1).toBe(1); });\n`,
		);
		write(
			root,
			"src/app.ts",
			`// ${suppressMarker}\nexport const x: number = 1;\n`,
		);
		git(root, "add", "-A");
		git(root, "commit", "-qm", "feat: weaken bar");

		const outFile = join(root, ".review/bar-guard.json");
		const res = runCli([root, changeDir, "main", "HEAD", "--out", outFile]);
		expect(res.exitCode).toBe(3);
		const report = JSON.parse(readFileSync(outFile, "utf8")) as BarGuardReport;
		expect(report.undeclared.map((h) => h.kind).sort()).toEqual([
			"deleted-test",
			"skipped-test",
			"suppression",
		]);
	});

	test("exits 0 and records matched exemption when pre-declared in spec commit design.md", () => {
		const root = initRepo({
			"tests/legacy.test.ts": "expect(1).toBe(1);\n",
			"src/app.ts": "export const v = 1;\n",
		});
		git(root, "checkout", "-q", "-b", "retire-endpoint");
		const changeDir = "openspec/changes/retire-endpoint";
		write(
			root,
			`${changeDir}/design.md`,
			[
				"# Design",
				"",
				"### Bar exemptions",
				"",
				"- deleted-test tests/legacy.test.ts: replaces retired endpoint",
				"",
			].join("\n"),
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "docs(openspec): draft retire-endpoint");

		unlinkSync(join(root, "tests/legacy.test.ts"));
		write(root, "src/app.ts", "export const v = 2;\n");
		git(root, "add", "-A");
		git(root, "commit", "-qm", "feat: retire legacy endpoint");

		const outFile = join(root, ".review/bar-guard.json");
		const res = runCli([root, changeDir, "main", "HEAD", "--out", outFile]);
		expect(res.exitCode, res.stderr).toBe(0);
		const report = JSON.parse(readFileSync(outFile, "utf8")) as BarGuardReport;
		expect(report.ok).toBe(true);
		expect(report.undeclared).toEqual([]);
		expect(report.rejectedExemptions).toEqual([]);
		expect(report.matchedExemptions).toEqual([
			{
				hit: {
					kind: "deleted-test",
					path: "tests/legacy.test.ts",
					detail: "test file deleted",
				},
				exemption: {
					kind: "deleted-test",
					path: "tests/legacy.test.ts",
					reason: "replaces retired endpoint",
				},
			},
		]);
	});

	test("exits 0 when pre-declared exemption already existed on default branch", () => {
		const changeDir = "openspec/changes/retire-on-main";
		const root = initRepo({
			"tests/legacy.test.ts": "expect(1).toBe(1);\n",
			[`${changeDir}/design.md`]: [
				"# Design",
				"",
				"### Bar exemptions",
				"",
				"- deleted-test tests/legacy.test.ts: replaces retired endpoint",
				"",
			].join("\n"),
		});
		git(root, "checkout", "-q", "-b", "retire-on-main");
		unlinkSync(join(root, "tests/legacy.test.ts"));
		git(root, "add", "-A");
		git(root, "commit", "-qm", "feat: delete retired test");

		const res = runCli([root, changeDir, "main", "HEAD"]);
		expect(res.exitCode, res.stderr).toBe(0);
		const report = JSON.parse(res.stdout) as BarGuardReport;
		expect(report.ok).toBe(true);
		expect(report.matchedExemptions).toHaveLength(1);
	});

	test("refuses implementer self-exemption added in implementation commit (exit 3)", () => {
		const root = initRepo({
			"src/orders.test.ts":
				"expect(total).toBe(3);\nexpect(items).toHaveLength(2);\n",
		});
		git(root, "checkout", "-q", "-b", "self-exempt");
		const changeDir = "openspec/changes/self-exempt";
		write(root, `${changeDir}/design.md`, "# Design\n\n## Architecture\n");
		git(root, "add", ".");
		git(root, "commit", "-qm", "docs(openspec): draft self-exempt");

		// Implementer deletes an assertion AND tries to add an exemption in design.md
		write(root, "src/orders.test.ts", "expect(total).toBe(3);\n");
		write(
			root,
			`${changeDir}/design.md`,
			[
				"# Design",
				"",
				"## Architecture",
				"",
				"### Bar exemptions",
				"",
				"- removed-assertions src/orders.test.ts: simplified test",
				"",
			].join("\n"),
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "feat: implement and self-exempt");

		const outFile = join(root, ".review/bar-guard.json");
		const res = runCli([root, changeDir, "main", "HEAD", "--out", outFile]);
		expect(res.exitCode).toBe(3);
		const report = JSON.parse(readFileSync(outFile, "utf8")) as BarGuardReport;
		expect(report.ok).toBe(false);
		expect(report.matchedExemptions).toEqual([]);
		expect(report.undeclared).toEqual([
			expect.objectContaining({
				kind: "removed-assertions",
				path: "src/orders.test.ts",
			}),
		]);
		expect(report.rejectedExemptions).toEqual([
			{
				kind: "removed-assertions",
				path: "src/orders.test.ts",
				reason: "simplified test",
			},
		]);
	});

	test("refuses implementer self-exemption added in a follow-up docs commit after build began (exit 3)", () => {
		const root = initRepo({
			"src/orders.test.ts":
				"expect(total).toBe(3);\nexpect(items).toHaveLength(2);\n",
		});
		git(root, "checkout", "-q", "-b", "followup-exempt");
		const changeDir = "openspec/changes/followup-exempt";
		write(root, `${changeDir}/design.md`, "# Design\n");
		git(root, "add", ".");
		git(root, "commit", "-qm", "docs(openspec): draft followup-exempt");

		write(root, "src/orders.test.ts", "expect(total).toBe(3);\n");
		git(root, "add", ".");
		git(root, "commit", "-qm", "feat: drop assertion");

		write(
			root,
			`${changeDir}/design.md`,
			"# Design\n\n### Bar exemptions\n\n- removed-assertions src/orders.test.ts: sneaky\n",
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "docs: try to add exemption later");

		const res = runCli([root, changeDir, "main", "HEAD"]);
		expect(res.exitCode).toBe(3);
		const report = JSON.parse(res.stdout) as BarGuardReport;
		expect(report.ok).toBe(false);
		expect(report.rejectedExemptions).toHaveLength(1);
		expect(report.undeclared).toHaveLength(1);
	});

	test("refuses self-exemption when spec design.md already existed on default branch without it", () => {
		const changeDir = "openspec/changes/on-main-spec";
		const root = initRepo({
			"src/orders.test.ts":
				"expect(total).toBe(3);\nexpect(items).toHaveLength(2);\n",
			[`${changeDir}/design.md`]: "# Design\n",
		});
		git(root, "checkout", "-q", "-b", "on-main-spec");
		write(
			root,
			`${changeDir}/design.md`,
			"# Design\n\n### Bar exemptions\n\n- removed-assertions src/orders.test.ts: self-exempt\n",
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "docs: sneak exemption before code");

		write(root, "src/orders.test.ts", "expect(total).toBe(3);\n");
		git(root, "add", ".");
		git(root, "commit", "-qm", "feat: drop assertion");

		const res = runCli([root, changeDir, "main", "HEAD"]);
		expect(res.exitCode).toBe(3);
		const report = JSON.parse(res.stdout) as BarGuardReport;
		expect(report.ok).toBe(false);
		expect(report.rejectedExemptions).toHaveLength(1);
	});

	test("exits 1 on malformed exemption, missing design.md, or unreadable git ref", () => {
		const root = initRepo({ "src/a.ts": "export const a = 1;\n" });
		git(root, "checkout", "-q", "-b", "bad-spec");
		const changeDir = "openspec/changes/bad-spec";
		write(
			root,
			`${changeDir}/design.md`,
			"# Design\n\n### Bar exemptions\n\n- deleted-test tests/a.test.ts:\n",
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "docs: bad exemption");

		expect(runCli([root, changeDir, "main", "HEAD"]).exitCode).toBe(1);
		expect(
			runCli([root, "openspec/changes/missing", "main", "HEAD"]).exitCode,
		).toBe(1);
		expect(runCli([root, changeDir, "no-such-ref", "HEAD"]).exitCode).toBe(1);
		expect(runCli([root]).exitCode).toBe(2);
	});

	test("supports --no-exemptions mode without design.md for fast-track quick workflow", () => {
		const root = initRepo({
			"src/calc.ts": "export const inc = (n: number) => n + 1;\n",
			"src/calc.test.ts":
				'import { expect, test } from "bun:test";\ntest("inc", () => { expect(1 + 1).toBe(2); });\n',
		});
		git(root, "checkout", "-q", "-b", "quick-bar-check");
		write(
			root,
			"src/calc.ts",
			"export const inc = (n: number) => n + 1;\nexport const dec = (n: number) => n - 1;\n",
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "feat: add dec");

		const cleanOut = join(root, ".review/quick-bar/bar-guard.json");
		const clean = runCli([
			root,
			"--no-exemptions",
			"main",
			"HEAD",
			"--out",
			cleanOut,
		]);
		expect(clean.exitCode, clean.stderr).toBe(0);
		expect(
			(JSON.parse(readFileSync(cleanOut, "utf8")) as BarGuardReport).ok,
		).toBe(true);

		const skipMarker = ["test", "skip"].join(".");
		write(
			root,
			"src/calc.test.ts",
			`import { expect, test } from "bun:test";\n${skipMarker}("inc", () => { expect(1 + 1).toBe(2); });\n`,
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "test: skip inc");

		const failed = runCli([root, "--no-exemptions", "main", "HEAD"]);
		expect(failed.exitCode).toBe(3);
		const report = JSON.parse(failed.stdout) as BarGuardReport;
		expect(report.ok).toBe(false);
		expect(report.undeclared.map((h) => h.kind)).toEqual(["skipped-test"]);
	});
});

describe("execute workflow contract for bar-guard", () => {
	test("execute Step 9, execution-edge-cases, and holdout-before-publish wire bar-guard.ts", () => {
		const packRoot = join(import.meta.dir, "..", "..");
		const execute = readFileSync(
			join(packRoot, "skills/execute/SKILL.md"),
			"utf8",
		);
		const edgeCases = readFileSync(
			join(packRoot, "skills/execute/reference/execution-edge-cases.md"),
			"utf8",
		);
		const fixture = JSON.parse(
			readFileSync(
				join(
					import.meta.dir,
					"trajectory-fixtures/holdout-before-publish.json",
				),
				"utf8",
			),
		) as { steps: Array<{ script: string; args?: string }> };

		expect(BAR_GUARD_INVOCATION).toBe(
			"scripts/bar-guard.ts <repoRoot> <changeDir> <base> <head> [--out <report.json>]",
		);
		const barGuardAt = execute.indexOf('scripts/bar-guard.ts"');
		const holdoutAt = execute.indexOf("10. **Holdout review");
		expect(barGuardAt).toBeGreaterThan(-1);
		expect(holdoutAt).toBeGreaterThan(barGuardAt);
		expect(execute).toContain(
			'scripts/bar-guard.ts" <repoRoot> <changeDir> <default-branch> HEAD --out "<reviewDir>/bar-guard.json"',
		);
		expect(execute.replace(/\s+/g, " ")).toContain(
			"read **Lowered-bar guard failure** in `reference/execution-edge-cases.md`",
		);

		expect(edgeCases).toContain("## Lowered-bar guard failure");
		expect(edgeCases).toContain("maxFixAttempts");
		expect(edgeCases).toContain("bar-guard.json");
		expect(edgeCases).toContain("### Bar exemptions");

		const scripts = fixture.steps.map((s) => s.script);
		expect(scripts.indexOf("bar-guard.ts")).toBeGreaterThanOrEqual(0);
		expect(scripts.indexOf("bar-guard.ts")).toBeLessThan(
			scripts.indexOf("review-route.ts"),
		);
	});
});

describe("comment-smell bar kind", () => {
	const changeDir = "openspec/changes/smelly";
	const smellyLine = "// workaround for the parser";

	function commitSmell(root: string, body: string): void {
		write(root, "src/app.ts", body);
		git(root, "add", "-A");
		git(root, "commit", "-qm", "feat: change app");
	}

	function designWith(exemptions: string[]): string {
		return ["# Design", "", "### Bar exemptions", "", ...exemptions, ""].join(
			"\n",
		);
	}

	test("parseBarExemptions accepts a comment-smell entry", () => {
		expect(
			parseBarExemptions(
				designWith(["- comment-smell src/app.ts: vendor quirk pinned by test"]),
			),
		).toEqual([
			{
				kind: "comment-smell",
				path: "src/app.ts",
				reason: "vendor quirk pinned by test",
			},
		]);
	});

	test("parseBarExemptions still rejects an empty comment-smell reason", () => {
		expect(() =>
			parseBarExemptions(designWith(["- comment-smell src/app.ts:"])),
		).toThrow(/empty reason|malformed/);
	});

	test("exits 3 on an undeclared comment smell and carries its classification", () => {
		const root = initRepo({ "src/app.ts": "export const v = 1;\n" });
		git(root, "checkout", "-q", "-b", "smelly");
		write(root, `${changeDir}/design.md`, "# Design\n");
		git(root, "add", ".");
		git(root, "commit", "-qm", "docs(openspec): draft");
		commitSmell(root, `${smellyLine}\nexport const v = 2;\n`);

		const outFile = join(root, ".review/bar-guard.json");
		const res = runCli([root, changeDir, "main", "HEAD", "--out", outFile]);
		expect(res.exitCode).toBe(3);
		const report = JSON.parse(readFileSync(outFile, "utf8")) as BarGuardReport;
		expect(report.ok).toBe(false);
		expect(report.undeclared).toEqual([
			expect.objectContaining({
				kind: "comment-smell",
				path: "src/app.ts",
				commentConstraintKind: "internal-surprise",
				encodingHint: "test",
			}),
		]);
		expect(report.remedy).toMatch(/comment smell/);
	});

	test("exits 0 when the comment smell has an approved exemption", () => {
		const root = initRepo({ "src/app.ts": "export const v = 1;\n" });
		git(root, "checkout", "-q", "-b", "smelly");
		write(
			root,
			`${changeDir}/design.md`,
			designWith([
				"- comment-smell src/app.ts: vendor quirk, pinned by a test",
			]),
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "docs(openspec): draft");
		commitSmell(root, `${smellyLine}\nexport const v = 2;\n`);

		const res = runCli([root, changeDir, "main", "HEAD"]);
		expect(res.exitCode, res.stderr).toBe(0);
		const report = JSON.parse(res.stdout) as BarGuardReport;
		expect(report.ok).toBe(true);
		expect(report.undeclared).toEqual([]);
		expect(report.matchedExemptions).toHaveLength(1);
		expect(report.matchedExemptions[0]?.exemption).toEqual({
			kind: "comment-smell",
			path: "src/app.ts",
			reason: "vendor quirk, pinned by a test",
		});
	});

	test("an exemption for one path does not cover a smell in another path", () => {
		const root = initRepo({
			"src/app.ts": "export const v = 1;\n",
			"src/other.ts": "export const w = 1;\n",
		});
		git(root, "checkout", "-q", "-b", "smelly");
		write(
			root,
			`${changeDir}/design.md`,
			designWith(["- comment-smell src/app.ts: pinned by a test"]),
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "docs(openspec): draft");
		write(root, "src/other.ts", `${smellyLine}\nexport const w = 2;\n`);
		git(root, "add", "-A");
		git(root, "commit", "-qm", "feat: change other");

		const res = runCli([root, changeDir, "main", "HEAD"]);
		expect(res.exitCode).toBe(3);
		const report = JSON.parse(res.stdout) as BarGuardReport;
		expect(report.undeclared.map((hit) => hit.path)).toEqual(["src/other.ts"]);
	});

	test("refuses a comment-smell exemption added during implementation", () => {
		const root = initRepo({ "src/app.ts": "export const v = 1;\n" });
		git(root, "checkout", "-q", "-b", "smelly");
		write(root, `${changeDir}/design.md`, "# Design\n");
		git(root, "add", ".");
		git(root, "commit", "-qm", "docs(openspec): draft");
		write(
			root,
			`${changeDir}/design.md`,
			designWith(["- comment-smell src/app.ts: self-exempt"]),
		);
		commitSmell(root, `${smellyLine}\nexport const v = 2;\n`);

		const res = runCli([root, changeDir, "main", "HEAD"]);
		expect(res.exitCode).toBe(3);
		const report = JSON.parse(res.stdout) as BarGuardReport;
		expect(report.matchedExemptions).toEqual([]);
		expect(report.rejectedExemptions).toEqual([
			{
				kind: "comment-smell",
				path: "src/app.ts",
				reason: "self-exempt",
			},
		]);
		expect(report.undeclared).toHaveLength(1);
	});

	test("does not flag a smelly comment that already existed on the base", () => {
		const root = initRepo({
			"src/app.ts": `${smellyLine}\nexport const v = 1;\n`,
		});
		git(root, "checkout", "-q", "-b", "smelly");
		write(root, `${changeDir}/design.md`, "# Design\n");
		git(root, "add", ".");
		git(root, "commit", "-qm", "docs(openspec): draft");
		commitSmell(root, `${smellyLine}\nexport const v = 2;\n`);

		const res = runCli([root, changeDir, "main", "HEAD"]);
		expect(res.exitCode, res.stderr).toBe(0);
		const report = JSON.parse(res.stdout) as BarGuardReport;
		expect(report.hits).toEqual([]);
	});

	test("passes with --no-exemptions when added comments carry no smell", () => {
		const root = initRepo({ "src/app.ts": "export const v = 1;\n" });
		git(root, "checkout", "-q", "-b", "clean");
		commitSmell(root, "// rounds half up\nexport const v = 2;\n");

		const res = runCli([root, "--no-exemptions", "main", "HEAD"]);
		expect(res.exitCode, res.stderr).toBe(0);
	});
});
