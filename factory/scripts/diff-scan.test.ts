import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Surface, parseUnifiedDiff, scanDiff } from "./diff-scan";

interface Change {
	path: string;
	added?: string[];
	removed?: string[];
	status?: "added" | "deleted" | "modified";
}

function diffOf(...changes: Change[]): string {
	return changes
		.map(({ path, added = [], removed = [], status = "modified" }) => {
			const header = [`diff --git a/${path} b/${path}`];
			if (status === "added") header.push("new file mode 100644");
			if (status === "deleted") header.push("deleted file mode 100644");
			header.push("index 1111111..2222222");
			header.push(status === "added" ? "--- /dev/null" : `--- a/${path}`);
			header.push(status === "deleted" ? "+++ /dev/null" : `+++ b/${path}`);
			header.push(`@@ -1,${removed.length} +1,${added.length} @@`);
			return [
				...header,
				...removed.map((line) => `-${line}`),
				...added.map((line) => `+${line}`),
			].join("\n");
		})
		.join("\n");
}

function kinds(diff: string): string[] {
	return scanDiff(diff).loweredBar.map((hit) => hit.kind);
}

describe("parseUnifiedDiff", () => {
	test("reads status, path, and changed lines", () => {
		const files = parseUnifiedDiff(
			diffOf(
				{ path: "src/a.ts", added: ["x"], removed: ["y"] },
				{ path: "src/gone.ts", removed: ["z"], status: "deleted" },
				{ path: "src/new.ts", added: ["n"], status: "added" },
			),
		);
		expect(files.map((file) => [file.path, file.status])).toEqual([
			["src/a.ts", "modified"],
			["src/gone.ts", "deleted"],
			["src/new.ts", "added"],
		]);
		expect(files[0]?.added).toEqual(["x"]);
		expect(files[0]?.removed).toEqual(["y"]);
	});

	test("keeps the new path of a rename and marks binaries", () => {
		const files = parseUnifiedDiff(
			[
				"diff --git a/old/name.ts b/new/name.ts",
				"similarity index 100%",
				"rename from old/name.ts",
				"rename to new/name.ts",
				"diff --git a/img/logo.png b/img/logo.png",
				"Binary files a/img/logo.png and b/img/logo.png differ",
			].join("\n"),
		);
		expect(files).toEqual([
			{
				path: "new/name.ts",
				status: "renamed",
				binary: false,
				added: [],
				removed: [],
				addedRuns: [],
			},
			{
				path: "img/logo.png",
				status: "modified",
				binary: true,
				added: [],
				removed: [],
				addedRuns: [],
			},
		]);
	});

	test("groups added lines into runs that context lines and hunks end", () => {
		const [file] = parseUnifiedDiff(
			[
				"diff --git a/a.ts b/a.ts",
				"--- a/a.ts",
				"+++ b/a.ts",
				"@@ -1,5 +1,7 @@",
				"+one",
				"-gone",
				"+two",
				" kept",
				"+three",
				"@@ -20,2 +22,3 @@",
				"+four",
			].join("\n"),
		);
		expect(file?.addedRuns).toEqual([["one", "two"], ["three"], ["four"]]);
		expect(file?.added).toEqual(["one", "two", "three", "four"]);
	});

	test("refuses hunk lines with no file header", () => {
		expect(() => parseUnifiedDiff("@@ -1 +1 @@\n+x")).toThrow(
			"diff line before any file header",
		);
	});

	test("refuses an unreadable hunk line", () => {
		expect(() =>
			parseUnifiedDiff("diff --git a/x b/x\n@@ -1 +1 @@\n?garbage"),
		).toThrow("unreadable hunk line");
	});
});

