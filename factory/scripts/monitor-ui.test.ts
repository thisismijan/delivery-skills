import { expect, test } from "bun:test";
import type { AgentSession } from "./monitor-types";
import { renderMonitorHtml } from "./monitor-ui";

class FakeNode {
	children: FakeNode[] = [];
	listeners: Record<string, ((event: unknown) => void)[]> = {};
	className = "";
	disabled = false;
	hidden = false;
	title = "";
	value = "";
	checked = true;
	own = "";
	constructor(public tag: string) {}
	get textContent(): string {
		return this.own + this.children.map((c) => c.textContent).join("");
	}
	set textContent(text: string) {
		this.own = text;
		this.children = [];
	}
	get firstChild(): FakeNode | undefined {
		return this.children[0];
	}
	appendChild(child: FakeNode) {
		this.children.push(child);
		return child;
	}
	replaceChildren(...nodes: FakeNode[]) {
		this.own = "";
		this.children = nodes;
	}
	addEventListener(name: string, fn: (event: unknown) => void) {
		this.listeners[name] = [...(this.listeners[name] ?? []), fn];
	}
	click() {
		for (const fn of this.listeners.click ?? []) fn({ target: this });
	}
	find(predicate: (node: FakeNode) => boolean): FakeNode[] {
		return [
			...(predicate(this) ? [this] : []),
			...this.children.flatMap((c) => c.find(predicate)),
		];
	}
	byClass(name: string): FakeNode[] {
		return this.find((n) => n.className.split(" ").includes(name));
	}
}

function session(
	id: string,
	canKill: boolean,
	over: Partial<AgentSession> = {},
) {
	return {
		id,
		provider: "delivery",
		runtime: "local",
		status: "active",
		startedAt: "2026-10-29T11:00:00.000Z",
		durationSeconds: 60,
		task: `task of ${id}`,
		currentActivity: "working",
		tokens: { available: false, reason: "none" },
		capabilities: {
			canKill,
			...(canKill ? {} : { killReason: "Sandbox is not configured" }),
			hasTokens: false,
			hasLiveActivity: true,
		},
		delivery: { runId: "run1", key: id, sandboxed: canKill },
		...over,
	} as AgentSession;
}

interface Posted {
	url: string;
	body: unknown;
	headers: Record<string, string>;
}

function boot(
	sessions: AgentSession[],
	killResult?: (post: Posted) => unknown,
	filters: Record<string, string> = {},
	peekResult?: (url: string) => unknown,
) {
	const html = renderMonitorHtml();
	const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
	const nodes = new Map<string, FakeNode>();
	for (const match of html.matchAll(/id="([^"]+)"/g)) {
		nodes.set(match[1] as string, new FakeNode("div"));
	}
	nodes.get("filter-provider")?.appendChild(new FakeNode("option"));
	for (const [id, value] of Object.entries(filters)) {
		(nodes.get(id) as FakeNode).value = value;
	}
	const posts: Posted[] = [];
	const gets: string[] = [];
	const document = {
		getElementById: (id: string) => nodes.get(id),
		createElement: (tag: string) => new FakeNode(tag),
	};
	const providers = [
		{ provider: "delivery", mode: "available", sessionCount: sessions.length },
	];
	const fakeFetch = async (url: string, init?: RequestInit) => {
		if (init?.method === "POST") {
			const post = {
				url,
				body: JSON.parse(String(init.body)),
				headers: init.headers as Record<string, string>,
			};
			posts.push(post);
			return {
				ok: true,
				status: 200,
				json: async () => killResult?.(post) ?? {},
			};
		}
		gets.push(url);
		if (/^\/api\/sessions\/[^/]+\/peek$/.test(url)) {
			return {
				ok: true,
				status: 200,
				json: async () => peekResult?.(url) ?? {},
			};
		}
		return {
			ok: true,
			status: 200,
			json: async () => ({
				generatedAt: "2026-10-29T12:00:00.000Z",
				providers,
				sessions,
			}),
		};
	};
	new Function("document", "fetch", "setInterval", "clearInterval", script)(
		document,
		fakeFetch,
		() => 1,
		() => undefined,
	);
	const node = (id: string) => nodes.get(id) as FakeNode;
	return { node, posts, gets, html, script };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test("each card has a Kill button, disabled with the killReason tooltip when canKill is false", async () => {
	const { node } = boot([session("A", true), session("B", false)]);
	await settle();
	const buttons = node("cards").byClass("kill-btn");
	expect(buttons).toHaveLength(2);
	expect(buttons[0]?.disabled).toBe(false);
	expect(buttons[1]?.disabled).toBe(true);
	expect(buttons[1]?.title).toBe("Sandbox is not configured");
});

