import { Database } from "bun:sqlite";
import {
	closeSync,
	copyFileSync,
	lstatSync,
	mkdtempSync,
	openSync,
	readFileSync,
	readSync,
	readdirSync,
	rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	type AgentSession,
	type SessionProvider,
	normalizeRepoName,
	sanitizeMessage,
} from "./monitor-types";

export const CURSOR_IDE_PROVIDER_ID = "cursor-ide";
export const CURSOR_IDE_KILL_REASON = "Cursor IDE sessions are read-only";
export const CURSOR_IDE_STOP_MESSAGE =
	"Cursor IDE sessions are read-only and cannot be stopped";
export const CURSOR_IDE_TOKEN_REASON =
	"Cursor IDE state.vscdb does not expose per-session token counts";

const SQLITE_MAGIC = "SQLite format 3\0";
const SQLITE_HEADER_BYTES = 100;
const MAX_DATE_MS = 8_640_000_000_000_000;
const DEFAULT_BUSY_TIMEOUT_MS = 250;
const MAX_BUSY_TIMEOUT_MS = 1000;
const DEFAULT_ACTIVE_WINDOW_MS = 30 * 60_000;
const DEFAULT_IDLE_WINDOW_MS = 2 * 60 * 60_000;
const DEFAULT_MAX_WORKSPACE_DBS = 64;
const DEFAULT_MAX_SESSIONS = 100;
const DEFAULT_MAX_SNAPSHOT_BYTES = 128 * 1024 * 1024;
const DEFAULT_MAX_KV_ROWS = 500;
const MAX_WORKSPACE_JSON_BYTES = 256 * 1024;

