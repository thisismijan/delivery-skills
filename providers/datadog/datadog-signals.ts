#!/usr/bin/env bun
import { existsSync } from "node:fs";

export const PROTOCOL_VERSION = 1;
export const PROVIDER_ID = "datadog";
export const DEFAULT_DD_SITE = "datadoghq.com";
export const REDACTED = "[REDACTED]";

const MAX_SHORT_TEXT = 256;
const MAX_LINE_TEXT = 512;
const MAX_STACK_FRAMES = 50;

export const DATADOG_OPERATIONS = ["issue", "baseline", "compare"] as const;
export type DatadogOperation = (typeof DATADOG_OPERATIONS)[number];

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

const ALLOWED_POST_PATHS = new Set([
	"/api/v2/query/timeseries",
	"/api/v2/logs/events/search",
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

export interface DatadogFetchResponse {
	ok: boolean;
	status: number;
	text: () => Promise<string>;
}

export interface DatadogSignalsDeps {
	env: Record<string, string | undefined>;
	readFile: (path: string) => Promise<string>;
	fileExists: (path: string) => boolean;
	fetch: (
		input: string,
		init?: {
			method?: string;
			headers?: Record<string, string>;
			body?: string;
		},
	) => Promise<DatadogFetchResponse>;
	now?: () => Date;
}

export interface DatadogConfig {
	apiKey: string;
	appKey: string;
	apiBaseUrl: string;
	site: string;
	service: string;
	envTag?: string;
	metricPrefix: string;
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

export function assertReadOnlyOperation(operation: string): DatadogOperation {
	const lower = operation.trim().toLowerCase();
	if (FORBIDDEN_OPERATIONS.has(lower)) {
		fail(
			`Datadog adapter is strictly read-only and refuses mutating operation '${operation}'.`,
		);
	}
	if (!(DATADOG_OPERATIONS as readonly string[]).includes(operation)) {
		fail(
			`Datadog adapter is strictly read-only and refuses unsupported operation '${operation}'.`,
		);
	}
	return operation as DatadogOperation;
}

export function parseDatadogSite(
	raw: string | undefined,
	secrets: readonly string[] = [],
): { site: string; apiBaseUrl: string } {
	const trimmed = raw?.trim() || DEFAULT_DD_SITE;
	if (/^https?:\/\//i.test(trimmed)) {
		let url: URL;
		try {
			url = new URL(trimmed);
		} catch {
			fail("Datadog site URL is invalid.", secrets);
		}
		if (url.username || url.password) {
			fail("Datadog site URL must not include credentials.", secrets);
		}
		if (url.protocol !== "https:") {
			fail("Datadog site URL must use https.", secrets);
		}
		const apiBaseUrl = url.toString().replace(/\/+$/, "");
		return { site: url.hostname, apiBaseUrl };
	}
	if (!/^[a-z0-9][a-z0-9.-]{1,127}$/i.test(trimmed) || trimmed.includes("..")) {
		fail("Datadog site hostname is invalid.", secrets);
	}
	const host = trimmed.startsWith("api.") ? trimmed : `api.${trimmed}`;
	return { site: trimmed, apiBaseUrl: `https://${host}` };
}

function sanitizeTagValue(value: string): string {
	return value.replace(/[^A-Za-z0-9._:/-]/g, "").slice(0, 128);
}

export function parseIssueId(
	idOrUrl: string,
	secrets: readonly string[],
): string {
	const trimmed = idOrUrl.trim();
	if (!trimmed) fail("Datadog idOrUrl is required.", secrets);
	if (/^https?:\/\//i.test(trimmed)) {
		let url: URL;
		try {
			url = new URL(trimmed);
		} catch {
			fail("Datadog issue URL is invalid.", secrets);
		}
		const queryId = url.searchParams.get("issueId")?.trim();
		if (queryId && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(queryId)) {
			return queryId;
		}
		const match = url.pathname.match(
			/\/(?:error-tracking\/issues?|issue)\/([A-Za-z0-9._-]+)(?:\/|$)/,
		);
		if (!match?.[1]) {
			fail(
				"Could not extract a Datadog issue ID from the provided URL.",
				secrets,
			);
		}
		return match[1];
	}
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(trimmed)) {
		fail("Datadog issue ID contains invalid characters.", secrets);
	}
	return trimmed;
}

async function resolveKey(
	deps: DatadogSignalsDeps,
	envName: string,
	fileEnvName: string,
	label: string,
): Promise<string> {
	const direct = deps.env[envName]?.trim() ?? "";
	if (direct) return direct;
	const filePath = deps.env[fileEnvName]?.trim() ?? "";
	if (!filePath || !deps.fileExists(filePath)) {
		fail(`Set ${envName} or ${fileEnvName} for Datadog ${label}.`);
	}
	const raw = await deps.readFile(filePath).catch(() => {
		fail(`Could not read the Datadog ${label} file.`);
	});
	const value = raw.replace(/^\uFEFF/, "").trim();
	if (!value) fail(`Datadog ${label} file is empty.`);
	return value;
}

export async function resolveDatadogConfig(
	deps: DatadogSignalsDeps,
	settings: Record<string, string>,
	inputService?: string,
): Promise<DatadogConfig> {
	const apiKey = await resolveKey(
		deps,
		"DD_API_KEY",
		"DD_API_KEY_FILE",
		"API key",
	);
	const appKey = await resolveKey(
		deps,
		"DD_APP_KEY",
		"DD_APP_KEY_FILE",
		"application key",
	);
	const secrets = [apiKey, appKey];
	const { site, apiBaseUrl } = parseDatadogSite(
		settings.site ?? deps.env.DD_SITE,
		secrets,
	);
	const service =
		inputService?.trim() ||
		settings.service?.trim() ||
		deps.env.DD_SERVICE?.trim() ||
		"";
	if (!service) {
		fail("Datadog service setting is required.", secrets);
	}
	const envTag = settings.env?.trim() || deps.env.DD_ENV?.trim() || undefined;
	const metricPrefix = settings.metricPrefix?.trim() || "trace.http.request";
	return {
		apiKey,
		appKey,
		apiBaseUrl,
		site,
		service,
		...(envTag ? { envTag } : {}),
		metricPrefix,
	};
}

async function datadogRequest(
	deps: DatadogSignalsDeps,
	config: DatadogConfig,
	options: {
		method: "GET" | "POST";
		path: string;
		body?: Record<string, unknown>;
	},
): Promise<unknown> {
	const secrets = [config.apiKey, config.appKey];
	if (options.method === "POST" && !ALLOWED_POST_PATHS.has(options.path)) {
		fail(
			`Datadog adapter refuses non-query POST to '${options.path}'.`,
			secrets,
		);
	}
	const url = `${config.apiBaseUrl}${options.path}`;
	for (const secret of secrets) {
		if (secret.length > 0 && url.includes(secret)) {
			fail("Refusing to send a Datadog URL that embeds a credential.", secrets);
		}
	}
	const headers: Record<string, string> = {
		"DD-API-KEY": config.apiKey,
		"DD-APPLICATION-KEY": config.appKey,
		Accept: "application/json",
		...(options.method === "POST"
			? { "Content-Type": "application/json" }
			: {}),
	};
	let response: DatadogFetchResponse;
	try {
		response = await deps.fetch(url, {
			method: options.method,
			headers,
			...(options.body !== undefined
				? { body: JSON.stringify(options.body) }
				: {}),
		});
	} catch (error) {
		fail(
			`Datadog telemetry endpoint unreachable: ${error instanceof Error ? error.message : "request failed"}`,
			secrets,
		);
	}
	const text = await response.text().catch(() => "");
	if (!response.ok) {
		if (response.status === 401 || response.status === 403) {
			fail(
				`Datadog authentication failed (HTTP ${response.status}). Check DD_API_KEY and DD_APP_KEY.`,
				secrets,
			);
		}
		if (response.status === 404) {
			fail("Datadog resource was not found (HTTP 404).", secrets);
		}
		fail(`Datadog API request failed (HTTP ${response.status}).`, secrets);
	}
	try {
		return JSON.parse(text) as unknown;
	} catch {
		fail("Datadog returned an invalid JSON response.", secrets);
	}
}

function envelopeInput(raw: unknown): {
	input: Record<string, unknown>;
	settings: Record<string, string>;
} {
	if (!isRecord(raw)) {
		fail("Datadog adapter expected version-1 JSON on stdin.");
	}
	if (raw.version !== PROTOCOL_VERSION) {
		fail("Datadog adapter expected a version-1 JSON request.");
	}
	const provider = asString(raw.provider);
	if (provider !== undefined && provider !== PROVIDER_ID) {
		fail("This adapter only serves the datadog provider.");
	}
	const settings: Record<string, string> = {};
	if (raw.settings !== undefined) {
		if (!isRecord(raw.settings)) {
			fail("Datadog adapter settings must be an object.");
		}
		for (const [key, value] of Object.entries(raw.settings)) {
			const text = asString(value);
			if (text !== undefined) settings[key] = text;
		}
	}
	const input = isRecord(raw.input) ? raw.input : {};
	return { input, settings };
}

function formatTimestamp(value: unknown): string {
	if (typeof value === "number" && Number.isFinite(value)) {
		const ms = value > 1e12 ? value : value * 1000;
		return new Date(ms).toISOString();
	}
	const str = asString(value);
	return str ?? new Date(0).toISOString();
}

async function handleIssue(
	deps: DatadogSignalsDeps,
	config: DatadogConfig,
	input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	const secrets = [config.apiKey, config.appKey];
	const idOrUrl = asString(input.idOrUrl);
	if (!idOrUrl) fail("Datadog issue requires idOrUrl.", secrets);
	const issueId = parseIssueId(idOrUrl, secrets);

	const raw = await datadogRequest(deps, config, {
		method: "GET",
		path: `/api/v2/error-tracking/issues/${encodeURIComponent(issueId)}`,
	});
	if (!isRecord(raw) || !isRecord(raw.data)) {
		fail("Datadog error-tracking issue payload was malformed.", secrets);
	}
	const data = raw.data;
	const attrs = isRecord(data.attributes) ? data.attributes : {};
	let truncated = false;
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

	const errorType = asString(attrs.error_type);
	const errorMessage = asString(attrs.error_message);
	const rawTitle =
		errorType && errorMessage
			? `${errorType}: ${errorMessage}`
			: (errorMessage ?? errorType ?? "Untitled Datadog issue");
	const filePath = asString(attrs.file_path) ?? "";
	const fnName = asString(attrs.function_name) ?? "";
	const culprit =
		filePath && fnName ? `${filePath} in ${fnName}` : filePath || fnName;

	const rawFrames = Array.isArray(attrs.stack_frames)
		? attrs.stack_frames.filter(isRecord)
		: [];
	if (rawFrames.length > MAX_STACK_FRAMES) truncated = true;
	const sanitizedStackFrames = rawFrames
		.slice(0, MAX_STACK_FRAMES)
		.map((frame) => {
			const filename = asString(frame.file_name) ?? asString(frame.filename);
			const fn = asString(frame.function) ?? asString(frame.function_name);
			const mod = asString(frame.module);
			const line = asNumber(frame.line) ?? asNumber(frame.lineno);
			const col = asNumber(frame.column) ?? asNumber(frame.colno);
			const code = asString(frame.code) ?? asString(frame.context_line);
			const inApp =
				typeof frame.in_app === "boolean"
					? frame.in_app
					: typeof frame.inApp === "boolean"
						? frame.inApp
						: undefined;
			return {
				...(filename ? { filename: cleanShort(filename) } : {}),
				...(fn ? { function: cleanShort(fn) } : {}),
				...(mod ? { module: cleanShort(mod) } : {}),
				...(line !== undefined && line >= 0
					? { lineno: Math.trunc(line) }
					: {}),
				...(col !== undefined && col >= 0 ? { colno: Math.trunc(col) } : {}),
				...(code ? { contextLine: cleanLine(code) } : {}),
				...(inApp !== undefined ? { inApp } : {}),
			};
		});

	const release =
		asString(attrs.last_seen_version) ?? asString(attrs.first_seen_version);

	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		id: cleanShort(asString(data.id) ?? issueId),
		title: cleanLine(rawTitle),
		culprit: cleanLine(culprit),
		count: asNonNegativeInt(attrs.total_count ?? attrs.count),
		userCount: asNonNegativeInt(attrs.impacted_users ?? attrs.user_count),
		firstSeen: cleanShort(formatTimestamp(attrs.first_seen)),
		lastSeen: cleanShort(formatTimestamp(attrs.last_seen)),
		...(release ? { release: cleanShort(release) } : {}),
		sanitizedStackFrames,
		...(truncated ? { truncated: true } : {}),
	};
}

interface ParsedDatadogMetrics {
	errorRate: number | null;
	errorCount: number | null;
	p95LatencyMs?: number;
	dataPoints: number;
}

function buildTimeseriesRequest(
	config: DatadogConfig,
	windowMinutes: number,
	nowMs: number,
	service: string,
	release?: string,
): Record<string, unknown> {
	const fromMs = nowMs - windowMinutes * 60 * 1000;
	const tags: string[] = [`service:${sanitizeTagValue(service)}`];
	if (config.envTag) tags.push(`env:${sanitizeTagValue(config.envTag)}`);
	if (release) tags.push(`version:${sanitizeTagValue(release)}`);
	const scope = tags.join(",");
	return {
		data: {
			type: "timeseries_request",
			attributes: {
				from: fromMs,
				to: nowMs,
				queries: [
					{
						data_source: "metrics",
						name: "errors",
						query: `sum:${config.metricPrefix}.errors{${scope}}.as_count()`,
					},
					{
						data_source: "metrics",
						name: "hits",
						query: `sum:${config.metricPrefix}.hits{${scope}}.as_count()`,
					},
					{
						data_source: "metrics",
						name: "p95",
						query: `p95:${config.metricPrefix}.duration{${scope}}`,
					},
				],
			},
		},
	};
}

function parseTimeseriesResponse(payload: unknown): ParsedDatadogMetrics {
	if (!isRecord(payload) || !isRecord(payload.data)) {
		return { errorRate: null, errorCount: null, dataPoints: 0 };
	}
	const attrs = isRecord(payload.data.attributes)
		? payload.data.attributes
		: null;
	if (!attrs) {
		return { errorRate: null, errorCount: null, dataPoints: 0 };
	}
	const series = Array.isArray(attrs.series) ? attrs.series : [];
	const values = Array.isArray(attrs.values) ? attrs.values : [];
	if (series.length === 0 || values.length === 0) {
		return { errorRate: null, errorCount: null, dataPoints: 0 };
	}

	let totalErrors = 0;
	let totalHits = 0;
	let hitDataPoints = 0;
	let errorDataPoints = 0;
	let p95Max: number | undefined;

	for (let index = 0; index < series.length; index += 1) {
		const meta = series[index];
		const row = values[index];
		if (!isRecord(meta) || !Array.isArray(row)) continue;
		const queryIndex = asNumber(meta.query_index);
		for (const point of row) {
			const num = asNumber(point);
			if (num === undefined) continue;
			if (queryIndex === 0) {
				if (num >= 0) {
					totalErrors += num;
					errorDataPoints += 1;
				}
			} else if (queryIndex === 1) {
				if (num >= 0) {
					totalHits += num;
					hitDataPoints += 1;
				}
			} else if (queryIndex === 2) {
				if (num >= 0) {
					p95Max = p95Max === undefined ? num : Math.max(p95Max, num);
				}
			}
		}
	}

	const dataPoints = Math.max(hitDataPoints, errorDataPoints);
	if (dataPoints === 0 || totalHits <= 0) {
		return { errorRate: null, errorCount: null, dataPoints: 0 };
	}

	const errorCount = Math.round(totalErrors);
	const errorRate = Number((totalErrors / totalHits).toFixed(6));
	return {
		errorRate,
		errorCount,
		...(p95Max !== undefined
			? { p95LatencyMs: Number(p95Max.toFixed(2)) }
			: {}),
		dataPoints,
	};
}

async function handleBaseline(
	deps: DatadogSignalsDeps,
	config: DatadogConfig,
	input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	const secrets = [config.apiKey, config.appKey];
	const service = asString(input.service) ?? config.service;
	const windowMinutes = asNonNegativeInt(input.windowMinutes);
	if (windowMinutes <= 0) {
		fail("Datadog baseline requires positive windowMinutes.", secrets);
	}
	const release = asString(input.release);
	const now = deps.now ? deps.now() : new Date();
	const payload = await datadogRequest(deps, config, {
		method: "POST",
		path: "/api/v2/query/timeseries",
		body: buildTimeseriesRequest(
			config,
			windowMinutes,
			now.getTime(),
			service,
			release,
		),
	});
	const parsed = parseTimeseriesResponse(payload);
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
		capturedAt: now.toISOString(),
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
	after: ParsedDatadogMetrics;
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
			`post-deploy Datadog query returned zero metric points for service '${options.service}' (${options.afterWindowMinutes}m window)`;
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
				`baseline errorRate=${beforeRate} (errors=${beforeCount}); post-deploy Datadog window has no usable telemetry`,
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
	deps: DatadogSignalsDeps,
	config: DatadogConfig,
	input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	const secrets = [config.apiKey, config.appKey];
	const service = asString(input.service) ?? config.service;
	const afterWindowMinutes = asNonNegativeInt(input.afterWindowMinutes);
	if (afterWindowMinutes <= 0) {
		fail("Datadog compare requires positive afterWindowMinutes.", secrets);
	}
	const release = asString(input.release);
	const rawBaseline = isRecord(input.baseline) ? input.baseline : null;
	if (!rawBaseline) {
		fail("Datadog compare requires a recorded baseline.", secrets);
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
			"Datadog compare baseline requires non-negative errorRate and errorCount.",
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

	const now = deps.now ? deps.now() : new Date();
	try {
		const payload = await datadogRequest(deps, config, {
			method: "POST",
			path: "/api/v2/query/timeseries",
			body: buildTimeseriesRequest(
				config,
				afterWindowMinutes,
				now.getTime(),
				service,
				release,
			),
		});
		const after = parseTimeseriesResponse(payload);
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
				: "Datadog telemetry endpoint unreachable";
		return classifyCompare({
			service,
			release,
			afterWindowMinutes,
			baseline,
			after: { errorRate: null, errorCount: null, dataPoints: 0 },
			missingReason: `Datadog telemetry endpoint unreachable or query failed: ${message}`,
			secrets,
		});
	}
}

export async function runDatadogSignals(
	operation: string,
	rawEnvelope: unknown,
	deps: DatadogSignalsDeps,
): Promise<Record<string, unknown>> {
	const validated = assertReadOnlyOperation(operation);
	const { input, settings } = envelopeInput(rawEnvelope);
	const config = await resolveDatadogConfig(
		deps,
		settings,
		asString(input.service),
	);
	switch (validated) {
		case "issue":
			return handleIssue(deps, config, input);
		case "baseline":
			return handleBaseline(deps, config, input);
		case "compare":
			return handleCompare(deps, config, input);
	}
}

export function defaultDatadogSignalsDeps(
	env: Record<string, string | undefined> = process.env,
): DatadogSignalsDeps {
	return {
		env,
		readFile: (path) => Bun.file(path).text(),
		fileExists: (path) => existsSync(path),
		fetch: (input, init) =>
			fetch(input, {
				method: init?.method ?? "GET",
				headers: init?.headers,
				body: init?.body,
				signal: AbortSignal.timeout(30_000),
			}),
	};
}

export async function handleDatadogSignalsCli(options: {
	argv: string[];
	stdin: string;
	deps: DatadogSignalsDeps;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
}): Promise<number> {
	const operation = options.argv[0];
	if (!operation) {
		options.stderr("usage: datadog-signals <issue|baseline|compare>\n");
		return 2;
	}
	try {
		assertReadOnlyOperation(operation);
	} catch (error) {
		options.stderr(
			`${error instanceof Error ? error.message : "Unsupported Datadog operation."}\n`,
		);
		return 1;
	}
	let envelope: unknown;
	try {
		envelope = JSON.parse(options.stdin);
	} catch {
		options.stderr("Datadog adapter expected version-1 JSON on stdin.\n");
		return 1;
	}
	try {
		const result = await runDatadogSignals(operation, envelope, options.deps);
		options.stdout(`${JSON.stringify(result, null, 2)}\n`);
		return 0;
	} catch (error) {
		options.stderr(
			`${error instanceof Error ? error.message : "Datadog adapter failed."}\n`,
		);
		return 1;
	}
}

if (import.meta.main) {
	const code = await handleDatadogSignalsCli({
		argv: process.argv.slice(2),
		stdin: await Bun.stdin.text(),
		deps: defaultDatadogSignalsDeps(),
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	});
	process.exit(code);
}
