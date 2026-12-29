import { randomBytes, timingSafeEqual } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import { createClaudeCodeProvider } from "./claude-code-provider";
import { createClaudeDesktopProvider } from "./claude-desktop-provider";
import { createCodexCliProvider } from "./codex-cli-provider";
import { createCursorCliProvider } from "./cursor-cli-provider";
import { createCursorCloudProvider } from "./cursor-cloud-provider";
import { createCursorIdeProvider } from "./cursor-ide-provider";
import { createDeliveryWorkerProvider } from "./delivery-worker-provider";
import { buildImprovementDigest } from "./improvement-digest";
import { resolveStateRoot } from "./improvement-state";
import { ConcurrencyConflict } from "./ledger-store";
import {
	type CollisionGitRunner,
	type CollisionReport,
	type SessionWorktreeHint,
	detectFileCollisions,
} from "./monitor-collisions";
import { createCostTracker } from "./monitor-cost";
import {
	type EmergencyStopExecutor,
	EmergencyStopRequest,
	type EmergencyStopResultItem,
	createEmergencyStopExecutor,
} from "./monitor-emergency-stop";
import {
	MAX_FOLLOWUP_LENGTH,
	type SendFollowupDeps,
	sendSessionFollowup,
} from "./monitor-followup";
import {
	DEFAULT_GUARDRAILS_CONFIG,
	type GuardrailEvaluation,
	GuardrailsConfig,
	createGuardrailEnforcer,
	evaluateGuardrails,
	guardrailsConfigPath,
	loadGuardrailsConfig,
	saveGuardrailsConfig,
} from "./monitor-guardrails";
import {
	type MonthlyTokenReader,
	createMonthlyTokenReader,
	summarizeSnapshotMonthlyTokens,
} from "./monitor-monthly-tokens";
import {
	type OpenSessionResult,
	type SessionPeek,
	openSessionTarget,
	readSessionPeek,
} from "./monitor-peek";
import {
	ALLOWED_APPROVAL_KINDS,
	type ApprovalKind,
	InboxNotFoundError,
	InboxValidationError,
	aggregateRuns,
	applyInboxApproval,
} from "./monitor-runs";
import {
	type TimelineRecorder,
	TimelineWindow,
	createTimelineRecorder,
} from "./monitor-timeline";
import {
	type AgentSession,
	type SessionFilter,
	type SessionProvider,
	SessionRuntime,
	aggregateSessions,
	filterSessions,
	sanitizeMessage,
} from "./monitor-types";
import { renderMonitorHtml } from "./monitor-ui";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const MONITOR_START_INVOCATION =
	"scripts/monitor-server.ts [repo-root] [--state-root <path>] [--port <port>]";

export interface MonitorServerHandle {
	url: string;
	port: number;
	hostname: "127.0.0.1";
	csrfToken: string;
	enforceGuardrailsNow(): Promise<
		GuardrailEvaluation & { configError?: string }
	>;
	stop(): void;
}

const LOOPBACK = "127.0.0.1";
const DEFAULT_PORT = 4319;
const DEFAULT_COLLISIONS_CACHE_TTL_MS = 2_000;
const DEFAULT_LOCAL_PROVIDER_TTL_MS = 5_000;
const DEFAULT_CURSOR_CLOUD_TTL_MS = 30_000;
const DEFAULT_GUARDRAIL_SWEEP_MS = 15_000;
const LOOPBACK_HOST = /^127\.0\.0\.1(:\d+)?$/;

const HTML_HEADERS = {
	"Content-Type": "text/html; charset=utf-8",
	"Content-Security-Policy":
		"default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
	"X-Content-Type-Options": "nosniff",
};

const MAX_KILL_TARGETS = 500;
const KillAllBody = z.object({
	targetIds: z.array(z.string().min(1).max(500)).max(MAX_KILL_TARGETS),
});
const FollowupBody = z.object({
	text: z
		.string()
		.max(MAX_FOLLOWUP_LENGTH * 2)
		.transform((value) => value.trim())
		.pipe(z.string().min(1).max(MAX_FOLLOWUP_LENGTH)),
});

const ApproveBody = z
	.object({
		kind: z.enum(ALLOWED_APPROVAL_KINDS),
		expectedGeneration: z.number().int().nonnegative(),
		targetId: z.string().min(1).max(128),
		operatorWords: z.string().max(1000),
		newCeiling: z.number().finite().positive().optional(),
		mr: z.string().min(1).max(32).optional(),
	})
	.strict();

type KillStatus = "stopped" | "skipped" | "failed";
interface KillResult {
	id: string;
	ok: boolean;
	status: KillStatus;
	message: string;
}

function validCsrfToken(provided: string | null, expected: string): boolean {
	if (!provided) return false;
	const left = Buffer.from(provided, "utf8");
	const right = Buffer.from(expected, "utf8");
	return left.length === right.length && timingSafeEqual(left, right);
}

