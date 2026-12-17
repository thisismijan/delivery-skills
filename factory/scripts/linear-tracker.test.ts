import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type LinearTrackerDeps,
	handleLinearTrackerCli,
	runLinearTracker,
} from "../../providers/linear/linear-tracker";
import { interpretBoard, planBoardMove } from "./board-status";
import { WorkItem, WorkItemBoard } from "./work-item-provider";

const fixtures = join(
	import.meta.dir,
	"..",
	"..",
	"providers",
	"linear",
	"fixtures",
);
const linearSetup = join(
	import.meta.dir,
	"..",
	"..",
	"providers",
	"linear",
	"setup.sh",
);
const API_KEY = "lin_api_secret_fixture_value_never_leak";
const TEAM = "ENG";

function loadFixture(name: string): unknown {
	return JSON.parse(readFileSync(join(fixtures, name), "utf8")) as unknown;
}

function clone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

interface RecordedCall {
	url: string;
	method: string;
	headers: Record<string, string>;
	query: string;
	variables: Record<string, unknown>;
}

function envelope(
	input: Record<string, unknown>,
	extra: Record<string, unknown> = {},
) {
	return {
		version: 1,
		provider: "linear",
		repositoryRoot: "/tmp/app",
		settings: { team: TEAM },
		...extra,
		input,
	};
}

function recordingDeps(
	handler: (call: RecordedCall) => { status?: number; body: unknown } | unknown,
	envOverride?: Record<string, string | undefined>,
): { deps: LinearTrackerDeps; calls: RecordedCall[] } {
	const calls: RecordedCall[] = [];
	return {
		calls,
		deps: {
			env: envOverride ?? { LINEAR_API_KEY: API_KEY },
			readFile: async () => {
				throw new Error(
					"token file should not be read when LINEAR_API_KEY is set",
				);
			},
			fileExists: () => false,
			perPage: 1,
			fetch: async (url, init) => {
				const parsedBody = init?.body
					? (JSON.parse(init.body) as {
							query?: string;
							variables?: Record<string, unknown>;
						})
					: {};
				const call: RecordedCall = {
					url,
					method: init?.method ?? "POST",
					headers: init?.headers ?? {},
					query: parsedBody.query ?? "",
					variables: parsedBody.variables ?? {},
				};
				calls.push(call);
				expect(call.url).not.toContain(API_KEY);
				const result = handler(call);
				if (
					typeof result === "object" &&
					result !== null &&
					"body" in result &&
					"status" in result
				) {
					const typed = result as { status: number; body: unknown };
					return {
						ok: typed.status >= 200 && typed.status < 300,
						status: typed.status,
						text: async () =>
							typeof typed.body === "string"
								? typed.body
								: JSON.stringify(typed.body),
					};
				}
				return {
					ok: true,
					status: 200,
					text: async () => JSON.stringify(result),
				};
			},
		},
	};
}

test("read returns schema-valid normalized WorkItem with blockers, placement, and tagged notes", async () => {
	const { deps, calls } = recordingDeps((call) => {
		expect(call.headers.Authorization).toBe(API_KEY);
		expect(call.query).not.toContain("mutation");
		expect(call.variables.id).toBe("ENG-123");
		return loadFixture("issue-read.json");
	});
	const result = await runLinearTracker(
		"read",
		envelope({ ref: "ENG-123" }),
		deps,
	);
	const item = WorkItem.parse(result);
	expect(item).toEqual({
		version: 1,
		provider: "linear",
		ref: "ENG-123",
		type: "bug",
		title: "Implement declarative provider v2",
		body: "Support declarative provider.json v2 manifests.",
		blockedBy: ["ENG-120"],
		sourceAuditId: "run-1:create",
		status: "Todo",
		assignee: "Ada Lovelace",
		sprint: "Cycle 7",
		parent: "ENG-100",
		notes: [{ auditId: "draft:ready", body: "Spec verified and ready." }],
	});
	expect(calls).toHaveLength(1);
	expect(JSON.stringify(result)).not.toContain(API_KEY);
});

