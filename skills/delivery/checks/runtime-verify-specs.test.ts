import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PACK_ROOT = join(import.meta.dir, "..", "..", "..");

function spec(name: string): string {
	return readFileSync(
		join(PACK_ROOT, "skills", "delivery", "workflows", name),
		"utf8",
	);
}

describe("LOCAL-10 pre-MR runtime app verification", () => {
	const executeSkill = readFileSync(
		join(PACK_ROOT, "skills", "execute", "SKILL.md"),
		"utf8",
	);
	const executeRuntimeVerifyRef = () =>
		readFileSync(
			join(PACK_ROOT, "skills", "execute", "reference", "runtime-verify.md"),
			"utf8",
		);

	test("setup.md discovers existing verify recipes and offers host-neutral .delivery/verify.md scaffolding", () => {
		const setupDoc = spec("setup.md");
		expect(setupDoc).toContain('runtime-verify.ts" discover');
		expect(setupDoc).toContain(".delivery/verify.md");
		expect(setupDoc).toContain("--scaffold-verify");
		expect(setupDoc).not.toMatch(
			/\b(claude|cursor|codex|anthropic|gitlab|github|glab|jira|atlassian)\b/i,
		);
	});

	test("execute wires runtime verification between local gates and MR creation via reference/runtime-verify.md", () => {
		expect(executeSkill).toContain("reference/runtime-verify.md");
		expect(executeSkill).toContain("runtime-verify.json");
		expect(executeSkill.indexOf("reference/runtime-verify.md")).toBeGreaterThan(
			executeSkill.indexOf("bar-guard.ts"),
		);
		expect(executeSkill.indexOf("reference/runtime-verify.md")).toBeLessThan(
			executeSkill.indexOf('forge-provider.ts" create'),
		);

		const refDoc = executeRuntimeVerifyRef();
		expect(refDoc).toContain("runtime-verify.ts");
		expect(refDoc).toMatch(/User-facing/i);
		expect(refDoc).toMatch(/Contract/i);
		expect(refDoc).toMatch(/happy path/i);
		expect(refDoc).toMatch(/expected failure/i);
		expect(refDoc).toContain("runtime-verify.json");
		expect(refDoc).not.toMatch(
			/\b(claude|cursor|codex|anthropic|gitlab|github|glab|jira|atlassian)\b/i,
		);
	});

	test("release-readiness.md checks runtime-verify.json and cites verified output or lists the gap under What the checks do not prove", () => {
		const readinessDoc = spec("release-readiness.md");
		expect(readinessDoc).toContain('runtime-verify.ts" check');
		expect(readinessDoc).toContain("runtime-verify.json");
		expect(readinessDoc).toContain("What the checks do not prove");
		expect(readinessDoc).not.toMatch(
			/\b(claude|cursor|codex|anthropic|gitlab|github|glab|jira|atlassian)\b/i,
		);
	});
});
