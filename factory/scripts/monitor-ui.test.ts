import { expect, test } from "bun:test";
import type { CollisionReport } from "./monitor-collisions";
import type { TimelineReport } from "./monitor-timeline";
import type { AgentSession } from "./monitor-types";
import { formatCompactTokens, renderMonitorHtml } from "./monitor-ui";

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
	style: Record<string, string> = {};
	attributes: Record<string, string> = {};
	constructor(public tag: string) {}
	setAttribute(name: string, value: string) {
		this.attributes[name] = value;
		if (name === "title") this.title = value;
	}
	getAttribute(name: string): string | null {
		return Object.prototype.hasOwnProperty.call(this.attributes, name)
			? (this.attributes[name] ?? null)
			: null;
	}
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
	sessions: (AgentSession & { cost?: unknown })[],
	killResult?: (post: Posted) => unknown,
	filters: Record<string, string> = {},
	extraOrPeek?:
		| ((url: string) => unknown)
		| {
				collisions?: CollisionReport;
				timelines?: Partial<Record<"24h" | "7d", TimelineReport>>;
				monthlyTokens?: unknown;
				costSummary?: unknown;
				guardrails?: unknown;
				guardrailsConfig?: unknown;
				providers?: Array<{
					provider: string;
					mode: string;
					sessionCount: number;
					message?: string;
				}>;
				filterByProvider?: boolean;
				peekResult?: (url: string) => unknown;
		  },
) {
	const extra = typeof extraOrPeek === "function" ? {} : (extraOrPeek ?? {});
	const extras = extra;
	const peekResult =
		typeof extraOrPeek === "function" ? extraOrPeek : extraOrPeek?.peekResult;
	const html = renderMonitorHtml();
	const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
	const nodes = new Map<string, FakeNode>();
	for (const match of html.matchAll(/id="([^"]+)"/g)) {
		const id = match[1] as string;
		const node = new FakeNode("div");
		if (id === "collision-radar" || id === "timeline-panel") {
			node.hidden = true;
		}
		nodes.set(id, node);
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
	const providers = extra.providers ?? [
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
				json: async () => killResult?.(post) ?? post.body,
			};
		}
		if (url === "/api/guardrails") {
			return {
				ok: true,
				status: 200,
				json: async () =>
					extra.guardrailsConfig ?? {
						enabled: false,
						maxStalledMinutes: 15,
						autoStopSpinning: false,
						monthlyUsdAlertThreshold: 100,
						maxActiveCap: 10,
					},
			};
		}
		gets.push(url);
		if (url.startsWith("/api/collisions")) {
			return {
				ok: true,
				status: 200,
				json: async () =>
					extras.collisions ?? {
						generatedAt: "2026-10-29T12:00:00.000Z",
						collisions: [],
						warnings: [],
					},
			};
		}
		if (url.startsWith("/api/timeline")) {
			const win = url.includes("window=7d") ? "7d" : "24h";
			return {
				ok: true,
				status: 200,
				json: async () =>
					extras.timelines?.[win] ?? {
						generatedAt: "2026-10-29T12:00:00.000Z",
						window: win,
						windowHours: win === "7d" ? 168 : 24,
						windowStart: "2026-10-28T12:00:00.000Z",
						windowEnd: "2026-10-29T12:00:00.000Z",
						totalActiveMs: 0,
						totalHumanWaitMs: 0,
						longestWaitSession: null,
						sessions: [],
					},
			};
		}
		if (/^\/api\/sessions\/[^/]+\/peek$/.test(url)) {
			return {
				ok: true,
				status: 200,
				json: async () => peekResult?.(url) ?? {},
			};
		}
		const responseSessions = (() => {
			if (!extra.filterByProvider) return sessions;
			const parsed = new URL(url, "http://127.0.0.1");
			const prov = parsed.searchParams.get("provider");
			return prov ? sessions.filter((s) => s.provider === prov) : sessions;
		})();
		return {
			ok: true,
			status: 200,
			json: async () => ({
				generatedAt: "2026-10-29T12:00:00.000Z",
				providers,
				sessions: responseSessions,
				...(extra.monthlyTokens === undefined
					? {}
					: { monthlyTokens: extra.monthlyTokens }),
				...(extra.costSummary === undefined
					? {}
					: { costSummary: extra.costSummary }),
				...(extra.guardrails === undefined
					? {}
					: { guardrails: extra.guardrails }),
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

test("Collision Radar banner stays hidden when zero collisions and renders colliding paths, repo, and sessions when present", async () => {
	const clean = boot([session("A", false)]);
	await settle();
	expect(clean.node("collision-radar").hidden).toBe(true);
	expect(clean.node("collision-radar").children).toHaveLength(0);

	const hostilePath = '<script>alert("xss")</script>/monitor-ui.ts';
	const colliding = boot(
		[session("A", false)],
		undefined,
		{},
		{
			collisions: {
				generatedAt: "2026-10-29T12:00:00.000Z",
				collisions: [
					{
						repo: "delivery",
						path: hostilePath,
						severity: "high",
						sessions: [
							{
								id: "delivery:r1:MON-4A",
								provider: "delivery",
								task: "Radar banner",
								branch: "feat/mon-4a",
							},
							{
								id: "claude:c2",
								provider: "claude-code",
								task: "Timeline view",
								branch: "feat/mon-4b",
							},
						],
					},
				],
				warnings: [],
			},
		},
	);
	await settle();
	const radar = colliding.node("collision-radar");
	expect(radar.hidden).toBe(false);
	expect(radar.textContent).toContain("Collision Radar");
	expect(radar.textContent).toContain("delivery");
	expect(radar.textContent).toContain(hostilePath);
	expect(radar.byClass("collision-session")).toHaveLength(2);
	expect(radar.textContent).toContain("delivery:r1:MON-4A");
	expect(radar.textContent).toContain("claude:c2");
});

test("Cards/Timeline view toggle renders Gantt bars, human-wait summary pill, and switches between 24h and 7d windows", async () => {
	const timeline24h: TimelineReport = {
		generatedAt: "2026-10-29T12:00:00.000Z",
		window: "24h",
		windowHours: 24,
		windowStart: "2026-10-28T12:00:00.000Z",
		windowEnd: "2026-10-29T12:00:00.000Z",
		totalActiveMs: 3_600_000,
		totalHumanWaitMs: 5_400_000,
		longestWaitSession: {
			id: "delivery:r1:W-1",
			provider: "delivery",
			task: "Wait task",
			waitMs: 5_400_000,
		},
		sessions: [
			{
				id: "delivery:r1:W-1",
				provider: "delivery",
				runtime: "local",
				task: "Wait task",
				currentState: "needs_input",
				activeMs: 3_600_000,
				humanWaitMs: 5_400_000,
				intervals: [
					{
						state: "active",
						start: "2026-10-29T09:00:00.000Z",
						end: "2026-10-29T10:00:00.000Z",
						durationMs: 3_600_000,
					},
					{
						state: "needs_input",
						start: "2026-10-29T10:00:00.000Z",
						end: "2026-10-29T11:30:00.000Z",
						durationMs: 5_400_000,
					},
					{
						state: "finished",
						start: "2026-10-29T11:30:00.000Z",
						end: "2026-10-29T12:00:00.000Z",
						durationMs: 1_800_000,
					},
				],
			},
		],
	};
	const timeline7d: TimelineReport = {
		...timeline24h,
		window: "7d",
		windowHours: 168,
		windowStart: "2026-10-22T12:00:00.000Z",
		totalHumanWaitMs: 10_800_000,
	};

	const ui = boot(
		[session("A", false)],
		undefined,
		{},
		{
			timelines: { "24h": timeline24h, "7d": timeline7d },
		},
	);
	await settle();

	expect(ui.node("cards").hidden).toBe(false);
	expect(ui.node("timeline-panel").hidden).toBe(true);

	ui.node("view-timeline").click();
	await settle();
	expect(ui.node("cards").hidden).toBe(true);
	expect(ui.node("timeline-panel").hidden).toBe(false);
	expect(ui.gets).toContain("/api/timeline?window=24h");
	expect(ui.node("timeline-summary").textContent).toContain(
		"Human wait: 1h 30m",
	);
	expect(ui.node("timeline-rows").byClass("state-active")).toHaveLength(1);
	expect(ui.node("timeline-rows").byClass("state-wait")).toHaveLength(1);
	expect(ui.node("timeline-rows").byClass("state-finished")).toHaveLength(1);

	ui.node("timeline-7d").click();
	await settle();
	expect(ui.gets).toContain("/api/timeline?window=7d");
	expect(ui.node("timeline-summary").textContent).toContain(
		"Human wait: 3h 0m",
	);

	ui.node("view-cards").click();
	expect(ui.node("cards").hidden).toBe(false);
	expect(ui.node("timeline-panel").hidden).toBe(true);
});

test("Timeline view renders evenly spaced time-axis ticks and plain-text segment tooltips for 24h and 7d windows", async () => {
	const formatExpectedTs = (iso: string) => {
		const months = [
			"Jan",
			"Feb",
			"Mar",
			"Apr",
			"May",
			"Jun",
			"Jul",
			"Aug",
			"Sep",
			"Oct",
			"Nov",
			"Dec",
		];
		const d = new Date(Date.parse(iso));
		const hh = String(d.getHours()).padStart(2, "0");
		const mm = String(d.getMinutes()).padStart(2, "0");
		return `${months[d.getMonth()]} ${d.getDate()} ${hh}:${mm}`;
	};
	const formatExpectedHm = (ms: number) => {
		const d = new Date(ms);
		const hh = String(d.getHours()).padStart(2, "0");
		const mm = String(d.getMinutes()).padStart(2, "0");
		return `${hh}:${mm}`;
	};

	const timeline24h: TimelineReport = {
		generatedAt: "2026-10-29T12:00:00.000Z",
		window: "24h",
		windowHours: 24,
		windowStart: "2026-10-28T12:00:00.000Z",
		windowEnd: "2026-10-29T12:00:00.000Z",
		totalActiveMs: 3_600_000,
		totalHumanWaitMs: 7_200_000,
		longestWaitSession: {
			id: "delivery:r1:W-1",
			provider: "delivery",
			task: "Wait task",
			waitMs: 5_400_000,
		},
		sessions: [
			{
				id: "delivery:r1:W-1",
				provider: "delivery",
				runtime: "local",
				task: "Wait task",
				currentState: "needs_input",
				activeMs: 3_600_000,
				humanWaitMs: 5_400_000,
				intervals: [
					{
						state: "active",
						start: "2026-10-29T09:00:00.000Z",
						end: "2026-10-29T10:00:00.000Z",
						durationMs: 3_600_000,
					},
					{
						state: "needs_input",
						start: "2026-10-29T10:00:00.000Z",
						end: "2026-10-29T11:30:00.000Z",
						durationMs: 5_400_000,
					},
					{
						state: "finished",
						start: "2026-10-29T11:30:00.000Z",
						end: "2026-10-29T12:00:00.000Z",
						durationMs: 1_800_000,
					},
				],
			},
			{
				id: "cursor-ide:chat-2",
				provider: "cursor-ide",
				runtime: "ide",
				task: "Idle and unviewed chat",
				currentState: "idle",
				activeMs: 0,
				humanWaitMs: 1_800_000,
				intervals: [
					{
						state: "idle",
						start: "2026-10-29T08:00:00.000Z",
						end: "2026-10-29T09:00:00.000Z",
						durationMs: 3_600_000,
					},
					{
						state: "finished_unviewed",
						start: "2026-10-29T09:00:00.000Z",
						end: "2026-10-29T09:30:00.000Z",
						durationMs: 1_800_000,
					},
				],
			},
		],
	};
	const timeline7d: TimelineReport = {
		...timeline24h,
		window: "7d",
		windowHours: 168,
		windowStart: "2026-10-22T12:00:00.000Z",
	};

	const ui = boot(
		[session("A", false)],
		undefined,
		{},
		{ timelines: { "24h": timeline24h, "7d": timeline7d } },
	);
	await settle();

	ui.node("view-timeline").click();
	await settle();

	const rows = ui.node("timeline-rows");
	expect(rows.byClass("timeline-axis-row")).toHaveLength(1);
	expect(rows.byClass("timeline-axis")).toHaveLength(1);
	const ticks24h = rows.byClass("timeline-tick");
	expect(ticks24h).toHaveLength(5);
	expect(ticks24h.map((t) => t.style.left)).toEqual([
		"0.00%",
		"25.00%",
		"50.00%",
		"75.00%",
		"100.00%",
	]);
	const winStart24 = Date.parse(timeline24h.windowStart);
	const winEnd24 = Date.parse(timeline24h.windowEnd);
	expect(ticks24h[0]?.textContent).toBe(
		formatExpectedTs(timeline24h.windowStart),
	);
	expect(ticks24h[2]?.textContent).toBe(
		formatExpectedHm(winStart24 + (winEnd24 - winStart24) * 0.5),
	);
	expect(ticks24h[4]?.textContent).toBe(
		formatExpectedTs(timeline24h.windowEnd),
	);

	// Idle renders as state-idle rather than human-wait state-wait
	expect(rows.byClass("state-active")).toHaveLength(1);
	expect(rows.byClass("state-wait")).toHaveLength(2);
	expect(rows.byClass("state-idle")).toHaveLength(1);
	expect(rows.byClass("state-finished")).toHaveLength(1);

	const bars = rows.byClass("timeline-bar");
	expect(bars).toHaveLength(5);

	const activeBar = rows.byClass("state-active")[0];
	expect(activeBar?.title).toBe(
		`Active: ${formatExpectedTs("2026-10-29T09:00:00.000Z")} - ${formatExpectedTs("2026-10-29T10:00:00.000Z")} (1h 0m)`,
	);
	expect(activeBar?.getAttribute("title")).toBe(activeBar?.title ?? null);

	const waitBars = rows.byClass("state-wait");
	expect(waitBars[0]?.title).toBe(
		`Needs input: ${formatExpectedTs("2026-10-29T10:00:00.000Z")} - ${formatExpectedTs("2026-10-29T11:30:00.000Z")} (1h 30m)`,
	);
	expect(waitBars[1]?.title).toBe(
		`Finished (unviewed): ${formatExpectedTs("2026-10-29T09:00:00.000Z")} - ${formatExpectedTs("2026-10-29T09:30:00.000Z")} (30m 0s)`,
	);

	const idleBar = rows.byClass("state-idle")[0];
	expect(idleBar?.title).toBe(
		`Idle: ${formatExpectedTs("2026-10-29T08:00:00.000Z")} - ${formatExpectedTs("2026-10-29T09:00:00.000Z")} (1h 0m)`,
	);

	const finishedBar = rows.byClass("state-finished")[0];
	expect(finishedBar?.title).toBe(
		`Finished: ${formatExpectedTs("2026-10-29T11:30:00.000Z")} - ${formatExpectedTs("2026-10-29T12:00:00.000Z")} (30m 0s)`,
	);

	// Switching to 7d updates ticks with date+time labels across the 7d range
	ui.node("timeline-7d").click();
	await settle();
	const ticks7d = rows.byClass("timeline-tick");
	expect(ticks7d).toHaveLength(5);
	const winStart7d = Date.parse(timeline7d.windowStart);
	const winEnd7d = Date.parse(timeline7d.windowEnd);
	expect(ticks7d[0]?.textContent).toBe(
		formatExpectedTs(timeline7d.windowStart),
	);
	expect(ticks7d[2]?.textContent).toBe(
		formatExpectedTs(
			new Date(winStart7d + (winEnd7d - winStart7d) * 0.5).toISOString(),
		),
	);
	expect(ticks7d[4]?.textContent).toBe(formatExpectedTs(timeline7d.windowEnd));

	// Empty timeline shows empty notice and zero axis ticks
	const emptyUi = boot([session("A", false)]);
	await settle();
	emptyUi.node("view-timeline").click();
	await settle();
	expect(emptyUi.node("timeline-rows").byClass("timeline-tick")).toHaveLength(
		0,
	);
	expect(emptyUi.node("timeline-rows").textContent).toContain(
		"No timeline activity in the selected window.",
	);
});

test("Timeline view keeps hostile session text and tooltips strictly plain text without HTML-injecting APIs", async () => {
	const hostileTask = '<script>alert("xss")</script><img src=x onerror=1>';
	const hostileState = '"><svg onload=alert(1)>' as unknown as "active";
	const hostileReport: TimelineReport = {
		generatedAt: "2026-10-29T12:00:00.000Z",
		window: "24h",
		windowHours: 24,
		windowStart: "2026-10-28T12:00:00.000Z",
		windowEnd: "2026-10-29T12:00:00.000Z",
		totalActiveMs: 0,
		totalHumanWaitMs: 600_000,
		longestWaitSession: {
			id: "hostile:1",
			provider: "delivery",
			task: hostileTask,
			waitMs: 600_000,
		},
		sessions: [
			{
				id: "hostile:1",
				provider: "delivery",
				runtime: "local",
				task: hostileTask,
				currentState: "needs_input",
				activeMs: 0,
				humanWaitMs: 600_000,
				intervals: [
					{
						state: hostileState,
						start: "2026-10-29T11:50:00.000Z",
						end: "2026-10-29T12:00:00.000Z",
						durationMs: 600_000,
					},
				],
			},
		],
	};

	const ui = boot(
		[session("A", false)],
		undefined,
		{},
		{ timelines: { "24h": hostileReport } },
	);
	await settle();

	ui.node("view-timeline").click();
	await settle();

	const rows = ui.node("timeline-rows");
	expect(rows.textContent).toContain(hostileTask);
	const bar = rows.byClass("timeline-bar")[0];
	expect(bar?.title).toContain(hostileState);
	expect(bar?.getAttribute("title")).toBe(bar?.title ?? null);
	for (const forbidden of [
		"innerHTML",
		"outerHTML",
		"insertAdjacentHTML",
		"document.write",
	]) {
		expect(ui.script).not.toContain(forbidden);
	}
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
	onPost?: (post: Posted) => {
		ok?: boolean;
		status?: number;
		body?: unknown;
		jsonError?: Error;
	};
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
				json: async () => {
					if (result.jsonError) throw result.jsonError;
					return result.body;
				},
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

test("Runs & Inbox renders multi-wave parallel tickets in a responsive grid without duplicates and preserves DAG, metadata, and fallback ungrouped tickets", async () => {
	const runsSnapshot = {
		generatedAt: "2026-10-29T12:00:00.000Z",
		stateRoot: "/tmp/.delivery",
		runs: [
			{
				runId: "run-waves",
				file: "run-waves.md",
				title: "Parallel Waves",
				targetRepo: "https://gitlab.com/Sheikh.Ahmed1/delivery",
				created: "2026-10-29T10:00:00Z",
				generation: 2,
				level: "max",
				continuousDelivery: false,
				status: "active",
				pauseReason: null,
				tickets: [
					{
						key: "W-1",
						title: "Wave 0 Alpha",
						stage: "execute",
						mr: "!101",
						blockedBy: [],
						status: "[merged]",
						wave: 0,
						change: "w-1-alpha",
						holdoutVerdict: {
							satisfied: "yes",
							specFaithful: true,
							testsMeaningful: true,
							codeMatchesSpec: true,
							readyForMain: true,
							findings: [],
							shouldEscalate: false,
							summary: "All checks passed",
						},
						diffExcerpt: null,
					},
					{
						key: "W-2",
						title: "Wave 0 Beta",
						stage: "review",
						mr: "!102",
						blockedBy: [],
						status: "[active]",
						wave: 0,
						change: "w-2-beta",
						holdoutVerdict: null,
						diffExcerpt: null,
					},
					{
						key: "W-3",
						title: "Wave 0 Gamma",
						stage: "draft",
						mr: null,
						blockedBy: [],
						status: "[pending]",
						wave: 0,
						change: null,
						holdoutVerdict: null,
						diffExcerpt: null,
					},
					{
						key: "W-4",
						title: "Wave 1 Dependent",
						stage: "draft",
						mr: null,
						blockedBy: ["W-1", "W-2"],
						status: "[pending]",
						wave: 1,
						change: null,
						holdoutVerdict: null,
						diffExcerpt: null,
					},
					{
						key: "W-5",
						title: "Fallback Ungrouped Ticket",
						stage: "execute",
						mr: "!105",
						blockedBy: [],
						status: "[active]",
						wave: 2,
						change: null,
						holdoutVerdict: null,
						diffExcerpt: null,
					},
				],
				waves: [
					{ wave: 0, keys: ["W-1", "W-2", "W-3"], status: "active" },
					{ wave: 1, keys: ["W-4"], status: "pending" },
				],
				budget: null,
				inboxItems: [],
			},
		],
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

	const { node, html } = bootMissionControl({ runsSnapshots: [runsSnapshot] });
	await settle();
	node("tab-runs").click();
	await settle();

	// Responsive multi-column grid CSS is present
	expect(html).toContain(".wave-ticket-grid{");
	expect(html).toContain("display:grid");
	expect(html).toContain("grid-template-columns:repeat(auto-fill,minmax(");

	const runsList = node("runs-list");
	// DAG SVG remains intact
	expect(runsList.byClass("dag-wrap")).toHaveLength(1);
	expect(runsList.find((n) => n.tag === "svg")).toHaveLength(1);

	// No redundant flat vertical ticket list
	expect(runsList.byClass("ticket-list")).toHaveLength(0);
	expect(runsList.byClass("ticket-row")).toHaveLength(0);

	// Three wave sections: Wave 0, Wave 1, plus Wave 2 fallback for W-5
	const waveSections = runsList.byClass("wave-section");
	expect(waveSections).toHaveLength(3);
	expect(waveSections[0]?.textContent).toContain("Wave 0");
	expect(waveSections[0]?.byClass("wave-ticket-grid")).toHaveLength(1);
	expect(waveSections[0]?.byClass("wave-ticket-card")).toHaveLength(3);

	expect(waveSections[1]?.textContent).toContain("Wave 1");
	expect(waveSections[1]?.byClass("wave-ticket-grid")).toHaveLength(1);
	expect(waveSections[1]?.byClass("wave-ticket-card")).toHaveLength(1);

	expect(waveSections[2]?.textContent).toContain("Wave 2");
	expect(waveSections[2]?.byClass("wave-ticket-card")).toHaveLength(1);
	expect(waveSections[2]?.textContent).toContain("W-5");

	// Every ticket appears exactly ONCE in the wave ticket cards
	const allCards = runsList.byClass("wave-ticket-card");
	expect(allCards).toHaveLength(5);
	const cardKeys = allCards.map(
		(c) => c.byClass("wave-ticket-top")[0]?.children[0]?.textContent,
	);
	expect(cardKeys).toEqual(["W-1", "W-2", "W-3", "W-4", "W-5"]);

	// Per-ticket metadata (key, title, stage, status, mr, blockedBy, inspect button) is preserved
	const w1Card = allCards.find((c) => c.textContent.includes("W-1"));
	expect(w1Card?.textContent).toContain("Wave 0 Alpha");
	expect(w1Card?.textContent).toContain("execute");
	expect(w1Card?.textContent).toContain("[merged]");
	expect(w1Card?.textContent).toContain("!101");
	const inspectBtn = w1Card?.byClass("inspect-btn")[0];
	expect(inspectBtn).toBeDefined();
	inspectBtn?.click();
	expect(node("verdict-drawer").hidden).toBe(false);
	expect(node("verdict-drawer").textContent).toContain("All checks passed");

	const w4Card = allCards.find((c) => c.textContent.includes("W-4"));
	expect(w4Card?.textContent).toContain("Wave 1 Dependent");
	expect(w4Card?.textContent).toContain("blocked by: W-1, W-2");
});

test("Runs & Inbox renders validated HTTPS GitLab and GitHub MR/PR links on tickets and inbox items with target=_blank and rel=noopener noreferrer", async () => {
	const runsSnapshot = {
		generatedAt: "2026-10-29T12:00:00.000Z",
		stateRoot: "/tmp/.delivery",
		runs: [
			{
				runId: "run-gitlab",
				file: "run-gitlab.md",
				title: "GitLab Run",
				targetRepo: "https://gitlab.com/Sheikh.Ahmed1/delivery.git/",
				created: "2026-10-29T10:00:00Z",
				generation: 1,
				level: "standard",
				continuousDelivery: false,
				status: "waiting",
				pauseReason: null,
				tickets: [
					{
						key: "GL-1",
						title: "GitLab MR",
						stage: "review",
						mr: "!123",
						blockedBy: [],
						status: "[waiting: needs-validation]",
						wave: 0,
						change: null,
						holdoutVerdict: null,
						diffExcerpt: null,
					},
				],
				waves: [{ wave: 0, keys: ["GL-1"], status: "waiting" }],
				budget: null,
				inboxItems: [
					{
						id: "needs-validation:NV-11112222",
						kind: "needs-validation",
						targetId: "NV-11112222",
						mr: "123",
						requiredPhrase: "acknowledged needs-validation NV-11112222",
						summary: "Check GitLab MR",
					},
				],
			},
			{
				runId: "run-gitlab-self",
				file: "run-gitlab-self.md",
				title: "Self-hosted GitLab Subgroup",
				targetRepo: "https://gitlab.corp.internal/group/sub/service",
				created: "2026-10-29T10:00:00Z",
				generation: 1,
				level: null,
				continuousDelivery: false,
				status: "active",
				pauseReason: null,
				tickets: [
					{
						key: "GLS-1",
						title: "Subgroup MR",
						stage: "review",
						mr: "!7",
						blockedBy: [],
						status: "[active]",
						wave: 0,
						change: null,
						holdoutVerdict: null,
						diffExcerpt: null,
					},
				],
				waves: [{ wave: 0, keys: ["GLS-1"], status: "active" }],
				budget: null,
				inboxItems: [],
			},
			{
				runId: "run-github",
				file: "run-github.md",
				title: "GitHub Run",
				targetRepo: "https://github.com/acme/widget.git",
				created: "2026-10-29T10:00:00Z",
				generation: 1,
				level: null,
				continuousDelivery: false,
				status: "waiting",
				pauseReason: null,
				tickets: [
					{
						key: "GH-1",
						title: "GitHub Hash PR",
						stage: "review",
						mr: "#45",
						blockedBy: [],
						status: "[active]",
						wave: 0,
						change: null,
						holdoutVerdict: null,
						diffExcerpt: null,
					},
					{
						key: "GH-2",
						title: "GitHub Prefixed PR",
						stage: "review",
						mr: "PR #46",
						blockedBy: [],
						status: "[active]",
						wave: 0,
						change: null,
						holdoutVerdict: null,
						diffExcerpt: null,
					},
				],
				waves: [{ wave: 0, keys: ["GH-1", "GH-2"], status: "waiting" }],
				budget: null,
				inboxItems: [
					{
						id: "needs-validation:NV-33334444",
						kind: "needs-validation",
						targetId: "NV-33334444",
						mr: "45",
						requiredPhrase: "acknowledged needs-validation NV-33334444",
						summary: "Check GitHub PR",
					},
				],
			},
			{
				runId: "run-direct-urls",
				file: "run-direct-urls.md",
				title: "Direct HTTPS Forge URLs",
				targetRepo: null,
				created: "2026-10-29T10:00:00Z",
				generation: 1,
				level: null,
				continuousDelivery: false,
				status: "active",
				pauseReason: null,
				tickets: [
					{
						key: "DIR-1",
						title: "Direct GitLab",
						stage: "review",
						mr: "https://gitlab.com/acme/app/-/merge_requests/88",
						blockedBy: [],
						status: "[active]",
						wave: 0,
						change: null,
						holdoutVerdict: null,
						diffExcerpt: null,
					},
					{
						key: "DIR-2",
						title: "Direct GitHub",
						stage: "review",
						mr: "https://github.enterprise.local/acme/app/pull/99",
						blockedBy: [],
						status: "[active]",
						wave: 0,
						change: null,
						holdoutVerdict: null,
						diffExcerpt: null,
					},
				],
				waves: [{ wave: 0, keys: ["DIR-1", "DIR-2"], status: "active" }],
				budget: null,
				inboxItems: [],
			},
		],
		unreadable: [],
		summary: {
			totalRuns: 4,
			activeRuns: 2,
			waitingRuns: 2,
			pausedRuns: 0,
			completedRuns: 0,
			pendingInboxCount: 2,
		},
	};

	const { node } = bootMissionControl({ runsSnapshots: [runsSnapshot] });
	await settle();
	node("tab-runs").click();
	await settle();

	const links = node("runs-list").find((n) => n.tag === "a");
	const hrefs = links.map((a) => a.getAttribute("href"));
	expect(hrefs).toEqual([
		"https://gitlab.com/Sheikh.Ahmed1/delivery/-/merge_requests/123",
		"https://gitlab.com/Sheikh.Ahmed1/delivery/-/merge_requests/123",
		"https://gitlab.corp.internal/group/sub/service/-/merge_requests/7",
		"https://github.com/acme/widget/pull/45",
		"https://github.com/acme/widget/pull/46",
		"https://github.com/acme/widget/pull/45",
		"https://gitlab.com/acme/app/-/merge_requests/88",
		"https://github.enterprise.local/acme/app/pull/99",
	]);
	for (const a of links) {
		expect(a.getAttribute("target")).toBe("_blank");
		expect(a.getAttribute("rel")).toBe("noopener noreferrer");
	}
	// Inbox items display clean labels without double prefixing
	const inboxCards = node("runs-list").byClass("inbox-card");
	expect(inboxCards[0]?.find((n) => n.tag === "a")[0]?.textContent).toBe(
		"!123",
	);
	expect(inboxCards[1]?.find((n) => n.tag === "a")[0]?.textContent).toBe("#45");
});

test("Runs & Inbox falls back to plain non-link text tags for local paths, non-HTTPS, credentials, injection, unknown hosts, and malformed MR refs", async () => {
	const hostile = '<img src=x onerror="alert(1)">';
	const makeRun = (
		id: string,
		targetRepo: string | null,
		ticketMr: string,
		inboxMr?: string,
	) => ({
		runId: id,
		file: `${id}.md`,
		title: `Run ${id}`,
		targetRepo,
		created: "2026-10-29T10:00:00Z",
		generation: 1,
		level: null,
		continuousDelivery: false,
		status: "waiting",
		pauseReason: null,
		tickets: [
			{
				key: `${id.toUpperCase()}-1`,
				title: `Title ${hostile}`,
				stage: "review",
				mr: ticketMr,
				blockedBy: [],
				status: "[active]",
				wave: 0,
				change: null,
				holdoutVerdict: null,
				diffExcerpt: null,
			},
		],
		waves: [{ wave: 0, keys: [`${id.toUpperCase()}-1`], status: "waiting" }],
		budget: null,
		inboxItems: inboxMr
			? [
					{
						id: `needs-validation:NV-${id}`,
						kind: "needs-validation",
						targetId: `NV-${id}`,
						mr: inboxMr,
						requiredPhrase: `acknowledged needs-validation NV-${id}`,
						summary: "Unsafe repo check",
					},
				]
			: [],
	});

	const unsafeRuns = [
		makeRun("local", "/Users/dev/code/delivery", "!12", "12"),
		makeRun("http", "http://gitlab.com/org/repo", "!13", "13"),
		makeRun("ssh", "ssh://git@gitlab.com/org/repo.git", "!14", "14"),
		makeRun("scp", "git@github.com:org/repo.git", "#15", "15"),
		makeRun("jsrepo", "javascript:alert(1)", "!16", "16"),
		makeRun("datarepo", "data:text/html,<script>alert(1)</script>", "!17"),
		makeRun("creds", "https://user:secret@gitlab.com/org/repo", "!18", "18"),
		makeRun("token", "https://ghp_token@github.com/org/repo", "#19"),
		makeRun("query", "https://gitlab.com/org/repo?foo=bar", "!20"),
		makeRun("hash", "https://github.com/org/repo#frag", "#21"),
		makeRun("trav", "https://gitlab.com/org/../evil/repo", "!22"),
		makeRun("unknown", "https://evil.example/org/repo", "!23", "23"),
		makeRun("badnum0", "https://gitlab.com/org/repo", "!0", "0"),
		makeRun("badnum", "https://gitlab.com/org/repo", "!12abc"),
		makeRun("jsmr", "https://gitlab.com/org/repo", "javascript:alert(1)"),
		makeRun(
			"evilurl",
			"https://gitlab.com/org/repo",
			"https://evil.example/org/repo/-/merge_requests/9",
		),
	];

	const { node, script } = bootMissionControl({
		runsSnapshots: [
			{
				generatedAt: "2026-10-29T12:00:00.000Z",
				stateRoot: "/tmp/.delivery",
				runs: unsafeRuns,
				unreadable: [],
				summary: {
					totalRuns: unsafeRuns.length,
					activeRuns: 0,
					waitingRuns: unsafeRuns.length,
					pausedRuns: 0,
					completedRuns: 0,
					pendingInboxCount: 7,
				},
			},
		],
	});
	await settle();
	node("tab-runs").click();
	await settle();

	const runsList = node("runs-list");
	// Zero anchor elements and zero href attributes anywhere in unsafe runs
	expect(runsList.find((n) => n.tag === "a")).toHaveLength(0);
	expect(runsList.find((n) => n.getAttribute("href") !== null)).toHaveLength(0);

	// Plain text MR tags and hostile strings still render as inert text
	expect(runsList.textContent).toContain("!12");
	expect(runsList.textContent).toContain("!13");
	expect(runsList.textContent).toContain("#15");
	expect(runsList.textContent).toContain("!18");
	expect(runsList.textContent).toContain("!12abc");
	expect(runsList.textContent).toContain(hostile);

	// Strictly zero HTML-injecting APIs in rendered script
	for (const forbidden of [
		"innerHTML",
		"outerHTML",
		"insertAdjacentHTML",
		"document.write",
	]) {
		expect(script).not.toContain(forbidden);
	}
});

test("Digest deduplicates redundant measured/unmeasured summary lines when costTrends is present and retains them when costTrends is absent", async () => {
	const withCostTrends = bootMissionControl({
		digest: {
			generatedAt: "2026-10-29T12:00:00.000Z",
			runsAnalyzed: 5,
			totalPapercuts: 2,
			clusters: [],
			stageHotspots: [],
			spendSummaries: [],
			costTrends: {
				measuredRuns: 2,
				unmeasuredRuns: 3,
				averages: {
					reviewRounds: { value: 1, runs: 5 },
					greenGateRepairs: { value: 1, runs: 5 },
					papercuts: { value: 0.4, runs: 5 },
					tokens: { value: 4200, runs: 2 },
					costUsd: { value: null, runs: 0 },
				},
				trends: [],
			},
			seedCommands: [],
			summary: [
				"Analyzed 5 run(s) and 2 papercut(s) strictly read-only.",
				"Analyzed 5 run(s) and 2 papercut(s) strictly read-only.",
				"Top friction cluster: execute (2 report(s) across r1, r2) — seed with `/delivery improve all`.",
				"Measured token runs: 2 of 5 (missing token counts are never fabricated).",
				"Unmeasured runs: 3 runs lacked token telemetry.",
				"Summary: 2 measured runs and 3 unmeasured runs.",
			],
			warnings: [],
		},
	});
	await settle();
	withCostTrends.node("tab-digest").click();
	await settle();

	const summaryCard = withCostTrends
		.node("digest-view")
		.byClass("digest-card")
		.find((section) =>
			section.textContent.includes("Cross-run Health & Improvement Digest"),
		);
	expect(summaryCard).toBeDefined();
	const lines = (summaryCard?.byClass("activity") ?? []).map(
		(n) => n.textContent,
	);
	expect(lines).toEqual([
		"Analyzed 5 run(s) and 2 papercut(s) strictly read-only.",
		"Top friction cluster: execute (2 report(s) across r1, r2) — seed with `/delivery improve all`.",
		"Measured runs: 2 | Unmeasured runs: 3 | Avg tokens: 4,200 tokens/ticket",
	]);

	// When costTrends is absent, keep summary measured-runs lines intact (while still deduplicating identical repeats)
	const withoutCostTrends = bootMissionControl({
		digest: {
			generatedAt: "2026-10-29T12:00:00.000Z",
			runsAnalyzed: 4,
			totalPapercuts: 0,
			clusters: [],
			stageHotspots: [],
			spendSummaries: [],
			costTrends: null,
			seedCommands: [],
			summary: [
				"Analyzed 4 run(s) and 0 papercut(s) strictly read-only.",
				"Measured token runs: 1 of 4 (missing token counts are never fabricated).",
				"Measured token runs: 1 of 4 (missing token counts are never fabricated).",
			],
			warnings: [],
		},
	});
	await settle();
	withoutCostTrends.node("tab-digest").click();
	await settle();

	const noTrendCard = withoutCostTrends
		.node("digest-view")
		.byClass("digest-card")
		.find((section) =>
			section.textContent.includes("Cross-run Health & Improvement Digest"),
		);
	expect(noTrendCard).toBeDefined();
	const noTrendLines = (noTrendCard?.byClass("activity") ?? []).map(
		(n) => n.textContent,
	);
	expect(noTrendLines).toEqual([
		"Analyzed 4 run(s) and 0 papercut(s) strictly read-only.",
		"Measured token runs: 1 of 4 (missing token counts are never fabricated).",
	]);
});

test("Digest renders dedicated Stage hotspots section with safe textContent metrics and preserves clusters and spend summaries", async () => {
	const hostileStage = '<img src=x onerror="alert(1)">review';
	const { node, script } = bootMissionControl({
		digest: {
			generatedAt: "2026-10-29T12:00:00.000Z",
			runsAnalyzed: 3,
			totalPapercuts: 1,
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
					dispatches: 9,
					reviewRounds: 3,
					failed: 2,
					stopped: 1,
					greenGateAttempts: 4,
					voidedVerdicts: 0,
				},
				{
					stage: hostileStage,
					dispatches: 4,
					reviewRounds: 2,
					failed: 0,
					stopped: 0,
					greenGateAttempts: 0,
					voidedVerdicts: 1,
				},
				{
					stage: "draft",
					dispatches: undefined,
					reviewRounds: "bad",
					failed: null,
					stopped: Number.NaN,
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
				measuredRuns: 1,
				unmeasuredRuns: 2,
				averages: {
					reviewRounds: { value: 1, runs: 3 },
					greenGateRepairs: { value: 1, runs: 3 },
					papercuts: { value: 0.3, runs: 3 },
					tokens: { value: null, runs: 0 },
					costUsd: { value: null, runs: 0 },
				},
				trends: [],
			},
			seedCommands: ["/delivery improve all"],
			summary: [
				"Analyzed 3 run(s) and 1 papercut(s) strictly read-only.",
				"Measured token runs: 1 of 3 (missing token counts are never fabricated).",
			],
			warnings: [],
		},
	});
	await settle();
	node("tab-digest").click();
	await settle();

	const digestView = node("digest-view");
	const hotspotsSections = digestView.byClass("stage-hotspots-card");
	expect(hotspotsSections).toHaveLength(1);
	const hotspotsCard = hotspotsSections[0];
	expect(hotspotsCard?.find((n) => n.tag === "h2")[0]?.textContent).toBe(
		"Stage hotspots",
	);
	expect(hotspotsCard?.byClass("empty")).toHaveLength(0);

	const rows = hotspotsCard?.byClass("stage-hotspot-row") ?? [];
	expect(rows).toHaveLength(3);

	expect(rows[0]?.textContent).toContain("execute");
	expect(rows[0]?.textContent).toContain("dispatches: 9");
	expect(rows[0]?.textContent).toContain("review rounds: 3");
	expect(rows[0]?.textContent).toContain("failed: 2");
	expect(rows[0]?.textContent).toContain("stopped: 1");

	// Hostile stage name renders strictly as inert textContent with zero injected elements
	expect(rows[1]?.textContent).toContain(hostileStage);
	expect(rows[1]?.textContent).toContain("dispatches: 4");
	expect(rows[1]?.textContent).toContain("review rounds: 2");
	expect(rows[1]?.textContent).toContain("failed: 0");
	expect(rows[1]?.textContent).toContain("stopped: 0");
	expect(hotspotsCard?.find((n) => n.tag === "img")).toHaveLength(0);

	// Missing/non-numeric counts coerce safely to 0
	expect(rows[2]?.textContent).toContain("draft");
	expect(rows[2]?.textContent).toContain("dispatches: 0");
	expect(rows[2]?.textContent).toContain("review rounds: 0");
	expect(rows[2]?.textContent).toContain("failed: 0");
	expect(rows[2]?.textContent).toContain("stopped: 0");

	// Existing papercut clusters and recorded spend summaries remain intact
	expect(digestView.textContent).toContain(
		"Top recurring papercut clusters (read-only)",
	);
	expect(digestView.textContent).toContain(
		"Seed command: /delivery improve all",
	);
	expect(digestView.textContent).toContain("Recorded spend summaries");
	expect(digestView.textContent).toContain(
		"r1: 12 / 50 dispatches (dispatch-estimate)",
	);

	// Strictly zero HTML-injecting APIs in rendered script
	for (const forbidden of [
		"innerHTML",
		"outerHTML",
		"insertAdjacentHTML",
		"document.write",
	]) {
		expect(script).not.toContain(forbidden);
	}
});

test("Digest Stage hotspots section renders explicit empty state when stageHotspots is empty or omitted", async () => {
	for (const stageHotspots of [[], undefined]) {
		const digest: Record<string, unknown> = {
			generatedAt: "2026-10-29T12:00:00.000Z",
			runsAnalyzed: 0,
			totalPapercuts: 0,
			clusters: [],
			spendSummaries: [],
			costTrends: {
				measuredRuns: 0,
				unmeasuredRuns: 0,
				averages: {
					reviewRounds: { value: null, runs: 0 },
					greenGateRepairs: { value: null, runs: 0 },
					papercuts: { value: null, runs: 0 },
					tokens: { value: null, runs: 0 },
					costUsd: { value: null, runs: 0 },
				},
				trends: [],
			},
			seedCommands: [],
			summary: [
				"No run history found under .delivery/runs; nothing to aggregate yet.",
			],
			warnings: [],
		};
		if (stageHotspots !== undefined) {
			digest.stageHotspots = stageHotspots;
		}
		const { node } = bootMissionControl({ digest });
		await settle();
		node("tab-digest").click();
		await settle();

		const digestView = node("digest-view");
		const hotspotsSections = digestView.byClass("stage-hotspots-card");
		expect(hotspotsSections).toHaveLength(1);
		const hotspotsCard = hotspotsSections[0];
		expect(hotspotsCard?.find((n) => n.tag === "h2")[0]?.textContent).toBe(
			"Stage hotspots",
		);
		expect(hotspotsCard?.byClass("stage-hotspot-row")).toHaveLength(0);
		const emptyNodes = hotspotsCard?.byClass("empty") ?? [];
		expect(emptyNodes).toHaveLength(1);
		expect(emptyNodes[0]?.textContent).toBe("No stage hotspots recorded yet.");
		expect(digestView.textContent).toContain(
			"No run history found under .delivery/runs; nothing to aggregate yet.",
		);
	}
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

test("dashboard renders Monthly USD KPI, per-session cost, burn-rate and spinning badges, and guardrail alerts", async () => {
	const spinSession = {
		...session("spin-1", true, {
			tokens: { available: true, totalTokens: 500_000 },
		}),
		cost: {
			estimatedUsd: 3.25,
			pricingSource: "breakdown",
			tokensPerMinute: 7200,
			spinning: true,
			spinningReason: "Burning 7,200 tok/min with unchanged activity for 3m",
			stalledMinutes: 3,
		},
	};
	const { node } = boot(
		[spinSession],
		undefined,
		{},
		{
			costSummary: {
				month: "2026-10",
				monthlyUsd: 42.5,
				activeTokensPerMinute: 7200,
				spinningCount: 1,
				measuredSessions: 1,
				unmeasuredSessions: 0,
				byProvider: [
					{
						provider: "delivery",
						monthlyUsd: 42.5,
						totalTokens: 500_000,
						sessionCount: 1,
						measuredSessions: 1,
						unmeasuredSessions: 0,
						pricingNote: "blended",
					},
				],
			},
			guardrails: {
				alerts: [
					{
						kind: "spinning_session",
						severity: "critical",
						sessionId: "spin-1",
						message: "spin-1: Burning 7,200 tok/min",
					},
				],
				actions: [],
			},
		},
	);
	await settle();

	expect(node("kpi-monthly-usd").textContent).toBe("$42.50");
	expect(node("kpi-monthly-usd").title).toContain("delivery: $42.50");

	const cards = node("cards");
	expect(cards.byClass("cost")[0]?.textContent).toBe("$3.25");
	expect(cards.byClass("burn-rate")[0]?.textContent).toBe("7,200 tok/min");
	const spinBadges = cards.byClass("spinning");
	expect(spinBadges.some((n) => n.textContent === "SPINNING")).toBe(true);
	const spinPill = spinBadges.find((n) => n.textContent === "SPINNING");
	expect(spinPill?.title).toContain("7,200 tok/min");
	expect(node("notices").textContent).toContain(
		"spin-1: Burning 7,200 tok/min",
	);
});

test("Guardrails modal loads current config, submits updated config via POST /api/guardrails, and closes", async () => {
	const { node, posts } = boot(
		[session("A", true)],
		undefined,
		{},
		{
			guardrailsConfig: {
				enabled: true,
				maxStalledMinutes: 20,
				autoStopSpinning: false,
				monthlyUsdAlertThreshold: 150,
				maxActiveCap: 8,
			},
		},
	);
	await settle();

	node("guardrails-btn").click();
	await settle();

	const dialog = node("guardrails-dialog");
	expect(dialog.hidden).toBe(false);
	const enabledInput = dialog.byClass("gr-enabled")[0];
	const stalledInput = dialog.byClass("gr-max-stalled")[0];
	const autoStopInput = dialog.byClass("gr-auto-stop")[0];
	const usdInput = dialog.byClass("gr-usd-threshold")[0];
	const capInput = dialog.byClass("gr-max-active")[0];

	expect(enabledInput?.checked).toBe(true);
	expect(stalledInput?.value).toBe("20");
	expect(autoStopInput?.checked).toBe(false);
	expect(usdInput?.value).toBe("150");
	expect(capInput?.value).toBe("8");

	if (autoStopInput) autoStopInput.checked = true;
	if (stalledInput) stalledInput.value = "12";
	if (usdInput) usdInput.value = "90";
	if (capInput) capInput.value = "4";

	dialog.byClass("gr-save")[0]?.click();
	await settle();

	expect(dialog.hidden).toBe(true);
	expect(posts).toHaveLength(1);
	expect(posts[0]?.url).toBe("/api/guardrails");
	expect(posts[0]?.headers["Content-Type"]).toBe("application/json");
	expect(posts[0]?.body).toEqual({
		enabled: true,
		maxStalledMinutes: 12,
		autoStopSpinning: true,
		monthlyUsdAlertThreshold: 90,
		maxActiveCap: 4,
	});
	expect(node("result-banner").textContent).toContain("Guardrails saved");
});

test("Guardrails modal Cancel closes without posting", async () => {
	const { node, posts } = boot([session("A", true)]);
	await settle();

	node("guardrails-btn").click();
	await settle();
	const dialog = node("guardrails-dialog");
	expect(dialog.hidden).toBe(false);
	dialog.byClass("gr-cancel")[0]?.click();
	expect(dialog.hidden).toBe(true);
	expect(posts).toEqual([]);
});

test("Guardrails modal displays configError notice when config file is corrupt and allows saving defaults", async () => {
	const { node, posts } = boot(
		[session("A", true)],
		undefined,
		{},
		{
			guardrailsConfig: {
				enabled: false,
				maxStalledMinutes: 15,
				autoStopSpinning: false,
				monthlyUsdAlertThreshold: 100,
				maxActiveCap: 10,
				configError: "Unexpected token in JSON",
			},
		},
	);
	await settle();

	node("guardrails-btn").click();
	await settle();
	const dialog = node("guardrails-dialog");
	expect(dialog.hidden).toBe(false);
	const errNode = dialog.byClass("gr-error")[0];
	expect(errNode?.hidden).toBe(false);
	expect(errNode?.textContent).toContain("Unexpected token in JSON");

	dialog.byClass("gr-save")[0]?.click();
	await settle();
	expect(posts).toHaveLength(1);
	expect(posts[0]?.url).toBe("/api/guardrails");
});

test("Guardrails modal renders explicit units and concise helper text for all numeric fields", async () => {
	const { node } = boot(
		[session("A", true)],
		undefined,
		{},
		{
			guardrailsConfig: {
				enabled: true,
				maxStalledMinutes: 20,
				autoStopSpinning: false,
				monthlyUsdAlertThreshold: 150,
				maxActiveCap: 8,
			},
		},
	);
	await settle();

	node("guardrails-btn").click();
	await settle();

	const dialog = node("guardrails-dialog");
	expect(dialog.hidden).toBe(false);

	const groups = dialog.byClass("gr-field-group");
	expect(groups).toHaveLength(3);

	const stalledGroup = groups.find(
		(g) => g.byClass("gr-max-stalled").length > 0,
	);
	const usdGroup = groups.find((g) => g.byClass("gr-usd-threshold").length > 0);
	const capGroup = groups.find((g) => g.byClass("gr-max-active").length > 0);

	expect(stalledGroup?.byClass("gr-unit")[0]?.textContent).toBe("minutes");
	expect(stalledGroup?.byClass("gr-helper")[0]?.textContent).toContain(
		"1-1440",
	);

	expect(usdGroup?.byClass("gr-unit")[0]?.textContent).toBe("USD/month");
	expect(usdGroup?.byClass("gr-helper")[0]?.textContent).toContain(
		"0 disables",
	);

	expect(capGroup?.byClass("gr-unit")[0]?.textContent).toBe("sessions");
	expect(capGroup?.byClass("gr-helper")[0]?.textContent).toContain("1-500");

	expect(dialog.byClass("gr-enabled")[0]?.checked).toBe(true);
	expect(dialog.byClass("gr-max-stalled")[0]?.value).toBe("20");
	expect(dialog.byClass("gr-auto-stop")[0]?.checked).toBe(false);
	expect(dialog.byClass("gr-usd-threshold")[0]?.value).toBe("150");
	expect(dialog.byClass("gr-max-active")[0]?.value).toBe("8");
});

test("Guardrails modal live preview warns immediately when thresholds trigger against live spend or active sessions and clears when raised or disabled", async () => {
	const emit = (target: FakeNode | undefined, eventName: string) => {
		if (!target) return;
		for (const fn of target.listeners[eventName] ?? []) fn({ target });
	};
	const liveSessions = [
		session("s1", true, { status: "active" }),
		session("s2", true, { status: "active" }),
		session("s3", true, { status: "active" }),
		session("s4", true, { status: "active" }),
		session("s5", true, { status: "active" }),
		session("s6", false, { status: "finished" }),
	];
	const { node, posts } = boot(
		liveSessions,
		undefined,
		{},
		{
			costSummary: { monthlyUsd: 40, todayUsd: 12, byProvider: [] },
			guardrailsConfig: {
				enabled: true,
				maxStalledMinutes: 15,
				autoStopSpinning: false,
				monthlyUsdAlertThreshold: 100,
				maxActiveCap: 10,
			},
		},
	);
	await settle();

	node("guardrails-btn").click();
	await settle();

	const dialog = node("guardrails-dialog");
	const preview = dialog.byClass("gr-preview-warning")[0];
	const enabledInput = dialog.byClass("gr-enabled")[0];
	const usdInput = dialog.byClass("gr-usd-threshold")[0];
	const capInput = dialog.byClass("gr-max-active")[0];

	expect(preview).toBeDefined();
	expect(preview?.getAttribute("role")).toBe("status");
	expect(preview?.hidden).toBe(true);
	expect(preview?.textContent).toBe("");

	// Monthly USD below live $40.00 triggers immediately
	if (usdInput) usdInput.value = "30";
	emit(usdInput, "input");
	expect(preview?.hidden).toBe(false);
	expect(preview?.textContent).toContain("$40.00");
	expect(preview?.textContent).toContain("$30.00");
	expect(posts).toEqual([]);

	// Exact equality ($40.00 >= $40.00) also matches evaluateGuardrails
	if (usdInput) usdInput.value = "40";
	emit(usdInput, "input");
	expect(preview?.hidden).toBe(false);
	expect(preview?.textContent).toContain("$40.00");

	// Raising USD above $40.00 clears immediately without submitting
	if (usdInput) usdInput.value = "40.01";
	emit(usdInput, "input");
	expect(preview?.hidden).toBe(true);
	expect(preview?.textContent).toBe("");
	expect(posts).toEqual([]);

	// Active cap below live 5 active sessions triggers immediately
	if (capInput) capInput.value = "4";
	emit(capInput, "input");
	expect(preview?.hidden).toBe(false);
	expect(preview?.textContent).toContain("4");
	expect(preview?.textContent).toContain("5");

	// Both monthly USD and active cap triggering simultaneously
	if (usdInput) usdInput.value = "35";
	emit(usdInput, "input");
	expect(preview?.hidden).toBe(false);
	expect(preview?.textContent).toContain("$40.00");
	expect(preview?.textContent).toContain("5");

	// Disabling guardrails clears immediately without submitting
	if (enabledInput) enabledInput.checked = false;
	emit(enabledInput, "change");
	expect(preview?.hidden).toBe(true);
	expect(preview?.textContent).toBe("");
	expect(posts).toEqual([]);

	// Re-enabling guardrails restores the preview warning immediately
	if (enabledInput) enabledInput.checked = true;
	emit(enabledInput, "change");
	expect(preview?.hidden).toBe(false);

	// Raising both thresholds above live values (cap === 5 does not exceed 5) clears immediately
	if (usdInput) usdInput.value = "50";
	emit(usdInput, "change");
	if (capInput) capInput.value = "5";
	emit(capInput, "change");
	expect(preview?.hidden).toBe(true);
	expect(preview?.textContent).toBe("");
	expect(posts).toEqual([]);
});

test("Guardrails modal live preview shows on open, handles zero/empty/non-numeric/missing snapshot cleanly, and keeps Save functional", async () => {
	const emit = (target: FakeNode | undefined, eventName: string) => {
		if (!target) return;
		for (const fn of target.listeners[eventName] ?? []) fn({ target });
	};
	const liveSessions = [
		session("a1", true, { status: "active" }),
		session("a2", true, { status: "active" }),
		session("a3", true, { status: "active" }),
		session("a4", true, { status: "active" }),
		session("a5", true, { status: "active" }),
	];

	// 1. Opens with thresholds already below live values -> warns immediately on open
	const { node, posts } = boot(
		liveSessions,
		undefined,
		{},
		{
			costSummary: { monthlyUsd: 40, todayUsd: 10, byProvider: [] },
			guardrailsConfig: {
				enabled: true,
				maxStalledMinutes: 15,
				autoStopSpinning: false,
				monthlyUsdAlertThreshold: 25,
				maxActiveCap: 3,
			},
		},
	);
	await settle();

	node("guardrails-btn").click();
	await settle();

	const dialog = node("guardrails-dialog");
	const preview = dialog.byClass("gr-preview-warning")[0];
	const usdInput = dialog.byClass("gr-usd-threshold")[0];
	const capInput = dialog.byClass("gr-max-active")[0];
	const saveBtn = dialog.byClass("gr-save")[0];

	expect(preview?.hidden).toBe(false);
	expect(preview?.textContent).toContain("$40.00");
	expect(preview?.textContent).toContain("5");

	// 2. Zero (disabled USD), empty, whitespace, and non-numeric values never emit NaN or false warnings
	for (const badVal of ["0", "", "   ", "abc"]) {
		if (usdInput) usdInput.value = badVal;
		emit(usdInput, "input");
		if (capInput) capInput.value = badVal;
		emit(capInput, "input");
		expect(preview?.hidden).toBe(true);
		expect(preview?.textContent).not.toContain("NaN");
	}

	// 3. Save remains enabled and submits POST /api/guardrails even while preview warning is visible
	if (usdInput) usdInput.value = "25";
	emit(usdInput, "input");
	if (capInput) capInput.value = "3";
	emit(capInput, "input");
	expect(preview?.hidden).toBe(false);
	expect(saveBtn?.disabled).toBe(false);

	saveBtn?.click();
	await settle();

	expect(dialog.hidden).toBe(true);
	expect(posts).toHaveLength(1);
	expect(posts[0]?.url).toBe("/api/guardrails");
	expect(posts[0]?.body).toEqual({
		enabled: true,
		maxStalledMinutes: 15,
		autoStopSpinning: false,
		monthlyUsdAlertThreshold: 25,
		maxActiveCap: 3,
	});
	expect(node("result-banner").textContent).toContain("Guardrails saved");

	// 4. Missing costSummary / empty sessions does not warn or throw
	const noCost = boot(
		[],
		undefined,
		{},
		{
			guardrailsConfig: {
				enabled: true,
				maxStalledMinutes: 15,
				autoStopSpinning: false,
				monthlyUsdAlertThreshold: 1,
				maxActiveCap: 1,
			},
		},
	);
	await settle();
	noCost.node("guardrails-btn").click();
	await settle();
	const noCostPreview = noCost
		.node("guardrails-dialog")
		.byClass("gr-preview-warning")[0];
	expect(noCostPreview?.hidden).toBe(true);
	expect(noCostPreview?.textContent).toBe("");

	// 5. Strict textContent-only DOM construction in rendered HTML/script
	const html = renderMonitorHtml();
	expect(html).not.toMatch(
		/\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/,
	);
});

function bootInteractive(options: {
	snapshots: AgentSession[][];
	postResult?: (post: Posted) => unknown;
	storage?: Record<string, string>;
	notificationPermission?: string;
}) {
	const html = renderMonitorHtml("deadbeef");
	const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
	const nodes = new Map<string, FakeNode>();
	for (const match of html.matchAll(/id="([^"]+)"/g)) {
		nodes.set(match[1] as string, new FakeNode("div"));
	}
	nodes.get("filter-provider")?.appendChild(new FakeNode("option"));
	nodes.get("filter-repo")?.appendChild(new FakeNode("option"));
	const confirmDialog = nodes.get("confirm-dialog");
	if (confirmDialog) confirmDialog.hidden = true;

	const docListeners: Record<string, ((event: unknown) => void)[]> = {};
	const focusedNodes: FakeNode[] = [];
	const origCreate = (tag: string) => {
		const n = new FakeNode(tag) as FakeNode & {
			focus: () => void;
			scrollIntoView: () => void;
			tagName: string;
		};
		n.tagName = tag.toUpperCase();
		n.focus = () => {
			focusedNodes.push(n);
		};
		n.scrollIntoView = () => {};
		return n;
	};
	const document = {
		title: "Delivery Mission Control",
		activeElement: null as FakeNode | null,
		getElementById: (id: string) => nodes.get(id),
		createElement: origCreate,
		addEventListener: (name: string, fn: (event: unknown) => void) => {
			docListeners[name] = [...(docListeners[name] ?? []), fn];
		},
	};

	const store = { ...(options.storage ?? {}) };
	const localStorage = {
		getItem: (k: string) => (k in store ? (store[k] as string) : null),
		setItem: (k: string, v: string) => {
			store[k] = String(v);
		},
	};

	const notifications: { title: string; options?: unknown }[] = [];
	let permissionRequested = 0;
	class FakeNotification {
		static permission = options.notificationPermission ?? "granted";
		static requestPermission = async () => {
			permissionRequested++;
			return FakeNotification.permission;
		};
		constructor(title: string, opts?: unknown) {
			notifications.push({ title, options: opts });
		}
	}

	let chimeCount = 0;
	class FakeAudioContext {
		currentTime = 0;
		destination = {};
		createOscillator() {
			return {
				type: "sine",
				frequency: {
					setValueAtTime: () => {},
					exponentialRampToValueAtTime: () => {},
				},
				connect: () => {},
				start: () => {
					chimeCount++;
				},
				stop: () => {},
			};
		}
		createGain() {
			return {
				gain: {
					setValueAtTime: () => {},
					exponentialRampToValueAtTime: () => {},
				},
				connect: () => {},
			};
		}
	}

	const openedUrls: string[] = [];
	const fakeWindow = {
		open: (url: string) => {
			openedUrls.push(url);
		},
	};

	let pollIndex = 0;
	const posts: Posted[] = [];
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
				json: async () =>
					options.postResult?.(post) ?? {
						ok: true,
						status: "sent",
						message: "sent",
					},
			};
		}
		if (url.startsWith("/api/runs")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					runs: [],
					summary: {
						totalRuns: 0,
						activeRuns: 0,
						pausedRuns: 0,
						doneRuns: 0,
						pendingInboxCount: 0,
					},
				}),
			};
		}
		if (url.startsWith("/api/digest")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					totalPapercuts: 0,
					clusters: [],
					seedCommands: [],
				}),
			};
		}
		if (url.startsWith("/api/collisions")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					collisions: [],
					warnings: [],
				}),
			};
		}
		if (url.startsWith("/api/timeline")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					window: "24h",
					windowHours: 24,
					windowStart: "2026-10-28T12:00:00.000Z",
					windowEnd: "2026-10-29T12:00:00.000Z",
					totalActiveMs: 0,
					totalHumanWaitMs: 0,
					longestWaitSession: null,
					sessions: [],
				}),
			};
		}
		const current =
			options.snapshots[Math.min(pollIndex, options.snapshots.length - 1)] ??
			[];
		pollIndex++;
		return {
			ok: true,
			status: 200,
			json: async () => ({
				generatedAt: "2026-10-29T12:00:00.000Z",
				providers: [
					{
						provider: "cursor-cloud",
						mode: "available",
						sessionCount: current.length,
					},
				],
				sessions: current,
			}),
		};
	};

	new Function(
		"document",
		"fetch",
		"setTimeout",
		"clearTimeout",
		"localStorage",
		"Notification",
		"AudioContext",
		"window",
		script,
	)(
		document,
		fakeFetch,
		() => 1,
		() => undefined,
		localStorage,
		FakeNotification,
		FakeAudioContext,
		fakeWindow,
	);

	const dispatchKey = (
		key: string,
		target: Record<string, unknown> = { tagName: "BODY" },
		extra: Record<string, unknown> = {},
	) => {
		for (const fn of docListeners.keydown ?? []) {
			fn({ key, target, preventDefault: () => {}, ...extra });
		}
	};
	const dispatchChange = (id: string, checked: boolean) => {
		const n = nodes.get(id) as FakeNode;
		n.checked = checked;
		for (const fn of n.listeners.change ?? []) fn({ target: n });
	};

	return {
		node: (id: string) => nodes.get(id) as FakeNode,
		document,
		posts,
		store,
		notifications,
		getChimeCount: () => chimeCount,
		getPermissionRequested: () => permissionRequested,
		focusedNodes,
		openedUrls,
		dispatchKey,
		dispatchChange,
	};
}

