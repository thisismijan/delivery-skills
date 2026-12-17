import {
	lstat,
	mkdir,
	readFile,
	readdir,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import { mappedColumns, readBoardMap } from "./board-map";
import { helpText, isHelpRequest } from "./cli-help";
import { loadMcpInventory, resolveHostId } from "./mcp-inventory";
import { mapMcpWorkItemResult } from "./mcp-normalize";
import {
	addMcpProviderContext,
	planMcpOperation,
	repositoryIdentity,
	routeMcpInventory,
} from "./mcp-route";
import { providerFailureMessage } from "./provider-error";
import {
	type RuntimeManifest,
	defaultRuntimeManifestPath,
	loadRuntimeManifest,
} from "./runtime-manifest";
import { resolveGitRepositoryRoot } from "./safe-git";
import {
	readWorkItemSelection,
	workItemSelectionStatus,
} from "./work-item-config";

const Reference = z
	.string()
	.trim()
	.min(1)
	.max(200)
	.refine(
		(value) =>
			![...value].some((character) => {
				const code = character.charCodeAt(0);
				return code < 32 || code === 127;
			}),
		"work-item reference contains control characters",
	);
const AuditId = z
	.string()
	.regex(/^[a-z0-9][a-z0-9._:-]*$/)
	.max(200);

export const WorkItem = z
	.object({
		version: z.literal(1),
		provider: z.string().min(1),
		ref: Reference,
		type: z.enum(["bug", "story", "task", "other"]),
		title: z.string().trim().min(1),
		body: z.string().trim().min(1),
		blockedBy: z.array(Reference),
		sourceAuditId: AuditId.optional(),
		status: z.string().trim().min(1).optional(),
		// Where the tracker placed the item: who it is assigned to, the sprint or milestone it is
		// planned in, and the group (epic) it belongs to. Absent means not placed, or not reported.
		assignee: z.string().trim().min(1).optional(),
		sprint: z.string().trim().min(1).optional(),
		parent: Reference.optional(),
		notes: z.array(
			z.object({
				auditId: AuditId,
				body: z.string().trim().min(1),
			}),
		),
	})
	.strict();
export type WorkItem = z.infer<typeof WorkItem>;

export const WorkItemBoard = z
	.object({
		version: z.literal(1),
		provider: z.string().min(1),
		ref: Reference,
		current: z.string().trim().min(1).nullable(),
		statuses: z.array(z.string().trim().min(1)).min(1),
	})
	.strict();
export type WorkItemBoard = z.infer<typeof WorkItemBoard>;

export const WorkItemReceipt = z
	.object({
		version: z.literal(1),
		provider: z.string().min(1),
		operation: z.enum(["create", "link", "note"]),
		ref: Reference,
		noteId: Reference.optional(),
	})
	.strict();
export type WorkItemReceipt = z.infer<typeof WorkItemReceipt>;

export const CreateWorkItemInput = z
	.object({
		approved: z.literal(true),
		auditId: AuditId,
		ref: Reference.optional(),
		type: z.enum(["bug", "story", "task", "other"]).default("story"),
		title: z.string().trim().min(1),
		body: z.string().trim().min(1),
		blockedBy: z.array(Reference).default([]),
		parent: Reference.optional(),
	})
	.strict();
export type CreateWorkItemInput = z.input<typeof CreateWorkItemInput>;

export const LinkWorkItemInput = z
	.object({
		approved: z.literal(true),
		ref: Reference,
		blockedBy: z.array(Reference),
	})
	.strict();

export const NoteWorkItemInput = z
	.object({
		approved: z.literal(true).optional(),
		ref: Reference,
		auditId: AuditId,
		body: z.string().trim().min(1),
	})
	.strict();

export const ReadWorkItemInput = z.object({ ref: Reference }).strict();

export const TransitionWorkItemInput = z
	.object({
		approved: z.literal(true),
		ref: Reference,
		to: z.string().trim().min(1),
	})
	.strict();

export const WORK_ITEM_OPERATIONS = [
	"list",
	"read",
	"create",
	"link",
	"note",
	"statuses",
	"transition",
] as const;
export type WorkItemOperation = (typeof WORK_ITEM_OPERATIONS)[number];

const BOARD_OPERATIONS = new Set<WorkItemOperation>(["statuses", "transition"]);

export const LOCAL_BOARD_STATUSES = [
	"To Do",
	"In Progress",
	"In Review",
	"Done",
] as const;

type OperationInput = unknown;

const PROVIDER_PROTOCOL_VERSION = 1;

function localDirectory(repositoryRoot: string): string {
	return join(repositoryRoot, ".delivery", "work-items");
}

export function localJsonPath(repositoryRoot: string, ref: string): string {
	return join(
		localDirectory(repositoryRoot),
		`${encodeURIComponent(ref)}.json`,
	);
}

async function ensureLocalDirectory(repositoryRoot: string): Promise<string> {
	const directory = localDirectory(repositoryRoot);
	try {
		if ((await lstat(directory)).isSymbolicLink()) {
			throw new Error("refusing to use a symlinked work-item directory");
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	await mkdir(directory, { recursive: true });
	return directory;
}

async function writeLocalItem(
	repositoryRoot: string,
	item: WorkItem,
): Promise<void> {
	const path = localJsonPath(repositoryRoot, item.ref);
	const temporary = `${path}.${process.pid}.tmp`;
	await writeFile(temporary, `${JSON.stringify(item, null, 2)}\n`, {
		mode: 0o600,
	});
	await rename(temporary, path);
	if (/^[A-Z][A-Z0-9]*-\d+$/.test(item.ref)) {
		await rm(join(localDirectory(repositoryRoot), `${item.ref}.md`), {
			force: true,
		});
	}
}

function parseLegacyMarkdown(input: string): WorkItem {
	const key = input.match(/^key:\s*(.+)$/m)?.[1]?.trim();
	const title = input.match(/^#\s+(.+)$/m)?.[1]?.trim();
	const blocked = input.match(/^blocked-by:\s*(.+)$/m)?.[1]?.trim() ?? "none";
	const bodyStart = input.search(/^#\s+.+$/m);
	const body =
		bodyStart >= 0
			? input.slice(bodyStart).split("\n").slice(2).join("\n").trim()
			: "";
	return WorkItem.parse({
		version: 1,
		provider: "local-files",
		ref: key,
		type: "story",
		title,
		body,
		blockedBy:
			blocked === "none"
				? []
				: blocked
						.split(",")
						.map((value) => value.trim())
						.filter(Boolean),
		notes: [],
	});
}

export async function listLocalWorkItems(
	repositoryRoot: string,
): Promise<WorkItem[]> {
	const directory = await ensureLocalDirectory(repositoryRoot);
	const entries = await readdir(directory);
	const items: WorkItem[] = [];
	for (const entry of entries.sort()) {
		if (!entry.endsWith(".json") && !entry.endsWith(".md")) continue;
		const raw = await readFile(join(directory, entry), "utf8");
		items.push(
			entry.endsWith(".json")
				? WorkItem.parse(JSON.parse(raw))
				: parseLegacyMarkdown(raw),
		);
	}
	return items.sort((left, right) => left.ref.localeCompare(right.ref));
}

export async function readLocalWorkItem(
	repositoryRoot: string,
	ref: string,
): Promise<WorkItem> {
	const parsedRef = Reference.parse(ref);
	try {
		return WorkItem.parse(
			JSON.parse(
				await readFile(localJsonPath(repositoryRoot, parsedRef), "utf8"),
			),
		);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	if (!/^[A-Z][A-Z0-9]*-\d+$/.test(parsedRef)) {
		throw new Error(`local work item '${parsedRef}' does not exist`);
	}
	const legacy = join(localDirectory(repositoryRoot), `${parsedRef}.md`);
	try {
		return parseLegacyMarkdown(await readFile(legacy, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			throw new Error(`local work item '${parsedRef}' does not exist`);
		}
		throw error;
	}
}

async function nextLocalRef(repositoryRoot: string): Promise<string> {
	const numbers = (await listLocalWorkItems(repositoryRoot))
		.map((item) => item.ref.match(/^LOCAL-(\d+)$/)?.[1])
		.filter((value): value is string => value !== undefined)
		.map(Number);
	return `LOCAL-${Math.max(0, ...numbers) + 1}`;
}

export async function createLocalWorkItem(
	repositoryRoot: string,
	raw: unknown,
): Promise<WorkItem> {
	const input = CreateWorkItemInput.parse(raw);
	const directory = await ensureLocalDirectory(repositoryRoot);
	const existing = (await listLocalWorkItems(repositoryRoot)).find(
		(item) => item.sourceAuditId === input.auditId,
	);
	if (existing) {
		if (
			existing.title !== input.title ||
			existing.body !== input.body ||
			existing.type !== input.type ||
			(input.parent !== undefined && existing.parent !== input.parent) ||
			JSON.stringify(existing.blockedBy) !== JSON.stringify(input.blockedBy)
		) {
			throw new Error(
				`audit id '${input.auditId}' already identifies different work-item content`,
			);
		}
		return existing;
	}

	const lock = join(directory, ".allocation.lock");
	try {
		await mkdir(lock);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") {
			throw new Error(
				"local work-item allocation is locked; recover the abandoned .allocation.lock only after confirming no creator is active",
			);
		}
		throw error;
	}
	try {
		const ref = input.ref ?? (await nextLocalRef(repositoryRoot));
		try {
			await readLocalWorkItem(repositoryRoot, ref);
			throw new Error(`local work item '${ref}' already exists`);
		} catch (error) {
			if (error instanceof Error && !error.message.includes("does not exist")) {
				throw error;
			}
		}
		const item = WorkItem.parse({
			version: 1,
			provider: "local-files",
			ref,
			type: input.type,
			title: input.title,
			body: input.body,
			blockedBy: input.blockedBy,
			sourceAuditId: input.auditId,
			...(input.parent ? { parent: input.parent } : {}),
			notes: [],
		});
		await writeLocalItem(repositoryRoot, item);
		return item;
	} finally {
		await rm(lock, { recursive: true, force: true });
	}
}

export async function linkLocalWorkItem(
	repositoryRoot: string,
	raw: unknown,
): Promise<WorkItem> {
	const input = LinkWorkItemInput.parse(raw);
	const item = await readLocalWorkItem(repositoryRoot, input.ref);
	const updated = WorkItem.parse({ ...item, blockedBy: input.blockedBy });
	await writeLocalItem(repositoryRoot, updated);
	return updated;
}

export async function noteLocalWorkItem(
	repositoryRoot: string,
	raw: unknown,
): Promise<WorkItem> {
	const input = NoteWorkItemInput.parse(raw);
	const item = await readLocalWorkItem(repositoryRoot, input.ref);
	const notes = item.notes.filter((note) => note.auditId !== input.auditId);
	notes.push({ auditId: input.auditId, body: input.body });
	const updated = WorkItem.parse({ ...item, notes });
	await writeLocalItem(repositoryRoot, updated);
	return updated;
}

function localBoard(item: WorkItem): WorkItemBoard {
	return WorkItemBoard.parse({
		version: 1,
		provider: "local-files",
		ref: item.ref,
		current: item.status ?? null,
		statuses: [...LOCAL_BOARD_STATUSES],
	});
}

export async function localWorkItemStatuses(
	repositoryRoot: string,
	raw: unknown,
): Promise<WorkItemBoard> {
	const input = ReadWorkItemInput.parse(raw);
	return localBoard(await readLocalWorkItem(repositoryRoot, input.ref));
}

export async function transitionLocalWorkItem(
	repositoryRoot: string,
	raw: unknown,
): Promise<WorkItemBoard> {
	const input = TransitionWorkItemInput.parse(raw);
	if (!(LOCAL_BOARD_STATUSES as readonly string[]).includes(input.to)) {
		throw new Error(`'${input.to}' is not a local board column`);
	}
	const item = await readLocalWorkItem(repositoryRoot, input.ref);
	const updated = WorkItem.parse({ ...item, status: input.to });
	await writeLocalItem(repositoryRoot, updated);
	return localBoard(updated);
}

async function assertMappedTransition(
	repositoryRoot: string,
	provider: string,
	raw: unknown,
): Promise<z.infer<typeof TransitionWorkItemInput>> {
	const input = TransitionWorkItemInput.parse(raw);
	const map = await readBoardMap(repositoryRoot);
	if (!map) {
		throw new Error(
			"No confirmed board map. Confirm one with board-status.ts confirm before moving tickets.",
		);
	}
	if (map.provider !== provider) {
		throw new Error(
			`The confirmed board map is for '${map.provider}', not '${provider}'. Confirm the map again.`,
		);
	}
	if (!mappedColumns(map).includes(input.to)) {
		throw new Error(
			`'${input.to}' is not a column the confirmed board map moves tickets to.`,
		);
	}
	return input;
}

function assertLanded(board: WorkItemBoard, to: string): WorkItemBoard {
	if (board.current !== to) {
		throw new Error(
			`The ticket did not move to '${to}'; the board shows '${board.current ?? "no column"}'.`,
		);
	}
	return board;
}

// Session tools create a bare item, while the adapter also assigns it, plans it into a sprint or
// milestone, and parents it from the repository's settings. So creation uses the adapter whenever
// one serves the selected provider.
function adapterCreates(
	operation: WorkItemOperation,
	runtime: RuntimeManifest,
	provider: string,
): boolean {
	const tracker = runtime.capabilities["tracker.item"];
	return (
		operation === "create" &&
		Boolean(tracker?.available) &&
		tracker?.provider === provider &&
		Boolean(tracker?.invocation)
	);
}

function operationSchema(operation: WorkItemOperation): z.ZodType {
	switch (operation) {
		case "list":
			return z.object({}).strict();
		case "read":
		case "statuses":
			return ReadWorkItemInput;
		case "transition":
			return TransitionWorkItemInput;
		case "create":
			return CreateWorkItemInput;
		case "link":
			return LinkWorkItemInput;
		case "note":
			return NoteWorkItemInput;
	}
}

async function invokeRemoteProvider(options: {
	provider: string;
	invocation: string;
	operation: WorkItemOperation;
	repositoryRoot: string;
	input: unknown;
	settings?: Record<string, string>;
}): Promise<WorkItem | WorkItem[] | WorkItemBoard> {
	if (!options.invocation.startsWith("exec:")) {
		throw new Error(
			`provider '${options.provider}' needs an executable bridge invocation`,
		);
	}
	const executable = options.invocation.slice("exec:".length);
	if (!isAbsolute(executable)) {
		throw new Error("remote work-item executable must be an absolute path");
	}
	const proc = Bun.spawn([executable, options.operation], {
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
			// The repository's provider settings, e.g. which tracker project it files work items in.
			...(options.settings && Object.keys(options.settings).length > 0
				? { settings: options.settings }
				: {}),
			input: options.input,
		}),
	);
	proc.stdin.end();
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0) {
		throw new Error(
			providerFailureMessage({
				subject: `Provider '${options.provider}'`,
				operation: options.operation,
				code,
				stderr,
			}),
		);
	}
	const parsed = JSON.parse(stdout) as unknown;
	if (BOARD_OPERATIONS.has(options.operation)) {
		const board = WorkItemBoard.parse(parsed);
		if (board.provider !== options.provider) {
			throw new Error(
				`Provider '${options.provider}' returned a board for '${board.provider}'.`,
			);
		}
		return board;
	}
	return options.operation === "list"
		? z.array(WorkItem).parse(parsed)
		: WorkItem.parse(parsed);
}

export async function planWorkItemOperation(options: {
	operation: WorkItemOperation;
	repositoryRoot: string;
	runtime: RuntimeManifest;
	input?: OperationInput;
	factoryRoot?: string;
}): Promise<
	| {
			transport: "mcp";
			provider: string;
			operation: WorkItemOperation;
			tool: { server: string; name: string };
			arguments: Record<string, unknown>;
	  }
	| {
			transport: "local-files" | "adapter";
			provider: string;
			operation: WorkItemOperation;
	  }
> {
	const input = operationSchema(options.operation).parse(options.input ?? {});
	const status = await workItemSelectionStatus(
		options.repositoryRoot,
		options.runtime,
		options.factoryRoot ? { factoryRoot: options.factoryRoot } : undefined,
	);
	if (status.state !== "ready" || !status.selection) {
		throw new Error(status.remedy ?? "work-item provider is not ready");
	}
	if (status.selection.provider.kind === "local-files") {
		return {
			transport: "local-files",
			provider: "local-files",
			operation: options.operation,
		};
	}
	const provider = status.selection.provider.id;
	if (adapterCreates(options.operation, options.runtime, provider)) {
		return { transport: "adapter", provider, operation: options.operation };
	}
	const inventory = await loadMcpInventory(
		options.repositoryRoot,
		resolveHostId({ runtime: options.runtime }),
	);
	const rawPlan = planMcpOperation({
		route: routeMcpInventory(inventory),
		kind: "tracker",
		operation: options.operation,
		provider,
		input: {
			...(typeof input === "object" && input !== null
				? (input as Record<string, unknown>)
				: {}),
			settings: status.selection.provider.settings ?? {},
		},
	});
	const planned = rawPlan
		? addMcpProviderContext(rawPlan, {
				repository: await repositoryIdentity(options.repositoryRoot),
				settings: status.selection.provider.settings,
			})
		: undefined;
	if (planned) {
		return {
			transport: "mcp",
			provider,
			operation: options.operation,
			tool: planned.tool,
			arguments: planned.arguments,
		};
	}
	return {
		transport: "adapter",
		provider,
		operation: options.operation,
	};
}

export function normalizeWorkItemSessionResult(options: {
	provider: string;
	operation: WorkItemOperation;
	raw: unknown;
	input?: unknown;
}): WorkItem | WorkItem[] | WorkItemReceipt {
	const operation = options.operation;
	if (operation === "statuses" || operation === "transition") {
		throw new Error(
			"Board statuses and transitions run only through the work-item adapter, never through session tools.",
		);
	}
	const resultSchema =
		operation === "list"
			? z.array(WorkItem)
			: operation === "read"
				? WorkItem
				: WorkItemReceipt;
	try {
		return resultSchema.parse(options.raw);
	} catch {
		const mapped = mapMcpWorkItemResult({
			provider: options.provider,
			operation,
			raw: options.raw,
			input: options.input,
		});
		return resultSchema.parse(mapped);
	}
}

export async function runWorkItemOperation(options: {
	operation: WorkItemOperation;
	repositoryRoot: string;
	runtime: RuntimeManifest;
	input?: OperationInput;
	factoryRoot?: string;
}): Promise<WorkItem | WorkItem[] | WorkItemBoard> {
	const input = operationSchema(options.operation).parse(options.input ?? {});
	const status = await workItemSelectionStatus(
		options.repositoryRoot,
		options.runtime,
		options.factoryRoot ? { factoryRoot: options.factoryRoot } : undefined,
	);
	if (status.state !== "ready" || !status.selection) {
		throw new Error(status.remedy ?? "work-item provider is not ready");
	}
	const transition =
		options.operation === "transition"
			? await assertMappedTransition(
					options.repositoryRoot,
					status.selection.provider.id,
					input,
				)
			: undefined;
	if (status.selection.provider.kind === "local-files") {
		switch (options.operation) {
			case "statuses":
				return localWorkItemStatuses(options.repositoryRoot, input);
			case "transition":
				return assertLanded(
					await transitionLocalWorkItem(options.repositoryRoot, input),
					(transition as z.infer<typeof TransitionWorkItemInput>).to,
				);
			case "list":
				return listLocalWorkItems(options.repositoryRoot);
			case "read":
				return readLocalWorkItem(
					options.repositoryRoot,
					ReadWorkItemInput.parse(input).ref,
				);
			case "create":
				return createLocalWorkItem(options.repositoryRoot, input);
			case "link":
				return linkLocalWorkItem(options.repositoryRoot, input);
			case "note":
				return noteLocalWorkItem(options.repositoryRoot, input);
		}
	}
	const provider = status.selection.provider.id;
	const inventory = await loadMcpInventory(
		options.repositoryRoot,
		resolveHostId({ runtime: options.runtime }),
	);
	if (
		!BOARD_OPERATIONS.has(options.operation) &&
		!adapterCreates(options.operation, options.runtime, provider) &&
		planMcpOperation({
			route: routeMcpInventory(inventory),
			kind: "tracker",
			operation: options.operation,
			provider,
			input: {},
		})
	) {
		throw new Error(
			`Use session tools for ${provider} ${options.operation}, then work-item-provider.ts normalize.`,
		);
	}
	const tracker = options.runtime.capabilities["tracker.item"];
	if (
		!tracker?.available ||
		tracker.provider !== provider ||
		!tracker.invocation
	) {
		throw new Error(`selected provider '${provider}' is not available`);
	}
	const result = await invokeRemoteProvider({
		provider: status.selection.provider.id,
		invocation: tracker.invocation,
		operation: options.operation,
		repositoryRoot: options.repositoryRoot,
		settings: status.selection.provider.settings,
		input,
	});
	return transition
		? assertLanded(WorkItemBoard.parse(result), transition.to)
		: result;
}

export type WorkItemCliCommand =
	| { kind: "help"; operation?: string }
	| { kind: "usage"; message: string }
	| {
			kind: "plan";
			operation: WorkItemOperation;
			repositoryRoot?: string;
			manifestPath?: string;
			inputPath?: string;
	  }
	| {
			kind: "normalize";
			operation: WorkItemOperation;
			provider: string;
			rawPath: string;
			inputPath?: string;
	  }
	| {
			kind: "run";
			operation: WorkItemOperation;
			repositoryRoot?: string;
			manifestPath?: string;
			inputPath?: string;
	  };

const WORK_ITEM_DIRECT_USAGE =
	"usage: work-item-provider.ts <list|read|create|link|note|statuses|transition> [<repository-root> <runtime-manifest>] [input.json]";
const WORK_ITEM_PLAN_USAGE =
	"usage: work-item-provider.ts plan <operation> [<repository-root> <runtime-manifest>] [input.json]";
const WORK_ITEM_NORMALIZE_USAGE =
	"usage: work-item-provider.ts normalize <operation> <provider> <raw.json> [input.json]";

function isWorkItemOperation(
	value: string | undefined,
): value is WorkItemOperation {
	return (
		value !== undefined &&
		(WORK_ITEM_OPERATIONS as readonly string[]).includes(value)
	);
}

export function parseWorkItemCliArgs(
	argv: readonly string[],
): WorkItemCliCommand {
	if (isHelpRequest(argv)) {
		return { kind: "help", operation: argv[1] };
	}
	const [first, ...rest] = argv;
	if (!first || rest.some((arg) => arg === "")) {
		return { kind: "usage", message: WORK_ITEM_DIRECT_USAGE };
	}
	if (first === "plan") {
		const [plannedOp, ...opArgs] = rest;
		if (!isWorkItemOperation(plannedOp)) {
			return { kind: "usage", message: WORK_ITEM_PLAN_USAGE };
		}
		if (plannedOp === "list" && opArgs.length === 0) {
			return { kind: "plan", operation: "list" };
		}
		if (opArgs.length === 1) {
			const [inputPath] = opArgs as [string];
			return { kind: "plan", operation: plannedOp, inputPath };
		}
		if (opArgs.length === 2) {
			const [repositoryRoot, manifestPath] = opArgs as [string, string];
			return {
				kind: "plan",
				operation: plannedOp,
				repositoryRoot,
				manifestPath,
			};
		}
		if (opArgs.length === 3) {
			const [repositoryRoot, manifestPath, inputPath] = opArgs as [
				string,
				string,
				string,
			];
			return {
				kind: "plan",
				operation: plannedOp,
				repositoryRoot,
				manifestPath,
				inputPath,
			};
		}
		return { kind: "usage", message: WORK_ITEM_PLAN_USAGE };
	}
	if (first === "normalize") {
		const [normalizedOp, provider, rawPath, inputPath, ...extra] = rest;
		if (
			!isWorkItemOperation(normalizedOp) ||
			!provider ||
			!rawPath ||
			extra.length > 0
		) {
			return { kind: "usage", message: WORK_ITEM_NORMALIZE_USAGE };
		}
		return {
			kind: "normalize",
			operation: normalizedOp,
			provider,
			rawPath,
			...(inputPath !== undefined ? { inputPath } : {}),
		};
	}
	if (!isWorkItemOperation(first)) {
		return { kind: "usage", message: WORK_ITEM_DIRECT_USAGE };
	}
	if (first === "list") {
		if (rest.length === 0) {
			return { kind: "run", operation: "list" };
		}
		if (rest.length === 1) {
			const [inputPath] = rest as [string];
			return { kind: "run", operation: "list", inputPath };
		}
		if (rest.length === 2) {
			const [repositoryRoot, manifestPath] = rest as [string, string];
			return { kind: "run", operation: "list", repositoryRoot, manifestPath };
		}
		if (rest.length === 3) {
			const [repositoryRoot, manifestPath, inputPath] = rest as [
				string,
				string,
				string,
			];
			return {
				kind: "run",
				operation: "list",
				repositoryRoot,
				manifestPath,
				inputPath,
			};
		}
		return { kind: "usage", message: WORK_ITEM_DIRECT_USAGE };
	}
	if (rest.length === 1) {
		const [inputPath] = rest as [string];
		return { kind: "run", operation: first, inputPath };
	}
	if (rest.length === 3) {
		const [repositoryRoot, manifestPath, inputPath] = rest as [
			string,
			string,
			string,
		];
		return {
			kind: "run",
			operation: first,
			repositoryRoot,
			manifestPath,
			inputPath,
		};
	}
	return { kind: "usage", message: WORK_ITEM_DIRECT_USAGE };
}

export function workItemProviderHelp(operation?: string): string {
	return helpText({
		usage: [
			"work-item-provider.ts <operation> [<repository-root> <runtime-manifest>] [input.json]",
			"work-item-provider.ts plan <operation> [<repository-root> <runtime-manifest>] [input.json]",
			"work-item-provider.ts normalize <operation> <provider> <raw.json> [input.json]",
			"work-item-provider.ts --help [operation]",
		],
		inputs: Object.fromEntries(
			WORK_ITEM_OPERATIONS.map((name) => [
				name,
				name === "list" ? null : operationSchema(name),
			]),
		),
		notes: [
			"Omit <repository-root> and <runtime-manifest> to resolve the current git repository and FACTORY_ROOT/runtime-manifest.json (falling back to DELIVERY_FACTORY_ROOT or the script root).",
			"A field marked ? is optional. auditId is lowercase letters, digits and . _ : - , starting with a letter or digit.",
		],
		operation,
	});
}

if (import.meta.main) {
	const command = parseWorkItemCliArgs(process.argv.slice(2));
	try {
		if (command.kind === "help") {
			console.log(workItemProviderHelp(command.operation));
			process.exit(0);
		}
		if (command.kind === "usage") {
			console.error(command.message);
			process.exit(2);
		}
		if (command.kind === "plan") {
			const repositoryRoot =
				command.repositoryRoot ?? resolveGitRepositoryRoot();
			const manifestPath = command.manifestPath ?? defaultRuntimeManifestPath();
			const result = await planWorkItemOperation({
				operation: command.operation,
				repositoryRoot,
				runtime: await loadRuntimeManifest(manifestPath),
				factoryRoot: dirname(manifestPath),
				input: command.inputPath
					? await Bun.file(command.inputPath).json()
					: {},
			});
			console.log(JSON.stringify(result, null, 2));
		} else if (command.kind === "normalize") {
			const result = normalizeWorkItemSessionResult({
				provider: command.provider,
				operation: command.operation,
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
			const result = await runWorkItemOperation({
				operation: command.operation,
				repositoryRoot,
				runtime: await loadRuntimeManifest(manifestPath),
				factoryRoot: dirname(manifestPath),
				input: command.inputPath
					? await Bun.file(command.inputPath).json()
					: {},
			});
			console.log(JSON.stringify(result, null, 2));
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
