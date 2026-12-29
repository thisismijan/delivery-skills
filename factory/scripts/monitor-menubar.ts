import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import {
	SessionAttention,
	SessionCapabilities,
	SessionProviderStatus,
	SessionTokenUsage,
	sanitizeMessage,
} from "./monitor-types";

export const DEFAULT_MONITOR_URL = "http://127.0.0.1:4319";
export const DEFAULT_TIMEOUT_MS = 2500;
export const DEFAULT_KILL_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 30_000;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);
const STOP_SESSIONS_LABEL = "Stop Killable Sessions";

export const MenubarFormat = z.enum(["swiftbar", "json", "text"]);
export type MenubarFormat = z.infer<typeof MenubarFormat>;

const MenubarSessionSchema = z
	.object({
		id: z.string(),
		provider: z.string(),
		runtime: z.string(),
		status: z.string(),
		startedAt: z.string(),
		durationSeconds: z.number(),
		task: z.string(),
		currentActivity: z.string(),
		tokens: SessionTokenUsage,
		capabilities: SessionCapabilities,
		delivery: z
			.object({
				runId: z.string(),
				key: z.string(),
				mr: z.string().optional(),
				sandboxed: z.boolean(),
				runTokens: z.number().optional(),
			})
			.optional(),
		attention: SessionAttention.extend({
			updatedAt: z.string().optional(),
		}).optional(),
		repo: z.string().optional(),
		workspace: z.string().optional(),
		cwd: z.string().optional(),
	})
	.passthrough();

export type MenubarSession = z.infer<typeof MenubarSessionSchema>;

const MenubarSnapshotSchema = z.object({
	generatedAt: z.string(),
	providers: z.array(SessionProviderStatus),
	sessions: z.array(MenubarSessionSchema),
});

export interface MenubarCounts {
	total: number;
	active: number;
	needsInput: number;
	unviewed: number;
	idle: number;
	finished: number;
	killable: number;
}

export interface MenubarSessionView {
	id: string;
	provider: string;
	runtime: string;
	status: string;
	needsInput: boolean;
	unviewed: boolean;
	attention?: SessionAttention;
	durationSeconds: number;
	task: string;
	currentActivity: string;
	repo?: string;
	tokens: number | null;
	canKill: boolean;
}

export interface MenubarState {
	online: boolean;
	baseUrl: string;
	checkedAt: string;
	generatedAt: string | null;
	error: string | null;
	counts: MenubarCounts;
	totalTokens: number;
	groups: {
		needsInput: MenubarSessionView[];
		active: MenubarSessionView[];
		unviewed: MenubarSessionView[];
		other: MenubarSessionView[];
	};
	providers: z.infer<typeof SessionProviderStatus>[];
}

export interface CliOptions {
	url: string;
	format: MenubarFormat;
	timeoutMs: number;
	installSwiftBarDir?: string;
	emergencyStop: boolean;
	yes: boolean;
}

export interface EmergencyStopResult {
	online: boolean;
	executed: boolean;
	targetIds: string[];
	stopped: number;
	skipped: number;
	failed: number;
	message: string;
	csrfToken?: string;
}

export function validateLoopbackUrl(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed === "") {
		throw new Error("Monitor URL must not be empty");
	}
	for (const char of trimmed) {
		const code = char.charCodeAt(0);
		if (code < 32 || code === 127) {
			throw new Error("Monitor URL must not contain control characters");
		}
	}
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error(`Invalid monitor URL: '${raw}'`);
	}
	if (parsed.protocol !== "http:") {
		throw new Error(
			`Monitor URL must use http:// on loopback, got '${parsed.protocol}'`,
		);
	}
	if (parsed.username !== "" || parsed.password !== "") {
		throw new Error("Monitor URL must not contain credentials");
	}
	if (parsed.search !== "" || parsed.hash !== "") {
		throw new Error("Monitor URL must not contain query parameters or hash");
	}
	const host = parsed.hostname.toLowerCase();
	if (!LOOPBACK_HOSTS.has(host)) {
		throw new Error(
			`Refusing non-loopback monitor host '${parsed.hostname}'; only 127.0.0.1 and localhost are allowed`,
		);
	}
	if (
		parsed.pathname !== "" &&
		parsed.pathname !== "/" &&
		parsed.pathname !== "/api/sessions"
	) {
		throw new Error(
			`Unexpected monitor URL path '${parsed.pathname}'; expected root or /api/sessions`,
		);
	}
	if (parsed.port === "0") {
		throw new Error("Monitor URL port must be non-zero");
	}
	const port = parsed.port ? `:${parsed.port}` : "";
	return `http://127.0.0.1${port}`;
}

