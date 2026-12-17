import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
	type TrendDirection,
	type TrendMetric,
	reviewTrends,
} from "./cost-review";
import { resolveStateRoot } from "./improvement-state";
import { scrubCommandOutput } from "./output-scrub";
import {
	type Papercut,
	type PapercutSeverity,
	groupPapercuts,
	listPapercuts,
} from "./papercut";
import {
	type BudgetUnit,
	type SpendSource,
	readSpend,
	unmeasuredDispatches,
} from "./run-spend";
import { evaluateSessions } from "./sessions";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const IMPROVEMENT_DIGEST_INVOCATION =
	"scripts/improvement-digest.ts <repoRoot> [--limit <n>] [--json]";

export interface PapercutClusterSample {
	id: string;
	runId: string;
	stage: string;
	expected: string;
	actual: string;
	suggestedFix: string;
	severity: PapercutSeverity;
}

export interface DigestPapercutCluster {
	scriptOrSkill: string;
	count: number;
	severities: Record<PapercutSeverity, number>;
	affectedRuns: string[];
	ids: string[];
	samples: PapercutClusterSample[];
	seedCommand: string;
}

export interface DigestStageHotspot {
	stage: string;
	dispatches: number;
	failed: number;
	stopped: number;
	greenGateAttempts: number;
	reviewRounds: number;
	voidedVerdicts: number;
}

export interface DigestSpendSummary {
	runId: string;
	spent: number;
	ceiling: number;
	unit: BudgetUnit;
	source: SpendSource;
	unmeasuredDispatches: number;
	entriesCount: number;
}

export interface ImprovementDigest {
	generatedAt: string;
	runsAnalyzed: number;
	totalPapercuts: number;
	clusters: DigestPapercutCluster[];
	stageHotspots: DigestStageHotspot[];
	spendSummaries: DigestSpendSummary[];
	costTrends: {
		measuredRuns: number;
		unmeasuredRuns: number;
		averages: Record<TrendMetric, { value: number | null; runs: number }>;
		trends: ({ metric: TrendMetric } & TrendDirection)[];
	};
	seedCommands: string[];
	summary: string[];
	warnings: string[];
}

const MAX_SAMPLES_PER_CLUSTER = 3;

function discoverRunIds(
	stateRoot: string,
	trendRunIds: readonly string[],
): string[] {
	const runsDir = join(stateRoot, "runs");
	const ordered: string[] = [...trendRunIds];
	const seen = new Set<string>(trendRunIds);

	if (existsSync(runsDir)) {
		for (const name of readdirSync(runsDir).sort()) {
			const full = join(runsDir, name);
			try {
				const st = statSync(full);
				if (st.isDirectory()) {
					if (existsSync(join(full, "papercuts")) && !seen.has(name)) {
						seen.add(name);
						ordered.push(name);
					}
				} else if (name.endsWith(".spend.json")) {
					const runId = basename(name, ".spend.json");
					if (runId && !seen.has(runId)) {
						seen.add(runId);
						ordered.push(runId);
					}
				}
			} catch {
				// Ignore unreadable entry
			}
		}
	}
	return ordered;
}

