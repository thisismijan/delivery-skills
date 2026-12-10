import { randomUUID } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sanitizeHumanText } from "./human-text";
import { loadRunObservations } from "./record-routing";
import type { SkippedDispatch } from "./record-skip";
import type { RoutingObservation } from "./routing-observation";
import { tierRelation } from "./routing-report";
import { SafePathSegment } from "./task-profile";

export interface RunRoutingScorecard {
	runId: string;
	taskCount: number;
	workersAvoided: {
		count: number;
		byWorker: Record<string, number>;
	};
	actual: {
		gatesPassed: number;
		gatesFailed: number;
		repairs: number;
		escalations: number;
		wallTimeMs: number | null;
		costUsd: number | null;
		inputTokens: number | null;
		outputTokens: number | null;
		inputChars: number | null;
		outputChars: number | null;
	};
	shadow: {
		cheaper: number;
		sameTier: number;
		stronger: number;
		floorRaised: number;
		qualityStatus: "not-evaluated";
	};
}

function sumOptional(
	observations: RoutingObservation[],
	read: (item: RoutingObservation) => number | undefined,
): number | null {
	const values = observations
		.map(read)
		.filter((value): value is number => value !== undefined);
	return values.length === 0
		? null
		: values.reduce((sum, value) => sum + value, 0);
}

function countWorkers(skips: SkippedDispatch[]): Record<string, number> {
	const byWorker: Record<string, number> = {};
	for (const skip of skips) {
		byWorker[skip.worker] = (byWorker[skip.worker] ?? 0) + 1;
	}
	return byWorker;
}

function formatAvoidedWorkers(scorecard: RunRoutingScorecard): string {
	const { count, byWorker } = scorecard.workersAvoided;
	if (count === 0) {
		return "Workers avoided: none. Token savings are not estimated.";
	}
	const parts = Object.entries(byWorker)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([worker, total]) => (total === 1 ? worker : `${total} ${worker}`));
	return `Workers avoided: ${count} (${parts.join(", ")}). Token savings are not estimated.`;
}

export function buildRunRoutingScorecard(
	observations: RoutingObservation[],
	runId: string,
	skips: SkippedDispatch[] = [],
): RunRoutingScorecard {
	const safeRunId = SafePathSegment.parse(runId);
	const run = observations.filter((item) => item.runId === safeRunId);
	const runSkips = skips.filter((item) => item.runId === safeRunId);
	if (run.length === 0 && runSkips.length === 0) {
		throw new Error(`no routing observations found for run ${safeRunId}`);
	}
	const relations = run.map((item) =>
		tierRelation(item.currentTier, item.shadowTier),
	);
	return {
		runId: safeRunId,
		taskCount: run.length,
		workersAvoided: {
			count: runSkips.length,
			byWorker: countWorkers(runSkips),
		},
		actual: {
			gatesPassed: run.filter((item) => item.currentOutcome.gatesPassed).length,
			gatesFailed: run.filter((item) => !item.currentOutcome.gatesPassed)
				.length,
			repairs: run.reduce((sum, item) => sum + item.currentOutcome.repairs, 0),
			escalations: run.reduce(
				(sum, item) => sum + item.currentOutcome.escalations,
				0,
			),
			wallTimeMs: sumOptional(run, (item) => item.context.usage.wallTimeMs),
			costUsd: sumOptional(run, (item) => item.context.usage.costUsd),
			inputTokens: sumOptional(run, (item) => item.context.usage.inputTokens),
			outputTokens: sumOptional(run, (item) => item.context.usage.outputTokens),
			inputChars: sumOptional(run, (item) => item.context.usage.inputChars),
			outputChars: sumOptional(run, (item) => item.context.usage.outputChars),
		},
		shadow: {
			cheaper: relations.filter((relation) => relation === "cheaper").length,
			sameTier: relations.filter((relation) => relation === "same").length,
			stronger: relations.filter((relation) => relation === "stronger").length,
			floorRaised: run.filter((item) => item.floorApplied).length,
			qualityStatus: "not-evaluated",
		},
	};
}

function displayOptional(value: number | null, suffix = ""): string {
	return value === null ? "not available" : `${value}${suffix}`;
}

export function formatRunRoutingScorecard(
	scorecard: RunRoutingScorecard,
): string {
	return sanitizeHumanText(
		[
			`# Routing scorecard for ${scorecard.runId}`,
			`Actual work: ${scorecard.taskCount} tasks; ${scorecard.actual.gatesPassed} passed gates; ${scorecard.actual.gatesFailed} failed gates; ${scorecard.actual.repairs} repairs; ${scorecard.actual.escalations} escalations.`,
			formatAvoidedWorkers(scorecard),
			`Measured usage: ${displayOptional(scorecard.actual.wallTimeMs, " ms")} wall time; ${displayOptional(scorecard.actual.costUsd, " USD")} cost; ${displayOptional(scorecard.actual.inputTokens)} input tokens; ${displayOptional(scorecard.actual.outputTokens)} output tokens; ${displayOptional(scorecard.actual.inputChars)} input characters; ${displayOptional(scorecard.actual.outputChars)} output characters.`,
			`Shadow routing: ${scorecard.shadow.cheaper} cheaper, ${scorecard.shadow.sameTier} same capability, ${scorecard.shadow.stronger} stronger; ${scorecard.shadow.floorRaised} recommendations raised by a safety floor.`,
			"Shadow quality and savings are not evaluated by this scorecard because the shadow model did not run. Use a paired benchmark before promoting a cheaper model.",
		].join("\n\n"),
	);
}

// The temp name must not end in .json so run-observation loaders skip it.
async function writeFileAtomic(
	dir: string,
	targetPath: string,
	contents: string,
): Promise<void> {
	const tempPath = join(dir, `.scorecard.${process.pid}.${randomUUID()}.tmp`);
	try {
		await writeFile(tempPath, contents, { encoding: "utf8", flag: "wx" });
		await rename(tempPath, targetPath);
	} catch (error) {
		await unlink(tempPath).catch(() => {});
		throw error;
	}
}

export async function writeRunRoutingScorecard(
	root: string,
	runId: string,
	observations: RoutingObservation[],
	skips: SkippedDispatch[],
): Promise<{
	scorecard: RunRoutingScorecard;
	jsonPath: string;
	markdownPath: string;
}> {
	const scorecard = buildRunRoutingScorecard(observations, runId, skips);
	const runRoot = join(root, scorecard.runId);
	const jsonPath = join(runRoot, "scorecard.json");
	const markdownPath = join(runRoot, "scorecard.md");
	await mkdir(runRoot, { recursive: true });
	await writeFileAtomic(
		runRoot,
		jsonPath,
		`${JSON.stringify(scorecard, null, 2)}\n`,
	);
	await writeFileAtomic(
		runRoot,
		markdownPath,
		`${formatRunRoutingScorecard(scorecard)}\n`,
	);
	return { scorecard, jsonPath, markdownPath };
}

if (import.meta.main) {
	const [root, runId] = process.argv.slice(2);
	if (!root || !runId) {
		console.error("usage: routing-scorecard <routing-root> <run-id>");
		process.exit(2);
	}
	try {
		const { loadRunSkips } = await import("./record-skip");
		const { markdownPath } = await writeRunRoutingScorecard(
			root,
			runId,
			await loadRunObservations(root, runId),
			await loadRunSkips(root, runId),
		);
		console.log(JSON.stringify({ scorecard: markdownPath }));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