export function sessionNeedsInput(session: MenubarSession): boolean {
	return session.attention?.state === "needs_input";
}

export function sessionFinishedUnviewed(session: MenubarSession): boolean {
	return session.attention?.state === "finished_unviewed";
}

export function sessionCompletionMs(
	session: Pick<MenubarSession, "startedAt" | "durationSeconds" | "attention">,
): number {
	const attUpdated = session.attention?.updatedAt;
	if (attUpdated !== undefined) {
		const trimmed = attUpdated.trim();
		if (trimmed === "") return Number.NEGATIVE_INFINITY;
		const attMs = Date.parse(trimmed);
		return Number.isFinite(attMs) ? attMs : Number.NEGATIVE_INFINITY;
	}
	const startMs = Date.parse(session.startedAt);
	if (!Number.isFinite(startMs)) return Number.NEGATIVE_INFINITY;
	const durMs =
		Number.isFinite(session.durationSeconds) && session.durationSeconds > 0
			? session.durationSeconds * 1000
			: 0;
	return startMs + durMs;
}

export function sessionRepo(session: MenubarSession): string | undefined {
	if (session.repo && session.repo.trim() !== "") return session.repo.trim();
	if (session.workspace && session.workspace.trim() !== "") {
		return session.workspace.trim();
	}
	if (session.cwd && session.cwd.trim() !== "") {
		const name = basename(session.cwd.trim());
		if (name !== "" && name !== "/" && name !== ".") return name;
	}
	if (session.delivery?.runId) return session.delivery.runId;
	return undefined;
}

function toSessionView(session: MenubarSession): MenubarSessionView {
	const repo = sessionRepo(session);
	return {
		id: session.id,
		provider: session.provider,
		runtime: session.runtime,
		status: session.status,
		needsInput: sessionNeedsInput(session),
		unviewed: sessionFinishedUnviewed(session),
		...(session.attention === undefined
			? {}
			: { attention: session.attention }),
		durationSeconds: session.durationSeconds,
		task: session.task,
		currentActivity: session.currentActivity,
		...(repo === undefined ? {} : { repo }),
		tokens: session.tokens.available ? session.tokens.totalTokens : null,
		canKill: session.capabilities.canKill,
	};
}

function offlineState(baseUrl: string, now: Date, error: string): MenubarState {
	return {
		online: false,
		baseUrl,
		checkedAt: now.toISOString(),
		generatedAt: null,
		error: sanitizeMessage(error),
		counts: {
			total: 0,
			active: 0,
			needsInput: 0,
			unviewed: 0,
			idle: 0,
			finished: 0,
			killable: 0,
		},
		totalTokens: 0,
		groups: { needsInput: [], active: [], unviewed: [], other: [] },
		providers: [],
	};
}

export type FetchLike = (
	input: string,
	init?: RequestInit,
) => Promise<Response>;

const CSRF_TOKEN_PATTERN = /^[a-f0-9]{64}$/i;
const HTML_CSRF_PATTERN = /\bCSRF_TOKEN\s*=\s*"([a-f0-9]{64})"/i;

function extractCsrfTokenFromHeader(headers: Headers): string | undefined {
	const raw = headers.get("x-delivery-csrf")?.trim();
	return raw && CSRF_TOKEN_PATTERN.test(raw) ? raw : undefined;
}

async function fetchCsrfTokenFromHtml(
	baseUrl: string,
	fetchFn: FetchLike,
	signal: AbortSignal,
): Promise<string | undefined> {
	try {
		const res = await fetchFn(`${baseUrl}/`, {
			cache: "no-store",
			signal,
		});
		if (!res.ok) return undefined;
		const html = await res.text();
		const match = HTML_CSRF_PATTERN.exec(html);
		return match?.[1];
	} catch {
		return undefined;
	}
}

