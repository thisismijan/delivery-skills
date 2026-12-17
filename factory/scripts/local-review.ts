import { createHash } from "node:crypto";
import {
	closeSync,
	existsSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	readlinkSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { helpText, isHelpRequest } from "./cli-help";
import { parseUnifiedDiff } from "./diff-scan";
import { NON_CODE_PREFIXES } from "./review-fanout";
import { safeGit } from "./safe-git";

export const LOCAL_MARKER =
	/^<!-- code-review-max:local=([a-z0-9-]+) digest=([0-9a-f]{64}) -->$/i;

export const DEFAULT_MAX_UNTRACKED_FILE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_PATCH_BYTES = 10 * 1024 * 1024;

const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288f11710b6";
const FULL_SHA = /^[0-9a-f]{40}$/;
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._/@~^+-]*$/;
const BINARY_SNIFF_BYTES = 8192;

export interface LocalReviewSnapshot {
	mode: "local" | "range";
	empty: boolean;
	repoRoot: string;
	slug: string;
	digest: string;
	baseSha: string | null;
	headSha: string | null;
	range?: string;
	paths: string[];
	binary: string[];
	excluded: string[];
	dir: string | null;
	patchPath: string | null;
	snapshotPath: string | null;
	marker: string;
}

export interface SnapshotOptions {
	repoRoot: string;
	mode: "local" | "range";
	range?: string;
	maxUntrackedFileBytes?: number;
	maxPatchBytes?: number;
}

export function formatLocalMarker(slug: string, digest: string): string {
	return `<!-- code-review-max:local=${slug} digest=${digest} -->`;
}

export function validateGitRef(ref: string): string {
	if (!ref || ref.trim() !== ref) {
		throw new Error(`invalid git ref: ${JSON.stringify(ref)}`);
	}
	if (ref.startsWith("-") || ref.startsWith(".")) {
		throw new Error(`refusing option-like or dot-prefixed ref: ${ref}`);
	}
	if (
		!SAFE_REF.test(ref) ||
		ref.includes("..") ||
		ref.includes("@{") ||
		ref.endsWith(".")
	) {
		throw new Error(`invalid characters in git ref: ${ref}`);
	}
	return ref;
}

export function parseRangeSpec(range: string): { base: string; head: string } {
	if (!range || range.includes("...")) {
		throw new Error(`range must use <base>..<head> syntax: ${range}`);
	}
	const parts = range.split("..");
	if (parts.length !== 2 || !parts[0] || !parts[1]) {
		throw new Error(`range must use <base>..<head> syntax: ${range}`);
	}
	return {
		base: validateGitRef(parts[0]),
		head: validateGitRef(parts[1]),
	};
}

function sha256(content: string | Buffer): string {
	return createHash("sha256").update(content).digest("hex");
}

function assertGitRepo(repoRoot: string): void {
	if (!existsSync(repoRoot)) {
		throw new Error(`repository path does not exist: ${repoRoot}`);
	}
	const check = safeGit(repoRoot, ["rev-parse", "--is-inside-work-tree"]);
	if (check.code !== 0 || check.stdout.trim() !== "true") {
		throw new Error(
			`not a git repository: ${repoRoot}${check.stderr.trim() ? ` (${check.stderr.trim()})` : ""}`,
		);
	}
}

function resolveCommitSha(repoRoot: string, ref: string): string {
	const validRef = validateGitRef(ref);
	const run = safeGit(repoRoot, [
		"rev-parse",
		"--verify",
		"--end-of-options",
		`${validRef}^{commit}`,
	]);
	const sha = run.stdout.trim().toLowerCase();
	if (run.code !== 0 || !FULL_SHA.test(sha)) {
		throw new Error(
			`could not resolve commit ref '${validRef}'${run.stderr.trim() ? `: ${run.stderr.trim()}` : ""}`,
		);
	}
	return sha;
}

