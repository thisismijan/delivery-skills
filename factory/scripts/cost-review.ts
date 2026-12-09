import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { findChange } from "./find-change";
import { resolveStateRoot } from "./improvement-state";
import { type Papercut, groupPapercuts, listPapercuts } from "./papercut";
import { loadObservations } from "./record-routing";
import { loadSkips } from "./record-skip";
import type { RoutingObservation } from "./routing-observation";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const COST_REVIEW_INVOCATION = "scripts/cost-review.ts <repoRoot> <ledger.md>";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const COST_REVIEW_TRENDS_INVOCATION = "scripts/cost-review.ts trends <repoRoot>";

export const REVIEW_ROUNDS_FLAG = 3;
export const GREEN_ATTEMPTS_FLAG = 3;
export const PACKET_CHARS_FLAG = 60_000;
export const SHARE_FLAG = 0.5;

export interface Measured {
	tasks: number;
	inputTokens: number;
	outputTokens: number;
	costUsd: number | null;
	cheaperSuggested: number;
}

export interface KeyCost {
	key: string;
	change: string | null;
	mr: string | null;
	reviewRounds: number;
	lensRuns: number;
	focusedPasses: number;
	greenAttempts: number;
	largestPacket: { path: string; chars: number } | null;
	workersAvoided: number;
	measured: Measured | null;
}

export interface CostFinding {
	key: string | null;
	driver:
		| "review-rounds"
		| "repairs"
		| "packet-size"
		| "measured-share"
		| "cheaper-suggested"
		| "unmeasured";
	evidence: string;
	consider: string;
}

export const PAPERCUT_TOP_GROUPS = 3;

export interface PapercutSummary {
	/** Null when the papercuts could not be read, so none are counted. */
	count: number | null;
	topGroups: {
		scriptOrSkill: string;
		count: number;
		severities: Record<"friction" | "bug" | "docs", number>;
	}[];
	line: string;
}

