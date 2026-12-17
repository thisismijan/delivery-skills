import {
	lstat,
	mkdir,
	readFile,
	readdir,
	rename,
	writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { verifyChangeArtifacts } from "./verify-change";

export interface SpecFoldSummary {
	capability: string;
	targetPath: string;
	created: boolean;
	added: string[];
	modified: string[];
	removed: string[];
}

export interface ArchiveResult {
	ok: boolean;
	dryRun: boolean;
	changeName: string;
	sourcePath: string;
	archivePath: string;
	date: string;
	tasks: { checked: number; unchecked: number };
	specs: SpecFoldSummary[];
}

export interface ArchiveOptions {
	dryRun?: boolean;
	date?: string;
	allowUnchecked?: boolean;
}

interface RequirementBlock {
	name: string;
	content: string;
}

interface ParsedDeltaSpec {
	purpose?: string;
	added: RequirementBlock[];
	modified: RequirementBlock[];
	removed: RequirementBlock[];
}

interface ParsedMainSpec {
	preamble: string;
	requirements: RequirementBlock[];
	suffix: string;
}

const ARCHIVE_DIR = "archive";
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const H2_RE = /^##\s+(.+?)\s*$/;
const REQ_RE = /^###\s+Requirement:(.*)$/;
const FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const UNCHECKED_TASK_RE = /^\s*-\s+\[\s\]\s+/;
const CHECKED_TASK_RE = /^\s*-\s+\[[xX]\]\s+/;

function validateChangeName(changeName: string): void {
	if (
		!changeName ||
		changeName === "." ||
		changeName === ".." ||
		changeName === ARCHIVE_DIR ||
		changeName.startsWith(".") ||
		changeName.includes("/") ||
		changeName.includes("\\") ||
		changeName.includes("\0")
	) {
		throw new Error(`invalid change name: "${changeName}"`);
	}
}

function resolveDate(date?: string): string {
	if (date === undefined) {
		return new Date().toISOString().slice(0, 10);
	}
	const match = DATE_RE.exec(date);
	if (!match) {
		throw new Error(`invalid --date "${date}": expected YYYY-MM-DD`);
	}
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const parsed = new Date(Date.UTC(year, month - 1, day));
	if (
		parsed.getUTCFullYear() !== year ||
		parsed.getUTCMonth() !== month - 1 ||
		parsed.getUTCDate() !== day
	) {
		throw new Error(`invalid calendar date: "${date}"`);
	}
	return date;
}

async function lstatOrNull(path: string) {
	try {
		return await lstat(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

async function assertNotSymlink(path: string, label: string): Promise<void> {
	const info = await lstatOrNull(path);
	if (info?.isSymbolicLink()) {
		throw new Error(`refusing to traverse symlink at ${label}`);
	}
}

async function assertTreeHasNoSymlinks(
	dir: string,
	displayPrefix: string,
): Promise<void> {
	await assertNotSymlink(dir, displayPrefix);
	const entries = await readdir(dir);
	for (const entry of entries) {
		const full = join(dir, entry);
		const label = `${displayPrefix}/${entry}`;
		const info = await lstat(full);
		if (info.isSymbolicLink()) {
			throw new Error(`refusing to traverse symlink at ${label}`);
		}
		if (info.isDirectory()) {
			await assertTreeHasNoSymlinks(full, label);
		}
	}
}

function trimBlankLines(lines: readonly string[]): string[] {
	let start = 0;
	let end = lines.length;
	while (start < end && (lines[start] ?? "").trim() === "") start += 1;
	while (end > start && (lines[end - 1] ?? "").trim() === "") end -= 1;
	return lines.slice(start, end);
}

interface MarkdownSection {
	heading: string;
	lines: string[];
}

function splitTopLevelSections(markdown: string): {
	preambleLines: string[];
	sections: MarkdownSection[];
} {
	const lines = markdown.replace(/\r\n/g, "\n").split("\n");
	const preambleLines: string[] = [];
	const sections: MarkdownSection[] = [];
	let current: MarkdownSection | null = null;
	let fenceChar: string | null = null;
	let fenceLen = 0;

	for (const line of lines) {
		const fence = FENCE_RE.exec(line);
		if (fence?.[1]) {
			const marker = fence[1];
			if (fenceChar === null) {
				fenceChar = marker[0] ?? null;
				fenceLen = marker.length;
			} else if (marker[0] === fenceChar && marker.length >= fenceLen) {
				fenceChar = null;
				fenceLen = 0;
			}
		}

		if (fenceChar === null) {
			const h2 = H2_RE.exec(line);
			if (h2?.[1]) {
				current = { heading: h2[1].trim(), lines: [] };
				sections.push(current);
				continue;
			}
		}

		if (current) {
			current.lines.push(line);
		} else {
			preambleLines.push(line);
		}
	}

	return { preambleLines, sections };
}

function parseRequirementBlocks(
	sectionLines: readonly string[],
	contextLabel: string,
): RequirementBlock[] {
	const blocks: RequirementBlock[] = [];
	let currentName: string | null = null;
	let currentLines: string[] = [];
	let fenceChar: string | null = null;
	let fenceLen = 0;

	const flush = () => {
		if (currentName !== null) {
			blocks.push({
				name: currentName,
				content: trimBlankLines(currentLines).join("\n"),
			});
			currentName = null;
			currentLines = [];
		}
	};

	for (const line of sectionLines) {
		const fence = FENCE_RE.exec(line);
		if (fence?.[1]) {
			const marker = fence[1];
			if (fenceChar === null) {
				fenceChar = marker[0] ?? null;
				fenceLen = marker.length;
			} else if (marker[0] === fenceChar && marker.length >= fenceLen) {
				fenceChar = null;
				fenceLen = 0;
			}
		}

		if (fenceChar === null) {
			const req = REQ_RE.exec(line);
			if (req) {
				flush();
				const name = (req[1] ?? "").trim();
				if (!name) {
					throw new Error(
						`empty requirement heading in ${contextLabel}: "${line.trim()}"`,
					);
				}
				currentName = name;
				currentLines = [`### Requirement: ${name}`];
				continue;
			}
		}

		if (currentName !== null) {
			currentLines.push(line);
		} else if (line.trim() !== "") {
			throw new Error(
				`unexpected content before first "### Requirement:" heading in ${contextLabel}: "${line.trim()}"`,
			);
		}
	}

	flush();
	return blocks;
}

function assertUniqueNames(
	blocks: readonly RequirementBlock[],
	contextLabel: string,
): void {
	const seen = new Set<string>();
	for (const block of blocks) {
		if (seen.has(block.name)) {
			throw new Error(
				`duplicate requirement heading "${block.name}" in ${contextLabel}`,
			);
		}
		seen.add(block.name);
	}
}

export function parseDeltaSpec(
	markdown: string,
	capability: string,
): ParsedDeltaSpec {
	const { preambleLines, sections } = splitTopLevelSections(markdown);
	let fenceChar: string | null = null;
	let fenceLen = 0;
	for (const line of preambleLines) {
		const fence = FENCE_RE.exec(line);
		if (fence?.[1]) {
			const marker = fence[1];
			if (fenceChar === null) {
				fenceChar = marker[0] ?? null;
				fenceLen = marker.length;
			} else if (marker[0] === fenceChar && marker.length >= fenceLen) {
				fenceChar = null;
				fenceLen = 0;
			}
		}
		if (fenceChar === null && REQ_RE.test(line)) {
			throw new Error(
				`requirement heading outside delta section in capability "${capability}": "${line.trim()}"`,
			);
		}
	}

	const result: ParsedDeltaSpec = {
		added: [],
		modified: [],
		removed: [],
	};
	const seenSections = new Set<string>();

	for (const section of sections) {
		if (section.heading === "Purpose") {
			const text = trimBlankLines(section.lines).join("\n");
			if (text) result.purpose = text;
			continue;
		}
		if (
			section.heading === "ADDED Requirements" ||
			section.heading === "MODIFIED Requirements" ||
			section.heading === "REMOVED Requirements"
		) {
			if (seenSections.has(section.heading)) {
				throw new Error(
					`duplicate "${section.heading}" section in delta spec for "${capability}"`,
				);
			}
			seenSections.add(section.heading);
			const blocks = parseRequirementBlocks(
				section.lines,
				`delta spec "${capability}" (${section.heading})`,
			);
			assertUniqueNames(
				blocks,
				`delta spec "${capability}" (${section.heading})`,
			);
			if (section.heading === "ADDED Requirements") result.added = blocks;
			else if (section.heading === "MODIFIED Requirements")
				result.modified = blocks;
			else result.removed = blocks;
			continue;
		}
		if (section.heading.endsWith("Requirements")) {
			throw new Error(
				`unsupported delta section "## ${section.heading}" in capability "${capability}"`,
			);
		}
	}

	const allDeltaNames = new Set<string>();
	for (const [kind, list] of [
		["ADDED", result.added],
		["MODIFIED", result.modified],
		["REMOVED", result.removed],
	] as const) {
		for (const block of list) {
			if (allDeltaNames.has(block.name)) {
				throw new Error(
					`conflicting delta sections for requirement "${block.name}" (${kind}) in capability "${capability}"`,
				);
			}
			allDeltaNames.add(block.name);
		}
	}

	if (
		result.added.length === 0 &&
		result.modified.length === 0 &&
		result.removed.length === 0
	) {
		throw new Error(
			`delta spec for capability "${capability}" contains no ADDED, MODIFIED, or REMOVED requirements`,
		);
	}

	return result;
}

export function parseMainSpec(
	markdown: string,
	capability: string,
): ParsedMainSpec {
	const { preambleLines, sections } = splitTopLevelSections(markdown);
	const reqSectionIndices: number[] = [];
	for (const [index, section] of sections.entries()) {
		if (section.heading === "Requirements") {
			reqSectionIndices.push(index);
		}
	}
	if (reqSectionIndices.length === 0) {
		throw new Error(
			`existing spec "openspec/specs/${capability}/spec.md" is missing a "## Requirements" section`,
		);
	}
	if (reqSectionIndices.length > 1) {
		throw new Error(
			`ambiguous spec "openspec/specs/${capability}/spec.md": multiple "## Requirements" sections`,
		);
	}

	const reqIndex = reqSectionIndices[0] as number;
	const beforeSections = sections.slice(0, reqIndex);
	const reqSection = sections[reqIndex] as MarkdownSection;
	const afterSections = sections.slice(reqIndex + 1);

	const requirements = parseRequirementBlocks(
		reqSection.lines,
		`openspec/specs/${capability}/spec.md`,
	);
	assertUniqueNames(
		requirements,
		`openspec/specs/${capability}/spec.md (ambiguous duplicate headings)`,
	);

	const preambleParts: string[] = [];
	const trimmedPreamble = trimBlankLines(preambleLines).join("\n");
	if (trimmedPreamble) preambleParts.push(trimmedPreamble);
	for (const section of beforeSections) {
		const body = trimBlankLines(section.lines).join("\n");
		preambleParts.push(
			body ? `## ${section.heading}\n\n${body}` : `## ${section.heading}`,
		);
	}

	const suffixParts: string[] = [];
	for (const section of afterSections) {
		const body = trimBlankLines(section.lines).join("\n");
		suffixParts.push(
			body ? `## ${section.heading}\n\n${body}` : `## ${section.heading}`,
		);
	}

	return {
		preamble: preambleParts.join("\n\n"),
		requirements,
		suffix: suffixParts.join("\n\n"),
	};
}

export function foldSpecDelta(
	existingMarkdown: string | null,
	deltaMarkdown: string,
	capability: string,
): { content: string; summary: SpecFoldSummary } {
	const delta = parseDeltaSpec(deltaMarkdown, capability);
	const targetPath = `openspec/specs/${capability}/spec.md`;

	if (existingMarkdown === null) {
		if (delta.modified.length > 0) {
			const names = delta.modified.map((item) => `"${item.name}"`).join(", ");
			throw new Error(
				`cannot apply MODIFIED requirement(s) ${names}: target spec "${targetPath}" does not exist`,
			);
		}
		if (delta.removed.length > 0) {
			const names = delta.removed.map((item) => `"${item.name}"`).join(", ");
			throw new Error(
				`cannot apply REMOVED requirement(s) ${names}: target spec "${targetPath}" does not exist`,
			);
		}
		const parts: string[] = [`# ${capability}`];
		if (delta.purpose) {
			parts.push(`## Purpose\n\n${delta.purpose}`);
		}
		const reqBody = delta.added.map((block) => block.content).join("\n\n");
		parts.push(`## Requirements\n\n${reqBody}`);
		return {
			content: `${parts.join("\n\n")}\n`,
			summary: {
				capability,
				targetPath,
				created: true,
				added: delta.added.map((item) => item.name),
				modified: [],
				removed: [],
			},
		};
	}

	const parsed = parseMainSpec(existingMarkdown, capability);
	const requirements = [...parsed.requirements];

	for (const removal of delta.removed) {
		const matches = requirements
			.map((req, index) => (req.name === removal.name ? index : -1))
			.filter((index) => index >= 0);
		if (matches.length === 0) {
			throw new Error(
				`missing REMOVED target heading "${removal.name}" in "${targetPath}"`,
			);
		}
		if (matches.length > 1) {
			throw new Error(
				`ambiguous REMOVED target heading "${removal.name}" in "${targetPath}"`,
			);
		}
		requirements.splice(matches[0] as number, 1);
	}

	for (const modification of delta.modified) {
		const matches = requirements
			.map((req, index) => (req.name === modification.name ? index : -1))
			.filter((index) => index >= 0);
		if (matches.length === 0) {
			throw new Error(
				`missing MODIFIED target heading "${modification.name}" in "${targetPath}"`,
			);
		}
		if (matches.length > 1) {
			throw new Error(
				`ambiguous MODIFIED target heading "${modification.name}" in "${targetPath}"`,
			);
		}
		requirements[matches[0] as number] = modification;
	}

	for (const addition of delta.added) {
		if (requirements.some((req) => req.name === addition.name)) {
			throw new Error(
				`duplicate ADDED requirement heading "${addition.name}" already exists in "${targetPath}"`,
			);
		}
		requirements.push(addition);
	}

	const parts: string[] = [];
	if (parsed.preamble) parts.push(parsed.preamble);
	const reqBody = requirements.map((block) => block.content).join("\n\n");
	parts.push(reqBody ? `## Requirements\n\n${reqBody}` : "## Requirements");
	if (parsed.suffix) parts.push(parsed.suffix);

	return {
		content: `${parts.join("\n\n")}\n`,
		summary: {
			capability,
			targetPath,
			created: false,
			added: delta.added.map((item) => item.name),
			modified: delta.modified.map((item) => item.name),
			removed: delta.removed.map((item) => item.name),
		},
	};
}

function countTasks(tasksMarkdown: string): {
	checked: number;
	unchecked: number;
} {
	let checked = 0;
	let unchecked = 0;
	for (const line of tasksMarkdown.replace(/\r\n/g, "\n").split("\n")) {
		if (UNCHECKED_TASK_RE.test(line)) unchecked += 1;
		else if (CHECKED_TASK_RE.test(line)) checked += 1;
	}
	return { checked, unchecked };
}

export async function listActiveChanges(repoRoot: string): Promise<string[]> {
	const root = resolve(repoRoot);
	const changesRoot = join(root, "openspec", "changes");
	const info = await lstatOrNull(changesRoot);
	if (!info) return [];
	if (info.isSymbolicLink() || !info.isDirectory()) {
		throw new Error(`invalid openspec/changes directory at "${changesRoot}"`);
	}
	const entries = await readdir(changesRoot);
	const active: string[] = [];
	for (const entry of entries) {
		if (entry === ARCHIVE_DIR || entry.startsWith(".")) continue;
		const full = join(changesRoot, entry);
		const stat = await lstat(full);
		if (stat.isDirectory() && !stat.isSymbolicLink()) {
			active.push(entry);
		}
	}
	return active.sort();
}

export async function archiveChange(
	repoRoot: string,
	changeName: string,
	options?: ArchiveOptions,
): Promise<ArchiveResult> {
	validateChangeName(changeName);
	const date = resolveDate(options?.date);
	const dryRun = options?.dryRun ?? false;
	const allowUnchecked = options?.allowUnchecked ?? false;

	const root = resolve(repoRoot);
	const openspecDir = join(root, "openspec");
	const changesDir = join(openspecDir, "changes");
	const archiveRoot = join(changesDir, ARCHIVE_DIR);
	const specsRoot = join(openspecDir, "specs");
	const changeDir = join(changesDir, changeName);
	const archiveDirName = `${date}-${changeName}`;
	const archiveTarget = join(archiveRoot, archiveDirName);

	await assertNotSymlink(openspecDir, "openspec");
	await assertNotSymlink(changesDir, "openspec/changes");
	await assertNotSymlink(archiveRoot, "openspec/changes/archive");
	await assertNotSymlink(specsRoot, "openspec/specs");
	await assertNotSymlink(changeDir, `openspec/changes/${changeName}`);

	const changeInfo = await lstatOrNull(changeDir);
	if (!changeInfo || !changeInfo.isDirectory()) {
		throw new Error(
			`change directory not found: openspec/changes/${changeName}`,
		);
	}

	await assertTreeHasNoSymlinks(changeDir, `openspec/changes/${changeName}`);

	const existingArchive = await lstatOrNull(archiveTarget);
	if (existingArchive !== null) {
		throw new Error(
			`archive destination already exists: openspec/changes/archive/${archiveDirName}`,
		);
	}

	const artifacts = await verifyChangeArtifacts(changeDir);
	if (!artifacts.ok) {
		const details = [
			...(artifacts.missing.length > 0
				? [`missing: ${artifacts.missing.join(", ")}`]
				: []),
			...(artifacts.warnings.length > 0
				? [`warnings: ${artifacts.warnings.join("; ")}`]
				: []),
		];
		throw new Error(
			`change "${changeName}" failed artifact verification (${details.join("; ")})`,
		);
	}

	const tasksContent = await readFile(join(changeDir, "tasks.md"), "utf8");
	const tasks = countTasks(tasksContent);
	if (tasks.unchecked > 0 && !allowUnchecked) {
		throw new Error(
			`change "${changeName}" has ${tasks.unchecked} unchecked task(s) in tasks.md; pass --allow-unchecked to override`,
		);
	}

	const deltaSpecsRoot = join(changeDir, "specs");
	const capEntries = (await readdir(deltaSpecsRoot)).sort();
	const capabilities: string[] = [];
	for (const entry of capEntries) {
		if (entry.startsWith(".")) continue;
		const capDir = join(deltaSpecsRoot, entry);
		const capInfo = await lstat(capDir);
		if (capInfo.isSymbolicLink()) {
			throw new Error(
				`refusing to traverse symlink at openspec/changes/${changeName}/specs/${entry}`,
			);
		}
		if (!capInfo.isDirectory()) continue;
		const deltaSpecPath = join(capDir, "spec.md");
		const deltaInfo = await lstatOrNull(deltaSpecPath);
		if (!deltaInfo) {
			throw new Error(
				`missing spec.md in openspec/changes/${changeName}/specs/${entry}`,
			);
		}
		if (deltaInfo.isSymbolicLink() || !deltaInfo.isFile()) {
			throw new Error(
				`invalid delta spec at openspec/changes/${changeName}/specs/${entry}/spec.md`,
			);
		}
		capabilities.push(entry);
	}

	if (capabilities.length === 0) {
		throw new Error(
			`no delta spec files found under openspec/changes/${changeName}/specs/`,
		);
	}

	const plannedWrites: Array<{
		absTargetPath: string;
		content: string;
		summary: SpecFoldSummary;
	}> = [];

	for (const cap of capabilities) {
		const targetCapDir = join(specsRoot, cap);
		const absTargetPath = join(targetCapDir, "spec.md");
		await assertNotSymlink(targetCapDir, `openspec/specs/${cap}`);
		await assertNotSymlink(absTargetPath, `openspec/specs/${cap}/spec.md`);

		const targetInfo = await lstatOrNull(absTargetPath);
		const existingMarkdown =
			targetInfo !== null ? await readFile(absTargetPath, "utf8") : null;
		const deltaMarkdown = await readFile(
			join(deltaSpecsRoot, cap, "spec.md"),
			"utf8",
		);
		const folded = foldSpecDelta(existingMarkdown, deltaMarkdown, cap);
		plannedWrites.push({
			absTargetPath,
			content: folded.content,
			summary: folded.summary,
		});
	}

	if (!dryRun) {
		for (const item of plannedWrites) {
			await mkdir(dirname(item.absTargetPath), { recursive: true });
			const tmpPath = `${item.absTargetPath}.${process.pid}.tmp`;
			await writeFile(tmpPath, item.content, "utf8");
			await rename(tmpPath, item.absTargetPath);
		}
		await mkdir(archiveRoot, { recursive: true });
		await rename(changeDir, archiveTarget);
	}

	return {
		ok: true,
		dryRun,
		changeName,
		sourcePath: `openspec/changes/${changeName}`,
		archivePath: `openspec/changes/archive/${archiveDirName}`,
		date,
		tasks,
		specs: plannedWrites.map((item) => item.summary),
	};
}

const USAGE = [
	"usage: spec-archive archive <repoRoot> <changeName> [--dry-run] [--date YYYY-MM-DD] [--allow-unchecked]",
	"       spec-archive list <repoRoot>",
].join("\n");

if (import.meta.main) {
	try {
		const args = process.argv.slice(2);
		const command = args[0];
		if (command === "list") {
			const repoRoot = args[1];
			if (!repoRoot || args.length !== 2) {
				console.error(USAGE);
				process.exit(2);
			}
			const changes = await listActiveChanges(repoRoot);
			console.log(JSON.stringify({ changes }, null, 2));
			process.exit(0);
		}
		if (command === "archive") {
			const repoRoot = args[1];
			const changeName = args[2];
			if (!repoRoot || !changeName) {
				console.error(USAGE);
				process.exit(2);
			}
			let dryRun = false;
			let allowUnchecked = false;
			let date: string | undefined;
			for (let i = 3; i < args.length; i += 1) {
				const flag = args[i];
				if (flag === "--dry-run") {
					dryRun = true;
				} else if (flag === "--allow-unchecked") {
					allowUnchecked = true;
				} else if (flag === "--date") {
					date = args[i + 1];
					if (!date) {
						console.error("--date requires a YYYY-MM-DD value");
						process.exit(2);
					}
					i += 1;
				} else {
					console.error(`unknown argument: ${flag}\n${USAGE}`);
					process.exit(2);
				}
			}
			const result = await archiveChange(repoRoot, changeName, {
				dryRun,
				date,
				allowUnchecked,
			});
			console.log(JSON.stringify(result, null, 2));
			process.exit(0);
		}
		console.error(USAGE);
		process.exit(2);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