test("dynamic document.title reflects needs_input + unviewed count and resets when viewed", async () => {
	const needsInput = session("s1", true, {
		status: "needs_input",
	});
	const finished = session("s2", false, {
		status: "finished",
		attention: {
			state: "finished_unviewed",
			reason: "Finished — not yet viewed",
		},
	});
	const active = session("s3", true, { status: "active" });

	const env = bootInteractive({ snapshots: [[needsInput, finished, active]] });
	await settle();
	expect(env.document.title).toBe("(2!) Delivery Mission Control");

	env.dispatchKey("j");
	env.dispatchKey("j");
	env.dispatchKey("v");
	expect(env.document.title).toBe("(1!) Delivery Mission Control");

	const clean = bootInteractive({ snapshots: [[active]] });
	await settle();
	expect(clean.document.title).toBe("Delivery Mission Control");
});

test("Alerts and Chime toggles default off, persist to localStorage, and fire only on transitions into needs_input or finished", async () => {
	const sActive = session("c1", true, { status: "active" });
	const sNeedsInput = session("c1", true, {
		status: "needs_input",
	});
	const sFinished = session("c1", false, { status: "finished" });

	const env = bootInteractive({
		snapshots: [
			[sActive],
			[sNeedsInput],
			[sNeedsInput],
			[sFinished],
			[sFinished],
		],
		notificationPermission: "granted",
	});
	await settle();
	expect(env.node("alerts-toggle").checked).toBe(false);
	expect(env.node("chime-toggle").checked).toBe(false);
	expect(env.notifications).toHaveLength(0);
	expect(env.getChimeCount()).toBe(0);

	env.dispatchChange("alerts-toggle", true);
	env.dispatchChange("chime-toggle", true);
	expect(env.store["monitor.alerts"]).toBe("1");
	expect(env.store["monitor.chime"]).toBe("1");

	env.node("refresh").click();
	await settle();
	expect(env.notifications).toHaveLength(1);
	expect(env.getChimeCount()).toBe(1);

	env.node("refresh").click();
	await settle();
	expect(env.notifications).toHaveLength(1);
	expect(env.getChimeCount()).toBe(1);

	env.node("refresh").click();
	await settle();
	expect(env.notifications).toHaveLength(2);
	expect(env.getChimeCount()).toBe(2);

	env.node("refresh").click();
	await settle();
	expect(env.notifications).toHaveLength(2);
	expect(env.getChimeCount()).toBe(2);

	const restored = bootInteractive({
		snapshots: [[sFinished]],
		storage: { "monitor.alerts": "1", "monitor.chime": "1" },
	});
	await settle();
	expect(restored.node("alerts-toggle").checked).toBe(true);
	expect(restored.node("chime-toggle").checked).toBe(true);
	expect(restored.notifications).toHaveLength(0);
	expect(restored.getChimeCount()).toBe(0);
});

