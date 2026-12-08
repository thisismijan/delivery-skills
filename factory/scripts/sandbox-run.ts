import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { loadConfig } from "./config";
import type { DeliveryLevel } from "./levels";
import { safeGit } from "./safe-git";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const SANDBOX_CONFIRM_INVOCATION =
	"scripts/sandbox-run.ts confirm <repoRoot> <sandbox.json>";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const SANDBOX_CHECK_INVOCATION =
	"scripts/sandbox-run.ts check <repoRoot>";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const SANDBOX_RUN_INVOCATION =
	"scripts/sandbox-run.ts run <repoRoot> <worktree-path> <state-root> <run-id> <KEY> [--dry-run]";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const SANDBOX_STOP_INVOCATION =
	"scripts/sandbox-run.ts stop <repoRoot> <run-id> <KEY>";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const SANDBOX_REAP_INVOCATION = "scripts/sandbox-run.ts reap <repoRoot> <run-id>";

export const SANDBOX_PATH = ".delivery/sandbox.json";
export const SANDBOX_ENGINES = ["docker", "podman"] as const;
export const MAX_SANDBOX_ENV = 50;
export const MAX_SANDBOX_SETUP = 20;

const FACTORY_ROOT = resolve(import.meta.dir, "..");

const RESERVED_ENV = new Set([
	"DELIVERY_STATE_ROOT",
	"DELIVERY_WORKER_JOURNAL",
	"DELIVERY_SANDBOX",
	"DELIVERY_LEVEL",
	"FACTORY_ROOT",
	"HOME",
]);

const Argv = z.array(z.string().min(1)).min(1);

export const SandboxConfig = z
	.object({
		version: z.literal(1),
		engine: z.enum(SANDBOX_ENGINES),
		image: z
			.string()
			.regex(
				/^[a-z0-9][a-z0-9._/:@-]*$/,
				"must be an image reference with no spaces or options",
			),
		network: z.enum(["none", "open"]),
		env: z
			.array(
				z
					.string()
					.regex(/^[A-Z_][A-Z0-9_]*$/, "must be an environment variable name")
					.refine(
						(name) => !RESERVED_ENV.has(name),
						"is set by the sandbox runner",
					),
			)
			.max(MAX_SANDBOX_ENV),
		setup: z.array(Argv).max(MAX_SANDBOX_SETUP),
		worker: Argv,
		approval: z
			.object({
				who: z.string().trim().min(1),
				words: z.string().trim().min(1),
				at: z.string().datetime(),
			})
			.strict(),
	})
	.strict()
	.superRefine((config, ctx) => {
		if (new Set(config.env).size !== config.env.length) {
			ctx.addIssue({
				code: "custom",
				path: ["env"],
				message: "each variable is listed once",
			});
		}
		if (!config.worker.some((arg) => arg.includes("{key}"))) {
			ctx.addIssue({
				code: "custom",
				path: ["worker"],
				message: "the worker command must name the ticket with {key}",
			});
		}
	});
export type SandboxConfig = z.infer<typeof SandboxConfig>;

const Key = z.string().regex(/^[A-Z][A-Z0-9]+-\d+$/, "is not a ticket key");
const RunId = z
	.string()
	.regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/, "is not a run id");

export interface EngineRun {
	code: number;
	stdout: string;
	stderr: string;
}

export interface SandboxHost {
	which(name: string): string | null;
	engine(argv: string[]): EngineRun;
	attached(argv: string[]): Promise<number>;
	uid(): number;
	gid(): number;
}

export const realHost: SandboxHost = {
	which: (name) => Bun.which(name),
	engine(argv) {
		const proc = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" });
		return {
			code: proc.exitCode ?? 1,
			stdout: proc.stdout.toString(),
			stderr: proc.stderr.toString(),
		};
	},
	async attached(argv) {
		const proc = Bun.spawn(argv, {
			stdin: "ignore",
			stdout: "inherit",
			stderr: "inherit",
		});
		return await proc.exited;
	},
	uid: () => process.getuid?.() ?? 0,
	gid: () => process.getgid?.() ?? 0,
};

function git(cwd: string, args: string[]): EngineRun {
	return safeGit(cwd, args);
}

const OPTIONAL_COMMON_PATHS = ["modules", "remotes", "rr-cache"];

