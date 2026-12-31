import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

export type InterviewAppKind = "cli" | "web" | "api" | "service";

export interface PlaceholderFinding {
	token: string;
	line: number;
}

const HTML_TAGS = new Set([
	"a",
	"b",
	"br",
	"code",
	"details",
	"em",
	"hr",
	"i",
	"img",
	"kbd",
	"li",
	"ol",
	"p",
	"pre",
	"strong",
	"sub",
	"summary",
	"sup",
	"table",
	"tbody",
	"td",
	"th",
	"thead",
	"tr",
	"ul",
]);

const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
	/\bTODO\b/g,
	/\bTBD\b/g,
	/\bFIXME\b/g,
	/\bREPLACE[_-]?ME\b/g,
	/\bCHANGE[_-]?ME\b/g,
	/\{\{[^}\n]{1,60}\}\}/g,
];

const ANGLE_TOKEN = /<\/?([A-Za-z][A-Za-z0-9_ .|-]{0,40})>/g;

export function findPlaceholders(content: string): PlaceholderFinding[] {
	const findings: PlaceholderFinding[] = [];
	const lines = content.split(/\r?\n/);
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index] as string;
		for (const pattern of PLACEHOLDER_PATTERNS) {
			for (const match of line.matchAll(pattern)) {
				findings.push({ token: match[0], line: index + 1 });
			}
		}
		for (const match of line.matchAll(ANGLE_TOKEN)) {
			const name = (match[1] as string).trim().toLowerCase();
			if (HTML_TAGS.has(name)) continue;
			findings.push({ token: match[0], line: index + 1 });
		}
	}
	return findings.sort((a, b) => a.line - b.line);
}

export function hasPlaceholders(text: string): boolean {
	return findPlaceholders(text).length > 0;
}

const MAX_TEXT_BYTES = 256 * 1024;
const SKIP_DIRS = new Set([
	"node_modules",
	"vendor",
	"target",
	"dist",
	"build",
	"coverage",
	"__pycache__",
]);
const SOURCE_EXTENSIONS = new Set([
	"ts",
	"tsx",
	"js",
	"jsx",
	"mjs",
	"mts",
	"cjs",
	"py",
	"vue",
	"svelte",
	"mdx",
]);
const GENERIC_BASENAMES = new Set([
	"routes",
	"app",
	"urls",
	"views",
	"models",
	"schemas",
	"utils",
	"types",
	"main",
	"server",
	"config",
	"helpers",
	"index",
	"init",
	"__init__",
]);

const COMMAND_SKIP = new Set(["index", "types", "utils", "helpers", "config"]);

async function readSafeText(
	absRoot: string,
	relPosix: string,
): Promise<string | null> {
	let current = absRoot;
	const segments = relPosix.split("/");
	for (let i = 0; i < segments.length; i += 1) {
		current = join(current, segments[i] as string);
		try {
			const info = await lstat(current);
			if (info.isSymbolicLink()) return null;
			if (i === segments.length - 1) {
				if (!info.isFile() || info.size > MAX_TEXT_BYTES) return null;
			} else if (!info.isDirectory()) {
				return null;
			}
		} catch {
			return null;
		}
	}
	try {
		return await readFile(current, "utf8");
	} catch {
		return null;
	}
}

async function safeDirExists(
	absRoot: string,
	relPosix: string,
): Promise<boolean> {
	let current = absRoot;
	for (const segment of relPosix.split("/")) {
		current = join(current, segment);
		try {
			const info = await lstat(current);
			if (info.isSymbolicLink() || !info.isDirectory()) return false;
		} catch {
			return false;
		}
	}
	return true;
}

async function listSourceFiles(
	absRoot: string,
	relDir: string,
	maxDepth: number,
	limit = 200,
): Promise<string[]> {
	const out: string[] = [];
	async function walk(rel: string, depth: number): Promise<void> {
		if (out.length >= limit || !(await safeDirExists(absRoot, rel))) return;
		let entries: import("node:fs").Dirent[];
		try {
			entries = await readdir(join(absRoot, rel), { withFileTypes: true });
		} catch {
			return;
		}
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			if (out.length >= limit) return;
			if (entry.isSymbolicLink()) continue;
			const childRel = `${rel}/${entry.name}`;
			if (entry.isDirectory()) {
				if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
				if (depth < maxDepth) await walk(childRel, depth + 1);
			} else if (entry.isFile()) {
				out.push(childRel);
			}
		}
	}
	await walk(relDir, 1);
	return out;
}

async function fileExists(absRoot: string, rel: string): Promise<boolean> {
	return (await readSafeText(absRoot, rel)) !== null;
}

export type PackageManager = "bun" | "npm" | "pnpm" | "yarn";

export interface RepoProfile {
	sources: string[];
	packageManager: PackageManager | null;
	packageName: string | null;
	scripts: Record<string, string>;
	bins: { name: string; path: string }[];
	mainEntry: string | null;
	frameworks: string[];
	makeTargets: string[];
	pythonScripts: string[];
	pythonUv: boolean;
	pythonFrameworks: string[];
	cargoBins: string[];
	hasCargo: boolean;
	goTargets: string[];
	goFrameworks: string[];
	readmeCommands: string[];
	routes: string[];
	commandNames: string[];
	entrypointFiles: string[];
	hasWorkerSignal: boolean;
}

