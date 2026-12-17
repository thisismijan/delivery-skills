#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { join } from "node:path";

export const PROTOCOL_VERSION = 1;
export const PROVIDER_ID = "sentry";
export const DEFAULT_SENTRY_BASE_URL = "https://sentry.io";
export const REDACTED = "[REDACTED]";

const MAX_SHORT_TEXT = 256;
const MAX_LINE_TEXT = 512;
const MAX_STACK_FRAMES = 50;
const MAX_BREADCRUMBS = 30;

export const SENTRY_OPERATIONS = ["issue", "baseline", "compare"] as const;
export type SentryOperation = (typeof SENTRY_OPERATIONS)[number];

const FORBIDDEN_OPERATIONS = new Set([
	"resolve",
	"mute",
	"unmute",
	"silence",
	"delete",
	"ignore",
	"dismiss",
	"close",
	"reopen",
	"assign",
	"update",
	"create",
	"rollback",
	"acknowledge",
	"ack",
	"downtime",
	"trigger",
	"mutate",
]);

const URL_CREDENTIALS =
	/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@"'<>]+:[^\s/@"'<>]+@/g;
const AUTH_HEADER =
	/(\bAuthorization\s*[:=]\s*(?:Bearer|Basic|Token|Digest|ApiKey)\s+)[^\s"',;\\}]+/gi;
const BEARER_TOKEN = /(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/g;
const API_KEY_HEADER =
	/(\b(?:X-API-Key|X-Auth-Token|Private-Token|Job-Token|DD-API-KEY|DD-APPLICATION-KEY)\s*[:=]\s*)[^\s"',;\\}]+/gi;
const SECRET_ASSIGNMENT =
	/(\b(?:token|secret|password|api[_-]?key|app(?:lication)?[_-]?key|auth[_-]?token)\s*[:=]\s*)[^\s"',;\\}]+/gi;
const SECRET_TOKEN_PATTERNS: readonly RegExp[] = [
	/(?<![A-Za-z0-9])sntry[su]_[A-Za-z0-9_=-]{15,}/g,
	/(?<![A-Za-z0-9])(?:glpat|ghp|github_pat|xox[baprs])-[A-Za-z0-9._-]{15,}/g,
	/(?<![A-Za-z0-9])lin_api_[A-Za-z0-9_-]{15,}/g,
	/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];

export interface SentryFetchResponse {
	ok: boolean;
	status: number;
	text: () => Promise<string>;
}

export interface SentrySignalsDeps {
	env: Record<string, string | undefined>;
	readFile: (path: string) => Promise<string>;
	fileExists: (path: string) => boolean;
	fetch: (
		input: string,
		init?: { method?: string; headers?: Record<string, string> },
	) => Promise<SentryFetchResponse>;
	now?: () => Date;
}

export interface SentryConfig {
	token: string;
	baseUrl: string;
	org: string;
	project: string;
	environment?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asNonNegativeInt(value: unknown): number {
	if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
		return Math.trunc(value);
	}
	if (typeof value === "string" && /^\d+$/.test(value.trim())) {
		return Number.parseInt(value.trim(), 10);
	}
	return 0;
}

function asNumber(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const num = Number(value.trim());
		if (Number.isFinite(num)) return num;
	}
	return undefined;
}

function removeControlCharacters(value: string): string {
	return [...value]
		.filter((character) => {
			const code = character.charCodeAt(0);
			return code >= 32 && code !== 127;
		})
		.join("");
}

export function scrubText(
	text: string,
	secrets: readonly string[] = [],
	maxLength = MAX_LINE_TEXT,
): { text: string; truncated: boolean } {
	let output = removeControlCharacters(text);
	for (const secret of [...secrets]
		.filter((value) => value.length > 0)
		.sort((left, right) => right.length - left.length)) {
		output = output.split(secret).join(REDACTED);
	}
	output = output
		.replace(URL_CREDENTIALS, `$1${REDACTED}@`)
		.replace(AUTH_HEADER, `$1${REDACTED}`)
		.replace(BEARER_TOKEN, `$1${REDACTED}`)
		.replace(API_KEY_HEADER, `$1${REDACTED}`)
		.replace(SECRET_ASSIGNMENT, `$1${REDACTED}`);
	for (const pattern of SECRET_TOKEN_PATTERNS) {
		output = output.replace(pattern, REDACTED);
	}
	output = output.trim();
	if (output.length <= maxLength) return { text: output, truncated: false };
	const cap = Math.max(0, maxLength - 3);
	return { text: `${output.slice(0, cap)}...`, truncated: true };
}

function fail(message: string, secrets: readonly string[] = []): never {
	throw new Error(scrubText(message, secrets, 300).text);
}

export function assertReadOnlyOperation(operation: string): SentryOperation {
	const lower = operation.trim().toLowerCase();
	if (FORBIDDEN_OPERATIONS.has(lower)) {
		fail(
			`Sentry adapter is strictly read-only and refuses mutating operation '${operation}'.`,
		);
	}
	if (!(SENTRY_OPERATIONS as readonly string[]).includes(operation)) {
		fail(
			`Sentry adapter is strictly read-only and refuses unsupported operation '${operation}'.`,
		);
	}
	return operation as SentryOperation;
}

export function parseSentryBaseUrl(
	raw: string | undefined,
	secrets: readonly string[] = [],
): string {
	const trimmed = raw?.trim();
	if (!trimmed) return DEFAULT_SENTRY_BASE_URL;
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		fail("Sentry baseUrl is not a valid URL.", secrets);
	}
	if (url.username || url.password) {
		fail("Sentry baseUrl must not include credentials.", secrets);
	}
	if (url.protocol !== "https:") {
		fail("Sentry baseUrl must be an https URL.", secrets);
	}
	return url.toString().replace(/\/+$/, "");
}

function parseSafeSlug(
	value: string | undefined,
	name: string,
	secrets: readonly string[],
): string {
	const trimmed = value?.trim() ?? "";
	if (!trimmed) {
		fail(`Sentry ${name} setting is required.`, secrets);
	}
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(trimmed)) {
		fail(`Sentry ${name} setting is invalid.`, secrets);
	}
	return trimmed;
}

export function parseIssueId(
	idOrUrl: string,
	secrets: readonly string[],
): string {
	const trimmed = idOrUrl.trim();
	if (!trimmed) fail("Sentry idOrUrl is required.", secrets);
	if (/^https?:\/\//i.test(trimmed)) {
		let url: URL;
		try {
			url = new URL(trimmed);
		} catch {
			fail("Sentry issue URL is invalid.", secrets);
		}
		const match = url.pathname.match(/\/issues\/([A-Za-z0-9_-]+)(?:\/|$)/);
		if (!match?.[1]) {
			fail(
				"Could not extract a Sentry issue ID from the provided URL.",
				secrets,
			);
		}
		return match[1];
	}
	if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(trimmed)) {
		fail("Sentry issue ID contains invalid characters.", secrets);
	}
	return trimmed;
}

