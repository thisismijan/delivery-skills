import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { createClaudeCodeProvider } from "./claude-code-provider";
import { createCodexCliProvider } from "./codex-cli-provider";
import { createCursorCliProvider } from "./cursor-cli-provider";
import {
	createCursorIdeProvider,
	resolveCursorStoragePaths,
} from "./cursor-ide-provider";
import { resolveActiveHost } from "./ledger-store";
import {
	type AgentSession,
	type SessionProvider,
	normalizeRepoName,
	sanitizeMessage,
} from "./monitor-types";

export const USAGE_READ_HOSTS = ["cursor", "claude-code", "codex"] as const;
export type UsageReadHost = (typeof USAGE_READ_HOSTS)[number];

export const HostUsageSnapshotSchema = z
	.object({
		totalTokens: z.number().int().nonnegative(),
		inputTokens: z.number().int().nonnegative().optional(),
		outputTokens: z.number().int().nonnegative().optional(),
		cachedInputTokens: z.number().int().nonnegative().optional(),
		cacheWriteTokens: z.number().int().nonnegative().optional(),
		sessionId: z.string().min(1).optional(),
		provider: z.string().min(1).optional(),
		capturedAt: z.string().min(1).optional(),
	})
	.strict();
export type HostUsageSnapshot = z.infer<typeof HostUsageSnapshotSchema>;

export const HostUsageTokenResultSchema = z
	.object({
		source: z.literal("tokens"),
		totalTokens: z.number().int().nonnegative(),
		inputTokens: z.number().int().nonnegative().optional(),
		outputTokens: z.number().int().nonnegative().optional(),
		cachedInputTokens: z.number().int().nonnegative().optional(),
		cacheWriteTokens: z.number().int().nonnegative().optional(),
		sessionId: z.string().min(1),
		provider: z.string().min(1),
	})
	.strict();
export type HostUsageTokenResult = z.infer<typeof HostUsageTokenResultSchema>;

export const HostUsageUnavailableResultSchema = z
	.object({
		source: z.literal("unavailable"),
		reason: z.string().min(1),
	})
	.strict();
export type HostUsageUnavailableResult = z.infer<
	typeof HostUsageUnavailableResultSchema
>;

export const HostUsageResultSchema = z.discriminatedUnion("source", [
	HostUsageTokenResultSchema,
	HostUsageUnavailableResultSchema,
]);
export type HostUsageResult = z.infer<typeof HostUsageResultSchema>;

export interface ReadHostUsageOptions {
	host: UsageReadHost | string;
	repoRoot: string;
	sessionId?: string;
	sinceIso?: string;
	startSnapshot?: HostUsageSnapshot;
	env?: Record<string, string | undefined>;
	now?: Date;
	/** Injectable providers for hermetic testing. */
	providers?: readonly SessionProvider[];
}

export interface HostUsageStoreProbe {
	host: string;
	readable: boolean;
	detail?: string;
	reason?: string;
}

export function normalizeUsageHost(
	host: string | undefined,
): UsageReadHost | undefined {
	if (!host) return undefined;
	const trimmed = host.trim().toLowerCase();
	if ((USAGE_READ_HOSTS as readonly string[]).includes(trimmed)) {
		return trimmed as UsageReadHost;
	}
	return undefined;
}

function nonNegInt(value: number | undefined): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
	return Math.max(0, Math.floor(value));
}

function resolveHomeDir(
	env: Record<string, string | undefined>,
	explicitHome?: string,
): string {
	return explicitHome?.trim() || env.HOME?.trim() || homedir();
}

function defaultProvidersForHost(
	host: UsageReadHost,
	repoRoot: string,
	env: Record<string, string | undefined>,
): SessionProvider[] {
	const home = resolveHomeDir(env);
	if (host === "claude-code") {
		const claudeDir = env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude");
		return [createClaudeCodeProvider({ claudeDir, repoRoot, env })];
	}
	if (host === "codex") {
		const codexDir = env.CODEX_HOME?.trim() || join(home, ".codex");
		return [createCodexCliProvider({ codexDir, repoRoot, env })];
	}
	const cursorHome = env.CURSOR_HOME?.trim() || join(home, ".cursor");
	return [
		createCursorCliProvider({ cursorHome, homeDir: home, repoRoot, env }),
		createCursorIdeProvider({ homeDir: home, env }),
	];
}

