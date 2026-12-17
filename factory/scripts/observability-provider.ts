import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { helpText, isHelpRequest } from "./cli-help";
import { loadMcpInventory, resolveHostId } from "./mcp-inventory";
import { mcpFamily, planMcpOperation, routeMcpInventory } from "./mcp-route";
import { scrubCommandOutput } from "./output-scrub";
import { providerFailureMessage } from "./provider-error";
import {
	type RuntimeManifest,
	defaultRuntimeManifestPath,
	loadRuntimeManifest,
	lookupCapability,
	missingCapability,
} from "./runtime-manifest";
import { resolveGitRepositoryRoot } from "./safe-git";
import { primaryCheckoutOf } from "./work-item-config";

const PROVIDER_PROTOCOL_VERSION = 1;
export const OBSERVABILITY_CONFIG_PATH = ".delivery/observability.json";

export const MAX_SHORT_TEXT = 256;
export const MAX_LINE_TEXT = 512;
export const MAX_STACK_FRAMES = 50;
export const MAX_BREADCRUMBS = 30;
export const MAX_EVIDENCE_ITEMS = 20;

// biome-ignore format: contract tests read each invocation constant as one literal
export const OBSERVABILITY_PROVIDER_INVOCATION = 'bun "${FACTORY_ROOT}/scripts/observability-provider.ts"';

export const OBSERVABILITY_OPERATIONS = [
	"issue",
	"baseline",
	"compare",
] as const;
export type ObservabilityOperation = (typeof OBSERVABILITY_OPERATIONS)[number];

