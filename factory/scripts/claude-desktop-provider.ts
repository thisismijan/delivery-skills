import { type Dirent, lstatSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import {
	type AgentSession,
	type SessionProvider,
	type SessionTokenUsage,
	normalizeRepoName,
	sanitizeMessage,
} from "./monitor-types";

export const CLAUDE_DESKTOP_PROVIDER_ID = "claude-desktop";
export const CLAUDE_DESKTOP_KILL_REASON =
	"Claude Desktop sessions are read-only";
export const CLAUDE_DESKTOP_TOKEN_REASON =
	"Claude Desktop session has no local token usage transcript";

const DEFAULT_ACTIVE_WINDOW_MS = 30 * 60_000;
const DEFAULT_IDLE_WINDOW_MS = 24 * 60 * 60_000;
const DEFAULT_MAX_SESSIONS = 100;
const MAX_DATE_MS = 8_640_000_000_000_000;

const TERMINAL_STATUSES = new Set([
	"completed",
	"finished",
	"done",
	"aborted",
	"cancelled",
	"canceled",
	"stopped",
]);

const WAITING_INPUT_STATUSES = new Set([
	"waiting",
	"waiting_for_input",
	"needs_input",
	"awaiting_input",
	"awaiting_approval",
	"needs_approval",
	"approval_required",
	"blocked",
	"paused",
]);

const INPUT_TOOL_NAMES = new Set([
	"askuserquestion",
	"ask_user",
	"ask_question",
	"askquestion",
	"exitplanmode",
]);
const PENDING_TOOL_APPROVAL_MS = 15_000;

export interface ClaudeDesktopProviderOptions {
	storageRoot?: string;
	claudeDir?: string;
	env?: Record<string, string | undefined>;
	platform?: NodeJS.Platform;
	homeDir?: string;
	activeWindowMs?: number;
	idleWindowMs?: number;
	maxSessions?: number;
}

interface RegularFileInfo {
	mtimeMs: number;
	size: number;
}

interface TranscriptMetrics {
	totalTokens: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	lastActivity?: string;
	lastEventKind?: "user" | "needs_input_tool" | "tool_use" | "end_turn";
	lastToolName?: string;
	lastModifiedMs: number;
}

interface CachedTranscript {
	mtimeMs: number;
	size: number;
	metrics: TranscriptMetrics;
}

function statRegularNonSymlink(path: string): RegularFileInfo | null {
	try {
		const st = lstatSync(path);
		if (st.isSymbolicLink() || !st.isFile()) return null;
		return { mtimeMs: st.mtimeMs, size: st.size };
	} catch {
		return null;
	}
}

function isNonSymlinkDirectory(path: string): boolean {
	try {
		const st = lstatSync(path);
		return !st.isSymbolicLink() && st.isDirectory();
	} catch {
		return false;
	}
}

export function resolveClaudeDesktopDir(
	options: Pick<
		ClaudeDesktopProviderOptions,
		"storageRoot" | "env" | "platform" | "homeDir"
	> = {},
): string {
	const env = options.env ?? process.env;
	const explicit =
		options.storageRoot?.trim() || env.CLAUDE_DESKTOP_DIR?.trim();
	if (explicit) return explicit;

	const platform = options.platform ?? process.platform;
	const home = options.homeDir ?? homedir();
	if (platform === "darwin") {
		return join(home, "Library", "Application Support", "Claude");
	}
	if (platform === "win32") {
		const appData = env.APPDATA?.trim();
		return appData
			? join(appData, "Claude")
			: join(home, "AppData", "Roaming", "Claude");
	}
	const xdg = env.XDG_CONFIG_HOME?.trim();
	return xdg ? join(xdg, "Claude") : join(home, ".config", "Claude");
}

function resolveClaudeConfigDir(
	options: Pick<ClaudeDesktopProviderOptions, "claudeDir" | "env" | "homeDir">,
): string {
	const env = options.env ?? process.env;
	return (
		options.claudeDir?.trim() ||
		env.CLAUDE_CONFIG_DIR?.trim() ||
		join(options.homeDir ?? homedir(), ".claude")
	);
}

function toValidMs(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) {
		const ms = value < 1e11 ? Math.floor(value * 1000) : Math.floor(value);
		return ms <= MAX_DATE_MS ? ms : undefined;
	}
	if (typeof value === "string" && value.trim() !== "") {
		const n = Number(value);
		if (Number.isFinite(n) && n > 0) return toValidMs(n);
		const parsed = Date.parse(value);
		if (Number.isFinite(parsed) && parsed > 0 && parsed <= MAX_DATE_MS) {
			return parsed;
		}
	}
	return undefined;
}