export async function resolveSentryToken(
	deps: SentrySignalsDeps,
): Promise<string> {
	const envToken = deps.env.SENTRY_AUTH_TOKEN?.trim() ?? "";
	if (envToken) return envToken;
	const tokenFile =
		deps.env.SENTRY_TOKEN_FILE?.trim() ||
		(deps.env.HOME ? join(deps.env.HOME, "sentry-token") : "");
	if (!tokenFile || !deps.fileExists(tokenFile)) {
		fail(
			"Set SENTRY_AUTH_TOKEN, SENTRY_TOKEN_FILE, or ~/sentry-token for Sentry access.",
		);
	}
	const raw = await deps.readFile(tokenFile).catch(() => {
		fail("Could not read the Sentry token file.");
	});
	const token = raw.replace(/^\uFEFF/, "").trim();
	if (!token) fail("Sentry token file is empty.");
	return token;
}

export async function resolveSentryConfig(
	deps: SentrySignalsDeps,
	settings: Record<string, string>,
): Promise<SentryConfig> {
	const token = await resolveSentryToken(deps);
	const secrets = [token, `Bearer ${token}`];
	const baseUrl = parseSentryBaseUrl(
		settings.baseUrl ?? deps.env.SENTRY_URL,
		secrets,
	);
	const org = parseSafeSlug(
		settings.org ?? deps.env.SENTRY_ORG,
		"org",
		secrets,
	);
	const project = parseSafeSlug(
		settings.project ?? deps.env.SENTRY_PROJECT,
		"project",
		secrets,
	);
	const environment =
		settings.environment?.trim() ||
		deps.env.SENTRY_ENVIRONMENT?.trim() ||
		undefined;
	return {
		token,
		baseUrl,
		org,
		project,
		...(environment ? { environment } : {}),
	};
}