export interface CostReview {
	papercuts: PapercutSummary;
	keys: KeyCost[];
	measuredTotal: Measured | null;
	byWork: { work: string; tokens: number; share: number }[];
	findings: CostFinding[];
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Counts only: a papercut carries no token figure, so none is derived from one.
export function summarizePapercuts(
	reports: readonly Papercut[],
): PapercutSummary {
	if (reports.length === 0) {
		return { count: 0, topGroups: [], line: "No papercuts were filed." };
	}
	const topGroups = groupPapercuts(reports)
		.slice(0, PAPERCUT_TOP_GROUPS)
		.map(({ scriptOrSkill, count, severities }) => ({
			scriptOrSkill,
			count,
			severities,
		}));
	const groups = topGroups
		.map((group) => {
			const severities = (["bug", "friction", "docs"] as const)
				.filter((name) => group.severities[name] > 0)
				.map((name) => `${group.severities[name]} ${name}`)
				.join(", ");
			return `${group.scriptOrSkill}: ${plural(group.count, "papercut")} (${severities})`;
		})
		.join("; ");
	return {
		count: reports.length,
		topGroups,
		line: `${plural(reports.length, "papercut")} filed. Most affected: ${groups}.`,
	};
}

// A bad papercut must not hide the measured spend, so it degrades only this part.
export function unreadablePapercuts(reason: string): PapercutSummary {
	return {
		count: null,
		topGroups: [],
		line: `Papercuts could not be read, so none are counted. ${reason}`,
	};
}

// The Keys rows of a ledger: key and the change ref in the MR column, if any.
export function ledgerKeys(
	ledger: string,
): { key: string; mr: string | null }[] {
	const rows: { key: string; mr: string | null }[] = [];
	let inKeys = false;
	for (const line of ledger.split(/\r?\n/)) {
		if (/^## /.test(line)) inKeys = line.trim() === "## Keys";
		if (!inKeys || !line.trim().startsWith("|")) continue;
		const cells = line.split("|").map((cell) => cell.trim());
		const key = cells[1] ?? "";
		if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) continue;
		const mr = (cells[4] ?? "").match(/!?(\d+)/)?.[1] ?? null;
		rows.push({ key, mr });
	}
	return rows;
}

function listDirs(path: string): string[] {
	if (!existsSync(path)) return [];
	return readdirSync(path).filter((name) =>
		statSync(join(path, name)).isDirectory(),
	);
}

function listFiles(path: string): string[] {
	if (!existsSync(path)) return [];
	return readdirSync(path).filter((name) =>
		statSync(join(path, name)).isFile(),
	);
}

function changeFor(repoRoot: string, key: string): string | null {
	const changes = join(repoRoot, "openspec", "changes");
	const names = [
		...listDirs(changes).filter((name) => name !== "archive"),
		...listDirs(join(changes, "archive")).map((name) =>
			name.replace(/^\d{4}-\d{2}-\d{2}-/, ""),
		),
	];
	const found = findChange(key, [...new Set(names)]);
	return found.match;
}

function largestPacket(dirs: string[]): { path: string; chars: number } | null {
	let best: { path: string; chars: number } | null = null;
	for (const dir of dirs) {
		for (const name of listFiles(dir).filter((file) =>
			file.endsWith("packet.md"),
		)) {
			const path = join(dir, name);
			const chars = readFileSync(path, "utf8").length;
			if (best === null || chars > best.chars) best = { path, chars };
		}
	}
	return best;
}

function lensCount(headDir: string): number {
	const coverage = join(headDir, "lens-coverage.json");
	if (!existsSync(coverage)) return 0;
	try {
		const parsed = JSON.parse(readFileSync(coverage, "utf8")) as {
			lenses?: unknown;
		};
		return Array.isArray(parsed.lenses) ? parsed.lenses.length : 0;
	} catch {
		return 0;
	}
}

function measure(observations: RoutingObservation[]): Measured | null {
	const withTokens = observations.filter(
		(item) =>
			item.context.usage.inputTokens !== undefined ||
			item.context.usage.outputTokens !== undefined,
	);
	if (withTokens.length === 0) return null;
	const costs = withTokens
		.map((item) => item.context.usage.costUsd)
		.filter((cost): cost is number => cost !== undefined);
	return {
		tasks: withTokens.length,
		inputTokens: withTokens.reduce(
			(sum, item) => sum + (item.context.usage.inputTokens ?? 0),
			0,
		),
		outputTokens: withTokens.reduce(
			(sum, item) => sum + (item.context.usage.outputTokens ?? 0),
			0,
		),
		costUsd:
			costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0),
		cheaperSuggested: withTokens.filter(
			(item) =>
				item.shadowTier !== item.currentTier &&
				!item.floorApplied &&
				rank(item.shadowTier) < rank(item.currentTier),
		).length,
	};
}

function rank(tier: "fast" | "standard" | "frontier"): number {
	return { fast: 0, standard: 1, frontier: 2 }[tier];
}

function tokens(item: RoutingObservation): number {
	return (
		(item.context.usage.inputTokens ?? 0) +
		(item.context.usage.outputTokens ?? 0)
	);
}