async function pollMonitorWithCsrf(options?: {
	url?: string;
	timeoutMs?: number;
	now?: () => Date;
	fetchImpl?: FetchLike;
	refresh?: boolean;
}): Promise<{ state: MenubarState; csrfToken?: string }> {
	const baseUrl = validateLoopbackUrl(options?.url ?? DEFAULT_MONITOR_URL);
	const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const now = (options?.now ?? (() => new Date()))();
	const fetchFn = options?.fetchImpl ?? fetch;

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const sessionsPath = options?.refresh
			? "/api/sessions?refresh=1"
			: "/api/sessions";
		const response = await fetchFn(`${baseUrl}${sessionsPath}`, {
			cache: "no-store",
			signal: controller.signal,
		});
		if (!response.ok) {
			return { state: offlineState(baseUrl, now, `HTTP ${response.status}`) };
		}
		const csrfToken = extractCsrfTokenFromHeader(response.headers);
		let rawJson: unknown;
		try {
			rawJson = await response.json();
		} catch {
			return { state: offlineState(baseUrl, now, "Invalid JSON from monitor") };
		}
		const parsed = MenubarSnapshotSchema.safeParse(rawJson);
		if (!parsed.success) {
			return {
				state: offlineState(baseUrl, now, "Unexpected snapshot format"),
			};
		}
		const snapshot = parsed.data;
		const needsInput: MenubarSessionView[] = [];
		const active: MenubarSessionView[] = [];
		const unviewedEntries: Array<{
			view: MenubarSessionView;
			completedMs: number;
		}> = [];
		const other: MenubarSessionView[] = [];

		let activeCount = 0;
		let unviewedCount = 0;
		let idleCount = 0;
		let finishedCount = 0;
		let killableCount = 0;
		let totalTokens = 0;

		for (const session of snapshot.sessions) {
			const view = toSessionView(session);
			if (view.tokens !== null) totalTokens += view.tokens;
			if (view.canKill) killableCount++;
			if (view.unviewed) unviewedCount++;
			const st = view.status.toLowerCase();
			if (st === "active") activeCount++;
			else if (st === "idle") idleCount++;
			else if (st === "finished") finishedCount++;

			if (view.needsInput) {
				needsInput.push(view);
			} else if (st === "active") {
				active.push(view);
			} else if (view.unviewed) {
				unviewedEntries.push({
					view,
					completedMs: sessionCompletionMs(session),
				});
			} else {
				other.push(view);
			}
		}

		unviewedEntries.sort((a, b) => {
			if (b.completedMs !== a.completedMs) {
				return b.completedMs - a.completedMs;
			}
			return a.view.id < b.view.id ? -1 : a.view.id > b.view.id ? 1 : 0;
		});
		const unviewed = unviewedEntries.map((entry) => entry.view);

		return {
			state: {
				online: true,
				baseUrl,
				checkedAt: now.toISOString(),
				generatedAt: snapshot.generatedAt,
				error: null,
				counts: {
					total: snapshot.sessions.length,
					active: activeCount,
					needsInput: needsInput.length,
					unviewed: unviewedCount,
					idle: idleCount,
					finished: finishedCount,
					killable: killableCount,
				},
				totalTokens,
				groups: { needsInput, active, unviewed, other },
				providers: snapshot.providers,
			},
			...(csrfToken ? { csrfToken } : {}),
		};
	} catch (error) {
		if (error instanceof Error && error.name === "AbortError") {
			return {
				state: offlineState(
					baseUrl,
					now,
					`Request timed out after ${timeoutMs}ms`,
				),
			};
		}
		return {
			state: offlineState(
				baseUrl,
				now,
				error instanceof Error ? error.message : String(error),
			),
		};
	} finally {
		clearTimeout(timer);
	}
}

export async function pollMonitor(options?: {
	url?: string;
	timeoutMs?: number;
	now?: () => Date;
	fetchImpl?: FetchLike;
}): Promise<MenubarState> {
	const { state } = await pollMonitorWithCsrf(options);
	return state;
}

export function formatPill(state: MenubarState): string {
	if (!state.online) return "○ Monitor offline";
	const { active, needsInput, unviewed } = state.counts;
	if (active > 0 && needsInput > 0) {
		return `● ${active} active · ${needsInput} needs input`;
	}
	if (active > 0) {
		return `● ${active} active`;
	}
	if (needsInput > 0) {
		return `● ${needsInput} needs input`;
	}
	if (unviewed > 0) {
		return `○ ${unviewed} unviewed`;
	}
	return "○ Idle";
}

function formatDuration(seconds: number): string {
	const s = Math.max(0, Math.floor(seconds));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	return h > 0 ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
}

function formatTokens(count: number): string {
	return count.toLocaleString("en-US");
}

