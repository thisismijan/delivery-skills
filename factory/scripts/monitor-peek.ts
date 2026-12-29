import { type Dirent, existsSync, statSync } from "node:fs";
import { lstat, open, readFile, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { resolveStateRoot } from "./improvement-state";
import {
	type AgentSession,
	SessionRuntime,
	SessionStatus,
	normalizeRepoName,
	sanitizeMessage,
} from "./monitor-types";
import { assertSafeRunId } from "./run-spend";
import { type GitRun, safeGitArgv } from "./safe-git";

export interface SessionAttentionLike {
	state?: string;
	question?: string;
	prompt?: string;
	message?: string;
	reason?: string;
	detail?: string;
}

export type PeekableSession = Omit<AgentSession, "attention"> & {
	attention?: SessionAttentionLike;
	cwd?: string;
	workspacePath?: string;
	branch?: string;
	url?: string;
	prUrl?: string;
	mrUrl?: string;
};

export const PeekEventKind = z.enum(["user", "assistant", "tool", "activity"]);
export type PeekEventKind = z.infer<typeof PeekEventKind>;

export const PeekEvent = z.object({
	kind: PeekEventKind,
	text: z.string(),
	timestamp: z.string().optional(),
});
export type PeekEvent = z.infer<typeof PeekEvent>;

export const GitDiffStat = z.object({
	filesChanged: z.number().int().nonnegative(),
	insertions: z.number().int().nonnegative(),
	deletions: z.number().int().nonnegative(),
	summary: z.string(),
});
export type GitDiffStat = z.infer<typeof GitDiffStat>;

export const SessionPeek = z.object({
	sessionId: z.string(),
	provider: z.string(),
	runtime: SessionRuntime,
	status: SessionStatus,
	events: z.array(PeekEvent),
	diffStat: GitDiffStat.optional(),
	branch: z.string().optional(),
	mrUrl: z.string().optional(),
	pendingQuestion: z.string().optional(),
	cwd: z.string().optional(),
});
export type SessionPeek = z.infer<typeof SessionPeek>;

export const OpenTargetKind = z.enum([
	"cursor-workspace",
	"cursor-app",
	"url",
	"claude-desktop",
	"terminal",
]);
export type OpenTargetKind = z.infer<typeof OpenTargetKind>;

export const OpenSessionResult = z.object({
	id: z.string(),
	ok: z.boolean(),
	targetKind: OpenTargetKind.optional(),
	target: z.string().optional(),
	argv: z.array(z.string()).optional(),
	message: z.string(),
});
export type OpenSessionResult = z.infer<typeof OpenSessionResult>;

export type PeekGitRunner = (
	cwd: string,
	args: readonly string[],
) => Promise<GitRun> | GitRun;

export interface SessionDiscoveryOptions {
	repoRoot?: string;
	stateRoot?: string;
	claudeDir?: string;
	codexDir?: string;
	codexHome?: string;
	cursorHome?: string;
	homeDir?: string;
	env?: Record<string, string | undefined>;
}

export interface ReadSessionPeekOptions extends SessionDiscoveryOptions {
	maxEvents?: number;
	runGit?: PeekGitRunner;
}

export interface LaunchResult {
	ok: boolean;
	message?: string;
}

export type CommandLauncher = (
	argv: readonly string[],
) => Promise<LaunchResult> | LaunchResult;

export interface OpenSessionOptions extends SessionDiscoveryOptions {
	platform?: NodeJS.Platform;
	launcher?: CommandLauncher;
}

const DEFAULT_MAX_EVENTS = 5;
const MAX_TAIL_BYTES = 256 * 1024;
const MAX_HEAD_BYTES = 64 * 1024;
const MAX_CURSOR_PROJECTS = 256;
const MAX_SUBAGENT_DIRS = 512;
const USER_QUERY_OPEN_TAG = "<user_query>";
const USER_QUERY_CLOSE_TAG = "</user_query>";
const DEFAULT_GIT_TIMEOUT_MS = 2_000;
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const isSafeId = (id: string): boolean =>
	SAFE_ID_RE.test(id) && !id.includes("..");

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const str = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

function hasControlChars(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code < 32 || code === 127) return true;
	}
	return false;
}

export function validateHttpsUrl(raw: string | undefined): string | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim();
	if (trimmed === "" || hasControlChars(trimmed) || /\s/.test(trimmed)) {
		return undefined;
	}
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return undefined;
	}
	if (parsed.protocol !== "https:") return undefined;
	if (!parsed.hostname) return undefined;
	if (parsed.username !== "" || parsed.password !== "") return undefined;
	return parsed.toString();
}

export function validateLocalDirectory(
	raw: string | undefined,
): string | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim();
	if (
		trimmed === "" ||
		!isAbsolute(trimmed) ||
		trimmed.startsWith("-") ||
		trimmed.includes("\0") ||
		hasControlChars(trimmed)
	) {
		return undefined;
	}
	const resolved = resolve(trimmed);
	if (!isAbsolute(resolved) || resolved.startsWith("-")) return undefined;
	try {
		const st = statSync(resolved);
		if (!st.isDirectory()) return undefined;
		return resolved;
	} catch {
		return undefined;
	}
}

function isInsideRoot(rootReal: string, candidateReal: string): boolean {
	if (candidateReal === rootReal) return true;
	const prefix = rootReal.endsWith(sep) ? rootReal : `${rootReal}${sep}`;
	return candidateReal.startsWith(prefix);
}