export function reviewCosts(input: {
	repoRoot: string;
	ledger: string;
	observations: RoutingObservation[];
	skipsByRun: Map<string, number>;
	papercuts?: readonly Papercut[];
	papercutError?: string;
}): CostReview {
	const keys: KeyCost[] = [];
	const scoped: RoutingObservation[] = [];
	for (const { key, mr } of ledgerKeys(input.ledger)) {
		const change = changeFor(input.repoRoot, key);
		const runs = new Set<string>([
			...(change ? [change] : []),
			...(mr ? [`review-mr-${mr}`, `mr-${mr}`] : []),
		]);
		const mine = input.observations.filter((item) => runs.has(item.runId));
		scoped.push(...mine);
		const reviewRoot = mr ? join(input.repoRoot, ".review", `mr-${mr}`) : null;
		const heads = reviewRoot ? listDirs(reviewRoot) : [];
		const executeDir = change ? join(input.repoRoot, ".review", change) : null;
		keys.push({
			key,
			change,
			mr,
			reviewRounds: heads.length,
			lensRuns: heads.reduce(
				(sum, head) => sum + lensCount(join(reviewRoot as string, head)),
				0,
			),
			focusedPasses: heads.reduce(
				(sum, head) =>
					sum +
					listFiles(join(reviewRoot as string, head)).filter((name) =>
						/^focused-pass-\d+\.md$/.test(name),
					).length,
				0,
			),
			greenAttempts: executeDir
				? listFiles(executeDir).filter((name) =>
						/^green-gate-.*\.json$/.test(name),
					).length
				: 0,
			largestPacket: largestPacket([
				...(executeDir ? [executeDir] : []),
				...heads.map((head) => join(reviewRoot as string, head)),
			]),
			workersAvoided: [...runs].reduce(
				(sum, run) => sum + (input.skipsByRun.get(run) ?? 0),
				0,
			),
			measured: measure(mine),
		});
	}
	const measuredTotal = measure(scoped);
	const totalTokens = scoped.reduce((sum, item) => sum + tokens(item), 0);
	const workTotals = new Map<string, number>();
	for (const item of scoped) {
		const work = `${item.profile.stage} ${item.profile.workType} on the ${item.currentTier} tier`;
		workTotals.set(work, (workTotals.get(work) ?? 0) + tokens(item));
	}
	const byWork = [...workTotals.entries()]
		.filter(([, count]) => count > 0)
		.map(([work, count]) => ({
			work,
			tokens: count,
			share: totalTokens === 0 ? 0 : count / totalTokens,
		}))
		.sort((a, b) => b.tokens - a.tokens);
	return {
		papercuts:
			input.papercutError === undefined
				? summarizePapercuts(input.papercuts ?? [])
				: unreadablePapercuts(input.papercutError),
		keys,
		measuredTotal,
		byWork,
		findings: findingsFor(keys, measuredTotal, byWork),
	};
}

export function findingsFor(
	keys: KeyCost[],
	measuredTotal: Measured | null,
	byWork: CostReview["byWork"],
): CostFinding[] {
	const findings: CostFinding[] = [];
	for (const item of keys) {
		if (item.reviewRounds >= REVIEW_ROUNDS_FLAG) {
			findings.push({
				key: item.key,
				driver: "review-rounds",
				evidence: `${item.reviewRounds} review rounds, ${item.lensRuns} review lens runs, ${item.focusedPasses} focused passes`,
				consider:
					"Each round reruns the review lenses. Look at why findings kept arriving: a missed premise, a slice too large, or a gap the draft challenge should have caught.",
			});
		}
		if (item.greenAttempts >= GREEN_ATTEMPTS_FLAG) {
			findings.push({
				key: item.key,
				driver: "repairs",
				evidence: `${item.greenAttempts} green gate runs`,
				consider:
					"Each repair resends the implementer packet. Look for a test seam, spec gap, or flaky check that forced the extra attempts.",
			});
		}
		if (item.largestPacket && item.largestPacket.chars >= PACKET_CHARS_FLAG) {
			findings.push({
				key: item.key,
				driver: "packet-size",
				evidence: `${basename(item.largestPacket.path)} is ${item.largestPacket.chars} characters`,
				consider:
					"A subagent rereads its packet on every step. Look at trimming the code map, the diff context, or the evidence attached.",
			});
		}
	}
	if (measuredTotal === null) {
		findings.push({
			key: null,
			driver: "unmeasured",
			evidence: "no token counts were recorded for this run",
			consider:
				"Token figures exist only when ROUTING_PROFILING=always or the host writes usage files. Measure a representative run before acting on cost.",
		});
		return findings;
	}
	const top = byWork[0];
	if (top && top.share >= SHARE_FLAG) {
		findings.push({
			key: null,
			driver: "measured-share",
			evidence: `${top.work} used ${Math.round(top.share * 100)} percent of measured tokens`,
			consider:
				"Most of the spend sits in one kind of work; that is where a smaller packet or a cheaper proven model would save the most.",
		});
	}
	if (measuredTotal.cheaperSuggested > 0) {
		findings.push({
			key: null,
			driver: "cheaper-suggested",
			evidence: `${measuredTotal.cheaperSuggested} measured tasks had a cheaper shadow recommendation with no safety floor`,
			consider:
				"A cheaper tier is only a candidate. Prove it with a paired benchmark before any routing change.",
		});
	}
	return findings;
}

