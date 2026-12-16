import { resolve } from "node:path";
import { createDeliveryWorkerProvider } from "./delivery-worker-provider";
import {
	type SessionFilter,
	type SessionProvider,
	SessionRuntime,
	aggregateSessions,
	filterSessions,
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

const json = (body: unknown, status: number, headers: HeadersInit = {}) =>
	Response.json(body, { status, headers });

export function startMonitorServer(options: {
	repoRoot: string;
	stateRoot?: string;
	providers?: readonly SessionProvider[];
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
	const providers = options.providers ?? [
		createDeliveryWorkerProvider({
			repoRoot: options.repoRoot,
			...(options.stateRoot === undefined
				? {}
				: { stateRoot: options.stateRoot }),
		}),
	];
	const now = options.now ?? (() => new Date());

	const server = Bun.serve({
		hostname: LOOPBACK,
		port: options.port ?? DEFAULT_PORT,
		async fetch(request) {
			if (!LOOPBACK_HOST.test(request.headers.get("host") ?? "")) {
				return json({ error: "Forbidden host" }, 403);
			}
			const url = new URL(request.url);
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
				const snapshot = await aggregateSessions(providers, now());
				return json(
					{
						...snapshot,
						sessions: filterSessions(snapshot.sessions, filter),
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