test("per-card Kill opens a dialog naming the session id and task, and confirm posts to that session's kill route", async () => {
	const { node, posts } = boot(
		[session("A", true), session("B", true)],
		() => ({
			id: "B",
			ok: true,
			status: "stopped",
			message: "stopped",
		}),
	);
	await settle();
	node("cards").byClass("kill-btn")[1]?.click();
	const dialog = node("confirm-dialog");
	expect(dialog.hidden).toBe(false);
	expect(dialog.textContent).toContain("B");
	expect(dialog.textContent).toContain("task of B");
	expect(posts).toEqual([]);

	dialog.byClass("confirm-no")[0]?.click();
	expect(dialog.hidden).toBe(true);
	expect(posts).toEqual([]);

	node("cards").byClass("kill-btn")[1]?.click();
	dialog.byClass("confirm-yes")[0]?.click();
	await settle();
	expect(posts).toHaveLength(1);
	expect(posts[0]?.url).toBe("/api/sessions/B/kill");
	expect(posts[0]?.headers["Content-Type"]).toBe("application/json");
	expect(node("result-banner").textContent).toMatch(/stopped\D*1/i);
});

test("Kill All is disabled when the filter matches no killable session", async () => {
	const { node } = boot([session("B", false)]);
	await settle();
	expect(node("kill-all").disabled).toBe(true);
});

test("Kill All dialog lists the active filter, exact killable ids, and the read-only skip count before stopping anything", async () => {
	const { node, posts } = boot(
		[session("A", true), session("B", true), session("C", false)],
		() => ({
			stopped: 2,
			skipped: 1,
			failed: 0,
			results: [],
		}),
		{ "filter-provider": "delivery", "filter-runId": "run1" },
	);
	await settle();
	expect(node("kill-all").disabled).toBe(false);
	node("kill-all").click();

	const dialog = node("confirm-dialog");
	expect(dialog.hidden).toBe(false);
	const text = dialog.textContent;
	expect(text).toContain("provider=delivery");
	expect(text).toContain("runId=run1");
	expect(text).toContain("A");
	expect(text).toContain("B");
	expect(text).toMatch(/1 read-only/);
	expect(dialog.byClass("target-id").map((n) => n.textContent)).toEqual([
		"A",
		"B",
	]);
	expect(posts).toEqual([]);

	dialog.byClass("confirm-yes")[0]?.click();
	await settle();
	expect(posts).toHaveLength(1);
	expect(posts[0]?.url).toBe("/api/sessions/kill-all");
	expect(posts[0]?.body).toEqual({ targetIds: ["A", "B"] });
	const banner = node("result-banner").textContent;
	expect(banner).toMatch(/stopped\D*2/i);
	expect(banner).toMatch(/skipped\D*1/i);
	expect(banner).toMatch(/failed\D*0/i);
});

test("the dialog and banner render hostile text as text, never markup", async () => {
	const evil = '<img src=x onerror="alert(1)">';
	const { node, script } = boot([session("A", true, { task: evil })], () => ({
		id: "A",
		ok: false,
		status: "failed",
		message: evil,
	}));
	await settle();
	node("cards").byClass("kill-btn")[0]?.click();
	expect(node("confirm-dialog").textContent).toContain(evil);
	node("confirm-dialog").byClass("confirm-yes")[0]?.click();
	await settle();
	expect(node("result-banner").textContent).toMatch(/failed\D*1/i);
	for (const banned of [
		"innerHTML",
		"outerHTML",
		"insertAdjacentHTML",
		"document.write",
	]) {
		expect(script).not.toContain(banned);
	}
	expect(script).toContain("createElement");
	expect(script).toContain("textContent");
});

