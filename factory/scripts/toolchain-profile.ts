import {
	lstat,
	mkdir,
	readFile,
	readdir,
	rename,
	writeFile,
} from "node:fs/promises";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import { z } from "zod";
import { GateCommand, normalizeTestPath } from "./test-gate";

export const EcosystemSchema = z.enum([
	"bun",
	"vitest",
	"jest",
	"pytest",
	"go",
	"cargo",
	"maven",
	"gradle",
	"dotnet",
]);
export type Ecosystem = z.infer<typeof EcosystemSchema>;

const ArgvSchema = z.array(z.string().min(1)).min(1);

export const PackageToolchainSchema = z.object({
	ecosystem: EcosystemSchema,
	cwd: z.string().min(1),
	manifest: z.string().min(1),
	testAllArgv: ArgvSchema,
	testFileArgvTemplate: ArgvSchema,
	lintArgv: ArgvSchema.optional(),
	formatArgv: ArgvSchema.optional(),
	typecheckArgv: ArgvSchema.optional(),
});
export type PackageToolchain = z.infer<typeof PackageToolchainSchema>;

export const ToolchainProfileSchema = z.object({
	version: z.literal(1),
	repoRoot: z.string().min(1),
	detected: z.boolean(),
	ecosystems: z.array(EcosystemSchema),
	packages: z.array(PackageToolchainSchema),
	primary: PackageToolchainSchema.optional(),
	testAllArgv: ArgvSchema.optional(),
	testFileArgvTemplate: ArgvSchema.optional(),
	lintArgv: ArgvSchema.optional(),
	formatArgv: ArgvSchema.optional(),
	typecheckArgv: ArgvSchema.optional(),
});
export type ToolchainProfile = z.infer<typeof ToolchainProfileSchema>;

export interface BuildGateCommandOptions {
	timeoutMs?: number;
	cwd?: string;
}

const IGNORED_DIRS = new Set([
	".git",
	"node_modules",
	".delivery",
	".review",
	"openspec",
	"dist",
	"build",
	"target",
	"out",
	"coverage",
	"vendor",
	".venv",
	"venv",
	"__pycache__",
	".tox",
	".pytest_cache",
	".mypy_cache",
	".gradle",
	".mvn",
	"bin",
	"obj",
	".idea",
	".vscode",
	"fixtures",
	"__fixtures__",
	"testdata",
]);

const MAX_SCAN_DEPTH = 2;

const JVM_TEST_SOURCE =
	/(?:^|\/)src\/test\/(?:java|kotlin)\/(.+)\.(?:java|kt)$/;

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

function toPosix(path: string): string {
	return path.split(sep).join("/");
}