export function sanitizeSwiftBarText(raw: string, maxLen = 72): string {
	const cleaned = Array.from(raw, (char) => {
		const code = char.charCodeAt(0);
		if (code < 32 || code === 127) return " ";
		if (char === "|") return "/";
		return char;
	})
		.join("")
		.replace(/\s+/g, " ")
		.trim();
	if (cleaned === "") return "-";
	if (cleaned.length <= maxLen) return cleaned;
	return `${cleaned.slice(0, Math.max(1, maxLen - 3))}...`;
}

function isSafeSwiftBarPath(value: string): boolean {
	if (value.trim() === "") return false;
	for (const char of value) {
		const code = char.charCodeAt(0);
		if (code < 32 || code === 127) return false;
	}
	return !/[|"'\\`$;&<>()!*?[\]{}]/.test(value);
}

function quoteSwiftBarParam(value: string): string {
	const cleaned = Array.from(value, (char) => {
		const code = char.charCodeAt(0);
		if (code < 32 || code === 127) return "";
		if (char === '"' || char === "\\" || char === "|") return "";
		return char;
	}).join("");
	if (/^[A-Za-z0-9._/:=-]+$/.test(cleaned)) return cleaned;
	return `"${cleaned}"`;
}

function renderSessionGroup(
	lines: string[],
	title: string,
	color: string,
	icon: string,
	sessions: readonly MenubarSessionView[],
): void {
	if (sessions.length === 0) return;
	lines.push(`${title} (${sessions.length}) | color=${color}`);
	for (const s of sessions) {
		const provider = sanitizeSwiftBarText(s.provider, 24);
		const task = sanitizeSwiftBarText(s.task, 48);
		const duration = formatDuration(s.durationSeconds);
		lines.push(`${icon} [${provider}] ${task} (${duration})`);
		if (s.repo) {
			lines.push(`--Repo: ${sanitizeSwiftBarText(s.repo, 56)}`);
		}
		if (s.attention) {
			lines.push(
				`--Attention: ${sanitizeSwiftBarText(s.attention.reason, 64)}`,
			);
		}
		lines.push(`--Activity: ${sanitizeSwiftBarText(s.currentActivity, 64)}`);
		lines.push(
			`--Tokens: ${s.tokens === null ? "Unavailable" : formatTokens(s.tokens)}`,
		);
		lines.push(
			`--Runtime: ${sanitizeSwiftBarText(s.runtime, 16)} · Status: ${sanitizeSwiftBarText(s.status, 16)}`,
		);
	}
}

export function formatSwiftBar(
	state: MenubarState,
	options?: { scriptPath?: string; bunPath?: string },
): string {
	const baseUrl = validateLoopbackUrl(state.baseUrl);
	const pill = formatPill(state);
	const lines: string[] = [];

	if (!state.online) {
		lines.push(`${pill} | color=#8b93a5`);
		lines.push("---");
		lines.push(
			`Offline: ${sanitizeSwiftBarText(state.error ?? "unreachable", 64)} | color=#ff6b6b`,
		);
		lines.push("---");
		lines.push(`Open Dashboard | href=${baseUrl}`);
		lines.push("Refresh | refresh=true");
		return lines.join("\n");
	}

	const titleColor =
		state.counts.needsInput > 0
			? "#f5b942"
			: state.counts.active > 0
				? "#3ddc97"
				: state.counts.unviewed > 0
					? "#818cf8"
					: "#8b93a5";

	lines.push(`${pill} | color=${titleColor}`);
	lines.push("---");
	const unviewedSegment =
		state.counts.unviewed > 0 ? ` · Unviewed: ${state.counts.unviewed}` : "";
	lines.push(
		`Sessions: ${state.counts.total} · Active: ${state.counts.active}${unviewedSegment} · Tokens: ${formatTokens(state.totalTokens)}`,
	);

	for (const p of state.providers) {
		if (p.mode === "failed" || p.mode === "degraded") {
			const msg = p.message ? `: ${sanitizeSwiftBarText(p.message, 48)}` : "";
			const color = p.mode === "failed" ? "#ff6b6b" : "#f5b942";
			lines.push(
				`⚠ ${sanitizeSwiftBarText(p.provider, 24)} (${p.mode}${msg}) | color=${color}`,
			);
		}
	}

	if (state.counts.total === 0) {
		lines.push("No active agent sessions | color=#8b93a5");
	} else {
		renderSessionGroup(
			lines,
			"Needs Input",
			"#f5b942",
			"▲",
			state.groups.needsInput,
		);
		renderSessionGroup(lines, "Active", "#3ddc97", "●", state.groups.active);
		renderSessionGroup(
			lines,
			"Unviewed",
			"#818cf8",
			"◈",
			state.groups.unviewed,
		);
		renderSessionGroup(
			lines,
			"Idle / Recent",
			"#8b93a5",
			"○",
			state.groups.other,
		);
	}

	lines.push("---");
	lines.push(`Open Dashboard | href=${baseUrl}`);
	lines.push("Refresh | refresh=true");

	if (state.counts.killable > 0) {
		const rawScriptPath =
			options?.scriptPath ?? join(import.meta.dir, "monitor-menubar.ts");
		const bunPath = options?.bunPath ?? process.execPath;
		if (isSafeSwiftBarPath(rawScriptPath) && isSafeSwiftBarPath(bunPath)) {
			const scriptPath = resolve(rawScriptPath);
			if (isSafeSwiftBarPath(scriptPath)) {
				lines.push(
					`${STOP_SESSIONS_LABEL} | shell=${quoteSwiftBarParam(bunPath)} param1=${quoteSwiftBarParam(scriptPath)} param2=--url param3=${baseUrl} param4=--emergency-stop terminal=true refresh=true color=#ff6b6b`,
				);
			}
		}
	} else {
		lines.push(`${STOP_SESSIONS_LABEL} | color=#8b93a5`);
	}

	return lines.join("\n");
}

export function formatJson(state: MenubarState): string {
	return JSON.stringify(
		{
			online: state.online,
			baseUrl: state.baseUrl,
			pill: formatPill(state),
			counts: state.counts,
			totalTokens: state.totalTokens,
			generatedAt: state.generatedAt,
			checkedAt: state.checkedAt,
			groups: state.groups,
			providers: state.providers,
			error: state.error,
		},
		null,
		2,
	);
}

const KillAllResponseSchema = z.object({
	stopped: z.number(),
	skipped: z.number(),
	failed: z.number(),
});

export async function emergencyStopSessions(options: {
	url?: string;
	timeoutMs?: number;
	killTimeoutMs?: number;
	confirm: boolean;
	targetIds?: readonly string[];
	csrfToken?: string;
	fetchImpl?: FetchLike;
}): Promise<EmergencyStopResult> {
	const baseUrl = validateLoopbackUrl(options.url ?? DEFAULT_MONITOR_URL);
	const pollTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const killTimeoutMs =
		options.killTimeoutMs ?? Math.max(pollTimeoutMs, DEFAULT_KILL_TIMEOUT_MS);
	const fetchFn = options.fetchImpl ?? fetch;

	let csrfToken = options.csrfToken;
	let targetIds: string[];
	if (options.targetIds !== undefined) {
		targetIds = [...new Set(options.targetIds)];
	} else {
		const polled = await pollMonitorWithCsrf({
			url: baseUrl,
			timeoutMs: pollTimeoutMs,
			fetchImpl: fetchFn,
			refresh: true,
		});
		const state = polled.state;
		if (!state.online) {
			return {
				online: false,
				executed: false,
				targetIds: [],
				stopped: 0,
				skipped: 0,
				failed: 0,
				message: `Monitor offline: ${state.error ?? "unreachable"}`,
			};
		}
		csrfToken ??= polled.csrfToken;

		const all = [
			...state.groups.needsInput,
			...state.groups.active,
			...state.groups.unviewed,
			...state.groups.other,
		];
		targetIds = all.filter((s) => s.canKill).map((s) => s.id);
	}

	if (targetIds.length === 0) {
		return {
			online: true,
			executed: false,
			targetIds: [],
			stopped: 0,
			skipped: 0,
			failed: 0,
			message: "No killable sessions found",
			...(csrfToken ? { csrfToken } : {}),
		};
	}
	if (!options.confirm) {
		return {
			online: true,
			executed: false,
			targetIds,
			stopped: 0,
			skipped: 0,
			failed: 0,
			message: `Dry run: ${targetIds.length} killable session(s) would be stopped. Re-run with --yes to confirm.`,
			...(csrfToken ? { csrfToken } : {}),
		};
	}

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), killTimeoutMs);
	const postKillAll = (token?: string) => {
		const headers: Record<string, string> = {
			"Content-Type": "application/json",
			Origin: baseUrl,
		};
		if (token) {
			headers["X-Delivery-CSRF"] = token;
		}
		return fetchFn(`${baseUrl}/api/sessions/kill-all`, {
			method: "POST",
			headers,
			body: JSON.stringify({ targetIds }),
			signal: controller.signal,
		});
	};
	try {
		let res = await postKillAll(csrfToken);
		if (res.status === 403 && !csrfToken) {
			const fallbackToken = await fetchCsrfTokenFromHtml(
				baseUrl,
				fetchFn,
				controller.signal,
			);
			if (fallbackToken) {
				csrfToken = fallbackToken;
				res = await postKillAll(csrfToken);
			}
		}
		if (!res.ok) {
			return {
				online: true,
				executed: true,
				targetIds,
				stopped: 0,
				skipped: 0,
				failed: targetIds.length,
				message: `${STOP_SESSIONS_LABEL} failed with HTTP ${res.status}`,
			};
		}
		let rawBody: unknown;
		try {
			rawBody = await res.json();
		} catch {
			return {
				online: true,
				executed: true,
				targetIds,
				stopped: 0,
				skipped: 0,
				failed: targetIds.length,
				message: "Unexpected response from /api/sessions/kill-all",
			};
		}
		const parsed = KillAllResponseSchema.safeParse(rawBody);
		if (!parsed.success) {
			return {
				online: true,
				executed: true,
				targetIds,
				stopped: 0,
				skipped: 0,
				failed: targetIds.length,
				message: "Unexpected response from /api/sessions/kill-all",
			};
		}
		return {
			online: true,
			executed: true,
			targetIds,
			stopped: parsed.data.stopped,
			skipped: parsed.data.skipped,
			failed: parsed.data.failed,
			message: `Stopped: ${parsed.data.stopped} | Skipped: ${parsed.data.skipped} | Failed: ${parsed.data.failed}`,
		};
	} catch (error) {
		const isAbort = error instanceof Error && error.name === "AbortError";
		const message = isAbort
			? `${STOP_SESSIONS_LABEL} timed out after ${killTimeoutMs}ms; stop outcome is unknown — refresh to verify session states`
			: `${STOP_SESSIONS_LABEL} failed: ${sanitizeMessage(
					error instanceof Error ? error.message : String(error),
				)}`;
		return {
			online: false,
			executed: true,
			targetIds,
			stopped: 0,
			skipped: 0,
			failed: targetIds.length,
			message,
		};
	} finally {
		clearTimeout(timer);
	}
}

