import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
} from "node:path";
import { z } from "zod";
import { checkBarGuard } from "./bar-guard";
import { loadConfig } from "./config";
import { gitDiff, scanDiff } from "./diff-scan";
import { formatDoctorReport, formatDoctorVerdict, runDoctor } from "./doctor";
import {
	FORGE_OPERATIONS,
	type ForgeOperation,
	planForgeOperation,
	runForgeOperation,
} from "./forge-provider";
import { resolveStateRoot } from "./improvement-state";
import { DeliveryLevel } from "./levels";
import { scrubCommandOutput } from "./output-scrub";
import {
	measureReviewablePatch,
	planReadinessFanout,
	planReviewFanout,
} from "./review-fanout";
import {
	MUTATING_STAGES,
	READ_ONLY_STAGES,
	type RuntimeManifest,
	loadRuntimeManifest,
} from "./runtime-manifest";
import { resolveGitRepositoryRoot } from "./safe-git";
import {
	RawUsageInputSchema,
	SdlcStageSchema,
	finishSessionDispatch,
	inspectSessions,
	startSessionDispatch,
} from "./sessions";
import { canStartStage } from "./stage-gating";
import { evaluateStepGate } from "./step-gate";
import { ModelTier, SafePathSegment } from "./task-profile";
import { GateCommand, evaluateGate, runTestGate } from "./test-gate";
import {
	planWorkItemOperation,
	runWorkItemOperation,
} from "./work-item-provider";
import { loadZones, zonesRoot } from "./zone-map";

export const MCP_PROTOCOL_VERSION = "2024-11-05";
export const DELIVERY_MCP_INVOCATION =
	"delivery mcp [--repo <root>] [--manifest <runtime-manifest.json>]";

const DEFAULT_MAX_OUTPUT_CHARS = 32_768;

export const CURATED_MCP_TOOL_NAMES = [
	"delivery_doctor",
	"delivery_step",
	"delivery_test_gate",
	"delivery_diff_scan",
	"delivery_forge_op",
	"delivery_work_item_op",
	"delivery_sessions",
] as const;

export type CuratedMcpToolName = (typeof CURATED_MCP_TOOL_NAMES)[number];

const FORGE_MUTATION_OPERATIONS = new Set<ForgeOperation>([
	"create",
	"set-draft",
	"note",
	"reply",
	"land",
	"retry",
]);

const FORBIDDEN_FORGE_OPERATIONS = new Set([
	"merge",
	"close",
	"delete",
	"approve",
	"resolve",
	"resolve-thread",
	"reopen",
	"unapprove",
]);

export const MCP_WORK_ITEM_OPERATIONS = [
	"list",
	"read",
	"create",
	"link",
	"note",
] as const;
export type McpWorkItemOperation = (typeof MCP_WORK_ITEM_OPERATIONS)[number];

const WORK_ITEM_MUTATION_OPERATIONS = new Set<McpWorkItemOperation>([
	"create",
	"link",
	"note",
]);

const FORBIDDEN_WORK_ITEM_OPERATIONS = new Set([
	"delete",
	"close",
	"cancel",
	"reopen",
	"transition",
	"archive",
]);

const SHELL_EXECUTABLES = new Set([
	"sh",
	"bash",
	"zsh",
	"dash",
	"fish",
	"ksh",
	"csh",
	"tcsh",
	"cmd",
	"cmd.exe",
	"powershell",
	"pwsh",
]);

const SHELL_COMMAND_FLAGS = new Set([
	"-c",
	"-lc",
	"-ic",
	"/c",
	"/k",
	"-command",
	"--command",
]);

export interface JsonRpcResponse {
	jsonrpc: "2.0";
	id: string | number | null;
	result?: unknown;
	error?: {
		code: number;
		message: string;
		data?: unknown;
	};
}

export interface McpServerContext {
	factoryRoot: string;
	cwd: string;
	manifestPath: string;
	env: NodeJS.ProcessEnv;
	maxOutputChars?: number;
}

interface McpToolDefinition {
	name: CuratedMcpToolName;
	description: string;
	inputSchema: Record<string, unknown>;
}

const DoctorArgsSchema = z
	.object({
		repoRoot: z.string().min(1).optional(),
		onlyUnresolved: z.boolean().optional(),
	})
	.strict();

const StepArgsSchema = z
	.object({
		stage: z.string().trim().min(1),
		repoRoot: z.string().min(1).optional(),
		manifestPath: z.string().min(1).optional(),
		runId: z.string().min(1).optional(),
		ticketKey: z.string().min(1).optional(),
		contractPath: z.string().min(1).optional(),
		level: DeliveryLevel.optional(),
		args: z.string().optional(),
		status: z.string().optional(),
		contextPath: z.string().min(1).optional(),
		host: z.string().min(1).optional(),
		preferFamily: z.string().min(1).optional(),
		startSession: z.boolean().optional(),
		subagent: z.string().min(1).optional(),
		tier: ModelTier.optional(),
		dispatchId: z.string().min(1).optional(),
		sessionId: z.string().min(1).optional(),
		note: z.string().min(1).optional(),
		approved: z.literal(true).optional(),
	})
	.strict();

