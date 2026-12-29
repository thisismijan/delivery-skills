import { expect, test } from "bun:test";
import { parseForgeOperationResult } from "./forge-provider";
import { mapMcpForgeResult, mapMcpWorkItemResult } from "./mcp-normalize";
import { WorkItem, WorkItemReceipt } from "./work-item-provider";

test("maps a GitLab merge request payload onto a portable change", () => {
	const mapped = mapMcpForgeResult({
		provider: "gitlab",
		operation: "read",
		raw: {
			iid: 47,
			state: "opened",
			draft: true,
			source_branch: "cursor/mcp-provider-transport-327b",
			target_branch: "main",
			title: "Draft: Use session tools",
			description: "prefer host tools",
			author: { name: "operator" },
			web_url: "https://gitlab.example/group/project/-/merge_requests/47",
			sha: "abc123def",
			diff_refs: { head_sha: "abc123def" },
		},
		input: { ref: "47" },
	});
	const change = parseForgeOperationResult("read", mapped);
	expect(change).toMatchObject({
		provider: "gitlab",
		ref: "47",
		state: "open",
		draft: true,
		branches: {
			source: "cursor/mcp-provider-transport-327b",
			target: "main",
		},
	});
});

test("maps a Jira issue payload onto a portable work item", () => {
	const item = WorkItem.parse(
		mapMcpWorkItemResult({
			provider: "jira",
			operation: "read",
			raw: {
				key: "DEL-9",
				fields: {
					summary: "Record session tools",
					description: "Use Atlassian tools when present",
					issuetype: { name: "Story" },
					issuelinks: [],
				},
			},
		}),
	);
	expect(item).toMatchObject({
		provider: "jira",
		ref: "DEL-9",
		type: "story",
		title: "Record session tools",
	});
});

test("a Jira description rendered as markdown has its backslash escapes undone, except in code", () => {
	const description = [
		"## Acceptance criteria",
		"",
		"\\- \\[ \\] Given a filter with \\_ and \\*, When it runs, Then it matches",
		"* \\[x\\] Given a ticked item, When it is read, Then it counts",
		"",
		"Literal characters include `_`, `\\` and `\\*` in code.",
		"",
		"```",
		"path\\_with\\_escapes",
		"```",
	].join("\n");
	const item = WorkItem.parse(
		mapMcpWorkItemResult({
			provider: "jira",
			operation: "read",
			raw: {
				data: {
					appliedContentFormat: "markdown",
					key: "DEL-10",
					fields: {
						summary: "Escaped markdown",
						description,
						issuetype: { name: "Story" },
						issuelinks: [],
					},
				},
			},
		}),
	);
	expect(item.body.split("\n")).toEqual([
		"## Acceptance criteria",
		"",
		"- [ ] Given a filter with _ and *, When it runs, Then it matches",
		"* [x] Given a ticked item, When it is read, Then it counts",
		"",
		"Literal characters include `_`, `\\` and `\\*` in code.",
		"",
		"```",
		"path\\_with\\_escapes",
		"```",
	]);
});

test("a Jira description that is not rendered as markdown keeps its backslashes", () => {
	const item = WorkItem.parse(
		mapMcpWorkItemResult({
			provider: "jira",
			operation: "read",
			raw: {
				key: "DEL-11",
				fields: {
					summary: "Plain text",
					description: "C:\\temp\\[draft]",
					issuetype: { name: "Story" },
					issuelinks: [],
				},
			},
		}),
	);
	expect(item.body).toBe("C:\\temp\\[draft]");
});

test("review evidence is bound to the preceding change head", () => {
	const raw = [
		{
			filename: "src/cart.ts",
			status: "modified",
			additions: 4,
			deletions: 1,
		},
	];
	expect(() =>
		mapMcpForgeResult({
			provider: "github",
			operation: "files",
			raw,
			input: { ref: "12" },
		}),
	).toThrow(/headRevision/);
	expect(
		parseForgeOperationResult(
			"files",
			mapMcpForgeResult({
				provider: "github",
				operation: "files",
				raw,
				input: { ref: "12", headRevision: "abc123" },
			}),
		),
	).toMatchObject({
		ref: "12",
		headRevision: "abc123",
	});
});

test("unwraps JSON returned in a standard MCP text envelope", () => {
	const mapped = mapMcpForgeResult({
		provider: "gitlab",
		operation: "read",
		raw: {
			content: [
				{
					type: "text",
					text: JSON.stringify({
						iid: 47,
						state: "opened",
						source_branch: "topic",
						target_branch: "main",
						title: "Wrapped change",
						author: { username: "operator" },
						web_url: "https://gitlab.example/change/47",
						sha: "abc123",
					}),
				},
			],
		},
		input: { ref: "47" },
	});
	expect(parseForgeOperationResult("read", mapped)).toMatchObject({
		ref: "47",
	});
});

test("normalizes work-item mutation receipts without inventing item content", () => {
	expect(
		WorkItemReceipt.parse(
			mapMcpWorkItemResult({
				provider: "jira",
				operation: "create",
				raw: { id: "10001", key: "DEL-9", self: "https://example.invalid" },
			}),
		),
	).toEqual({
		version: 1,
		provider: "jira",
		operation: "create",
		ref: "DEL-9",
	});
	expect(
		WorkItemReceipt.parse(
			mapMcpWorkItemResult({
				provider: "jira",
				operation: "note",
				raw: { commentId: 10200 },
				input: { ref: "DEL-9" },
			}),
		),
	).toMatchObject({ operation: "note", ref: "DEL-9", noteId: "10200" });
	expect(
		WorkItemReceipt.parse(
			mapMcpWorkItemResult({
				provider: "linear",
				operation: "create",
				raw: { id: "uuid-1", identifier: "ENG-42" },
			}),
		),
	).toEqual({
		version: 1,
		provider: "linear",
		operation: "create",
		ref: "ENG-42",
	});
});

test("keeps numeric discussion ids and nested GitLab anchors", () => {
	const mapped = mapMcpForgeResult({
		provider: "gitlab",
		operation: "discussions",
		raw: [
			{
				id: 7,
				notes: [
					{
						id: 9,
						author: { username: "reviewer" },
						body: "Please adjust this.",
						position: { new_path: "src/cart.ts", new_line: 14 },
					},
				],
			},
		],
		input: { ref: "47", headRevision: "abc123" },
	});
	expect(parseForgeOperationResult("discussions", mapped)).toMatchObject({
		discussions: [
			{
				id: "7",
				notes: [{ id: "9", anchor: { path: "src/cart.ts", line: 14 } }],
			},
		],
	});
});

test("normalizes GitLab and GitHub branch-protection payloads onto the portable contract", () => {
	const gitlabMapped = mapMcpForgeResult({
		provider: "gitlab",
		operation: "branch-protection",
		raw: {
			name: "main",
			push_access_levels: [{ access_level: 0 }],
			allow_force_push: false,
			code_owner_approval_required: true,
			only_allow_merge_if_pipeline_succeeds: true,
		},
		input: { branch: "main" },
	});
	expect(parseForgeOperationResult("branch-protection", gitlabMapped)).toEqual({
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
});