const OBSERVABILITY_OPERATION_SET = new Set<string>(OBSERVABILITY_OPERATIONS);
const MUTATING_OPERATIONS = new Set([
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

const ProviderId = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);
const SettingKey = z.string().regex(/^[a-z][a-zA-Z0-9]*$/);

function noControlChars(value: string): boolean {
	return ![...value].some((character) => {
		const code = character.charCodeAt(0);
		return code < 32 || code === 127;
	});
}

const SafeText = z
	.string()
	.trim()
	.min(1)
	.max(500)
	.refine(noControlChars, "value contains control characters");

export const ObservabilitySettings = z.record(
	SettingKey,
	z
		.string()
		.trim()
		.min(1)
		.max(200)
		.refine(noControlChars, "setting value contains control characters"),
);
export type ObservabilitySettings = z.infer<typeof ObservabilitySettings>;

const ObservabilityRepoConfig = z
	.object({
		version: z.literal(1),
		provider: z
			.object({
				id: ProviderId,
				settings: ObservabilitySettings.optional(),
			})
			.strict(),
	})
	.strict();

export const ObservabilityIssueInput = z
	.object({
		idOrUrl: SafeText,
		settings: ObservabilitySettings.optional(),
	})
	.strict();
export type ObservabilityIssueInput = z.infer<typeof ObservabilityIssueInput>;

export const ObservabilityBaselineInput = z
	.object({
		service: SafeText,
		windowMinutes: z.number().int().positive().max(10_080),
		release: SafeText.optional(),
		settings: ObservabilitySettings.optional(),
	})
	.strict();
export type ObservabilityBaselineInput = z.infer<
	typeof ObservabilityBaselineInput
>;

export const RecordedBaseline = z
	.object({
		version: z.literal(1).optional(),
		provider: ProviderId.optional(),
		service: SafeText.optional(),
		release: SafeText.optional(),
		errorRate: z.number().finite().nonnegative(),
		errorCount: z.number().int().nonnegative(),
		p95LatencyMs: z.number().finite().nonnegative().optional(),
		capturedAt: z.string().trim().min(1).optional(),
		windowMinutes: z.number().int().positive().max(10_080).optional(),
		dataPoints: z.number().int().nonnegative().optional(),
	})
	.strict();
export type RecordedBaseline = z.infer<typeof RecordedBaseline>;

export const ObservabilityCompareInput = z
	.object({
		baseline: RecordedBaseline,
		service: SafeText,
		release: SafeText.optional(),
		afterWindowMinutes: z.number().int().positive().max(10_080),
		settings: ObservabilitySettings.optional(),
	})
	.strict();
export type ObservabilityCompareInput = z.infer<
	typeof ObservabilityCompareInput
>;

export const SanitizedStackFrame = z
	.object({
		filename: z.string().max(MAX_SHORT_TEXT).optional(),
		function: z.string().max(MAX_SHORT_TEXT).optional(),
		module: z.string().max(MAX_SHORT_TEXT).optional(),
		lineno: z.number().int().nonnegative().optional(),
		colno: z.number().int().nonnegative().optional(),
		contextLine: z.string().max(MAX_LINE_TEXT).optional(),
		inApp: z.boolean().optional(),
	})
	.strict();
export type SanitizedStackFrame = z.infer<typeof SanitizedStackFrame>;

export const ObservabilityIssueResult = z
	.object({
		version: z.literal(1),
		provider: ProviderId,
		id: z.string().trim().min(1).max(MAX_SHORT_TEXT),
		title: z.string().trim().min(1).max(MAX_LINE_TEXT),
		culprit: z.string().max(MAX_LINE_TEXT),
		count: z.number().int().nonnegative(),
		userCount: z.number().int().nonnegative(),
		firstSeen: z.string().trim().min(1).max(MAX_SHORT_TEXT),
		lastSeen: z.string().trim().min(1).max(MAX_SHORT_TEXT),
		release: z.string().max(MAX_SHORT_TEXT).optional(),
		sanitizedStackFrames: z.array(SanitizedStackFrame).max(MAX_STACK_FRAMES),
		sanitizedBreadcrumbs: z
			.array(z.string().max(MAX_LINE_TEXT))
			.max(MAX_BREADCRUMBS)
			.optional(),
		truncated: z.boolean().optional(),
	})
	.strict();
export type ObservabilityIssueResult = z.infer<typeof ObservabilityIssueResult>;

export const ObservabilityBaselineResult = z
	.object({
		version: z.literal(1),
		provider: ProviderId,
		service: z.string().trim().min(1).max(MAX_SHORT_TEXT),
		release: z.string().max(MAX_SHORT_TEXT).optional(),
		errorRate: z.number().finite().nonnegative(),
		errorCount: z.number().int().nonnegative(),
		p95LatencyMs: z.number().finite().nonnegative().optional(),
		capturedAt: z.string().trim().min(1).max(MAX_SHORT_TEXT),
		windowMinutes: z.number().int().positive(),
		dataPoints: z.number().int().nonnegative().optional(),
	})
	.strict();
export type ObservabilityBaselineResult = z.infer<
	typeof ObservabilityBaselineResult
>;

export const ObservabilityCompareStatus = z.enum([
	"ok",
	"regressed",
	"inconclusive",
]);
export type ObservabilityCompareStatus = z.infer<
	typeof ObservabilityCompareStatus
>;

export const ObservabilityCompareDeltas = z
	.object({
		beforeErrorRate: z.number().finite().nonnegative(),
		afterErrorRate: z.number().finite().nonnegative().nullable(),
		errorRateDelta: z.number().finite().nullable(),
		errorRateRatio: z.number().finite().nullable(),
		beforeErrorCount: z.number().int().nonnegative(),
		afterErrorCount: z.number().int().nonnegative().nullable(),
		errorCountDelta: z.number().int().nullable(),
		beforeP95LatencyMs: z.number().finite().nonnegative().optional(),
		afterP95LatencyMs: z.number().finite().nonnegative().nullable().optional(),
		p95LatencyDeltaMs: z.number().finite().nullable().optional(),
	})
	.strict();
export type ObservabilityCompareDeltas = z.infer<
	typeof ObservabilityCompareDeltas
>;

export const ObservabilityCompareResult = z
	.object({
		version: z.literal(1),
		provider: ProviderId,
		service: z.string().trim().min(1).max(MAX_SHORT_TEXT),
		release: z.string().max(MAX_SHORT_TEXT).optional(),
		afterWindowMinutes: z.number().int().positive(),
		status: ObservabilityCompareStatus,
		deltas: ObservabilityCompareDeltas,
		evidence: z.array(z.string().max(MAX_LINE_TEXT)).max(MAX_EVIDENCE_ITEMS),
		missingEvidence: z
			.array(z.string().max(MAX_LINE_TEXT))
			.max(MAX_EVIDENCE_ITEMS)
			.optional(),
	})
	.strict();
export type ObservabilityCompareResult = z.infer<
	typeof ObservabilityCompareResult
>;

export type ObservabilityOperationResult =
	| ObservabilityIssueResult
	| ObservabilityBaselineResult
	| ObservabilityCompareResult;

export function isObservabilityOperation(
	value: string,
): value is ObservabilityOperation {
	return OBSERVABILITY_OPERATION_SET.has(value);
}

export function assertReadOnlyOperation(
	operation: string,
): ObservabilityOperation {
	const normalized = operation.trim().toLowerCase();
	if (MUTATING_OPERATIONS.has(normalized)) {
		throw new Error(
			`Observability provider is strictly read-only and refuses mutating operation '${operation}'.`,
		);
	}
	if (!isObservabilityOperation(operation)) {
		throw new Error(
			`Unsupported observability operation '${operation}'; strictly read-only operations are: ${OBSERVABILITY_OPERATIONS.join(", ")}.`,
		);
	}
	return operation;
}

function stripControlCharacters(value: string): string {
	return [...value]
		.filter((character) => {
			const code = character.charCodeAt(0);
			return code === 10 || code === 9 || (code >= 32 && code !== 127);
		})
		.join("");
}

export function sanitizeText(
	value: string,
	maxLength: number,
	env: Record<string, string | undefined> = process.env,
): { text: string; truncated: boolean } {
	const scrubbed = stripControlCharacters(
		scrubCommandOutput(value, env),
	).trim();
	if (scrubbed.length <= maxLength) {
		return { text: scrubbed, truncated: false };
	}
	const ellipsis = "...";
	const cap = Math.max(0, maxLength - ellipsis.length);
	return { text: `${scrubbed.slice(0, cap)}${ellipsis}`, truncated: true };
}

function operationSchema(operation: ObservabilityOperation): z.ZodType {
	switch (operation) {
		case "issue":
			return ObservabilityIssueInput;
		case "baseline":
			return ObservabilityBaselineInput;
		case "compare":
			return ObservabilityCompareInput;
	}
}

export function parseObservabilityOperationInput(
	operation: string,
	input: unknown,
):
	| ObservabilityIssueInput
	| ObservabilityBaselineInput
	| ObservabilityCompareInput {
	const validated = assertReadOnlyOperation(operation);
	return operationSchema(validated).parse(input ?? {}) as
		| ObservabilityIssueInput
		| ObservabilityBaselineInput
		| ObservabilityCompareInput;
}

function sanitizeIssueResult(
	raw: ObservabilityIssueResult,
	env: Record<string, string | undefined> = process.env,
): ObservabilityIssueResult {
	let truncated = raw.truncated === true;
	const cleanShort = (text: string) => {
		const res = sanitizeText(text, MAX_SHORT_TEXT, env);
		if (res.truncated) truncated = true;
		return res.text;
	};
	const cleanLine = (text: string) => {
		const res = sanitizeText(text, MAX_LINE_TEXT, env);
		if (res.truncated) truncated = true;
		return res.text;
	};
	const framesInput = raw.sanitizedStackFrames;
	if (framesInput.length > MAX_STACK_FRAMES) truncated = true;
	const sanitizedStackFrames = framesInput
		.slice(0, MAX_STACK_FRAMES)
		.map((frame) => ({
			...(frame.filename !== undefined
				? { filename: cleanShort(frame.filename) }
				: {}),
			...(frame.function !== undefined
				? { function: cleanShort(frame.function) }
				: {}),
			...(frame.module !== undefined
				? { module: cleanShort(frame.module) }
				: {}),
			...(frame.lineno !== undefined ? { lineno: frame.lineno } : {}),
			...(frame.colno !== undefined ? { colno: frame.colno } : {}),
			...(frame.contextLine !== undefined
				? { contextLine: cleanLine(frame.contextLine) }
				: {}),
			...(frame.inApp !== undefined ? { inApp: frame.inApp } : {}),
		}));
	let sanitizedBreadcrumbs: string[] | undefined;
	if (raw.sanitizedBreadcrumbs !== undefined) {
		if (raw.sanitizedBreadcrumbs.length > MAX_BREADCRUMBS) truncated = true;
		sanitizedBreadcrumbs = raw.sanitizedBreadcrumbs
			.slice(0, MAX_BREADCRUMBS)
			.map(cleanLine)
			.filter((entry) => entry.length > 0);
	}
	return ObservabilityIssueResult.parse({
		version: 1,
		provider: raw.provider,
		id: cleanShort(raw.id) || raw.id,
		title: cleanLine(raw.title) || "Untitled error issue",
		culprit: cleanLine(raw.culprit),
		count: raw.count,
		userCount: raw.userCount,
		firstSeen: cleanShort(raw.firstSeen),
		lastSeen: cleanShort(raw.lastSeen),
		...(raw.release !== undefined ? { release: cleanShort(raw.release) } : {}),
		sanitizedStackFrames,
		...(sanitizedBreadcrumbs !== undefined ? { sanitizedBreadcrumbs } : {}),
		...(truncated ? { truncated: true } : {}),
	});
}

function sanitizeBaselineResult(
	raw: ObservabilityBaselineResult,
	env: Record<string, string | undefined> = process.env,
): ObservabilityBaselineResult {
	return ObservabilityBaselineResult.parse({
		version: 1,
		provider: raw.provider,
		service: sanitizeText(raw.service, MAX_SHORT_TEXT, env).text,
		...(raw.release !== undefined
			? { release: sanitizeText(raw.release, MAX_SHORT_TEXT, env).text }
			: {}),
		errorRate: raw.errorRate,
		errorCount: raw.errorCount,
		...(raw.p95LatencyMs !== undefined
			? { p95LatencyMs: raw.p95LatencyMs }
			: {}),
		capturedAt: sanitizeText(raw.capturedAt, MAX_SHORT_TEXT, env).text,
		windowMinutes: raw.windowMinutes,
		...(raw.dataPoints !== undefined ? { dataPoints: raw.dataPoints } : {}),
	});
}

function sanitizeCompareResult(
	raw: ObservabilityCompareResult,
	env: Record<string, string | undefined> = process.env,
): ObservabilityCompareResult {
	const evidence = raw.evidence
		.slice(0, MAX_EVIDENCE_ITEMS)
		.map((item) => sanitizeText(item, MAX_LINE_TEXT, env).text)
		.filter((item) => item.length > 0);
	const missingEvidence = raw.missingEvidence
		?.slice(0, MAX_EVIDENCE_ITEMS)
		.map((item) => sanitizeText(item, MAX_LINE_TEXT, env).text)
		.filter((item) => item.length > 0);
	return ObservabilityCompareResult.parse({
		version: 1,
		provider: raw.provider,
		service: sanitizeText(raw.service, MAX_SHORT_TEXT, env).text,
		...(raw.release !== undefined
			? { release: sanitizeText(raw.release, MAX_SHORT_TEXT, env).text }
			: {}),
		afterWindowMinutes: raw.afterWindowMinutes,
		status: raw.status,
		deltas: raw.deltas,
		evidence,
		...(missingEvidence && missingEvidence.length > 0
			? { missingEvidence }
			: {}),
	});
}

export interface ComparisonAfterWindow {
	errorRate: number | null;
	errorCount: number | null;
	p95LatencyMs?: number | null;
	dataPoints: number;
	missingReason?: string;
}

export function evaluateComparison(options: {
	provider: string;
	service: string;
	release?: string;
	afterWindowMinutes: number;
	baseline: RecordedBaseline;
	after: ComparisonAfterWindow | null;
	env?: Record<string, string | undefined>;
}): ObservabilityCompareResult {
	const env = options.env ?? process.env;
	const beforeRate = options.baseline.errorRate;
	const beforeCount = options.baseline.errorCount;
	const beforeP95 = options.baseline.p95LatencyMs;

	if (
		options.after === null ||
		options.after.dataPoints <= 0 ||
		options.after.errorRate === null ||
		options.after.errorCount === null
	) {
		const reason =
			options.after?.missingReason ??
			`post-deploy query returned zero metric points for service '${options.service}' (${options.afterWindowMinutes}m window)`;
		return sanitizeCompareResult(
			{
				version: 1,
				provider: options.provider,
				service: options.service,
				...(options.release ? { release: options.release } : {}),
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
					`baseline errorRate=${beforeRate} (errors=${beforeCount}); post-deploy window has no usable telemetry`,
				],
				missingEvidence: [reason],
			},
			env,
		);
	}

	const afterRate = options.after.errorRate;
	const afterCount = options.after.errorCount;
	const errorRateDelta = Number((afterRate - beforeRate).toFixed(6));
	const errorRateRatio =
		beforeRate > 0
			? Number((afterRate / beforeRate).toFixed(4))
			: afterRate > 0
				? null
				: 1;
	const errorCountDelta = afterCount - beforeCount;

	const afterP95 =
		options.after.p95LatencyMs !== undefined &&
		options.after.p95LatencyMs !== null
			? options.after.p95LatencyMs
			: undefined;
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

	const status: ObservabilityCompareStatus =
		errorRateRegressed || latencyRegressed ? "regressed" : "ok";

	const ratioText = errorRateRatio !== null ? `, ${errorRateRatio}x` : "";
	const evidence: string[] = [
		`errorRate before=${beforeRate} after=${afterRate} (delta=${errorRateDelta >= 0 ? "+" : ""}${errorRateDelta}${ratioText})`,
		`errorCount before=${beforeCount} after=${afterCount} (delta=${errorCountDelta >= 0 ? "+" : ""}${errorCountDelta}, dataPoints=${options.after.dataPoints})`,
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

	return sanitizeCompareResult(
		{
			version: 1,
			provider: options.provider,
			service: options.service,
			...(options.release ? { release: options.release } : {}),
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
		},
		env,
	);
}

function enforceCompareInvariants(
	parsed: ObservabilityCompareResult,
	input: ObservabilityCompareInput,
	env: Record<string, string | undefined>,
): ObservabilityCompareResult {
	// Never trust a provider that claims "ok" with null post-deploy readings
	// or hides an error-rate spike behind "ok".
	if (
		parsed.deltas.afterErrorRate === null ||
		parsed.deltas.afterErrorCount === null
	) {
		const missing =
			parsed.missingEvidence && parsed.missingEvidence.length > 0
				? parsed.missingEvidence
				: [
						`post-deploy query returned no metric points for service '${input.service}'`,
					];
		return sanitizeCompareResult(
			{
				...parsed,
				status: "inconclusive",
				missingEvidence: missing,
			},
			env,
		);
	}
	if (parsed.status === "inconclusive") {
		const missing =
			parsed.missingEvidence && parsed.missingEvidence.length > 0
				? parsed.missingEvidence
				: [
						`post-deploy telemetry for service '${input.service}' is incomplete`,
					];
		return sanitizeCompareResult({ ...parsed, missingEvidence: missing }, env);
	}
	const rechecked = evaluateComparison({
		provider: parsed.provider,
		service: input.service,
		release: input.release ?? parsed.release,
		afterWindowMinutes: input.afterWindowMinutes,
		baseline: input.baseline,
		after: {
			errorRate: parsed.deltas.afterErrorRate,
			errorCount: parsed.deltas.afterErrorCount,
			p95LatencyMs: parsed.deltas.afterP95LatencyMs,
			dataPoints: 1,
		},
		env,
	});
	const finalStatus: ObservabilityCompareStatus =
		parsed.status === "regressed" || rechecked.status === "regressed"
			? "regressed"
			: "ok";
	return sanitizeCompareResult(
		{
			...rechecked,
			status: finalStatus,
			evidence:
				parsed.evidence.length > 0 ? parsed.evidence : rechecked.evidence,
		},
		env,
	);
}

async function readRepoObservabilitySettings(
	repositoryRoot: string,
	provider: string,
): Promise<Record<string, string>> {
	const readAt = async (
		root: string,
	): Promise<Record<string, string> | null> => {
		try {
			const raw = JSON.parse(
				await readFile(join(root, OBSERVABILITY_CONFIG_PATH), "utf8"),
			);
			const parsed = ObservabilityRepoConfig.parse(raw);
			return parsed.provider.id === provider
				? (parsed.provider.settings ?? {})
				: {};
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			throw error;
		}
	};
	const own = await readAt(repositoryRoot);
	if (own !== null) return own;
	const primary = primaryCheckoutOf(repositoryRoot);
	if (primary) {
		const inherited = await readAt(primary);
		if (inherited !== null) return inherited;
	}
	return {};
}

function requireCapability(runtime: RuntimeManifest): {
	provider: string;
	invocation: string;
} {
	const descriptor = lookupCapability(runtime, "observability.signals");
	if (
		!descriptor?.available ||
		!descriptor.provider ||
		!descriptor.invocation
	) {
		throw new Error(missingCapability("observability.signals").remedy);
	}
	return {
		provider: descriptor.provider,
		invocation: descriptor.invocation,
	};
}

function executablePath(invocation: string): string {
	if (!invocation.startsWith("exec:")) {
		throw new Error(
			"The observability provider needs an executable bridge invocation.",
		);
	}
	const executable = invocation.slice("exec:".length);
	if (!isAbsolute(executable)) {
		throw new Error(
			"The observability adapter executable must be an absolute path.",
		);
	}
	return executable;
}

function stripSettingsFromInput(
	input: Record<string, unknown>,
): Record<string, unknown> {
	const { settings: _ignored, ...rest } = input;
	return rest;
}

async function invokeObservabilityAdapter(options: {
	provider: string;
	executable: string;
	operation: ObservabilityOperation;
	repositoryRoot: string;
	settings: Record<string, string>;
	input: Record<string, unknown>;
	env: Record<string, string | undefined>;
}): Promise<ObservabilityOperationResult> {
	const proc = Bun.spawn([options.executable, options.operation], {
		cwd: options.repositoryRoot,
		stdin: "pipe",
		stdout: "pipe",
		stderr: "pipe",
	});
	proc.stdin.write(
		JSON.stringify({
			version: PROVIDER_PROTOCOL_VERSION,
			provider: options.provider,
			repositoryRoot: options.repositoryRoot,
			...(Object.keys(options.settings).length > 0
				? { settings: options.settings }
				: {}),
			input: stripSettingsFromInput(options.input),
		}),
	);
	proc.stdin.end();
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0) {
		const failure = providerFailureMessage({
			subject: "The observability provider",
			operation: options.operation,
			code,
			stderr,
		});
		if (options.operation === "compare") {
			const compareInput = ObservabilityCompareInput.parse(options.input);
			return evaluateComparison({
				provider: options.provider,
				service: compareInput.service,
				release: compareInput.release,
				afterWindowMinutes: compareInput.afterWindowMinutes,
				baseline: compareInput.baseline,
				after: {
					errorRate: null,
					errorCount: null,
					dataPoints: 0,
					missingReason: `telemetry endpoint unreachable or query failed: ${scrubCommandOutput(failure, options.env)}`,
				},
				env: options.env,
			});
		}
		throw new Error(scrubCommandOutput(failure, options.env));
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(stdout) as unknown;
	} catch {
		if (options.operation === "compare") {
			const compareInput = ObservabilityCompareInput.parse(options.input);
			return evaluateComparison({
				provider: options.provider,
				service: compareInput.service,
				release: compareInput.release,
				afterWindowMinutes: compareInput.afterWindowMinutes,
				baseline: compareInput.baseline,
				after: {
					errorRate: null,
					errorCount: null,
					dataPoints: 0,
					missingReason: "observability provider returned invalid JSON",
				},
				env: options.env,
			});
		}
		throw new Error("The observability provider returned invalid JSON.");
	}
	const result = parseAndSanitizeResult(
		options.operation,
		options.provider,
		parsed,
		options.input,
		options.env,
	);
	return result;
}