function lexists(path: string): boolean {
	return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

// Paths a worker could use to make the host run code through git or rewrite
// repository-wide settings: the shared config, hooks, info, and packed-refs
// (always), the shared modules, remotes, and rr-cache (when present), the
// worktree's pointer file, and its own git directory's links and config. Each
// is mounted read-only over the writable shared directory, so the worker can
// still commit but cannot plant anything.
export function protectedGitPaths(options: {
	common: string;
	gitDir: string;
	worktree: string;
}): string[] {
	return [
		join(options.common, "config"),
		join(options.common, "hooks"),
		join(options.common, "info"),
		join(options.common, "packed-refs"),
		...OPTIONAL_COMMON_PATHS.map((name) => join(options.common, name)).filter(
			lexists,
		),
		join(options.gitDir, "commondir"),
		join(options.gitDir, "gitdir"),
		join(options.gitDir, "config.worktree"),
		join(options.worktree, ".git"),
	];
}

// A mount source a worker could have replaced with a link to a host file is
// refused, so the engine never binds anything outside the repository.
export function assertPlainPath(path: string, kind?: "file" | "dir"): void {
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (!stat) throw new Error(`${path} is missing, so it cannot be protected.`);
	if (stat.isSymbolicLink() || realpathSync(path) !== path) {
		throw new Error(`${path} is a symbolic link; refusing to mount it.`);
	}
	if (kind === "file" && !stat.isFile()) {
		throw new Error(`${path} is not a regular file; refusing to mount it.`);
	}
	if (kind === "dir" && !stat.isDirectory()) {
		throw new Error(`${path} is not a directory; refusing to mount it.`);
	}
}

const BAD_REF_CHARS = "~^:?*[\\";

export function isSafeBranchName(name: string): boolean {
	if (!name || name === "@" || name.includes("..") || name.includes("@{")) {
		return false;
	}
	for (const char of name) {
		const code = char.charCodeAt(0);
		if (code <= 0x20 || code === 0x7f || BAD_REF_CHARS.includes(char)) {
			return false;
		}
	}
	return name
		.split("/")
		.every(
			(segment) =>
				segment.length > 0 &&
				!segment.startsWith(".") &&
				!segment.endsWith(".") &&
				!segment.endsWith(".lock"),
		);
}

function branchRef(common: string, branch: string): string {
	const heads = join(common, "refs", "heads");
	const ref = resolve(heads, branch);
	if (!isSafeBranchName(branch) || !ref.startsWith(`${heads}${sep}`)) {
		throw new Error(`The branch name ${JSON.stringify(branch)} is unsafe.`);
	}
	return ref;
}

function symbolicBranch(file: string, prefix: string): string | undefined {
	const stat = lstatSync(file, { throwIfNoEntry: false });
	if (!stat) return undefined;
	if (stat.isSymbolicLink() || !stat.isFile()) {
		throw new Error(`${file} is not a regular file; refusing to trust it.`);
	}
	const text = readFileSync(file, "utf8").trim();
	if (!text.startsWith("ref:")) return undefined;
	const target = text.slice("ref:".length).trim();
	if (!target.startsWith(prefix)) {
		throw new Error(`${file} points outside ${prefix}; refusing to trust it.`);
	}
	const branch = target.slice(prefix.length);
	if (!isSafeBranchName(branch)) {
		throw new Error(`${file} names an unsafe branch; refusing to trust it.`);
	}
	return branch;
}

function ensurePlainDirs(common: string, dir: string): void {
	let current = common;
	for (const segment of relative(common, dir).split(sep)) {
		current = join(current, segment);
		if (!lexists(current)) mkdirSync(current);
		assertPlainPath(current, "dir");
	}
}

// Every folder between the shared git directory and a protected file is bound
// onto itself, so a worker cannot rename a parent folder away from the
// read-only file mounted inside it and put its own file in that place.
export function pinnedGitDirs(
	common: string,
	paths: readonly string[],
): string[] {
	const dirs = new Set<string>();
	for (const path of paths) {
		for (
			let dir = dirname(path);
			dir.startsWith(`${common}${sep}`);
			dir = dirname(dir)
		) {
			dirs.add(dir);
		}
	}
	return [...dirs].sort();
}

// Main-checkout state a worker must not change: the shared HEAD and index,
// origin/HEAD, refs/replace (which can redirect any commit), and the
// default-branch ref files (main, master, and the
// branches the shared HEAD and origin/HEAD name). A packed default branch gets a loose ref file first,
// so packing refs cannot move it out from under the read-only mount. A worker
// checked out on a default branch is refused.
export function protectedSharedGitPaths(options: {
	common: string;
	gitDir: string;
	worktree: string;
}): string[] {
	const { common, gitDir, worktree } = options;
	const storage = git(worktree, ["config", "--get", "extensions.refStorage"]);
	if (
		(storage.code === 0 && storage.stdout.trim() !== "files") ||
		(storage.code !== 0 && storage.code !== 1)
	) {
		throw new Error(
			"The repository does not store refs as files, so its default branch cannot be protected.",
		);
	}
	const defaults = new Set<string>(["main", "master"]);
	const originHeadFile = join(common, "refs", "remotes", "origin", "HEAD");
	const originHead = symbolicBranch(originHeadFile, "refs/remotes/origin/");
	if (originHead) defaults.add(originHead);
	const mainHead = symbolicBranch(join(common, "HEAD"), "refs/heads/");
	if (mainHead) defaults.add(mainHead);
	const own = symbolicBranch(join(gitDir, "HEAD"), "refs/heads/");
	if (own && defaults.has(own)) {
		throw new Error(
			`The worktree is on the default branch ${own}; workers run on a feature branch or a detached HEAD.`,
		);
	}
	const paths = [join(common, "HEAD")];
	if (lexists(join(common, "index"))) paths.push(join(common, "index"));
	if (lexists(originHeadFile)) paths.push(originHeadFile);
	for (const branch of defaults) {
		const ref = branchRef(common, branch);
		if (!lexists(ref)) {
			const sha = git(worktree, [
				"rev-parse",
				"--verify",
				"--quiet",
				`refs/heads/${branch}`,
			]);
			if (sha.code !== 0) continue;
			const value = sha.stdout.trim();
			if (!/^[0-9a-f]{40,64}$/.test(value)) {
				throw new Error(
					`refs/heads/${branch} did not resolve to an object id.`,
				);
			}
			ensurePlainDirs(common, dirname(ref));
			writeFileSync(ref, `${value}\n`, { flag: "wx" });
		}
		paths.push(ref);
	}
	for (const path of paths) assertPlainPath(path, "file");
	const replace = join(common, "refs", "replace");
	ensurePlainDirs(common, replace);
	paths.push(replace);
	return paths;
}

function ensureProtectable(path: string, kind: "dir" | "file"): void {
	if (lexists(path)) return;
	if (kind === "dir") mkdirSync(path, { recursive: true });
	else writeFileSync(path, "");
}

export function confirmSandbox(
	repoRoot: string,
	input: unknown,
): SandboxConfig {
	const config = SandboxConfig.parse(input);
	const target = join(realpathSync(repoRoot), SANDBOX_PATH);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, `${JSON.stringify(config, null, "\t")}\n`);
	return config;
}

