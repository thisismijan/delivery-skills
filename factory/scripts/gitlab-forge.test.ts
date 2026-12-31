import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type GitLabForgeDeps,
	type GitLabRequest,
	addedLineAnchors,
	gitlabIidFromRef,
	handleGitLabForgeCli,
	parseGitOrigin,
	runGitLabForge,
} from "../../providers/gitlab/gitlab-forge";
import { parseForgeOperationResult } from "./forge-provider";

const fixtures = join(
	import.meta.dir,
	"..",
	"..",
	"providers",
	"gitlab",
	"fixtures",
);
const TOKEN = "glpat-fixture-token-never-leak";
const HEAD = "aaa111bbb222ccc333ddd444eee555fff666aaa1";

function loadFixture(name: string): unknown {
	return JSON.parse(readFileSync(join(fixtures, name), "utf8")) as unknown;
}

function envelope(
	input: Record<string, unknown>,
	extra: Record<string, unknown> = {},
) {
	return {
		version: 1,
		provider: "gitlab",
		repositoryRoot: "/tmp/app",
		...extra,
		input,
	};
}

function recordingDeps(handler: (request: GitLabRequest) => unknown): {
	deps: GitLabForgeDeps;
	requests: GitLabRequest[];
} {
	const requests: GitLabRequest[] = [];
	return {
		requests,
		deps: {
			env: { GITLAB_TOKEN: TOKEN },
			gitRemoteUrl: async () =>
				"https://oauth2:glpat-fixture-token-never-leak@gitlab.example/acme/app.git",
			readFile: async () => {
				throw new Error(
					"token file should not be read when GITLAB_TOKEN is set",
				);
			},
			fileExists: () => false,
			perPage: 2,
			gitlabRequest: async (request) => {
				requests.push(request);
				expect(request.url).not.toContain(TOKEN);
				expect(request.headers["PRIVATE-TOKEN"]).toBe(TOKEN);
				return handler(request);
			},
		},
	};
}

function resource(url: string): string {
	const marker = "/merge_requests";
	const index = url.indexOf(marker);
	return index >= 0 ? url.slice(index) : url;
}

test("origin parsing strips credentials and nested groups stay one project path", () => {
	expect(
		parseGitOrigin(
			"https://oauth2:glpat-fixture-token-never-leak@gitlab.example/acme/nested/app.git",
		),
	).toEqual({
		host: "https://gitlab.example",
		project: "acme/nested/app",
	});
	expect(parseGitOrigin("git@gitlab.example:acme/app.git")).toEqual({
		host: "https://gitlab.example",
		project: "acme/app",
	});
	expect(parseGitOrigin("ssh://git@gitlab.example/acme/app.git")).toEqual({
		host: "https://gitlab.example",
		project: "acme/app",
	});
	expect(
		JSON.stringify(
			parseGitOrigin(
				"https://oauth2:glpat-fixture-token-never-leak@gitlab.example/acme/app.git",
			),
		),
	).not.toContain(TOKEN);
});

test("GitLab IIDs are accepted while opaque core refs are rejected at the API boundary", () => {
	expect(gitlabIidFromRef("42")).toBe("42");
	expect(gitlabIidFromRef("!42")).toBe("42");
	expect(() => gitlabIidFromRef("native:42")).toThrow(/numeric/);
	expect(() => gitlabIidFromRef("abc")).toThrow(/numeric/);
});

test("added-line anchors skip file headers and count from hunk starts", () => {
	const changes = loadFixture("changes.json") as {
		changes: Array<{ new_path: string; diff: string }>;
	};
	expect(addedLineAnchors(changes.changes)).toEqual([
		{ path: "src/example.ts", line: 2 },
		{ path: "docs/README.md", line: 2 },
	]);
});

test("find returns normalized summaries for a source branch without product fields", async () => {
	const { deps, requests } = recordingDeps((request) => {
		expect(resource(request.url)).toMatch(/^\/merge_requests\?/);
		expect(request.url).toContain(
			"source_branch=cursor%2Fgeneric-forge-provider-327b",
		);
		expect(request.url).toContain("acme%2Fapp");
		if (request.url.includes("page=1")) return loadFixture("find.json");
		return [];
	});
	const result = (await runGitLabForge(
		"find",
		envelope({ sourceBranch: "cursor/generic-forge-provider-327b" }),
		deps,
	)) as { changes: Array<Record<string, unknown>> };
	expect(result.changes).toHaveLength(2);
	expect(() => parseForgeOperationResult("find", result)).not.toThrow();
	expect(result.changes[0]).toMatchObject({
		version: 1,
		provider: "gitlab",
		ref: "42",
		state: "open",
		branches: {
			source: "cursor/generic-forge-provider-327b",
			target: "main",
		},
		title: "Keep review evidence complete",
	});
	expect(JSON.stringify(result)).not.toContain("iid");
	expect(JSON.stringify(result)).not.toContain(TOKEN);
	expect(requests.every((request) => request.method === "GET")).toBe(true);
});

