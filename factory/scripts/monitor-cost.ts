import { z } from "zod";
import type { AgentSession, MonthlyTokenSummary } from "./monitor-types";

export interface ProviderPricingRates {
	/** USD per 1,000,000 input tokens. */
	input: number;
	/** USD per 1,000,000 output tokens. */
	output: number;
	/** USD per 1,000,000 cache-read tokens. */
	cacheRead: number;
	/** USD per 1,000,000 cache-write tokens. */
	cacheWrite: number;
	/** Fallback USD per 1,000,000 tokens when only totalTokens is reported. */
	blended: number;
	/** True when inputTokens already includes cacheReadTokens (e.g. OpenAI/Codex). */
	cacheReadIncludedInInput?: boolean;
	/** Human-readable description of the pricing baseline. */
	note: string;
}

export const DEFAULT_PRICING: Readonly<ProviderPricingRates> = {
	input: 3.0,
	output: 15.0,
	cacheRead: 0.3,
	cacheWrite: 3.75,
	blended: 6.0,
	note: "Default frontier blended baseline ($3/$15 per 1M in/out, $0.30 cache read, $3.75 cache write)",
};

/**
 * Transparent baseline pricing table (USD per 1M tokens) by monitor provider.
 * Providers that do not report per-model pricing are estimated against their
 * standard default frontier model rates.
 */
export const PROVIDER_PRICING_PER_MILLION: Readonly<
	Record<string, Readonly<ProviderPricingRates>>
> = {
	"claude-code": {
		input: 3.0,
		output: 15.0,
		cacheRead: 0.3,
		cacheWrite: 3.75,
		blended: 6.0,
		note: "Anthropic Claude Sonnet baseline ($3/$15 per 1M in/out, $0.30 cache read, $3.75 cache write)",
	},
	"claude-desktop": {
		input: 3.0,
		output: 15.0,
		cacheRead: 0.3,
		cacheWrite: 3.75,
		blended: 6.0,
		note: "Anthropic Claude Desktop baseline ($3/$15 per 1M in/out, $0.30 cache read, $3.75 cache write)",
	},
	"codex-cli": {
		input: 2.0,
		output: 8.0,
		cacheRead: 0.5,
		cacheWrite: 2.0,
		blended: 4.0,
		cacheReadIncludedInInput: true,
		note: "OpenAI Codex/GPT-4.1 baseline ($2/$8 per 1M in/out, $0.50 cache read)",
	},
	"cursor-cloud": {
		input: 3.0,
		output: 15.0,
		cacheRead: 0.3,
		cacheWrite: 3.75,
		blended: 6.0,
		note: "Cursor Cloud blended frontier baseline ($3/$15 per 1M in/out)",
	},
	"cursor-cli": {
		input: 3.0,
		output: 15.0,
		cacheRead: 0.3,
		cacheWrite: 3.75,
		blended: 6.0,
		note: "Cursor CLI blended frontier baseline ($3/$15 per 1M in/out)",
	},
	delivery: {
		input: 3.0,
		output: 15.0,
		cacheRead: 0.3,
		cacheWrite: 3.75,
		blended: 6.0,
		note: "Delivery worker blended baseline ($3/$15 per 1M in/out)",
	},
	"cursor-ide": {
		...DEFAULT_PRICING,
		note: "Cursor IDE default blended baseline ($3/$15 per 1M in/out, $6 blended) applied to reported context or transcript tokens when available",
	},
};

export const PricingSource = z.enum(["breakdown", "blended", "unavailable"]);
export type PricingSource = z.infer<typeof PricingSource>;

export const SessionCostTelemetry = z.object({
	estimatedUsd: z.number().nonnegative().nullable(),
	pricingSource: PricingSource,
	tokensPerMinute: z.number().nonnegative().nullable(),
	spinning: z.boolean(),
	spinningReason: z.string().optional(),
	stalledMinutes: z.number().nonnegative(),
});
export type SessionCostTelemetry = z.infer<typeof SessionCostTelemetry>;

export const ProviderCostBreakdown = z.object({
	provider: z.string(),
	monthlyUsd: z.number().nonnegative(),
	totalTokens: z.number().nonnegative(),
	sessionCount: z.number().int().nonnegative(),
	measuredSessions: z.number().int().nonnegative(),
	unmeasuredSessions: z.number().int().nonnegative(),
	pricingNote: z.string(),
});
export type ProviderCostBreakdown = z.infer<typeof ProviderCostBreakdown>;