test("keyboard triage navigates with j/k, marks viewed with v, opens/focuses with o, and ignores keystrokes in form inputs", async () => {
	const s1 = session("cursor-cloud:1", true, {
		provider: "cursor-cloud",
		runtime: "cloud",
		status: "active",
	});
	const s2 = session("delivery:r1:W-2", false, {
		status: "finished",
		attention: {
			state: "finished_unviewed",
			reason: "Finished — not yet viewed",
		},
		delivery: {
			runId: "r1",
			key: "W-2",
			mr: "https://gitlab.example/mr/42",
			sandboxed: false,
		},
	});

	const env = bootInteractive({ snapshots: [[s1, s2]] });
	await settle();

	env.dispatchKey("j", { tagName: "INPUT" });
	env.dispatchKey("j", { tagName: "TEXTAREA" });
	env.dispatchKey("j", { tagName: "SELECT" });
	expect(env.node("cards").byClass("focused")).toHaveLength(0);

	env.dispatchKey("j");
	let cards = env.node("cards").byClass("card");
	expect(cards[0]?.className).toContain("focused");
	expect(cards[1]?.className).not.toContain("focused");

	env.dispatchKey("o");
	expect(env.focusedNodes.at(-1)?.className).toContain("followup-input");

	env.dispatchKey("j");
	cards = env.node("cards").byClass("card");
	expect(cards[1]?.className).toContain("focused");
	env.dispatchKey("k");
	cards = env.node("cards").byClass("card");
	expect(cards[0]?.className).toContain("focused");
	env.dispatchKey("j");

	env.dispatchKey("o");
	expect(env.openedUrls).toEqual(["https://gitlab.example/mr/42"]);

	expect(env.document.title).toBe("(1!) Delivery Mission Control");
	env.dispatchKey("v");
	expect(env.document.title).toBe("Delivery Mission Control");
});