describe("surfaces", () => {
	const cases: [Surface, Change, string][] = [
		[
			"data",
			{
				path: "db/migrations/0042_add_users.sql",
				added: ["x"],
				status: "added",
			},
			"migration path",
		],
		[
			"data",
			{ path: "src/main/resources/db/changelog/v2.xml", added: ["x"] },
			"java changelog",
		],
		[
			"data",
			{
				path: "app/models.py",
				added: ["    op.add_column('users', sa.Column('email'))"],
			},
			"alembic op",
		],
		["contract", { path: "api/openapi.yaml", added: ["x"] }, "openapi"],
		["contract", { path: "proto/orders.proto", added: ["x"] }, "proto"],
		[
			"contract",
			{ path: "src/main/java/com/x/OrderController.java", added: ["x"] },
			"java controller",
		],
		["config", { path: ".env.example", added: ["X=1"] }, "env file"],
		[
			"config",
			{ path: "src/main/resources/application-prod.yml", added: ["x"] },
			"spring config",
		],
		[
			"config",
			{ path: "src/handler.ts", added: ["const url = process.env.API_URL;"] },
			"env read",
		],
		[
			"config",
			{ path: "svc/client.py", added: ["url = os.getenv('URL')"] },
			"python env read",
		],
		["auth", { path: "src/auth/session.ts", added: ["x"] }, "auth path"],
		[
			"auth",
			{
				path: "src/main/java/com/x/Orders.java",
				added: ["@PreAuthorize(\"hasRole('ADMIN')\")"],
			},
			"spring auth",
		],
		["infra", { path: "Dockerfile", added: ["FROM node:22"] }, "dockerfile"],
		["infra", { path: ".gitlab-ci.yml", added: ["x"] }, "ci"],
		["infra", { path: "deploy/main.tf", added: ["x"] }, "terraform"],
		["dependencies", { path: "package.json", added: ["x"] }, "npm"],
		["dependencies", { path: "pyproject.toml", added: ["x"] }, "python"],
		["dependencies", { path: "service/pom.xml", added: ["x"] }, "maven"],
		["dependencies", { path: "build.gradle.kts", added: ["x"] }, "gradle"],
		[
			"crypto",
			{ path: "src/crypto/keys.ts", added: ["x"], status: "added" },
			"crypto directory",
		],
		[
			"crypto",
			{ path: "config/tls/server.pem", added: ["x"], status: "added" },
			"TLS PEM file",
		],
		[
			"crypto",
			{ path: "certs/ca.crt", added: ["x"], status: "added" },
			"certificate file",
		],
		[
			"crypto",
			{ path: "lib/kms/provider.ts", added: ["x"], status: "added" },
			"KMS path",
		],
		[
			"crypto",
			{
				path: "src/service.ts",
				added: ["const cipher = createCipheriv('aes-256-gcm', key, iv);"],
			},
			"createCipheriv line",
		],
		[
			"crypto",
			{
				path: "src/tls.ts",
				added: ["const ctx = new SSLContext();"],
			},
			"SSLContext line",
		],
		[
			"crypto",
			{
				path: "src/sign.java",
				added: ['KeyPairGenerator kpg = KeyPairGenerator.getInstance("RSA");'],
			},
			"Java KeyPairGenerator line",
		],
		[
			"crypto",
			{
				path: "src/pqc.ts",
				added: ["const kem = ML_KEM.encapsulate(publicKey);"],
			},
			"ML-KEM algorithm reference",
		],
		["user-facing", { path: "web/src/Button.tsx", added: ["x"] }, "ui"],
		["user-facing", { path: "README.md", added: ["x"] }, "docs"],
	];

	for (const [surface, change, label] of cases) {
		test(`${label} marks ${surface}`, () => {
			const scan = scanDiff(diffOf(change));
			expect(scan.surfaces).toContain(surface);
			expect(
				scan.marks.some(
					(mark) => mark.surface === surface && mark.path === change.path,
				),
			).toBe(true);
		});
	}

	test("crypto is not marked for unrelated code that mentions hash or key casually", () => {
		const scan = scanDiff(
			diffOf(
				{
					path: "src/utils/cache.ts",
					added: ["const key = 'user:' + id;", "const hash = new Map();"],
				},
				{
					path: "src/concert/details.ts",
					added: ["export const venue = 'hall';"],
				},
			),
		);
		expect(scan.surfaces).not.toContain("crypto");
	});

	test("crypto path rules match hyphenated and underscored crypto filenames", () => {
		for (const path of [
			"src/tls-config.ts",
			"src/crypto_utils.py",
			"pkg/ciphers.go",
		]) {
			const scan = scanDiff(diffOf({ path, added: ["export const ok = 1;"] }));
			expect(scan.surfaces).toContain("crypto");
		}
	});

	test("a plain source edit marks nothing", () => {
		const scan = scanDiff(
			diffOf({
				path: "src/math/add.ts",
				added: ["return a + b;"],
				removed: ["return a - b;"],
			}),
		);
		expect(scan.surfaces).toEqual([]);
		expect(scan.loweredBar).toEqual([]);
		expect(scan.oneWay).toEqual([]);
	});

	test("spec and delivery artefacts are excluded and mark nothing", () => {
		const scan = scanDiff(
			diffOf(
				{
					path: "openspec/changes/x/.openspec.yaml",
					added: ["schema: spec-driven"],
				},
				{ path: ".delivery/ledger.md", added: ["x"] },
				{ path: ".review/mr-1/abc/fanout.json", added: ["x"] },
			),
		);
		expect(scan.surfaces).toEqual([]);
		expect(scan.paths).toEqual([]);
		expect(scan.excluded).toEqual([
			"openspec/changes/x/.openspec.yaml",
			".delivery/ledger.md",
			".review/mr-1/abc/fanout.json",
		]);
	});

	test("surfaces are listed once, in a fixed order", () => {
		const scan = scanDiff(
			diffOf(
				{ path: "package.json", added: ["x"] },
				{ path: "Dockerfile", added: ["x"] },
				{ path: "db/migrations/1.sql", added: ["x"] },
				{ path: "db/migrations/2.sql", added: ["x"] },
			),
		);
		expect(scan.surfaces).toEqual(["data", "infra", "dependencies"]);
	});
});

