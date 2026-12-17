import { randomBytes } from "node:crypto";
import {
	constants,
	closeSync,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readSync,
	renameSync,
	unlinkSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import {
	type AgentSession,
	type MonitorSnapshot,
	SessionRuntime,
} from "./monitor-types";

export const TimelineState = z.enum([
	"active",
	"needs_input",
	"finished_unviewed",
	"idle",
	"finished",
]);
export type TimelineState = z.infer<typeof TimelineState>;

export const TimelineWindow = z.enum(["24h", "7d"]);
export type TimelineWindow = z.infer<typeof TimelineWindow>;

export const TimelineInterval = z.object({
	state: TimelineState,
	start: z.string(),
	end: z.string(),
	durationMs: z.number().nonnegative(),
});
export type TimelineInterval = z.infer<typeof TimelineInterval>;

export const TimelineSessionRow = z.object({
	id: z.string(),
	provider: z.string(),
	runtime: SessionRuntime,
	task: z.string(),
	currentState: TimelineState,
	activeMs: z.number().nonnegative(),
	humanWaitMs: z.number().nonnegative(),
	intervals: z.array(TimelineInterval),
});
export type TimelineSessionRow = z.infer<typeof TimelineSessionRow>;

export const LongestWaitSession = z.object({
	id: z.string(),
	provider: z.string(),
	task: z.string(),
	waitMs: z.number().nonnegative(),
});
export type LongestWaitSession = z.infer<typeof LongestWaitSession>;

export const TimelineReport = z.object({
	generatedAt: z.string(),
	window: TimelineWindow,
	windowHours: z.union([z.literal(24), z.literal(168)]),
	windowStart: z.string(),
	windowEnd: z.string(),
	totalActiveMs: z.number().nonnegative(),
	totalHumanWaitMs: z.number().nonnegative(),
	longestWaitSession: LongestWaitSession.nullable(),
	sessions: z.array(TimelineSessionRow),
});
export type TimelineReport = z.infer<typeof TimelineReport>;

export const TimelineSampleSession = z.object({
	id: z.string(),
	provider: z.string(),
	runtime: SessionRuntime,
	task: z.string(),
	state: TimelineState,
	startedAt: z.string(),
	durationSeconds: z.number().nonnegative().optional(),
});
export type TimelineSampleSession = z.infer<typeof TimelineSampleSession>;

export const TimelineSample = z.object({
	at: z.string(),
	sessions: z.array(TimelineSampleSession),
});
export type TimelineSample = z.infer<typeof TimelineSample>;

export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_TIMELINE_SAMPLES = 12_000;
export const DEFAULT_MIN_HEARTBEAT_MS = 60_000;
export const DEFAULT_MAX_SAMPLE_GAP_MS = 10 * 60_000;
export const DEFAULT_MAX_HISTORY_BYTES = 16 * 1024 * 1024;
export const DEFAULT_COMPACT_PRUNE_THRESHOLD = 200;

export const HUMAN_WAIT_STATES: ReadonlySet<TimelineState> = new Set([
	"needs_input",
	"finished_unviewed",
	"idle",
]);

const NEEDS_INPUT_PATTERN =
	/\b(needs?[_ ]input|awaiting\s+(human|user|input|approval|response)|waiting\s+(for|on)\s+(human|user|input|approval|review)|blocked\s+on\s+(human|user|input|approval)|approval\s+required|ask(?:ing)?\s+user)\b/i;

const FINISHED_UNVIEWED_PATTERN =
	/\b(unviewed|awaiting\s+review|ready\s+for\s+review)\b/i;

export function classifySessionState(
	session: AgentSession,
	viewedIds?: ReadonlySet<string>,
): TimelineState {
	if (session.attention?.state === "needs_input") {
		return "needs_input";
	}
	if (session.attention?.state === "finished_unviewed") {
		return viewedIds?.has(session.id) ? "finished" : "finished_unviewed";
	}
	if (session.status === "finished") {
		if (viewedIds !== undefined) {
			return viewedIds.has(session.id) ? "finished" : "finished_unviewed";
		}
		return FINISHED_UNVIEWED_PATTERN.test(session.currentActivity)
			? "finished_unviewed"
			: "finished";
	}
	if (NEEDS_INPUT_PATTERN.test(session.currentActivity)) {
		return "needs_input";
	}
	return session.status === "idle" ? "idle" : "active";
}

export function snapshotToTimelineSample(
	snapshot: MonitorSnapshot,
	at: Date = new Date(snapshot.generatedAt),
	viewedIds?: ReadonlySet<string>,
): TimelineSample {
	const atIso = Number.isNaN(at.getTime())
		? new Date().toISOString()
		: at.toISOString();
	return {
		at: atIso,
		sessions: snapshot.sessions.map((session) => ({
			id: session.id,
			provider: session.provider,
			runtime: session.runtime,
			task: session.task,
			state: classifySessionState(session, viewedIds),
			startedAt: session.startedAt,
			durationSeconds: session.durationSeconds,
		})),
	};
}

interface RawInterval {
	state: TimelineState;
	startMs: number;
	endMs: number;
}

interface SessionAccumulator {
	id: string;
	provider: string;
	runtime: SessionRuntime;
	task: string;
	currentState: TimelineState;
	seen: boolean;
	intervals: RawInterval[];
}

function appendInterval(
	intervals: RawInterval[],
	state: TimelineState,
	startMs: number,
	endMs: number,
): void {
	if (endMs <= startMs) return;
	const last = intervals[intervals.length - 1];
	if (last && last.state === state && last.endMs === startMs) {
		last.endMs = endMs;
	} else {
		intervals.push({ state, startMs, endMs });
	}
}

export function buildTimelineFromSamples(
	samples: readonly TimelineSample[],
	options: {
		window?: TimelineWindow;
		now?: Date;
		maxSampleGapMs?: number;
	} = {},
): TimelineReport {
	const window: TimelineWindow = options.window ?? "24h";
	const windowHours: 24 | 168 = window === "7d" ? 168 : 24;
	const now = options.now ?? new Date();
	const maxSampleGapMs = Math.max(
		1,
		options.maxSampleGapMs ?? DEFAULT_MAX_SAMPLE_GAP_MS,
	);
	const windowEndMs = now.getTime();
	const windowStartMs = windowEndMs - windowHours * 3_600_000;

	const sorted = [...samples]
		.map((sample) => ({ sample, atMs: Date.parse(sample.at) }))
		.filter((entry) => !Number.isNaN(entry.atMs) && entry.atMs <= windowEndMs)
		.sort((a, b) => a.atMs - b.atMs);

	const accMap = new Map<string, SessionAccumulator>();

	for (let i = 0; i < sorted.length; i++) {
		const current = sorted[i] as (typeof sorted)[number];
		const nextAtMs =
			i + 1 < sorted.length
				? (sorted[i + 1] as (typeof sorted)[number]).atMs
				: windowEndMs;
		const effectiveEndMs = Math.min(nextAtMs, current.atMs + maxSampleGapMs);

		for (const s of current.sample.sessions) {
			let acc = accMap.get(s.id);
			if (!acc) {
				acc = {
					id: s.id,
					provider: s.provider,
					runtime: s.runtime,
					task: s.task,
					currentState: s.state,
					seen: false,
					intervals: [],
				};
				accMap.set(s.id, acc);
			} else {
				acc.provider = s.provider;
				acc.runtime = s.runtime;
				acc.task = s.task;
				acc.currentState = s.state;
			}

			if (!acc.seen) {
				acc.seen = true;
				const startedAtMs = Date.parse(s.startedAt);
				if (!Number.isNaN(startedAtMs) && startedAtMs < current.atMs) {
					appendInterval(acc.intervals, s.state, startedAtMs, current.atMs);
				}
			}

			if (effectiveEndMs > current.atMs) {
				appendInterval(acc.intervals, s.state, current.atMs, effectiveEndMs);
			}
		}
	}

	const rows: TimelineSessionRow[] = [];
	let totalActiveMs = 0;
	let totalHumanWaitMs = 0;
	let longestWaitSession: LongestWaitSession | null = null;

	for (const acc of accMap.values()) {
		const clipped: TimelineInterval[] = [];
		let activeMs = 0;
		let humanWaitMs = 0;

		for (const raw of acc.intervals) {
			const startMs = Math.max(raw.startMs, windowStartMs);
			const endMs = Math.min(raw.endMs, windowEndMs);
			if (endMs <= startMs) continue;
			const durationMs = endMs - startMs;
			const prev = clipped[clipped.length - 1];
			if (
				prev &&
				prev.state === raw.state &&
				Date.parse(prev.end) === startMs
			) {
				prev.end = new Date(endMs).toISOString();
				prev.durationMs += durationMs;
			} else {
				clipped.push({
					state: raw.state,
					start: new Date(startMs).toISOString(),
					end: new Date(endMs).toISOString(),
					durationMs,
				});
			}
			if (raw.state === "active") {
				activeMs += durationMs;
			} else if (HUMAN_WAIT_STATES.has(raw.state)) {
				humanWaitMs += durationMs;
			}
		}

		if (clipped.length === 0) continue;

		totalActiveMs += activeMs;
		totalHumanWaitMs += humanWaitMs;

		if (
			humanWaitMs > 0 &&
			(longestWaitSession === null ||
				humanWaitMs > longestWaitSession.waitMs ||
				(humanWaitMs === longestWaitSession.waitMs &&
					acc.id.localeCompare(longestWaitSession.id) < 0))
		) {
			longestWaitSession = {
				id: acc.id,
				provider: acc.provider,
				task: acc.task,
				waitMs: humanWaitMs,
			};
		}

		rows.push({
			id: acc.id,
			provider: acc.provider,
			runtime: acc.runtime,
			task: acc.task,
			currentState: acc.currentState,
			activeMs,
			humanWaitMs,
			intervals: clipped,
		});
	}

	rows.sort(
		(a, b) =>
			b.humanWaitMs - a.humanWaitMs ||
			b.activeMs - a.activeMs ||
			a.id.localeCompare(b.id),
	);

	return TimelineReport.parse({
		generatedAt: now.toISOString(),
		window,
		windowHours,
		windowStart: new Date(windowStartMs).toISOString(),
		windowEnd: new Date(windowEndMs).toISOString(),
		totalActiveMs,
		totalHumanWaitMs,
		longestWaitSession,
		sessions: rows,
	});
}

export function buildTimelineFromSnapshots(
	snapshots: readonly MonitorSnapshot[],
	options: {
		window?: TimelineWindow;
		now?: Date;
		viewedIds?: ReadonlySet<string>;
		maxSampleGapMs?: number;
	} = {},
): TimelineReport {
	const samples = snapshots.map((snapshot) =>
		snapshotToTimelineSample(
			snapshot,
			new Date(snapshot.generatedAt),
			options.viewedIds,
		),
	);
	return buildTimelineFromSamples(samples, options);
}

export interface TimelineRecorderOptions {
	historyPath?: string | null;
	repoRoot?: string;
	stateRoot?: string;
	maxSamples?: number;
	retentionMs?: number;
	minHeartbeatMs?: number;
	maxSampleGapMs?: number;
	maxHistoryBytes?: number;
	compactEveryPruned?: number;
	now?: () => Date;
}

export interface TimelineRecorder {
	readonly historyPath: string | null;
	recordSample(sample: TimelineSample, now?: Date): void;
	recordSnapshot(
		snapshot: MonitorSnapshot,
		now?: Date,
		viewedIds?: ReadonlySet<string>,
	): TimelineSample;
	buildTimeline(window?: TimelineWindow, now?: Date): TimelineReport;
	getSamples(): readonly TimelineSample[];
	prune(now?: Date): number;
}

function resolveHistoryPath(options: TimelineRecorderOptions): string | null {
	if (options.historyPath === null) return null;
	if (options.historyPath !== undefined) return options.historyPath;
	if (options.stateRoot) {
		return join(options.stateRoot, "monitor-timeline.jsonl");
	}
	if (options.repoRoot) {
		return join(options.repoRoot, ".delivery", "monitor-timeline.jsonl");
	}
	return null;
}

function isErrnoCode(error: unknown, code: string): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error as { code?: unknown }).code === code
	);
}

