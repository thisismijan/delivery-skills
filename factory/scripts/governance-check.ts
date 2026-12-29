import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isHelpRequest } from "./cli-help";
import type { DoctorCheck } from "./doctor";
import {
	type ForgeBranchProtection,
	ForgeBranchProtection as ForgeBranchProtectionSchema,
	runForgeOperation,
} from "./forge-provider";
import {
	type ProviderLookupOptions,
	credentialState,
	providerDisplayName,
} from "./provider-contract";
import type { RuntimeManifest } from "./runtime-manifest";

export const CODEOWNERS_SEARCH_PATHS = [
	"CODEOWNERS",
	".github/CODEOWNERS",
	".gitlab/CODEOWNERS",
	"docs/CODEOWNERS",
] as const;

export type GovernanceCategoryId =
	| "delivery-state"
	| "ci-config"
	| "host-hooks-settings"
	| "review-policy"
	| "check-scripts";

export interface CodeownersRule {
	pattern: string;
	owners: string[];
	line: number;
	section?: string;
}

export interface GovernanceCategoryCoverage {
	id: GovernanceCategoryId;
	label: string;
	covered: boolean;
	explicit: boolean;
	matchedPatterns: string[];
	missingPaths: string[];
}

export interface CodeownersAuditResult {
	found: boolean;
	path: string | null;
	allPaths: string[];
	ruleCount: number;
	hasWildcardFallback: boolean;
	categories: GovernanceCategoryCoverage[];
	coveredCategories: GovernanceCategoryId[];
	missingCategories: GovernanceCategoryId[];
	wildcardOnlyCategories: GovernanceCategoryId[];
	advisories: string[];
}

export interface ScaffoldCodeownersOptions {
	forge?: string;
	owners?: string[];
	confirmed?: boolean;
	force?: boolean;
	targetPath?: string;
}

export interface ScaffoldCodeownersResult {
	relativePath: string;
	absolutePath: string;
	owners: string[];
	usedPlaceholder: boolean;
}

const VALID_OWNER_PATTERN =
	/^(?:@[A-Za-z0-9](?:[A-Za-z0-9._/-]*[A-Za-z0-9])?|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})$/;

const BRANCH_PROTECTION_TIMEOUT_MS = 5_000;

function stripInlineComment(line: string): string {
	let escaped = false;
	for (let i = 0; i < line.length; i += 1) {
		const ch = line[i];
		if (escaped) {
			escaped = false;
			continue;
		}
		if (ch === "\\") {
			escaped = true;
			continue;
		}
		if (ch === "#") {
			return line.slice(0, i);
		}
	}
	return line;
}

function splitTokens(line: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let escaped = false;
	for (let i = 0; i < line.length; i += 1) {
		const ch = line[i] as string;
		if (escaped) {
			current += ch;
			escaped = false;
			continue;
		}
		if (ch === "\\") {
			escaped = true;
			continue;
		}
		if (ch === " " || ch === "\t") {
			if (current.length > 0) {
				tokens.push(current);
				current = "";
			}
			continue;
		}
		current += ch;
	}
	if (current.length > 0) tokens.push(current);
	return tokens;
}

function parseGitLabSectionHeader(
	trimmed: string,
): { section: string; defaultOwners: string[] } | null {
	const match = trimmed.match(/^\^?\[([^\]]+)\](?:\[\d+\])?(?:\s+(.*))?$/);
	if (!match?.[1]) return null;
	const section = match[1].trim();
	const remainder = (match[2] ?? "").trim();
	const defaultOwners = remainder
		? splitTokens(remainder).filter((token) => token.length > 0)
		: [];
	return { section, defaultOwners };
}

export function parseCodeownersRules(content: string): CodeownersRule[] {
	const rules: CodeownersRule[] = [];
	let currentSection: string | undefined;
	let sectionDefaultOwners: string[] = [];
	const lines = content.split(/\r?\n/);
	for (let index = 0; index < lines.length; index += 1) {
		const withoutComment = stripInlineComment(lines[index] ?? "").trim();
		if (!withoutComment) continue;
		const sectionHeader = parseGitLabSectionHeader(withoutComment);
		if (sectionHeader) {
			currentSection = sectionHeader.section;
			sectionDefaultOwners = sectionHeader.defaultOwners;
			continue;
		}
		const tokens = splitTokens(withoutComment);
		const pattern = tokens[0];
		if (!pattern) continue;
		const explicitOwners = tokens.slice(1);
		const owners =
			explicitOwners.length > 0 ? explicitOwners : [...sectionDefaultOwners];
		rules.push({
			pattern,
			owners,
			line: index + 1,
			...(currentSection ? { section: currentSection } : {}),
		});
	}
	return rules;
}

