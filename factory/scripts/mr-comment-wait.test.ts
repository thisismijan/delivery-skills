import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MR_COMMENT_WAIT_MINUTES } from "./config";
import type { ForgeChange, ForgeDiscussions } from "./forge-provider";
import {
	MR_COMMENT_WAIT_INVOCATION,
	decideMrCommentWait,
} from "./mr-comment-wait";

const HEAD = "a".repeat(40);
const OPERATORS = ["operator", "factory", "delivery-bot"];

function change(
	overrides: Partial<
		Pick<ForgeChange, "state" | "draft" | "author" | "createdAt">
	> = {},
): Pick<ForgeChange, "state" | "draft" | "author" | "createdAt"> {
	return {
		state: "open",
		draft: false,
		author: "operator",
		createdAt: "2026-12-29T10:00:00Z",
		...overrides,
	};
}

function discussions(
	threads: Array<{
		id: string;
		resolved?: boolean;
		notes: Array<{
			id?: string;
			author: string;
			body: string;
			system?: boolean;
			resolved?: boolean;
			createdAt?: string;
		}>;
	}> = [],
): ForgeDiscussions {
	return {
		version: 1,
		provider: "gitlab",
		ref: "42",
		headRevision: HEAD,
		discussions: threads.map((thread) => ({
			id: thread.id,
			resolved: thread.resolved ?? false,
			notes: thread.notes.map((note, idx) => ({
				id: note.id ?? `${thread.id}-${idx}`,
				author: note.author,
				body: note.body,
				system: note.system ?? false,
				resolved: note.resolved ?? false,
				createdAt: note.createdAt ?? "2026-12-29T10:05:00Z",
			})),
		})),
	};
}

describe("decideMrCommentWait", () => {
	test("waits up to 30 minutes when open with no external comments yet", () => {
		const result = decideMrCommentWait({
			change: change(),
			discussions: discussions(),
			operators: OPERATORS,
			now: new Date("2026-12-29T10:10:00Z"),
			waitMinutes: DEFAULT_MR_COMMENT_WAIT_MINUTES,
		});
		expect(result.decision).toBe("wait");
		if (result.decision !== "wait") return;
		expect(result.until).toBe("2026-12-29T10:30:00.000Z");
		expect(result.remainingMinutes).toBe(20);
		expect(result.reason).toContain("30 minutes");
	});

	test("proceeds immediately when an external MR comment arrives before 30 minutes", () => {
		const result = decideMrCommentWait({
			change: change(),
			discussions: discussions([
				{
					id: "d1",
					notes: [
						{
							id: "n1",
							author: "reviewer-bot",
							body: "Null check missing on line 42.",
							createdAt: "2026-12-29T10:04:00Z",
						},
					],
				},
			]),
			operators: OPERATORS,
			now: new Date("2026-12-29T10:05:00Z"),
			waitMinutes: 30,
		});
		expect(result).toMatchObject({
			decision: "proceed",
			externalCommentIds: ["n1"],
		});
	});

	test("ignores author/factory notes, system notes, resolved threads, and ack-only notes while waiting", () => {
		const result = decideMrCommentWait({
			change: change(),
			discussions: discussions([
				{
					id: "d-self",
					notes: [{ author: "operator", body: "Opened for review." }],
				},
				{
					id: "d-bot-sys",
					notes: [{ author: "gitlab", body: "assigned", system: true }],
				},
				{
					id: "d-resolved",
					resolved: true,
					notes: [{ author: "alice", body: "Old concern." }],
				},
				{
					id: "d-ack",
					notes: [{ author: "bob", body: "LGTM!" }],
				},
			]),
			operators: OPERATORS,
			now: new Date("2026-12-29T10:15:00Z"),
			waitMinutes: 30,
		});
		expect(result.decision).toBe("wait");
	});

	test("proceeds once the 30-minute wait window elapses with no comments", () => {
		const result = decideMrCommentWait({
			change: change(),
			discussions: discussions(),
			operators: OPERATORS,
			now: new Date("2026-12-29T10:30:00Z"),
			waitMinutes: 30,
		});
		expect(result).toMatchObject({
			decision: "proceed",
			externalCommentIds: [],
		});
		expect(result.reason).toContain("30 minutes");
	});

	test("uses fallback openedAt when change.createdAt is absent", () => {
		const result = decideMrCommentWait({
			change: change({ createdAt: undefined }),
			discussions: discussions(),
			operators: OPERATORS,
			now: new Date("2026-12-29T10:12:00Z"),
			waitMinutes: 30,
			openedAt: "2026-12-29T10:00:00Z",
		});
		expect(result.decision).toBe("wait");
		if (result.decision !== "wait") return;
		expect(result.remainingMinutes).toBe(18);
	});

	test("stops fail-closed when change is not open or openedAt is missing", () => {
		expect(
			decideMrCommentWait({
				change: change({ state: "merged" }),
				discussions: discussions(),
				operators: OPERATORS,
				now: new Date("2026-12-29T10:10:00Z"),
				waitMinutes: 30,
			}).decision,
		).toBe("stop");
		expect(
			decideMrCommentWait({
				change: change({ createdAt: undefined }),
				discussions: discussions(),
				operators: OPERATORS,
				now: new Date("2026-12-29T10:10:00Z"),
				waitMinutes: 30,
			}).decision,
		).toBe("stop");
	});
});

