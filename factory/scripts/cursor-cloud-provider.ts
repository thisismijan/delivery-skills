import {
	type AgentSession,
	type SessionProvider,
	type SessionStatus,
	type SessionTokenUsage,
	normalizeRepoName,
	sanitizeMessage,
} from "./monitor-types";

export interface CursorCloudProviderOptions {
	env?: Record<string, string | undefined>;
	apiBaseUrl?: string;
	fetchFn?: typeof fetch;
	timeoutMs?: number;
	usageTimeoutMs?: number;
}

const PROVIDER_ID = "cursor-cloud";
const ID_PREFIX = `${PROVIDER_ID}:`;
const DEFAULT_API_BASE_URL = "https://api.cursor.com";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_USAGE_LOOKUPS = 25;
const MAX_PAGES = 5;
const DEFAULT_USAGE_TIMEOUT_MS = 1500;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 60_000;
const MIN_RATE_LIMIT_BACKOFF_MS = 15_000;
const MAX_RATE_LIMIT_BACKOFF_MS = 300_000;
const NO_KEY_MESSAGE = "CURSOR_API_KEY is not set";
const FEATURE_UNAVAILABLE_REASON =
	"Token usage unavailable for this plan (feature_unavailable)";
const NOT_REPORTED_REASON = "Token usage not reported for this agent";

const ACTIVE_STATUSES = new Set(["running", "creating", "pending", "queued"]);
const IDLE_STATUSES = new Set(["idle", "waiting"]);
const FINISHED_STATUSES = new Set([
	"finished",
	"stopped",
	"failed",
	"expired",
	"error",
	"cancelled",
	"canceled",
]);

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const str = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const num = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: undefined;

export function makeScrubber(key: string) {
	const secrets = [
		`Basic ${Buffer.from(`${key}:`).toString("base64")}`,
		Buffer.from(`${key}:`).toString("base64"),
		Buffer.from(key).toString("base64"),
		encodeURIComponent(key),
		key,
	].filter((secret, i, all) => secret !== "" && all.indexOf(secret) === i);
	return (raw: string): string => {
		let text = raw;
		for (const secret of secrets) text = text.split(secret).join("[redacted]");
		text = text.replace(/Basic\s+[A-Za-z0-9+/=_-]{8,}/gi, "Basic [redacted]");
		return sanitizeMessage(text);
	};
}

function tokensFrom(source: unknown): SessionTokenUsage | undefined {
	if (!isRecord(source)) return undefined;
	const nested = [source.usage, source.tokenUsage, source.tokens].find(
		isRecord,
	);
	const usage = nested ?? source;
	const input = num(usage.inputTokens);
	const output = num(usage.outputTokens);
	const cacheRead = num(usage.cacheReadTokens);
	const cacheWrite = num(usage.cacheWriteTokens);
	const total =
		num(usage.totalTokens) ??
		(input === undefined && output === undefined
			? undefined
			: (input ?? 0) + (output ?? 0));
	if (total === undefined) return undefined;
	return {
		available: true,
		totalTokens: total,
		...(input === undefined ? {} : { inputTokens: input }),
		...(output === undefined ? {} : { outputTokens: output }),
		...(cacheRead === undefined ? {} : { cacheReadTokens: cacheRead }),
		...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
	};
}

function mapStatus(raw: string | undefined): SessionStatus {
	const status = raw?.toLowerCase() ?? "";
	if (FINISHED_STATUSES.has(status)) return "finished";
	if (IDLE_STATUSES.has(status)) return "idle";
	if (ACTIVE_STATUSES.has(status)) return "active";
	return "active";
}

function taskOf(agent: Json, id: string): string {
	const prompt = agent.prompt;
	return (
		str(agent.name) ??
		str(agent.summary) ??
		str(prompt) ??
		(isRecord(prompt) ? str(prompt.text) : undefined) ??
		id
	);
}