function parseAndSanitizeResult(
	operation: ObservabilityOperation,
	expectedProvider: string,
	raw: unknown,
	input: unknown,
	env: Record<string, string | undefined>,
): ObservabilityOperationResult {
	switch (operation) {
		case "issue": {
			const parsed = ObservabilityIssueResult.parse(raw);
			if (parsed.provider !== expectedProvider) {
				throw new Error(
					"The observability provider returned a result for a different provider.",
				);
			}
			return sanitizeIssueResult(parsed, env);
		}
		case "baseline": {
			const parsed = ObservabilityBaselineResult.parse(raw);
			if (parsed.provider !== expectedProvider) {
				throw new Error(
					"The observability provider returned a result for a different provider.",
				);
			}
			return sanitizeBaselineResult(parsed, env);
		}
		case "compare": {
			const parsed = ObservabilityCompareResult.parse(raw);
			if (parsed.provider !== expectedProvider) {
				throw new Error(
					"The observability provider returned a result for a different provider.",
				);
			}
			const compareInput = ObservabilityCompareInput.parse(input);
			return enforceCompareInvariants(parsed, compareInput, env);
		}
	}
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

function asNonNegativeNumber(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
		return value;
	}
	if (typeof value === "string") {
		const num = Number(value.trim());
		if (Number.isFinite(num) && num >= 0) return num;
	}
	return undefined;
}