async function verifySegmentsWithinRoot(
	rootReal: string,
	baseReal: string,
	segments: readonly string[],
	kind: "file" | "dir",
): Promise<string | undefined> {
	if (segments.length === 0) return undefined;
	try {
		let cur = baseReal;
		for (let i = 0; i < segments.length; i++) {
			const segment = segments[i] as string;
			if (
				segment === "" ||
				segment === "." ||
				segment === ".." ||
				segment.includes(sep) ||
				segment.includes("/") ||
				segment.includes("\\")
			) {
				return undefined;
			}
			cur = join(cur, segment);
			const st = await lstat(cur);
			if (st.isSymbolicLink()) return undefined;
			const isLast = i === segments.length - 1;
			if (!isLast && !st.isDirectory()) return undefined;
			if (isLast && kind === "file" && !st.isFile()) return undefined;
			if (isLast && kind === "dir" && !st.isDirectory()) return undefined;
		}
		const targetReal = await realpath(cur);
		if (targetReal === rootReal || !isInsideRoot(rootReal, targetReal)) {
			return undefined;
		}
		return targetReal;
	} catch {
		return undefined;
	}
}

async function verifyPathWithinRoot(
	rootDir: string,
	targetPath: string,
	kind: "file" | "dir",
): Promise<string | undefined> {
	try {
		const rootAbs = resolve(rootDir);
		const targetAbs = resolve(targetPath);
		const rel = relative(rootAbs, targetAbs);
		if (
			rel === "" ||
			rel === ".." ||
			rel.startsWith(`..${sep}`) ||
			isAbsolute(rel)
		) {
			return undefined;
		}
		const rootReal = await realpath(rootAbs);
		const rootStat = await lstat(rootReal);
		if (!rootStat.isDirectory()) return undefined;
		const segments = rel.split(sep).filter(Boolean);
		return await verifySegmentsWithinRoot(rootReal, rootReal, segments, kind);
	} catch {
		return undefined;
	}
}

async function readTailFromVerifiedFile(
	safePath: string,
	maxBytes = MAX_TAIL_BYTES,
): Promise<string | undefined> {
	try {
		const st = await lstat(safePath);
		if (st.isSymbolicLink() || !st.isFile()) return undefined;
		if (st.size <= maxBytes) {
			return await readFile(safePath, "utf8");
		}
		const handle = await open(safePath, "r");
		try {
			const start = Math.max(0, st.size - maxBytes);
			const length = st.size - start;
			const buf = Buffer.alloc(length);
			const { bytesRead } = await handle.read(buf, 0, length, start);
			const text = buf.subarray(0, bytesRead).toString("utf8");
			const nl = text.indexOf("\n");
			return nl >= 0 ? text.slice(nl + 1) : text;
		} finally {
			await handle.close();
		}
	} catch {
		return undefined;
	}
}

async function readTailBounded(
	filePath: string,
	rootDir: string,
	maxBytes = MAX_TAIL_BYTES,
): Promise<string | undefined> {
	const safePath = await verifyPathWithinRoot(rootDir, filePath, "file");
	if (!safePath) return undefined;
	return readTailFromVerifiedFile(safePath, maxBytes);
}

async function readHeadBounded(
	filePath: string,
	rootDir: string,
	maxBytes = MAX_HEAD_BYTES,
): Promise<string | undefined> {
	const safePath = await verifyPathWithinRoot(rootDir, filePath, "file");
	if (!safePath) return undefined;
	try {
		const st = await lstat(safePath);
		if (st.isSymbolicLink() || !st.isFile()) return undefined;
		if (st.size <= maxBytes) {
			return await readFile(safePath, "utf8");
		}
		const handle = await open(safePath, "r");
		try {
			const buf = Buffer.alloc(maxBytes);
			const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
			const text = buf.subarray(0, bytesRead).toString("utf8");
			const lastNl = text.lastIndexOf("\n");
			return lastNl >= 0 ? text.slice(0, lastNl) : text;
		} finally {
			await handle.close();
		}
	} catch {
		return undefined;
	}
}

function parseJsonLine(line: string): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(line);
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function extractTextContent(content: unknown): string | undefined {
	if (typeof content === "string") return str(content);
	if (!Array.isArray(content)) return undefined;
	const parts: string[] = [];
	for (const block of content) {
		if (typeof block === "string") {
			const t = str(block);
			if (t) parts.push(t);
		} else if (isRecord(block)) {
			const t = str(block.text) ?? str(block.content);
			if (t) parts.push(t);
		}
	}
	return parts.length > 0 ? parts.join(" ") : undefined;
}

function pushEvent(
	events: PeekEvent[],
	kind: PeekEventKind,
	rawText: string | undefined,
	timestamp?: string,
): void {
	if (!rawText) return;
	const text = sanitizeMessage(rawText);
	if (text === "Unknown error") return;
	events.push({
		kind,
		text,
		...(timestamp ? { timestamp } : {}),
	});
}

