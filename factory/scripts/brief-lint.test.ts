import { describe, expect, test } from "bun:test";
import { BRIEF_LINT_CHECK_INVOCATION, lintBrief } from "./brief-lint";

const good = `KEY         LOCAL-3 — Pointer briefs
GOAL        one sentence, the outcome
SCOPE       what is in, what is explicitly out
RULED-OUT   pasted logs; rediscovering accepted Lessons
CONTEXT     .delivery/runs/LOCAL-3.md
            openspec/changes/local-3-pointer-only-worker-briefs-and-query/
ACCEPTANCE  how the operator will know it is done
VERIFY      the gates that must pass
FORBIDDEN   merge, work outside SCOPE
START       /delivery auto LOCAL-3
`;

describe("brief-lint", () => {
	test("invocation is the check command", () => {
		expect(BRIEF_LINT_CHECK_INVOCATION).toBe("scripts/brief-lint.ts check");
	});

	test("pointer CONTEXT passes", () => {
		expect(lintBrief(good)).toEqual([]);
	});

	test("pasted logs fail the lint", () => {
		const withFence = good.replace(
			"CONTEXT     .delivery/runs/LOCAL-3.md\n            openspec/changes/local-3-pointer-only-worker-briefs-and-query/",
			"CONTEXT     ```\n2026-11-29T04:00:00Z ERROR boom\nTRACE more\n```",
		);
		expect(lintBrief(withFence).join("\n")).toMatch(/fenced|CONTEXT/i);

		const withTimestamp = good.replace(
			"CONTEXT     .delivery/runs/LOCAL-3.md\n            openspec/changes/local-3-pointer-only-worker-briefs-and-query/",
			"CONTEXT     2026-11-29T04:00:00Z worker crashed on assert\n            .delivery/runs/LOCAL-3.md",
		);
		expect(lintBrief(withTimestamp).join("\n")).toMatch(/paste|log/i);

		const withLevel = good.replace(
			"CONTEXT     .delivery/runs/LOCAL-3.md\n            openspec/changes/local-3-pointer-only-worker-briefs-and-query/",
			"CONTEXT     ERROR boom at gate\n            .delivery/runs/LOCAL-3.md",
		);
		expect(lintBrief(withLevel).join("\n")).toMatch(/paste|log/i);
	});

	test("missing ruled-out fails the lint", () => {
		const bad = good
			.split("\n")
			.filter((line) => !line.startsWith("RULED-OUT"))
			.join("\n");
		expect(lintBrief(bad).join("\n")).toMatch(/RULED-OUT|ruled-out/i);
	});

	test("missing goal fails the lint", () => {
		const bad = good
			.split("\n")
			.filter((line) => !line.startsWith("GOAL"))
			.join("\n");
		expect(lintBrief(bad).join("\n")).toMatch(/GOAL/i);
	});
});