// The run ids a ledger's papercuts and measurements are filed under.
function ledgerRunIds(
	repoRoot: string,
	runId: string,
	ledger: string,
): Set<string> {
	const runIds = new Set<string>([runId]);
	for (const { key } of ledgerKeys(ledger)) {
		runIds.add(key);
		const change = changeFor(repoRoot, key);
		if (change) runIds.add(change);
	}
	return runIds;
}

async function collectPapercuts(
	stateRoot: string,
	runIds: ReadonlySet<string>,
): Promise<{ papercuts: Papercut[]; papercutError?: string }> {
	const papercuts: Papercut[] = [];
	try {
		for (const runId of runIds) {
			papercuts.push(...(await listPapercuts(stateRoot, runId)));
		}
	} catch (error) {
		return {
			papercuts,
			papercutError: error instanceof Error ? error.message : String(error),
		};
	}
	return { papercuts };
}

export const TREND_METRICS = [
	"reviewRounds",
	"greenGateRepairs",
	"papercuts",
	"tokens",
	"costUsd",
] as const;
export type TrendMetric = (typeof TREND_METRICS)[number];

export interface RunTrend {
	runId: string;
	file: string;
	/** The ledger's `Created:` value as written, or null when it has none. */
	created: string | null;
	keys: number;
	reviewRounds: number;
	/** Green gate runs across the run's keys, as the single-run review counts them. */
	greenGateRepairs: number;
	/** Null when the papercuts could not be read, so none are counted. */
	papercuts: number | null;
	papercutError?: string;
	measurement: "measured" | "not measured";
	/** Recorded usage only. Null when the run recorded no token counts. */
	measured: {
		tasks: number;
		inputTokens: number;
		outputTokens: number;
		totalTokens: number;
		costUsd: number | null;
	} | null;
	/** Each figure divided by the key count; null where it cannot be measured. */
	perTicket: Record<TrendMetric, number | null>;
}

export interface TrendDirection {
	runs: number;
	firstHalf: number | null;
	secondHalf: number | null;
	delta: number | null;
	direction: "up" | "down" | "flat" | "insufficient data";
}

export interface UnreadableLedger {
	file: string;
	reason: string;
}

export interface TrendsReport {
	runsDir: string;
	/** Oldest first by `Created:`, then run id; undated runs come last. */
	runs: RunTrend[];
	unreadable: UnreadableLedger[];
	/** Per-ticket mean over the runs where the figure could be measured. */
	averages: Record<TrendMetric, { value: number | null; runs: number }>;
	trends: ({ metric: TrendMetric } & TrendDirection)[];
	summary: string[];
	routingError?: string;
}

const round = (value: number) => Math.round(value * 100) / 100;
const mean = (values: number[]) =>
	values.reduce((sum, value) => sum + value, 0) / values.length;

// First half against second half of the runs in order, leaving out the middle run of an odd count.
export function trendOf(values: readonly number[]): TrendDirection {
	if (values.length < 2) {
		return {
			runs: values.length,
			firstHalf: null,
			secondHalf: null,
			delta: null,
			direction: "insufficient data",
		};
	}
	const half = Math.floor(values.length / 2);
	const first = mean(values.slice(0, half));
	const second = mean(values.slice(values.length - half));
	const delta = second - first;
	return {
		runs: values.length,
		firstHalf: round(first),
		secondHalf: round(second),
		delta: round(delta),
		direction: Math.abs(delta) < 0.005 ? "flat" : delta > 0 ? "up" : "down",
	};
}

function createdOf(ledger: string): string | null {
	for (const line of ledger.split(/\r?\n/)) {
		if (/^## /.test(line)) break;
		const match = line.match(/^Created:\s*(\S+)/);
		if (match) return match[1] ?? null;
	}
	return null;
}

function createdTime(created: string | null): number | null {
	if (created === null) return null;
	const time = Date.parse(created);
	return Number.isNaN(time) ? null : time;
}

function perTicket(
	keys: number,
	values: Record<TrendMetric, number | null>,
): Record<TrendMetric, number | null> {
	const out = {} as Record<TrendMetric, number | null>;
	for (const metric of TREND_METRICS) {
		const value = values[metric];
		out[metric] = keys > 0 && value !== null ? round(value / keys) : null;
	}
	return out;
}

function readLedger(path: string): string {
	const bytes = readFileSync(path);
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		throw new Error("the file is not valid text");
	}
}

