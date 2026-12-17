import { dirname } from "node:path";
import { pathFirstRemedy, pathRemedy, samePath } from "./binary-probe";

const STRICT_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parseSemver(version: string): [number, number, number] | null {
	const match = STRICT_SEMVER.exec(version);
	if (!match) return null;
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isCompatibleBunVersion(
	minimum: string,
	found: string,
): boolean {
	const min = parseSemver(minimum);
	const current = parseSemver(found);
	if (!min || !current) return false;
	if (current[0] !== min[0]) return false;
	if (current[1] !== min[1]) return current[1] > min[1];
	return current[2] >= min[2];
}

export function expectedBunVersion(packageJson: string): string {
	try {
		const pkg = JSON.parse(packageJson) as { packageManager?: string };
		return pkg.packageManager?.replace(/^bun@/, "") ?? "";
	} catch {
		return "";
	}
}

export function bunInstallCommand(version: string): string {
	const pinned = version || "from package.json";
	if (!version) {
		return `install Bun ${pinned} (see factory/package.json packageManager)`;
	}
	return `curl -fsSL https://bun.sh/install | bash -s "bun-v${version}"`;
}

export interface BunPathContext {
	guiLaunched: boolean;
	installDir: string;
	runningOnPath: boolean;
	runningPath?: string;
	pathBun?: string | null;
	pinnedOffPath?: { path: string; dir: string; shadowed?: boolean } | null;
}

export function bunRuntimeDetail(
	expected: string,
	found: string,
	context?: BunPathContext,
): { present: boolean; exact: boolean; compatible: boolean; detail: string } {
	const exact = Boolean(found) && Boolean(expected) && found === expected;
	const compatible =
		Boolean(found) &&
		Boolean(expected) &&
		isCompatibleBunVersion(expected, found);
	if (!context) return plainBunRuntimeDetail(expected, found);
	if (compatible) {
		const versionLabel = exact
			? found
			: `${found} (compatible with ${expected})`;
		if (context.runningOnPath || !context.runningPath) {
			return { present: true, exact, compatible: true, detail: versionLabel };
		}
		const runningDir = dirname(context.runningPath);
		const detail = context.pathBun
			? `${versionLabel} at ${context.runningPath}, but PATH resolves bun to ${context.pathBun}; ${pathFirstRemedy(runningDir, dirname(context.pathBun))}`
			: `${versionLabel} at ${context.runningPath}, not on PATH; ${pathRemedy([runningDir])}`;
		return { present: true, exact, compatible: true, detail };
	}
	if (!context.guiLaunched) return plainBunRuntimeDetail(expected, found);
	const foundNote = found ? `; found ${found}` : "";
	if (
		context.pinnedOffPath?.shadowed &&
		context.pathBun &&
		samePath(context.pinnedOffPath.path, context.pathBun)
	) {
		return {
			present: Boolean(found),
			exact: false,
			compatible: false,
			detail: `pinned Bun ${expected} is at ${context.pathBun} and PATH resolves bun to it${foundNote}; start doctor with that bun so the pinned runtime runs the gates`,
		};
	}
	if (context.pinnedOffPath?.shadowed && context.pathBun) {
		return {
			present: Boolean(found),
			exact: false,
			compatible: false,
			detail: `pinned Bun ${expected} is at ${context.pinnedOffPath.path}, but PATH resolves bun to ${context.pathBun}${foundNote}; ${pathFirstRemedy(context.pinnedOffPath.dir, dirname(context.pathBun))}`,
		};
	}
	if (context.pinnedOffPath) {
		return {
			present: Boolean(found),
			exact: false,
			compatible: false,
			detail: `pinned Bun ${expected} is at ${context.pinnedOffPath.path}, but PATH does not resolve bun to it${foundNote}; ${pathRemedy([context.pinnedOffPath.dir])}`,
		};
	}
	const install = found
		? bunInstallCommand(expected)
		: `install Bun ${expected || "from package.json"}: ${bunInstallCommand(expected)}`;
	return {
		present: Boolean(found),
		exact: false,
		compatible: false,
		detail: `${install}${foundNote}. After installing, ${pathRemedy([context.installDir])}`,
	};
}

function plainBunRuntimeDetail(
	expected: string,
	found: string,
): { present: boolean; exact: boolean; compatible: boolean; detail: string } {
	if (!found) {
		return {
			present: false,
			exact: false,
			compatible: false,
			detail: `install Bun ${expected || "from package.json"}: ${bunInstallCommand(expected)}`,
		};
	}
	if (expected && found === expected) {
		return { present: true, exact: true, compatible: true, detail: found };
	}
	if (expected && isCompatibleBunVersion(expected, found)) {
		return {
			present: true,
			exact: false,
			compatible: true,
			detail: `${found} (compatible with ${expected})`,
		};
	}
	return {
		present: true,
		exact: false,
		compatible: false,
		detail: `${bunInstallCommand(expected)}; found ${found}. Restart the shell so the pinned bun is first on PATH`,
	};
}