function str(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== ""
		? value.trim()
		: undefined;
}

function encodeCwd(cwd: string): string {
	return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

function findTranscriptPath(
	claudeDir: string,
	sessionId: string,
	cwd?: string,
): string | null {
	const projects = join(claudeDir, "projects");
	if (!isNonSymlinkDirectory(projects)) return null;
	if (cwd) {
		const direct = join(projects, encodeCwd(cwd), `${sessionId}.jsonl`);
		if (statRegularNonSymlink(direct) !== null) return direct;
	}
	try {
		for (const entry of readdirSync(projects, { withFileTypes: true })) {
			if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
			const candidate = join(projects, entry.name, `${sessionId}.jsonl`);
			if (statRegularNonSymlink(candidate) !== null) return candidate;
		}
	} catch {
		return null;
	}
	return null;
}

function parseJsonlMetrics(
	filePath: string,
	info: RegularFileInfo,
	cache: Map<string, CachedTranscript>,
): TranscriptMetrics | null {
	const hit = cache.get(filePath);
	if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size) {
		return hit.metrics;
	}
	let raw: string;
	try {
		raw = readFileSync(filePath, "utf8");
	} catch {
		return null;
	}
	const byMessage = new Map<
		string,
		{ input: number; output: number; cacheRead: number; cacheWrite: number }
	>();
	let fallbackSeq = 0;
	let lastActivity: string | undefined;
	let lastEventKind: TranscriptMetrics["lastEventKind"];
	let lastToolName: string | undefined;

	for (const line of raw.split("\n")) {
		if (!line.trim()) continue;
		let obj: Record<string, unknown>;
		try {
			const parsed: unknown = JSON.parse(line);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
				continue;
			}
			obj = parsed as Record<string, unknown>;
		} catch {
			continue;
		}
		if (
			obj.type === "user" &&
			obj.isMeta !== true &&
			obj.isSidechain !== true
		) {
			lastEventKind = "user";
			lastToolName = undefined;
		}
		const message =
			obj.message && typeof obj.message === "object"
				? (obj.message as Record<string, unknown>)
				: undefined;
		const usageRaw = (message?.usage ?? obj.usage) as
			| Record<string, unknown>
			| undefined;
		if (usageRaw && typeof usageRaw === "object") {
			const n = (k: string) =>
				typeof usageRaw[k] === "number" && Number.isFinite(usageRaw[k])
					? (usageRaw[k] as number)
					: 0;
			const u = {
				input: n("input_tokens") || n("inputTokens"),
				output: n("output_tokens") || n("outputTokens"),
				cacheRead: n("cache_read_input_tokens") || n("cacheReadTokens"),
				cacheWrite: n("cache_creation_input_tokens") || n("cacheWriteTokens"),
			};
			const total = u.input + u.output + u.cacheRead + u.cacheWrite;
			if (total > 0) {
				const key =
					str(message?.id) ?? str(obj.requestId) ?? `row:${++fallbackSeq}`;
				const prev = byMessage.get(key);
				const prevTotal = prev
					? prev.input + prev.output + prev.cacheRead + prev.cacheWrite
					: -1;
				if (total >= prevTotal) byMessage.set(key, u);
			}
		}
		if (message && Array.isArray(message.content)) {
			let blockTool: string | undefined;
			let blockInputTool: string | undefined;
			for (const block of message.content) {
				if (!block || typeof block !== "object") continue;
				const b = block as Record<string, unknown>;
				if (b.type === "tool_use" && typeof b.name === "string") {
					lastActivity = `Tool: ${b.name}`;
					blockTool = b.name;
					if (INPUT_TOOL_NAMES.has(b.name.toLowerCase())) {
						blockInputTool = b.name;
					}
				} else if (b.type === "text" && typeof b.text === "string") {
					const first = b.text
						.split(/\r?\n/)
						.map((l) => l.trim())
						.find(Boolean);
					if (first) lastActivity = first;
				}
			}
			if (obj.type === "assistant" || message.role === "assistant") {
				const stopReason =
					typeof message.stop_reason === "string" ? message.stop_reason : "";
				if (blockInputTool !== undefined) {
					lastEventKind = "needs_input_tool";
					lastToolName = blockInputTool;
				} else if (stopReason === "tool_use" || blockTool !== undefined) {
					lastEventKind = "tool_use";
					lastToolName = blockTool;
				} else if (stopReason === "end_turn") {
					lastEventKind = "end_turn";
					lastToolName = undefined;
				}
			}
		}
	}

	let inputTokens = 0;
	let outputTokens = 0;
	let cacheReadTokens = 0;
	let cacheWriteTokens = 0;
	for (const u of byMessage.values()) {
		inputTokens += u.input;
		outputTokens += u.output;
		cacheReadTokens += u.cacheRead;
		cacheWriteTokens += u.cacheWrite;
	}
	const metrics: TranscriptMetrics = {
		totalTokens:
			inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
		inputTokens,
		outputTokens,
		cacheReadTokens,
		cacheWriteTokens,
		...(lastActivity === undefined ? {} : { lastActivity }),
		...(lastEventKind === undefined ? {} : { lastEventKind }),
		...(lastToolName === undefined ? {} : { lastToolName }),
		lastModifiedMs: info.mtimeMs,
	};
	cache.set(filePath, { mtimeMs: info.mtimeMs, size: info.size, metrics });
	return metrics;
}

