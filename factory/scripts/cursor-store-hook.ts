import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import {
	cursorHookCommand,
	cursorHooksContainGuard,
	mergeCursorMutationHook,
	writeCursorHooksFile,
} from "./cursor-settings";
import { loadRuntimeManifest } from "./runtime-manifest";

export type StoreHookStatus = "created" | "merged" | "unchanged";

export const DEFAULT_AGENT_STORE = "/cursor/stores/user/skills";

const PROBE_TIMEOUT_MS = 10_000;
const EVIDENCE_FILE = ".mutation-guard-enforced";
const PROBE_PAYLOAD = JSON.stringify({
	command: "gh pr merge 1",
	cwd: ".",
	sandbox: false,
});

export function isMountedStoreRoot(
	factoryRoot: string,
	env: Record<string, string | undefined>,
): boolean {
	const store = resolve(env.CURSOR_AGENT_STORE || DEFAULT_AGENT_STORE);
	const inside = relative(store, resolve(factoryRoot));
	return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
}

function shellWord(value: string): string {
	return /["\\$`!]/.test(value)
		? `'${value.replaceAll("'", "'\\''")}'`
		: `"${value}"`;
}

export function storeHookBootstrapCommand(
	factoryRoot: string,
	hooksPath?: string,
): string {
	const root = resolve(factoryRoot);
	const base = `bun ${shellWord(join(root, "scripts", "cursor-store-hook.ts"))} bootstrap ${shellWord(root)}`;
	return hooksPath
		? `${base} --hooks-file ${shellWord(resolve(hooksPath))}`
		: base;
}

async function guardProblems(factoryRoot: string): Promise<string[]> {
	const problems: string[] = [];
	try {
		const manifest = await loadRuntimeManifest(
			join(factoryRoot, "runtime-manifest.json"),
		);
		const guard = manifest.capabilities["mutation.guard"];
		if (guard?.enforcement !== "enforced") {
			problems.push(
				"runtime-manifest.json does not mark mutation.guard enforced",
			);
		} else if (!guard.invocation?.includes("cursor")) {
			problems.push(
				"runtime-manifest.json mutation.guard is not the cursor guard",
			);
		}
	} catch {
		problems.push("runtime-manifest.json is missing or invalid");
	}
	if (!existsSync(join(factoryRoot, EVIDENCE_FILE))) {
		problems.push(`${EVIDENCE_FILE} evidence file is missing`);
	}
	if (!existsSync(join(factoryRoot, "scripts", "commit-guard.ts"))) {
		problems.push("scripts/commit-guard.ts is missing");
	}
	return problems;
}

async function guardProbeProblem(
	factoryRoot: string,
): Promise<string | undefined> {
	const proc = Bun.spawn(
		[
			"bun",
			join(factoryRoot, "scripts", "commit-guard.ts"),
			"--protocol",
			"cursor",
		],
		{
			stdin: new Blob([PROBE_PAYLOAD]).stream(),
			stdout: "pipe",
			stderr: "ignore",
		},
	);
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		proc.kill();
	}, PROBE_TIMEOUT_MS);
	let stdout: string;
	let exitCode: number;
	try {
		stdout = await new Response(proc.stdout).text();
		exitCode = await proc.exited;
	} finally {
		clearTimeout(timer);
	}
	if (timedOut) return "The store guard did not answer in time";
	if (exitCode !== 0)
		return `The store guard crashed with exit code ${exitCode}`;
	let permission: unknown;
	try {
		permission = (JSON.parse(stdout) as { permission?: unknown }).permission;
	} catch {
		return "The store guard did not return valid JSON";
	}
	return permission === "deny"
		? undefined
		: "The store guard did not deny a merge command, so enforcement is not verified";
}

export async function bootstrapStoreHook(options: {
	factoryRoot: string;
	hooksPath: string;
}): Promise<{ status: StoreHookStatus; hooksPath: string }> {
	const factoryRoot = resolve(options.factoryRoot);
	const hooksPath = resolve(options.hooksPath);
	const problems = await guardProblems(factoryRoot);
	if (problems.length > 0) {
		throw new Error(
			`The store has no enforced guard evidence: ${problems.join("; ")}`,
		);
	}
	const probeProblem = await guardProbeProblem(factoryRoot);
	if (probeProblem !== undefined) throw new Error(probeProblem);

	let current: unknown;
	let existed = true;
	try {
		current = JSON.parse(await readFile(hooksPath, "utf8")) as unknown;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		existed = false;
		current = {};
	}
	const merged = mergeCursorMutationHook(
		current,
		cursorHookCommand(factoryRoot),
	);
	if (
		existed &&
		JSON.stringify(merged) === JSON.stringify(current) &&
		cursorHooksContainGuard(current, factoryRoot)
	) {
		return { status: "unchanged", hooksPath };
	}
	await writeCursorHooksFile(hooksPath, merged, factoryRoot);
	return { status: existed ? "merged" : "created", hooksPath };
}

function usage(): never {
	console.error(
		"usage: cursor-store-hook.ts bootstrap <factory-root> [--hooks-file <path>]",
	);
	process.exit(2);
}

if (import.meta.main) {
	const [command, factoryRoot, ...rest] = process.argv.slice(2);
	if (command !== "bootstrap" || !factoryRoot) usage();
	let flagged: string | undefined;
	if (rest.length === 2 && rest[0] === "--hooks-file" && rest[1]) {
		flagged = rest[1];
	} else if (rest.length > 0) {
		usage();
	}
	const hooksPath =
		flagged ||
		process.env.CURSOR_HOOKS_FILE ||
		join(homedir(), ".cursor", "hooks.json");
	try {
		const result = await bootstrapStoreHook({
			factoryRoot,
			hooksPath,
		});
		if (result.status === "unchanged") {
			console.log(`Cursor mutation hook unchanged -> ${hooksPath}`);
		} else {
			console.log(`Cursor mutation hook ${result.status} -> ${hooksPath}`);
			console.log("Reload Cursor so hooks.json is loaded.");
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
