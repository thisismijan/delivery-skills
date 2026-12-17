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
import { ConcurrencyConflict } from "./ledger-store";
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
	stop(): void;
}

const LOOPBACK = "127.0.0.1";
const DEFAULT_PORT = 4319;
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
						const snapshot = await aggregateSessions(providers, now());
						const killable = snapshot.sessions.filter(
							(s) => s.capabilities.canKill,
						);
						for (const session of killable) {
							const outcome = await killSession(
								providers,
								snapshot.sessions,
								session.id,
							);
							results.push({ ...outcome, category: "session" });
						}
					}
					const systemResults = await emergencyStop.stopSystemTargets(opts);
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
					const snapshot = await aggregateSessions(providers, now());
					const results: KillResult[] = [];
					for (const id of new Set(parsed.data.targetIds)) {
						results.push(await killSession(providers, snapshot.sessions, id));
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
					const snapshot = await aggregateSessions(providers, now());
					if (!snapshot.sessions.some((session) => session.id === id)) {
						return json({ error: "Session not found" }, 404);
					}
					return json(
						await killSession(providers, snapshot.sessions, id),
						200,
						{
							"Cache-Control": "no-store",
						},
					);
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
					const snapshot = await aggregateSessions(providers, now());
					const target = snapshot.sessions.find((session) => session.id === id);
					if (!target) {
						return json({ error: "Session not found" }, 404);
					}
					return json(
						await sendSessionFollowup(
							target,
							parsed.data.text,
							options.followupDeps,
						),
						200,
						{ "Cache-Control": "no-store" },
					);
				}
				const openMatch = /^\/api\/sessions\/([^/]+)\/open$/.exec(url.pathname);
				if (openMatch) {
					let id: string;
					try {
						id = decodeURIComponent(openMatch[1] as string);
					} catch {
						return json({ error: "Invalid session id" }, 400);
					}
					const snapshot = await aggregateSessions(providers, now());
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
			if (request.method === "GET") {
				const peekMatch = /^\/api\/sessions\/([^/]+)\/peek$/.exec(url.pathname);
				if (peekMatch) {
					let id: string;
					try {
						id = decodeURIComponent(peekMatch[1] as string);
					} catch {
						return json({ error: "Invalid session id" }, 400);
					}
					const snapshot = await aggregateSessions(providers, now());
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
				const currentNow = now();
				const snapshot = await aggregateSessions(providers, currentNow);
				const monthlyTokens = monthlyReader.read(currentNow, snapshot.sessions);
				return json(
					{
						...snapshot,
						sessions: filterSessions(snapshot.sessions, filter),
						monthlyTokens,
					},
					200,
					{
						"Cache-Control": "no-store",
						"X-Delivery-CSRF": csrfToken,
					},
				);
			}
			return json({ error: "Not found" }, 404);
		},
	});

	boundPort = server.port as number;
	return {
		url: `http://${LOOPBACK}:${boundPort}`,
		port: boundPort,
		hostname: LOOPBACK,
		csrfToken,
		stop: () => {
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