export function loadSandbox(repoRoot: string): SandboxConfig | undefined {
	const path = join(realpathSync(repoRoot), SANDBOX_PATH);
	if (!existsSync(path)) return undefined;
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf8"));
	} catch {
		throw new Error(`${SANDBOX_PATH} is not valid JSON.`);
	}
	const parsed = SandboxConfig.safeParse(raw);
	if (!parsed.success) {
		throw new Error(`${SANDBOX_PATH} is malformed; confirm it again.`);
	}
	return parsed.data;
}

export type SandboxState = "ready" | "not-configured" | "unusable";

export interface SandboxCheck {
	state: SandboxState;
	reasons: string[];
	engine?: string;
	image?: string;
	network?: "none" | "open";
}

export function checkSandbox(
	repoRoot: string,
	host: SandboxHost = realHost,
): SandboxCheck {
	let config: SandboxConfig | undefined;
	try {
		config = loadSandbox(repoRoot);
	} catch (error) {
		return {
			state: "unusable",
			reasons: [error instanceof Error ? error.message : String(error)],
		};
	}
	if (!config) {
		return {
			state: "not-configured",
			reasons: [
				`No ${SANDBOX_PATH} was confirmed, so workers run in plain worktrees.`,
			],
		};
	}
	const facts = {
		engine: config.engine,
		image: config.image,
		network: config.network,
	};
	const enginePath = host.which(config.engine);
	if (!enginePath) {
		return {
			state: "unusable",
			reasons: [`${config.engine} is not on PATH.`],
			...facts,
		};
	}
	const inspect = host.engine([
		enginePath,
		"image",
		"inspect",
		"--format",
		"{{.Id}}",
		config.image,
	]);
	if (inspect.code !== 0) {
		return {
			state: "unusable",
			reasons: [
				`The image ${config.image} is not available locally; pull or build it first.`,
			],
			...facts,
		};
	}
	return {
		state: "ready",
		reasons:
			config.network === "open"
				? ["Workers run in containers with unrestricted network access."]
				: ["Workers run in containers with no network access."],
		...facts,
	};
}