function isWildcardCatchAll(pattern: string): boolean {
	const normalized = pattern.trim();
	return (
		normalized === "*" ||
		normalized === "/*" ||
		normalized === "**" ||
		normalized === "/**" ||
		normalized === "/**/*"
	);
}

function matchGlobSegments(
	patternSegments: readonly string[],
	pathSegments: readonly string[],
): boolean {
	const m = patternSegments.length;
	const n = pathSegments.length;
	const dp: boolean[][] = Array.from({ length: m + 1 }, () =>
		Array<boolean>(n + 1).fill(false),
	);
	(dp[0] as boolean[])[0] = true;
	for (let i = 1; i <= m; i += 1) {
		if (patternSegments[i - 1] === "**") {
			(dp[i] as boolean[])[0] = (dp[i - 1] as boolean[])[0] ?? false;
		}
	}
	for (let i = 1; i <= m; i += 1) {
		const pSeg = patternSegments[i - 1] as string;
		const row = dp[i] as boolean[];
		const prevRow = dp[i - 1] as boolean[];
		for (let j = 1; j <= n; j += 1) {
			if (pSeg === "**") {
				row[j] = Boolean(prevRow[j] || row[j - 1]);
			} else if (matchSingleSegment(pSeg, pathSegments[j - 1] as string)) {
				row[j] = Boolean(prevRow[j - 1]);
			}
		}
	}
	return Boolean((dp[m] as boolean[])[n]);
}

function matchSingleSegment(pattern: string, segment: string): boolean {
	let p = 0;
	let s = 0;
	let starIdx = -1;
	let matchIdx = 0;
	while (s < segment.length) {
		if (
			p < pattern.length &&
			(pattern[p] === "?" || pattern[p] === segment[s])
		) {
			p += 1;
			s += 1;
		} else if (p < pattern.length && pattern[p] === "*") {
			starIdx = p;
			matchIdx = s;
			p += 1;
		} else if (starIdx !== -1) {
			p = starIdx + 1;
			matchIdx += 1;
			s = matchIdx;
		} else {
			return false;
		}
	}
	while (p < pattern.length && pattern[p] === "*") p += 1;
	return p === pattern.length;
}

export function codeownersPatternMatches(
	rawPattern: string,
	targetPath: string,
): boolean {
	const cleanTarget = targetPath.replace(/^\/+/, "");
	if (!cleanTarget) return false;
	const trimmed = rawPattern.trim();
	if (!trimmed) return false;
	if (isWildcardCatchAll(trimmed)) return true;

	const directoryOnly = trimmed.endsWith("/");
	const anchored = trimmed.startsWith("/");
	const core = trimmed.replace(/^\/+/, "").replace(/\/+$/, "");
	if (!core) return false;

	const hasInternalSlash = core.includes("/");
	const targetSegments = cleanTarget.split("/");
	const patternSegments = core.split("/");

	if (directoryOnly) {
		if (anchored || hasInternalSlash) {
			if (targetSegments.length <= patternSegments.length) return false;
			return matchGlobSegments(
				patternSegments,
				targetSegments.slice(0, patternSegments.length),
			);
		}
		for (let start = 0; start < targetSegments.length - 1; start += 1) {
			if (matchSingleSegment(core, targetSegments[start] as string)) {
				return true;
			}
		}
		return false;
	}

	if (anchored || hasInternalSlash) {
		if (matchGlobSegments(patternSegments, targetSegments)) return true;
		// CODEOWNERS directory prefix without trailing slash (e.g. `.delivery` or `/.delivery`)
		if (
			targetSegments.length > patternSegments.length &&
			matchGlobSegments(
				patternSegments,
				targetSegments.slice(0, patternSegments.length),
			)
		) {
			return true;
		}
		return false;
	}

	// Unanchored single-segment pattern (e.g. `REVIEW.md` or `*.yml`)
	const fileName = targetSegments.at(-1) as string;
	if (matchSingleSegment(core, fileName)) return true;
	// Also matches a directory name anywhere in the path
	for (let i = 0; i < targetSegments.length - 1; i += 1) {
		if (matchSingleSegment(core, targetSegments[i] as string)) return true;
	}
	return false;
}