const TestGateArgsSchema = z
	.object({
		gate: z.enum(["red", "green"]),
		argv: z.array(z.string().min(1)).min(1),
		expectedTestPaths: z.array(z.string().min(1)).min(1),
		cwd: z.string().min(1).optional(),
		repoRoot: z.string().min(1).optional(),
		manifestPath: z.string().min(1).optional(),
		timeoutMs: z
			.number()
			.int()
			.positive()
			.max(30 * 60_000)
			.optional(),
		outPath: z.string().min(1).optional(),
	})
	.strict();

const DiffScanArgsSchema = z
	.object({
		repoRoot: z.string().min(1).optional(),
		base: z.string().min(1).optional(),
		head: z.string().min(1).optional(),
		diff: z.string().optional(),
		changeDir: z.string().min(1).optional(),
		level: DeliveryLevel.optional(),
	})
	.strict()
	.superRefine((value, ctx) => {
		const hasDiff = value.diff !== undefined;
		const hasRange = value.base !== undefined || value.head !== undefined;
		if (!hasDiff && !hasRange) {
			ctx.addIssue({
				code: "custom",
				message: "provide either 'diff' or both 'base' and 'head'",
			});
		}
		if (hasRange && (!value.base || !value.head)) {
			ctx.addIssue({
				code: "custom",
				message: "both 'base' and 'head' are required when scanning git refs",
			});
		}
		if (value.base?.startsWith("-")) {
			ctx.addIssue({
				code: "custom",
				path: ["base"],
				message: "base revision must not start with '-'",
			});
		}
		if (value.head?.startsWith("-")) {
			ctx.addIssue({
				code: "custom",
				path: ["head"],
				message: "head revision must not start with '-'",
			});
		}
		if (value.changeDir !== undefined && (!value.base || !value.head)) {
			ctx.addIssue({
				code: "custom",
				path: ["changeDir"],
				message: "changeDir bar-guard check requires both 'base' and 'head'",
			});
		}
	});

const ForgeOpEnvelopeSchema = z
	.object({
		operation: z.string().trim().min(1),
		input: z.record(z.string(), z.unknown()).default({}),
		repoRoot: z.string().min(1).optional(),
		manifestPath: z.string().min(1).optional(),
		mode: z.enum(["run", "plan"]).default("run"),
	})
	.strict();

const WorkItemOpEnvelopeSchema = z
	.object({
		operation: z.string().trim().min(1),
		input: z.record(z.string(), z.unknown()).default({}),
		repoRoot: z.string().min(1).optional(),
		manifestPath: z.string().min(1).optional(),
		mode: z.enum(["run", "plan"]).default("run"),
	})
	.strict();

const SessionsInspectSchema = z
	.object({
		action: z.literal("inspect"),
		repoRoot: z.string().min(1).optional(),
		target: z.string().min(1).optional(),
		stage: SdlcStageSchema.optional(),
		includeAll: z.boolean().optional(),
	})
	.strict();

const SessionsStartSchema = z
	.object({
		action: z.literal("start"),
		approved: z.literal(true).optional(),
		repoRoot: z.string().min(1).optional(),
		manifestPath: z.string().min(1).optional(),
		runId: SafePathSegment,
		stage: SdlcStageSchema,
		subagent: z.string().trim().min(1),
		model: z.string().trim().min(1),
		tier: ModelTier.optional(),
		key: z.string().trim().min(1).optional(),
		id: SafePathSegment.optional(),
		sessionId: z.string().trim().min(1).optional(),
		host: z.string().trim().min(1).optional(),
		taskId: SafePathSegment.optional(),
		note: z.string().trim().min(1).optional(),
	})
	.strict();

const SessionsFinishSchema = z
	.object({
		action: z.literal("finish"),
		approved: z.literal(true).optional(),
		repoRoot: z.string().min(1).optional(),
		manifestPath: z.string().min(1).optional(),
		runId: SafePathSegment,
		dispatchId: SafePathSegment,
		status: z.enum(["completed", "failed", "stopped"]).optional(),
		wallTimeMs: z.number().int().nonnegative().optional(),
		usage: RawUsageInputSchema.optional(),
		fromHost: z.boolean().optional(),
		host: z.string().trim().min(1).optional(),
		sessionId: z.string().trim().min(1).optional(),
		note: z.string().trim().min(1).optional(),
	})
	.strict();

const SessionsArgsSchema = z.discriminatedUnion("action", [
	SessionsInspectSchema,
	SessionsStartSchema,
	SessionsFinishSchema,
]);

