import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
	BAR_KINDS,
	type BarHit,
	type BarKind,
	gitDiff,
	scanDiff,
} from "./diff-scan";
import { NON_CODE_PREFIXES } from "./review-fanout";
import { safeGit } from "./safe-git";

export const BAR_GUARD_INVOCATION =
	"scripts/bar-guard.ts <repoRoot> <changeDir> <base> <head> [--out <report.json>]";

const VALID_KINDS = new Set<string>(BAR_KINDS);

export interface BarExemption {
	kind: BarKind;
	path: string;
	reason: string;
}

export interface MatchedBarExemption {
	hit: BarHit;
	exemption: BarExemption;
}

export interface BarGuardReport {
	ok: boolean;
	base: string;
	head: string;
	specBaseline: string;
	hits: BarHit[];
	undeclared: BarHit[];
	matchedExemptions: MatchedBarExemption[];
	rejectedExemptions: BarExemption[];
	remedy?: string;
}

function toPosix(path: string): string {
	return path.split(sep).join("/");
}

function isValidRelativePath(path: string): boolean {
	if (!path || path.startsWith("/") || path.includes("\\")) return false;
	if (path.includes("`")) return false;
	const segments = path.split("/");
	return segments.every((segment) => segment !== "" && segment !== "..");
}

function normalizeExemptionPath(raw: string): string {
	const cleaned = raw.startsWith("./") ? raw.slice(2) : raw;
	if (!isValidRelativePath(cleaned)) {
		throw new Error(`malformed bar exemption: invalid path "${raw}"`);
	}
	return cleaned;
}

