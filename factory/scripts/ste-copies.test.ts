import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { steCheck } from "./ste-check";

const ROOT = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const reference = read("factory/reference/ste100.md");
const block =
	reference
		.split("<!-- ste-compact:start -->\n")[1]
		?.split("<!-- ste-compact:end -->")[0]
		?.trim() ?? "";

const COPIES = [
	"factory/agents/holdout-reviewer.md",
	"factory/agents/first-pass-reviewer.md",
	"factory/agents/ticket-assessor.md",
	"factory/agents/feasibility-analyst.md",
	"factory/agents/groom-writer.md",
	"skills/code-review-max/reference/lenses.md",
];

test("the reference holds the compact rules block", () => {
	expect(block).toContain("adapted from ASD-STE100");
	expect(block.split("\n").length).toBeGreaterThan(4);
});

test.each(COPIES)("%s carries the compact rules word for word", (path) => {
	expect(read(path)).toContain(`## Text for people\n\n${block}\n`);
});

test("the conventions name every prompt that carries a copy", () => {
	const conventions = read("factory/CONVENTIONS.md");
	for (const path of COPIES) {
		const name = path.startsWith("factory/agents/")
			? `\`${path.slice("factory/agents/".length, -3)}\``
			: `\`${path}\``;
		expect([path, conventions.includes(name)]).toEqual([path, true]);
	}
});

test("the runtime tells every stage to check text for people before it posts", () => {
	const runtime = read("factory/RUNTIME.md");
	expect(runtime).toContain("`reference/ste100.md`");
	expect(runtime).toContain(
		'`bun "$FACTORY_ROOT/scripts/ste-check.ts" <file>`',
	);
	expect(read("docs/reference.md")).toContain(
		'bun "$FACTORY_ROOT/scripts/ste-check.ts" <file.md | ->',
	);
});

test("the reference itself passes the checker", () => {
	expect(steCheck(reference)).toEqual([]);
});