async function readClaudeCodePeek(
	rawId: string,
	claudeDir: string,
): Promise<{ events: PeekEvent[]; cwd?: string }> {
	if (!isSafeId(rawId) || !existsSync(claudeDir)) {
		return { events: [] };
	}
	let cwd: string | undefined;
	const sessionsDir = join(claudeDir, "sessions");
	if (await verifyPathWithinRoot(claudeDir, sessionsDir, "dir")) {
		try {
			const entries = await readdir(sessionsDir, { withFileTypes: true });
			for (const entry of entries) {
				if (
					entry.isSymbolicLink() ||
					!entry.isFile() ||
					!entry.name.endsWith(".json")
				) {
					continue;
				}
				const raw = await readTailBounded(
					join(sessionsDir, entry.name),
					claudeDir,
				);
				if (!raw) continue;
				const parsed = parseJsonLine(raw);
				if (parsed?.sessionId === rawId) {
					cwd = str(parsed.cwd);
					break;
				}
			}
		} catch {
			// Sessions directory may not exist
		}
	}

	const projectsDir = join(claudeDir, "projects");
	let transcriptPath: string | undefined;
	if (await verifyPathWithinRoot(claudeDir, projectsDir, "dir")) {
		if (cwd) {
			const encoded = cwd.replace(/[^A-Za-z0-9]/g, "-");
			const candidate = join(projectsDir, encoded, `${rawId}.jsonl`);
			if (await verifyPathWithinRoot(claudeDir, candidate, "file")) {
				transcriptPath = candidate;
			}
		}
		if (!transcriptPath) {
			try {
				const entries = await readdir(projectsDir, { withFileTypes: true });
				for (const entry of entries) {
					if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
					const candidate = join(projectsDir, entry.name, `${rawId}.jsonl`);
					if (await verifyPathWithinRoot(claudeDir, candidate, "file")) {
						transcriptPath = candidate;
						break;
					}
				}
			} catch {
				// Projects directory may not exist
			}
		}
	}
	if (!transcriptPath) {
		return { events: [], ...(cwd ? { cwd } : {}) };
	}

	const text = await readTailBounded(transcriptPath, claudeDir);
	if (!text) return { events: [], ...(cwd ? { cwd } : {}) };

	const events: PeekEvent[] = [];
	for (const line of text.split("\n")) {
		const row = parseJsonLine(line.trim());
		if (!row) continue;
		const timestamp = str(row.timestamp);
		const message = isRecord(row.message) ? row.message : undefined;
		if (row.type === "user" && message) {
			if (row.isMeta === true || row.isSidechain === true) continue;
			pushEvent(events, "user", extractTextContent(message.content), timestamp);
		} else if (row.type === "assistant" && message) {
			const blocks = Array.isArray(message.content) ? message.content : [];
			if (blocks.length === 0) {
				pushEvent(
					events,
					"assistant",
					extractTextContent(message.content),
					timestamp,
				);
			}
			for (const block of blocks) {
				if (!isRecord(block)) continue;
				if (block.type === "tool_use" && str(block.name)) {
					pushEvent(events, "tool", `Tool: ${str(block.name)}`, timestamp);
				} else if (block.type === "text" && str(block.text)) {
					pushEvent(events, "assistant", str(block.text), timestamp);
				}
			}
		}
	}
	return { events, ...(cwd ? { cwd } : {}) };
}

async function findCodexRollout(
	codexDir: string,
	sessionsDir: string,
	rawId: string,
): Promise<string | undefined> {
	if (!(await verifyPathWithinRoot(codexDir, sessionsDir, "dir"))) {
		return undefined;
	}
	const walk = async (
		dir: string,
		depth: number,
	): Promise<string | undefined> => {
		if (depth > 5) return undefined;
		let entries: Dirent[];
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return undefined;
		}
		for (const entry of entries) {
			if (entry.isSymbolicLink()) continue;
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				const found = await walk(full, depth + 1);
				if (found) return found;
			} else if (
				entry.isFile() &&
				entry.name.startsWith("rollout-") &&
				(entry.name.endsWith(`-${rawId}.jsonl`) ||
					entry.name === `rollout-${rawId}.jsonl`)
			) {
				if (await verifyPathWithinRoot(codexDir, full, "file")) {
					return full;
				}
			}
		}
		return undefined;
	};
	return walk(sessionsDir, 0);
}

function extractCodexCwdFromText(text: string): string | undefined {
	for (const line of text.split("\n")) {
		const row = parseJsonLine(line.trim());
		if (!row) continue;
		const payload = isRecord(row.payload) ? row.payload : row;
		if (row.type === "session_meta" || row.type === "turn_context") {
			const found = str(payload.cwd);
			if (found) return found;
		}
	}
	return undefined;
}

async function readCodexCliPeek(
	rawId: string,
	codexDir: string,
): Promise<{ events: PeekEvent[]; cwd?: string }> {
	if (!isSafeId(rawId) || !existsSync(codexDir)) {
		return { events: [] };
	}
	const rolloutPath = await findCodexRollout(
		codexDir,
		join(codexDir, "sessions"),
		rawId,
	);
	if (!rolloutPath) return { events: [] };
	const [headText, text] = await Promise.all([
		readHeadBounded(rolloutPath, codexDir),
		readTailBounded(rolloutPath, codexDir),
	]);
	let cwd = headText ? extractCodexCwdFromText(headText) : undefined;
	if (!text) return { events: [], ...(cwd ? { cwd } : {}) };

	const events: PeekEvent[] = [];
	for (const line of text.split("\n")) {
		const row = parseJsonLine(line.trim());
		if (!row) continue;
		const timestamp = str(row.timestamp);
		const payload = isRecord(row.payload) ? row.payload : row;
		const type = row.type;
		const kind = str(payload.type);

		if (type === "session_meta" || type === "turn_context") {
			cwd ??= str(payload.cwd);
		} else if (type === "event_msg") {
			if (kind === "user_message") {
				pushEvent(events, "user", str(payload.message), timestamp);
			} else if (kind === "agent_message") {
				pushEvent(events, "assistant", str(payload.message), timestamp);
			} else if (kind === "task_started" || kind === "turn_started") {
				pushEvent(events, "activity", "Turn started", timestamp);
			} else if (kind === "task_complete" || kind === "turn_complete") {
				pushEvent(events, "activity", "Turn complete", timestamp);
			} else if (kind === "turn_aborted") {
				pushEvent(events, "activity", "Turn aborted", timestamp);
			} else if (kind === "error") {
				pushEvent(events, "activity", "Error reported", timestamp);
			}
		} else if (type === "response_item") {
			if (kind === "message") {
				const msg = extractTextContent(payload.content);
				if (payload.role === "user") {
					pushEvent(events, "user", msg, timestamp);
				} else if (payload.role === "assistant") {
					pushEvent(events, "assistant", msg, timestamp);
				}
			} else if (
				kind === "function_call" ||
				kind === "custom_tool_call" ||
				kind === "local_shell_call"
			) {
				const name = str(payload.name) ?? "shell";
				pushEvent(events, "tool", `Tool: ${name}`, timestamp);
			}
		}
	}
	return { events, ...(cwd ? { cwd } : {}) };
}

