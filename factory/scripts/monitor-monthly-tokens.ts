import { Database } from "bun:sqlite";
import {
	type Dirent,
	closeSync,
	lstatSync,
	openSync,
	readFileSync,
	readSync,
	readdirSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveClaudeDesktopDir } from "./claude-desktop-provider";
import { resolveCursorStoragePaths } from "./cursor-ide-provider";
import type {
	AgentSession,
	MonthlyProviderTokens,
	MonthlyTokenSummary,
} from "./monitor-types";

export interface MonthlyTokenReaderOptions {
	claudeDir?: string;
	claudeDesktopDir?: string;
	cursorStorageRoot?: string;
	codexHome?: string;
	env?: Record<string, string | undefined>;
	homeDir?: string;
	platform?: NodeJS.Platform;
}

export interface MonthlyTokenReader {
	read(now: Date, liveSessions: readonly AgentSession[]): MonthlyTokenSummary;
}

interface UsageTotals {
	total: number;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

interface CachedFileUsage {
	monthKey: string;
	mtimeMs: number;
	size: number;
	usage: UsageTotals;
}

interface CachedCursorDbUsage {
	monthKey: string;
	mtimeMs: number;
	size: number;
	walMtimeMs: number | null;
	walSize: number | null;
	totalTokens: number;
	sessionCount: number;
}

const SQLITE_MAGIC = "SQLite format 3\0";

function monthBounds(now: Date): {
	month: string;
	monthLabel: string;
	startMs: number;
	endMs: number;
} {
	const year = now.getFullYear();
	const monthIndex = now.getMonth();
	const month = `${year}-${String(monthIndex + 1).padStart(2, "0")}`;
	const monthLabel = now.toLocaleDateString("en-US", {
		month: "short",
		year: "numeric",
	});
	const startMs = new Date(year, monthIndex, 1).getTime();
	const endMs = new Date(year, monthIndex + 1, 1).getTime();
	return { month, monthLabel, startMs, endMs };
}

function statRegular(
	path: string,
): { mtimeMs: number; birthtimeMs: number; size: number } | null {
	try {
		const st = lstatSync(path);
		if (st.isSymbolicLink() || !st.isFile()) return null;
		return { mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs, size: st.size };
	} catch {
		return null;
	}
}

function isDir(path: string): boolean {
	try {
		const st = lstatSync(path);
		return !st.isSymbolicLink() && st.isDirectory();
	} catch {
		return false;
	}
}

function walkJsonlFiles(
	dir: string,
	minMtimeMs: number,
	maxBirthtimeMs: number,
	maxDepth = 5,
): Array<{ path: string; mtimeMs: number; size: number }> {
	if (!isDir(dir) || maxDepth < 0) return [];
	const out: Array<{ path: string; mtimeMs: number; size: number }> = [];
	const visit = (current: string, depth: number) => {
		if (depth > maxDepth) return;
		let entries: Dirent[];
		try {
			entries = readdirSync(current, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.isSymbolicLink()) continue;
			const full = join(current, entry.name);
			if (entry.isDirectory()) {
				visit(full, depth + 1);
			} else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
				const st = statRegular(full);
				if (
					st &&
					st.mtimeMs >= minMtimeMs &&
					(st.birthtimeMs <= 0 || st.birthtimeMs < maxBirthtimeMs)
				) {
					out.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
				}
			}
		}
	};
	visit(dir, 0);
	return out;
}

