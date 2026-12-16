import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CHANGE_PUBLICATION_INVOCATION,
	reconcileChangePublication as reconcile,
} from "./change-publication";

setDefaultTimeout(20_000);

const BRANCH = "cursor/dsk-7-native-host-pr-guard-1274";
const script = join(import.meta.dir, "change-publication.ts");
const ROOT = join(import.meta.dir, "..", "..");

function change(overrides: Record<string, unknown> = {}) {
	return {
		version: 1,
		provider: "sample-forge",
		ref: "change-1",
		state: "open",
		draft: true,
		branches: { source: BRANCH, target: "main" },
		revisions: { head: "abc123def" },
		title: "DSK-7 - Guard native host PR tools",
		description: "normalized",
		author: "factory",
		url: "https://example.invalid/changes/change-1",
		pipeline: { available: false },
		mergeability: { available: false },
		...overrides,
	};
}

function input(
	changes: unknown[],
	extra: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		sourceBranch: BRANCH,
		registered: [],
		find: { version: 1, provider: "sample-forge", changes },
		...extra,
	};
}

describe("reconcile change publication", () => {
	test("an open change on the ticket branch is updated, never created", () => {
		const decision = reconcile(input([change()]));
		expect(decision).toEqual({
			action: "update",
			ref: "change-1",
			draft: true,
		});
	});

	test("the registered change that is the open change is updated", () => {
		const decision = reconcile(input([change()], { registered: ["change-1"] }));
		expect(decision).toEqual({
			action: "update",
			ref: "change-1",
			draft: true,
		});
	});

	test("no change at all means create", () => {
		expect(reconcile(input([]))).toEqual({ action: "create" });
	});

	test("changes on other branches and closed or merged changes are ignored", () => {
		const others = [
			change({ ref: "c-2", branches: { source: "other", target: "main" } }),
			change({ ref: "c-3", state: "closed" }),
			change({ ref: "c-4", state: "merged" }),
		];
		expect(reconcile(input(others))).toEqual({ action: "create" });
	});

	test("a registered change given by its URL is the open change", () => {
		const decision = reconcile(
			input([change()], {
				registered: ["https://example.invalid/changes/change-1"],
			}),
		);
		expect(decision).toEqual({
			action: "update",
			ref: "change-1",
			draft: true,
		});
	});

	test("a registered URL that is not the open change escalates", () => {
		const decision = reconcile(
			input([change()], {
				registered: ["https://example.invalid/changes/change-9"],
			}),
		);
		expect(decision).toMatchObject({ action: "escalate" });
	});

	test("a registered change that is not open escalates and never creates", () => {
		for (const found of [
			[],
			[change({ ref: "change-1", state: "closed" })],
			[change({ ref: "change-1", state: "merged" })],
		]) {
			const decision = reconcile(input(found, { registered: ["change-1"] }));
			expect(decision).toMatchObject({ action: "escalate" });
			expect(JSON.stringify(decision)).toMatch(/second change/i);
		}
	});

	test("a registered change that differs from the open change escalates", () => {
		const decision = reconcile(
			input([change({ ref: "change-1" })], { registered: ["change-9"] }),
		);
		expect(decision.action).toBe("escalate");
	});

	test("several open changes on the branch escalate", () => {
		const decision = reconcile(
			input([change({ ref: "a" }), change({ ref: "b" })]),
		);
		expect(decision).toMatchObject({ action: "escalate" });
		expect(JSON.stringify(decision)).toMatch(/more than one open change/i);
	});

	test("an update carries the draft flag of the open change", () => {
		const decision = reconcile(input([change({ draft: false })]));
		expect(decision).toEqual({
			action: "update",
			ref: "change-1",
			draft: false,
		});
	});

	test.each(["!change-1", "#change-1", " change-1 ", "change-1/"])(
		"a registered ref written as %p is the open change",
		(entry) => {
			const decision = reconcile(input([change()], { registered: [entry] }));
			expect(decision).toMatchObject({ action: "update", ref: "change-1" });
		},
	);

	test("a registered URL with a trailing slash is the open change", () => {
		const decision = reconcile(
			input([change()], {
				registered: ["https://example.invalid/changes/change-1/"],
			}),
		);
		expect(decision).toMatchObject({ action: "update" });
	});

	test("input that does not validate throws instead of choosing create", () => {
		expect(() => reconcile({ sourceBranch: BRANCH })).toThrow();
		expect(() => reconcile(input([{ ref: "x" }]))).toThrow();
	});
});

