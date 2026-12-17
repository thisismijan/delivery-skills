import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import {
	evaluateSessions,
	formatSessionEvaluation,
} from "../lib/sessions/evaluate";
import {
	RawUsageInputSchema,
	SDLC_STAGES,
	SESSIONS_EVALUATE_INVOCATION,
	SESSIONS_FINISH_INVOCATION,
	SESSIONS_INSPECT_INVOCATION,
	SESSIONS_RECORD_INVOCATION,
	SESSIONS_START_INVOCATION,
	SdlcStageSchema,
	SessionDispatchStatusSchema,
	SessionFinishInputSchema,
	type SessionRecordInput,
	SessionRecordInputSchema,
	SessionStartInputSchema,
} from "../lib/sessions/schema";
import {
	finishSessionDispatch,
	formatSessionsReport,
	inspectSessions,
	recordSessionDispatch,
	startSessionDispatch,
} from "../lib/sessions/store";
import { helpText, isHelpRequest } from "./cli-help";
import { resolveStateRoot } from "./improvement-state";
import { resolveGitRepositoryRoot } from "./safe-git";
import { ModelTier as ModelTierSchema } from "./task-profile";

export * from "../lib/sessions/evaluate";
export * from "../lib/sessions/schema";
export * from "../lib/sessions/store";

function takeFlagValue(args: string[], flag: string): string | undefined {
	const index = args.indexOf(flag);
	if (index < 0) return undefined;
	const value = args[index + 1];
	if (!value || value.startsWith("--")) {
		throw new Error(`${flag} requires a value`);
	}
	args.splice(index, 2);
	return value;
}

function takeBoolFlag(args: string[], flag: string): boolean {
	const index = args.indexOf(flag);
	if (index < 0) return false;
	args.splice(index, 1);
	return true;
}

function parseNonNegInt(
	raw: string | undefined,
	flag: string,
): number | undefined {
	if (raw === undefined) return undefined;
	if (!/^\d+$/.test(raw)) {
		throw new Error(`${flag} must be a non-negative integer`);
	}
	return Number(raw);
}

function parseNonNegFloat(
	raw: string | undefined,
	flag: string,
): number | undefined {
	if (raw === undefined) return undefined;
	const value = Number(raw);
	if (!Number.isFinite(value) || value < 0) {
		throw new Error(`${flag} must be a non-negative number`);
	}
	return value;
}

function looksLikePath(value: string): boolean {
	return (
		value.includes("/") ||
		value.includes("\\") ||
		value === "." ||
		value === ".." ||
		value.startsWith(".") ||
		value.startsWith("~")
	);
}

function sessionsHelpText(): string {
	return helpText({
		usage: [
			SESSIONS_INSPECT_INVOCATION,
			SESSIONS_EVALUATE_INVOCATION,
			SESSIONS_START_INVOCATION,
			SESSIONS_FINISH_INVOCATION,
			SESSIONS_RECORD_INVOCATION,
		],
		inputs: {
			inspect: null,
			evaluate: null,
			start: SessionStartInputSchema,
			finish: SessionFinishInputSchema,
			record: SessionRecordInputSchema,
		},
		notes: [
			`SDLC stages: ${SDLC_STAGES.join(", ")}.`,
			"inspect and evaluate read local .delivery/ and .review/ artifacts only and never estimate missing tokens.",
		],
	});
}

async function loadUsageArg(
	usageFile: string | undefined,
	flags: {
		inputTokens?: number;
		outputTokens?: number;
		cachedInputTokens?: number;
		reasoningTokens?: number;
		costUsd?: number;
		wallTimeMs?: number;
	},
): Promise<z.infer<typeof RawUsageInputSchema> | undefined> {
	const fileUsage = usageFile
		? RawUsageInputSchema.parse(JSON.parse(await readFile(usageFile, "utf8")))
		: undefined;
	const hasFlagUsage =
		flags.inputTokens !== undefined ||
		flags.outputTokens !== undefined ||
		flags.cachedInputTokens !== undefined ||
		flags.reasoningTokens !== undefined ||
		flags.costUsd !== undefined;
	if (!fileUsage && !hasFlagUsage) return undefined;
	return {
		...fileUsage,
		...(flags.inputTokens !== undefined
			? { inputTokens: flags.inputTokens }
			: {}),
		...(flags.outputTokens !== undefined
			? { outputTokens: flags.outputTokens }
			: {}),
		...(flags.cachedInputTokens !== undefined
			? { cachedInputTokens: flags.cachedInputTokens }
			: {}),
		...(flags.reasoningTokens !== undefined
			? { reasoningTokens: flags.reasoningTokens }
			: {}),
		...(flags.costUsd !== undefined ? { costUsd: flags.costUsd } : {}),
		...(flags.wallTimeMs !== undefined ? { wallTimeMs: flags.wallTimeMs } : {}),
	};
}