export const CostSummary = z.object({
	month: z.string(),
	monthlyUsd: z.number().nonnegative(),
	activeTokensPerMinute: z.number().nonnegative().nullable(),
	spinningCount: z.number().int().nonnegative(),
	measuredSessions: z.number().int().nonnegative(),
	unmeasuredSessions: z.number().int().nonnegative(),
	byProvider: z.array(ProviderCostBreakdown),
});
export type CostSummary = z.infer<typeof CostSummary>;

export interface CostTrackerOptions {
	pricingTable?: Readonly<Record<string, Readonly<ProviderPricingRates>>>;
	/** Minimum consecutive polls with identical activity before flagging spinning. */
	minPollsSameActivity?: number;
	/** Minutes of unchanged activity with sustained high token burn to flag spinning. */
	minBurnStuckMinutes?: number;
	/** Sustained tokens/min rate over the stuck window considered high burn. */
	highBurnTokensPerMinute?: number;
	/** Cumulative tokens burned during unchanged activity to flag spinning. */
	minBurnTokensWhileStuck?: number;
	/** Maximum inter-poll gap (ms) before resetting the stuck-activity baseline. */
	maxPollGapMs?: number;
	/** Minimum elapsed span (ms) across rolling samples before emitting tokensPerMinute. */
	minBurnRateWindowMs?: number;
	/** Maximum rolling sample retention window (ms) for burn-rate smoothing. */
	burnRateWindowMs?: number;
}

export interface CostEvaluateOptions {
	monthlyTokens?: MonthlyTokenSummary;
	/** When each session was actually fetched, so cached replays add no sample. */
	observedAtMs?: ReadonlyMap<string, number>;
	/** Sessions from a degraded provider: no new sample, never stalled or spinning. */
	degradedSessionIds?: ReadonlySet<string>;
}

export interface TokenBreakdownInput {
	totalTokens: number;
	inputTokens?: number | undefined;
	outputTokens?: number | undefined;
	cacheReadTokens?: number | undefined;
	cacheWriteTokens?: number | undefined;
}

const MILLION = 1_000_000;
const STALE_PRUNE_MS = 3_600_000;
const MIN_SUSTAINED_WINDOW_MS = 60_000;
const DEFAULT_MAX_POLL_GAP_MS = 120_000;
const DEFAULT_MIN_BURN_RATE_WINDOW_MS = 30_000;
const DEFAULT_BURN_RATE_WINDOW_MS = 300_000;
const MAX_BURN_RATE_SAMPLES = 512;

function clampNonNeg(value: number | undefined): number {
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
		return 0;
	}
	return value;
}

function roundUsd(value: number): number {
	return Math.round(value * 10_000) / 10_000;
}

function roundRate(value: number): number {
	return Math.round(value * 10) / 10;
}

export function pricingForProvider(
	provider: string,
	pricingTable: Readonly<
		Record<string, Readonly<ProviderPricingRates>>
	> = PROVIDER_PRICING_PER_MILLION,
): Readonly<ProviderPricingRates> {
	return pricingTable[provider] ?? DEFAULT_PRICING;
}

export function estimateTokenBreakdownUsd(
	provider: string,
	tokens: TokenBreakdownInput,
	pricingTable: Readonly<
		Record<string, Readonly<ProviderPricingRates>>
	> = PROVIDER_PRICING_PER_MILLION,
): { estimatedUsd: number; pricingSource: "breakdown" | "blended" } {
	const rates = pricingForProvider(provider, pricingTable);
	const {
		totalTokens,
		inputTokens,
		outputTokens,
		cacheReadTokens,
		cacheWriteTokens,
	} = tokens;
	const hasBreakdown =
		inputTokens !== undefined ||
		outputTokens !== undefined ||
		cacheReadTokens !== undefined ||
		cacheWriteTokens !== undefined;

	if (hasBreakdown) {
		const input = clampNonNeg(inputTokens);
		const output = clampNonNeg(outputTokens);
		const cacheRead = clampNonNeg(cacheReadTokens);
		const cacheWrite = clampNonNeg(cacheWriteTokens);
		const uncachedInput = rates.cacheReadIncludedInInput
			? Math.max(0, input - cacheRead)
			: input;
		const accounted = uncachedInput + output + cacheRead + cacheWrite;
		const unattributed = Math.max(0, clampNonNeg(totalTokens) - accounted);
		const usd =
			(uncachedInput * rates.input +
				output * rates.output +
				cacheRead * rates.cacheRead +
				cacheWrite * rates.cacheWrite +
				unattributed * rates.blended) /
			MILLION;
		return { estimatedUsd: roundUsd(usd), pricingSource: "breakdown" };
	}

	const usd = (clampNonNeg(totalTokens) * rates.blended) / MILLION;
	return { estimatedUsd: roundUsd(usd), pricingSource: "blended" };
}