test("inline reply input appears on needs_input and killable cloud rows and posts to /api/sessions/:id/followup", async () => {
	const cloudKillable = session("cursor-cloud:bc-1", true, {
		provider: "cursor-cloud",
		runtime: "cloud",
		status: "active",
	});
	const needsInputLocal = session("local:1", false, {
		provider: "claude-code",
		runtime: "local",
		status: "needs_input",
	});
	const normalLocal = session("local:2", true, {
		provider: "delivery",
		runtime: "local",
		status: "active",
	});

	const env = bootInteractive({
		snapshots: [[cloudKillable, needsInputLocal, normalLocal]],
		postResult: (p) => ({
			id: "cursor-cloud:bc-1",
			ok: true,
			status: "sent",
			message: `Sent: ${(p.body as { text: string }).text}`,
		}),
	});
	await settle();

	const cards = env.node("cards").byClass("card");
	expect(cards[0]?.byClass("followup-input")).toHaveLength(1);
	expect(cards[1]?.byClass("followup-input")).toHaveLength(1);
	expect(cards[2]?.byClass("followup-input")).toHaveLength(0);

	const input = cards[0]?.byClass("followup-input")[0] as FakeNode;
	const sendBtn = cards[0]?.byClass("followup-send")[0] as FakeNode;
	input.value = "Please run tests";
	sendBtn.click();
	await settle();

	expect(env.posts).toHaveLength(1);
	expect(env.posts[0]?.url).toBe(
		`/api/sessions/${encodeURIComponent("cursor-cloud:bc-1")}/followup`,
	);
	expect(env.posts[0]?.body).toEqual({ text: "Please run tests" });
	expect(env.node("result-banner").textContent).toContain(
		"Sent: Please run tests",
	);
});

test("enabling Alerts requests Notification permission when default, reply refusal re-enables controls, and o blocks non-http URLs", async () => {
	const needsInput = session("local:1", false, {
		provider: "claude-code",
		runtime: "local",
		status: "needs_input",
	});
	const unsafeMr = session("delivery:r1:W-9", false, {
		status: "active",
		delivery: {
			runId: "r1",
			key: "W-9",
			mr: "javascript:alert(1)",
			sandboxed: false,
		},
	});

	const env = bootInteractive({
		snapshots: [[needsInput, unsafeMr]],
		notificationPermission: "default",
		postResult: () => ({
			id: "local:1",
			ok: false,
			status: "unsupported",
			message: "Provider 'claude-code' does not support session follow-ups",
		}),
	});
	await settle();

	env.dispatchChange("alerts-toggle", true);
	expect(env.getPermissionRequested()).toBe(1);

	const cards = env.node("cards").byClass("card");
	const input = cards[0]?.byClass("followup-input")[0] as FakeNode;
	const sendBtn = cards[0]?.byClass("followup-send")[0] as FakeNode;
	input.value = "hello";
	sendBtn.click();
	await settle();
	expect(input.disabled).toBe(false);
	expect(sendBtn.disabled).toBe(false);
	expect(env.node("result-banner").textContent).toContain("unsupported");

	env.dispatchKey("j");
	env.dispatchKey("j");
	env.dispatchKey("o");
	expect(env.openedUrls).toEqual([]);
});

test("filter changes reset transition baseline so newly revealed historical sessions do not fire alerts or chime", async () => {
	const sActive = session("c1", true, { status: "active" });
	const sOldFinished = session("c2", false, { status: "finished" });
	const sOldNeedsInput = session("c3", true, {
		status: "needs_input",
	});
	const sNowNeedsInput = session("c1", true, {
		status: "needs_input",
	});

	const env = bootInteractive({
		snapshots: [
			[sActive],
			[sActive, sOldFinished, sOldNeedsInput],
			[sActive, sOldFinished, sOldNeedsInput],
			[sNowNeedsInput, sOldFinished, sOldNeedsInput],
		],
		notificationPermission: "granted",
		storage: { "monitor.alerts": "1", "monitor.chime": "1" },
	});
	await settle();
	expect(env.notifications).toHaveLength(0);
	expect(env.getChimeCount()).toBe(0);

	const providerFilter = env.node("filter-provider");
	providerFilter.value = "";
	for (const fn of providerFilter.listeners.change ?? []) {
		fn({ target: providerFilter });
	}
	await settle();
	expect(env.notifications).toHaveLength(0);
	expect(env.getChimeCount()).toBe(0);

	const runIdFilter = env.node("filter-runId");
	runIdFilter.value = "";
	for (const fn of runIdFilter.listeners.input ?? []) {
		fn({ target: runIdFilter });
	}
	await settle();
	expect(env.notifications).toHaveLength(0);
	expect(env.getChimeCount()).toBe(0);

	env.node("refresh").click();
	await settle();
	expect(env.notifications).toHaveLength(1);
	expect(env.getChimeCount()).toBe(1);
});

test("in-flight follow-up stays disabled across refreshes and blocks duplicate sends", async () => {
	const cloudKillable = session("cursor-cloud:bc-9", true, {
		provider: "cursor-cloud",
		runtime: "cloud",
		status: "active",
	});

	let resolvePost!: (value: unknown) => void;
	const pendingPost = new Promise((resolve) => {
		resolvePost = resolve;
	});

	const env = bootInteractive({
		snapshots: [[cloudKillable], [cloudKillable], [cloudKillable]],
		postResult: () => pendingPost,
	});
	await settle();

	const firstCard = env.node("cards").byClass("card")[0] as FakeNode;
	const input = firstCard.byClass("followup-input")[0] as FakeNode;
	const sendBtn = firstCard.byClass("followup-send")[0] as FakeNode;
	input.value = "first message";
	for (const fn of input.listeners.input ?? []) fn({ target: input });
	sendBtn.click();
	expect(env.posts).toHaveLength(1);

	env.node("refresh").click();
	await settle();

	const refreshedCard = env.node("cards").byClass("card")[0] as FakeNode;
	const refreshedInput = refreshedCard.byClass("followup-input")[0] as FakeNode;
	const refreshedSend = refreshedCard.byClass("followup-send")[0] as FakeNode;
	expect(refreshedInput.disabled).toBe(true);
	expect(refreshedSend.disabled).toBe(true);

	refreshedSend.click();
	expect(env.posts).toHaveLength(1);

	resolvePost({
		id: "cursor-cloud:bc-9",
		ok: true,
		status: "sent",
		message: "ok",
	});
	await settle();
	const finalCard = env.node("cards").byClass("card")[0] as FakeNode;
	const finalInput = finalCard.byClass("followup-input")[0] as FakeNode;
	const finalSend = finalCard.byClass("followup-send")[0] as FakeNode;
	expect(finalInput.disabled).toBe(false);
	expect(finalSend.disabled).toBe(false);
	expect(finalInput.value).toBe("");
});

test("refresh preserves inline follow-up draft text and restores input focus", async () => {
	const cloudKillable = session("cursor-cloud:bc-draft", true, {
		provider: "cursor-cloud",
		runtime: "cloud",
		status: "active",
	});

	const env = bootInteractive({
		snapshots: [[cloudKillable], [cloudKillable]],
	});
	await settle();

	const firstInput = env.node("cards").byClass("followup-input")[0] as FakeNode;
	firstInput.value = "draft in progress";
	for (const fn of firstInput.listeners.input ?? []) {
		fn({ target: firstInput });
	}
	env.document.activeElement = firstInput;

	env.node("refresh").click();
	await settle();

	const restoredInput = env
		.node("cards")
		.byClass("followup-input")[0] as FakeNode;
	expect(restoredInput).not.toBe(firstInput);
	expect(restoredInput.value).toBe("draft in progress");
	expect(env.focusedNodes.at(-1)).toBe(restoredInput);
});

test("keyboard triage ignores keystrokes while confirm dialog is open, on contentEditable targets, and with modifier keys", async () => {
	const s1 = session("cursor-cloud:bc-kbd", true, {
		provider: "cursor-cloud",
		runtime: "cloud",
		status: "active",
	});
	const env = bootInteractive({ snapshots: [[s1]] });
	await settle();

	const killBtn = env.node("cards").byClass("kill-btn")[0] as FakeNode;
	killBtn.click();
	expect(env.node("confirm-dialog").hidden).toBe(false);
	env.dispatchKey("j");
	expect(env.node("cards").byClass("focused")).toHaveLength(0);

	const cancelBtn = env
		.node("confirm-dialog")
		.byClass("confirm-no")[0] as FakeNode;
	cancelBtn.click();
	expect(env.node("confirm-dialog").hidden).toBe(true);

	env.dispatchKey("j", { tagName: "DIV", isContentEditable: true });
	expect(env.node("cards").byClass("focused")).toHaveLength(0);

	env.dispatchKey("j", { tagName: "BODY" }, { ctrlKey: true });
	env.dispatchKey("j", { tagName: "BODY" }, { metaKey: true });
	env.dispatchKey("j", { tagName: "BODY" }, { altKey: true });
	expect(env.node("cards").byClass("focused")).toHaveLength(0);

	env.dispatchKey("j");
	expect(env.node("cards").byClass("focused")).toHaveLength(1);
});

test("inline keyboard hint bar advertises all MUX-13 triage shortcuts", () => {
	const html = renderMonitorHtml("deadbeef");
	const hintMatch = /<div class="kbd-hint">([^<]+)<\/div>/.exec(html);
	expect(hintMatch).not.toBeNull();
	const hint = hintMatch?.[1] ?? "";
	expect(hint).toContain("j/k");
	expect(hint).toContain("v");
	expect(hint).toContain("o");
	expect(hint).toContain("/ search");
	expect(hint).toContain("p peek");
	expect(hint).toContain("Esc");
	expect(hint).toContain("? shortcuts");
});

function bootKeyboardTriageEnv(options: {
	snapshots: AgentSession[][];
	costSummary?: unknown;
}) {
	const html = renderMonitorHtml("deadbeef");
	const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
	const nodes = new Map<
		string,
		FakeNode & {
			tagName: string;
			focus: () => void;
			blur: () => void;
			scrollIntoView: () => void;
		}
	>();
	const focusedNodes: FakeNode[] = [];
	const blurredNodes: FakeNode[] = [];

	const fakeDocument = {
		title: "Delivery Mission Control",
		activeElement: null as FakeNode | null,
		getElementById: (id: string) => nodes.get(id),
		createElement: (tag: string) => attachFocusHelpers(new FakeNode(tag), tag),
		createElementNS: (_ns: string, tag: string) =>
			attachFocusHelpers(new FakeNode(tag), tag),
		addEventListener: (name: string, fn: (event: unknown) => void) => {
			docListeners[name] = [...(docListeners[name] ?? []), fn];
		},
	};
	const docListeners: Record<string, ((event: unknown) => void)[]> = {};

	function attachFocusHelpers(n: FakeNode, tag: string) {
		const enhanced = n as FakeNode & {
			tagName: string;
			focus: () => void;
			blur: () => void;
			scrollIntoView: () => void;
		};
		enhanced.tagName = tag.toUpperCase();
		enhanced.focus = () => {
			fakeDocument.activeElement = enhanced;
			focusedNodes.push(enhanced);
		};
		enhanced.blur = () => {
			if (fakeDocument.activeElement === enhanced) {
				fakeDocument.activeElement = null;
			}
			blurredNodes.push(enhanced);
		};
		enhanced.scrollIntoView = () => {};
		return enhanced;
	}

	for (const match of html.matchAll(/<([a-z0-9]+)[^>]*\bid="([^"]+)"/gi)) {
		const tag = match[1] as string;
		const id = match[2] as string;
		const node = attachFocusHelpers(new FakeNode(tag.toLowerCase()), tag);
		if (
			id === "collision-radar" ||
			id === "timeline-panel" ||
			id === "confirm-dialog" ||
			id === "guardrails-dialog" ||
			id === "shortcuts-dialog" ||
			id === "monthly-usd-popover" ||
			id === "verdict-drawer" ||
			id === "result-banner" ||
			id === "panel-runs" ||
			id === "panel-digest"
		) {
			node.hidden = true;
		}
		nodes.set(id, node);
	}
	nodes.get("filter-provider")?.appendChild(new FakeNode("option"));
	nodes.get("filter-repo")?.appendChild(new FakeNode("option"));

	const peekFetches: string[] = [];
	let pollIndex = 0;
	const fakeFetch = async (url: string, init?: RequestInit) => {
		if (init?.method === "POST") {
			return {
				ok: true,
				status: 200,
				json: async () => ({ ok: true, status: "sent", message: "ok" }),
			};
		}
		if (url.includes("/peek")) {
			peekFetches.push(url);
			return {
				ok: true,
				status: 200,
				json: async () => ({
					id: "s1",
					available: true,
					source: "test",
					events: [
						{
							ts: "2026-10-29T11:59:00.000Z",
							kind: "tool",
							summary: "Running tests",
						},
					],
				}),
			};
		}
		if (url === "/api/guardrails") {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					enabled: true,
					maxMonthlyUsd: 50,
					maxActiveSessions: 6,
					maxTokensPerMinute: 100000,
					maxSpinningSessions: 2,
					autoKillSpinning: false,
				}),
			};
		}
		if (url.startsWith("/api/runs")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					runs: [],
					summary: {
						totalRuns: 0,
						activeRuns: 0,
						pausedRuns: 0,
						doneRuns: 0,
						pendingInboxCount: 0,
					},
				}),
			};
		}
		if (url.startsWith("/api/digest")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					totalPapercuts: 0,
					clusters: [],
					seedCommands: [],
				}),
			};
		}
		if (url.startsWith("/api/collisions")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					collisions: [],
					warnings: [],
				}),
			};
		}
		if (url.startsWith("/api/timeline")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					window: "24h",
					windowHours: 24,
					windowStart: "2026-10-28T12:00:00.000Z",
					windowEnd: "2026-10-29T12:00:00.000Z",
					totalActiveMs: 0,
					totalHumanWaitMs: 0,
					longestWaitSession: null,
					sessions: [],
				}),
			};
		}
		const current =
			options.snapshots[Math.min(pollIndex, options.snapshots.length - 1)] ??
			[];
		pollIndex++;
		return {
			ok: true,
			status: 200,
			json: async () => ({
				generatedAt: "2026-10-29T12:00:00.000Z",
				providers: [
					{
						provider: "cursor-cloud",
						mode: "available",
						sessionCount: current.length,
					},
				],
				sessions: current,
				...(options.costSummary === undefined
					? {}
					: { costSummary: options.costSummary }),
			}),
		};
	};

	new Function("document", "fetch", "setTimeout", "clearTimeout", script)(
		fakeDocument,
		fakeFetch,
		() => 1,
		() => undefined,
	);

	const dispatchKey = (
		key: string,
		target: Record<string, unknown> = { tagName: "BODY" },
		extra: Record<string, unknown> = {},
	) => {
		let prevented = false;
		for (const fn of docListeners.keydown ?? []) {
			fn({
				key,
				target,
				preventDefault: () => {
					prevented = true;
				},
				...extra,
			});
		}
		return prevented;
	};

	return {
		html,
		script,
		node: (id: string) =>
			nodes.get(id) as FakeNode & {
				tagName: string;
				focus: () => void;
				blur: () => void;
			},
		document: fakeDocument,
		focusedNodes,
		blurredNodes,
		peekFetches,
		dispatchKey,
	};
}