async function resolveDeliveryWorktree(
	stateRoot: string | undefined,
	key: string,
): Promise<string | undefined> {
	if (!stateRoot || !isSafeId(key)) return undefined;
	const worktreesDir = join(stateRoot, "worktrees");
	if (!(await verifyPathWithinRoot(stateRoot, worktreesDir, "dir"))) {
		return undefined;
	}
	let entries: Dirent[];
	try {
		entries = await readdir(worktreesDir, { withFileTypes: true });
	} catch {
		return undefined;
	}
	const lowerKey = key.toLowerCase();
	let fallback: string | undefined;
	for (const entry of entries) {
		if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
		const candidate = join(worktreesDir, entry.name);
		if (entry.name === key) {
			if (await verifyPathWithinRoot(stateRoot, candidate, "dir")) {
				return resolve(candidate);
			}
		} else if (!fallback && entry.name.toLowerCase() === lowerKey) {
			if (await verifyPathWithinRoot(stateRoot, candidate, "dir")) {
				fallback = resolve(candidate);
			}
		}
	}
	return fallback;
}

async function readDeliveryPeek(
	session: PeekableSession,
	stateRoot: string | undefined,
): Promise<{ events: PeekEvent[]; cwd?: string }> {
	if (!stateRoot || !session.delivery) return { events: [] };
	let runId: string;
	try {
		runId = assertSafeRunId(session.delivery.runId);
	} catch {
		return { events: [] };
	}
	const key = session.delivery.key;
	if (!isSafeId(key)) return { events: [] };
	const cwd = await resolveDeliveryWorktree(stateRoot, key);
	const runDir = join(stateRoot, "workers", runId);
	if (!(await verifyPathWithinRoot(stateRoot, runDir, "dir"))) {
		return { events: [], ...(cwd ? { cwd } : {}) };
	}
	let entries: Dirent[];
	try {
		entries = await readdir(runDir, { withFileTypes: true });
	} catch {
		return { events: [], ...(cwd ? { cwd } : {}) };
	}
	const targetName = `${key}.md`;
	const matched = entries.find(
		(entry) =>
			!entry.isSymbolicLink() && entry.isFile() && entry.name === targetName,
	);
	if (!matched) return { events: [], ...(cwd ? { cwd } : {}) };

	const journalPath = join(runDir, matched.name);
	const text = await readTailBounded(journalPath, stateRoot);
	if (!text) return { events: [], ...(cwd ? { cwd } : {}) };

	const events: PeekEvent[] = [];
	for (const rawLine of text.split("\n")) {
		const trimmed = rawLine.trim();
		if (
			trimmed === "" ||
			trimmed.startsWith("#") ||
			trimmed.startsWith("|") ||
			/^[-*_]{3,}$/.test(trimmed)
		) {
			continue;
		}
		const cleaned = trimmed.replace(/^[-*+]\s+/, "").trim();
		if (cleaned) pushEvent(events, "activity", cleaned);
	}
	return { events, ...(cwd ? { cwd } : {}) };
}

function unwrapUserQueryText(raw: string): string {
	const lower = raw.toLowerCase();
	const start = lower.indexOf(USER_QUERY_OPEN_TAG);
	if (start === -1) return raw;
	const contentStart = start + USER_QUERY_OPEN_TAG.length;
	const end = lower.indexOf(USER_QUERY_CLOSE_TAG, contentStart);
	if (end === -1) return raw;
	const source = lower.length === raw.length ? raw : lower;
	const inner = source.slice(contentStart, end).trim();
	return inner ? inner : raw;
}

