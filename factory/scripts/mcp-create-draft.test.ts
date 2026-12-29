import { expect, test } from "bun:test";
import { planMcpOperation, routeMcpInventory } from "./mcp-route";

const recordedAt = "2026-10-20T00:00:00Z";

test("planMcpOperation forwards explicit draft boolean on forge create and defaults omitted draft to true", () => {
	const route = routeMcpInventory({
		version: 1,
		recordedAt,
		tools: [
			{ server: "GitLab", name: "create_merge_request", status: "ready" },
			{ server: "GitHub", name: "create_pull_request", status: "ready" },
		],
	});

	for (const provider of ["gitlab", "github"] as const) {
		const defaulted = planMcpOperation({
			route,
			kind: "forge",
			operation: "create",
			provider,
			input: {
				title: "ABC-1: demo",
				sourceBranch: "feat-1",
				targetBranch: "main",
				description: "summary",
			},
		});
		expect(defaulted?.arguments.draft).toBe(true);

		const nonDraft = planMcpOperation({
			route,
			kind: "forge",
			operation: "create",
			provider,
			input: {
				title: "ABC-1: demo",
				sourceBranch: "feat-1",
				targetBranch: "main",
				description: "summary",
				draft: false,
			},
		});
		expect(nonDraft?.arguments.draft).toBe(false);
	}
});
