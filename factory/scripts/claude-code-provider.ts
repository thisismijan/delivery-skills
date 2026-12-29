import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { DEFAULT_WORKER_IDLE_MINUTES } from "./config";
import { parseKeysTable } from "./delivery-worker-provider";
import { resolveStateRoot } from "./improvement-state";
import {
	type AgentSession,
	type SessionProvider,
	normalizeRepoName,
	sanitizeMessage,
} from "./monitor-types";
import { assertSafeRunId } from "./run-spend";
import { WorkerDispatch } from "./worker-watch";

export interface ClaudeCodeProviderOptions {
	claudeDir?: string;
	repoRoot?: string;
	stateRoot?: string;
	env?: Record<string, string | undefined>;
	isPidAlive?: (pid: number) => boolean;
	killProcessTree?: (pid: number) => Promise<{ ok: boolean; message: string }>;
	idleLimitMinutes?: number;
}

const PROVIDER_ID = "claude-code";
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const isSafeId = (id: string): boolean =>
	SAFE_ID_PATTERN.test(id) && !id.includes("..");
const TASK_LIMIT = 200;
const KILL_WAIT_MS = 5000;
const KILL_POLL_MS = 100;

interface LiveSessionFile {
	file: string;
	pid: number;
	sessionId: string;
	cwd: string;
	startedAtMs: number | undefined;
}

interface Usage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

interface TranscriptLastEvent {
	kind: "user" | "needs_input_tool" | "tool_use" | "end_turn";
	toolName?: string;
	at: number;
	seq: number;
}

interface TranscriptSummary {
	task: string | undefined;
	activity: string | undefined;
	usage: Usage | undefined;
	lastModifiedMs: number | undefined;
	lastEvent?: TranscriptLastEvent;
	found: boolean;
}

const INPUT_TOOL_NAMES = new Set([
	"askuserquestion",
	"ask_user",
	"ask_question",
	"askquestion",
	"exitplanmode",
]);
const PENDING_TOOL_APPROVAL_MS = 15_000;

const isStoppablePid = (pid: number): boolean =>
	Number.isInteger(pid) && pid > 1 && pid !== process.pid;

const reasonOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

export function defaultIsPidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code === "EPERM";
	}
}

function listProcesses(): { pid: number; ppid: number; pgid: number }[] {
	const out = execFileSync("ps", ["-eo", "pid=,ppid=,pgid="], {
		encoding: "utf8",
	});
	return out
		.split("\n")
		.map((line) => line.trim().split(/\s+/).map(Number))
		.filter((cols) => cols.length === 3 && cols.every(Number.isInteger))
		.map(([pid, ppid, pgid]) => ({
			pid: pid as number,
			ppid: ppid as number,
			pgid: pgid as number,
		}));
}

function signal(pid: number, sig: NodeJS.Signals): void {
	try {
		process.kill(pid, sig);
	} catch {
		// Already gone or not ours to signal; the liveness poll reports the outcome.
	}
}

export async function defaultKillProcessTree(
	pid: number,
): Promise<{ ok: boolean; message: string }> {
	if (!Number.isInteger(pid) || pid <= 1) {
		return { ok: false, message: "Refusing to stop an invalid process id" };
	}
	const table = listProcesses();
	const tree = new Set<number>([pid]);
	for (let grew = true; grew; ) {
		grew = false;
		for (const row of table) {
			if (tree.has(row.ppid) && !tree.has(row.pid)) {
				tree.add(row.pid);
				grew = true;
			}
		}
	}
	const leadsGroup = table.some((row) => row.pid === pid && row.pgid === pid);
	const monitorInGroup = table.some(
		(row) => row.pid === process.pid && row.pgid === pid,
	);
	if (tree.has(process.pid) || (leadsGroup && monitorInGroup)) {
		return {
			ok: false,
			message: "Refusing to stop the monitor process or its ancestor",
		};
	}
	const send = (sig: NodeJS.Signals) => {
		if (leadsGroup) signal(-pid, sig);
		for (const member of tree) signal(member, sig);
	};
	const survivors = () =>
		[...tree].filter((member) => defaultIsPidAlive(member));

	send("SIGTERM");
	const deadline = Date.now() + KILL_WAIT_MS;
	while (survivors().length > 0 && Date.now() < deadline) {
		await Bun.sleep(KILL_POLL_MS);
	}
	const stubborn = survivors();
	if (stubborn.length === 0) {
		return { ok: true, message: `Stopped process tree of ${pid}` };
	}
	send("SIGKILL");
	await Bun.sleep(KILL_POLL_MS * 2);
	const remaining = survivors();
	return remaining.length === 0
		? { ok: true, message: `Force-killed process tree of ${pid}` }
		: {
				ok: false,
				message: `Could not stop ${remaining.length} process(es) in the tree of ${pid}`,
			};
}