export async function buildImprovementDigest(options: {
	repoRoot: string;
	stateRoot?: string;
	limit?: number;
	now?: Date;
	env?: Record<string, string | undefined>;
}): Promise<ImprovementDigest> {
	const now = options.now ?? new Date();
	const baseEnv = options.env ?? process.env;
	const stateRoot =
		options.stateRoot ?? resolveStateRoot(baseEnv, options.repoRoot);
	const effectiveEnv: Record<string, string | undefined> = {
		...baseEnv,
		DELIVERY_STATE_ROOT: stateRoot,
	};

	const warnings: string[] = [];

	const trendsReport = await reviewTrends(options.repoRoot, {
		env: effectiveEnv,
	});
	for (const bad of trendsReport.unreadable) {
		warnings.push(`unreadable ledger ${bad.file}: ${bad.reason}`);
	}
	if (trendsReport.routingError) {
		warnings.push(`routing observations: ${trendsReport.routingError}`);
	}

	const allRunIds = discoverRunIds(
		stateRoot,
		trendsReport.runs.map((r) => r.runId),
	);
	const selectedRunIds =
		options.limit !== undefined && options.limit > 0
			? allRunIds.slice(-options.limit)
			: allRunIds;
	const selectedSet = new Set(selectedRunIds);

	// 1. Collect papercuts across selected runs strictly read-only
	const allReports: { runId: string; report: Papercut }[] = [];
	for (const runId of selectedRunIds) {
		try {
			const reports = await listPapercuts(stateRoot, runId);
			for (const report of reports) {
				allReports.push({ runId, report });
			}
		} catch (error) {
			warnings.push(
				`papercuts for ${runId}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	const grouped = groupPapercuts(allReports.map((entry) => entry.report));
	const clusters: DigestPapercutCluster[] = grouped.map((group) => {
		const matching = allReports.filter(
			(entry) => entry.report.scriptOrSkill === group.scriptOrSkill,
		);
		const affectedRuns = [...new Set(matching.map((m) => m.runId))].sort();
		const samples: PapercutClusterSample[] = matching
			.slice(0, MAX_SAMPLES_PER_CLUSTER)
			.map(({ runId, report }) => ({
				id: report.id,
				runId,
				stage: report.stage,
				expected: scrubCommandOutput(report.expected),
				actual: scrubCommandOutput(report.actual),
				suggestedFix: scrubCommandOutput(report.suggestedFix),
				severity: report.severity,
			}));
		const seedCommand =
			affectedRuns.length === 1
				? `/delivery improve ${affectedRuns[0]}`
				: "/delivery improve all";
		return {
			scriptOrSkill: group.scriptOrSkill,
			count: group.count,
			severities: group.severities,
			affectedRuns,
			ids: group.ids,
			samples,
			seedCommand,
		};
	});

	// 2. Collect recorded spend summaries strictly read-only (never fabricating tokens)
	const spendSummaries: DigestSpendSummary[] = [];
	for (const runId of selectedRunIds) {
		try {
			const record = await readSpend(stateRoot, runId);
			if (!record) continue;
			spendSummaries.push({
				runId: record.runId,
				spent: record.spent,
				ceiling: record.approvedCeiling,
				unit: record.unit,
				source: record.source,
				unmeasuredDispatches: unmeasuredDispatches(record),
				entriesCount: record.entries.length,
			});
		} catch (error) {
			warnings.push(
				`spend for ${runId}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	// 3. Stage evaluation / retry hot spots via sessions.ts evaluateSessions (read-only)
	let stageHotspots: DigestStageHotspot[] = [];
	try {
		const sessionEval = await evaluateSessions(options.repoRoot, {
			includeAll: true,
			env: effectiveEnv,
			now: () => now,
		});
		stageHotspots = sessionEval.stages
			.map((stage) => {
				const dispatches = stage.models.reduce(
					(sum, m) => sum + m.dispatches,
					0,
				);
				const failed = stage.models.reduce((sum, m) => sum + m.failed, 0);
				const stopped = stage.models.reduce((sum, m) => sum + m.stopped, 0);
				return {
					stage: stage.stage,
					dispatches,
					failed,
					stopped,
					greenGateAttempts: stage.outcomes.greenGateAttempts,
					reviewRounds: stage.outcomes.reviewRounds,
					voidedVerdicts: stage.outcomes.voidedVerdicts,
				};
			})
			.sort(
				(a, b) =>
					b.failed +
						b.greenGateAttempts +
						b.reviewRounds -
						(a.failed + a.greenGateAttempts + a.reviewRounds) ||
					b.dispatches - a.dispatches,
			);
	} catch (error) {
		warnings.push(
			`session evaluation: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	const filteredTrends = trendsReport.runs.filter((run) =>
		selectedSet.has(run.runId),
	);
	const measuredRuns = filteredTrends.filter(
		(run) => run.measurement === "measured",
	).length;
	const unmeasuredRuns = filteredTrends.length - measuredRuns;

	const seedSet = new Set<string>();
	for (const cluster of clusters) {
		seedSet.add(cluster.seedCommand);
	}
	if (clusters.length > 0) {
		seedSet.add("/delivery improve status");
	}
	const seedCommands = [...seedSet];

	const summary: string[] = [];
	if (selectedRunIds.length === 0) {
		summary.push(
			"No run history found under .delivery/runs; nothing to aggregate yet.",
		);
	} else {
		summary.push(
			`Analyzed ${selectedRunIds.length} run(s) and ${allReports.length} papercut(s) strictly read-only.`,
		);
		if (clusters[0]) {
			summary.push(
				`Top friction cluster: ${clusters[0].scriptOrSkill} (${clusters[0].count} report(s) across ${clusters[0].affectedRuns.join(", ")}) — seed with \`${clusters[0].seedCommand}\`.`,
			);
		}
		summary.push(
			`Measured token runs: ${measuredRuns} of ${filteredTrends.length} (missing token counts are never fabricated).`,
		);
	}

	return {
		generatedAt: now.toISOString(),
		runsAnalyzed: selectedRunIds.length,
		totalPapercuts: allReports.length,
		clusters,
		stageHotspots,
		spendSummaries,
		costTrends: {
			measuredRuns,
			unmeasuredRuns,
			averages: trendsReport.averages,
			trends: trendsReport.trends,
		},
		seedCommands,
		summary,
		warnings,
	};
}

export function formatImprovementDigest(digest: ImprovementDigest): string {
	const lines: string[] = [
		`# Delivery Health & Improvement Digest (${digest.generatedAt})`,
		"",
		...digest.summary.map((line) => `- ${line}`),
	];
	if (digest.clusters.length > 0) {
		lines.push("", "## Top recurring friction clusters", "");
		for (const cluster of digest.clusters) {
			lines.push(
				`- ${cluster.scriptOrSkill}: ${cluster.count} report(s) across ${cluster.affectedRuns.join(", ")} -> ${cluster.seedCommand}`,
			);
		}
	}
	if (digest.spendSummaries.length > 0) {
		lines.push("", "## Recorded spend summaries", "");
		for (const spend of digest.spendSummaries) {
			lines.push(
				`- ${spend.runId}: ${spend.spent} / ${spend.ceiling} ${spend.unit} (${spend.source})`,
			);
		}
	}
	return `${lines.join("\n")}\n`;
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	let repoRoot: string | undefined;
	let limit: number | undefined;
	let asJson = false;
	let invalid = false;

	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as string;
		if (arg === "--json") {
			asJson = true;
		} else if (arg === "--limit") {
			const next = args[++i];
			if (!next || !/^[1-9]\d*$/.test(next)) {
				invalid = true;
				break;
			}
			limit = Number.parseInt(next, 10);
		} else if (arg.startsWith("--")) {
			invalid = true;
			break;
		} else if (repoRoot === undefined) {
			repoRoot = resolve(arg);
		} else {
			invalid = true;
			break;
		}
	}

	if (invalid || !repoRoot) {
		console.error(`usage: ${IMPROVEMENT_DIGEST_INVOCATION}`);
		process.exit(2);
	}

	try {
		const digest = await buildImprovementDigest({ repoRoot, limit });
		if (asJson) {
			console.log(JSON.stringify(digest, null, 2));
		} else {
			process.stdout.write(formatImprovementDigest(digest));
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