describe("change-publication command", () => {
	function withInput(value: unknown, fn: (path: string) => Promise<void>) {
		const dir = mkdtempSync(join(tmpdir(), "dsk-7-publication-"));
		const path = join(dir, "reconcile-input.json");
		writeFileSync(
			path,
			typeof value === "string" ? value : JSON.stringify(value),
		);
		return fn(path).finally(() =>
			rmSync(dir, { recursive: true, force: true }),
		);
	}

	async function run(args: string[]) {
		const proc = Bun.spawn(["bun", script, ...args], {
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
		return { code: await proc.exited, stdout, stderr };
	}

	test("prints the decision and exits 0 for create and update", async () => {
		await withInput(input([]), async (path) => {
			const result = await run(["reconcile", path]);
			expect(result.code).toBe(0);
			expect(JSON.parse(result.stdout)).toEqual({ action: "create" });
		});
		await withInput(input([change()]), async (path) => {
			const result = await run(["reconcile", path]);
			expect(result.code).toBe(0);
			expect(JSON.parse(result.stdout).action).toBe("update");
		});
	});

	test("exits 3 for escalate", async () => {
		await withInput(input([], { registered: ["change-1"] }), async (path) => {
			const result = await run(["reconcile", path]);
			expect(result.code).toBe(3);
			expect(JSON.parse(result.stdout).action).toBe("escalate");
		});
	});

	test("exits 1 for input it cannot read or validate", async () => {
		await withInput("not json", async (path) => {
			expect((await run(["reconcile", path])).code).toBe(1);
		});
		await withInput({ sourceBranch: BRANCH }, async (path) => {
			expect((await run(["reconcile", path])).code).toBe(1);
		});
		expect((await run(["reconcile", "/nonexistent/dsk-7.json"])).code).toBe(1);
	});

	test("exits 2 for a usage error and prints help for --help", async () => {
		expect((await run([])).code).toBe(2);
		expect((await run(["reconcile"])).code).toBe(2);
		const help = await run(["--help"]);
		expect(help.code).toBe(0);
		expect(help.stdout).toContain("reconcile");
		expect(help.stdout).toContain("registered");
	});
});

describe("execute workflow text", () => {
	const skill = readFileSync(join(ROOT, "skills/execute/SKILL.md"), "utf8");
	const reentry = readFileSync(
		join(ROOT, "skills/execute/reference/re-entry.md"),
		"utf8",
	);
	const command = "scripts/change-publication.ts";

	test("execute and its re-entry reference name the reconciliation and its answers", () => {
		for (const [name, text] of [
			["execute", skill],
			["re-entry", reentry],
		] as const) {
			const flat = text.replace(/\s+/g, " ");
			expect([name, flat.includes(command)]).toEqual([name, true]);
			for (const answer of ["`create`", "`update`", "`escalate`"]) {
				expect([name, answer, flat.includes(answer)]).toEqual([
					name,
					answer,
					true,
				]);
			}
		}
	});

	test("execute, re-entry, and the reference docs carry the exact command", () => {
		const docs = readFileSync(join(ROOT, "docs/reference.md"), "utf8");
		const quoted = CHANGE_PUBLICATION_INVOCATION.replace(
			"scripts/change-publication.ts reconcile <reconcile-input.json>",
			'scripts/change-publication.ts" reconcile "<reviewDir>/reconcile-input.json"',
		);
		expect(skill).toContain(quoted);
		expect(reentry).toContain(quoted);
		expect(docs.replace(/"\$FACTORY_ROOT\/([^"]+)"/g, "$1")).toContain(
			CHANGE_PUBLICATION_INVOCATION.replace(
				" <reconcile-input.json>",
				" <reconcile-input.json>",
			),
		);
	});

	test("the skill keeps its pointer to the re-entry reference", () => {
		expect(skill.replace(/\s+/g, " ")).toContain(
			"read `reference/re-entry.md` and reconcile before any write",
		);
	});
});
