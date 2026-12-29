import { existsSync } from "node:fs";
import { open, readFile, readdir, readlink, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { DEFAULT_WORKER_IDLE_MINUTES } from "./config";
import { parseKeysTable } from "./delivery-worker-provider";
import { resolveStateRoot } from "./improvement-state";
import {
	type AgentSession,
	type DeliverySessionMeta,
	type SessionProvider,
	normalizeRepoName,
	sanitizeMessage,
} from "./monitor-types";
import { assertSafeRunId } from "./run-spend";
import { WorkerDispatch } from "./worker-watch";

export interface CodexProcess {
	pid: number;
	command: string;
	cwd?: string;
	startedAtMs?: number;
}

export interface CodexCliProviderOptions {
	codexDir?: string;
	repoRoot?: string;
	stateRoot?: string;
	env?: Record<string, string | undefined>;
	listProcesses?: () => Promise<CodexProcess[]>;
	killProcessTree?: (pid: number) => Promise<{ ok: boolean; message: string }>;
	idleLimitMinutes?: number;
}

const PROVIDER_ID = "codex-cli";
const START_SKEW_MS = 2000;
const UTILITY_SUBCOMMANDS = new Set([
	"login",
	"logout",
	"mcp",
	"mcp-server",
	"app-server",
	"completion",
	"help",
	"--help",
	"--version",
	"-V",
]);
const HEAD_BYTES = 64 * 1024;
const TEXT_LIMIT = 160;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;
const UUID_TAIL =
	/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

const reasonOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const clip = (text: string, limit = TEXT_LIMIT): string => {
	const clean = Array.from(text, (char) => {
		const code = char.charCodeAt(0);
		return code < 32 || code === 127 ? " " : char;
	})
		.join("")
		.replace(/\s+/g, " ")
		.trim();
	return clean.length > limit ? `${clean.slice(0, limit - 3)}...` : clean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const num = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: undefined;

const str = (value: unknown): string | undefined =>
	typeof value === "string" && value !== "" ? value : undefined;

function resolveIdleLimit(
	explicit: number | undefined,
	env: Record<string, string | undefined>,
): number {
	if (explicit !== undefined) return explicit;
	const raw = env.WORKER_IDLE_MINUTES?.trim();
	if (raw && /^\d+$/.test(raw) && Number(raw) >= 1) return Number(raw);
	return DEFAULT_WORKER_IDLE_MINUTES;
}

const normalizeCwd = (cwd: string): string => resolve(cwd);

interface RolloutHead {
	path: string;
	id: string;
	cwd?: string;
	mtimeMs: number;
	size: number;
}

type HeadCache = Map<
	string,
	{ mtimeMs: number; size: number; head: RolloutHead | undefined }
>;

function parseLine(text: string): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(text);
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function payloadOf(entry: Record<string, unknown>): Record<string, unknown> {
	return isRecord(entry.payload) ? entry.payload : entry;
}

async function readHead(
	path: string,
	mtimeMs: number,
	size: number,
): Promise<RolloutHead | undefined> {
	let text: string;
	const handle = await open(path, "r");
	try {
		const buffer = Buffer.alloc(HEAD_BYTES);
		const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
		text = buffer.subarray(0, bytesRead).toString("utf8");
	} finally {
		await handle.close();
	}
	let id: string | undefined;
	let cwd: string | undefined;
	for (const raw of text.split("\n").slice(0, -1)) {
		const entry = parseLine(raw);
		if (!entry) continue;
		const payload = payloadOf(entry);
		if (entry.type === "session_meta" || entry.type === undefined) {
			id ??= str(payload.id);
		}
		if (entry.type === "session_meta" || entry.type === "turn_context") {
			cwd ??= str(payload.cwd);
		}
		if (id && cwd) break;
	}
	id ??= UUID_TAIL.exec(path)?.[1];
	if (!id || !SESSION_ID.test(id)) return undefined;
	return { path, id, ...(cwd === undefined ? {} : { cwd }), mtimeMs, size };
}

async function discoverRollouts(
	sessionsDir: string,
	cache: HeadCache,
): Promise<RolloutHead[]> {
	const found: RolloutHead[] = [];
	const seen = new Set<string>();
	const walk = async (dir: string): Promise<void> => {
		const entries = await readdir(dir, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.isSymbolicLink()) continue;
			const path = join(dir, entry.name);
			if (entry.isDirectory()) {
				await walk(path);
			} else if (
				entry.isFile() &&
				entry.name.startsWith("rollout-") &&
				entry.name.endsWith(".jsonl")
			) {
				try {
					const info = await stat(path);
					seen.add(path);
					const cached = cache.get(path);
					let head: RolloutHead | undefined;
					if (
						cached &&
						cached.mtimeMs === info.mtimeMs &&
						cached.size === info.size
					) {
						head = cached.head;
					} else {
						head = await readHead(path, info.mtimeMs, info.size);
						cache.set(path, {
							mtimeMs: info.mtimeMs,
							size: info.size,
							head,
						});
					}
					if (head) found.push(head);
				} catch {
					// unreadable log: skip
				}
			}
		}
	};
	await walk(sessionsDir);
	for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path);
	return found;
}