function formatDiffPath(prefix: "a/" | "b/", relPath: string): string {
	const full = `${prefix}${relPath}`;
	if (/["\\\t]/.test(relPath) || relPath.includes(" b/")) {
		const escaped = full
			.replace(/\\/g, "\\\\")
			.replace(/"/g, '\\"')
			.replace(/\t/g, "\\t");
		return `"${escaped}"`;
	}
	return full;
}

function isBinaryHead(fullPath: string, size: number): boolean {
	if (size === 0) return false;
	const length = Math.min(size, BINARY_SNIFF_BYTES);
	const buf = Buffer.alloc(length);
	const fd = openSync(fullPath, "r");
	try {
		const read = readSync(fd, buf, 0, length, 0);
		return buf.subarray(0, read).includes(0);
	} finally {
		closeSync(fd);
	}
}

function formatAddedTextDiff(
	relPath: string,
	text: string,
	mode = "100644",
): string {
	const aPath = formatDiffPath("a/", relPath);
	const bPath = formatDiffPath("b/", relPath);
	if (text.length === 0) {
		return [
			`diff --git ${aPath} ${bPath}`,
			`new file mode ${mode}`,
			"index 0000000..e69de29",
			"",
		].join("\n");
	}
	const endsWithNewline = text.endsWith("\n");
	const body = endsWithNewline ? text.slice(0, -1) : text;
	const lines = body.split("\n");
	return [
		`diff --git ${aPath} ${bPath}`,
		`new file mode ${mode}`,
		"index 0000000..0000000",
		"--- /dev/null",
		`+++ ${bPath}`,
		`@@ -0,0 +1,${lines.length} @@`,
		...lines.map((line) => `+${line}`),
		...(endsWithNewline ? [] : ["\\ No newline at end of file"]),
		"",
	].join("\n");
}

function formatAddedBinaryDiff(relPath: string): string {
	const aPath = formatDiffPath("a/", relPath);
	const bPath = formatDiffPath("b/", relPath);
	return [
		`diff --git ${aPath} ${bPath}`,
		"new file mode 100644",
		`Binary files /dev/null and ${bPath} differ`,
		"",
	].join("\n");
}

function untrackedDiffs(
	repoRoot: string,
	maxUntrackedFileBytes: number,
): string[] {
	const listed = safeGit(repoRoot, [
		"-c",
		"core.quotepath=false",
		"ls-files",
		"--others",
		"--exclude-standard",
		"-z",
	]);
	if (listed.code !== 0) {
		throw new Error(
			listed.stderr.trim() ||
				"git ls-files failed while listing untracked files",
		);
	}
	const relPaths = listed.stdout
		.split("\0")
		.filter((entry) => entry.length > 0 && !entry.startsWith(".review/"))
		.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));

	const chunks: string[] = [];
	for (const relPath of relPaths) {
		if (/[\n\r]/.test(relPath)) {
			throw new Error(
				`the untracked path ${JSON.stringify(relPath)} holds a line break and cannot be snapshotted`,
			);
		}
		const fullPath = join(repoRoot, relPath);
		const stat = lstatSync(fullPath);
		if (stat.isSymbolicLink()) {
			const target = readlinkSync(fullPath);
			chunks.push(formatAddedTextDiff(relPath, target, "120000"));
			continue;
		}
		if (!stat.isFile()) continue;

		if (isBinaryHead(fullPath, stat.size)) {
			chunks.push(formatAddedBinaryDiff(relPath));
			continue;
		}
		if (stat.size > maxUntrackedFileBytes) {
			throw new Error(
				`untracked file ${relPath} exceeds size limit (${stat.size} > ${maxUntrackedFileBytes} bytes)`,
			);
		}
		const raw = readFileSync(fullPath);
		if (raw.includes(0)) {
			chunks.push(formatAddedBinaryDiff(relPath));
			continue;
		}
		chunks.push(formatAddedTextDiff(relPath, raw.toString("utf8")));
	}
	return chunks;
}

function classifyPatch(patch: string): {
	paths: string[];
	binary: string[];
	excluded: string[];
} {
	const files = parseUnifiedDiff(patch);
	const paths: string[] = [];
	const binary: string[] = [];
	const excluded: string[] = [];
	const seen = new Set<string>();
	for (const file of files) {
		if (seen.has(file.path)) continue;
		seen.add(file.path);
		if (NON_CODE_PREFIXES.some((prefix) => file.path.startsWith(prefix))) {
			excluded.push(file.path);
			continue;
		}
		if (/[\n\r]/.test(file.path)) {
			throw new Error(
				`the changed path ${JSON.stringify(file.path)} holds a line break and cannot be listed`,
			);
		}
		(file.binary ? binary : paths).push(file.path);
	}
	return { paths, binary, excluded };
}

function ensureTrailingNewline(chunk: string): string {
	if (chunk.length === 0) return "";
	return chunk.endsWith("\n") ? chunk : `${chunk}\n`;
}