function unwrapMcpPayload(value: unknown): unknown {
	if (!isRecord(value)) return value;
	if (Array.isArray(value.content)) {
		const text = value.content
			.filter(isRecord)
			.map((entry) => asString(entry.text))
			.filter((entry): entry is string => entry !== undefined)
			.join("");
		if (text) {
			try {
				return unwrapMcpPayload(JSON.parse(text) as unknown);
			} catch {
				return value;
			}
		}
	}
	for (const key of ["result", "data", "issue"]) {
		if (value[key] !== undefined) return unwrapMcpPayload(value[key]);
	}
	return value;
}

export function normalizeObservabilitySessionResult(options: {
	operation: string;
	provider: string;
	raw: unknown;
	input?: unknown;
	env?: Record<string, string | undefined>;
}): ObservabilityOperationResult {
	const operation = assertReadOnlyOperation(options.operation);
	const env = options.env ?? process.env;
	const provider = ProviderId.parse(options.provider);
	const unwrapped = unwrapMcpPayload(options.raw);

	if (operation === "issue") {
		try {
			return parseAndSanitizeResult(
				"issue",
				provider,
				unwrapped,
				options.input,
				env,
			);
		} catch {
			if (!isRecord(unwrapped)) {
				throw new Error("Session tool output was not an observability issue.");
			}
			const framesRaw = Array.isArray(unwrapped.sanitizedStackFrames)
				? unwrapped.sanitizedStackFrames
				: Array.isArray(unwrapped.stackFrames)
					? unwrapped.stackFrames
					: [];
			const frames = framesRaw.filter(isRecord).map((frame) => ({
				...(asString(frame.filename)
					? { filename: asString(frame.filename) }
					: {}),
				...(asString(frame.function)
					? { function: asString(frame.function) }
					: {}),
				...(asString(frame.module) ? { module: asString(frame.module) } : {}),
				...(asNonNegativeNumber(frame.lineno) !== undefined
					? { lineno: Math.trunc(asNonNegativeNumber(frame.lineno) as number) }
					: {}),
				...(asNonNegativeNumber(frame.colno) !== undefined
					? { colno: Math.trunc(asNonNegativeNumber(frame.colno) as number) }
					: {}),
				...(asString(frame.contextLine) || asString(frame.context_line)
					? {
							contextLine:
								asString(frame.contextLine) ?? asString(frame.context_line),
						}
					: {}),
				...(typeof frame.inApp === "boolean"
					? { inApp: frame.inApp }
					: typeof frame.in_app === "boolean"
						? { inApp: frame.in_app }
						: {}),
			}));
			const mapped = {
				version: 1 as const,
				provider,
				id:
					asString(unwrapped.id) ??
					asString(unwrapped.shortId) ??
					"unknown-issue",
				title:
					asString(unwrapped.title) ??
					asString(unwrapped.message) ??
					"Untitled error issue",
				culprit: asString(unwrapped.culprit) ?? "",
				count: asNonNegativeInt(unwrapped.count),
				userCount: asNonNegativeInt(
					unwrapped.userCount ?? unwrapped.user_count,
				),
				firstSeen:
					asString(unwrapped.firstSeen) ??
					asString(unwrapped.first_seen) ??
					new Date(0).toISOString(),
				lastSeen:
					asString(unwrapped.lastSeen) ??
					asString(unwrapped.last_seen) ??
					new Date(0).toISOString(),
				...(asString(unwrapped.release)
					? { release: asString(unwrapped.release) }
					: {}),
				sanitizedStackFrames: frames,
			};
			return sanitizeIssueResult(ObservabilityIssueResult.parse(mapped), env);
		}
	}

	if (operation === "baseline") {
		try {
			return parseAndSanitizeResult(
				"baseline",
				provider,
				unwrapped,
				options.input,
				env,
			);
		} catch {
			if (!isRecord(unwrapped)) {
				throw new Error(
					"Session tool output was not an observability baseline.",
				);
			}
			const parsedInput = options.input
				? ObservabilityBaselineInput.parse(options.input)
				: undefined;
			const mapped = {
				version: 1 as const,
				provider,
				service:
					asString(unwrapped.service) ?? parsedInput?.service ?? "unknown",
				...((asString(unwrapped.release) ?? parsedInput?.release)
					? { release: asString(unwrapped.release) ?? parsedInput?.release }
					: {}),
				errorRate: asNonNegativeNumber(unwrapped.errorRate) ?? 0,
				errorCount: asNonNegativeInt(unwrapped.errorCount),
				...(asNonNegativeNumber(unwrapped.p95LatencyMs) !== undefined
					? { p95LatencyMs: asNonNegativeNumber(unwrapped.p95LatencyMs) }
					: {}),
				capturedAt: asString(unwrapped.capturedAt) ?? new Date().toISOString(),
				windowMinutes:
					asNonNegativeInt(unwrapped.windowMinutes) ||
					parsedInput?.windowMinutes ||
					15,
				...(asNonNegativeNumber(unwrapped.dataPoints) !== undefined
					? { dataPoints: asNonNegativeInt(unwrapped.dataPoints) }
					: {}),
			};
			return sanitizeBaselineResult(
				ObservabilityBaselineResult.parse(mapped),
				env,
			);
		}
	}

	const compareInput = ObservabilityCompareInput.parse(options.input);
	try {
		return parseAndSanitizeResult(
			"compare",
			provider,
			unwrapped,
			compareInput,
			env,
		);
	} catch {
		if (!isRecord(unwrapped)) {
			return evaluateComparison({
				provider,
				service: compareInput.service,
				release: compareInput.release,
				afterWindowMinutes: compareInput.afterWindowMinutes,
				baseline: compareInput.baseline,
				after: null,
				env,
			});
		}
		const afterRate = asNonNegativeNumber(unwrapped.errorRate);
		const dataPoints = asNonNegativeInt(unwrapped.dataPoints);
		return evaluateComparison({
			provider,
			service: compareInput.service,
			release: compareInput.release,
			afterWindowMinutes: compareInput.afterWindowMinutes,
			baseline: compareInput.baseline,
			after:
				afterRate !== undefined && dataPoints > 0
					? {
							errorRate: afterRate,
							errorCount: asNonNegativeInt(unwrapped.errorCount),
							p95LatencyMs: asNonNegativeNumber(unwrapped.p95LatencyMs),
							dataPoints,
						}
					: null,
			env,
		});
	}
}