interface Match {
	log: RolloutHead;
	proc: CodexProcess;
}

function mentionsSessionId(command: string, id: string): boolean {
	return command
		.split(/\s+/)
		.some((token) => token === id || token.endsWith(`=${id}`));
}

const isUnsafePid = (pid: number): boolean =>
	!Number.isInteger(pid) || pid <= 1 || pid === process.pid;

function matchProcesses(
	logs: readonly RolloutHead[],
	procs: readonly CodexProcess[],
): Match[] {
	const matches: Match[] = [];
	const claimedLogs = new Set<string>();
	const matchedPids = new Set<number>();
	const ordered = [...procs].sort((a, b) => a.pid - b.pid);

	for (const proc of ordered) {
		const log = logs.find(
			(candidate) =>
				!claimedLogs.has(candidate.path) &&
				mentionsSessionId(proc.command, candidate.id),
		);
		if (!log) continue;
		claimedLogs.add(log.path);
		matchedPids.add(proc.pid);
		matches.push({ log, proc });
	}

	const byRecency = [...logs].sort((a, b) => b.mtimeMs - a.mtimeMs);
	const newestFirst = [...procs].sort(
		(a, b) => (b.startedAtMs ?? 0) - (a.startedAtMs ?? 0) || b.pid - a.pid,
	);
	for (const proc of newestFirst) {
		if (matchedPids.has(proc.pid) || proc.cwd === undefined) continue;
		const cwd = normalizeCwd(proc.cwd);
		const log = byRecency.find(
			(candidate) =>
				!claimedLogs.has(candidate.path) &&
				(proc.startedAtMs === undefined ||
					candidate.mtimeMs >= proc.startedAtMs - START_SKEW_MS) &&
				candidate.cwd !== undefined &&
				normalizeCwd(candidate.cwd) === cwd,
		);
		if (!log) continue;
		claimedLogs.add(log.path);
		matchedPids.add(proc.pid);
		matches.push({ log, proc });
	}
	return matches;
}

interface Counters {
	total: number;
	input: number;
	output: number;
	cached: number;
}

const ZERO: Counters = { total: 0, input: 0, output: 0, cached: 0 };

interface RolloutState {
	startedAt?: string;
	task?: string;
	activity?: string;
	tokens?: Counters;
	malformed: number;
	byteOffset: number;
	carry: Counters;
	previous?: Counters;
	firstTimestamp?: string;
	responseTask?: string;
}

function readCounters(info: unknown): Counters | undefined {
	if (!isRecord(info) || !isRecord(info.total_token_usage)) return undefined;
	const usage = info.total_token_usage;
	const input = num(usage.input_tokens) ?? 0;
	const output = num(usage.output_tokens) ?? 0;
	const cached = num(usage.cached_input_tokens) ?? 0;
	const total = num(usage.total_tokens) ?? input + output;
	if (
		num(usage.total_tokens) === undefined &&
		num(usage.input_tokens) === undefined &&
		num(usage.output_tokens) === undefined
	) {
		return undefined;
	}
	return { total, input, output, cached };
}

function textOf(content: unknown): string | undefined {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return undefined;
	const parts = content
		.map((part) => (isRecord(part) ? str(part.text) : undefined))
		.filter((part): part is string => part !== undefined);
	return parts.length > 0 ? parts.join("\n") : undefined;
}