test("Kill All shows the filter summary stored with the rendered snapshot even if inputs change before a refresh finishes", async () => {
	const { node } = boot([session("A", true)], undefined, {
		"filter-provider": "delivery",
	});
	await settle();
	node("filter-provider").value = "someone-else";
	node("filter-runId").value = "typed-later";
	node("kill-all").click();
	const dialog = node("confirm-dialog");
	expect(dialog.textContent).toContain("provider=delivery");
	expect(dialog.textContent).not.toContain("someone-else");
	expect(dialog.textContent).not.toContain("typed-later");
	expect(dialog.byClass("target-id").map((n) => n.textContent)).toEqual(["A"]);
});

test("dashboard includes ide runtime option, keeps Cursor IDE Kill disabled, and skips Cursor IDE rows in Kill All", async () => {
	const ideSession: AgentSession = {
		id: "cursor-ide:ide-1",
		provider: "cursor-ide",
		runtime: "ide",
		status: "active",
		startedAt: "2026-10-29T11:30:00.000Z",
		durationSeconds: 1800,
		task: "Cursor IDE composer chat",
		currentActivity: "Editing monitor-ui.ts",
		tokens: {
			available: false,
			reason: "Cursor IDE state.vscdb does not expose per-session token counts",
		},
		capabilities: {
			canKill: false,
			killReason: "Cursor IDE sessions are read-only",
			hasTokens: false,
			hasLiveActivity: true,
		},
	};

	// Cursor IDE only -> Kill button disabled with read-only tooltip, Kill All disabled
	const solo = boot([ideSession]);
	await settle();
	expect(solo.html).toContain('<option value="ide">ide</option>');
	const soloButtons = solo.node("cards").byClass("kill-btn");
	expect(soloButtons).toHaveLength(1);
	expect(soloButtons[0]?.disabled).toBe(true);
	expect(soloButtons[0]?.title).toBe("Cursor IDE sessions are read-only");
	expect(solo.node("kill-all").disabled).toBe(true);

	// Mixed with killable worker -> Kill All skips the Cursor IDE row and sends only the killable id
	const mixed = boot([session("delivery:r1:W-1", true), ideSession], () => ({
		stopped: 1,
		skipped: 0,
		failed: 0,
		results: [],
	}));
	await settle();
	const mixedButtons = mixed.node("cards").byClass("kill-btn");
	expect(mixedButtons[0]?.disabled).toBe(false);
	expect(mixedButtons[1]?.disabled).toBe(true);
	expect(mixedButtons[1]?.title).toBe("Cursor IDE sessions are read-only");

	mixed.node("kill-all").click();
	const dialog = mixed.node("confirm-dialog");
	expect(dialog.hidden).toBe(false);
	expect(dialog.textContent).toMatch(/1 read-only/);
	expect(dialog.byClass("target-id").map((n) => n.textContent)).toEqual([
		"delivery:r1:W-1",
	]);
	dialog.byClass("confirm-yes")[0]?.click();
	await settle();
	expect(mixed.posts).toHaveLength(1);
	expect(mixed.posts[0]?.body).toEqual({ targetIds: ["delivery:r1:W-1"] });
});