function isSafeDirectory(dirPath: string): boolean {
	try {
		const st = lstatSync(dirPath);
		return !st.isSymbolicLink() && st.isDirectory();
	} catch {
		return false;
	}
}

function isSafeHistoryTarget(
	filePath: string,
	allowMissing: boolean,
): "ok" | "missing" | "unsafe" {
	try {
		const st = lstatSync(filePath);
		if (st.isSymbolicLink() || !st.isFile()) return "unsafe";
		return "ok";
	} catch (error) {
		if (allowMissing && isErrnoCode(error, "ENOENT")) return "missing";
		return "unsafe";
	}
}

function ensureSafeParentDir(filePath: string): boolean {
	const parent = dirname(filePath);
	try {
		const st = lstatSync(parent);
		return !st.isSymbolicLink() && st.isDirectory();
	} catch (error) {
		if (!isErrnoCode(error, "ENOENT")) return false;
	}
	try {
		mkdirSync(parent, { recursive: true });
		return isSafeDirectory(parent);
	} catch {
		return false;
	}
}

function readBoundedHistoryFile(
	path: string,
	maxBytes: number,
): { text: string; truncated: boolean } | null {
	if (!isSafeDirectory(dirname(path))) return null;
	if (isSafeHistoryTarget(path, false) !== "ok") return null;
	const noFollow = constants.O_NOFOLLOW ?? 0;
	let fd: number | null = null;
	try {
		fd = openSync(path, constants.O_RDONLY | noFollow);
		const st = fstatSync(fd);
		if (!st.isFile()) return null;
		if (st.size === 0) return { text: "", truncated: false };
		const truncated = st.size > maxBytes;
		const readLen = truncated ? maxBytes : st.size;
		const offset = truncated ? st.size - readLen : 0;
		const buf = Buffer.allocUnsafe(readLen);
		let totalRead = 0;
		while (totalRead < readLen) {
			const n = readSync(
				fd,
				buf,
				totalRead,
				readLen - totalRead,
				offset + totalRead,
			);
			if (n <= 0) break;
			totalRead += n;
		}
		let slice = buf.subarray(0, totalRead);
		if (truncated) {
			const firstNewline = slice.indexOf(0x0a);
			if (firstNewline < 0) return { text: "", truncated: true };
			slice = slice.subarray(firstNewline + 1);
		}
		return { text: slice.toString("utf8"), truncated };
	} catch {
		return null;
	} finally {
		if (fd !== null) {
			try {
				closeSync(fd);
			} catch {
				// Best-effort close.
			}
		}
	}
}

