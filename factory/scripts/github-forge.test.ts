import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	GitHubHttpError,
	graphqlUrl,
} from "../../providers/github/github-client";
import {
	type GitHubDeps,
	type GitHubRequest,
	addedLineAnchors,
	aggregateCheckRuns,
	githubNumberFromRef,
	handleGitHubForgeCli,
	parseGitHubOrigin,
	runGitHubForge,
} from "../../providers/github/github-forge";
import { parseForgeOperationResult } from "./forge-provider";

const fixtures = join(
	import.meta.dir,
	"..",
	"..",
	"providers",
	"github",
	"fixtures",
);
const TOKEN = "github_pat_fixture-token-never-leak";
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
		provider: "github",
		repositoryRoot: "/tmp/app",
		...extra,
		input,
	};
}

function recordingDeps(handler: (request: GitHubRequest) => unknown): {
	deps: GitHubDeps;
	requests: GitHubRequest[];
} {
	const requests: GitHubRequest[] = [];
	return {
		requests,
		deps: {
			env: { GITHUB_TOKEN: TOKEN },
			gitRemoteUrl: async () =>
				"https://x-access-token:github_pat_fixture-token-never-leak@github.com/acme/app.git",
			readFile: async () => {
				throw new Error(
					"token file should not be read when GITHUB_TOKEN is set",
				);
			},
			fileExists: () => false,
			perPage: 2,
			githubRequest: async (request) => {
				requests.push(request);
				expect(request.url).not.toContain(TOKEN);
				expect(request.headers.Authorization).toBe(`Bearer ${TOKEN}`);
				return handler(request);
			},
		},
	};
}

function resource(url: string): string {
	const marker = "/repos/acme/app";
	const index = url.indexOf(marker);
	return index >= 0 ? url.slice(index + marker.length) : url;
}

test("origin parsing strips credentials and keeps owner/repo", () => {
	expect(
		parseGitHubOrigin(
			"https://x-access-token:github_pat_fixture-token-never-leak@github.com/acme/app.git",
		),
	).toEqual({
		host: "https://github.com",
		apiBase: "https://api.github.com",
		repository: "acme/app",
		owner: "acme",
	});
	expect(parseGitHubOrigin("git@github.com:acme/app.git")).toEqual({
		host: "https://github.com",
		apiBase: "https://api.github.com",
		repository: "acme/app",
		owner: "acme",
	});
	expect(parseGitHubOrigin("ssh://git@github.example/acme/app.git")).toEqual({
		host: "https://github.example",
		apiBase: "https://github.example/api/v3",
		repository: "acme/app",
		owner: "acme",
	});
	expect(
		JSON.stringify(
			parseGitHubOrigin(
				"https://x-access-token:github_pat_fixture-token-never-leak@github.com/acme/app.git",
			),
		),
	).not.toContain(TOKEN);
});

test("GitHub numbers are accepted while opaque core refs are rejected at the API boundary", () => {
	expect(githubNumberFromRef("42")).toBe("42");
	expect(githubNumberFromRef("#42")).toBe("42");
	expect(() => githubNumberFromRef("native:42")).toThrow(/numeric/);
	expect(() => githubNumberFromRef("abc")).toThrow(/numeric/);
});

test("added-line anchors skip file headers and count from hunk starts", () => {
	const files = loadFixture("files.json") as Array<{
		filename: string;
		patch: string;
	}>;
	expect(
		addedLineAnchors(
			files.map((file) => ({ new_path: file.filename, diff: file.patch })),
		),
	).toEqual([
		{ path: "src/example.ts", line: 2 },
		{ path: "docs/README.md", line: 2 },
	]);
});

test("check-run aggregation fails on any failure and waits for any running job", () => {
	const success = {
		head_sha: HEAD,
		status: "completed",
		conclusion: "success",
		html_url: "https://github.com/acme/app/actions/runs/1",
	};
	expect(aggregateCheckRuns([success], HEAD).status).toBe("success");
	expect(
		aggregateCheckRuns(
			[success, { ...success, status: "in_progress", conclusion: null }],
			HEAD,
		).status,
	).toBe("pending");
	expect(
		aggregateCheckRuns([success, { ...success, conclusion: "failure" }], HEAD)
			.status,
	).toBe("failure");
	expect(() =>
		aggregateCheckRuns([{ ...success, head_sha: "other" }], HEAD),
	).toThrow(/different revision/);
});

test("explicit repository overrides win over origin", async () => {
	const { deps, requests } = recordingDeps((request) => {
		if (request.url.includes("page=1")) return loadFixture("find.json");
		return [];
	});
	deps.env = {
		GITHUB_TOKEN: TOKEN,
		GH_HOST: "github.example",
		GH_REPO: "other/app",
	};
	deps.gitRemoteUrl = async () => "https://github.com/acme/app.git";
	await runGitHubForge(
		"find",
		envelope({ sourceBranch: "cursor/generic-forge-provider-327b" }),
		deps,
	);
	expect(requests[0]?.url).toContain(
		"https://github.example/api/v3/repos/other/app/pulls",
	);
	expect(requests[0]?.url).toContain(
		"head=other%3Acursor%2Fgeneric-forge-provider-327b",
	);
});