export async function planObservabilityOperation(options: {
	operation: string;
	repositoryRoot: string;
	runtime: RuntimeManifest;
	input?: unknown;
}): Promise<
	| {
			transport: "mcp";
			provider: string;
			operation: ObservabilityOperation;
			tool: { server: string; name: string };
			arguments: Record<string, unknown>;
	  }
	| {
			transport: "adapter";
			provider: string;
			operation: ObservabilityOperation;
	  }
> {
	const operation = assertReadOnlyOperation(options.operation);
	const parsedInput = parseObservabilityOperationInput(
		operation,
		options.input,
	);
	const advertised = lookupCapability(options.runtime, "observability.signals");
	const inventory = await loadMcpInventory(
		options.repositoryRoot,
		resolveHostId({ runtime: options.runtime }),
	);
	const route = routeMcpInventory(inventory);
	const provider =
		advertised?.available && advertised.provider
			? advertised.provider
			: mcpFamily(route, "observability")?.provider;
	if (!provider) {
		throw new Error(missingCapability("observability.signals").remedy);
	}
	const repoSettings = await readRepoObservabilitySettings(
		options.repositoryRoot,
		provider,
	);
	const mergedSettings = {
		...repoSettings,
		...(parsedInput.settings ?? {}),
	};
	const planned = planMcpOperation({
		route,
		kind: "observability",
		operation,
		provider,
		input: {
			...(parsedInput as Record<string, unknown>),
			settings: mergedSettings,
		},
	});
	if (planned) {
		return {
			transport: "mcp",
			provider,
			operation,
			tool: planned.tool,
			arguments: planned.arguments,
		};
	}
	if (!advertised?.available || !advertised.invocation) {
		throw new Error(missingCapability("observability.signals").remedy);
	}
	executablePath(advertised.invocation);
	return {
		transport: "adapter",
		provider,
		operation,
	};
}