test("groups agents by session/run/subagent batch and scopes Kill All to active status and token filters", async () => {
	const sessions: AgentSession[] = [
		session("delivery:r1:W-1", true, {
			status: "active",
			task: "Implement API",
			tokens: { available: true, totalTokens: 12000 },
			capabilities: {
				canKill: true,
				hasTokens: true,
				hasLiveActivity: true,
			},
			delivery: { runId: "run-alpha", key: "W-1", sandboxed: true },
		}),
		session("delivery:r1:W-2", true, {
			status: "finished",
			task: "Old finished worker",
			delivery: { runId: "run-alpha", key: "W-2", sandboxed: true },
		}),
		{
			id: "cursor-ide:task-0_tool_batch1234abcd",
			provider: "cursor-ide",
			runtime: "ide",
			status: "idle",
			startedAt: "2026-10-29T11:30:00.000Z",
			durationSeconds: 900,
			task: "Explore codebase",
			currentActivity: "Updated 15m ago",
			tokens: { available: false, reason: "none" },
			capabilities: {
				canKill: false,
				killReason: "Cursor IDE sessions are read-only",
				hasTokens: false,
				hasLiveActivity: true,
			},
		},
		{
			id: "cursor-ide:task-1_tool_batch1234abcd",
			provider: "cursor-ide",
			runtime: "ide",
			status: "idle",
			startedAt: "2026-10-29T11:30:00.000Z",
			durationSeconds: 900,
			task: "Search tests",
			currentActivity: "Updated 15m ago",
			tokens: { available: false, reason: "none" },
			capabilities: {
				canKill: false,
				killReason: "Cursor IDE sessions are read-only",
				hasTokens: false,
				hasLiveActivity: true,
			},
		},
	];

	const { node, posts } = boot(sessions, () => ({
		stopped: 1,
		skipped: 0,
		failed: 0,
		results: [],
	}));
	await settle();

	// 4 agents collapse into 2 session groups: Delivery run run-alpha + Cursor IDE subagents batch123
	const groups = node("cards").byClass("group");
	expect(groups).toHaveLength(2);
	expect(node("kpi-groups").textContent).toBe("2");
	expect(groups[0]?.textContent).toContain("Delivery run run-alpha");
	expect(groups[1]?.textContent).toContain("Cursor IDE subagents batch123");

	// Filter to Active status only -> narrows visible sessions and Kill All targets
	node("status-active").click();
	expect(node("kpi-sessions").textContent).toBe("1");
	expect(node("cards").byClass("kill-btn")).toHaveLength(1);

	node("kill-all").click();
	const dialog = node("confirm-dialog");
	expect(dialog.textContent).toContain("status=active");
	expect(dialog.byClass("target-id").map((n) => n.textContent)).toEqual([
		"delivery:r1:W-1",
	]);
	dialog.byClass("confirm-yes")[0]?.click();
	await settle();
	expect(posts).toHaveLength(1);
	expect(posts[0]?.body).toEqual({ targetIds: ["delivery:r1:W-1"] });

	// Reset filters restores all 4 sessions
	node("filter-reset").click();
	expect(node("kpi-sessions").textContent).toBe("4");
});

test("Emergency Stop modal supports presets and target toggles and posts to /api/emergency-stop", async () => {
	const { node, posts } = boot(
		[session("delivery:r1:W-1", true), session("cursor-ide:c1", false)],
		() => ({
			stopped: 2,
			skipped: 0,
			failed: 0,
			results: [
				{
					id: "delivery:r1:W-1",
					category: "session",
					ok: true,
					status: "stopped",
					message: "Stopped",
				},
				{
					id: "worker:600",
					category: "worker",
					ok: true,
					status: "stopped",
					message: "Stopped cursor-agent-worker (delivery)",
				},
			],
		}),
	);
	await settle();

	node("emergency-stop").click();
	const dialog = node("confirm-dialog");
	expect(dialog.hidden).toBe(false);
	expect(dialog.textContent).toContain("Emergency Stop");

	// Click Nuclear preset to select every target
	const nuclearBtn = dialog
		.find((n) => n.tag === "button" && n.textContent.includes("Nuclear"))
		.at(0);
	nuclearBtn?.click();

	const executeBtn = dialog
		.find(
			(n) => n.tag === "button" && n.textContent === "Execute Emergency Stop",
		)
		.at(0);
	executeBtn?.click();
	await settle();

	expect(posts).toHaveLength(1);
	expect(posts[0]?.url).toBe("/api/emergency-stop");
	expect(posts[0]?.body).toEqual({
		sessions: true,
		workers: true,
		claudeDesktop: true,
		cursorIde: true,
		force: false,
	});
	expect(node("result-banner").hidden).toBe(false);
	expect(node("result-banner").textContent).toContain("Stopped: 2");
	expect(node("result-banner").textContent).toContain("worker:600");
});

test("renders Needs input and Unviewed attention states, filters them, and dismisses Unviewed via Mark viewed", async () => {
	const { node } = boot([
		session("claude-code:ask-1", true, {
			provider: "claude-code",
			status: "active",
			attention: {
				state: "needs_input",
				reason: "Waiting for user response (AskUserQuestion)",
			},
		}),
		session("cursor-cloud:done-1", false, {
			provider: "cursor-cloud",
			runtime: "cloud",
			status: "finished",
			attention: {
				state: "finished_unviewed",
				reason: "Finished (FINISHED) — not yet viewed",
			},
		}),
	]);
	await settle();

	expect(node("kpi-attention").textContent).toBe("2");
	expect(node("count-needs-input").textContent).toBe("1");
	expect(node("count-unviewed").textContent).toBe("1");
	expect(node("cards").textContent).toContain("Needs input");
	expect(node("cards").textContent).toContain("Unviewed");

	// Filter to Needs input only
	node("filter-needs-input").click();
	expect(node("kpi-sessions").textContent).toBe("1");
	expect(node("cards").textContent).toContain("claude-code:ask-1");

	// Switch to Unviewed and mark viewed
	node("filter-unviewed").click();
	expect(node("kpi-sessions").textContent).toBe("1");
	const markBtn = node("cards").byClass("view-btn")[0];
	expect(markBtn?.textContent).toBe("Mark viewed");
	markBtn?.click();

	expect(node("count-unviewed").textContent).toBe("0");
	expect(node("kpi-attention").textContent).toBe("1");
	expect(node("kpi-sessions").textContent).toBe("0");
});