function validLoopbackOrigin(origin: string | null, port: number): boolean {
	if (origin === null) return false;
	if (origin === `http://${LOOPBACK}:${port}`) return true;
	return port === 80 && origin === `http://${LOOPBACK}`;
}

async function killSession(
	providers: readonly SessionProvider[],
	sessions: readonly AgentSession[],
	id: string,
): Promise<KillResult> {
	const session = sessions.find((candidate) => candidate.id === id);
	const provider = providers.find((p) => p.id === session?.provider);
	if (!session) {
		return { id, ok: false, status: "skipped", message: "Session not found" };
	}
	if (!session.capabilities.canKill) {
		return {
			id,
			ok: false,
			status: "skipped",
			message: sanitizeMessage(
				session.capabilities.killReason ?? "Session cannot be killed",
			),
		};
	}
	if (!provider?.stopSession) {
		return {
			id,
			ok: false,
			status: "skipped",
			message: "Provider cannot stop sessions",
		};
	}
	try {
		const result = await provider.stopSession(id);
		return {
			id,
			ok: result.ok,
			status: result.ok ? "stopped" : "failed",
			message: sanitizeMessage(result.message),
		};
	} catch (error) {
		return {
			id,
			ok: false,
			status: "failed",
			message: sanitizeMessage(
				error instanceof Error ? error.message : String(error),
			),
		};
	}
}

const json = (body: unknown, status: number, headers: HeadersInit = {}) =>
	Response.json(body, { status, headers });

function resolveMonitorSelfIds(
	explicit?: ReadonlySet<string>,
): ReadonlySet<string> {
	const ids = new Set<string>([`monitor:${process.pid}`, ...(explicit ?? [])]);
	for (const [envKey, prefix] of [
		["CLAUDE_SESSION_ID", "claude-code"],
		["CODEX_SESSION_ID", "codex-cli"],
		["CURSOR_SESSION_ID", "cursor-cli"],
		["DELIVERY_SESSION_ID", "delivery"],
	] as const) {
		const value = process.env[envKey]?.trim();
		if (value) {
			ids.add(value);
			ids.add(`${prefix}:${value}`);
		}
	}
	return ids;
}

async function readGuardrailsState(filePath: string): Promise<{
	config: GuardrailsConfig;
	configError?: string;
}> {
	try {
		return { config: await loadGuardrailsConfig(filePath) };
	} catch (error) {
		return {
			config: { ...DEFAULT_GUARDRAILS_CONFIG },
			configError: sanitizeMessage(
				error instanceof Error ? error.message : String(error),
			),
		};
	}
}

export function defaultProviders(options: {
	repoRoot: string;
	stateRoot?: string;
}): SessionProvider[] {
	const localOpts = {
		repoRoot: options.repoRoot,
		...(options.stateRoot === undefined
			? {}
			: { stateRoot: options.stateRoot }),
	};
	return [
		createDeliveryWorkerProvider(localOpts),
		createCursorCloudProvider(),
		createClaudeCodeProvider(localOpts),
		createClaudeDesktopProvider(),
		createCodexCliProvider(localOpts),
		createCursorCliProvider(localOpts),
		createCursorIdeProvider(),
	];
}