const INJECTED_CONTEXT = /^\s*(<[a-z_-]+>|# AGENTS\.md instructions)/i;

function commandSummary(value: unknown): string | undefined {
	if (Array.isArray(value)) return value.map(String).join(" ");
	return str(value);
}

function toolActivity(payload: Record<string, unknown>): string {
	const name = str(payload.name) ?? "shell";
	let detail: string | undefined;
	const rawArgs = payload.arguments ?? payload.input;
	if (typeof rawArgs === "string") {
		const parsed = parseLine(rawArgs);
		detail = parsed
			? (commandSummary(parsed.command) ?? commandSummary(parsed.cmd))
			: rawArgs;
	}
	if (!detail && isRecord(payload.action)) {
		detail = commandSummary(payload.action.command);
	}
	return detail ? `Tool ${name}: ${clip(detail, 120)}` : `Tool ${name}`;
}

function newRolloutState(): RolloutState {
	return { malformed: 0, byteOffset: 0, carry: ZERO };
}

function advanceRollout(out: RolloutState, text: string): void {
	for (const raw of text.split("\n")) {
		if (raw.trim() === "") continue;
		const entry = parseLine(raw);
		if (!entry) {
			out.malformed++;
			continue;
		}
		const timestamp = str(entry.timestamp);
		out.firstTimestamp ??= timestamp;
		const payload = payloadOf(entry);
		const type = entry.type;
		const kind = str(payload.type);

		if (type === "session_meta" || (type === undefined && str(payload.id))) {
			out.startedAt ??= str(payload.timestamp) ?? timestamp;
		} else if (type === "event_msg") {
			if (kind === "token_count") {
				const current = readCounters(payload.info);
				if (!current) continue;
				if (out.previous && current.total < out.previous.total) {
					out.carry = {
						total: out.carry.total + out.previous.total,
						input: out.carry.input + out.previous.input,
						output: out.carry.output + out.previous.output,
						cached: out.carry.cached + out.previous.cached,
					};
				}
				out.previous = current;
				const next = {
					total: out.carry.total + current.total,
					input: out.carry.input + current.input,
					output: out.carry.output + current.output,
					cached: out.carry.cached + current.cached,
				};
				out.tokens = out.tokens
					? {
							total: Math.max(out.tokens.total, next.total),
							input: Math.max(out.tokens.input, next.input),
							output: Math.max(out.tokens.output, next.output),
							cached: Math.max(out.tokens.cached, next.cached),
						}
					: next;
			} else if (kind === "user_message") {
				const message = str(payload.message);
				if (message && out.task === undefined) out.task = clip(message);
			} else if (kind === "task_started" || kind === "turn_started") {
				out.activity = "Turn started";
			} else if (kind === "task_complete" || kind === "turn_complete") {
				out.activity = "Turn complete";
			} else if (kind === "turn_aborted") {
				out.activity = "Turn aborted";
			} else if (kind === "agent_message") {
				const message = str(payload.message);
				if (message) out.activity = `Assistant: ${clip(message, 120)}`;
			} else if (kind === "error") {
				out.activity = "Error reported";
			}
		} else if (type === "response_item") {
			if (kind === "message") {
				const message = textOf(payload.content);
				if (payload.role === "user") {
					if (message && !INJECTED_CONTEXT.test(message)) {
						out.responseTask ??= clip(message);
					}
				} else if (payload.role === "assistant" && message) {
					out.activity = `Assistant: ${clip(message, 120)}`;
				}
			} else if (
				kind === "function_call" ||
				kind === "custom_tool_call" ||
				kind === "local_shell_call"
			) {
				out.activity = toolActivity(payload);
			} else if (kind === "reasoning") {
				out.activity = "Reasoning";
			}
		}
	}
}

interface WorkerLink {
	runId: string;
	key: string;
	finished: boolean;
	dispatchedAt: string;
}

async function loadWorkerLinks(stateRoot: string): Promise<WorkerLink[]> {
	const links: WorkerLink[] = [];
	let runs: string[];
	try {
		runs = await readdir(join(stateRoot, "workers"));
	} catch {
		return links;
	}
	for (const name of runs) {
		let runId: string;
		try {
			runId = assertSafeRunId(name);
		} catch {
			continue;
		}
		try {
			const raw = await readFile(
				join(stateRoot, "workers", runId, "dispatch.json"),
				"utf8",
			);
			const parsed = WorkerDispatch.safeParse(JSON.parse(raw));
			if (!parsed.success) continue;
			for (const worker of parsed.data.workers) {
				links.push({
					runId,
					key: worker.key,
					finished: worker.finishedAt !== undefined,
					dispatchedAt: worker.dispatchedAt,
				});
			}
		} catch {
			// unreadable dispatch: no link
		}
	}
	return links;
}

async function linkDelivery(
	stateRoot: string,
	links: readonly WorkerLink[],
	cwd: string | undefined,
): Promise<DeliverySessionMeta | undefined> {
	if (!cwd) return undefined;
	const path = cwd.toLowerCase();
	const hits = links
		.filter((link) => {
			const key = link.key.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			return new RegExp(`(^|[^a-z0-9])${key}([^a-z0-9]|$)`).test(path);
		})
		.sort(
			(a, b) =>
				Number(a.finished) - Number(b.finished) ||
				Date.parse(b.dispatchedAt) - Date.parse(a.dispatchedAt),
		);
	const hit = hits[0];
	if (!hit) return undefined;
	let mr: string | undefined;
	try {
		const ledger = await readFile(
			join(stateRoot, "runs", `${hit.runId}.md`),
			"utf8",
		);
		mr = parseKeysTable(ledger).get(hit.key)?.mr;
	} catch {
		// no ledger: link without MR
	}
	return {
		runId: hit.runId,
		key: hit.key,
		...(mr === undefined ? {} : { mr }),
		sandboxed: false,
	};
}

const CODEX_EXE = /^codex(-[\w.-]+)?$/;

function basename(token: string): string {
	return token.slice(token.lastIndexOf("/") + 1);
}

export function isCodexCommand(command: string): boolean {
	const tokens = command.trim().split(/\s+/);
	const first = tokens[0];
	if (!first) return false;
	if (CODEX_EXE.test(basename(first))) return true;
	if (/^(node|bun)(js)?$/.test(basename(first))) {
		const script = tokens.find(
			(token, index) => index > 0 && !token.startsWith("-"),
		);
		return (
			script !== undefined &&
			(CODEX_EXE.test(basename(script)) || script.includes("@openai/codex"))
		);
	}
	return false;
}

export function isUtilityCodexCommand(command: string): boolean {
	const tokens = command.trim().split(/\s+/);
	const first = tokens[0] ?? "";
	const start = /^(node|bun)(js)?$/.test(basename(first)) ? 2 : 1;
	const args = tokens.slice(start).filter((token) => !token.startsWith("-"));
	const flags = tokens.slice(start).filter((token) => token.startsWith("-"));
	return (
		(args[0] !== undefined && UTILITY_SUBCOMMANDS.has(args[0])) ||
		flags.some((flag) => UTILITY_SUBCOMMANDS.has(flag))
	);
}

async function run(argv: string[]): Promise<string> {
	const child = Bun.spawn(argv, { stdout: "pipe", stderr: "ignore" });
	const out = await new Response(child.stdout).text();
	await child.exited;
	return out;
}

export function parseElapsed(text: string): number | undefined {
	const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text);
	if (!match) return undefined;
	const [, days, hours, minutes, seconds] = match;
	return (
		Number(days ?? 0) * 86_400 +
		Number(hours ?? 0) * 3600 +
		Number(minutes) * 60 +
		Number(seconds)
	);
}