test("MUX-13: / focuses search even with zero visible sessions, p toggles Peek, and ? toggles textContent-only cheatsheet modal", async () => {
	const s1 = session("s-alpha", true, {
		provider: "cursor-cloud",
		runtime: "cloud",
		status: "active",
		task: "alpha task",
	});
	const s2 = session("s-beta", true, {
		provider: "cursor-cloud",
		runtime: "cloud",
		status: "active",
		task: "beta task",
	});
	const env = bootKeyboardTriageEnv({ snapshots: [[s1, s2]] });
	await settle();

	// HTML contains accessible #shortcuts-dialog initially hidden
	expect(env.html).toContain('id="shortcuts-dialog"');
	expect(env.html).toMatch(/id="shortcuts-dialog"[^>]*role="dialog"/);
	expect(env.html).toMatch(/id="shortcuts-dialog"[^>]*aria-modal="true"/);
	expect(env.node("shortcuts-dialog").hidden).toBe(true);

	// `/` focuses #filter-search with preventDefault
	const search = env.node("filter-search");
	expect(env.dispatchKey("/")).toBe(true);
	expect(env.document.activeElement).toBe(search);

	// Even when filter hides all sessions (visibleSessions().length === 0), `/` still focuses #filter-search
	search.value = "no-such-session-match";
	for (const fn of search.listeners.input ?? []) fn({ target: search });
	expect(env.node("kpi-sessions").textContent).toBe("0");
	search.blur();
	expect(env.document.activeElement).toBeNull();
	expect(env.dispatchKey("/")).toBe(true);
	expect(env.document.activeElement).toBe(search);

	// Clear search so both sessions are visible again
	search.value = "";
	for (const fn of search.listeners.input ?? []) fn({ target: search });
	search.blur();
	expect(env.node("kpi-sessions").textContent).toBe("2");

	// On non-Sessions tabs, `/` and `p` do not fire on hidden cards, while `?` still works
	env.node("tab-runs").click();
	await settle();
	expect(env.dispatchKey("/")).toBe(false);
	expect(env.document.activeElement).not.toBe(search);
	expect(env.dispatchKey("p")).toBe(false);
	expect(env.peekFetches).toHaveLength(0);
	expect(env.dispatchKey("?")).toBe(true);
	expect(env.node("shortcuts-dialog").hidden).toBe(false);
	expect(env.dispatchKey("?")).toBe(true);
	expect(env.node("shortcuts-dialog").hidden).toBe(true);

	// Return to Sessions tab, focus first card with `j`, toggle Peek on and off with `p`
	env.node("tab-sessions").click();
	expect(env.dispatchKey("j")).toBe(true);
	expect(env.node("cards").byClass("focused")).toHaveLength(1);

	expect(env.dispatchKey("p")).toBe(true);
	await settle();
	expect(env.peekFetches).toHaveLength(1);
	expect(env.peekFetches[0]).toContain("/api/sessions/s-alpha/peek");
	expect(env.node("cards").byClass("peek-drawer")).toHaveLength(1);
	expect(env.node("cards").byClass("peek-btn")[0]?.textContent).toBe(
		"Hide Peek",
	);
	expect(env.node("cards").byClass("focused")).toHaveLength(1);

	// Second `p` closes Peek consistently with `.peek-btn`
	expect(env.dispatchKey("p")).toBe(true);
	expect(env.node("cards").byClass("peek-drawer")).toHaveLength(0);
	expect(env.node("cards").byClass("peek-btn")[0]?.textContent).toBe("Peek");

	// `?` opens textContent-only cheatsheet modal listing all 8 supported shortcuts
	expect(env.dispatchKey("?")).toBe(true);
	const shortcutsDlg = env.node("shortcuts-dialog");
	expect(shortcutsDlg.hidden).toBe(false);
	const keyLabels = shortcutsDlg
		.byClass("shortcut-key")
		.map((n) => n.textContent);
	for (const k of ["j", "k", "v", "o", "/", "p", "Escape", "?"]) {
		expect(keyLabels).toContain(k);
	}
	expect(shortcutsDlg.byClass("shortcut-desc")).toHaveLength(8);
	for (const forbidden of [
		"innerHTML",
		"outerHTML",
		"insertAdjacentHTML",
		"document.write",
	]) {
		expect(env.script).not.toContain(forbidden);
	}

	// While cheatsheet modal is open, j/k/v/o///p are ignored
	for (const key of ["j", "k", "v", "o", "/", "p"]) {
		expect(env.dispatchKey(key)).toBe(false);
	}
	expect(env.node("cards").byClass("peek-drawer")).toHaveLength(0);

	// Pressing `?` again closes cheatsheet modal
	expect(env.dispatchKey("?")).toBe(true);
	expect(shortcutsDlg.hidden).toBe(true);

	// Re-open with `?` -> Close button closes modal
	expect(env.dispatchKey("?")).toBe(true);
	expect(shortcutsDlg.hidden).toBe(false);
	shortcutsDlg.byClass("shortcuts-close")[0]?.click();
	expect(shortcutsDlg.hidden).toBe(true);

	// Re-open with `?` -> clicking inside .dialog keeps it open, clicking backdrop closes it
	expect(env.dispatchKey("?")).toBe(true);
	expect(shortcutsDlg.hidden).toBe(false);
	const innerBox = shortcutsDlg.byClass("dialog")[0] as FakeNode;
	for (const fn of shortcutsDlg.listeners.click ?? []) fn({ target: innerBox });
	expect(shortcutsDlg.hidden).toBe(false);
	shortcutsDlg.click();
	expect(shortcutsDlg.hidden).toBe(true);
});

test("MUX-13: Escape closes topmost open overlay first without clearing search, then clears and blurs #filter-search", async () => {
	const s1 = session("s-alpha", true, {
		provider: "cursor-cloud",
		runtime: "cloud",
		status: "active",
		task: "alpha task",
	});
	const s2 = session("s-beta", true, {
		provider: "cursor-cloud",
		runtime: "cloud",
		status: "active",
		task: "beta task",
	});
	const env = bootKeyboardTriageEnv({
		snapshots: [[s1, s2]],
		costSummary: {
			month: "2026-10",
			monthlyUsd: 12.0,
			activeTokensPerMinute: null,
			spinningCount: 0,
			measuredSessions: 1,
			unmeasuredSessions: 1,
			byProvider: [
				{
					provider: "cursor-cloud",
					monthlyUsd: 12.0,
					totalTokens: 1_000_000,
					sessionCount: 2,
					measuredSessions: 1,
					unmeasuredSessions: 1,
					pricingNote: "Baseline",
				},
			],
		},
	});
	await settle();

	const search = env.node("filter-search");
	search.value = "alpha";
	for (const fn of search.listeners.input ?? []) fn({ target: search });
	search.focus();
	expect(env.node("kpi-sessions").textContent).toBe("1");

	// Test #shortcuts-dialog dismissed first by Escape without clearing search
	expect(env.dispatchKey("?")).toBe(true);
	expect(env.node("shortcuts-dialog").hidden).toBe(false);
	expect(env.dispatchKey("Escape")).toBe(true);
	expect(env.node("shortcuts-dialog").hidden).toBe(true);
	expect(search.value).toBe("alpha");

	// Stack Peek + Monthly USD popover + Verdict drawer + Guardrails modal + Confirm modal
	expect(env.dispatchKey("j")).toBe(true);
	expect(env.dispatchKey("p")).toBe(true);
	await settle();
	expect(env.node("cards").byClass("peek-drawer")).toHaveLength(1);

	env.node("kpi-monthly-usd").click();
	expect(env.node("monthly-usd-popover").hidden).toBe(false);

	const drawer = env.node("verdict-drawer");
	drawer.appendChild(new FakeNode("div"));
	drawer.hidden = false;

	env.node("guardrails-btn").click();
	await settle();
	expect(env.node("guardrails-dialog").hidden).toBe(false);

	env.node("cards").byClass("kill-btn")[0]?.click();
	expect(env.node("confirm-dialog").hidden).toBe(false);

	// 1. Escape closes #confirm-dialog first
	expect(env.dispatchKey("Escape")).toBe(true);
	expect(env.node("confirm-dialog").hidden).toBe(true);
	expect(env.node("guardrails-dialog").hidden).toBe(false);
	expect(search.value).toBe("alpha");

	// 2. Escape closes #guardrails-dialog even when focus is inside a Guardrails numeric input
	const grInput = env
		.node("guardrails-dialog")
		.byClass("gr-max-usd")[0] as FakeNode;
	expect(
		env.dispatchKey("Escape", grInput as unknown as Record<string, unknown>),
	).toBe(true);
	expect(env.node("guardrails-dialog").hidden).toBe(true);
	expect(drawer.hidden).toBe(false);
	expect(search.value).toBe("alpha");

	// 3. Escape closes #verdict-drawer
	expect(env.dispatchKey("Escape")).toBe(true);
	expect(drawer.hidden).toBe(true);
	expect(env.node("monthly-usd-popover").hidden).toBe(false);
	expect(search.value).toBe("alpha");

	// 4. Escape closes #monthly-usd-popover and refocuses #kpi-monthly-usd
	expect(env.dispatchKey("Escape")).toBe(true);
	expect(env.node("monthly-usd-popover").hidden).toBe(true);
	expect(env.document.activeElement).toBe(env.node("kpi-monthly-usd"));
	expect(env.node("cards").byClass("peek-drawer")).toHaveLength(1);
	expect(search.value).toBe("alpha");

	// 5. Escape closes visible Peek panel without clearing search
	expect(env.dispatchKey("Escape")).toBe(true);
	expect(env.node("cards").byClass("peek-drawer")).toHaveLength(0);
	expect(env.node("cards").byClass("peek-btn")[0]?.textContent).toBe("Peek");
	expect(search.value).toBe("alpha");
	expect(env.node("kpi-sessions").textContent).toBe("1");

	// 6. With no overlay open, Escape clears #filter-search (restoring all sessions) and blurs it
	search.focus();
	expect(
		env.dispatchKey("Escape", search as unknown as Record<string, unknown>),
	).toBe(true);
	expect(search.value).toBe("");
	expect(env.node("kpi-sessions").textContent).toBe("2");
	expect(env.document.activeElement).toBeNull();
	expect(env.blurredNodes).toContain(search);

	// 7. Focusing empty #filter-search with `/` and pressing Escape blurs it
	expect(env.dispatchKey("/")).toBe(true);
	expect(env.document.activeElement).toBe(search);
	expect(
		env.dispatchKey("Escape", search as unknown as Record<string, unknown>),
	).toBe(true);
	expect(env.document.activeElement).toBeNull();
});

test("MUX-13: editable targets, open confirm/guardrails modals, and modifier keys ignore non-Escape shortcuts", async () => {
	const s1 = session("cursor-cloud:bc-edit", true, {
		provider: "cursor-cloud",
		runtime: "cloud",
		status: "active",
	});
	const env = bootKeyboardTriageEnv({ snapshots: [[s1]] });
	await settle();

	const search = env.node("filter-search");
	const followupInput = env
		.node("cards")
		.byClass("followup-input")[0] as FakeNode;
	const nonEscapeShortcuts = ["/", "p", "j", "k", "v", "o", "?"];

	// Focus inside #filter-search, .followup-input, textarea, select, and contentEditable ignores all non-Escape shortcuts
	const editableTargets: Record<string, unknown>[] = [
		search as unknown as Record<string, unknown>,
		followupInput as unknown as Record<string, unknown>,
		{ tagName: "TEXTAREA" },
		{ tagName: "SELECT" },
		{ tagName: "DIV", isContentEditable: true },
	];
	for (const target of editableTargets) {
		for (const key of nonEscapeShortcuts) {
			expect(env.dispatchKey(key, target)).toBe(false);
		}
	}
	expect(env.node("cards").byClass("focused")).toHaveLength(0);
	expect(env.node("shortcuts-dialog").hidden).toBe(true);
	expect(env.peekFetches).toHaveLength(0);

	// Guardrails numeric input ignores all non-Escape shortcuts while still allowing Escape
	env.node("guardrails-btn").click();
	await settle();
	const grNumInput = env
		.node("guardrails-dialog")
		.byClass("gr-max-usd")[0] as FakeNode;
	for (const key of nonEscapeShortcuts) {
		expect(
			env.dispatchKey(key, grNumInput as unknown as Record<string, unknown>),
		).toBe(false);
		expect(env.dispatchKey(key)).toBe(false);
	}
	expect(env.node("shortcuts-dialog").hidden).toBe(true);
	expect(
		env.dispatchKey("Escape", grNumInput as unknown as Record<string, unknown>),
	).toBe(true);
	expect(env.node("guardrails-dialog").hidden).toBe(true);

	// Confirm dialog ignores all non-Escape shortcuts including `?`, while Escape closes it
	env.node("cards").byClass("kill-btn")[0]?.click();
	expect(env.node("confirm-dialog").hidden).toBe(false);
	for (const key of nonEscapeShortcuts) {
		expect(env.dispatchKey(key)).toBe(false);
	}
	expect(env.node("shortcuts-dialog").hidden).toBe(true);
	expect(env.dispatchKey("Escape")).toBe(true);
	expect(env.node("confirm-dialog").hidden).toBe(true);

	// Modifier keys ignore all shortcuts including Escape
	for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
		for (const key of [...nonEscapeShortcuts, "Escape"]) {
			expect(env.dispatchKey(key, { tagName: "BODY" }, mod)).toBe(false);
		}
	}
	expect(env.node("cards").byClass("focused")).toHaveLength(0);
	expect(env.node("shortcuts-dialog").hidden).toBe(true);
});

test("refreshTimeline drops out-of-order stale window responses and aborts prior timeline fetches", async () => {
	const html = renderMonitorHtml();
	const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
	const nodes = new Map<string, FakeNode>();
	for (const match of html.matchAll(/id="([^"]+)"/g)) {
		const id = match[1] as string;
		const node = new FakeNode("div");
		if (id === "collision-radar" || id === "timeline-panel") {
			node.hidden = true;
		}
		nodes.set(id, node);
	}
	nodes.get("filter-provider")?.appendChild(new FakeNode("option"));
	const document = {
		getElementById: (id: string) => nodes.get(id),
		createElement: (tag: string) => new FakeNode(tag),
	};

	const timelineSignals: AbortSignal[] = [];
	let resolveSlow24h: ((value: unknown) => void) | undefined;
	const slow24hPromise = new Promise((resolve) => {
		resolveSlow24h = resolve;
	});

	const report24h: TimelineReport = {
		generatedAt: "2026-10-29T12:00:00.000Z",
		window: "24h",
		windowHours: 24,
		windowStart: "2026-10-28T12:00:00.000Z",
		windowEnd: "2026-10-29T12:00:00.000Z",
		totalActiveMs: 0,
		totalHumanWaitMs: 1_800_000,
		longestWaitSession: null,
		sessions: [],
	};
	const report7d: TimelineReport = {
		...report24h,
		window: "7d",
		windowHours: 168,
		windowStart: "2026-10-22T12:00:00.000Z",
		totalHumanWaitMs: 7_200_000,
	};

	const fakeFetch = async (url: string, init?: RequestInit) => {
		if (url.startsWith("/api/timeline")) {
			if (init?.signal) timelineSignals.push(init.signal);
			if (url.includes("window=24h")) {
				return {
					ok: true,
					status: 200,
					json: async () => slow24hPromise,
				};
			}
			return {
				ok: true,
				status: 200,
				json: async () => report7d,
			};
		}
		if (url.startsWith("/api/collisions")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					collisions: [],
					warnings: [],
				}),
			};
		}
		return {
			ok: true,
			status: 200,
			json: async () => ({
				generatedAt: "2026-10-29T12:00:00.000Z",
				providers: [
					{ provider: "delivery", mode: "available", sessionCount: 1 },
				],
				sessions: [session("A", false)],
			}),
		};
	};

	new Function("document", "fetch", "setInterval", "clearInterval", script)(
		document,
		fakeFetch,
		() => 1,
		() => undefined,
	);
	await settle();

	const node = (id: string) => nodes.get(id) as FakeNode;
	// Open timeline (fires slow 24h request), then immediately switch to 7d
	node("view-timeline").click();
	node("timeline-7d").click();
	await settle();

	expect(timelineSignals).toHaveLength(2);
	expect(timelineSignals[0]?.aborted).toBe(true);
	expect(node("timeline-summary").textContent).toContain("Human wait: 2h 0m");

	// Resolve stale 24h response after 7d already rendered -> must be dropped
	resolveSlow24h?.(report24h);
	await settle();
	expect(node("timeline-summary").textContent).toContain("Human wait: 2h 0m");
	expect(node("timeline-summary").textContent).not.toContain("30m");
});