function evaluatePathCoverage(
	rules: readonly CodeownersRule[],
	probePath: string,
): { covered: boolean; explicit: boolean; matchedPattern: string | null } {
	let lastMatch: CodeownersRule | null = null;
	for (const rule of rules) {
		if (codeownersPatternMatches(rule.pattern, probePath)) {
			lastMatch = rule;
		}
	}
	if (!lastMatch || lastMatch.owners.length === 0) {
		return { covered: false, explicit: false, matchedPattern: null };
	}
	return {
		covered: true,
		explicit: !isWildcardCatchAll(lastMatch.pattern),
		matchedPattern: lastMatch.pattern,
	};
}

async function isInsideRepoRegularFile(
	repoRealRoot: string,
	relativeCandidate: string,
): Promise<boolean> {
	const full = join(repoRealRoot, relativeCandidate);
	try {
		const stat = await lstat(full);
		if (stat.isSymbolicLink()) {
			const resolved = await realpath(full);
			const rel = relative(repoRealRoot, resolved);
			if (rel.startsWith("..") || isAbsolute(rel)) return false;
			const targetStat = await lstat(resolved);
			return targetStat.isFile();
		}
		return stat.isFile();
	} catch {
		return false;
	}
}

interface CategoryCheckSpec {
	id: GovernanceCategoryId;
	label: string;
	mode: "all" | "any";
	probes: Array<{ display: string; samplePath: string }>;
}

function buildCategorySpecs(repoRoot: string): CategoryCheckSpec[] {
	const hasGithubWorkflows = existsSync(join(repoRoot, ".github", "workflows"));
	const hasGitlabCi = existsSync(join(repoRoot, ".gitlab-ci.yml"));
	const ciProbes: Array<{ display: string; samplePath: string }> = [];
	if (hasGithubWorkflows) {
		ciProbes.push({
			display: ".github/workflows/",
			samplePath: ".github/workflows/ci.yml",
		});
	}
	if (hasGitlabCi) {
		ciProbes.push({
			display: ".gitlab-ci.yml",
			samplePath: ".gitlab-ci.yml",
		});
	}
	const ciSpec: CategoryCheckSpec =
		ciProbes.length > 0
			? {
					id: "ci-config",
					label: "CI configuration",
					mode: "all",
					probes: ciProbes,
				}
			: {
					id: "ci-config",
					label: "CI configuration",
					mode: "any",
					probes: [
						{
							display: ".github/workflows/",
							samplePath: ".github/workflows/ci.yml",
						},
						{
							display: ".gitlab-ci.yml",
							samplePath: ".gitlab-ci.yml",
						},
					],
				};

	const hostFolders = [
		{
			dir: ".claude",
			display: ".claude/",
			samplePath: ".claude/settings.json",
		},
		{ dir: ".cursor", display: ".cursor/", samplePath: ".cursor/hooks.json" },
		{ dir: ".codex", display: ".codex/", samplePath: ".codex/hooks.json" },
		{ dir: "adapters", display: "adapters/", samplePath: "adapters/setup.sh" },
	];
	const existingHostProbes = hostFolders
		.filter((entry) => existsSync(join(repoRoot, entry.dir)))
		.map(({ display, samplePath }) => ({ display, samplePath }));
	const hookSpec: CategoryCheckSpec =
		existingHostProbes.length > 0
			? {
					id: "host-hooks-settings",
					label: "hook/settings folders",
					mode: "all",
					probes: existingHostProbes,
				}
			: {
					id: "host-hooks-settings",
					label: "hook/settings folders",
					mode: "any",
					probes: hostFolders.map(({ display, samplePath }) => ({
						display,
						samplePath,
					})),
				};

	const hasScripts = existsSync(join(repoRoot, "scripts"));
	const hasFactoryScripts = existsSync(join(repoRoot, "factory", "scripts"));
	const scriptProbes: Array<{ display: string; samplePath: string }> = [];
	if (hasScripts) {
		scriptProbes.push({
			display: "scripts/",
			samplePath: "scripts/check.sh",
		});
	}
	if (hasFactoryScripts) {
		scriptProbes.push({
			display: "factory/scripts/",
			samplePath: "factory/scripts/doctor.ts",
		});
	}
	const scriptSpec: CategoryCheckSpec =
		scriptProbes.length > 0
			? {
					id: "check-scripts",
					label: "check scripts",
					mode: "all",
					probes: scriptProbes,
				}
			: {
					id: "check-scripts",
					label: "check scripts",
					mode: "any",
					probes: [
						{ display: "scripts/", samplePath: "scripts/check.sh" },
						{
							display: "factory/scripts/",
							samplePath: "factory/scripts/doctor.ts",
						},
					],
				};

	return [
		{
			id: "delivery-state",
			label: ".delivery/",
			mode: "all",
			probes: [{ display: ".delivery/", samplePath: ".delivery/config.json" }],
		},
		ciSpec,
		hookSpec,
		{
			id: "review-policy",
			label: "REVIEW.md",
			mode: "all",
			probes: [{ display: "REVIEW.md", samplePath: "REVIEW.md" }],
		},
		scriptSpec,
	];
}