test("read binds revisions and represents missing pipeline evidence explicitly", async () => {
	const withPipeline = recordingDeps(() => loadFixture("merge-request.json"));
	const opened = (await runGitLabForge(
		"read",
		envelope({ ref: "42" }),
		withPipeline.deps,
	)) as Record<string, unknown>;
	expect(opened).toMatchObject({
		provider: "gitlab",
		ref: "42",
		revisions: { head: HEAD },
		pipeline: {
			available: true,
			status: "success",
			revision: HEAD,
			current: true,
			url: "https://gitlab.example/acme/app/-/pipelines/88",
		},
	});
	expect(() => parseForgeOperationResult("read", opened)).not.toThrow();

	const without = recordingDeps(() =>
		loadFixture("merge-request-no-pipeline.json"),
	);
	const bare = (await runGitLabForge(
		"read",
		envelope({ ref: "7" }),
		without.deps,
	)) as Record<string, unknown>;
	expect(bare.pipeline).toEqual({ available: false });
	expect(bare.author).toBe("ada");
});

test("read verifies merged-results and stale pipeline revisions against the change head", async () => {
	const base = loadFixture("merge-request.json") as Record<string, unknown>;
	const pipeline = base.head_pipeline as Record<string, unknown>;
	const mergedRevision = "merged-results-revision";
	const merged = recordingDeps((request) => {
		if (request.url.includes("/repository/commits/")) {
			return { parent_ids: ["target-head", HEAD] };
		}
		return {
			...base,
			head_pipeline: { ...pipeline, sha: mergedRevision },
		};
	});
	const current = (await runGitLabForge(
		"read",
		envelope({ ref: "42" }),
		merged.deps,
	)) as { pipeline: { current: boolean; revision: string } };
	expect(current.pipeline).toMatchObject({
		current: true,
		revision: mergedRevision,
	});

	const stale = recordingDeps((request) => {
		if (request.url.includes("/repository/commits/")) {
			return { parent_ids: ["target-head", "older-source-head"] };
		}
		return {
			...base,
			head_pipeline: { ...pipeline, sha: "stale-revision" },
		};
	});
	const outdated = (await runGitLabForge(
		"read",
		envelope({ ref: "42" }),
		stale.deps,
	)) as { pipeline: { current: boolean } };
	expect(outdated.pipeline.current).toBe(false);
});

test("pipeline reads status for the exact requested revision", async () => {
	const { deps, requests } = recordingDeps(() => [
		{
			id: 91,
			sha: HEAD,
			status: "success",
			web_url: "https://gitlab.example/acme/app/-/pipelines/91",
		},
	]);
	const result = (await runGitLabForge(
		"pipeline",
		envelope({ revision: HEAD }),
		deps,
	)) as Record<string, unknown>;
	expect(result).toMatchObject({
		version: 1,
		provider: "gitlab",
		revision: HEAD,
		pipeline: {
			available: true,
			status: "success",
			revision: HEAD,
		},
	});
	expect(() => parseForgeOperationResult("pipeline", result)).not.toThrow();
	expect(requests[0]?.url).toContain(
		`/pipelines?sha=${encodeURIComponent(HEAD)}`,
	);
});