test("each card has an Open button that posts to /api/sessions/:id/open and reports outcome", async () => {
	const { node, posts } = boot(
		[session("A", false), session("B", true)],
		(post) => ({
			id: "B",
			ok: true,
			targetKind: "cursor-workspace",
			target: "/tmp/ws",
			message: `Opened ${post.url}`,
		}),
	);
	await settle();
	const openBtns = node("cards").byClass("open-btn");
	expect(openBtns).toHaveLength(2);
	openBtns[1]?.click();
	await settle();
	expect(posts).toHaveLength(1);
	expect(posts[0]?.url).toBe("/api/sessions/B/open");
	expect(posts[0]?.headers["Content-Type"]).toBe("application/json");
	expect(node("result-banner").hidden).toBe(false);
	expect(node("result-banner").textContent).toContain("Opened");
});

test("clicking Peek toggles an inline peek drawer showing events, diffStat, branch, MR URL, and pendingQuestion", async () => {
	const { node, gets } = boot(
		[session("A", true), session("B", false)],
		undefined,
		{},
		() => ({
			sessionId: "A",
			provider: "delivery",
			runtime: "local",
			status: "active",
			branch: "feat/mon-1",
			mrUrl: "https://gitlab.com/example/delivery/-/merge_requests/10",
			pendingQuestion: "Approve schema change?",
			diffStat: {
				filesChanged: 2,
				insertions: 15,
				deletions: 4,
				summary: "+15 / -4 across 2 files",
			},
			events: [
				{ kind: "user", text: "Implement peek drawer" },
				{ kind: "tool", text: "Tool: Edit" },
				{ kind: "assistant", text: "Done" },
			],
		}),
	);
	await settle();
	expect(node("cards").byClass("peek-drawer")).toHaveLength(0);

	node("cards").byClass("peek-btn")[0]?.click();
	await settle();
	expect(gets).toContain("/api/sessions/A/peek");
	const drawers = node("cards").byClass("peek-drawer");
	expect(drawers).toHaveLength(1);
	const drawerText = drawers[0]?.textContent ?? "";
	expect(drawerText).toContain("feat/mon-1");
	expect(drawerText).toContain("+15 / -4 across 2 files");
	expect(drawerText).toContain(
		"https://gitlab.com/example/delivery/-/merge_requests/10",
	);
	expect(drawerText).toContain("Approve schema change?");
	expect(drawerText).toContain("Implement peek drawer");
	expect(drawerText).toContain("Tool: Edit");
	expect(drawerText).toContain("Done");

	// Toggle closed
	node("cards").byClass("peek-btn")[0]?.click();
	expect(node("cards").byClass("peek-drawer")).toHaveLength(0);
});

test("peek drawer and open banner render hostile strings strictly as text without HTML-injecting APIs", async () => {
	const evil = '<script>alert("xss")</script>';
	const { node, script } = boot(
		[session("A", true)],
		() => ({ id: "A", ok: false, message: evil }),
		{},
		() => ({
			sessionId: "A",
			provider: "delivery",
			runtime: "local",
			status: "active",
			branch: evil,
			pendingQuestion: evil,
			events: [{ kind: "assistant", text: evil }],
		}),
	);
	await settle();
	node("cards").byClass("peek-btn")[0]?.click();
	await settle();
	expect(node("cards").byClass("peek-drawer")[0]?.textContent).toContain(evil);
	node("cards").byClass("open-btn")[0]?.click();
	await settle();
	expect(node("result-banner").textContent).toContain(evil);
	for (const banned of [
		"innerHTML",
		"outerHTML",
		"insertAdjacentHTML",
		"document.write",
	]) {
		expect(script).not.toContain(banned);
	}
});