describe("mr-comment-wait CLI", () => {
	const script = join(import.meta.dir, "mr-comment-wait.ts");

	async function runCli(
		changeDoc: Record<string, unknown>,
		discussionsDoc: Record<string, unknown>,
		extraArgs: string[] = [],
	) {
		const dir = await mkdtemp(join(tmpdir(), "mr-comment-wait-"));
		try {
			const cPath = join(dir, "change.json");
			const dPath = join(dir, "discussions.json");
			await writeFile(cPath, JSON.stringify(changeDoc));
			await writeFile(dPath, JSON.stringify(discussionsDoc));
			const proc = Bun.spawn(["bun", script, cPath, dPath, ...extraArgs], {
				stdout: "pipe",
				stderr: "pipe",
			});
			const [stdout, stderr, code] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			return { stdout, stderr, code };
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}

	const fullChange = (overrides: Record<string, unknown> = {}) => ({
		version: 1,
		provider: "gitlab",
		ref: "42",
		state: "open",
		draft: false,
		branches: { source: "feat/x", target: "main" },
		revisions: { head: HEAD },
		title: "ABC-1 Add feature",
		description: "Summary",
		author: "operator",
		url: "https://gitlab.example/acme/app/-/merge_requests/42",
		pipeline: { available: false },
		mergeability: { available: false },
		...overrides,
	});

	test("exits 0 when external comment arrived, 3 when waiting, 1 when head moved", async () => {
		expect(MR_COMMENT_WAIT_INVOCATION).toBe(
			"scripts/mr-comment-wait.ts <change.json> <discussions.json> [<opened-at-iso>]",
		);
		const nowIso = new Date().toISOString();
		const waiting = await runCli(
			fullChange({ createdAt: nowIso }),
			discussions(),
		);
		expect(waiting.code).toBe(3);
		expect(JSON.parse(waiting.stdout).decision).toBe("wait");

		const commented = await runCli(
			fullChange({ createdAt: nowIso }),
			discussions([
				{
					id: "t1",
					notes: [
						{
							id: "c1",
							author: "duo-bot",
							body: "Handle empty array here.",
							createdAt: nowIso,
						},
					],
				},
			]),
		);
		expect(commented.code).toBe(0);
		expect(JSON.parse(commented.stdout).decision).toBe("proceed");

		const moved = await runCli(fullChange({ createdAt: nowIso }), {
			...discussions(),
			headRevision: "b".repeat(40),
		});
		expect(moved.code).toBe(1);
		expect(moved.stderr).toMatch(/moved between reads/i);
	});
});
