import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { steCheck } from "./ste-check";

const ROOT = join(import.meta.dir, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const ENTRIES = read("skills/delivery/reference/entries.md");
const AUTO = read("skills/delivery/workflows/auto.md");

function section(doc: string, heading: string): string {
	const lines = doc.split("\n");
	const start = lines.indexOf(heading);
	if (start < 0) throw new Error(`missing section ${heading}`);
	const level = heading.match(/^#+/)?.[0].length ?? 2;
	const body: string[] = [];
	for (const line of lines.slice(start + 1)) {
		const depth = line.match(/^(#+) /)?.[1]?.length;
		if (depth !== undefined && depth <= level) break;
		body.push(line);
	}
	return body.join("\n");
}

const flat = (text: string) => text.replace(/\s+/g, " ");
const LAYOUT = ["Decisions needed now", "Verified state", "Next actions"];

describe("Entry S status layout", () => {
	const entry = section(ENTRIES, "## Entry S — Status");

	test("leads with decisions, then verified state, then next actions", () => {
		const at = LAYOUT.map((label) => entry.indexOf(`**${label}.**`));
		for (const index of at) expect(index).toBeGreaterThan(-1);
		expect([...at].sort((a, b) => a - b)).toEqual(at);
	});

	test("decisions name each blocker and the exact command that unblocks it", () => {
		const decisions = flat(
			entry.slice(
				entry.indexOf("**Decisions needed now.**"),
				entry.indexOf("**Verified state.**"),
			),
		);
		expect(decisions).toMatch(/operator approval/i);
		expect(decisions).toMatch(/needs-validation/i);
		expect(decisions).toMatch(/stop/i);
		expect(decisions).toMatch(/exact command/i);
		expect(decisions).toMatch(/Show no recommendation before they choose/);
		expect(decisions).toMatch(/what happens if nobody answers/i);
	});

	test("keeps statuses, merge request refs, kept worktrees and the resume packet", () => {
		const text = flat(entry);
		expect(text).toMatch(/status tag/i);
		expect(text).toMatch(/merge request/i);
		expect(text).toMatch(/kept worker worktree/i);
		expect(text).toContain("`reference/next-step-table.md`");
		expect(text).not.toContain("workflows/auto.md");
		expect(text).toContain("resume-packet.ts");
		expect(text).toContain("no packet has been written");
		expect(text).not.toMatch(/resume-packet\.ts"? build/);
	});

	test("says to write nothing and shows no filler", () => {
		expect(entry).toMatch(/Read-only/);
		expect(steCheck(entry).filter((i) => i.rule.startsWith("unslop-"))).toEqual(
			[],
		);
		expect(entry).not.toMatch(/[\u2013\u2014]/);
	});
});

describe("auto turn-end summary", () => {
	const ending = section(AUTO, "## Ending a turn");

	test("starts with the decisions needed now, then verified state, then next commands", () => {
		const text = flat(ending);
		const at = [
			text.indexOf("decisions needed now"),
			text.indexOf("verified"),
			text.indexOf("next commands"),
		];
		for (const index of at) expect(index).toBeGreaterThan(-1);
		expect([...at].sort((a, b) => a - b)).toEqual(at);
		expect(text).toMatch(/single resume command/i);
	});

	test("keeps numbered steps, Verify cues, and the error recovery table", () => {
		expect(AUTO).toMatch(/^1\. Run conductor Phase 1/m);
		expect(AUTO.match(/Verify:/g)?.length).toBeGreaterThanOrEqual(8);
		expect(AUTO).toContain("## Error recovery");
		expect(AUTO).toContain("| Failure | Fix |");
	});

	test("has no dash characters or filler in the new rule", () => {
		expect(ending).not.toMatch(/[\u2013\u2014]/);
		expect(
			steCheck(ending).filter((i) => i.rule.startsWith("unslop-")),
		).toEqual([]);
	});
});