function parseCursorTranscriptText(text: string): {
	events: PeekEvent[];
	cwd?: string;
} {
	const events: PeekEvent[] = [];
	let cwd: string | undefined;
	for (const line of text.split("\n")) {
		const row = parseJsonLine(line.trim());
		if (!row) continue;
		cwd ??= str(row.cwd) ?? str(row.workspacePath);
		const timestamp = str(row.timestamp) ?? str(row.createdAt);
		const role = str(row.role)?.toLowerCase();
		const type = str(row.type)?.toLowerCase();
		const messageObj = isRecord(row.message) ? row.message : undefined;
		const rawContent = messageObj
			? messageObj.content
			: (row.content ?? row.text ?? row.message);

		if (role === "user" || type === "user") {
			if (row.isMeta === true || row.isSidechain === true) continue;
			if (Array.isArray(rawContent)) {
				for (const block of rawContent) {
					if (typeof block === "string") {
						const t = str(block);
						if (t) pushEvent(events, "user", unwrapUserQueryText(t), timestamp);
					} else if (isRecord(block)) {
						const blockType = str(block.type)?.toLowerCase();
						if (blockType === "tool_result") {
							const tool =
								str(block.name) ?? str(block.tool_name) ?? str(block.toolName);
							pushEvent(
								events,
								"tool",
								tool ? `Tool: ${tool}` : extractTextContent(block.content),
								timestamp,
							);
						} else if (blockType === "text" || blockType === undefined) {
							const t = str(block.text) ?? str(block.content);
							if (t) {
								pushEvent(events, "user", unwrapUserQueryText(t), timestamp);
							}
						}
					}
				}
			} else {
				const t = extractTextContent(rawContent);
				if (t) pushEvent(events, "user", unwrapUserQueryText(t), timestamp);
			}
		} else if (
			role === "tool" ||
			type === "tool" ||
			type === "tool_use" ||
			type === "tool_call" ||
			type === "tool_result"
		) {
			const tool = str(row.tool_name) ?? str(row.toolName) ?? str(row.name);
			pushEvent(
				events,
				"tool",
				tool ? `Tool: ${tool}` : extractTextContent(rawContent),
				timestamp,
			);
		} else if (role === "assistant" || type === "assistant") {
			if (Array.isArray(rawContent)) {
				for (const block of rawContent) {
					if (typeof block === "string") {
						pushEvent(events, "assistant", str(block), timestamp);
					} else if (isRecord(block)) {
						const blockType = str(block.type)?.toLowerCase();
						if (blockType === "tool_use" || blockType === "tool_call") {
							const name =
								str(block.name) ?? str(block.tool_name) ?? str(block.toolName);
							pushEvent(
								events,
								"tool",
								name ? `Tool: ${name}` : "Tool call",
								timestamp,
							);
						} else if (blockType === "tool_result") {
							const name =
								str(block.name) ?? str(block.tool_name) ?? str(block.toolName);
							pushEvent(
								events,
								"tool",
								name ? `Tool: ${name}` : extractTextContent(block.content),
								timestamp,
							);
						} else if (blockType === "text" || blockType === undefined) {
							pushEvent(
								events,
								"assistant",
								str(block.text) ?? str(block.content),
								timestamp,
							);
						}
					}
				}
			} else {
				pushEvent(
					events,
					"assistant",
					extractTextContent(rawContent),
					timestamp,
				);
			}
		}
	}
	return { events, ...(cwd ? { cwd } : {}) };
}

async function readCursorIdePeek(
	sessionId: string,
	cursorHome: string,
): Promise<{ events: PeekEvent[]; cwd?: string }> {
	if (!sessionId.startsWith("cursor-ide:")) {
		return { events: [] };
	}
	const composerId = sessionId.slice("cursor-ide:".length);
	if (!isSafeId(composerId) || !existsSync(cursorHome)) {
		return { events: [] };
	}

	let cursorHomeReal: string;
	try {
		cursorHomeReal = await realpath(resolve(cursorHome));
		const rootStat = await lstat(cursorHomeReal);
		if (!rootStat.isDirectory()) return { events: [] };
	} catch {
		return { events: [] };
	}

	const projectsRootReal = await verifySegmentsWithinRoot(
		cursorHomeReal,
		cursorHomeReal,
		["projects"],
		"dir",
	);
	if (!projectsRootReal) {
		return { events: [] };
	}

	const txDirs: string[] = [];
	try {
		const projects = (
			await readdir(projectsRootReal, { withFileTypes: true })
		).sort((a, b) => a.name.localeCompare(b.name));
		let scannedProjects = 0;
		for (const proj of projects) {
			if (proj.isSymbolicLink() || !proj.isDirectory()) continue;
			if (scannedProjects >= MAX_CURSOR_PROJECTS) break;
			scannedProjects += 1;
			const txDirReal = await verifySegmentsWithinRoot(
				cursorHomeReal,
				projectsRootReal,
				[proj.name, "agent-transcripts"],
				"dir",
			);
			if (!txDirReal) continue;
			txDirs.push(txDirReal);
		}
	} catch {
		return { events: [] };
	}

	for (const txDirReal of txDirs) {
		const flatFile = await verifySegmentsWithinRoot(
			cursorHomeReal,
			txDirReal,
			[`${composerId}.jsonl`],
			"file",
		);
		if (flatFile) {
			const text = await readTailFromVerifiedFile(flatFile);
			if (text) {
				const parsed = parseCursorTranscriptText(text);
				if (parsed.events.length > 0 || parsed.cwd) {
					return parsed;
				}
			}
		}

		const composerDirReal = await verifySegmentsWithinRoot(
			cursorHomeReal,
			txDirReal,
			[composerId],
			"dir",
		);
		if (!composerDirReal) continue;

		for (const fileName of [`${composerId}.jsonl`, "transcript.jsonl"]) {
			const nestedFile = await verifySegmentsWithinRoot(
				cursorHomeReal,
				composerDirReal,
				[fileName],
				"file",
			);
			if (!nestedFile) continue;
			const text = await readTailFromVerifiedFile(nestedFile);
			if (!text) continue;
			const parsed = parseCursorTranscriptText(text);
			if (parsed.events.length > 0 || parsed.cwd) {
				return parsed;
			}
		}
	}

	let scannedSubagentDirs = 0;
	for (const txDirReal of txDirs) {
		if (scannedSubagentDirs >= MAX_SUBAGENT_DIRS) break;
		let entries: Dirent[];
		try {
			entries = (await readdir(txDirReal, { withFileTypes: true })).sort(
				(a, b) => a.name.localeCompare(b.name),
			);
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
			if (scannedSubagentDirs >= MAX_SUBAGENT_DIRS) break;
			scannedSubagentDirs += 1;
			const subagentsDirReal = await verifySegmentsWithinRoot(
				cursorHomeReal,
				txDirReal,
				[entry.name, "subagents"],
				"dir",
			);
			if (!subagentsDirReal) continue;
			const subFile = await verifySegmentsWithinRoot(
				cursorHomeReal,
				subagentsDirReal,
				[`${composerId}.jsonl`],
				"file",
			);
			if (!subFile) continue;
			const text = await readTailFromVerifiedFile(subFile);
			if (!text) continue;
			const parsed = parseCursorTranscriptText(text);
			if (parsed.events.length > 0 || parsed.cwd) {
				return parsed;
			}
		}
	}

	return { events: [] };
}