const TERMINAL_STATUSES = new Set([
	"completed",
	"finished",
	"done",
	"aborted",
	"cancelled",
	"canceled",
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

const FALLBACK_SQLITE_CODES = new Set([
	"SQLITE_BUSY",
	"SQLITE_LOCKED",
	"SQLITE_IOERR",
	"SQLITE_PROTOCOL",
	"SQLITE_CANTOPEN",
]);

export interface CursorStoragePathOptions {
	storageRoot?: string;
	dbPaths?: readonly string[];
	env?: Record<string, string | undefined>;
	platform?: NodeJS.Platform;
	homeDir?: string;
	maxWorkspaceDbs?: number;
}

export interface SqliteLikeStatement {
	get(...params: unknown[]): unknown;
	all(...params: unknown[]): unknown[];
}

export interface SqliteLike {
	exec(sql: string): unknown;
	query(sql: string): SqliteLikeStatement;
	close(): void;
}

export interface CursorIdeProviderOptions extends CursorStoragePathOptions {
	busyTimeoutMs?: number;
	activeWindowMs?: number;
	idleWindowMs?: number;
	maxSessions?: number;
	maxSnapshotBytes?: number;
	maxKvRows?: number;
	openDatabase?: (path: string) => SqliteLike;
}

interface RegularFileInfo {
	mtimeMs: number;
	size: number;
}

interface RawComposer {
	composerId: string;
	createdAtMs?: number;
	updatedAtMs?: number;
	lastReadAtMs?: number;
	hasUnreadMessages?: boolean;
	needsInputReason?: string;
	isArchived: boolean;
	status?: string;
	title?: string;
	activity?: string;
	contextTokensUsed?: number;
	repo?: string;
	workspacePath?: string;
	parentComposerId?: string;
	subagentComposerIds?: string[];
}

interface QueryComposersResult {
	composers: RawComposer[];
	malformedRows: number;
}

interface DbCacheEntry {
	mtimeMs: number;
	size: number;
	walMtimeMs: number | null;
	walSize: number | null;
	composers: RawComposer[];
	malformedRows: number;
}

export async function refuseCursorIdeStop(): Promise<{
	ok: false;
	message: string;
}> {
	return { ok: false, message: CURSOR_IDE_STOP_MESSAGE };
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

function defaultUserDir(
	platform: NodeJS.Platform,
	homeDir: string,
	env: Record<string, string | undefined>,
): string {
	if (platform === "darwin") {
		return join(homeDir, "Library", "Application Support", "Cursor", "User");
	}
	if (platform === "win32") {
		const appData = env.APPDATA?.trim();
		return appData
			? join(appData, "Cursor", "User")
			: join(homeDir, "AppData", "Roaming", "Cursor", "User");
	}
	const xdg = env.XDG_CONFIG_HOME?.trim();
	return xdg
		? join(xdg, "Cursor", "User")
		: join(homeDir, ".config", "Cursor", "User");
}

export function resolveCursorStoragePaths(
	options: CursorStoragePathOptions = {},
): string[] {
	const maxWorkspaceDbs = Math.max(
		0,
		Math.floor(options.maxWorkspaceDbs ?? DEFAULT_MAX_WORKSPACE_DBS),
	);

	if (options.dbPaths !== undefined) {
		const seen = new Set<string>();
		const out: string[] = [];
		for (const rawPath of options.dbPaths) {
			const candidate = resolve(rawPath);
			if (seen.has(candidate)) continue;
			seen.add(candidate);
			if (statRegularNonSymlink(candidate) !== null) {
				out.push(candidate);
			}
		}
		return out;
	}

	const env = options.env ?? process.env;
	const platform = options.platform ?? process.platform;
	const homeDir = options.homeDir ?? homedir();
	const userDir =
		options.storageRoot?.trim() ||
		env.CURSOR_IDE_USER_DIR?.trim() ||
		defaultUserDir(platform, homeDir, env);

	if (!isNonSymlinkDirectory(userDir)) {
		return [];
	}

	const results: string[] = [];
	const globalDir = join(userDir, "globalStorage");
	if (isNonSymlinkDirectory(globalDir)) {
		const globalDb = join(globalDir, "state.vscdb");
		if (statRegularNonSymlink(globalDb) !== null) {
			results.push(globalDb);
		}
	}

	const workspaceRoot = join(userDir, "workspaceStorage");
	if (maxWorkspaceDbs > 0 && isNonSymlinkDirectory(workspaceRoot)) {
		const candidates: Array<{ path: string; mtimeMs: number }> = [];
		try {
			const entries = readdirSync(workspaceRoot, { withFileTypes: true });
			for (const entry of entries) {
				if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
				const dbPath = join(workspaceRoot, entry.name, "state.vscdb");
				const info = statRegularNonSymlink(dbPath);
				if (info !== null) {
					candidates.push({ path: dbPath, mtimeMs: info.mtimeMs });
				}
			}
		} catch {
			// Unreadable workspaceStorage directory degrades cleanly to whatever was found.
		}
		candidates.sort(
			(a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path),
		);
		for (const item of candidates.slice(0, maxWorkspaceDbs)) {
			results.push(item.path);
		}
	}

	return results;
}

function readHeaderMode(dbPath: string, size: number): { isWal: boolean } {
	if (size < SQLITE_HEADER_BYTES) {
		throw new Error("corrupt SQLite database header");
	}
	const buffer = Buffer.alloc(SQLITE_HEADER_BYTES);
	const fd = openSync(dbPath, "r");
	try {
		const bytesRead = readSync(fd, buffer, 0, SQLITE_HEADER_BYTES, 0);
		if (bytesRead < SQLITE_HEADER_BYTES) {
			throw new Error("corrupt SQLite database header");
		}
	} finally {
		closeSync(fd);
	}
	if (buffer.subarray(0, 16).toString("utf8") !== SQLITE_MAGIC) {
		throw new Error("file is not a valid SQLite database");
	}
	return { isWal: buffer[18] === 2 || buffer[19] === 2 };
}

function isRetryableSqliteError(error: unknown): boolean {
	if (error && typeof error === "object" && "code" in error) {
		const code = String((error as { code?: unknown }).code ?? "");
		if (FALLBACK_SQLITE_CODES.has(code)) return true;
	}
	const message = error instanceof Error ? error.message : String(error);
	return /SQLITE_(?:BUSY|LOCKED|IOERR|PROTOCOL|CANTOPEN)|\bbusy\b|\blocked\b/i.test(
		message,
	);
}

function decodeBlob(value: unknown): string | null {
	if (typeof value === "string") return value;
	if (value instanceof Uint8Array) {
		return Buffer.from(
			value.buffer,
			value.byteOffset,
			value.byteLength,
		).toString("utf8");
	}
	return null;
}

function toValidDateMs(ms: number): number | undefined {
	if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_DATE_MS) return undefined;
	return Number.isNaN(new Date(ms).getTime()) ? undefined : ms;
}

function safeIsoTimestamp(ms: number | undefined, fallbackMs: number): string {
	const valid = ms === undefined ? undefined : toValidDateMs(ms);
	const chosen = valid ?? toValidDateMs(fallbackMs) ?? 0;
	return new Date(chosen).toISOString();
}

function parseTimestampMs(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) {
		const ms = value < 1e11 ? Math.floor(value * 1000) : Math.floor(value);
		return toValidDateMs(ms);
	}
	if (typeof value === "string" && value.trim() !== "") {
		const asNum = Number(value);
		if (Number.isFinite(asNum) && asNum > 0) {
			const ms = asNum < 1e11 ? Math.floor(asNum * 1000) : Math.floor(asNum);
			return toValidDateMs(ms);
		}
		const parsed = Date.parse(value);
		return toValidDateMs(parsed);
	}
	return undefined;
}

function firstNonEmptyLine(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	for (const line of value.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed !== "") return trimmed;
	}
	return undefined;
}

