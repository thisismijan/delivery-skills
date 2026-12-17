import { describe, expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveChange, listActiveChanges } from "./spec-archive";

const SCRIPT = join(import.meta.dir, "spec-archive.ts");
const PACK_ROOT = join(import.meta.dir, "..", "..");

async function runCli(args: string[], cwd?: string) {
	const proc = Bun.spawn(["bun", SCRIPT, ...args], {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { stdout, stderr, exitCode };
}

async function createRepoFixture(options?: {
	changeName?: string;
	existingSpec?: string | null;
	deltaSpecs?: Record<string, string>;
	tasks?: string;
	omitDesign?: boolean;
}) {
	const root = await mkdtemp(join(tmpdir(), "spec-archive-"));
	const changeName = options?.changeName ?? "feat-sample";
	const changeDir = join(root, "openspec", "changes", changeName);
	await mkdir(join(changeDir, "specs"), { recursive: true });
	await writeFile(
		join(changeDir, ".openspec.yaml"),
		"schema: spec-driven\ncreated: 2026-12-15\n",
	);
	await writeFile(
		join(changeDir, "proposal.md"),
		"# Proposal\n\nFold sample specs.\n",
	);
	if (!options?.omitDesign) {
		await writeFile(
			join(changeDir, "design.md"),
			"# Design\n\nDeterministic folding.\n",
		);
	}
	await writeFile(
		join(changeDir, "tasks.md"),
		options?.tasks ??
			"## 1. Tests\n\n- [x] 1.1 Add unit tests.\n\n## 2. Implementation\n\n- [x] 2.1 Implement feature.\n",
	);

	if (options?.existingSpec !== null) {
		const specDir = join(root, "openspec", "specs", "sample");
		await mkdir(specDir, { recursive: true });
		await writeFile(
			join(specDir, "spec.md"),
			options?.existingSpec ??
				[
					"# sample",
					"",
					"## Purpose",
					"",
					"Sample capability spec.",
					"",
					"## Requirements",
					"",
					"### Requirement: Keep existing behavior",
					"The system SHALL keep existing behavior.",
					"",
					"#### Scenario: Unchanged requirement survives",
					"- **WHEN** archiving runs",
					"- **THEN** this requirement remains",
					"",
					"### Requirement: Update existing behavior",
					"The system SHALL perform old behavior.",
					"",
					"#### Scenario: Old scenario",
					"- **WHEN** called",
					"- **THEN** returns old value",
					"",
					"### Requirement: Retire legacy behavior",
					"The system SHALL run legacy behavior.",
					"",
				].join("\n"),
		);
	}

	const deltaSpecs = options?.deltaSpecs ?? {
		sample: [
			"# Spec Delta",
			"",
			"## Purpose",
			"",
			"Update sample capability.",
			"",
			"## ADDED Requirements",
			"",
			"### Requirement: Add new behavior",
			"The system SHALL provide new behavior.",
			"",
			"#### Scenario: New behavior works",
			"- **WHEN** invoked",
			"- **THEN** returns new result",
			"",
			"## MODIFIED Requirements",
			"",
			"### Requirement: Update existing behavior",
			"The system SHALL perform updated behavior.",
			"",
			"#### Scenario: Updated scenario",
			"- **WHEN** called",
			"- **THEN** returns updated value",
			"",
			"## REMOVED Requirements",
			"",
			"### Requirement: Retire legacy behavior",
			"Legacy behavior is retired.",
			"",
		].join("\n"),
	};

	for (const [cap, content] of Object.entries(deltaSpecs)) {
		const capDir = join(changeDir, "specs", cap);
		await mkdir(capDir, { recursive: true });
		await writeFile(join(capDir, "spec.md"), content);
	}

	return { root, changeName, changeDir };
}

describe("spec-archive", () => {
	test("1.1 archiving a valid change folds ADDED/MODIFIED/REMOVED deltas and moves the folder cleanly", async () => {
		const fixture = await createRepoFixture({
			deltaSpecs: {
				sample: [
					"# Spec Delta",
					"",
					"## ADDED Requirements",
					"",
					"### Requirement: Add new behavior",
					"The system SHALL provide new behavior.",
					"",
					"#### Scenario: New behavior works",
					"- **WHEN** invoked",
					"- **THEN** returns new result",
					"",
					"## MODIFIED Requirements",
					"",
					"### Requirement: Update existing behavior",
					"The system SHALL perform updated behavior.",
					"",
					"#### Scenario: Updated scenario",
					"- **WHEN** called",
					"- **THEN** returns updated value",
					"",
					"## REMOVED Requirements",
					"",
					"### Requirement: Retire legacy behavior",
					"Removed.",
					"",
				].join("\n"),
				"brand-new": [
					"# Spec Delta",
					"",
					"## Purpose",
					"",
					"Introduce a brand-new capability.",
					"",
					"## ADDED Requirements",
					"",
					"### Requirement: Fresh capability works",
					"The system SHALL support the brand-new capability.",
					"",
				].join("\n"),
			},
		});
		try {
			const res = await runCli([
				"archive",
				fixture.root,
				fixture.changeName,
				"--date",
				"2026-12-16",
			]);
			expect(res.exitCode, res.stderr).toBe(0);
			const parsed = JSON.parse(res.stdout);
			expect(parsed.ok).toBe(true);
			expect(parsed.dryRun).toBe(false);
			expect(parsed.archivePath).toBe(
				`openspec/changes/archive/2026-12-16-${fixture.changeName}`,
			);

			const foldedSample = await readFile(
				join(fixture.root, "openspec", "specs", "sample", "spec.md"),
				"utf8",
			);
			expect(foldedSample).toContain("### Requirement: Keep existing behavior");
			expect(foldedSample).toContain(
				"### Requirement: Update existing behavior",
			);
			expect(foldedSample).toContain(
				"The system SHALL perform updated behavior.",
			);
			expect(foldedSample).not.toContain(
				"The system SHALL perform old behavior.",
			);
			expect(foldedSample).toContain("### Requirement: Add new behavior");
			expect(foldedSample).not.toContain(
				"### Requirement: Retire legacy behavior",
			);

			const createdCap = await readFile(
				join(fixture.root, "openspec", "specs", "brand-new", "spec.md"),
				"utf8",
			);
			expect(createdCap).toContain("# brand-new");
			expect(createdCap).toContain("Introduce a brand-new capability.");
			expect(createdCap).toContain("### Requirement: Fresh capability works");

			expect(
				await Bun.file(join(fixture.changeDir, "proposal.md")).exists(),
			).toBe(false);
			const archivedDir = join(
				fixture.root,
				"openspec",
				"changes",
				"archive",
				`2026-12-16-${fixture.changeName}`,
			);
			expect(await Bun.file(join(archivedDir, "proposal.md")).exists()).toBe(
				true,
			);
			expect(await Bun.file(join(archivedDir, ".openspec.yaml")).exists()).toBe(
				true,
			);
		} finally {
			await rm(fixture.root, { recursive: true, force: true });
		}
	});

	test("1.2 missing MODIFIED target heading fails closed without partial writes across capabilities", async () => {
		const fixture = await createRepoFixture({
			deltaSpecs: {
				"valid-new": [
					"# Spec Delta",
					"",
					"## Purpose",
					"",
					"Must not be written if another capability fails.",
					"",
					"## ADDED Requirements",
					"",
					"### Requirement: Atomic rollback",
					"The system SHALL not partially write.",
					"",
				].join("\n"),
				sample: [
					"# Spec Delta",
					"",
					"## MODIFIED Requirements",
					"",
					"### Requirement: Nonexistent heading",
					"The system SHALL fail closed.",
					"",
				].join("\n"),
			},
		});
		try {
			const beforeSpec = await readFile(
				join(fixture.root, "openspec", "specs", "sample", "spec.md"),
				"utf8",
			);
			const res = await runCli([
				"archive",
				fixture.root,
				fixture.changeName,
				"--date",
				"2026-12-16",
			]);
			expect(res.exitCode).not.toBe(0);
			expect(res.stderr).toContain("Nonexistent heading");

			const afterSpec = await readFile(
				join(fixture.root, "openspec", "specs", "sample", "spec.md"),
				"utf8",
			);
			expect(afterSpec).toBe(beforeSpec);
			expect(
				await Bun.file(
					join(fixture.root, "openspec", "specs", "valid-new", "spec.md"),
				).exists(),
			).toBe(false);
			expect(
				await Bun.file(join(fixture.changeDir, "proposal.md")).exists(),
			).toBe(true);
			expect(
				await Bun.file(
					join(
						fixture.root,
						"openspec",
						"changes",
						"archive",
						`2026-12-16-${fixture.changeName}`,
						"proposal.md",
					),
				).exists(),
			).toBe(false);
		} finally {
			await rm(fixture.root, { recursive: true, force: true });
		}
	});

	test("fails closed on missing REMOVED target, duplicate ADDED heading, and duplicate target heading", async () => {
		const missingRemoved = await createRepoFixture({
			deltaSpecs: {
				sample: [
					"# Spec Delta",
					"",
					"## REMOVED Requirements",
					"",
					"### Requirement: Does not exist",
					"Gone.",
					"",
				].join("\n"),
			},
		});
		const duplicateAdded = await createRepoFixture({
			deltaSpecs: {
				sample: [
					"# Spec Delta",
					"",
					"## ADDED Requirements",
					"",
					"### Requirement: Keep existing behavior",
					"Duplicate.",
					"",
				].join("\n"),
			},
		});
		const ambiguousTarget = await createRepoFixture({
			existingSpec: [
				"# sample",
				"",
				"## Requirements",
				"",
				"### Requirement: Update existing behavior",
				"First copy.",
				"",
				"### Requirement: Update existing behavior",
				"Second copy.",
				"",
			].join("\n"),
			deltaSpecs: {
				sample: [
					"# Spec Delta",
					"",
					"## MODIFIED Requirements",
					"",
					"### Requirement: Update existing behavior",
					"Updated.",
					"",
				].join("\n"),
			},
		});
		try {
			await expect(
				archiveChange(missingRemoved.root, missingRemoved.changeName, {
					date: "2026-12-16",
				}),
			).rejects.toThrow(/Does not exist/);

			await expect(
				archiveChange(duplicateAdded.root, duplicateAdded.changeName, {
					date: "2026-12-16",
				}),
			).rejects.toThrow(/Keep existing behavior/);

			await expect(
				archiveChange(ambiguousTarget.root, ambiguousTarget.changeName, {
					date: "2026-12-16",
				}),
			).rejects.toThrow(/duplicate|ambiguous/i);
		} finally {
			await rm(missingRemoved.root, { recursive: true, force: true });
			await rm(duplicateAdded.root, { recursive: true, force: true });
			await rm(ambiguousTarget.root, { recursive: true, force: true });
		}
	});

	test("refuses unchecked tasks unless --allow-unchecked is explicitly passed", async () => {
		const fixture = await createRepoFixture({
			tasks:
				"## 1. Tests\n\n- [x] 1.1 Add unit tests.\n\n## 2. Implementation\n\n- [ ] 2.1 Implement feature.\n",
		});
		try {
			const refused = await runCli([
				"archive",
				fixture.root,
				fixture.changeName,
				"--date",
				"2026-12-16",
			]);
			expect(refused.exitCode).not.toBe(0);
			expect(refused.stderr).toMatch(/unchecked/i);

			const allowed = await runCli([
				"archive",
				fixture.root,
				fixture.changeName,
				"--date",
				"2026-12-16",
				"--allow-unchecked",
			]);
			expect(allowed.exitCode, allowed.stderr).toBe(0);
		} finally {
			await rm(fixture.root, { recursive: true, force: true });
		}
	});

	test("dry-run reports planned fold summary without modifying the filesystem", async () => {
		const fixture = await createRepoFixture();
		try {
			const beforeSpec = await readFile(
				join(fixture.root, "openspec", "specs", "sample", "spec.md"),
				"utf8",
			);
			const result = await archiveChange(fixture.root, fixture.changeName, {
				dryRun: true,
				date: "2026-12-16",
			});
			expect(result.ok).toBe(true);
			expect(result.dryRun).toBe(true);
			expect(result.specs[0]?.added).toEqual(["Add new behavior"]);
			expect(result.specs[0]?.modified).toEqual(["Update existing behavior"]);
			expect(result.specs[0]?.removed).toEqual(["Retire legacy behavior"]);

			const afterSpec = await readFile(
				join(fixture.root, "openspec", "specs", "sample", "spec.md"),
				"utf8",
			);
			expect(afterSpec).toBe(beforeSpec);
			expect(
				await Bun.file(join(fixture.changeDir, "proposal.md")).exists(),
			).toBe(true);
			expect(
				await Bun.file(
					join(
						fixture.root,
						"openspec",
						"changes",
						"archive",
						`2026-12-16-${fixture.changeName}`,
					),
				).exists(),
			).toBe(false);
		} finally {
			await rm(fixture.root, { recursive: true, force: true });
		}
	});

	test("refuses archive destination collisions, incomplete artifacts, invalid change names, and symlinks", async () => {
		const collision = await createRepoFixture();
		const missingDesign = await createRepoFixture({ omitDesign: true });
		const symlinked = await createRepoFixture();
		try {
			await mkdir(
				join(
					collision.root,
					"openspec",
					"changes",
					"archive",
					`2026-12-16-${collision.changeName}`,
				),
				{ recursive: true },
			);
			await expect(
				archiveChange(collision.root, collision.changeName, {
					date: "2026-12-16",
				}),
			).rejects.toThrow(/already exists/i);

			await expect(
				archiveChange(missingDesign.root, missingDesign.changeName, {
					date: "2026-12-16",
				}),
			).rejects.toThrow(/design\.md/i);

			await expect(
				archiveChange(collision.root, "../escape", { date: "2026-12-16" }),
			).rejects.toThrow(/invalid change name/i);

			await symlink(
				join(symlinked.root, "openspec", "specs", "sample", "spec.md"),
				join(symlinked.changeDir, "linked.md"),
			);
			await expect(
				archiveChange(symlinked.root, symlinked.changeName, {
					date: "2026-12-16",
				}),
			).rejects.toThrow(/symlink/i);
		} finally {
			await rm(collision.root, { recursive: true, force: true });
			await rm(missingDesign.root, { recursive: true, force: true });
			await rm(symlinked.root, { recursive: true, force: true });
		}
	});

	test("ignores headings inside fenced code blocks when folding specs", async () => {
		const fixture = await createRepoFixture({
			deltaSpecs: {
				sample: [
					"# Spec Delta",
					"",
					"## ADDED Requirements",
					"",
					"### Requirement: Markdown example support",
					"The system SHALL preserve code blocks:",
					"",
					"```markdown",
					"## MODIFIED Requirements",
					"### Requirement: Not a real heading",
					"```",
					"",
				].join("\n"),
			},
		});
		try {
			const res = await archiveChange(fixture.root, fixture.changeName, {
				date: "2026-12-16",
			});
			expect(res.ok).toBe(true);
			const content = await readFile(
				join(fixture.root, "openspec", "specs", "sample", "spec.md"),
				"utf8",
			);
			expect(content).toContain("### Requirement: Markdown example support");
			expect(content).toContain("### Requirement: Not a real heading");
		} finally {
			await rm(fixture.root, { recursive: true, force: true });
		}
	});

	test("listActiveChanges lists only active changes excluding archive", async () => {
		const fixture = await createRepoFixture({ changeName: "feat-alpha" });
		try {
			await mkdir(join(fixture.root, "openspec", "changes", "archive"), {
				recursive: true,
			});
			await mkdir(join(fixture.root, "openspec", "changes", "feat-beta"), {
				recursive: true,
			});
			expect(await listActiveChanges(fixture.root)).toEqual([
				"feat-alpha",
				"feat-beta",
			]);
		} finally {
			await rm(fixture.root, { recursive: true, force: true });
		}
	});

	test("skills/openspec-archive/SKILL.md uses built-in spec-archive.ts natively", async () => {
		const skill = await readFile(
			join(PACK_ROOT, "skills", "openspec-archive", "SKILL.md"),
			"utf8",
		);
		expect(skill).toContain("scripts/spec-archive.ts");
		expect(skill).not.toContain("Requires openspec CLI.");
		expect(skill).not.toContain("Run `openspec archive");
	});
});