export async function runObservabilityOperation(options: {
	operation: string;
	repositoryRoot: string;
	runtime: RuntimeManifest;
	input?: unknown;
	env?: Record<string, string | undefined>;
}): Promise<ObservabilityOperationResult> {
	const operation = assertReadOnlyOperation(options.operation);
	const parsedInput = parseObservabilityOperationInput(
		operation,
		options.input,
	);
	const capability = requireCapability(options.runtime);
	const executable = executablePath(capability.invocation);
	const repoSettings = await readRepoObservabilitySettings(
		options.repositoryRoot,
		capability.provider,
	);
	const settings = {
		...repoSettings,
		...(parsedInput.settings ?? {}),
	};
	return invokeObservabilityAdapter({
		provider: capability.provider,
		executable,
		operation,
		repositoryRoot: options.repositoryRoot,
		settings,
		input: parsedInput as Record<string, unknown>,
		env: options.env ?? process.env,
	});
}

export type ObservabilityCliCommand =
	| { kind: "help"; operation?: string }
	| { kind: "usage"; message: string }
	| { kind: "refused"; message: string }
	| {
			kind: "plan";
			operation: ObservabilityOperation;
			repositoryRoot?: string;
			manifestPath?: string;
			inputPath: string;
	  }
	| {
			kind: "normalize";
			operation: ObservabilityOperation;
			provider: string;
			rawPath: string;
			inputPath?: string;
	  }
	| {
			kind: "run";
			operation: ObservabilityOperation;
			repositoryRoot?: string;
			manifestPath?: string;
			inputPath: string;
	  };