const CURATED_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
	{
		name: "delivery_doctor",
		description:
			"Run read-only readiness diagnostics for the installed delivery runtime and target repository.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				repoRoot: {
					type: "string",
					description: "Optional target git repository root path.",
				},
				onlyUnresolved: {
					type: "boolean",
					description: "When true, include only unresolved checks in text.",
				},
			},
		},
	},
	{
		name: "delivery_step",
		description:
			"Run the atomic fail-closed stage-entry gate (preflight, contract, level, budget, models, optional session start).",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			required: ["stage"],
			properties: {
				stage: {
					type: "string",
					description: "Delivery stage name (e.g. draft, execute, review).",
				},
				repoRoot: { type: "string" },
				manifestPath: { type: "string" },
				runId: { type: "string" },
				ticketKey: { type: "string" },
				contractPath: { type: "string" },
				level: { type: "string", enum: ["min", "standard", "max"] },
				args: { type: "string" },
				status: { type: "string" },
				contextPath: { type: "string" },
				host: { type: "string" },
				preferFamily: { type: "string" },
				startSession: { type: "boolean" },
				subagent: { type: "string" },
				tier: { type: "string", enum: ["fast", "standard", "frontier"] },
				dispatchId: { type: "string" },
				sessionId: { type: "string" },
				note: { type: "string" },
				approved: { type: "boolean", enum: [true] },
			},
		},
	},
	{
		name: "delivery_test_gate",
		description:
			"Run a red or green test gate using an explicit argv array (never a shell string) and evaluate expected test execution.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			required: ["gate", "argv", "expectedTestPaths"],
			properties: {
				gate: { type: "string", enum: ["red", "green"] },
				argv: {
					type: "array",
					minItems: 1,
					items: { type: "string", minLength: 1 },
					description: "Executable and arguments array; shell strings refused.",
				},
				expectedTestPaths: {
					type: "array",
					minItems: 1,
					items: { type: "string", minLength: 1 },
				},
				cwd: { type: "string" },
				repoRoot: { type: "string" },
				manifestPath: { type: "string" },
				timeoutMs: { type: "integer", minimum: 1, maximum: 1_800_000 },
				outPath: {
					type: "string",
					description:
						"Optional report output path inside <repoRoot>/.review/.",
				},
			},
		},
	},
	{
		name: "delivery_diff_scan",
		description:
			"Scan a unified diff or git base...head range for sensitive surfaces, one-way signals, lowered-bar hits, review fan-out, and optional bar-guard verification.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				repoRoot: { type: "string" },
				base: { type: "string" },
				head: { type: "string" },
				diff: { type: "string" },
				changeDir: {
					type: "string",
					description: "Optional OpenSpec change directory for bar-guard.",
				},
				level: { type: "string", enum: ["min", "standard", "max"] },
			},
		},
	},
	{
		name: "delivery_forge_op",
		description:
			"Run an allowlisted portable forge operation (read or gated mutation with approved: true and .review/ note-jail). Never exposes raw merge, close, delete, approve, or thread resolution.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			required: ["operation"],
			properties: {
				operation: {
					type: "string",
					enum: [...FORGE_OPERATIONS],
				},
				input: {
					type: "object",
					description: "Operation-specific input payload.",
				},
				repoRoot: { type: "string" },
				manifestPath: { type: "string" },
				mode: { type: "string", enum: ["run", "plan"] },
			},
		},
	},
	{
		name: "delivery_work_item_op",
		description:
			"Run an allowlisted portable work-item operation (list, read, create, link, note). Mutations require mutation.guard and approved: true. Never exposes delete, close, cancel, or status transition.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			required: ["operation"],
			properties: {
				operation: {
					type: "string",
					enum: [...MCP_WORK_ITEM_OPERATIONS],
				},
				input: {
					type: "object",
					description: "Operation-specific input payload.",
				},
				repoRoot: { type: "string" },
				manifestPath: { type: "string" },
				mode: { type: "string", enum: ["run", "plan"] },
			},
		},
	},
	{
		name: "delivery_sessions",
		description:
			"Inspect subagent sessions (read-only) or start/finish a session dispatch record (requires mutation.guard and approved: true).",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			required: ["action"],
			properties: {
				action: { type: "string", enum: ["inspect", "start", "finish"] },
				approved: { type: "boolean", enum: [true] },
				repoRoot: { type: "string" },
				manifestPath: { type: "string" },
				target: { type: "string" },
				includeAll: { type: "boolean" },
				runId: { type: "string" },
				dispatchId: { type: "string" },
				stage: { type: "string" },
				subagent: { type: "string" },
				model: { type: "string" },
				tier: { type: "string", enum: ["fast", "standard", "frontier"] },
				key: { type: "string" },
				id: { type: "string" },
				sessionId: { type: "string" },
				host: { type: "string" },
				taskId: { type: "string" },
				status: { type: "string", enum: ["completed", "failed", "stopped"] },
				wallTimeMs: { type: "integer", minimum: 0 },
				usage: { type: "object" },
				fromHost: { type: "boolean" },
				note: { type: "string" },
			},
		},
	},
];

function readServerVersion(factoryRoot: string): string {
	try {
		const pkg = JSON.parse(
			readFileSync(join(factoryRoot, "package.json"), "utf8"),
		) as { version?: string };
		return pkg.version ?? "0.1.0";
	} catch {
		return "0.1.0";
	}
}

