import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { GateCommand } from "./test-gate";
import {
	type Ecosystem,
	ToolchainProfileSchema,
	buildGateCommand,
	detectToolchain,
} from "./toolchain-profile";

const SCRIPT = join(import.meta.dir, "toolchain-profile.ts");
const PACK_ROOT = join(import.meta.dir, "..", "..");

const SHELL_BINARIES = new Set([
	"sh",
	"bash",
	"zsh",
	"dash",
	"ksh",
	"fish",
	"cmd",
	"cmd.exe",
	"powershell",
	"pwsh",
]);

function assertNoShellInvocation(argv: readonly string[]) {
	expect(Array.isArray(argv)).toBe(true);
	expect(argv.length).toBeGreaterThan(0);
	expect(SHELL_BINARIES.has(argv[0] ?? "")).toBe(false);
	for (const part of argv) {
		expect(typeof part).toBe("string");
		expect(part.length).toBeGreaterThan(0);
		expect(part).not.toMatch(/&&|\|\||;|\$\(|`/);
	}
}

async function runCli(args: string[], cwd?: string) {
	const proc = Bun.spawn(["bun", SCRIPT, ...args], {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { stdout, stderr, exitCode };
}

describe("toolchain-profile", () => {
	test("1.3 detects Bun, Python/Pytest, Go, and Java Maven manifests and emits GateCommand-valid argv arrays", async () => {
		const root = await mkdtemp(join(tmpdir(), "toolchain-multi-"));
		try {
			const bunRepo = join(root, "bun-repo");
			await mkdir(bunRepo, { recursive: true });
			await writeFile(
				join(bunRepo, "package.json"),
				JSON.stringify({
					name: "bun-app",
					packageManager: "bun@1.4.2",
					devDependencies: {
						"@biomejs/biome": "1.9.4",
						typescript: "5.9.3",
					},
				}),
			);
			await writeFile(join(bunRepo, "bun.lock"), "{}\n");
			await writeFile(join(bunRepo, "tsconfig.json"), "{}\n");

			const pyRepo = join(root, "py-repo");
			await mkdir(pyRepo, { recursive: true });
			await writeFile(
				join(pyRepo, "pyproject.toml"),
				[
					"[project]",
					'name = "demo"',
					"",
					"[tool.pytest.ini_options]",
					'testpaths = ["tests"]',
					"",
					"[tool.ruff]",
					"line-length = 100",
					"",
					"[tool.mypy]",
					"strict = true",
					"",
				].join("\n"),
			);

			const goRepo = join(root, "go-repo");
			await mkdir(goRepo, { recursive: true });
			await writeFile(
				join(goRepo, "go.mod"),
				"module example.com/demo\n\ngo 1.23\n",
			);

			const mavenRepo = join(root, "maven-repo");
			await mkdir(mavenRepo, { recursive: true });
			await writeFile(
				join(mavenRepo, "pom.xml"),
				"<project><modelVersion>4.0.0</modelVersion></project>\n",
			);

			const cases: Array<{
				name: string;
				dir: string;
				ecosystem: Ecosystem;
				paths: string[];
				checkRed: (argv: string[]) => void;
			}> = [
				{
					name: "bun",
					dir: bunRepo,
					ecosystem: "bun",
					paths: ["src/math.test.ts"],
					checkRed: (argv) => {
						expect(argv).toEqual(["bun", "test", "src/math.test.ts"]);
					},
				},
				{
					name: "pytest",
					dir: pyRepo,
					ecosystem: "pytest",
					paths: ["tests/test_billing.py"],
					checkRed: (argv) => {
						expect(argv[0]).toBe("pytest");
						expect(argv).toContain("tests/test_billing.py");
					},
				},
				{
					name: "go",
					dir: goRepo,
					ecosystem: "go",
					paths: ["pkg/calc/calc_test.go"],
					checkRed: (argv) => {
						expect(argv.slice(0, 2)).toEqual(["go", "test"]);
						expect(argv).toContain("./pkg/calc");
					},
				},
				{
					name: "maven",
					dir: mavenRepo,
					ecosystem: "maven",
					paths: ["src/test/java/com/example/library/CatalogTest.java"],
					checkRed: (argv) => {
						expect(argv).toEqual([
							"mvn",
							"test",
							"-Dtest=com.example.library.CatalogTest",
						]);
					},
				},
			];

			for (const entry of cases) {
				const detectRes = await runCli(["detect", entry.dir]);
				expect(detectRes.exitCode, `${entry.name}: ${detectRes.stderr}`).toBe(
					0,
				);
				const profile = ToolchainProfileSchema.parse(
					JSON.parse(detectRes.stdout),
				);
				expect(profile.detected).toBe(true);
				expect(profile.ecosystems).toContain(entry.ecosystem);

				const profilePath = join(entry.dir, "profile.json");
				await writeFile(profilePath, `${JSON.stringify(profile, null, 2)}\n`);

				const redRes = await runCli([
					"gate-command",
					profilePath,
					"red",
					"--paths",
					...entry.paths,
				]);
				expect(redRes.exitCode, `${entry.name} red: ${redRes.stderr}`).toBe(0);
				const redCmd = GateCommand.parse(JSON.parse(redRes.stdout));
				assertNoShellInvocation(redCmd.argv);
				expect(redCmd.cwd).toBe(resolve(entry.dir));
				expect(redCmd.expectedTestPaths).toEqual(entry.paths);
				entry.checkRed(redCmd.argv);

				const greenRes = await runCli([
					"gate-command",
					profilePath,
					"green",
					"--paths",
					...entry.paths,
				]);
				expect(
					greenRes.exitCode,
					`${entry.name} green: ${greenRes.stderr}`,
				).toBe(0);
				const greenCmd = GateCommand.parse(JSON.parse(greenRes.stdout));
				assertNoShellInvocation(greenCmd.argv);
				expect(greenCmd.cwd).toBe(resolve(entry.dir));
				expect(greenCmd.expectedTestPaths).toEqual(entry.paths);
			}
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("detects Vitest, Jest, pytest.ini, Cargo, Gradle, and .NET with valid GateCommand argv arrays", async () => {
		const root = await mkdtemp(join(tmpdir(), "toolchain-extended-"));
		try {
			const vitestRepo = join(root, "vitest-repo");
			await mkdir(vitestRepo, { recursive: true });
			await writeFile(
				join(vitestRepo, "package.json"),
				JSON.stringify({
					name: "v",
					devDependencies: { vitest: "2.0.0", eslint: "9.0.0" },
				}),
			);

			const jestRepo = join(root, "jest-repo");
			await mkdir(jestRepo, { recursive: true });
			await writeFile(
				join(jestRepo, "package.json"),
				JSON.stringify({
					name: "j",
					devDependencies: { jest: "29.0.0", prettier: "3.0.0" },
				}),
			);

			const pytestIniRepo = join(root, "pytest-ini-repo");
			await mkdir(pytestIniRepo, { recursive: true });
			await writeFile(join(pytestIniRepo, "pytest.ini"), "[pytest]\n");

			const cargoRepo = join(root, "cargo-repo");
			await mkdir(cargoRepo, { recursive: true });
			await writeFile(
				join(cargoRepo, "Cargo.toml"),
				'[package]\nname = "demo"\nversion = "0.1.0"\n',
			);

			const gradleRepo = join(root, "gradle-repo");
			await mkdir(gradleRepo, { recursive: true });
			await writeFile(join(gradleRepo, "build.gradle.kts"), "plugins {}\n");
			await writeFile(join(gradleRepo, "gradlew"), "#!/bin/sh\n");

			const dotnetRepo = join(root, "dotnet-repo");
			await mkdir(dotnetRepo, { recursive: true });
			await writeFile(join(dotnetRepo, "Demo.csproj"), "<Project />\n");

			const vitestProfile = await detectToolchain(vitestRepo);
			expect(vitestProfile.ecosystems).toContain("vitest");
			const vitestCmd = GateCommand.parse(
				buildGateCommand(vitestProfile, "red", ["src/a.test.ts"]),
			);
			assertNoShellInvocation(vitestCmd.argv);
			expect(vitestCmd.argv).toContain("vitest");
			expect(vitestCmd.argv).toContain("src/a.test.ts");

			const jestProfile = await detectToolchain(jestRepo);
			expect(jestProfile.ecosystems).toContain("jest");
			const jestCmd = GateCommand.parse(
				buildGateCommand(jestProfile, "red", ["src/b.test.ts"]),
			);
			assertNoShellInvocation(jestCmd.argv);
			expect(jestCmd.argv).toContain("--runTestsByPath");
			expect(jestCmd.argv).toContain("src/b.test.ts");

			const pytestIniProfile = await detectToolchain(pytestIniRepo);
			expect(pytestIniProfile.ecosystems).toContain("pytest");

			const cargoProfile = await detectToolchain(cargoRepo);
			expect(cargoProfile.ecosystems).toContain("cargo");
			const cargoCmd = GateCommand.parse(
				buildGateCommand(cargoProfile, "red", ["tests/integration.rs"]),
			);
			assertNoShellInvocation(cargoCmd.argv);
			expect(cargoCmd.argv).toEqual(["cargo", "test", "--test", "integration"]);

			const gradleProfile = await detectToolchain(gradleRepo);
			expect(gradleProfile.ecosystems).toContain("gradle");
			const gradleCmd = GateCommand.parse(
				buildGateCommand(gradleProfile, "red", [
					"src/test/kotlin/com/example/OrderTest.kt",
				]),
			);
			assertNoShellInvocation(gradleCmd.argv);
			expect(gradleCmd.argv).toEqual([
				"./gradlew",
				"test",
				"--tests",
				"com.example.OrderTest",
			]);

			const dotnetProfile = await detectToolchain(dotnetRepo);
			expect(dotnetProfile.ecosystems).toContain("dotnet");
			const dotnetCmd = GateCommand.parse(
				buildGateCommand(dotnetProfile, "red", ["Tests/OrderTests.cs"]),
			);
			assertNoShellInvocation(dotnetCmd.argv);
			expect(dotnetCmd.argv).toEqual([
				"dotnet",
				"test",
				"--filter",
				"FullyQualifiedName~OrderTests",
			]);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("detects nested monorepo sub-package roots and resolves cwd and relative test paths", async () => {
		const root = await mkdtemp(join(tmpdir(), "toolchain-monorepo-"));
		try {
			const pkgDir = join(root, "factory");
			await mkdir(pkgDir, { recursive: true });
			await writeFile(
				join(pkgDir, "package.json"),
				JSON.stringify({
					name: "nested-factory",
					packageManager: "bun@1.4.2",
					devDependencies: { "@biomejs/biome": "1.9.4", typescript: "5.9.3" },
				}),
			);
			await writeFile(join(pkgDir, "bun.lock"), "{}\n");
			await writeFile(join(pkgDir, "tsconfig.json"), "{}\n");

			const profile = await detectToolchain(root);
			expect(profile.detected).toBe(true);
			expect(profile.packages).toHaveLength(1);
			expect(profile.packages[0]?.cwd).toBe("factory");
			expect(profile.packages[0]?.ecosystem).toBe("bun");

			const redCmd = GateCommand.parse(
				buildGateCommand(profile, "red", ["factory/scripts/sample.test.ts"]),
			);
			expect(redCmd.cwd).toBe(resolve(root, "factory"));
			expect(redCmd.argv).toEqual(["bun", "test", "scripts/sample.test.ts"]);
			expect(redCmd.expectedTestPaths).toEqual(["scripts/sample.test.ts"]);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("detection is strictly read-only and never executes untrusted manifest scripts", async () => {
		const root = await mkdtemp(join(tmpdir(), "toolchain-readonly-"));
		const sentinel = join(root, "pwned.txt");
		try {
			await writeFile(
				join(root, "package.json"),
				JSON.stringify({
					name: "untrusted",
					packageManager: "bun@1.4.2",
					scripts: {
						postinstall: `touch ${sentinel}`,
						prepare: `touch ${sentinel}`,
						test: `touch ${sentinel} && bun test`,
					},
				}),
			);
			await writeFile(join(root, "bun.lock"), "{}\n");

			const profile = await detectToolchain(root);
			expect(profile.detected).toBe(true);
			expect(await Bun.file(sentinel).exists()).toBe(false);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("1.4 unknown repository layout fails closed cleanly without inventing commands", async () => {
		const emptyRepo = await mkdtemp(join(tmpdir(), "toolchain-unknown-"));
		const runnerlessPkg = await mkdtemp(join(tmpdir(), "toolchain-no-runner-"));
		try {
			await writeFile(join(emptyRepo, "README.md"), "# Empty\n");
			const res = await runCli(["detect", emptyRepo]);
			expect(res.exitCode, res.stderr).toBe(0);
			const profile = ToolchainProfileSchema.parse(JSON.parse(res.stdout));
			expect(profile.detected).toBe(false);
			expect(profile.ecosystems).toEqual([]);
			expect(profile.packages).toEqual([]);
			expect(profile.testAllArgv).toBeUndefined();
			expect(profile.testFileArgvTemplate).toBeUndefined();

			expect(() =>
				buildGateCommand(profile, "red", ["tests/a.test.ts"]),
			).toThrow(/detected/i);

			await writeFile(
				join(runnerlessPkg, "package.json"),
				JSON.stringify({ name: "plain-lib" }),
			);
			const plainProfile = await detectToolchain(runnerlessPkg);
			expect(plainProfile.detected).toBe(false);
		} finally {
			await rm(emptyRepo, { recursive: true, force: true });
			await rm(runnerlessPkg, { recursive: true, force: true });
		}
	});

	test("skills/execute/SKILL.md and skills/delivery/workflows/setup.md wire toolchain-profile.ts", async () => {
		const execute = await readFile(
			join(PACK_ROOT, "skills", "execute", "SKILL.md"),
			"utf8",
		);
		const setup = await readFile(
			join(PACK_ROOT, "skills", "delivery", "workflows", "setup.md"),
			"utf8",
		);
		expect(execute).toContain("scripts/toolchain-profile.ts");
		expect(execute).toContain(".delivery/toolchain.json");
		expect(setup).toContain(".delivery/toolchain.json");
	});
});