export async function auditCodeowners(
	repoRoot: string,
): Promise<CodeownersAuditResult> {
	const realRoot = await realpath(repoRoot).catch(() => resolve(repoRoot));
	const allPaths: string[] = [];
	for (const candidate of CODEOWNERS_SEARCH_PATHS) {
		if (await isInsideRepoRegularFile(realRoot, candidate)) {
			allPaths.push(candidate);
		}
	}
	const primaryPath = allPaths[0] ?? null;
	const specs = buildCategorySpecs(realRoot);

	if (!primaryPath) {
		const categories: GovernanceCategoryCoverage[] = specs.map((spec) => ({
			id: spec.id,
			label: spec.label,
			covered: false,
			explicit: false,
			matchedPatterns: [],
			missingPaths: spec.probes.map((probe) => probe.display),
		}));
		return {
			found: false,
			path: null,
			allPaths: [],
			ruleCount: 0,
			hasWildcardFallback: false,
			categories,
			coveredCategories: [],
			missingCategories: categories.map((category) => category.id),
			wildcardOnlyCategories: [],
			advisories: [
				"No CODEOWNERS file found at root, .github/, .gitlab/, or docs/. Run /delivery init with --scaffold-codeowners <@owner> to protect .delivery/, CI configuration, hook/settings folders, REVIEW.md, and check scripts.",
			],
		};
	}

	const content = await readFile(join(realRoot, primaryPath), "utf8");
	const rules = parseCodeownersRules(content);
	const hasWildcardFallback = rules.some(
		(rule) => isWildcardCatchAll(rule.pattern) && rule.owners.length > 0,
	);

	const categories: GovernanceCategoryCoverage[] = specs.map((spec) => {
		const evaluations = spec.probes.map((probe) => ({
			probe,
			result: evaluatePathCoverage(rules, probe.samplePath),
		}));
		const matchedPatterns = [
			...new Set(
				evaluations
					.map((entry) => entry.result.matchedPattern)
					.filter((pattern): pattern is string => pattern !== null),
			),
		];
		if (spec.mode === "all") {
			const missingPaths = evaluations
				.filter((entry) => !entry.result.covered)
				.map((entry) => entry.probe.display);
			const covered = missingPaths.length === 0;
			const explicit =
				covered && evaluations.every((entry) => entry.result.explicit);
			return {
				id: spec.id,
				label: spec.label,
				covered,
				explicit,
				matchedPatterns,
				missingPaths,
			};
		}
		const anyCovered = evaluations.some((entry) => entry.result.covered);
		const anyExplicit = evaluations.some((entry) => entry.result.explicit);
		return {
			id: spec.id,
			label: spec.label,
			covered: anyCovered,
			explicit: anyExplicit,
			matchedPatterns,
			missingPaths: anyCovered ? [] : spec.probes.map((probe) => probe.display),
		};
	});

	const coveredCategories = categories
		.filter((category) => category.covered)
		.map((category) => category.id);
	const missingCategories = categories
		.filter((category) => !category.covered)
		.map((category) => category.id);
	const wildcardOnlyCategories = categories
		.filter((category) => category.covered && !category.explicit)
		.map((category) => category.id);

	const advisories: string[] = [];
	if (missingCategories.length > 0) {
		const missingLabels = categories
			.filter((category) => !category.covered)
			.map((category) =>
				category.missingPaths.length > 0
					? `${category.label} (${category.missingPaths.join(", ")})`
					: category.label,
			);
		advisories.push(
			`${primaryPath} does not cover: ${missingLabels.join("; ")}. Add explicit CODEOWNERS rules so forge review enforces governance changes.`,
		);
	} else if (wildcardOnlyCategories.length > 0) {
		const wildcardLabels = categories
			.filter((category) => category.covered && !category.explicit)
			.map((category) => category.label);
		advisories.push(
			`${primaryPath} covers ${wildcardLabels.join(", ")} only via wildcard '*' fallback; consider adding explicit path rules.`,
		);
	}
	if (allPaths.length > 1) {
		advisories.push(
			`Multiple CODEOWNERS files found (${allPaths.join(", ")}); audited ${primaryPath}.`,
		);
	}

	return {
		found: true,
		path: primaryPath,
		allPaths,
		ruleCount: rules.length,
		hasWildcardFallback,
		categories,
		coveredCategories,
		missingCategories,
		wildcardOnlyCategories,
		advisories,
	};
}

