import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";

export const AGENT_SUMMARY_PRELOAD_RELATIVE = "host/no-agent-summary.js";

type JsonObject = Record<string, unknown>;

const GUARDED_MATCHERS = [
	"Bash",
	"mcp__.*",
	"Edit|Write|MultiEdit|NotebookEdit",
] as const;

function preloadFlag(scriptPath: string): string {
	return `--preload ${scriptPath.replace(/([\s"'\\])/g, "\\$1")}`;
}

function legacyPreloadPattern(scriptPath: string): RegExp | undefined {
	const legacy = [
		`--preload ${scriptPath}`,
		`--preload "${scriptPath}"`,
	].filter((form) => form !== preloadFlag(scriptPath));
	if (legacy.length === 0) return undefined;
	const alternatives = legacy
		.map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
		.join("|");
	return new RegExp(`(?:^|\\s)(?:${alternatives})(?=\\s|$)`, "g");
}

function withoutLegacyPreload(options: string, scriptPath: string): string {
	const pattern = legacyPreloadPattern(scriptPath);
	if (!pattern) return options.trim();
	return options
		.split(pattern)
		.map((part) => part.trim())
		.filter(Boolean)
		.join(" ");
}

function record(value: unknown): JsonObject {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("Claude settings must be a JSON object");
	}
	return value as JsonObject;
}

export function mergeClaudeMutationHook(
	input: unknown,
	command: string,
): JsonObject {
	const settings = structuredClone(record(input));
	const hooks = settings.hooks === undefined ? {} : record(settings.hooks);
	settings.hooks = hooks;
	const preToolUse =
		hooks.PreToolUse === undefined
			? []
			: Array.isArray(hooks.PreToolUse)
				? structuredClone(hooks.PreToolUse)
				: (() => {
						throw new Error(
							"Claude settings hooks.PreToolUse must be an array",
						);
					})();
	hooks.PreToolUse = preToolUse;

	for (const matcher of GUARDED_MATCHERS) {
		let entry = preToolUse.find(
			(candidate) =>
				typeof candidate === "object" &&
				candidate !== null &&
				(candidate as JsonObject).matcher === matcher,
		) as JsonObject | undefined;
		if (!entry) {
			entry = { matcher, hooks: [] };
			preToolUse.push(entry);
		}
		const commands =
			entry.hooks === undefined
				? []
				: Array.isArray(entry.hooks)
					? entry.hooks
					: (() => {
							throw new Error(
								`Claude settings ${matcher} hook collection must be an array`,
							);
						})();
		entry.hooks = commands;
		if (
			!commands.some(
				(hook) =>
					typeof hook === "object" &&
					hook !== null &&
					(hook as JsonObject).type === "command" &&
					(hook as JsonObject).command === command,
			)
		) {
			commands.push({ type: "command", command });
		}
	}
	return settings;
}

export function claudeStopHookCommand(factoryRoot: string): string {
	return `bun ${JSON.stringify(join(factoryRoot, "scripts", "stop-verify.ts"))}`;
}

export function mergeClaudeStopHook(
	input: unknown,
	command: string,
): JsonObject {
	const settings = structuredClone(record(input));
	const hooks = settings.hooks === undefined ? {} : record(settings.hooks);
	settings.hooks = hooks;
	const stop =
		hooks.Stop === undefined
			? []
			: Array.isArray(hooks.Stop)
				? structuredClone(hooks.Stop)
				: (() => {
						throw new Error("Claude settings hooks.Stop must be an array");
					})();
	hooks.Stop = stop;

	const alreadyPresent = stop.some((entry) => {
		if (typeof entry !== "object" || entry === null) return false;
		const nested = (entry as JsonObject).hooks;
		return (
			Array.isArray(nested) &&
			nested.some(
				(hook) =>
					typeof hook === "object" &&
					hook !== null &&
					(hook as JsonObject).type === "command" &&
					(hook as JsonObject).command === command,
			)
		);
	});
	if (!alreadyPresent) {
		stop.push({ hooks: [{ type: "command", command }] });
	}
	return settings;
}

export function claudeSettingsContainStopHook(
	input: unknown,
	factoryRoot: string,
): boolean {
	try {
		const stop = record(record(input).hooks).Stop;
		if (!Array.isArray(stop)) return false;
		const script = join(factoryRoot, "scripts", "stop-verify.ts");
		return stop.some((entry) => {
			if (typeof entry !== "object" || entry === null) return false;
			const nested = (entry as JsonObject).hooks;
			return (
				Array.isArray(nested) &&
				nested.some((hook) => {
					if (typeof hook !== "object" || hook === null) return false;
					const { type, command } = hook as JsonObject;
					return (
						type === "command" &&
						typeof command === "string" &&
						command.includes(script)
					);
				})
			);
		});
	} catch {
		return false;
	}
}

export function bunOptionsWithPreload(
	current: unknown,
	scriptPath: string,
): string {
	if (
		!isAbsolute(scriptPath) ||
		scriptPath.includes("\n") ||
		scriptPath.includes("\0")
	) {
		throw new Error("preload path must be an absolute file path");
	}
	const flag = preloadFlag(scriptPath);
	if (current === undefined) return flag;
	if (typeof current !== "string") {
		throw new Error("Claude settings env.BUN_OPTIONS must be text");
	}
	const existing = withoutLegacyPreload(current, scriptPath);
	if (!existing) return flag;
	if (existing.includes(flag)) return existing;
	return `${existing} ${flag}`;
}

