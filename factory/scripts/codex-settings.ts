import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

type JsonObject = Record<string, unknown>;

const GUARDED_MATCHERS = ["Bash", "mcp__.*", "Edit|Write|apply_patch"] as const;

function record(value: unknown): JsonObject {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("Codex hooks must be a JSON object");
	}
	return value as JsonObject;
}

export function codexHookCommand(factoryRoot: string): string {
	return `bun ${JSON.stringify(join(factoryRoot, "scripts", "commit-guard.ts"))} --protocol codex`;
}

export function codexStopHookCommand(factoryRoot: string): string {
	return `bun ${JSON.stringify(join(factoryRoot, "scripts", "stop-verify.ts"))} --protocol codex`;
}

export function mergeCodexStopHook(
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
						throw new Error("Codex hooks.Stop must be an array");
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

export function codexHooksContainStopHook(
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
						command.includes(script) &&
						command.includes("--protocol codex")
					);
				})
			);
		});
	} catch {
		return false;
	}
}

export function mergeCodexMutationHook(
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
						throw new Error("Codex hooks.PreToolUse must be an array");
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
								`Codex hooks ${matcher} hook collection must be an array`,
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

export function codexHooksContainGuard(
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
							command.includes(script) &&
							command.includes("--protocol codex")
						);
					})
				);
			}),
		);
	} catch {
		return false;
	}
}

export async function installCodexMutationHook(
	hooksPath: string,
	factoryRoot: string,
	evidencePath: string,
): Promise<void> {
	const command = codexHookCommand(factoryRoot);
	let current: unknown = {};
	try {
		current = JSON.parse(await readFile(hooksPath, "utf8")) as unknown;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const merged = mergeCodexStopHook(
		mergeCodexMutationHook(current, command),
		codexStopHookCommand(factoryRoot),
	);
	await mkdir(dirname(hooksPath), { recursive: true });
	try {
		await copyFile(hooksPath, `${hooksPath}.delivery-backup`);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const temporary = `${hooksPath}.delivery-${process.pid}.tmp`;
	await writeFile(temporary, `${JSON.stringify(merged, null, 2)}\n`, {
		mode: 0o600,
	});
	await rename(temporary, hooksPath);

	const persisted = JSON.parse(await readFile(hooksPath, "utf8")) as unknown;
	if (!codexHooksContainGuard(persisted, factoryRoot)) {
		throw new Error("Codex mutation hook verification failed");
	}
	if (!codexHooksContainStopHook(persisted, factoryRoot)) {
		throw new Error("Codex stop verification hook verification failed");
	}
	await writeFile(evidencePath, "verified\n");
}

if (import.meta.main) {
	const [hooksPath, factoryRoot, evidencePath] = process.argv.slice(2);
	if (!hooksPath || !factoryRoot || !evidencePath) {
		console.error(
			"usage: codex-settings.ts <hooks.json> <factory-root> <evidence-file>",
		);
		process.exit(2);
	}
	try {
		await installCodexMutationHook(hooksPath, factoryRoot, evidencePath);
		console.log(`Codex mutation hook -> ${hooksPath}`);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