export function resolveCodeownersScaffoldPath(forge?: string): string {
	const normalized = forge?.trim().toLowerCase();
	if (normalized === "github") return ".github/CODEOWNERS";
	if (normalized === "gitlab") return ".gitlab/CODEOWNERS";
	return "CODEOWNERS";
}

export function detectForgeForCodeowners(options: {
	runtime?: RuntimeManifest | null;
	remoteProviderId?: "github" | "gitlab" | null;
}): "github" | "gitlab" | "unknown" {
	const runtimeProvider = options.runtime?.capabilities["forge.change"]
		?.available
		? options.runtime.capabilities["forge.change"]?.provider
		: undefined;
	if (runtimeProvider === "github" || runtimeProvider === "gitlab") {
		return runtimeProvider;
	}
	if (
		options.remoteProviderId === "github" ||
		options.remoteProviderId === "gitlab"
	) {
		return options.remoteProviderId;
	}
	return "unknown";
}

function validateOwnerHandles(owners: readonly string[]): string[] {
	const cleaned = owners.map((owner) => owner.trim()).filter(Boolean);
	if (cleaned.length === 0) return ["@owner"];
	for (const owner of cleaned) {
		if (/[\r\n\0]/.test(owner) || !VALID_OWNER_PATTERN.test(owner)) {
			throw new Error(
				`Invalid CODEOWNERS owner handle '${owner.replace(/[\r\n]/g, " ")}'; expected @user, @org/team, or email@domain.`,
			);
		}
	}
	return cleaned;
}

function validateRelativeTargetPath(
	repoRealRoot: string,
	rawPath: string,
): string {
	const trimmed = rawPath.trim();
	if (!trimmed || /[\0\r\n]/.test(trimmed)) {
		throw new Error("Invalid CODEOWNERS target path.");
	}
	if (isAbsolute(trimmed)) {
		throw new Error(
			"CODEOWNERS target path must be relative to the repository root.",
		);
	}
	const normalized = trimmed.replaceAll("\\", "/");
	const parts = normalized.split("/");
	if (parts.some((part) => part === "" || part === "." || part === "..")) {
		throw new Error(
			"CODEOWNERS target path must not contain path traversal segments.",
		);
	}
	const resolved = resolve(repoRealRoot, normalized);
	const rel = relative(repoRealRoot, resolved);
	if (rel.startsWith("..") || isAbsolute(rel)) {
		throw new Error("CODEOWNERS target path escapes the repository root.");
	}
	return normalized;
}

async function assertNoSymlinkAlongPath(
	repoRealRoot: string,
	relativeTarget: string,
): Promise<void> {
	const segments = relativeTarget.split("/");
	let cursor = repoRealRoot;
	for (const segment of segments) {
		cursor = join(cursor, segment);
		try {
			const stat = await lstat(cursor);
			if (stat.isSymbolicLink()) {
				throw new Error(
					`Refusing to scaffold CODEOWNERS through symlinked path '${relative(repoRealRoot, cursor).split(sep).join("/")}'.`,
				);
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				break;
			}
			throw error;
		}
	}
}

export function renderCodeownersTemplate(
	owners: readonly string[],
	usedPlaceholder: boolean,
): string {
	const ownerList = owners.join(" ");
	const lines = [
		"# Repository governance ownership",
		"# Enforced by your forge alongside default-branch protection.",
		"# Note: /delivery init never modifies remote branch protection settings.",
	];
	if (usedPlaceholder) {
		lines.push(
			"# PLACEHOLDER: Replace @owner with your team or maintainer handles before committing.",
		);
	}
	lines.push(
		"",
		"# Delivery runtime policy and state",
		`/.delivery/ ${ownerList}`,
		"",
		"# CI configuration",
		`/.github/workflows/ ${ownerList}`,
		`/.gitlab-ci.yml ${ownerList}`,
		"",
		"# Host hook and settings folders",
		`/.claude/ ${ownerList}`,
		`/.cursor/ ${ownerList}`,
		`/.codex/ ${ownerList}`,
		`/adapters/ ${ownerList}`,
		"",
		"# Review policy",
		`/REVIEW.md ${ownerList}`,
		"",
		"# Check and verification scripts",
		`/scripts/ ${ownerList}`,
		`/factory/scripts/ ${ownerList}`,
		"",
	);
	return lines.join("\n");
}