export function estimateSessionUsd(
	session: AgentSession,
	pricingTable: Readonly<
		Record<string, Readonly<ProviderPricingRates>>
	> = PROVIDER_PRICING_PER_MILLION,
): { estimatedUsd: number | null; pricingSource: PricingSource } {
	if (!session.tokens.available) {
		return { estimatedUsd: null, pricingSource: "unavailable" };
	}
	return estimateTokenBreakdownUsd(
		session.provider,
		session.tokens,
		pricingTable,
	);
}

function formatUtcMonth(date: Date): string {
	const year = date.getUTCFullYear();
	const month = String(date.getUTCMonth() + 1).padStart(2, "0");
	return `${year}-${month}`;
}

function formatLocalMonth(date: Date): string {
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, "0");
	return `${year}-${month}`;
}

function isInUtcCalendarMonth(iso: string, now: Date): boolean {
	const ms = Date.parse(iso);
	if (Number.isNaN(ms)) return false;
	const started = new Date(ms);
	return (
		started.getUTCFullYear() === now.getUTCFullYear() &&
		started.getUTCMonth() === now.getUTCMonth()
	);
}

function isInLocalCalendarMonth(iso: string, monthKey: string): boolean {
	const ms = Date.parse(iso);
	if (Number.isNaN(ms)) return false;
	return formatLocalMonth(new Date(ms)) === monthKey;
}

function isTrackableForSpinOrStall(session: AgentSession): boolean {
	return (
		session.status === "active" &&
		session.capabilities.hasLiveActivity &&
		session.attention?.state !== "needs_input"
	);
}

interface BurnRateSample {
	atMs: number;
	totalTokens: number;
	/**
	 * Running sum of positive token steps up to this sample. The difference
	 * between two samples stays exact when samples between them are collapsed.
	 */
	risenTokens: number;
}

function updateRollingSamples(
	prevSamples: readonly BurnRateSample[],
	nowMs: number,
	totalTokens: number,
	windowMs: number,
): BurnRateSample[] {
	const prevLast = prevSamples[prevSamples.length - 1];
	if (prevLast !== undefined && nowMs < prevLast.atMs) {
		return [...prevSamples];
	}
	const cutoffMs = nowMs - windowMs;
	const next: BurnRateSample[] = [];
	for (const sample of prevSamples) {
		if (sample.atMs >= cutoffMs) {
			next.push(sample);
		}
	}
	const last = next[next.length - 1];
	const sample: BurnRateSample = {
		atMs: nowMs,
		totalTokens,
		risenTokens:
			last === undefined
				? 0
				: last.risenTokens + Math.max(0, totalTokens - last.totalTokens),
	};
	// The bucket width leaves the oldest and newest samples outside the count.
	const bucketMs = Math.max(
		1,
		Math.floor(windowMs / (MAX_BURN_RATE_SAMPLES - 2)),
	);
	const beforeLast = next[next.length - 2];
	const sharesBucket =
		beforeLast !== undefined && nowMs - beforeLast.atMs < bucketMs;
	if (sharesBucket || last?.atMs === nowMs) {
		next[next.length - 1] = sample;
	} else {
		next.push(sample);
	}
	// Uneven poll spacing can still overflow the cap.
	if (next.length > MAX_BURN_RATE_SAMPLES) {
		dropMostRedundantSample(next);
	}
	return next;
}

/**
 * Removes the interior sample whose neighbours are closest in time, preferring
 * the newer one on ties. Both endpoints of the window are kept.
 */
function dropMostRedundantSample(samples: BurnRateSample[]): void {
	let dropIndex = 1;
	let narrowestMs = Number.POSITIVE_INFINITY;
	for (let i = 1; i < samples.length - 1; i++) {
		const before = samples[i - 1];
		const after = samples[i + 1];
		if (before === undefined || after === undefined) continue;
		const gapMs = after.atMs - before.atMs;
		if (gapMs <= narrowestMs) {
			narrowestMs = gapMs;
			dropIndex = i;
		}
	}
	samples.splice(dropIndex, 1);
}