const UNVIEWED_FINISH_WINDOW_MS = 24 * 60 * 60 * 1000;
const CLOUD_SKIP_UNVIEWED_STATUSES = new Set(["EXPIRED"]);
const CLOUD_NEEDS_INPUT_STATUSES = new Set([
	"WAITING",
	"WAITING_FOR_INPUT",
	"NEEDS_INPUT",
	"AWAITING_INPUT",
	"AWAITING_APPROVAL",
	"NEEDS_APPROVAL",
	"BLOCKED",
	"PAUSED",
]);

function attentionOf(
	rawStatus: string | undefined,
	status: AgentSession["status"],
	completedAtMs: number,
	nowMs: number,
): AgentSession["attention"] {
	const upper = (rawStatus ?? "").toUpperCase();
	if (CLOUD_NEEDS_INPUT_STATUSES.has(upper)) {
		return {
			state: "needs_input",
			reason: `Cloud agent waiting for input (${upper})`,
		};
	}
	if (
		status === "finished" &&
		!CLOUD_SKIP_UNVIEWED_STATUSES.has(upper) &&
		Number.isFinite(completedAtMs) &&
		nowMs - completedAtMs >= 0 &&
		nowMs - completedAtMs <= UNVIEWED_FINISH_WINDOW_MS
	) {
		return {
			state: "finished_unviewed",
			reason: `Finished (${upper || "FINISHED"}) — not yet viewed`,
		};
	}
	return undefined;
}

function activityOf(agent: Json, rawStatus: string | undefined): string {
	const target = isRecord(agent.target) ? agent.target : {};
	const branch = str(target.branchName);
	const pr = str(target.prUrl);
	const summary = str(agent.summary);
	const where = [
		branch === undefined ? undefined : `branch ${branch}`,
		pr === undefined ? undefined : `PR ${pr}`,
	].filter((part) => part !== undefined);
	return [
		rawStatus ?? "unknown",
		summary === undefined ? undefined : `- ${summary}`,
		where.length === 0 ? undefined : `(${where.join(", ")})`,
	]
		.filter((part) => part !== undefined)
		.join(" ");
}

export function parseRetryAfterMs(
	headerValue: string | null,
	nowMs: number,
): number {
	const trimmed = headerValue?.trim() ?? "";
	if (trimmed === "") return DEFAULT_RATE_LIMIT_BACKOFF_MS;
	const clamp = (ms: number) =>
		Math.min(
			MAX_RATE_LIMIT_BACKOFF_MS,
			Math.max(MIN_RATE_LIMIT_BACKOFF_MS, ms),
		);
	if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
		if (!/^\d+$/.test(trimmed)) return DEFAULT_RATE_LIMIT_BACKOFF_MS;
		const seconds = Number.parseInt(trimmed, 10);
		if (!Number.isFinite(seconds)) return DEFAULT_RATE_LIMIT_BACKOFF_MS;
		return clamp(seconds * 1000);
	}
	const parsedDateMs = Date.parse(trimmed);
	if (Number.isNaN(parsedDateMs)) return DEFAULT_RATE_LIMIT_BACKOFF_MS;
	return clamp(parsedDateMs - nowMs);
}