async function readCursorCliPeek(
	sessionId: string,
	cursorHome: string,
): Promise<{ events: PeekEvent[]; cwd?: string }> {
	const match = /^cursor-cli:[1-9]\d*:([A-Za-z0-9._-]{1,128})$/.exec(sessionId);
	const chatId = match?.[1];
	if (!chatId || !isSafeId(chatId) || !existsSync(cursorHome)) {
		return { events: [] };
	}

	const candidates: string[] = [];
	const projectsRoot = join(cursorHome, "projects");
	if (await verifyPathWithinRoot(cursorHome, projectsRoot, "dir")) {
		try {
			const projects = await readdir(projectsRoot, { withFileTypes: true });
			for (const proj of projects) {
				if (proj.isSymbolicLink() || !proj.isDirectory()) continue;
				const txDir = join(projectsRoot, proj.name, "agent-transcripts");
				if (!(await verifyPathWithinRoot(cursorHome, txDir, "dir"))) continue;
				candidates.push(
					join(txDir, `${chatId}.jsonl`),
					join(txDir, chatId, `${chatId}.jsonl`),
					join(txDir, chatId, "transcript.jsonl"),
				);
			}
		} catch {
			// ignore missing projects dir
		}
	}
	const chatsRoot = join(cursorHome, "chats");
	if (await verifyPathWithinRoot(cursorHome, chatsRoot, "dir")) {
		try {
			const hashes = await readdir(chatsRoot, { withFileTypes: true });
			for (const hash of hashes) {
				if (hash.isSymbolicLink() || !hash.isDirectory()) continue;
				candidates.push(join(chatsRoot, hash.name, chatId, "transcript.jsonl"));
			}
		} catch {
			// ignore missing chats dir
		}
	}

	for (const candidate of candidates) {
		const text = await readTailBounded(candidate, cursorHome);
		if (!text) continue;
		const parsed = parseCursorTranscriptText(text);
		if (parsed.events.length > 0 || parsed.cwd) {
			return parsed;
		}
	}
	return { events: [] };
}

export function parseGitShortstat(stdout: string): GitDiffStat {
	const trimmed = stdout.trim();
	if (trimmed === "") {
		return {
			filesChanged: 0,
			insertions: 0,
			deletions: 0,
			summary: "+0 / -0 across 0 files",
		};
	}
	const filesMatch = /(\d+)\s+files?\s+changed/i.exec(trimmed);
	const insMatch = /(\d+)\s+insertions?\(\+\)/i.exec(trimmed);
	const delMatch = /(\d+)\s+deletions?\(-\)/i.exec(trimmed);
	const filesChanged = filesMatch ? Number(filesMatch[1]) : 0;
	const insertions = insMatch ? Number(insMatch[1]) : 0;
	const deletions = delMatch ? Number(delMatch[1]) : 0;
	const noun = filesChanged === 1 ? "file" : "files";
	return {
		filesChanged,
		insertions,
		deletions,
		summary: `+${insertions} / -${deletions} across ${filesChanged} ${noun}`,
	};
}

function extractActivityBranch(activity: string): string | undefined {
	const match = /\bbranch\s+([A-Za-z0-9._/-]+)/i.exec(activity);
	return match?.[1];
}

function extractActivityHttpsUrl(activity: string): string | undefined {
	const match = /\b(?:PR|MR)\s+(https:\/\/[^\s),\]"']+)/.exec(activity);
	const raw = match?.[1];
	if (!raw) return undefined;
	if (raw.endsWith("...") || raw.replace(/[,;]+$/, "").endsWith("...")) {
		return undefined;
	}
	const cleaned = raw.replace(/[.,;]+$/, "");
	return validateHttpsUrl(cleaned);
}

function resolveSessionMrUrl(session: PeekableSession): string | undefined {
	return (
		validateHttpsUrl(session.mrUrl) ??
		validateHttpsUrl(session.prUrl) ??
		validateHttpsUrl(session.url) ??
		validateHttpsUrl(session.delivery?.mr) ??
		extractActivityHttpsUrl(session.currentActivity)
	);
}

function resolvePendingQuestion(session: PeekableSession): string | undefined {
	if (session.attention?.state !== "needs_input") return undefined;
	const raw =
		str(session.attention.question) ??
		str(session.attention.prompt) ??
		str(session.attention.message) ??
		str(session.attention.detail) ??
		str(session.attention.reason) ??
		str(session.currentActivity);
	return raw ? sanitizeMessage(raw) : undefined;
}

function resolveProviderDirs(options: SessionDiscoveryOptions) {
	const env = options.env ?? process.env;
	const home = options.homeDir ?? homedir();
	const claudeDir = options.claudeDir ?? join(home, ".claude");
	const codexDir =
		options.codexDir ??
		options.codexHome ??
		(env.CODEX_HOME?.trim() || join(home, ".codex"));
	const cursorHome = options.cursorHome ?? join(home, ".cursor");
	const stateRoot =
		options.stateRoot ??
		(options.repoRoot ? resolveStateRoot(env, options.repoRoot) : undefined);
	return { env, claudeDir, codexDir, cursorHome, stateRoot };
}

function deliveryRepoMatches(
	session: PeekableSession,
	repoRoot: string | undefined,
): boolean {
	if (session.provider !== "delivery" || !repoRoot) return false;
	if (!session.repo) return true;
	const rootRepo = normalizeRepoName(repoRoot);
	if (!rootRepo) return true;
	return rootRepo.toLowerCase() === session.repo.toLowerCase();
}