test("transient /api/collisions failure preserves existing Collision Radar banner until a valid empty report arrives", async () => {
	const html = renderMonitorHtml();
	const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
	const nodes = new Map<string, FakeNode>();
	for (const match of html.matchAll(/id="([^"]+)"/g)) {
		const id = match[1] as string;
		const node = new FakeNode("div");
		if (id === "collision-radar" || id === "timeline-panel") {
			node.hidden = true;
		}
		nodes.set(id, node);
	}
	nodes.get("filter-provider")?.appendChild(new FakeNode("option"));
	const document = {
		getElementById: (id: string) => nodes.get(id),
		createElement: (tag: string) => new FakeNode(tag),
	};

	let collisionCall = 0;
	const activeCollision: CollisionReport = {
		generatedAt: "2026-10-29T12:00:00.000Z",
		collisions: [
			{
				repo: "delivery",
				path: "src/shared.ts",
				severity: "high",
				sessions: [
					{ id: "s1", provider: "delivery", task: "A" },
					{ id: "s2", provider: "claude-code", task: "B" },
				],
			},
		],
		warnings: [],
	};

	const fakeFetch = async (url: string) => {
		if (url.startsWith("/api/collisions")) {
			collisionCall += 1;
			if (collisionCall === 1) {
				return { ok: true, status: 200, json: async () => activeCollision };
			}
			if (collisionCall === 2) {
				return { ok: false, status: 500, json: async () => ({}) };
			}
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:06.000Z",
					collisions: [],
					warnings: [],
				}),
			};
		}
		return {
			ok: true,
			status: 200,
			json: async () => ({
				generatedAt: "2026-10-29T12:00:00.000Z",
				providers: [
					{ provider: "delivery", mode: "available", sessionCount: 1 },
				],
				sessions: [session("A", false)],
			}),
		};
	};

	new Function("document", "fetch", "setInterval", "clearInterval", script)(
		document,
		fakeFetch,
		() => 1,
		() => undefined,
	);
	await settle();

	const node = (id: string) => nodes.get(id) as FakeNode;
	expect(node("collision-radar").hidden).toBe(false);
	expect(node("collision-radar").textContent).toContain("src/shared.ts");

	// Second refresh hits transient HTTP 500 on /api/collisions -> banner MUST stay visible
	node("refresh").click();
	await settle();
	expect(node("collision-radar").hidden).toBe(false);
	expect(node("collision-radar").textContent).toContain("src/shared.ts");

	// Third refresh returns valid empty collisions -> banner hides cleanly
	node("refresh").click();
	await settle();
	expect(node("collision-radar").hidden).toBe(true);
});

function bootWithTimers(
	options: {
		filters?: Record<string, string>;
		initialHidden?: boolean;
	} = {},
) {
	const html = renderMonitorHtml();
	const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
	const nodes = new Map<string, FakeNode>();
	for (const match of html.matchAll(/id="([^"]+)"/g)) {
		const id = match[1] as string;
		const node = new FakeNode("div");
		if (id === "collision-radar" || id === "timeline-panel") {
			node.hidden = true;
		}
		nodes.set(id, node);
	}
	nodes.get("filter-provider")?.appendChild(new FakeNode("option"));
	for (const [id, value] of Object.entries(options.filters ?? {})) {
		(nodes.get(id) as FakeNode).value = value;
	}

	const docListeners: Record<string, ((event: unknown) => void)[]> = {};
	const fakeDocument = {
		hidden: options.initialHidden ?? false,
		title: "Delivery Mission Control",
		getElementById: (id: string) => nodes.get(id),
		createElement: (tag: string) => new FakeNode(tag),
		addEventListener: (name: string, fn: (event: unknown) => void) => {
			docListeners[name] = [...(docListeners[name] ?? []), fn];
		},
	};

	const gets: string[] = [];
	let nextTimerId = 1;
	const activeTimers = new Map<number, { fn: () => void; delay: number }>();
	const scheduledDelays: number[] = [];
	const clearedTimers: number[] = [];

	const fakeSetTimeout = (fn: () => void, delay: number) => {
		const id = nextTimerId++;
		activeTimers.set(id, { fn, delay });
		scheduledDelays.push(delay);
		return id;
	};
	const fakeClearTimeout = (id: number) => {
		clearedTimers.push(id);
		activeTimers.delete(id);
	};

	const fakeFetch = async (url: string) => {
		gets.push(url);
		if (url.startsWith("/api/collisions")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					collisions: [],
					warnings: [],
				}),
			};
		}
		if (url.startsWith("/api/runs")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					runs: [],
					inbox: [],
				}),
			};
		}
		return {
			ok: true,
			status: 200,
			json: async () => ({
				generatedAt: "2026-10-29T12:00:00.000Z",
				providers: [
					{ provider: "delivery", mode: "available", sessionCount: 1 },
				],
				sessions: [session("A", false)],
			}),
		};
	};

	new Function("document", "fetch", "setTimeout", "clearTimeout", script)(
		fakeDocument,
		fakeFetch,
		fakeSetTimeout,
		fakeClearTimeout,
	);

	const dispatchVisibility = (hidden: boolean) => {
		fakeDocument.hidden = hidden;
		for (const fn of docListeners.visibilitychange ?? []) fn({});
	};
	const dispatchAutoRefresh = (checked: boolean) => {
		const toggle = nodes.get("auto-refresh") as FakeNode;
		toggle.checked = checked;
		for (const fn of toggle.listeners.change ?? []) fn({ target: toggle });
	};
	const runNextTimer = () => {
		const first = activeTimers.entries().next();
		if (first.done) return false;
		const [id, entry] = first.value;
		activeTimers.delete(id);
		entry.fn();
		return true;
	};

	return {
		html,
		script,
		node: (id: string) => nodes.get(id) as FakeNode,
		gets,
		activeTimers,
		scheduledDelays,
		clearedTimers,
		dispatchVisibility,
		dispatchAutoRefresh,
		runNextTimer,
	};
}

test("auto-refresh defaults to 10s label and 10000ms schedule, pauses while document.hidden is true, and refreshes on visibility restore", async () => {
	const ui = bootWithTimers();
	await settle();

	expect(ui.html).toContain("Auto-refresh 10s");
	expect(ui.html).not.toContain("Auto-refresh 3s");
	expect(ui.scheduledDelays).toEqual([10000]);
	expect(ui.activeTimers.size).toBe(1);
	const sessionFetches = () =>
		ui.gets.filter((u) => u.startsWith("/api/sessions"));
	expect(sessionFetches()).toEqual(["/api/sessions"]);

	// Hide tab -> pending timer is cleared and no background polls are scheduled
	ui.dispatchVisibility(true);
	expect(ui.activeTimers.size).toBe(0);
	expect(ui.clearedTimers.length).toBeGreaterThanOrEqual(1);
	expect(sessionFetches()).toHaveLength(1);

	// Even if auto-refresh is toggled while hidden, no timer is scheduled until visible
	ui.dispatchAutoRefresh(false);
	ui.dispatchAutoRefresh(true);
	expect(ui.activeTimers.size).toBe(0);

	// Return to visible while auto-refresh is enabled -> immediate refresh and 10s schedule resumes
	ui.dispatchVisibility(false);
	await settle();
	expect(sessionFetches()).toHaveLength(2);
	expect(sessionFetches()[1]).toBe("/api/sessions");
	expect(ui.activeTimers.size).toBe(1);
	expect(ui.scheduledDelays[ui.scheduledDelays.length - 1]).toBe(10000);

	// Firing the 10s timer while visible polls again
	expect(ui.runNextTimer()).toBe(true);
	await settle();
	expect(sessionFetches()).toHaveLength(3);

	// Disable auto-refresh -> hiding and returning to visible does NOT fire a background fetch
	ui.dispatchAutoRefresh(false);
	expect(ui.activeTimers.size).toBe(0);
	ui.dispatchVisibility(true);
	ui.dispatchVisibility(false);
	await settle();
	expect(sessionFetches()).toHaveLength(3);
	expect(ui.activeTimers.size).toBe(0);
});

test("clicking manual Refresh sends refresh=1 while preserving filters and keeping textContent-only DOM safety", async () => {
	const ui = bootWithTimers({ filters: { "filter-provider": "delivery" } });
	await settle();

	const sessionFetches = () =>
		ui.gets.filter((u) => u.startsWith("/api/sessions"));
	expect(sessionFetches()).toEqual(["/api/sessions?provider=delivery"]);

	ui.node("refresh").click();
	await settle();
	expect(sessionFetches()).toEqual([
		"/api/sessions?provider=delivery",
		"/api/sessions?provider=delivery&refresh=1",
	]);

	// No HTML-injecting APIs in rendered dashboard script
	for (const forbidden of [
		"innerHTML",
		"outerHTML",
		"insertAdjacentHTML",
		"document.write",
	]) {
		expect(ui.script).not.toContain(forbidden);
	}
});

test("HTTP 403 from Open or another POST action displays a plain-text reload instruction without HTML injection", async () => {
	const ideSession: AgentSession = {
		id: "cursor-ide:comp-403",
		provider: "cursor-ide",
		runtime: "ide",
		status: "active",
		startedAt: "2026-10-29T11:30:00.000Z",
		durationSeconds: 300,
		task: "Cursor IDE chat",
		currentActivity: "Editing",
		tokens: { available: false, reason: "none" },
		capabilities: {
			canKill: false,
			killReason: "Cursor IDE sessions are read-only",
			hasTokens: false,
			hasLiveActivity: true,
		},
	};
	const killable = session("delivery:r1:W-403", true);

	// 1. Open returns HTTP 403 with CSRF error payload
	const openCsrf = bootMissionControl({
		sessions: [ideSession],
		onPost: () => ({
			ok: false,
			status: 403,
			body: { error: "Missing or invalid CSRF token" },
		}),
	});
	await settle();
	openCsrf.node("cards").byClass("open-btn")[0]?.click();
	await settle();
	expect(openCsrf.posts).toHaveLength(1);
	expect(openCsrf.posts[0]?.url).toBe(
		`/api/sessions/${encodeURIComponent("cursor-ide:comp-403")}/open`,
	);
	expect(openCsrf.node("result-banner").hidden).toBe(false);
	expect(openCsrf.node("result-banner").textContent).toMatch(/reload/i);
	expect(openCsrf.node("result-banner").textContent).toContain(
		"Missing or invalid CSRF token",
	);

	// 2. Another POST action (Kill) returns HTTP 403 with generic Forbidden message (no literal "csrf") and hostile markup
	const hostile = '<img src=x onerror="alert(1)">';
	const generic403 = bootMissionControl({
		sessions: [killable],
		onPost: () => ({
			ok: false,
			status: 403,
			body: { error: `Forbidden ${hostile}` },
		}),
	});
	await settle();
	generic403.node("cards").byClass("kill-btn")[0]?.click();
	generic403.node("confirm-dialog").byClass("confirm-yes")[0]?.click();
	await settle();
	expect(generic403.posts).toHaveLength(1);
	expect(generic403.node("result-banner").hidden).toBe(false);
	expect(generic403.node("result-banner").textContent).toMatch(/reload/i);
	expect(generic403.node("result-banner").textContent).toContain(hostile);
	for (const forbidden of [
		"innerHTML",
		"outerHTML",
		"insertAdjacentHTML",
		"document.write",
	]) {
		expect(generic403.script).not.toContain(forbidden);
	}

	// 3. Non-JSON HTTP 403 body falls back to "HTTP 403" plus reload guidance without throwing on res.json()
	const nonJson403 = bootMissionControl({
		sessions: [ideSession],
		onPost: () => ({
			ok: false,
			status: 403,
			jsonError: new SyntaxError("Unexpected token '<'"),
		}),
	});
	await settle();
	nonJson403.node("cards").byClass("open-btn")[0]?.click();
	await settle();
	expect(nonJson403.posts).toHaveLength(1);
	expect(nonJson403.node("result-banner").hidden).toBe(false);
	expect(nonJson403.node("result-banner").textContent).toContain("HTTP 403");
	expect(nonJson403.node("result-banner").textContent).toMatch(/reload/i);

	// 4. HTTP 403 message that already mentions "reload" does not append duplicate reload hint
	const alreadyMentionsReload = bootMissionControl({
		sessions: [ideSession],
		onPost: () => ({
			ok: false,
			status: 403,
			body: { error: "Session expired — please reload the dashboard" },
		}),
	});
	await settle();
	alreadyMentionsReload.node("cards").byClass("open-btn")[0]?.click();
	await settle();
	expect(alreadyMentionsReload.posts).toHaveLength(1);
	const dupText = alreadyMentionsReload.node("result-banner").textContent;
	expect(alreadyMentionsReload.node("result-banner").hidden).toBe(false);
	expect(dupText).toContain("Session expired — please reload the dashboard");
	expect(dupText.match(/reload/gi)).toHaveLength(1);
	expect(dupText).not.toContain("refresh the session CSRF token");
});

test("recency-bounded unviewed completions include recent provider-flagged finished and idle sessions, honor attention.updatedAt precedence, and exclude stale (>24h), unflagged, and invalid-timestamp sessions", async () => {
	// Snapshot generatedAt in bootInteractive is 2026-10-29T12:00:00.000Z
	const recentUnviewed = session("recent-unviewed", false, {
		status: "finished",
		startedAt: "2026-10-29T11:30:00.000Z",
		durationSeconds: 300,
		attention: {
			state: "finished_unviewed",
			reason: "Finished 25m ago",
		},
	});
	const exact24hUnviewed = session("boundary-24h", false, {
		status: "finished",
		startedAt: "2026-10-28T11:00:00.000Z",
		durationSeconds: 3600,
		attention: {
			state: "finished_unviewed",
			reason: "Finished exactly 24h ago",
		},
	});
	const recentIdleClaudeCode = session("claude-code:idle-recent", false, {
		provider: "claude-code",
		status: "idle",
		startedAt: "2026-10-29T11:55:00.000Z",
		durationSeconds: 60,
		attention: {
			state: "finished_unviewed",
			reason: "Turn finished — not yet viewed",
		},
	});
	const recentIdleCursorIde = session("cursor-ide:idle-recent", false, {
		provider: "cursor-ide",
		runtime: "ide",
		status: "idle",
		startedAt: "2026-10-29T11:50:00.000Z",
		durationSeconds: 120,
		attention: {
			state: "finished_unviewed",
			reason: "Composer finished — not yet viewed",
		},
	});
	const validUpdatedAtOverridesStaleStart = session(
		"valid-att-updated",
		false,
		{
			provider: "claude-code",
			status: "idle",
			startedAt: "2026-10-26T00:00:00.000Z",
			durationSeconds: 60,
			attention: {
				state: "finished_unviewed",
				reason: "Recent attention.updatedAt overrides old startedAt",
				updatedAt: "2026-10-29T11:45:00.000Z",
			} as unknown as AgentSession["attention"],
		},
	);
	const staleUpdatedAtOverridesRecentStart = session(
		"stale-att-updated",
		false,
		{
			status: "finished",
			startedAt: "2026-10-29T11:55:00.000Z",
			durationSeconds: 60,
			attention: {
				state: "finished_unviewed",
				reason: "Stale attention.updatedAt overrides recent startedAt",
				updatedAt: "2026-10-28T11:59:59.000Z",
			} as unknown as AgentSession["attention"],
		},
	);
	const staleOver24h = session("stale-over-24h", false, {
		status: "finished",
		startedAt: "2026-10-28T10:59:59.000Z",
		durationSeconds: 3600,
		attention: {
			state: "finished_unviewed",
			reason: "Finished 24h+1s ago",
		},
	});
	const staleIdleOver24h = session("stale-idle-over-24h", false, {
		provider: "cursor-ide",
		runtime: "ide",
		status: "idle",
		startedAt: "2026-10-28T10:59:59.000Z",
		durationSeconds: 3600,
		attention: {
			state: "finished_unviewed",
			reason: "Idle finished_unviewed >24h ago",
		},
	});
	const finishedNoAttention = session("finished-no-attention", false, {
		status: "finished",
		startedAt: "2026-10-29T11:55:00.000Z",
		durationSeconds: 60,
	});
	const idleNoAttention = session("idle-no-attention", false, {
		provider: "claude-code",
		status: "idle",
		startedAt: "2026-10-29T11:55:00.000Z",
		durationSeconds: 60,
	});
	const invalidStartedAt = session("invalid-started-at", false, {
		status: "finished",
		startedAt: "not-a-valid-date",
		durationSeconds: 60,
		attention: {
			state: "finished_unviewed",
			reason: "Corrupt startedAt",
		},
	});
	const invalidAttentionUpdatedAt = session("invalid-att-updated", false, {
		status: "finished",
		startedAt: "2026-10-29T11:55:00.000Z",
		durationSeconds: 60,
		attention: {
			state: "finished_unviewed",
			reason: "Corrupt attention.updatedAt",
			updatedAt: "not-a-date",
		} as unknown as AgentSession["attention"],
	});
	const emptyAttentionUpdatedAt = session("empty-att-updated", false, {
		status: "finished",
		startedAt: "2026-10-29T11:55:00.000Z",
		durationSeconds: 60,
		attention: {
			state: "finished_unviewed",
			reason: "Empty attention.updatedAt fails closed",
			updatedAt: "",
		} as unknown as AgentSession["attention"],
	});

	const env = bootInteractive({
		snapshots: [
			[
				recentUnviewed,
				exact24hUnviewed,
				recentIdleClaudeCode,
				recentIdleCursorIde,
				validUpdatedAtOverridesStaleStart,
				staleUpdatedAtOverridesRecentStart,
				staleOver24h,
				staleIdleOver24h,
				finishedNoAttention,
				idleNoAttention,
				invalidStartedAt,
				invalidAttentionUpdatedAt,
				emptyAttentionUpdatedAt,
			],
		],
	});
	await settle();

	expect(env.node("kpi-attention").textContent).toBe("5");
	expect(env.node("count-unviewed").textContent).toBe("5");
	expect(env.document.title).toBe("(5!) Delivery Mission Control");
	expect(
		env
			.node("cards")
			.byClass("card")
			.filter((c) => c.className.split(" ").includes("unviewed")),
	).toHaveLength(5);
	expect(env.node("cards").byClass("view-btn")).toHaveLength(5);

	// Unviewed filter shows only the five recent provider-flagged sessions
	env.node("filter-unviewed").click();
	expect(env.node("kpi-sessions").textContent).toBe("5");
	expect(env.node("cards").textContent).toContain("recent-unviewed");
	expect(env.node("cards").textContent).toContain("boundary-24h");
	expect(env.node("cards").textContent).toContain("claude-code:idle-recent");
	expect(env.node("cards").textContent).toContain("cursor-ide:idle-recent");
	expect(env.node("cards").textContent).toContain("valid-att-updated");
	expect(env.node("cards").textContent).not.toContain("stale-att-updated");
	expect(env.node("cards").textContent).not.toContain("stale-over-24h");
	expect(env.node("cards").textContent).not.toContain("stale-idle-over-24h");
	expect(env.node("cards").textContent).not.toContain("finished-no-attention");
	expect(env.node("cards").textContent).not.toContain("idle-no-attention");
	expect(env.node("cards").textContent).not.toContain("invalid-started-at");
	expect(env.node("cards").textContent).not.toContain("invalid-att-updated");
	expect(env.node("cards").textContent).not.toContain("empty-att-updated");

	// Dismissing an idle claude-code session via Mark viewed persists to delivery-monitor:viewed and clears counts/title
	const claudeCard = env
		.node("cards")
		.byClass("card")
		.find((c) => c.textContent.includes("claude-code:idle-recent"));
	expect(claudeCard).toBeDefined();
	claudeCard?.byClass("view-btn")[0]?.click();
	expect(env.node("count-unviewed").textContent).toBe("4");
	expect(env.node("kpi-attention").textContent).toBe("4");
	expect(env.document.title).toBe("(4!) Delivery Mission Control");
	expect(env.store["delivery-monitor:viewed"]).toContain(
		"claude-code:idle-recent",
	);

	// Dismissing remaining unviewed sessions clears all counts and title
	for (let remaining = 3; remaining >= 0; remaining--) {
		env.node("cards").byClass("view-btn")[0]?.click();
		expect(env.node("count-unviewed").textContent).toBe(String(remaining));
		expect(env.node("kpi-attention").textContent).toBe(String(remaining));
	}
	expect(env.store["delivery-monitor:viewed"]).toContain("recent-unviewed");
	expect(env.store["delivery-monitor:viewed"]).toContain(
		"cursor-ide:idle-recent",
	);
	expect(env.document.title).toBe("Delivery Mission Control");
});