function formatZodError(error: z.ZodError): string {
	return error.issues
		.map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`)
		.join("; ");
}

function resolveRepoRoot(
	explicitRepoRoot: string | undefined,
	fallbackCwd: string,
): string {
	if (explicitRepoRoot) return resolve(explicitRepoRoot);
	try {
		return resolveGitRepositoryRoot(fallbackCwd);
	} catch {
		return resolve(fallbackCwd);
	}
}

function assertSafeReviewOutputPath(repoRoot: string, rawPath: string): string {
	const repoReal = realpathSync(resolve(repoRoot));
	const reviewDir = join(repoReal, ".review");
	if (existsSync(reviewDir) && lstatSync(reviewDir).isSymbolicLink()) {
		throw new Error("refusing to write through a symlinked .review directory");
	}
	const resolvedTarget = isAbsolute(rawPath)
		? resolve(rawPath)
		: resolve(repoReal, rawPath);
	const rel = relative(reviewDir, resolvedTarget);
	if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
		throw new Error(
			"output path must stay strictly inside <repoRoot>/.review/",
		);
	}
	// Reject any existing symlink component on the path inside .review/
	const parts = rel.split(/[\\/]/).filter(Boolean);
	let cursor = reviewDir;
	for (const part of parts) {
		cursor = join(cursor, part);
		if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) {
			throw new Error("refusing to write through a symlink inside .review/");
		}
	}
	return resolvedTarget;
}

function writeAtomicInReview(
	repoRoot: string,
	rawPath: string,
	content: string,
): string {
	const target = assertSafeReviewOutputPath(repoRoot, rawPath);
	mkdirSync(dirname(target), { recursive: true });
	const reviewReal = realpathSync(
		join(realpathSync(resolve(repoRoot)), ".review"),
	);
	const parentReal = realpathSync(dirname(target));
	const relParent = relative(reviewReal, parentReal);
	if (relParent.startsWith("..") || isAbsolute(relParent)) {
		throw new Error("resolved output directory escaped <repoRoot>/.review/");
	}
	const tmp = `${target}.${process.pid}.tmp`;
	writeFileSync(tmp, content, "utf8");
	renameSync(tmp, target);
	return target;
}

function persistOversizedOutput(
	toolName: string,
	scrubbed: string,
	repoRoot: string | undefined,
): string | null {
	if (!repoRoot) return null;
	try {
		const digest = createHash("sha256")
			.update(scrubbed)
			.digest("hex")
			.slice(0, 12);
		const fileName = `${toolName}-${Date.now()}-${digest}.json`;
		const target = join(repoRoot, ".review", "mcp-outputs", fileName);
		return writeAtomicInReview(repoRoot, target, `${scrubbed}\n`);
	} catch {
		return null;
	}
}

function buildToolCallResult(
	payload: unknown,
	options: {
		toolName: string;
		repoRoot?: string;
		env: NodeJS.ProcessEnv;
		maxOutputChars: number;
		isError: boolean;
	},
): {
	content: Array<{ type: "text"; text: string }>;
	isError: boolean;
} {
	const serialized =
		typeof payload === "string" ? payload : JSON.stringify(payload);
	const scrubbed = scrubCommandOutput(serialized, options.env);
	if (scrubbed.length <= options.maxOutputChars) {
		return {
			content: [{ type: "text", text: scrubbed }],
			isError: options.isError,
		};
	}
	const artifactPath = persistOversizedOutput(
		options.toolName,
		scrubbed,
		options.repoRoot,
	);
	const previewLimit = Math.max(64, Math.floor(options.maxOutputChars / 2));
	const capped = JSON.stringify({
		truncated: true,
		tool: options.toolName,
		outputChars: scrubbed.length,
		artifactPath,
		preview: `${scrubbed.slice(0, previewLimit)}…`,
	});
	return {
		content: [{ type: "text", text: scrubCommandOutput(capped, options.env) }],
		isError: options.isError,
	};
}

function isShellWrapperArgv(argv: readonly string[]): boolean {
	const executable = argv[0];
	if (!executable) return false;
	const name = basename(executable).toLowerCase();
	if (!SHELL_EXECUTABLES.has(name)) return false;
	return argv
		.slice(1)
		.some((arg) => SHELL_COMMAND_FLAGS.has(arg.toLowerCase()));
}

async function enforceMutationGuard(options: {
	manifestPath: string;
	stage: string;
	args?: readonly string[];
}): Promise<
	| { ok: true; runtime: RuntimeManifest }
	| { ok: false; error: string; handoff?: unknown }
> {
	let runtime: RuntimeManifest;
	try {
		runtime = await loadRuntimeManifest(options.manifestPath);
	} catch (error) {
		return {
			ok: false,
			error: `mutation.guard could not be verified: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
	const gate = canStartStage({
		stage: options.stage,
		runtime,
		args: options.args,
	});
	if (!gate.allowed) {
		return {
			ok: false,
			error:
				gate.reason ??
				`Refused mutating operation for stage '${options.stage}': mutation.guard is not enforced.`,
			...(gate.handoff ? { handoff: gate.handoff } : {}),
		};
	}
	return { ok: true, runtime };
}