test("files, diff, commits, discussions, and anchors bind the requested change and head revision", async () => {
	const { deps } = recordingDeps((request) => {
		const path = resource(request.url);
		if (
			path === "/merge_requests/42" ||
			path.startsWith("/merge_requests/42?")
		) {
			return loadFixture("merge-request.json");
		}
		if (path.startsWith("/merge_requests/42/changes"))
			return loadFixture("changes.json");
		if (
			path.startsWith("/merge_requests/42/commits") &&
			request.url.includes("page=1")
		) {
			return loadFixture("commits-page-1.json");
		}
		if (
			path.startsWith("/merge_requests/42/commits") &&
			request.url.includes("page=2")
		) {
			return loadFixture("commits-page-2.json");
		}
		if (
			path.startsWith("/merge_requests/42/discussions") &&
			request.url.includes("page=1")
		) {
			return loadFixture("discussions-page-1.json");
		}
		if (
			path.startsWith("/merge_requests/42/discussions") &&
			request.url.includes("page=2")
		) {
			return loadFixture("discussions-page-2.json");
		}
		throw new Error(`unexpected ${request.method} ${path}`);
	});

	for (const operation of [
		"files",
		"diff",
		"commits",
		"discussions",
		"anchors",
	] as const) {
		const result = (await runGitLabForge(
			operation,
			envelope({ ref: "!42" }),
			deps,
		)) as Record<string, unknown>;
		expect(result).toMatchObject({
			version: 1,
			provider: "gitlab",
			ref: "!42",
			headRevision: HEAD,
		});
		expect(() => parseForgeOperationResult(operation, result)).not.toThrow();
	}

	const files = (await runGitLabForge(
		"files",
		envelope({ ref: "42" }),
		deps,
	)) as { files: Array<Record<string, unknown>> };
	expect(files.files).toEqual([
		{
			path: "src/example.ts",
			status: "modified",
			additions: 1,
			deletions: 1,
		},
		{
			path: "docs/README.md",
			previousPath: "README.md",
			status: "renamed",
			additions: 1,
			deletions: 0,
		},
	]);

	const diff = (await runGitLabForge(
		"diff",
		envelope({ ref: "42" }),
		deps,
	)) as { unifiedDiff: string; complete: boolean };
	expect(diff.complete).toBe(true);
	expect(diff.unifiedDiff).toContain("=== src/example.ts ===");
	expect(diff.unifiedDiff).toContain("+added");

	const commits = (await runGitLabForge(
		"commits",
		envelope({ ref: "42" }),
		deps,
	)) as { commits: Array<{ title: string; sha: string }> };
	expect(commits.commits.map((commit) => commit.title)).toEqual([
		"Oldest commit",
		"Middle commit",
		"Newest commit",
	]);

	const discussions = (await runGitLabForge(
		"discussions",
		envelope({ ref: "42" }),
		deps,
	)) as { discussions: Array<{ id: string; notes: Array<{ id: string }> }> };
	expect(discussions.discussions.map((thread) => thread.id)).toEqual([
		"discussion-one",
		"discussion-two",
		"discussion-three",
	]);
	expect(discussions.discussions[0]?.notes[0]).toMatchObject({
		id: "101",
		anchor: { path: "src/example.ts", line: 2, side: "new" },
	});

	const anchors = (await runGitLabForge(
		"anchors",
		envelope({ ref: "42" }),
		deps,
	)) as { anchors: Array<{ path: string; line: number }> };
	expect(anchors.anchors).toEqual([
		{ path: "src/example.ts", line: 2 },
		{ path: "docs/README.md", line: 2 },
	]);
});

test("diff overflow is refused instead of returning a partial review", async () => {
	const { deps, requests } = recordingDeps((request) => {
		if (resource(request.url).startsWith("/merge_requests/42/changes")) {
			return loadFixture("changes-overflow.json");
		}
		return loadFixture("merge-request.json");
	});
	await expect(
		runGitLabForge("diff", envelope({ ref: "42" }), deps),
	).rejects.toThrow(/truncated/);
	await expect(
		runGitLabForge("files", envelope({ ref: "42" }), deps),
	).rejects.toThrow(/truncated/);
	expect(requests.some((request) => request.method !== "GET")).toBe(false);
});

test("unapproved mutations never reach GitLab", async () => {
	const { deps, requests } = recordingDeps(() => {
		throw new Error("network should not run");
	});
	for (const [operation, input] of [
		["create", { title: "x", sourceBranch: "a", targetBranch: "main" }],
		["set-draft", { ref: "42", draft: false }],
		["note", { ref: "42", body: "hello" }],
		["reply", { ref: "42", discussionRef: "discussion-one", body: "hello" }],
	] as const) {
		await expect(
			runGitLabForge(operation, envelope(input), deps),
		).rejects.toThrow(/approved/);
	}
	expect(requests).toEqual([]);
});