async function discoverSessionCwd(
	session: PeekableSession,
	options: SessionDiscoveryOptions,
): Promise<string | undefined> {
	const { claudeDir, codexDir, cursorHome, stateRoot } =
		resolveProviderDirs(options);
	if (session.provider === "claude-code") {
		const rawId = session.id.startsWith("claude-code:")
			? session.id.slice("claude-code:".length)
			: "";
		return (await readClaudeCodePeek(rawId, claudeDir)).cwd;
	}
	if (session.provider === "codex-cli") {
		const rawId = session.id.startsWith("codex-cli:")
			? session.id.slice("codex-cli:".length)
			: "";
		return (await readCodexCliPeek(rawId, codexDir)).cwd;
	}
	if (session.provider === "delivery") {
		const key = session.delivery?.key;
		if (key) {
			const worktree = await resolveDeliveryWorktree(stateRoot, key);
			if (worktree) return worktree;
		}
		return deliveryRepoMatches(session, options.repoRoot)
			? options.repoRoot
			: undefined;
	}
	if (session.provider === "cursor-cli") {
		return (await readCursorCliPeek(session.id, cursorHome)).cwd;
	}
	return undefined;
}

async function runPeekGit(
	cwd: string,
	args: readonly string[],
	env: Record<string, string | undefined>,
	timeoutMs = DEFAULT_GIT_TIMEOUT_MS,
): Promise<GitRun> {
	const proc = Bun.spawn(safeGitArgv(["--no-optional-locks", ...args]), {
		cwd,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
		env: {
			...env,
			GIT_OPTIONAL_LOCKS: "0",
		},
	});
	let timedOut = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeoutPromise = new Promise<"timeout">((resolveTimeout) => {
		timer = setTimeout(() => {
			timedOut = true;
			try {
				proc.kill("SIGKILL");
			} catch {
				// already exited
			}
			resolveTimeout("timeout");
		}, timeoutMs);
	});

	try {
		const stdoutPromise = new Response(proc.stdout).text().catch(() => "");
		const stderrPromise = new Response(proc.stderr).text().catch(() => "");
		const outcome = await Promise.race([proc.exited, timeoutPromise]);
		if (outcome === "timeout" || timedOut) {
			await proc.exited.catch(() => 1);
			return { code: 124, stdout: "", stderr: "git timed out" };
		}
		const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
		return { code: outcome, stdout, stderr };
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

export async function readSessionPeek(
	session: PeekableSession,
	options: ReadSessionPeekOptions = {},
): Promise<SessionPeek> {
	const maxEvents = Math.min(
		5,
		Math.max(1, Math.floor(options.maxEvents ?? DEFAULT_MAX_EVENTS)),
	);
	const { env, claudeDir, codexDir, cursorHome, stateRoot } =
		resolveProviderDirs(options);
	const runGit: PeekGitRunner =
		options.runGit ?? ((cwd, args) => runPeekGit(cwd, args, env));

	let events: PeekEvent[] = [];
	let discoveredCwd: string | undefined;

	if (session.provider === "claude-code") {
		const rawId = session.id.startsWith("claude-code:")
			? session.id.slice("claude-code:".length)
			: "";
		const res = await readClaudeCodePeek(rawId, claudeDir);
		events = res.events;
		discoveredCwd = res.cwd;
	} else if (session.provider === "codex-cli") {
		const rawId = session.id.startsWith("codex-cli:")
			? session.id.slice("codex-cli:".length)
			: "";
		const res = await readCodexCliPeek(rawId, codexDir);
		events = res.events;
		discoveredCwd = res.cwd;
	} else if (session.provider === "delivery") {
		const res = await readDeliveryPeek(session, stateRoot);
		events = res.events;
		discoveredCwd = res.cwd;
	} else if (session.provider === "cursor-cli") {
		const res = await readCursorCliPeek(session.id, cursorHome);
		events = res.events;
		discoveredCwd = res.cwd;
	} else if (session.provider === "cursor-ide") {
		const res = await readCursorIdePeek(session.id, cursorHome);
		events = res.events;
		discoveredCwd = res.cwd;
	}

	if (events.length === 0 && str(session.currentActivity)) {
		pushEvent(events, "activity", session.currentActivity);
	}
	const recentEvents = events.slice(-maxEvents);

	const candidateCwd =
		session.cwd ??
		session.workspacePath ??
		discoveredCwd ??
		(deliveryRepoMatches(session, options.repoRoot)
			? options.repoRoot
			: undefined);
	const safeCwd = validateLocalDirectory(candidateCwd);

	let diffStat: GitDiffStat | undefined;
	let gitBranch: string | undefined;
	if (safeCwd) {
		const [diffRes, branchRes] = await Promise.allSettled([
			Promise.resolve().then(() => runGit(safeCwd, ["diff", "--shortstat"])),
			Promise.resolve().then(() =>
				runGit(safeCwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
			),
		]);
		if (diffRes.status === "fulfilled" && diffRes.value.code === 0) {
			diffStat = parseGitShortstat(diffRes.value.stdout);
		}
		if (branchRes.status === "fulfilled" && branchRes.value.code === 0) {
			const rawBranch = branchRes.value.stdout.trim();
			if (rawBranch !== "" && rawBranch !== "HEAD") {
				gitBranch = sanitizeMessage(rawBranch);
			}
		}
	}

	const branch =
		str(session.branch) ??
		extractActivityBranch(session.currentActivity) ??
		gitBranch;
	const mrUrl = resolveSessionMrUrl(session);
	const pendingQuestion = resolvePendingQuestion(session);

	return SessionPeek.parse({
		sessionId: session.id,
		provider: session.provider,
		runtime: session.runtime,
		status: session.status,
		events: recentEvents,
		...(diffStat === undefined ? {} : { diffStat }),
		...(branch === undefined ? {} : { branch: sanitizeMessage(branch) }),
		...(mrUrl === undefined ? {} : { mrUrl }),
		...(pendingQuestion === undefined ? {} : { pendingQuestion }),
		...(safeCwd === undefined ? {} : { cwd: safeCwd }),
	});
}

function urlOpenArgv(platform: NodeJS.Platform, url: string): string[] {
	if (platform === "darwin") return ["open", url];
	if (platform === "win32")
		return ["rundll32", "url.dll,FileProtocolHandler", url];
	return ["xdg-open", url];
}

function terminalOpenArgv(platform: NodeJS.Platform, cwd: string): string[] {
	if (platform === "darwin") return ["open", "-a", "Terminal", cwd];
	if (platform === "win32") return ["explorer.exe", cwd];
	return ["xdg-open", cwd];
}

function defaultLauncher(argv: readonly string[]): LaunchResult {
	try {
		const proc = Bun.spawn([...argv], {
			stdin: "ignore",
			stdout: "ignore",
			stderr: "ignore",
		});
		proc.unref();
		return { ok: true };
	} catch (error) {
		return {
			ok: false,
			message: sanitizeMessage(
				error instanceof Error ? error.message : String(error),
			),
		};
	}
}

function resolveOpenTarget(
	session: PeekableSession,
	platform: NodeJS.Platform,
	candidateWorkspace: string | undefined,
):
	| { ok: true; targetKind: OpenTargetKind; target: string; argv: string[] }
	| { ok: false; targetKind?: OpenTargetKind; message: string } {
	const safeUrl = resolveSessionMrUrl(session);
	const safeWorkspace = validateLocalDirectory(candidateWorkspace);

	if (session.provider === "cursor-cloud" || session.runtime === "cloud") {
		let url = safeUrl;
		if (!url && session.provider === "cursor-cloud") {
			const agentId = session.id.startsWith("cursor-cloud:")
				? session.id.slice("cursor-cloud:".length)
				: "";
			if (isSafeId(agentId)) {
				url = validateHttpsUrl(
					`https://cursor.com/agents/${encodeURIComponent(agentId)}`,
				);
			}
		}
		if (!url) {
			return {
				ok: false,
				targetKind: "url",
				message: "No valid https URL available for cloud session",
			};
		}
		return {
			ok: true,
			targetKind: "url",
			target: url,
			argv: urlOpenArgv(platform, url),
		};
	}

	if (session.provider === "claude-desktop") {
		const argv =
			platform === "darwin" ? ["open", "-a", "Claude"] : ["claude-desktop"];
		return {
			ok: true,
			targetKind: "claude-desktop",
			target: "Claude",
			argv,
		};
	}

	if (
		session.provider === "cursor-ide" ||
		session.provider === "cursor-cli" ||
		session.runtime === "ide"
	) {
		if (safeWorkspace) {
			return {
				ok: true,
				targetKind: "cursor-workspace",
				target: safeWorkspace,
				argv: ["cursor", safeWorkspace],
			};
		}
		if (safeUrl) {
			return {
				ok: true,
				targetKind: "url",
				target: safeUrl,
				argv: urlOpenArgv(platform, safeUrl),
			};
		}
		if (session.provider === "cursor-ide" && candidateWorkspace === undefined) {
			const argv =
				platform === "darwin" ? ["open", "-a", "Cursor"] : ["cursor"];
			return {
				ok: true,
				targetKind: "cursor-app",
				target: "Cursor",
				argv,
			};
		}
		return {
			ok: false,
			targetKind: "cursor-workspace",
			message: "Workspace path unavailable for this session",
		};
	}

	if (safeWorkspace) {
		return {
			ok: true,
			targetKind: "terminal",
			target: safeWorkspace,
			argv: terminalOpenArgv(platform, safeWorkspace),
		};
	}
	if (safeUrl) {
		return {
			ok: true,
			targetKind: "url",
			target: safeUrl,
			argv: urlOpenArgv(platform, safeUrl),
		};
	}
	return {
		ok: false,
		targetKind: "terminal",
		message: "Workspace path unavailable for this session",
	};
}

export async function openSessionTarget(
	session: PeekableSession,
	options: OpenSessionOptions = {},
): Promise<OpenSessionResult> {
	const platform = options.platform ?? process.platform;
	const launcher = options.launcher ?? defaultLauncher;
	let candidateWorkspace = session.workspacePath ?? session.cwd;
	if (
		candidateWorkspace === undefined &&
		session.provider !== "cursor-cloud" &&
		session.runtime !== "cloud" &&
		session.provider !== "claude-desktop"
	) {
		candidateWorkspace = await discoverSessionCwd(session, options);
	}
	const resolved = resolveOpenTarget(session, platform, candidateWorkspace);
	if (!resolved.ok) {
		return OpenSessionResult.parse({
			id: session.id,
			ok: false,
			...(resolved.targetKind === undefined
				? {}
				: { targetKind: resolved.targetKind }),
			message: sanitizeMessage(resolved.message),
		});
	}

	try {
		const launched = await launcher(resolved.argv);
		return OpenSessionResult.parse({
			id: session.id,
			ok: launched.ok,
			targetKind: resolved.targetKind,
			target: resolved.target,
			argv: resolved.argv,
			message: sanitizeMessage(
				launched.message ??
					(launched.ok
						? `Opened ${resolved.target}`
						: `Failed to open ${resolved.target}`),
			),
		});
	} catch (error) {
		return OpenSessionResult.parse({
			id: session.id,
			ok: false,
			targetKind: resolved.targetKind,
			target: resolved.target,
			argv: resolved.argv,
			message: sanitizeMessage(
				error instanceof Error ? error.message : String(error),
			),
		});
	}
}
