import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
	type Dirent,
	closeSync,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdtempSync,
	openSync,
	readSync,
	readlinkSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { lstat, open, readFile, readdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { DEFAULT_WORKER_IDLE_MINUTES } from "./config";
import { parseKeysTable } from "./delivery-worker-provider";
import { resolveStateRoot } from "./improvement-state";
import {
	type AgentSession,
	type DeliverySessionMeta,
	type SessionProvider,
	type SessionTokenUsage,
	normalizeRepoName,
	sanitizeMessage,
} from "./monitor-types";
import { assertSafeRunId, readSpend } from "./run-spend";
import { WorkerDispatch } from "./worker-watch";

export interface LocalProcessInfo {
	pid: number;
	ppid?: number;
	pgid?: number;
	command: string;
	cwd?: string;
	startedAtMs: number;
}

export interface CursorCliCommandMatch {
	binary: "agent" | "cursor-agent";
	args: string[];
	explicitChatId?: string;
	inlinePrompt?: string;
}

export interface ChatStoreRecord {
	chatId: string;
	workspaceHash?: string;
	projectSlug?: string;
	cwd?: string;
	mtimeMs: number;
	createdAtMs?: number;
	task?: string;
	currentActivity?: string;
	hasLiveActivity: boolean;
	tokens?: SessionTokenUsage;
}

export interface ParsedStoreData {
	chatId?: string;
	cwd?: string;
	createdAtMs?: number;
	task?: string;
	currentActivity?: string;
	hasLiveActivity: boolean;
	tokens?: SessionTokenUsage;
	warnings: string[];
	readFailed?: boolean;
}

export interface ProcessTableEntry {
	pid: number;
	ppid: number;
	pgid: number;
	stat?: string;
}

export interface KillProcessTreeOptions {
	graceMs?: number;
	pollMs?: number;
	selfPid?: number;
	readProcessTable?: () => ProcessTableEntry[];
	signal?: (pid: number, sig: NodeJS.Signals | 0) => void;
}

export interface CursorCliProviderOptions {
	repoRoot?: string;
	stateRoot?: string;
	cursorHome?: string;
	homeDir?: string;
	env?: Record<string, string | undefined>;
	idleLimitMinutes?: number;
	selfPid?: number;
	hasBinary?: () => boolean;
	listProcesses?: () => Promise<LocalProcessInfo[]>;
	killProcessTree?: (pid: number) => Promise<{ ok: boolean; message: string }>;
	maxCacheEntries?: number;
	onFileParse?: (path: string) => void;
}

const SAFE_CHAT_ID = /^[A-Za-z0-9._-]{1,128}$/;
const SESSION_ID_RE = /^cursor-cli:([1-9]\d*)(?::([A-Za-z0-9._-]{1,128}))?$/;
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const TICKET_KEY_RE = /\b([A-Za-z][A-Za-z0-9]+-\d+)\b/g;
const START_TIME_SKEW_MS = 2_000;
const DEFAULT_MAX_CACHE_ENTRIES = 256;
const DEFAULT_GRACE_MS = 1_500;
const DEFAULT_POLL_MS = 50;
const MAX_BLOB_ROWS = 2_000;
const MAX_SQLITE_COPY_BYTES = 64 * 1024 * 1024;
const MAX_TRANSCRIPT_BYTES = 4 * 1024 * 1024;
const JSONL_HEAD_SLICE_BYTES = 64 * 1024;
const SQLITE_HEADER_BYTES = 100;

const UTILITY_SUBCOMMANDS = new Set([
	"login",
	"logout",
	"status",
	"whoami",
	"mcp",
	"about",
	"help",
	"version",
	"update",
	"upgrade",
	"install",
	"uninstall",
	"config",
	"models",
	"ls",
	"list",
	"doctor",
	"init",
]);

const UTILITY_FLAGS = new Set(["--version", "-v", "-V", "--help", "-h"]);

const VALUE_FLAGS = new Set([
	"--model",
	"-m",
	"--resume",
	"-r",
	"--session",
	"--session-id",
	"--chat",
	"--chat-id",
	"--print",
	"-p",
	"--output-format",
	"--cwd",
	"--workspace",
	"--mode",
	"--api-key",
]);

const CHAT_ID_FLAGS = new Set([
	"--resume",
	"-r",
	"--session",
	"--session-id",
	"--chat",
	"--chat-id",
]);

const PROMPT_FLAGS = new Set(["-p", "--print"]);

const JS_RUNTIMES = new Set(["node", "bun", "deno", "tsx"]);

const JS_RUNTIME_VALUE_FLAGS = new Set([
	"-r",
	"--require",
	"--import",
	"--loader",
	"--conditions",
	"--env-file",
	"-e",
	"--eval",
	"-p",
	"--print",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function normalizePath(path: string): string {
	const forward = path.replaceAll("\\", "/");
	if (forward === "/") return "/";
	return forward.replace(/\/+$/, "");
}

function executableName(token: string): string {
	const parts = token.replaceAll("\\", "/").split("/");
	const last = (parts[parts.length - 1] ?? "").toLowerCase();
	return last.endsWith(".exe") ? last.slice(0, -4) : last;
}

export function workspaceHashForPath(cwd: string): string {
	return createHash("md5").update(normalizePath(cwd)).digest("hex");
}

export function slugifyProjectPath(cwd: string): string {
	return normalizePath(cwd)
		.replace(/^\/+/, "")
		.replace(/[^A-Za-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

function tokenizeCommandLine(commandLine: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let quote: "'" | '"' | null = null;
	let hasToken = false;

	for (let i = 0; i < commandLine.length; i++) {
		const ch = commandLine[i] as string;
		if (quote !== null) {
			if (ch === quote) {
				quote = null;
			} else if (quote === '"' && ch === "\\" && i + 1 < commandLine.length) {
				current += commandLine[++i] as string;
			} else {
				current += ch;
			}
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			hasToken = true;
			continue;
		}
		if (ch === "\\" && i + 1 < commandLine.length) {
			current += commandLine[++i] as string;
			hasToken = true;
			continue;
		}
		if (/\s/.test(ch)) {
			if (hasToken) {
				tokens.push(current);
				current = "";
				hasToken = false;
			}
			continue;
		}
		current += ch;
		hasToken = true;
	}
	if (hasToken) tokens.push(current);
	return tokens;
}

export function isCursorCliCommand(
	commandLine: string,
): CursorCliCommandMatch | null {
	const tokens = tokenizeCommandLine(commandLine.trim());
	if (tokens.length === 0) return null;

	let index = 0;
	while (index < tokens.length) {
		const token = tokens[index] as string;
		if (executableName(token) === "env") {
			index += 1;
			while (index < tokens.length) {
				const next = tokens[index] as string;
				if (next === "-u" || next === "--unset") {
					index += 2;
					continue;
				}
				if (next.startsWith("-") && next !== "--") {
					index += 1;
					continue;
				}
				if (next === "--") {
					index += 1;
					break;
				}
				break;
			}
			continue;
		}
		if (ENV_ASSIGN_RE.test(token)) {
			index += 1;
			continue;
		}
		break;
	}

	if (index >= tokens.length) return null;
	const exeToken = tokens[index] as string;
	const exe = executableName(exeToken);

	let binary: "agent" | "cursor-agent" | null = null;
	let argsStart = index + 1;

	if (exe === "agent" || exe === "cursor-agent") {
		binary = exe;
	} else if (JS_RUNTIMES.has(exe)) {
		let scriptIdx = index + 1;
		while (scriptIdx < tokens.length) {
			const tok = tokens[scriptIdx] as string;
			if (tok === "--") {
				scriptIdx += 1;
				break;
			}
			if (JS_RUNTIME_VALUE_FLAGS.has(tok)) {
				scriptIdx += 2;
				continue;
			}
			if (tok.startsWith("-")) {
				scriptIdx += 1;
				continue;
			}
			break;
		}
		const scriptToken = tokens[scriptIdx];
		if (!scriptToken) return null;
		const normalizedScript = scriptToken.replaceAll("\\", "/").toLowerCase();
		const scriptBase = executableName(scriptToken).replace(
			/\.(?:[cm]?js|ts)$/,
			"",
		);
		if (scriptBase === "cursor-agent") {
			binary = "cursor-agent";
			argsStart = scriptIdx + 1;
		} else if (
			(normalizedScript.includes("/.cursor/") ||
				normalizedScript.includes("cursor-agent")) &&
			(scriptBase === "agent" || scriptBase === "index")
		) {
			binary = "cursor-agent";
			argsStart = scriptIdx + 1;
		}
	}

	if (!binary) return null;

	const args = tokens.slice(argsStart);
	let explicitChatId: string | undefined;
	let inlinePrompt: string | undefined;
	let firstPositional: string | undefined;
	let afterDoubleDash = false;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		if (!afterDoubleDash && arg === "--") {
			afterDoubleDash = true;
			continue;
		}
		if (!afterDoubleDash) {
			if (UTILITY_FLAGS.has(arg)) return null;

			const eqIndex = arg.indexOf("=");
			if (eqIndex > 0 && arg.startsWith("-")) {
				const flag = arg.slice(0, eqIndex);
				const value = arg.slice(eqIndex + 1);
				if (CHAT_ID_FLAGS.has(flag) && value) {
					explicitChatId = value;
				} else if (PROMPT_FLAGS.has(flag) && value) {
					inlinePrompt = value;
				}
				continue;
			}

			if (CHAT_ID_FLAGS.has(arg)) {
				const next = args[i + 1];
				if (next && !next.startsWith("-")) {
					explicitChatId = next;
					i += 1;
				}
				continue;
			}

			if (PROMPT_FLAGS.has(arg)) {
				const next = args[i + 1];
				if (next !== undefined) {
					inlinePrompt = next;
					i += 1;
				}
				continue;
			}

			if (VALUE_FLAGS.has(arg)) {
				i += 1;
				continue;
			}

			if (arg.startsWith("-")) {
				continue;
			}
		}

		if (firstPositional === undefined) {
			firstPositional = arg;
			if (!afterDoubleDash && UTILITY_SUBCOMMANDS.has(arg.toLowerCase())) {
				return null;
			}
			if (!afterDoubleDash && arg.toLowerCase() === "resume") {
				const next = args[i + 1];
				if (next && !next.startsWith("-")) {
					explicitChatId = next;
					i += 1;
				}
				continue;
			}
			if (!afterDoubleDash && arg.toLowerCase() === "chat") {
				continue;
			}
			if (inlinePrompt === undefined) {
				inlinePrompt = arg;
			}
		} else if (inlinePrompt === undefined) {
			inlinePrompt = arg;
		}
	}

	return {
		binary,
		args,
		...(explicitChatId === undefined ? {} : { explicitChatId }),
		...(inlinePrompt === undefined ? {} : { inlinePrompt }),
	};
}

function cleanUserText(raw: string): string {
	const unwrapped = raw
		.replace(/<\/?user_query>/gi, " ")
		.replace(/<system_reminder>[\s\S]*?<\/system_reminder>/gi, " ");
	return sanitizeMessage(unwrapped);
}

function extractTextFromContent(content: unknown): string | undefined {
	if (typeof content === "string") {
		const trimmed = content.trim();
		return trimmed === "" ? undefined : trimmed;
	}
	if (Array.isArray(content)) {
		const parts: string[] = [];
		for (const item of content) {
			if (typeof item === "string") {
				parts.push(item);
			} else if (isRecord(item)) {
				if (typeof item.text === "string") parts.push(item.text);
				else if (typeof item.content === "string") parts.push(item.content);
			}
		}
		const joined = parts.join(" ").trim();
		return joined === "" ? undefined : joined;
	}
	if (isRecord(content) && typeof content.text === "string") {
		const trimmed = content.text.trim();
		return trimmed === "" ? undefined : trimmed;
	}
	return undefined;
}

function extractToolName(record: Record<string, unknown>): string | undefined {
	if (typeof record.tool_name === "string" && record.tool_name.trim() !== "") {
		return record.tool_name.trim();
	}
	if (typeof record.toolName === "string" && record.toolName.trim() !== "") {
		return record.toolName.trim();
	}
	const calls = record.tool_calls ?? record.toolCalls;
	if (Array.isArray(calls) && calls.length > 0) {
		const last = calls[calls.length - 1];
		if (isRecord(last)) {
			if (typeof last.name === "string" && last.name.trim() !== "") {
				return last.name.trim();
			}
			if (
				isRecord(last.function) &&
				typeof last.function.name === "string" &&
				last.function.name.trim() !== ""
			) {
				return last.function.name.trim();
			}
		}
	}
	if (Array.isArray(record.content)) {
		for (let i = record.content.length - 1; i >= 0; i--) {
			const part = record.content[i];
			if (
				isRecord(part) &&
				(part.type === "tool_use" || part.type === "tool-call") &&
				typeof part.name === "string" &&
				part.name.trim() !== ""
			) {
				return part.name.trim();
			}
		}
	}
	return undefined;
}

interface RawTokenCounts {
	totalTokens?: number;
	inputTokens?: number;
	outputTokens?: number;
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
}

function finiteNonNeg(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: undefined;
}

function readTokenObject(obj: unknown): RawTokenCounts | undefined {
	if (!isRecord(obj)) return undefined;
	const candidates: Record<string, unknown>[] = [obj];
	for (const nested of ["usage", "tokenUsage", "token_usage"]) {
		if (isRecord(obj[nested]))
			candidates.push(obj[nested] as Record<string, unknown>);
	}
	if (isRecord(obj.metrics) && isRecord(obj.metrics.usage)) {
		candidates.push(obj.metrics.usage as Record<string, unknown>);
	}
	if (isRecord(obj.metadata) && isRecord(obj.metadata.usage)) {
		candidates.push(obj.metadata.usage as Record<string, unknown>);
	}

	for (const src of candidates) {
		const totalTokens = finiteNonNeg(src.totalTokens ?? src.total_tokens);
		const inputTokens = finiteNonNeg(
			src.inputTokens ??
				src.input_tokens ??
				src.promptTokens ??
				src.prompt_tokens,
		);
		const outputTokens = finiteNonNeg(
			src.outputTokens ??
				src.output_tokens ??
				src.completionTokens ??
				src.completion_tokens,
		);
		const cacheReadTokens = finiteNonNeg(
			src.cacheReadTokens ??
				src.cache_read_tokens ??
				src.cache_read_input_tokens ??
				src.cached_tokens,
		);
		const cacheWriteTokens = finiteNonNeg(
			src.cacheWriteTokens ??
				src.cache_write_tokens ??
				src.cache_creation_input_tokens,
		);
		if (
			totalTokens !== undefined ||
			inputTokens !== undefined ||
			outputTokens !== undefined ||
			cacheReadTokens !== undefined ||
			cacheWriteTokens !== undefined
		) {
			return {
				...(totalTokens === undefined ? {} : { totalTokens }),
				...(inputTokens === undefined ? {} : { inputTokens }),
				...(outputTokens === undefined ? {} : { outputTokens }),
				...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
				...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
			};
		}
	}
	return undefined;
}

class TokenAccumulator {
	private seen = false;
	private totalTokens = 0;
	private inputTokens = 0;
	private outputTokens = 0;
	private cacheReadTokens = 0;
	private cacheWriteTokens = 0;
	private hasInput = false;
	private hasOutput = false;
	private hasCacheRead = false;
	private hasCacheWrite = false;
	private cumulative?: SessionTokenUsage;
	private seenIds = new Set<string>();

	addEvent(counts: RawTokenCounts, dedupeId?: string, cumulative = false) {
		const computedTotal =
			counts.totalTokens ??
			(counts.inputTokens ?? 0) +
				(counts.outputTokens ?? 0) +
				(counts.cacheReadTokens ?? 0) +
				(counts.cacheWriteTokens ?? 0);

		if (cumulative) {
			const candidate: SessionTokenUsage = {
				available: true,
				totalTokens: computedTotal,
				...(counts.inputTokens === undefined
					? {}
					: { inputTokens: counts.inputTokens }),
				...(counts.outputTokens === undefined
					? {}
					: { outputTokens: counts.outputTokens }),
				...(counts.cacheReadTokens === undefined
					? {}
					: { cacheReadTokens: counts.cacheReadTokens }),
				...(counts.cacheWriteTokens === undefined
					? {}
					: { cacheWriteTokens: counts.cacheWriteTokens }),
			};
			if (
				!this.cumulative ||
				!this.cumulative.available ||
				computedTotal >= this.cumulative.totalTokens
			) {
				this.cumulative = candidate;
			}
			return;
		}

		if (dedupeId) {
			if (this.seenIds.has(dedupeId)) return;
			this.seenIds.add(dedupeId);
		}
		this.seen = true;
		this.totalTokens += computedTotal;
		if (counts.inputTokens !== undefined) {
			this.hasInput = true;
			this.inputTokens += counts.inputTokens;
		}
		if (counts.outputTokens !== undefined) {
			this.hasOutput = true;
			this.outputTokens += counts.outputTokens;
		}
		if (counts.cacheReadTokens !== undefined) {
			this.hasCacheRead = true;
			this.cacheReadTokens += counts.cacheReadTokens;
		}
		if (counts.cacheWriteTokens !== undefined) {
			this.hasCacheWrite = true;
			this.cacheWriteTokens += counts.cacheWriteTokens;
		}
	}

	build(): SessionTokenUsage | undefined {
		const summed: SessionTokenUsage | undefined = this.seen
			? {
					available: true,
					totalTokens: this.totalTokens,
					...(this.hasInput ? { inputTokens: this.inputTokens } : {}),
					...(this.hasOutput ? { outputTokens: this.outputTokens } : {}),
					...(this.hasCacheRead
						? { cacheReadTokens: this.cacheReadTokens }
						: {}),
					...(this.hasCacheWrite
						? { cacheWriteTokens: this.cacheWriteTokens }
						: {}),
				}
			: undefined;
		if (!summed) return this.cumulative;
		if (!this.cumulative || !this.cumulative.available) return summed;
		return this.cumulative.totalTokens >= summed.totalTokens
			? this.cumulative
			: summed;
	}
}

function parseTimestampMs(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) {
		return value < 1e12 ? value * 1000 : value;
	}
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Date.parse(value);
		if (!Number.isNaN(parsed)) return parsed;
	}
	return undefined;
}

function applyMetadataObject(
	obj: Record<string, unknown>,
	state: {
		chatId?: string;
		cwd?: string;
		createdAtMs?: number;
		task?: string;
		currentActivity?: string;
		hasLiveActivity: boolean;
		tokens: TokenAccumulator;
	},
): void {
	for (const key of ["agentId", "chatId", "sessionId", "id"]) {
		const val = obj[key];
		if (typeof val === "string" && SAFE_CHAT_ID.test(val) && !state.chatId) {
			state.chatId = val;
		}
	}
	for (const key of ["workspacePath", "cwd", "workspaceRoot", "projectPath"]) {
		const val = obj[key];
		if (typeof val === "string" && val.trim() !== "" && !state.cwd) {
			state.cwd = normalizePath(val.trim());
		}
	}
	for (const key of ["createdAt", "created_at", "startedAt", "started_at"]) {
		const ms = parseTimestampMs(obj[key]);
		if (ms !== undefined && state.createdAtMs === undefined) {
			state.createdAtMs = ms;
		}
	}
	for (const key of ["name", "title", "summary", "task", "prompt"]) {
		const val = obj[key];
		if (typeof val === "string" && val.trim() !== "" && !state.task) {
			state.task = cleanUserText(val);
		}
	}
	for (const key of ["currentActivity", "activity"]) {
		const val = obj[key];
		if (typeof val === "string" && val.trim() !== "") {
			state.currentActivity = sanitizeMessage(val);
			state.hasLiveActivity = true;
		}
	}
	const usage = readTokenObject(obj);
	if (usage) {
		state.tokens.addEvent(usage, undefined, true);
	}
}

function applyMessageObject(
	obj: Record<string, unknown>,
	state: {
		chatId?: string;
		cwd?: string;
		createdAtMs?: number;
		task?: string;
		currentActivity?: string;
		hasLiveActivity: boolean;
		tokens: TokenAccumulator;
	},
): void {
	if (typeof obj.cwd === "string" && obj.cwd.trim() !== "" && !state.cwd) {
		state.cwd = normalizePath(obj.cwd.trim());
	}
	if (
		typeof obj.workspacePath === "string" &&
		obj.workspacePath.trim() !== "" &&
		!state.cwd
	) {
		state.cwd = normalizePath(obj.workspacePath.trim());
	}
	const ts = parseTimestampMs(obj.timestamp ?? obj.createdAt ?? obj.created_at);
	if (ts !== undefined && state.createdAtMs === undefined) {
		state.createdAtMs = ts;
	}

	const role =
		typeof obj.role === "string" ? obj.role.toLowerCase() : undefined;
	const type =
		typeof obj.type === "string" ? obj.type.toLowerCase() : undefined;
	const text = extractTextFromContent(obj.content ?? obj.text ?? obj.message);
	const toolName = extractToolName(obj);

	if (role === "user" || type === "user") {
		if (!state.task && text) {
			state.task = cleanUserText(text);
		}
		state.currentActivity = "Processing prompt";
		state.hasLiveActivity = true;
	} else if (role === "tool" || type === "tool_result") {
		state.currentActivity = toolName
			? sanitizeMessage(`Completed tool: ${toolName}`)
			: text
				? sanitizeMessage(`Tool output: ${text}`)
				: "Completed tool call";
		state.hasLiveActivity = true;
	} else if (
		role === "assistant" ||
		type === "assistant" ||
		toolName !== undefined
	) {
		if (toolName) {
			state.currentActivity = sanitizeMessage(`Running tool: ${toolName}`);
			state.hasLiveActivity = true;
		} else if (text) {
			state.currentActivity = sanitizeMessage(text);
			state.hasLiveActivity = true;
		} else {
			state.currentActivity = "Thinking";
			state.hasLiveActivity = true;
		}
	}

	const usage = readTokenObject(obj);
	if (usage) {
		const isSummary =
			type === "usage_summary" ||
			type === "session_usage" ||
			type === "summary";
		const dedupeId =
			typeof obj.id === "string"
				? obj.id
				: typeof obj.requestId === "string"
					? obj.requestId
					: undefined;
		state.tokens.addEvent(usage, dedupeId, isSummary);
	}
}

function decodeHexJson(value: string): unknown | undefined {
	if (value.length < 4 || value.length % 2 !== 0) return undefined;
	if (!/^[0-9a-fA-F]+$/.test(value)) return undefined;
	try {
		const decoded = Buffer.from(value, "hex").toString("utf8").trim();
		if (!decoded.startsWith("{") && !decoded.startsWith("[")) return undefined;
		return JSON.parse(decoded);
	} catch {
		return undefined;
	}
}

function inspectSqliteFile(dbPath: string): {
	isWal: boolean;
	dbSize: number;
	hasWalFile: boolean;
	walSize: number;
} {
	const dbStat = lstatSync(dbPath);
	if (dbStat.isSymbolicLink() || !dbStat.isFile()) {
		throw new Error("Database path is not a regular file");
	}
	const header = Buffer.alloc(SQLITE_HEADER_BYTES);
	let bytesRead = 0;
	const fd = openSync(dbPath, "r");
	try {
		bytesRead = readSync(fd, header, 0, SQLITE_HEADER_BYTES, 0);
	} finally {
		closeSync(fd);
	}
	const headerIsWal = bytesRead >= 20 && (header[18] === 2 || header[19] === 2);

	let hasWalFile = false;
	let walSize = 0;
	try {
		const walStat = lstatSync(`${dbPath}-wal`);
		if (!walStat.isSymbolicLink() && walStat.isFile()) {
			hasWalFile = true;
			walSize = walStat.size;
		}
	} catch {
		// no sibling -wal file
	}

	let hasShmFile = false;
	try {
		const shmStat = lstatSync(`${dbPath}-shm`);
		if (!shmStat.isSymbolicLink() && shmStat.isFile()) {
			hasShmFile = true;
		}
	} catch {
		// no sibling -shm file
	}

	return {
		isWal: headerIsWal || hasWalFile || hasShmFile,
		dbSize: dbStat.size,
		hasWalFile,
		walSize,
	};
}

export function parseStoreDbReadOnly(dbPath: string): ParsedStoreData {
	const state: {
		chatId?: string;
		cwd?: string;
		createdAtMs?: number;
		task?: string;
		currentActivity?: string;
		hasLiveActivity: boolean;
		tokens: TokenAccumulator;
	} = {
		hasLiveActivity: false,
		tokens: new TokenAccumulator(),
	};
	const warnings: string[] = [];
	let readFailed = false;

	let db: Database | undefined;
	let tempDir: string | undefined;
	try {
		const info = inspectSqliteFile(dbPath);
		let openPath = dbPath;
		if (info.isWal) {
			const totalBytes = info.dbSize + info.walSize;
			if (totalBytes > MAX_SQLITE_COPY_BYTES) {
				warnings.push(
					sanitizeMessage(
						`Skipped oversized WAL database ${basename(dbPath)} (${totalBytes} bytes)`,
					),
				);
				return {
					hasLiveActivity: false,
					warnings,
				};
			}
			tempDir = mkdtempSync(join(tmpdir(), "cursor-cli-wal-"));
			openPath = join(tempDir, "store.db");
			copyFileSync(dbPath, openPath);
			if (info.hasWalFile) {
				copyFileSync(`${dbPath}-wal`, `${openPath}-wal`);
			}
		}

		db = new Database(openPath, { readonly: true });
		db.run("PRAGMA query_only = ON");
		db.run("PRAGMA busy_timeout = 250");

		const tableRows = db
			.query("SELECT name FROM sqlite_master WHERE type = 'table'")
			.all() as Array<{ name?: string }>;
		const tables = new Set(
			tableRows
				.map((r) => r.name)
				.filter((n): n is string => typeof n === "string"),
		);

		if (tables.has("meta")) {
			const metaRows = db.query("SELECT key, value FROM meta").all() as Array<{
				key?: unknown;
				value?: unknown;
			}>;
			const scalarMeta: Record<string, unknown> = {};
			for (const row of metaRows) {
				if (typeof row.key !== "string" || typeof row.value !== "string") {
					continue;
				}
				const trimmed = row.value.trim();
				const hexParsed = decodeHexJson(trimmed);
				if (isRecord(hexParsed)) {
					applyMetadataObject(hexParsed, state);
					continue;
				}
				if (trimmed.startsWith("{")) {
					try {
						const parsed = JSON.parse(trimmed);
						if (isRecord(parsed)) {
							applyMetadataObject(parsed, state);
							continue;
						}
					} catch {
						// treat as scalar below
					}
				}
				scalarMeta[row.key] = trimmed;
			}
			if (Object.keys(scalarMeta).length > 0) {
				applyMetadataObject(scalarMeta, state);
			}
		}

		if (tables.has("blobs")) {
			const blobRows = db
				.query(
					`SELECT id, data FROM blobs ORDER BY rowid ASC LIMIT ${MAX_BLOB_ROWS}`,
				)
				.all() as Array<{ id?: unknown; data?: unknown }>;
			for (const row of blobRows) {
				let text: string | undefined;
				if (typeof row.data === "string") {
					text = row.data;
				} else if (row.data instanceof Uint8Array) {
					text = Buffer.from(row.data).toString("utf8");
				}
				if (!text) continue;
				const trimmed = text.trim();
				if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) continue;
				try {
					const parsed = JSON.parse(trimmed);
					if (isRecord(parsed)) {
						if (Array.isArray(parsed.messages)) {
							for (const msg of parsed.messages) {
								if (isRecord(msg)) applyMessageObject(msg, state);
							}
						} else {
							applyMessageObject(
								typeof row.id === "string" && parsed.id === undefined
									? { id: row.id, ...parsed }
									: parsed,
								state,
							);
						}
					} else if (Array.isArray(parsed)) {
						for (const item of parsed) {
							if (isRecord(item)) applyMessageObject(item, state);
						}
					}
				} catch {
					// non-JSON binary/protobuf blob, skip cleanly
				}
			}
		}

		if (tables.has("messages")) {
			const msgRows = db
				.query(
					`SELECT * FROM messages ORDER BY rowid ASC LIMIT ${MAX_BLOB_ROWS}`,
				)
				.all() as Array<Record<string, unknown>>;
			for (const row of msgRows) {
				if (typeof row.usage === "string" && row.usage.trim().startsWith("{")) {
					try {
						row.usage = JSON.parse(row.usage);
					} catch {
						// ignore malformed usage string
					}
				}
				applyMessageObject(row, state);
			}
		}
	} catch (error) {
		readFailed = true;
		warnings.push(
			sanitizeMessage(`Failed to read ${basename(dbPath)}: ${reasonOf(error)}`),
		);
	} finally {
		try {
			db?.close();
		} catch {
			// ignore close error
		}
		if (tempDir !== undefined) {
			try {
				rmSync(tempDir, { recursive: true, force: true });
			} catch {
				// ignore temp cleanup error
			}
		}
	}

	const tokens = state.tokens.build();
	return {
		...(state.chatId === undefined ? {} : { chatId: state.chatId }),
		...(state.cwd === undefined ? {} : { cwd: state.cwd }),
		...(state.createdAtMs === undefined
			? {}
			: { createdAtMs: state.createdAtMs }),
		...(state.task === undefined ? {} : { task: state.task }),
		...(state.currentActivity === undefined
			? {}
			: { currentActivity: state.currentActivity }),
		hasLiveActivity: state.hasLiveActivity,
		...(tokens === undefined ? {} : { tokens }),
		warnings,
		...(readFailed ? { readFailed: true } : {}),
	};
}

export function parseTranscriptContent(
	raw: string,
	format: "jsonl" | "json",
): ParsedStoreData {
	const state: {
		chatId?: string;
		cwd?: string;
		createdAtMs?: number;
		task?: string;
		currentActivity?: string;
		hasLiveActivity: boolean;
		tokens: TokenAccumulator;
	} = {
		hasLiveActivity: false,
		tokens: new TokenAccumulator(),
	};
	const warnings: string[] = [];

	if (format === "jsonl") {
		let malformedCount = 0;
		for (const line of raw.split("\n")) {
			const trimmed = line.trim();
			if (trimmed === "") continue;
			try {
				const parsed = JSON.parse(trimmed);
				if (isRecord(parsed)) {
					if (
						parsed.role !== undefined ||
						parsed.type !== undefined ||
						parsed.content !== undefined ||
						parsed.tool_calls !== undefined ||
						parsed.toolCalls !== undefined
					) {
						applyMessageObject(parsed, state);
					} else {
						applyMetadataObject(parsed, state);
					}
				}
			} catch {
				malformedCount += 1;
			}
		}
		if (malformedCount > 0) {
			warnings.push(
				sanitizeMessage(
					`Skipped ${malformedCount} malformed JSONL line${malformedCount === 1 ? "" : "s"}`,
				),
			);
		}
	} else {
		try {
			const parsed = JSON.parse(raw);
			if (Array.isArray(parsed)) {
				for (const item of parsed) {
					if (isRecord(item)) applyMessageObject(item, state);
				}
			} else if (isRecord(parsed)) {
				applyMetadataObject(parsed, state);
				if (Array.isArray(parsed.messages)) {
					for (const item of parsed.messages) {
						if (isRecord(item)) applyMessageObject(item, state);
					}
				}
			}
		} catch (error) {
			warnings.push(
				sanitizeMessage(`Malformed JSON metadata: ${reasonOf(error)}`),
			);
		}
	}

	const tokens = state.tokens.build();
	return {
		...(state.chatId === undefined ? {} : { chatId: state.chatId }),
		...(state.cwd === undefined ? {} : { cwd: state.cwd }),
		...(state.createdAtMs === undefined
			? {}
			: { createdAtMs: state.createdAtMs }),
		...(state.task === undefined ? {} : { task: state.task }),
		...(state.currentActivity === undefined
			? {}
			: { currentActivity: state.currentActivity }),
		hasLiveActivity: state.hasLiveActivity,
		...(tokens === undefined ? {} : { tokens }),
		warnings,
	};
}

function mergeParsedIntoRecord(
	existing: ChatStoreRecord | undefined,
	chatId: string,
	parsed: ParsedStoreData,
	meta: {
		mtimeMs: number;
		workspaceHash?: string;
		projectSlug?: string;
	},
): ChatStoreRecord {
	const base: ChatStoreRecord = existing ?? {
		chatId,
		mtimeMs: meta.mtimeMs,
		hasLiveActivity: false,
	};
	const mergedTokens =
		parsed.tokens?.available &&
		(!base.tokens?.available ||
			parsed.tokens.totalTokens >= base.tokens.totalTokens)
			? parsed.tokens
			: base.tokens;

	const useNewerActivity =
		parsed.currentActivity !== undefined &&
		(base.currentActivity === undefined || meta.mtimeMs >= base.mtimeMs);

	return {
		chatId,
		...((base.workspaceHash ?? meta.workspaceHash) === undefined
			? {}
			: { workspaceHash: base.workspaceHash ?? meta.workspaceHash }),
		...((base.projectSlug ?? meta.projectSlug) === undefined
			? {}
			: { projectSlug: base.projectSlug ?? meta.projectSlug }),
		...((base.cwd ?? parsed.cwd) === undefined
			? {}
			: { cwd: base.cwd ?? parsed.cwd }),
		mtimeMs: Math.max(base.mtimeMs, meta.mtimeMs),
		...((base.createdAtMs ?? parsed.createdAtMs) === undefined
			? {}
			: {
					createdAtMs:
						base.createdAtMs !== undefined && parsed.createdAtMs !== undefined
							? Math.min(base.createdAtMs, parsed.createdAtMs)
							: (base.createdAtMs ?? parsed.createdAtMs),
				}),
		...((base.task ?? parsed.task) === undefined
			? {}
			: { task: base.task ?? parsed.task }),
		...(useNewerActivity
			? { currentActivity: parsed.currentActivity }
			: base.currentActivity === undefined
				? {}
				: { currentActivity: base.currentActivity }),
		hasLiveActivity: base.hasLiveActivity || parsed.hasLiveActivity,
		...(mergedTokens === undefined ? {} : { tokens: mergedTokens }),
	};
}

interface CacheEntry {
	fingerprint: string;
	mtimeMs: number;
	data: ParsedStoreData;
}

class BoundedFileCache {
	private readonly entries = new Map<string, CacheEntry>();
	private readonly maxEntries: number;

	constructor(maxEntries: number) {
		this.maxEntries = Math.max(1, maxEntries);
	}

	get(path: string, fingerprint: string): CacheEntry | undefined {
		const hit = this.entries.get(path);
		if (!hit || hit.fingerprint !== fingerprint) return undefined;
		// Refresh recency for LRU eviction
		this.entries.delete(path);
		this.entries.set(path, hit);
		return hit;
	}

	set(path: string, entry: CacheEntry): void {
		if (this.entries.has(path)) {
			this.entries.delete(path);
		} else if (this.entries.size >= this.maxEntries) {
			const oldest = this.entries.keys().next().value;
			if (oldest !== undefined) this.entries.delete(oldest);
		}
		this.entries.set(path, entry);
	}
}

async function fileFingerprint(
	filePath: string,
	includeWal: boolean,
): Promise<{ fingerprint: string; mtimeMs: number; size: number } | undefined> {
	try {
		const st = await lstat(filePath);
		if (st.isSymbolicLink() || !st.isFile()) return undefined;
		let fingerprint = `${st.mtimeMs}:${st.size}`;
		let mtimeMs = st.mtimeMs;
		if (includeWal) {
			try {
				const wal = await lstat(`${filePath}-wal`);
				if (!wal.isSymbolicLink() && wal.isFile()) {
					fingerprint += `|${wal.mtimeMs}:${wal.size}`;
					if (wal.mtimeMs > mtimeMs) mtimeMs = wal.mtimeMs;
				}
			} catch {
				// no companion WAL file
			}
		}
		return { fingerprint, mtimeMs, size: st.size };
	} catch {
		return undefined;
	}
}

async function readTranscriptBounded(
	filePath: string,
	kind: "jsonl" | "json",
	knownSize: number,
	maxBytes: number = MAX_TRANSCRIPT_BYTES,
): Promise<ParsedStoreData> {
	if (kind === "json" && knownSize > maxBytes) {
		return {
			hasLiveActivity: false,
			warnings: [
				sanitizeMessage(
					`Skipped oversized JSON file ${basename(filePath)} (${knownSize} bytes)`,
				),
			],
		};
	}

	let handle: Awaited<ReturnType<typeof open>> | undefined;
	try {
		handle = await open(filePath, "r");
		const st = await handle.stat();
		if (!st.isFile()) {
			return {
				hasLiveActivity: false,
				warnings: [
					sanitizeMessage(`Failed to read ${basename(filePath)}: not a file`),
				],
				readFailed: true,
			};
		}
		if (st.size <= maxBytes) {
			const buf = Buffer.alloc(st.size);
			let offset = 0;
			while (offset < st.size) {
				const { bytesRead } = await handle.read(
					buf,
					offset,
					st.size - offset,
					offset,
				);
				if (bytesRead === 0) break;
				offset += bytesRead;
			}
			return parseTranscriptContent(
				buf.subarray(0, offset).toString("utf8"),
				kind,
			);
		}
		if (kind === "json") {
			return {
				hasLiveActivity: false,
				warnings: [
					sanitizeMessage(
						`Skipped oversized JSON file ${basename(filePath)} (${st.size} bytes)`,
					),
				],
			};
		}

		// Oversized JSONL: read bounded head (for initial prompt/task) + tail (for live activity)
		const headCap = Math.min(JSONL_HEAD_SLICE_BYTES, Math.floor(maxBytes / 4));
		const tailCap = Math.max(1, maxBytes - headCap);
		const headBuf = Buffer.alloc(headCap);
		const headRead = (await handle.read(headBuf, 0, headCap, 0)).bytesRead;
		let headText = headBuf.subarray(0, headRead).toString("utf8");
		const lastNewline = headText.lastIndexOf("\n");
		if (lastNewline >= 0) headText = headText.slice(0, lastNewline);

		const tailStart = Math.max(headRead, st.size - tailCap);
		const tailLen = Math.min(tailCap, st.size - tailStart);
		const tailBuf = Buffer.alloc(tailLen);
		const tailRead = (await handle.read(tailBuf, 0, tailLen, tailStart))
			.bytesRead;
		let tailText = tailBuf.subarray(0, tailRead).toString("utf8");
		const firstNewline = tailText.indexOf("\n");
		if (firstNewline >= 0) tailText = tailText.slice(firstNewline + 1);

		const parsed = parseTranscriptContent(`${headText}\n${tailText}`, "jsonl");
		return parsed;
	} catch (error) {
		return {
			hasLiveActivity: false,
			warnings: [
				sanitizeMessage(
					`Failed to read ${basename(filePath)}: ${reasonOf(error)}`,
				),
			],
			readFailed: true,
		};
	} finally {
		try {
			await handle?.close();
		} catch {
			// ignore close error
		}
	}
}

async function readDirSafe(dirPath: string): Promise<Dirent[]> {
	try {
		return await readdir(dirPath, { withFileTypes: true });
	} catch {
		return [];
	}
}

interface CandidateFile {
	filePath: string;
	kind: "sqlite" | "jsonl" | "json";
	chatId: string;
	workspaceHash?: string;
	projectSlug?: string;
	fingerprint: string;
	mtimeMs: number;
	size: number;
}

async function discoverChatStores(
	cursorHome: string,
	cache: BoundedFileCache,
	maxCacheEntries: number,
	priorityChatIds: ReadonlySet<string>,
	warnings: string[],
	onFileParse?: (path: string) => void,
): Promise<ChatStoreRecord[]> {
	const candidates: CandidateFile[] = [];

	// 1. Collect lightweight metadata under ~/.cursor/chats/<workspaceHash>/<chatId>/
	const chatsRoot = join(cursorHome, "chats");
	for (const hashEntry of await readDirSafe(chatsRoot)) {
		if (hashEntry.isSymbolicLink() || !hashEntry.isDirectory()) continue;
		const workspaceHash = hashEntry.name;
		const hashDir = join(chatsRoot, workspaceHash);
		for (const chatEntry of await readDirSafe(hashDir)) {
			if (chatEntry.isSymbolicLink() || !chatEntry.isDirectory()) continue;
			const chatId = chatEntry.name;
			if (!SAFE_CHAT_ID.test(chatId)) continue;
			const chatDir = join(hashDir, chatId);
			const files: Array<[string, "sqlite" | "jsonl" | "json"]> = [
				["store.db", "sqlite"],
				["meta.json", "json"],
				["metadata.json", "json"],
				["session.json", "json"],
				["transcript.jsonl", "jsonl"],
				["transcript.json", "json"],
			];
			for (const [name, kind] of files) {
				const filePath = join(chatDir, name);
				const fp = await fileFingerprint(filePath, kind === "sqlite");
				if (!fp) continue;
				candidates.push({
					filePath,
					kind,
					chatId,
					workspaceHash,
					fingerprint: fp.fingerprint,
					mtimeMs: fp.mtimeMs,
					size: fp.size,
				});
			}
		}
	}

	// 2. Collect lightweight metadata under ~/.cursor/projects/<projectSlug>/agent-transcripts/
	const projectsRoot = join(cursorHome, "projects");
	for (const projEntry of await readDirSafe(projectsRoot)) {
		if (projEntry.isSymbolicLink() || !projEntry.isDirectory()) continue;
		const projectSlug = projEntry.name;
		const txRoot = join(projectsRoot, projectSlug, "agent-transcripts");
		for (const entry of await readDirSafe(txRoot)) {
			if (entry.isSymbolicLink()) continue;
			if (entry.isFile()) {
				const kind: "jsonl" | "json" | null = entry.name.endsWith(".jsonl")
					? "jsonl"
					: entry.name.endsWith(".json")
						? "json"
						: null;
				if (!kind) continue;
				const chatId = entry.name.replace(/\.(?:jsonl|json)$/, "");
				if (!SAFE_CHAT_ID.test(chatId)) continue;
				const filePath = join(txRoot, entry.name);
				const fp = await fileFingerprint(filePath, false);
				if (!fp) continue;
				candidates.push({
					filePath,
					kind,
					chatId,
					projectSlug,
					fingerprint: fp.fingerprint,
					mtimeMs: fp.mtimeMs,
					size: fp.size,
				});
			} else if (entry.isDirectory()) {
				const chatId = entry.name;
				if (!SAFE_CHAT_ID.test(chatId)) continue;
				const subDir = join(txRoot, chatId);
				for (const sub of await readDirSafe(subDir)) {
					if (sub.isSymbolicLink() || !sub.isFile()) continue;
					const kind: "jsonl" | "json" | null = sub.name.endsWith(".jsonl")
						? "jsonl"
						: sub.name.endsWith(".json")
							? "json"
							: null;
					if (!kind) continue;
					const filePath = join(subDir, sub.name);
					const fp = await fileFingerprint(filePath, false);
					if (!fp) continue;
					candidates.push({
						filePath,
						kind,
						chatId,
						projectSlug,
						fingerprint: fp.fingerprint,
						mtimeMs: fp.mtimeMs,
						size: fp.size,
					});
				}
			}
		}
	}

	// Prioritize chatIds referenced by live processes, then newest mtimeMs, and cap to maxCacheEntries
	// so large chat histories never thrash the LRU cache.
	candidates.sort((a, b) => {
		const aPriority = priorityChatIds.has(a.chatId) ? 0 : 1;
		const bPriority = priorityChatIds.has(b.chatId) ? 0 : 1;
		if (aPriority !== bPriority) return aPriority - bPriority;
		return (
			b.mtimeMs - a.mtimeMs ||
			a.chatId.localeCompare(b.chatId) ||
			a.filePath.localeCompare(b.filePath)
		);
	});
	const selected = candidates.slice(0, Math.max(1, maxCacheEntries));

	const records = new Map<string, ChatStoreRecord>();
	for (const candidate of selected) {
		const hit = cache.get(candidate.filePath, candidate.fingerprint);
		let data: ParsedStoreData;
		let mtimeMs: number;
		if (hit) {
			data = hit.data;
			mtimeMs = hit.mtimeMs;
		} else {
			onFileParse?.(candidate.filePath);
			if (candidate.kind === "sqlite") {
				data = parseStoreDbReadOnly(candidate.filePath);
			} else {
				data = await readTranscriptBounded(
					candidate.filePath,
					candidate.kind,
					candidate.size,
				);
			}
			mtimeMs = candidate.mtimeMs;
			if (!data.readFailed) {
				cache.set(candidate.filePath, {
					fingerprint: candidate.fingerprint,
					mtimeMs,
					data,
				});
			}
		}

		for (const w of data.warnings) {
			warnings.push(sanitizeMessage(`${candidate.chatId}: ${w}`));
		}
		records.set(
			candidate.chatId,
			mergeParsedIntoRecord(
				records.get(candidate.chatId),
				candidate.chatId,
				data,
				{
					mtimeMs,
					...(candidate.workspaceHash === undefined
						? {}
						: { workspaceHash: candidate.workspaceHash }),
					...(candidate.projectSlug === undefined
						? {}
						: { projectSlug: candidate.projectSlug }),
				},
			),
		);
	}

	return [...records.values()];
}

function commandTokensForMatching(match: CursorCliCommandMatch): Set<string> {
	const set = new Set<string>();
	if (match.explicitChatId) set.add(match.explicitChatId);
	for (const arg of match.args) {
		set.add(arg);
		const eq = arg.indexOf("=");
		if (eq > 0 && eq < arg.length - 1) {
			set.add(arg.slice(eq + 1));
		}
	}
	return set;
}

function cwdMatchesStore(procCwd: string, store: ChatStoreRecord): boolean {
	const normalized = normalizePath(procCwd);
	if (store.cwd !== undefined && normalizePath(store.cwd) === normalized) {
		return true;
	}
	const hashes = new Set([workspaceHashForPath(normalized)]);
	try {
		const real = normalizePath(realpathSync(procCwd));
		if (real !== normalized) {
			hashes.add(workspaceHashForPath(real));
			if (store.cwd !== undefined && normalizePath(store.cwd) === real) {
				return true;
			}
		}
	} catch {
		// path may be synthetic in tests or inaccessible
	}
	if (store.workspaceHash !== undefined && hashes.has(store.workspaceHash)) {
		return true;
	}
	if (
		store.projectSlug !== undefined &&
		store.projectSlug === slugifyProjectPath(normalized)
	) {
		return true;
	}
	return false;
}

export function matchProcessesToStores(
	processes: readonly LocalProcessInfo[],
	stores: readonly ChatStoreRecord[],
): Map<number, ChatStoreRecord> {
	const matched = new Map<number, ChatStoreRecord>();
	const claimedChatIds = new Set<string>();

	// Sort processes newest-first (startedAtMs desc, pid desc) for deterministic matching
	const sorted = [...processes].sort(
		(a, b) => b.startedAtMs - a.startedAtMs || b.pid - a.pid,
	);
	const storeById = new Map(stores.map((s) => [s.chatId, s]));

	// Pass 1: exact whole-token chatId match in command arguments
	const unmatched: LocalProcessInfo[] = [];
	for (const proc of sorted) {
		const cmd = isCursorCliCommand(proc.command);
		if (!cmd) continue;
		const tokens = commandTokensForMatching(cmd);
		let found: ChatStoreRecord | undefined;
		if (cmd.explicitChatId) {
			const exact = storeById.get(cmd.explicitChatId);
			if (exact && !claimedChatIds.has(exact.chatId)) {
				found = exact;
			}
		}
		if (!found) {
			for (const token of tokens) {
				const candidate = storeById.get(token);
				if (candidate && !claimedChatIds.has(candidate.chatId)) {
					found = candidate;
					break;
				}
			}
		}
		if (found) {
			matched.set(proc.pid, found);
			claimedChatIds.add(found.chatId);
		} else if (cmd.explicitChatId === undefined) {
			// Skip cwd fallback for processes that named an explicit chatId
			// so an undiscovered --resume/--session target never claims an unrelated store.
			unmatched.push(proc);
		}
	}

	// Pass 2: newest-first cwd + recency fallback with start-time skew guard
	for (const proc of unmatched) {
		if (!proc.cwd) continue;
		const minMtimeMs = proc.startedAtMs - START_TIME_SKEW_MS;
		const eligible = stores
			.filter(
				(store) =>
					!claimedChatIds.has(store.chatId) &&
					store.mtimeMs >= minMtimeMs &&
					cwdMatchesStore(proc.cwd as string, store),
			)
			.sort(
				(a, b) =>
					b.mtimeMs - a.mtimeMs ||
					(b.createdAtMs ?? 0) - (a.createdAtMs ?? 0) ||
					a.chatId.localeCompare(b.chatId),
			);
		const best = eligible[0];
		if (best) {
			matched.set(proc.pid, best);
			claimedChatIds.add(best.chatId);
		}
	}

	return matched;
}

interface DeliveryWorkerIndexEntry {
	runId: string;
	key: string;
	finished: boolean;
	title?: string;
	mr?: string;
	runTokens?: number;
}

async function readIfPresent(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch {
		return undefined;
	}
}

async function loadDeliveryWorkersReadOnly(
	stateRoot: string | undefined,
): Promise<DeliveryWorkerIndexEntry[]> {
	if (!stateRoot || !existsSync(stateRoot)) return [];
	const workersRoot = join(stateRoot, "workers");
	const entries = await readDirSafe(workersRoot);
	const index: DeliveryWorkerIndexEntry[] = [];

	for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.isDirectory()) continue;
		let runId: string;
		try {
			runId = assertSafeRunId(entry.name);
		} catch {
			continue;
		}
		const rawDispatch = await readIfPresent(
			join(workersRoot, runId, "dispatch.json"),
		);
		if (rawDispatch === undefined) continue;
		let dispatch: WorkerDispatch;
		try {
			const parsed = WorkerDispatch.safeParse(JSON.parse(rawDispatch));
			if (!parsed.success) continue;
			dispatch = parsed.data;
		} catch {
			continue;
		}

		const ledgerText = await readIfPresent(
			join(stateRoot, "runs", `${runId}.md`),
		);
		const ledger = parseKeysTable(ledgerText ?? "");

		let runTokens: number | undefined;
		try {
			const spend = await readSpend(stateRoot, runId);
			if (spend && spend.unit === "tokens") {
				runTokens = spend.spent;
			}
		} catch {
			// ignore malformed spend record for enrichment
		}

		for (const worker of dispatch.workers) {
			const row = ledger.get(worker.key);
			index.push({
				runId,
				key: worker.key,
				finished: worker.finishedAt !== undefined,
				...(row?.title ? { title: row.title } : {}),
				...(row?.mr ? { mr: row.mr } : {}),
				...(runTokens === undefined ? {} : { runTokens }),
			});
		}
	}

	return index;
}