const WEB_FRAMEWORKS = [
	"next",
	"vite",
	"react-scripts",
	"nuxt",
	"@sveltejs/kit",
	"astro",
	"@remix-run/dev",
	"gatsby",
	"@angular/core",
	"vue",
	"react-dom",
];
const API_FRAMEWORKS = [
	"express",
	"fastify",
	"hono",
	"koa",
	"@nestjs/core",
	"elysia",
];
const WORKER_DEPS = ["bullmq", "bull", "bee-queue", "kafkajs", "amqplib"];
const README_RUNNERS = new Set([
	"npm",
	"bun",
	"pnpm",
	"yarn",
	"make",
	"cargo",
	"go",
	"python",
	"python3",
	"uv",
	"node",
]);

function detectPackageManager(files: Set<string>): PackageManager | null {
	if (files.has("bun.lock") || files.has("bun.lockb")) return "bun";
	if (files.has("pnpm-lock.yaml")) return "pnpm";
	if (files.has("yarn.lock")) return "yarn";
	if (files.has("package-lock.json")) return "npm";
	return null;
}

function parseToml(text: string): {
	sections: Map<string, string[]>;
} {
	const sections = new Map<string, string[]>();
	let current = "";
	sections.set(current, []);
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		const header = line.match(/^\[{1,2}([^\]]+)\]{1,2}$/);
		if (header) {
			current = (header[1] as string).trim();
			if (!sections.has(current)) sections.set(current, []);
			else if (line.startsWith("[[")) sections.get(current)?.push("---");
			continue;
		}
		sections.get(current)?.push(line);
	}
	return { sections };
}

function tomlStringValue(lines: string[], key: string): string | null {
	for (const line of lines) {
		const match = line.match(new RegExp(`^${key}\\s*=\\s*["']([^"']+)["']`));
		if (match) return match[1] as string;
	}
	return null;
}

function routeFromFile(
	rel: string,
	base: string,
	kind: "page" | "route" | "handler",
): string | null {
	const inner = rel.slice(base.length + 1);
	const segments = inner.split("/");
	const file = segments.pop() as string;
	const dot = file.lastIndexOf(".");
	const ext = dot >= 0 ? file.slice(dot + 1) : "";
	if (!SOURCE_EXTENSIONS.has(ext)) return null;
	if (/\.(test|spec)\./.test(file) || segments.includes("__tests__")) {
		return null;
	}
	const stem = file.slice(0, dot);
	const dirs = segments.filter((segment) => !/^\(.*\)$/.test(segment));
	if (dirs.some((segment) => /[[\]:$@]/.test(segment))) return null;
	if (stem.startsWith("_") || stem.startsWith("[")) return null;

	if (kind === "page") {
		if (stem === "page" || stem === "+page" || stem === "index") {
			return `/${dirs.join("/")}`;
		}
		if (base.endsWith("pages") && dirs[0] !== "api") {
			return `/${[...dirs, stem].join("/")}`;
		}
		return null;
	}
	if (stem === "route" || stem === "+server") {
		return `/${dirs.join("/")}`;
	}
	if (kind === "handler") return null;
	if (stem === "index") return `/${dirs.join("/")}`;
	if (GENERIC_BASENAMES.has(stem)) return null;
	return `/${[...dirs, stem].join("/")}`;
}