async function sentryGet(
	deps: SentrySignalsDeps,
	config: SentryConfig,
	pathWithQuery: string,
	options: { allow404?: boolean } = {},
): Promise<unknown> {
	const secrets = [config.token, `Bearer ${config.token}`];
	const url = `${config.baseUrl}${pathWithQuery}`;
	for (const secret of secrets) {
		if (secret.length > 0 && url.includes(secret)) {
			fail("Refusing to send a Sentry URL that embeds a credential.", secrets);
		}
	}
	let response: SentryFetchResponse;
	try {
		response = await deps.fetch(url, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${config.token}`,
				Accept: "application/json",
			},
		});
	} catch (error) {
		fail(
			`Sentry telemetry endpoint unreachable: ${error instanceof Error ? error.message : "request failed"}`,
			secrets,
		);
	}
	if (options.allow404 && response.status === 404) {
		return null;
	}
	const text = await response.text().catch(() => "");
	if (!response.ok) {
		if (response.status === 401 || response.status === 403) {
			fail(
				`Sentry authentication failed (HTTP ${response.status}). Check SENTRY_AUTH_TOKEN, SENTRY_TOKEN_FILE, or ~/sentry-token.`,
				secrets,
			);
		}
		if (response.status === 404) {
			fail("Sentry resource was not found (HTTP 404).", secrets);
		}
		fail(`Sentry API request failed (HTTP ${response.status}).`, secrets);
	}
	try {
		return JSON.parse(text) as unknown;
	} catch {
		fail("Sentry returned an invalid JSON response.", secrets);
	}
}

function envelopeInput(raw: unknown): {
	input: Record<string, unknown>;
	settings: Record<string, string>;
} {
	if (!isRecord(raw)) {
		fail("Sentry adapter expected version-1 JSON on stdin.");
	}
	if (raw.version !== PROTOCOL_VERSION) {
		fail("Sentry adapter expected a version-1 JSON request.");
	}
	const provider = asString(raw.provider);
	if (provider !== undefined && provider !== PROVIDER_ID) {
		fail("This adapter only serves the sentry provider.");
	}
	const settings: Record<string, string> = {};
	if (raw.settings !== undefined) {
		if (!isRecord(raw.settings)) {
			fail("Sentry adapter settings must be an object.");
		}
		for (const [key, value] of Object.entries(raw.settings)) {
			const text = asString(value);
			if (text !== undefined) settings[key] = text;
		}
	}
	const input = isRecord(raw.input) ? raw.input : {};
	return { input, settings };
}

function extractContextLine(
	frame: Record<string, unknown>,
): string | undefined {
	const direct = asString(frame.contextLine) ?? asString(frame.context_line);
	if (direct) return direct;
	const lineNo = asNumber(frame.lineNo) ?? asNumber(frame.lineno);
	if (Array.isArray(frame.context)) {
		for (const pair of frame.context) {
			if (Array.isArray(pair) && pair.length >= 2) {
				const num = asNumber(pair[0]);
				const line = asString(pair[1]);
				if (line && (lineNo === undefined || num === lineNo)) {
					return line;
				}
			}
		}
	}
	return undefined;
}

function extractFramesAndBreadcrumbs(
	eventPayload: unknown,
	secrets: readonly string[],
): {
	frames: Array<Record<string, unknown>>;
	breadcrumbs: string[];
	release?: string;
	truncated: boolean;
} {
	let truncated = false;
	const frames: Array<Record<string, unknown>> = [];
	const breadcrumbs: string[] = [];
	if (!isRecord(eventPayload)) {
		return { frames, breadcrumbs, truncated };
	}
	const release = isRecord(eventPayload.release)
		? asString(eventPayload.release.version)
		: asString(eventPayload.release);

	const entries = Array.isArray(eventPayload.entries)
		? eventPayload.entries.filter(isRecord)
		: [];
	for (const entry of entries) {
		const type = asString(entry.type);
		const data = isRecord(entry.data) ? entry.data : undefined;
		if (!data) continue;
		if (type === "exception" && Array.isArray(data.values)) {
			for (const exc of data.values.filter(isRecord)) {
				const stacktrace = isRecord(exc.stacktrace)
					? exc.stacktrace
					: undefined;
				const rawFrames = Array.isArray(stacktrace?.frames)
					? stacktrace.frames.filter(isRecord)
					: [];
				for (const rawFrame of rawFrames) {
					if (frames.length >= MAX_STACK_FRAMES) {
						truncated = true;
						break;
					}
					const clean = (
						val: string | undefined,
						maxLen: number,
					): string | undefined => {
						if (!val) return undefined;
						const res = scrubText(val, secrets, maxLen);
						if (res.truncated) truncated = true;
						return res.text || undefined;
					};
					const filename = clean(
						asString(rawFrame.filename) ?? asString(rawFrame.absPath),
						MAX_SHORT_TEXT,
					);
					const fn = clean(asString(rawFrame.function), MAX_SHORT_TEXT);
					const mod = clean(asString(rawFrame.module), MAX_SHORT_TEXT);
					const contextLine = clean(
						extractContextLine(rawFrame),
						MAX_LINE_TEXT,
					);
					const lineno = asNumber(rawFrame.lineNo) ?? asNumber(rawFrame.lineno);
					const colno = asNumber(rawFrame.colNo) ?? asNumber(rawFrame.colno);
					const inApp =
						typeof rawFrame.inApp === "boolean"
							? rawFrame.inApp
							: typeof rawFrame.in_app === "boolean"
								? rawFrame.in_app
								: undefined;
					frames.push({
						...(filename ? { filename } : {}),
						...(fn ? { function: fn } : {}),
						...(mod ? { module: mod } : {}),
						...(lineno !== undefined && lineno >= 0
							? { lineno: Math.trunc(lineno) }
							: {}),
						...(colno !== undefined && colno >= 0
							? { colno: Math.trunc(colno) }
							: {}),
						...(contextLine ? { contextLine } : {}),
						...(inApp !== undefined ? { inApp } : {}),
					});
				}
			}
		} else if (type === "breadcrumbs" && Array.isArray(data.values)) {
			for (const crumb of data.values.filter(isRecord)) {
				if (breadcrumbs.length >= MAX_BREADCRUMBS) {
					truncated = true;
					break;
				}
				const parts: string[] = [];
				const category = asString(crumb.category);
				const message = asString(crumb.message);
				if (category) parts.push(`[${category}]`);
				if (message) parts.push(message);
				if (isRecord(crumb.data)) {
					const summary = Object.entries(crumb.data)
						.map(
							([k, v]) =>
								`${k}=${typeof v === "string" ? v : JSON.stringify(v)}`,
						)
						.join(" ");
					if (summary) parts.push(summary);
				}
				const joined = parts.join(" ").trim();
				if (!joined) continue;
				const scrubbed = scrubText(joined, secrets, MAX_LINE_TEXT);
				if (scrubbed.truncated) truncated = true;
				if (scrubbed.text) breadcrumbs.push(scrubbed.text);
			}
		}
	}
	return { frames, breadcrumbs, release, truncated };
}

async function handleIssue(
	deps: SentrySignalsDeps,
	config: SentryConfig,
	input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	const secrets = [config.token, `Bearer ${config.token}`];
	const idOrUrl = asString(input.idOrUrl);
	if (!idOrUrl) fail("Sentry issue requires idOrUrl.", secrets);
	const issueId = parseIssueId(idOrUrl, secrets);

	const rawIssue = await sentryGet(
		deps,
		config,
		`/api/0/organizations/${encodeURIComponent(config.org)}/issues/${encodeURIComponent(issueId)}/`,
	);
	if (!isRecord(rawIssue)) {
		fail("Sentry issue response was malformed.", secrets);
	}
	const latestEvent = await sentryGet(
		deps,
		config,
		`/api/0/organizations/${encodeURIComponent(config.org)}/issues/${encodeURIComponent(issueId)}/events/latest/`,
		{ allow404: true },
	);

	const {
		frames,
		breadcrumbs,
		release: eventRelease,
		truncated: evTrunc,
	} = extractFramesAndBreadcrumbs(latestEvent, secrets);
	let truncated = evTrunc;
	const cleanShort = (text: string) => {
		const res = scrubText(text, secrets, MAX_SHORT_TEXT);
		if (res.truncated) truncated = true;
		return res.text;
	};
	const cleanLine = (text: string) => {
		const res = scrubText(text, secrets, MAX_LINE_TEXT);
		if (res.truncated) truncated = true;
		return res.text;
	};

	const issueRelease =
		eventRelease ??
		(isRecord(rawIssue.lastRelease)
			? asString(rawIssue.lastRelease.version)
			: undefined) ??
		(isRecord(rawIssue.firstRelease)
			? asString(rawIssue.firstRelease.version)
			: undefined);

	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		id: cleanShort(asString(rawIssue.id) ?? issueId),
		title: cleanLine(asString(rawIssue.title) ?? "Untitled Sentry issue"),
		culprit: cleanLine(asString(rawIssue.culprit) ?? ""),
		count: asNonNegativeInt(rawIssue.count),
		userCount: asNonNegativeInt(rawIssue.userCount),
		firstSeen: cleanShort(
			asString(rawIssue.firstSeen) ?? new Date(0).toISOString(),
		),
		lastSeen: cleanShort(
			asString(rawIssue.lastSeen) ?? new Date(0).toISOString(),
		),
		...(issueRelease ? { release: cleanShort(issueRelease) } : {}),
		sanitizedStackFrames: frames,
		...(breadcrumbs.length > 0 ? { sanitizedBreadcrumbs: breadcrumbs } : {}),
		...(truncated ? { truncated: true } : {}),
	};
}

interface ParsedSentryMetrics {
	errorRate: number | null;
	errorCount: number | null;
	p95LatencyMs?: number;
	dataPoints: number;
}

function parseSessionsResponse(payload: unknown): ParsedSentryMetrics {
	if (!isRecord(payload)) {
		return { errorRate: null, errorCount: null, dataPoints: 0 };
	}
	const groups = Array.isArray(payload.groups)
		? payload.groups.filter(isRecord)
		: [];
	if (groups.length === 0) {
		return { errorRate: null, errorCount: null, dataPoints: 0 };
	}

	let totalSessions = 0;
	let erroredSessions = 0;
	let crashFreeWeighted = 0;
	let crashFreeWeight = 0;
	let p95LatencyMs: number | undefined;
	let dataPoints = 0;

	for (const group of groups) {
		const totals = isRecord(group.totals) ? group.totals : {};
		const series = isRecord(group.series) ? group.series : {};
		const sumSession = asNumber(totals["sum(session)"]) ?? 0;
		const countErrored =
			asNumber(totals["count_errored(session)"]) ??
			asNumber(totals["count_abnormal(session)"]);
		const crashFree = asNumber(totals["crash_free_rate(session)"]);
		const p95 = asNumber(totals["p95(session.duration)"]);

		if (sumSession > 0) totalSessions += sumSession;
		if (countErrored !== undefined && countErrored >= 0) {
			erroredSessions += Math.trunc(countErrored);
		} else if (crashFree !== undefined && sumSession > 0) {
			crashFreeWeighted += crashFree * sumSession;
			crashFreeWeight += sumSession;
		}
		if (p95 !== undefined && p95 >= 0) {
			p95LatencyMs =
				p95LatencyMs === undefined ? p95 : Math.max(p95LatencyMs, p95);
		}

		const sessionSeries = series["sum(session)"];
		if (Array.isArray(sessionSeries)) {
			for (const point of sessionSeries) {
				const num = asNumber(point);
				if (num !== undefined && num > 0) dataPoints += 1;
			}
		} else if (sumSession > 0) {
			dataPoints += 1;
		}
	}

	if (dataPoints === 0 || totalSessions <= 0) {
		return { errorRate: null, errorCount: null, dataPoints: 0 };
	}

	const errorRate =
		erroredSessions > 0 || crashFreeWeight === 0
			? Number((erroredSessions / totalSessions).toFixed(6))
			: Number(Math.max(0, 1 - crashFreeWeighted / crashFreeWeight).toFixed(6));
	const errorCount =
		erroredSessions > 0
			? erroredSessions
			: Math.round(errorRate * totalSessions);

	return {
		errorRate,
		errorCount,
		...(p95LatencyMs !== undefined
			? { p95LatencyMs: Number(p95LatencyMs.toFixed(2)) }
			: {}),
		dataPoints,
	};
}

function buildSessionsPath(
	config: SentryConfig,
	windowMinutes: number,
	release?: string,
): string {
	const params = new URLSearchParams();
	params.append("project", config.project);
	params.append("field", "sum(session)");
	params.append("field", "count_errored(session)");
	params.append("field", "crash_free_rate(session)");
	params.append("field", "p95(session.duration)");
	params.set("statsPeriod", `${windowMinutes}m`);
	if (config.environment) {
		params.set("environment", config.environment);
	}
	if (release) {
		const safeRelease = release.replace(/[\r\n"\\]/g, "").trim();
		if (safeRelease) params.set("query", `release:${safeRelease}`);
	}
	return `/api/0/organizations/${encodeURIComponent(config.org)}/sessions/?${params.toString()}`;
}

async function handleBaseline(
	deps: SentrySignalsDeps,
	config: SentryConfig,
	input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	const secrets = [config.token, `Bearer ${config.token}`];
	const service = asString(input.service) ?? config.project;
	const windowMinutes = asNonNegativeInt(input.windowMinutes);
	if (windowMinutes <= 0) {
		fail("Sentry baseline requires positive windowMinutes.", secrets);
	}
	const release = asString(input.release);
	const payload = await sentryGet(
		deps,
		config,
		buildSessionsPath(config, windowMinutes, release),
	);
	const parsed = parseSessionsResponse(payload);
	const capturedAt = (deps.now ? deps.now() : new Date()).toISOString();
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		service: scrubText(service, secrets, MAX_SHORT_TEXT).text,
		...(release
			? { release: scrubText(release, secrets, MAX_SHORT_TEXT).text }
			: {}),
		errorRate: parsed.errorRate ?? 0,
		errorCount: parsed.errorCount ?? 0,
		...(parsed.p95LatencyMs !== undefined
			? { p95LatencyMs: parsed.p95LatencyMs }
			: {}),
		capturedAt,
		windowMinutes,
		dataPoints: parsed.dataPoints,
	};
}

function classifyCompare(options: {
	service: string;
	release?: string;
	afterWindowMinutes: number;
	baseline: {
		errorRate: number;
		errorCount: number;
		p95LatencyMs?: number;
	};
	after: ParsedSentryMetrics;
	missingReason?: string;
	secrets: readonly string[];
}): Record<string, unknown> {
	const { baseline, after, secrets } = options;
	const beforeRate = baseline.errorRate;
	const beforeCount = baseline.errorCount;
	const beforeP95 = baseline.p95LatencyMs;

	if (
		after.dataPoints <= 0 ||
		after.errorRate === null ||
		after.errorCount === null
	) {
		const reason =
			options.missingReason ??
			`post-deploy Sentry query returned zero metric points for service '${options.service}' (${options.afterWindowMinutes}m window)`;
		return {
			version: PROTOCOL_VERSION,
			provider: PROVIDER_ID,
			service: scrubText(options.service, secrets, MAX_SHORT_TEXT).text,
			...(options.release
				? { release: scrubText(options.release, secrets, MAX_SHORT_TEXT).text }
				: {}),
			afterWindowMinutes: options.afterWindowMinutes,
			status: "inconclusive",
			deltas: {
				beforeErrorRate: beforeRate,
				afterErrorRate: null,
				errorRateDelta: null,
				errorRateRatio: null,
				beforeErrorCount: beforeCount,
				afterErrorCount: null,
				errorCountDelta: null,
				...(beforeP95 !== undefined
					? {
							beforeP95LatencyMs: beforeP95,
							afterP95LatencyMs: null,
							p95LatencyDeltaMs: null,
						}
					: {}),
			},
			evidence: [
				`baseline errorRate=${beforeRate} (errors=${beforeCount}); post-deploy Sentry window has no usable telemetry`,
			],
			missingEvidence: [scrubText(reason, secrets, MAX_LINE_TEXT).text],
		};
	}

	const afterRate = after.errorRate;
	const afterCount = after.errorCount;
	const errorRateDelta = Number((afterRate - beforeRate).toFixed(6));
	const errorRateRatio =
		beforeRate > 0
			? Number((afterRate / beforeRate).toFixed(4))
			: afterRate > 0
				? null
				: 1;
	const errorCountDelta = afterCount - beforeCount;
	const afterP95 = after.p95LatencyMs;
	const p95Delta =
		beforeP95 !== undefined && afterP95 !== undefined
			? Number((afterP95 - beforeP95).toFixed(2))
			: undefined;

	const errorRateRegressed =
		beforeRate === 0
			? afterRate >= 0.01 || (afterRate > 0 && afterCount >= 5)
			: (afterRate >= beforeRate * 2 && errorRateDelta >= 0.005) ||
				errorRateDelta >= 0.02;
	const latencyRegressed =
		beforeP95 !== undefined &&
		beforeP95 > 0 &&
		afterP95 !== undefined &&
		afterP95 >= beforeP95 * 1.5 &&
		(p95Delta ?? 0) >= 100;
	const status = errorRateRegressed || latencyRegressed ? "regressed" : "ok";

	const ratioText = errorRateRatio !== null ? `, ${errorRateRatio}x` : "";
	const evidence: string[] = [
		`errorRate before=${beforeRate} after=${afterRate} (delta=${errorRateDelta >= 0 ? "+" : ""}${errorRateDelta}${ratioText})`,
		`errorCount before=${beforeCount} after=${afterCount} (delta=${errorCountDelta >= 0 ? "+" : ""}${errorCountDelta}, dataPoints=${after.dataPoints})`,
	];
	if (
		beforeP95 !== undefined &&
		afterP95 !== undefined &&
		p95Delta !== undefined
	) {
		evidence.push(
			`p95LatencyMs before=${beforeP95} after=${afterP95} (delta=${p95Delta >= 0 ? "+" : ""}${p95Delta}ms)`,
		);
	}

	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		service: scrubText(options.service, secrets, MAX_SHORT_TEXT).text,
		...(options.release
			? { release: scrubText(options.release, secrets, MAX_SHORT_TEXT).text }
			: {}),
		afterWindowMinutes: options.afterWindowMinutes,
		status,
		deltas: {
			beforeErrorRate: beforeRate,
			afterErrorRate: afterRate,
			errorRateDelta,
			errorRateRatio,
			beforeErrorCount: beforeCount,
			afterErrorCount: afterCount,
			errorCountDelta,
			...(beforeP95 !== undefined
				? {
						beforeP95LatencyMs: beforeP95,
						...(afterP95 !== undefined
							? {
									afterP95LatencyMs: afterP95,
									p95LatencyDeltaMs: p95Delta ?? null,
								}
							: {}),
					}
				: {}),
		},
		evidence,
	};
}

async function handleCompare(
	deps: SentrySignalsDeps,
	config: SentryConfig,
	input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	const secrets = [config.token, `Bearer ${config.token}`];
	const service = asString(input.service) ?? config.project;
	const afterWindowMinutes = asNonNegativeInt(input.afterWindowMinutes);
	if (afterWindowMinutes <= 0) {
		fail("Sentry compare requires positive afterWindowMinutes.", secrets);
	}
	const release = asString(input.release);
	const rawBaseline = isRecord(input.baseline) ? input.baseline : null;
	if (!rawBaseline) {
		fail("Sentry compare requires a recorded baseline.", secrets);
	}
	const baselineErrorRate = asNumber(rawBaseline.errorRate);
	const baselineErrorCount = asNumber(rawBaseline.errorCount);
	if (
		baselineErrorRate === undefined ||
		baselineErrorRate < 0 ||
		baselineErrorCount === undefined ||
		baselineErrorCount < 0
	) {
		fail(
			"Sentry compare baseline requires non-negative errorRate and errorCount.",
			secrets,
		);
	}
	const baselineP95 = asNumber(rawBaseline.p95LatencyMs);
	const baseline = {
		errorRate: baselineErrorRate,
		errorCount: Math.trunc(baselineErrorCount),
		...(baselineP95 !== undefined && baselineP95 >= 0
			? { p95LatencyMs: baselineP95 }
			: {}),
	};

	try {
		const payload = await sentryGet(
			deps,
			config,
			buildSessionsPath(config, afterWindowMinutes, release),
		);
		const after = parseSessionsResponse(payload);
		return classifyCompare({
			service,
			release,
			afterWindowMinutes,
			baseline,
			after,
			secrets,
		});
	} catch (error) {
		const message =
			error instanceof Error
				? error.message
				: "Sentry telemetry endpoint unreachable";
		return classifyCompare({
			service,
			release,
			afterWindowMinutes,
			baseline,
			after: { errorRate: null, errorCount: null, dataPoints: 0 },
			missingReason: `Sentry telemetry endpoint unreachable or query failed: ${message}`,
			secrets,
		});
	}
}

export async function runSentrySignals(
	operation: string,
	rawEnvelope: unknown,
	deps: SentrySignalsDeps,
): Promise<Record<string, unknown>> {
	const validated = assertReadOnlyOperation(operation);
	const { input, settings } = envelopeInput(rawEnvelope);
	const config = await resolveSentryConfig(deps, settings);
	switch (validated) {
		case "issue":
			return handleIssue(deps, config, input);
		case "baseline":
			return handleBaseline(deps, config, input);
		case "compare":
			return handleCompare(deps, config, input);
	}
}

export function defaultSentrySignalsDeps(
	env: Record<string, string | undefined> = process.env,
): SentrySignalsDeps {
	return {
		env,
		readFile: (path) => Bun.file(path).text(),
		fileExists: (path) => existsSync(path),
		fetch: (input, init) =>
			fetch(input, {
				method: "GET",
				headers: init?.headers,
				signal: AbortSignal.timeout(30_000),
			}),
	};
}

export async function handleSentrySignalsCli(options: {
	argv: string[];
	stdin: string;
	deps: SentrySignalsDeps;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
}): Promise<number> {
	const operation = options.argv[0];
	if (!operation) {
		options.stderr("usage: sentry-signals <issue|baseline|compare>\n");
		return 2;
	}
	try {
		assertReadOnlyOperation(operation);
	} catch (error) {
		options.stderr(
			`${error instanceof Error ? error.message : "Unsupported Sentry operation."}\n`,
		);
		return 1;
	}
	let envelope: unknown;
	try {
		envelope = JSON.parse(options.stdin);
	} catch {
		options.stderr("Sentry adapter expected version-1 JSON on stdin.\n");
		return 1;
	}
	try {
		const result = await runSentrySignals(operation, envelope, options.deps);
		options.stdout(`${JSON.stringify(result, null, 2)}\n`);
		return 0;
	} catch (error) {
		options.stderr(
			`${error instanceof Error ? error.message : "Sentry adapter failed."}\n`,
		);
		return 1;
	}
}

if (import.meta.main) {
	const code = await handleSentrySignalsCli({
		argv: process.argv.slice(2),
		stdin: await Bun.stdin.text(),
		deps: defaultSentrySignalsDeps(),
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	});
	process.exit(code);
}