function computeRollingRate(
	samples: readonly BurnRateSample[],
	minWindowMs: number,
): number | null {
	if (samples.length < 2) return null;
	const oldest = samples[0];
	const newest = samples[samples.length - 1];
	if (oldest === undefined || newest === undefined) return null;
	const spanMs = newest.atMs - oldest.atMs;
	if (spanMs < minWindowMs || spanMs <= 0) return null;
	// Only rises count, so a drop (e.g. context compaction) cannot stall the rate.
	const deltaTokens = newest.risenTokens - oldest.risenTokens;
	return roundRate((deltaTokens / spanMs) * 60_000);
}

interface SessionPollState {
	lastSeenAtMs: number;
	lastStatus: AgentSession["status"];
	lastTrackable: boolean;
	lastTokens: number | null;
	lastActivity: string;
	sameActivitySinceMs: number;
	sameActivityPolls: number;
	tokensAtSameActivityStart: number | null;
	tokensPerMinute: number | null;
	samples: BurnRateSample[];
}

export interface CostEvaluation {
	costSummary: CostSummary;
	sessionCosts: Record<string, SessionCostTelemetry>;
}

export interface CostTracker {
	evaluate(
		sessions: readonly AgentSession[],
		now: Date,
		options?: CostEvaluateOptions,
	): CostEvaluation;
}

