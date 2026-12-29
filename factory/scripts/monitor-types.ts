import { z } from "zod";

export const SessionRuntime = z.enum(["local", "cloud", "ide", "desktop"]);
export type SessionRuntime = z.infer<typeof SessionRuntime>;

export const SessionStatus = z.enum([
	"needs_input",
	"active",
	"idle",
	"finished",
]);
export type SessionStatus = z.infer<typeof SessionStatus>;

export const SessionAttentionState = z.enum([
	"needs_input",
	"finished_unviewed",
]);
export type SessionAttentionState = z.infer<typeof SessionAttentionState>;

export const SessionAttention = z.object({
	state: SessionAttentionState,
	reason: z.string(),
});
export type SessionAttention = z.infer<typeof SessionAttention>;

export const SessionCapabilities = z.object({
	canKill: z.boolean(),
	killReason: z.string().optional(),
	hasTokens: z.boolean(),
	hasLiveActivity: z.boolean(),
});
export type SessionCapabilities = z.infer<typeof SessionCapabilities>;

export const SessionTokenUsage = z.discriminatedUnion("available", [
	z.object({
		available: z.literal(true),
		totalTokens: z.number(),
		inputTokens: z.number().optional(),
		outputTokens: z.number().optional(),
		cacheReadTokens: z.number().optional(),
		cacheWriteTokens: z.number().optional(),
	}),
	z.object({ available: z.literal(false), reason: z.string() }),
]);
export type SessionTokenUsage = z.infer<typeof SessionTokenUsage>;

export const DeliverySessionMeta = z.object({
	runId: z.string(),
	key: z.string(),
	mr: z.string().optional(),
	sandboxed: z.boolean(),
	runTokens: z.number().optional(),
});
export type DeliverySessionMeta = z.infer<typeof DeliverySessionMeta>;

export const AgentSession = z.object({
	id: z.string(),
	provider: z.string(),
	runtime: SessionRuntime,
	status: SessionStatus,
	startedAt: z.string(),
	lastActiveAt: z.string().optional(),
	durationSeconds: z.number(),
	task: z.string(),
	currentActivity: z.string(),
	repo: z.string().optional(),
	workspacePath: z.string().min(1).optional(),
	attention: SessionAttention.optional(),
	tokens: SessionTokenUsage,
	capabilities: SessionCapabilities,
	delivery: DeliverySessionMeta.optional(),
});
export type AgentSession = z.infer<typeof AgentSession>;

export const ProviderMode = z.enum([
	"available",
	"degraded",
	"absent",
	"failed",
]);
export type ProviderMode = z.infer<typeof ProviderMode>;

export const SessionProviderStatus = z.object({
	provider: z.string(),
	mode: ProviderMode,
	message: z.string().optional(),
	sessionCount: z.number(),
});
export type SessionProviderStatus = z.infer<typeof SessionProviderStatus>;

export const MonthlyProviderTokens = z.object({
	provider: z.string(),
	totalTokens: z.number(),
	inputTokens: z.number().optional(),
	outputTokens: z.number().optional(),
	cacheReadTokens: z.number().optional(),
	cacheWriteTokens: z.number().optional(),
	sessionCount: z.number(),
});
export type MonthlyProviderTokens = z.infer<typeof MonthlyProviderTokens>;

export const MonthlyTokenSummary = z.object({
	month: z.string(),
	monthLabel: z.string(),
	totalTokens: z.number(),
	byProvider: z.array(MonthlyProviderTokens),
});
export type MonthlyTokenSummary = z.infer<typeof MonthlyTokenSummary>;

export const MonitorSnapshot = z.object({
	generatedAt: z.string(),
	providers: z.array(SessionProviderStatus),
	sessions: z.array(AgentSession),
	monthlyTokens: MonthlyTokenSummary.optional(),
});
export type MonitorSnapshot = z.infer<typeof MonitorSnapshot>;

export interface SessionProvider {
	id: string;
	listSessions(now: Date): Promise<{
		mode: ProviderMode;
		message?: string;
		sessions: AgentSession[];
	}>;
	stopSession?(sessionId: string): Promise<{ ok: boolean; message: string }>;
	getBackoffUntilMs?(): number;
}