test("find returns normalized summaries for a source branch without product fields", async () => {
	const { deps, requests } = recordingDeps((request) => {
		expect(resource(request.url)).toMatch(/^\/pulls\?/);
		expect(request.url).toContain(
			"head=acme%3Acursor%2Fgeneric-forge-provider-327b",
		);
		if (request.url.includes("page=1")) return loadFixture("find.json");
		return [];
	});
	const result = (await runGitHubForge(
		"find",
		envelope({ sourceBranch: "cursor/generic-forge-provider-327b" }),
		deps,
	)) as { changes: Array<Record<string, unknown>> };
	expect(result.changes).toHaveLength(2);
	expect(() => parseForgeOperationResult("find", result)).not.toThrow();
	expect(result.changes[0]).toMatchObject({
		version: 1,
		provider: "github",
		ref: "42",
		state: "open",
		draft: true,
		branches: {
			source: "cursor/generic-forge-provider-327b",
			target: "main",
		},
		title: "Keep review evidence complete",
	});
	expect(JSON.stringify(result)).not.toContain('"number"');
	expect(JSON.stringify(result)).not.toContain(TOKEN);
	expect(requests.every((request) => request.method === "GET")).toBe(true);
});

test("read binds revisions and represents missing pipeline evidence explicitly", async () => {
	const withStatus = recordingDeps((request) => {
		if (request.url.includes("/status"))
			return loadFixture("combined-status.json");
		if (request.url.includes("/check-runs"))
			return loadFixture("empty-check-runs.json");
		return loadFixture("pull.json");
	});
	const opened = (await runGitHubForge(
		"read",
		envelope({ ref: "42" }),
		withStatus.deps,
	)) as Record<string, unknown>;
	expect(opened).toMatchObject({
		provider: "github",
		ref: "42",
		revisions: { head: HEAD },
		pipeline: {
			available: true,
			status: "success",
			revision: HEAD,
			current: true,
			url: "https://github.com/acme/app/actions/runs/88",
		},
		mergeability: { available: true, conflicts: false, status: "clean" },
	});
	expect(() => parseForgeOperationResult("read", opened)).not.toThrow();

	const without = recordingDeps((request) => {
		if (request.url.includes("/status"))
			return loadFixture("empty-status.json");
		if (request.url.includes("/check-runs"))
			return loadFixture("empty-check-runs.json");
		return loadFixture("pull-no-status.json");
	});
	const bare = (await runGitHubForge(
		"read",
		envelope({ ref: "7" }),
		without.deps,
	)) as Record<string, unknown>;
	expect(bare.pipeline).toEqual({ available: false });
	expect(bare.author).toBe("ada");
	expect(bare.mergeability).toEqual({ available: false });
});

test("pipeline reads status for the exact requested revision", async () => {
	const { deps, requests } = recordingDeps((request) => {
		if (request.url.includes("/status")) {
			return loadFixture("combined-status.json");
		}
		return loadFixture("empty-check-runs.json");
	});
	const result = (await runGitHubForge(
		"pipeline",
		envelope({ revision: HEAD }),
		deps,
	)) as Record<string, unknown>;
	expect(result).toMatchObject({
		version: 1,
		provider: "github",
		revision: HEAD,
		pipeline: {
			available: true,
			status: "success",
			revision: HEAD,
		},
	});
	expect(() => parseForgeOperationResult("pipeline", result)).not.toThrow();
	expect(requests[0]?.url).toContain(
		`/commits/${encodeURIComponent(HEAD)}/status`,
	);
});

