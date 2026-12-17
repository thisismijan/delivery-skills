import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	type QUICK_BLOCKED_SURFACES,
	QUICK_GATE_ESCALATE_EXIT_CODE,
	QUICK_GATE_INVOCATION,
	type QuickGateResult,
	checkQuickGate,
	evaluateQuickGate,
} from "./quick-gate";
import { CONTAINED_MAX_FILES, CONTAINED_MAX_LINES } from "./review-fanout";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const SCRIPT = join(import.meta.dir, "quick-gate.ts");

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
	const root = mkdtempSync(join(tmpdir(), "quick-gate-"));
	dirs.push(root);
	git(root, "init", "-q", "-b", "main");
	for (const [path, body] of Object.entries(files)) write(root, path, body);
	git(root, "add", ".");
	git(root, "commit", "-qm", "base");
	return root;
}

function makeLines(prefix: string, count: number): string {
	return `${Array.from({ length: count }, (_, i) => `export const ${prefix}${i} = ${i};`).join("\n")}\n`;
}

describe("quick-gate 1.1: small reversible utility changes pass", () => {
	test("2 source files and 2 test files totaling 85 changed lines pass with exit 0", async () => {
		const root = initRepo({
			"src/math.ts": "export const add = (a: number, b: number) => a + b;\n",
			"src/format.ts": "export const trim = (s: string) => s.trim();\n",
			"src/math.test.ts":
				'import { expect, test } from "bun:test";\ntest("add", () => { expect(1 + 1).toBe(2); });\n',
			"src/format.test.ts":
				'import { expect, test } from "bun:test";\ntest("trim", () => { expect(" a ".trim()).toBe("a"); });\n',
		});
		git(root, "checkout", "-q", "-b", "quick-utility");
		// 20 + 20 + 25 + 20 = 85 added lines across 4 code files
		write(
			root,
			"src/math.ts",
			`export const add = (a: number, b: number) => a + b;\n${makeLines("m", 20)}`,
		);
		write(
			root,
			"src/format.ts",
			`export const trim = (s: string) => s.trim();\n${makeLines("f", 20)}`,
		);
		write(
			root,
			"src/math.test.ts",
			`import { expect, test } from "bun:test";\ntest("add", () => { expect(1 + 1).toBe(2); });\n${Array.from({ length: 25 }, (_, i) => `test("m${i}", () => { expect(${i}).toBe(${i}); });`).join("\n")}\n`,
		);
		write(
			root,
			"src/format.test.ts",
			`import { expect, test } from "bun:test";\ntest("trim", () => { expect(" a ".trim()).toBe("a"); });\n${Array.from({ length: 20 }, (_, i) => `test("f${i}", () => { expect("${i}").toBe("${i}"); });`).join("\n")}\n`,
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "feat: add small utility helpers");

		const res = runCli(["check", root, "main", "HEAD"]);
		expect(res.exitCode, res.stderr).toBe(0);
		const parsed = JSON.parse(res.stdout) as QuickGateResult;
		expect(parsed.eligible).toBe(true);
		expect(parsed.reasons).toEqual([]);
		expect(parsed.escalationCommand).toBeNull();
		expect(parsed.fileCount).toBe(4);
		expect(parsed.changedLines).toBe(85);
		expect(parsed.scan.surfaces).toEqual([]);
		expect(parsed.scan.loweredBar).toEqual([]);
	});

	test("allows exact boundary (6 code files, 399 changed lines) and user-facing UI/copy tweaks", async () => {
		const root = initRepo({
			"src/a.ts": "export const a = 1;\n",
			"src/b.ts": "export const b = 1;\n",
			"src/c.ts": "export const c = 1;\n",
			"src/d.ts": "export const d = 1;\n",
			"src/e.ts": "export const e = 1;\n",
			"src/ui/Banner.tsx": "export const Banner = () => <div>Hi</div>;\n",
		});
		git(root, "checkout", "-q", "-b", "quick-boundary");
		write(root, "src/a.ts", `export const a = 1;\n${makeLines("a", 80)}`);
		write(root, "src/b.ts", `export const b = 1;\n${makeLines("b", 80)}`);
		write(root, "src/c.ts", `export const c = 1;\n${makeLines("c", 80)}`);
		write(root, "src/d.ts", `export const d = 1;\n${makeLines("d", 80)}`);
		write(root, "src/e.ts", `export const e = 1;\n${makeLines("e", 78)}`);
		write(
			root,
			"src/ui/Banner.tsx",
			"export const Banner = () => <div>Hi</div>;\nexport const subtitle = 'Hello';\n",
		);
		// Non-code artifacts under .review/ and openspec/ must not count against limits
		write(
			root,
			".review/quick-boundary/brief.md",
			`${Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n")}\n`,
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "feat: boundary reversible tweak");

		const result = await checkQuickGate({
			repoRoot: root,
			base: "main",
			head: "HEAD",
		});
		expect(result.eligible).toBe(true);
		expect(result.fileCount).toBe(CONTAINED_MAX_FILES);
		expect(result.changedLines).toBe(CONTAINED_MAX_LINES - 1);
		expect(result.scan.surfaces).toContain("user-facing");
	});
});