test("Cards | Timeline switch lives inside #panel-sessions, is absent from top header, hides on non-Sessions tabs, and toggles Cards vs Timeline", async () => {
	const ui = bootMissionControl({
		sessions: [session("A", true)],
	});
	await settle();

	const headerMatch = /<header class="topbar">([\s\S]*?)<\/header>/.exec(
		ui.html,
	);
	expect(headerMatch).not.toBeNull();
	expect(headerMatch?.[1]).not.toContain("view-cards");
	expect(headerMatch?.[1]).not.toContain("view-timeline");
	expect(headerMatch?.[1]).not.toContain("view-toggle");

	const sessionsPanelMatch =
		/<div id="panel-sessions"[\s\S]*?(?=<div id="panel-runs")/.exec(ui.html);
	expect(sessionsPanelMatch).not.toBeNull();
	expect(sessionsPanelMatch?.[0]).toContain('id="view-cards"');
	expect(sessionsPanelMatch?.[0]).toContain('id="view-timeline"');

	expect(ui.node("panel-sessions").hidden).toBe(false);
	expect(ui.node("panel-runs").hidden).toBe(true);
	expect(ui.node("panel-digest").hidden).toBe(true);

	ui.node("view-timeline").click();
	await settle();
	expect(ui.node("cards").hidden).toBe(true);
	expect(ui.node("timeline-panel").hidden).toBe(false);

	ui.node("tab-runs").click();
	await settle();
	expect(ui.node("panel-sessions").hidden).toBe(true);
	expect(ui.node("panel-runs").hidden).toBe(false);

	ui.node("tab-digest").click();
	await settle();
	expect(ui.node("panel-sessions").hidden).toBe(true);
	expect(ui.node("panel-digest").hidden).toBe(false);

	ui.node("tab-sessions").click();
	await settle();
	expect(ui.node("panel-sessions").hidden).toBe(false);

	ui.node("view-cards").click();
	expect(ui.node("cards").hidden).toBe(false);
	expect(ui.node("timeline-panel").hidden).toBe(true);
});

test("session cards omit raw camelCase capability chips while preserving Kill, Peek, Open, token, and delivery controls", async () => {
	const deliverySession = session("A", true, {
		tokens: { available: true, totalTokens: 1500 },
		capabilities: {
			canKill: true,
			hasTokens: true,
			hasLiveActivity: true,
		},
		delivery: { runId: "run1", key: "A", sandboxed: true },
	});
	const readOnlySession = session("B", false, {
		provider: "cursor-ide",
		runtime: "ide",
		tokens: { available: false, reason: "No token metric" },
		capabilities: {
			canKill: false,
			killReason: "Cursor IDE sessions are read-only",
			hasTokens: false,
			hasLiveActivity: false,
		},
		delivery: undefined,
	});

	const { node } = boot([deliverySession, readOnlySession]);
	await settle();

	const cardsRoot = node("cards");
	expect(cardsRoot.byClass("cap")).toHaveLength(0);
	const cards = cardsRoot.byClass("card");
	expect(cards).toHaveLength(2);
	for (const card of cards) {
		expect(card.textContent).not.toContain("canKill");
		expect(card.textContent).not.toContain("hasTokens");
		expect(card.textContent).not.toContain("hasLiveActivity");
	}
	expect(cards[0]?.textContent).toContain("run1 / A");
	expect(cards[0]?.textContent).toContain("1,500 tokens");
	expect(cards[1]?.byClass("card-sub")).toHaveLength(0);
	expect(cards[1]?.textContent).toContain("Unavailable");

	const killBtns = cardsRoot.byClass("kill-btn");
	expect(killBtns).toHaveLength(2);
	expect(killBtns[0]?.disabled).toBe(false);
	expect(killBtns[1]?.disabled).toBe(true);
	expect(killBtns[1]?.title).toBe("Cursor IDE sessions are read-only");
	expect(cardsRoot.byClass("peek-btn")).toHaveLength(2);
	expect(cardsRoot.byClass("open-btn")).toHaveLength(2);
});

test("provider-strip renders interactive button pills with plain-text status tooltips, aria-pressed toggle filtering, and dropdown sync", async () => {
	const deliverySess = session("delivery:r1:A", true, { provider: "delivery" });
	const cloudSess = session("cursor-cloud:c1", true, {
		provider: "cursor-cloud",
		runtime: "cloud",
	});
	const providers = [
		{ provider: "delivery", mode: "available", sessionCount: 1 },
		{
			provider: "cursor-cloud",
			mode: "degraded",
			sessionCount: 1,
			message: "HTTP 429 rate limited",
		},
		{
			provider: "claude-code",
			mode: "failed",
			sessionCount: 0,
			message: "permission denied",
		},
		{
			provider: "codex-cli",
			mode: "absent",
			sessionCount: 0,
			message: "not installed",
		},
	];

	const ui = boot(
		[deliverySess, cloudSess],
		undefined,
		{},
		{
			providers,
			filterByProvider: true,
		},
	);
	await settle();

	const chips = () => ui.node("provider-strip").byClass("provider-chip");
	expect(chips()).toHaveLength(4);
	for (const chip of chips()) {
		expect(chip.tag).toBe("button");
		expect(chip.getAttribute("type")).toBe("button");
		expect(chip.getAttribute("aria-pressed")).toBe("false");
		expect(chip.className.split(" ")).not.toContain("active");
	}

	expect(chips()[0]?.title).toContain("delivery");
	expect(chips()[0]?.title).toContain("ok");
	expect(chips()[0]?.title).toContain("1 session");
	expect(chips()[0]?.getAttribute("title")).toBe(chips()[0]?.title ?? null);

	expect(chips()[1]?.title).toContain("cursor-cloud");
	expect(chips()[1]?.title).toContain("degraded");
	expect(chips()[1]?.title).toContain("HTTP 429 rate limited");

	expect(chips()[2]?.title).toContain("claude-code");
	expect(chips()[2]?.title).toContain("failed");
	expect(chips()[2]?.title).toContain("permission denied");

	expect(chips()[3]?.title).toContain("codex-cli");
	expect(chips()[3]?.title).toContain("absent");
	expect(chips()[3]?.title).toContain("not installed");

	// First click on cursor-cloud filters to cursor-cloud and marks chip active + aria-pressed="true"
	chips()[1]?.click();
	expect(ui.node("filter-provider").value).toBe("cursor-cloud");
	expect(chips()[1]?.getAttribute("aria-pressed")).toBe("true");
	expect(chips()[1]?.className.split(" ")).toContain("active");
	expect(chips()[0]?.getAttribute("aria-pressed")).toBe("false");
	await settle();

	expect(ui.gets).toContain("/api/sessions?provider=cursor-cloud");
	expect(ui.node("cards").byClass("card")).toHaveLength(1);
	expect(ui.node("cards").textContent).toContain("cursor-cloud");
	expect(chips()[1]?.getAttribute("aria-pressed")).toBe("true");
	expect(chips()[1]?.className.split(" ")).toContain("active");

	// Second click on active cursor-cloud clears the provider filter
	chips()[1]?.click();
	expect(ui.node("filter-provider").value).toBe("");
	expect(chips()[1]?.getAttribute("aria-pressed")).toBe("false");
	expect(chips()[1]?.className.split(" ")).not.toContain("active");
	await settle();

	const sessionGets = ui.gets.filter((u) => u.startsWith("/api/sessions"));
	expect(sessionGets.at(-1)).toBe("/api/sessions");
	expect(ui.node("cards").byClass("card")).toHaveLength(2);

	// Clicking a chip when #filter-provider lacks that <option> still adds it cleanly and filters
	ui.node("filter-provider").replaceChildren();
	chips()[2]?.click();
	expect(ui.node("filter-provider").value).toBe("claude-code");
	expect(
		ui.node("filter-provider").children.some((o) => o.value === "claude-code"),
	).toBe(true);
	await settle();
	expect(ui.gets).toContain("/api/sessions?provider=claude-code");
	expect(chips()[2]?.getAttribute("aria-pressed")).toBe("true");

	// Changing #filter-provider dropdown directly syncs provider-chip pressed state
	const select = ui.node("filter-provider");
	select.value = "delivery";
	for (const fn of select.listeners.change ?? []) fn({ target: select });
	expect(chips()[0]?.getAttribute("aria-pressed")).toBe("true");
	expect(chips()[0]?.className.split(" ")).toContain("active");
	expect(chips()[2]?.getAttribute("aria-pressed")).toBe("false");
	await settle();
	expect(ui.gets).toContain("/api/sessions?provider=delivery");
	expect(chips()[0]?.getAttribute("aria-pressed")).toBe("true");
	expect(chips()[0]?.className.split(" ")).toContain("active");

	// Reset filters clears active provider chip
	ui.node("filter-reset").click();
	await settle();
	expect(ui.node("filter-provider").value).toBe("");
	for (const chip of chips()) {
		expect(chip.getAttribute("aria-pressed")).toBe("false");
		expect(chip.className.split(" ")).not.toContain("active");
	}
});

test("provider-strip renders hostile provider names and status messages strictly as plain text without HTML-injecting APIs", async () => {
	const hostileName = '<img src=x onerror="alert(1)">';
	const hostileMsg = '<script>alert("xss")</script>';
	const ui = boot(
		[session("A", false)],
		undefined,
		{},
		{
			providers: [
				{
					provider: hostileName,
					mode: "failed",
					sessionCount: 0,
					message: hostileMsg,
				},
			],
		},
	);
	await settle();

	const chip = ui.node("provider-strip").byClass("provider-chip")[0];
	expect(chip).toBeDefined();
	expect(chip?.textContent).toContain(hostileName);
	expect(chip?.title).toContain(hostileName);
	expect(chip?.title).toContain(hostileMsg);
	expect(chip?.getAttribute("title")).toBe(chip?.title ?? null);
	for (const forbidden of [
		"innerHTML",
		"outerHTML",
		"insertAdjacentHTML",
		"document.write",
	]) {
		expect(ui.script).not.toContain(forbidden);
	}
});

test("formatCompactTokens formats <1K, K, M, B, non-finite/negative values, and boundary rollovers deterministically", () => {
	expect(formatCompactTokens(Number.NaN)).toBe("0");
	expect(formatCompactTokens(Number.POSITIVE_INFINITY)).toBe("0");
	expect(formatCompactTokens(Number.NEGATIVE_INFINITY)).toBe("0");
	expect(formatCompactTokens(-5000)).toBe("0");
	expect(formatCompactTokens(0)).toBe("0");
	expect(formatCompactTokens(1)).toBe("1");
	expect(formatCompactTokens(420)).toBe("420");
	expect(formatCompactTokens(999)).toBe("999");

	expect(formatCompactTokens(1_000)).toBe("1.00K");
	expect(formatCompactTokens(1_250)).toBe("1.25K");
	expect(formatCompactTokens(9_994)).toBe("9.99K");
	expect(formatCompactTokens(9_995)).toBe("10.0K");
	expect(formatCompactTokens(12_300)).toBe("12.3K");
	expect(formatCompactTokens(99_949)).toBe("99.9K");
	expect(formatCompactTokens(99_950)).toBe("100K");
	expect(formatCompactTokens(850_000)).toBe("850K");
	expect(formatCompactTokens(999_499)).toBe("999K");
	expect(formatCompactTokens(999_500)).toBe("1.00M");
	expect(formatCompactTokens(999_999)).toBe("1.00M");

	expect(formatCompactTokens(1_000_000)).toBe("1.00M");
	expect(formatCompactTokens(42_300_000)).toBe("42.3M");
	expect(formatCompactTokens(850_000_000)).toBe("850M");
	expect(formatCompactTokens(999_499_999)).toBe("999M");
	expect(formatCompactTokens(999_500_000)).toBe("1.00B");
	expect(formatCompactTokens(999_999_999)).toBe("1.00B");

	expect(formatCompactTokens(1_000_000_000)).toBe("1.00B");
	expect(formatCompactTokens(1_790_000_000)).toBe("1.79B");
	expect(formatCompactTokens(1_790_123_456)).toBe("1.79B");
	expect(formatCompactTokens(12_345_678_900)).toBe("12.3B");
});

test("#kpi-tokens displays compact notation and stores exact locale-formatted integer count on title for both monthly and aggregate snapshots", async () => {
	const billionAgg = boot([
		session("agg-1", false, {
			tokens: { available: true, totalTokens: 1_790_000_000 },
		}),
	]);
	await settle();
	expect(billionAgg.node("kpi-tokens").textContent).toBe("1.79B");
	expect(billionAgg.node("kpi-tokens").title).toContain("1,790,000,000");
	expect(billionAgg.node("kpi-tokens").getAttribute("title")).toContain(
		"1,790,000,000",
	);

	const rolloverMonthly = boot(
		[session("m-1", false)],
		undefined,
		{},
		{
			monthlyTokens: {
				month: "2026-10",
				monthLabel: "Oct 2026",
				totalTokens: 999_999_999,
				byProvider: [
					{
						provider: "claude-code",
						totalTokens: 999_999_999,
						sessionCount: 4,
					},
				],
			},
		},
	);
	await settle();
	expect(rolloverMonthly.node("kpi-tokens").textContent).toBe("1.00B");
	expect(rolloverMonthly.node("kpi-tokens").title).toContain("999,999,999");
	expect(rolloverMonthly.node("kpi-tokens").getAttribute("title")).toContain(
		"999,999,999",
	);

	const smallAgg = boot([
		session("small-1", false, {
			tokens: { available: true, totalTokens: 850_000 },
		}),
	]);
	await settle();
	expect(smallAgg.node("kpi-tokens").textContent).toBe("850K");
	expect(smallAgg.node("kpi-tokens").title).toContain("850,000");
});

function bootPopoverEnv(options: {
	snapshots: Array<{
		sessions: AgentSession[];
		costSummary?: unknown;
		monthlyTokens?: unknown;
	}>;
}) {
	const html = renderMonitorHtml("deadbeef");
	const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
	const nodes = new Map<string, FakeNode>();
	for (const match of html.matchAll(/id="([^"]+)"/g)) {
		const id = match[1] as string;
		const n = new FakeNode("div");
		if (
			id === "collision-radar" ||
			id === "timeline-panel" ||
			id === "confirm-dialog" ||
			id === "guardrails-dialog"
		) {
			n.hidden = true;
		}
		nodes.set(id, n);
	}
	nodes.get("filter-provider")?.appendChild(new FakeNode("option"));
	nodes.get("filter-repo")?.appendChild(new FakeNode("option"));

	const docListeners: Record<string, ((event: unknown) => void)[]> = {};
	const fakeDocument = {
		title: "Delivery Mission Control",
		activeElement: null as FakeNode | null,
		getElementById: (id: string) => nodes.get(id),
		createElement: (tag: string) => new FakeNode(tag),
		createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
		addEventListener: (name: string, fn: (event: unknown) => void) => {
			docListeners[name] = [...(docListeners[name] ?? []), fn];
		},
	};

	let pollIndex = 0;
	const fakeFetch = async (url: string) => {
		if (url.startsWith("/api/runs")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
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
				}),
			};
		}
		if (url.startsWith("/api/collisions")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					collisions: [],
					warnings: [],
				}),
			};
		}
		const snap = options.snapshots[
			Math.min(pollIndex, options.snapshots.length - 1)
		] ?? {
			sessions: [],
		};
		pollIndex += 1;
		return {
			ok: true,
			status: 200,
			json: async () => ({
				generatedAt: "2026-10-29T12:00:00.000Z",
				providers: [
					{
						provider: "delivery",
						mode: "available",
						sessionCount: snap.sessions.length,
					},
				],
				sessions: snap.sessions,
				...(snap.costSummary === undefined
					? {}
					: { costSummary: snap.costSummary }),
				...(snap.monthlyTokens === undefined
					? {}
					: { monthlyTokens: snap.monthlyTokens }),
			}),
		};
	};

	new Function("document", "fetch", "setTimeout", "clearTimeout", script)(
		fakeDocument,
		fakeFetch,
		() => 1,
		() => undefined,
	);

	const dispatchDocClick = (target: unknown) => {
		for (const fn of docListeners.click ?? []) fn({ target });
	};
	const dispatchKey = (
		key: string,
		target: Record<string, unknown> = { tagName: "BODY" },
	) => {
		let prevented = false;
		for (const fn of docListeners.keydown ?? []) {
			fn({
				key,
				target,
				preventDefault: () => {
					prevented = true;
				},
			});
		}
		return prevented;
	};

	return {
		html,
		script,
		node: (id: string) => nodes.get(id) as FakeNode,
		dispatchDocClick,
		dispatchKey,
	};
}

test("#kpi-monthly-usd toggles a textContent-only provider breakdown popover with empty-state and live poll refresh", async () => {
	const hostileNote = '<img src=x onerror="alert(1)"> blended rate';
	const populatedCostSummary = {
		month: "2026-10",
		monthlyUsd: 57.75,
		activeTokensPerMinute: 1200,
		spinningCount: 0,
		measuredSessions: 5,
		unmeasuredSessions: 5,
		byProvider: [
			{
				provider: "claude-code",
				monthlyUsd: 42.5,
				totalTokens: 1_790_000_000,
				sessionCount: 4,
				measuredSessions: 3,
				unmeasuredSessions: 1,
				pricingNote: hostileNote,
			},
			{
				provider: "cursor-ide",
				monthlyUsd: 15.25,
				totalTokens: 42_300_000,
				sessionCount: 6,
				measuredSessions: 2,
				unmeasuredSessions: 4,
				pricingNote: "Cursor IDE default blended baseline",
			},
		],
	};

	const env = bootPopoverEnv({
		snapshots: [
			{ sessions: [session("A", true)] },
			{
				sessions: [session("A", true)],
				costSummary: populatedCostSummary,
			},
		],
	});
	await settle();

	const trigger = env.node("kpi-monthly-usd");
	const popover = env.node("monthly-usd-popover");

	// Hidden by default and accessible attributes present
	expect(popover.hidden).toBe(true);
	expect(trigger.getAttribute("aria-expanded")).toBe("false");
	expect(env.html).toContain('aria-controls="monthly-usd-popover"');

	// Clicking trigger with missing costSummary opens popover with clear empty-state line
	trigger.click();
	expect(popover.hidden).toBe(false);
	expect(trigger.getAttribute("aria-expanded")).toBe("true");
	expect(popover.byClass("usd-popover-empty")).toHaveLength(1);
	expect(popover.textContent).toMatch(/no monthly provider cost data/i);

	// Background poll arrives while open -> popover stays open and refreshes content smoothly
	env.node("refresh").click();
	await settle();
	expect(popover.hidden).toBe(false);
	expect(trigger.getAttribute("aria-expanded")).toBe("true");
	expect(trigger.textContent).toBe("$57.75");

	const text = popover.textContent;
	expect(text).toContain("2026-10");
	expect(text).toContain("$57.75");
	expect(text).toContain("claude-code");
	expect(text).toContain("$42.50");
	expect(text).toContain("1.79B");
	expect(text).toContain("3 measured");
	expect(text).toContain("1 unmeasured");
	expect(text).toContain(hostileNote);

	expect(text).toContain("cursor-ide");
	expect(text).toContain("$15.25");
	expect(text).toContain("42.3M");
	expect(text).toContain("2 measured");
	expect(text).toContain("4 unmeasured");
	expect(text).toContain("Cursor IDE default blended baseline");

	const tokenNodes = popover.byClass("usd-popover-tokens");
	expect(tokenNodes).toHaveLength(2);
	expect(tokenNodes[0]?.title).toContain("1,790,000,000");
	expect(tokenNodes[0]?.getAttribute("title")).toContain("1,790,000,000");
	expect(tokenNodes[1]?.title).toContain("42,300,000");
	expect(tokenNodes[1]?.getAttribute("title")).toContain("42,300,000");

	for (const forbidden of [
		"innerHTML",
		"outerHTML",
		"insertAdjacentHTML",
		"document.write",
	]) {
		expect(env.script).not.toContain(forbidden);
	}
});

