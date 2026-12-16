import { resolve } from "node:path";
import { z } from "zod";
import { createClaudeCodeProvider } from "./claude-code-provider";
import { createClaudeDesktopProvider } from "./claude-desktop-provider";
import { createCodexCliProvider } from "./codex-cli-provider";
import { createCursorCliProvider } from "./cursor-cli-provider";
import { createCursorCloudProvider } from "./cursor-cloud-provider";
import { createCursorIdeProvider } from "./cursor-ide-provider";
import { createDeliveryWorkerProvider } from "./delivery-worker-provider";
import {
	type EmergencyStopExecutor,
	EmergencyStopRequest,
	type EmergencyStopResultItem,
	createEmergencyStopExecutor,
} from "./monitor-emergency-stop";
import {
	type MonthlyTokenReader,
	createMonthlyTokenReader,
	summarizeSnapshotMonthlyTokens,
} from "./monitor-monthly-tokens";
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

const LOOPBACK_ORIGIN = /^http:\/\/127\.0\.0\.1(:\d+)?$/;
const MAX_KILL_TARGETS = 500;
const KillAllBody = z.object({
	targetIds: z.array(z.string().min(1).max(500)).max(MAX_KILL_TARGETS),
});

type KillStatus = "stopped" | "skipped" | "failed";
interface KillResult {
	id: string;
	ok: boolean;
	status: KillStatus;
	message: string;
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
	providers?: readonly SessionProvider[];
	monthlyTokensReader?: MonthlyTokenReader;
	emergencyStopExecutor?: EmergencyStopExecutor;
	host?: string;
	port?: number;
	now?: () => Date;
}): MonitorServerHandle {
	const host = options.host ?? LOOPBACK;
	if (host !== LOOPBACK) {
		throw new Error(
			`The monitor binds only to the ${LOOPBACK} loopback address, not '${host}'.`,
		);
	}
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
				if (origin !== null && !LOOPBACK_ORIGIN.test(origin)) {
					return json({ error: "Forbidden origin" }, 403);
				}
				const type = request.headers.get("content-type") ?? "";
				if (type.split(";")[0]?.trim().toLowerCase() !== "application/json") {
					return json({ error: "Content-Type must be application/json" }, 415);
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
				return json({ error: "Not found" }, 404);
			}
			if (request.method === "GET" && url.pathname === "/") {
				return new Response(renderMonitorHtml(), { headers: HTML_HEADERS });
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
					{ "Cache-Control": "no-store" },
				);
			}
			return json({ error: "Not found" }, 404);
		},
	});

	const port = server.port as number;
	return {
		url: `http://${LOOPBACK}:${port}`,
		port,
		hostname: LOOPBACK,
		stop: () => {
			server.stop(true);
		},
	};
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	let repoRoot = process.cwd();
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
		console.error(`usage: ${MONITOR_START_INVOCATION}`);
		process.exit(2);
	}
	const handle = startMonitorServer({
		repoRoot,
		port,
		...(stateRoot === undefined ? {} : { stateRoot }),
	});
	console.log(`Agent session monitor listening on ${handle.url}`);
}
