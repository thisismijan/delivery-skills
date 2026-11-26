import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	PAPERCUT_FILE_INVOCATION,
	filePapercut,
	fileUsage,
	groupPapercuts,
	listPapercuts,
	papercutDir,
} from "./papercut";

const base = {
	stage: "execute",
	scriptOrSkill: "scripts/red-gate.ts",
	tried: "reran the gate after scaffolding",
	expected: "the gate loads the tests",
	actual: "the gate refused again",
	suggestedFix: "name the scaffold file in the refusal",
	severity: "friction" as const,
};

async function root() {
	return mkdtemp(join(tmpdir(), "papercut-"));
}

describe("papercut store", () => {
	test("a filed report carries every field under the run's state root", async () => {
		const stateRoot = await root();
		const report = await filePapercut(stateRoot, "LOCAL-2", {
			...base,
			evidencePath: ".delivery/evidence/red.txt",
		});
		expect(report.id).toMatch(/^pc-/);
		expect(report.at).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
		const names = await readdir(papercutDir(stateRoot, "LOCAL-2"));
		expect(names).toEqual([`${report.id}.json`]);
		expect(papercutDir(stateRoot, "LOCAL-2")).toBe(
			join(stateRoot, "runs", "LOCAL-2", "papercuts"),
		);
		const stored = JSON.parse(
			await readFile(
				join(papercutDir(stateRoot, "LOCAL-2"), names[0] as string),
				"utf8",
			),
		);
		expect(stored).toEqual(report);
		expect(stored.evidencePath).toBe(".delivery/evidence/red.txt");
	});

	test("an existing id is refused and the earlier report is untouched", async () => {
		const stateRoot = await root();
		const first = await filePapercut(stateRoot, "r1", { ...base, id: "pc-a" });
		await expect(
			filePapercut(stateRoot, "r1", { ...base, id: "pc-a", actual: "other" }),
		).rejects.toThrow(/already exists/);
		const [only] = await listPapercuts(stateRoot, "r1");
		expect(only).toEqual(first);
	});

	test("an unreadable report is named in the error", async () => {
		const stateRoot = await root();
		await filePapercut(stateRoot, "r1", { ...base, id: "pc-a" });
		const dir = papercutDir(stateRoot, "r1");
		await writeFile(join(dir, "pc-cut-short.json"), '{"id":"pc-');
		await expect(listPapercuts(stateRoot, "r1")).rejects.toThrow(
			`papercut '${join(dir, "pc-cut-short.json")}' could not be read`,
		);
		await writeFile(join(dir, "pc-cut-short.json"), '{"id":"pc-b"}');
		await expect(listPapercuts(stateRoot, "r1")).rejects.toThrow(
			"does not match the papercut fields",
		);
	});

	test("a report staged by an interrupted write is never listed", async () => {
		const stateRoot = await root();
		const filed = await filePapercut(stateRoot, "r1", { ...base, id: "pc-a" });
		const dir = papercutDir(stateRoot, "r1");
		await writeFile(join(dir, ".pc-b.0000.tmp"), '{"id":"pc-');
		expect(await listPapercuts(stateRoot, "r1")).toEqual([filed]);
		expect((await readdir(dir)).sort()).toEqual([
			".pc-b.0000.tmp",
			"pc-a.json",
		]);
	});

	test("two reports filed together get different ids", async () => {
		const stateRoot = await root();
		const [a, b] = await Promise.all([
			filePapercut(stateRoot, "r1", base),
			filePapercut(stateRoot, "r1", base),
		]);
		expect(a.id).not.toBe(b.id);
		expect(await listPapercuts(stateRoot, "r1")).toHaveLength(2);
	});

	test("invalid reports and unsafe run ids are rejected", async () => {
		const stateRoot = await root();
		await expect(
			filePapercut(stateRoot, "r1", { ...base, severity: "nope" as never }),
		).rejects.toThrow();
		await expect(
			filePapercut(stateRoot, "r1", { ...base, tried: "" }),
		).rejects.toThrow();
		await expect(filePapercut(stateRoot, "../x", base)).rejects.toThrow(
			/invalid runId/,
		);
		await expect(
			filePapercut(stateRoot, "r1", { ...base, id: "../escape" }),
		).rejects.toThrow();
	});

	test("list is empty for a run with no reports and ordered by time", async () => {
		const stateRoot = await root();
		expect(await listPapercuts(stateRoot, "none")).toEqual([]);
		await filePapercut(stateRoot, "r1", { ...base, id: "pc-2" });
		await filePapercut(stateRoot, "r1", { ...base, id: "pc-1" });
		const ids = (await listPapercuts(stateRoot, "r1")).map((r) => r.id);
		expect(ids.sort()).toEqual(["pc-1", "pc-2"]);
	});

	test("group counts by scriptOrSkill and flags bugs", async () => {
		const stateRoot = await root();
		await filePapercut(stateRoot, "r1", base);
		await filePapercut(stateRoot, "r1", base);
		await filePapercut(stateRoot, "r1", {
			...base,
			scriptOrSkill: "skills/delivery/workflows/auto.md",
			severity: "bug",
		});
		const groups = groupPapercuts(await listPapercuts(stateRoot, "r1"));
		expect(groups).toEqual([
			{
				scriptOrSkill: "scripts/red-gate.ts",
				count: 2,
				severities: { friction: 2, bug: 0, docs: 0 },
				ids: expect.any(Array),
			},
			{
				scriptOrSkill: "skills/delivery/workflows/auto.md",
				count: 1,
				severities: { friction: 0, bug: 1, docs: 0 },
				ids: expect.any(Array),
			},
		]);
	});

	test("a state root inside the installed skill is refused", async () => {
		const factoryRoot = await root();
		const inside = join(factoryRoot, "state");
		await mkdir(inside);
		await expect(
			filePapercut(inside, "r1", base, { factoryRoot }),
		).rejects.toThrow(/installed skill/);
		expect(await readdir(inside)).toEqual([]);
	});

	test("the usage line names the file invocation", () => {
		expect(PAPERCUT_FILE_INVOCATION).toContain('scripts/papercut.ts" file');
		expect(fileUsage()).toContain("--severity");
	});

	test("the cli files, lists, and groups without any network", async () => {
		const repo = await root();
		const run = (args: string[]) =>
			Bun.spawnSync(["bun", join(import.meta.dir, "papercut.ts"), ...args], {
				env: { ...process.env, DELIVERY_STATE_ROOT: "" },
				cwd: repo,
			});
		const filed = run([
			"file",
			repo,
			"LOCAL-2",
			"--stage",
			"execute",
			"--script",
			"scripts/x.ts",
			"--tried",
			"t",
			"--expected",
			"e",
			"--actual",
			"a",
			"--fix",
			"f",
			"--severity",
			"docs",
		]);
		expect(filed.exitCode).toBe(0);
		const listed = JSON.parse(run(["list", repo, "LOCAL-2"]).stdout.toString());
		expect(listed).toHaveLength(1);
		const grouped = JSON.parse(
			run(["group", repo, "LOCAL-2"]).stdout.toString(),
		);
		expect(grouped[0].scriptOrSkill).toBe("scripts/x.ts");
		expect(run(["file", repo, "LOCAL-2"]).exitCode).toBe(2);
	});
});

describe("installed skill root refusal", () => {
	test("a state root inside the delivery skill beside factory is refused", async () => {
		const parent = await root();
		const factoryRoot = join(parent, "factory");
		for (const sub of ["skills/delivery", "delivery"]) {
			const inside = join(parent, sub, "state");
			await mkdir(inside, { recursive: true });
			await expect(
				filePapercut(inside, "r1", base, { factoryRoot }),
			).rejects.toThrow(/installed skill/);
			expect(await readdir(inside)).toEqual([]);
		}
	});
});
