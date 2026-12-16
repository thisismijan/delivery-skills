import { execFileSync } from "node:child_process";
import { z } from "zod";
import { sanitizeMessage } from "./monitor-types";

export const EmergencyStopRequest = z.object({
	sessions: z.boolean().default(true),
	workers: z.boolean().default(true),
	claudeDesktop: z.boolean().default(false),
	cursorIde: z.boolean().default(false),
	force: z.boolean().default(false),
});

export type EmergencyStopOptions = z.infer<typeof EmergencyStopRequest>;

export type EmergencyStopCategory =
	| "session"
	| "worker"
	| "claude-desktop"
	| "cursor-ide";

export type EmergencyStopStatus = "stopped" | "skipped" | "failed";

export interface EmergencyStopResultItem {
	id: string;
	category: EmergencyStopCategory;
	ok: boolean;
	status: EmergencyStopStatus;
	message: string;
}

export interface ProcessEntry {
	pid: number;
	ppid: number;
	pgid: number;
	command: string;
}

export interface EmergencyStopExecutorDeps {
	selfPid?: number;
	readProcessTable?: () => ProcessEntry[];
	isPidAlive?: (pid: number) => boolean;
	signal?: (pid: number, sig: NodeJS.Signals) => void;
	sleep?: (ms: number) => Promise<void>;
	scheduleDeferred?: (fn: () => void, delayMs: number) => void;
	graceMs?: number;
	pollMs?: number;
	deferredDelayMs?: number;
}

export interface EmergencyStopExecutor {
	stopSystemTargets(
		options: EmergencyStopOptions,
	): Promise<EmergencyStopResultItem[]>;
}

const DEFAULT_GRACE_MS = 2_000;
const DEFAULT_POLL_MS = 80;
const DEFAULT_DEFERRED_DELAY_MS = 150;

const CURSOR_MAIN_APP_RE =
	/(?:^|\s|\/)Cursor\.app\/Contents\/MacOS\/Cursor(?:\s|$)/;
const CLAUDE_MAIN_APP_RE =
	/(?:^|\s|\/)Claude\.app\/Contents\/MacOS\/Claude(?:\s|$)/;
const CLAUDE_LINUX_APP_RE = /(?:^|\/)claude-desktop(?:\s|$)/;
const CURSOR_AGENT_WORKER_RE =
	/anysphere\.cursor-agent-worker|(?:cursor-agent|agent-cli)[^\n]*\bworker\s+start\b/;
const CLAUDE_CHILD_AGENT_RE =
	/(?:^|\/)claude(?:\s|$)|claude-code|local-agent-mode/;
const ELECTRON_HELPER_RE =
	/Helper(?:\s+\((?:Renderer|GPU|Plugin)\))?\.app|crashpad|chrome_crashpad/;

export function readSystemProcessTable(): ProcessEntry[] {
	const out = execFileSync("ps", ["-eo", "pid=,ppid=,pgid=,args="], {
		encoding: "utf8",
	});
	const rows: ProcessEntry[] = [];
	for (const line of out.split("\n")) {
		const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
		if (!match) continue;
		const pid = Number(match[1]);
		const ppid = Number(match[2]);
		const pgid = Number(match[3]);
		const command = (match[4] ?? "").trim();
		if (
			Number.isInteger(pid) &&
			Number.isInteger(ppid) &&
			Number.isInteger(pgid) &&
			pid > 0 &&
			command !== ""
		) {
			rows.push({ pid, ppid, pgid, command });
		}
	}
	return rows;
}

function defaultIsPidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code === "EPERM";
	}
}