function extractConversationActivity(
	record: Record<string, unknown>,
): string | undefined {
	const subtitle = firstNonEmptyLine(record.subtitle);
	if (subtitle) return subtitle;

	const conversation = record.conversation;
	if (Array.isArray(conversation) && conversation.length > 0) {
		for (let i = conversation.length - 1; i >= 0; i--) {
			const entry = conversation[i];
			if (!entry || typeof entry !== "object") continue;
			const item = entry as Record<string, unknown>;
			const text =
				firstNonEmptyLine(item.text) ??
				firstNonEmptyLine(item.summary) ??
				firstNonEmptyLine(item.content);
			if (text) return text;
		}
	}

	const headers = record.fullConversationHeadersOnly;
	if (Array.isArray(headers) && headers.length > 0) {
		return `${headers.length} conversation message${headers.length === 1 ? "" : "s"}`;
	}

	return undefined;
}

function parsePositiveTokenCount(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
		return undefined;
	}
	return Math.floor(value);
}

function extractLocalWorkspacePath(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	let candidate = raw.trim();
	if (candidate === "") return undefined;
	if (candidate.startsWith("file://")) {
		try {
			candidate = fileURLToPath(candidate);
		} catch {
			return undefined;
		}
	} else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
		return undefined;
	}
	if (
		!isAbsolute(candidate) ||
		candidate.startsWith("-") ||
		candidate.includes("\0")
	) {
		return undefined;
	}
	for (let i = 0; i < candidate.length; i++) {
		const code = candidate.charCodeAt(i);
		if (code < 32 || code === 127) return undefined;
	}
	const resolved = resolve(candidate);
	if (!isAbsolute(resolved) || resolved.startsWith("-")) return undefined;
	return resolved.endsWith(".code-workspace") ? dirname(resolved) : resolved;
}

function isNonLocalUriObject(uri: Record<string, unknown>): boolean {
	if (typeof uri.scheme === "string" && uri.scheme.trim() !== "") {
		if (uri.scheme.trim().toLowerCase() !== "file") {
			return true;
		}
	}
	if (typeof uri.external === "string") {
		const ext = uri.external.trim();
		const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]+):/.exec(ext);
		if (schemeMatch && schemeMatch[1]?.toLowerCase() !== "file") {
			return true;
		}
	}
	return false;
}

function extractComposerWorkspacePath(
	obj: Record<string, unknown>,
): string | undefined {
	if (Array.isArray(obj.trackedGitRepos)) {
		for (const item of obj.trackedGitRepos) {
			if (!item || typeof item !== "object" || Array.isArray(item)) continue;
			const found = extractLocalWorkspacePath(
				(item as Record<string, unknown>).repoPath,
			);
			if (found) return found;
		}
	}
	if (
		obj.workspaceIdentifier &&
		typeof obj.workspaceIdentifier === "object" &&
		!Array.isArray(obj.workspaceIdentifier)
	) {
		const ws = obj.workspaceIdentifier as Record<string, unknown>;
		const uri =
			ws.uri && typeof ws.uri === "object" && !Array.isArray(ws.uri)
				? (ws.uri as Record<string, unknown>)
				: undefined;
		if (uri && !isNonLocalUriObject(uri)) {
			for (const candidate of [uri.fsPath, uri.path, uri.external]) {
				const found = extractLocalWorkspacePath(candidate);
				if (found) return found;
			}
		}
	}
	if (Array.isArray(obj.workspaceUris)) {
		for (const item of obj.workspaceUris) {
			const found = extractLocalWorkspacePath(item);
			if (found) return found;
		}
	}
	return undefined;
}

function extractComposerRepo(obj: Record<string, unknown>): string | undefined {
	if (Array.isArray(obj.trackedGitRepos)) {
		for (const item of obj.trackedGitRepos) {
			if (!item || typeof item !== "object" || Array.isArray(item)) continue;
			const repoPath = (item as Record<string, unknown>).repoPath;
			const normalized = normalizeRepoName(
				typeof repoPath === "string" ? repoPath : undefined,
			);
			if (normalized) return normalized;
		}
	}
	if (
		obj.workspaceIdentifier &&
		typeof obj.workspaceIdentifier === "object" &&
		!Array.isArray(obj.workspaceIdentifier)
	) {
		const ws = obj.workspaceIdentifier as Record<string, unknown>;
		const uri =
			ws.uri && typeof ws.uri === "object" && !Array.isArray(ws.uri)
				? (ws.uri as Record<string, unknown>)
				: undefined;
		for (const candidate of [uri?.fsPath, uri?.path, uri?.external]) {
			const normalized = normalizeRepoName(
				typeof candidate === "string" ? candidate : undefined,
			);
			if (normalized) return normalized;
		}
	}
	if (Array.isArray(obj.workspaceUris)) {
		for (const item of obj.workspaceUris) {
			const normalized = normalizeRepoName(
				typeof item === "string" ? item : undefined,
			);
			if (normalized) return normalized;
		}
	}
	return undefined;
}

