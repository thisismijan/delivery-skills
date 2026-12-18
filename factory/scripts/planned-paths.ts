import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { z } from "zod";
import { readChangeMeta } from "./change-meta";
import { impactPaths } from "./plan-drift";
import { safeGit } from "./safe-git";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const PLANNED_PATHS_COLLECT_INVOCATION = "scripts/planned-paths.ts collect <repoRoot> <keys-json>";

export interface PlannedPaths {
	// The paths the proposal's Impact section and the recorded affected areas name.
	planned: string[];
	// The tracked files at or under those paths.
	tracked: string[];
}

export function normalizePlannedPath(raw: string): string {
	const trimmed = raw.trim().replace(/\\/g, "/");
	if (trimmed === "") return "";
	const normalized = posix.normalize(trimmed).replace(/\/+$/, "");
	if (normalized === "" || normalized === ".") return "";
	return normalized;
}

export function normalizePlannedPaths(paths: readonly string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const raw of paths) {
		const normalized = normalizePlannedPath(raw);
		if (normalized === "" || seen.has(normalized)) continue;
		seen.add(normalized);
		result.push(normalized);
	}
	return result.sort();
}

function matchOverlappingPath(a: string, b: string): string | null {
	const aLower = a.toLowerCase();
	const bLower = b.toLowerCase();
	if (aLower === bLower) return a < b ? a : b;
	if (aLower.startsWith(`${bLower}/`)) return a;
	if (bLower.startsWith(`${aLower}/`)) return b;
	return null;
}

export function overlappingPaths(
	left: readonly string[],
	right: readonly string[],
): string[] {
	const leftNorm = normalizePlannedPaths(left);
	const rightNorm = normalizePlannedPaths(right);
	if (leftNorm.length === 0 || rightNorm.length === 0) return [];
	const hits = new Set<string>();
	for (const a of leftNorm) {
		for (const b of rightNorm) {
			const hit = matchOverlappingPath(a, b);
			if (hit !== null) hits.add(hit);
		}
	}
	return [...hits].sort();
}

export function pathsOverlap(
	left: readonly string[],
	right: readonly string[],
): boolean {
	return overlappingPaths(left, right).length > 0;
}

export async function plannedPaths(
	repoRoot: string,
	changeDir: string,
): Promise<PlannedPaths> {
	const proposal = join(changeDir, "proposal.md");
	const brief = join(changeDir, "brief.md");
	const planDoc = existsSync(proposal)
		? proposal
		: existsSync(brief)
			? brief
			: null;
	const named = new Set<string>();
	for (const raw of planDoc ? impactPaths(readFileSync(planDoc, "utf8")) : []) {
		const normalized = normalizePlannedPath(raw);
		if (normalized !== "") named.add(normalized);
	}
	try {
		for (const area of (await readChangeMeta(changeDir)).affectedAreas ?? []) {
			const normalized = normalizePlannedPath(area);
			if (normalized !== "") named.add(normalized);
		}
	} catch {
		// A change without metadata is planned by its proposal alone.
	}
	const planned = [...named].sort();
	const tracked =
		planned.length === 0
			? []
			: safeGit(repoRoot, ["ls-files", "-z", "--", ...planned])
					.stdout.split("\0")
					.filter(Boolean)
					.sort();
	return { planned, tracked };
}

export async function collectPlannedPaths(
	repoRoot: string,
	keyToChangeDir: Readonly<Record<string, string>>,
): Promise<Record<string, string[]>> {
	const collected: Record<string, string[]> = {};
	for (const [rawKey, changeDir] of Object.entries(keyToChangeDir)) {
		const key = rawKey.trim();
		if (key === "") continue;
		const { planned } = await plannedPaths(repoRoot, changeDir);
		collected[key] = planned;
	}
	return collected;
}

export async function collectPlannedPathsFromRepo(
	repoRoot: string,
	keys: readonly string[],
): Promise<Record<string, string[]>> {
	const trimmedKeys = keys.map((key) => key.trim()).filter(Boolean);
	const collected: Record<string, Set<string>> = {};
	for (const key of trimmedKeys) {
		collected[key] = new Set<string>();
	}
	const changesRoot = join(repoRoot, "openspec", "changes");
	if (existsSync(changesRoot)) {
		const entries = readdirSync(changesRoot, { withFileTypes: true }).filter(
			(entry) => entry.isDirectory() && entry.name !== "archive",
		);
		for (const entry of entries) {
			const changeDir = join(changesRoot, entry.name);
			let metaKey: string | null = null;
			try {
				metaKey = (await readChangeMeta(changeDir)).workItemKey.trim();
			} catch {
				metaKey = null;
			}
			const slug = entry.name.toLowerCase();
			const matchedKeys = trimmedKeys.filter((key) => {
				if (metaKey !== null) return metaKey === key;
				const lower = key.toLowerCase();
				return slug === lower || slug.startsWith(`${lower}-`);
			});
			if (matchedKeys.length === 0) continue;
			const { planned } = await plannedPaths(repoRoot, changeDir);
			for (const key of matchedKeys) {
				const bucket = collected[key];
				if (!bucket) continue;
				for (const path of planned) bucket.add(path);
			}
		}
	}
	const result: Record<string, string[]> = {};
	for (const key of trimmedKeys) {
		result[key] = [...(collected[key] ?? [])].sort();
	}
	return result;
}

const KeysArray = z.array(z.string().trim().min(1));

if (import.meta.main) {
	const [command, repoRoot, keysJson, extra] = process.argv.slice(2);
	if (
		command !== "collect" ||
		!repoRoot ||
		keysJson === undefined ||
		extra !== undefined
	) {
		console.error(`usage: ${PLANNED_PATHS_COLLECT_INVOCATION}`);
		process.exit(2);
	}
	try {
		const keys = KeysArray.parse(JSON.parse(keysJson));
		const result = await collectPlannedPathsFromRepo(repoRoot, keys);
		console.log(JSON.stringify(result, null, 2));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