function shellSingleQuote(value: string): string {
	return `'${value.replace(/'/g, "'\\''")}'`;
}

export function installSwiftBarPlugin(options: {
	pluginDir: string;
	url?: string;
	scriptPath?: string;
}): string {
	const baseUrl = validateLoopbackUrl(options.url ?? DEFAULT_MONITOR_URL);
	const pluginDir = resolve(options.pluginDir);
	const scriptPath = resolve(
		options.scriptPath ?? join(import.meta.dir, "monitor-menubar.ts"),
	);
	mkdirSync(pluginDir, { recursive: true });
	const destPath = join(pluginDir, "agent-monitor.5s.sh");
	const content = `#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v bun >/dev/null 2>&1; then
  printf '○ Monitor offline | color=#8b93a5\\n---\\nbun not found in PATH | color=#ff6b6b\\nRefresh | refresh=true\\n'
  exit 0
fi

MONITOR_URL="\${AGENT_MONITOR_URL:-${baseUrl}}"
exec bun run ${shellSingleQuote(scriptPath)} --url "$MONITOR_URL" --format swiftbar
`;
	writeFileSync(destPath, content, { encoding: "utf8", mode: 0o755 });
	chmodSync(destPath, 0o755);
	return destPath;
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
	let url = DEFAULT_MONITOR_URL;
	let format: MenubarFormat = "swiftbar";
	let timeoutMs = DEFAULT_TIMEOUT_MS;
	let installSwiftBarDir: string | undefined;
	let emergencyStop = false;
	let yes = false;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i] as string;
		if (arg === "--url") {
			const next = argv[++i];
			if (!next || next.startsWith("--")) {
				throw new Error("Missing value for --url");
			}
			url = validateLoopbackUrl(next);
		} else if (arg === "--format") {
			const next = argv[++i];
			const parsed = MenubarFormat.safeParse(next);
			if (!parsed.success) {
				throw new Error(
					`Invalid --format '${next ?? ""}'; expected swiftbar, json, or text`,
				);
			}
			format = parsed.data;
		} else if (arg === "--timeout") {
			const next = argv[++i];
			if (!next || !/^\d+$/.test(next)) {
				throw new Error("Invalid value for --timeout");
			}
			const parsedTimeout = Number(next);
			if (parsedTimeout < 1 || parsedTimeout > MAX_TIMEOUT_MS) {
				throw new Error(`--timeout must be between 1 and ${MAX_TIMEOUT_MS}`);
			}
			timeoutMs = parsedTimeout;
		} else if (arg === "--install-swiftbar") {
			const next = argv[++i];
			if (!next || next.startsWith("--")) {
				throw new Error("Missing plugin directory for --install-swiftbar");
			}
			installSwiftBarDir = next;
		} else if (arg === "--emergency-stop") {
			emergencyStop = true;
		} else if (arg === "--yes") {
			yes = true;
		} else {
			throw new Error(`Unknown argument '${arg}'`);
		}
	}

	return {
		url: validateLoopbackUrl(url),
		format,
		timeoutMs,
		...(installSwiftBarDir === undefined ? {} : { installSwiftBarDir }),
		emergencyStop,
		yes,
	};
}