test("list paginates team issues and returns schema-valid normalized WorkItem array", async () => {
	const { deps, calls } = recordingDeps((call) => {
		expect(call.query).not.toContain("mutation");
		expect(call.variables.team).toBe(TEAM);
		if (!call.variables.after) return loadFixture("issues-page-1.json");
		if (call.variables.after === "cursor-page-2") {
			return loadFixture("issues-page-2.json");
		}
		throw new Error(`unexpected cursor ${String(call.variables.after)}`);
	});
	const result = await runLinearTracker("list", envelope({}), deps);
	expect(Array.isArray(result)).toBe(true);
	const items = (result as unknown[]).map((entry) => WorkItem.parse(entry));
	expect(items.map((item) => item.ref)).toEqual(["ENG-123", "ENG-124"]);
	expect(items[0]?.type).toBe("bug");
	expect(items[1]?.type).toBe("story");
	expect(calls).toHaveLength(2);
	expect(JSON.stringify(result)).not.toContain(API_KEY);
});

test("create supports dryRun with zero HTTP mutations, enforces approved: true, and creates idempotently", async () => {
	const { deps: dryDeps, calls: dryCalls } = recordingDeps(() => {
		throw new Error("dryRun must not perform HTTP calls");
	});
	const dryResult = await runLinearTracker(
		"create",
		envelope({
			dryRun: true,
			auditId: "run-2:create",
			type: "task",
			title: "New tracker item",
			body: "Body of the new item.",
			blockedBy: ["ENG-120"],
		}),
		dryDeps,
	);
	expect(WorkItem.parse(dryResult)).toMatchObject({
		version: 1,
		provider: "linear",
		type: "task",
		title: "New tracker item",
		body: "Body of the new item.",
		blockedBy: ["ENG-120"],
		sourceAuditId: "run-2:create",
	});
	expect(dryCalls).toHaveLength(0);

	// Missing approved: true fails closed with zero mutations
	const { deps: unapprovedDeps, calls: unapprovedCalls } = recordingDeps(() => {
		throw new Error("unapproved create must not perform HTTP calls");
	});
	await expect(
		runLinearTracker(
			"create",
			envelope({
				auditId: "run-2:create",
				type: "task",
				title: "New tracker item",
				body: "Body of the new item.",
			}),
			unapprovedDeps,
		),
	).rejects.toThrow(/approved/i);
	expect(unapprovedCalls).toHaveLength(0);

	// Approved create performs team lookup, idempotency check, and issueCreate mutation
	let createdIssue: unknown = null;
	const { deps, calls } = recordingDeps((call) => {
		if (call.query.includes("teams(")) {
			return loadFixture("team-states.json");
		}
		if (call.query.includes("issues(")) {
			return {
				data: {
					issues: {
						nodes: createdIssue ? [createdIssue] : [],
						pageInfo: { hasNextPage: false, endCursor: null },
					},
				},
			};
		}
		if (call.query.includes("issueCreate")) {
			const fixture = clone(
				loadFixture("issue-create.json") as {
					data: {
						issueCreate: { success: boolean; issue: Record<string, unknown> };
					};
				},
			);
			createdIssue = fixture.data.issueCreate.issue;
			return fixture;
		}
		throw new Error(`unexpected GraphQL call: ${call.query}`);
	});

	const created = WorkItem.parse(
		await runLinearTracker(
			"create",
			envelope({
				approved: true,
				auditId: "run-2:create",
				type: "task",
				title: "New tracker item",
				body: "Body of the new item.",
			}),
			deps,
		),
	);
	expect(created).toMatchObject({
		ref: "ENG-125",
		type: "task",
		title: "New tracker item",
		body: "Body of the new item.",
		sourceAuditId: "run-2:create",
	});
	expect(
		calls.filter((call) => call.query.includes("issueCreate")),
	).toHaveLength(1);

	// Replaying with identical auditId and content returns existing without a second issueCreate
	const replayed = WorkItem.parse(
		await runLinearTracker(
			"create",
			envelope({
				approved: true,
				auditId: "run-2:create",
				type: "task",
				title: "New tracker item",
				body: "Body of the new item.",
			}),
			deps,
		),
	);
	expect(replayed.ref).toBe("ENG-125");
	expect(
		calls.filter((call) => call.query.includes("issueCreate")),
	).toHaveLength(1);

	// Replaying with conflicting content fails closed
	await expect(
		runLinearTracker(
			"create",
			envelope({
				approved: true,
				auditId: "run-2:create",
				type: "task",
				title: "Conflicting title",
				body: "Body of the new item.",
			}),
			deps,
		),
	).rejects.toThrow(/different work-item content/);
});