function matchDeliveryWorker(
	proc: LocalProcessInfo,
	index: readonly DeliveryWorkerIndexEntry[],
): DeliveryWorkerIndexEntry | undefined {
	if (index.length === 0) return undefined;
	const haystack = `${proc.cwd ?? ""} ${proc.command}`;
	const foundKeys = new Set<string>();
	for (const m of haystack.matchAll(TICKET_KEY_RE)) {
		if (m[1]) foundKeys.add(m[1].toUpperCase());
	}
	if (proc.cwd) {
		for (const seg of normalizePath(proc.cwd).split("/")) {
			if (/^[A-Za-z][A-Za-z0-9]+-\d+$/.test(seg)) {
				foundKeys.add(seg.toUpperCase());
			}
		}
	}
	if (foundKeys.size === 0) return undefined;

	const candidates = index.filter((entry) =>
		foundKeys.has(entry.key.toUpperCase()),
	);
	if (candidates.length === 0) return undefined;

	candidates.sort((a, b) => {
		const aHasRun = haystack.includes(a.runId) ? 0 : 1;
		const bHasRun = haystack.includes(b.runId) ? 0 : 1;
		if (aHasRun !== bHasRun) return aHasRun - bHasRun;
		if (a.finished !== b.finished) return a.finished ? 1 : -1;
		return a.runId.localeCompare(b.runId) || a.key.localeCompare(b.key);
	});
	return candidates[0];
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

function readProcessCwd(pid: number): string | undefined {
	if (process.platform === "linux") {
		try {
			return readlinkSync(`/proc/${pid}/cwd`);
		} catch {
			return undefined;
		}
	}
	if (process.platform === "darwin") {
		try {
			const res = Bun.spawnSync(
				["lsof", "-a", "-d", "cwd", "-p", String(pid), "-Fn"],
				{ stdout: "pipe", stderr: "pipe" },
			);
			if (res.exitCode !== 0) return undefined;
			for (const line of res.stdout.toString().split("\n")) {
				if (line.startsWith("n") && line.length > 1) return line.slice(1);
			}
		} catch {
			return undefined;
		}
	}
	return undefined;
}

export async function defaultListProcesses(): Promise<LocalProcessInfo[]> {
	const proc = Bun.spawn(
		["ps", "-eo", "pid=,ppid=,pgid=,stat=,lstart=,args="],
		{
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, LC_ALL: "C" },
		},
	);
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (exitCode !== 0) {
		throw new Error(stderr.trim() || `ps exited with code ${exitCode}`);
	}

	const results: LocalProcessInfo[] = [];
	const lineRe =
		/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s+(.+)$/;

	for (const line of stdout.split("\n")) {
		const m = lineRe.exec(line);
		if (!m) continue;
		const pid = Number(m[1]);
		const ppid = Number(m[2]);
		const pgid = Number(m[3]);
		const statStr = m[4] as string;
		const lstart = m[5] as string;
		const command = (m[6] as string).trim();
		if (statStr.startsWith("Z")) continue;
		if (!isCursorCliCommand(command)) continue;
		const startedAtMs = Date.parse(lstart);
		const cwd = readProcessCwd(pid);
		results.push({
			pid,
			ppid,
			pgid,
			command,
			...(cwd === undefined ? {} : { cwd }),
			startedAtMs: Number.isNaN(startedAtMs) ? Date.now() : startedAtMs,
		});
	}

	return results;
}