const USAGE =
	"usage: bun scripts/monitor-menubar.ts [--url <loopback-url>] [--format swiftbar|json|text] [--timeout <ms>] [--install-swiftbar <plugin-dir>] [--emergency-stop [--yes]]";

async function promptEmergencyStopConfirmation(
	targetIds: readonly string[],
): Promise<boolean> {
	if (!process.stdin.isTTY) return false;
	console.log(STOP_SESSIONS_LABEL);
	console.log("The following killable sessions will be stopped:");
	for (const id of targetIds) {
		console.log(`  - ${id}`);
	}
	process.stdout.write("Type STOP to confirm: ");
	const reader = Bun.stdin.stream().getReader();
	try {
		const { value } = await reader.read();
		if (!value) return false;
		const answer = new TextDecoder().decode(value).trim();
		return answer === "STOP";
	} finally {
		reader.releaseLock();
	}
}

if (import.meta.main) {
	let options: CliOptions;
	try {
		options = parseCliArgs(process.argv.slice(2));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		console.error(USAGE);
		process.exit(2);
	}

	if (options.installSwiftBarDir !== undefined) {
		const installedPath = installSwiftBarPlugin({
			pluginDir: options.installSwiftBarDir,
			url: options.url,
		});
		console.log(`Installed SwiftBar plugin: ${installedPath}`);
		process.exit(0);
	}

	if (options.emergencyStop) {
		let confirmedTargetIds: readonly string[] | undefined;
		let confirmedCsrfToken: string | undefined;
		if (!options.yes) {
			const preview = await emergencyStopSessions({
				url: options.url,
				timeoutMs: options.timeoutMs,
				confirm: false,
			});
			if (!preview.online) {
				console.error(preview.message);
				process.exit(1);
			}
			if (preview.targetIds.length === 0) {
				console.log(preview.message);
				process.exit(0);
			}
			const confirmed = await promptEmergencyStopConfirmation(
				preview.targetIds,
			);
			if (!confirmed) {
				console.error(`${STOP_SESSIONS_LABEL} cancelled.`);
				process.exit(1);
			}
			confirmedTargetIds = preview.targetIds;
			confirmedCsrfToken = preview.csrfToken;
		}
		const result = await emergencyStopSessions({
			url: options.url,
			timeoutMs: options.timeoutMs,
			confirm: true,
			...(confirmedTargetIds === undefined
				? {}
				: { targetIds: confirmedTargetIds }),
			...(confirmedCsrfToken === undefined
				? {}
				: { csrfToken: confirmedCsrfToken }),
		});
		if (!result.online) {
			console.error(result.message);
			process.exit(1);
		}
		console.log(result.message);
		process.exit(result.failed > 0 ? 1 : 0);
	}

	const state = await pollMonitor({
		url: options.url,
		timeoutMs: options.timeoutMs,
	});
	if (options.format === "json") {
		console.log(formatJson(state));
	} else if (options.format === "text") {
		console.log(formatPill(state));
	} else {
		console.log(formatSwiftBar(state));
	}
}