test("link supports dryRun with zero mutations, enforces approved: true, and creates blocks relation", async () => {
	const { deps: dryDeps, calls: dryCalls } = recordingDeps(() => {
		throw new Error("dryRun must not perform HTTP calls");
	});
	const dry = WorkItem.parse(
		await runLinearTracker(
			"link",
			envelope({
				dryRun: true,
				ref: "ENG-123",
				blockedBy: ["ENG-120", "ENG-121"],
			}),
			dryDeps,
		),
	);
	expect(dry.blockedBy).toEqual(["ENG-120", "ENG-121"]);
	expect(dryCalls).toHaveLength(0);

	await expect(
		runLinearTracker(
			"link",
			envelope({ ref: "ENG-123", blockedBy: ["ENG-120"] }),
			dryDeps,
		),
	).rejects.toThrow(/approved/i);

	const issueState = clone(
		loadFixture("issue-read.json") as {
			data: { issue: Record<string, unknown> };
		},
	);
	const { deps, calls } = recordingDeps((call) => {
		if (call.query.includes("issueRelationCreate")) {
			const inverse = (
				issueState.data.issue.inverseRelations as {
					nodes: Array<Record<string, unknown>>;
				}
			).nodes;
			inverse.push({
				id: "rel-uuid-2",
				type: "blocks",
				issue: { id: "issue-uuid-121", identifier: "ENG-121" },
			});
			return loadFixture("relation-create.json");
		}
		if (call.query.includes("issue(")) {
			if (call.variables.id === "ENG-121") {
				return {
					data: {
						issue: {
							id: "issue-uuid-121",
							identifier: "ENG-121",
							title: "Blocker",
							description: "Blocker body",
							state: {
								id: "state-todo",
								name: "Todo",
								type: "unstarted",
								position: 1,
							},
							labels: { nodes: [] },
							assignee: null,
							cycle: null,
							parent: null,
							relations: { nodes: [] },
							inverseRelations: { nodes: [] },
							comments: { nodes: [] },
						},
					},
				};
			}
			return clone(issueState);
		}
		throw new Error(`unexpected GraphQL call: ${call.query}`);
	});

	const linked = WorkItem.parse(
		await runLinearTracker(
			"link",
			envelope({
				approved: true,
				ref: "ENG-123",
				blockedBy: ["ENG-120", "ENG-121"],
			}),
			deps,
		),
	);
	expect(linked.blockedBy.sort()).toEqual(["ENG-120", "ENG-121"]);
	const relationCreates = calls.filter((call) =>
		call.query.includes("issueRelationCreate"),
	);
	expect(relationCreates).toHaveLength(1);
	expect(relationCreates[0]?.variables).toEqual({
		issueId: "issue-uuid-121",
		relatedIssueId: "issue-uuid-123",
		type: "blocks",
	});
});

test("note supports dryRun with zero mutations, enforces approved: true, and attaches tagged comments", async () => {
	const { deps: dryDeps, calls: dryCalls } = recordingDeps(() => {
		throw new Error("dryRun must not perform HTTP calls");
	});
	const dry = WorkItem.parse(
		await runLinearTracker(
			"note",
			envelope({
				dryRun: true,
				ref: "ENG-123",
				auditId: "execute:approved",
				body: "Holdout passed.",
			}),
			dryDeps,
		),
	);
	expect(dry.notes).toEqual([
		{ auditId: "execute:approved", body: "Holdout passed." },
	]);
	expect(dryCalls).toHaveLength(0);

	await expect(
		runLinearTracker(
			"note",
			envelope({
				ref: "ENG-123",
				auditId: "execute:approved",
				body: "Holdout passed.",
			}),
			dryDeps,
		),
	).rejects.toThrow(/approved/i);

	const issueState = clone(
		loadFixture("issue-read.json") as {
			data: { issue: Record<string, unknown> };
		},
	);
	const { deps, calls } = recordingDeps((call) => {
		if (call.query.includes("commentCreate")) {
			const comments = (
				issueState.data.issue.comments as {
					nodes: Array<Record<string, unknown>>;
				}
			).nodes;
			comments.push({
				id: "comment-uuid-3",
				body: call.variables.body,
			});
			return loadFixture("comment-create.json");
		}
		if (call.query.includes("issue(")) {
			return clone(issueState);
		}
		throw new Error(`unexpected GraphQL call: ${call.query}`);
	});

	const noted = WorkItem.parse(
		await runLinearTracker(
			"note",
			envelope({
				approved: true,
				ref: "ENG-123",
				auditId: "execute:approved",
				body: "Holdout passed.",
			}),
			deps,
		),
	);
	expect(noted.notes).toContainEqual({
		auditId: "execute:approved",
		body: "Holdout passed.",
	});
	expect(
		calls.filter((call) => call.query.includes("commentCreate")),
	).toHaveLength(1);
});

