import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import {
	commandFromPayload,
	evaluateCommand,
	evaluatePayload,
} from "./commit-guard";

setDefaultTimeout(20_000);

const hook = join(import.meta.dir, "commit-guard.ts");
const OWNED = /human-owned/i;

type Verdict = { blocked: boolean; reason?: string };

const decide = (payload: unknown): Verdict =>
	evaluatePayload(JSON.stringify(payload));

const nativeCall = (input: unknown, tool_name = "ManagePullRequest") => ({
	tool_name,
	tool_input: input,
});

describe("native host pull request tool: close and malformed status", () => {
	test("closing a pull request is denied with the human-owned reason", () => {
		const verdict = decide(
			nativeCall({
				action: "set_pr_status",
				pr_url: "https://example.invalid/pr/1",
				status: "closed",
			}),
		);
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason).toMatch(OWNED);
		expect(verdict.reason).toBe(evaluateCommand("gh pr merge 1").reason);
	});

	test.each([
		["a missing status", { action: "set_pr_status" }],
		["a null status", { action: "set_pr_status", status: null }],
		["a numeric status", { action: "set_pr_status", status: 0 }],
		["an array status", { action: "set_pr_status", status: ["closed"] }],
		["an object status", { action: "set_pr_status", status: { to: "closed" } }],
		["an upper case status", { action: "set_pr_status", status: "CLOSED" }],
		["a merged status", { action: "set_pr_status", status: "merged" }],
		["an empty status", { action: "set_pr_status", status: "" }],
		["a padded open status", { action: "set_pr_status", status: " open" }],
		["an unknown status", { action: "set_pr_status", status: "abandoned" }],
	])("%s is denied", (_label, input) => {
		const verdict = decide(nativeCall(input));
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason).toMatch(OWNED);
	});

	test("a native tool call is judged under an MCP style prefix and a snake case name", () => {
		const close = { action: "set_pr_status", status: "closed" };
		for (const name of [
			"mcp__host__ManagePullRequest",
			"managepullrequest",
			"manage_pull_request",
		]) {
			expect(decide(nativeCall(close, name)).blocked).toBe(true);
		}
	});

	test.each([
		"MCP:ManagePullRequest",
		"mcp_cursor-github_ManagePullRequest",
		"cursor-github-ManagePullRequest",
		"mcp__host__ManagePullRequest",
		"ManagePullRequest ",
		"CursorManagePullRequest",
		"manage-pull-request",
		"Manage Pull Request",
	])("a close under the tool name %p is denied", (name) => {
		const verdict = decide(
			nativeCall({ action: "set_pr_status", status: "closed" }, name),
		);
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason).toMatch(OWNED);
	});

	test("a tool whose name only ends in other words is not the native tool", () => {
		const input = { action: "set_pr_status", status: "closed" };
		expect(decide(nativeCall(input, "ManagePullRequestLabels")).blocked).toBe(
			false,
		);
	});

	test("a JSON encoded tool input is decoded before it is judged", () => {
		const close = JSON.stringify({ action: "set_pr_status", status: "closed" });
		expect(decide(nativeCall(close)).blocked).toBe(true);
		const create = JSON.stringify({ action: "create_pr", title: "x" });
		expect(decide(nativeCall(create)).blocked).toBe(false);
	});
});