const OBSERVABILITY_DIRECT_USAGE = `usage: observability-provider.ts <${OBSERVABILITY_OPERATIONS.join("|")}> [<repository-root> <runtime-manifest>] <input.json>`;
const OBSERVABILITY_PLAN_USAGE =
	"usage: observability-provider.ts plan <issue|baseline|compare> [<repository-root> <runtime-manifest>] <input.json>";
const OBSERVABILITY_NORMALIZE_USAGE =
	"usage: observability-provider.ts normalize <issue|baseline|compare> <provider> <raw.json> [input.json]";

export function parseObservabilityCliArgs(
	argv: readonly string[],
): ObservabilityCliCommand {
	if (isHelpRequest(argv)) {
		return { kind: "help", operation: argv[1] };
	}
	const [first, ...rest] = argv;
	if (!first || rest.some((arg) => arg === "")) {
		return { kind: "usage", message: OBSERVABILITY_DIRECT_USAGE };
	}
	if (first === "plan") {
		const [plannedOp, ...opArgs] = rest;
		if (!plannedOp) {
			return { kind: "usage", message: OBSERVABILITY_PLAN_USAGE };
		}
		let validated: ObservabilityOperation;
		try {
			validated = assertReadOnlyOperation(plannedOp);
		} catch (error) {
			return {
				kind: "refused",
				message: error instanceof Error ? error.message : String(error),
			};
		}
		if (opArgs.length === 1) {
			const [inputPath] = opArgs as [string];
			return { kind: "plan", operation: validated, inputPath };
		}
		if (opArgs.length === 3) {
			const [repositoryRoot, manifestPath, inputPath] = opArgs as [
				string,
				string,
				string,
			];
			return {
				kind: "plan",
				operation: validated,
				repositoryRoot,
				manifestPath,
				inputPath,
			};
		}
		return { kind: "usage", message: OBSERVABILITY_PLAN_USAGE };
	}
	if (first === "normalize") {
		const [normalizedOp, provider, rawPath, inputPath, ...extra] = rest;
		if (!normalizedOp) {
			return { kind: "usage", message: OBSERVABILITY_NORMALIZE_USAGE };
		}
		let validated: ObservabilityOperation;
		try {
			validated = assertReadOnlyOperation(normalizedOp);
		} catch (error) {
			return {
				kind: "refused",
				message: error instanceof Error ? error.message : String(error),
			};
		}
		if (!provider || !rawPath || extra.length > 0) {
			return { kind: "usage", message: OBSERVABILITY_NORMALIZE_USAGE };
		}
		return {
			kind: "normalize",
			operation: validated,
			provider,
			rawPath,
			...(inputPath !== undefined ? { inputPath } : {}),
		};
	}

	let validated: ObservabilityOperation;
	try {
		validated = assertReadOnlyOperation(first);
	} catch (error) {
		return {
			kind: "refused",
			message: error instanceof Error ? error.message : String(error),
		};
	}
	if (rest.length === 1) {
		const [inputPath] = rest as [string];
		return { kind: "run", operation: validated, inputPath };
	}
	if (rest.length === 3) {
		const [repositoryRoot, manifestPath, inputPath] = rest as [
			string,
			string,
			string,
		];
		return {
			kind: "run",
			operation: validated,
			repositoryRoot,
			manifestPath,
			inputPath,
		};
	}
	return { kind: "usage", message: OBSERVABILITY_DIRECT_USAGE };
}