export async function scaffoldCodeowners(
	repoRoot: string,
	options: ScaffoldCodeownersOptions,
): Promise<ScaffoldCodeownersResult> {
	if (options.confirmed !== true) {
		throw new Error(
			"Explicit operator confirmation is required before scaffolding CODEOWNERS.",
		);
	}
	const repoRealRoot = await realpath(repoRoot);
	const rawTarget =
		options.targetPath ?? resolveCodeownersScaffoldPath(options.forge);
	const relativePath = validateRelativeTargetPath(repoRealRoot, rawTarget);
	await assertNoSymlinkAlongPath(repoRealRoot, relativePath);

	const existingAudit = await auditCodeowners(repoRealRoot);
	const absolutePath = join(repoRealRoot, relativePath);
	const targetExists = existsSync(absolutePath);
	if ((targetExists || existingAudit.found) && options.force !== true) {
		const existingPath = targetExists ? relativePath : existingAudit.path;
		throw new Error(
			`CODEOWNERS already exists at '${existingPath}'; pass --force to overwrite.`,
		);
	}

	const providedOwners = (options.owners ?? [])
		.map((owner) => owner.trim())
		.filter(Boolean);
	const usedPlaceholder =
		providedOwners.length === 0 ||
		(providedOwners.length === 1 && providedOwners[0] === "@owner");
	const owners = validateOwnerHandles(
		providedOwners.length > 0 ? providedOwners : ["@owner"],
	);

	await mkdir(dirname(absolutePath), { recursive: true });
	// Re-check symlink safety after mkdir in case of race or parent dir issues.
	await assertNoSymlinkAlongPath(repoRealRoot, relativePath);
	await writeFile(
		absolutePath,
		renderCodeownersTemplate(owners, usedPlaceholder),
		"utf8",
	);
	return {
		relativePath,
		absolutePath,
		owners,
		usedPlaceholder,
	};
}

export function codeownersDoctorCheck(
	audit: CodeownersAuditResult,
	recommendedPath = "CODEOWNERS",
): DoctorCheck {
	if (!audit.found) {
		return {
			category: "Needs setup",
			name: "CODEOWNERS coverage",
			detail: `no CODEOWNERS found at root, .github/, .gitlab/, or docs/; run /delivery init --scaffold-codeowners <@owner> to create ${recommendedPath} covering .delivery/, CI configuration, hook/settings folders, REVIEW.md, and check scripts`,
			required: false,
			ok: false,
		};
	}
	if (audit.missingCategories.length > 0) {
		const missingLabels = audit.categories
			.filter((category) => !category.covered)
			.map((category) =>
				category.missingPaths.length > 0
					? `${category.label} (${category.missingPaths.join(", ")})`
					: category.label,
			);
		return {
			category: "Needs setup",
			name: "CODEOWNERS coverage",
			detail: `${audit.path} is missing rules for ${missingLabels.join("; ")}`,
			required: false,
			ok: false,
		};
	}
	if (audit.wildcardOnlyCategories.length > 0) {
		const wildcardLabels = audit.categories
			.filter((category) => category.covered && !category.explicit)
			.map((category) => category.label);
		return {
			category: "Ready now",
			name: "CODEOWNERS coverage",
			detail: `${audit.path} covers all 5 governance categories (${wildcardLabels.join(", ")} via '*' fallback; explicit path rules recommended)`,
			required: false,
			ok: true,
		};
	}
	return {
		category: "Ready now",
		name: "CODEOWNERS coverage",
		detail: `${audit.path} explicitly covers .delivery/, CI configuration, hook/settings folders, REVIEW.md, and check scripts`,
		required: false,
		ok: true,
	};
}