function parseComposerObject(
	raw: unknown,
	fallbackId?: string,
): RawComposer | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const obj = raw as Record<string, unknown>;
	const rawId =
		typeof obj.composerId === "string" && obj.composerId.trim() !== ""
			? obj.composerId.trim()
			: fallbackId?.trim();
	if (!rawId) return null;

	const createdAtMs = parseTimestampMs(obj.createdAt);
	const updatedAtMs =
		parseTimestampMs(obj.lastUpdatedAt) ?? parseTimestampMs(obj.updatedAt);

	const title =
		firstNonEmptyLine(obj.name) ??
		firstNonEmptyLine(obj.title) ??
		firstNonEmptyLine(obj.text);

	const activity = extractConversationActivity(obj);
	const status =
		typeof obj.status === "string" && obj.status.trim() !== ""
			? obj.status.trim().toLowerCase()
			: undefined;
	const isArchived =
		obj.isArchived === true || obj.archived === true || status === "archived";
	const breakdown =
		obj.promptTokenBreakdown &&
		typeof obj.promptTokenBreakdown === "object" &&
		!Array.isArray(obj.promptTokenBreakdown)
			? (obj.promptTokenBreakdown as Record<string, unknown>)
			: undefined;
	const contextTokensUsed =
		parsePositiveTokenCount(obj.contextTokensUsed) ??
		parsePositiveTokenCount(breakdown?.totalUsedTokens);
	const repo = extractComposerRepo(obj);
	const workspacePath = extractComposerWorkspacePath(obj);
	const subagentInfo =
		obj.subagentInfo &&
		typeof obj.subagentInfo === "object" &&
		!Array.isArray(obj.subagentInfo)
			? (obj.subagentInfo as Record<string, unknown>)
			: undefined;
	const parentComposerId =
		typeof obj.parentComposerId === "string" &&
		obj.parentComposerId.trim() !== ""
			? obj.parentComposerId.trim()
			: typeof subagentInfo?.parentComposerId === "string" &&
					subagentInfo.parentComposerId.trim() !== ""
				? subagentInfo.parentComposerId.trim()
				: typeof subagentInfo?.rootParentConversationId === "string" &&
						subagentInfo.rootParentConversationId.trim() !== ""
					? subagentInfo.rootParentConversationId.trim()
					: undefined;
	const lastReadAtMs =
		parseTimestampMs(obj.lastReadAtMs) ?? parseTimestampMs(obj.lastViewedAtMs);
	const hasUnreadMessages =
		typeof obj.hasUnreadMessages === "boolean"
			? obj.hasUnreadMessages
			: undefined;
	let needsInputReason: string | undefined;
	if (status !== undefined && WAITING_INPUT_STATUSES.has(status)) {
		needsInputReason = `Waiting for user input (${status})`;
	} else if (
		obj.waitingForInput === true ||
		obj.needsUserInput === true ||
		obj.hasPendingApproval === true ||
		(obj.pendingApproval !== undefined && obj.pendingApproval !== null)
	) {
		needsInputReason = "Waiting for user input or approval in Cursor IDE";
	} else if (
		Array.isArray(obj.pendingDecisions) &&
		obj.pendingDecisions.length > 0
	) {
		needsInputReason = "Pending user decision in Cursor IDE";
	}
	const subagentComposerIds = Array.isArray(obj.subagentComposerIds)
		? obj.subagentComposerIds.filter(
				(id): id is string => typeof id === "string" && id.trim() !== "",
			)
		: undefined;

	return {
		composerId: rawId,
		...(createdAtMs === undefined ? {} : { createdAtMs }),
		...(updatedAtMs === undefined ? {} : { updatedAtMs }),
		...(lastReadAtMs === undefined ? {} : { lastReadAtMs }),
		...(hasUnreadMessages === undefined ? {} : { hasUnreadMessages }),
		...(needsInputReason === undefined ? {} : { needsInputReason }),
		isArchived,
		...(status === undefined ? {} : { status }),
		...(title === undefined ? {} : { title }),
		...(activity === undefined ? {} : { activity }),
		...(contextTokensUsed === undefined ? {} : { contextTokensUsed }),
		...(repo === undefined ? {} : { repo }),
		...(workspacePath === undefined ? {} : { workspacePath }),
		...(parentComposerId === undefined ? {} : { parentComposerId }),
		...(subagentComposerIds && subagentComposerIds.length > 0
			? { subagentComposerIds }
			: {}),
	};
}