describe("one-way signals", () => {
	test("a dropped column is one-way", () => {
		const scan = scanDiff(
			diffOf({
				path: "db/migrations/3.sql",
				added: ["ALTER TABLE users DROP COLUMN email;"],
			}),
		);
		expect(scan.oneWay).toEqual([
			{
				path: "db/migrations/3.sql",
				line: "ALTER TABLE users DROP COLUMN email;",
			},
		]);
	});

	test("truncate, delete, and alembic drops are one-way", () => {
		const scan = scanDiff(
			diffOf({
				path: "migrations/versions/4.py",
				added: [
					"TRUNCATE TABLE audit;",
					"DELETE FROM sessions;",
					"op.drop_table('legacy')",
				],
			}),
		);
		expect(scan.oneWay).toHaveLength(3);
	});

	test("a removed drop is not a one-way signal", () => {
		const scan = scanDiff(
			diffOf({ path: "db/migrations/5.sql", removed: ["DROP TABLE x;"] }),
		);
		expect(scan.oneWay).toEqual([]);
	});

	test("an added table is not one-way", () => {
		const scan = scanDiff(
			diffOf({
				path: "db/migrations/6.sql",
				added: ["CREATE TABLE x (id int);"],
			}),
		);
		expect(scan.oneWay).toEqual([]);
	});
});

