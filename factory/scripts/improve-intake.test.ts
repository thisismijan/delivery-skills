import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	PAPERCUT_SEED_THRESHOLD,
	collectPapercuts,
	managedTreeHash,
	prepareCandidate,
	selectPapercutSeeds,
} from "./improve-intake";
import { type PapercutInput, filePapercut } from "./papercut";

const base: PapercutInput = {
	stage: "execute",
	scriptOrSkill: "scripts/red-gate.ts",
	tried: "reran",
	expected: "loads",
	actual: "refused",
	suggestedFix: "name the file",
	severity: "friction",
};

const factoryRoot = "/nonexistent-factory";
const file = (root: string, run: string, over: Partial<PapercutInput> = {}) =>
	filePapercut(root, run, { ...base, ...over }, { factoryRoot });

async function skill() {
	const dir = await mkdtemp(join(tmpdir(), "live-skill-"));
	await mkdir(join(dir, "workflows"), { recursive: true });
	await writeFile(join(dir, "SKILL.md"), "live\n");
	await writeFile(join(dir, "workflows", "auto.md"), "## Section\nbody\n");
	return dir;
}

describe("papercut seeds", () => {
	test("default threshold is two", () => {
		expect(PAPERCUT_SEED_THRESHOLD).toBe(2);
	});

	test("groups across runs meeting the threshold seed a candidate", async () => {
		const root = await mkdtemp(join(tmpdir(), "intake-"));
		await file(root, "A-1");
		await file(root, "B-2");
		await file(root, "B-2", { scriptOrSkill: "scripts/other.ts" });
		const seeds = selectPapercutSeeds(await collectPapercuts(root));
		expect(seeds.map((s) => s.scriptOrSkill)).toEqual(["scripts/red-gate.ts"]);
		expect(seeds[0]?.count).toBe(2);
	});

	test("one bug-severity papercut seeds regardless of count", async () => {
		const root = await mkdtemp(join(tmpdir(), "intake-"));
		await file(root, "A-1", { severity: "bug" });
		const seeds = selectPapercutSeeds(await collectPapercuts(root));
		expect(seeds).toHaveLength(1);
		expect(seeds[0]?.reason).toContain("bug");
	});

	test("a single friction papercut seeds nothing; no runs is empty", async () => {
		const root = await mkdtemp(join(tmpdir(), "intake-"));
		expect(await collectPapercuts(root)).toEqual([]);
		await file(root, "A-1");
		expect(selectPapercutSeeds(await collectPapercuts(root))).toEqual([]);
	});
});

describe("candidate preparation", () => {
	test("papercut ids are cited and the live skill is unchanged", async () => {
		const live = await skill();
		const before = await managedTreeHash(live);
		const root = await mkdtemp(join(tmpdir(), "state-"));
		const made = await prepareCandidate(root, {
			skillDir: live,
			classSlug: "red-gate-friction",
			papercutIds: ["pc-1", "pc-2"],
			now: new Date("2026-11-26T10:00:00Z"),
		});
		expect(made.id).toBe("improve-20261126-red-gate-friction");
		const manifest = await readFile(made.manifestPath, "utf8");
		expect(manifest).toContain("pc-1, pc-2");
		expect(manifest).toContain(before);
		expect(manifest).toContain("awaiting-approval");
		expect(await managedTreeHash(join(made.dir, "skill"))).toBe(before);
		expect(await managedTreeHash(live)).toBe(before);
		const again = await prepareCandidate(root, {
			skillDir: live,
			classSlug: "red-gate-friction",
			papercutIds: [],
			now: new Date("2026-11-26T10:00:00Z"),
		});
		expect(again.id).toBe("improve-20261126-red-gate-friction-2");
	});

	test("the manifest lists removed sections and the ablation tree", async () => {
		const live = await skill();
		const root = await mkdtemp(join(tmpdir(), "state-"));
		const made = await prepareCandidate(root, {
			skillDir: live,
			classSlug: "trim",
			papercutIds: ["pc-1"],
			ablation: {
				treePath: "candidates/improve-x/ablation/skill",
				removals: [{ path: "workflows/auto.md", section: "## Section" }],
			},
		});
		const manifest = await readFile(made.manifestPath, "utf8");
		expect(manifest).toContain(
			"Ablation tree: candidates/improve-x/ablation/skill",
		);
		expect(manifest).toContain("workflows/auto.md (## Section)");
	});

	test("an ablation with no removals is refused", async () => {
		const live = await skill();
		const root = await mkdtemp(join(tmpdir(), "state-"));
		await expect(
			prepareCandidate(root, {
				skillDir: live,
				classSlug: "x",
				papercutIds: [],
				ablation: { treePath: "t", removals: [] },
			}),
		).rejects.toThrow("at least one removed");
	});
});

describe("a state root that also holds ledger files", () => {
	test("ledger markdown and json files beside runs are not read as run directories", async () => {
		const root = await mkdtemp(join(tmpdir(), "intake-"));
		await file(root, "A-1");
		await file(root, "B-2");
		await writeFile(join(root, "runs", "A-1.md"), "# ledger\n");
		await writeFile(join(root, "runs", "A-1.run-contract.json"), "{}");
		const reports = await collectPapercuts(root);
		expect(reports).toHaveLength(2);
		expect(selectPapercutSeeds(reports)).toHaveLength(1);
	});

	test("a runs path that is a file reads as no reports", async () => {
		const root = await mkdtemp(join(tmpdir(), "intake-"));
		await writeFile(join(root, "runs"), "not a directory");
		expect(await collectPapercuts(root)).toEqual([]);
	});
});