describe("quick-gate 1.2: sensitive surfaces, one-way signals, red zones, and lowered-bar auto-escalate", () => {
	const surfaceCases: Array<{
		surface: (typeof QUICK_BLOCKED_SURFACES)[number];
		path: string;
		body: string;
	}> = [
		{
			surface: "auth",
			path: "src/middleware/auth.ts",
			body: makeLines("authRule", 20),
		},
		{
			surface: "crypto",
			path: "src/crypto/tls.ts",
			body: "export const cipher = 'AES-256-GCM';\n",
		},
		{
			surface: "data",
			path: "db/migrations/001_init.sql",
			body: "CREATE TABLE items (id INT);\n",
		},
		{
			surface: "contract",
			path: "api/openapi.yaml",
			body: "openapi: 3.1.0\npaths: {}\n",
		},
		{
			surface: "config",
			path: "config/app.yaml",
			body: "timeout: 30\n",
		},
		{
			surface: "infra",
			path: "Dockerfile",
			body: "FROM oven/bun:1.4.2\n",
		},
		{
			surface: "dependencies",
			path: "package.json",
			body: '{"name":"demo","dependencies":{"zod":"3.25.76"}}\n',
		},
	];

	for (const { surface, path, body } of surfaceCases) {
		test(`auto-escalates with exit 3 when diff touches ${surface} surface (${path})`, () => {
			const root = initRepo({ "src/util.ts": "export const x = 1;\n" });
			git(root, "checkout", "-q", "-b", `quick-${surface}`);
			write(root, path, body);
			git(root, "add", ".");
			git(root, "commit", "-qm", `chore: touch ${surface}`);

			const res = runCli(["check", root, "main", "HEAD"]);
			expect(res.exitCode).toBe(QUICK_GATE_ESCALATE_EXIT_CODE);
			expect(res.exitCode).toBe(3);
			const parsed = JSON.parse(res.stdout) as QuickGateResult;
			expect(parsed.eligible).toBe(false);
			expect(parsed.reasons.join(" ")).toContain(surface);
			expect(parsed.escalationCommand).toContain("/delivery");
		});
	}

	test("auto-escalates with exit 3 when diff touches a path marked red in .delivery/zones", () => {
		const root = initRepo({
			".delivery/zones": "red src/billing\nyellow src/utils\n",
			"src/billing/ledger.ts": "export const fee = 1;\n",
		});
		git(root, "checkout", "-q", "-b", "quick-red-zone");
		write(
			root,
			"src/billing/ledger.ts",
			`export const fee = 1;\n${makeLines("ledgerLine", 19)}`,
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "fix: tweak billing calculation");

		const res = runCli(["check", root, "main", "HEAD"]);
		expect(res.exitCode).toBe(3);
		const parsed = JSON.parse(res.stdout) as QuickGateResult;
		expect(parsed.eligible).toBe(false);
		expect(parsed.reasons.join(" ")).toContain("red zone");
		expect(parsed.reasons.join(" ")).toContain("src/billing");
		expect(parsed.escalationCommand).toContain("/delivery");
	});

	test("auto-escalates with exit 3 on one-way destructive signals", () => {
		const root = initRepo({ "src/cleanup.ts": "export const sql = '';\n" });
		git(root, "checkout", "-q", "-b", "quick-one-way");
		write(
			root,
			"src/cleanup.ts",
			'export const sql = "DROP TABLE legacy_orders";\n',
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "chore: drop legacy table");

		const res = runCli(["check", root, "main", "HEAD"]);
		expect(res.exitCode).toBe(3);
		const parsed = JSON.parse(res.stdout) as QuickGateResult;
		expect(parsed.eligible).toBe(false);
		expect(parsed.reasons.join(" ")).toMatch(/one-way/i);
		expect(parsed.scan.oneWay.length).toBeGreaterThan(0);
	});

	test("auto-escalates with exit 3 on lowered-bar hits (skipped tests, suppressions, stubs)", () => {
		const root = initRepo({
			"src/util.ts": "export const x = 1;\n",
			"src/util.test.ts":
				'import { expect, test } from "bun:test";\ntest("x", () => { expect(1).toBe(1); });\n',
		});
		git(root, "checkout", "-q", "-b", "quick-lowered-bar");
		const skipMarker = ["test", "skip"].join(".");
		write(
			root,
			"src/util.test.ts",
			`import { expect, test } from "bun:test";\n${skipMarker}("x", () => { expect(1).toBe(1); });\n`,
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "test: skip check");

		const res = runCli(["check", root, "main", "HEAD"]);
		expect(res.exitCode).toBe(3);
		const parsed = JSON.parse(res.stdout) as QuickGateResult;
		expect(parsed.eligible).toBe(false);
		expect(parsed.reasons.join(" ")).toMatch(/lowered-bar|skipped-test/i);
	});
});