describe("lowered bar", () => {
	test("a deleted test file is reported in each language", () => {
		for (const path of [
			"src/a.test.ts",
			"tests/test_orders.py",
			"src/test/java/com/x/OrderTest.java",
			"pkg/orders/orders_test.go",
		]) {
			expect([
				path,
				kinds(diffOf({ path, removed: ["x"], status: "deleted" })),
			]).toEqual([path, ["deleted-test"]]);
		}
	});

	test("a deleted source file is not a deleted test", () => {
		expect(
			kinds(diffOf({ path: "src/a.ts", removed: ["x"], status: "deleted" })),
		).toEqual([]);
	});

	const skipped: [string, string][] = [
		["src/a.test.ts", "it.skip('works', () => {})"],
		["src/a.test.ts", "describe.skip('suite', () => {})"],
		["src/a.test.ts", "xit('works', () => {})"],
		["src/a.test.ts", "test.only('works', () => {})"],
		["tests/test_a.py", "@pytest.mark.skip(reason='flaky')"],
		["tests/test_a.py", "@pytest.mark.xfail"],
		["tests/test_a.py", "@unittest.skip('later')"],
		["src/test/java/ATest.java", "@Disabled"],
		["src/test/java/ATest.java", "@Ignore"],
		["pkg/orders/orders_test.go", `${"t"}.Skip("flaky")`],
	];
	for (const [path, line] of skipped) {
		test(`skipped test: ${line}`, () => {
			expect(kinds(diffOf({ path, added: [line] }))).toEqual(["skipped-test"]);
		});
	}

	const suppressions: [string, string][] = [
		["src/a.ts", "// @ts-ignore"],
		["src/a.ts", "// @ts-expect-error"],
		["src/a.ts", "// eslint-disable-next-line no-console"],
		["src/a.ts", "// biome-ignore lint/suspicious/noExplicitAny: legacy"],
		["src/a.ts", "/* istanbul ignore next */"],
		["svc/a.py", "x = y  # type: ignore"],
		["svc/a.py", "import os  # noqa: F401"],
		["svc/a.py", "# pylint: disable=broad-except"],
		["svc/a.py", "if debug:  # pragma: no cover"],
		["svc/a.py", "subprocess.call(cmd, shell=True)  # nosec"],
		["src/main/java/A.java", '@SuppressWarnings("unchecked")'],
		["src/main/java/A.java", "int x = 1; // NOSONAR"],
		["src/a.ts", 'const key = "abc"; // gitleaks:allow'],
	];
	for (const [path, line] of suppressions) {
		test(`suppression: ${line}`, () => {
			expect(kinds(diffOf({ path, added: [line] }))).toEqual(["suppression"]);
		});
	}

	test("a removed suppression is not a hit", () => {
		expect(
			kinds(diffOf({ path: "src/a.ts", removed: ["// @ts-ignore"] })),
		).toEqual([]);
	});

	const stubs: [string, string][] = [
		["svc/orders.py", "    raise NotImplementedError"],
		[
			"src/main/java/Orders.java",
			'throw new UnsupportedOperationException("later");',
		],
		["src/orders.ts", 'throw new Error("not implemented");'],
	];
	for (const [path, line] of stubs) {
		test(`stub in production code: ${line}`, () => {
			expect(kinds(diffOf({ path, added: [line] }))).toEqual(["stub"]);
		});
	}

	test("a stub in a test file is not a production stub", () => {
		expect(
			kinds(
				diffOf({
					path: "tests/test_a.py",
					added: ["raise NotImplementedError"],
				}),
			),
		).toEqual([]);
	});

	test("net-removed assertions in a test file are reported", () => {
		const scan = scanDiff(
			diffOf({
				path: "src/orders.test.ts",
				removed: ["expect(total).toBe(3);", "expect(items).toHaveLength(2);"],
				added: ["expect(total).toBeDefined();"],
			}),
		);
		expect(scan.loweredBar).toEqual([
			{
				kind: "removed-assertions",
				path: "src/orders.test.ts",
				detail: "1 more assertion lines removed than added",
			},
		]);
	});

	test("python, java, go, and js/ts assertion removals are reported", () => {
		expect(
			kinds(
				diffOf({ path: "tests/test_a.py", removed: ["    assert total == 3"] }),
			),
		).toEqual(["removed-assertions"]);
		expect(
			kinds(
				diffOf({
					path: "tests/test_a.py",
					removed: ["    with pytest.raises(ValueError):"],
				}),
			),
		).toEqual(["removed-assertions"]);
		expect(
			kinds(
				diffOf({
					path: "src/test/java/OrderTest.java",
					removed: [
						"assertThat(total).isEqualTo(3);",
						"assertEquals(2, items.size());",
						"assertThrows(IllegalArgumentException.class, () -> parse(null));",
					],
					added: ["assertThat(total).isEqualTo(4);"],
				}),
			),
		).toEqual(["removed-assertions"]);
		for (const line of [
			't.Fatal("unexpected nil")',
			't.Fatalf("got %d, want 3", got)',
			't.Error("mismatch")',
			't.Errorf("got %v", err)',
			"require.NoError(t, err)",
			"assert.Equal(t, 3, got)",
		]) {
			expect([
				line,
				kinds(diffOf({ path: "pkg/orders/orders_test.go", removed: [line] })),
			]).toEqual([line, ["removed-assertions"]]);
		}
		expect(
			kinds(
				diffOf({
					path: "src/orders.test.js",
					removed: ["assert.strictEqual(total, 3);"],
				}),
			),
		).toEqual(["removed-assertions"]);
	});

	test("refactoring assertions in place passes without false positives", () => {
		expect(
			kinds(
				diffOf(
					{
						path: "src/orders.test.ts",
						removed: ["expect(total).toBe(3);"],
						added: ["expect(total).toBe(4);"],
					},
					{
						path: "src/legacy.test.js",
						removed: [
							'const fs = require("node:fs");',
							'import assert from "node:assert";',
							"assert.strictEqual(total, 3);",
						],
						added: [
							'import fs from "node:fs";',
							'import { expect } from "bun:test";',
							"expect(total).toBe(3);",
						],
					},
					{
						path: "tests/test_orders.py",
						removed: ["    assert total == 3"],
						added: ["    assert total == 4", "    assert items == ['a']"],
					},
					{
						path: "src/test/java/OrderTest.java",
						removed: ["assertEquals(3, total);"],
						added: ["assertThat(total).isEqualTo(3);"],
					},
					{
						path: "pkg/orders/orders_test.go",
						removed: ['t.Fatalf("got %d", got)'],
						added: ["require.Equal(t, 3, got)"],
					},
				),
			),
		).toEqual([]);
	});

	test("a lowered threshold is reported", () => {
		const scan = scanDiff(
			diffOf({
				path: "pyproject.toml",
				removed: ["fail_under = 90"],
				added: ["fail_under = 80"],
			}),
		);
		expect(scan.loweredBar).toEqual([
			{
				kind: "lowered-threshold",
				path: "pyproject.toml",
				detail: "fail_under lowered from 90 to 80",
			},
		]);
	});

	test("jest, jacoco, and removed thresholds are reported", () => {
		expect(
			kinds(
				diffOf({
					path: "jest.config.ts",
					removed: ["    branches: 85,"],
					added: ["    branches: 70,"],
				}),
			),
		).toEqual(["lowered-threshold"]);
		expect(
			kinds(
				diffOf({
					path: "pom.xml",
					removed: ["<minimum>0.80</minimum>"],
					added: ["<minimum>0.60</minimum>"],
				}),
			),
		).toEqual(["lowered-threshold"]);
		expect(
			kinds(diffOf({ path: "setup.cfg", removed: ["fail_under = 90"] })),
		).toEqual(["lowered-threshold"]);
	});

	test("a raised threshold is not a hit", () => {
		expect(
			kinds(
				diffOf({
					path: "pyproject.toml",
					removed: ["fail_under = 80"],
					added: ["fail_under = 90"],
				}),
			),
		).toEqual([]);
	});

	test("a number in source code is not a threshold", () => {
		expect(
			kinds(
				diffOf({
					path: "src/report.ts",
					removed: ["const lines = 5;"],
					added: ["const lines = 3;"],
				}),
			),
		).toEqual([]);
	});
});