export function createCostTracker(
	options: CostTrackerOptions = {},
): CostTracker {
	const pricingTable = options.pricingTable ?? PROVIDER_PRICING_PER_MILLION;
	const minPollsSameActivity = options.minPollsSameActivity ?? 3;
	const minBurnStuckMinutes = options.minBurnStuckMinutes ?? 2;
	const minBurnWindowMs = Math.max(
		MIN_SUSTAINED_WINDOW_MS,
		minBurnStuckMinutes * 60_000,
	);
	const highBurnTokensPerMinute = options.highBurnTokensPerMinute ?? 5000;
	const minBurnTokensWhileStuck = options.minBurnTokensWhileStuck ?? 10_000;
	const maxPollGapMs = options.maxPollGapMs ?? DEFAULT_MAX_POLL_GAP_MS;
	const rawMinBurnRateWindowMs =
		options.minBurnRateWindowMs ?? DEFAULT_MIN_BURN_RATE_WINDOW_MS;
	const minBurnRateWindowMs = Math.max(
		1,
		Number.isFinite(rawMinBurnRateWindowMs)
			? rawMinBurnRateWindowMs
			: DEFAULT_MIN_BURN_RATE_WINDOW_MS,
	);
	const rawBurnRateWindowMs =
		options.burnRateWindowMs ?? DEFAULT_BURN_RATE_WINDOW_MS;
	const burnRateWindowMs = Math.max(
		minBurnRateWindowMs,
		Number.isFinite(rawBurnRateWindowMs)
			? rawBurnRateWindowMs
			: DEFAULT_BURN_RATE_WINDOW_MS,
	);

	const history = new Map<string, SessionPollState>();

	return {
		evaluate(
			sessions: readonly AgentSession[],
			now: Date,
			evalOptions?: CostEvaluateOptions,
		): CostEvaluation {
			const nowMs = now.getTime();
			const seenIds = new Set<string>();
			const sessionCosts: Record<string, SessionCostTelemetry> = {};

			let spinningCount = 0;
			let activeRateSum = 0;
			let hasActiveRate = false;

			const fallbackProviderMap = new Map<
				string,
				{
					monthlyUsd: number;
					totalTokens: number;
					sessionCount: number;
					measuredSessions: number;
					unmeasuredSessions: number;
					pricingNote: string;
				}
			>();
			let fallbackMonthlyUsd = 0;
			let fallbackMeasured = 0;
			let fallbackUnmeasured = 0;

			for (const session of sessions) {
				seenIds.add(session.id);
				const { estimatedUsd, pricingSource } = estimateSessionUsd(
					session,
					pricingTable,
				);
				const currentTokens = session.tokens.available
					? clampNonNeg(session.tokens.totalTokens)
					: null;
				const prev = history.get(session.id);
				const sampleMs = evalOptions?.observedAtMs?.get(session.id) ?? nowMs;
				const degraded =
					evalOptions?.degradedSessionIds?.has(session.id) === true;
				const dtMs = prev ? sampleMs - prev.lastSeenAtMs : null;
				const isStaleOutOfOrder =
					prev !== undefined && dtMs !== null && dtMs < 0;
				const isActive = session.status === "active";

				let samples: BurnRateSample[] = prev ? prev.samples : [];
				let tokensPerMinute: number | null = null;
				if (!isActive) {
					tokensPerMinute = null;
					if (!isStaleOutOfOrder && !degraded) {
						samples = [];
					}
				} else if (degraded) {
					tokensPerMinute = prev?.tokensPerMinute ?? null;
				} else if (isStaleOutOfOrder) {
					tokensPerMinute = prev.tokensPerMinute;
				} else if (currentTokens !== null) {
					samples = updateRollingSamples(
						prev ? prev.samples : [],
						sampleMs,
						currentTokens,
						burnRateWindowMs,
					);
					tokensPerMinute = computeRollingRate(samples, minBurnRateWindowMs);
				} else {
					samples = [];
					tokensPerMinute = null;
				}

				const trackable = !degraded && isTrackableForSpinOrStall(session);
				const activity = session.currentActivity.trim();
				const isPollingGap = dtMs !== null && dtMs > maxPollGapMs;

				let sameActivitySinceMs = sampleMs;
				let sameActivityPolls = trackable ? 1 : 0;
				let tokensAtSameActivityStart = currentTokens;

				if (isStaleOutOfOrder && !degraded) {
					sameActivitySinceMs = prev.sameActivitySinceMs;
					sameActivityPolls = prev.sameActivityPolls;
					tokensAtSameActivityStart = prev.tokensAtSameActivityStart;
				} else if (
					trackable &&
					prev &&
					prev.lastTrackable &&
					!isPollingGap &&
					prev.lastActivity === activity
				) {
					sameActivitySinceMs = prev.sameActivitySinceMs;
					sameActivityPolls =
						dtMs === 0 ? prev.sameActivityPolls : prev.sameActivityPolls + 1;
					tokensAtSameActivityStart = prev.tokensAtSameActivityStart;
				}

				if (degraded) {
					// Keep the last reliable sample; recovery restarts the stall clock.
					if (prev && !isStaleOutOfOrder) {
						history.set(session.id, { ...prev, lastTrackable: false });
					}
				} else if (!isStaleOutOfOrder) {
					history.set(session.id, {
						lastSeenAtMs: sampleMs,
						lastStatus: session.status,
						lastTrackable: trackable,
						lastTokens: currentTokens,
						lastActivity: activity,
						sameActivitySinceMs,
						sameActivityPolls,
						tokensAtSameActivityStart,
						tokensPerMinute,
						samples,
					});
				}

				const effectiveNowMs = isStaleOutOfOrder ? prev.lastSeenAtMs : sampleMs;
				const effectiveTrackable = degraded
					? false
					: isStaleOutOfOrder
						? prev.lastTrackable
						: trackable;
				const effectiveTokens = isStaleOutOfOrder
					? prev.lastTokens
					: currentTokens;
				const elapsedMs = effectiveTrackable
					? Math.max(0, effectiveNowMs - sameActivitySinceMs)
					: 0;
				const stalledMinutes = Math.floor(elapsedMs / 60_000);

				let spinning = false;
				let spinningReason: string | undefined;

				if (
					effectiveTrackable &&
					sameActivityPolls >= minPollsSameActivity &&
					elapsedMs >= minBurnWindowMs
				) {
					const burnedWhileStuck =
						effectiveTokens !== null && tokensAtSameActivityStart !== null
							? Math.max(0, effectiveTokens - tokensAtSameActivityStart)
							: 0;
					const sustainedRate =
						elapsedMs > 0
							? roundRate((burnedWhileStuck / elapsedMs) * 60_000)
							: 0;

					if (
						burnedWhileStuck >= minBurnTokensWhileStuck &&
						sustainedRate >= highBurnTokensPerMinute
					) {
						spinning = true;
						spinningReason = `Burning ${Math.round(sustainedRate).toLocaleString("en-US")} tok/min with unchanged activity for ${stalledMinutes}m`;
					}
				}

				if (spinning) spinningCount += 1;
				if (session.status === "active" && tokensPerMinute !== null) {
					activeRateSum += tokensPerMinute;
					hasActiveRate = true;
				}

				sessionCosts[session.id] = {
					estimatedUsd,
					pricingSource,
					tokensPerMinute,
					spinning,
					...(spinningReason === undefined ? {} : { spinningReason }),
					stalledMinutes,
				};

				if (
					!evalOptions?.monthlyTokens &&
					isInUtcCalendarMonth(session.startedAt, now)
				) {
					const rates = pricingForProvider(session.provider, pricingTable);
					const bucket = fallbackProviderMap.get(session.provider) ?? {
						monthlyUsd: 0,
						totalTokens: 0,
						sessionCount: 0,
						measuredSessions: 0,
						unmeasuredSessions: 0,
						pricingNote: rates.note,
					};
					bucket.sessionCount += 1;
					if (estimatedUsd !== null && currentTokens !== null) {
						bucket.monthlyUsd = roundUsd(bucket.monthlyUsd + estimatedUsd);
						bucket.totalTokens += currentTokens;
						bucket.measuredSessions += 1;
						fallbackMonthlyUsd = roundUsd(fallbackMonthlyUsd + estimatedUsd);
						fallbackMeasured += 1;
					} else {
						bucket.unmeasuredSessions += 1;
						fallbackUnmeasured += 1;
					}
					fallbackProviderMap.set(session.provider, bucket);
				}
			}

			for (const [id, entry] of history) {
				if (!seenIds.has(id) && nowMs - entry.lastSeenAtMs > STALE_PRUNE_MS) {
					history.delete(id);
				}
			}

			const monthlyTokens = evalOptions?.monthlyTokens;
			if (monthlyTokens) {
				const unmeasuredByProvider = new Map<string, number>();
				for (const session of sessions) {
					if (
						!session.tokens.available &&
						isInLocalCalendarMonth(session.startedAt, monthlyTokens.month)
					) {
						unmeasuredByProvider.set(
							session.provider,
							(unmeasuredByProvider.get(session.provider) ?? 0) + 1,
						);
					}
				}

				const providerMap = new Map<string, ProviderCostBreakdown>();
				for (const entry of monthlyTokens.byProvider) {
					const rates = pricingForProvider(entry.provider, pricingTable);
					const { estimatedUsd } = estimateTokenBreakdownUsd(
						entry.provider,
						entry,
						pricingTable,
					);
					const unmeasured = unmeasuredByProvider.get(entry.provider) ?? 0;
					unmeasuredByProvider.delete(entry.provider);
					const measured = Math.max(0, Math.floor(entry.sessionCount));
					providerMap.set(entry.provider, {
						provider: entry.provider,
						monthlyUsd: estimatedUsd,
						totalTokens: clampNonNeg(entry.totalTokens),
						sessionCount: measured + unmeasured,
						measuredSessions: measured,
						unmeasuredSessions: unmeasured,
						pricingNote: rates.note,
					});
				}

				for (const [provider, unmeasured] of unmeasuredByProvider) {
					const rates = pricingForProvider(provider, pricingTable);
					providerMap.set(provider, {
						provider,
						monthlyUsd: 0,
						totalTokens: 0,
						sessionCount: unmeasured,
						measuredSessions: 0,
						unmeasuredSessions: unmeasured,
						pricingNote: rates.note,
					});
				}

				const byProvider = Array.from(providerMap.values()).sort(
					(a, b) =>
						b.monthlyUsd - a.monthlyUsd || a.provider.localeCompare(b.provider),
				);
				let monthlyUsd = 0;
				let measuredSessions = 0;
				let unmeasuredSessions = 0;
				for (const p of byProvider) {
					monthlyUsd = roundUsd(monthlyUsd + p.monthlyUsd);
					measuredSessions += p.measuredSessions;
					unmeasuredSessions += p.unmeasuredSessions;
				}

				return {
					costSummary: {
						month: monthlyTokens.month,
						monthlyUsd,
						activeTokensPerMinute: hasActiveRate
							? roundRate(activeRateSum)
							: null,
						spinningCount,
						measuredSessions,
						unmeasuredSessions,
						byProvider,
					},
					sessionCosts,
				};
			}

			const byProvider = Array.from(fallbackProviderMap.entries())
				.map(([provider, bucket]) => ({
					provider,
					...bucket,
				}))
				.sort(
					(a, b) =>
						b.monthlyUsd - a.monthlyUsd || a.provider.localeCompare(b.provider),
				);

			return {
				costSummary: {
					month: formatUtcMonth(now),
					monthlyUsd: fallbackMonthlyUsd,
					activeTokensPerMinute: hasActiveRate
						? roundRate(activeRateSum)
						: null,
					spinningCount,
					measuredSessions: fallbackMeasured,
					unmeasuredSessions: fallbackUnmeasured,
					byProvider,
				},
				sessionCosts,
			};
		},
	};
}