function matchesSessionId(
	session: AgentSession,
	requestedId: string,
): "exact" | "raw" | null {
	if (session.id === requestedId) return "exact";
	const prefix = `${session.provider}:`;
	if (session.id.startsWith(prefix)) {
		const rest = session.id.slice(prefix.length);
		if (rest === requestedId) return "raw";
		if (session.provider === "cursor-cli") {
			const sep = rest.indexOf(":");
			if (sep > 0 && rest.slice(sep + 1) === requestedId) return "raw";
		}
	}
	return null;
}

function matchesRepo(session: AgentSession, repoRoot: string): boolean {
	if (session.repo === undefined) return false;
	if (session.repo === repoRoot) return true;
	const targetRepo = normalizeRepoName(repoRoot);
	const sessionRepo = normalizeRepoName(session.repo);
	if (targetRepo !== undefined && sessionRepo !== undefined) {
		return sessionRepo === targetRepo || sessionRepo.endsWith(`/${targetRepo}`);
	}
	return false;
}

function matchesSnapshotSession(
	current: HostUsageTokenResult,
	snapshotSessionId: string,
): boolean {
	if (current.sessionId === snapshotSessionId) return true;
	const prefix = `${current.provider}:`;
	if (current.sessionId.startsWith(prefix)) {
		const rest = current.sessionId.slice(prefix.length);
		if (rest === snapshotSessionId) return true;
		if (current.provider === "cursor-cli") {
			const sep = rest.indexOf(":");
			if (sep > 0 && rest.slice(sep + 1) === snapshotSessionId) return true;
		}
	}
	return false;
}

export function computeTokenDelta(
	current: HostUsageTokenResult,
	startSnapshot?: HostUsageSnapshot,
): HostUsageTokenResult {
	if (!startSnapshot) {
		return HostUsageTokenResultSchema.parse(current);
	}
	if (
		startSnapshot.sessionId !== undefined &&
		!matchesSnapshotSession(current, startSnapshot.sessionId)
	) {
		return HostUsageTokenResultSchema.parse(current);
	}
	const baseline = HostUsageSnapshotSchema.parse(startSnapshot);
	const deltaField = (
		endVal: number | undefined,
		startVal: number | undefined,
	): number | undefined => {
		if (endVal === undefined) return undefined;
		if (startVal !== undefined) return Math.max(0, endVal - startVal);
		// Only carry through breakdown when baseline had zero prior tokens;
		// otherwise avoid over-attributing baseline tokens to this dispatch.
		if (baseline.totalTokens === 0) return Math.max(0, endVal);
		return undefined;
	};

	const inputTokens = deltaField(current.inputTokens, baseline.inputTokens);
	const outputTokens = deltaField(current.outputTokens, baseline.outputTokens);
	const cachedInputTokens = deltaField(
		current.cachedInputTokens,
		baseline.cachedInputTokens,
	);
	const cacheWriteTokens = deltaField(
		current.cacheWriteTokens,
		baseline.cacheWriteTokens,
	);

	return HostUsageTokenResultSchema.parse({
		source: "tokens",
		totalTokens: Math.max(0, current.totalTokens - baseline.totalTokens),
		...(inputTokens !== undefined ? { inputTokens } : {}),
		...(outputTokens !== undefined ? { outputTokens } : {}),
		...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
		...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
		sessionId: current.sessionId,
		provider: current.provider,
	});
}

export function snapshotFromHostUsage(
	result: HostUsageTokenResult,
	capturedAt?: string,
): HostUsageSnapshot {
	return HostUsageSnapshotSchema.parse({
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
		...(result.cacheWriteTokens !== undefined
			? { cacheWriteTokens: result.cacheWriteTokens }
			: {}),
		sessionId: result.sessionId,
		provider: result.provider,
		...(capturedAt !== undefined ? { capturedAt } : {}),
	});
}