interface PsRow {
	pid: number;
	ppid: number;
	pgid: number;
	command: string;
	elapsedSeconds?: number;
}

async function psTable(): Promise<PsRow[]> {
	const text = await run(["ps", "-eo", "pid=,ppid=,pgid=,etime=,args="]);
	const rows: PsRow[] = [];
	for (const row of text.split("\n")) {
		const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(row);
		if (match) {
			const elapsedSeconds = parseElapsed(match[4] as string);
			rows.push({
				pid: Number(match[1]),
				ppid: Number(match[2]),
				pgid: Number(match[3]),
				command: match[5] as string,
				...(elapsedSeconds === undefined ? {} : { elapsedSeconds }),
			});
		}
	}
	return rows;
}

export async function defaultListProcesses(): Promise<CodexProcess[]> {
	const rows = await psTable();
	const codex = rows.filter(
		(row) =>
			row.pid !== process.pid &&
			isCodexCommand(row.command) &&
			!isUtilityCodexCommand(row.command),
	);
	const codexPids = new Set(codex.map((row) => row.pid));
	const roots = codex.filter((row) => !codexPids.has(row.ppid));
	return Promise.all(
		roots.map(async (row) => {
			let cwd: string | undefined;
			try {
				cwd = await readlink(`/proc/${row.pid}/cwd`);
			} catch {
				cwd = undefined;
			}
			return {
				pid: row.pid,
				command: row.command,
				...(cwd === undefined ? {} : { cwd }),
				...(row.elapsedSeconds === undefined
					? {}
					: { startedAtMs: Date.now() - row.elapsedSeconds * 1000 }),
			};
		}),
	);
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

export async function defaultKillProcessTree(
	pid: number,
): Promise<{ ok: boolean; message: string }> {
	if (isUnsafePid(pid)) {
		return { ok: false, message: "Refusing to stop an unsafe process id" };
	}
	const rows = await psTable();
	const children = new Map<number, number[]>();
	for (const row of rows) {
		children.set(row.ppid, [...(children.get(row.ppid) ?? []), row.pid]);
	}
	const tree: number[] = [];
	const visit = (current: number) => {
		for (const child of children.get(current) ?? []) visit(child);
		tree.push(current);
	};
	visit(pid);
	const self = rows.find((row) => row.pid === process.pid);
	if (tree.includes(process.pid) || self?.pgid === pid) {
		return {
			ok: false,
			message: "Refusing to stop the monitor process or its ancestor",
		};
	}
	for (const target of tree) {
		try {
			process.kill(target, "SIGTERM");
		} catch {
			// already gone
		}
	}
	for (let i = 0; i < 20 && tree.some(alive); i++) await sleep(100);
	const survivors = tree.filter(alive);
	for (const target of survivors) {
		try {
			process.kill(target, "SIGKILL");
		} catch {
			// already gone
		}
	}
	if (survivors.length > 0) await sleep(200);
	const remaining = tree.filter(alive);
	return remaining.length === 0
		? { ok: true, message: `Stopped Codex process tree rooted at ${pid}` }
		: {
				ok: false,
				message: `Could not stop process(es) ${remaining.join(", ")}`,
			};
}

export function createCodexCliProvider(
	options: CodexCliProviderOptions = {},
): SessionProvider {
	const env = options.env ?? process.env;
	const codexDir = (): string =>
		options.codexDir ?? (env.CODEX_HOME?.trim() || join(homedir(), ".codex"));
	const listProcesses = options.listProcesses ?? defaultListProcesses;
	const killProcessTree = options.killProcessTree ?? defaultKillProcessTree;

	const headCache: HeadCache = new Map();
	const stateCache = new Map<string, RolloutState>();

	async function stateFor(path: string): Promise<RolloutState> {
		let state = stateCache.get(path);
		const size = (await stat(path)).size;
		if (!state || size < state.byteOffset) {
			state = newRolloutState();
			stateCache.set(path, state);
		}
		if (size > state.byteOffset) {
			const handle = await open(path, "r");
			try {
				const buffer = Buffer.alloc(size - state.byteOffset);
				const { bytesRead } = await handle.read(
					buffer,
					0,
					buffer.length,
					state.byteOffset,
				);
				const chunk = buffer.subarray(0, bytesRead);
				const end = chunk.lastIndexOf(0x0a);
				if (end >= 0) {
					advanceRollout(state, chunk.subarray(0, end + 1).toString("utf8"));
					state.byteOffset += end + 1;
				}
			} finally {
				await handle.close();
			}
		}
		return state;
	}

	async function collect() {
		const dir = codexDir();
		if (!existsSync(dir)) return { mode: "absent" as const, matches: [] };
		let logs: RolloutHead[];
		try {
			logs = await discoverRollouts(join(dir, "sessions"), headCache);
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
				return { mode: "available" as const, matches: [] };
			}
			return {
				mode: "failed" as const,
				message: sanitizeMessage(reasonOf(error)),
				matches: [],
			};
		}
		let procs: CodexProcess[];
		try {
			procs = await listProcesses();
		} catch (error) {
			return {
				mode: "failed" as const,
				message: sanitizeMessage(
					`Could not scan for live codex processes: ${reasonOf(error)}`,
				),
				matches: [],
			};
		}
		return {
			mode: "available" as const,
			matches: matchProcesses(logs, procs),
		};
	}

	return {
		id: PROVIDER_ID,
		async listSessions(now) {
			const found = await collect();
			if (found.mode !== "available") {
				return {
					mode: found.mode,
					...("message" in found && found.message
						? { message: found.message }
						: {}),
					sessions: [],
				};
			}
			const idleLimit = resolveIdleLimit(options.idleLimitMinutes, env);
			const stateRoot =
				options.stateRoot ??
				(options.repoRoot === undefined
					? undefined
					: resolveStateRoot(env, options.repoRoot));
			const links =
				stateRoot === undefined ? [] : await loadWorkerLinks(stateRoot);
			const sessions: AgentSession[] = [];
			const warnings: string[] = [];
			let malformed = 0;

			for (const { log, proc } of found.matches) {
				let parsed: RolloutState;
				try {
					parsed = await stateFor(log.path);
				} catch (error) {
					warnings.push(`Skipped session ${log.id}: ${reasonOf(error)}`);
					continue;
				}
				malformed += parsed.malformed;
				const startedMs = Date.parse(
					parsed.startedAt ?? parsed.firstTimestamp ?? "",
				);
				const started = Number.isNaN(startedMs) ? log.mtimeMs : startedMs;
				const idleMinutes = Math.max(
					0,
					Math.floor((now.getTime() - log.mtimeMs) / 60_000),
				);
				const cwd = proc.cwd ?? log.cwd;
				const delivery =
					stateRoot === undefined
						? undefined
						: await linkDelivery(stateRoot, links, cwd);
				const counters = parsed.tokens;
				const repo = normalizeRepoName(cwd);
				sessions.push({
					id: `${PROVIDER_ID}:${log.id}`,
					provider: PROVIDER_ID,
					runtime: "local",
					status: idleMinutes >= idleLimit ? "idle" : "active",
					startedAt: new Date(started).toISOString(),
					durationSeconds: Math.max(
						0,
						Math.floor((now.getTime() - started) / 1000),
					),
					task: parsed.task ?? parsed.responseTask ?? "Codex session",
					currentActivity: parsed.activity ?? "Waiting for first event",
					...(repo === undefined ? {} : { repo }),
					...(cwd && isAbsolute(cwd) ? { workspacePath: cwd } : {}),
					tokens: counters
						? {
								available: true,
								totalTokens: counters.total,
								inputTokens: counters.input,
								outputTokens: counters.output,
								cacheReadTokens: counters.cached,
							}
						: { available: false, reason: "No token counts in rollout log" },
					capabilities: {
						canKill: !isUnsafePid(proc.pid),
						...(isUnsafePid(proc.pid)
							? { killReason: "Process id is not safe to stop" }
							: {}),
						hasTokens: counters !== undefined,
						hasLiveActivity: true,
					},
					...(delivery === undefined ? {} : { delivery }),
				});
			}
			const live = new Set(found.matches.map((entry) => entry.log.path));
			for (const path of stateCache.keys()) {
				if (!live.has(path)) stateCache.delete(path);
			}
			if (malformed > 0) {
				warnings.push(`Skipped ${malformed} malformed rollout log line(s)`);
			}
			return {
				mode: "available",
				...(warnings.length > 0
					? { message: sanitizeMessage(warnings.join("; ")) }
					: {}),
				sessions,
			};
		},

		async stopSession(sessionId) {
			const prefix = `${PROVIDER_ID}:`;
			const id = sessionId.startsWith(prefix)
				? sessionId.slice(prefix.length)
				: "";
			if (!SESSION_ID.test(id)) {
				return { ok: false, message: "Not a Codex CLI session id" };
			}
			const found = await collect();
			if (found.mode !== "available") {
				return {
					ok: false,
					message: sanitizeMessage(
						("message" in found && found.message) ||
							"Codex sessions are unavailable",
					),
				};
			}
			const match = found.matches.find((entry) => entry.log.id === id);
			if (match && isUnsafePid(match.proc.pid)) {
				return { ok: false, message: "Refusing to stop an unsafe process id" };
			}
			if (!match) {
				return {
					ok: false,
					message: "No live Codex process matches that session",
				};
			}
			try {
				const result = await killProcessTree(match.proc.pid);
				return { ok: result.ok, message: sanitizeMessage(result.message) };
			} catch (error) {
				return { ok: false, message: sanitizeMessage(reasonOf(error)) };
			}
		},
	};
}