test("Monthly USD popover dismisses on toggle click, outside click, and Escape without altering filters, active tab, or open modals", async () => {
	const env = bootPopoverEnv({
		snapshots: [
			{
				sessions: [
					session("s-active", true, { status: "active" }),
					session("s-finished", false, { status: "finished" }),
				],
				costSummary: {
					month: "2026-10",
					monthlyUsd: 12.0,
					activeTokensPerMinute: null,
					spinningCount: 0,
					measuredSessions: 1,
					unmeasuredSessions: 1,
					byProvider: [
						{
							provider: "delivery",
							monthlyUsd: 12.0,
							totalTokens: 2_000_000,
							sessionCount: 2,
							measuredSessions: 1,
							unmeasuredSessions: 1,
							pricingNote: "Delivery baseline",
						},
					],
				},
			},
		],
	});
	await settle();

	const trigger = env.node("kpi-monthly-usd");
	const popover = env.node("monthly-usd-popover");

	// Apply Active status filter and verify only 1 session visible
	env.node("status-active").click();
	expect(env.node("kpi-sessions").textContent).toBe("1");

	// 1. Toggle open then toggle closed by clicking #kpi-monthly-usd again
	trigger.click();
	env.dispatchDocClick(trigger);
	expect(popover.hidden).toBe(false);
	trigger.click();
	env.dispatchDocClick(trigger);
	expect(popover.hidden).toBe(true);
	expect(trigger.getAttribute("aria-expanded")).toBe("false");

	// 2. Clicking inside the popover keeps it open; clicking outside closes it without altering filters
	trigger.click();
	expect(popover.hidden).toBe(false);
	const insideNode = popover.byClass("usd-popover-row")[0] ?? popover;
	env.dispatchDocClick(insideNode);
	expect(popover.hidden).toBe(false);

	env.dispatchDocClick(env.node("cards"));
	expect(popover.hidden).toBe(true);
	expect(trigger.getAttribute("aria-expanded")).toBe("false");
	expect(env.node("kpi-sessions").textContent).toBe("1");

	// 3. Switch to Runs tab, open popover, press Escape -> closes popover without altering active tab or filters
	env.node("tab-runs").click();
	await settle();
	expect(env.node("panel-runs").hidden).toBe(false);
	expect(env.node("panel-sessions").hidden).toBe(true);

	trigger.click();
	expect(popover.hidden).toBe(false);
	const prevented = env.dispatchKey("Escape");
	expect(prevented).toBe(true);
	expect(popover.hidden).toBe(true);
	expect(trigger.getAttribute("aria-expanded")).toBe("false");
	expect(env.node("panel-runs").hidden).toBe(false);
	expect(env.node("panel-sessions").hidden).toBe(true);

	// 4. Switch back to Sessions tab, open popover and confirm-dialog, verify Escape dismisses confirm-dialog first without closing popover or altering filters
	env.node("tab-sessions").click();
	expect(env.node("kpi-sessions").textContent).toBe("1");
	trigger.click();
	expect(popover.hidden).toBe(false);
	env.node("cards").byClass("kill-btn")[0]?.click();
	expect(env.node("confirm-dialog").hidden).toBe(false);
	const preventedDuringModal = env.dispatchKey("Escape");
	expect(preventedDuringModal).toBe(true);
	expect(env.node("confirm-dialog").hidden).toBe(true);
	expect(popover.hidden).toBe(false);
	expect(env.node("kpi-sessions").textContent).toBe("1");
	expect(env.dispatchKey("Escape")).toBe(true);
	expect(popover.hidden).toBe(true);
});

interface ThemeEnvOptions {
	prefersDark?: boolean;
	storedTheme?: string | null;
	throwStorage?: boolean;
	runs?: unknown[];
}

function bootThemeEnv(options: ThemeEnvOptions = {}) {
	const html = renderMonitorHtml();
	const style = /<style>([\s\S]*)<\/style>/.exec(html)?.[1] ?? "";
	const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
	const nodes = new Map<string, FakeNode>();
	for (const match of html.matchAll(/id="([^"]+)"/g)) {
		const id = match[1] as string;
		const node = new FakeNode("div");
		if (
			id === "collision-radar" ||
			id === "timeline-panel" ||
			id === "confirm-dialog" ||
			id === "guardrails-dialog" ||
			id === "monthly-usd-popover" ||
			id === "verdict-drawer" ||
			id === "result-banner" ||
			id === "panel-runs" ||
			id === "panel-digest"
		) {
			node.hidden = true;
		}
		nodes.set(id, node);
	}
	nodes.get("filter-provider")?.appendChild(new FakeNode("option"));

	const docElement = new FakeNode("html");
	const document = {
		title: "Delivery Mission Control",
		documentElement: docElement,
		getElementById: (id: string) => nodes.get(id),
		createElement: (tag: string) => new FakeNode(tag),
		createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
		addEventListener: () => {},
	};

	const store = new Map<string, string>();
	if (options.storedTheme !== undefined && options.storedTheme !== null) {
		store.set("monitor.theme", options.storedTheme);
	}
	const localStorage = options.throwStorage
		? {
				getItem: () => {
					throw new Error("SecurityError: storage denied");
				},
				setItem: () => {
					throw new Error("SecurityError: storage denied");
				},
			}
		: {
				getItem: (key: string) => store.get(key) ?? null,
				setItem: (key: string, value: string) => {
					store.set(key, value);
				},
			};

	let currentPrefersDark = options.prefersDark ?? false;
	const mediaListeners: ((event: { matches: boolean }) => void)[] = [];
	const fakeWindow = {
		matchMedia: (query: string) => ({
			media: query,
			matches:
				query === "(prefers-color-scheme: dark)" ? currentPrefersDark : false,
			addEventListener: (
				name: string,
				fn: (event: { matches: boolean }) => void,
			) => {
				if (name === "change") mediaListeners.push(fn);
			},
		}),
	};

	const fakeFetch = async (url: string) => {
		if (url.startsWith("/api/runs")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					runs: options.runs ?? [],
					inbox: [],
					warnings: [],
				}),
			};
		}
		if (url.startsWith("/api/collisions")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					collisions: [],
					warnings: [],
				}),
			};
		}
		if (url.startsWith("/api/timeline")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					generatedAt: "2026-10-29T12:00:00.000Z",
					window: "24h",
					windowHours: 24,
					windowStart: "2026-10-28T12:00:00.000Z",
					windowEnd: "2026-10-29T12:00:00.000Z",
					totalActiveMs: 0,
					totalHumanWaitMs: 0,
					longestWaitSession: null,
					sessions: [],
				}),
			};
		}
		return {
			ok: true,
			status: 200,
			json: async () => ({
				generatedAt: "2026-10-29T12:00:00.000Z",
				providers: [
					{ provider: "delivery", mode: "available", sessionCount: 1 },
				],
				sessions: [session("s1", true)],
			}),
		};
	};

	new Function(
		"document",
		"fetch",
		"setTimeout",
		"clearTimeout",
		"localStorage",
		"window",
		script,
	)(
		document,
		fakeFetch,
		() => 1,
		() => undefined,
		localStorage,
		fakeWindow,
	);

	const fireSystemThemeChange = (matches: boolean) => {
		currentPrefersDark = matches;
		for (const fn of mediaListeners) fn({ matches });
	};

	return {
		html,
		style,
		script,
		store,
		docElement,
		node: (id: string) => nodes.get(id) as FakeNode,
		fireSystemThemeChange,
	};
}

test("MUX-12: defaults to dark mode when prefers-color-scheme: dark matches and no monitor.theme is stored", async () => {
	const env = bootThemeEnv({ prefersDark: true });
	await settle();

	expect(env.docElement.getAttribute("data-theme")).toBe("dark");
	expect(env.docElement.style.colorScheme).toBe("dark");
	expect(env.store.has("monitor.theme")).toBe(false);

	const toggle = env.node("theme-toggle");
	expect(toggle).toBeDefined();
	expect(toggle.textContent).toBe("Light mode");
	expect(toggle.getAttribute("aria-pressed")).toBe("true");
	expect(toggle.getAttribute("aria-label")).toBe("Switch to light mode");

	// CSS supports dark mode via both system media query and explicit data-theme attribute
	expect(env.style).toMatch(
		/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/,
	);
	expect(env.style).toContain(':root:not([data-theme="light"])');
	expect(env.style).toContain(':root[data-theme="dark"]');
	expect(env.style).toContain(':root[data-theme="light"]');
	expect(env.style).toContain("color-scheme:dark");
});

test("MUX-12: defaults to light mode when prefers-color-scheme: dark does not match and no monitor.theme is stored", async () => {
	const env = bootThemeEnv({ prefersDark: false });
	await settle();

	expect(env.docElement.getAttribute("data-theme")).toBe("light");
	expect(env.docElement.style.colorScheme).toBe("light");
	expect(env.store.has("monitor.theme")).toBe(false);

	const toggle = env.node("theme-toggle");
	expect(toggle.textContent).toBe("Dark mode");
	expect(toggle.getAttribute("aria-pressed")).toBe("false");
	expect(toggle.getAttribute("aria-label")).toBe("Switch to dark mode");

	// Live system theme change updates when no explicit override is stored
	env.fireSystemThemeChange(true);
	expect(env.docElement.getAttribute("data-theme")).toBe("dark");
	expect(env.docElement.style.colorScheme).toBe("dark");
	expect(toggle.textContent).toBe("Light mode");
	expect(toggle.getAttribute("aria-pressed")).toBe("true");
	expect(env.store.has("monitor.theme")).toBe(false);
});

test("MUX-12: clicking #theme-toggle switches immediately and persists light/dark to localStorage['monitor.theme']", async () => {
	const env = bootThemeEnv({ prefersDark: false });
	await settle();

	const toggle = env.node("theme-toggle");
	expect(env.docElement.getAttribute("data-theme")).toBe("light");

	// Light -> Dark
	toggle.click();
	expect(env.docElement.getAttribute("data-theme")).toBe("dark");
	expect(env.docElement.style.colorScheme).toBe("dark");
	expect(env.store.get("monitor.theme")).toBe("dark");
	expect(toggle.textContent).toBe("Light mode");
	expect(toggle.getAttribute("aria-pressed")).toBe("true");
	expect(toggle.getAttribute("aria-label")).toBe("Switch to light mode");

	// Dark -> Light
	toggle.click();
	expect(env.docElement.getAttribute("data-theme")).toBe("light");
	expect(env.docElement.style.colorScheme).toBe("light");
	expect(env.store.get("monitor.theme")).toBe("light");
	expect(toggle.textContent).toBe("Dark mode");
	expect(toggle.getAttribute("aria-pressed")).toBe("false");
	expect(toggle.getAttribute("aria-label")).toBe("Switch to dark mode");

	// Once explicit override is stored, system preference changes are ignored
	env.fireSystemThemeChange(true);
	expect(env.docElement.getAttribute("data-theme")).toBe("light");
	expect(env.docElement.style.colorScheme).toBe("light");
	expect(toggle.textContent).toBe("Dark mode");
});

test("MUX-12: reloading with saved monitor.theme overrides system prefers-color-scheme in both directions", async () => {
	// Saved "light" overrides prefers-color-scheme: dark
	const lightOverride = bootThemeEnv({
		prefersDark: true,
		storedTheme: "light",
	});
	await settle();
	expect(lightOverride.docElement.getAttribute("data-theme")).toBe("light");
	expect(lightOverride.docElement.style.colorScheme).toBe("light");
	expect(lightOverride.node("theme-toggle").textContent).toBe("Dark mode");
	expect(lightOverride.node("theme-toggle").getAttribute("aria-pressed")).toBe(
		"false",
	);

	// Saved "dark" overrides light system preference
	const darkOverride = bootThemeEnv({
		prefersDark: false,
		storedTheme: "dark",
	});
	await settle();
	expect(darkOverride.docElement.getAttribute("data-theme")).toBe("dark");
	expect(darkOverride.docElement.style.colorScheme).toBe("dark");
	expect(darkOverride.node("theme-toggle").textContent).toBe("Light mode");
	expect(darkOverride.node("theme-toggle").getAttribute("aria-pressed")).toBe(
		"true",
	);
});

test("MUX-12: corrupt monitor.theme values and throwing localStorage fall back cleanly to system preference", async () => {
	for (const corrupt of ["sepia", "", "DARK", "system", "{}"]) {
		const env = bootThemeEnv({
			prefersDark: true,
			storedTheme: corrupt,
		});
		await settle();
		expect(env.docElement.getAttribute("data-theme")).toBe("dark");
		expect(env.docElement.style.colorScheme).toBe("dark");
		expect(env.node("theme-toggle").textContent).toBe("Light mode");
	}

	const restricted = bootThemeEnv({
		prefersDark: true,
		throwStorage: true,
	});
	await settle();
	expect(restricted.docElement.getAttribute("data-theme")).toBe("dark");
	expect(restricted.docElement.style.colorScheme).toBe("dark");
	expect(() => restricted.node("theme-toggle").click()).not.toThrow();
	expect(restricted.docElement.getAttribute("data-theme")).toBe("light");
});

test("MUX-12: STYLE uses semantic dark custom properties without hardcoded light colors and DAG SVG uses var(--...) tokens", async () => {
	const env = bootThemeEnv({
		prefersDark: true,
		runs: [
			{
				runId: "run-dag-theme",
				ledgerPath: "/tmp/run-dag-theme.md",
				targetRepo: "https://gitlab.com/org/repo",
				branch: "main",
				updatedAt: "2026-10-29T12:00:00.000Z",
				budget: {
					spentUsd: 1,
					ceilingUsd: 10,
					percent: 10,
					warning: false,
					exceeded: false,
				},
				waves: [
					{ wave: 0, keys: ["T-1"], status: "done" },
					{ wave: 1, keys: ["T-2", "T-3", "T-4"], status: "active" },
				],
				tickets: [
					{
						key: "T-1",
						title: "Merged ticket",
						wave: 0,
						stage: "merge",
						status: "[merged]",
						blockedBy: [],
					},
					{
						key: "T-2",
						title: "Active ticket",
						wave: 1,
						stage: "execute",
						status: "[active]",
						blockedBy: ["T-1"],
					},
					{
						key: "T-3",
						title: "Paused ticket",
						wave: 1,
						stage: "review",
						status: "[paused:budget]",
						blockedBy: ["T-1"],
					},
					{
						key: "T-4",
						title: "Waiting ticket",
						wave: 1,
						stage: "review",
						status: "[waiting:approval]",
						blockedBy: ["T-1"],
					},
				],
				inbox: [],
			},
		],
	});
	await settle();

	// Strip :root token definition blocks and verify zero hardcoded hex or rgba colors remain in component CSS rules
	const rulesWithoutTokenDefs = env.style
		.replace(/@media\s*\(prefers-color-scheme:dark\)\s*\{[\s\S]*?\}\s*\}/g, "")
		.replace(/:root(?:\[data-theme="(?:light|dark)"\])?\s*\{[^}]*\}/g, "");
	expect(rulesWithoutTokenDefs).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
	expect(rulesWithoutTokenDefs).not.toMatch(/rgba?\(/);

	// Header contains #theme-toggle without reorganizing nav or provider pills
	const headerMatch = /<header class="topbar">([\s\S]*?)<\/header>/.exec(
		env.html,
	);
	expect(headerMatch).not.toBeNull();
	expect(headerMatch?.[1]).toContain('id="theme-toggle"');

	// Switch to Runs & Inbox to render DAG SVG and verify semantic var(--...) attributes
	env.node("tab-runs").click();
	await settle();
	const runsList = env.node("runs-list");
	const svgNodes = runsList.find((n) => n.tag === "svg");
	expect(svgNodes).toHaveLength(1);
	const svg = svgNodes[0] as FakeNode;

	const lines = svg.find((n) => n.tag === "line");
	expect(lines.length).toBeGreaterThan(0);
	for (const line of lines) {
		expect(line.getAttribute("stroke")).toMatch(/^var\(--/);
	}

	const rects = svg.find((n) => n.tag === "rect");
	expect(rects).toHaveLength(4);
	for (const rect of rects) {
		expect(rect.getAttribute("fill")).toMatch(/^var\(--/);
		expect(rect.getAttribute("stroke")).toMatch(/^var\(--/);
	}

	const texts = svg.find((n) => n.tag === "text");
	expect(texts).toHaveLength(8);
	for (const t of texts) {
		expect(t.getAttribute("fill")).toMatch(/^var\(--/);
	}

	// Strictly textContent-only DOM construction
	for (const forbidden of [
		"innerHTML",
		"outerHTML",
		"insertAdjacentHTML",
		"document.write",
	]) {
		expect(env.script).not.toContain(forbidden);
	}
});

test("MUX-14: renders recency badge from lastActiveAt with full duration tooltip using textContent only", async () => {
	const { MonitorSnapshot } = await import("./monitor-types");
	// Snapshot generatedAt in boot() is "2026-10-29T12:00:00.000Z"
	const sessions = [
		session("recency-just-now", false, {
			provider: "cursor-ide",
			runtime: "ide",
			startedAt: "2026-10-29T10:00:00.000Z",
			lastActiveAt: "2026-10-29T11:59:30.000Z",
			durationSeconds: 7200,
		}),
		session("recency-3m", false, {
			provider: "cursor-ide",
			runtime: "ide",
			startedAt: "2026-10-16T17:00:00.000Z",
			lastActiveAt: "2026-10-29T11:57:00.000Z",
			durationSeconds: 12 * 86400 + 19 * 3600,
		}),
		session("recency-4h", false, {
			provider: "cursor-ide",
			runtime: "ide",
			startedAt: "2026-10-27T12:00:00.000Z",
			lastActiveAt: "2026-10-29T07:30:00.000Z",
			durationSeconds: 2 * 86400,
		}),
		session("recency-2d", false, {
			provider: "cursor-ide",
			runtime: "ide",
			startedAt: "2026-10-20T00:00:00.000Z",
			lastActiveAt: "2026-10-27T11:00:00.000Z",
			durationSeconds: 9 * 86400 + 12 * 3600,
		}),
	];

	const validated = MonitorSnapshot.parse({
		generatedAt: "2026-10-29T12:00:00.000Z",
		providers: [
			{
				provider: "cursor-ide",
				mode: "available",
				sessionCount: sessions.length,
			},
		],
		sessions,
	});
	expect(validated.sessions[1]?.lastActiveAt).toBe("2026-10-29T11:57:00.000Z");

	const { node, script } = boot(
		sessions,
		undefined,
		{},
		{
			providers: [
				{
					provider: "cursor-ide",
					mode: "available",
					sessionCount: sessions.length,
				},
			],
		},
	);
	await settle();

	const durations = node("cards").byClass("duration");
	expect(durations).toHaveLength(4);

	expect(durations[0]?.textContent).toBe("active just now");
	expect(durations[0]?.title).toContain("2h 0m");
	expect(durations[0]?.getAttribute("title")).toContain("2h 0m");

	expect(durations[1]?.textContent).toBe("active 3m ago");
	expect(durations[1]?.title).toContain("12d 19h");
	expect(durations[1]?.title).toContain("2026-10-16T17:00:00.000Z");
	expect(durations[1]?.title).toContain("2026-10-29T11:57:00.000Z");

	expect(durations[2]?.textContent).toBe("active 4h ago");
	expect(durations[2]?.title).toContain("2d 0h");

	expect(durations[3]?.textContent).toBe("active 2d ago");
	expect(durations[3]?.title).toContain("9d 12h");

	for (const forbidden of [
		"innerHTML",
		"outerHTML",
		"insertAdjacentHTML",
		"document.write",
	]) {
		expect(script).not.toContain(forbidden);
	}
});

test("MUX-14: falls back cleanly to startedAt duration display when lastActiveAt is absent or invalid", async () => {
	const { MonitorSnapshot } = await import("./monitor-types");
	const sessions = [
		session("without-last-active", true, {
			startedAt: "2026-10-29T10:30:00.000Z",
			durationSeconds: 5400,
		}),
		session("invalid-last-active", true, {
			startedAt: "2026-10-29T11:55:00.000Z",
			lastActiveAt: "not-a-valid-iso-timestamp",
			durationSeconds: 300,
		}),
		session("blank-last-active", true, {
			startedAt: "2026-10-28T06:00:00.000Z",
			lastActiveAt: "   ",
			durationSeconds: 30 * 3600,
		}),
	];

	const validated = MonitorSnapshot.parse({
		generatedAt: "2026-10-29T12:00:00.000Z",
		providers: [
			{
				provider: "delivery",
				mode: "available",
				sessionCount: sessions.length,
			},
		],
		sessions,
	});
	expect(validated.sessions[0]?.lastActiveAt).toBeUndefined();

	const { node } = boot(sessions);
	await settle();

	const durations = node("cards").byClass("duration");
	expect(durations).toHaveLength(3);

	expect(durations[0]?.textContent).toBe("1h 30m");
	expect(durations[0]?.title).toBe("");

	expect(durations[1]?.textContent).toBe("5m 0s");
	expect(durations[1]?.title).toBe("");

	expect(durations[2]?.textContent).toBe("1d 6h");
	expect(durations[2]?.title).toBe("");
});
