import { readFile } from "node:fs/promises";
import { z } from "zod";
import {
	type HostUsageSnapshot,
	HostUsageSnapshotSchema,
	readHostUsage,
	snapshotFromHostUsage,
} from "./host-usage-reader";
import { resolveActiveHost } from "./ledger-store";
import type { SessionProvider } from "./monitor-types";
import { type Usage, Usage as UsageSchema } from "./routing-observation";

export const UsageTimer = z.object({
	startedAt: z.string().min(1),
	startedMs: z.number().int().nonnegative(),
	startSnapshot: HostUsageSnapshotSchema.optional(),
});
export type UsageTimer = z.infer<typeof UsageTimer>;

export const HostUsage = z
	.object({
		inputTokens: z.number().int().nonnegative().optional(),
		outputTokens: z.number().int().nonnegative().optional(),
		cachedInputTokens: z.number().int().nonnegative().optional(),
		totalTokens: z.number().int().nonnegative().optional(),
		costUsd: z.number().nonnegative().optional(),
	})
	.strict();
export type HostUsage = z.infer<typeof HostUsage>;

export function startUsageTimer(
	nowMs = Date.now(),
	startSnapshot?: HostUsageSnapshot,
): UsageTimer {
	return UsageTimer.parse({
		startedAt: new Date(nowMs).toISOString(),
		startedMs: nowMs,
		...(startSnapshot !== undefined ? { startSnapshot } : {}),
	});
}

export function byteLength(contents: string | Uint8Array): number {
	return typeof contents === "string"
		? Buffer.byteLength(contents, "utf8")
		: contents.byteLength;
}

export function captureUsage(input: {
	timer: UsageTimer;
	endedMs?: number;
	host?: HostUsage;
	inputs?: Array<string | Uint8Array>;
	outputs?: Array<string | Uint8Array>;
}): Usage {
	const timer = UsageTimer.parse(input.timer);
	const endedMs = input.endedMs ?? Date.now();
	const wallTimeMs = Math.max(0, endedMs - timer.startedMs);
	const host = input.host ? HostUsage.parse(input.host) : undefined;
	const inputChars = (input.inputs ?? []).reduce(
		(sum, item) => sum + byteLength(item),
		0,
	);
	const outputChars = (input.outputs ?? []).reduce(
		(sum, item) => sum + byteLength(item),
		0,
	);
	const hasTokens =
		host?.inputTokens !== undefined ||
		host?.outputTokens !== undefined ||
		host?.cachedInputTokens !== undefined ||
		host?.totalTokens !== undefined;
	const hasChars =
		(input.inputs?.length ?? 0) > 0 || (input.outputs?.length ?? 0) > 0;
	const usage: Usage = {
		source: hasTokens ? "tokens" : hasChars ? "characters" : "unavailable",
		wallTimeMs,
		startedAt: timer.startedAt,
		endedAt: new Date(endedMs).toISOString(),
	};
	if (host?.inputTokens !== undefined) usage.inputTokens = host.inputTokens;
	if (host?.outputTokens !== undefined) usage.outputTokens = host.outputTokens;
	if (host?.cachedInputTokens !== undefined) {
		usage.cachedInputTokens = host.cachedInputTokens;
	}
	if (host?.totalTokens !== undefined) usage.totalTokens = host.totalTokens;
	if (host?.costUsd !== undefined) usage.costUsd = host.costUsd;
	if (hasChars) {
		usage.inputChars = inputChars;
		usage.outputChars = outputChars;
	}
	return UsageSchema.parse(usage);
}

export async function captureHostUsage(input: {
	timer: UsageTimer;
	repoRoot: string;
	host?: string;
	sessionId?: string;
	sinceIso?: string;
	manifestPath?: string;
	env?: Record<string, string | undefined>;
	endedMs?: number;
	inputs?: Array<string | Uint8Array>;
	outputs?: Array<string | Uint8Array>;
	providers?: readonly SessionProvider[];
}): Promise<Usage> {
	const timer = UsageTimer.parse(input.timer);
	const env = input.env ?? process.env;
	const resolvedHost =
		input.host ??
		resolveActiveHost({
			manifestPath: input.manifestPath,
			env,
		});
	const sessionId = input.sessionId ?? timer.startSnapshot?.sessionId;
	const sinceIso =
		input.sinceIso ?? (sessionId === undefined ? timer.startedAt : undefined);
	const result = await readHostUsage({
		host: resolvedHost,
		repoRoot: input.repoRoot,
		sessionId,
		sinceIso,
		startSnapshot: timer.startSnapshot,
		env,
		now: input.endedMs !== undefined ? new Date(input.endedMs) : undefined,
		providers: input.providers,
	});
	const host: HostUsage | undefined =
		result.source === "tokens"
			? {
					totalTokens: result.totalTokens,
					...(result.inputTokens !== undefined
						? { inputTokens: result.inputTokens }
						: {}),
					...(result.outputTokens !== undefined
						? { outputTokens: result.outputTokens }
						: {}),
					...(result.cachedInputTokens !== undefined
						? { cachedInputTokens: result.cachedInputTokens }
						: {}),
				}
			: undefined;
	return captureUsage({
		timer,
		endedMs: input.endedMs,
		host,
		inputs: input.inputs,
		outputs: input.outputs,
	});
}