export function evaluateBranchProtection(
	protection: ForgeBranchProtection | null,
	context?: { reason?: string },
): DoctorCheck {
	if (!protection) {
		return {
			category: "Needs setup",
			name: "Default-branch protection",
			detail:
				context?.reason ??
				"no forge provider configured; verify default-branch protection in your forge settings (restrict direct pushes and force-pushes, require reviews and CI checks)",
			required: false,
			ok: false,
		};
	}
	if (!protection.accessible) {
		const reason =
			protection.note ??
			`token scope or forge plan could not read branch protection for '${protection.branch}'`;
		return {
			category: "Needs setup",
			name: "Default-branch protection",
			detail: `${protection.provider} (${protection.branch}): ${reason}`,
			required: false,
			ok: false,
		};
	}
	if (!protection.protected) {
		return {
			category: "Needs setup",
			name: "Default-branch protection",
			detail: `${protection.provider} default branch '${protection.branch}' is not protected; enable branch protection to restrict direct pushes and force-pushes and require review and CI checks`,
			required: false,
			ok: false,
		};
	}

	const gaps: string[] = [];
	if (protection.directPushRestricted === false) {
		gaps.push("direct pushes are not restricted");
	} else if (protection.directPushRestricted === null) {
		gaps.push("direct-push restriction could not be verified");
	}
	if (protection.forcePushBlocked === false) {
		gaps.push("force-pushes are allowed");
	} else if (protection.forcePushBlocked === null) {
		gaps.push("force-push blocking could not be verified");
	}
	if (protection.requiresReview === false) {
		gaps.push("review approval is not required");
	} else if (protection.requiresReview === null) {
		gaps.push("review approval requirement could not be verified");
	}
	if (protection.requiresChecks === false) {
		gaps.push("required CI checks are not enforced");
	} else if (protection.requiresChecks === null) {
		gaps.push("required CI checks could not be verified");
	}

	if (gaps.length > 0) {
		const noteSuffix = protection.note ? ` (${protection.note})` : "";
		return {
			category: "Needs setup",
			name: "Default-branch protection",
			detail: `${protection.provider} '${protection.branch}' is protected with gaps: ${gaps.join("; ")}${noteSuffix}`,
			required: false,
			ok: false,
		};
	}

	return {
		category: "Ready now",
		name: "Default-branch protection",
		detail: `${protection.provider} '${protection.branch}' restricts direct pushes, blocks force-pushes, and requires review and CI checks`,
		required: false,
		ok: true,
	};
}

export async function queryBranchProtection(options: {
	cwd: string;
	runtime: RuntimeManifest | null;
	env?: Record<string, string | undefined>;
	which?: (name: string) => string | null;
	lookup?: ProviderLookupOptions;
	branch?: string;
	timeoutMs?: number;
}): Promise<{ protection: ForgeBranchProtection | null; reason?: string }> {
	const capability = options.runtime?.capabilities["forge.change"];
	if (
		!options.runtime ||
		!capability?.available ||
		!capability.provider ||
		!capability.invocation
	) {
		return {
			protection: null,
			reason:
				"no forge provider configured; verify default-branch protection in your forge settings (restrict direct pushes and force-pushes, require reviews and CI checks)",
		};
	}
	const provider = capability.provider;
	const label = providerDisplayName(provider, options.lookup);
	if (!capability.invocation.startsWith("exec:")) {
		return {
			protection: null,
			reason: `${label} forge capability has no executable adapter; verify default-branch protection in your forge settings`,
		};
	}
	const executable = capability.invocation.slice("exec:".length);
	if (!isAbsolute(executable) || !existsSync(executable)) {
		return {
			protection: null,
			reason: `${label} forge adapter is not installed at ${executable}; unable to query default-branch protection`,
		};
	}
	const env = options.env ?? process.env;
	const creds = credentialState(provider, env, {
		which: options.which,
		...options.lookup,
	});
	if (!creds.ready) {
		return {
			protection: null,
			reason: `${label} credentials are not configured (${creds.reasons.join("; ")}); unable to query default-branch protection`,
		};
	}

	const timeoutMs = options.timeoutMs ?? BRANCH_PROTECTION_TIMEOUT_MS;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const raw = await Promise.race([
			runForgeOperation({
				operation: "branch-protection",
				repositoryRoot: options.cwd,
				runtime: options.runtime,
				input: options.branch ? { branch: options.branch } : {},
			}),
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() =>
						reject(
							new Error(
								`timed out after ${timeoutMs}ms querying ${label} branch protection`,
							),
						),
					timeoutMs,
				);
			}),
		]);
		return { protection: ForgeBranchProtectionSchema.parse(raw) };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			protection: null,
			reason: `unable to query ${label} default-branch protection (${message})`,
		};
	} finally {
		if (timer) clearTimeout(timer);
	}
}

