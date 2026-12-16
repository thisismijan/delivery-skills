import { type Dirent, existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_WORKER_IDLE_MINUTES } from "./config";
import { resolveStateRoot } from "./improvement-state";
import {
	type AgentSession,
	type SessionProvider,
	normalizeRepoName,
	sanitizeMessage,
} from "./monitor-types";
import { assertSafeRunId, readSpend } from "./run-spend";
import { type SandboxHost, loadSandbox, stopSandbox } from "./sandbox-run";
import {
	WorkerDispatch,
	isTerminalStatus,
	journalStatus,
	watchWorkers,
} from "./worker-watch";

interface KeysRow {
	title: string;
	mr?: string;
	status?: string;
}

const PLACEHOLDER_MR = new Set(["", "-", "--", "none", "n/a"]);

function splitRow(line: string): string[] {
	return line
		.trim()
		.replace(/^\|/, "")
		.replace(/\|$/, "")
		.split(/(?<!\\)\|/)
		.map((cell) => cell.replaceAll("\\|", "|").trim());
}

export function parseKeysTable(markdown: string): Map<string, KeysRow> {
	const rows = new Map<string, KeysRow>();
	const lines = markdown.split("\n");
	const start = lines.findIndex((line) => line.trim() === "## Keys");
	if (start < 0) return rows;
	let columns: Record<string, number> | undefined;
	for (const line of lines.slice(start + 1)) {
		const text = line.trim();
		if (text.startsWith("#")) break;
		if (!text.startsWith("|")) {
			if (columns) break;
			continue;
		}
		const cells = splitRow(text);
		if (!columns) {
			columns = Object.fromEntries(
				cells.map((cell, index) => [cell.toLowerCase(), index]),
			);
			continue;
		}
		if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
		const cell = (name: string): string | undefined => {
			const index = columns?.[name];
			return index === undefined ? undefined : cells[index];
		};
		const key = cell("key");
		if (!key) continue;
		const mr = cell("mr");
		const status = cell("status");
		rows.set(key, {
			title: cell("title") ?? "",
			...(mr === undefined || PLACEHOLDER_MR.has(mr.toLowerCase())
				? {}
				: { mr }),
			...(status === undefined ? {} : { status }),
		});
	}
	return rows;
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

async function readIfPresent(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch {
		return undefined;
	}
}

const reasonOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

type SandboxState = { ok: true } | { ok: false; reason: string };

function sandboxState(repoRoot: string): SandboxState {
	try {
		return loadSandbox(repoRoot)
			? { ok: true }
			: { ok: false, reason: "Sandbox is not configured" };
	} catch {
		return { ok: false, reason: "Sandbox configuration is invalid" };
	}
}

export type StopSandboxWorker = (
	repoRoot: string,
	runId: string,
	key: string,
) => Promise<{ ok: boolean; message: string }>;

const stopWithHost =
	(host: SandboxHost | undefined): StopSandboxWorker =>
	async (repoRoot, runId, key) => {
		try {
			const result =
				host === undefined
					? stopSandbox(repoRoot, runId, key)
					: stopSandbox(repoRoot, runId, key, host);
			return result.stopped
				? { ok: true, message: `Stopped ${result.name}` }
				: { ok: false, message: `Could not stop ${result.name}` };
		} catch (error) {
			return { ok: false, message: sanitizeMessage(reasonOf(error)) };
		}
	};

export function createDeliveryWorkerProvider(options: {
	repoRoot: string;
	stateRoot?: string;
	env?: Record<string, string | undefined>;
	idleLimitMinutes?: number;
	stopSandboxWorker?: StopSandboxWorker;
	sandboxHost?: SandboxHost;
}): SessionProvider {
	const stopSandboxWorker =
		options.stopSandboxWorker ?? stopWithHost(options.sandboxHost);
	const refuse = (message: string) => ({ ok: false, message });
	const provider: SessionProvider = {
		id: "delivery",
		async stopSession(sessionId) {
			const parts = sessionId.split(":");
			const [prefix, rawRunId, key] = parts;
			if (parts.length !== 3 || prefix !== "delivery" || !rawRunId || !key) {
				return refuse("Not a delivery worker session id");
			}
			let runId: string;
			try {
				runId = assertSafeRunId(rawRunId);
			} catch {
				return refuse("Unsafe run id");
			}
			const sandbox = sandboxState(options.repoRoot);
			if (!sandbox.ok) return refuse(sandbox.reason);
			const listed = await provider.listSessions(new Date());
			const target = listed.sessions.find(
				(session) =>
					session.delivery?.runId === runId && session.delivery.key === key,
			);
			if (!target) return refuse("Worker not found");
			if (target.status === "finished") {
				return refuse("Worker has already finished");
			}
			if (!target.capabilities.canKill) {
				return refuse(
					target.capabilities.killReason ?? "Worker is not killable",
				);
			}
			try {
				const result = await stopSandboxWorker(options.repoRoot, runId, key);
				return { ok: result.ok, message: sanitizeMessage(result.message) };
			} catch (error) {
				return refuse(sanitizeMessage(reasonOf(error)));
			}
		},
		async listSessions(now) {
			const env = options.env ?? process.env;
			const stateRoot =
				options.stateRoot ?? resolveStateRoot(env, options.repoRoot);
			if (!existsSync(stateRoot)) {
				return { mode: "absent", sessions: [] };
			}
			const idleLimitMinutes = resolveIdleLimit(options.idleLimitMinutes, env);
			const sandbox = sandboxState(options.repoRoot);
			const workersRoot = join(stateRoot, "workers");
			let entries: Dirent[];
			try {
				entries = await readdir(workersRoot, { withFileTypes: true });
			} catch (error) {
				if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
					entries = [];
				} else {
					return {
						mode: "failed",
						message: sanitizeMessage(reasonOf(error)),
						sessions: [],
					};
				}
			}
			const sessions: AgentSession[] = [];
			const warnings: string[] = [];

			for (const entry of entries.sort((a, b) =>
				a.name.localeCompare(b.name),
			)) {
				if (!entry.isDirectory()) continue;
				let runId: string;
				try {
					runId = assertSafeRunId(entry.name);
				} catch {
					continue;
				}
				const runDir = join(workersRoot, runId);

				let dispatch: WorkerDispatch;
				try {
					const raw = await readFile(join(runDir, "dispatch.json"), "utf8");
					const parsed = WorkerDispatch.safeParse(JSON.parse(raw));
					if (!parsed.success) {
						throw new Error(parsed.error.issues[0]?.message ?? "invalid shape");
					}
					dispatch = parsed.data;
				} catch (error) {
					warnings.push(
						sanitizeMessage(`Skipped run ${runId}: ${reasonOf(error)}`),
					);
					continue;
				}

				let live: Map<
					string,
					ReturnType<typeof watchWorkers>["workers"][number]
				>;
				try {
					live = new Map(
						watchWorkers({
							workersDir: runDir,
							dispatch,
							now,
							idleLimitMinutes,
						}).workers.map((worker) => [worker.key, worker]),
					);
				} catch (error) {
					warnings.push(
						sanitizeMessage(`Skipped run ${runId}: ${reasonOf(error)}`),
					);
					continue;
				}
				const ledgerText = await readIfPresent(
					join(stateRoot, "runs", `${runId}.md`),
				);
				const ledger = parseKeysTable(ledgerText ?? "");

				let tokensFor: (workerCount: number) => {
					tokens: AgentSession["tokens"];
					runTokens?: number;
				};
				try {
					const record = await readSpend(stateRoot, runId);
					tokensFor = (workerCount) => {
						if (record === null) {
							return {
								tokens: {
									available: false,
									reason: "No spend record for this run",
								},
							};
						}
						if (record.unit !== "tokens") {
							return {
								tokens: {
									available: false,
									reason: `Run spend is tracked in ${record.unit}, not tokens`,
								},
							};
						}
						return workerCount === 1
							? {
									tokens: { available: true, totalTokens: record.spent },
									runTokens: record.spent,
								}
							: {
									tokens: {
										available: false,
										reason: "Run token spend is shared across multiple workers",
									},
									runTokens: record.spent,
								};
					};
				} catch (error) {
					warnings.push(
						sanitizeMessage(
							`Spend record error for run ${runId}: ${reasonOf(error)}`,
						),
					);
					tokensFor = () => ({
						tokens: {
							available: false,
							reason: "Run spend record could not be read",
						},
					});
				}
				const { tokens, runTokens } = tokensFor(dispatch.workers.length);

				for (const worker of dispatch.workers) {
					const journalText = await readIfPresent(
						join(runDir, `${worker.key}.md`),
					);
					const hasLiveActivity = journalText !== undefined;
					const status =
						journalText === undefined
							? undefined
							: parseKeysTable(journalText).get(worker.key)?.status ||
								journalStatus(journalText, worker.key) ||
								undefined;
					const watched = live.get(worker.key);
					const dispatched = Date.parse(worker.dispatchedAt);

					let state: AgentSession["status"];
					let durationSeconds: number;
					if (worker.finishedAt) {
						state = "finished";
						durationSeconds = Math.floor(
							(Date.parse(worker.finishedAt) - dispatched) / 1000,
						);
					} else {
						state = isTerminalStatus(status ?? null)
							? "finished"
							: (watched?.idleMinutes ?? 0) >= idleLimitMinutes
								? "idle"
								: "active";
						durationSeconds = Math.floor((now.getTime() - dispatched) / 1000);
					}

					const idleMinutes = watched?.idleMinutes ?? 0;
					const currentActivity =
						state === "finished"
							? status
								? `Finished (${status})`
								: worker.finishedAt
									? `Finished at ${worker.finishedAt}`
									: "Finished"
							: state === "idle"
								? status
									? `${status} (idle ${idleMinutes}m)`
									: hasLiveActivity
										? `Idle for ${idleMinutes}m`
										: `Idle for ${idleMinutes}m (no journal)`
								: status
									? status
									: hasLiveActivity
										? `Active (last activity ${watched?.lastActivity})`
										: "Waiting for worker journal";

					const row = ledger.get(worker.key);
					const killable = state !== "finished" && sandbox.ok;
					const killReason =
						state === "finished"
							? "Worker has already finished"
							: sandbox.ok
								? undefined
								: sandbox.reason;
					let attention: AgentSession["attention"];
					if (
						state !== "finished" &&
						status !== undefined &&
						/\b(blocked|needs[-_\s]?input|waiting|awaiting[-_\s]?approval|needs[-_\s]?approval|paused)\b/i.test(
							status,
						)
					) {
						attention = {
							state: "needs_input",
							reason: sanitizeMessage(`Worker needs input (${status})`),
						};
					} else if (state === "finished") {
						attention = {
							state: "finished_unviewed",
							reason: sanitizeMessage(
								status
									? `Worker finished (${status}) — not yet viewed`
									: "Worker finished — not yet viewed",
							),
						};
					}
					const repo = normalizeRepoName(options.repoRoot);
					sessions.push({
						id: `delivery:${runId}:${worker.key}`,
						provider: "delivery",
						runtime: "local",
						status: state,
						startedAt: worker.dispatchedAt,
						durationSeconds: Math.max(0, durationSeconds),
						task: row?.title || worker.key,
						currentActivity,
						...(repo === undefined ? {} : { repo }),
						...(attention === undefined ? {} : { attention }),
						tokens,
						capabilities: {
							canKill: killable,
							...(killReason === undefined ? {} : { killReason }),
							hasTokens: tokens.available,
							hasLiveActivity,
						},
						delivery: {
							runId,
							key: worker.key,
							...(row?.mr === undefined ? {} : { mr: row.mr }),
							sandboxed: killable,
							...(runTokens === undefined ? {} : { runTokens }),
						},
					});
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
	};
	return provider;
}