async function executeCuratedTool(
	name: CuratedMcpToolName,
	rawArgs: unknown,
	context: McpServerContext,
): Promise<{ payload: unknown; isError: boolean; repoRoot?: string }> {
	const argsObject = rawArgs === undefined ? {} : rawArgs;

	if (name === "delivery_doctor") {
		const parsed = DoctorArgsSchema.safeParse(argsObject);
		if (!parsed.success) {
			return {
				isError: true,
				payload: {
					error: `Invalid arguments: ${formatZodError(parsed.error)}`,
				},
			};
		}
		const cwd = parsed.data.repoRoot
			? resolve(parsed.data.repoRoot)
			: context.cwd;
		const report = await runDoctor({
			factoryRoot: context.factoryRoot,
			cwd,
			env: context.env,
		});
		return {
			isError: false,
			repoRoot: cwd,
			payload: {
				report,
				verdict: formatDoctorVerdict(report),
				formatted: formatDoctorReport(report, {
					onlyUnresolved: parsed.data.onlyUnresolved,
				}),
			},
		};
	}

	if (name === "delivery_step") {
		const parsed = StepArgsSchema.safeParse(argsObject);
		if (!parsed.success) {
			return {
				isError: true,
				payload: {
					error: `Invalid arguments: ${formatZodError(parsed.error)}`,
				},
			};
		}
		const args = parsed.data;
		const repoRoot = resolveRepoRoot(args.repoRoot, context.cwd);
		const manifestPath = args.manifestPath
			? resolve(args.manifestPath)
			: context.manifestPath;

		if (MUTATING_STAGES.has(args.stage) || !READ_ONLY_STAGES.has(args.stage)) {
			const guard = await enforceMutationGuard({
				manifestPath,
				stage: args.stage,
				args: args.ticketKey ? [args.ticketKey] : [],
			});
			if (!guard.ok) {
				return {
					isError: true,
					repoRoot,
					payload: {
						error: guard.error,
						...(guard.handoff ? { handoff: guard.handoff } : {}),
					},
				};
			}
		}

		if (args.startSession === true && args.approved !== true) {
			return {
				isError: true,
				repoRoot,
				payload: {
					error:
						"delivery_step with startSession: true requires approved: true",
				},
			};
		}

		const { approved: _approved, ...stepOptions } = args;
		const { result, exitCode } = await evaluateStepGate({
			...stepOptions,
			repoRoot,
			manifestPath,
			factoryRoot: context.factoryRoot,
			cwd: context.cwd,
			env: context.env,
		});
		return {
			isError: !result.ok,
			repoRoot,
			payload: { exitCode, result },
		};
	}

	if (name === "delivery_test_gate") {
		const parsed = TestGateArgsSchema.safeParse(argsObject);
		if (!parsed.success) {
			return {
				isError: true,
				payload: {
					error: `Invalid arguments (delivery_test_gate requires an explicit argv array and never accepts shell strings): ${formatZodError(parsed.error)}`,
				},
			};
		}
		const args = parsed.data;
		if (isShellWrapperArgv(args.argv)) {
			return {
				isError: true,
				payload: {
					error:
						"Refused shell command wrapper in delivery_test_gate argv; pass the test runner executable and arguments directly without invoking a shell.",
				},
			};
		}
		const repoRoot = resolveRepoRoot(args.repoRoot ?? args.cwd, context.cwd);
		const manifestPath = args.manifestPath
			? resolve(args.manifestPath)
			: context.manifestPath;

		const guard = await enforceMutationGuard({
			manifestPath,
			stage: "execute",
		});
		if (!guard.ok) {
			return {
				isError: true,
				repoRoot,
				payload: { error: guard.error },
			};
		}

		if (args.outPath !== undefined) {
			assertSafeReviewOutputPath(repoRoot, args.outPath);
		}

		const gateSpec = GateCommand.parse({
			argv: args.argv,
			cwd: args.cwd ? resolve(args.cwd) : repoRoot,
			expectedTestPaths: args.expectedTestPaths,
			...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
		});
		const result = await runTestGate(gateSpec);
		const evaluation = evaluateGate(result, args.gate);
		const report = { ...result, evaluation };

		let reportPath: string | undefined;
		if (args.outPath !== undefined) {
			reportPath = writeAtomicInReview(
				repoRoot,
				args.outPath,
				`${JSON.stringify(report)}\n`,
			);
		}

		return {
			isError: !evaluation.ok,
			repoRoot,
			payload: {
				...(reportPath ? { reportPath } : {}),
				evaluation,
				passed: result.passed,
				exitCode: result.exitCode,
				timedOut: result.timedOut,
				executedExpectedTests: result.executedExpectedTests,
				expectedTestPaths: result.expectedTestPaths,
				evidence: result.evidence,
				output: result.output,
			},
		};
	}

	if (name === "delivery_diff_scan") {
		const parsed = DiffScanArgsSchema.safeParse(argsObject);
		if (!parsed.success) {
			return {
				isError: true,
				payload: {
					error: `Invalid arguments: ${formatZodError(parsed.error)}`,
				},
			};
		}
		const args = parsed.data;
		const repoRoot = resolveRepoRoot(args.repoRoot, context.cwd);
		const diffText =
			args.diff !== undefined
				? args.diff
				: await gitDiff(args.base as string, args.head as string, repoRoot);

		let zones = null;
		try {
			zones = loadZones(zonesRoot(repoRoot));
		} catch {
			zones = null;
		}
		const scan = scanDiff(diffText, zones);
		const measure = measureReviewablePatch(diffText);
		const cfg = loadConfig({
			...context.env,
			...(args.level ? { DELIVERY_LEVEL: args.level } : {}),
		});
		const fanoutInput = {
			changedFiles: measure.changedFiles,
			changedLines: measure.changedLines,
			reversible: scan.oneWay.length === 0,
			classificationComplete: true,
			surfaces: scan.surfaces,
			redZones: (scan.zones?.red ?? []).map((hit) => hit.path),
		};
		const reviewFanout = planReviewFanout(fanoutInput, cfg.reviewBreadth);
		const readinessFanout = planReadinessFanout(fanoutInput, cfg.reviewBreadth);

		const barGuard =
			args.changeDir !== undefined && args.base && args.head
				? await checkBarGuard({
						repoRoot,
						changeDir: args.changeDir,
						base: args.base,
						head: args.head,
					})
				: undefined;

		return {
			isError: false,
			repoRoot,
			payload: {
				scan,
				measure,
				reviewFanout,
				readinessFanout,
				...(barGuard ? { barGuard } : {}),
			},
		};
	}

	if (name === "delivery_forge_op") {
		const parsed = ForgeOpEnvelopeSchema.safeParse(argsObject);
		if (!parsed.success) {
			return {
				isError: true,
				payload: {
					error: `Invalid arguments: ${formatZodError(parsed.error)}`,
				},
			};
		}
		const args = parsed.data;
		if (FORBIDDEN_FORGE_OPERATIONS.has(args.operation)) {
			return {
				isError: true,
				payload: {
					error: `Forbidden forge operation '${args.operation}': merge, close, delete, approve, and thread resolution are human-owned and never exposed via delivery-mcp.`,
				},
			};
		}
		if (!(FORGE_OPERATIONS as readonly string[]).includes(args.operation)) {
			return {
				isError: true,
				payload: {
					error: `Unsupported forge operation '${args.operation}'. Allowed operations: ${FORGE_OPERATIONS.join(", ")}.`,
				},
			};
		}
		const operation = args.operation as ForgeOperation;
		const repoRoot = resolveRepoRoot(args.repoRoot, context.cwd);
		const manifestPath = args.manifestPath
			? resolve(args.manifestPath)
			: context.manifestPath;
		const isDryRun = args.input.dryRun === true;
		const isLiveMutation =
			args.mode === "run" &&
			FORGE_MUTATION_OPERATIONS.has(operation) &&
			!isDryRun;

		let runtime: RuntimeManifest;
		if (isLiveMutation) {
			const guard = await enforceMutationGuard({
				manifestPath,
				stage: operation === "land" ? "land" : "execute",
			});
			if (!guard.ok) {
				return {
					isError: true,
					repoRoot,
					payload: { error: guard.error },
				};
			}
			runtime = guard.runtime;
			if (args.input.approved !== true) {
				return {
					isError: true,
					repoRoot,
					payload: {
						error: `Live forge mutation '${operation}' requires approved: true.`,
					},
				};
			}
		} else {
			runtime = await loadRuntimeManifest(manifestPath);
		}

		const result =
			args.mode === "plan"
				? await planForgeOperation({
						operation,
						repositoryRoot: repoRoot,
						runtime,
						input: args.input,
					})
				: await runForgeOperation({
						operation,
						repositoryRoot: repoRoot,
						runtime,
						input: args.input,
					});

		return {
			isError: false,
			repoRoot,
			payload: result,
		};
	}

	if (name === "delivery_work_item_op") {
		const parsed = WorkItemOpEnvelopeSchema.safeParse(argsObject);
		if (!parsed.success) {
			return {
				isError: true,
				payload: {
					error: `Invalid arguments: ${formatZodError(parsed.error)}`,
				},
			};
		}
		const args = parsed.data;
		if (FORBIDDEN_WORK_ITEM_OPERATIONS.has(args.operation)) {
			return {
				isError: true,
				payload: {
					error: `Forbidden work-item operation '${args.operation}': delete, close, cancel, and direct status transitions are refused fail-closed by delivery-mcp.`,
				},
			};
		}
		if (
			!(MCP_WORK_ITEM_OPERATIONS as readonly string[]).includes(args.operation)
		) {
			return {
				isError: true,
				payload: {
					error: `Unsupported work-item operation '${args.operation}'. Allowed operations: ${MCP_WORK_ITEM_OPERATIONS.join(", ")}.`,
				},
			};
		}
		const operation = args.operation as McpWorkItemOperation;
		const repoRoot = resolveRepoRoot(args.repoRoot, context.cwd);
		const manifestPath = args.manifestPath
			? resolve(args.manifestPath)
			: context.manifestPath;
		const isLiveMutation =
			args.mode === "run" && WORK_ITEM_MUTATION_OPERATIONS.has(operation);

		let runtime: RuntimeManifest;
		if (isLiveMutation) {
			const guard = await enforceMutationGuard({
				manifestPath,
				stage: "execute",
			});
			if (!guard.ok) {
				return {
					isError: true,
					repoRoot,
					payload: { error: guard.error },
				};
			}
			runtime = guard.runtime;
			if (args.input.approved !== true) {
				return {
					isError: true,
					repoRoot,
					payload: {
						error: `Work-item mutation '${operation}' requires approved: true.`,
					},
				};
			}
		} else {
			runtime = await loadRuntimeManifest(manifestPath);
		}

		const result =
			args.mode === "plan"
				? await planWorkItemOperation({
						operation,
						repositoryRoot: repoRoot,
						runtime,
						input: args.input,
						factoryRoot: context.factoryRoot,
					})
				: await runWorkItemOperation({
						operation,
						repositoryRoot: repoRoot,
						runtime,
						input: args.input,
						factoryRoot: context.factoryRoot,
					});

		return {
			isError: false,
			repoRoot,
			payload: result,
		};
	}

	// delivery_sessions
	const parsed = SessionsArgsSchema.safeParse(argsObject);
	if (!parsed.success) {
		return {
			isError: true,
			payload: { error: `Invalid arguments: ${formatZodError(parsed.error)}` },
		};
	}
	const args = parsed.data;
	const repoRoot = resolveRepoRoot(args.repoRoot, context.cwd);

	if (args.action === "inspect") {
		const report = await inspectSessions({
			repoRoot,
			target: args.target,
			stage: args.stage,
			includeAll: args.includeAll,
			env: context.env,
		});
		return {
			isError: false,
			repoRoot,
			payload: report,
		};
	}

	const manifestPath = args.manifestPath
		? resolve(args.manifestPath)
		: context.manifestPath;
	const guard = await enforceMutationGuard({
		manifestPath,
		stage: "execute",
	});
	if (!guard.ok) {
		return {
			isError: true,
			repoRoot,
			payload: { error: guard.error },
		};
	}
	if (args.approved !== true) {
		return {
			isError: true,
			repoRoot,
			payload: {
				error: `delivery_sessions '${args.action}' requires approved: true.`,
			},
		};
	}

	const stateRoot = resolveStateRoot(context.env, repoRoot);
	if (args.action === "start") {
		const started = await startSessionDispatch(
			stateRoot,
			args.runId,
			{
				stage: args.stage,
				subagent: args.subagent,
				model: args.model,
				...(args.tier !== undefined ? { tier: args.tier } : {}),
				...(args.key !== undefined ? { key: args.key } : {}),
				...(args.id !== undefined ? { id: args.id } : {}),
				...(args.sessionId !== undefined ? { sessionId: args.sessionId } : {}),
				...(args.host !== undefined ? { host: args.host } : {}),
				...(args.taskId !== undefined ? { taskId: args.taskId } : {}),
				...(args.note !== undefined ? { note: args.note } : {}),
			},
			{
				factoryRoot: context.factoryRoot,
				manifestPath,
				env: context.env,
				repoRoot,
			},
		);
		return {
			isError: false,
			repoRoot,
			payload: {
				id: started.record.id,
				status: started.record.status,
				path: started.path,
				startedAt: started.record.startedAt,
			},
		};
	}

	const finished = await finishSessionDispatch(
		stateRoot,
		args.runId,
		args.dispatchId,
		{
			...(args.status !== undefined ? { status: args.status } : {}),
			...(args.wallTimeMs !== undefined ? { wallTimeMs: args.wallTimeMs } : {}),
			...(args.usage !== undefined ? { usage: args.usage } : {}),
			...(args.note !== undefined ? { note: args.note } : {}),
		},
		{
			factoryRoot: context.factoryRoot,
			manifestPath,
			env: context.env,
			repoRoot,
			fromHost: args.fromHost,
			host: args.host,
			sessionId: args.sessionId,
		},
	);
	return {
		isError: false,
		repoRoot,
		payload: {
			id: finished.record.id,
			status: finished.record.status,
			path: finished.path,
			endedAt: finished.record.endedAt,
		},
	};
}

