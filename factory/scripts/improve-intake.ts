import { createHash } from "node:crypto";
import {
	cp,
	mkdir,
	readFile,
	readdir,
	stat,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { improvementPaths, resolveStateRoot } from "./improvement-state";
import {
	type Papercut,
	type PapercutGroup,
	groupPapercuts,
	listPapercuts,
} from "./papercut";

export const PAPERCUT_SEED_THRESHOLD = 2;

export interface PapercutSeed extends PapercutGroup {
	reason: string;
}

export interface AblationRemoval {
	path: string;
	section?: string;
	note?: string;
}

export interface AblationPlan {
	treePath: string;
	removals: AblationRemoval[];
}

export async function collectPapercuts(stateRoot: string): Promise<Papercut[]> {
	let runs: string[];
	try {
		runs = (await readdir(join(stateRoot, "runs"), { withFileTypes: true }))
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.sort();
	} catch (error) {
		if (
			error instanceof Error &&
			"code" in error &&
			(error.code === "ENOENT" || error.code === "ENOTDIR")
		) {
			return [];
		}
		throw error;
	}
	const perRun = await Promise.all(
		runs.map((run) => listPapercuts(stateRoot, run)),
	);
	return perRun.flat();
}

export function selectPapercutSeeds(
	reports: readonly Papercut[],
	threshold = PAPERCUT_SEED_THRESHOLD,
): PapercutSeed[] {
	return groupPapercuts(reports).flatMap((group) => {
		if (group.severities.bug > 0) {
			return [{ ...group, reason: "a bug-severity papercut" }];
		}
		if (group.count >= threshold) {
			return [
				{
					...group,
					reason: `${group.count} papercuts, threshold ${threshold}`,
				},
			];
		}
		return [];
	});
}

async function managedFiles(skillDir: string): Promise<string[]> {
	const out: string[] = ["SKILL.md"];
	for (const folder of ["workflows", "checks"]) {
		const walk = async (rel: string): Promise<void> => {
			let entries: string[];
			try {
				entries = (await readdir(join(skillDir, rel))).sort();
			} catch (error) {
				if (
					error instanceof Error &&
					"code" in error &&
					error.code === "ENOENT"
				) {
					return;
				}
				throw error;
			}
			for (const name of entries) {
				const relPath = `${rel}/${name}`;
				if ((await stat(join(skillDir, relPath))).isDirectory()) {
					await walk(relPath);
				} else out.push(relPath);
			}
		};
		await walk(folder);
	}
	return out.sort();
}

export async function managedTreeHash(skillDir: string): Promise<string> {
	const hash = createHash("sha256");
	for (const rel of await managedFiles(skillDir)) {
		hash.update(`${rel}\0`);
		hash.update(await readFile(join(skillDir, rel)));
		hash.update("\0");
	}
	return hash.digest("hex");
}

async function freeCandidateId(
	candidatesDir: string,
	base: string,
): Promise<string> {
	let existing: string[] = [];
	try {
		existing = await readdir(candidatesDir);
	} catch {}
	let id = base;
	for (let n = 2; existing.includes(id); n += 1) id = `${base}-${n}`;
	return id;
}

export interface PrepareCandidateInput {
	skillDir: string;
	classSlug: string;
	papercutIds: string[];
	ablation?: AblationPlan;
	now?: Date;
}

export function renderManifest(input: {
	id: string;
	createdAt: string;
	baselineHash: string;
	papercutIds: string[];
	ablation?: AblationPlan;
}): string {
	const lines = [
		`# Candidate ${input.id}`,
		"",
		`- Created: ${input.createdAt}`,
		`- Baseline hash: ${input.baselineHash}`,
		`- Source papercuts: ${input.papercutIds.length > 0 ? input.papercutIds.join(", ") : "none"}`,
		"- Status: awaiting-approval",
	];
	if (input.ablation) {
		lines.push(
			"",
			"## Ablation",
			"",
			`- Ablation tree: ${input.ablation.treePath}`,
			"- Removed or shortened:",
			...input.ablation.removals.map(
				(r) =>
					`  - ${r.path}${r.section ? ` (${r.section})` : ""}${r.note ? `: ${r.note}` : ""}`,
			),
		);
	}
	return `${lines.join("\n")}\n`;
}

export async function prepareCandidate(
	stateRoot: string,
	input: PrepareCandidateInput,
): Promise<{ id: string; dir: string; manifestPath: string }> {
	if (input.ablation && input.ablation.removals.length === 0) {
		throw new Error(
			"an ablation must name at least one removed section or file",
		);
	}
	const now = input.now ?? new Date();
	const { candidates } = improvementPaths(stateRoot);
	const stamp = now.toISOString().slice(0, 10).replace(/-/g, "");
	const id = await freeCandidateId(
		candidates,
		`improve-${stamp}-${input.classSlug}`,
	);
	const dir = join(candidates, id);
	const baselineHash = await managedTreeHash(input.skillDir);
	await mkdir(dir, { recursive: true });
	for (const rel of await managedFiles(input.skillDir)) {
		await mkdir(join(dir, "skill", rel, ".."), { recursive: true });
		await cp(join(input.skillDir, rel), join(dir, "skill", rel));
	}
	const manifestPath = join(dir, "manifest.md");
	await writeFile(
		manifestPath,
		renderManifest({
			id,
			createdAt: now.toISOString(),
			baselineHash,
			papercutIds: input.papercutIds,
			ablation: input.ablation,
		}),
		{ flag: "wx" },
	);
	return { id, dir, manifestPath };
}

if (import.meta.main) {
	const [command, repoRoot] = process.argv.slice(2);
	if (command !== "seeds" || !repoRoot) {
		console.error("usage: improve-intake.ts seeds <repo-root> [threshold]");
		process.exit(2);
	}
	try {
		const threshold = Number(process.argv[4] ?? PAPERCUT_SEED_THRESHOLD);
		const stateRoot = resolveStateRoot(process.env, repoRoot);
		const seeds = selectPapercutSeeds(
			await collectPapercuts(stateRoot),
			Number.isFinite(threshold) && threshold > 0
				? threshold
				: PAPERCUT_SEED_THRESHOLD,
		);
		console.log(JSON.stringify(seeds));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