export function createCursorCloudProvider(
	options: CursorCloudProviderOptions = {},
): SessionProvider {
	const baseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(
		/\/+$/,
		"",
	);
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const usageTimeoutMs =
		options.usageTimeoutMs ?? Math.min(timeoutMs, DEFAULT_USAGE_TIMEOUT_MS);
	const readKey = () =>
		(options.env ?? process.env).CURSOR_API_KEY?.trim() ?? "";

	const request = (
		key: string,
		path: string,
		method: "GET" | "POST",
		signal: AbortSignal = AbortSignal.timeout(timeoutMs),
	): Promise<Response> =>
		(options.fetchFn ?? fetch)(`${baseUrl}${path}`, {
			method,
			headers: {
				Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`,
				Accept: "application/json",
			},
			signal,
		});

	let usageRouteNotFound = false;
	let lastKey = "";
	let lastGoodSessions: AgentSession[] | null = null;
	let backoffUntilMs = 0;
	let pollSeq = 0;
	let lastGoodSeq = 0;
	// Bumped on every key change, so a poll begun under an old key writes nothing.
	let keyEpoch = 0;
	// Session id -> last poll begun before its stop; such polls still list it live.
	const stoppedSessionIds = new Map<string, number>();

	const asStopped = (session: AgentSession): AgentSession => {
		const { attention: _attention, ...rest } = session;
		return {
			...rest,
			status: "idle",
			currentActivity: "Stop requested",
			capabilities: {
				...session.capabilities,
				canKill: false,
				killReason: "Stop requested",
			},
		};
	};

	function rateLimitResult(
		scrub: (raw: string) => string,
		remainingMs: number,
		epoch: number,
	) {
		const retrySeconds = Math.max(1, Math.ceil(remainingMs / 1000));
		if (epoch === keyEpoch && lastGoodSessions !== null) {
			return {
				mode: "degraded" as const,
				message: scrub(
					`Cursor API rate-limited (HTTP 429); showing cached sessions, retrying in ${retrySeconds}s`,
				),
				sessions: [...lastGoodSessions],
			};
		}
		return {
			mode: "failed" as const,
			message: scrub(
				`Cursor API rate-limited (HTTP 429); retrying in ${retrySeconds}s`,
			),
			sessions: [],
		};
	}

	async function lookupUsage(
		key: string,
		id: string,
		signal: AbortSignal,
	): Promise<{
		tokens: SessionTokenUsage;
		featureUnavailable: boolean;
		notFound: boolean;
		rateLimited?: true;
		retryAfterHeader?: string | null;
	}> {
		const unavailable = (
			reason: string,
			featureUnavailable = false,
			notFound = false,
		) => ({
			tokens: { available: false as const, reason },
			featureUnavailable,
			notFound,
		});
		try {
			const res = await request(
				key,
				`/v0/agents/${encodeURIComponent(id)}/usage`,
				"GET",
				signal,
			);
			if (res.status === 429) {
				return {
					...unavailable(NOT_REPORTED_REASON),
					rateLimited: true,
					retryAfterHeader: res.headers.get("retry-after"),
				};
			}
			const text = await res.text();
			if (res.status === 403 && text.includes("feature_unavailable")) {
				return unavailable(FEATURE_UNAVAILABLE_REASON, true, false);
			}
			if (res.status === 404) {
				return unavailable(NOT_REPORTED_REASON, false, true);
			}
			if (!res.ok) return unavailable(NOT_REPORTED_REASON);
			return {
				tokens: tokensFrom(JSON.parse(text)) ?? {
					available: false,
					reason: NOT_REPORTED_REASON,
				},
				featureUnavailable: false,
				notFound: false,
			};
		} catch {
			return unavailable(NOT_REPORTED_REASON);
		}
	}

	return {
		id: PROVIDER_ID,
		getBackoffUntilMs() {
			return backoffUntilMs;
		},
		async listSessions(now) {
			const key = readKey();
			if (key === "") {
				keyEpoch += 1;
				lastKey = "";
				usageRouteNotFound = false;
				lastGoodSessions = null;
				stoppedSessionIds.clear();
				backoffUntilMs = 0;
				return { mode: "absent", message: NO_KEY_MESSAGE, sessions: [] };
			}
			if (key !== lastKey) {
				keyEpoch += 1;
				lastKey = key;
				usageRouteNotFound = false;
				lastGoodSessions = null;
				stoppedSessionIds.clear();
				backoffUntilMs = 0;
			}
			const epoch = keyEpoch;
			const scrub = makeScrubber(key);
			const seq = ++pollSeq;
			const nowMs = now.getTime();
			if (backoffUntilMs > 0 && nowMs < backoffUntilMs) {
				return rateLimitResult(scrub, backoffUntilMs - nowMs, epoch);
			}
			if (backoffUntilMs > 0 && nowMs >= backoffUntilMs) {
				backoffUntilMs = 0;
			}
			try {
				const agents: unknown[] = [];
				const seen = new Set<string>();
				let cursor: string | undefined;
				let warning: string | undefined;
				for (let page = 0; page < MAX_PAGES; page++) {
					const path =
						cursor === undefined
							? "/v0/agents"
							: `/v0/agents?cursor=${encodeURIComponent(cursor)}`;
					const res = await request(key, path, "GET");
					if (res.status === 429) {
						const backoffMs = parseRetryAfterMs(
							res.headers.get("retry-after"),
							nowMs,
						);
						if (epoch === keyEpoch) {
							backoffUntilMs = Math.max(backoffUntilMs, nowMs + backoffMs);
						}
						return rateLimitResult(scrub, backoffMs, epoch);
					}
					if (!res.ok) {
						if (page > 0) {
							warning = scrub(
								`Cursor API page ${page + 1} failed (HTTP ${res.status}); showing partial results`,
							);
							break;
						}
						return {
							mode: "failed",
							message: scrub(
								res.status === 401 || res.status === 403
									? `Cursor API rejected the credentials (HTTP ${res.status})`
									: `Cursor API request failed (HTTP ${res.status})`,
							),
							sessions: [],
						};
					}
					const body: unknown = await res.json();
					const pageAgents = isRecord(body) ? body.agents : undefined;
					if (!Array.isArray(pageAgents)) {
						if (page > 0) break;
						return {
							mode: "failed",
							message: "Cursor API returned an unexpected agents payload",
							sessions: [],
						};
					}
					agents.push(...pageAgents);
					const next = isRecord(body) ? str(body.nextCursor) : undefined;
					if (next === undefined || seen.has(next)) break;
					seen.add(next);
					cursor = next;
				}

				const rows: {
					entry: Json;
					id: string;
					rawStatus: string | undefined;
					status: SessionStatus;
					tokens: SessionTokenUsage | undefined;
				}[] = [];
				for (const entry of agents) {
					if (!isRecord(entry)) continue;
					const id = str(entry.id);
					if (id === undefined) continue;
					const rawStatus = str(entry.status);
					rows.push({
						entry,
						id,
						rawStatus,
						status: mapStatus(rawStatus),
						tokens: tokensFrom(entry),
					});
				}

				const lookups = usageRouteNotFound
					? []
					: rows
							.filter(
								(row) => row.tokens === undefined && row.status !== "finished",
							)
							.slice(0, MAX_USAGE_LOOKUPS);
				let usageBackoffMs = 0;
				if (lookups.length > 0) {
					const controller = new AbortController();
					const timer = setTimeout(() => controller.abort(), usageTimeoutMs);
					try {
						const results = await Promise.all(
							lookups.map(async (row) => {
								const usage = await lookupUsage(key, row.id, controller.signal);
								if (usage.rateLimited) {
									usageBackoffMs = Math.max(
										usageBackoffMs,
										parseRetryAfterMs(usage.retryAfterHeader ?? null, nowMs),
									);
									controller.abort();
								}
								return usage;
							}),
						);
						lookups.forEach((row, i) => {
							row.tokens = results[i]?.tokens;
						});
						if (epoch === keyEpoch && results.every((r) => r.notFound)) {
							usageRouteNotFound = true;
						}
					} finally {
						clearTimeout(timer);
					}
				}

				const listed: AgentSession[] = rows.map((row) => {
					const { entry, id, rawStatus, status } = row;
					const tokens: SessionTokenUsage = row.tokens ?? {
						available: false,
						reason: NOT_REPORTED_REASON,
					};
					const startedMs = Date.parse(str(entry.createdAt) ?? "");
					const start = Number.isNaN(startedMs) ? now.getTime() : startedMs;
					const endMs = Date.parse(
						str(entry.finishedAt) ?? str(entry.updatedAt) ?? "",
					);
					const hasExplicitEnd = !Number.isNaN(endMs);
					const completedAtMs = hasExplicitEnd
						? endMs
						: Number.isNaN(startedMs)
							? Number.NaN
							: startedMs;
					const end =
						status === "finished"
							? hasExplicitEnd
								? endMs
								: start
							: now.getTime();
					const source = isRecord(entry.source) ? entry.source : {};
					const repo = normalizeRepoName(str(source.repository));
					const attention = attentionOf(
						rawStatus,
						status,
						completedAtMs,
						now.getTime(),
					);
					return {
						id: `${ID_PREFIX}${id}`,
						provider: PROVIDER_ID,
						runtime: "cloud",
						status,
						startedAt: new Date(start).toISOString(),
						durationSeconds: Math.max(0, Math.floor((end - start) / 1000)),
						task: scrub(taskOf(entry, id)),
						currentActivity: scrub(activityOf(entry, rawStatus)),
						...(repo === undefined ? {} : { repo: scrub(repo) }),
						...(attention === undefined ? {} : { attention }),
						tokens,
						capabilities: {
							canKill: status !== "finished",
							...(status === "finished"
								? { killReason: "Agent has already finished" }
								: {}),
							hasTokens: tokens.available,
							hasLiveActivity: true,
						},
					};
				});
				const sessions = listed.map((session) =>
					epoch === keyEpoch && seq <= (stoppedSessionIds.get(session.id) ?? 0)
						? asStopped(session)
						: session,
				);
				// A partial list never replaces a full one; nor does an older poll.
				const complete = warning === undefined;
				const keep =
					epoch === keyEpoch &&
					seq > lastGoodSeq &&
					(complete || (usageBackoffMs > 0 && lastGoodSessions === null));
				if (keep) {
					lastGoodSessions = sessions;
					lastGoodSeq = seq;
					// This poll began after those stops, so upstream is authoritative.
					for (const [id, stopSeq] of stoppedSessionIds) {
						if (seq > stopSeq) stoppedSessionIds.delete(id);
					}
				}
				if (usageBackoffMs > 0) {
					if (epoch === keyEpoch) {
						backoffUntilMs = Math.max(backoffUntilMs, nowMs + usageBackoffMs);
					}
					return {
						mode: "degraded",
						message: scrub(
							`Cursor API usage rate-limited (HTTP 429); token counts incomplete, retrying in ${Math.ceil(usageBackoffMs / 1000)}s`,
						),
						sessions,
					};
				}
				if (!complete) {
					return { mode: "available", message: warning, sessions };
				}
				return { mode: "available", sessions };
			} catch (error) {
				return {
					mode: "failed",
					message: scrub(
						error instanceof Error ? error.message : String(error),
					),
					sessions: [],
				};
			}
		},
		async stopSession(sessionId) {
			const key = readKey();
			if (key === "") return { ok: false, message: NO_KEY_MESSAGE };
			const agentId = sessionId.startsWith(ID_PREFIX)
				? sessionId.slice(ID_PREFIX.length)
				: "";
			if (agentId === "") {
				return {
					ok: false,
					message: "Not a Cursor Cloud Agent session id",
				};
			}
			const scrub = makeScrubber(key);
			const epoch = keyEpoch;
			try {
				const res = await request(
					key,
					`/v0/agents/${encodeURIComponent(agentId)}/stop`,
					"POST",
				);
				if (res.ok && key === lastKey && epoch === keyEpoch) {
					stoppedSessionIds.set(sessionId, pollSeq);
					lastGoodSessions =
						lastGoodSessions?.map((s) =>
							s.id === sessionId ? asStopped(s) : s,
						) ?? null;
				}
				return res.ok
					? { ok: true, message: `Stop requested for ${scrub(agentId)}` }
					: {
							ok: false,
							message: scrub(`Cursor API stop failed (HTTP ${res.status})`),
						};
			} catch (error) {
				return {
					ok: false,
					message: scrub(
						error instanceof Error ? error.message : String(error),
					),
				};
			}
		},
	};
}