test("approved mutations return receipts and never expose credentials", async () => {
	const { deps, requests } = recordingDeps((request) => {
		const path = resource(request.url).split("?")[0] ?? "";
		if (request.method === "POST" && path === "/merge_requests") {
			expect(request.body).toEqual({
				title: "Draft: Open a draft change",
				source_branch: "cursor/generic-forge-provider-327b",
				target_branch: "main",
				description: "Created from the normalized envelope.",
				squash: true,
			});
			return loadFixture("create-mr.json");
		}
		if (request.method === "PUT" && path === "/merge_requests/42") {
			expect(request.body).toEqual({ title: "Keep review evidence complete" });
			const mr = loadFixture("merge-request.json") as Record<string, unknown>;
			return { ...mr, draft: false };
		}
		if (request.method === "POST" && path === "/merge_requests/42/notes") {
			expect(request.body).toEqual({ body: "Holdout review passed." });
			return loadFixture("note.json");
		}
		if (
			request.method === "POST" &&
			path === "/merge_requests/42/discussions/discussion-one/notes"
		) {
			expect(request.body).toEqual({ body: "Acknowledged." });
			return loadFixture("note.json");
		}
		if (request.method === "GET") return loadFixture("merge-request.json");
		throw new Error(`unexpected ${request.method} ${path}`);
	});

	const created = (await runGitLabForge(
		"create",
		envelope({
			approved: true,
			title: "Open a draft change",
			sourceBranch: "cursor/generic-forge-provider-327b",
			targetBranch: "main",
			description: "Created from the normalized envelope.",
			draft: true,
		}),
		deps,
	)) as Record<string, unknown>;
	expect(created).toMatchObject({
		version: 1,
		provider: "gitlab",
		operation: "create",
		ref: "99",
		url: "https://gitlab.example/acme/app/-/merge_requests/99",
	});
	expect(() => parseForgeOperationResult("create", created)).not.toThrow();

	const nonDraft = (await runGitLabForge(
		"create",
		envelope({
			approved: true,
			title: "Open a non-draft change",
			sourceBranch: "cursor/generic-forge-provider-327b",
			targetBranch: "main",
			description: "Created ready for MR review.",
			draft: false,
		}),
		recordingDeps((request) => {
			if (request.method === "POST") {
				expect(request.body).toEqual({
					title: "Open a non-draft change",
					source_branch: "cursor/generic-forge-provider-327b",
					target_branch: "main",
					description: "Created ready for MR review.",
					squash: true,
				});
				return loadFixture("create-mr.json");
			}
			throw new Error(`unexpected ${request.method}`);
		}).deps,
	)) as Record<string, unknown>;
	expect(() => parseForgeOperationResult("create", nonDraft)).not.toThrow();

	const draft = await runGitLabForge(
		"set-draft",
		envelope({ approved: true, ref: "42", draft: false }),
		deps,
	);
	expect(draft).toMatchObject({ operation: "set-draft", ref: "42" });
	expect(() => parseForgeOperationResult("set-draft", draft)).not.toThrow();

	const note = await runGitLabForge(
		"note",
		envelope({ approved: true, ref: "42", body: "Holdout review passed." }),
		deps,
	);
	expect(note).toMatchObject({
		operation: "note",
		noteId: "501",
		url: "https://gitlab.example/acme/app/-/merge_requests/42#note_501",
	});
	expect(() => parseForgeOperationResult("note", note)).not.toThrow();

	const reply = await runGitLabForge(
		"reply",
		envelope({
			approved: true,
			ref: "42",
			discussionId: "discussion-one",
			body: "Acknowledged.",
		}),
		deps,
	);
	expect(reply).toMatchObject({
		operation: "reply",
		noteId: "501",
		discussionId: "discussion-one",
	});
	expect(() => parseForgeOperationResult("reply", reply)).not.toThrow();
	expect(JSON.stringify({ created, draft, note, reply })).not.toContain(TOKEN);
	expect(requests.every((request) => !request.url.includes(TOKEN))).toBe(true);
	expect(requests.length).toBeGreaterThan(0);
});

test("inline notes validate anchors and use normalized diff refs", async () => {
	const { deps, requests } = recordingDeps((request) => {
		const path = resource(request.url);
		if (path.startsWith("/merge_requests/42/changes"))
			return loadFixture("changes.json");
		if (request.method === "POST") {
			expect(request.body).toMatchObject({
				body: "Inline finding.",
				position: {
					position_type: "text",
					new_path: "src/example.ts",
					new_line: 2,
					head_sha: HEAD,
				},
			});
			return loadFixture("discussion-create.json");
		}
		return loadFixture("merge-request.json");
	});
	const result = (await runGitLabForge(
		"note",
		envelope({
			approved: true,
			ref: "42",
			body: "Inline finding.",
			anchor: { path: "src/example.ts", line: 2 },
		}),
		deps,
	)) as Record<string, unknown>;
	expect(result).toMatchObject({
		operation: "note",
		ref: "42",
	});
	expect(() => parseForgeOperationResult("note", result)).not.toThrow();
	expect(requests.some((request) => request.method === "POST")).toBe(true);

	await expect(
		runGitLabForge(
			"note",
			envelope({
				approved: true,
				ref: "42",
				body: "Bad anchor.",
				anchor: { path: "src/example.ts", line: 99 },
			}),
			deps,
		),
	).rejects.toThrow(/added line/);
});

test("merge, close, and resolve stay human-owned", async () => {
	const { deps, requests } = recordingDeps(() => {
		throw new Error("network should not run");
	});
	for (const operation of ["merge", "close", "resolve", "delete", "approve"]) {
		await expect(
			runGitLabForge(operation, envelope({ approved: true, ref: "42" }), deps),
		).rejects.toThrow(/does not merge, close, approve, delete, or resolve/);
	}
	expect(requests).toEqual([]);
});