export function startMonitorServer(options: {
	repoRoot: string;
	stateRoot?: string;
	claudeDir?: string;
	codexHome?: string;
	cursorHome?: string;
	providers?: readonly SessionProvider[];
	monthlyTokensReader?: MonthlyTokenReader;
	emergencyStopExecutor?: EmergencyStopExecutor;
	followupDeps?: SendFollowupDeps;
	host?: string;
	port?: number;
	now?: () => Date;
	gitRunner?: CollisionGitRunner;
	sessionHints?: Readonly<Record<string, SessionWorktreeHint>>;
	collisionsCacheTtlMs?: number;
	providerCacheTtlMs?: Readonly<Record<string, number>>;
	defaultProviderTtlMs?: number;
	timelineRecorder?: TimelineRecorder;
	timelineHistoryPath?: string | null;
	guardrailsPath?: string;
	guardrailSweepIntervalMs?: number;
	guardrailCooldownMs?: number;
	guardrailMaxAttempts?: number;
	monitorSessionIds?: ReadonlySet<string>;
	peekSession?: (session: AgentSession) => Promise<SessionPeek>;
	openSession?: (session: AgentSession) => Promise<OpenSessionResult>;
}): MonitorServerHandle {
	const host = options.host ?? LOOPBACK;
	if (host !== LOOPBACK) {
		throw new Error(
			`The monitor binds only to the ${LOOPBACK} loopback address, not '${host}'.`,
		);
	}
	const csrfToken = randomBytes(32).toString("hex");
	const resolvedStateRoot =
		options.stateRoot ?? resolveStateRoot(process.env, options.repoRoot);
	const guardrailsFile =
		options.guardrailsPath ?? guardrailsConfigPath(resolvedStateRoot);
	const providers =
		options.providers ??
		defaultProviders({
			repoRoot: options.repoRoot,
			...(options.stateRoot === undefined
				? {}
				: { stateRoot: options.stateRoot }),
		});
	const monthlyReader: MonthlyTokenReader =
		options.monthlyTokensReader ??
		(options.providers === undefined
			? createMonthlyTokenReader()
			: { read: summarizeSnapshotMonthlyTokens });
	const emergencyStop: EmergencyStopExecutor =
		options.emergencyStopExecutor ?? createEmergencyStopExecutor();
	const now = options.now ?? (() => new Date());
	type ProviderListResult = Awaited<
		ReturnType<SessionProvider["listSessions"]>
	>;
	interface ProviderCacheEntry {
		atMs: number;
		expiresAtMs: number;
		result: ProviderListResult;
	}
	const defaultProviderTtlMs = Math.max(
		0,
		options.defaultProviderTtlMs ?? DEFAULT_LOCAL_PROVIDER_TTL_MS,
	);
	const providerCacheTtls: Record<string, number> = {
		"cursor-cloud": DEFAULT_CURSOR_CLOUD_TTL_MS,
		...(options.providerCacheTtlMs ?? {}),
	};
	const ttlForProvider = (providerId: string): number => {
		const configured = providerCacheTtls[providerId];
		return Math.max(0, configured ?? defaultProviderTtlMs);
	};
	interface ProviderPoll {
		/** When the data was actually fetched; cache hits keep the original time. */
		atMs: number;
		result: ProviderListResult;
	}
	const providerCache = new Map<string, ProviderCacheEntry>();
	const inFlightByProvider = new Map<string, Promise<ProviderPoll>>();
	const providerGen = new Map<string, number>();

	/** Drops the cache and detaches any in-flight poll so it cannot be reused. */
	const invalidateProvider = (providerId: string): void => {
		providerGen.set(providerId, (providerGen.get(providerId) ?? 0) + 1);
		providerCache.delete(providerId);
		inFlightByProvider.delete(providerId);
	};

	const pollProvider = async (
		provider: SessionProvider,
		currentNow: Date,
		bypassCache: boolean,
	): Promise<ProviderPoll> => {
		const nowMs = currentNow.getTime();
		const ttlMs = ttlForProvider(provider.id);
		if (!bypassCache && ttlMs > 0) {
			const cached = providerCache.get(provider.id);
			if (
				cached !== undefined &&
				nowMs >= cached.atMs &&
				nowMs < cached.expiresAtMs
			) {
				return cached;
			}
		}
		if (bypassCache) invalidateProvider(provider.id);
		const existing = inFlightByProvider.get(provider.id);
		if (existing !== undefined) {
			return existing;
		}
		const gen = providerGen.get(provider.id) ?? 0;
		const pending = (async () => {
			const result = await provider.listSessions(currentNow);
			if (
				ttlMs > 0 &&
				result.mode !== "failed" &&
				(providerGen.get(provider.id) ?? 0) === gen
			) {
				const backoffUntilMs = provider.getBackoffUntilMs?.() ?? 0;
				const expiresAtMs =
					backoffUntilMs > nowMs
						? Math.min(nowMs + ttlMs, backoffUntilMs)
						: nowMs + ttlMs;
				providerCache.set(provider.id, {
					atMs: nowMs,
					expiresAtMs,
					result,
				});
			}
			return { atMs: nowMs, result };
		})();
		inFlightByProvider.set(provider.id, pending);
		try {
			return await pending;
		} finally {
			if (inFlightByProvider.get(provider.id) === pending) {
				inFlightByProvider.delete(provider.id);
			}
		}
	};

	/** A snapshot plus how much the cost tracker may trust each session. */
	const getObservedSnapshot = async (
		currentNow: Date,
		snapshotOptions?: { bypassCache?: boolean },
	) => {
		const bypassCache = snapshotOptions?.bypassCache === true;
		const observedAtMs = new Map<string, number>();
		const degradedSessionIds = new Set<string>();
		const wrapped: SessionProvider[] = providers.map((provider) => ({
			id: provider.id,
			listSessions: async (ts) => {
				const { atMs, result } = await pollProvider(provider, ts, bypassCache);
				for (const session of result.sessions) {
					observedAtMs.set(session.id, atMs);
					if (result.mode === "degraded") degradedSessionIds.add(session.id);
				}
				return result;
			},
		}));
		const snapshot = await aggregateSessions(wrapped, currentNow);
		return { snapshot, observedAtMs, degradedSessionIds };
	};

	const getSnapshot = async (
		currentNow: Date,
		snapshotOptions?: { bypassCache?: boolean },
	) => (await getObservedSnapshot(currentNow, snapshotOptions)).snapshot;

	const stopAndInvalidate = async (
		sessions: readonly AgentSession[],
		id: string,
	): Promise<KillResult> => {
		const outcome = await killSession(providers, sessions, id);
		if (outcome.ok) {
			const target = sessions.find((s) => s.id === id);
			if (target) invalidateProvider(target.provider);
		}
		return outcome;
	};

	const collisionsCacheTtlMs = Math.max(
		0,
		options.collisionsCacheTtlMs ?? DEFAULT_COLLISIONS_CACHE_TTL_MS,
	);
	let cachedCollisions: { atMs: number; report: CollisionReport } | null = null;
	let inFlightCollisions: Promise<CollisionReport> | null = null;

	const getCollisionsReport = async (): Promise<CollisionReport> => {
		const currentNow = now();
		const nowMs = currentNow.getTime();
		if (
			cachedCollisions !== null &&
			collisionsCacheTtlMs > 0 &&
			nowMs - cachedCollisions.atMs >= 0 &&
			nowMs - cachedCollisions.atMs < collisionsCacheTtlMs
		) {
			return cachedCollisions.report;
		}
		if (inFlightCollisions !== null) {
			return inFlightCollisions;
		}
		const pending = (async () => {
			const snapshot = await getSnapshot(currentNow);
			const report = await detectFileCollisions({
				repoRoot: options.repoRoot,
				sessions: snapshot.sessions,
				...(options.gitRunner === undefined
					? {}
					: { gitRunner: options.gitRunner }),
				...(options.sessionHints === undefined
					? {}
					: { sessionHints: options.sessionHints }),
				now: currentNow,
			});
			cachedCollisions = { atMs: nowMs, report };
			return report;
		})();
		inFlightCollisions = pending;
		try {
			return await pending;
		} finally {
			if (inFlightCollisions === pending) {
				inFlightCollisions = null;
			}
		}
	};

	const timeline =
		options.timelineRecorder ??
		createTimelineRecorder({
			...(options.timelineHistoryPath !== undefined
				? { historyPath: options.timelineHistoryPath }
				: options.stateRoot !== undefined
					? { stateRoot: options.stateRoot }
					: { repoRoot: options.repoRoot }),
			now,
		});
	const costTracker = createCostTracker();
	const monitorSessionIds = resolveMonitorSelfIds(options.monitorSessionIds);
	const guardrailEnforcer = createGuardrailEnforcer({
		...(options.guardrailCooldownMs === undefined
			? {}
			: { cooldownMs: options.guardrailCooldownMs }),
		...(options.guardrailMaxAttempts === undefined
			? {}
			: { maxAttempts: options.guardrailMaxAttempts }),
	});

	async function enforceGuardrailsNow(enforceOptions?: {
		backgroundSweep?: boolean;
	}): Promise<GuardrailEvaluation & { configError?: string }> {
		const currentNow = now();
		const { config, configError } = await readGuardrailsState(guardrailsFile);
		if (configError !== undefined) {
			return {
				enabled: false,
				alerts: [
					{
						kind: "config_error",
						severity: "critical",
						message: `Guardrails config error (disabled until repaired): ${configError}`,
					},
				],
				actions: [],
				configError,
			};
		}
		if (!config.enabled) {
			return { enabled: false, alerts: [], actions: [] };
		}
		if (enforceOptions?.backgroundSweep && !config.autoStopSpinning) {
			return { enabled: true, alerts: [], actions: [] };
		}
		const { snapshot, observedAtMs, degradedSessionIds } =
			await getObservedSnapshot(currentNow);
		const monthlyTokens = monthlyReader.read(currentNow, snapshot.sessions);
		// Degraded sessions never read as stalled or spinning, so never auto-stop.
		const { costSummary, sessionCosts } = costTracker.evaluate(
			snapshot.sessions,
			currentNow,
			{ monthlyTokens, observedAtMs, degradedSessionIds },
		);
		return guardrailEnforcer.enforce({
			config,
			sessions: snapshot.sessions,
			costSummary,
			sessionCosts,
			stopSession: (target) => stopAndInvalidate(snapshot.sessions, target.id),
			monitorSessionIds,
			now: currentNow,
		});
	}

	const sweepIntervalMs =
		options.guardrailSweepIntervalMs ?? DEFAULT_GUARDRAIL_SWEEP_MS;
	let sweepTimer: ReturnType<typeof setInterval> | undefined;
	const discoveryOptions = {
		repoRoot: options.repoRoot,
		...(options.stateRoot === undefined
			? {}
			: { stateRoot: options.stateRoot }),
		...(options.claudeDir === undefined
			? {}
			: { claudeDir: options.claudeDir }),
		...(options.codexHome === undefined
			? {}
			: { codexHome: options.codexHome }),
		...(options.cursorHome === undefined
			? {}
			: { cursorHome: options.cursorHome }),
	};
	const peekSession =
		options.peekSession ??
		((session: AgentSession) => readSessionPeek(session, discoveryOptions));
	const openSession =
		options.openSession ??
		((session: AgentSession) => openSessionTarget(session, discoveryOptions));

	let boundPort = options.port ?? DEFAULT_PORT;

	const server = Bun.serve({
		hostname: LOOPBACK,
		port: options.port ?? DEFAULT_PORT,
		idleTimeout: 30,
		async fetch(request) {
			if (!LOOPBACK_HOST.test(request.headers.get("host") ?? "")) {
				return json({ error: "Forbidden host" }, 403);
			}
			const url = new URL(request.url);
			if (request.method === "POST") {
				const origin = request.headers.get("origin");
				if (!validLoopbackOrigin(origin, boundPort)) {
					return json({ error: "Forbidden origin" }, 403);
				}
				if (
					!validCsrfToken(request.headers.get("x-delivery-csrf"), csrfToken)
				) {
					return json({ error: "Missing or invalid CSRF token" }, 403);
				}
				const type = request.headers.get("content-type") ?? "";
				if (type.split(";")[0]?.trim().toLowerCase() !== "application/json") {
					return json({ error: "Content-Type must be application/json" }, 415);
				}

				const approveMatch = /^\/api\/runs\/([^/]+)\/approve$/.exec(
					url.pathname,
				);
				if (approveMatch) {
					let runId: string;
					try {
						runId = decodeURIComponent(approveMatch[1] as string);
					} catch {
						return json({ error: "Invalid run id" }, 400);
					}
					let rawBody: unknown;
					try {
						rawBody = await request.json();
					} catch {
						return json({ error: "Invalid JSON body" }, 400);
					}
					if (
						typeof rawBody !== "object" ||
						rawBody === null ||
						Array.isArray(rawBody)
					) {
						return json({ error: "Request body must be a JSON object" }, 400);
					}
					const rawKind = (rawBody as Record<string, unknown>).kind;
					if (
						typeof rawKind !== "string" ||
						!(ALLOWED_APPROVAL_KINDS as readonly string[]).includes(rawKind)
					) {
						return json(
							{
								error: `Forbidden or unsupported approval kind '${String(rawKind)}'. Only red-zone, needs-validation, and budget-raise are permitted.`,
							},
							400,
						);
					}
					const parsed = ApproveBody.safeParse(rawBody);
					if (!parsed.success) {
						return json(
							{
								error:
									parsed.error.issues[0]?.message ?? "Invalid approval payload",
							},
							400,
						);
					}
					try {
						const result = await applyInboxApproval({
							repoRoot: options.repoRoot,
							...(options.stateRoot === undefined
								? {}
								: { stateRoot: options.stateRoot }),
							runId,
							kind: parsed.data.kind as ApprovalKind,
							expectedGeneration: parsed.data.expectedGeneration,
							targetId: parsed.data.targetId,
							operatorWords: parsed.data.operatorWords,
							...(parsed.data.newCeiling === undefined
								? {}
								: { newCeiling: parsed.data.newCeiling }),
							...(parsed.data.mr === undefined ? {} : { mr: parsed.data.mr }),
							now: now(),
						});
						return json(result, 200, { "Cache-Control": "no-store" });
					} catch (error) {
						if (error instanceof ConcurrencyConflict) {
							return json({ error: error.message }, 409);
						}
						if (error instanceof InboxNotFoundError) {
							return json({ error: error.message }, 404);
						}
						if (error instanceof InboxValidationError) {
							return json({ error: error.message }, 400);
						}
						return json(
							{
								error: sanitizeMessage(
									error instanceof Error ? error.message : String(error),
								),
							},
							500,
						);
					}
				}

				if (url.pathname === "/api/emergency-stop") {
					let body: unknown;
					try {
						body = await request.json();
					} catch {
						return json({ error: "Invalid JSON body" }, 400);
					}
					const parsed = EmergencyStopRequest.safeParse(body);
					if (!parsed.success) {
						return json({ error: "Invalid emergency stop options" }, 400);
					}
					const opts = parsed.data;
					if (
						!opts.sessions &&
						!opts.workers &&
						!opts.claudeDesktop &&
						!opts.cursorIde
					) {
						return json(
							{ error: "Select at least one Emergency Stop target" },
							400,
						);
					}
					const results: EmergencyStopResultItem[] = [];
					if (opts.sessions) {
						const snapshot = await getSnapshot(now(), { bypassCache: true });
						const killable = snapshot.sessions.filter(
							(s) => s.capabilities.canKill,
						);
						for (const session of killable) {
							const outcome = await stopAndInvalidate(
								snapshot.sessions,
								session.id,
							);
							results.push({ ...outcome, category: "session" });
						}
						for (const { provider, mode } of snapshot.providers) {
							if (mode !== "degraded" && mode !== "failed") continue;
							results.push({
								id: provider,
								category: "session",
								ok: false,
								status: "skipped",
								message: `Provider ${provider} is ${mode}; session discovery may be incomplete`,
							});
						}
					}
					const systemResults = await emergencyStop.stopSystemTargets(opts);
					if (systemResults.some((r) => r.status === "stopped")) {
						for (const provider of providers) invalidateProvider(provider.id);
					}
					results.push(...systemResults);
					const count = (status: KillStatus) =>
						results.filter((r) => r.status === status).length;
					return json(
						{
							stopped: count("stopped"),
							skipped: count("skipped"),
							failed: count("failed"),
							results,
						},
						200,
						{ "Cache-Control": "no-store" },
					);
				}
				if (url.pathname === "/api/guardrails") {
					let body: unknown;
					try {
						body = await request.json();
					} catch {
						return json({ error: "Invalid JSON body" }, 400);
					}
					const parsed = GuardrailsConfig.safeParse(body);
					if (!parsed.success) {
						return json(
							{
								error: sanitizeMessage(
									parsed.error.issues[0]?.message ??
										"Invalid guardrails configuration",
								),
							},
							400,
						);
					}
					try {
						const saved = await saveGuardrailsConfig(
							guardrailsFile,
							parsed.data,
						);
						return json(saved, 200, { "Cache-Control": "no-store" });
					} catch (error) {
						return json(
							{
								error: sanitizeMessage(
									error instanceof Error ? error.message : String(error),
								),
							},
							500,
							{ "Cache-Control": "no-store" },
						);
					}
				}
				if (url.pathname === "/api/guardrails/enforce") {
					const enforced = await enforceGuardrailsNow();
					return json(enforced, 200, { "Cache-Control": "no-store" });
				}
				if (url.pathname === "/api/sessions/kill-all") {
					let body: unknown;
					try {
						body = await request.json();
					} catch {
						return json({ error: "Invalid JSON body" }, 400);
					}
					const parsed = KillAllBody.safeParse(body);
					if (!parsed.success) {
						return json({ error: "Body must be { targetIds: string[] }" }, 400);
					}
					const snapshot = await getSnapshot(now(), { bypassCache: true });
					const results: KillResult[] = [];
					for (const id of new Set(parsed.data.targetIds)) {
						results.push(await stopAndInvalidate(snapshot.sessions, id));
					}
					const count = (status: KillStatus) =>
						results.filter((r) => r.status === status).length;
					return json(
						{
							stopped: count("stopped"),
							skipped: count("skipped"),
							failed: count("failed"),
							results,
						},
						200,
						{ "Cache-Control": "no-store" },
					);
				}
				const match = /^\/api\/sessions\/([^/]+)\/kill$/.exec(url.pathname);
				if (match) {
					let id: string;
					try {
						id = decodeURIComponent(match[1] as string);
					} catch {
						return json({ error: "Invalid session id" }, 400);
					}
					const snapshot = await getSnapshot(now(), { bypassCache: true });
					if (!snapshot.sessions.some((session) => session.id === id)) {
						return json({ error: "Session not found" }, 404);
					}
					return json(await stopAndInvalidate(snapshot.sessions, id), 200, {
						"Cache-Control": "no-store",
					});
				}
				const followupMatch = /^\/api\/sessions\/([^/]+)\/followup$/.exec(
					url.pathname,
				);
				if (followupMatch) {
					let id: string;
					try {
						id = decodeURIComponent(followupMatch[1] as string);
					} catch {
						return json({ error: "Invalid session id" }, 400);
					}
					let body: unknown;
					try {
						body = await request.json();
					} catch {
						return json({ error: "Invalid JSON body" }, 400);
					}
					const parsed = FollowupBody.safeParse(body);
					if (!parsed.success) {
						return json(
							{
								error: `Body must be { text: string } (1-${MAX_FOLLOWUP_LENGTH} chars)`,
							},
							400,
						);
					}
					const snapshot = await getSnapshot(now());
					const target = snapshot.sessions.find((session) => session.id === id);
					if (!target) {
						return json({ error: "Session not found" }, 404);
					}
					const outcome = await sendSessionFollowup(
						target,
						parsed.data.text,
						options.followupDeps,
					);
					if (outcome.ok) invalidateProvider(target.provider);
					return json(outcome, 200, { "Cache-Control": "no-store" });
				}
				const openMatch = /^\/api\/sessions\/([^/]+)\/open$/.exec(url.pathname);
				if (openMatch) {
					let id: string;
					try {
						id = decodeURIComponent(openMatch[1] as string);
					} catch {
						return json({ error: "Invalid session id" }, 400);
					}
					const snapshot = await getSnapshot(now());
					const session = snapshot.sessions.find((s) => s.id === id);
					if (!session) {
						return json({ error: "Session not found" }, 404);
					}
					try {
						return json(await openSession(session), 200, {
							"Cache-Control": "no-store",
						});
					} catch (error) {
						return json(
							{
								id,
								ok: false,
								message: sanitizeMessage(
									error instanceof Error ? error.message : String(error),
								),
							},
							200,
							{ "Cache-Control": "no-store" },
						);
					}
				}
				return json({ error: "Not found" }, 404);
			}
			if (request.method === "GET" && url.pathname === "/") {
				return new Response(renderMonitorHtml(csrfToken), {
					headers: HTML_HEADERS,
				});
			}
			if (request.method === "GET" && url.pathname === "/api/runs") {
				const runId = url.searchParams.get("runId") || undefined;
				const runsSnapshot = await aggregateRuns({
					repoRoot: options.repoRoot,
					...(options.stateRoot === undefined
						? {}
						: { stateRoot: options.stateRoot }),
					...(runId === undefined ? {} : { runId }),
					now: now(),
				});
				return json(runsSnapshot, 200, { "Cache-Control": "no-store" });
			}
			if (request.method === "GET" && url.pathname === "/api/digest") {
				const limitParam = url.searchParams.get("limit");
				let limit: number | undefined;
				if (limitParam !== null && limitParam !== "") {
					if (!/^[1-9]\d*$/.test(limitParam)) {
						return json({ error: "limit must be a positive integer" }, 400);
					}
					limit = Number.parseInt(limitParam, 10);
				}
				const digest = await buildImprovementDigest({
					repoRoot: options.repoRoot,
					...(options.stateRoot === undefined
						? {}
						: { stateRoot: options.stateRoot }),
					...(limit === undefined ? {} : { limit }),
					now: now(),
				});
				return json(digest, 200, { "Cache-Control": "no-store" });
			}
			if (request.method === "GET" && url.pathname === "/api/guardrails") {
				const { config, configError } =
					await readGuardrailsState(guardrailsFile);
				return json(
					{
						...config,
						...(configError === undefined ? {} : { configError }),
					},
					200,
					{ "Cache-Control": "no-store" },
				);
			}
			if (request.method === "GET") {
				const peekMatch = /^\/api\/sessions\/([^/]+)\/peek$/.exec(url.pathname);
				if (peekMatch) {
					let id: string;
					try {
						id = decodeURIComponent(peekMatch[1] as string);
					} catch {
						return json({ error: "Invalid session id" }, 400);
					}
					const snapshot = await getSnapshot(now());
					const session = snapshot.sessions.find((s) => s.id === id);
					if (!session) {
						return json({ error: "Session not found" }, 404);
					}
					try {
						return json(await peekSession(session), 200, {
							"Cache-Control": "no-store",
						});
					} catch (error) {
						return json(
							{
								error: sanitizeMessage(
									error instanceof Error ? error.message : String(error),
								),
							},
							500,
							{ "Cache-Control": "no-store" },
						);
					}
				}
			}
			if (request.method === "GET" && url.pathname === "/api/sessions") {
				const filter: SessionFilter = {};
				const provider = url.searchParams.get("provider");
				const runtime = url.searchParams.get("runtime");
				const runId = url.searchParams.get("runId");
				if (provider) filter.provider = provider;
				if (runId) filter.runId = runId;
				if (runtime) {
					const parsed = SessionRuntime.safeParse(runtime);
					if (!parsed.success) {
						return json({ error: "Unknown runtime filter" }, 400);
					}
					filter.runtime = parsed.data;
				}
				const refreshParam = url.searchParams.get("refresh");
				const bypassCache = refreshParam === "1" || refreshParam === "true";
				const currentNow = now();
				const { snapshot, observedAtMs, degradedSessionIds } =
					await getObservedSnapshot(currentNow, { bypassCache });
				timeline.recordSnapshot(snapshot, currentNow);
				const monthlyTokens = monthlyReader.read(currentNow, snapshot.sessions);
				const { costSummary, sessionCosts } = costTracker.evaluate(
					snapshot.sessions,
					currentNow,
					{ monthlyTokens, observedAtMs, degradedSessionIds },
				);
				const { config: guardrailsConfig, configError } =
					await readGuardrailsState(guardrailsFile);
				const guardrailsEval = await evaluateGuardrails({
					config: guardrailsConfig,
					sessions: snapshot.sessions,
					costSummary,
					sessionCosts,
					monitorSessionIds,
				});
				const alerts =
					configError === undefined
						? guardrailsEval.alerts
						: [
								{
									kind: "config_error" as const,
									severity: "critical" as const,
									message: `Guardrails config error (disabled until repaired): ${configError}`,
								},
								...guardrailsEval.alerts,
							];
				const actions = guardrailsConfig.enabled
					? guardrailEnforcer.recentActions(currentNow)
					: [];
				const filtered = filterSessions(snapshot.sessions, filter).map(
					(session) => ({
						...session,
						...(sessionCosts[session.id] === undefined
							? {}
							: { cost: sessionCosts[session.id] }),
					}),
				);
				return json(
					{
						...snapshot,
						sessions: filtered,
						monthlyTokens,
						costSummary,
						guardrails: {
							config: guardrailsConfig,
							alerts,
							actions,
							...(configError === undefined ? {} : { configError }),
						},
					},
					200,
					{
						"Cache-Control": "no-store",
						"X-Delivery-CSRF": csrfToken,
					},
				);
			}
			if (request.method === "GET" && url.pathname === "/api/collisions") {
				const report = await getCollisionsReport();
				return json(report, 200, { "Cache-Control": "no-store" });
			}
			if (request.method === "GET" && url.pathname === "/api/timeline") {
				const rawWindow = url.searchParams.get("window") ?? "24h";
				const parsedWindow = TimelineWindow.safeParse(rawWindow);
				if (!parsedWindow.success) {
					return json({ error: "Window must be 24h or 7d" }, 400, {
						"Cache-Control": "no-store",
					});
				}
				const currentNow = now();
				if (timeline.getSamples().length === 0) {
					const snapshot = await getSnapshot(currentNow);
					timeline.recordSnapshot(snapshot, currentNow);
				}
				return json(
					timeline.buildTimeline(parsedWindow.data, currentNow),
					200,
					{
						"Cache-Control": "no-store",
					},
				);
			}
			return json({ error: "Not found" }, 404);
		},
	});

	boundPort = server.port as number;
	if (sweepIntervalMs > 0) {
		let sweepInFlight = false;
		sweepTimer = setInterval(() => {
			if (sweepInFlight) return;
			sweepInFlight = true;
			void enforceGuardrailsNow({ backgroundSweep: true })
				.catch((error) => {
					console.error(
						`Guardrail sweep failed: ${sanitizeMessage(error instanceof Error ? error.message : String(error))}`,
					);
				})
				.finally(() => {
					sweepInFlight = false;
				});
		}, sweepIntervalMs);
		sweepTimer.unref?.();
	}
	return {
		url: `http://${LOOPBACK}:${boundPort}`,
		port: boundPort,
		hostname: LOOPBACK,
		csrfToken,
		enforceGuardrailsNow: () => enforceGuardrailsNow(),
		stop: () => {
			if (sweepTimer !== undefined) {
				clearInterval(sweepTimer);
				sweepTimer = undefined;
			}
			server.stop(true);
		},
	};
}