export function snapshotLocalDiff(
	options: SnapshotOptions,
): LocalReviewSnapshot {
	const repoRoot = resolve(options.repoRoot);
	const maxUntrackedFileBytes =
		options.maxUntrackedFileBytes ?? DEFAULT_MAX_UNTRACKED_FILE_BYTES;
	const maxPatchBytes = options.maxPatchBytes ?? DEFAULT_MAX_PATCH_BYTES;

	assertGitRepo(repoRoot);

	let baseSha: string | null = null;
	let headSha: string | null = null;
	let patch = "";
	let slug = "";
	let rangeSpec: string | undefined;

	if (options.mode === "range") {
		if (!options.range) {
			throw new Error("range mode requires --range <base>..<head>");
		}
		const { base, head } = parseRangeSpec(options.range);
		baseSha = resolveCommitSha(repoRoot, base);
		headSha = resolveCommitSha(repoRoot, head);
		rangeSpec = options.range;

		const diffRun = safeGit(repoRoot, [
			"-c",
			"core.quotepath=false",
			"diff",
			"--no-color",
			"--no-ext-diff",
			"-M",
			`${baseSha}...${headSha}`,
			"--",
		]);
		if (diffRun.code !== 0) {
			throw new Error(
				diffRun.stderr.trim() || `git diff exited ${diffRun.code}`,
			);
		}
		patch = ensureTrailingNewline(diffRun.stdout);
	} else {
		const headCheck = safeGit(repoRoot, [
			"rev-parse",
			"--verify",
			"HEAD^{commit}",
		]);
		const diffTarget =
			headCheck.code === 0 && FULL_SHA.test(headCheck.stdout.trim())
				? headCheck.stdout.trim().toLowerCase()
				: EMPTY_TREE_SHA;
		baseSha = diffTarget === EMPTY_TREE_SHA ? null : diffTarget;

		const trackedRun = safeGit(repoRoot, [
			"-c",
			"core.quotepath=false",
			"diff",
			"--no-color",
			"--no-ext-diff",
			"-M",
			diffTarget,
			"--",
		]);
		if (trackedRun.code !== 0) {
			throw new Error(
				trackedRun.stderr.trim() || `git diff exited ${trackedRun.code}`,
			);
		}
		const chunks: string[] = [];
		if (trackedRun.stdout.length > 0) {
			chunks.push(ensureTrailingNewline(trackedRun.stdout));
		}
		chunks.push(...untrackedDiffs(repoRoot, maxUntrackedFileBytes));
		patch = chunks.join("");
	}

	const patchBytes = Buffer.byteLength(patch, "utf8");
	if (patchBytes > maxPatchBytes) {
		throw new Error(
			`local diff exceeds size limit (${patchBytes} > ${maxPatchBytes} bytes)`,
		);
	}

	const { paths, binary, excluded } = classifyPatch(patch);
	const digest = sha256(patch);
	slug =
		options.mode === "range" && baseSha && headSha
			? `range-${baseSha.slice(0, 12)}-${headSha.slice(0, 12)}`
			: `working-tree-${digest.slice(0, 12)}`;
	const marker = formatLocalMarker(slug, digest);
	const empty = paths.length === 0 && binary.length === 0;

	if (empty) {
		return {
			mode: options.mode,
			empty: true,
			repoRoot,
			slug,
			digest,
			baseSha,
			headSha,
			...(rangeSpec ? { range: rangeSpec } : {}),
			paths,
			binary,
			excluded,
			dir: null,
			patchPath: null,
			snapshotPath: null,
			marker,
		};
	}

	const dir = join(repoRoot, ".review", "local", slug);
	const patchPath = join(dir, "diff.patch");
	const snapshotPath = join(dir, "snapshot.json");

	mkdirSync(dir, { recursive: true });
	if (existsSync(patchPath)) {
		const existingDigest = sha256(readFileSync(patchPath));
		if (existingDigest !== digest) {
			throw new Error(
				`existing snapshot at ${patchPath} has digest ${existingDigest}, expected ${digest}`,
			);
		}
	} else {
		writeFileSync(patchPath, patch, "utf8");
	}

	const snapshot: LocalReviewSnapshot = {
		mode: options.mode,
		empty: false,
		repoRoot,
		slug,
		digest,
		baseSha,
		headSha,
		...(rangeSpec ? { range: rangeSpec } : {}),
		paths,
		binary,
		excluded,
		dir,
		patchPath,
		snapshotPath,
		marker,
	};
	writeFileSync(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
	return snapshot;
}

const USAGE = [
	"usage: local-review snapshot <repoRoot> --local",
	"       local-review snapshot <repoRoot> --range <base>..<head>",
].join("\n");

export function localReviewHelp(): string {
	return helpText({
		usage: USAGE.replace(/^usage: /, "")
			.split("\n")
			.map((line) => line.trim()),
		inputs: {
			"snapshot --local": null,
			"snapshot --range <base>..<head>": null,
		},
		notes: [
			"Writes an immutable diff.patch and snapshot.json under <repoRoot>/.review/local/<slug>/.",
			"Exits 0 with empty: true when there are no reviewable local changes.",
		],
	});
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (isHelpRequest(args)) {
		console.log(localReviewHelp());
		process.exit(0);
	}
	const [command, repoRoot, flag, rangeArg, ...extra] = args;
	if (command !== "snapshot" || !repoRoot || !flag) {
		console.error(USAGE);
		process.exit(2);
	}
	try {
		if (flag === "--local" && !rangeArg && extra.length === 0) {
			const snap = snapshotLocalDiff({ repoRoot, mode: "local" });
			console.log(JSON.stringify(snap, null, 2));
		} else if (flag === "--range" && rangeArg && extra.length === 0) {
			const snap = snapshotLocalDiff({
				repoRoot,
				mode: "range",
				range: rangeArg,
			});
			console.log(JSON.stringify(snap, null, 2));
		} else {
			console.error(USAGE);
			process.exit(2);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
