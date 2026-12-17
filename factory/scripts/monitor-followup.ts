import { makeScrubber } from "./cursor-cloud-provider";
import { type AgentSession, sanitizeMessage } from "./monitor-types";

export const MAX_FOLLOWUP_LENGTH = 4000;

export type FollowupStatus = "sent" | "unsupported" | "invalid" | "failed";

export interface FollowupResult {
	id: string;
	ok: boolean;
	status: FollowupStatus;
	message: string;
}

export interface SendFollowupDeps {
	env?: Record<string, string | undefined>;
	apiBaseUrl?: string;
	fetchFn?: typeof fetch;
	timeoutMs?: number;
}

const CURSOR_CLOUD_PROVIDER = "cursor-cloud";
const CURSOR_CLOUD_PREFIX = `${CURSOR_CLOUD_PROVIDER}:`;
const DEFAULT_API_BASE_URL = "https://api.cursor.com";
const DEFAULT_TIMEOUT_MS = 10_000;
const NO_KEY_MESSAGE = "CURSOR_API_KEY is not set";

export async function sendSessionFollowup(
	session: Pick<AgentSession, "id" | "provider">,
	text: string,
	deps: SendFollowupDeps = {},
): Promise<FollowupResult> {
	const trimmed = typeof text === "string" ? text.trim() : "";
	if (trimmed === "") {
		return {
			id: session.id,
			ok: false,
			status: "invalid",
			message: "Follow-up message must not be empty",
		};
	}
	if (trimmed.length > MAX_FOLLOWUP_LENGTH) {
		return {
			id: session.id,
			ok: false,
			status: "invalid",
			message: `Follow-up message exceeds ${MAX_FOLLOWUP_LENGTH} characters`,
		};
	}
	if (session.provider !== CURSOR_CLOUD_PROVIDER) {
		return {
			id: session.id,
			ok: false,
			status: "unsupported",
			message: sanitizeMessage(
				`Provider '${session.provider}' does not support session follow-ups`,
			),
		};
	}
	const agentId = session.id.startsWith(CURSOR_CLOUD_PREFIX)
		? session.id.slice(CURSOR_CLOUD_PREFIX.length)
		: "";
	if (agentId === "") {
		return {
			id: session.id,
			ok: false,
			status: "invalid",
			message: "Not a Cursor Cloud Agent session id",
		};
	}

	const key = (deps.env ?? process.env).CURSOR_API_KEY?.trim() ?? "";
	if (key === "") {
		return {
			id: session.id,
			ok: false,
			status: "failed",
			message: NO_KEY_MESSAGE,
		};
	}

	const baseUrl = (deps.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(/\/+$/, "");
	const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const scrub = makeScrubber(key);

	try {
		const res = await (deps.fetchFn ?? fetch)(
			`${baseUrl}/v0/agents/${encodeURIComponent(agentId)}/followup`,
			{
				method: "POST",
				headers: {
					Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`,
					"Content-Type": "application/json",
					Accept: "application/json",
				},
				body: JSON.stringify({ prompt: { text: trimmed } }),
				signal: AbortSignal.timeout(timeoutMs),
			},
		);
		if (!res.ok) {
			const detail =
				res.status === 401 || res.status === 403
					? `Cursor API rejected the credentials (HTTP ${res.status})`
					: `Cursor API followup failed (HTTP ${res.status})`;
			return {
				id: session.id,
				ok: false,
				status: "failed",
				message: scrub(detail),
			};
		}
		return {
			id: session.id,
			ok: true,
			status: "sent",
			message: `Follow-up sent to ${scrub(agentId)}`,
		};
	} catch (error) {
		return {
			id: session.id,
			ok: false,
			status: "failed",
			message: scrub(error instanceof Error ? error.message : String(error)),
		};
	}
}
