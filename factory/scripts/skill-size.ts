import {
	existsSync,
	readFileSync,
	readdirSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import { parseSkillDescription } from "./skill-metadata";

// Every skill, workflow, subagent prompt, cold-start path, and frontmatter
// description sum adds directly to session token load. Recorded ceilings make
// any growth a deliberate, reviewed choice.
export const PACK_ROOT = join(import.meta.dir, "..", "..");
export const SKILL_SIZE_CEILINGS_PATH = join(
	import.meta.dir,
	"..",
	"skill-size-ceilings.json",
);

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const SKILL_SIZE_CHECK_INVOCATION = "scripts/skill-size.ts check";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const SKILL_SIZE_RAISE_INVOCATION = "scripts/skill-size.ts raise <target>";

export const FRONTMATTER_DESCRIPTIONS_KEY = "frontmatter:descriptions";

export const COLD_START_PATHS: Readonly<Record<string, readonly string[]>> = {
	"cold-start:single-step": [
		"skills/delivery/SDLC-CONSTITUTION.md",
		"factory/RUNTIME.md",
		"skills/delivery/SKILL.md",
		"skills/delivery/workflows/delivery-ledger.md",
		"skills/delivery/reference/next-step-table.md",
	],
	"cold-start:auto": [
		"skills/delivery/SDLC-CONSTITUTION.md",
		"factory/RUNTIME.md",
		"skills/delivery/SKILL.md",
		"skills/delivery/workflows/delivery-ledger.md",
		"skills/delivery/reference/next-step-table.md",
		"skills/delivery/workflows/auto.md",
	],
	"cold-start:draft": [
		"skills/delivery/SDLC-CONSTITUTION.md",
		"factory/RUNTIME.md",
		"skills/draft/SKILL.md",
	],
	"cold-start:execute": [
		"skills/delivery/SDLC-CONSTITUTION.md",
		"factory/RUNTIME.md",
		"skills/execute/SKILL.md",
	],
	"cold-start:review": [
		"skills/delivery/SDLC-CONSTITUTION.md",
		"factory/RUNTIME.md",
		"skills/delivery/workflows/mr-review-to-ready.md",
		"skills/code-review-max/SKILL.md",
		"skills/mr-review/SKILL.md",
	],
};

export type SkillSizes = Record<string, number>;
export type PackLayout = {
	skillsDir: string;
	factoryDir: string;
	ceilingsPath: string;
};

function toPosix(path: string): string {
	return path.split(sep).join("/");
}

export function resolveLayout(packRoot = PACK_ROOT): PackLayout {
	const checkoutSkills = join(packRoot, "skills");
	const checkoutFactory = join(packRoot, "factory");
	if (existsSync(checkoutSkills) && existsSync(checkoutFactory)) {
		return {
			skillsDir: checkoutSkills,
			factoryDir: checkoutFactory,
			ceilingsPath: join(checkoutFactory, "skill-size-ceilings.json"),
		};
	}
	const installedFactory = join(packRoot, "_factory");
	if (existsSync(installedFactory)) {
		return {
			skillsDir: packRoot,
			factoryDir: installedFactory,
			ceilingsPath: join(installedFactory, "skill-size-ceilings.json"),
		};
	}
	return {
		skillsDir: checkoutSkills,
		factoryDir: checkoutFactory,
		ceilingsPath: join(checkoutFactory, "skill-size-ceilings.json"),
	};
}

function resolveCanonicalPath(
	canonicalPath: string,
	layout: PackLayout,
): string {
	if (canonicalPath.startsWith("skills/")) {
		return join(layout.skillsDir, canonicalPath.slice("skills/".length));
	}
	if (canonicalPath.startsWith("factory/")) {
		return join(layout.factoryDir, canonicalPath.slice("factory/".length));
	}
	throw new Error(`Unsupported canonical path: ${canonicalPath}`);
}

const PRESERVED_STATE_DIRS = new Set(["runs", "candidates", "versions"]);

function managedTopLevelEntries(root: string): Set<string> | null {
	const manifest = join(root, ".delivery-managed");
	if (!existsSync(manifest)) return null;
	const names = readFileSync(manifest, "utf8")
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	return new Set(names);
}

function walkSkillFiles(
	dir: string,
	allowedEntries: Set<string> | null,
): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(dir)) {
		if (
			entry === "_factory" ||
			entry.startsWith(".") ||
			PRESERVED_STATE_DIRS.has(entry)
		) {
			continue;
		}
		if (allowedEntries !== null && !allowedEntries.has(entry)) continue;
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) {
			files.push(...walkSkillFiles(full, null));
		} else if (entry === "SKILL.md") {
			files.push(full);
		}
	}
	return files;
}

export function skillFiles(root = resolveLayout().skillsDir): string[] {
	return walkSkillFiles(root, managedTopLevelEntries(root)).sort();
}

export function workflowFiles(
	root = join(resolveLayout().skillsDir, "delivery", "workflows"),
): string[] {
	if (!existsSync(root)) return [];
	return readdirSync(root)
		.filter((entry) => entry.endsWith(".md"))
		.map((entry) => join(root, entry))
		.filter((full) => statSync(full).isFile())
		.sort();
}

export function agentFiles(
	root = join(resolveLayout().factoryDir, "agents"),
): string[] {
	if (!existsSync(root)) return [];
	return readdirSync(root)
		.filter((entry) => entry.endsWith(".md"))
		.map((entry) => join(root, entry))
		.filter((full) => statSync(full).isFile())
		.sort();
}