export function containerName(runId: string, key: string): string {
	return `delivery-${RunId.parse(runId)}-${Key.parse(key)}`.toLowerCase();
}

export interface SandboxPlan {
	name: string;
	create: string[];
	setup: string[][];
	worker: string[];
	remove: string[];
}

function commonDir(cwd: string): string {
	const run = git(cwd, ["rev-parse", "--git-common-dir"]);
	if (run.code !== 0) throw new Error(`${cwd} is not a git checkout.`);
	return realpathSync(resolve(cwd, run.stdout.trim()));
}

export function planSandbox(options: {
	repoRoot: string;
	worktreePath: string;
	stateRoot: string;
	runId: string;
	key: string;
	config: SandboxConfig;
	enginePath: string;
	uid: number;
	gid: number;
	factoryRoot?: string;
	level?: DeliveryLevel;
}): SandboxPlan {
	const key = Key.parse(options.key);
	const name = containerName(options.runId, key);
	if (!isAbsolute(options.stateRoot)) {
		throw new Error("The state root must be an absolute path.");
	}
	const root = realpathSync(options.repoRoot);
	const worktree = realpathSync(options.worktreePath);
	if (worktree === root) {
		throw new Error("The worktree is the main checkout; refusing to mount it.");
	}
	const top = git(worktree, ["rev-parse", "--show-toplevel"]);
	if (top.code !== 0 || realpathSync(top.stdout.trim()) !== worktree) {
		throw new Error(`${options.worktreePath} is not a worktree top level.`);
	}
	const common = commonDir(worktree);
	if (common !== commonDir(root)) {
		throw new Error(
			`${options.worktreePath} is not a worktree of this repository.`,
		);
	}
	const gitDirRun = git(worktree, ["rev-parse", "--git-dir"]);
	if (gitDirRun.code !== 0) {
		throw new Error(`${options.worktreePath} has no readable git directory.`);
	}
	const gitDir = realpathSync(resolve(worktree, gitDirRun.stdout.trim()));
	if (dirname(gitDir) !== join(common, "worktrees")) {
		throw new Error(
			`${options.worktreePath} points at a git directory outside the repository's worktrees folder.`,
		);
	}
	ensureProtectable(join(common, "hooks"), "dir");
	ensureProtectable(join(common, "info"), "dir");
	ensureProtectable(join(common, "packed-refs"), "file");
	ensureProtectable(join(gitDir, "config.worktree"), "file");
	const worktrees = join(common, "worktrees");
	assertPlainPath(worktrees, "dir");
	assertPlainPath(gitDir, "dir");
	const sharedReadOnly = protectedSharedGitPaths({ common, gitDir, worktree });
	const pinned = pinnedGitDirs(common, sharedReadOnly);
	for (const dir of pinned) assertPlainPath(dir, "dir");
	const readOnlyGit = [
		...protectedGitPaths({ common, gitDir, worktree }),
		...sharedReadOnly,
	];
	for (const path of readOnlyGit) assertPlainPath(path);
	const stateRoot = realpathSync(options.stateRoot);
	const workers = join(stateRoot, "workers", options.runId);
	mkdirSync(workers, { recursive: true });
	const journal = join(workers, `${key}.md`);
	const factoryRoot = realpathSync(options.factoryRoot ?? FACTORY_ROOT);
	const engine = options.enginePath;
	const create = [
		engine,
		"run",
		"--detach",
		"--name",
		name,
		"--label",
		`delivery.run=${options.runId}`,
		"--label",
		`delivery.key=${key}`,
		...(options.config.network === "none" ? ["--network", "none"] : []),
		"--cap-drop",
		"ALL",
		"--security-opt",
		"no-new-privileges",
		"--user",
		`${options.uid}:${options.gid}`,
		...(options.config.engine === "podman" ? ["--userns", "keep-id"] : []),
		"--workdir",
		worktree,
		"--volume",
		`${worktree}:${worktree}:rw`,
		"--volume",
		`${common}:${common}:rw`,
		"--volume",
		`${worktrees}:${worktrees}:ro`,
		"--volume",
		`${gitDir}:${gitDir}:rw`,
		...pinned.flatMap((dir) => ["--volume", `${dir}:${dir}:rw`]),
		...readOnlyGit.flatMap((path) => ["--volume", `${path}:${path}:ro`]),
		"--volume",
		`${stateRoot}:${stateRoot}:ro`,
		"--volume",
		`${workers}:${workers}:rw`,
		"--volume",
		`${factoryRoot}:${factoryRoot}:ro`,
		"--env",
		"HOME=/tmp",
		"--env",
		"DELIVERY_SANDBOX=1",
		"--env",
		`FACTORY_ROOT=${factoryRoot}`,
		"--env",
		`DELIVERY_STATE_ROOT=${stateRoot}`,
		"--env",
		`DELIVERY_WORKER_JOURNAL=${journal}`,
		...(options.level ? ["--env", `DELIVERY_LEVEL=${options.level}`] : []),
		...options.config.env.flatMap((variable) => ["--env", variable]),
		"--entrypoint",
		"sleep",
		options.config.image,
		"infinity",
	];
	const exec = (argv: string[]) => [
		engine,
		"exec",
		"--workdir",
		worktree,
		name,
		...argv,
	];
	return {
		name,
		create,
		setup: options.config.setup.map(exec),
		worker: exec(
			options.config.worker.map((arg) => arg.replaceAll("{key}", key)),
		),
		remove: [engine, "rm", "--force", name],
	};
}