function rewriteJsonl(path: string, samples: readonly TimelineSample[]): void {
	if (!ensureSafeParentDir(path)) return;
	if (isSafeHistoryTarget(path, true) === "unsafe") return;
	const parent = dirname(path);
	const tmpPath = join(
		parent,
		`.${basename(path)}.${process.pid}.${Date.now()}.${randomBytes(6).toString("hex")}.tmp`,
	);
	const body =
		samples.length === 0
			? ""
			: `${samples.map((s) => JSON.stringify(s)).join("\n")}\n`;
	try {
		writeFileSync(tmpPath, body, {
			encoding: "utf8",
			flag: "wx",
			mode: 0o600,
		});
		if (isSafeHistoryTarget(path, true) === "unsafe") {
			try {
				unlinkSync(tmpPath);
			} catch {
				// Best-effort cleanup.
			}
			return;
		}
		renameSync(tmpPath, path);
	} catch {
		try {
			unlinkSync(tmpPath);
		} catch {
			// Best-effort cleanup.
		}
	}
}

function appendJsonl(path: string, sample: TimelineSample): void {
	if (!ensureSafeParentDir(path)) return;
	if (isSafeHistoryTarget(path, true) === "unsafe") return;
	const noFollow = constants.O_NOFOLLOW ?? 0;
	let fd: number | null = null;
	try {
		fd = openSync(
			path,
			constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | noFollow,
			0o600,
		);
		if (!fstatSync(fd).isFile()) return;
		writeSync(fd, `${JSON.stringify(sample)}\n`, null, "utf8");
	} catch {
		// History persistence is best-effort; never crash the monitor server.
	} finally {
		if (fd !== null) {
			try {
				closeSync(fd);
			} catch {
				// Best-effort close.
			}
		}
	}
}