function isCuratedToolName(name: string): name is CuratedMcpToolName {
	return (CURATED_MCP_TOOL_NAMES as readonly string[]).includes(name);
}

export async function handleMcpMessage(
	raw: unknown,
	context: McpServerContext,
): Promise<JsonRpcResponse | null> {
	const maxOutputChars = context.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;

	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return {
			jsonrpc: "2.0",
			id: null,
			error: { code: -32600, message: "Invalid Request: expected JSON object" },
		};
	}

	const record = raw as Record<string, unknown>;
	const hasId = Object.prototype.hasOwnProperty.call(record, "id");
	const rawId = record.id;
	const id: string | number | null =
		typeof rawId === "string" || typeof rawId === "number" ? rawId : null;

	if (record.jsonrpc !== "2.0" || typeof record.method !== "string") {
		if (!hasId) return null;
		return {
			jsonrpc: "2.0",
			id,
			error: {
				code: -32600,
				message: "Invalid Request: missing jsonrpc '2.0' or method string",
			},
		};
	}

	const method = record.method;

	// Notifications carry no id and must produce no stdout response.
	if (!hasId || method.startsWith("notifications/")) {
		return null;
	}

	if (method === "initialize") {
		return {
			jsonrpc: "2.0",
			id,
			result: {
				protocolVersion: MCP_PROTOCOL_VERSION,
				capabilities: {
					tools: {},
				},
				serverInfo: {
					name: "delivery-mcp",
					version: readServerVersion(context.factoryRoot),
				},
			},
		};
	}

	if (method === "ping") {
		return {
			jsonrpc: "2.0",
			id,
			result: {},
		};
	}

	if (method === "tools/list") {
		return {
			jsonrpc: "2.0",
			id,
			result: {
				tools: CURATED_TOOL_DEFINITIONS,
			},
		};
	}

	if (method === "tools/call") {
		const params = record.params;
		if (
			typeof params !== "object" ||
			params === null ||
			Array.isArray(params) ||
			typeof (params as Record<string, unknown>).name !== "string"
		) {
			return {
				jsonrpc: "2.0",
				id,
				error: {
					code: -32602,
					message: "Invalid params: tools/call requires { name, arguments }",
				},
			};
		}
		const callParams = params as { name: string; arguments?: unknown };
		if (!isCuratedToolName(callParams.name)) {
			return {
				jsonrpc: "2.0",
				id,
				result: buildToolCallResult(
					{
						error: `Unknown tool '${callParams.name}'. Available tools: ${CURATED_MCP_TOOL_NAMES.join(", ")}.`,
					},
					{
						toolName: "unknown",
						env: context.env,
						maxOutputChars,
						isError: true,
					},
				),
			};
		}

		try {
			const outcome = await executeCuratedTool(
				callParams.name,
				callParams.arguments,
				context,
			);
			return {
				jsonrpc: "2.0",
				id,
				result: buildToolCallResult(outcome.payload, {
					toolName: callParams.name,
					repoRoot: outcome.repoRoot,
					env: context.env,
					maxOutputChars,
					isError: outcome.isError,
				}),
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return {
				jsonrpc: "2.0",
				id,
				result: buildToolCallResult(
					{ error: message },
					{
						toolName: callParams.name,
						repoRoot: context.cwd,
						env: context.env,
						maxOutputChars,
						isError: true,
					},
				),
			};
		}
	}

	return {
		jsonrpc: "2.0",
		id,
		error: {
			code: -32601,
			message: scrubCommandOutput(`Method not found: ${method}`, context.env),
		},
	};
}