describe("native host pull request tool: unreadable or unknown payloads", () => {
	test.each([
		["no action", { status: "open" }],
		["a non-string action", { action: 3 }],
		["an unknown action", { action: "merge_pr" }],
		["a merge action", { action: "merge" }],
		["an input that is not an object", ["set_pr_status"]],
		["an input that is not JSON text", "not json"],
		["a null input", null],
		["no input", undefined],
	])("%s is denied", (_label, input) => {
		const verdict = decide(nativeCall(input));
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason).toMatch(OWNED);
	});

	test.each([
		["auto_merge", { action: "create_pr", title: "x", auto_merge: true }],
		["merge", { action: "update_pr", merge: "when_green" }],
		["enable_auto_merge", { action: "update_pr", enable_auto_merge: 1 }],
		[
			"merge_when_pipeline_succeeds",
			{ action: "create_pr", merge_when_pipeline_succeeds: true },
		],
	])("an auto-merge request through %s is denied", (_label, input) => {
		const verdict = decide(nativeCall(input));
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason).toMatch(OWNED);
	});

	test.each([
		["a camelCase key", { enableAutoMerge: true }],
		["a hyphenated key", { "auto-merge": true }],
		["a capitalised key", { AutoMerge: "squash" }],
		["a camelCase pipeline key", { mergeWhenPipelineSucceeds: true }],
	])("an auto-merge request through %s is denied", (_label, extra) => {
		for (const action of ["create_pr", "update_pr"]) {
			const verdict = decide(nativeCall({ action, title: "x", ...extra }));
			expect(verdict.blocked).toBe(true);
			expect(verdict.reason).toMatch(OWNED);
		}
	});

	test.each([
		["Status", "closed"],
		["STATE", "closed"],
		["stateEvent", "close"],
		["state_event", "close"],
		["Status", 1],
	])("a %s key that is not open is denied on every action", (key, value) => {
		for (const action of ["create_pr", "update_pr", "set_pr_status"]) {
			const input = { action, status: "open", [key]: value };
			const verdict = decide(nativeCall(input));
			expect(verdict.blocked).toBe(true);
			expect(verdict.reason).toMatch(OWNED);
		}
	});

	test.each([
		["a nested state", { options: { state: "closed" } }],
		["a nested merge key", { options: [{ autoMerge: true }] }],
		["a close flag", { close: true }],
		["a close_pr flag", { close_pr: true }],
		["a closePullRequest flag", { closePullRequest: true }],
		["a merge_pr flag", { merge_pr: true }],
		["a mergeNow flag", { mergeNow: true }],
		["an auto-merge variant", { auto_merge_enabled: true }],
		[
			"a payload nested too deep",
			{ a: { b: { c: { d: { e: { f: { g: {} } } } } } } },
		],
	])("%s on an update is denied", (_label, extra) => {
		const verdict = decide(
			nativeCall({ action: "update_pr", pr_url: "u", ...extra }),
		);
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason).toMatch(OWNED);
	});

	test("a nested open state and false flags stay allowed", () => {
		const input = {
			action: "update_pr",
			pr_url: "u",
			merge_method: "squash",
			merge_commit_message: "text",
			options: { state: "open", close: false, auto_merge: null },
		};
		expect(decide(nativeCall(input))).toEqual({ blocked: false });
	});

	test("a set_pr_status call that adds a closing state beside an open status is denied", () => {
		const input = { action: "set_pr_status", status: "open", state: "closed" };
		const verdict = decide(nativeCall(input));
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason).toMatch(OWNED);
	});

	test("a closing or unreadable status carried by create or update is denied", () => {
		for (const action of ["create_pr", "update_pr"]) {
			for (const key of ["status", "state"]) {
				expect(decide(nativeCall({ action, [key]: "closed" })).blocked).toBe(
					true,
				);
				expect(decide(nativeCall({ action, [key]: 7 })).blocked).toBe(true);
			}
		}
	});
});