function trendSummary(report: Omit<TrendsReport, "summary">): string[] {
	const lines: string[] = [];
	const { runs, unreadable } = report;
	if (runs.length === 0) {
		lines.push(
			unreadable.length === 0
				? "No run ledgers were found under .delivery/runs."
				: "No readable run ledgers were found.",
		);
	} else {
		const measured = runs.filter((run) => run.measurement === "measured");
		lines.push(
			`${plural(runs.length, "run")} read; ${measured.length} of ${runs.length} runs recorded token counts. Runs without them are not measured, and no token figure is estimated for them.`,
		);
		const undated = runs.filter((run) => run.created === null);
		if (undated.length > 0) {
			lines.push(
				`Left out of every trend because they have no usable Created date: ${undated.map((run) => run.runId).join(", ")}.`,
			);
		}
		if (runs.length === 1) {
			lines.push("Only one run was found, so a trend needs at least two runs.");
		} else {
			for (const trend of report.trends) {
				if (trend.direction === "insufficient data") {
					lines.push(
						`${trend.metric}: not enough comparable runs for a trend (${trend.runs}).`,
					);
				}
			}
		}
	}
	if (unreadable.length > 0) {
		lines.push(
			`${plural(unreadable.length, "ledger file")} could not be read: ${unreadable.map((item) => item.file).join(", ")}.`,
		);
	}
	if (report.routingError !== undefined) {
		lines.push(
			`Routing records could not be read, so every run is shown as not measured. ${report.routingError}`,
		);
	}
	return lines;
}

