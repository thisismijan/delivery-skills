import { expect, test } from "bun:test";
import {
	type ProcessEntry,
	createEmergencyStopExecutor,
	isClaudeDesktopChildAgent,
	isClaudeMainApp,
	isCursorAgentWorker,
	isCursorMainApp,
} from "./monitor-emergency-stop";

test("classifies Cursor IDE, Claude Desktop, and agent worker commands without matching OS daemons", () => {
	expect(
		isCursorMainApp("/Applications/Cursor.app/Contents/MacOS/Cursor"),
	).toBe(true);
	expect(
		isCursorMainApp(
			"/Applications/Cursor.app/Contents/Frameworks/Cursor Helper (Plugin).app/Contents/MacOS/Cursor Helper (Plugin)",
		),
	).toBe(false);
	expect(
		isCursorMainApp(
			"/System/Library/PrivateFrameworks/TextInputUIMacHelper.framework/Versions/A/XPCServices/CursorUIViewService.xpc/Contents/MacOS/CursorUIViewService",
		),
	).toBe(false);

	expect(
		isClaudeMainApp("/Applications/Claude.app/Contents/MacOS/Claude"),
	).toBe(true);
	expect(
		isClaudeMainApp(
			"/Applications/Claude.app/Contents/Frameworks/Claude Helper (Renderer).app/Contents/MacOS/Claude Helper (Renderer)",
		),
	).toBe(false);

	expect(
		isCursorAgentWorker(
			"/Users/me/Library/Application Support/Cursor/User/globalStorage/anysphere.cursor-agent-worker/agent-cli/.local/bin/cursor-agent worker start --worker-dir /Users/me/code/delivery",
		),
	).toBe(true);
	expect(isCursorAgentWorker("/usr/sbin/distnoted agent")).toBe(false);
	expect(isCursorAgentWorker("/usr/bin/ssh-agent -l")).toBe(false);

	const table: ProcessEntry[] = [
		{
			pid: 100,
			ppid: 1,
			pgid: 100,
			command: "/Applications/Claude.app/Contents/MacOS/Claude",
		},
		{
			pid: 101,
			ppid: 100,
			pgid: 100,
			command:
				"/Applications/Claude.app/Contents/Frameworks/Claude Helper (GPU).app/Contents/MacOS/Claude Helper (GPU)",
		},
		{
			pid: 102,
			ppid: 100,
			pgid: 102,
			command: "/Users/me/.local/bin/claude --print",
		},
	];
	expect(
		isClaudeDesktopChildAgent(table[1] as ProcessEntry, [100], table),
	).toBe(false);
	expect(
		isClaudeDesktopChildAgent(table[2] as ProcessEntry, [100], table),
	).toBe(true);
});

test("stops workers, Claude Desktop, and defers Cursor IDE when monitor runs inside Cursor", async () => {
	const table: ProcessEntry[] = [
		{
			pid: 500,
			ppid: 1,
			pgid: 500,
			command: "/Applications/Cursor.app/Contents/MacOS/Cursor",
		},
		{
			pid: 501,
			ppid: 500,
			pgid: 500,
			command: "zsh",
		},
		{
			pid: 502,
			ppid: 501,
			pgid: 502,
			command: "bun monitor-server.ts",
		},
		{
			pid: 600,
			ppid: 1,
			pgid: 600,
			command:
				"/Users/me/Library/Application Support/Cursor/User/globalStorage/anysphere.cursor-agent-worker/agent-cli/.local/bin/cursor-agent worker start --worker-dir /Users/me/code/delivery",
		},
		{
			pid: 700,
			ppid: 1,
			pgid: 700,
			command: "/Applications/Claude.app/Contents/MacOS/Claude",
		},
		{
			pid: 701,
			ppid: 700,
			pgid: 701,
			command: "/Users/me/.local/bin/claude --print",
		},
	];

	const alive = new Set<number>([500, 501, 502, 600, 700, 701]);
	const signaled: Array<{ pid: number; sig: NodeJS.Signals }> = [];
	const deferred: Array<() => void> = [];

	const executor = createEmergencyStopExecutor({
		selfPid: 502,
		readProcessTable: () => table,
		isPidAlive: (pid) => alive.has(pid),
		signal: (pid, sig) => {
			signaled.push({ pid, sig });
			alive.delete(pid);
		},
		sleep: async () => {},
		scheduleDeferred: (fn) => {
			deferred.push(fn);
		},
	});

	const results = await executor.stopSystemTargets({
		sessions: false,
		workers: true,
		claudeDesktop: true,
		cursorIde: true,
		force: false,
	});

	expect(results.map((r) => [r.id, r.category, r.status])).toEqual([
		["worker:600", "worker", "stopped"],
		["worker:701", "worker", "stopped"],
		["app:claude-desktop:700", "claude-desktop", "stopped"],
		["app:cursor-ide:500", "cursor-ide", "stopped"],
	]);
	// Cursor IDE was NOT signaled synchronously because selfPid (502) is its descendant
	expect(signaled.some((s) => s.pid === 500)).toBe(false);
	expect(signaled.some((s) => s.pid === 502)).toBe(false);
	expect(deferred).toHaveLength(1);
	// Running the deferred callback sends SIGTERM to Cursor.app
	deferred[0]?.();
	expect(signaled).toContainEqual({ pid: 500, sig: "SIGTERM" });
});

test("uses SIGKILL immediately when force is true and reports skipped when targets are absent", async () => {
	const table: ProcessEntry[] = [
		{
			pid: 800,
			ppid: 1,
			pgid: 800,
			command: "/Applications/Claude.app/Contents/MacOS/Claude",
		},
	];
	const alive = new Set<number>([800]);
	const signaled: Array<{ pid: number; sig: NodeJS.Signals }> = [];

	const executor = createEmergencyStopExecutor({
		selfPid: 999,
		readProcessTable: () => table,
		isPidAlive: (pid) => alive.has(pid),
		signal: (pid, sig) => {
			signaled.push({ pid, sig });
			alive.delete(pid);
		},
		sleep: async () => {},
	});

	const results = await executor.stopSystemTargets({
		sessions: false,
		workers: true,
		claudeDesktop: true,
		cursorIde: true,
		force: true,
	});

	expect(results.map((r) => [r.id, r.status])).toEqual([
		["workers:none", "skipped"],
		["app:claude-desktop:800", "stopped"],
		["app:cursor-ide", "skipped"],
	]);
	expect(signaled).toEqual([{ pid: 800, sig: "SIGKILL" }]);
});