export function observabilityProviderHelp(operation?: string): string {
	return helpText({
		usage: [
			"observability-provider.ts <issue|baseline|compare> [<repository-root> <runtime-manifest>] <input.json>",
			"observability-provider.ts plan <issue|baseline|compare> [<repository-root> <runtime-manifest>] <input.json>",
			"observability-provider.ts normalize <issue|baseline|compare> <provider> <raw.json> [input.json]",
			"observability-provider.ts --help [operation]",
		],
		inputs: Object.fromEntries(
			OBSERVABILITY_OPERATIONS.map((name) => [name, operationSchema(name)]),
		),
		notes: [
			"Strictly read-only: any mutating operation is refused immediately without invoking any provider or API.",
			"All returned strings are scrubbed through output-scrub.ts and bounded before emission.",
		],
		operation,
	});
}

if (import.meta.main) {
	const command = parseObservabilityCliArgs(process.argv.slice(2));
	try {
		if (command.kind === "help") {
			console.log(observabilityProviderHelp(command.operation));
			process.exit(0);
		}
		if (command.kind === "usage") {
			console.error(command.message);
			process.exit(2);
		}
		if (command.kind === "refused") {
			console.error(command.message);
			process.exit(1);
		}
		if (command.kind === "plan") {
			const repositoryRoot =
				command.repositoryRoot ?? resolveGitRepositoryRoot();
			const manifestPath = command.manifestPath ?? defaultRuntimeManifestPath();
			const result = await planObservabilityOperation({
				operation: command.operation,
				repositoryRoot,
				runtime: await loadRuntimeManifest(manifestPath),
				input: await Bun.file(command.inputPath).json(),
			});
			console.log(JSON.stringify(result, null, 2));
		} else if (command.kind === "normalize") {
			const result = normalizeObservabilitySessionResult({
				operation: command.operation,
				provider: command.provider,
				raw: await Bun.file(command.rawPath).json(),
				input: command.inputPath
					? await Bun.file(command.inputPath).json()
					: undefined,
			});
			console.log(JSON.stringify(result, null, 2));
		} else {
			const repositoryRoot =
				command.repositoryRoot ?? resolveGitRepositoryRoot();
			const manifestPath = command.manifestPath ?? defaultRuntimeManifestPath();
			const result = await runObservabilityOperation({
				operation: command.operation,
				repositoryRoot,
				runtime: await loadRuntimeManifest(manifestPath),
				input: await Bun.file(command.inputPath).json(),
			});
			console.log(JSON.stringify(result, null, 2));
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