function assertSafeArgv(argv: readonly string[]): void {
	if (argv.length === 0) {
		throw new Error("generated command argv cannot be empty");
	}
	const binary = argv[0] ?? "";
	if (SHELL_BINARIES.has(binary)) {
		throw new Error(`refusing shell invocation in argv: "${binary}"`);
	}
	for (const part of argv) {
		if (!part || /&&|\|\||;|\$\(|`/.test(part)) {
			throw new Error(`unsafe shell metacharacter in argv element: "${part}"`);
		}
	}
}

async function readTextIfRegularFile(path: string): Promise<string | null> {
	try {
		const info = await lstat(path);
		if (info.isSymbolicLink() || !info.isFile()) return null;
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

interface PackageJsonShape {
	packageManager?: unknown;
	scripts?: Record<string, unknown>;
	dependencies?: Record<string, unknown>;
	devDependencies?: Record<string, unknown>;
	peerDependencies?: Record<string, unknown>;
}

function parsePackageJson(raw: string): PackageJsonShape | null {
	try {
		const parsed = JSON.parse(raw);
		if (typeof parsed !== "object" || parsed === null) return null;
		return parsed as PackageJsonShape;
	} catch {
		return null;
	}
}

function hasAnyPrefix(
	entries: Set<string>,
	prefixes: readonly string[],
): boolean {
	for (const entry of entries) {
		for (const prefix of prefixes) {
			if (entry.startsWith(prefix)) return true;
		}
	}
	return false;
}

function collectJsDeps(pkg: PackageJsonShape): Set<string> {
	const deps = new Set<string>();
	for (const bag of [
		pkg.dependencies,
		pkg.devDependencies,
		pkg.peerDependencies,
	]) {
		if (bag && typeof bag === "object") {
			for (const name of Object.keys(bag)) deps.add(name);
		}
	}
	return deps;
}

function jsExecPrefix(
	entries: Set<string>,
	rootEntries: Set<string>,
	packageManager?: string,
): string[] {
	if (
		entries.has("bun.lock") ||
		entries.has("bun.lockb") ||
		rootEntries.has("bun.lock") ||
		rootEntries.has("bun.lockb") ||
		packageManager?.startsWith("bun")
	) {
		return ["bunx"];
	}
	if (
		entries.has("pnpm-lock.yaml") ||
		rootEntries.has("pnpm-lock.yaml") ||
		packageManager?.startsWith("pnpm")
	) {
		return ["pnpm", "exec"];
	}
	if (
		entries.has("yarn.lock") ||
		rootEntries.has("yarn.lock") ||
		packageManager?.startsWith("yarn")
	) {
		return ["yarn"];
	}
	return ["npx"];
}

function relativeManifest(relDir: string, filename: string): string {
	return relDir === "." ? filename : `${relDir}/${filename}`;
}

async function detectPackagesInDir(
	dir: string,
	relDir: string,
	entries: Set<string>,
	rootEntries: Set<string>,
): Promise<PackageToolchain[]> {
	const detected: PackageToolchain[] = [];

	if (entries.has("package.json")) {
		const raw = await readTextIfRegularFile(join(dir, "package.json"));
		const pkg = raw ? parsePackageJson(raw) : null;
		if (pkg) {
			const deps = collectJsDeps(pkg);
			const packageManager =
				typeof pkg.packageManager === "string" ? pkg.packageManager : undefined;
			const testScript =
				typeof pkg.scripts?.test === "string" ? pkg.scripts.test : "";
			const hasBunSignal =
				entries.has("bun.lock") ||
				entries.has("bun.lockb") ||
				rootEntries.has("bun.lock") ||
				rootEntries.has("bun.lockb") ||
				(packageManager?.startsWith("bun") ?? false) ||
				/\bbun\s+test\b/.test(testScript) ||
				deps.has("@types/bun");
			const hasVitestSignal =
				deps.has("vitest") ||
				hasAnyPrefix(entries, ["vitest.config."]) ||
				/\bvitest\b/.test(testScript);
			const hasJestSignal =
				deps.has("jest") ||
				hasAnyPrefix(entries, ["jest.config."]) ||
				/\bjest\b/.test(testScript);

			let jsEcosystem: "bun" | "vitest" | "jest" | null = null;
			if (/\bbun\s+test\b/.test(testScript)) {
				jsEcosystem = "bun";
			} else if (hasVitestSignal) {
				jsEcosystem = "vitest";
			} else if (hasJestSignal) {
				jsEcosystem = "jest";
			} else if (hasBunSignal) {
				jsEcosystem = "bun";
			}

			if (jsEcosystem !== null) {
				const exec = jsExecPrefix(entries, rootEntries, packageManager);
				let testAllArgv: string[];
				let testFileArgvTemplate: string[];
				if (jsEcosystem === "bun") {
					testAllArgv = ["bun", "test"];
					testFileArgvTemplate = ["bun", "test", "{path}"];
				} else if (jsEcosystem === "vitest") {
					testAllArgv = [...exec, "vitest", "run"];
					testFileArgvTemplate = [...exec, "vitest", "run", "{path}"];
				} else {
					testAllArgv = [...exec, "jest"];
					testFileArgvTemplate = [
						...exec,
						"jest",
						"--runTestsByPath",
						"{path}",
					];
				}

				const hasBiome =
					deps.has("@biomejs/biome") ||
					entries.has("biome.json") ||
					entries.has("biome.jsonc");
				const hasEslint =
					deps.has("eslint") ||
					hasAnyPrefix(entries, ["eslint.config.", ".eslintrc"]);
				const hasPrettier =
					deps.has("prettier") ||
					hasAnyPrefix(entries, ["prettier.config.", ".prettierrc"]);
				const hasTypeScript =
					deps.has("typescript") || entries.has("tsconfig.json");

				const lintArgv = hasBiome
					? [...exec, "biome", "check", "."]
					: hasEslint
						? [...exec, "eslint", "."]
						: undefined;
				const formatArgv = hasBiome
					? [...exec, "biome", "check", "--write", "."]
					: hasPrettier
						? [...exec, "prettier", "--write", "."]
						: undefined;
				const typecheckArgv = hasTypeScript
					? [...exec, "tsc", "--noEmit"]
					: undefined;

				detected.push({
					ecosystem: jsEcosystem,
					cwd: relDir,
					manifest: relativeManifest(relDir, "package.json"),
					testAllArgv,
					testFileArgvTemplate,
					...(lintArgv ? { lintArgv } : {}),
					...(formatArgv ? { formatArgv } : {}),
					...(typecheckArgv ? { typecheckArgv } : {}),
				});
			}
		}
	}

	const pyCandidates = [
		"pytest.ini",
		"pyproject.toml",
		"setup.cfg",
		"tox.ini",
		"requirements-dev.txt",
		"requirements.txt",
	];
	let pytestManifest: string | null = null;
	let pyprojectText = "";
	for (const candidate of pyCandidates) {
		if (!entries.has(candidate)) continue;
		const text = await readTextIfRegularFile(join(dir, candidate));
		if (text === null) continue;
		if (candidate === "pyproject.toml") pyprojectText = text;
		if (
			candidate === "pytest.ini" ||
			/\bpytest\b/i.test(text) ||
			/\[tool:pytest\]|\[pytest\]/i.test(text)
		) {
			pytestManifest = candidate;
			break;
		}
	}
	if (pytestManifest !== null) {
		if (!pyprojectText && entries.has("pyproject.toml")) {
			pyprojectText =
				(await readTextIfRegularFile(join(dir, "pyproject.toml"))) ?? "";
		}
		const hasRuff =
			entries.has("ruff.toml") ||
			entries.has(".ruff.toml") ||
			/\bruff\b/i.test(pyprojectText);
		const hasFlake8 = /\bflake8\b/i.test(pyprojectText);
		const hasBlack = /\bblack\b/i.test(pyprojectText);
		const hasMypy = entries.has("mypy.ini") || /\bmypy\b/i.test(pyprojectText);
		const hasPyright =
			entries.has("pyrightconfig.json") || /\bpyright\b/i.test(pyprojectText);

		detected.push({
			ecosystem: "pytest",
			cwd: relDir,
			manifest: relativeManifest(relDir, pytestManifest),
			testAllArgv: ["pytest", "-v"],
			testFileArgvTemplate: ["pytest", "-v", "{path}"],
			...(hasRuff
				? { lintArgv: ["ruff", "check", "."] }
				: hasFlake8
					? { lintArgv: ["flake8", "."] }
					: {}),
			...(hasRuff
				? { formatArgv: ["ruff", "format", "."] }
				: hasBlack
					? { formatArgv: ["black", "."] }
					: {}),
			...(hasMypy
				? { typecheckArgv: ["mypy", "."] }
				: hasPyright
					? { typecheckArgv: ["pyright"] }
					: {}),
		});
	}

	if (entries.has("go.mod")) {
		const hasGolangci =
			entries.has(".golangci.yml") || entries.has(".golangci.yaml");
		detected.push({
			ecosystem: "go",
			cwd: relDir,
			manifest: relativeManifest(relDir, "go.mod"),
			testAllArgv: ["go", "test", "-v", "./..."],
			testFileArgvTemplate: ["go", "test", "-v", "{path}"],
			lintArgv: hasGolangci ? ["golangci-lint", "run"] : ["go", "vet", "./..."],
			formatArgv: ["gofmt", "-w", "."],
			typecheckArgv: ["go", "build", "./..."],
		});
	}

	if (entries.has("Cargo.toml")) {
		detected.push({
			ecosystem: "cargo",
			cwd: relDir,
			manifest: relativeManifest(relDir, "Cargo.toml"),
			testAllArgv: ["cargo", "test"],
			testFileArgvTemplate: ["cargo", "test", "{path}"],
			lintArgv: ["cargo", "clippy", "--all-targets"],
			formatArgv: ["cargo", "fmt"],
			typecheckArgv: ["cargo", "check", "--all-targets"],
		});
	}

	if (entries.has("pom.xml")) {
		const mvnBin = entries.has("mvnw") ? "./mvnw" : "mvn";
		detected.push({
			ecosystem: "maven",
			cwd: relDir,
			manifest: relativeManifest(relDir, "pom.xml"),
			testAllArgv: [mvnBin, "test"],
			testFileArgvTemplate: [mvnBin, "test", "-Dtest={jvmClass}"],
			typecheckArgv: [mvnBin, "test-compile"],
		});
	}

	if (entries.has("build.gradle") || entries.has("build.gradle.kts")) {
		const gradleManifest = entries.has("build.gradle.kts")
			? "build.gradle.kts"
			: "build.gradle";
		const gradleBin = entries.has("gradlew") ? "./gradlew" : "gradle";
		detected.push({
			ecosystem: "gradle",
			cwd: relDir,
			manifest: relativeManifest(relDir, gradleManifest),
			testAllArgv: [gradleBin, "test"],
			testFileArgvTemplate: [gradleBin, "test", "--tests", "{jvmClass}"],
			typecheckArgv: [gradleBin, "testClasses"],
		});
	}

	const dotnetManifest = [...entries]
		.sort()
		.find(
			(entry) =>
				entry.endsWith(".csproj") ||
				entry.endsWith(".fsproj") ||
				entry.endsWith(".sln"),
		);
	if (dotnetManifest) {
		detected.push({
			ecosystem: "dotnet",
			cwd: relDir,
			manifest: relativeManifest(relDir, dotnetManifest),
			testAllArgv: ["dotnet", "test"],
			testFileArgvTemplate: ["dotnet", "test", "--filter", "{path}"],
			formatArgv: ["dotnet", "format"],
			typecheckArgv: ["dotnet", "build"],
		});
	}

	return detected;
}

async function listSafeEntries(dir: string): Promise<{
	files: Set<string>;
	subdirs: string[];
}> {
	const files = new Set<string>();
	const subdirs: string[] = [];
	const names = (await readdir(dir)).sort();
	for (const name of names) {
		const full = join(dir, name);
		const info = await lstat(full);
		if (info.isSymbolicLink()) continue;
		if (info.isFile()) {
			files.add(name);
		} else if (
			info.isDirectory() &&
			!name.startsWith(".") &&
			!IGNORED_DIRS.has(name)
		) {
			subdirs.push(name);
		}
	}
	return { files, subdirs };
}

export async function detectToolchain(
	repoRoot: string,
): Promise<ToolchainProfile> {
	const absRoot = resolve(repoRoot);
	const rootInfo = await lstat(absRoot);
	if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
		throw new Error(`invalid repository root: "${repoRoot}"`);
	}

	const rootListing = await listSafeEntries(absRoot);
	const packages: PackageToolchain[] = [];

	const scan = async (dir: string, relDir: string, depth: number) => {
		const listing = depth === 0 ? rootListing : await listSafeEntries(dir);
		const found = await detectPackagesInDir(
			dir,
			relDir,
			listing.files,
			rootListing.files,
		);
		packages.push(...found);

		if (depth >= MAX_SCAN_DEPTH) return;
		for (const sub of listing.subdirs) {
			const nextRel = relDir === "." ? sub : `${relDir}/${sub}`;
			await scan(join(dir, sub), nextRel, depth + 1);
		}
	};

	await scan(absRoot, ".", 0);

	packages.sort((a, b) => {
		if (a.cwd === "." && b.cwd !== ".") return -1;
		if (b.cwd === "." && a.cwd !== ".") return 1;
		const cwdCmp = a.cwd.localeCompare(b.cwd);
		return cwdCmp !== 0 ? cwdCmp : a.ecosystem.localeCompare(b.ecosystem);
	});

	const ecosystems = Array.from(new Set(packages.map((pkg) => pkg.ecosystem)));
	const primary = packages[0];

	return ToolchainProfileSchema.parse({
		version: 1,
		repoRoot: absRoot,
		detected: packages.length > 0,
		ecosystems,
		packages,
		...(primary
			? {
					primary,
					testAllArgv: primary.testAllArgv,
					testFileArgvTemplate: primary.testFileArgvTemplate,
					...(primary.lintArgv ? { lintArgv: primary.lintArgv } : {}),
					...(primary.formatArgv ? { formatArgv: primary.formatArgv } : {}),
					...(primary.typecheckArgv
						? { typecheckArgv: primary.typecheckArgv }
						: {}),
				}
			: {}),
	});
}

function toJvmClass(path: string): string {
	const normalized = normalizeTestPath(path);
	const match = JVM_TEST_SOURCE.exec(normalized);
	if (match?.[1]) return match[1].replaceAll("/", ".");
	const noExt = normalized.replace(/\.(?:java|kt)$/, "");
	return noExt.includes("/") ? basename(noExt) : noExt;
}

function toGoPackage(path: string): string {
	const normalized = normalizeTestPath(path);
	if (normalized.endsWith(".go")) {
		const dir = toPosix(dirname(normalized));
		return dir === "." || dir === "" ? "." : `./${dir}`;
	}
	return normalized.startsWith("./") || normalized === "."
		? normalized
		: `./${normalized}`;
}

function toDotnetStem(path: string): string {
	const normalized = normalizeTestPath(path);
	return basename(normalized).replace(/\.(?:cs|fs|vb)$/i, "");
}

function selectPackage(
	profile: ToolchainProfile,
	paths: readonly string[],
	requestedCwd?: string,
): PackageToolchain {
	if (requestedCwd !== undefined) {
		const normalizedCwd = normalizeTestPath(requestedCwd) || ".";
		const match = profile.packages.find((pkg) => pkg.cwd === normalizedCwd);
		if (!match) {
			throw new Error(
				`no detected toolchain package at cwd "${normalizedCwd}"`,
			);
		}
		return match;
	}

	const normalizedPaths = paths.map((entry) => {
		if (isAbsolute(entry)) {
			const rel = toPosix(relative(profile.repoRoot, entry));
			return rel.startsWith("..")
				? normalizeTestPath(entry)
				: normalizeTestPath(rel);
		}
		return normalizeTestPath(entry);
	});

	const nested = profile.packages
		.filter((pkg) => pkg.cwd !== ".")
		.sort((a, b) => b.cwd.length - a.cwd.length);

	for (const pkg of nested) {
		const prefix = `${pkg.cwd}/`;
		if (
			normalizedPaths.every(
				(entry) => entry === pkg.cwd || entry.startsWith(prefix),
			)
		) {
			return pkg;
		}
	}

	const fallback = profile.primary ?? profile.packages[0];
	if (!fallback) {
		throw new Error("no detected toolchain in profile");
	}
	return fallback;
}

function normalizePathForPackage(
	inputPath: string,
	repoRoot: string,
	pkgCwd: string,
	resolvedCwd: string,
): string {
	if (isAbsolute(inputPath)) {
		const rel = toPosix(relative(resolvedCwd, inputPath));
		if (!rel.startsWith("..")) return normalizeTestPath(rel);
		const relRepo = toPosix(relative(repoRoot, inputPath));
		return normalizeTestPath(relRepo);
	}
	const norm = normalizeTestPath(inputPath);
	if (pkgCwd !== "." && norm.startsWith(`${pkgCwd}/`)) {
		return norm.slice(pkgCwd.length + 1);
	}
	return norm;
}

function expandRedArgv(
	pkg: PackageToolchain,
	paths: readonly string[],
): string[] {
	if (pkg.ecosystem === "maven") {
		const classes = Array.from(new Set(paths.map(toJvmClass))).join(",");
		return pkg.testFileArgvTemplate.map((token) =>
			token.replaceAll("{jvmClass}", classes),
		);
	}

	if (pkg.ecosystem === "gradle") {
		const classes = Array.from(new Set(paths.map(toJvmClass)));
		const baseIdx = pkg.testFileArgvTemplate.indexOf("{jvmClass}");
		if (baseIdx > 0 && pkg.testFileArgvTemplate[baseIdx - 1] === "--tests") {
			const prefix = pkg.testFileArgvTemplate.slice(0, baseIdx - 1);
			const suffix = pkg.testFileArgvTemplate.slice(baseIdx + 1);
			return [
				...prefix,
				...classes.flatMap((cls) => ["--tests", cls]),
				...suffix,
			];
		}
		return pkg.testFileArgvTemplate.flatMap((token) =>
			token === "{jvmClass}" ? classes : [token],
		);
	}

	if (pkg.ecosystem === "go") {
		const pkgs = Array.from(new Set(paths.map(toGoPackage)));
		return pkg.testFileArgvTemplate.flatMap((token) =>
			token === "{path}" ? pkgs : [token],
		);
	}

	if (pkg.ecosystem === "cargo") {
		const integrationRegex = /(?:^|\/)tests\/([^/]+)\.rs$/;
		const allIntegration = paths.every((p) => integrationRegex.test(p));
		if (allIntegration) {
			const stems = Array.from(
				new Set(
					paths.map((p) => integrationRegex.exec(p)?.[1] ?? basename(p, ".rs")),
				),
			);
			const prefix = pkg.testFileArgvTemplate.filter(
				(token) => token !== "{path}",
			);
			return [...prefix, ...stems.flatMap((stem) => ["--test", stem])];
		}
		const filters = Array.from(
			new Set(paths.map((p) => basename(p).replace(/\.rs$/, ""))),
		);
		return pkg.testFileArgvTemplate.flatMap((token) =>
			token === "{path}" ? filters : [token],
		);
	}

	if (pkg.ecosystem === "dotnet") {
		const filter = Array.from(
			new Set(paths.map((p) => `FullyQualifiedName~${toDotnetStem(p)}`)),
		).join("|");
		return pkg.testFileArgvTemplate.map((token) =>
			token.replaceAll("{path}", filter),
		);
	}

	return pkg.testFileArgvTemplate.flatMap((token) =>
		token === "{path}" ? [...paths] : [token],
	);
}

export function buildGateCommand(
	profile: ToolchainProfile,
	gate: "red" | "green",
	paths: readonly string[],
	options?: BuildGateCommandOptions,
): GateCommand {
	const validated = ToolchainProfileSchema.parse(profile);
	if (!validated.detected || validated.packages.length === 0) {
		throw new Error(
			"no detected toolchain in profile; author GateCommand explicitly",
		);
	}
	if (paths.length === 0) {
		throw new Error("at least one target test path is required");
	}

	const pkg = selectPackage(validated, paths, options?.cwd);
	const resolvedCwd =
		pkg.cwd === "."
			? resolve(validated.repoRoot)
			: resolve(validated.repoRoot, pkg.cwd);
	const expectedTestPaths = paths.map((entry) =>
		normalizePathForPackage(entry, validated.repoRoot, pkg.cwd, resolvedCwd),
	);

	const argv =
		gate === "green"
			? [...pkg.testAllArgv]
			: expandRedArgv(pkg, expectedTestPaths);

	assertSafeArgv(argv);

	return GateCommand.parse({
		argv,
		cwd: resolvedCwd,
		expectedTestPaths,
		...(options?.timeoutMs !== undefined
			? { timeoutMs: options.timeoutMs }
			: {}),
	});
}

export async function writeToolchainProfile(
	repoRoot: string,
	profile: ToolchainProfile,
): Promise<string> {
	const validated = ToolchainProfileSchema.parse(profile);
	const absRoot = resolve(repoRoot);
	const deliveryDir = join(absRoot, ".delivery");
	const targetPath = join(deliveryDir, "toolchain.json");

	for (const candidate of [deliveryDir, targetPath]) {
		try {
			if ((await lstat(candidate)).isSymbolicLink()) {
				throw new Error(`refusing to write symlinked path: "${candidate}"`);
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}

	await mkdir(deliveryDir, { recursive: true });
	const tmpPath = `${targetPath}.${process.pid}.tmp`;
	await writeFile(tmpPath, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
	await rename(tmpPath, targetPath);
	return targetPath;
}

const USAGE = [
	"usage: toolchain-profile detect <repoRoot> [--write]",
	"       toolchain-profile gate-command <profile.json> <red|green> --paths <p1> [p2...] [--out <file.json>] [--timeout-ms <ms>] [--cwd <subpkg>]",
].join("\n");

if (import.meta.main) {
	try {
		const args = process.argv.slice(2);
		const command = args[0];

		if (command === "detect") {
			const repoRoot = args[1];
			if (!repoRoot) {
				console.error(USAGE);
				process.exit(2);
			}
			let write = false;
			for (let i = 2; i < args.length; i += 1) {
				if (args[i] === "--write") write = true;
				else {
					console.error(`unknown argument: ${args[i]}\n${USAGE}`);
					process.exit(2);
				}
			}
			const profile = await detectToolchain(repoRoot);
			if (write && profile.detected) {
				await writeToolchainProfile(repoRoot, profile);
			}
			console.log(JSON.stringify(profile, null, 2));
			process.exit(0);
		}

		if (command === "gate-command") {
			const profilePath = args[1];
			const gate = args[2];
			if (!profilePath || (gate !== "red" && gate !== "green")) {
				console.error(USAGE);
				process.exit(2);
			}
			const paths: string[] = [];
			let outPath: string | undefined;
			let timeoutMs: number | undefined;
			let cwd: string | undefined;
			let collectingPaths = false;

			for (let i = 3; i < args.length; i += 1) {
				const token = args[i] ?? "";
				if (token === "--paths") {
					collectingPaths = true;
					continue;
				}
				if (token === "--out") {
					collectingPaths = false;
					outPath = args[i + 1];
					if (!outPath) {
						console.error("--out requires a file path");
						process.exit(2);
					}
					i += 1;
					continue;
				}
				if (token === "--timeout-ms") {
					collectingPaths = false;
					const raw = args[i + 1];
					timeoutMs = raw ? Number(raw) : Number.NaN;
					if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
						console.error("--timeout-ms requires a positive integer");
						process.exit(2);
					}
					i += 1;
					continue;
				}
				if (token === "--cwd") {
					collectingPaths = false;
					cwd = args[i + 1];
					if (!cwd) {
						console.error("--cwd requires a path");
						process.exit(2);
					}
					i += 1;
					continue;
				}
				if (collectingPaths && !token.startsWith("--")) {
					paths.push(token);
				} else {
					console.error(`unknown argument: ${token}\n${USAGE}`);
					process.exit(2);
				}
			}

			if (paths.length === 0) {
				console.error(`--paths requires at least one path\n${USAGE}`);
				process.exit(2);
			}

			const rawProfile = JSON.parse(await readFile(profilePath, "utf8"));
			const profile = ToolchainProfileSchema.parse(rawProfile);
			const cmd = buildGateCommand(profile, gate, paths, { timeoutMs, cwd });
			const json = `${JSON.stringify(cmd, null, 2)}\n`;
			if (outPath) {
				const tmp = `${outPath}.${process.pid}.tmp`;
				await writeFile(tmp, json, "utf8");
				await rename(tmp, outPath);
			}
			process.stdout.write(json);
			process.exit(0);
		}

		console.error(USAGE);
		process.exit(2);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