export async function readHostUsage(
	options: ReadHostUsageOptions,
): Promise<HostUsageResult> {
	const host = normalizeUsageHost(options.host);
	if (!host) {
		return {
			source: "unavailable",
			reason: sanitizeMessage(
				`Host '${options.host || "unknown"}' does not support local usage.read telemetry`,
			),
		};
	}

	const env = options.env ?? process.env;
	const now = options.now ?? new Date();
	const providers =
		options.providers ?? defaultProvidersForHost(host, options.repoRoot, env);

	if (providers.length === 0) {
		return {
			source: "unavailable",
			reason: `No local usage providers configured for host '${host}'`,
		};
	}

	const listed = await Promise.all(
		providers.map(async (provider) => {
			try {
				const res = await provider.listSessions(now);
				return { provider: provider.id, ...res };
			} catch (error) {
				return {
					provider: provider.id,
					mode: "failed" as const,
					message: sanitizeMessage(
						error instanceof Error ? error.message : String(error),
					),
					sessions: [] as AgentSession[],
				};
			}
		}),
	);

	const allSessions = listed.flatMap((entry) => entry.sessions);
	const allAbsentOrFailed = listed.every(
		(entry) => entry.mode === "absent" || entry.mode === "failed",
	);
	if (allSessions.length === 0 && allAbsentOrFailed) {
		const details = listed
			.map((entry) =>
				entry.message
					? `${entry.provider} (${entry.mode}: ${entry.message})`
					: `${entry.provider} (${entry.mode})`,
			)
			.join("; ");
		return {
			source: "unavailable",
			reason: sanitizeMessage(
				`Host usage store is unavailable for '${host}': ${details}`,
			),
		};
	}

	let matched: AgentSession | undefined;
	const requestedId = options.sessionId?.trim();
	if (requestedId) {
		const exactMatches = allSessions.filter(
			(s) => matchesSessionId(s, requestedId) === "exact",
		);
		const matches =
			exactMatches.length > 0
				? exactMatches
				: allSessions.filter((s) => matchesSessionId(s, requestedId) === "raw");
		if (matches.length === 0) {
			return {
				source: "unavailable",
				reason: sanitizeMessage(
					`No active ${host} session matched sessionId '${requestedId}'`,
				),
			};
		}
		if (matches.length > 1) {
			return {
				source: "unavailable",
				reason: sanitizeMessage(
					`Ambiguous: ${matches.length} ${host} sessions matched sessionId '${requestedId}'`,
				),
			};
		}
		matched = matches[0];
	} else {
		let sinceMs: number | undefined;
		if (options.sinceIso !== undefined) {
			const parsed = Date.parse(options.sinceIso);
			if (Number.isNaN(parsed)) {
				return {
					source: "unavailable",
					reason: sanitizeMessage(
						`Invalid sinceIso timestamp '${options.sinceIso}'`,
					),
				};
			}
			sinceMs = parsed;
		}

		const repoMatches = allSessions.filter((session) => {
			if (session.status === "finished") return false;
			if (!matchesRepo(session, options.repoRoot)) return false;
			if (sinceMs !== undefined) {
				const startedMs = Date.parse(session.startedAt);
				if (Number.isNaN(startedMs) || startedMs < sinceMs) return false;
			}
			return true;
		});

		const activeMatches = repoMatches.filter((s) => s.status === "active");
		const candidates = activeMatches.length > 0 ? activeMatches : repoMatches;
		const repoLabel = normalizeRepoName(options.repoRoot) ?? options.repoRoot;

		if (candidates.length === 0) {
			return {
				source: "unavailable",
				reason: sanitizeMessage(
					`No matching ${host} session found for repository '${repoLabel}'${
						options.sinceIso ? ` since ${options.sinceIso}` : ""
					}`,
				),
			};
		}
		if (candidates.length > 1) {
			return {
				source: "unavailable",
				reason: sanitizeMessage(
					`Ambiguous: ${candidates.length} concurrent ${host} sessions matched repository '${repoLabel}' without an explicit sessionId`,
				),
			};
		}
		matched = candidates[0];
	}

	if (!matched) {
		return {
			source: "unavailable",
			reason: `No matching ${host} session found`,
		};
	}

	if (!matched.tokens.available) {
		return {
			source: "unavailable",
			reason: sanitizeMessage(matched.tokens.reason),
		};
	}

	const totalTokens = nonNegInt(matched.tokens.totalTokens);
	if (totalTokens === undefined) {
		return {
			source: "unavailable",
			reason: `Matched ${matched.provider} session '${matched.id}' has invalid token count`,
		};
	}

	const inputTokens = nonNegInt(matched.tokens.inputTokens);
	const outputTokens = nonNegInt(matched.tokens.outputTokens);
	const cachedInputTokens = nonNegInt(matched.tokens.cacheReadTokens);
	const cacheWriteTokens = nonNegInt(matched.tokens.cacheWriteTokens);

	const current: HostUsageTokenResult = {
		source: "tokens",
		totalTokens,
		...(inputTokens !== undefined ? { inputTokens } : {}),
		...(outputTokens !== undefined ? { outputTokens } : {}),
		...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
		...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
		sessionId: matched.id,
		provider: matched.provider,
	};

	return computeTokenDelta(current, options.startSnapshot);
}

