import { dirname } from "node:path";
import { pathFirstRemedy, pathRemedy, samePath } from "./binary-probe";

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
): { present: boolean; exact: boolean; detail: string } {
	const exact = Boolean(found) && Boolean(expected) && found === expected;
	if (!context) return plainBunRuntimeDetail(expected, found);
	if (exact) {
		if (context.runningOnPath || !context.runningPath) {
			return { present: true, exact: true, detail: found };
		}
		const runningDir = dirname(context.runningPath);
		const detail = context.pathBun
			? `${found} at ${context.runningPath}, but PATH resolves bun to ${context.pathBun}; ${pathFirstRemedy(runningDir, dirname(context.pathBun))}`
			: `${found} at ${context.runningPath}, not on PATH; ${pathRemedy([runningDir])}`;
		return { present: true, exact: true, detail };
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
			detail: `pinned Bun ${expected} is at ${context.pathBun} and PATH resolves bun to it${foundNote}; start doctor with that bun so the pinned runtime runs the gates`,
		};
	}
	if (context.pinnedOffPath?.shadowed && context.pathBun) {
		return {
			present: Boolean(found),
			exact: false,
			detail: `pinned Bun ${expected} is at ${context.pinnedOffPath.path}, but PATH resolves bun to ${context.pathBun}${foundNote}; ${pathFirstRemedy(context.pinnedOffPath.dir, dirname(context.pathBun))}`,
		};
	}
	if (context.pinnedOffPath) {
		return {
			present: Boolean(found),
			exact: false,
			detail: `pinned Bun ${expected} is at ${context.pinnedOffPath.path}, but PATH does not resolve bun to it${foundNote}; ${pathRemedy([context.pinnedOffPath.dir])}`,
		};
	}
	const install = found
		? bunInstallCommand(expected)
		: `install Bun ${expected || "from package.json"}: ${bunInstallCommand(expected)}`;
	return {
		present: Boolean(found),
		exact: false,
		detail: `${install}${foundNote}. After installing, ${pathRemedy([context.installDir])}`,
	};
}

function plainBunRuntimeDetail(
	expected: string,
	found: string,
): { present: boolean; exact: boolean; detail: string } {
	if (!found) {
		return {
			present: false,
			exact: false,
			detail: `install Bun ${expected || "from package.json"}: ${bunInstallCommand(expected)}`,
		};
	}
	if (expected && found === expected) {
		return { present: true, exact: true, detail: found };
	}
	return {
		present: true,
		exact: false,
		detail: `${bunInstallCommand(expected)}; found ${found}. Restart the shell so the pinned bun is first on PATH`,
	};
}