function takeFlag(args: string[], name: string): string | undefined {
	const index = args.indexOf(name);
	if (index < 0) return undefined;
	const value = args[index + 1];
	if (!value) {
		throw new Error(`${name} needs a value`);
	}
	args.splice(index, 2);
	return value;
}

function takeBool(args: string[], name: string): boolean {
	const index = args.indexOf(name);
	if (index < 0) return false;
	args.splice(index, 1);
	return true;
}

function takeRepeat(args: string[], name: string): string[] {
	const values: string[] = [];
	let index = args.indexOf(name);
	while (index >= 0) {
		const value = args[index + 1];
		if (!value) throw new Error(`${name} needs a path`);
		values.push(value);
		args.splice(index, 2);
		index = args.indexOf(name);
	}
	return values;
}

if (import.meta.main) {
	const [command, ...rest] = process.argv.slice(2);
	try {
		if (command === "start") {
			const args = [...rest];
			const fromHost = takeBool(args, "--from-host");
			const repoRoot = takeFlag(args, "--repo") ?? process.cwd();
			const hostAdapter = takeFlag(args, "--adapter");
			const sessionId = takeFlag(args, "--session");
			const manifestPath = takeFlag(args, "--manifest");
			const timerFile = args[0];
			if (!timerFile || args.length !== 1) {
				console.error(
					"usage: capture-usage start <timer.json> [--from-host] [--repo <repo-root>] [--adapter <host>] [--session <id>] [--manifest <path>]",
				);
				process.exit(2);
			}
			const nowMs = Date.now();
			let startSnapshot: HostUsageSnapshot | undefined;
			if (fromHost) {
				const resolvedHost =
					hostAdapter ??
					resolveActiveHost({
						manifestPath,
						env: process.env,
					});
				const hostResult = await readHostUsage({
					host: resolvedHost,
					repoRoot,
					sessionId,
					env: process.env,
					now: new Date(nowMs),
				});
				if (hostResult.source === "tokens") {
					startSnapshot = snapshotFromHostUsage(
						hostResult,
						new Date(nowMs).toISOString(),
					);
				}
			}
			const timer = startUsageTimer(nowMs, startSnapshot);
			await Bun.write(timerFile, `${JSON.stringify(timer, null, 2)}\n`);
			console.log(
				JSON.stringify({ path: timerFile, startedAt: timer.startedAt }),
			);
			process.exit(0);
		}
		if (command === "finish") {
			const args = [...rest];
			const hostFile = takeFlag(args, "--host");
			const fromHost = takeBool(args, "--from-host");
			const repoRoot = takeFlag(args, "--repo") ?? process.cwd();
			const hostAdapter = takeFlag(args, "--adapter");
			const sessionId = takeFlag(args, "--session");
			const sinceIso = takeFlag(args, "--since");
			const manifestPath = takeFlag(args, "--manifest");
			const inputFiles = takeRepeat(args, "--input");
			const outputFiles = takeRepeat(args, "--output");
			const [timerFile, usageFile] = args;
			if (!timerFile || !usageFile || args.length !== 2) {
				console.error(
					"usage: capture-usage finish <timer.json> <usage.json> [--host host.json] [--from-host] [--repo <repo-root>] [--adapter <host>] [--session <id>] [--since <iso>] [--manifest <path>] [--input file]... [--output file]...",
				);
				process.exit(2);
			}
			const timer = UsageTimer.parse(await Bun.file(timerFile).json());
			const inputs = await Promise.all(
				inputFiles.map((path) => readFile(path)),
			);
			const outputs = await Promise.all(
				outputFiles.map((path) => readFile(path)),
			);
			const usage =
				fromHost && !hostFile
					? await captureHostUsage({
							timer,
							repoRoot,
							host: hostAdapter,
							sessionId,
							sinceIso,
							manifestPath,
							env: process.env,
							inputs,
							outputs,
						})
					: captureUsage({
							timer,
							host: hostFile
								? HostUsage.parse(await Bun.file(hostFile).json())
								: undefined,
							inputs,
							outputs,
						});
			await Bun.write(usageFile, `${JSON.stringify(usage, null, 2)}\n`);
			console.log(JSON.stringify({ path: usageFile, source: usage.source }));
			process.exit(0);
		}
		console.error(
			"usage: capture-usage start <timer.json> [--from-host] | finish <timer.json> <usage.json> [--host host.json] [--from-host] [--input file]... [--output file]...",
		);
		process.exit(2);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