function formatAge(elapsedMs: number): string {
	const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
	if (seconds < 60) return "just now";
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	const remMinutes = minutes % 60;
	return remMinutes > 0 ? `${hours}h ${remMinutes}m ago` : `${hours}h ago`;
}

function walkAccountDirs(baseDir: string): string[] {
	if (!isNonSymlinkDirectory(baseDir)) return [];
	const out: string[] = [];
	try {
		for (const org of readdirSync(baseDir, { withFileTypes: true })) {
			if (
				org.isSymbolicLink() ||
				!org.isDirectory() ||
				org.name === "skills-plugin"
			) {
				continue;
			}
			const orgDir = join(baseDir, org.name);
			for (const acct of readdirSync(orgDir, { withFileTypes: true })) {
				if (acct.isSymbolicLink() || !acct.isDirectory()) continue;
				out.push(join(orgDir, acct.name));
			}
		}
	} catch {
		return out;
	}
	return out;
}

export function createClaudeDesktopProvider(
	options: ClaudeDesktopProviderOptions = {},
): SessionProvider {
	const activeWindowMs = Math.max(
		1000,
		Math.floor(options.activeWindowMs ?? DEFAULT_ACTIVE_WINDOW_MS),
	);
	const idleWindowMs = Math.max(
		activeWindowMs,
		Math.floor(options.idleWindowMs ?? DEFAULT_IDLE_WINDOW_MS),
	);
	const maxSessions = Math.max(
		1,
		Math.floor(options.maxSessions ?? DEFAULT_MAX_SESSIONS),
	);
	const transcriptCache = new Map<string, CachedTranscript>();

	return {
		id: CLAUDE_DESKTOP_PROVIDER_ID,
		async listSessions(now) {
			const root = resolveClaudeDesktopDir(options);
			if (!isNonSymlinkDirectory(root)) {
				return { mode: "absent", sessions: [] };
			}
			const claudeDir = resolveClaudeConfigDir(options);
			const nowMs = now.getTime();
			const warnings: string[] = [];
			const seen = new Map<
				string,
				{ updatedAtMs: number; session: AgentSession }
			>();

			const sources: Array<{
				dir: string;
				kind: "Code" | "Cowork";
			}> = [
				{ dir: join(root, "claude-code-sessions"), kind: "Code" },
				{ dir: join(root, "local-agent-mode-sessions"), kind: "Cowork" },
			];

			for (const source of sources) {
				for (const acctDir of walkAccountDirs(source.dir)) {
					let entries: Dirent[];
					try {
						entries = readdirSync(acctDir, { withFileTypes: true });
					} catch (error) {
						warnings.push(
							sanitizeMessage(
								`Failed to read ${basename(source.dir)}: ${error instanceof Error ? error.message : String(error)}`,
							),
						);
						continue;
					}

					for (const entry of entries) {
						if (entry.isSymbolicLink() || !entry.isFile()) continue;
						if (!entry.name.endsWith(".json")) continue;

						// Local session files: local_<id>.json
						if (entry.name.startsWith("local_")) {
							const filePath = join(acctDir, entry.name);
							const info = statRegularNonSymlink(filePath);
							if (!info) continue;
							let obj: Record<string, unknown>;
							try {
								const parsed: unknown = JSON.parse(
									readFileSync(filePath, "utf8"),
								);
								if (
									!parsed ||
									typeof parsed !== "object" ||
									Array.isArray(parsed)
								) {
									continue;
								}
								obj = parsed as Record<string, unknown>;
							} catch (error) {
								warnings.push(
									sanitizeMessage(
										`Malformed Claude Desktop session ${entry.name}: ${error instanceof Error ? error.message : String(error)}`,
									),
								);
								continue;
							}
							if (obj.isArchived === true || obj.archived === true) continue;

							const sessionId =
								str(obj.sessionId) ?? entry.name.replace(/\.json$/, "");
							const cliSessionId = str(obj.cliSessionId);
							const cwd = str(obj.cwd);
							const rawStatus = str(obj.status)?.toLowerCase();

							let metrics: TranscriptMetrics | null = null;
							const auditPath = join(
								acctDir,
								entry.name.replace(/\.json$/, ""),
								"audit.jsonl",
							);
							const auditInfo = statRegularNonSymlink(auditPath);
							if (auditInfo) {
								metrics = parseJsonlMetrics(
									auditPath,
									auditInfo,
									transcriptCache,
								);
							}
							if (!metrics && (cliSessionId || sessionId)) {
								const txPath = findTranscriptPath(
									claudeDir,
									cliSessionId ?? sessionId,
									cwd,
								);
								if (txPath) {
									const txInfo = statRegularNonSymlink(txPath);
									if (txInfo) {
										metrics = parseJsonlMetrics(
											txPath,
											txInfo,
											transcriptCache,
										);
									}
								}
							}

							const createdAtMs =
								toValidMs(obj.createdAt) ??
								toValidMs(obj.startedAt) ??
								info.mtimeMs;
							const updatedAtMs = Math.max(
								toValidMs(obj.lastActivityAt) ??
									toValidMs(obj.updatedAt) ??
									info.mtimeMs,
								metrics?.lastModifiedMs ?? 0,
							);
							const ageMs = nowMs - updatedAtMs;
							if (ageMs > idleWindowMs) continue;

							const isTerminal =
								rawStatus !== undefined && TERMINAL_STATUSES.has(rawStatus);
							const status: AgentSession["status"] = isTerminal
								? "finished"
								: ageMs < activeWindowMs
									? "active"
									: "idle";

							const title =
								str(obj.title) ??
								str(obj.name) ??
								str(obj.processName) ??
								`Claude Desktop ${source.kind} ${sessionId.slice(0, 8)}`;
							const model = str(obj.model);
							const where = cwd ? basename(cwd) : undefined;
							const activityParts = [
								`Claude Desktop ${source.kind}`,
								model,
								metrics?.lastActivity
									? sanitizeMessage(metrics.lastActivity)
									: `Updated ${formatAge(ageMs)}`,
								where ? `(${where})` : undefined,
							].filter(Boolean);

							const tokens: SessionTokenUsage =
								metrics && metrics.totalTokens > 0
									? {
											available: true,
											totalTokens: metrics.totalTokens,
											inputTokens: metrics.inputTokens,
											outputTokens: metrics.outputTokens,
											cacheReadTokens: metrics.cacheReadTokens,
											cacheWriteTokens: metrics.cacheWriteTokens,
										}
									: { available: false, reason: CLAUDE_DESKTOP_TOKEN_REASON };

							const repo = normalizeRepoName(cwd);
							const lastReadMs =
								toValidMs(obj.lastReadAt) ?? toValidMs(obj.lastViewedAt);
							let attention: AgentSession["attention"];
							if (
								(rawStatus !== undefined &&
									WAITING_INPUT_STATUSES.has(rawStatus)) ||
								obj.pendingPermission === true ||
								obj.waitingForInput === true
							) {
								attention = {
									state: "needs_input",
									reason: sanitizeMessage(
										`Claude Desktop waiting for input${rawStatus ? ` (${rawStatus})` : ""}`,
									),
								};
							} else if (metrics?.lastEventKind === "needs_input_tool") {
								attention = {
									state: "needs_input",
									reason: sanitizeMessage(
										`Waiting for user response (${metrics.lastToolName ?? "question"})`,
									),
								};
							} else if (
								metrics?.lastEventKind === "tool_use" &&
								nowMs - metrics.lastModifiedMs >= PENDING_TOOL_APPROVAL_MS
							) {
								attention = {
									state: "needs_input",
									reason: sanitizeMessage(
										`Waiting for tool approval (${metrics.lastToolName ?? "tool"})`,
									),
								};
							} else if (
								obj.isUnread === true ||
								obj.hasUnread === true ||
								obj.hasUnreadMessages === true ||
								(lastReadMs !== undefined && updatedAtMs > lastReadMs) ||
								metrics?.lastEventKind === "end_turn" ||
								isTerminal
							) {
								attention = {
									state: "finished_unviewed",
									reason: isTerminal
										? "Finished in Claude Desktop — not yet viewed"
										: "Unread response in Claude Desktop",
								};
							}
							const id = `${CLAUDE_DESKTOP_PROVIDER_ID}:${sessionId}`;
							const prev = seen.get(id);
							if (!prev || updatedAtMs >= prev.updatedAtMs) {
								seen.set(id, {
									updatedAtMs,
									session: {
										id,
										provider: CLAUDE_DESKTOP_PROVIDER_ID,
										runtime: "desktop",
										status,
										startedAt: new Date(createdAtMs).toISOString(),
										durationSeconds: Math.max(
											0,
											Math.floor((nowMs - createdAtMs) / 1000),
										),
										task: sanitizeMessage(title),
										currentActivity: sanitizeMessage(activityParts.join(" - ")),
										...(repo === undefined ? {} : { repo }),
										...(cwd && isAbsolute(cwd) ? { workspacePath: cwd } : {}),
										...(attention === undefined ? {} : { attention }),
										tokens,
										capabilities: {
											canKill: false,
											killReason: CLAUDE_DESKTOP_KILL_REASON,
											hasTokens: tokens.available,
											hasLiveActivity: true,
										},
									},
								});
							}
						} else if (entry.name === "remote-session-spaces.json") {
							const filePath = join(acctDir, entry.name);
							const info = statRegularNonSymlink(filePath);
							if (!info) continue;
							const ageMs = nowMs - info.mtimeMs;
							if (ageMs > idleWindowMs) continue;
							try {
								const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
									entries?: unknown;
								};
								if (!Array.isArray(parsed?.entries)) continue;
								for (const item of parsed.entries) {
									if (!item || typeof item !== "object") continue;
									const rec = item as Record<string, unknown>;
									const sid = str(rec.sessionId);
									if (!sid) continue;
									const folders = Array.isArray(rec.folders)
										? rec.folders.filter(
												(f): f is string => typeof f === "string" && f !== "",
											)
										: [];
									const folderLabel = folders
										.map((f) => basename(f))
										.join(", ");
									const repo = normalizeRepoName(folders[0]);
									const id = `${CLAUDE_DESKTOP_PROVIDER_ID}:${sid}`;
									if (seen.has(id)) continue;
									seen.set(id, {
										updatedAtMs: info.mtimeMs,
										session: {
											id,
											provider: CLAUDE_DESKTOP_PROVIDER_ID,
											runtime: "desktop",
											status: ageMs < activeWindowMs ? "active" : "idle",
											startedAt: new Date(info.mtimeMs).toISOString(),
											durationSeconds: Math.max(
												0,
												Math.floor((nowMs - info.mtimeMs) / 1000),
											),
											task: sanitizeMessage(
												folderLabel
													? `Claude Desktop workspace (${folderLabel})`
													: `Claude Desktop session ${sid.slice(0, 12)}`,
											),
											currentActivity: sanitizeMessage(
												`Claude Desktop Remote Space - Updated ${formatAge(ageMs)}`,
											),
											...(repo === undefined ? {} : { repo }),
											tokens: {
												available: false,
												reason: CLAUDE_DESKTOP_TOKEN_REASON,
											},
											capabilities: {
												canKill: false,
												killReason: CLAUDE_DESKTOP_KILL_REASON,
												hasTokens: false,
												hasLiveActivity: true,
											},
										},
									});
								}
							} catch (error) {
								warnings.push(
									sanitizeMessage(
										`Malformed remote-session-spaces.json: ${error instanceof Error ? error.message : String(error)}`,
									),
								);
							}
						}
					}
				}
			}

			const sessions = [...seen.values()]
				.sort(
					(a, b) =>
						b.updatedAtMs - a.updatedAtMs ||
						a.session.id.localeCompare(b.session.id),
				)
				.slice(0, maxSessions)
				.map((entry) => entry.session);

			if (warnings.length > 0) {
				return {
					mode: "degraded",
					message: sanitizeMessage(warnings.join("; ")),
					sessions,
				};
			}
			return { mode: "available", sessions };
		},
	};
}