describe("quick-gate 1.3: diffs exceeding contained size limits auto-escalate", () => {
	test("7 code files auto-escalates with exit 3 and prints full /delivery escalation command", () => {
		const root = initRepo({ "src/seed.ts": "export const s = 0;\n" });
		git(root, "checkout", "-q", "-b", "quick-7-files");
		for (let i = 1; i <= 7; i += 1) {
			write(root, `src/f${i}.ts`, `export const v${i} = ${i};\n`);
		}
		git(root, "add", ".");
		git(root, "commit", "-qm", "feat: add 7 files");

		const res = runCli([
			"check",
			root,
			"main",
			"HEAD",
			"--brief",
			".review/quick-7-files/brief.md",
		]);
		expect(res.exitCode).toBe(3);
		const parsed = JSON.parse(res.stdout) as QuickGateResult;
		expect(parsed.eligible).toBe(false);
		expect(parsed.fileCount).toBe(7);
		expect(parsed.reasons.join(" ")).toContain("7 code files");
		expect(parsed.escalationCommand).toBe(
			"/delivery .review/quick-7-files/brief.md",
		);
	});

	test("400 changed lines auto-escalates with exit 3", () => {
		const root = initRepo({ "src/big.ts": "export const start = 0;\n" });
		git(root, "checkout", "-q", "-b", "quick-400-lines");
		write(
			root,
			"src/big.ts",
			`export const start = 0;\n${makeLines("line", 400)}`,
		);
		git(root, "add", ".");
		git(root, "commit", "-qm", "feat: add 400 lines");

		const res = runCli(["check", root, "main", "HEAD"]);
		expect(res.exitCode).toBe(3);
		const parsed = JSON.parse(res.stdout) as QuickGateResult;
		expect(parsed.eligible).toBe(false);
		expect(parsed.changedLines).toBe(400);
		expect(parsed.reasons.join(" ")).toContain("400 changed lines");
		expect(parsed.escalationCommand).toContain("/delivery");
	});
});

describe("quick-gate fail-closed error handling & pure seam", () => {
	test("evaluateQuickGate evaluates pure diff and zones without spawning git", () => {
		const patch = [
			"diff --git a/src/helper.ts b/src/helper.ts",
			"index 1111111..2222222 100644",
			"--- a/src/helper.ts",
			"+++ b/src/helper.ts",
			"@@ -1 +1,2 @@",
			" export const a = 1;",
			"+export const b = 2;",
		].join("\n");
		const result = evaluateQuickGate({ diff: patch, zones: null });
		expect(result.eligible).toBe(true);
		expect(result.fileCount).toBe(1);
		expect(result.changedLines).toBe(1);
		expect(QUICK_GATE_INVOCATION).toBe(
			"scripts/quick-gate.ts check <repoRoot> <base-sha> <head-sha>",
		);
	});

	test("fails closed with exit 1 on malformed .delivery/zones, bad ref, or option-like revision; exit 2 on bad usage", () => {
		const root = initRepo({
			".delivery/zones": "purple src/bad\n",
			"src/a.ts": "export const a = 1;\n",
		});
		expect(runCli(["check", root, "main", "HEAD"]).exitCode).toBe(1);
		expect(runCli(["check", root, "no-such-ref", "HEAD"]).exitCode).toBe(1);
		expect(runCli(["check", root, "--exec=evil", "HEAD"]).exitCode).toBe(1);
		expect(runCli(["check", root]).exitCode).toBe(2);
		expect(runCli(["unknown", root, "main", "HEAD"]).exitCode).toBe(2);
	});
});