function parseClaudeJsonlForMonth(
	filePath: string,
	info: { mtimeMs: number; size: number },
	monthKey: string,
	startMs: number,
	endMs: number,
	cache: Map<string, CachedFileUsage>,
): UsageTotals {
	const hit = cache.get(filePath);
	if (
		hit &&
		hit.monthKey === monthKey &&
		hit.mtimeMs === info.mtimeMs &&
		hit.size === info.size
	) {
		return hit.usage;
	}
	let raw: string;
	try {
		raw = readFileSync(filePath, "utf8");
	} catch {
		return { total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	}

	const byMessage = new Map<string, UsageTotals>();
	let anonSeq = 0;

	for (const line of raw.split("\n")) {
		if (!line.includes('"usage"')) continue;
		let row: Record<string, unknown>;
		try {
			const parsed: unknown = JSON.parse(line);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
				continue;
			}
			row = parsed as Record<string, unknown>;
		} catch {
			continue;
		}
		const tsRaw = row.timestamp;
		const tsMs =
			typeof tsRaw === "string"
				? Date.parse(tsRaw)
				: typeof tsRaw === "number"
					? tsRaw
					: Number.NaN;
		if (!Number.isNaN(tsMs) && (tsMs < startMs || tsMs >= endMs)) {
			continue;
		}
		const msg =
			row.message && typeof row.message === "object"
				? (row.message as Record<string, unknown>)
				: row;
		const u = msg.usage as Record<string, unknown> | undefined;
		if (!u || typeof u !== "object") continue;
		const num = (k: string) =>
			typeof u[k] === "number" && Number.isFinite(u[k]) && (u[k] as number) > 0
				? (u[k] as number)
				: 0;
		const input = num("input_tokens") || num("inputTokens");
		const output = num("output_tokens") || num("outputTokens");
		const cacheRead = num("cache_read_input_tokens") || num("cacheReadTokens");
		const cacheWrite =
			num("cache_creation_input_tokens") || num("cacheWriteTokens");
		const total = input + output + cacheRead + cacheWrite;
		if (total <= 0) continue;

		const key =
			(typeof msg.id === "string" && msg.id) ||
			(typeof row.requestId === "string" && row.requestId) ||
			`anon:${++anonSeq}`;
		const prev = byMessage.get(key);
		if (!prev || total >= prev.total) {
			byMessage.set(key, { total, input, output, cacheRead, cacheWrite });
		}
	}

	const usage: UsageTotals = {
		total: 0,
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
	};
	for (const entry of byMessage.values()) {
		usage.total += entry.total;
		usage.input += entry.input;
		usage.output += entry.output;
		usage.cacheRead += entry.cacheRead;
		usage.cacheWrite += entry.cacheWrite;
	}
	cache.set(filePath, {
		monthKey,
		mtimeMs: info.mtimeMs,
		size: info.size,
		usage,
	});
	return usage;
}