function queryComposersFromDb(
	db: SqliteLike,
	busyTimeoutMs: number,
	maxKvRows: number,
): QueryComposersResult {
	db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
	const tableRows = db
		.query(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('ItemTable', 'cursorDiskKV')",
		)
		.all() as Array<{ name?: unknown }>;
	const tables = new Set(
		tableRows
			.map((row) => (typeof row?.name === "string" ? row.name : ""))
			.filter(Boolean),
	);

	const out: RawComposer[] = [];
	let malformedRows = 0;

	if (tables.has("ItemTable")) {
		const row = db
			.query("SELECT value FROM ItemTable WHERE key = ?")
			.get("composer.composerData") as { value?: unknown } | null | undefined;
		const text = decodeBlob(row?.value);
		if (text) {
			try {
				const parsed = JSON.parse(text) as { allComposers?: unknown };
				if (Array.isArray(parsed?.allComposers)) {
					for (const item of parsed.allComposers) {
						const composer = parseComposerObject(item);
						if (composer) out.push(composer);
					}
				}
			} catch {
				malformedRows += 1;
			}
		}
	}

	if (tables.has("cursorDiskKV")) {
		let rows: Array<{ key?: unknown; value?: unknown }>;
		try {
			rows = db
				.query(
					`SELECT key, value
					FROM cursorDiskKV
					WHERE key >= 'composerData:' AND key < 'composerData;' AND json_valid(value) = 1
					ORDER BY COALESCE(
						CAST(json_extract(value, '$.lastUpdatedAt') AS INTEGER),
						CAST(json_extract(value, '$.createdAt') AS INTEGER),
						0
					) DESC, rowid DESC
					LIMIT ?`,
				)
				.all(maxKvRows) as Array<{ key?: unknown; value?: unknown }>;
			const invalidRow = db
				.query(
					"SELECT COUNT(*) AS count FROM cursorDiskKV WHERE key >= 'composerData:' AND key < 'composerData;' AND (value IS NULL OR json_valid(value) = 0)",
				)
				.get() as { count?: unknown } | null | undefined;
			if (typeof invalidRow?.count === "number" && invalidRow.count > 0) {
				malformedRows += invalidRow.count;
			}
		} catch {
			rows = db
				.query(
					"SELECT key, value FROM cursorDiskKV WHERE key >= 'composerData:' AND key < 'composerData;' ORDER BY rowid DESC LIMIT ?",
				)
				.all(maxKvRows) as Array<{ key?: unknown; value?: unknown }>;
		}
		for (const row of rows) {
			const key = typeof row?.key === "string" ? row.key : "";
			const fallbackId = key.startsWith("composerData:")
				? key.slice("composerData:".length)
				: undefined;
			const text = decodeBlob(row?.value);
			if (!text) {
				malformedRows += 1;
				continue;
			}
			try {
				const composer = parseComposerObject(JSON.parse(text), fallbackId);
				if (composer) out.push(composer);
			} catch {
				malformedRows += 1;
			}
		}
	}

	return { composers: out, malformedRows };
}

function readDbViaSnapshot(
	dbPath: string,
	dbSize: number,
	walInfo: RegularFileInfo | null,
	maxSnapshotBytes: number,
	busyTimeoutMs: number,
	maxKvRows: number,
	openSnapshotDb: (path: string) => SqliteLike,
): QueryComposersResult {
	const totalBytes = dbSize + (walInfo?.size ?? 0);
	if (totalBytes > maxSnapshotBytes) {
		throw new Error("state.vscdb exceeds read-only snapshot limit");
	}
	const snapDir = mkdtempSync(join(tmpdir(), "cursor-ide-vscdb-"));
	try {
		const snapPath = join(snapDir, "state.vscdb");
		copyFileSync(dbPath, snapPath);
		if (walInfo !== null) {
			try {
				copyFileSync(`${dbPath}-wal`, `${snapPath}-wal`);
			} catch (error) {
				if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
					throw error;
				}
			}
		}
		const db = openSnapshotDb(snapPath);
		try {
			return queryComposersFromDb(db, busyTimeoutMs, maxKvRows);
		} finally {
			db.close();
		}
	} finally {
		rmSync(snapDir, { recursive: true, force: true });
	}
}

function readComposersFromFile(
	dbPath: string,
	fileInfo: RegularFileInfo,
	walInfo: RegularFileInfo | null,
	shmInfo: RegularFileInfo | null,
	config: {
		busyTimeoutMs: number;
		maxSnapshotBytes: number;
		maxKvRows: number;
		openDb: (path: string) => SqliteLike;
		openSnapshotDb: (path: string) => SqliteLike;
	},
): QueryComposersResult {
	const { isWal } = readHeaderMode(dbPath, fileInfo.size);
	if (isWal || walInfo !== null) {
		const totalBytes = fileInfo.size + (walInfo?.size ?? 0);
		if (totalBytes <= config.maxSnapshotBytes) {
			return readDbViaSnapshot(
				dbPath,
				fileInfo.size,
				walInfo,
				config.maxSnapshotBytes,
				config.busyTimeoutMs,
				config.maxKvRows,
				config.openSnapshotDb,
			);
		}
		if (walInfo !== null && shmInfo !== null) {
			const db = config.openDb(dbPath);
			try {
				return queryComposersFromDb(db, config.busyTimeoutMs, config.maxKvRows);
			} finally {
				db.close();
			}
		}
		throw new Error("state.vscdb exceeds read-only snapshot limit");
	}
	try {
		const db = config.openDb(dbPath);
		try {
			return queryComposersFromDb(db, config.busyTimeoutMs, config.maxKvRows);
		} finally {
			db.close();
		}
	} catch (error) {
		if (!isRetryableSqliteError(error)) {
			throw error;
		}
		const freshWalInfo = statRegularNonSymlink(`${dbPath}-wal`);
		const freshDbSize = statRegularNonSymlink(dbPath)?.size ?? fileInfo.size;
		return readDbViaSnapshot(
			dbPath,
			freshDbSize,
			freshWalInfo,
			config.maxSnapshotBytes,
			config.busyTimeoutMs,
			config.maxKvRows,
			config.openSnapshotDb,
		);
	}
}

