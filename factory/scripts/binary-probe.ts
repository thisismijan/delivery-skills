import { constants, accessSync, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";

export interface ProbeContext {
	env: Record<string, string | undefined>;
	home: string;
	which: (name: string) => string | null;
	isExecutable?: (path: string) => boolean;
	versionOf?: (path: string) => string | null;
}

export type BinaryLocation =
	| { state: "on-path"; path: string }
	| { state: "off-path"; path: string; dir: string }
	| { state: "absent"; searched: string[] };

export type BinaryProbe = (
	name: string,
	extraDirs?: readonly string[],
) => BinaryLocation;

const VERSION_TIMEOUT_MS = 3000;

type Env = Record<string, string | undefined>;

function setValue(env: Env, key: string): string | undefined {
	const value = env[key]?.trim();
	return value && isAbsolute(value) ? value : undefined;
}

export function bunInstallDir(env: Env, home: string): string {
	const install = setValue(env, "BUN_INSTALL");
	return join(install ?? join(home, ".bun"), "bin");
}

function unique(dirs: readonly string[]): string[] {
	return [...new Set(dirs)].filter((dir) => isAbsolute(dir));
}

function ownedDirs(env: Env, home: string): string[] {
	const custom = setValue(env, "DELIVERY_BIN_DIR");
	return unique([
		...(custom ? [custom] : []),
		bunInstallDir(env, home),
		join(home, ".local", "bin"),
		join(home, "bin"),
	]);
}

export function userBinaryDirs(env: Env, home: string): string[] {
	const custom = setValue(env, "DELIVERY_BIN_DIR");
	return unique([
		...(custom ? [custom] : []),
		bunInstallDir(env, home),
		join(home, ".bun", "bin"),
		join(home, ".local", "bin"),
		join(home, "bin"),
		"/opt/homebrew/bin",
		"/usr/local/bin",
	]);
}

function pathEntries(env: Env): string[] {
	return (env.PATH ?? "")
		.split(delimiter)
		.filter(Boolean)
		.map((entry) => resolve(entry));
}

export function pathHoldsDir(env: Env, dir: string): boolean {
	return pathEntries(env).includes(resolve(dir));
}

export function samePath(a: string, b: string): boolean {
	const real = (path: string) => {
		try {
			return realpathSync(path);
		} catch {
			return resolve(path);
		}
	};
	return real(a) === real(b);
}

export function isGuiLaunchedHost(
	env: Env,
	home: string,
	interactive: boolean,
	bunOnPath = false,
): boolean {
	const entries = new Set(pathEntries(env));
	const noOwnedDir = !ownedDirs(env, home).some((dir) =>
		entries.has(resolve(dir)),
	);
	if (noOwnedDir) return !(interactive && bunOnPath);
	return (
		!interactive &&
		!bunOnPath &&
		!entries.has(resolve(bunInstallDir(env, home)))
	);
}

export function pathFirstRemedy(dir: string, before: string): string {
	return `put ${dir} before ${before} in the PATH of the desktop session environment, then quit and reopen the desktop application to reload that environment`;
}

export function pathRemedy(dirs: readonly string[]): string {
	return `add ${unique(dirs).join(" and ")} to the PATH of the desktop session environment, then quit and reopen the desktop application to reload that environment`;
}

function defaultIsExecutable(path: string): boolean {
	try {
		if (!statSync(path).isFile()) return false;
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export function defaultVersionOf(path: string): string | null {
	try {
		const result = Bun.spawnSync([path, "--version"], {
			stdout: "pipe",
			stderr: "ignore",
			timeout: VERSION_TIMEOUT_MS,
		});
		if (result.exitCode !== 0) return null;
		return result.stdout.toString().trim() || null;
	} catch {
		return null;
	}
}

export function locateBinary(
	name: string,
	context: ProbeContext,
	extraDirs: readonly string[] = [],
): BinaryLocation {
	const onPath = context.which(name);
	if (onPath) return { state: "on-path", path: onPath };
	const isExecutable = context.isExecutable ?? defaultIsExecutable;
	const onPathDirs = new Set(pathEntries(context.env));
	const searched: string[] = [];
	const dirs = unique([
		...extraDirs,
		...userBinaryDirs(context.env, context.home),
	]);
	for (const dir of dirs) {
		if (onPathDirs.has(resolve(dir))) continue;
		searched.push(dir);
		const path = join(dir, name);
		if (isExecutable(path)) return { state: "off-path", path, dir };
	}
	return { state: "absent", searched };
}

export function createBinaryProbe(context: ProbeContext): BinaryProbe {
	return (name, extraDirs) => locateBinary(name, context, extraDirs);
}

export function pinnedBunOffPath(
	expectedVersion: string,
	context: ProbeContext,
	matches: (foundVersion: string) => boolean = (foundVersion) =>
		foundVersion === expectedVersion,
): { path: string; dir: string; shadowed: boolean } | null {
	const isExecutable = context.isExecutable ?? defaultIsExecutable;
	const versionOf = context.versionOf ?? defaultVersionOf;
	for (const dir of userBinaryDirs(context.env, context.home)) {
		const path = join(dir, "bun");
		if (!isExecutable(path)) continue;
		const foundVersion = versionOf(path);
		if (foundVersion && matches(foundVersion)) {
			return { path, dir, shadowed: pathHoldsDir(context.env, dir) };
		}
	}
	return null;
}