async function isReadable(path: string): Promise<boolean> {
	try {
		await access(path, constants.R_OK);
		return true;
	} catch {
		return false;
	}
}

export async function probeHostUsageStore(options: {
	host?: string;
	env?: Record<string, string | undefined>;
	home?: string;
}): Promise<HostUsageStoreProbe> {
	const host = normalizeUsageHost(options.host);
	if (!host) {
		return {
			host: options.host ?? "unknown",
			readable: false,
			reason: `host '${options.host ?? "unknown"}' is not a supported local usage.read adapter`,
		};
	}

	const env = options.env ?? process.env;
	const home = resolveHomeDir(env, options.home);

	if (host === "claude-code") {
		const claudeDir = env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude");
		if (await isReadable(claudeDir)) {
			return { host, readable: true, detail: claudeDir };
		}
		return {
			host,
			readable: false,
			reason: `Claude Code session store at ${claudeDir} is missing or unreadable`,
		};
	}

	if (host === "codex") {
		const codexDir = env.CODEX_HOME?.trim() || join(home, ".codex");
		if (await isReadable(codexDir)) {
			return { host, readable: true, detail: codexDir };
		}
		return {
			host,
			readable: false,
			reason: `Codex session store at ${codexDir} is missing or unreadable`,
		};
	}

	const cursorHome = env.CURSOR_HOME?.trim() || join(home, ".cursor");
	const cliCandidates = [
		join(cursorHome, "chats"),
		join(cursorHome, "projects"),
		cursorHome,
	];
	for (const candidate of cliCandidates) {
		if (await isReadable(candidate)) {
			return { host, readable: true, detail: candidate };
		}
	}
	const idePaths = resolveCursorStoragePaths({ env, homeDir: home });
	for (const dbPath of idePaths) {
		if (await isReadable(dbPath)) {
			return { host, readable: true, detail: dbPath };
		}
	}
	return {
		host,
		readable: false,
		reason: `Cursor local usage store (${cursorHome} or IDE state.vscdb) is missing or unreadable`,
	};
}

function takeFlag(args: string[], flag: string): string | undefined {
	const index = args.indexOf(flag);
	if (index < 0) return undefined;
	const value = args[index + 1];
	if (!value || value.startsWith("--")) {
		throw new Error(`${flag} requires a value`);
	}
	args.splice(index, 2);
	return value;
}

if (import.meta.main) {
	const args = [...process.argv.slice(2)];
	try {
		const hostFlag = takeFlag(args, "--host");
		const sessionId = takeFlag(args, "--session");
		const sinceIso = takeFlag(args, "--since");
		const startSnapshotPath = takeFlag(args, "--start-snapshot");
		const manifestPath = takeFlag(args, "--manifest");
		const unknownFlag = args.find((arg) => arg.startsWith("-"));
		const repoRoot = args[0];
		if (unknownFlag || !repoRoot || args.length !== 1) {
			console.error(
				"usage: host-usage-reader.ts <repo-root> [--host <cursor|claude-code|codex>] [--session <id>] [--since <iso>] [--start-snapshot <path>] [--manifest <path>]",
			);
			process.exit(2);
		}
		const host =
			hostFlag ??
			resolveActiveHost({
				manifestPath,
				env: process.env,
			});
		const startSnapshot = startSnapshotPath
			? HostUsageSnapshotSchema.parse(
					JSON.parse(await readFile(startSnapshotPath, "utf8")),
				)
			: undefined;
		const result = await readHostUsage({
			host,
			repoRoot,
			sessionId,
			sinceIso,
			startSnapshot,
			env: process.env,
		});
		process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
		process.exit(0);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