function readWorkspaceMetadata(dbPath: string): {
	repo?: string;
	workspacePath?: string;
} {
	const wsFile = join(dirname(dbPath), "workspace.json");
	const info = statRegularNonSymlink(wsFile);
	if (info === null || info.size > MAX_WORKSPACE_JSON_BYTES) return {};
	try {
		const parsed = JSON.parse(readFileSync(wsFile, "utf8")) as {
			folder?: unknown;
			workspace?: unknown;
		};
		const raw =
			typeof parsed?.folder === "string"
				? parsed.folder
				: typeof parsed?.workspace === "string"
					? parsed.workspace
					: undefined;
		const repo = normalizeRepoName(raw);
		const workspacePath = extractLocalWorkspacePath(raw);
		return {
			...(repo === undefined ? {} : { repo }),
			...(workspacePath === undefined ? {} : { workspacePath }),
		};
	} catch {
		return {};
	}
}

function mergeComposer(
	existing: RawComposer,
	incoming: RawComposer,
): RawComposer {
	const existingUpdated = existing.updatedAtMs ?? existing.createdAtMs ?? 0;
	const incomingUpdated = incoming.updatedAtMs ?? incoming.createdAtMs ?? 0;
	const primary = incomingUpdated >= existingUpdated ? incoming : existing;
	const secondary = primary === incoming ? existing : incoming;

	const createdCandidates = [existing.createdAtMs, incoming.createdAtMs].filter(
		(v): v is number => v !== undefined,
	);
	const createdAtMs =
		createdCandidates.length > 0 ? Math.min(...createdCandidates) : undefined;
	const updatedCandidates = [existing.updatedAtMs, incoming.updatedAtMs].filter(
		(v): v is number => v !== undefined,
	);
	const updatedAtMs =
		updatedCandidates.length > 0 ? Math.max(...updatedCandidates) : undefined;

	const contextTokensUsed =
		primary.contextTokensUsed ?? secondary.contextTokensUsed;
	const repo = primary.repo ?? secondary.repo;
	const workspacePath = primary.workspacePath ?? secondary.workspacePath;
	const parentComposerId =
		primary.parentComposerId ?? secondary.parentComposerId;
	const lastReadCandidates = [
		existing.lastReadAtMs,
		incoming.lastReadAtMs,
	].filter((v): v is number => v !== undefined);
	const lastReadAtMs =
		lastReadCandidates.length > 0 ? Math.max(...lastReadCandidates) : undefined;
	const hasUnreadMessages =
		primary.hasUnreadMessages ?? secondary.hasUnreadMessages;
	const needsInputReason =
		primary.needsInputReason ?? secondary.needsInputReason;
	const subagentComposerIds =
		primary.subagentComposerIds ?? secondary.subagentComposerIds;

	return {
		composerId: existing.composerId,
		...(createdAtMs === undefined ? {} : { createdAtMs }),
		...(updatedAtMs === undefined ? {} : { updatedAtMs }),
		...(lastReadAtMs === undefined ? {} : { lastReadAtMs }),
		...(hasUnreadMessages === undefined ? {} : { hasUnreadMessages }),
		...(needsInputReason === undefined ? {} : { needsInputReason }),
		isArchived: primary.isArchived || secondary.isArchived,
		...((primary.status ?? secondary.status) === undefined
			? {}
			: { status: primary.status ?? secondary.status }),
		...((primary.title ?? secondary.title) === undefined
			? {}
			: { title: primary.title ?? secondary.title }),
		...((primary.activity ?? secondary.activity) === undefined
			? {}
			: { activity: primary.activity ?? secondary.activity }),
		...(contextTokensUsed === undefined ? {} : { contextTokensUsed }),
		...(repo === undefined ? {} : { repo }),
		...(workspacePath === undefined ? {} : { workspacePath }),
		...(parentComposerId === undefined ? {} : { parentComposerId }),
		...(subagentComposerIds === undefined ? {} : { subagentComposerIds }),
	};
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

function labelForDbPath(dbPath: string): string {
	const parent = basename(dirname(dbPath));
	return parent ? `${parent}/${basename(dbPath)}` : basename(dbPath);
}

const reasonOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

export function createCursorIdeProvider(
	options: CursorIdeProviderOptions = {},
): SessionProvider {
	const busyTimeoutMs = Math.min(
		MAX_BUSY_TIMEOUT_MS,
		Math.max(1, Math.floor(options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS)),
	);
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
	const maxSnapshotBytes = Math.max(
		1,
		Math.floor(options.maxSnapshotBytes ?? DEFAULT_MAX_SNAPSHOT_BYTES),
	);
	const maxKvRows = Math.max(
		1,
		Math.floor(options.maxKvRows ?? DEFAULT_MAX_KV_ROWS),
	);
	const openDb: (path: string) => SqliteLike =
		options.openDatabase ?? ((path) => new Database(path, { readonly: true }));
	const openSnapshotDb: (path: string) => SqliteLike =
		options.openDatabase ??
		((path) => {
			const db = new Database(path);
			db.exec("PRAGMA query_only = ON;");
			return db;
		});

	const cache = new Map<string, DbCacheEntry>();

	return {
		id: CURSOR_IDE_PROVIDER_ID,
		async listSessions(now) {
			const dbPaths = resolveCursorStoragePaths(options);
			if (dbPaths.length === 0) {
				cache.clear();
				return { mode: "absent", sessions: [] };
			}

			const activePathSet = new Set(dbPaths);
			for (const cachedPath of cache.keys()) {
				if (!activePathSet.has(cachedPath)) {
					cache.delete(cachedPath);
				}
			}

			const merged = new Map<string, RawComposer>();
			const warnings: string[] = [];
			let readableCount = 0;

			for (const dbPath of dbPaths) {
				const fileInfo = statRegularNonSymlink(dbPath);
				if (fileInfo === null) {
					cache.delete(dbPath);
					continue;
				}
				const walInfo = statRegularNonSymlink(`${dbPath}-wal`);
				const shmInfo = statRegularNonSymlink(`${dbPath}-shm`);
				const walMtimeMs = walInfo?.mtimeMs ?? null;
				const walSize = walInfo?.size ?? null;

				const cached = cache.get(dbPath);
				let composers: RawComposer[];
				let malformedRows = 0;
				if (
					cached &&
					cached.mtimeMs === fileInfo.mtimeMs &&
					cached.size === fileInfo.size &&
					cached.walMtimeMs === walMtimeMs &&
					cached.walSize === walSize
				) {
					composers = cached.composers;
					malformedRows = cached.malformedRows;
					readableCount += 1;
				} else {
					try {
						const queried = readComposersFromFile(
							dbPath,
							fileInfo,
							walInfo,
							shmInfo,
							{
								busyTimeoutMs,
								maxSnapshotBytes,
								maxKvRows,
								openDb,
								openSnapshotDb,
							},
						);
						composers = queried.composers;
						malformedRows = queried.malformedRows;
						cache.set(dbPath, {
							mtimeMs: fileInfo.mtimeMs,
							size: fileInfo.size,
							walMtimeMs,
							walSize,
							composers,
							malformedRows,
						});
						readableCount += 1;
					} catch (error) {
						cache.delete(dbPath);
						warnings.push(
							sanitizeMessage(
								`Failed to read ${labelForDbPath(dbPath)}: ${reasonOf(error)}`,
							),
						);
						continue;
					}
				}

				if (malformedRows > 0) {
					warnings.push(
						sanitizeMessage(
							`Skipped ${malformedRows} malformed composer row(s) in ${labelForDbPath(dbPath)}`,
						),
					);
				}

				const wsMeta = readWorkspaceMetadata(dbPath);
				for (const item of composers) {
					const enriched: RawComposer = {
						...item,
						...(item.repo === undefined && wsMeta.repo !== undefined
							? { repo: wsMeta.repo }
							: {}),
						...(item.workspacePath === undefined &&
						wsMeta.workspacePath !== undefined
							? { workspacePath: wsMeta.workspacePath }
							: {}),
					};
					const existing = merged.get(enriched.composerId);
					merged.set(
						enriched.composerId,
						existing ? mergeComposer(existing, enriched) : enriched,
					);
				}
			}

			if (readableCount === 0 && warnings.length === 0) {
				return { mode: "absent", sessions: [] };
			}

			if (readableCount === 0 && warnings.length > 0) {
				return {
					mode: "failed",
					message: sanitizeMessage(warnings.join("; ")),
					sessions: [],
				};
			}

			// Propagate parent composer's repo and workspacePath down to child subagent composers.
			for (const composer of merged.values()) {
				if (
					(!composer.repo && !composer.workspacePath) ||
					!composer.subagentComposerIds
				) {
					continue;
				}
				for (const subId of composer.subagentComposerIds) {
					const child = merged.get(subId);
					if (!child) continue;
					const nextRepo = child.repo ?? composer.repo;
					const nextWorkspace = child.workspacePath ?? composer.workspacePath;
					if (
						nextRepo !== child.repo ||
						nextWorkspace !== child.workspacePath
					) {
						merged.set(subId, {
							...child,
							...(nextRepo === undefined ? {} : { repo: nextRepo }),
							...(nextWorkspace === undefined
								? {}
								: { workspacePath: nextWorkspace }),
						});
					}
				}
			}
			for (const composer of merged.values()) {
				if (!composer.parentComposerId) continue;
				if (composer.repo && composer.workspacePath) continue;
				const parent = merged.get(composer.parentComposerId);
				if (!parent) continue;
				const nextRepo = composer.repo ?? parent.repo;
				const nextWorkspace = composer.workspacePath ?? parent.workspacePath;
				if (
					nextRepo !== composer.repo ||
					nextWorkspace !== composer.workspacePath
				) {
					merged.set(composer.composerId, {
						...composer,
						...(nextRepo === undefined ? {} : { repo: nextRepo }),
						...(nextWorkspace === undefined
							? {}
							: { workspacePath: nextWorkspace }),
					});
				}
			}

			const nowMs = now.getTime();
			const candidates: Array<{ updatedAtMs: number; session: AgentSession }> =
				[];

			for (const composer of merged.values()) {
				if (composer.isArchived) continue;
				const updatedAtMs = composer.updatedAtMs ?? composer.createdAtMs;
				if (updatedAtMs === undefined) continue;
				const ageMs = nowMs - updatedAtMs;
				if (ageMs > idleWindowMs) continue;

				const startedAtMs =
					toValidDateMs(composer.createdAtMs ?? updatedAtMs) ??
					toValidDateMs(nowMs) ??
					0;
				const validUpdatedAtMs =
					composer.updatedAtMs === undefined
						? undefined
						: toValidDateMs(composer.updatedAtMs);
				const isTerminal =
					composer.status !== undefined &&
					TERMINAL_STATUSES.has(composer.status);
				const status: AgentSession["status"] =
					!isTerminal && ageMs < activeWindowMs ? "active" : "idle";
				const task = composer.title
					? sanitizeMessage(composer.title)
					: `Cursor IDE chat ${composer.composerId.slice(0, 8)}`;
				const currentActivity = composer.activity
					? sanitizeMessage(composer.activity)
					: `Updated ${formatAge(ageMs)}`;

				const tokens: AgentSession["tokens"] =
					composer.contextTokensUsed !== undefined
						? { available: true, totalTokens: composer.contextTokensUsed }
						: { available: false, reason: CURSOR_IDE_TOKEN_REASON };

				let attention: AgentSession["attention"];
				if (composer.needsInputReason) {
					attention = {
						state: "needs_input",
						reason: sanitizeMessage(composer.needsInputReason),
					};
				} else if (
					composer.hasUnreadMessages === true ||
					(composer.lastReadAtMs !== undefined &&
						updatedAtMs > composer.lastReadAtMs)
				) {
					attention = {
						state: "finished_unviewed",
						reason: isTerminal
							? "Completed with unread response in Cursor IDE"
							: "Unread response in Cursor IDE",
					};
				}

				candidates.push({
					updatedAtMs,
					session: {
						id: `${CURSOR_IDE_PROVIDER_ID}:${composer.composerId}`,
						provider: CURSOR_IDE_PROVIDER_ID,
						runtime: "ide",
						status,
						startedAt: safeIsoTimestamp(startedAtMs, nowMs),
						...(validUpdatedAtMs === undefined
							? {}
							: { lastActiveAt: safeIsoTimestamp(validUpdatedAtMs, nowMs) }),
						durationSeconds: Math.max(
							0,
							Math.floor((nowMs - startedAtMs) / 1000),
						),
						task,
						currentActivity,
						...(composer.repo === undefined ? {} : { repo: composer.repo }),
						...(composer.workspacePath === undefined
							? {}
							: { workspacePath: composer.workspacePath }),
						...(attention === undefined ? {} : { attention }),
						tokens,
						capabilities: {
							canKill: false,
							killReason: CURSOR_IDE_KILL_REASON,
							hasTokens: tokens.available,
							hasLiveActivity: true,
						},
					},
				});
			}

			candidates.sort((a, b) => {
				if (a.session.status !== b.session.status) {
					return a.session.status === "active" ? -1 : 1;
				}
				return (
					b.updatedAtMs - a.updatedAtMs ||
					a.session.id.localeCompare(b.session.id)
				);
			});

			const sessions = candidates
				.slice(0, maxSessions)
				.map((entry) => entry.session);

			if (warnings.length > 0) {
				return {
					mode: "degraded",
					message: sanitizeMessage(warnings.join("; ")),
					sessions,
				};
			}

			return {
				mode: "available",
				sessions,
			};
		},
	};
}