function bootMissionControl(options: {
	csrfToken?: string;
	sessions?: AgentSession[];
	runsSnapshots?: unknown[];
	digest?: unknown;
	onPost?: (post: Posted) => { ok?: boolean; status?: number; body: unknown };
	notificationPermission?: "default" | "granted" | "denied";
}) {
	const csrfToken = options.csrfToken ?? "a".repeat(64);
	const html = renderMonitorHtml(csrfToken);
	const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
	const nodes = new Map<string, FakeNode>();
	for (const match of html.matchAll(/id="([^"]+)"/g)) {
		const id = match[1] as string;
		const n = new FakeNode("div");
		if (id === "notify-pauses") n.checked = false;
		nodes.set(id, n);
	}
	nodes.get("filter-provider")?.appendChild(new FakeNode("option"));
	const posts: Posted[] = [];
	const notifications: { title: string; options?: unknown }[] = [];
	let runsPollIndex = 0;

	class FakeNotification {
		static permission = options.notificationPermission ?? "granted";
		static async requestPermission() {
			return FakeNotification.permission;
		}
		constructor(title: string, opts?: unknown) {
			notifications.push({ title, options: opts });
		}
	}

	const document = {
		getElementById: (id: string) => nodes.get(id),
		createElement: (tag: string) => new FakeNode(tag),
		createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
	};
	const sessions = options.sessions ?? [];
	const fakeFetch = async (url: string, init?: RequestInit) => {
		if (init?.method === "POST") {
			const post: Posted = {
				url,
				body: JSON.parse(String(init.body)),
				headers: init.headers as Record<string, string>,
			};
			posts.push(post);
			const result = options.onPost?.(post) ?? {
				ok: true,
				status: 200,
				body: { ok: true, generation: 5 },
			};
			return {
				ok: result.ok ?? true,
				status: result.status ?? 200,
				json: async () => result.body,
			};
		}
		if (url.startsWith("/api/runs")) {
			const list = options.runsSnapshots ?? [
				{
					generatedAt: "2026-10-29T12:00:00.000Z",
					stateRoot: "/tmp/.delivery",
					runs: [],
					unreadable: [],
					summary: {
						totalRuns: 0,
						activeRuns: 0,
						waitingRuns: 0,
						pausedRuns: 0,
						completedRuns: 0,
						pendingInboxCount: 0,
					},
				},
			];
			const snap = list[Math.min(runsPollIndex, list.length - 1)];
			runsPollIndex += 1;
			return { ok: true, status: 200, json: async () => snap };
		}
		if (url.startsWith("/api/digest")) {
			return {
				ok: true,
				status: 200,
				json: async () =>
					options.digest ?? {
						generatedAt: "2026-10-29T12:00:00.000Z",
						runsAnalyzed: 0,
						totalPapercuts: 0,
						clusters: [],
						stageHotspots: [],
						spendSummaries: [],
						costTrends: {
							measuredRuns: 0,
							unmeasuredRuns: 0,
							averages: {},
							trends: [],
						},
						seedCommands: [],
						summary: ["No runs recorded yet."],
						warnings: [],
					},
			};
		}
		return {
			ok: true,
			status: 200,
			json: async () => ({
				generatedAt: "2026-10-29T12:00:00.000Z",
				providers: [
					{
						provider: "delivery",
						mode: "available",
						sessionCount: sessions.length,
					},
				],
				sessions,
			}),
		};
	};

	new Function(
		"document",
		"fetch",
		"Notification",
		"setInterval",
		"clearInterval",
		script,
	)(
		document,
		fakeFetch,
		FakeNotification,
		() => 1,
		() => undefined,
	);

	return {
		node: (id: string) => nodes.get(id) as FakeNode,
		posts,
		notifications,
		html,
		script,
	};
}