export interface SessionFilter {
	provider?: string;
	runtime?: SessionRuntime;
	runId?: string;
}

const MAX_MESSAGE_LENGTH = 200;

export function sanitizeMessage(raw: string): string {
	const text = Array.from(raw, (char) => {
		const code = char.charCodeAt(0);
		return code < 32 || code === 127 ? " " : char;
	})
		.join("")
		.replace(/\s+/g, " ")
		.trim();
	if (text === "") return "Unknown error";
	return text.length > MAX_MESSAGE_LENGTH
		? `${text.slice(0, MAX_MESSAGE_LENGTH - 3)}...`
		: text;
}

const GENERIC_REPO_SEGMENTS = new Set(["workspace", "agent", "root", "home"]);

export function normalizeRepoName(raw: string | undefined): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed) return undefined;

	if (/^https?:\/\//i.test(trimmed)) {
		try {
			const url = new URL(trimmed);
			const path = url.pathname
				.replace(/^\/+|\/+$/g, "")
				.replace(/\.git$/i, "");
			if (!path) return undefined;
			const parts = path.split("/").filter(Boolean);
			const label =
				parts.length >= 2 ? parts.slice(-2).join("/") : (parts[0] ?? "");
			return label ? sanitizeMessage(label) : undefined;
		} catch {
			return undefined;
		}
	}

	let path = trimmed;
	if (/^file:\/\//i.test(path)) {
		try {
			path = decodeURIComponent(new URL(path).pathname);
		} catch {
			return undefined;
		}
	} else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
		try {
			path = decodeURIComponent(new URL(path).pathname);
		} catch {
			return undefined;
		}
	}

	const cleaned = path.replace(/[\\/]+$/, "");
	const segments = cleaned.split(/[\\/]/).filter(Boolean);
	const last = segments[segments.length - 1]?.replace(/\.git$/i, "");
	if (!last || GENERIC_REPO_SEGMENTS.has(last.toLowerCase())) return undefined;
	return sanitizeMessage(last);
}

const STATUS_RANK: Record<SessionStatus, number> = {
	needs_input: 0,
	active: 1,
	idle: 2,
	finished: 3,
};

type ProviderResult = Awaited<ReturnType<SessionProvider["listSessions"]>>;

async function listProvider(
	provider: SessionProvider,
	now: Date,
): Promise<ProviderResult> {
	try {
		const result = await provider.listSessions(now);
		return {
			mode: ProviderMode.parse(result.mode),
			...(result.message === undefined
				? {}
				: { message: sanitizeMessage(result.message) }),
			sessions: z.array(AgentSession).parse(result.sessions),
		};
	} catch (error) {
		return {
			mode: "failed",
			message: sanitizeMessage(
				error instanceof Error ? error.message : String(error),
			),
			sessions: [],
		};
	}
}

export async function aggregateSessions(
	providers: readonly SessionProvider[],
	now: Date = new Date(),
): Promise<MonitorSnapshot> {
	const results = await Promise.all(
		providers.map((provider) => listProvider(provider, now)),
	);
	const sessions = results
		.flatMap((result) => result.sessions)
		.sort(
			(a, b) =>
				STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
				Date.parse(a.startedAt) - Date.parse(b.startedAt),
		);
	return MonitorSnapshot.parse({
		generatedAt: now.toISOString(),
		providers: providers.map((provider, index) => {
			const result = results[index] as ProviderResult;
			return {
				provider: provider.id,
				mode: result.mode,
				...(result.message === undefined ? {} : { message: result.message }),
				sessionCount: result.sessions.length,
			};
		}),
		sessions,
	});
}

export function filterSessions(
	sessions: readonly AgentSession[],
	filter: SessionFilter,
): AgentSession[] {
	return sessions.filter(
		(session) =>
			(filter.provider === undefined || session.provider === filter.provider) &&
			(filter.runtime === undefined || session.runtime === filter.runtime) &&
			(filter.runId === undefined || session.delivery?.runId === filter.runId),
	);
}