describe("comment smells", () => {
	function smells(diff: string) {
		return scanDiff(diff).loweredBar.filter(
			(hit) => hit.kind === "comment-smell",
		);
	}

	function hunk(path: string, ...lines: string[]): string {
		return [
			`diff --git a/${path} b/${path}`,
			"index 1111111..2222222",
			`--- a/${path}`,
			`+++ b/${path}`,
			"@@ -1,10 +1,10 @@",
			...lines,
		].join("\n");
	}

	const addedComment = (path: string, comment: string) =>
		smells(diffOf({ path, added: [comment] }));

	test("flags each workaround and plea scent on an added comment line", () => {
		const scents = [
			"// do not remove",
			"// Don't remove this guard",
			"// do not touch",
			"// leave this alone",
			"// IMPORTANT: keep the order",
			"// workaround for the parser",
			"// this is a hack",
			"// fine for now",
			"// temporary fix until the rewrite",
			"// magic number tuned by hand",
			"// kludge",
			"// bandaid",
			"// band-aid",
		];
		for (const comment of scents) {
			expect([comment, addedComment("src/app.ts", comment).length]).toEqual([
				comment,
				1,
			]);
		}
	});

	test("flags scents behind every comment marker", () => {
		const cases: [string, string][] = [
			["src/a.ts", "\t// workaround for x"],
			["scripts/a.py", "# workaround for x"],
			["scripts/a.sh", "  # hack"],
			["src/a.ts", "/* workaround for x */"],
			["src/a.java", " * workaround for x"],
			["db/a.sql", "-- workaround for x"],
			["src/a.html", "<!-- workaround for x -->"],
		];
		for (const [path, comment] of cases) {
			expect([path, addedComment(path, comment).length]).toEqual([path, 1]);
		}
	});

	test("reports the path and the trimmed comment in the detail", () => {
		const [hit] = addedComment("src/app.ts", "\t// workaround for the parser");
		expect(hit?.path).toBe("src/app.ts");
		expect(hit?.detail).toContain("// workaround for the parser");
	});

	test("never flags a pre-existing context line or a removed line", () => {
		const diff = hunk(
			"src/app.ts",
			" // do not remove",
			" // workaround for the parser",
			"-// hack",
			"-// fine for now",
			"-// important: keep",
			"+const total = 1;",
		);
		expect(smells(diff)).toEqual([]);
	});

	test("flags only the added line when old and new comments share a hunk", () => {
		const diff = hunk(
			"src/app.ts",
			" // workaround for the old parser",
			"-// hack",
			"+// hack, still",
			"+const total = 1;",
		);
		const hits = smells(diff);
		expect(hits).toHaveLength(1);
		expect(hits[0]?.detail).toContain("hack, still");
	});

	test("does not flag code or strings that only contain a scent word", () => {
		const lines = [
			'const note = "workaround for the parser";',
			"const hack = 1;",
			'log("do not remove");',
			"const url = `http://example.test/#important:`;",
			"workaroundCount += 1;",
			'x = 1; y = "a // hack b";',
			"const important = true;",
		];
		expect(smells(diffOf({ path: "src/app.ts", added: lines }))).toEqual([]);
	});

	test("does not mistake non-comment lines that start like a marker", () => {
		const cases: [string, string][] = [
			["src/a.c", "#include <stdio.h> // ok"],
			["src/a.c", "#define HACK 1"],
			["scripts/a.sh", "#!/usr/bin/env bash"],
			["src/a.rs", "#[derive(Debug)]"],
			["scripts/a.sh", "--workaround-flag=1"],
			["src/a.ts", "*workaround = 1;"],
			["src/a.css", "#hack { color: red; }"],
		];
		for (const [path, line] of cases) {
			expect([path, addedComment(path, line)]).toEqual([path, []]);
		}
	});

	test("ignores prose files where markers are headings and bullets", () => {
		for (const path of ["README.md", "docs/guide.mdx", "notes.txt", "a.rst"]) {
			expect([
				path,
				smells(
					diffOf({
						path,
						added: ["# Workaround guide", "* hack", "-- fine for now"],
					}),
				),
			]).toEqual([path, []]);
		}
	});

	test("matches case-insensitively on word boundaries only", () => {
		expect(addedComment("src/a.ts", "// WORKAROUND")).toHaveLength(1);
		expect(addedComment("src/a.ts", "// the hackathon schedule")).toEqual([]);
		expect(addedComment("src/a.ts", "// shacking up")).toEqual([]);
		expect(addedComment("src/a.ts", "// this is important")).toEqual([]);
	});

	test("emits one hit per smelly added comment line", () => {
		const hits = smells(
			diffOf({
				path: "src/app.ts",
				added: ["// hack", "const a = 1;", "// workaround", "// plain note"],
			}),
		);
		expect(hits).toHaveLength(2);
	});

	test("scans test files too", () => {
		expect(addedComment("src/app.test.ts", "// hack")).toHaveLength(1);
	});

	describe("long justification blocks", () => {
		const prose = (count: number) =>
			Array.from({ length: count }, (_, i) => `// reason line ${i + 1}`);

		test("flags a contiguous added comment block of six lines", () => {
			const hits = smells(
				diffOf({ path: "src/app.ts", added: [...prose(6), "run();"] }),
			);
			expect(hits).toHaveLength(1);
			expect(hits[0]?.detail).toMatch(/6 lines/);
			expect(hits[0]?.detail).toContain("reason line 1");
		});

		test("does not flag a block of five lines", () => {
			expect(
				smells(diffOf({ path: "src/app.ts", added: [...prose(5), "run();"] })),
			).toEqual([]);
		});

		test("does not join comment runs split by code", () => {
			const added = [...prose(3), "run();", ...prose(3)];
			expect(smells(diffOf({ path: "src/app.ts", added }))).toEqual([]);
		});

		test("does not join added comments split by a context line", () => {
			const diff = hunk(
				"src/app.ts",
				...prose(3).map((l) => `+${l}`),
				" // old comment",
				...prose(3).map((l) => `+${l}`),
			);
			expect(smells(diff)).toEqual([]);
		});

		test("does not count context comment lines toward the block", () => {
			const diff = hunk(
				"src/app.ts",
				...prose(4).map((l) => ` ${l}`),
				...prose(2).map((l) => `+${l}`),
			);
			expect(smells(diff)).toEqual([]);
		});

		test("joins added comments across removed lines", () => {
			const diff = hunk(
				"src/app.ts",
				...prose(3).map((l) => `+${l}`),
				"-old();",
				...prose(3).map((l) => `+${l}`),
			);
			expect(smells(diff)).toHaveLength(1);
		});

		test("counts a block comment body as one run", () => {
			const added = [
				"/*",
				" * reason one",
				" * reason two",
				" * reason three",
				" * reason four",
				" */",
				"run();",
			];
			expect(smells(diffOf({ path: "src/app.ts", added }))).toHaveLength(1);
		});

		test("flags a long hash comment block", () => {
			const added = prose(6).map((l) => l.replace("//", "#"));
			expect(smells(diffOf({ path: "scripts/a.py", added }))).toHaveLength(1);
		});

		test("does not double-report a long block that already has a scent line", () => {
			const added = [...prose(5), "// workaround for the parser"];
			const hits = smells(diffOf({ path: "src/app.ts", added }));
			expect(hits).toHaveLength(1);
			expect(hits[0]?.detail).toContain("workaround");
		});

		test("excludes license and copyright headers", () => {
			const added = [
				"/*",
				" * Copyright (c) Example Corp",
				" * Licensed under the Apache License, Version 2.0",
				" * you may not use this file except in compliance",
				" * with the License.",
				" */",
				"run();",
			];
			expect(smells(diffOf({ path: "src/app.ts", added }))).toEqual([]);
			const spdx = [
				"# SPDX-License-Identifier: MIT",
				...prose(6).map((l) => l.replace("//", "#")),
			];
			expect(smells(diffOf({ path: "scripts/a.py", added: spdx }))).toEqual([]);
		});

		test("excludes JSDoc blocks with tags", () => {
			const added = [
				"/**",
				" * Computes the total.",
				" * @param items the line items",
				" * @param tax the tax rate",
				" * @returns the total in cents",
				" */",
				"export function total() {}",
			];
			expect(smells(diffOf({ path: "src/app.ts", added }))).toEqual([]);
		});

		test("excludes plain doc blocks of prose", () => {
			const added = [
				"/**",
				" * Computes the total.",
				" * Rounds half up.",
				" * Never negative.",
				" * Uses cents.",
				" */",
				"export function total() {}",
			];
			expect(smells(diffOf({ path: "src/app.ts", added }))).toEqual([]);
		});

		test("excludes triple slash doc comments", () => {
			const added = Array.from({ length: 7 }, (_, i) => `/// doc line ${i}`);
			expect(smells(diffOf({ path: "src/lib.rs", added }))).toEqual([]);
		});

		test("still flags a scent line inside a JSDoc block", () => {
			const added = [
				"/**",
				" * Computes the total.",
				" * Workaround for the rounding bug.",
				" * @returns the total in cents",
				" */",
				"export function total() {}",
			];
			expect(smells(diffOf({ path: "src/app.ts", added }))).toHaveLength(1);
		});
	});

	describe("classification", () => {
		const classify = (comment: string, path = "src/app.ts") => {
			const [hit] = addedComment(path, comment);
			return {
				kind: hit?.commentConstraintKind,
				hint: hit?.encodingHint,
				guidance: hit?.guidance ?? "",
			};
		};

		test("marks external signals as external constraints", () => {
			const comments = [
				"// workaround for RFC 7230 header folding",
				"// hack: the spec requires a trailing slash",
				"// workaround for an upstream API quirk",
				"// workaround: Safari drops the cookie",
				"// workaround for a Windows path limit",
				"// workaround for the vendor SDK",
				"// workaround for issue #482",
				"// workaround for bug 1234",
				"// workaround for PROJ-123",
				"// workaround for CVE-2024-12345",
				"// workaround, see https://example.test/bug",
				"// hack: the wire protocol truncates names",
				"// workaround: the vendor caps payloads at 1 MB",
				"// do not remove, third-party library needs it",
			];
			for (const comment of comments) {
				expect([comment, classify(comment).kind]).toEqual([
					comment,
					"external-constraint",
				]);
			}
		});

		test("marks comments with no external boundary as internal surprises", () => {
			const comments = [
				"// do not remove",
				"// workaround for the parser",
				"// hack",
				"// fine for now",
				"// important: keep this before the flush",
				"// magic number",
				"// kludge to make the loop work",
			];
			for (const comment of comments) {
				expect([comment, classify(comment).kind]).toEqual([
					comment,
					"internal-surprise",
				]);
			}
		});

		test("hints a regression test for bug, quirk, and platform constraints", () => {
			for (const comment of [
				"// workaround for issue #482",
				"// workaround: Safari drops the cookie",
				"// workaround for a Windows quirk",
				"// workaround for CVE-2024-12345",
				"// workaround for an upstream bug",
			]) {
				expect([comment, classify(comment).hint]).toEqual([comment, "test"]);
			}
		});

		test("hints a type for spec, protocol, and API shape constraints", () => {
			for (const comment of [
				"// workaround for RFC 7230 header folding",
				"// hack: the spec requires a trailing slash",
				"// workaround: the SDK wants a string id",
				"// hack: the wire protocol wants lowercase names",
			]) {
				expect([comment, classify(comment).hint]).toEqual([comment, "type"]);
			}
		});

		test("hints a runtime check for vendor limits", () => {
			for (const comment of [
				"// workaround: the vendor caps payloads at 1 MB",
				"// hack for the API rate limit",
				"// workaround: max length 255 per the vendor",
			]) {
				expect([comment, classify(comment).hint]).toEqual([
					comment,
					"runtime-check",
				]);
			}
		});

		test("hints a lint rule for style and import constraints", () => {
			for (const comment of [
				"// do not remove: unused import keeps the side effect",
				"// workaround for the banned API",
				"// hack: the linter wants this order",
			]) {
				expect([comment, classify(comment).hint]).toEqual([comment, "lint"]);
			}
		});

		test("hints a named type for an internal magic number", () => {
			expect(classify("// magic number").hint).toBe("type");
		});

		test("pins other internal surprises with a test", () => {
			for (const comment of [
				"// do not remove",
				"// hack",
				"// fine for now",
			]) {
				expect([comment, classify(comment).hint]).toEqual([comment, "test"]);
			}
		});

		test("guidance keeps a pointer for external constraints", () => {
			const { guidance } = classify("// workaround for issue #482");
			expect(guidance).toMatch(/pointer/i);
			expect(guidance).toMatch(/regression test/i);
		});

		test("guidance says to reshape the code for internal surprises", () => {
			const { guidance } = classify("// do not remove");
			expect(guidance).toMatch(/reshape/i);
			expect(guidance).not.toMatch(/pointer/i);
		});

		test("guidance names the matching structural form for each hint", () => {
			expect(
				classify("// workaround: the SDK wants a string").guidance,
			).toMatch(/\btype\b/);
			expect(
				classify("// workaround: the vendor caps payloads at 1 MB").guidance,
			).toMatch(/runtime check/);
			expect(classify("// workaround for the banned API").guidance).toMatch(
				/lint rule/,
			);
		});

		test("classifies from the whole added comment block", () => {
			const added = [
				"// do not remove",
				"// the vendor API rejects empty bodies",
				"send(body);",
			];
			const [hit] = smells(diffOf({ path: "src/app.ts", added }));
			expect(hit?.commentConstraintKind).toBe("external-constraint");
		});

		test("classifies a long justification block that names an external system", () => {
			const added = [
				"// the browser drops",
				"// the header when",
				"// the request is",
				"// sent from a worker",
				"// so the value is",
				"// repeated here",
				"send();",
			];
			const [hit] = smells(diffOf({ path: "src/app.ts", added }));
			expect(hit?.commentConstraintKind).toBe("external-constraint");
		});

		test("classifies a long block with no external signal as internal", () => {
			const added = Array.from({ length: 6 }, (_, i) => `// step ${i} of why`);
			const [hit] = smells(diffOf({ path: "src/app.ts", added }));
			expect(hit?.commentConstraintKind).toBe("internal-surprise");
			expect(hit?.encodingHint).toBe("test");
		});

		test("leaves other bar hits without comment classification", () => {
			const [hit] = scanDiff(
				diffOf({ path: "src/a.ts", added: ["// @ts-ignore"] }),
			).loweredBar;
			expect(hit?.kind).toBe("suppression");
			expect(hit?.commentConstraintKind).toBeUndefined();
			expect(hit?.encodingHint).toBeUndefined();
			expect(hit?.guidance).toBeUndefined();
		});
	});

	test("a scent comment adds no surface mark and no one-way signal", () => {
		const scan = scanDiff(
			diffOf({ path: "src/app.ts", added: ["// workaround"] }),
		);
		expect(scan.marks).toEqual([]);
		expect(scan.oneWay).toEqual([]);
	});
});