test("Mission Control tabs render Runs & Inbox DAG, budget gauge, verdict drawer, typed CAS approval with CSRF, and Digest", async () => {
	const csrfToken = "b".repeat(64);
	const hostile = '<img src=x onerror="alert(1)">';
	const runsSnapshot = {
		generatedAt: "2026-10-29T12:00:00.000Z",
		stateRoot: "/tmp/.delivery",
		runs: [
			{
				runId: "run-mc",
				file: "run-mc.md",
				title: "Wave 1 Delivery",
				created: "2026-10-29T10:00:00Z",
				generation: 4,
				level: "max",
				continuousDelivery: true,
				status: "waiting",
				pauseReason: "[waiting: red-zone abc-1-auth]",
				tickets: [
					{
						key: "ABC-1",
						title: "Auth core",
						stage: "execute",
						mr: "!12",
						blockedBy: [],
						status: "[waiting: red-zone abc-1-auth]",
						wave: 0,
						change: "abc-1-auth",
						holdoutVerdict: {
							satisfied: "changes_requested",
							specFaithful: true,
							testsMeaningful: true,
							codeMatchesSpec: false,
							readyForMain: false,
							findings: [`Finding ${hostile}`],
							shouldEscalate: false,
							summary: `Summary ${hostile}`,
						},
						diffExcerpt: {
							text: `+const safe = "${hostile}";`,
							truncated: false,
							totalChars: 30,
						},
					},
					{
						key: "ABC-2",
						title: "Follow-up",
						stage: "draft",
						mr: null,
						blockedBy: ["ABC-1"],
						status: "[pending]",
						wave: 1,
						change: null,
						holdoutVerdict: null,
						diffExcerpt: null,
					},
				],
				waves: [
					{ wave: 0, keys: ["ABC-1"], status: "waiting" },
					{ wave: 1, keys: ["ABC-2"], status: "pending" },
				],
				budget: {
					spent: 60,
					ceiling: 100,
					limit: 100,
					unit: "tokens",
					source: "host-tokens",
					softFraction: 0.5,
					softArmed: true,
					generation: 2,
					percent: 60,
					unmeasuredDispatches: 0,
					dispatchesByTier: { standard: 2, frontier: 1, lens: 0 },
					paused: false,
				},
				inboxItems: [
					{
						id: "red-zone:abc-1-auth",
						kind: "red-zone",
						targetId: "abc-1-auth",
						requiredPhrase: "red-zone abc-1-auth",
						summary: "Touches auth middleware",
						key: "ABC-1",
					},
				],
			},
		],
		unreadable: [],
		summary: {
			totalRuns: 1,
			activeRuns: 0,
			waitingRuns: 1,
			pausedRuns: 0,
			completedRuns: 0,
			pendingInboxCount: 1,
		},
	};

	const digestPayload = {
		generatedAt: "2026-10-29T12:00:00.000Z",
		runsAnalyzed: 3,
		totalPapercuts: 3,
		clusters: [
			{
				scriptOrSkill: "execute",
				count: 2,
				severities: { friction: 1, bug: 1, docs: 0 },
				affectedRuns: ["r1", "r2"],
				ids: ["pc-1", "pc-2"],
				samples: [
					{
						id: "pc-1",
						runId: "r1",
						stage: "execute",
						expected: "pass",
						actual: "retry",
						suggestedFix: "clear cache",
						severity: "friction",
					},
				],
				seedCommand: "/delivery improve all",
			},
		],
		stageHotspots: [
			{
				stage: "execute",
				dispatches: 6,
				failed: 1,
				stopped: 0,
				greenGateAttempts: 4,
				reviewRounds: 0,
				voidedVerdicts: 0,
			},
		],
		spendSummaries: [
			{
				runId: "r1",
				spent: 12,
				ceiling: 50,
				unit: "dispatches",
				source: "dispatch-estimate",
				unmeasuredDispatches: 0,
				entriesCount: 4,
			},
		],
		costTrends: {
			measuredRuns: 0,
			unmeasuredRuns: 3,
			averages: {
				reviewRounds: { value: 1, runs: 3 },
				greenGateRepairs: { value: 1.5, runs: 3 },
				papercuts: { value: 1, runs: 3 },
				tokens: { value: null, runs: 0 },
				costUsd: { value: null, runs: 0 },
			},
			trends: [],
		},
		seedCommands: ["/delivery improve all"],
		summary: ["3 runs read; 0 of 3 runs recorded token counts."],
		warnings: [],
	};

	const { node, posts } = bootMissionControl({
		csrfToken,
		runsSnapshots: [runsSnapshot],
		digest: digestPayload,
		onPost: () => ({
			ok: true,
			status: 200,
			body: {
				ok: true,
				generation: 5,
				line: "- 2026-10-29T12:00:00Z red-zone abc-1-auth",
			},
		}),
	});
	await settle();

	// Switch to Runs & Inbox tab
	node("tab-runs").click();
	await settle();

	expect(node("panel-sessions").hidden).toBe(true);
	expect(node("panel-runs").hidden).toBe(false);
	expect(node("panel-digest").hidden).toBe(true);

	const runsText = node("runs-list").textContent;
	expect(runsText).toContain("run-mc");
	expect(runsText).toContain("ABC-1");
	expect(runsText).toContain("ABC-2");
	expect(runsText).toContain("60 / 100 tokens");
	expect(runsText).toContain("red-zone abc-1-auth");
	expect(node("runs-list").find((n) => n.tag === "svg").length).toBeGreaterThan(
		0,
	);

	// Open read-only holdout verdict/diff inspector drawer
	const inspectBtn = node("runs-list").byClass("inspect-btn")[0];
	expect(inspectBtn).toBeDefined();
	inspectBtn?.click();
	expect(node("verdict-drawer").hidden).toBe(false);
	expect(node("verdict-drawer").textContent).toContain(hostile);

	// Approval input must NOT be pre-filled with canned words
	const wordsInput = node("runs-list").byClass("approval-words")[0];
	expect(wordsInput).toBeDefined();
	if (!wordsInput) throw new Error("expected approval-words input");
	expect(wordsInput.value).toBe("");
	wordsInput.value = "Reviewed auth scope; red-zone abc-1-auth";
	const submitBtn = node("runs-list").byClass("approval-submit")[0];
	expect(submitBtn).toBeDefined();
	submitBtn?.click();
	await settle();

	expect(posts).toHaveLength(1);
	expect(posts[0]?.url).toBe("/api/runs/run-mc/approve");
	expect(posts[0]?.headers["X-Delivery-CSRF"]).toBe(csrfToken);
	expect(posts[0]?.body).toMatchObject({
		kind: "red-zone",
		expectedGeneration: 4,
		targetId: "abc-1-auth",
		operatorWords: "Reviewed auth scope; red-zone abc-1-auth",
	});

	// Switch to Digest tab
	node("tab-digest").click();
	await settle();
	expect(node("panel-digest").hidden).toBe(false);
	const digestText = node("digest-view").textContent;
	expect(digestText).toContain("execute");
	expect(digestText).toContain("/delivery improve all");
	expect(digestText).toContain("not measured");
});