test("statuses and transition support forward-only workflow state sync and refuse canceled or backward moves", async () => {
	const issueState = clone(
		loadFixture("issue-read.json") as {
			data: { issue: Record<string, unknown> };
		},
	);
	const { deps, calls } = recordingDeps((call) => {
		if (call.query.includes("teams(")) {
			return loadFixture("team-states.json");
		}
		if (call.query.includes("issueUpdate")) {
			issueState.data.issue.state = {
				id: "state-progress",
				name: "In Progress",
				type: "started",
				position: 2,
			};
			return loadFixture("issue-update-state.json");
		}
		if (call.query.includes("issue(")) {
			return clone(issueState);
		}
		throw new Error(`unexpected GraphQL call: ${call.query}`);
	});

	const board = WorkItemBoard.parse(
		await runLinearTracker("statuses", envelope({ ref: "ENG-123" }), deps),
	);
	expect(board).toEqual({
		version: 1,
		provider: "linear",
		ref: "ENG-123",
		current: "Todo",
		statuses: ["Backlog", "Todo", "In Progress", "In Review", "Done"],
	});
	expect(board.statuses).not.toContain("Canceled");
	// Compatible with board-status.ts propose / planBoardMove
	const interpreted = interpretBoard(board.statuses);
	expect(interpreted.phases["in-progress"]).toBe("In Progress");
	expect(interpreted.phases["in-review"]).toBe("In Review");
	const move = planBoardMove({
		map: {
			version: 1,
			provider: "linear",
			statuses: board.statuses,
			phases: {
				ready: "Todo",
				"in-progress": "In Progress",
				"in-review": "In Review",
			},
			approval: {
				at: "2026-12-17T00:00:00.000Z",
				who: "operator",
				words: "confirmed",
			},
		},
		board,
		phase: "in-progress",
	});
	expect(move).toEqual({
		action: "transition",
		from: "Todo",
		to: "In Progress",
	});

	// Forward transition succeeds
	const moved = WorkItemBoard.parse(
		await runLinearTracker(
			"transition",
			envelope({ approved: true, ref: "ENG-123", to: "In Progress" }),
			deps,
		),
	);
	expect(moved.current).toBe("In Progress");
	expect(
		calls.filter((call) => call.query.includes("issueUpdate")),
	).toHaveLength(1);

	// Backward transition is refused without mutation
	await expect(
		runLinearTracker(
			"transition",
			envelope({ approved: true, ref: "ENG-123", to: "Todo" }),
			deps,
		),
	).rejects.toThrow(/forward|backward/i);

	// Transition to Canceled is refused without mutation
	await expect(
		runLinearTracker(
			"transition",
			envelope({ approved: true, ref: "ENG-123", to: "Canceled" }),
			deps,
		),
	).rejects.toThrow(/cancel/i);
	expect(
		calls.filter((call) => call.query.includes("issueUpdate")),
	).toHaveLength(1);
});