export async function reviewTrends(
	repoRoot: string,
	options: {
		env?: Record<string, string | undefined>;
		observations?: RoutingObservation[];
		skipsByRun?: Map<string, number>;
	} = {},
): Promise<TrendsReport> {
	const stateRoot = resolveStateRoot(options.env ?? process.env, repoRoot);
	const runsDir = join(stateRoot, "runs");
	const routing = join(repoRoot, ".delivery", "routing");
	let observations = options.observations;
	let routingError: string | undefined;
	if (observations === undefined) {
		try {
			observations = await loadObservations(routing);
		} catch (error) {
			observations = [];
			routingError = error instanceof Error ? error.message : String(error);
		}
	}
	let skipsByRun = options.skipsByRun;
	if (skipsByRun === undefined) {
		skipsByRun = new Map();
		try {
			for (const skip of await loadSkips(routing)) {
				skipsByRun.set(skip.runId, (skipsByRun.get(skip.runId) ?? 0) + 1);
			}
		} catch {
			// Skips only name avoided workers; no trend metric depends on them.
		}
	}

	const names = existsSync(runsDir)
		? readdirSync(runsDir)
				.filter((name) => name.endsWith(".md") && name.length > 3)
				.filter((name) => !name.endsWith("-postmortem.md"))
				.sort()
		: [];
	const found: { run: RunTrend; time: number | null }[] = [];
	const unreadable: UnreadableLedger[] = [];
	for (const file of names) {
		const path = join(runsDir, file);
		const runId = basename(file, ".md");
		try {
			if (statSync(path).isDirectory()) continue;
			const ledger = readLedger(path);
			if (!/^## Keys\s*$/m.test(ledger) && createdOf(ledger) === null) {
				throw new Error(
					"it is not a delivery ledger: no Keys section or Created date",
				);
			}
			const { papercuts, papercutError } = await collectPapercuts(
				stateRoot,
				ledgerRunIds(repoRoot, runId, ledger),
			);
			const review = reviewCosts({
				repoRoot,
				ledger,
				observations,
				skipsByRun,
				papercuts,
				papercutError,
			});
			const created = createdOf(ledger);
			const keys = review.keys.length;
			const total = review.measuredTotal;
			const reviewRounds = review.keys.reduce(
				(sum, key) => sum + key.reviewRounds,
				0,
			);
			const greenGateRepairs = review.keys.reduce(
				(sum, key) => sum + key.greenAttempts,
				0,
			);
			const papercutCount = review.papercuts.count;
			const totalTokens = total ? total.inputTokens + total.outputTokens : null;
			found.push({
				time: createdTime(created),
				run: {
					runId,
					file,
					created,
					keys,
					reviewRounds,
					greenGateRepairs,
					papercuts: papercutCount,
					...(papercutError === undefined ? {} : { papercutError }),
					measurement: total ? "measured" : "not measured",
					measured: total
						? {
								tasks: total.tasks,
								inputTokens: total.inputTokens,
								outputTokens: total.outputTokens,
								totalTokens: totalTokens as number,
								costUsd: total.costUsd,
							}
						: null,
					perTicket: perTicket(keys, {
						reviewRounds,
						greenGateRepairs,
						papercuts: papercutCount,
						tokens: totalTokens,
						costUsd: total?.costUsd ?? null,
					}),
				},
			});
		} catch (error) {
			unreadable.push({
				file,
				reason: error instanceof Error ? error.message : String(error),
			});
		}
	}
	found.sort((a, b) => {
		if (a.time !== null && b.time !== null && a.time !== b.time) {
			return a.time - b.time;
		}
		if ((a.time === null) !== (b.time === null))
			return a.time === null ? 1 : -1;
		return a.run.runId.localeCompare(b.run.runId);
	});
	const runs = found.map((item) => item.run);
	const dated = found
		.filter((item) => item.time !== null)
		.map((item) => item.run);

	const averages = {} as TrendsReport["averages"];
	const trends: TrendsReport["trends"] = [];
	for (const metric of TREND_METRICS) {
		const counted = runs.filter((run) => run.perTicket[metric] !== null);
		const total = (
			metric === "tokens"
				? counted.map((run) => run.measured?.totalTokens ?? 0)
				: metric === "costUsd"
					? counted.map((run) => run.measured?.costUsd ?? 0)
					: counted.map((run) => run[metric] ?? 0)
		).reduce((sum, value) => sum + value, 0);
		const keys = counted.reduce((sum, run) => sum + run.keys, 0);
		averages[metric] = {
			value: keys > 0 ? round(total / keys) : null,
			runs: counted.length,
		};
		trends.push({
			metric,
			...trendOf(
				dated
					.map((run) => run.perTicket[metric])
					.filter((value): value is number => value !== null),
			),
		});
	}
	const report = {
		runsDir,
		runs,
		unreadable,
		averages,
		trends,
		...(routingError === undefined ? {} : { routingError }),
	};
	return { ...report, summary: trendSummary(report) };
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args[0] === "trends") {
		const repoRoot = args[1];
		if (!repoRoot) {
			console.error(`usage: ${COST_REVIEW_TRENDS_INVOCATION}`);
			process.exit(2);
		}
		try {
			console.log(JSON.stringify(await reviewTrends(repoRoot), null, 2));
		} catch (error) {
			console.error(error instanceof Error ? error.message : String(error));
			process.exit(1);
		}
		process.exit(0);
	}
	const [repoRoot, ledgerPath] = args;
	if (!repoRoot || !ledgerPath) {
		console.error(`usage: ${COST_REVIEW_INVOCATION}`);
		process.exit(2);
	}
	try {
		const routing = join(repoRoot, ".delivery", "routing");
		const skipsByRun = new Map<string, number>();
		for (const skip of await loadSkips(routing)) {
			skipsByRun.set(skip.runId, (skipsByRun.get(skip.runId) ?? 0) + 1);
		}
		const ledger = readFileSync(ledgerPath, "utf8");
		const stateRoot = resolveStateRoot(process.env, repoRoot);
		const { papercuts, papercutError } = await collectPapercuts(
			stateRoot,
			ledgerRunIds(repoRoot, basename(ledgerPath, ".md"), ledger),
		);
		const review = reviewCosts({
			repoRoot,
			ledger,
			papercuts,
			papercutError,
			observations: await loadObservations(routing),
			skipsByRun,
		});
		console.log(JSON.stringify(review, null, 2));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