export function frontmatterDescriptionBytes(packRoot = PACK_ROOT): number {
	const layout = resolveLayout(packRoot);
	let total = 0;
	for (const path of skillFiles(layout.skillsDir)) {
		const description = parseSkillDescription(readFileSync(path, "utf8")) ?? "";
		total += Buffer.byteLength(description, "utf8");
	}
	return total;
}

export function currentColdStartSizes(packRoot = PACK_ROOT): SkillSizes {
	const layout = resolveLayout(packRoot);
	const budgets: SkillSizes = {};
	for (const [budgetKey, paths] of Object.entries(COLD_START_PATHS)) {
		let sum = 0;
		for (const canonicalPath of paths) {
			const full = resolveCanonicalPath(canonicalPath, layout);
			if (!existsSync(full)) {
				throw new Error(
					`${budgetKey} is missing required file ${canonicalPath} (${full}).`,
				);
			}
			sum += statSync(full).size;
		}
		budgets[budgetKey] = sum;
	}
	return budgets;
}

export function currentSizes(packRoot = PACK_ROOT): SkillSizes {
	const layout = resolveLayout(packRoot);
	const entries: [string, number][] = [];
	for (const path of skillFiles(layout.skillsDir)) {
		entries.push([
			`skills/${toPosix(relative(layout.skillsDir, path))}`,
			statSync(path).size,
		]);
	}
	for (const path of workflowFiles(
		join(layout.skillsDir, "delivery", "workflows"),
	)) {
		entries.push([
			`skills/${toPosix(relative(layout.skillsDir, path))}`,
			statSync(path).size,
		]);
	}
	for (const path of agentFiles(join(layout.factoryDir, "agents"))) {
		entries.push([
			`factory/${toPosix(relative(layout.factoryDir, path))}`,
			statSync(path).size,
		]);
	}
	for (const [key, bytes] of Object.entries(currentColdStartSizes(packRoot))) {
		entries.push([key, bytes]);
	}
	entries.push([
		FRONTMATTER_DESCRIPTIONS_KEY,
		frontmatterDescriptionBytes(packRoot),
	]);
	entries.sort(([a], [b]) => a.localeCompare(b));
	return Object.fromEntries(entries);
}

export function skillSizeIssues(
	ceilings: SkillSizes,
	sizes: SkillSizes,
): string[] {
	const issues: string[] = [];
	for (const [path, size] of Object.entries(sizes)) {
		const ceiling = ceilings[path];
		if (ceiling === undefined) {
			issues.push(
				`${path} has no recorded size ceiling. Record one with ${SKILL_SIZE_RAISE_INVOCATION}.`,
			);
		} else if (size > ceiling) {
			issues.push(
				`${path} is ${size} bytes, over its ceiling of ${ceiling}. Slim it, or raise the ceiling deliberately with ${SKILL_SIZE_RAISE_INVOCATION}.`,
			);
		}
	}
	for (const path of Object.keys(ceilings)) {
		if (!(path in sizes)) {
			issues.push(`${path} has a ceiling but no such tracked target exists.`);
		}
	}
	return issues;
}

export function readCeilings(path = SKILL_SIZE_CEILINGS_PATH): SkillSizes {
	return JSON.parse(readFileSync(path, "utf8")) as SkillSizes;
}

export function runSkillSizeCli(
	args: string[],
	options?: { packRoot?: string; ceilingsPath?: string },
): { exitCode: number; stdout: string; stderr: string } {
	const packRoot = options?.packRoot ?? PACK_ROOT;
	const ceilingsPath =
		options?.ceilingsPath ?? resolveLayout(packRoot).ceilingsPath;
	const [command, target] = args;
	if (command === "check" && args.length === 1) {
		try {
			const issues = skillSizeIssues(
				readCeilings(ceilingsPath),
				currentSizes(packRoot),
			);
			return {
				exitCode: issues.length > 0 ? 1 : 0,
				stdout: "",
				stderr: issues.length > 0 ? `${issues.join("\n")}\n` : "",
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { exitCode: 1, stdout: "", stderr: `${message}\n` };
		}
	}
	if (command === "raise" && target && args.length === 2) {
		try {
			const sizes = currentSizes(packRoot);
			if (!(target in sizes)) {
				return {
					exitCode: 1,
					stdout: "",
					stderr: `${target} is not a tracked file or budget in this pack.\n`,
				};
			}
			const ceilings = {
				...readCeilings(ceilingsPath),
				[target]: sizes[target] as number,
			};
			const sorted = Object.fromEntries(
				Object.entries(ceilings).sort(([a], [b]) => a.localeCompare(b)),
			);
			writeFileSync(ceilingsPath, `${JSON.stringify(sorted, null, "\t")}\n`);
			return {
				exitCode: 0,
				stdout: `${JSON.stringify({ [target]: sizes[target] })}\n`,
				stderr: "",
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { exitCode: 1, stdout: "", stderr: `${message}\n` };
		}
	}
	return {
		exitCode: 2,
		stdout: "",
		stderr: `usage: ${SKILL_SIZE_CHECK_INVOCATION}\n       ${SKILL_SIZE_RAISE_INVOCATION}\n`,
	};
}

if (import.meta.main) {
	const result = runSkillSizeCli(process.argv.slice(2));
	if (result.stdout) process.stdout.write(result.stdout);
	if (result.stderr) process.stderr.write(result.stderr);
	process.exit(result.exitCode);
}