test("files, diff, commits, discussions, and anchors bind the requested change and head revision", async () => {
	const { deps } = recordingDeps((request) => {
		const path = resource(request.url);
		if (path.startsWith("/commits/") && path.includes("/status")) {
			return loadFixture("combined-status.json");
		}
		if (path.startsWith("/commits/") && path.includes("/check-runs")) {
			return loadFixture("empty-check-runs.json");
		}
		if (path === "/pulls/42" || path.startsWith("/pulls/42?")) {
			return loadFixture("pull.json");
		}
		if (path.startsWith("/pulls/42/files")) {
			return request.url.includes("page=1") ? loadFixture("files.json") : [];
		}
		if (
			path.startsWith("/pulls/42/commits") &&
			request.url.includes("page=1")
		) {
			return loadFixture("commits-page-1.json");
		}
		if (
			path.startsWith("/pulls/42/commits") &&
			request.url.includes("page=2")
		) {
			return loadFixture("commits-page-2.json");
		}
		if (path.startsWith("/issues/42/comments")) {
			return loadFixture("issue-comments.json");
		}
		if (
			path.startsWith("/pulls/42/comments") &&
			request.url.includes("page=1")
		) {
			return loadFixture("review-comments-page-1.json");
		}
		if (
			path.startsWith("/pulls/42/comments") &&
			request.url.includes("page=2")
		) {
			return loadFixture("review-comments-page-2.json");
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
		const result = (await runGitHubForge(
			operation,
			envelope({ ref: "#42" }),
			deps,
		)) as Record<string, unknown>;
		expect(result).toMatchObject({
			version: 1,
			provider: "github",
			ref: "#42",
			headRevision: HEAD,
		});
		expect(() => parseForgeOperationResult(operation, result)).not.toThrow();
	}

	const files = (await runGitHubForge(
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

	const diff = (await runGitHubForge(
		"diff",
		envelope({ ref: "42" }),
		deps,
	)) as { unifiedDiff: string; complete: boolean };
	expect(diff.complete).toBe(true);
	expect(diff.unifiedDiff).toContain("=== src/example.ts ===");
	expect(diff.unifiedDiff).toContain("+added");

	const commits = (await runGitHubForge(
		"commits",
		envelope({ ref: "42" }),
		deps,
	)) as { commits: Array<{ title: string; sha: string }> };
	expect(commits.commits.map((commit) => commit.title)).toEqual([
		"Oldest commit",
		"Middle commit",
		"Newest commit",
	]);

	const discussions = (await runGitHubForge(
		"discussions",
		envelope({ ref: "42" }),
		deps,
	)) as { discussions: Array<{ id: string; notes: Array<{ id: string }> }> };
	expect(discussions.discussions.map((thread) => thread.id)).toEqual([
		"issue-comment:201",
		"101",
		"102",
	]);
	expect(discussions.discussions[1]?.notes.map((note) => note.id)).toEqual([
		"101",
		"103",
	]);
	expect(discussions.discussions[1]?.notes[0]).toMatchObject({
		id: "101",
		anchor: { path: "src/example.ts", line: 2, side: "new" },
	});

	const anchors = (await runGitHubForge(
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
	const missingPatch = recordingDeps((request) => {
		if (resource(request.url).startsWith("/pulls/42/files")) {
			return loadFixture("files-truncated.json");
		}
		if (request.url.includes("/status"))
			return loadFixture("combined-status.json");
		return loadFixture("pull.json");
	});
	await expect(
		runGitHubForge("diff", envelope({ ref: "42" }), missingPatch.deps),
	).rejects.toThrow(/truncated/);
	await expect(
		runGitHubForge("files", envelope({ ref: "42" }), missingPatch.deps),
	).rejects.toThrow(/truncated/);
	expect(
		missingPatch.requests.some((request) => request.method !== "GET"),
	).toBe(false);

	const shortList = recordingDeps((request) => {
		if (resource(request.url).startsWith("/pulls/42/files")) {
			return [loadFixture("files.json")].flat().slice(0, 1);
		}
		if (request.url.includes("/status"))
			return loadFixture("combined-status.json");
		return loadFixture("pull.json");
	});
	await expect(
		runGitHubForge("diff", envelope({ ref: "42" }), shortList.deps),
	).rejects.toThrow(/truncated/);
});

test("unapproved mutations never reach GitHub", async () => {
	const { deps, requests } = recordingDeps(() => {
		throw new Error("network should not run");
	});
	for (const [operation, input] of [
		["create", { title: "x", sourceBranch: "a", targetBranch: "main" }],
		["set-draft", { ref: "42", draft: false }],
		["note", { ref: "42", body: "hello" }],
		["reply", { ref: "42", discussionId: "101", body: "hello" }],
	] as const) {
		await expect(
			runGitHubForge(operation, envelope(input), deps),
		).rejects.toThrow(/approved/);
	}
	expect(requests).toEqual([]);
});

test("approved mutations return receipts and never expose credentials", async () => {
	const { deps, requests } = recordingDeps((request) => {
		const path = resource(request.url).split("?")[0] ?? "";
		if (request.method === "POST" && path === "/pulls") {
			expect(request.body).toEqual({
				title: "Open a draft change",
				head: "cursor/generic-forge-provider-327b",
				base: "main",
				body: "Created from the normalized envelope.",
				draft: true,
			});
			return loadFixture("create-pull.json");
		}
		if (
			request.method === "POST" &&
			request.url === "https://api.github.com/graphql"
		) {
			const body = request.body as {
				query: string;
				variables: Record<string, unknown>;
			};
			expect(body.query).toContain("markPullRequestReadyForReview");
			expect(body.variables).toEqual({ pullRequestId: "PR_kwDOFixture42" });
			return {
				data: {
					markPullRequestReadyForReview: {
						pullRequest: {
							isDraft: false,
							url: "https://github.com/acme/app/pull/42",
						},
					},
				},
			};
		}
		if (request.method === "POST" && path === "/issues/42/comments") {
			expect(request.body).toEqual({ body: "Holdout review passed." });
			return loadFixture("issue-comment.json");
		}
		if (request.method === "POST" && path === "/pulls/42/comments") {
			expect(request.body).toEqual({
				body: "Acknowledged.",
				in_reply_to: 101,
			});
			return loadFixture("issue-comment.json");
		}
		if (request.url.includes("/status"))
			return loadFixture("combined-status.json");
		if (request.method === "GET" && path === "/pulls/42") {
			return loadFixture("pull.json");
		}
		throw new Error(`unexpected ${request.method} ${path}`);
	});

	const created = (await runGitHubForge(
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
		provider: "github",
		operation: "create",
		ref: "99",
		url: "https://github.com/acme/app/pull/99",
	});
	expect(() => parseForgeOperationResult("create", created)).not.toThrow();

	const nonDraft = (await runGitHubForge(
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
					head: "cursor/generic-forge-provider-327b",
					base: "main",
					body: "Created ready for MR review.",
					draft: false,
				});
				return loadFixture("create-pull.json");
			}
			throw new Error(`unexpected ${request.method}`);
		}).deps,
	)) as Record<string, unknown>;
	expect(() => parseForgeOperationResult("create", nonDraft)).not.toThrow();

	const draft = await runGitHubForge(
		"set-draft",
		envelope({ approved: true, ref: "42", draft: false }),
		deps,
	);
	expect(draft).toMatchObject({
		operation: "set-draft",
		ref: "42",
		draft: false,
	});
	expect(() => parseForgeOperationResult("set-draft", draft)).not.toThrow();

	const note = await runGitHubForge(
		"note",
		envelope({ approved: true, ref: "42", body: "Holdout review passed." }),
		deps,
	);
	expect(note).toMatchObject({
		operation: "note",
		noteId: "501",
		url: "https://github.com/acme/app/pull/42#issuecomment-501",
	});
	expect(() => parseForgeOperationResult("note", note)).not.toThrow();

	const reply = await runGitHubForge(
		"reply",
		envelope({
			approved: true,
			ref: "42",
			discussionId: "101",
			body: "Acknowledged.",
		}),
		deps,
	);
	expect(reply).toMatchObject({
		operation: "reply",
		noteId: "501",
		discussionId: "101",
	});
	expect(() => parseForgeOperationResult("reply", reply)).not.toThrow();
	expect(JSON.stringify({ created, draft, note, reply })).not.toContain(TOKEN);
	expect(requests.every((request) => !request.url.includes(TOKEN))).toBe(true);
	expect(requests.length).toBeGreaterThan(0);

	await expect(
		runGitHubForge(
			"reply",
			envelope({
				approved: true,
				ref: "42",
				discussionId: "issue-comment:201",
				body: "nope",
			}),
			deps,
		),
	).rejects.toThrow(/not review threads/);
});

test("reply rejects discussion ids that are not positive integers before any request", async () => {
	for (const discussionId of ["0", "-5", "1.5", "abc", "12abc", "1e3", ""]) {
		const { deps, requests } = recordingDeps(() => ({}));
		await expect(
			runGitHubForge(
				"reply",
				envelope({ approved: true, ref: "42", discussionId, body: "x" }),
				deps,
			),
		).rejects.toThrow();
		expect(requests).toEqual([]);
	}
});

test("inline notes validate anchors and use the pull head commit", async () => {
	const { deps, requests } = recordingDeps((request) => {
		const path = resource(request.url);
		if (path.startsWith("/pulls/42/files")) {
			return request.url.includes("page=1") ? loadFixture("files.json") : [];
		}
		if (request.url.includes("/status"))
			return loadFixture("combined-status.json");
		if (request.method === "POST") {
			expect(request.body).toMatchObject({
				body: "Inline finding.",
				commit_id: HEAD,
				path: "src/example.ts",
				line: 2,
				side: "RIGHT",
			});
			return loadFixture("review-comment-create.json");
		}
		return loadFixture("pull.json");
	});
	const result = (await runGitHubForge(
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
		noteId: "502",
		discussionId: "502",
	});
	expect(() => parseForgeOperationResult("note", result)).not.toThrow();
	expect(requests.some((request) => request.method === "POST")).toBe(true);

	await expect(
		runGitHubForge(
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
			runGitHubForge(operation, envelope({ approved: true, ref: "42" }), deps),
		).rejects.toThrow(/does not merge, close, approve, delete, or resolve/);
	}
	expect(requests).toEqual([]);
});

test("CLI speaks operation argv plus version-1 JSON stdin", async () => {
	const { deps } = recordingDeps((request) => {
		if (request.url.includes("/status"))
			return loadFixture("combined-status.json");
		if (request.url.includes("/check-runs"))
			return loadFixture("empty-check-runs.json");
		return loadFixture("pull.json");
	});
	let stdout = "";
	let stderr = "";
	const code = await handleGitHubForgeCli({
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
	expect(JSON.parse(stdout)).toMatchObject({ provider: "github", ref: "42" });
	expect(stdout).not.toContain(TOKEN);
});

test("CLI rejects missing credentials without putting secrets on argv", async () => {
	const root = await mkdtemp(join(tmpdir(), "github-forge-cli-"));
	try {
		const proc = Bun.spawn(
			[
				"bun",
				join(
					import.meta.dir,
					"..",
					"..",
					"providers",
					"github",
					"github-forge.ts",
				),
				"read",
			],
			{
				cwd: root,
				env: {
					PATH: process.env.PATH,
					HOME: root,
					GITHUB_TOKEN: "",
					GH_TOKEN: "",
					GH_TOKEN_FILE: join(root, "missing"),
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
		expect(stderr).toMatch(/GITHUB_TOKEN/);
		expect(stderr).not.toContain(TOKEN);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("token files are used when GITHUB_TOKEN is absent", async () => {
	const root = await mkdtemp(join(tmpdir(), "github-forge-token-"));
	try {
		const tokenPath = join(root, "github-token");
		await writeFile(tokenPath, `${TOKEN}\n`);
		const { deps, requests } = recordingDeps((request) => {
			if (request.url.includes("/status"))
				return loadFixture("combined-status.json");
			return loadFixture("pull.json");
		});
		deps.env = { HOME: root, GITHUB_TOKEN: "", GH_TOKEN: "" };
		deps.fileExists = (path) => path === tokenPath;
		deps.readFile = async (path) => {
			expect(path).toBe(tokenPath);
			return `${TOKEN}\r\n`;
		};
		await runGitHubForge("read", envelope({ ref: "42" }), deps);
		expect(requests[0]?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
		expect(requests[0]?.url).not.toContain(TOKEN);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

function pullDeps(extra: (request: GitHubRequest) => unknown | undefined) {
	return recordingDeps((request) => {
		const handled = extra(request);
		if (handled !== undefined) return handled;
		if (request.url.includes("/status"))
			return loadFixture("combined-status.json");
		if (request.url.includes("/check-runs"))
			return loadFixture("empty-check-runs.json");
		return loadFixture("pull.json");
	});
}

test("approvals use each reviewer's latest decision", async () => {
	const { deps } = pullDeps((request) =>
		request.url.includes("/pulls/42/reviews")
			? /[?&]page=2\b/.test(request.url)
				? [{ user: { login: "ben" }, state: "COMMENTED" }]
				: /[?&]page=1\b/.test(request.url)
					? [
							{ user: { login: "ana" }, state: "CHANGES_REQUESTED" },
							{ user: { login: "ana" }, state: "APPROVED" },
						]
					: []
			: undefined,
	);
	const result = (await runGitHubForge(
		"approvals",
		envelope({ ref: "42" }),
		deps,
	)) as Record<string, unknown>;
	expect(result.approval).toEqual({
		available: true,
		approvedBy: ["ana"],
		rulesMet: true,
	});
	expect(() => parseForgeOperationResult("approvals", result)).not.toThrow();

	const blocked = pullDeps((request) =>
		request.url.includes("/pulls/42/reviews")
			? /[?&]page=1\b/.test(request.url)
				? [
						{ user: { login: "ana" }, state: "APPROVED" },
						{ user: { login: "ben" }, state: "CHANGES_REQUESTED" },
					]
				: []
			: undefined,
	);
	const refused = (await runGitHubForge(
		"approvals",
		envelope({ ref: "42" }),
		blocked.deps,
	)) as Record<string, unknown>;
	expect(refused.approval).toEqual({
		available: true,
		approvedBy: ["ana"],
		rulesMet: false,
	});
});

test("land squash-merges with the head guard and reports the merged commit", async () => {
	const merged = "f".repeat(40);
	const { deps, requests } = pullDeps((request) =>
		request.method === "PUT" ? { merged: true, sha: merged } : undefined,
	);
	const result = (await runGitHubForge(
		"land",
		envelope({ approved: true, ref: "42", headRevision: HEAD }),
		deps,
	)) as Record<string, unknown>;
	expect(result).toMatchObject({ operation: "land", mergedRevision: merged });
	expect(() => parseForgeOperationResult("land", result)).not.toThrow();
	const put = requests.find((request) => request.method === "PUT");
	expect(resource(put?.url ?? "")).toBe("/pulls/42/merge");
	expect(put?.body).toEqual({ sha: HEAD, merge_method: "squash" });
});

test("land refuses a moved head or an unmerged response", async () => {
	const { deps, requests } = pullDeps((request) =>
		request.method === "PUT" ? { merged: false } : undefined,
	);
	await expect(
		runGitHubForge(
			"land",
			envelope({ approved: true, ref: "42", headRevision: "b".repeat(40) }),
			deps,
		),
	).rejects.toThrow(/new commits/);
	expect(requests.some((request) => request.method === "PUT")).toBe(false);
	await expect(
		runGitHubForge(
			"land",
			envelope({ approved: true, ref: "42", headRevision: HEAD }),
			deps,
		),
	).rejects.toThrow(/did not merge/);
});

test("set-draft uses GitHub GraphQL mutations for both ready and draft transitions", async () => {
	const readyFlow = recordingDeps((request) => {
		const path = resource(request.url).split("?")[0] ?? "";
		if (request.method === "GET" && path === "/pulls/42") {
			return loadFixture("pull.json");
		}
		if (
			request.method === "POST" &&
			request.url === "https://api.github.com/graphql"
		) {
			const body = request.body as {
				query: string;
				variables: Record<string, unknown>;
			};
			expect(body.query).toContain("markPullRequestReadyForReview");
			expect(body.variables).toEqual({ pullRequestId: "PR_kwDOFixture42" });
			return {
				data: {
					markPullRequestReadyForReview: {
						pullRequest: {
							isDraft: false,
							url: "https://github.com/acme/app/pull/42",
						},
					},
				},
			};
		}
		throw new Error(`unexpected ${request.method} ${request.url}`);
	});
	const ready = (await runGitHubForge(
		"set-draft",
		envelope({ approved: true, ref: "42", draft: false }),
		readyFlow.deps,
	)) as Record<string, unknown>;
	expect(ready).toMatchObject({
		operation: "set-draft",
		ref: "42",
		draft: false,
		url: "https://github.com/acme/app/pull/42",
	});
	expect(() => parseForgeOperationResult("set-draft", ready)).not.toThrow();
	expect(readyFlow.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
		"GET https://api.github.com/repos/acme/app/pulls/42",
		"POST https://api.github.com/graphql",
	]);

	const draftFlow = recordingDeps((request) => {
		const path = resource(request.url).split("?")[0] ?? "";
		if (request.method === "GET" && path === "/pulls/42") {
			return loadFixture("pull.json");
		}
		if (
			request.method === "POST" &&
			request.url === "https://api.github.com/graphql"
		) {
			const body = request.body as {
				query: string;
				variables: Record<string, unknown>;
			};
			expect(body.query).toContain("convertPullRequestToDraft");
			expect(body.variables).toEqual({ pullRequestId: "PR_kwDOFixture42" });
			return {
				data: {
					convertPullRequestToDraft: {
						pullRequest: {
							isDraft: true,
							url: "https://github.com/acme/app/pull/42",
						},
					},
				},
			};
		}
		throw new Error(`unexpected ${request.method} ${request.url}`);
	});
	const converted = (await runGitHubForge(
		"set-draft",
		envelope({ approved: true, ref: "42", draft: true }),
		draftFlow.deps,
	)) as Record<string, unknown>;
	expect(converted).toMatchObject({
		operation: "set-draft",
		ref: "42",
		draft: true,
		url: "https://github.com/acme/app/pull/42",
	});
	expect(() => parseForgeOperationResult("set-draft", converted)).not.toThrow();
	expect(draftFlow.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
		"GET https://api.github.com/repos/acme/app/pulls/42",
		"POST https://api.github.com/graphql",
	]);
});

test("set-draft targets the Enterprise GraphQL endpoint when GH_HOST is set", async () => {
	const ghesTarget = parseGitHubOrigin(
		"ssh://git@github.example/other/app.git",
	);
	if (!ghesTarget) throw new Error("expected GHES target");
	expect(graphqlUrl(ghesTarget)).toBe("https://github.example/api/graphql");
	const publicTarget = parseGitHubOrigin("git@github.com:acme/app.git");
	if (!publicTarget) throw new Error("expected public target");
	expect(graphqlUrl(publicTarget)).toBe("https://api.github.com/graphql");

	const { deps, requests } = recordingDeps((request) => {
		if (
			request.method === "GET" &&
			request.url === "https://github.example/api/v3/repos/other/app/pulls/42"
		) {
			return loadFixture("pull.json");
		}
		if (
			request.method === "POST" &&
			request.url === "https://github.example/api/graphql"
		) {
			return {
				data: {
					markPullRequestReadyForReview: {
						pullRequest: {
							isDraft: false,
							url: "https://github.example/other/app/pull/42",
						},
					},
				},
			};
		}
		throw new Error(`unexpected ${request.method} ${request.url}`);
	});
	deps.env = {
		GITHUB_TOKEN: TOKEN,
		GH_HOST: "github.example",
		GH_REPO: "other/app",
	};
	const result = (await runGitHubForge(
		"set-draft",
		envelope({ approved: true, ref: "42", draft: false }),
		deps,
	)) as Record<string, unknown>;
	expect(result).toMatchObject({
		operation: "set-draft",
		ref: "42",
		draft: false,
		url: "https://github.example/other/app/pull/42",
	});
	expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
		"GET https://github.example/api/v3/repos/other/app/pulls/42",
		"POST https://github.example/api/graphql",
	]);
});

test("set-draft fails closed on missing node_id, GraphQL errors, or unchanged draft state", async () => {
	const missingNodeId = recordingDeps(() => {
		const { node_id: _, ...withoutNodeId } = loadFixture("pull.json") as Record<
			string,
			unknown
		>;
		return withoutNodeId;
	});
	await expect(
		runGitHubForge(
			"set-draft",
			envelope({ approved: true, ref: "42", draft: false }),
			missingNodeId.deps,
		),
	).rejects.toThrow(/node_id/);
	expect(missingNodeId.requests).toHaveLength(1);

	const graphqlError = recordingDeps((request) => {
		if (request.method === "GET") return loadFixture("pull.json");
		return {
			data: { markPullRequestReadyForReview: null },
			errors: [{ message: `Forbidden for token ${TOKEN}` }],
		};
	});
	const errorPromise = runGitHubForge(
		"set-draft",
		envelope({ approved: true, ref: "42", draft: false }),
		graphqlError.deps,
	);
	await expect(errorPromise).rejects.toThrow(
		/Forbidden for token \[redacted\]/,
	);
	await expect(errorPromise).rejects.not.toThrow(TOKEN);

	const unchangedState = recordingDeps((request) => {
		if (request.method === "GET") return loadFixture("pull.json");
		return {
			data: {
				markPullRequestReadyForReview: {
					pullRequest: {
						isDraft: true,
						url: "https://github.com/acme/app/pull/42",
					},
				},
			},
		};
	});
	await expect(
		runGitHubForge(
			"set-draft",
			envelope({ approved: true, ref: "42", draft: false }),
			unchangedState.deps,
		),
	).rejects.toThrow(/did not mark the pull request ready for review/);
});

test("recent-merged lists merged PRs read-only with normalized notes, labels, revert detection, and limit cap", async () => {
	const { deps, requests } = recordingDeps((request) => {
		const path = resource(request.url);
		if (path.startsWith("/pulls?state=closed")) {
			if (path.includes("page=1")) {
				return [
					{
						number: 105,
						title: "Closed without merge",
						body: "abandoned",
						html_url: "https://github.com/acme/app/pull/105",
						state: "closed",
						merged_at: null,
						labels: [],
					},
					{
						number: 104,
						title: 'Revert "feat(auth): rotate tokens"',
						body: "Reverts #100",
						html_url: "https://github.com/acme/app/pull/104",
						state: "closed",
						merged_at: "2026-12-17T14:00:00Z",
						labels: [{ name: "revert" }, { name: "auth" }],
					},
				];
			}
			if (path.includes("page=2")) {
				return [
					{
						number: 103,
						title: "feat(api): validate payload",
						body: "adds zod validation",
						html_url: "https://github.com/acme/app/pull/103",
						state: "closed",
						merged_at: "2026-12-16T10:00:00Z",
						labels: [{ name: "api" }],
					},
					{
						number: 102,
						title: "chore: older merged PR beyond limit",
						body: "",
						html_url: "https://github.com/acme/app/pull/102",
						state: "closed",
						merged_at: "2026-12-15T10:00:00Z",
						labels: [],
					},
				];
			}
			return [];
		}
		if (path.startsWith("/issues/104/comments")) {
			return [
				{
					id: 501,
					user: { login: "alice" },
					body: "Unhandled rejection caused session drops in prod.",
					created_at: "2026-12-17T13:30:00Z",
				},
			];
		}
		if (path.startsWith("/pulls/104/comments")) {
			return [];
		}
		if (path.startsWith("/issues/103/comments")) {
			return [];
		}
		if (path.startsWith("/pulls/103/comments")) {
			return [
				{
					id: 601,
					user: { login: "bob" },
					body: "Missing null check when payload.user is undefined.",
					created_at: "2026-12-16T09:15:00Z",
				},
			];
		}
		throw new Error(`Unexpected request: ${request.method} ${request.url}`);
	});

	const result = await runGitHubForge(
		"recent-merged",
		envelope({ limit: 2 }),
		deps,
	);
	const parsed = parseForgeOperationResult("recent-merged", result);
	expect(parsed).toEqual({
		version: 1,
		provider: "github",
		changes: [
			{
				ref: "104",
				title: 'Revert "feat(auth): rotate tokens"',
				description: "Reverts #100",
				url: "https://github.com/acme/app/pull/104",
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
				url: "https://github.com/acme/app/pull/103",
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
			await runGitHubForge("recent-merged", envelope({}), empty.deps),
		),
	).toEqual({
		version: 1,
		provider: "github",
		changes: [],
	});

	await expect(
		runGitHubForge("recent-merged", envelope({ limit: 0 }), empty.deps),
	).rejects.toThrow(/positive integer/i);
});

test("branch-protection reads GitHub classic branch protection and rulesets strictly via GET", async () => {
	const classic = recordingDeps((request) => {
		const path = resource(request.url);
		if (path === "") {
			return { default_branch: "main" };
		}
		if (path === "/branches/main") {
			return { name: "main", protected: true };
		}
		if (path === "/branches/main/protection") {
			return {
				required_status_checks: { contexts: ["ci/build"] },
				enforce_admins: { enabled: true },
				required_pull_request_reviews: {
					required_approving_review_count: 1,
					require_code_owner_reviews: true,
				},
				allow_force_pushes: { enabled: false },
				restrictions: null,
			};
		}
		throw new Error(`Unexpected request: ${request.method} ${request.url}`);
	});

	const result = parseForgeOperationResult(
		"branch-protection",
		await runGitHubForge("branch-protection", envelope({}), classic.deps),
	);
	expect(result).toEqual({
		version: 1,
		provider: "github",
		branch: "main",
		accessible: true,
		protected: true,
		directPushRestricted: true,
		forcePushBlocked: true,
		requiresReview: true,
		requiresChecks: true,
	});
	expect(classic.requests.every((r) => r.method === "GET")).toBe(true);

	const ruleset = recordingDeps((request) => {
		const path = resource(request.url);
		if (path === "/branches/trunk") {
			return { name: "trunk", protected: true };
		}
		if (path === "/branches/trunk/protection") {
			throw new GitHubHttpError("Branch not protected", 404);
		}
		if (path === "/rules/branches/trunk") {
			return [
				{
					type: "pull_request",
					parameters: {
						required_approving_review_count: 1,
						require_code_owner_review: true,
					},
				},
				{
					type: "required_status_checks",
					parameters: {
						required_status_checks: [{ context: "test" }],
					},
				},
				{ type: "non_fast_forward" },
			];
		}
		throw new Error(`Unexpected request: ${request.method} ${request.url}`);
	});
	expect(
		parseForgeOperationResult(
			"branch-protection",
			await runGitHubForge(
				"branch-protection",
				envelope({ branch: "trunk" }),
				ruleset.deps,
			),
		),
	).toEqual({
		version: 1,
		provider: "github",
		branch: "trunk",
		accessible: true,
		protected: true,
		directPushRestricted: true,
		forcePushBlocked: true,
		requiresReview: true,
		requiresChecks: true,
	});
	expect(ruleset.requests.every((r) => r.method === "GET")).toBe(true);

	const unprotected = recordingDeps((request) => {
		const path = resource(request.url);
		if (path === "") return { default_branch: "main" };
		if (path === "/branches/main") return { name: "main", protected: false };
		if (path === "/rules/branches/main") return [];
		throw new Error(`Unexpected request: ${request.method} ${request.url}`);
	});
	expect(
		parseForgeOperationResult(
			"branch-protection",
			await runGitHubForge("branch-protection", envelope({}), unprotected.deps),
		),
	).toEqual({
		version: 1,
		provider: "github",
		branch: "main",
		accessible: true,
		protected: false,
		directPushRestricted: false,
		forcePushBlocked: false,
		requiresReview: false,
		requiresChecks: false,
	});

	const forbidden = recordingDeps((request) => {
		const path = resource(request.url);
		if (path === "") return { default_branch: "main" };
		if (path === "/branches/main") return { name: "main", protected: true };
		if (path === "/branches/main/protection") {
			throw new GitHubHttpError("GitHub authentication failed.", 403);
		}
		if (path === "/rules/branches/main") {
			throw new GitHubHttpError("GitHub authentication failed.", 403);
		}
		throw new Error(`Unexpected request: ${request.method} ${request.url}`);
	});
	const scopeResult = parseForgeOperationResult(
		"branch-protection",
		await runGitHubForge("branch-protection", envelope({}), forbidden.deps),
	);
	expect(scopeResult).toMatchObject({
		version: 1,
		provider: "github",
		branch: "main",
		accessible: false,
		protected: false,
		directPushRestricted: null,
		forcePushBlocked: null,
		requiresReview: null,
		requiresChecks: null,
	});
	expect("note" in scopeResult && scopeResult.note).toMatch(
		/scope|plan|permission/i,
	);
	expect(JSON.stringify(scopeResult)).not.toContain(TOKEN);

	const unauth = recordingDeps(() => {
		throw new Error("should not call network without credentials");
	});
	unauth.deps.env = {};
	unauth.deps.fileExists = () => false;
	const unauthResult = parseForgeOperationResult(
		"branch-protection",
		await runGitHubForge("branch-protection", envelope({}), unauth.deps),
	);
	expect(unauthResult).toMatchObject({
		version: 1,
		provider: "github",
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

function reviewThreadDeps(resolved: { isResolved: boolean } | undefined) {
	return pullDeps((request) => {
		if (request.url !== "https://api.github.com/graphql") return undefined;
		const body = request.body as {
			query: string;
			variables: Record<string, unknown>;
		};
		if (body.query.includes("reviewThreads")) {
			expect(body.variables).toMatchObject({
				owner: "acme",
				name: "app",
				number: 42,
			});
			return {
				data: {
					repository: {
						pullRequest: {
							reviewThreads: {
								pageInfo: { hasNextPage: false, endCursor: null },
								nodes: [
									{
										id: "PRRT_other",
										isResolved: false,
										comments: { nodes: [{ databaseId: 900 }] },
									},
									{
										id: "PRRT_target",
										isResolved: false,
										comments: { nodes: [{ databaseId: 901 }] },
									},
								],
							},
						},
					},
				},
			};
		}
		expect(body.query).toContain("resolveReviewThread");
		expect(body.variables).toEqual({ threadId: "PRRT_target" });
		return {
			data: {
				resolveReviewThread: {
					thread: { id: "PRRT_target", ...resolved },
				},
			},
		};
	});
}

test("resolve-thread resolves the review thread rooted at the discussion id", async () => {
	const { deps, requests } = reviewThreadDeps({ isResolved: true });
	const result = (await runGitHubForge(
		"resolve-thread",
		envelope({
			approved: true,
			ref: "42",
			discussionId: "901",
			headRevision: HEAD,
		}),
		deps,
	)) as Record<string, unknown>;
	expect(result).toMatchObject({
		operation: "resolve-thread",
		ref: "42",
		discussionId: "901",
	});
	expect(() =>
		parseForgeOperationResult("resolve-thread", result),
	).not.toThrow();
	const mutations = requests.filter((request) =>
		JSON.stringify(request.body ?? "").includes("resolveReviewThread"),
	);
	expect(mutations).toHaveLength(1);
});

test("resolve-thread refuses a moved head, a bad id, an unapproved request, or an unresolved response", async () => {
	const { deps, requests } = reviewThreadDeps({ isResolved: false });
	const input = {
		approved: true,
		ref: "42",
		discussionId: "901",
		headRevision: HEAD,
	};
	await expect(
		runGitHubForge(
			"resolve-thread",
			envelope({ ...input, headRevision: "b".repeat(40) }),
			deps,
		),
	).rejects.toThrow(/new commits/);
	await expect(
		runGitHubForge(
			"resolve-thread",
			envelope({ ...input, discussionId: "issue-comment:5" }),
			deps,
		),
	).rejects.toThrow(/positive integer/);
	await expect(
		runGitHubForge(
			"resolve-thread",
			envelope({ ...input, approved: undefined }),
			deps,
		),
	).rejects.toThrow(/approved/);
	expect(
		requests.some((request) =>
			JSON.stringify(request.body ?? "").includes("resolveReviewThread"),
		),
	).toBe(false);
	await expect(
		runGitHubForge(
			"resolve-thread",
			envelope({ ...input, discussionId: "999" }),
			deps,
		),
	).rejects.toThrow(/no review thread/);
	await expect(
		runGitHubForge("resolve-thread", envelope(input), deps),
	).rejects.toThrow(/did not resolve/);
});

test("land reports a merge-queue entry as queued, never as merged", async () => {
	for (const queuedResponse of [
		{ merged: false, queued: true },
		{ merged: false, added_to_merge_queue: true, message: "queued" },
		{ queued: true, sha: "f".repeat(40) },
	]) {
		const { deps, requests } = pullDeps((request) =>
			request.method === "PUT" ? queuedResponse : undefined,
		);
		const result = (await runGitHubForge(
			"land",
			envelope({ approved: true, ref: "42", headRevision: HEAD }),
			deps,
		)) as Record<string, unknown>;
		expect(result).toMatchObject({ operation: "land", queued: true });
		expect(result).not.toHaveProperty("mergedRevision");
		expect(() => parseForgeOperationResult("land", result)).not.toThrow();
		const put = requests.find((request) => request.method === "PUT");
		expect(put?.body).toEqual({ sha: HEAD, merge_method: "squash" });
	}
});

test("land still treats merged: true as landed even when a queue flag is present", async () => {
	const merged = "f".repeat(40);
	const { deps } = pullDeps((request) =>
		request.method === "PUT"
			? { merged: true, sha: merged, queued: true }
			: undefined,
	);
	const result = (await runGitHubForge(
		"land",
		envelope({ approved: true, ref: "42", headRevision: HEAD }),
		deps,
	)) as Record<string, unknown>;
	expect(result).toMatchObject({ mergedRevision: merged });
	expect(result).not.toHaveProperty("queued");
});

test("a queued land still refuses a moved head before any merge call", async () => {
	const { deps, requests } = pullDeps((request) =>
		request.method === "PUT" ? { queued: true } : undefined,
	);
	await expect(
		runGitHubForge(
			"land",
			envelope({ approved: true, ref: "42", headRevision: "b".repeat(40) }),
			deps,
		),
	).rejects.toThrow(/new commits/);
	expect(requests.some((request) => request.method === "PUT")).toBe(false);
});
