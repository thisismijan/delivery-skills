import type { Dirent } from "node:fs";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
	CurrentOutcome,
	type RoutingObservation,
	UNAVAILABLE_USAGE,
	type Usage,
	Usage as UsageSchema,
	parseRoutingObservation,
} from "./routing-observation";
import { shadowRoute } from "./shadow-route";
import type { LiveModel as LiveModelName } from "./task-profile";
import {
	LiveModel,
	SAFE_PATH_SEGMENT,
	SafePathSegment,
	type TaskProfileInput,
	TaskProfileInput as TaskProfileInputSchema,
} from "./task-profile";

export function routingRoot(repoRoot: string): string {
	return join(repoRoot, ".delivery", "routing");
}

export function observationPath(
	root: string,
	runId: string,
	taskId: string,
): string {
	if (!SAFE_PATH_SEGMENT.test(runId) || !SAFE_PATH_SEGMENT.test(taskId)) {
		throw new Error("run id and task id must be simple file-safe names");
	}
	return join(root, runId, `${taskId}.json`);
}

export function buildObservation(input: {
	runId: string;
	profile: TaskProfileInput;
	currentModel: LiveModelName;
	outcome: CurrentOutcome;
	usage?: Usage;
	source?: RoutingObservation["source"];
	recordedAt?: string;
	controllerModel?: string;
	currentModelId?: string;
}): RoutingObservation {
	const profile = TaskProfileInputSchema.parse(input.profile);
	const outcome = CurrentOutcome.parse(input.outcome);
	const decision = shadowRoute(profile, input.currentModel);
	return parseRoutingObservation({
		...decision,
		version: 1,
		runId: input.runId,
		recordedAt: input.recordedAt ?? new Date().toISOString(),
		source: input.source ?? "live",
		...(input.currentModelId ? { currentModelId: input.currentModelId } : {}),
		controller: {
			kind: input.controllerModel ? "frontier-readonly" : "opus-readonly",
			agent: "task-profile-controller",
			...(input.controllerModel ? { model: input.controllerModel } : {}),
		},
		context: {
			size: profile.contextSize,
			usage: input.usage ?? UNAVAILABLE_USAGE,
		},
		currentOutcome: outcome,
	});
}

export async function persistObservation(
	root: string,
	observation: RoutingObservation,
): Promise<string> {
	const parsed = parseRoutingObservation(observation);
	CurrentOutcome.parse(parsed.currentOutcome);
	const path = observationPath(root, parsed.runId, parsed.profile.taskId);
	await mkdir(join(root, parsed.runId), { recursive: true });
	await Bun.write(path, `${JSON.stringify(parsed, null, 2)}\n`);
	return path;
}

export async function loadRunObservations(
	root: string,
	runId: string,
): Promise<RoutingObservation[]> {
	const safeRunId = SafePathSegment.parse(runId);
	const runPath = join(root, safeRunId);
	let files: Dirent[];
	try {
		files = await readdir(runPath, { withFileTypes: true });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	const found: RoutingObservation[] = [];
	for (const file of files) {
		if (
			!file.isFile() ||
			!file.name.endsWith(".json") ||
			file.name === "report.json" ||
			file.name === "scorecard.json"
		)
			continue;
		const taskId = file.name.slice(0, -".json".length);
		if (!SAFE_PATH_SEGMENT.test(taskId)) {
			throw new Error(`unsafe routing observation file: ${file.name}`);
		}
		const raw = JSON.parse(
			await readFile(join(runPath, file.name), "utf8"),
		) as unknown;
		const parsed = parseRoutingObservation(raw);
		if (parsed.runId !== safeRunId || parsed.profile.taskId !== taskId) {
			throw new Error(
				`routing observation identity does not match its path: ${file.name}`,
			);
		}
		found.push(parsed);
	}
	return found;
}

export async function loadObservations(
	root: string,
): Promise<RoutingObservation[]> {
	const runs = await readdir(root, { withFileTypes: true }).catch(() => []);
	const found: RoutingObservation[] = [];
	for (const run of runs) {
		if (!run.isDirectory() || run.name === "corpus") continue;
		if (!SAFE_PATH_SEGMENT.test(run.name)) {
			throw new Error(`unsafe routing run directory: ${run.name}`);
		}
		found.push(...(await loadRunObservations(root, run.name)));
	}
	return found.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
}

if (import.meta.main) {
	const [
		command,
		root,
		runId,
		profileFile,
		modelArg,
		outcomeFile,
		usageFile,
		controllerModel,
		currentModelId,
	] = process.argv.slice(2);
	if (
		command !== "persist" ||
		!root ||
		!runId ||
		!profileFile ||
		!modelArg ||
		!outcomeFile
	) {
		console.error(
			"usage: record-routing persist <routing-root> <run-id> <profile.json> <sonnet|opus> <outcome.json> [usage.json] [controller-model] [current-model-id]",
		);
		process.exit(2);
	}
	try {
		const profile = TaskProfileInputSchema.parse(
			await Bun.file(profileFile).json(),
		);
		const currentModel = LiveModel.parse(modelArg);
		const outcome = CurrentOutcome.parse(await Bun.file(outcomeFile).json());
		const usage = usageFile
			? UsageSchema.parse(await Bun.file(usageFile).json())
			: UNAVAILABLE_USAGE;
		const observation = buildObservation({
			runId,
			profile,
			currentModel,
			outcome,
			usage,
			controllerModel,
			currentModelId,
		});
		const path = await persistObservation(root, observation);
		console.log(JSON.stringify({ path, shadowTier: observation.shadowTier }));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