test("opt-in pause notifications fire only when enabled and a run transitions into waiting or paused", async () => {
	const activeRunItem = {
		runId: "run-watch",
		file: "run-watch.md",
		title: "Watch Run",
		created: "2026-10-29T10:00:00Z",
		generation: 1,
		level: "standard",
		continuousDelivery: false,
		status: "active",
		pauseReason: null,
		tickets: [],
		waves: [],
		budget: null,
		inboxItems: [],
	};
	const activeRun = {
		generatedAt: "2026-10-29T12:00:00.000Z",
		stateRoot: "/tmp/.delivery",
		runs: [activeRunItem],
		unreadable: [],
		summary: {
			totalRuns: 1,
			activeRuns: 1,
			waitingRuns: 0,
			pausedRuns: 0,
			completedRuns: 0,
			pendingInboxCount: 0,
		},
	};
	const pausedRun = {
		...activeRun,
		runs: [
			{
				...activeRunItem,
				status: "paused",
				pauseReason: "[paused: budget]",
				inboxItems: [
					{
						id: "budget-raise:run-watch",
						kind: "budget-raise",
						targetId: "run-watch",
						requiredPhrase: "raise budget ceiling",
						summary: "Budget paused",
					},
				],
			},
		],
		summary: {
			...activeRun.summary,
			activeRuns: 0,
			pausedRuns: 1,
			pendingInboxCount: 1,
		},
	};

	const { node, notifications } = bootMissionControl({
		runsSnapshots: [activeRun, pausedRun],
		notificationPermission: "granted",
	});
	await settle();
	expect(notifications).toHaveLength(0);

	// Opt in to pause notifications
	const toggle = node("notify-pauses");
	toggle.checked = true;
	for (const fn of toggle.listeners.change ?? []) fn({ target: toggle });

	// Trigger refresh -> run transitions from active to paused
	node("refresh").click();
	await settle();

	expect(notifications).toHaveLength(1);
	expect(notifications[0]?.title).toContain("run-watch");
});