async function processLine(
	line: string,
	context: McpServerContext,
	write: (chunk: string) => void,
): Promise<void> {
	const trimmed = line.trim();
	if (trimmed.length === 0) return;

	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed) as unknown;
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		const response: JsonRpcResponse = {
			jsonrpc: "2.0",
			id: null,
			error: {
				code: -32700,
				message: scrubCommandOutput(`Parse error: ${msg}`, context.env),
			},
		};
		write(`${JSON.stringify(response)}\n`);
		return;
	}

	try {
		const response = await handleMcpMessage(parsed, context);
		if (response !== null) {
			write(`${JSON.stringify(response)}\n`);
		}
	} catch (error) {
		const msg = scrubCommandOutput(
			error instanceof Error ? error.message : String(error),
			context.env,
		);
		const fallback: JsonRpcResponse = {
			jsonrpc: "2.0",
			id: null,
			error: { code: -32603, message: `Internal error: ${msg}` },
		};
		write(`${JSON.stringify(fallback)}\n`);
	}
}

export async function runDeliveryMcpStdio(
	context: McpServerContext,
): Promise<void> {
	const write = (chunk: string) => {
		process.stdout.write(chunk);
	};
	const decoder = new TextDecoder();
	let buffer = "";

	for await (const chunk of process.stdin) {
		buffer +=
			typeof chunk === "string"
				? chunk
				: decoder.decode(chunk, { stream: true });
		let newlineIndex = buffer.indexOf("\n");
		while (newlineIndex >= 0) {
			const line = buffer.slice(0, newlineIndex);
			buffer = buffer.slice(newlineIndex + 1);
			await processLine(line, context, write);
			newlineIndex = buffer.indexOf("\n");
		}
	}
	buffer += decoder.decode();
	if (buffer.trim().length > 0) {
		await processLine(buffer, context, write);
	}
}