function defaultReadProcessTable(): ProcessTableEntry[] {
	const res = Bun.spawnSync(["ps", "-eo", "pid=,ppid=,pgid=,stat="], {
		stdout: "pipe",
		stderr: "pipe",
		env: { ...process.env, LC_ALL: "C" },
	});
	if (res.exitCode !== 0) {
		throw new Error(
			res.stderr.toString().trim() || `ps exited with code ${res.exitCode}`,
		);
	}
	const entries: ProcessTableEntry[] = [];
	for (const line of res.stdout.toString().split("\n")) {
		const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*(\S*)/.exec(line);
		if (!m) continue;
		entries.push({
			pid: Number(m[1]),
			ppid: Number(m[2]),
			pgid: Number(m[3]),
			...(m[4] ? { stat: m[4] } : {}),
		});
	}
	return entries;
}

function isAliveEntry(entry: ProcessTableEntry | undefined): boolean {
	return entry !== undefined && !(entry.stat ?? "").startsWith("Z");
}

function collectDescendantsPostOrder(
	rootPid: number,
	childrenByPpid: Map<number, number[]>,
	selfPid: number,
): number[] {
	const order: number[] = [];
	const visited = new Set<number>();
	const visit = (current: number) => {
		if (visited.has(current)) return;
		visited.add(current);
		for (const child of childrenByPpid.get(current) ?? []) {
			if (child !== selfPid) visit(child);
		}
		if (current !== selfPid) order.push(current);
	};
	visit(rootPid);
	return order;
}

