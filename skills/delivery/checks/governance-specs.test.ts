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

describe("LOCAL-16 forge-agnostic CODEOWNERS and branch-protection governance", () => {
	test("setup.md checks CODEOWNERS, offers opt-in --scaffold-codeowners with confirmation, and forbids mutating remote branch protection", () => {
		const setupDoc = spec("setup.md");
		expect(setupDoc).toContain('governance-check.ts" audit');
		expect(setupDoc).toContain("CODEOWNERS");
		expect(setupDoc).toContain("--scaffold-codeowners");
		expect(setupDoc).toMatch(/explicit confirmation/i);
		expect(setupDoc).toMatch(/Never modify remote branch protection/i);
		expect(setupDoc).not.toMatch(
			/\b(claude|cursor|codex|anthropic|gitlab|github|glab|jira|atlassian)\b/i,
		);
	});

	test("factory/RUNTIME.md documents read-only branch-protection under forge operations without product tokens", () => {
		const runtimeDoc = readFileSync(
			join(PACK_ROOT, "factory", "RUNTIME.md"),
			"utf8",
		);
		expect(runtimeDoc).toContain("`branch-protection`");
		expect(runtimeDoc).not.toMatch(
			/\b(claude|cursor|codex|anthropic|gitlab|github|glab|jira|atlassian)\b/i,
		);
	});
});