test("CLI speaks operation argv plus version-1 JSON stdin", async () => {
	const { deps } = recordingDeps(() => loadFixture("merge-request.json"));
	let stdout = "";
	let stderr = "";
	const code = await handleGitLabForgeCli({
		argv: ["read"],
		stdin: JSON.stringify(envelope({ ref: "42" })),
		deps,
		stdout: (text) => {
			stdout += text;
		},
		stderr: (text) => {
			stderr += text;
		},
	});
	expect(code).toBe(0);
	expect(stderr).toBe("");
	expect(JSON.parse(stdout)).toMatchObject({ provider: "gitlab", ref: "42" });
	expect(stdout).not.toContain(TOKEN);
});

test("CLI rejects missing credentials without putting secrets on argv", async () => {
	const root = await mkdtemp(join(tmpdir(), "gitlab-forge-cli-"));
	try {
		const proc = Bun.spawn(
			[
				"bun",
				join(
					import.meta.dir,
					"..",
					"..",
					"providers",
					"gitlab",
					"gitlab-forge.ts",
				),
				"read",
			],
			{
				cwd: root,
				env: {
					PATH: process.env.PATH,
					HOME: root,
					GITLAB_TOKEN: "",
					GL_TOKEN_FILE: join(root, "missing"),
				},
				stdin: "pipe",
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		proc.stdin.write(
			JSON.stringify({
				version: 1,
				repositoryRoot: root,
				input: { ref: "42" },
			}),
		);
		proc.stdin.end();
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(code).toBe(1);
		expect(stdout).toBe("");
		expect(stderr).toMatch(/GITLAB_TOKEN/);
		expect(stderr).not.toContain(TOKEN);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("token files are used when GITLAB_TOKEN is absent", async () => {
	const root = await mkdtemp(join(tmpdir(), "gitlab-forge-token-"));
	try {
		const tokenPath = join(root, "gitlab-token");
		await writeFile(tokenPath, `${TOKEN}\n`);
		const { deps, requests } = recordingDeps(() =>
			loadFixture("merge-request.json"),
		);
		deps.env = { HOME: root, GITLAB_TOKEN: "" };
		deps.fileExists = (path) => path === tokenPath;
		deps.readFile = async (path) => {
			expect(path).toBe(tokenPath);
			return `${TOKEN}\r\n`;
		};
		await runGitLabForge("read", envelope({ ref: "42" }), deps);
		expect(requests[0]?.headers["PRIVATE-TOKEN"]).toBe(TOKEN);
		expect(requests[0]?.url).not.toContain(TOKEN);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("approvals report who approved and whether every rule is met", async () => {
	for (const [body, expected] of [
		[
			{
				approved: true,
				approvals_left: 0,
				approved_by: [{ user: { username: "reviewer" } }],
			},
			{ available: true, approvedBy: ["reviewer"], rulesMet: true },
		],
		[
			{ approved: false, approvals_left: 1, approved_by: [] },
			{ available: true, approvedBy: [], rulesMet: false },
		],
		[{}, { available: false }],
	] as const) {
		const { deps } = recordingDeps((request) =>
			resource(request.url) === "/merge_requests/42/approvals"
				? body
				: loadFixture("merge-request.json"),
		);
		const result = (await runGitLabForge(
			"approvals",
			envelope({ ref: "42" }),
			deps,
		)) as Record<string, unknown>;
		expect(result.approval).toEqual(expected);
		expect(result.headRevision).toBe(HEAD);
		expect(() => parseForgeOperationResult("approvals", result)).not.toThrow();
	}
});

test("land squash-merges with the head guard and reports the merged commit", async () => {
	const merged = "f".repeat(40);
	const { deps, requests } = recordingDeps((request) => {
		if (request.method === "PUT") {
			return {
				...(loadFixture("merge-request.json") as Record<string, unknown>),
				state: "merged",
				squash_commit_sha: merged,
			};
		}
		return loadFixture("merge-request.json");
	});
	const result = (await runGitLabForge(
		"land",
		envelope({ approved: true, ref: "42", headRevision: HEAD }),
		deps,
	)) as Record<string, unknown>;
	expect(result).toMatchObject({
		operation: "land",
		ref: "42",
		mergedRevision: merged,
	});
	expect(() => parseForgeOperationResult("land", result)).not.toThrow();
	const put = requests.find((request) => request.method === "PUT");
	expect(resource(put?.url ?? "")).toBe("/merge_requests/42/merge");
	expect(put?.body).toEqual({
		sha: HEAD,
		squash: true,
		should_remove_source_branch: true,
	});
});

test("land refuses a moved head, a missing approval, or an unmerged response", async () => {
	const { deps, requests } = recordingDeps(() =>
		loadFixture("merge-request.json"),
	);
	await expect(
		runGitLabForge(
			"land",
			envelope({ approved: true, ref: "42", headRevision: "b".repeat(40) }),
			deps,
		),
	).rejects.toThrow(/new commits/);
	await expect(
		runGitLabForge("land", envelope({ ref: "42", headRevision: HEAD }), deps),
	).rejects.toThrow(/approved/);
	expect(requests.some((request) => request.method === "PUT")).toBe(false);
	await expect(
		runGitLabForge(
			"land",
			envelope({ approved: true, ref: "42", headRevision: HEAD }),
			deps,
		),
	).rejects.toThrow(/did not merge/);
});

test("recent-merged lists merged MRs read-only with normalized notes, labels, revert detection, and GitHub parity", async () => {
	const { deps, requests } = recordingDeps((request) => {
		const path = resource(request.url);
		if (path.startsWith("/merge_requests?state=merged")) {
			if (path.includes("page=1")) {
				return [
					{
						iid: 104,
						title: 'Revert "feat(auth): rotate tokens"',
						description: "Reverts !100",
						web_url: "https://gitlab.example/acme/app/-/merge_requests/104",
						state: "merged",
						merged_at: "2026-12-17T14:00:00Z",
						labels: ["revert", "auth"],
					},
					{
						iid: 103,
						title: "feat(api): validate payload",
						description: "adds zod validation",
						web_url: "https://gitlab.example/acme/app/-/merge_requests/103",
						state: "merged",
						merged_at: "2026-12-16T10:00:00Z",
						labels: ["api"],
					},
				];
			}
			return [];
		}
		if (path.startsWith("/merge_requests/104/discussions")) {
			return [
				{
					id: "d-1",
					notes: [
						{
							id: 1,
							author: { username: "alice" },
							body: "merged",
							system: true,
							created_at: "2026-12-17T14:00:00Z",
						},
						{
							id: 2,
							author: { username: "alice" },
							body: "Unhandled rejection caused session drops in prod.",
							system: false,
							created_at: "2026-12-17T13:30:00Z",
						},
					],
				},
			];
		}
		if (path.startsWith("/merge_requests/103/discussions")) {
			return [
				{
					id: "d-2",
					notes: [
						{
							id: 3,
							author: { username: "bob" },
							body: "Missing null check when payload.user is undefined.",
							system: false,
							created_at: "2026-12-16T09:15:00Z",
						},
					],
				},
			];
		}
		throw new Error(`Unexpected request: ${request.method} ${request.url}`);
	});

	const result = await runGitLabForge(
		"recent-merged",
		envelope({ limit: 2 }),
		deps,
	);
	const parsed = parseForgeOperationResult("recent-merged", result);
	expect(parsed).toEqual({
		version: 1,
		provider: "gitlab",
		changes: [
			{
				ref: "104",
				title: 'Revert "feat(auth): rotate tokens"',
				description: "Reverts !100",
				url: "https://gitlab.example/acme/app/-/merge_requests/104",
				mergedAt: "2026-12-17T14:00:00Z",
				isRevert: true,
				labels: ["revert", "auth"],
				notes: [
					{
						author: "alice",
						body: "Unhandled rejection caused session drops in prod.",
						createdAt: "2026-12-17T13:30:00Z",
					},
				],
			},
			{
				ref: "103",
				title: "feat(api): validate payload",
				description: "adds zod validation",
				url: "https://gitlab.example/acme/app/-/merge_requests/103",
				mergedAt: "2026-12-16T10:00:00Z",
				isRevert: false,
				labels: ["api"],
				notes: [
					{
						author: "bob",
						body: "Missing null check when payload.user is undefined.",
						createdAt: "2026-12-16T09:15:00Z",
					},
				],
			},
		],
	});
	expect(requests.every((request) => request.method === "GET")).toBe(true);

	const empty = recordingDeps(() => []);
	expect(
		parseForgeOperationResult(
			"recent-merged",
			await runGitLabForge("recent-merged", envelope({}), empty.deps),
		),
	).toEqual({
		version: 1,
		provider: "gitlab",
		changes: [],
	});

	await expect(
		runGitLabForge("recent-merged", envelope({ limit: 0 }), empty.deps),
	).rejects.toThrow(/positive integer/i);
});

test("branch-protection reads GitLab protected branch and project gates strictly via GET with GitHub parity", async () => {
	const projectResource = (url: string): string => {
		const marker = "/projects/acme%2Fapp";
		const index = url.indexOf(marker);
		return index >= 0 ? url.slice(index + marker.length) : url;
	};
	const guarded = recordingDeps((request) => {
		const path = projectResource(request.url);
		if (path === "") {
			return {
				default_branch: "main",
				only_allow_merge_if_pipeline_succeeds: true,
				approvals_before_merge: 1,
			};
		}
		if (path === "/protected_branches/main") {
			return {
				name: "main",
				push_access_levels: [{ access_level: 0 }],
				merge_access_levels: [{ access_level: 40 }],
				allow_force_push: false,
				code_owner_approval_required: true,
			};
		}
		throw new Error(`Unexpected request: ${request.method} ${request.url}`);
	});
	expect(
		parseForgeOperationResult(
			"branch-protection",
			await runGitLabForge("branch-protection", envelope({}), guarded.deps),
		),
	).toEqual({
		version: 1,
		provider: "gitlab",
		branch: "main",
		accessible: true,
		protected: true,
		directPushRestricted: true,
		forcePushBlocked: true,
		requiresReview: true,
		requiresChecks: true,
	});
	expect(guarded.requests.every((r) => r.method === "GET")).toBe(true);

	const permissive = recordingDeps((request) => {
		const path = projectResource(request.url);
		if (path === "") {
			return {
				default_branch: "main",
				only_allow_merge_if_pipeline_succeeds: false,
				approvals_before_merge: 0,
			};
		}
		if (path === "/protected_branches/main") {
			return {
				name: "main",
				push_access_levels: [{ access_level: 40 }],
				merge_access_levels: [{ access_level: 40 }],
				allow_force_push: true,
				code_owner_approval_required: false,
			};
		}
		if (path === "/approval_rules") {
			return [];
		}
		throw new Error(`Unexpected request: ${request.method} ${request.url}`);
	});
	expect(
		parseForgeOperationResult(
			"branch-protection",
			await runGitLabForge("branch-protection", envelope({}), permissive.deps),
		),
	).toMatchObject({
		version: 1,
		provider: "gitlab",
		branch: "main",
		accessible: true,
		protected: true,
		directPushRestricted: false,
		forcePushBlocked: false,
		requiresReview: false,
		requiresChecks: false,
	});

	const unprotected = recordingDeps((request) => {
		const path = projectResource(request.url);
		if (path === "") {
			return {
				default_branch: "main",
				only_allow_merge_if_pipeline_succeeds: false,
				approvals_before_merge: 0,
			};
		}
		if (path === "/protected_branches/main") {
			throw new Error(
				"GitLab answered HTTP 404 for GET /projects/acme/app/protected_branches/main.",
			);
		}
		if (path === "/repository/branches/main") {
			return { name: "main", protected: false };
		}
		throw new Error(`Unexpected request: ${request.method} ${request.url}`);
	});
	expect(
		parseForgeOperationResult(
			"branch-protection",
			await runGitLabForge("branch-protection", envelope({}), unprotected.deps),
		),
	).toEqual({
		version: 1,
		provider: "gitlab",
		branch: "main",
		accessible: true,
		protected: false,
		directPushRestricted: false,
		forcePushBlocked: false,
		requiresReview: false,
		requiresChecks: false,
	});

	const forbidden = recordingDeps((request) => {
		const path = projectResource(request.url);
		if (path === "") {
			return { default_branch: "main" };
		}
		if (path === "/protected_branches/main") {
			throw new Error("GitLab authentication failed.");
		}
		throw new Error(`Unexpected request: ${request.method} ${request.url}`);
	});
	const scopeResult = parseForgeOperationResult(
		"branch-protection",
		await runGitLabForge("branch-protection", envelope({}), forbidden.deps),
	);
	expect(scopeResult).toMatchObject({
		version: 1,
		provider: "gitlab",
		branch: "main",
		accessible: false,
		protected: false,
		directPushRestricted: null,
		forcePushBlocked: null,
		requiresReview: null,
		requiresChecks: null,
	});
	expect("note" in scopeResult && scopeResult.note).toMatch(
		/scope|permission|access/i,
	);
	expect(JSON.stringify(scopeResult)).not.toContain(TOKEN);

	const unauth = recordingDeps(() => {
		throw new Error("should not call network without credentials");
	});
	unauth.deps.env = {};
	unauth.deps.fileExists = () => false;
	const unauthResult = parseForgeOperationResult(
		"branch-protection",
		await runGitLabForge("branch-protection", envelope({}), unauth.deps),
	);
	expect(unauthResult).toMatchObject({
		version: 1,
		provider: "gitlab",
		branch: "main",
		accessible: false,
		protected: false,
		directPushRestricted: null,
		forcePushBlocked: null,
		requiresReview: null,
		requiresChecks: null,
	});
	expect(unauth.requests).toHaveLength(0);
});

test("resolve-thread resolves one discussion with the head guard", async () => {
	const { deps, requests } = recordingDeps((request) => {
		if (request.method === "PUT") {
			return {
				id: "abc",
				notes: [
					{ id: 1, resolvable: true, resolved: true },
					{ id: 2, resolvable: false, system: true },
				],
			};
		}
		return loadFixture("merge-request.json");
	});
	const result = (await runGitLabForge(
		"resolve-thread",
		envelope({
			approved: true,
			ref: "42",
			discussionId: "abc",
			headRevision: HEAD,
		}),
		deps,
	)) as Record<string, unknown>;
	expect(result).toMatchObject({
		operation: "resolve-thread",
		ref: "42",
		discussionId: "abc",
	});
	expect(() =>
		parseForgeOperationResult("resolve-thread", result),
	).not.toThrow();
	const puts = requests.filter((request) => request.method === "PUT");
	expect(puts.map((request) => resource(request.url))).toEqual([
		"/merge_requests/42/discussions/abc",
	]);
	expect(puts[0]?.body).toEqual({ resolved: true });
});

test("resolve-thread refuses a moved head, an unapproved request, or an unresolved response", async () => {
	const { deps, requests } = recordingDeps((request) =>
		request.method === "PUT"
			? { id: "abc", notes: [{ id: 1, resolvable: true, resolved: false }] }
			: loadFixture("merge-request.json"),
	);
	await expect(
		runGitLabForge(
			"resolve-thread",
			envelope({
				approved: true,
				ref: "42",
				discussionId: "abc",
				headRevision: "b".repeat(40),
			}),
			deps,
		),
	).rejects.toThrow(/new commits/);
	await expect(
		runGitLabForge(
			"resolve-thread",
			envelope({ ref: "42", discussionId: "abc", headRevision: HEAD }),
			deps,
		),
	).rejects.toThrow(/approved/);
	expect(requests.some((request) => request.method === "PUT")).toBe(false);
	await expect(
		runGitLabForge(
			"resolve-thread",
			envelope({
				approved: true,
				ref: "42",
				discussionId: "abc",
				headRevision: HEAD,
			}),
			deps,
		),
	).rejects.toThrow(/did not resolve/);
});

test("land reports a merge train or pending-pipeline merge as queued, never as merged", async () => {
	for (const queued of [
		{ state: "opened", merge_when_pipeline_succeeds: true },
		{ state: "opened", merge_train: true },
		{ state: "opened", merge_train_car: { id: 7 } },
		{ state: "queued" },
	]) {
		const { deps, requests } = recordingDeps((request) => {
			if (request.method === "PUT") {
				return {
					...(loadFixture("merge-request.json") as Record<string, unknown>),
					...queued,
				};
			}
			return loadFixture("merge-request.json");
		});
		const result = (await runGitLabForge(
			"land",
			envelope({ approved: true, ref: "42", headRevision: HEAD }),
			deps,
		)) as Record<string, unknown>;
		expect(result).toMatchObject({ operation: "land", queued: true });
		expect(result).not.toHaveProperty("mergedRevision");
		expect(() => parseForgeOperationResult("land", result)).not.toThrow();
		const put = requests.find((request) => request.method === "PUT");
		expect(put?.body).toEqual({
			sha: HEAD,
			squash: true,
			should_remove_source_branch: true,
		});
	}
});

test("land treats state merged as landed even when a stale queue flag remains", async () => {
	const merged = "f".repeat(40);
	const { deps } = recordingDeps((request) =>
		request.method === "PUT"
			? {
					...(loadFixture("merge-request.json") as Record<string, unknown>),
					state: "merged",
					merge_when_pipeline_succeeds: true,
					squash_commit_sha: merged,
				}
			: loadFixture("merge-request.json"),
	);
	const result = (await runGitLabForge(
		"land",
		envelope({ approved: true, ref: "42", headRevision: HEAD }),
		deps,
	)) as Record<string, unknown>;
	expect(result).toMatchObject({ mergedRevision: merged });
	expect(result).not.toHaveProperty("queued");
});

test("a closed merge request is neither queued nor landed", async () => {
	const { deps } = recordingDeps((request) =>
		request.method === "PUT"
			? {
					...(loadFixture("merge-request.json") as Record<string, unknown>),
					state: "closed",
					merge_train_car: { id: 7 },
				}
			: loadFixture("merge-request.json"),
	);
	await expect(
		runGitLabForge(
			"land",
			envelope({ approved: true, ref: "42", headRevision: HEAD }),
			deps,
		),
	).rejects.toThrow(/did not merge/);
});