function defaultSignal(pid: number, sig: NodeJS.Signals): void {
	try {
		process.kill(pid, sig);
	} catch {
		// Already exited or inaccessible; liveness check reports the final status.
	}
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultScheduleDeferred(fn: () => void, delayMs: number): void {
	const timer = setTimeout(fn, delayMs);
	if (typeof timer.unref === "function") timer.unref();
}

export function isAncestorPid(
	candidateAncestor: number,
	descendant: number,
	table: readonly ProcessEntry[],
): boolean {
	if (candidateAncestor === descendant) return true;
	const byPid = new Map<number, ProcessEntry>();
	for (const row of table) byPid.set(row.pid, row);
	const visited = new Set<number>();
	let current = descendant;
	while (current > 1 && !visited.has(current)) {
		visited.add(current);
		const entry = byPid.get(current);
		if (!entry) return false;
		if (entry.ppid === candidateAncestor) return true;
		current = entry.ppid;
	}
	return false;
}

export function collectDescendants(
	rootPid: number,
	table: readonly ProcessEntry[],
): number[] {
	const tree = new Set<number>([rootPid]);
	for (let grew = true; grew; ) {
		grew = false;
		for (const row of table) {
			if (tree.has(row.ppid) && !tree.has(row.pid)) {
				tree.add(row.pid);
				grew = true;
			}
		}
	}
	return [...tree];
}

export function isCursorMainApp(command: string): boolean {
	return CURSOR_MAIN_APP_RE.test(command) && !ELECTRON_HELPER_RE.test(command);
}

export function isClaudeMainApp(command: string): boolean {
	return (
		(CLAUDE_MAIN_APP_RE.test(command) || CLAUDE_LINUX_APP_RE.test(command)) &&
		!ELECTRON_HELPER_RE.test(command)
	);
}

export function isCursorAgentWorker(command: string): boolean {
	return CURSOR_AGENT_WORKER_RE.test(command);
}

export function isClaudeDesktopChildAgent(
	entry: ProcessEntry,
	claudeAppPids: readonly number[],
	table: readonly ProcessEntry[],
): boolean {
	if (claudeAppPids.length === 0) return false;
	if (isClaudeMainApp(entry.command)) return false;
	if (ELECTRON_HELPER_RE.test(entry.command)) return false;
	if (!CLAUDE_CHILD_AGENT_RE.test(entry.command)) return false;
	return claudeAppPids.some((appPid) =>
		isAncestorPid(appPid, entry.pid, table),
	);
}

function summarizeWorkerLabel(command: string): string {
	const dirMatch = /--worker-dir\s+([^\s]+)/.exec(command);
	if (dirMatch?.[1]) {
		const parts = dirMatch[1].split("/").filter(Boolean);
		const name = parts[parts.length - 1];
		if (name) return `cursor-agent-worker (${name})`;
	}
	if (isCursorAgentWorker(command)) return "cursor-agent-worker";
	return "claude-desktop child agent";
}

export function createEmergencyStopExecutor(
	deps: EmergencyStopExecutorDeps = {},
): EmergencyStopExecutor {
	const selfPid = deps.selfPid ?? process.pid;
	const readProcessTable = deps.readProcessTable ?? readSystemProcessTable;
	const isPidAlive = deps.isPidAlive ?? defaultIsPidAlive;
	const signal = deps.signal ?? defaultSignal;
	const sleep = deps.sleep ?? defaultSleep;
	const scheduleDeferred = deps.scheduleDeferred ?? defaultScheduleDeferred;
	const graceMs = deps.graceMs ?? DEFAULT_GRACE_MS;
	const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
	const deferredDelayMs = deps.deferredDelayMs ?? DEFAULT_DEFERRED_DELAY_MS;

	async function stopProcessTree(
		rootPid: number,
		table: readonly ProcessEntry[],
		force: boolean,
		label: string,
	): Promise<{ ok: boolean; status: EmergencyStopStatus; message: string }> {
		if (!Number.isInteger(rootPid) || rootPid <= 1 || rootPid === selfPid) {
			return {
				ok: false,
				status: "skipped",
				message: `Refusing to stop protected process ${rootPid}`,
			};
		}
		if (isAncestorPid(rootPid, selfPid, table)) {
			// The monitor itself runs inside this app's terminal/process tree.
			// Defer signaling so the HTTP response flushes cleanly to the UI first.
			scheduleDeferred(() => {
				signal(rootPid, force ? "SIGKILL" : "SIGTERM");
			}, deferredDelayMs);
			return {
				ok: true,
				status: "stopped",
				message: `${label} shutdown scheduled (PID ${rootPid}; monitor runs inside this app)`,
			};
		}
		const tree = collectDescendants(rootPid, table).filter(
			(pid) => pid > 1 && pid !== selfPid,
		);
		const firstSignal: NodeJS.Signals = force ? "SIGKILL" : "SIGTERM";
		for (const pid of tree) signal(pid, firstSignal);

		const deadline = Date.now() + (force ? Math.min(graceMs, 500) : graceMs);
		while (Date.now() < deadline && tree.some((pid) => isPidAlive(pid))) {
			await sleep(pollMs);
		}
		if (!force && tree.some((pid) => isPidAlive(pid))) {
			for (const pid of tree) {
				if (isPidAlive(pid)) signal(pid, "SIGKILL");
			}
			const killDeadline = Date.now() + 500;
			while (Date.now() < killDeadline && tree.some((pid) => isPidAlive(pid))) {
				await sleep(pollMs);
			}
		}
		const survivors = tree.filter((pid) => isPidAlive(pid));
		if (survivors.length > 0) {
			return {
				ok: false,
				status: "failed",
				message: `${label} (PID ${rootPid}) did not exit`,
			};
		}
		return {
			ok: true,
			status: "stopped",
			message: `Stopped ${label} (PID ${rootPid})`,
		};
	}

	return {
		async stopSystemTargets(
			options: EmergencyStopOptions,
		): Promise<EmergencyStopResultItem[]> {
			if (!options.workers && !options.claudeDesktop && !options.cursorIde) {
				return [];
			}
			let table: ProcessEntry[];
			try {
				table = readProcessTable();
			} catch (error) {
				const message = sanitizeMessage(
					error instanceof Error ? error.message : String(error),
				);
				return [
					{
						id: "system:process-table",
						category: options.workers
							? "worker"
							: options.claudeDesktop
								? "claude-desktop"
								: "cursor-ide",
						ok: false,
						status: "failed",
						message: `Could not inspect local processes: ${message}`,
					},
				];
			}

			const results: EmergencyStopResultItem[] = [];
			const seenPids = new Set<number>();
			const claudeApps = table.filter((row) => isClaudeMainApp(row.command));
			const claudeAppPids = claudeApps.map((row) => row.pid);
			const cursorApps = table.filter((row) => isCursorMainApp(row.command));

			if (options.workers) {
				const workerRows = table.filter(
					(row) =>
						isCursorAgentWorker(row.command) ||
						isClaudeDesktopChildAgent(row, claudeAppPids, table),
				);
				if (workerRows.length === 0) {
					results.push({
						id: "workers:none",
						category: "worker",
						ok: true,
						status: "skipped",
						message: "No running workspace or desktop agent workers found",
					});
				} else {
					for (const row of workerRows) {
						if (seenPids.has(row.pid)) continue;
						seenPids.add(row.pid);
						const label = summarizeWorkerLabel(row.command);
						const outcome = await stopProcessTree(
							row.pid,
							table,
							options.force,
							label,
						);
						results.push({
							id: `worker:${row.pid}`,
							category: "worker",
							...outcome,
						});
					}
				}
			}

			if (options.claudeDesktop) {
				if (claudeApps.length === 0) {
					results.push({
						id: "app:claude-desktop",
						category: "claude-desktop",
						ok: true,
						status: "skipped",
						message: "Claude Desktop is not running",
					});
				} else {
					for (const app of claudeApps) {
						if (seenPids.has(app.pid)) continue;
						seenPids.add(app.pid);
						const outcome = await stopProcessTree(
							app.pid,
							table,
							options.force,
							"Claude Desktop",
						);
						results.push({
							id: `app:claude-desktop:${app.pid}`,
							category: "claude-desktop",
							...outcome,
						});
					}
				}
			}

			if (options.cursorIde) {
				if (cursorApps.length === 0) {
					results.push({
						id: "app:cursor-ide",
						category: "cursor-ide",
						ok: true,
						status: "skipped",
						message: "Cursor IDE is not running",
					});
				} else {
					for (const app of cursorApps) {
						if (seenPids.has(app.pid)) continue;
						seenPids.add(app.pid);
						const outcome = await stopProcessTree(
							app.pid,
							table,
							options.force,
							"Cursor IDE",
						);
						results.push({
							id: `app:cursor-ide:${app.pid}`,
							category: "cursor-ide",
							...outcome,
						});
					}
				}
			}

			return results;
		},
	};
}