describe("native host pull request tool: safe calls", () => {
	test.each([
		[
			"create a pull request",
			{
				action: "create_pr",
				title: "DSK-7 - Guard native host PR tools",
				body: "Explains the change.",
				branch_name: "cursor/dsk-7-native-host-pr-guard-1274",
				base_branch: "main",
				draft: true,
			},
		],
		[
			"update a pull request",
			{
				action: "update_pr",
				pr_url: "https://example.invalid/pr/1",
				title: "DSK-7 - Guard native host PR tools",
				body: "Updated text.",
				draft: false,
			},
		],
		[
			"read CI status",
			{ action: "get_ci_status", branch_name: "cursor/dsk-7-x-1274" },
		],
		[
			"reopen with an explicit open status",
			{ action: "set_pr_status", pr_url: "u", status: "open" },
		],
		[
			"create with auto-merge explicitly off",
			{ action: "create_pr", title: "x", auto_merge: false },
		],
		[
			"create with an open status",
			{ action: "create_pr", title: "x", status: "open" },
		],
	])("%s is allowed", (_label, input) => {
		expect(decide(nativeCall(input))).toEqual({ blocked: false });
	});

	test("words in a description are text, never a command", () => {
		const verdict = decide(
			nativeCall({
				action: "create_pr",
				title: "Guard the merge boundary",
				body: "A human runs gh pr merge 12 after review; glab mr close is refused.",
			}),
		);
		expect(verdict).toEqual({ blocked: false });
	});

	test("another pull request tool still takes the ordinary path", () => {
		const labels = nativeCall(
			{ pr_url: "u", add_labels: ["x"] },
			"EditPullRequestLabels",
		);
		expect(decide(labels)).toEqual({ blocked: false });
	});
});

describe("native host pull request tool: attribution", () => {
	test.each([
		[
			"create body",
			"create_pr",
			{ body: "Done.\n\nCo-Authored-By: Bot <b@x>" },
		],
		["update body", "update_pr", { body: "Done.\n\nco-authored-by: Bot" }],
		["create title", "create_pr", { title: "Generated with Claude Code" }],
		["update title", "update_pr", { title: "x \u{1F916} Generated with Bot" }],
	])(
		"a %s that credits a tool is denied with the attribution reason",
		(_label, action, text) => {
			const verdict = decide(nativeCall({ action, ...text }));
			expect(verdict.blocked).toBe(true);
			expect(verdict.reason).toMatch(/does not allow/);
			expect(verdict.reason).not.toMatch(/human-owned/);
		},
	);
});

describe("native host pull request tool: payload and hook layers", () => {
	test("commandFromPayload carries the structural verdict for the native tool", () => {
		const parsed = commandFromPayload(
			JSON.stringify(nativeCall({ action: "set_pr_status", status: "closed" })),
		) as { ok: boolean; verdict?: Verdict };
		expect(parsed.ok).toBe(true);
		expect(parsed.verdict?.blocked).toBe(true);
	});

	test("every other tool keeps its ordinary command reading", () => {
		expect(
			commandFromPayload(
				JSON.stringify({ tool_name: "get_merge_request", tool_input: {} }),
			),
		).toEqual({ ok: true, command: "get_merge_request {}" });
	});

	async function run(protocol: string | undefined, payload: unknown) {
		const args = protocol
			? ["bun", hook, "--protocol", protocol]
			: ["bun", hook];
		const proc = Bun.spawn(args, {
			stdin: new Blob([JSON.stringify(payload)]).stream(),
			stdout: "pipe",
			stderr: "pipe",
		});
		const stdout = await new Response(proc.stdout).text();
		await proc.exited;
		return stdout;
	}

	const close = nativeCall({ action: "set_pr_status", status: "closed" });
	const create = nativeCall({ action: "create_pr", title: "x", body: "y" });

	test("Claude Code and Codex get a PreToolUse denial", async () => {
		for (const protocol of [undefined, "codex"]) {
			const out = JSON.parse(await run(protocol, close));
			expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
			expect(out.hookSpecificOutput.permissionDecisionReason).toMatch(OWNED);
		}
		expect(await run(undefined, create)).toBe("");
	});

	test("Cursor gets a deny or an allow permission", async () => {
		const denied = JSON.parse(await run("cursor", close));
		expect(denied.permission).toBe("deny");
		expect(denied.agent_message).toMatch(OWNED);
		expect(JSON.parse(await run("cursor", create))).toEqual({
			permission: "allow",
		});
	});
});