export async function interviewRepo(absRoot: string): Promise<RepoProfile> {
	const profile: RepoProfile = {
		sources: [],
		packageManager: null,
		packageName: null,
		scripts: {},
		bins: [],
		mainEntry: null,
		frameworks: [],
		makeTargets: [],
		pythonScripts: [],
		pythonUv: false,
		pythonFrameworks: [],
		cargoBins: [],
		hasCargo: false,
		goTargets: [],
		goFrameworks: [],
		readmeCommands: [],
		routes: [],
		commandNames: [],
		entrypointFiles: [],
		hasWorkerSignal: false,
	};

	const rootFiles = new Set<string>();
	try {
		for (const entry of await readdir(absRoot, { withFileTypes: true })) {
			if (entry.isFile()) rootFiles.add(entry.name);
		}
	} catch {
		return profile;
	}
	profile.packageManager = detectPackageManager(rootFiles);

	const pkgText = await readSafeText(absRoot, "package.json");
	if (pkgText !== null) {
		try {
			const pkg = JSON.parse(pkgText) as Record<string, unknown>;
			profile.sources.push("package.json");
			if (typeof pkg.name === "string") profile.packageName = pkg.name;
			if (pkg.scripts && typeof pkg.scripts === "object") {
				for (const [name, value] of Object.entries(
					pkg.scripts as Record<string, unknown>,
				)) {
					if (typeof value === "string") profile.scripts[name] = value;
				}
			}
			if (typeof pkg.bin === "string") {
				profile.bins.push({
					name: (profile.packageName ?? "cli").replace(/^@[^/]+\//, ""),
					path: pkg.bin,
				});
			} else if (pkg.bin && typeof pkg.bin === "object") {
				for (const [name, value] of Object.entries(
					pkg.bin as Record<string, unknown>,
				)) {
					if (typeof value === "string") {
						profile.bins.push({ name, path: value });
					}
				}
			}
			if (typeof pkg.main === "string") profile.mainEntry = pkg.main;
			const deps = {
				...((pkg.dependencies as Record<string, unknown>) ?? {}),
				...((pkg.devDependencies as Record<string, unknown>) ?? {}),
			};
			for (const name of [...WEB_FRAMEWORKS, ...API_FRAMEWORKS]) {
				if (name in deps) profile.frameworks.push(name);
			}
			if (WORKER_DEPS.some((name) => name in deps)) {
				profile.hasWorkerSignal = true;
			}
			if (profile.packageManager === null) profile.packageManager = "npm";
		} catch {
			// malformed manifest: ignore and rely on other signals
		}
	}

	const makefile =
		(await readSafeText(absRoot, "Makefile")) ??
		(await readSafeText(absRoot, "makefile"));
	if (makefile !== null) {
		profile.sources.push("Makefile");
		for (const match of makefile.matchAll(
			/^([A-Za-z0-9][A-Za-z0-9_-]*)\s*:(?!=)/gm,
		)) {
			const target = match[1] as string;
			if (!profile.makeTargets.includes(target))
				profile.makeTargets.push(target);
		}
	}

	const pyproject = await readSafeText(absRoot, "pyproject.toml");
	if (pyproject !== null) {
		profile.sources.push("pyproject.toml");
		profile.pythonUv = rootFiles.has("uv.lock");
		const { sections } = parseToml(pyproject);
		for (const header of ["project.scripts", "tool.poetry.scripts"]) {
			for (const line of sections.get(header) ?? []) {
				const match = line.match(/^["']?([A-Za-z0-9_.-]+)["']?\s*=/);
				if (match) profile.pythonScripts.push(match[1] as string);
			}
		}
		for (const name of ["fastapi", "flask", "django", "starlette"]) {
			if (new RegExp(`["'\\s]${name}\\b`, "i").test(pyproject)) {
				profile.pythonFrameworks.push(name);
			}
		}
		if (/\b(celery|dramatiq|rq)\b/i.test(pyproject)) {
			profile.hasWorkerSignal = true;
		}
	}

	const cargo = await readSafeText(absRoot, "Cargo.toml");
	if (cargo !== null) {
		profile.sources.push("Cargo.toml");
		profile.hasCargo = true;
		const { sections } = parseToml(cargo);
		const binLines = sections.get("bin") ?? [];
		for (const name of binLines
			.map((line) => line.match(/^name\s*=\s*["']([^"']+)["']/)?.[1])
			.filter((name): name is string => Boolean(name))) {
			profile.cargoBins.push(name);
		}
		for (const name of ["axum", "actix-web", "rocket", "warp"]) {
			if (new RegExp(`^${name}\\s*=|\\b${name}\\s*=`, "m").test(cargo)) {
				profile.frameworks.push(name);
			}
		}
	}

	const gomod = await readSafeText(absRoot, "go.mod");
	if (gomod !== null) {
		profile.sources.push("go.mod");
		if (await fileExists(absRoot, "main.go")) profile.goTargets.push(".");
		for (const file of await listSourceFilesGo(absRoot)) {
			if (!profile.goTargets.includes(file)) profile.goTargets.push(file);
		}
		for (const name of [
			"gin-gonic/gin",
			"labstack/echo",
			"gofiber/fiber",
			"go-chi/chi",
		]) {
			if (gomod.includes(name))
				profile.goFrameworks.push(name.split("/")[1] as string);
		}
	}

	const readme =
		(await readSafeText(absRoot, "README.md")) ??
		(await readSafeText(absRoot, "readme.md"));
	if (readme !== null) {
		profile.sources.push("README.md");
		profile.readmeCommands = extractReadmeCommands(readme);
	}

	const candidateEntries = [
		"src/index.ts",
		"src/index.js",
		"src/main.ts",
		"src/main.js",
		"src/cli.ts",
		"src/cli.js",
		"src/server.ts",
		"src/server.js",
		"index.ts",
		"index.js",
		"main.ts",
		"main.js",
		"cli.ts",
		"cli.js",
		"server.ts",
		"server.js",
		"src/main.rs",
		"main.py",
		"app.py",
		"src/main.py",
	];
	for (const entry of candidateEntries) {
		if (await fileExists(absRoot, entry)) profile.entrypointFiles.push(entry);
	}

	const routeSet = new Set<string>();
	for (const [dir, kind] of [
		["app", "page"],
		["src/app", "page"],
		["pages", "page"],
		["src/pages", "page"],
		["src/routes", "page"],
		["routes", "route"],
		["app/routes", "route"],
		["app", "handler"],
		["src/app", "handler"],
	] as const) {
		if (!(await safeDirExists(absRoot, dir))) continue;
		const files = await listSourceFiles(absRoot, dir, 4);
		for (const file of files) {
			const route = routeFromFile(file, dir, kind);
			if (route !== null) routeSet.add(route);
		}
		if (files.length > 0 && !profile.sources.includes(`${dir}/`)) {
			profile.sources.push(`${dir}/`);
		}
	}
	profile.routes = [...routeSet]
		.sort((a, b) => (a === "/" ? -1 : b === "/" ? 1 : a.localeCompare(b)))
		.slice(0, 5);

	const commandNames = new Set<string>();
	for (const dir of ["commands", "src/commands", "cmd"]) {
		if (!(await safeDirExists(absRoot, dir))) continue;
		for (const file of await listSourceFiles(absRoot, dir, 1)) {
			const base = file.split("/").pop() as string;
			const dot = base.lastIndexOf(".");
			const ext = dot >= 0 ? base.slice(dot + 1) : "";
			const stem = base.slice(0, dot);
			if (!SOURCE_EXTENSIONS.has(ext)) continue;
			if (/\.(test|spec)\./.test(base)) continue;
			if (stem.startsWith("_") || COMMAND_SKIP.has(stem)) continue;
			commandNames.add(stem);
		}
		if (!profile.sources.includes(`${dir}/`)) profile.sources.push(`${dir}/`);
	}
	profile.commandNames = [...commandNames].sort().slice(0, 5);

	return profile;
}

async function listSourceFilesGo(absRoot: string): Promise<string[]> {
	const out: string[] = [];
	if (!(await safeDirExists(absRoot, "cmd"))) return out;
	try {
		const entries = await readdir(join(absRoot, "cmd"), {
			withFileTypes: true,
		});
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
			if (await fileExists(absRoot, `cmd/${entry.name}/main.go`)) {
				out.push(`./cmd/${entry.name}`);
			}
		}
	} catch {
		return out;
	}
	return out;
}

function extractReadmeCommands(readme: string): string[] {
	const commands: string[] = [];
	let inFence = false;
	for (const raw of readme.split(/\r?\n/)) {
		if (/^\s*```/.test(raw)) {
			inFence = !inFence;
			continue;
		}
		if (!inFence) continue;
		const line = raw.replace(/^\s*\$\s+/, "").trim();
		if (!line || line.startsWith("#")) continue;
		const first = line.split(/\s+/)[0] as string;
		if (!README_RUNNERS.has(first)) continue;
		if (hasPlaceholders(line) || /[<>|&;`]/.test(line)) continue;
		if (!commands.includes(line)) commands.push(line);
		if (commands.length >= 5) break;
	}
	return commands;
}

export function inferAppKind(profile: RepoProfile): InterviewAppKind | null {
	if (profile.frameworks.some((name) => WEB_FRAMEWORKS.includes(name))) {
		return "web";
	}
	if (profile.pythonFrameworks.includes("django")) return "web";
	if (
		profile.frameworks.some((name) => API_FRAMEWORKS.includes(name)) ||
		profile.frameworks.some((name) =>
			["axum", "actix-web", "rocket", "warp"].includes(name),
		) ||
		profile.goFrameworks.length > 0 ||
		profile.pythonFrameworks.some((name) =>
			["fastapi", "flask", "starlette"].includes(name),
		)
	) {
		return "api";
	}
	if (profile.hasWorkerSignal || profile.scripts.worker !== undefined) {
		return "service";
	}
	if (
		profile.bins.length > 0 ||
		profile.commandNames.length > 0 ||
		profile.pythonScripts.length > 0 ||
		profile.cargoBins.length > 0 ||
		profile.goTargets.length > 0 ||
		profile.hasCargo
	) {
		return "cli";
	}
	if (profile.routes.length > 0) return "api";
	if (profile.entrypointFiles.length > 0) return "cli";
	return null;
}

export interface LaunchPlan {
	install: string | null;
	start: string | null;
	startSource: string | null;
	cliBase: string | null;
	prerequisites: string[];
}

function runScript(
	pm: PackageManager,
	script: string,
	args: string | null = null,
): string {
	const forward =
		args === null
			? ""
			: pm === "npm" || pm === "pnpm"
				? ` -- ${args}`
				: ` ${args}`;
	if (pm === "yarn") return `yarn ${script}${forward}`;
	return `${pm} run ${script}${forward}`;
}

function runFile(path: string, pm: PackageManager | null): string {
	const clean = path.replace(/^\.\//, "");
	if (/\.(?:ts|mts|tsx)$/.test(clean)) {
		return pm === "bun" || pm === null ? `bun ${clean}` : `npx tsx ${clean}`;
	}
	if (/\.py$/.test(clean)) return `python3 ${clean}`;
	return `node ${clean}`;
}

function installCommand(profile: RepoProfile): string | null {
	if (profile.sources.includes("package.json") && profile.packageManager) {
		switch (profile.packageManager) {
			case "bun":
				return "bun install";
			case "pnpm":
				return "pnpm install";
			case "yarn":
				return "yarn install";
			default:
				return "npm install";
		}
	}
	if (profile.sources.includes("pyproject.toml")) {
		return profile.pythonUv ? "uv sync" : "python3 -m pip install -e .";
	}
	return null;
}

function portArgs(profile: RepoProfile, port: number): string | null {
	if (profile.frameworks.includes("vite")) {
		return `--port ${port} --strictPort`;
	}
	if (profile.frameworks.includes("next")) return `-p ${port}`;
	return null;
}

export function planLaunch(
	profile: RepoProfile,
	appKind: InterviewAppKind,
	port: number,
): LaunchPlan {
	const pm = profile.packageManager;
	const plan: LaunchPlan = {
		install: installCommand(profile),
		start: null,
		startSource: null,
		cliBase: null,
		prerequisites: [],
	};

	const nodeScripts = Object.keys(profile.scripts);
	const scriptOrder: Record<InterviewAppKind, string[]> = {
		web: ["dev", "start", "serve", "preview"],
		api: ["start", "dev", "serve"],
		service: ["worker", "start", "serve", "dev"],
		cli: ["cli", "start"],
	};

	if (appKind === "cli") {
		const bin = profile.bins[0];
		if (bin) {
			plan.cliBase = runFile(bin.path, pm);
			plan.startSource = `package.json bin.${bin.name}`;
		} else if (profile.pythonScripts[0]) {
			const script = profile.pythonScripts[0];
			plan.cliBase = profile.pythonUv ? `uv run ${script}` : script;
			plan.startSource = `pyproject.toml scripts.${script}`;
		} else if (profile.cargoBins[0] || profile.hasCargo) {
			plan.cliBase = profile.cargoBins[0]
				? `cargo run --quiet --bin ${profile.cargoBins[0]} --`
				: "cargo run --quiet --";
			plan.startSource = "Cargo.toml";
		} else if (profile.goTargets[0]) {
			plan.cliBase = `go run ${profile.goTargets[0]}`;
			plan.startSource = "go.mod";
		} else {
			const script = scriptOrder.cli.find((name) => nodeScripts.includes(name));
			if (script && pm) {
				plan.cliBase = runScript(pm, script);
				plan.startSource = `package.json scripts.${script}`;
			} else {
				const entry = profile.mainEntry ?? profile.entrypointFiles[0];
				if (entry && !entry.endsWith(".rs")) {
					plan.cliBase = runFile(entry, pm);
					plan.startSource = entry;
				}
			}
		}
		plan.start = plan.cliBase;
	} else {
		const script = scriptOrder[appKind].find((name) =>
			nodeScripts.includes(name),
		);
		if (script && pm) {
			const extra = appKind === "service" ? null : portArgs(profile, port);
			plan.start = runScript(pm, script, extra);
			plan.startSource = `package.json scripts.${script}`;
		} else if (
			profile.pythonFrameworks.length > 0 &&
			profile.pythonScripts[0]
		) {
			plan.start = profile.pythonUv
				? `uv run ${profile.pythonScripts[0]}`
				: profile.pythonScripts[0];
			plan.startSource = `pyproject.toml scripts.${profile.pythonScripts[0]}`;
		} else if (profile.hasCargo) {
			plan.start = "cargo run --quiet";
			plan.startSource = "Cargo.toml";
		} else if (profile.goTargets[0]) {
			plan.start = `go run ${profile.goTargets[0]}`;
			plan.startSource = "go.mod";
		} else {
			const target = ["run", "dev", "start", "serve"].find((name) =>
				profile.makeTargets.includes(name),
			);
			if (target) {
				plan.start = `make ${target}`;
				plan.startSource = `Makefile target ${target}`;
			} else {
				const entry = profile.mainEntry ?? profile.entrypointFiles[0];
				if (entry && !entry.endsWith(".rs")) {
					plan.start = runFile(entry, pm);
					plan.startSource = entry;
				} else if (profile.readmeCommands[0]) {
					plan.start = profile.readmeCommands[0];
					plan.startSource = "README.md quickstart";
				}
			}
		}
	}

	const tokens = new Set<string>();
	for (const command of [plan.install, plan.start, plan.cliBase]) {
		const bin = firstBinary(command);
		if (bin) tokens.add(bin);
	}
	if (appKind === "web" || appKind === "api") tokens.add("curl");
	plan.prerequisites = [...tokens];
	return plan;
}

export function withArgs(command: string, args: string): string {
	if (/^(?:npm|pnpm) run /.test(command)) {
		return command.includes(" -- ")
			? `${command} ${args}`
			: `${command} -- ${args}`;
	}
	return `${command} ${args}`;
}

export function firstBinary(command: string | null): string | null {
	if (!command) return null;
	for (const token of command.trim().split(/\s+/)) {
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) continue;
		return token;
	}
	return null;
}

export interface FeatureSpec {
	slug: string;
	title: string;
	summary: string;
	reach: string[];
	harness: string;
	steps: string[];
	endState: string[];
	subFeatures: string[];
	gotchas: string[];
}

function slugify(raw: string): string {
	const slug = raw
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return slug || "feature";
}

function uniqueSlug(base: string, used: Set<string>): string {
	let slug = slugify(base);
	let n = 2;
	while (used.has(slug)) {
		slug = `${slugify(base)}-${n}`;
		n += 1;
	}
	used.add(slug);
	return slug;
}

export const DEFAULT_PORTS: Record<InterviewAppKind, number> = {
	web: 4173,
	api: 4080,
	service: 0,
	cli: 0,
};

export function deriveFeatures(
	profile: RepoProfile,
	appKind: InterviewAppKind,
	plan: LaunchPlan,
): FeatureSpec[] {
	const used = new Set<string>(["readme"]);
	const features: FeatureSpec[] = [];
	const installNote = plan.install
		? `Dependencies must be installed first (\`${plan.install}\`).`
		: "The repository must be built or installed the way its Boot / Start section describes.";

	if (appKind === "cli") {
		const base = plan.cliBase;
		const commandName =
			profile.bins[0]?.name ??
			profile.pythonScripts[0] ??
			profile.cargoBins[0] ??
			profile.packageName?.replace(/^@[^/]+\//, "") ??
			"app";
		features.push({
			slug: uniqueSlug("help-and-usage", used),
			title: "Help and usage",
			summary: `A person learns what \`${commandName}\` does by asking for its help text.`,
			reach: [
				"Open a terminal in the repository root and run the tool with `--help`.",
			],
			harness: "the shell",
			steps: base
				? [
						`${withArgs(base, "--help")} | tee "$EVIDENCE_DIR/feature-help-and-usage.txt"`,
					]
				: [],
			endState: [
				"The command exits with status `0` and prints usage text to stdout.",
			],
			subFeatures: ["Top-level usage text", "Exit status of the help flag"],
			gotchas: [installNote],
		});
		for (const sub of profile.commandNames) {
			features.push({
				slug: uniqueSlug(`command-${sub}`, used),
				title: `Command ${sub}`,
				summary: `A person runs the \`${sub}\` subcommand and reads its usage.`,
				reach: [
					`Run \`${sub}\` as a subcommand of the tool (source: its file under the commands directory).`,
				],
				harness: "the shell",
				steps: base
					? [
							`${withArgs(base, `${sub} --help`)} | tee "$EVIDENCE_DIR/feature-command-${slugify(sub)}.txt"`,
						]
					: [],
				endState: [
					`The \`${sub}\` subcommand prints its own usage and exits with status \`0\`.`,
				],
				subFeatures: [`Usage text for ${sub}`],
				gotchas: [
					"If the subcommand does not accept `--help`, record the real exit status and output instead and fix the entry here.",
				],
			});
		}
		for (const extra of profile.bins.slice(1, 3)) {
			features.push({
				slug: uniqueSlug(`bin-${extra.name}`, used),
				title: `Executable ${extra.name}`,
				summary: `A person runs the \`${extra.name}\` executable shipped by the package.`,
				reach: [
					`Run the file declared for \`${extra.name}\` in the package manifest.`,
				],
				harness: "the shell",
				steps: [
					`${runFile(extra.path, profile.packageManager)} --help | tee "$EVIDENCE_DIR/feature-bin-${slugify(extra.name)}.txt"`,
				],
				endState: ["The executable prints usage and exits with status `0`."],
				subFeatures: ["Usage text"],
				gotchas: [installNote],
			});
		}
		return features.slice(0, 5);
	}

	if (appKind === "web" || appKind === "api") {
		const port = DEFAULT_PORTS[appKind];
		const routes = profile.routes.length > 0 ? profile.routes : ["/"];
		for (const route of routes) {
			const name = route === "/" ? "root" : route.slice(1).replace(/\//g, "-");
			features.push({
				slug: uniqueSlug(`route-${name}`, used),
				title: route === "/" ? "Root route" : `Route ${route}`,
				summary:
					appKind === "web"
						? `A visitor opens \`${route}\` in a browser and sees the page.`
						: `A client calls \`${route}\` and receives a successful response.`,
				reach:
					appKind === "web"
						? [
								`Open \`http://127.0.0.1:${port}${route}\` in a browser or fetch it with curl.`,
							]
						: [`Send a GET request to \`http://127.0.0.1:${port}${route}\`.`],
				harness: appKind === "web" ? "curl or a browser" : "curl",
				steps: [
					`curl -fsS "http://127.0.0.1:${port}${route}" | tee "$EVIDENCE_DIR/feature-route-${slugify(name)}.txt"`,
				],
				endState: ["The response status is `200` and the body is non-empty."],
				subFeatures: ["Status code", "Response body"],
				gotchas: [
					`The server must be listening on port ${port}; stop any other process using it first.`,
					installNote,
				],
			});
		}
		return features.slice(0, 5);
	}

	features.push({
		slug: uniqueSlug("service-startup", used),
		title: "Service startup and liveness",
		summary:
			"An operator starts the background service and it stays alive and logs output.",
		reach: ["Start the service with the launch command from Boot / Start."],
		harness: "the shell and the service log",
		steps: [
			`kill -0 "$SERVICE_PID"`,
			`cp "$VERIFY_TMP/service.log" "$EVIDENCE_DIR/feature-service-startup.txt"`,
		],
		endState: [
			"The process is still running after the readiness wait and its log file is non-empty.",
		],
		subFeatures: ["Process liveness", "Startup log output"],
		gotchas: [
			installNote,
			"A service that logs nothing at startup never reaches the ready state; add a startup log line in the service itself.",
		],
	});
	return features;
}

function fence(lines: string[]): string[] {
	return ["```sh", ...lines, "```"];
}

export interface RenderedContract {
	recipe: string;
	readme: string;
	features: { slug: string; content: string; title: string }[];
	prerequisites: string[];
	launchDetected: boolean;
}

export interface RenderOptions {
	appKind: InterviewAppKind;
	profile: RepoProfile;
	recipePath: string;
	recipeToFeaturesLink: string;
	featuresToRecipeLink: string;
	featureMapLabel: string;
}

export function renderFeatureFile(feature: FeatureSpec): string {
	const lines: string[] = [
		`# ${feature.title}`,
		"",
		feature.summary,
		"",
		"## Sub-features",
		"",
		...feature.subFeatures.map((item) => `- ${item}`),
		"",
		"## How to get to it (user POV)",
		"",
		...feature.reach.map((item) => `- ${item}`),
		"",
		`## Driving it with ${feature.harness}`,
		"",
	];
	if (feature.steps.length > 0) {
		lines.push(
			"Run these after the app is launched and ready (see Boot / Start):",
			"",
			...fence(feature.steps),
		);
	} else {
		lines.push(
			"No runnable command was detected for this feature. Fix Boot / Start first, then regenerate this map.",
		);
	}
	lines.push(
		"",
		"## Observable end state",
		"",
		...feature.endState.map((item) => `- ${item}`),
		"",
		"## Gotchas",
		"",
		...feature.gotchas.map((item) => `- ${item}`),
		"",
	);
	return lines.join("\n");
}

export function renderContract(options: RenderOptions): RenderedContract {
	const { appKind, profile } = options;
	const port = DEFAULT_PORTS[appKind];
	const plan = planLaunch(profile, appKind, port);
	const features = deriveFeatures(profile, appKind, plan);
	const launchDetected = plan.start !== null;
	const baseUrl = `http://127.0.0.1:${port}`;

	const sourcesLine =
		profile.sources.length > 0
			? `Repository interview inspected: ${profile.sources.map((s) => `\`${s}\``).join(", ")}.`
			: "Repository interview found no manifest, Makefile, README, or entrypoint directory.";
	const launchLine = plan.startSource
		? `Launch command source: ${plan.startSource}.`
		: "Launch command source: none detected.";

	const out: string[] = [
		"# Runtime Verification Contract",
		"",
		`App kind: \`${appKind}\``,
		"",
		"Host-neutral pre-MR verification recipe executed between green gates and",
		"holdout review on changes touching `User-facing` or `Contract` surfaces.",
		"Generated from the repository itself; every command below came from what",
		"the interview detected. Check it with the read-only doctor before relying on it.",
		"",
		sourcesLine,
		launchLine,
		"",
		"## Prerequisites",
		"",
	];
	if (plan.prerequisites.length > 0) {
		for (const name of plan.prerequisites) {
			out.push(`- Requires on PATH: \`${name}\``);
		}
	} else {
		out.push("- No external binaries were detected for this repository.");
	}
	out.push(
		"",
		"## Run variables",
		"",
		"Set these once per verification run. Evidence lives under `.review/` and",
		"scratch state lives in a separate temporary directory, so cleanup can never",
		"reach the evidence.",
		"",
		...fence([
			'REPO_ROOT="$(git rev-parse --show-toplevel)"',
			'CHANGE_NAME="${CHANGE_NAME:?set the change name being verified}"',
			'EVIDENCE_DIR="$REPO_ROOT/.review/$CHANGE_NAME"',
			'mkdir -p "$EVIDENCE_DIR"',
			'VERIFY_TMP="$(mktemp -d)"',
			'cd "$REPO_ROOT"',
		]),
		"",
		"## Boot / Start",
		"",
	);

	const boot: string[] = [];
	const happy: string[] = [];
	const failure: string[] = [];
	const cleanup: string[] = [];

	if (appKind === "cli") {
		if (plan.install) boot.push(plan.install);
		if (plan.cliBase) {
			boot.push(
				`${withArgs(plan.cliBase, "--help")} > "$EVIDENCE_DIR/boot.txt"`,
			);
			happy.push(
				`${withArgs(plan.cliBase, "--help")} | tee "$EVIDENCE_DIR/happy-path.txt"`,
			);
			failure.push(
				`if ${withArgs(plan.cliBase, "--definitely-invalid-flag")} > "$EVIDENCE_DIR/expected-failure.txt" 2>&1; then echo "expected a non-zero exit status"; exit 1; fi`,
			);
		}
	} else if (appKind === "web" || appKind === "api") {
		if (plan.start) {
			if (plan.install) boot.push(plan.install);
			boot.push(
				`PORT=${port} ${plan.start} > "$VERIFY_TMP/server.log" 2>&1 &`,
				"SERVER_PID=$!",
				"for attempt in $(seq 1 60); do",
				`  curl -fsS -o /dev/null ${baseUrl}/ && break`,
				"  sleep 1",
				"done",
				`curl -fsS -o /dev/null ${baseUrl}/`,
			);
			const route = profile.routes[0] ?? "/";
			happy.push(
				`curl -fsS ${baseUrl}${route} | tee "$EVIDENCE_DIR/happy-path.txt"`,
			);
			failure.push(
				`curl -sS -o /dev/null -w '%{http_code}\\n' ${baseUrl}/does-not-exist | tee "$EVIDENCE_DIR/expected-failure.txt"`,
				`grep -q '^4' "$EVIDENCE_DIR/expected-failure.txt"`,
			);
			cleanup.push(
				'kill "$SERVER_PID" 2>/dev/null || true',
				'wait "$SERVER_PID" 2>/dev/null || true',
			);
		}
	} else if (plan.start) {
		if (plan.install) boot.push(plan.install);
		boot.push(
			`${plan.start} > "$VERIFY_TMP/service.log" 2>&1 &`,
			"SERVICE_PID=$!",
			"for attempt in $(seq 1 30); do",
			'  kill -0 "$SERVICE_PID" 2>/dev/null || { echo "service exited early"; exit 1; }',
			'  [ -s "$VERIFY_TMP/service.log" ] && break',
			"  sleep 1",
			"done",
			'[ -s "$VERIFY_TMP/service.log" ]',
		);
		happy.push(
			'kill -0 "$SERVICE_PID"',
			'cp "$VERIFY_TMP/service.log" "$EVIDENCE_DIR/happy-path.txt"',
		);
		failure.push(
			"status=0",
			`timeout 20 ${withArgs(plan.start, "--definitely-invalid-flag")} > "$EVIDENCE_DIR/expected-failure.txt" 2>&1 || status=$?`,
			'if [ "$status" -eq 0 ] || [ "$status" -eq 124 ]; then echo "expected an immediate non-zero exit"; exit 1; fi',
		);
		cleanup.push(
			'kill "$SERVICE_PID" 2>/dev/null || true',
			'wait "$SERVICE_PID" 2>/dev/null || true',
		);
	}
	cleanup.push('rm -rf "${VERIFY_TMP:?}"');

	if (launchDetected && boot.length > 0) {
		out.push(
			appKind === "cli"
				? "Install once, then confirm the CLI starts and prints usage:"
				: appKind === "service"
					? "Start the service in the background from an empty state and wait until it is alive and logging:"
					: "Launch the app on an ephemeral port from an empty state and wait until it answers:",
			"",
			...fence(boot),
			"",
			appKind === "cli"
				? "Ready means the help command exits with status `0` and wrote `boot.txt`."
				: appKind === "service"
					? "Ready means the process is still alive and its log is non-empty. A process that merely started is not ready."
					: `Ready means \`${baseUrl}/\` returned HTTP \`200\`. A listening port alone is not ready.`,
		);
	} else {
		out.push(
			"No launch command was detected in `package.json`, `Makefile`, `pyproject.toml`,",
			"`Cargo.toml`, `go.mod`, `README.md`, or the entrypoint directories. Add a start",
			"script to the repository manifest, then regenerate this contract with `--force`.",
			"Until then this recipe cannot launch the app and the doctor check fails closed.",
		);
	}

	out.push("", "## Happy-Path Check", "");
	if (happy.length > 0) {
		out.push(
			appKind === "cli"
				? "Run the primary user command and assert exit status `0` with non-empty output:"
				: appKind === "service"
					? "Confirm the running service is alive and its log shows it processing startup:"
					: "Request the primary user-facing route and assert HTTP `200` with a non-empty body:",
			"",
			...fence(happy),
			"",
			"Then walk the journeys in the feature map (see Feature map below).",
		);
	} else {
		out.push(
			"Walk the journeys in the feature map once the launch command exists.",
		);
	}

	out.push("", "## Expected-Failure Check", "");
	if (failure.length > 0) {
		out.push(
			appKind === "cli"
				? "Invoke the command with an invalid flag and assert a non-zero exit status with an error message:"
				: appKind === "service"
					? "Start the service with an invalid flag and assert it exits at once with a non-zero status (not `0`, not a timeout):"
					: "Request an unknown route and assert a `4xx` status without a crash:",
			"",
			...fence(failure),
		);
	} else {
		out.push(
			"Exercise an invalid input once the launch command exists and assert a clean, deterministic failure.",
		);
	}

	out.push(
		"",
		"## Cleanup",
		"",
		"Remove only what this run created: the process it started (by its own pid,",
		"never by process name) and its scratch directory. Cleanup never touches",
		"`.review/` or `$EVIDENCE_DIR`.",
		"",
		...fence(cleanup),
		"",
		"## Self-proof",
		"",
		"A contract that was never executed is a draft. Prove this one end to end before",
		"relying on it:",
		"",
		'1. Run the doctor: `bun "${FACTORY_ROOT}/scripts/runtime-verify.ts" doctor "$REPO_ROOT"` and expect exit `0`.',
		"2. Launch the app with Boot / Start and reach the ready state.",
		"3. Drive at least one journey from the feature map and capture its output into `$EVIDENCE_DIR`.",
		"4. Run Cleanup, including after any failed attempt, so no process or port is stranded.",
		"5. Confirm the evidence still exists (next section), then record the self-proof flags.",
		"",
		"A failed step means the contract is wrong, not that the check can be weakened.",
		"Fix the step and run the whole sequence again.",
		"",
		"## Evidence survives cleanup",
		"",
		"Deleting temporary test data or stopping temporary servers must never delete",
		"recorded verification evidence. Evidence is written to `$EVIDENCE_DIR`",
		"(`.review/` plus the change name), scratch state to `$VERIFY_TMP`; the two never overlap.",
		"After Cleanup, assert every evidence file is still present and non-empty:",
		"",
		...fence([
			'test -s "$EVIDENCE_DIR/happy-path.txt"',
			'test -s "$EVIDENCE_DIR/expected-failure.txt"',
		]),
		"",
		"Only when both checks pass may the record step claim `--evidence-preserved true`.",
		"List in `--features` every feature slug the run actually drove.",
		"",
		"## Feature map",
		"",
		`The per-feature user journeys live in [${options.featureMapLabel}](${options.recipeToFeaturesLink}).`,
		"Each file states how a user reaches the feature, how to drive it, and the",
		"observable end state that proves it works:",
		"",
		...features.map(
			(feature) =>
				`- [${feature.title}](${options.recipeToFeaturesLink.replace(/README\.md$/, `${feature.slug}.md`)})`,
		),
		"",
		"## Recording Evidence",
		"",
		"Record bounded, scrubbed evidence (`<= 8 KiB`) for holdout review and release readiness:",
		"",
		...fence([
			'bun "${FACTORY_ROOT}/scripts/runtime-verify.ts" record "$REPO_ROOT" \\',
			'  --change "$CHANGE_NAME" --head "$(git rev-parse HEAD)" \\',
			`  --recipe "${options.recipePath}" --happy-path true --failure-case true \\`,
			"  --self-proof true --evidence-preserved true \\",
			`  --features ${features[0]?.slug ?? "primary-flow"} \\`,
			'  --status passed --output-file "$EVIDENCE_DIR/happy-path.txt"',
		]),
		"",
	);

	const readme = [
		"# Feature map",
		"",
		"User-point-of-view map of what this application does. It is the maintained",
		"source for what a verification run must cover. A proof that drives one",
		"convenient entry point is incomplete when this map lists others.",
		"",
		`Recipe: [verification contract](${options.featuresToRecipeLink})`,
		"",
		"## Features",
		"",
		...features.map(
			(feature) =>
				`- [${feature.title}](${feature.slug}.md): ${feature.summary}`,
		),
		"",
		"## Coverage rule",
		"",
		"Each feature file answers four questions from the user's side: what the",
		"feature is, how to reach it, how to drive it, and what observable end state",
		"proves it works. When a journey fails, record the reason under Gotchas and",
		"never weaken the journey to make it pass.",
		"",
	].join("\n");

	return {
		recipe: out.join("\n"),
		readme,
		features: features.map((feature) => ({
			slug: feature.slug,
			title: feature.title,
			content: renderFeatureFile(feature),
		})),
		prerequisites: plan.prerequisites,
		launchDetected,
	};
}