export function runMonitorCli(
	args: string[],
	options: { cwd?: string } = {},
): {
	exitCode: number;
	stdout: string;
	stderr: string;
	handle?: MonitorServerHandle;
} {
	if (args.includes("--help") || args.includes("-h")) {
		return {
			exitCode: 0,
			stdout: `usage: ${MONITOR_START_INVOCATION}\n`,
			stderr: "",
		};
	}
	let repoRoot = options.cwd ?? process.cwd();
	let stateRoot: string | undefined;
	let port = DEFAULT_PORT;
	let invalid = false;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		if (arg === "--state-root") {
			const next = args[++i];
			if (!next || next.startsWith("--")) {
				invalid = true;
				break;
			}
			stateRoot = next;
		} else if (arg === "--port") {
			const next = args[++i];
			if (!next || !/^\d+$/.test(next)) {
				invalid = true;
				break;
			}
			port = Number(next);
		} else if (arg.startsWith("--")) {
			invalid = true;
			break;
		} else {
			repoRoot = resolve(arg);
		}
	}
	if (invalid || !Number.isInteger(port) || port < 0 || port > 65535) {
		return {
			exitCode: 2,
			stdout: "",
			stderr: `usage: ${MONITOR_START_INVOCATION}\n`,
		};
	}
	const handle = startMonitorServer({
		repoRoot,
		port,
		...(stateRoot === undefined ? {} : { stateRoot }),
	});
	return {
		exitCode: 0,
		stdout: `Agent session monitor listening on ${handle.url}\n`,
		stderr: "",
		handle,
	};
}

if (import.meta.main) {
	const result = runMonitorCli(process.argv.slice(2));
	if (result.stdout) process.stdout.write(result.stdout);
	if (result.stderr) process.stderr.write(result.stderr);
	if (result.exitCode !== 0 || !result.handle) {
		process.exit(result.exitCode);
	}
}