function resolveIdleLimit(
	explicit: number | undefined,
	env: Record<string, string | undefined>,
): number {
	if (explicit !== undefined) return explicit;
	const raw = env.WORKER_IDLE_MINUTES?.trim();
	if (raw && /^\d+$/.test(raw) && Number(raw) >= 1) return Number(raw);
	return DEFAULT_WORKER_IDLE_MINUTES;
}

function parseStartedAt(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) {
		return value < 1e11 ? value * 1000 : value;
	}
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Date.parse(value);
		if (!Number.isNaN(parsed)) return parsed;
		if (/^\d+$/.test(value)) return parseStartedAt(Number(value));
	}
	return undefined;
}

async function readSessionFiles(
	claudeDir: string,
	warnings: string[],
): Promise<LiveSessionFile[]> {
	const sessionsDir = join(claudeDir, "sessions");
	let names: string[];
	try {
		names = (await readdir(sessionsDir)).filter((n) => n.endsWith(".json"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
		throw error;
	}
	const sessions: LiveSessionFile[] = [];
	for (const name of names.sort()) {
		try {
			const parsed: unknown = JSON.parse(
				await readFile(join(sessionsDir, name), "utf8"),
			);
			if (parsed === null || typeof parsed !== "object") {
				throw new Error("not an object");
			}
			const record = parsed as Record<string, unknown>;
			if (typeof record.pid !== "number" || !Number.isInteger(record.pid)) {
				throw new Error("missing numeric pid");
			}
			if (typeof record.sessionId !== "string" || !isSafeId(record.sessionId)) {
				throw new Error("missing or unsafe sessionId");
			}
			sessions.push({
				file: name,
				pid: record.pid,
				sessionId: record.sessionId,
				cwd: typeof record.cwd === "string" ? record.cwd : "",
				startedAtMs: parseStartedAt(record.startedAt),
			});
		} catch (error) {
			warnings.push(`Skipped session file ${name}: ${reasonOf(error)}`);
		}
	}
	return sessions;
}

async function findTranscript(
	claudeDir: string,
	session: LiveSessionFile,
): Promise<{ main: string | undefined; subagentsDir: string | undefined }> {
	const projects = join(claudeDir, "projects");
	const candidates = [session.cwd.replace(/[^A-Za-z0-9]/g, "-")];
	let projectDir: string | undefined;
	for (const encoded of candidates) {
		if (
			encoded &&
			existsSync(join(projects, encoded, `${session.sessionId}.jsonl`))
		) {
			projectDir = join(projects, encoded);
		}
	}
	if (projectDir === undefined) {
		try {
			for (const entry of await readdir(projects)) {
				if (existsSync(join(projects, entry, `${session.sessionId}.jsonl`))) {
					projectDir = join(projects, entry);
					break;
				}
			}
		} catch {
			return { main: undefined, subagentsDir: undefined };
		}
	}
	if (projectDir === undefined) {
		return { main: undefined, subagentsDir: undefined };
	}
	return {
		main: join(projectDir, `${session.sessionId}.jsonl`),
		subagentsDir: join(projectDir, session.sessionId, "subagents"),
	};
}

function userText(message: unknown): string | undefined {
	const content = (message as { content?: unknown } | undefined)?.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return undefined;
	const parts = content
		.filter(
			(block): block is { type: string; text: string } =>
				block?.type === "text" && typeof block.text === "string",
		)
		.map((block) => block.text);
	return parts.length > 0 ? parts.join(" ") : undefined;
}

function usageOf(raw: unknown): Usage | undefined {
	if (raw === null || typeof raw !== "object") return undefined;
	const record = raw as Record<string, unknown>;
	const num = (key: string) =>
		typeof record[key] === "number" && Number.isFinite(record[key])
			? (record[key] as number)
			: 0;
	return {
		input: num("input_tokens"),
		output: num("output_tokens"),
		cacheRead: num("cache_read_input_tokens"),
		cacheWrite: num("cache_creation_input_tokens"),
	};
}

const usageTotal = (usage: Usage): number =>
	usage.input + usage.output + usage.cacheRead + usage.cacheWrite;

async function summarizeTranscripts(
	files: string[],
	mainFile: string | undefined,
): Promise<TranscriptSummary> {
	const byMessage = new Map<string, Usage>();
	let task: string | undefined;
	let activity: { text: string; at: number; seq: number } | undefined;
	let lastEvent: TranscriptLastEvent | undefined;
	let seq = 0;
	let lastModifiedMs: number | undefined;

	const recordEvent = (
		kind: TranscriptLastEvent["kind"],
		at: number,
		toolName?: string,
	) => {
		seq += 1;
		if (
			!lastEvent ||
			at > lastEvent.at ||
			(at === lastEvent.at && seq > lastEvent.seq)
		) {
			lastEvent = {
				kind,
				at,
				seq,
				...(toolName === undefined ? {} : { toolName }),
			};
		}
	};

	for (const file of files) {
		let text: string;
		try {
			text = await readFile(file, "utf8");
			const modified = (await stat(file)).mtimeMs;
			lastModifiedMs = Math.max(lastModifiedMs ?? 0, modified);
		} catch {
			continue;
		}
		const isMain = file === mainFile;
		for (const line of text.split("\n")) {
			if (line.trim() === "") continue;
			let row: Record<string, unknown>;
			try {
				const parsed: unknown = JSON.parse(line);
				if (parsed === null || typeof parsed !== "object") continue;
				row = parsed as Record<string, unknown>;
			} catch {
				continue;
			}
			const parsedRowAt =
				typeof row.timestamp === "string"
					? Date.parse(row.timestamp)
					: Number.NaN;
			const rowAt = Number.isNaN(parsedRowAt) ? -1 : parsedRowAt;
			const message = row.message as Record<string, unknown> | undefined;
			if (row.type === "user" && isMain) {
				if (row.isMeta === true || row.isSidechain === true) continue;
				recordEvent("user", rowAt);
				if (task === undefined) {
					const prompt = userText(message)?.trim();
					if (prompt) task = prompt;
				}
			} else if (row.type === "assistant" && message) {
				const usage = usageOf(message.usage);
				if (usage && typeof message.id === "string") {
					const existing = byMessage.get(message.id);
					if (!existing || usageTotal(usage) >= usageTotal(existing)) {
						byMessage.set(message.id, usage);
					}
				}
				const blocks = Array.isArray(message.content) ? message.content : [];
				let label: string | undefined;
				let lastToolName: string | undefined;
				let inputToolName: string | undefined;
				for (const block of blocks) {
					if (block?.type === "tool_use" && typeof block.name === "string") {
						label = `Tool: ${block.name}`;
						lastToolName = block.name;
						if (INPUT_TOOL_NAMES.has(block.name.toLowerCase())) {
							inputToolName = block.name;
						}
					} else if (
						block?.type === "text" &&
						typeof block.text === "string" &&
						block.text.trim() !== "" &&
						label === undefined
					) {
						label = block.text;
					}
				}
				if (isMain) {
					const stopReason =
						typeof message.stop_reason === "string" ? message.stop_reason : "";
					if (inputToolName !== undefined) {
						recordEvent("needs_input_tool", rowAt, inputToolName);
					} else if (stopReason === "tool_use" || lastToolName !== undefined) {
						recordEvent("tool_use", rowAt, lastToolName);
					} else if (stopReason === "end_turn") {
						recordEvent("end_turn", rowAt);
					}
				}
				if (label !== undefined) {
					seq += 1;
					if (
						!activity ||
						rowAt > activity.at ||
						(rowAt === activity.at && seq > activity.seq)
					) {
						activity = { text: label, at: rowAt, seq };
					}
				}
			}
		}
	}

	let usage: Usage | undefined;
	for (const entry of byMessage.values()) {
		usage = {
			input: (usage?.input ?? 0) + entry.input,
			output: (usage?.output ?? 0) + entry.output,
			cacheRead: (usage?.cacheRead ?? 0) + entry.cacheRead,
			cacheWrite: (usage?.cacheWrite ?? 0) + entry.cacheWrite,
		};
	}
	return {
		task,
		activity: activity?.text,
		usage,
		lastModifiedMs,
		...(lastEvent === undefined ? {} : { lastEvent }),
		found: files.length > 0,
	};
}

async function listJsonl(dir: string | undefined): Promise<string[]> {
	if (dir === undefined) return [];
	try {
		return (await readdir(dir))
			.filter((name) => name.endsWith(".jsonl"))
			.sort()
			.map((name) => join(dir, name));
	} catch {
		return [];
	}
}

async function linkDelivery(
	stateRoot: string,
	cwd: string,
): Promise<AgentSession["delivery"] | undefined> {
	const segments = cwd
		.toLowerCase()
		.split(/[\\/]+/)
		.filter(Boolean);
	if (segments.length === 0) return undefined;
	const workersRoot = join(stateRoot, "workers");
	let runs: string[];
	try {
		runs = (await readdir(workersRoot)).sort().reverse();
	} catch {
		return undefined;
	}
	let fallback: AgentSession["delivery"] | undefined;
	for (const run of runs) {
		let runId: string;
		try {
			runId = assertSafeRunId(run);
			const parsed = WorkerDispatch.safeParse(
				JSON.parse(
					await readFile(join(workersRoot, runId, "dispatch.json"), "utf8"),
				),
			);
			if (!parsed.success) continue;
			const worker = parsed.data.workers.find((w) =>
				segments.includes(w.key.toLowerCase()),
			);
			if (!worker) continue;
			let mr: string | undefined;
			try {
				mr = parseKeysTable(
					await readFile(join(stateRoot, "runs", `${runId}.md`), "utf8"),
				).get(worker.key)?.mr;
			} catch {
				mr = undefined;
			}
			const meta = {
				runId,
				key: worker.key,
				...(mr === undefined ? {} : { mr }),
				sandboxed: false,
			};
			if (!worker.finishedAt) return meta;
			fallback ??= meta;
		} catch {
			// A malformed run never blocks linkage to a healthy one.
		}
	}
	return fallback;
}

export function createClaudeCodeProvider(
	options: ClaudeCodeProviderOptions = {},
): SessionProvider {
	const claudeDir = options.claudeDir ?? join(homedir(), ".claude");
	const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
	const killProcessTree = options.killProcessTree ?? defaultKillProcessTree;

	return {
		id: PROVIDER_ID,
		async listSessions(now) {
			if (!existsSync(claudeDir)) return { mode: "absent", sessions: [] };
			const env = options.env ?? process.env;
			const idleLimitMinutes = resolveIdleLimit(options.idleLimitMinutes, env);
			const stateRoot =
				options.stateRoot ??
				resolveStateRoot(env, options.repoRoot ?? process.cwd());
			const warnings: string[] = [];
			let files: LiveSessionFile[];
			try {
				files = await readSessionFiles(claudeDir, warnings);
			} catch (error) {
				return {
					mode: "failed",
					message: sanitizeMessage(reasonOf(error)),
					sessions: [],
				};
			}

			const sessions: AgentSession[] = [];
			for (const file of files) {
				if (file.pid <= 0 || !isPidAlive(file.pid)) continue;
				try {
					const located = await findTranscript(claudeDir, file);
					const transcripts = located.main
						? [...(await listJsonl(located.subagentsDir)), located.main]
						: [];
					const summary = await summarizeTranscripts(transcripts, located.main);
					const startedMs =
						file.startedAtMs ?? summary.lastModifiedMs ?? now.getTime();
					const idleMinutes =
						summary.lastModifiedMs === undefined
							? 0
							: Math.max(
									0,
									Math.floor((now.getTime() - summary.lastModifiedMs) / 60_000),
								);
					const status = idleMinutes >= idleLimitMinutes ? "idle" : "active";
					const taskText = summary.task ? sanitizeMessage(summary.task) : "";
					const delivery = await linkDelivery(stateRoot, file.cwd);
					const tokens: AgentSession["tokens"] = summary.usage
						? {
								available: true,
								totalTokens: usageTotal(summary.usage),
								inputTokens: summary.usage.input,
								outputTokens: summary.usage.output,
								cacheReadTokens: summary.usage.cacheRead,
								cacheWriteTokens: summary.usage.cacheWrite,
							}
						: {
								available: false,
								reason: summary.found
									? "No token usage in transcript yet"
									: "No project transcript found",
							};
					const repo = normalizeRepoName(file.cwd);
					let attention: AgentSession["attention"];
					if (summary.lastEvent?.kind === "needs_input_tool") {
						attention = {
							state: "needs_input",
							reason: sanitizeMessage(
								`Waiting for user response (${summary.lastEvent.toolName ?? "question"})`,
							),
						};
					} else if (
						summary.lastEvent?.kind === "tool_use" &&
						summary.lastModifiedMs !== undefined &&
						now.getTime() - summary.lastModifiedMs >= PENDING_TOOL_APPROVAL_MS
					) {
						attention = {
							state: "needs_input",
							reason: sanitizeMessage(
								`Waiting for tool approval (${summary.lastEvent.toolName ?? "tool"})`,
							),
						};
					} else if (summary.lastEvent?.kind === "end_turn") {
						attention = {
							state: "finished_unviewed",
							reason: "Finished turn — awaiting review",
						};
					}
					sessions.push({
						id: `${PROVIDER_ID}:${file.sessionId}`,
						provider: PROVIDER_ID,
						runtime: "local",
						status,
						startedAt: new Date(startedMs).toISOString(),
						durationSeconds: Math.max(
							0,
							Math.floor((now.getTime() - startedMs) / 1000),
						),
						task:
							taskText && taskText !== "Unknown error"
								? taskText
								: `Claude Code session ${file.sessionId}`,
						currentActivity: summary.activity
							? sanitizeMessage(summary.activity)
							: summary.found
								? status === "idle"
									? `Idle for ${idleMinutes}m`
									: "Waiting for assistant activity"
								: "Waiting for transcript",
						...(repo === undefined ? {} : { repo }),
						...(isAbsolute(file.cwd) ? { workspacePath: file.cwd } : {}),
						...(attention === undefined ? {} : { attention }),
						tokens,
						capabilities: {
							canKill: isStoppablePid(file.pid),
							...(isStoppablePid(file.pid)
								? {}
								: { killReason: "Protected process cannot be stopped" }),
							hasTokens: tokens.available,
							hasLiveActivity: summary.activity !== undefined,
						},
						...(delivery === undefined ? {} : { delivery }),
					});
				} catch (error) {
					warnings.push(
						`Skipped session ${file.sessionId}: ${reasonOf(error)}`,
					);
				}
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
			if (!isSafeId(id)) {
				return { ok: false, message: "Not a Claude Code session id" };
			}
			if (!existsSync(claudeDir)) {
				return { ok: false, message: "Claude Code directory not found" };
			}
			let files: LiveSessionFile[];
			try {
				files = await readSessionFiles(claudeDir, []);
			} catch (error) {
				return { ok: false, message: sanitizeMessage(reasonOf(error)) };
			}
			const matches = files.filter((file) => file.sessionId === id);
			if (matches.length === 0) {
				return { ok: false, message: "Session not found" };
			}
			const target = matches.find(
				(file) => isStoppablePid(file.pid) && isPidAlive(file.pid),
			);
			if (!target) {
				if (
					matches.some((file) => !Number.isInteger(file.pid) || file.pid <= 0)
				) {
					return { ok: false, message: "Session has an invalid process id" };
				}
				if (matches.some((file) => !isStoppablePid(file.pid))) {
					return {
						ok: false,
						message: "Refusing to stop PID 1 or the monitor itself",
					};
				}
				return { ok: false, message: "Session process is no longer running" };
			}
			try {
				const result = await killProcessTree(target.pid);
				return { ok: result.ok, message: sanitizeMessage(result.message) };
			} catch (error) {
				return {
					ok: false,
					message: sanitizeMessage(
						`Failed to stop session: ${reasonOf(error)}`,
					),
				};
			}
		},
	};
}