export async function runSessionsCli(
	argv: readonly string[],
	options: {
		cwd?: string;
		env?: Record<string, string | undefined>;
		factoryRoot?: string;
		now?: () => Date;
	} = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	const env = options.env ?? process.env;
	if (isHelpRequest(argv)) {
		return { exitCode: 0, stdout: `${sessionsHelpText()}\n`, stderr: "" };
	}

	const rawArgs = [...argv];
	const knownCommands = new Set([
		"inspect",
		"evaluate",
		"start",
		"finish",
		"record",
	]);
	const first = rawArgs[0];
	const command =
		first && knownCommands.has(first) ? rawArgs.shift() : "inspect";

	try {
		if (command === "inspect" || command === "evaluate") {
			const usageLine =
				command === "evaluate"
					? SESSIONS_EVALUATE_INVOCATION
					: SESSIONS_INSPECT_INVOCATION;
			const json = takeBoolFlag(rawArgs, "--json");
			const includeAllFlag = takeBoolFlag(rawArgs, "--all");
			const stageRaw = takeFlagValue(rawArgs, "--stage");
			const runFlag = takeFlagValue(rawArgs, "--run");
			const repoFlag = takeFlagValue(rawArgs, "--repo");
			const unknownFlag = rawArgs.find((arg) => arg.startsWith("-"));
			if (unknownFlag) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `unknown flag '${unknownFlag}'\nusage: ${usageLine}\n`,
				};
			}
			if (rawArgs.length > 2) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `usage: ${usageLine}\n`,
				};
			}
			const stage = stageRaw ? SdlcStageSchema.parse(stageRaw) : undefined;
			let repoRoot: string;
			let target: string | undefined = runFlag;
			let includeAll = command === "evaluate" ? true : includeAllFlag;

			if (repoFlag) {
				repoRoot = repoFlag;
				if (rawArgs[0]) target = target ?? rawArgs[0];
			} else if (rawArgs.length === 0) {
				repoRoot = resolveGitRepositoryRoot(options.cwd);
			} else if (rawArgs.length === 2) {
				repoRoot = rawArgs[0] as string;
				target = target ?? rawArgs[1];
			} else {
				const only = rawArgs[0] as string;
				if (only === "all" && !existsSync(only)) {
					repoRoot = resolveGitRepositoryRoot(options.cwd);
					includeAll = true;
				} else if (existsSync(only) && statSync(only).isDirectory()) {
					repoRoot = only;
				} else if (looksLikePath(only)) {
					return {
						exitCode: 1,
						stdout: "",
						stderr: `repository root does not exist: ${only}\n`,
					};
				} else {
					repoRoot = resolveGitRepositoryRoot(options.cwd);
					target = target ?? only;
				}
			}

			if (target === "all") {
				target = undefined;
				includeAll = true;
			}

			if (command === "evaluate") {
				const report = await evaluateSessions(repoRoot, {
					target,
					stage,
					includeAll,
					env,
					now: options.now,
				});
				const output = json
					? JSON.stringify(report, null, 2)
					: formatSessionEvaluation(report);
				return { exitCode: 0, stdout: `${output}\n`, stderr: "" };
			}

			const report = await inspectSessions({
				repoRoot,
				target,
				stage,
				includeAll,
				env,
				now: options.now?.() ?? new Date(),
			});
			const output = json
				? JSON.stringify(report, null, 2)
				: formatSessionsReport(report);
			return { exitCode: 0, stdout: `${output}\n`, stderr: "" };
		}

		if (command === "start") {
			const stage = takeFlagValue(rawArgs, "--stage");
			const subagent = takeFlagValue(rawArgs, "--subagent");
			const model = takeFlagValue(rawArgs, "--model");
			const tier = takeFlagValue(rawArgs, "--tier");
			const key = takeFlagValue(rawArgs, "--key");
			const id = takeFlagValue(rawArgs, "--id");
			const sessionId = takeFlagValue(rawArgs, "--session");
			const host = takeFlagValue(rawArgs, "--host");
			const manifestPath = takeFlagValue(rawArgs, "--manifest");
			const taskId = takeFlagValue(rawArgs, "--task-id");
			const note = takeFlagValue(rawArgs, "--note");
			const unknownFlag = rawArgs.find((arg) => arg.startsWith("-"));
			if (unknownFlag) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `unknown flag '${unknownFlag}'\nusage: ${SESSIONS_START_INVOCATION}\n`,
				};
			}
			const [repoRoot, runId] = rawArgs;
			if (
				!repoRoot ||
				!runId ||
				rawArgs.length !== 2 ||
				!stage ||
				!subagent ||
				!model
			) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `usage: ${SESSIONS_START_INVOCATION}\n`,
				};
			}
			const stateRoot = resolveStateRoot(env, repoRoot);
			const result = await startSessionDispatch(
				stateRoot,
				runId,
				{
					stage: SdlcStageSchema.parse(stage),
					subagent,
					model,
					...(tier !== undefined ? { tier: ModelTierSchema.parse(tier) } : {}),
					...(key !== undefined ? { key } : {}),
					...(id !== undefined ? { id } : {}),
					...(sessionId !== undefined ? { sessionId } : {}),
					...(host !== undefined ? { host } : {}),
					...(taskId !== undefined ? { taskId } : {}),
					...(note !== undefined ? { note } : {}),
				},
				{
					factoryRoot: options.factoryRoot,
					manifestPath,
					env,
					now: options.now,
					repoRoot,
				},
			);
			return {
				exitCode: 0,
				stdout: `${JSON.stringify({ id: result.record.id, path: result.path, startedAt: result.record.startedAt })}\n`,
				stderr: "",
			};
		}

		if (command === "finish") {
			const status = takeFlagValue(rawArgs, "--status");
			const usageFile = takeFlagValue(rawArgs, "--usage");
			const fromHost = takeBoolFlag(rawArgs, "--from-host");
			const host = takeFlagValue(rawArgs, "--host");
			const sessionId = takeFlagValue(rawArgs, "--session");
			const manifestPath = takeFlagValue(rawArgs, "--manifest");
			const inputTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--input-tokens"),
				"--input-tokens",
			);
			const outputTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--output-tokens"),
				"--output-tokens",
			);
			const cachedInputTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--cached-input-tokens"),
				"--cached-input-tokens",
			);
			const reasoningTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--reasoning-tokens"),
				"--reasoning-tokens",
			);
			const costUsd = parseNonNegFloat(
				takeFlagValue(rawArgs, "--cost-usd"),
				"--cost-usd",
			);
			const wallTimeMs = parseNonNegInt(
				takeFlagValue(rawArgs, "--wall-time-ms"),
				"--wall-time-ms",
			);
			const note = takeFlagValue(rawArgs, "--note");
			const unknownFlag = rawArgs.find((arg) => arg.startsWith("-"));
			if (unknownFlag) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `unknown flag '${unknownFlag}'\nusage: ${SESSIONS_FINISH_INVOCATION}\n`,
				};
			}
			const [repoRoot, runId, dispatchId] = rawArgs;
			if (!repoRoot || !runId || !dispatchId || rawArgs.length !== 3) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `usage: ${SESSIONS_FINISH_INVOCATION}\n`,
				};
			}
			const usage = await loadUsageArg(usageFile, {
				inputTokens,
				outputTokens,
				cachedInputTokens,
				reasoningTokens,
				costUsd,
				wallTimeMs,
			});
			const stateRoot = resolveStateRoot(env, repoRoot);
			const result = await finishSessionDispatch(
				stateRoot,
				runId,
				dispatchId,
				{
					...(status !== undefined
						? {
								status: z
									.enum(["completed", "failed", "stopped"])
									.parse(status),
							}
						: {}),
					...(wallTimeMs !== undefined ? { wallTimeMs } : {}),
					...(usage !== undefined ? { usage } : {}),
					...(note !== undefined ? { note } : {}),
				},
				{
					factoryRoot: options.factoryRoot,
					now: options.now,
					fromHost,
					repoRoot,
					host,
					sessionId,
					manifestPath,
					env,
				},
			);
			return {
				exitCode: 0,
				stdout: `${JSON.stringify({ id: result.record.id, status: result.record.status, path: result.path, endedAt: result.record.endedAt })}\n`,
				stderr: "",
			};
		}

		if (command === "record") {
			const stage = takeFlagValue(rawArgs, "--stage");
			const subagent = takeFlagValue(rawArgs, "--subagent");
			const model = takeFlagValue(rawArgs, "--model");
			const tier = takeFlagValue(rawArgs, "--tier");
			const key = takeFlagValue(rawArgs, "--key");
			const id = takeFlagValue(rawArgs, "--id");
			const sessionId = takeFlagValue(rawArgs, "--session");
			const host = takeFlagValue(rawArgs, "--host");
			const manifestPath = takeFlagValue(rawArgs, "--manifest");
			const taskId = takeFlagValue(rawArgs, "--task-id");
			const status = takeFlagValue(rawArgs, "--status");
			const usageFile = takeFlagValue(rawArgs, "--usage");
			const inputTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--input-tokens"),
				"--input-tokens",
			);
			const outputTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--output-tokens"),
				"--output-tokens",
			);
			const cachedInputTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--cached-input-tokens"),
				"--cached-input-tokens",
			);
			const reasoningTokens = parseNonNegInt(
				takeFlagValue(rawArgs, "--reasoning-tokens"),
				"--reasoning-tokens",
			);
			const costUsd = parseNonNegFloat(
				takeFlagValue(rawArgs, "--cost-usd"),
				"--cost-usd",
			);
			const wallTimeMs = parseNonNegInt(
				takeFlagValue(rawArgs, "--wall-time-ms"),
				"--wall-time-ms",
			);
			const note = takeFlagValue(rawArgs, "--note");
			const unknownFlag = rawArgs.find((arg) => arg.startsWith("-"));
			if (unknownFlag) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `unknown flag '${unknownFlag}'\nusage: ${SESSIONS_RECORD_INVOCATION}\n`,
				};
			}
			const [repoRoot, runId, recordFile] = rawArgs;
			if (!repoRoot || !runId) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `usage: ${SESSIONS_RECORD_INVOCATION}\n`,
				};
			}
			const stateRoot = resolveStateRoot(env, repoRoot);
			let input: SessionRecordInput;
			if (recordFile) {
				if (rawArgs.length !== 3) {
					return {
						exitCode: 2,
						stdout: "",
						stderr: `usage: ${SESSIONS_RECORD_INVOCATION}\n`,
					};
				}
				input = SessionRecordInputSchema.parse(
					JSON.parse(await readFile(recordFile, "utf8")),
				);
			} else {
				if (!stage || !subagent || !model || rawArgs.length !== 2) {
					return {
						exitCode: 2,
						stdout: "",
						stderr: `usage: ${SESSIONS_RECORD_INVOCATION}\n`,
					};
				}
				const usage = await loadUsageArg(usageFile, {
					inputTokens,
					outputTokens,
					cachedInputTokens,
					reasoningTokens,
					costUsd,
					wallTimeMs,
				});
				input = SessionRecordInputSchema.parse({
					stage: SdlcStageSchema.parse(stage),
					subagent,
					model,
					...(tier !== undefined ? { tier: ModelTierSchema.parse(tier) } : {}),
					...(key !== undefined ? { key } : {}),
					...(id !== undefined ? { id } : {}),
					...(sessionId !== undefined ? { sessionId } : {}),
					...(host !== undefined ? { host } : {}),
					...(taskId !== undefined ? { taskId } : {}),
					...(status !== undefined
						? { status: SessionDispatchStatusSchema.parse(status) }
						: {}),
					...(wallTimeMs !== undefined ? { wallTimeMs } : {}),
					...(usage !== undefined ? { usage } : {}),
					...(note !== undefined ? { note } : {}),
				});
			}
			const result = await recordSessionDispatch(stateRoot, runId, input, {
				factoryRoot: options.factoryRoot,
				manifestPath,
				env,
				now: options.now,
			});
			return {
				exitCode: 0,
				stdout: `${JSON.stringify({ id: result.record.id, status: result.record.status, path: result.path })}\n`,
				stderr: "",
			};
		}

		return {
			exitCode: 2,
			stdout: "",
			stderr: `usage: ${SESSIONS_INSPECT_INVOCATION}\n`,
		};
	} catch (error) {
		return {
			exitCode: 1,
			stdout: "",
			stderr: `${error instanceof Error ? error.message : String(error)}\n`,
		};
	}
}

if (import.meta.main) {
	const result = await runSessionsCli(process.argv.slice(2));
	if (result.stdout) process.stdout.write(result.stdout);
	if (result.stderr) process.stderr.write(result.stderr);
	process.exit(result.exitCode);
}