export function parseBarExemptions(markdown: string): BarExemption[] {
	const lines = markdown.split(/\r?\n/);
	const headings: number[] = [];
	for (const [index, line] of lines.entries()) {
		if (/^###\s+Bar exemptions\s*$/i.test(line)) headings.push(index);
	}
	if (headings.length === 0) return [];
	if (headings.length > 1) {
		throw new Error(
			"malformed bar exemptions: multiple ### Bar exemptions sections",
		);
	}
	const start = headings[0] as number;
	const rest = lines.slice(start + 1);
	const end = rest.findIndex((line) => /^#{1,6}\s/.test(line));
	const body = end < 0 ? rest : rest.slice(0, end);

	const exemptions: BarExemption[] = [];
	const seen = new Set<string>();
	for (const [offset, rawLine] of body.entries()) {
		const lineNumber = start + offset + 2;
		if (rawLine.trim() === "") continue;
		const match = rawLine.match(/^-\s+([a-z-]+)\s+([^\s:]+):\s*(.*)$/);
		if (!match) {
			throw new Error(
				`malformed bar exemption on line ${lineNumber}: expected "- <kind> <path>: <non-empty reason>"`,
			);
		}
		const [, rawKind, rawPath, rawReason] = match;
		if (!rawKind || !VALID_KINDS.has(rawKind)) {
			throw new Error(
				`malformed bar exemption on line ${lineNumber}: unknown kind "${rawKind ?? ""}" (expected one of ${BAR_KINDS.join(", ")})`,
			);
		}
		const path = normalizeExemptionPath(rawPath ?? "");
		const reason = (rawReason ?? "").trim();
		if (reason.length === 0) {
			throw new Error(
				`malformed bar exemption on line ${lineNumber}: empty reason for ${rawKind} ${path}`,
			);
		}
		const key = `${rawKind}\0${path}`;
		if (seen.has(key)) continue;
		seen.add(key);
		exemptions.push({ kind: rawKind as BarKind, path, reason });
	}
	return exemptions;
}

function assertValidRef(label: string, ref: string): void {
	if (!ref || ref.startsWith("-")) {
		throw new Error(`invalid ${label} revision: "${ref}"`);
	}
}

function canonicalDir(path: string): string {
	const resolved = resolve(path);
	return existsSync(resolved) ? realpathSync(resolved) : resolved;
}

function resolveDesignPaths(
	repoRoot: string,
	changeDir: string,
): { repoAbs: string; designAbs: string; relDesignPath: string } {
	const repoAbs = canonicalDir(repoRoot);
	const changeAbs = isAbsolute(changeDir)
		? canonicalDir(changeDir)
		: canonicalDir(join(repoAbs, changeDir));
	const designAbs = join(changeAbs, "design.md");
	const relDesignPath = toPosix(relative(repoAbs, designAbs));
	if (
		relDesignPath === "" ||
		relDesignPath.startsWith("..") ||
		isAbsolute(relDesignPath)
	) {
		throw new Error(
			`change directory "${changeDir}" is outside repository root "${repoRoot}"`,
		);
	}
	return { repoAbs, designAbs, relDesignPath };
}

function gitFileExistsAt(
	repoAbs: string,
	rev: string,
	relPath: string,
): boolean {
	const check = safeGit(repoAbs, ["cat-file", "-e", `${rev}:${relPath}`]);
	return check.code === 0;
}

function gitReadFileAt(
	repoAbs: string,
	rev: string,
	relPath: string,
): string | null {
	if (!gitFileExistsAt(repoAbs, rev, relPath)) return null;
	const show = safeGit(repoAbs, ["show", `${rev}:${relPath}`]);
	if (show.code !== 0) {
		throw new Error(
			`failed to read ${relPath} at ${rev}: ${show.stderr.trim() || "git show failed"}`,
		);
	}
	return show.stdout;
}

function commitTouchesCode(repoAbs: string, commit: string): boolean {
	const tree = safeGit(repoAbs, [
		"-c",
		"core.quotepath=false",
		"diff-tree",
		"--no-commit-id",
		"--name-only",
		"-r",
		"-z",
		"-m",
		"--first-parent",
		commit,
	]);
	if (tree.code !== 0) {
		throw new Error(
			`failed to inspect commit ${commit}: ${tree.stderr.trim() || "git diff-tree failed"}`,
		);
	}
	const paths = tree.stdout.split("\0").filter(Boolean);
	return paths.some(
		(path) => !NON_CODE_PREFIXES.some((prefix) => path.startsWith(prefix)),
	);
}

// Resolve the last spec-only commit before implementation began so an
// implementer cannot edit design.md during build to self-exempt a lowered bar.
function findSpecBaselineCommit(
	repoAbs: string,
	mergeBase: string,
	head: string,
	relDesignPath: string,
): string {
	if (gitFileExistsAt(repoAbs, mergeBase, relDesignPath)) {
		return mergeBase;
	}
	const revList = safeGit(repoAbs, [
		"rev-list",
		"--reverse",
		"--first-parent",
		`${mergeBase}..${head}`,
	]);
	if (revList.code !== 0) {
		throw new Error(
			`failed to list commits in ${mergeBase}..${head}: ${revList.stderr.trim() || "git rev-list failed"}`,
		);
	}
	const commits = revList.stdout
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	let baseline = mergeBase;
	for (const commit of commits) {
		if (commitTouchesCode(repoAbs, commit)) break;
		baseline = commit;
	}
	return baseline;
}

function exemptionKey(ex: Pick<BarExemption, "kind" | "path">): string {
	return `${ex.kind}\0${ex.path}`;
}

export async function checkBarGuard(options: {
	repoRoot: string;
	changeDir?: string;
	noExemptions?: boolean;
	base: string;
	head: string;
}): Promise<BarGuardReport> {
	assertValidRef("base", options.base);
	assertValidRef("head", options.head);
	const repoAbs = canonicalDir(options.repoRoot);

	const mergeBaseRun = safeGit(repoAbs, [
		"merge-base",
		options.base,
		options.head,
	]);
	if (mergeBaseRun.code !== 0 || !mergeBaseRun.stdout.trim()) {
		throw new Error(
			`failed to resolve merge-base for ${options.base}..${options.head}: ${mergeBaseRun.stderr.trim() || "unknown revision"}`,
		);
	}
	const mergeBase = mergeBaseRun.stdout.trim();

	let specBaseline = mergeBase;
	let baselineExemptions: BarExemption[] = [];
	let currentExemptions: BarExemption[] = [];

	if (!options.noExemptions) {
		if (!options.changeDir) {
			throw new Error("missing changeDir (or pass --no-exemptions)");
		}
		const { designAbs, relDesignPath } = resolveDesignPaths(
			options.repoRoot,
			options.changeDir,
		);

		let currentDesign: string;
		if (options.head === "HEAD") {
			if (!existsSync(designAbs)) {
				throw new Error(`missing design.md at ${designAbs}`);
			}
			currentDesign = readFileSync(designAbs, "utf8");
		} else {
			const fromGit = gitReadFileAt(repoAbs, options.head, relDesignPath);
			if (fromGit !== null) {
				currentDesign = fromGit;
			} else if (existsSync(designAbs)) {
				currentDesign = readFileSync(designAbs, "utf8");
			} else {
				throw new Error(
					`missing design.md at ${options.head}:${relDesignPath} or ${designAbs}`,
				);
			}
		}

		specBaseline = findSpecBaselineCommit(
			repoAbs,
			mergeBase,
			options.head,
			relDesignPath,
		);
		const baselineDesign =
			gitReadFileAt(repoAbs, specBaseline, relDesignPath) ?? "";

		baselineExemptions = parseBarExemptions(baselineDesign);
		currentExemptions = parseBarExemptions(currentDesign);
	}

	const baselineByKey = new Map(
		baselineExemptions.map((ex) => [exemptionKey(ex), ex]),
	);
	const approvedByKey = new Map<string, BarExemption>();
	const rejectedExemptions: BarExemption[] = [];

	for (const ex of currentExemptions) {
		const key = exemptionKey(ex);
		const baselineMatch = baselineByKey.get(key);
		if (baselineMatch) {
			approvedByKey.set(key, baselineMatch);
		} else {
			rejectedExemptions.push(ex);
		}
	}

	const diff = await gitDiff(options.base, options.head, repoAbs);
	const scan = scanDiff(diff);
	const hits = scan.loweredBar;

	const undeclared: BarHit[] = [];
	const matchedExemptions: MatchedBarExemption[] = [];
	for (const hit of hits) {
		const approved = approvedByKey.get(exemptionKey(hit));
		if (approved) {
			matchedExemptions.push({ hit, exemption: approved });
		} else {
			undeclared.push(hit);
		}
	}

	const ok = undeclared.length === 0 && rejectedExemptions.length === 0;
	const remedyParts: string[] = [];
	if (undeclared.length > 0) {
		remedyParts.push(
			"Restore weakened tests, removed assertions, lowered thresholds, suppressions, or stubs; reshape or structurally encode each flagged comment smell (type, runtime check, test, or lint rule) and keep only a one-line pointer for an external constraint; never add ### Bar exemptions to design.md during build.",
		);
	}
	if (rejectedExemptions.length > 0) {
		remedyParts.push(
			"Remove newly added ### Bar exemptions entries from design.md (exemptions must exist in the approved spec commit before implementation begins, or escalate to an operator).",
		);
	}

	return {
		ok,
		base: options.base,
		head: options.head,
		specBaseline,
		hits,
		undeclared,
		matchedExemptions,
		rejectedExemptions,
		...(remedyParts.length > 0 ? { remedy: remedyParts.join(" ") } : {}),
	};
}

function writeReportAtomic(outPath: string, report: BarGuardReport): void {
	const full = resolve(outPath);
	mkdirSync(dirname(full), { recursive: true });
	const tmp = `${full}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(report, null, 2)}\n`);
	renameSync(tmp, full);
}

function parseCliArgs(args: string[]): {
	repoRoot: string;
	changeDir?: string;
	noExemptions?: boolean;
	base: string;
	head: string;
	outPath?: string;
} | null {
	const positional: string[] = [];
	let outPath: string | undefined;
	let noExemptions = false;
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as string;
		if (arg === "--out") {
			const next = args[i + 1];
			if (!next || next.startsWith("-")) return null;
			outPath = next;
			i += 1;
			continue;
		}
		if (arg === "--no-exemptions") {
			noExemptions = true;
			continue;
		}
		if (arg.startsWith("-")) return null;
		positional.push(arg);
	}
	if (noExemptions) {
		if (positional.length !== 3) return null;
		const [repoRoot, base, head] = positional as [string, string, string];
		return { repoRoot, noExemptions: true, base, head, outPath };
	}
	if (positional.length !== 4) return null;
	const [repoRoot, changeDir, base, head] = positional as [
		string,
		string,
		string,
		string,
	];
	return { repoRoot, changeDir, base, head, outPath };
}

if (import.meta.main) {
	const parsed = parseCliArgs(process.argv.slice(2));
	if (!parsed) {
		console.error(`usage: ${BAR_GUARD_INVOCATION}`);
		process.exit(2);
	}
	try {
		const report = await checkBarGuard({
			repoRoot: parsed.repoRoot,
			changeDir: parsed.changeDir,
			noExemptions: parsed.noExemptions,
			base: parsed.base,
			head: parsed.head,
		});
		if (parsed.outPath) {
			writeReportAtomic(parsed.outPath, report);
			console.log(
				JSON.stringify(
					{
						ok: report.ok,
						reportPath: parsed.outPath,
						undeclaredCount: report.undeclared.length,
						matchedExemptionsCount: report.matchedExemptions.length,
						rejectedExemptionsCount: report.rejectedExemptions.length,
						undeclared: report.undeclared,
						rejectedExemptions: report.rejectedExemptions,
						...(report.remedy ? { remedy: report.remedy } : {}),
					},
					null,
					2,
				),
			);
		} else {
			console.log(JSON.stringify(report, null, 2));
		}
		process.exit(report.ok ? 0 : 3);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