function isAncestorOf(
	candidateAncestor: number,
	descendantPid: number,
	byPid: Map<number, ProcessTableEntry>,
): boolean {
	let cursor: number | undefined = descendantPid;
	const visited = new Set<number>();
	while (cursor !== undefined && cursor > 1 && !visited.has(cursor)) {
		visited.add(cursor);
		if (cursor === candidateAncestor) return true;
		cursor = byPid.get(cursor)?.ppid;
	}
	return false;
}

function sleepMs(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function defaultKillProcessTree(
	pid: number,
	options: KillProcessTreeOptions = {},
): Promise<{ ok: boolean; message: string }> {
	const selfPid = options.selfPid ?? process.pid;
	if (!Number.isSafeInteger(pid) || pid <= 1) {
		return {
			ok: false,
			message: `Refused to stop invalid PID ${String(pid)}`,
		};
	}
	if (pid === selfPid) {
		return {
			ok: false,
			message: "Refused to stop the monitor process itself",
		};
	}

	const readTable = options.readProcessTable ?? defaultReadProcessTable;
	const sendSignal =
		options.signal ??
		((target: number, sig: NodeJS.Signals | 0) => {
			process.kill(target, sig);
		});
	const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
	const pollMs = Math.max(10, options.pollMs ?? DEFAULT_POLL_MS);

	let table: ProcessTableEntry[];
	try {
		table = readTable();
	} catch (error) {
		return {
			ok: false,
			message: sanitizeMessage(
				`Could not inspect process table: ${reasonOf(error)}`,
			),
		};
	}

	const buildIndex = (rows: ProcessTableEntry[]) => {
		const byPid = new Map<number, ProcessTableEntry>();
		const children = new Map<number, number[]>();
		for (const row of rows) {
			byPid.set(row.pid, row);
			const list = children.get(row.ppid) ?? [];
			list.push(row.pid);
			children.set(row.ppid, list);
		}
		return { byPid, children };
	};

	const initial = buildIndex(table);
	if (isAncestorOf(pid, selfPid, initial.byPid)) {
		return {
			ok: false,
			message: "Refused to stop an ancestor of the monitor process",
		};
	}

	const targetEntry = initial.byPid.get(pid);
	if (!isAliveEntry(targetEntry)) {
		return {
			ok: false,
			message: `Process ${pid} is not running`,
		};
	}

	const selfEntry = initial.byPid.get(selfPid);
	if (targetEntry?.pgid === pid && selfEntry?.pgid === pid) {
		return {
			ok: false,
			message: "Refused to signal process group shared with the monitor",
		};
	}

	const canSignalGroup = targetEntry?.pgid === pid && selfEntry?.pgid !== pid;
	const trackedPids = new Set(
		collectDescendantsPostOrder(pid, initial.children, selfPid),
	);

	const trySignal = (
		target: number,
		sig: NodeJS.Signals,
	): { permError?: string } => {
		try {
			sendSignal(target, sig);
			return {};
		} catch (error) {
			const code = (error as NodeJS.ErrnoException)?.code;
			if (code === "ESRCH") return {};
			return { permError: reasonOf(error) };
		}
	};

	let permError: string | undefined;
	if (canSignalGroup) {
		permError = trySignal(-pid, "SIGTERM").permError;
	}
	for (const targetPid of trackedPids) {
		if (targetPid === selfPid) continue;
		const res = trySignal(targetPid, "SIGTERM");
		if (res.permError && !permError) permError = res.permError;
	}

	let tableReadError: string | undefined;
	const liveRemaining = (): number[] | null => {
		let rows: ProcessTableEntry[];
		try {
			rows = readTable();
			tableReadError = undefined;
		} catch (error) {
			tableReadError = reasonOf(error);
			return null;
		}
		const latest = buildIndex(rows);
		for (const desc of collectDescendantsPostOrder(
			pid,
			latest.children,
			selfPid,
		)) {
			trackedPids.add(desc);
		}
		const alive: number[] = [];
		for (const p of trackedPids) {
			if (p === selfPid) continue;
			if (isAliveEntry(latest.byPid.get(p))) alive.push(p);
		}
		return alive;
	};

	const deadline = Date.now() + graceMs;
	let remaining = liveRemaining();
	while (
		(remaining === null || remaining.length > 0) &&
		Date.now() < deadline
	) {
		await sleepMs(pollMs);
		remaining = liveRemaining();
	}

	if (remaining !== null && remaining.length === 0) {
		return {
			ok: true,
			message: `Stopped Cursor CLI process tree (pid ${pid}) with SIGTERM`,
		};
	}

	if (canSignalGroup) {
		const res = trySignal(-pid, "SIGKILL");
		if (res.permError && !permError) permError = res.permError;
	}
	const killTargets = remaining ?? [...trackedPids];
	for (const targetPid of killTargets) {
		if (targetPid === selfPid) continue;
		const res = trySignal(targetPid, "SIGKILL");
		if (res.permError && !permError) permError = res.permError;
	}

	const killDeadline = Date.now() + Math.min(500, Math.max(100, graceMs));
	remaining = liveRemaining();
	while (
		(remaining === null || remaining.length > 0) &&
		Date.now() < killDeadline
	) {
		await sleepMs(pollMs);
		remaining = liveRemaining();
	}

	if (remaining !== null && remaining.length === 0) {
		return {
			ok: true,
			message: `Stopped Cursor CLI process tree (pid ${pid}) with SIGKILL`,
		};
	}

	return {
		ok: false,
		message: sanitizeMessage(
			tableReadError
				? `Could not verify process tree termination (pid ${pid}): ${tableReadError}`
				: permError
					? `Failed to stop process tree (pid ${pid}): ${permError}`
					: `Process tree (pid ${pid}) still has live processes: ${(remaining ?? []).join(", ")}`,
		),
	};
}

function defaultHasCursorCliBinary(
	env: Record<string, string | undefined>,
): boolean {
	const pathValue = env.PATH;
	if (!pathValue) return false;
	return (
		Bun.which("cursor-agent", { PATH: pathValue }) !== null ||
		Bun.which("agent", { PATH: pathValue }) !== null
	);
}

export function createCursorCliProvider(
	options: CursorCliProviderOptions = {},
): SessionProvider {
	const maxCacheEntries = Math.max(
		1,
		options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES,
	);
	const cache = new BoundedFileCache(maxCacheEntries);

	const env = options.env ?? process.env;
	const selfPid = options.selfPid ?? process.pid;
	const cursorHome =
		options.cursorHome ?? join(options.homeDir ?? homedir(), ".cursor");
	const listProcesses = options.listProcesses ?? defaultListProcesses;
	const killProcessTree = options.killProcessTree ?? defaultKillProcessTree;
	const hasBinary = options.hasBinary ?? (() => defaultHasCursorCliBinary(env));

	const collectPriorityChatIds = (
		entries: ReadonlyArray<{
			proc: LocalProcessInfo;
			cmd: CursorCliCommandMatch;
		}>,
		extraChatId?: string,
	): Set<string> => {
		const ids = new Set<string>();
		if (extraChatId) ids.add(extraChatId);
		for (const entry of entries) {
			for (const token of commandTokensForMatching(entry.cmd)) {
				if (SAFE_CHAT_ID.test(token)) ids.add(token);
			}
		}
		return ids;
	};

	const resolveDeliveryStateRoot = (): string | undefined => {
		if (options.stateRoot !== undefined) return options.stateRoot;
		if (options.repoRoot !== undefined) {
			return resolveStateRoot(env, options.repoRoot);
		}
		return undefined;
	};

	const listActiveCursorProcesses = async (): Promise<
		Array<{ proc: LocalProcessInfo; cmd: CursorCliCommandMatch }>
	> => {
		const raw = await listProcesses();
		const active: Array<{
			proc: LocalProcessInfo;
			cmd: CursorCliCommandMatch;
		}> = [];
		for (const proc of raw) {
			const cmd = isCursorCliCommand(proc.command);
			if (!cmd) continue;
			active.push({ proc, cmd });
		}
		return active;
	};

	return {
		id: "cursor-cli",

		async listSessions(now: Date) {
			let activeProcesses: Array<{
				proc: LocalProcessInfo;
				cmd: CursorCliCommandMatch;
			}>;
			try {
				activeProcesses = await listActiveCursorProcesses();
			} catch (error) {
				return {
					mode: "failed",
					message: sanitizeMessage(reasonOf(error)),
					sessions: [],
				};
			}

			const chatsExists = existsSync(join(cursorHome, "chats"));
			const projectsExists = existsSync(join(cursorHome, "projects"));
			const installed =
				activeProcesses.length > 0 ||
				chatsExists ||
				projectsExists ||
				hasBinary();

			if (!installed) {
				return {
					mode: "absent",
					message: "Cursor CLI is not installed locally",
					sessions: [],
				};
			}

			if (activeProcesses.length === 0) {
				return { mode: "available", sessions: [] };
			}

			const warnings: string[] = [];
			const stores = await discoverChatStores(
				cursorHome,
				cache,
				maxCacheEntries,
				collectPriorityChatIds(activeProcesses),
				warnings,
				options.onFileParse,
			);
			const matchedStores = matchProcessesToStores(
				activeProcesses.map((entry) => entry.proc),
				stores,
			);
			const deliveryIndex = await loadDeliveryWorkersReadOnly(
				resolveDeliveryStateRoot(),
			);
			const idleLimitMinutes = resolveIdleLimit(options.idleLimitMinutes, env);

			const sessions: AgentSession[] = [];
			for (const { proc, cmd } of activeProcesses) {
				const store = matchedStores.get(proc.pid);
				const deliveryMatch = matchDeliveryWorker(proc, deliveryIndex);
				const durationSeconds = Math.max(
					0,
					Math.floor((now.getTime() - proc.startedAtMs) / 1000),
				);

				let status: AgentSession["status"] = "active";
				let idleMinutes = 0;
				if (store) {
					idleMinutes = Math.max(
						0,
						Math.floor((now.getTime() - store.mtimeMs) / 60_000),
					);
					if (idleMinutes >= idleLimitMinutes) {
						status = "idle";
					}
				}

				const task =
					store?.task ??
					(cmd.inlinePrompt ? cleanUserText(cmd.inlinePrompt) : undefined) ??
					deliveryMatch?.title ??
					store?.chatId ??
					(proc.cwd ? basename(normalizePath(proc.cwd)) : undefined) ??
					`Cursor CLI session (pid ${proc.pid})`;

				const hasLiveActivity = store?.hasLiveActivity ?? false;
				let currentActivity: string;
				if (store?.currentActivity) {
					currentActivity =
						status === "idle"
							? sanitizeMessage(
									`${store.currentActivity} (idle ${idleMinutes}m)`,
								)
							: store.currentActivity;
				} else if (status === "idle") {
					currentActivity = `Idle for ${idleMinutes}m`;
				} else {
					currentActivity = `Running ${cmd.binary}`;
				}

				const tokens: SessionTokenUsage = store?.tokens ?? {
					available: false,
					reason: store
						? "Cursor CLI session has no recorded token usage"
						: "No local chat store matched this session",
				};

				const validPid = Number.isSafeInteger(proc.pid) && proc.pid > 1;
				const isSelf = proc.pid === selfPid;
				const canKill = validPid && !isSelf;
				const killReason = !validPid
					? "Session PID is not valid"
					: isSelf
						? "Cannot stop the monitor process itself"
						: undefined;

				const safeChatId =
					store && SAFE_CHAT_ID.test(store.chatId) ? store.chatId : undefined;
				const id = safeChatId
					? `cursor-cli:${proc.pid}:${safeChatId}`
					: `cursor-cli:${proc.pid}`;

				const delivery: DeliverySessionMeta | undefined = deliveryMatch
					? {
							runId: deliveryMatch.runId,
							key: deliveryMatch.key,
							...(deliveryMatch.mr === undefined
								? {}
								: { mr: deliveryMatch.mr }),
							sandboxed: false,
							...(deliveryMatch.runTokens === undefined
								? {}
								: { runTokens: deliveryMatch.runTokens }),
						}
					: undefined;

				const repo = normalizeRepoName(proc.cwd);
				sessions.push({
					id,
					provider: "cursor-cli",
					runtime: "local",
					status,
					startedAt: new Date(proc.startedAtMs).toISOString(),
					durationSeconds,
					task,
					currentActivity,
					...(repo === undefined ? {} : { repo }),
					...(proc.cwd && isAbsolute(proc.cwd)
						? { workspacePath: proc.cwd }
						: {}),
					tokens,
					capabilities: {
						canKill,
						...(killReason === undefined ? {} : { killReason }),
						hasTokens: tokens.available,
						hasLiveActivity,
					},
					...(delivery === undefined ? {} : { delivery }),
				});
			}

			return {
				mode: "available",
				...(warnings.length > 0
					? { message: sanitizeMessage(warnings.join("; ")) }
					: {}),
				sessions,
			};
		},

		async stopSession(sessionId: string) {
			if (
				sessionId.includes("..") ||
				sessionId.includes("/") ||
				sessionId.includes("\\")
			) {
				return {
					ok: false,
					message: "Refused unsafe session ID",
				};
			}
			const match = SESSION_ID_RE.exec(sessionId);
			if (!match) {
				return {
					ok: false,
					message: sanitizeMessage(
						`Invalid Cursor CLI session ID: ${sessionId}`,
					),
				};
			}
			const pid = Number(match[1]);
			const expectedChatId = match[2];
			if (!Number.isSafeInteger(pid) || pid <= 1) {
				return {
					ok: false,
					message: `Refused to stop invalid PID ${pid}`,
				};
			}
			if (pid === selfPid) {
				return {
					ok: false,
					message: "Cannot stop the monitor process itself",
				};
			}

			let activeProcesses: Array<{
				proc: LocalProcessInfo;
				cmd: CursorCliCommandMatch;
			}>;
			try {
				activeProcesses = await listActiveCursorProcesses();
			} catch (error) {
				return {
					ok: false,
					message: sanitizeMessage(
						`Could not verify active Cursor CLI processes: ${reasonOf(error)}`,
					),
				};
			}

			const isLiveCursorSession = activeProcesses.some(
				(entry) => entry.proc.pid === pid,
			);
			if (!isLiveCursorSession) {
				return {
					ok: false,
					message: `Cursor CLI session is no longer active (pid ${pid})`,
				};
			}

			if (expectedChatId !== undefined) {
				const stores = await discoverChatStores(
					cursorHome,
					cache,
					maxCacheEntries,
					collectPriorityChatIds(activeProcesses, expectedChatId),
					[],
					options.onFileParse,
				);
				const matchedStores = matchProcessesToStores(
					activeProcesses.map((entry) => entry.proc),
					stores,
				);
				const liveChatId = matchedStores.get(pid)?.chatId;
				if (liveChatId !== expectedChatId) {
					return {
						ok: false,
						message: sanitizeMessage(
							`Cursor CLI session chat ID mismatch for pid ${pid} (expected ${expectedChatId})`,
						),
					};
				}
			}

			try {
				const result = await killProcessTree(pid);
				return {
					ok: result.ok,
					message: sanitizeMessage(result.message),
				};
			} catch (error) {
				return {
					ok: false,
					message: sanitizeMessage(
						`Failed to stop Cursor CLI session (pid ${pid}): ${reasonOf(error)}`,
					),
				};
			}
		},
	};
}
