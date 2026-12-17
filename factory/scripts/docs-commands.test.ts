import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	BRANCH_PUSH_INVOCATION,
	BRANCH_UPDATE_INVOCATION,
} from "./branch-update";
import { CHARACTERIZE_INVOCATION } from "./characterize";
import { MONITOR_START_INVOCATION } from "./monitor-server";
import { SANDBOX_REAP_INVOCATION } from "./sandbox-run";
import {
	SESSIONS_EVALUATE_INVOCATION,
	SESSIONS_FINISH_INVOCATION,
	SESSIONS_INSPECT_INVOCATION,
	SESSIONS_RECORD_INVOCATION,
	SESSIONS_START_INVOCATION,
} from "./sessions";
import { SKILL_SIZE_RAISE_INVOCATION } from "./skill-size";
import { VIEW_EXPORT_INVOCATION } from "./view-export";

const root = join(import.meta.dir, "..", "..");
const read = (path: string) =>
	readFileSync(join(root, path), "utf8")
		.replaceAll('"$FACTORY_ROOT/scripts/', "scripts/")
		.replaceAll('.ts"', ".ts");

test("the reference shows the real command for each Phase 3 script", () => {
	const reference = read("docs/reference.md");
	for (const invocation of [
		CHARACTERIZE_INVOCATION,
		BRANCH_UPDATE_INVOCATION,
		BRANCH_PUSH_INVOCATION,
		SANDBOX_REAP_INVOCATION,
		SKILL_SIZE_RAISE_INVOCATION,
		SESSIONS_INSPECT_INVOCATION,
		SESSIONS_EVALUATE_INVOCATION,
		SESSIONS_START_INVOCATION,
		SESSIONS_FINISH_INVOCATION,
		SESSIONS_RECORD_INVOCATION,
		MONITOR_START_INVOCATION,
		VIEW_EXPORT_INVOCATION,
	]) {
		expect(reference).toContain(invocation);
	}
});

test("operator documentation covers /delivery monitor and all seven session providers", () => {
	const readme = read("README.md");
	const gettingStarted = read("docs/getting-started.md");
	const workflow = read("docs/workflow.md");
	const reference = read("docs/reference.md");

	for (const [label, doc] of [
		["README.md", readme],
		["docs/getting-started.md", gettingStarted],
		["docs/workflow.md", workflow],
		["docs/reference.md", reference],
	] as const) {
		expect(doc, label).toContain("/delivery monitor");
	}

	for (const provider of [
		"delivery",
		"cursor-cloud",
		"claude-code",
		"claude-desktop",
		"codex-cli",
		"cursor-cli",
		"cursor-ide",
	]) {
		expect(readme, `README.md missing ${provider}`).toContain(provider);
		expect(workflow, `docs/workflow.md missing ${provider}`).toContain(
			provider,
		);
		expect(reference, `docs/reference.md missing ${provider}`).toContain(
			provider,
		);
	}
});

test("troubleshooting names the reap command and contributing names the raise command", () => {
	expect(read("docs/troubleshooting.md")).toContain(SANDBOX_REAP_INVOCATION);
	expect(read("CONTRIBUTING.md")).toContain(
		SKILL_SIZE_RAISE_INVOCATION.replace("<target>", "skills/<name>/SKILL.md"),
	);
});