export interface SandboxRunResult {
	name: string;
	exitCode: number;
	reasons: string[];
}

export async function runSandbox(
	plan: SandboxPlan,
	host: SandboxHost = realHost,
): Promise<SandboxRunResult> {
	const created = host.engine(plan.create);
	if (created.code !== 0) {
		host.engine(plan.remove);
		return {
			name: plan.name,
			exitCode: 1,
			reasons: [
				`The container did not start: ${created.stderr.trim() || "no detail"}.`,
			],
		};
	}
	try {
		for (const [index, step] of plan.setup.entries()) {
			const code = await host.attached(step);
			if (code !== 0) {
				return {
					name: plan.name,
					exitCode: 1,
					reasons: [`Setup step ${index + 1} failed with exit code ${code}.`],
				};
			}
		}
		const code = await host.attached(plan.worker);
		return {
			name: plan.name,
			exitCode: code,
			reasons: code === 0 ? [] : [`The worker exited with code ${code}.`],
		};
	} finally {
		host.engine(plan.remove);
	}
}

export function stopSandbox(
	repoRoot: string,
	runId: string,
	key: string,
	host: SandboxHost = realHost,
): { name: string; stopped: boolean } {
	const config = loadSandbox(repoRoot);
	if (!config) throw new Error(`No ${SANDBOX_PATH} was confirmed.`);
	const enginePath = host.which(config.engine);
	if (!enginePath) throw new Error(`${config.engine} is not on PATH.`);
	const name = containerName(runId, key);
	const removed = host.engine([enginePath, "rm", "--force", name]);
	return { name, stopped: removed.code === 0 };
}

function confirmedEngine(repoRoot: string, host: SandboxHost): string {
	const config = loadSandbox(repoRoot);
	if (!config) throw new Error(`No ${SANDBOX_PATH} was confirmed.`);
	const enginePath = host.which(config.engine);
	if (!enginePath) throw new Error(`${config.engine} is not on PATH.`);
	return enginePath;
}