describe("cli", () => {
	async function git(cwd: string, ...args: string[]): Promise<string> {
		const proc = Bun.spawn(["git", ...args], {
			cwd,
			stdout: "pipe",
			stderr: "pipe",
		});
		const [out, err, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		if (code !== 0) throw new Error(err);
		return out.trim();
	}

	async function write(
		root: string,
		path: string,
		body: string,
	): Promise<void> {
		await mkdir(dirname(join(root, path)), { recursive: true });
		await writeFile(join(root, path), body);
	}

	const script = join(import.meta.dir, "diff-scan.ts");

	test("scans a real base...head range", async () => {
		const root = await mkdtemp(join(tmpdir(), "diff-scan-"));
		try {
			await git(root, "init", "-q", "-b", "main");
			await git(root, "config", "user.email", "t@example.com");
			await git(root, "config", "user.name", "t");
			await write(root, "src/a.test.ts", "expect(1).toBe(1);\n");
			await git(root, "add", ".");
			await git(root, "commit", "-qm", "base");
			const base = await git(root, "rev-parse", "HEAD");
			await write(root, "src/a.test.ts", "it.skip('x', () => {});\n");
			await write(root, "db/migrations/1.sql", "DROP TABLE users;\n");
			await write(root, "openspec/changes/x/proposal.md", "why\n");
			await git(root, "add", ".");
			await git(root, "commit", "-qm", "head");
			const head = await git(root, "rev-parse", "HEAD");

			const proc = Bun.spawn(["bun", script, base, head], {
				cwd: root,
				stdout: "pipe",
				stderr: "pipe",
			});
			const [out, code] = await Promise.all([
				new Response(proc.stdout).text(),
				proc.exited,
			]);
			expect(code).toBe(0);
			const scan = JSON.parse(out);
			expect(scan.surfaces).toEqual(["data"]);
			expect(scan.oneWay).toEqual([
				{ path: "db/migrations/1.sql", line: "DROP TABLE users;" },
			]);
			expect(
				scan.loweredBar.map((hit: { kind: string }) => hit.kind).sort(),
			).toEqual(["removed-assertions", "skipped-test"]);
			expect(scan.excluded).toEqual(["openspec/changes/x/proposal.md"]);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("an unreadable diff file exits non-zero with no marks", async () => {
		const root = await mkdtemp(join(tmpdir(), "diff-scan-"));
		try {
			await write(root, "bad.diff", "@@ -1 +1 @@\n+x\n");
			const proc = Bun.spawn(
				["bun", script, "--diff", join(root, "bad.diff")],
				{ stdout: "pipe", stderr: "pipe" },
			);
			const [out, err, code] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			expect(code).toBe(1);
			expect(out).toBe("");
			expect(err).toContain("diff line before any file header");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("an unknown revision exits non-zero", async () => {
		const root = await mkdtemp(join(tmpdir(), "diff-scan-"));
		try {
			await git(root, "init", "-q");
			const proc = Bun.spawn(["bun", script, "nope", "also-nope"], {
				cwd: root,
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(await proc.exited).toBe(1);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("--patch scans auth surfaces and .delivery/zones red zones from a frozen patch file", async () => {
		const root = await mkdtemp(join(tmpdir(), "diff-scan-patch-"));
		try {
			await git(root, "init", "-q", "-b", "main");
			await write(root, ".delivery/zones", "red src/payments\nyellow src/ui\n");
			const patch = diffOf(
				{
					path: "src/auth/session.ts",
					added: ["export const token = verifyJwt(raw);"],
				},
				{
					path: "src/payments/charge.ts",
					added: ["export const amount = 10;"],
				},
				{
					path: "src/ui/button.tsx",
					added: ["export const label = 'Pay';"],
				},
			);
			const patchPath = join(root, ".review", "local", "snap", "diff.patch");
			await write(root, ".review/local/snap/diff.patch", patch);

			const proc = Bun.spawn(["bun", script, "--patch", patchPath], {
				cwd: root,
				stdout: "pipe",
				stderr: "pipe",
			});
			const [out, err, code] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			expect(code).toBe(0);
			expect(err).toBe("");
			const scan = JSON.parse(out);
			expect(scan.surfaces).toContain("auth");
			expect(scan.zones).toEqual({
				red: [{ path: "src/payments/charge.ts", pattern: "src/payments" }],
				yellow: [{ path: "src/ui/button.tsx", pattern: "src/ui" }],
			});
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("--patch fails closed on a missing or malformed patch file", async () => {
		const root = await mkdtemp(join(tmpdir(), "diff-scan-patch-bad-"));
		try {
			const missingProc = Bun.spawn(
				["bun", script, "--patch", join(root, "missing.patch")],
				{ cwd: root, stdout: "pipe", stderr: "pipe" },
			);
			expect(await missingProc.exited).toBe(1);

			await write(root, "bad.patch", "@@ -1 +1 @@\n+oops\n");
			const badProc = Bun.spawn(
				["bun", script, "--patch", join(root, "bad.patch")],
				{ cwd: root, stdout: "pipe", stderr: "pipe" },
			);
			const [out, err, code] = await Promise.all([
				new Response(badProc.stdout).text(),
				new Response(badProc.stderr).text(),
				badProc.exited,
			]);
			expect(code).toBe(1);
			expect(out).toBe("");
			expect(err).toContain("diff line before any file header");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