function hasSessionStateChanged(
	prev: TimelineSample,
	next: TimelineSample,
): boolean {
	if (prev.sessions.length !== next.sessions.length) return true;
	const prevById = new Map(prev.sessions.map((s) => [s.id, s]));
	for (const s of next.sessions) {
		const p = prevById.get(s.id);
		if (
			!p ||
			p.state !== s.state ||
			p.provider !== s.provider ||
			p.runtime !== s.runtime ||
			p.task !== s.task ||
			p.startedAt !== s.startedAt
		) {
			return true;
		}
	}
	return false;
}

export function createTimelineRecorder(
	options: TimelineRecorderOptions = {},
): TimelineRecorder {
	const historyPath = resolveHistoryPath(options);
	const maxSamples = Math.max(
		1,
		options.maxSamples ?? DEFAULT_MAX_TIMELINE_SAMPLES,
	);
	const retentionMs = Math.max(1, options.retentionMs ?? SEVEN_DAYS_MS);
	const minHeartbeatMs = Math.max(
		0,
		options.minHeartbeatMs ?? DEFAULT_MIN_HEARTBEAT_MS,
	);
	const maxSampleGapMs = Math.max(
		1,
		options.maxSampleGapMs ?? DEFAULT_MAX_SAMPLE_GAP_MS,
	);
	const maxHistoryBytes = Math.max(
		1,
		options.maxHistoryBytes ?? DEFAULT_MAX_HISTORY_BYTES,
	);
	const compactEveryPruned = Math.max(
		1,
		options.compactEveryPruned ??
			Math.min(
				DEFAULT_COMPACT_PRUNE_THRESHOLD,
				Math.max(1, Math.floor(maxSamples * 0.1)),
			),
	);
	const clock = options.now ?? (() => new Date());
	let buffer: TimelineSample[] = [];
	let pendingPruned = 0;

	const pruneInMemory = (now: Date): number => {
		const cutoff = now.getTime() - retentionMs;
		const before = buffer.length;
		buffer = buffer.filter((sample) => {
			const atMs = Date.parse(sample.at);
			return !Number.isNaN(atMs) && atMs >= cutoff;
		});
		if (buffer.length > maxSamples) {
			buffer = buffer.slice(buffer.length - maxSamples);
		}
		return before - buffer.length;
	};

	if (historyPath) {
		const loaded = readBoundedHistoryFile(historyPath, maxHistoryBytes);
		if (loaded !== null) {
			let invalidLines = 0;
			for (const line of loaded.text.split(/\r?\n/)) {
				const trimmed = line.trim();
				if (!trimmed) continue;
				try {
					const parsed = TimelineSample.safeParse(JSON.parse(trimmed));
					if (parsed.success) {
						buffer.push(parsed.data);
					} else {
						invalidLines++;
					}
				} catch {
					invalidLines++;
				}
			}
			const pruned = pruneInMemory(clock());
			if (pruned > 0 || invalidLines > 0 || loaded.truncated) {
				rewriteJsonl(historyPath, buffer);
			}
		}
	}

	const recordSample = (sample: TimelineSample, now: Date = clock()): void => {
		const parsed = TimelineSample.parse(sample);
		const last = buffer[buffer.length - 1];
		if (last) {
			const changed = hasSessionStateChanged(last, parsed);
			if (last.at === parsed.at) {
				if (!changed) return;
				buffer[buffer.length - 1] = parsed;
				pruneInMemory(now);
				pendingPruned = 0;
				if (historyPath) {
					rewriteJsonl(historyPath, buffer);
				}
				return;
			}
			const lastMs = Date.parse(last.at);
			const parsedMs = Date.parse(parsed.at);
			const elapsedMs =
				!Number.isNaN(lastMs) && !Number.isNaN(parsedMs)
					? parsedMs - lastMs
					: Number.POSITIVE_INFINITY;
			if (!changed && elapsedMs < minHeartbeatMs) {
				return;
			}
		}
		buffer.push(parsed);
		const pruned = pruneInMemory(now);
		pendingPruned += pruned;
		if (historyPath) {
			if (pendingPruned >= compactEveryPruned) {
				rewriteJsonl(historyPath, buffer);
				pendingPruned = 0;
			} else {
				appendJsonl(historyPath, parsed);
			}
		}
	};

	return {
		historyPath,
		recordSample,
		recordSnapshot(snapshot, now, viewedIds) {
			const effectiveNow = now ?? clock();
			const sample = snapshotToTimelineSample(
				snapshot,
				effectiveNow,
				viewedIds,
			);
			recordSample(sample, effectiveNow);
			return sample;
		},
		buildTimeline(window = "24h", now = clock()) {
			return buildTimelineFromSamples(buffer, { window, now, maxSampleGapMs });
		},
		getSamples() {
			return buffer;
		},
		prune(now = clock()) {
			const pruned = pruneInMemory(now);
			pendingPruned += pruned;
			if (pendingPruned > 0 && historyPath) {
				rewriteJsonl(historyPath, buffer);
				pendingPruned = 0;
			}
			return pruned;
		},
	};
}