function listLabelled(
	enginePath: string,
	label: string,
	host: SandboxHost,
): string[] {
	const listed = host.engine([
		enginePath,
		"ps",
		"--all",
		"--filter",
		`label=${label}`,
		"--format",
		"{{.Names}}",
	]);
	if (listed.code !== 0) {
		throw new Error(
			`The container engine could not list containers: ${listed.stderr.trim() || "unknown error"}`,
		);
	}
	return listed.stdout
		.split("\n")
		.map((name) => name.trim())
		.filter(Boolean);
}

// Containers left behind when a coordinator died: every container carrying
// that run's label is removed. Containers without the label are never touched.
export function reapSandbox(
	repoRoot: string,
	runId: string,
	host: SandboxHost = realHost,
): { runId: string; removed: string[]; failed: string[] } {
	const id = RunId.parse(runId);
	const enginePath = confirmedEngine(repoRoot, host);
	const removed: string[] = [];
	const failed: string[] = [];
	for (const name of listLabelled(enginePath, `delivery.run=${id}`, host)) {
		const result = host.engine([enginePath, "rm", "--force", name]);
		(result.code === 0 ? removed : failed).push(name);
	}
	return { runId: id, removed, failed };
}

const CONTAINER_NAME = /^delivery-(.+)-([a-z][a-z0-9]*-\d+)$/;

// Sandbox containers still present for any run, grouped by the run their name
// carries, for /delivery doctor.
export function leftoverContainers(
	repoRoot: string,
	host: SandboxHost = realHost,
): Record<string, string[]> {
	const enginePath = confirmedEngine(repoRoot, host);
	const byRun: Record<string, string[]> = {};
	for (const name of listLabelled(enginePath, "delivery.run", host)) {
		const run = name.match(CONTAINER_NAME)?.[1] ?? name;
		byRun[run] = [...(byRun[run] ?? []), name];
	}
	return byRun;
}

if (import.meta.main) {
	const [command, ...args] = process.argv.slice(2);
	try {
		if (command === "confirm" && args[0] && args[1]) {
			const config = confirmSandbox(
				args[0],
				JSON.parse(readFileSync(args[1], "utf8")),
			);
			console.log(
				JSON.stringify(
					{
						engine: config.engine,
						image: config.image,
						network: config.network,
					},
					null,
					2,
				),
			);
		} else if (command === "check" && args[0]) {
			const result = checkSandbox(args[0]);
			console.log(JSON.stringify(result, null, 2));
			process.exit(
				result.state === "ready"
					? 0
					: result.state === "not-configured"
						? 3
						: 1,
			);
		} else if (
			command === "run" &&
			args[0] &&
			args[1] &&
			args[2] &&
			args[3] &&
			args[4]
		) {
			const [repoRoot, worktreePath, stateRoot, runId, key] = args;
			const check = checkSandbox(repoRoot);
			if (check.state !== "ready") throw new Error(check.reasons.join(" "));
			const config = loadSandbox(repoRoot) as SandboxConfig;
			const plan = planSandbox({
				repoRoot,
				worktreePath,
				stateRoot,
				runId,
				key,
				config,
				enginePath: realHost.which(config.engine) as string,
				uid: realHost.uid(),
				gid: realHost.gid(),
				level: loadConfig().level,
			});
			if (args.includes("--dry-run")) {
				console.log(JSON.stringify(plan, null, 2));
			} else {
				const result = await runSandbox(plan);
				console.log(JSON.stringify(result, null, 2));
				process.exit(result.exitCode === 0 ? 0 : 1);
			}
		} else if (command === "reap" && args[0] && args[1]) {
			const result = reapSandbox(args[0], args[1]);
			console.log(JSON.stringify(result, null, 2));
			process.exit(result.failed.length > 0 ? 1 : 0);
		} else if (command === "stop" && args[0] && args[1] && args[2]) {
			console.log(
				JSON.stringify(stopSandbox(args[0], args[1], args[2]), null, 2),
			);
		} else {
			console.error(
				`usage: ${SANDBOX_CONFIRM_INVOCATION} | ${SANDBOX_CHECK_INVOCATION} | ${SANDBOX_RUN_INVOCATION} | ${SANDBOX_STOP_INVOCATION} | ${SANDBOX_REAP_INVOCATION}`,
			);
			process.exit(2);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