export async function governanceDoctorChecks(options: {
	cwd: string;
	runtime: RuntimeManifest | null;
	env?: Record<string, string | undefined>;
	which?: (name: string) => string | null;
	lookup?: ProviderLookupOptions;
	inGit?: boolean;
	branchProtection?: ForgeBranchProtection | null;
	queryBranchProtectionFn?: () => Promise<{
		protection: ForgeBranchProtection | null;
		reason?: string;
	}>;
}): Promise<DoctorCheck[]> {
	if (options.inGit === false) return [];
	const forge = detectForgeForCodeowners({ runtime: options.runtime });
	const recommendedPath = resolveCodeownersScaffoldPath(forge);
	const codeownersAudit = await auditCodeowners(options.cwd);
	const checks: DoctorCheck[] = [
		codeownersDoctorCheck(codeownersAudit, recommendedPath),
	];

	if (options.branchProtection !== undefined) {
		checks.push(evaluateBranchProtection(options.branchProtection));
		return checks;
	}
	const queried = options.queryBranchProtectionFn
		? await options.queryBranchProtectionFn()
		: await queryBranchProtection({
				cwd: options.cwd,
				runtime: options.runtime,
				env: options.env,
				which: options.which,
				lookup: options.lookup,
			});
	checks.push(
		evaluateBranchProtection(queried.protection, { reason: queried.reason }),
	);
	return checks;
}

function governanceHelp(): string {
	return [
		"usage: governance-check.ts audit [repository-root]",
		"       governance-check.ts scaffold [repository-root] [--forge github|gitlab|unknown] [--owner <@handle>]... [--confirm] [--force]",
		"       governance-check.ts --help",
		"",
		"Read-only CODEOWNERS coverage audit and opt-in local CODEOWNERS scaffolding.",
		"Never modifies remote forge branch protection settings.",
	].join("\n");
}

function parseOwnerFlags(args: readonly string[]): {
	forge?: string;
	owners: string[];
	confirmed: boolean;
	force: boolean;
	targetPath?: string;
} {
	let forge: string | undefined;
	const owners: string[] = [];
	let confirmed = false;
	let force = false;
	let targetPath: string | undefined;
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as string;
		if (arg === "--forge") {
			const next = args[i + 1];
			if (!next || next.startsWith("-")) {
				throw new Error("--forge requires a provider name");
			}
			forge = next;
			i += 1;
		} else if (arg === "--owner") {
			const next = args[i + 1];
			if (!next || next.startsWith("-")) {
				throw new Error("--owner requires an owner handle");
			}
			owners.push(
				...next
					.split(",")
					.map((item) => item.trim())
					.filter(Boolean),
			);
			i += 1;
		} else if (arg === "--target") {
			const next = args[i + 1];
			if (!next || next.startsWith("-")) {
				throw new Error("--target requires a relative path");
			}
			targetPath = next;
			i += 1;
		} else if (arg === "--confirm") {
			confirmed = true;
		} else if (arg === "--force") {
			force = true;
		} else {
			throw new Error(`Unknown option '${arg}'`);
		}
	}
	return { forge, owners, confirmed, force, targetPath };
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (isHelpRequest(args) || args.length === 0) {
		console.log(governanceHelp());
		process.exit(0);
	}
	const [command, maybeRoot, ...rest] = args;
	try {
		if (command === "audit") {
			const repoRoot =
				maybeRoot && !maybeRoot.startsWith("-") ? maybeRoot : process.cwd();
			const result = await auditCodeowners(repoRoot);
			console.log(JSON.stringify(result, null, 2));
			process.exit(0);
		}
		if (command === "scaffold") {
			const hasExplicitRoot = Boolean(maybeRoot && !maybeRoot.startsWith("-"));
			const repoRoot = hasExplicitRoot ? (maybeRoot as string) : process.cwd();
			const flagArgs = hasExplicitRoot
				? rest
				: maybeRoot
					? [maybeRoot, ...rest]
					: [];
			const parsed = parseOwnerFlags(flagArgs);
			const result = await scaffoldCodeowners(repoRoot, parsed);
			console.log(JSON.stringify(result, null, 2));
			process.exit(0);
		}
		console.error(governanceHelp());
		process.exit(2);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
