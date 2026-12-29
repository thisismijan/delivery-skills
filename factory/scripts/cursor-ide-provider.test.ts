import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CURSOR_IDE_KILL_REASON,
	CURSOR_IDE_PROVIDER_ID,
	CURSOR_IDE_STOP_MESSAGE,
	CURSOR_IDE_TOKEN_REASON,
	type SqliteLike,
	createCursorIdeProvider,
	refuseCursorIdeStop,
	resolveCursorStoragePaths,
} from "./cursor-ide-provider";
import { AgentSession } from "./monitor-types";

const dirs: string[] = [];
const lockedDirs: string[] = [];

afterEach(() => {
	for (const dir of lockedDirs.splice(0)) {
		try {
			chmodSync(dir, 0o755);
		} catch {
			// Best effort cleanup if already deleted.
		}
	}
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

const NOW = new Date("2026-10-29T12:00:00.000Z");
const minutesAgoMs = (minutes: number) => NOW.getTime() - minutes * 60_000;

const hasControlChar = (text: string | undefined): boolean =>
	[...(text ?? "")].some((c) => {
		const code = c.charCodeAt(0);
		return code < 32 || code === 127;
	});

function tempDir(prefix = "cursor-ide-test-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

function snapshotTree(root: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (dir: string) => {
		for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		)) {
			const path = join(dir, entry.name);
			if (entry.isSymbolicLink()) {
				out[path] = "symlink";
			} else if (entry.isDirectory()) {
				out[`${path}/`] = "dir";
				walk(path);
			} else {
				const st = statSync(path);
				const digest = createHash("sha256")
					.update(readFileSync(path))
					.digest("hex");
				out[path] = `${st.size}:${st.mtimeMs}:${digest}`;
			}
		}
	};
	walk(root);
	return out;
}

interface SeedOptions {
	journalMode?: "DELETE" | "WAL";
	itemTableComposers?: unknown[];
	kvComposers?: Record<string, unknown>;
	keepWriterOpen?: boolean;
}

function seedStateDb(dbPath: string, opts: SeedOptions = {}): Database | null {
	mkdirSync(join(dbPath, ".."), { recursive: true });
	const db = new Database(dbPath);
	const mode = opts.journalMode ?? "DELETE";
	db.exec(`PRAGMA journal_mode = ${mode};`);
	if (opts.itemTableComposers !== undefined) {
		db.exec(
			"CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);",
		);
		db.query("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(
			"composer.composerData",
			JSON.stringify({ allComposers: opts.itemTableComposers }),
		);
	}
	if (opts.kvComposers !== undefined) {
		db.exec(
			"CREATE TABLE IF NOT EXISTS cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);",
		);
		const insert = db.query(
			"INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)",
		);
		for (const [id, payload] of Object.entries(opts.kvComposers)) {
			insert.run(
				id.startsWith("composerData:") ? id : `composerData:${id}`,
				typeof payload === "string" ? payload : JSON.stringify(payload),
			);
		}
	}
	if (opts.keepWriterOpen) {
		return db;
	}
	if (mode === "WAL") {
		db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
	}
	db.close();
	if (mode === "WAL") {
		rmSync(`${dbPath}-wal`, { force: true });
		rmSync(`${dbPath}-shm`, { force: true });
	}
	return null;
}

function byId(sessions: AgentSession[], id: string): AgentSession {
	const found = sessions.find((s) => s.id === id);
	if (!found) throw new Error(`missing session ${id}`);
	return found;
}

test("recently updated composer sessions across global and workspace storage render accurately and exclude archived/stale ones", async () => {
	const root = tempDir();
	const globalDb = join(root, "globalStorage", "state.vscdb");
	const wsDb = join(root, "workspaceStorage", "ws-1", "state.vscdb");

	seedStateDb(globalDb, {
		journalMode: "DELETE",
		kvComposers: {
			"comp-active": {
				composerId: "comp-active",
				name: "Refactor SQLite reader",
				subtitle: "Editing cursor-ide-provider.ts",
				createdAt: minutesAgoMs(45),
				lastUpdatedAt: minutesAgoMs(2),
				status: "running",
			},
			"comp-archived": {
				composerId: "comp-archived",
				name: "Archived chat",
				createdAt: minutesAgoMs(20),
				lastUpdatedAt: minutesAgoMs(1),
				isArchived: true,
			},
		},
	});

	seedStateDb(wsDb, {
		journalMode: "DELETE",
		itemTableComposers: [
			{
				composerId: "comp-active",
				name: "Older workspace copy",
				subtitle: "Older activity",
				createdAt: minutesAgoMs(45),
				lastUpdatedAt: minutesAgoMs(10),
			},
			{
				composerId: "comp-idle",
				title: "Investigate test flake",
				createdAt: minutesAgoMs(90),
				lastUpdatedAt: minutesAgoMs(50),
			},
			{
				composerId: "comp-stale",
				name: "Yesterday session",
				createdAt: minutesAgoMs(500),
				lastUpdatedAt: minutesAgoMs(300),
			},
		],
	});

	const provider = createCursorIdeProvider({ storageRoot: root, env: {} });
	expect(provider.id).toBe(CURSOR_IDE_PROVIDER_ID);
	expect(provider.stopSession).toBeUndefined();

	const result = await provider.listSessions(NOW);
	expect(result.mode).toBe("available");
	expect(result.message).toBeUndefined();
	expect(result.sessions.map((s) => s.id).sort()).toEqual([
		"cursor-ide:comp-active",
		"cursor-ide:comp-idle",
	]);

	const active = byId(result.sessions, "cursor-ide:comp-active");
	expect(active.provider).toBe("cursor-ide");
	expect(active.runtime).toBe("ide");
	expect(active.status).toBe("active");
	expect(active.startedAt).toBe(new Date(minutesAgoMs(45)).toISOString());
	expect(active.durationSeconds).toBe(45 * 60);
	expect(active.task).toBe("Refactor SQLite reader");
	expect(active.currentActivity).toBe("Editing cursor-ide-provider.ts");
	expect(active.tokens).toEqual({
		available: false,
		reason: CURSOR_IDE_TOKEN_REASON,
	});
	expect(active.capabilities).toEqual({
		canKill: false,
		killReason: CURSOR_IDE_KILL_REASON,
		hasTokens: false,
		hasLiveActivity: true,
	});

	const idle = byId(result.sessions, "cursor-ide:comp-idle");
	expect(idle.provider).toBe("cursor-ide");
	expect(idle.runtime).toBe("ide");
	expect(idle.status).toBe("idle");
	expect(idle.durationSeconds).toBe(90 * 60);
	expect(idle.task).toBe("Investigate test flake");
	expect(idle.currentActivity).toContain("50m");
	expect(idle.tokens).toEqual({
		available: false,
		reason: CURSOR_IDE_TOKEN_REASON,
	});
	expect(idle.capabilities).toMatchObject({
		canKill: false,
		killReason: CURSOR_IDE_KILL_REASON,
		hasTokens: false,
	});

	expect(await refuseCursorIdeStop()).toEqual({
		ok: false,
		message: CURSOR_IDE_STOP_MESSAGE,
	});
});

test("cross-platform storage path resolution handles macOS, Linux, Windows, env overrides, and skips symlinks", () => {
	// macOS default
	const macHome = tempDir("mac-home-");
	const macGlobal = join(
		macHome,
		"Library",
		"Application Support",
		"Cursor",
		"User",
		"globalStorage",
		"state.vscdb",
	);
	seedStateDb(macGlobal, { itemTableComposers: [] });
	expect(
		resolveCursorStoragePaths({
			platform: "darwin",
			homeDir: macHome,
			env: {},
		}),
	).toEqual([macGlobal]);

	// Linux with XDG_CONFIG_HOME
	const linuxXdg = tempDir("linux-xdg-");
	const linuxWs = join(
		linuxXdg,
		"Cursor",
		"User",
		"workspaceStorage",
		"hash-a",
		"state.vscdb",
	);
	seedStateDb(linuxWs, { itemTableComposers: [] });
	expect(
		resolveCursorStoragePaths({
			platform: "linux",
			homeDir: "/unused",
			env: { XDG_CONFIG_HOME: linuxXdg },
		}),
	).toEqual([linuxWs]);

	// Windows with APPDATA
	const winAppData = tempDir("win-appdata-");
	const winGlobal = join(
		winAppData,
		"Cursor",
		"User",
		"globalStorage",
		"state.vscdb",
	);
	seedStateDb(winGlobal, { itemTableComposers: [] });
	expect(
		resolveCursorStoragePaths({
			platform: "win32",
			homeDir: "/unused",
			env: { APPDATA: winAppData },
		}),
	).toEqual([winGlobal]);

	// CURSOR_IDE_USER_DIR override + symlink refusal
	const overrideRoot = tempDir("override-");
	const realDb = join(overrideRoot, "globalStorage", "state.vscdb");
	seedStateDb(realDb, { itemTableComposers: [] });
	const symWsDir = join(overrideRoot, "workspaceStorage", "sym-ws");
	mkdirSync(symWsDir, { recursive: true });
	const outsideDb = join(tempDir("outside-"), "state.vscdb");
	seedStateDb(outsideDb, { itemTableComposers: [] });
	symlinkSync(outsideDb, join(symWsDir, "state.vscdb"));

	expect(
		resolveCursorStoragePaths({
			env: { CURSOR_IDE_USER_DIR: overrideRoot },
		}),
	).toEqual([realDb]);

	// dbPaths override skips symlinks too
	const linkFile = join(tempDir("link-"), "linked.vscdb");
	symlinkSync(outsideDb, linkFile);
	expect(
		resolveCursorStoragePaths({
			dbPaths: [realDb, linkFile, join(overrideRoot, "missing.vscdb")],
		}),
	).toEqual([realDb]);
});

test("non-WAL and WAL-mode state.vscdb reads write zero bytes and create zero -wal/-shm sidecars even on a 0o555 directory", async () => {
	// 1. Non-WAL DELETE mode
	const delRoot = tempDir("del-root-");
	const delDb = join(delRoot, "globalStorage", "state.vscdb");
	seedStateDb(delDb, {
		journalMode: "DELETE",
		itemTableComposers: [
			{
				composerId: "del-1",
				name: "Rollback journal chat",
				createdAt: minutesAgoMs(15),
				lastUpdatedAt: minutesAgoMs(1),
			},
		],
	});
	const delBefore = snapshotTree(delRoot);
	const delRes = await createCursorIdeProvider({
		storageRoot: delRoot,
		env: {},
	}).listSessions(NOW);
	expect(delRes.mode).toBe("available");
	expect(delRes.sessions.map((s) => s.id)).toEqual(["cursor-ide:del-1"]);
	expect(snapshotTree(delRoot)).toEqual(delBefore);

	// 2. WAL-mode state.vscdb inside a 0o555 read-only directory (no -wal/-shm initially)
	const walRoot = tempDir("wal-root-");
	const walDir = join(walRoot, "globalStorage");
	const walDb = join(walDir, "state.vscdb");
	seedStateDb(walDb, {
		journalMode: "WAL",
		itemTableComposers: [
			{
				composerId: "wal-1",
				name: "WAL mode chat",
				subtitle: "Streaming reply",
				createdAt: minutesAgoMs(10),
				lastUpdatedAt: minutesAgoMs(1),
			},
		],
	});
	expect(readdirSync(walDir)).toEqual(["state.vscdb"]);
	const walBefore = snapshotTree(walRoot);
	chmodSync(walDir, 0o555);
	lockedDirs.push(walDir);

	const walRes = await createCursorIdeProvider({
		storageRoot: walRoot,
		env: {},
	}).listSessions(NOW);
	chmodSync(walDir, 0o755);

	expect(walRes.mode).toBe("available");
	expect(walRes.sessions.map((s) => s.id)).toEqual(["cursor-ide:wal-1"]);
	expect(readdirSync(walDir)).toEqual(["state.vscdb"]);
	expect(snapshotTree(walRoot)).toEqual(walBefore);

	// 3. Active open WAL writer holding uncheckpointed WAL frames
	const liveWalRoot = tempDir("live-wal-root-");
	const liveWalDb = join(liveWalRoot, "globalStorage", "state.vscdb");
	const writer = seedStateDb(liveWalDb, {
		journalMode: "WAL",
		itemTableComposers: [
			{
				composerId: "live-1",
				name: "Initial title",
				createdAt: minutesAgoMs(5),
				lastUpdatedAt: minutesAgoMs(2),
			},
		],
		keepWriterOpen: true,
	}) as Database;
	try {
		writer.query("UPDATE ItemTable SET value = ? WHERE key = ?").run(
			JSON.stringify({
				allComposers: [
					{
						composerId: "live-1",
						name: "Updated in uncheckpointed WAL",
						createdAt: minutesAgoMs(5),
						lastUpdatedAt: minutesAgoMs(1),
					},
				],
			}),
			"composer.composerData",
		);
		const liveBefore = snapshotTree(liveWalRoot);
		const liveRes = await createCursorIdeProvider({
			storageRoot: liveWalRoot,
			env: {},
		}).listSessions(NOW);
		expect(liveRes.mode).toBe("available");
		expect(liveRes.sessions[0]?.task).toBe("Updated in uncheckpointed WAL");
		expect(snapshotTree(liveWalRoot)).toEqual(liveBefore);
	} finally {
		writer.close();
	}
});

test("missing state.vscdb reports mode absent without creating files or throwing", async () => {
	const missingRoot = join(tempDir("missing-"), "does-not-exist");
	const res = await createCursorIdeProvider({
		storageRoot: missingRoot,
		env: {},
	}).listSessions(NOW);
	expect(res).toEqual({ mode: "absent", sessions: [] });

	const emptyRoot = tempDir("empty-");
	mkdirSync(join(emptyRoot, "globalStorage"), { recursive: true });
	const emptyRes = await createCursorIdeProvider({
		storageRoot: emptyRoot,
		env: {},
	}).listSessions(NOW);
	expect(emptyRes).toEqual({ mode: "absent", sessions: [] });
});

test("locked or corrupt state.vscdb degrades to degraded on partial failure and failed on total failure with sanitized single-line warning and zero writes", async () => {
	// Partial failure -> degraded
	const partialRoot = tempDir("partial-");
	const goodDb = join(partialRoot, "globalStorage", "state.vscdb");
	const corruptDb = join(
		partialRoot,
		"workspaceStorage",
		"ws-bad",
		"state.vscdb",
	);
	seedStateDb(goodDb, {
		itemTableComposers: [
			{
				composerId: "good-1",
				name: "Healthy session",
				createdAt: minutesAgoMs(10),
				lastUpdatedAt: minutesAgoMs(1),
			},
		],
	});
	mkdirSync(join(corruptDb, ".."), { recursive: true });
	writeFileSync(corruptDb, "not a sqlite database\nwith\tcontrol\u0007chars");
	const partialBefore = snapshotTree(partialRoot);

	const partialRes = await createCursorIdeProvider({
		storageRoot: partialRoot,
		env: {},
	}).listSessions(NOW);
	expect(partialRes.mode).toBe("degraded");
	expect(partialRes.sessions.map((s) => s.id)).toEqual(["cursor-ide:good-1"]);
	expect(partialRes.message).toBeTruthy();
	expect(hasControlChar(partialRes.message)).toBe(false);
	expect(partialRes.message).not.toContain("\n");
	expect(snapshotTree(partialRoot)).toEqual(partialBefore);

	// Total failure (corrupt only) -> failed
	const badRoot = tempDir("bad-only-");
	const onlyCorrupt = join(badRoot, "globalStorage", "state.vscdb");
	mkdirSync(join(onlyCorrupt, ".."), { recursive: true });
	writeFileSync(onlyCorrupt, "garbage bytes");
	const badBefore = snapshotTree(badRoot);

	const badRes = await createCursorIdeProvider({
		storageRoot: badRoot,
		env: {},
	}).listSessions(NOW);
	expect(badRes.mode).toBe("failed");
	expect(badRes.sessions).toEqual([]);
	expect(badRes.message).toBeTruthy();
	expect(hasControlChar(badRes.message)).toBe(false);
	expect(snapshotTree(badRoot)).toEqual(badBefore);

	// Locked database (simulated SQLITE_BUSY on every open) -> failed with sanitized single-line warning
	const lockedRoot = tempDir("locked-");
	const lockedDb = join(lockedRoot, "globalStorage", "state.vscdb");
	seedStateDb(lockedDb, { itemTableComposers: [] });
	const lockedBefore = snapshotTree(lockedRoot);

	const lockedRes = await createCursorIdeProvider({
		storageRoot: lockedRoot,
		env: {},
		openDatabase: () => {
			throw new Error("SQLITE_BUSY: database is locked\nsecond\tline\u0000");
		},
	}).listSessions(NOW);
	expect(lockedRes.mode).toBe("failed");
	expect(lockedRes.sessions).toEqual([]);
	expect(lockedRes.message).toContain("SQLITE_BUSY");
	expect(hasControlChar(lockedRes.message)).toBe(false);
	expect(snapshotTree(lockedRoot)).toEqual(lockedBefore);
});

test("enforces maxWorkspaceDbs, maxSessions, and maxSnapshotBytes bounds", async () => {
	const root = tempDir("bounds-");
	// Create 4 workspace DBs with distinct mtimes; cap to 2 newest
	for (let i = 1; i <= 4; i++) {
		const wsDb = join(root, "workspaceStorage", `ws-${i}`, "state.vscdb");
		seedStateDb(wsDb, {
			itemTableComposers: [
				{
					composerId: `c-${i}-a`,
					name: `Chat ${i}A`,
					createdAt: minutesAgoMs(20),
					lastUpdatedAt: minutesAgoMs(i),
				},
				{
					composerId: `c-${i}-b`,
					name: `Chat ${i}B`,
					createdAt: minutesAgoMs(20),
					lastUpdatedAt: minutesAgoMs(i + 1),
				},
			],
		});
		const t = new Date(NOW.getTime() - (5 - i) * 60_000);
		utimesSync(wsDb, t, t);
	}

	const paths = resolveCursorStoragePaths({
		storageRoot: root,
		maxWorkspaceDbs: 2,
	});
	expect(paths).toHaveLength(2);
	expect(paths[0]).toContain("ws-4");
	expect(paths[1]).toContain("ws-3");

	const cappedRes = await createCursorIdeProvider({
		storageRoot: root,
		maxWorkspaceDbs: 2,
		maxSessions: 3,
		env: {},
	}).listSessions(NOW);
	expect(cappedRes.mode).toBe("available");
	expect(cappedRes.sessions).toHaveLength(3);

	// WAL DB exceeding maxSnapshotBytes degrades cleanly without copying
	const bigWalRoot = tempDir("big-wal-");
	const bigWalDb = join(bigWalRoot, "globalStorage", "state.vscdb");
	seedStateDb(bigWalDb, {
		journalMode: "WAL",
		itemTableComposers: [
			{
				composerId: "huge",
				name: "Huge DB",
				createdAt: minutesAgoMs(5),
				lastUpdatedAt: minutesAgoMs(1),
			},
		],
	});
	const bigBefore = snapshotTree(bigWalRoot);
	const overRes = await createCursorIdeProvider({
		storageRoot: bigWalRoot,
		maxSnapshotBytes: 1024,
		env: {},
	}).listSessions(NOW);
	expect(overRes.mode).toBe("failed");
	expect(overRes.message).toContain("snapshot limit");
	expect(snapshotTree(bigWalRoot)).toEqual(bigBefore);
});

test("caches parsed rows by (path, mtimeMs, size) and never caches transient errors", async () => {
	const root = tempDir("cache-");
	const dbPath = join(root, "globalStorage", "state.vscdb");
	seedStateDb(dbPath, {
		journalMode: "DELETE",
		itemTableComposers: [
			{
				composerId: "cached-1",
				name: "Initial task",
				createdAt: minutesAgoMs(15),
				lastUpdatedAt: minutesAgoMs(2),
			},
		],
	});

	let openCount = 0;
	let failNext = true;
	const provider = createCursorIdeProvider({
		storageRoot: root,
		env: {},
		openDatabase: (path): SqliteLike => {
			openCount += 1;
			if (failNext) {
				throw new Error("SQLITE_BUSY: transient lock");
			}
			return new Database(path, { readonly: true });
		},
	});

	// 1. Transient error is NOT cached
	const failed = await provider.listSessions(NOW);
	expect(failed.mode).toBe("failed");
	const opensAfterFailure = openCount;
	expect(opensAfterFailure).toBeGreaterThan(0);

	// 2. Next call retries and succeeds, populating cache
	failNext = false;
	const firstOk = await provider.listSessions(NOW);
	expect(firstOk.mode).toBe("available");
	expect(firstOk.sessions[0]?.task).toBe("Initial task");
	const opensAfterFirstOk = openCount;
	expect(opensAfterFirstOk).toBe(opensAfterFailure + 1);

	// 3. Unchanged (path, mtimeMs, size) hits cache (0 new opens)
	const secondOk = await provider.listSessions(
		new Date(NOW.getTime() + 30_000),
	);
	expect(secondOk.mode).toBe("available");
	expect(secondOk.sessions[0]?.durationSeconds).toBe(15 * 60 + 30);
	expect(openCount).toBe(opensAfterFirstOk);

	// 4. Updating DB changes mtime/size and invalidates cache
	seedStateDb(dbPath, {
		journalMode: "DELETE",
		itemTableComposers: [
			{
				composerId: "cached-1",
				name: "Updated task after edit",
				createdAt: minutesAgoMs(15),
				lastUpdatedAt: minutesAgoMs(1),
			},
		],
	});
	const futureTime = new Date(Date.now() + 10_000);
	utimesSync(dbPath, futureTime, futureTime);

	const thirdOk = await provider.listSessions(NOW);
	expect(thirdOk.mode).toBe("available");
	expect(thirdOk.sessions[0]?.task).toBe("Updated task after edit");
	expect(openCount).toBe(opensAfterFirstOk + 1);
});

test("out-of-range timestamps such as createdAt 9e15 do not throw RangeError and fall back cleanly", async () => {
	const root = tempDir("bad-ts-");
	const dbPath = join(root, "globalStorage", "state.vscdb");
	seedStateDb(dbPath, {
		journalMode: "DELETE",
		kvComposers: {
			"huge-created": {
				composerId: "huge-created",
				name: "Corrupt createdAt chat",
				createdAt: 9e15,
				lastUpdatedAt: minutesAgoMs(2),
			},
			"huge-updated": {
				composerId: "huge-updated",
				name: "Corrupt updatedAt chat",
				createdAt: minutesAgoMs(10),
				lastUpdatedAt: 9e15,
			},
			"both-huge": {
				composerId: "both-huge",
				name: "Both timestamps invalid",
				createdAt: 9e15,
				lastUpdatedAt: 9e15,
			},
		},
	});

	const res = await createCursorIdeProvider({
		storageRoot: root,
		env: {},
	}).listSessions(NOW);

	expect(res.mode).toBe("available");
	expect(res.sessions.map((s) => s.id).sort()).toEqual([
		"cursor-ide:huge-created",
		"cursor-ide:huge-updated",
	]);
	const hugeCreated = byId(res.sessions, "cursor-ide:huge-created");
	expect(hugeCreated.startedAt).toBe(new Date(minutesAgoMs(2)).toISOString());
	expect(hugeCreated.durationSeconds).toBe(120);
	const hugeUpdated = byId(res.sessions, "cursor-ide:huge-updated");
	expect(hugeUpdated.startedAt).toBe(new Date(minutesAgoMs(10)).toISOString());
	expect(hugeUpdated.durationSeconds).toBe(600);
});

test("cursorDiskKV orders composer rows by recency before LIMIT and preserves malformed-row warnings", async () => {
	const root = tempDir("kv-order-");
	const dbPath = join(root, "globalStorage", "state.vscdb");
	const kvComposers: Record<string, unknown> = {
		// Inserted first (lowest rowid) AND key sorts after "000..." to prove JSON timestamp ORDER BY wins
		"zzz-recent": {
			composerId: "zzz-recent",
			name: "Most recent active composer",
			createdAt: minutesAgoMs(10),
			lastUpdatedAt: minutesAgoMs(1),
		},
		"bad-json": "{not valid json",
	};
	for (let i = 1; i <= 40; i++) {
		const id = String(i).padStart(4, "0");
		kvComposers[id] = {
			composerId: id,
			name: `Older composer ${id}`,
			createdAt: minutesAgoMs(100 + i),
			lastUpdatedAt: minutesAgoMs(50 + i),
		};
	}
	seedStateDb(dbPath, { journalMode: "DELETE", kvComposers });

	const res = await createCursorIdeProvider({
		storageRoot: root,
		maxKvRows: 5,
		maxSessions: 5,
		env: {},
	}).listSessions(NOW);

	expect(res.mode).toBe("degraded");
	expect(res.message).toContain("malformed composer row");
	expect(hasControlChar(res.message)).toBe(false);
	expect(res.sessions[0]?.id).toBe("cursor-ide:zzz-recent");
	expect(res.sessions[0]?.task).toBe("Most recent active composer");
});

test("cursorDiskKV falls back to ORDER BY rowid DESC when json_valid is unavailable", async () => {
	const root = tempDir("kv-fallback-");
	const dbPath = join(root, "globalStorage", "state.vscdb");
	const kvComposers: Record<string, unknown> = {};
	for (let i = 1; i <= 15; i++) {
		const id = String(i).padStart(4, "0");
		kvComposers[id] = {
			composerId: id,
			name: `Historical ${id}`,
			createdAt: minutesAgoMs(90 + i),
			lastUpdatedAt: minutesAgoMs(40 + i),
		};
	}
	kvComposers["zzz-newest"] = {
		composerId: "zzz-newest",
		name: "Newest fallback row",
		createdAt: minutesAgoMs(5),
		lastUpdatedAt: minutesAgoMs(1),
	};
	seedStateDb(dbPath, { journalMode: "DELETE", kvComposers });

	const res = await createCursorIdeProvider({
		storageRoot: root,
		maxKvRows: 3,
		env: {},
		openDatabase: (path): SqliteLike => {
			const inner = new Database(path, { readonly: true });
			return {
				exec: (sql) => inner.exec(sql),
				query: (sql) => {
					if (sql.includes("json_valid")) {
						throw new Error("SQLITE_ERROR: no such function: json_valid");
					}
					return inner.query(sql);
				},
				close: () => inner.close(),
			};
		},
	}).listSessions(NOW);

	expect(res.mode).toBe("available");
	expect(res.sessions.some((s) => s.id === "cursor-ide:zzz-newest")).toBe(true);
});

test("direct open retry falls back to snapshot cleanly when initial open returns SQLITE_BUSY", async () => {
	const root = tempDir("retry-snap-");
	const dbPath = join(root, "globalStorage", "state.vscdb");
	seedStateDb(dbPath, {
		journalMode: "DELETE",
		itemTableComposers: [
			{
				composerId: "busy-1",
				name: "Recovered via temp snapshot",
				createdAt: minutesAgoMs(8),
				lastUpdatedAt: minutesAgoMs(1),
			},
		],
	});
	const before = snapshotTree(root);

	let calls = 0;
	const res = await createCursorIdeProvider({
		storageRoot: root,
		env: {},
		openDatabase: (path): SqliteLike => {
			calls += 1;
			if (path === dbPath) {
				throw new Error("SQLITE_BUSY: database is locked");
			}
			return new Database(path, { readonly: true });
		},
	}).listSessions(NOW);

	expect(calls).toBe(2);
	expect(res.mode).toBe("available");
	expect(res.sessions[0]?.id).toBe("cursor-ide:busy-1");
	expect(snapshotTree(root)).toEqual(before);
});

test("large live WAL state.vscdb exceeding maxSnapshotBytes reads directly read-only when -wal and -shm already exist", async () => {
	const root = tempDir("live-big-wal-");
	const dbDir = join(root, "globalStorage");
	const dbPath = join(dbDir, "state.vscdb");
	const writer = seedStateDb(dbPath, {
		journalMode: "WAL",
		kvComposers: {
			"big-live-1": {
				composerId: "big-live-1",
				name: "Initial title",
				createdAt: minutesAgoMs(10),
				lastUpdatedAt: minutesAgoMs(3),
			},
		},
		keepWriterOpen: true,
	}) as Database;
	try {
		writer.query("UPDATE cursorDiskKV SET value = ? WHERE key = ?").run(
			JSON.stringify({
				composerId: "big-live-1",
				name: "Live uncheckpointed big WAL chat",
				subtitle: "Active edit",
				createdAt: minutesAgoMs(10),
				lastUpdatedAt: minutesAgoMs(1),
			}),
			"composerData:big-live-1",
		);
		const filesBefore = readdirSync(dbDir).sort();
		expect(filesBefore).toEqual([
			"state.vscdb",
			"state.vscdb-shm",
			"state.vscdb-wal",
		]);
		const before = snapshotTree(root);

		const res = await createCursorIdeProvider({
			storageRoot: root,
			maxSnapshotBytes: 1024,
			env: {},
		}).listSessions(NOW);

		expect(res.mode).toBe("available");
		expect(res.sessions.map((s) => s.id)).toEqual(["cursor-ide:big-live-1"]);
		expect(res.sessions[0]?.task).toBe("Live uncheckpointed big WAL chat");
		expect(readdirSync(dbDir).sort()).toEqual(filesBefore);
		const after = snapshotTree(root);
		expect(after[dbPath]).toBe(before[dbPath]);
		expect(after[`${dbPath}-wal`]).toBe(before[`${dbPath}-wal`]);
	} finally {
		writer.close();
	}
});

test("reports live context token counts from contextTokensUsed or promptTokenBreakdown when present", async () => {
	const root = tempDir("ide-tokens-");
	const dbPath = join(root, "globalStorage", "state.vscdb");
	seedStateDb(dbPath, {
		journalMode: "DELETE",
		kvComposers: {
			"tok-direct": {
				composerId: "tok-direct",
				name: "Direct context tokens",
				contextTokensUsed: 132451,
				createdAt: minutesAgoMs(20),
				lastUpdatedAt: minutesAgoMs(1),
			},
			"tok-breakdown": {
				composerId: "tok-breakdown",
				name: "Breakdown fallback tokens",
				promptTokenBreakdown: { totalUsedTokens: 48200, maxTokens: 300000 },
				createdAt: minutesAgoMs(20),
				lastUpdatedAt: minutesAgoMs(2),
			},
			"tok-none": {
				composerId: "tok-none",
				name: "Zero or missing tokens",
				contextTokensUsed: 0,
				createdAt: minutesAgoMs(20),
				lastUpdatedAt: minutesAgoMs(3),
			},
		},
	});

	const res = await createCursorIdeProvider({
		storageRoot: root,
		env: {},
	}).listSessions(NOW);

	expect(res.mode).toBe("available");
	const direct = byId(res.sessions, "cursor-ide:tok-direct");
	expect(direct.tokens).toEqual({ available: true, totalTokens: 132451 });
	expect(direct.capabilities.hasTokens).toBe(true);

	const breakdown = byId(res.sessions, "cursor-ide:tok-breakdown");
	expect(breakdown.tokens).toEqual({ available: true, totalTokens: 48200 });
	expect(breakdown.capabilities.hasTokens).toBe(true);

	const none = byId(res.sessions, "cursor-ide:tok-none");
	expect(none.tokens).toEqual({
		available: false,
		reason: CURSOR_IDE_TOKEN_REASON,
	});
	expect(none.capabilities.hasTokens).toBe(false);
});

test("extracts workspacePath from composer metadata, workspace.json, and parent subagent links", async () => {
	const root = tempDir("ide-workspace-path-");
	const globalDb = join(root, "globalStorage", "state.vscdb");
	seedStateDb(globalDb, {
		journalMode: "DELETE",
		kvComposers: {
			"parent-1": {
				composerId: "parent-1",
				name: "Parent chat",
				trackedGitRepos: [{ repoPath: "/tmp/example/repo-a" }],
				subagentComposerIds: ["child-via-list"],
				createdAt: minutesAgoMs(15),
				lastUpdatedAt: minutesAgoMs(1),
			},
			"child-via-list": {
				composerId: "child-via-list",
				name: "Subagent listed by parent",
				createdAt: minutesAgoMs(14),
				lastUpdatedAt: minutesAgoMs(2),
			},
			"child-via-subinfo": {
				composerId: "child-via-subinfo",
				name: "Subagent referencing parent",
				subagentInfo: { parentComposerId: "parent-1" },
				createdAt: minutesAgoMs(13),
				lastUpdatedAt: minutesAgoMs(3),
			},
			"uri-only": {
				composerId: "uri-only",
				name: "Workspace URI composer",
				workspaceIdentifier: {
					uri: {
						external: "file:///tmp/example/repo-b",
					},
				},
				createdAt: minutesAgoMs(12),
				lastUpdatedAt: minutesAgoMs(4),
			},
			"bad-path": {
				composerId: "bad-path",
				name: "Rejects relative and dash paths",
				trackedGitRepos: [{ repoPath: "--evil-flag" }],
				workspaceUris: ["https://example.com/not-local"],
				createdAt: minutesAgoMs(11),
				lastUpdatedAt: minutesAgoMs(5),
			},
		},
	});

	const wsDir = join(root, "workspaceStorage", "ws-hash-1");
	mkdirSync(wsDir, { recursive: true });
	writeFileSync(
		join(wsDir, "workspace.json"),
		JSON.stringify({ folder: "file:///tmp/example/repo-c" }),
	);
	seedStateDb(join(wsDir, "state.vscdb"), {
		journalMode: "DELETE",
		itemTableComposers: [
			{
				composerId: "ws-json-chat",
				name: "Workspace JSON chat",
				createdAt: minutesAgoMs(10),
				lastUpdatedAt: minutesAgoMs(1),
			},
		],
	});

	const res = await createCursorIdeProvider({
		storageRoot: root,
		env: {},
	}).listSessions(NOW);

	expect(res.mode).toBe("available");
	expect(byId(res.sessions, "cursor-ide:parent-1").workspacePath).toBe(
		"/tmp/example/repo-a",
	);
	expect(byId(res.sessions, "cursor-ide:child-via-list").workspacePath).toBe(
		"/tmp/example/repo-a",
	);
	expect(byId(res.sessions, "cursor-ide:child-via-subinfo").workspacePath).toBe(
		"/tmp/example/repo-a",
	);
	expect(byId(res.sessions, "cursor-ide:child-via-subinfo").repo).toBe(
		"repo-a",
	);
	expect(byId(res.sessions, "cursor-ide:uri-only").workspacePath).toBe(
		"/tmp/example/repo-b",
	);
	expect(byId(res.sessions, "cursor-ide:ws-json-chat").workspacePath).toBe(
		"/tmp/example/repo-c",
	);
	expect(
		byId(res.sessions, "cursor-ide:bad-path").workspacePath,
	).toBeUndefined();
});

test("workspacePath handles workspaceUris, .code-workspace normalization, refuses symlinked workspace.json, and writes zero bytes", async () => {
	const root = tempDir("ide-ws-hardening-");
	const outsideDir = tempDir("ide-ws-outside-");
	const outsideWsJson = join(outsideDir, "workspace.json");
	writeFileSync(
		outsideWsJson,
		JSON.stringify({ folder: "file:///tmp/example/leaked-repo" }),
	);

	const globalDb = join(root, "globalStorage", "state.vscdb");
	seedStateDb(globalDb, {
		journalMode: "DELETE",
		kvComposers: {
			"ws-uris-file": {
				composerId: "ws-uris-file",
				name: "Workspace URIs .code-workspace",
				workspaceUris: [
					"https://example.com/ignored",
					"file:///tmp/example/monorepo/dev.code-workspace",
				],
				createdAt: minutesAgoMs(10),
				lastUpdatedAt: minutesAgoMs(1),
			},
		},
	});

	const symWsDir = join(root, "workspaceStorage", "ws-symlink-json");
	mkdirSync(symWsDir, { recursive: true });
	symlinkSync(outsideWsJson, join(symWsDir, "workspace.json"));
	seedStateDb(join(symWsDir, "state.vscdb"), {
		journalMode: "DELETE",
		itemTableComposers: [
			{
				composerId: "sym-ws-chat",
				name: "Symlinked workspace.json chat",
				createdAt: minutesAgoMs(9),
				lastUpdatedAt: minutesAgoMs(1),
			},
		],
	});

	const before = snapshotTree(root);
	const res = await createCursorIdeProvider({
		storageRoot: root,
		env: {},
	}).listSessions(NOW);

	expect(res.mode).toBe("available");
	expect(byId(res.sessions, "cursor-ide:ws-uris-file").workspacePath).toBe(
		"/tmp/example/monorepo",
	);
	expect(
		byId(res.sessions, "cursor-ide:sym-ws-chat").workspacePath,
	).toBeUndefined();
	expect(byId(res.sessions, "cursor-ide:sym-ws-chat").repo).toBeUndefined();
	expect(snapshotTree(root)).toEqual(before);
});

test("rejects non-local workspaceIdentifier URIs (vscode-remote, ssh) even when fsPath/path are set and skips oversized workspace.json", async () => {
	const root = tempDir("ide-remote-uri-");
	const globalDb = join(root, "globalStorage", "state.vscdb");
	seedStateDb(globalDb, {
		journalMode: "DELETE",
		kvComposers: {
			"remote-ssh-scheme": {
				composerId: "remote-ssh-scheme",
				name: "SSH remote workspace",
				workspaceIdentifier: {
					uri: {
						scheme: "vscode-remote",
						authority: "ssh-remote+prod-box",
						fsPath: "/home/ubuntu/remote-only-repo",
						path: "/home/ubuntu/remote-only-repo",
						external:
							"vscode-remote://ssh-remote%2Bprod-box/home/ubuntu/remote-only-repo",
					},
				},
				createdAt: minutesAgoMs(10),
				lastUpdatedAt: minutesAgoMs(1),
			},
			"remote-external-only": {
				composerId: "remote-external-only",
				name: "External ssh URI without scheme field",
				workspaceIdentifier: {
					uri: {
						fsPath: "/srv/remote-app",
						path: "/srv/remote-app",
						external: "ssh://devbox/srv/remote-app",
					},
				},
				createdAt: minutesAgoMs(9),
				lastUpdatedAt: minutesAgoMs(2),
			},
			"local-file-scheme": {
				composerId: "local-file-scheme",
				name: "Local file URI",
				workspaceIdentifier: {
					uri: {
						scheme: "file",
						fsPath: "/tmp/example/local-repo",
						path: "/tmp/example/local-repo",
						external: "file:///tmp/example/local-repo",
					},
				},
				createdAt: minutesAgoMs(8),
				lastUpdatedAt: minutesAgoMs(3),
			},
		},
	});

	const oversizedWsDir = join(root, "workspaceStorage", "ws-oversized");
	mkdirSync(oversizedWsDir, { recursive: true });
	writeFileSync(
		join(oversizedWsDir, "workspace.json"),
		JSON.stringify({
			folder: "file:///tmp/example/oversized-repo",
			pad: "x".repeat(260 * 1024),
		}),
	);
	seedStateDb(join(oversizedWsDir, "state.vscdb"), {
		journalMode: "DELETE",
		itemTableComposers: [
			{
				composerId: "oversized-ws-chat",
				name: "Oversized workspace.json chat",
				createdAt: minutesAgoMs(7),
				lastUpdatedAt: minutesAgoMs(1),
			},
		],
	});

	const before = snapshotTree(root);
	const res = await createCursorIdeProvider({
		storageRoot: root,
		env: {},
	}).listSessions(NOW);

	expect(res.mode).toBe("available");
	expect(
		byId(res.sessions, "cursor-ide:remote-ssh-scheme").workspacePath,
	).toBeUndefined();
	expect(
		byId(res.sessions, "cursor-ide:remote-external-only").workspacePath,
	).toBeUndefined();
	expect(byId(res.sessions, "cursor-ide:local-file-scheme").workspacePath).toBe(
		"/tmp/example/local-repo",
	);
	expect(
		byId(res.sessions, "cursor-ide:oversized-ws-chat").workspacePath,
	).toBeUndefined();
	expect(
		byId(res.sessions, "cursor-ide:oversized-ws-chat").repo,
	).toBeUndefined();
	expect(snapshotTree(root)).toEqual(before);
});

test("MUX-14: populates lastActiveAt from valid updatedAtMs newer than createdAt while preserving startedAt and durationSeconds", async () => {
	const root = tempDir("ide-last-active-valid-");
	const dbPath = join(root, "globalStorage", "state.vscdb");
	const createdMs = NOW.getTime() - (12 * 86400 + 19 * 3600) * 1000;
	const updatedMs = minutesAgoMs(3);
	const altUpdatedMs = minutesAgoMs(7);

	seedStateDb(dbPath, {
		journalMode: "DELETE",
		kvComposers: {
			"long-lived-chat": {
				composerId: "long-lived-chat",
				name: "Long-lived Cursor IDE chat",
				createdAt: createdMs,
				lastUpdatedAt: updatedMs,
			},
			"updated-at-alias": {
				composerId: "updated-at-alias",
				name: "Composer using updatedAt field",
				createdAt: minutesAgoMs(90),
				updatedAt: altUpdatedMs,
			},
		},
	});

	const res = await createCursorIdeProvider({
		storageRoot: root,
		env: {},
	}).listSessions(NOW);

	expect(res.mode).toBe("available");

	const longLived = AgentSession.parse(
		byId(res.sessions, "cursor-ide:long-lived-chat"),
	);
	expect(longLived.startedAt).toBe(new Date(createdMs).toISOString());
	expect(longLived.durationSeconds).toBe(12 * 86400 + 19 * 3600);
	expect(longLived.lastActiveAt).toBe(new Date(updatedMs).toISOString());

	const aliasSession = AgentSession.parse(
		byId(res.sessions, "cursor-ide:updated-at-alias"),
	);
	expect(aliasSession.startedAt).toBe(new Date(minutesAgoMs(90)).toISOString());
	expect(aliasSession.durationSeconds).toBe(90 * 60);
	expect(aliasSession.lastActiveAt).toBe(new Date(altUpdatedMs).toISOString());
});

test("MUX-14: omits lastActiveAt cleanly when updatedAtMs is missing or invalid and still passes schema validation", async () => {
	const root = tempDir("ide-last-active-missing-");
	const dbPath = join(root, "globalStorage", "state.vscdb");
	const createdOnlyMs = minutesAgoMs(12);
	const corruptUpdatedCreatedMs = minutesAgoMs(15);

	seedStateDb(dbPath, {
		journalMode: "DELETE",
		kvComposers: {
			"created-only": {
				composerId: "created-only",
				name: "Created only chat",
				createdAt: createdOnlyMs,
			},
			"invalid-updated": {
				composerId: "invalid-updated",
				name: "Invalid lastUpdatedAt chat",
				createdAt: corruptUpdatedCreatedMs,
				lastUpdatedAt: 9e15,
			},
		},
	});

	const res = await createCursorIdeProvider({
		storageRoot: root,
		env: {},
	}).listSessions(NOW);

	expect(res.mode).toBe("available");

	const createdOnly = AgentSession.parse(
		byId(res.sessions, "cursor-ide:created-only"),
	);
	expect(createdOnly.startedAt).toBe(new Date(createdOnlyMs).toISOString());
	expect(createdOnly.durationSeconds).toBe(12 * 60);
	expect(createdOnly.lastActiveAt).toBeUndefined();
	expect("lastActiveAt" in createdOnly).toBe(false);

	const invalidUpdated = AgentSession.parse(
		byId(res.sessions, "cursor-ide:invalid-updated"),
	);
	expect(invalidUpdated.startedAt).toBe(
		new Date(corruptUpdatedCreatedMs).toISOString(),
	);
	expect(invalidUpdated.durationSeconds).toBe(15 * 60);
	expect(invalidUpdated.lastActiveAt).toBeUndefined();
	expect("lastActiveAt" in invalidUpdated).toBe(false);
});