test("HTTP and GraphQL errors never leak LINEAR_API_KEY and credentials support token file", async () => {
	const { deps: authErrDeps } = recordingDeps(() => ({
		status: 401,
		body: `Unauthorized for key ${API_KEY}`,
	}));
	const err401 = await runLinearTracker(
		"read",
		envelope({ ref: "ENG-123" }),
		authErrDeps,
	).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
	expect(err401).toMatch(/401|authentication/i);
	expect(err401).not.toContain(API_KEY);

	const { deps: gqlErrDeps } = recordingDeps(() => ({
		status: 200,
		body: {
			errors: [{ message: `Entity not found (token=${API_KEY})` }],
		},
	}));
	const gqlErr = await runLinearTracker(
		"read",
		envelope({ ref: "ENG-999" }),
		gqlErrDeps,
	).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
	expect(gqlErr).toMatch(/Entity not found/i);
	expect(gqlErr).not.toContain(API_KEY);

	// Missing team setting fails closed with init remedy
	await expect(
		runLinearTracker("list", envelope({}, { settings: {} }), gqlErrDeps),
	).rejects.toThrow(/--setting team=/);

	// LINEAR_TOKEN_FILE works and legacy ~/token is ignored
	const home = await mkdtemp(join(tmpdir(), "linear-token-"));
	try {
		await writeFile(join(home, "token"), "legacy-wrong-token\n");
		const tokenFile = join(home, "custom-linear-token");
		await writeFile(tokenFile, `${API_KEY}\n`);

		const { deps: legacyDeps } = recordingDeps(
			() => loadFixture("issue-read.json"),
			{ HOME: home },
		);
		legacyDeps.fileExists = (path) => path === join(home, "token");
		legacyDeps.readFile = (path) => Bun.file(path).text();
		await expect(
			runLinearTracker("read", envelope({ ref: "ENG-123" }), legacyDeps),
		).rejects.toThrow(/LINEAR_API_KEY/);

		const { deps: fileDeps } = recordingDeps(
			(call) => {
				expect(call.headers.Authorization).toBe(API_KEY);
				return loadFixture("issue-read.json");
			},
			{ HOME: home, LINEAR_TOKEN_FILE: tokenFile },
		);
		fileDeps.fileExists = (path) => path === tokenFile;
		fileDeps.readFile = (path) => Bun.file(path).text();
		const item = WorkItem.parse(
			await runLinearTracker("read", envelope({ ref: "ENG-123" }), fileDeps),
		);
		expect(item.ref).toBe("ENG-123");
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

test("refuses delete, close, cancel, archive, and arbitrary mutations without contacting the Linear API", async () => {
	const { deps, calls } = recordingDeps(() => {
		throw new Error("forbidden operation must never contact the Linear API");
	});
	for (const forbidden of [
		"delete",
		"close",
		"cancel",
		"archive",
		"resolve",
		"assign",
		"status",
		"update",
		"mutate",
	]) {
		await expect(
			runLinearTracker(forbidden, envelope({ ref: "ENG-123" }), deps),
		).rejects.toThrow();

		let stdout = "";
		let stderr = "";
		const code = await handleLinearTrackerCli({
			argv: [forbidden],
			stdin: JSON.stringify(envelope({ ref: "ENG-123" })),
			deps,
			stdout: (text) => {
				stdout += text;
			},
			stderr: (text) => {
				stderr += text;
			},
		});
		expect(code).not.toBe(0);
		expect(stdout).toBe("");
		expect(stderr.length).toBeGreaterThan(0);
		expect(stderr).not.toContain(API_KEY);
	}
	expect(calls).toHaveLength(0);
});

test("Linear setup.sh installs standalone linear-tracker executable", async () => {
	const root = await mkdtemp(join(tmpdir(), "linear-setup-"));
	try {
		const bin = join(root, "bin");
		await mkdir(bin, { recursive: true });
		const proc = Bun.spawn(["bash", linearSetup], {
			env: { ...process.env, DELIVERY_BIN_DIR: bin, HOME: root },
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(code, stderr).toBe(0);
		expect(`${stdout}\n${stderr}`).not.toContain("lin_api_");
		const installed = Bun.file(join(bin, "linear-tracker"));
		expect(await installed.exists()).toBe(true);
		const source = await installed.text();
		expect(source.startsWith("#!/usr/bin/env bun")).toBe(true);
		expect(source).not.toContain("DELIVERY_PACK_ROOT");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