function parseCodexJsonlForMonth(
	filePath: string,
	info: { mtimeMs: number; size: number },
	monthKey: string,
	cache: Map<string, CachedFileUsage>,
): UsageTotals {
	const hit = cache.get(filePath);
	if (
		hit &&
		hit.monthKey === monthKey &&
		hit.mtimeMs === info.mtimeMs &&
		hit.size === info.size
	) {
		return hit.usage;
	}
	let raw: string;
	try {
		raw = readFileSync(filePath, "utf8");
	} catch {
		return { total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	}

	let best: UsageTotals = {
		total: 0,
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
	};
	for (const line of raw.split("\n")) {
		if (!line.includes("token_count") && !line.includes("total_token_usage")) {
			continue;
		}
		try {
			const parsed = JSON.parse(line) as Record<string, unknown>;
			const payload = (parsed.payload ?? parsed) as Record<string, unknown>;
			const infoObj = (payload.info ?? payload) as Record<string, unknown>;
			const totals = (infoObj.total_token_usage ?? infoObj) as Record<
				string,
				unknown
			>;
			const num = (k: string) =>
				typeof totals[k] === "number" &&
				Number.isFinite(totals[k]) &&
				(totals[k] as number) > 0
					? (totals[k] as number)
					: 0;
			const input = num("input_tokens");
			const output = num("output_tokens");
			const cacheRead = num("cached_input_tokens");
			const total = num("total_tokens") || input + output;
			if (total > best.total) {
				best = { total, input, output, cacheRead, cacheWrite: 0 };
			}
		} catch {
			// Skip malformed lines.
		}
	}
	cache.set(filePath, {
		monthKey,
		mtimeMs: info.mtimeMs,
		size: info.size,
		usage: best,
	});
	return best;
}

function canOpenSqliteReadOnly(
	dbPath: string,
	size: number,
	walExists: boolean,
	shmExists: boolean,
): boolean {
	if (size < 100) return false;
	const header = Buffer.alloc(100);
	let fd: number | undefined;
	try {
		fd = openSync(dbPath, "r");
		if (readSync(fd, header, 0, 100, 0) < 100) return false;
	} catch {
		return false;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
	if (header.subarray(0, 16).toString("utf8") !== SQLITE_MAGIC) return false;
	const isWal = header[18] === 2 || header[19] === 2;
	if (isWal || walExists) {
		return walExists && shmExists;
	}
	return true;
}

function readCursorIdeMonthTokens(
	dbPath: string,
	monthKey: string,
	startMs: number,
	endMs: number,
	cache: Map<string, CachedCursorDbUsage>,
): { totalTokens: number; sessionCount: number } {
	const info = statRegular(dbPath);
	if (!info) return { totalTokens: 0, sessionCount: 0 };
	const wal = statRegular(`${dbPath}-wal`);
	const shm = statRegular(`${dbPath}-shm`);
	const walMtimeMs = wal?.mtimeMs ?? null;
	const walSize = wal?.size ?? null;

	const hit = cache.get(dbPath);
	if (
		hit &&
		hit.monthKey === monthKey &&
		hit.mtimeMs === info.mtimeMs &&
		hit.size === info.size &&
		hit.walMtimeMs === walMtimeMs &&
		hit.walSize === walSize
	) {
		return { totalTokens: hit.totalTokens, sessionCount: hit.sessionCount };
	}

	if (!canOpenSqliteReadOnly(dbPath, info.size, wal !== null, shm !== null)) {
		return { totalTokens: 0, sessionCount: 0 };
	}

	let db: Database | undefined;
	try {
		db = new Database(dbPath, { readonly: true });
		db.exec("PRAGMA busy_timeout = 250;");
		const hasTable = db
			.query(
				"SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cursorDiskKV'",
			)
			.get();
		if (!hasTable) {
			return { totalTokens: 0, sessionCount: 0 };
		}
		const row = db
			.query(
				`SELECT
					SUM(CASE WHEN COALESCE(CAST(json_extract(value, '$.contextTokensUsed') AS INTEGER), CAST(json_extract(value, '$.promptTokenBreakdown.totalUsedTokens') AS INTEGER), 0) > 0 THEN 1 ELSE 0 END) AS sessionCount,
					COALESCE(SUM(MAX(0, COALESCE(CAST(json_extract(value, '$.contextTokensUsed') AS INTEGER), CAST(json_extract(value, '$.promptTokenBreakdown.totalUsedTokens') AS INTEGER), 0))), 0) AS totalTokens
				FROM cursorDiskKV
				WHERE key >= 'composerData:' AND key < 'composerData;'
					AND json_valid(value) = 1
					AND COALESCE(CAST(json_extract(value, '$.lastUpdatedAt') AS INTEGER), CAST(json_extract(value, '$.createdAt') AS INTEGER), 0) >= ?
					AND COALESCE(CAST(json_extract(value, '$.lastUpdatedAt') AS INTEGER), CAST(json_extract(value, '$.createdAt') AS INTEGER), 0) < ?`,
			)
			.get(startMs, endMs) as
			| { sessionCount?: unknown; totalTokens?: unknown }
			| null
			| undefined;
		const totalTokens =
			typeof row?.totalTokens === "number" &&
			Number.isFinite(row.totalTokens) &&
			row.totalTokens > 0
				? Math.floor(row.totalTokens)
				: 0;
		const sessionCount =
			typeof row?.sessionCount === "number" &&
			Number.isFinite(row.sessionCount) &&
			row.sessionCount > 0
				? Math.floor(row.sessionCount)
				: 0;
		cache.set(dbPath, {
			monthKey,
			mtimeMs: info.mtimeMs,
			size: info.size,
			walMtimeMs,
			walSize,
			totalTokens,
			sessionCount,
		});
		return { totalTokens, sessionCount };
	} catch {
		return { totalTokens: 0, sessionCount: 0 };
	} finally {
		db?.close();
	}
}

export function summarizeSnapshotMonthlyTokens(
	now: Date,
	sessions: readonly AgentSession[],
): MonthlyTokenSummary {
	const { month, monthLabel, startMs, endMs } = monthBounds(now);
	const byProviderMap = new Map<string, MonthlyProviderTokens>();

	for (const s of sessions) {
		if (!s.tokens.available) continue;
		const startedMs = Date.parse(s.startedAt);
		if (
			!Number.isNaN(startedMs) &&
			(startedMs < startMs || startedMs >= endMs)
		) {
			continue;
		}
		const prev = byProviderMap.get(s.provider) ?? {
			provider: s.provider,
			totalTokens: 0,
			sessionCount: 0,
		};
		prev.totalTokens += s.tokens.totalTokens;
		if (s.tokens.inputTokens !== undefined) {
			prev.inputTokens = (prev.inputTokens ?? 0) + s.tokens.inputTokens;
		}
		if (s.tokens.outputTokens !== undefined) {
			prev.outputTokens = (prev.outputTokens ?? 0) + s.tokens.outputTokens;
		}
		if (s.tokens.cacheReadTokens !== undefined) {
			prev.cacheReadTokens =
				(prev.cacheReadTokens ?? 0) + s.tokens.cacheReadTokens;
		}
		if (s.tokens.cacheWriteTokens !== undefined) {
			prev.cacheWriteTokens =
				(prev.cacheWriteTokens ?? 0) + s.tokens.cacheWriteTokens;
		}
		prev.sessionCount += 1;
		byProviderMap.set(s.provider, prev);
	}

	const byProvider = [...byProviderMap.values()].sort(
		(a, b) =>
			b.totalTokens - a.totalTokens || a.provider.localeCompare(b.provider),
	);
	const totalTokens = byProvider.reduce((sum, p) => sum + p.totalTokens, 0);
	return { month, monthLabel, totalTokens, byProvider };
}

export function createMonthlyTokenReader(
	options: MonthlyTokenReaderOptions = {},
): MonthlyTokenReader {
	const env = options.env ?? process.env;
	const home = options.homeDir ?? homedir();
	const claudeDir =
		options.claudeDir?.trim() ||
		env.CLAUDE_CONFIG_DIR?.trim() ||
		join(home, ".claude");
	const claudeDesktopDir = resolveClaudeDesktopDir({
		...(options.claudeDesktopDir === undefined
			? {}
			: { storageRoot: options.claudeDesktopDir }),
		env,
		homeDir: home,
		...(options.platform === undefined ? {} : { platform: options.platform }),
	});
	const codexHome =
		options.codexHome?.trim() || env.CODEX_HOME?.trim() || join(home, ".codex");

	const fileCache = new Map<string, CachedFileUsage>();
	const cursorDbCache = new Map<string, CachedCursorDbUsage>();
	let lastDiskScan:
		| {
				month: string;
				scannedAtMs: number;
				providers: Map<string, MonthlyProviderTokens>;
		  }
		| undefined;
	const DISK_SCAN_TTL_MS = 30_000;

	return {
		read(now, liveSessions) {
			const { month, monthLabel, startMs, endMs } = monthBounds(now);
			const nowRealMs = Date.now();
			let diskProviders: Map<string, MonthlyProviderTokens>;
			if (
				lastDiskScan &&
				lastDiskScan.month === month &&
				nowRealMs - lastDiskScan.scannedAtMs < DISK_SCAN_TTL_MS
			) {
				diskProviders = lastDiskScan.providers;
			} else {
				diskProviders = new Map<string, MonthlyProviderTokens>();

				// 1. Claude Code transcripts in ~/.claude/projects/**/*.jsonl
				const claudeFiles = walkJsonlFiles(
					join(claudeDir, "projects"),
					startMs,
					endMs,
				);
				if (claudeFiles.length > 0) {
					let total = 0;
					let input = 0;
					let output = 0;
					let cacheRead = 0;
					let cacheWrite = 0;
					let sessionCount = 0;
					for (const f of claudeFiles) {
						const u = parseClaudeJsonlForMonth(
							f.path,
							f,
							month,
							startMs,
							endMs,
							fileCache,
						);
						if (u.total > 0) {
							total += u.total;
							input += u.input;
							output += u.output;
							cacheRead += u.cacheRead;
							cacheWrite += u.cacheWrite;
							sessionCount += 1;
						}
					}
					if (total > 0) {
						diskProviders.set("claude-code", {
							provider: "claude-code",
							totalTokens: total,
							inputTokens: input,
							outputTokens: output,
							cacheReadTokens: cacheRead,
							cacheWriteTokens: cacheWrite,
							sessionCount,
						});
					}
				}

				// 2. Claude Desktop audit transcripts under local-agent-mode-sessions & claude-code-sessions
				const desktopFiles = [
					...walkJsonlFiles(
						join(claudeDesktopDir, "claude-code-sessions"),
						startMs,
						endMs,
						6,
					),
					...walkJsonlFiles(
						join(claudeDesktopDir, "local-agent-mode-sessions"),
						startMs,
						endMs,
						6,
					),
				];
				if (desktopFiles.length > 0) {
					let total = 0;
					let input = 0;
					let output = 0;
					let cacheRead = 0;
					let cacheWrite = 0;
					let sessionCount = 0;
					for (const f of desktopFiles) {
						const u = parseClaudeJsonlForMonth(
							f.path,
							f,
							month,
							startMs,
							endMs,
							fileCache,
						);
						if (u.total > 0) {
							total += u.total;
							input += u.input;
							output += u.output;
							cacheRead += u.cacheRead;
							cacheWrite += u.cacheWrite;
							sessionCount += 1;
						}
					}
					if (total > 0) {
						diskProviders.set("claude-desktop", {
							provider: "claude-desktop",
							totalTokens: total,
							inputTokens: input,
							outputTokens: output,
							cacheReadTokens: cacheRead,
							cacheWriteTokens: cacheWrite,
							sessionCount,
						});
					}
				}

				// 3. Cursor IDE globalStorage/state.vscdb calendar-month composer context tokens
				const cursorPaths = resolveCursorStoragePaths({
					...(options.cursorStorageRoot === undefined
						? {}
						: { storageRoot: options.cursorStorageRoot }),
					env,
					homeDir: home,
					...(options.platform === undefined
						? {}
						: { platform: options.platform }),
					maxWorkspaceDbs: 0,
				});
				if (cursorPaths[0]) {
					const ide = readCursorIdeMonthTokens(
						cursorPaths[0],
						month,
						startMs,
						endMs,
						cursorDbCache,
					);
					if (ide.totalTokens > 0) {
						diskProviders.set("cursor-ide", {
							provider: "cursor-ide",
							totalTokens: ide.totalTokens,
							sessionCount: ide.sessionCount,
						});
					}
				}

				// 4. Codex CLI sessions/<YYYY>/<MM>/**/*.jsonl
				const [yyyy, mm] = month.split("-") as [string, string];
				const codexFiles = walkJsonlFiles(
					join(codexHome, "sessions", yyyy, mm),
					startMs,
					endMs,
					4,
				);
				if (codexFiles.length > 0) {
					let total = 0;
					let input = 0;
					let output = 0;
					let cacheRead = 0;
					let sessionCount = 0;
					for (const f of codexFiles) {
						const u = parseCodexJsonlForMonth(f.path, f, month, fileCache);
						if (u.total > 0) {
							total += u.total;
							input += u.input;
							output += u.output;
							cacheRead += u.cacheRead;
							sessionCount += 1;
						}
					}
					if (total > 0) {
						diskProviders.set("codex-cli", {
							provider: "codex-cli",
							totalTokens: total,
							inputTokens: input,
							outputTokens: output,
							cacheReadTokens: cacheRead,
							sessionCount,
						});
					}
				}

				lastDiskScan = {
					month,
					scannedAtMs: nowRealMs,
					providers: diskProviders,
				};
			}

			// 5. Merge live sessions from current calendar month for any provider with higher or uncovered totals
			const providers = new Map<string, MonthlyProviderTokens>(diskProviders);
			const liveSummary = summarizeSnapshotMonthlyTokens(now, liveSessions);
			for (const entry of liveSummary.byProvider) {
				const existing = providers.get(entry.provider);
				if (!existing || entry.totalTokens > existing.totalTokens) {
					providers.set(entry.provider, entry);
				}
			}

			const byProvider = [...providers.values()].sort(
				(a, b) =>
					b.totalTokens - a.totalTokens || a.provider.localeCompare(b.provider),
			);
			const totalTokens = byProvider.reduce((sum, p) => sum + p.totalTokens, 0);
			return { month, monthLabel, totalTokens, byProvider };
		},
	};
}