export async function runDeliveryMcpCli(
	argv: readonly string[],
	options: {
		factoryRoot?: string;
		cwd?: string;
		env?: NodeJS.ProcessEnv;
	} = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	if (argv.includes("--help") || argv.includes("-h")) {
		return {
			exitCode: 0,
			stdout: `usage: ${DELIVERY_MCP_INVOCATION}\n`,
			stderr: "",
		};
	}

	let repoRoot: string | undefined;
	let manifestPath: string | undefined;
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index] as string;
		if (arg === "--repo") {
			const next = argv[index + 1];
			if (!next || next.startsWith("--")) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `--repo requires a path\nusage: ${DELIVERY_MCP_INVOCATION}\n`,
				};
			}
			repoRoot = resolve(next);
			index += 1;
		} else if (arg === "--manifest") {
			const next = argv[index + 1];
			if (!next || next.startsWith("--")) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `--manifest requires a path\nusage: ${DELIVERY_MCP_INVOCATION}\n`,
				};
			}
			manifestPath = resolve(next);
			index += 1;
		} else {
			return {
				exitCode: 2,
				stdout: "",
				stderr: `unknown argument '${arg}'\nusage: ${DELIVERY_MCP_INVOCATION}\n`,
			};
		}
	}

	const env = options.env ?? process.env;
	const factoryRoot =
		options.factoryRoot ??
		env.DELIVERY_FACTORY_ROOT?.trim() ??
		resolve(import.meta.dir, "..");
	const cwd = repoRoot ?? options.cwd ?? process.cwd();
	const resolvedManifest =
		manifestPath ?? join(factoryRoot, "runtime-manifest.json");

	await runDeliveryMcpStdio({
		factoryRoot,
		cwd,
		manifestPath: resolvedManifest,
		env,
	});
	return { exitCode: 0, stdout: "", stderr: "" };
}

if (import.meta.main) {
	const outcome = await runDeliveryMcpCli(process.argv.slice(2));
	if (outcome.stdout) process.stdout.write(outcome.stdout);
	if (outcome.stderr) {
		process.stderr.write(scrubCommandOutput(outcome.stderr, process.env));
	}
	process.exit(outcome.exitCode);
}