export function mergeClaudeAgentSummaryPreload(
	input: unknown,
	scriptPath: string,
): JsonObject {
	const settings = structuredClone(record(input));
	const env = settings.env === undefined ? {} : record(settings.env);
	settings.env = env;
	env.BUN_OPTIONS = bunOptionsWithPreload(env.BUN_OPTIONS, scriptPath);
	return settings;
}

export function removeClaudeAgentSummaryPreload(
	input: unknown,
	scriptPath: string,
): { settings: JsonObject; changed: boolean } {
	const settings = structuredClone(record(input));
	if (settings.env === undefined) return { settings, changed: false };
	const env = record(settings.env);
	const options = env.BUN_OPTIONS;
	if (typeof options !== "string") return { settings, changed: false };
	const flag = preloadFlag(scriptPath);
	const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const stripped = withoutLegacyPreload(
		options.replace(new RegExp(`(?:^|\\s)${escaped}(?=\\s|$)`, "g"), ""),
		scriptPath,
	);
	if (stripped === options.trim() && !options.includes(flag)) {
		return { settings, changed: false };
	}
	const { BUN_OPTIONS: _removed, ...rest } = env;
	const nextEnv = stripped ? { ...rest, BUN_OPTIONS: stripped } : rest;
	const { env: _env, ...others } = settings;
	const next =
		Object.keys(nextEnv).length > 0 ? { ...others, env: nextEnv } : others;
	return { settings: next, changed: true };
}

export function claudeSettingsCarryPreload(
	input: unknown,
	scriptPath: string,
): boolean {
	try {
		const env = record(input).env;
		if (env === undefined) return false;
		const options = record(env).BUN_OPTIONS;
		return (
			typeof options === "string" &&
			options.includes(preloadFlag(scriptPath)) &&
			legacyPreloadPattern(scriptPath)?.test(options) !== true
		);
	} catch {
		return false;
	}
}

export function claudeSettingsContainGuard(
	input: unknown,
	factoryRoot: string,
): boolean {
	try {
		const preToolUse = record(record(input).hooks).PreToolUse;
		if (!Array.isArray(preToolUse)) return false;
		const script = join(factoryRoot, "scripts", "commit-guard.ts");
		return GUARDED_MATCHERS.every((matcher) =>
			preToolUse.some((entry) => {
				if (typeof entry !== "object" || entry === null) return false;
				const { matcher: entryMatcher, hooks } = entry as JsonObject;
				return (
					entryMatcher === matcher &&
					Array.isArray(hooks) &&
					hooks.some((hook) => {
						if (typeof hook !== "object" || hook === null) return false;
						const { type, command } = hook as JsonObject;
						return (
							type === "command" &&
							typeof command === "string" &&
							command.includes(script)
						);
					})
				);
			}),
		);
	} catch {
		return false;
	}
}

export async function installClaudeMutationHook(
	settingsPath: string,
	factoryRoot: string,
	evidencePath: string,
	preloadPath?: string,
): Promise<void> {
	const command = `bun ${JSON.stringify(join(factoryRoot, "scripts", "commit-guard.ts"))}`;
	let current: unknown = {};
	try {
		current = JSON.parse(await readFile(settingsPath, "utf8")) as unknown;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	let merged = mergeClaudeMutationHook(current, command);
	merged = mergeClaudeStopHook(merged, claudeStopHookCommand(factoryRoot));
	if (preloadPath) {
		merged = mergeClaudeAgentSummaryPreload(merged, preloadPath);
	}
	await mkdir(dirname(settingsPath), { recursive: true });
	try {
		await copyFile(settingsPath, `${settingsPath}.delivery-backup`);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const temporary = `${settingsPath}.delivery-${process.pid}.tmp`;
	await writeFile(temporary, `${JSON.stringify(merged, null, 2)}\n`, {
		mode: 0o600,
	});
	await rename(temporary, settingsPath);

	const persisted = JSON.parse(await readFile(settingsPath, "utf8")) as unknown;
	if (!claudeSettingsContainGuard(persisted, factoryRoot))
		throw new Error("Claude mutation hook verification failed");
	if (!claudeSettingsContainStopHook(persisted, factoryRoot))
		throw new Error("Claude stop verification hook verification failed");
	if (preloadPath && !claudeSettingsCarryPreload(persisted, preloadPath)) {
		throw new Error("Claude agent-summary preload verification failed");
	}
	await writeFile(evidencePath, "verified\n");
}

if (import.meta.main) {
	const [settingsPath, factoryRoot, evidencePath, preloadPath] =
		process.argv.slice(2);
	if (!settingsPath || !factoryRoot || !evidencePath) {
		console.error(
			"usage: claude-settings.ts <settings.json> <factory-root> <evidence-file> [preload.js]",
		);
		process.exit(2);
	}
	try {
		await installClaudeMutationHook(
			settingsPath,
			factoryRoot,
			evidencePath,
			preloadPath,
		);
		console.log(`Claude mutation hook -> ${settingsPath}`);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
