import { constants } from "node:fs";
import {
	access,
	lstat,
	mkdir,
	readFile,
	rename,
	stat,
	writeFile,
} from "node:fs/promises";
import {
	basename,
	delimiter,
	dirname,
	isAbsolute,
	join,
	posix,
	relative,
	resolve,
	sep,
} from "node:path";
import { z } from "zod";
import { scrubCommandOutput } from "./output-scrub";
import {
	findPlaceholders,
	inferAppKind,
	interviewRepo,
	renderContract,
} from "./runtime-verify-interview";

export {
	findPlaceholders,
	type PlaceholderFinding,
} from "./runtime-verify-interview";

// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const RUNTIME_VERIFY_DISCOVER_INVOCATION = "scripts/runtime-verify.ts discover";
// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const RUNTIME_VERIFY_SCAFFOLD_INVOCATION = "scripts/runtime-verify.ts scaffold";
// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const RUNTIME_VERIFY_RECORD_INVOCATION = "scripts/runtime-verify.ts record";
// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const RUNTIME_VERIFY_CHECK_INVOCATION = "scripts/runtime-verify.ts check";
// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const RUNTIME_VERIFY_DOCTOR_INVOCATION = "scripts/runtime-verify.ts doctor";

export const MAX_OUTPUT_BYTES = 8192;

export const APP_KINDS = ["cli", "web", "api", "service"] as const;
export type AppKind = (typeof APP_KINDS)[number];

export const VERIFY_RECIPE_KINDS = [
	"delivery-verify",
	"agent-skill",
	"host-skill",
	"script",
	"none",
] as const;
export type VerifyRecipeKind = (typeof VERIFY_RECIPE_KINDS)[number];

export const RUNTIME_VERIFY_STATUSES = [
	"passed",
	"failed",
	"skipped",
	"missing",
] as const;
export type RuntimeVerifyStatus = (typeof RUNTIME_VERIFY_STATUSES)[number];

export interface VerifyDiscoveryResult {
	ok: true;
	found: boolean;
	kind: VerifyRecipeKind;
	path: string | null;
	hostNeutral: boolean;
}

export interface ScaffoldOptions {
	appKind?: AppKind;
	force?: boolean;
	targetPath?: string;
}

export interface ScaffoldResult {
	ok: true;
	path: string;
	appKind: AppKind;
	overwritten: boolean;
	featureMapPath: string;
	featurePaths: string[];
	launchDetected: boolean;
}

export type RelevantVerifySurface = "user-facing" | "contract";

export interface ShouldRunOptions {
	surfaces?: readonly string[];
	changeDir?: string;
}

export interface ShouldRunResult {
	shouldRun: boolean;
	matchedSurfaces: RelevantVerifySurface[];
	detectedSurfaces: string[];
	reason: string;
}

const FEATURE_SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_FEATURES_CHECKED = 50;

const RevisionSchema = z.string().regex(/^[0-9a-f]{7,64}$/);

export const RuntimeVerifyArtifactSchema = z
	.object({
		version: z.literal(1).default(1),
		head: RevisionSchema,
		recipePath: z.string().min(1).nullable(),
		recipeKind: z.enum(VERIFY_RECIPE_KINDS).optional(),
		happyPathPassed: z.boolean(),
		failureCasePassed: z.boolean(),
		output: z
			.string()
			.refine((value) => Buffer.byteLength(value, "utf8") <= MAX_OUTPUT_BYTES, {
				message: `output exceeds maximum size of ${MAX_OUTPUT_BYTES} bytes`,
			}),
		truncated: z.boolean().optional(),
		status: z.enum(RUNTIME_VERIFY_STATUSES),
		reason: z.string().optional(),
		recordedAt: z.string().optional(),
		selfProofPassed: z.boolean().optional(),
		evidencePreservedAfterCleanup: z.boolean().optional(),
		featuresChecked: z
			.array(z.string().regex(FEATURE_SLUG_PATTERN))
			.max(MAX_FEATURES_CHECKED)
			.refine((items) => new Set(items).size === items.length, {
				message: "featuresChecked entries must be unique",
			})
			.optional(),
	})
	.strict()
	.superRefine((artifact, ctx) => {
		if (artifact.status === "passed") {
			if (!artifact.happyPathPassed || !artifact.failureCasePassed) {
				ctx.addIssue({
					code: "custom",
					path: ["status"],
					message:
						'status "passed" requires both happyPathPassed and failureCasePassed to be true',
				});
			}
			if (artifact.recipePath === null) {
				ctx.addIssue({
					code: "custom",
					path: ["recipePath"],
					message: 'status "passed" requires a non-null recipePath',
				});
			}
		}
		if (artifact.status === "passed") {
			if (artifact.selfProofPassed === false) {
				ctx.addIssue({
					code: "custom",
					path: ["selfProofPassed"],
					message: 'status "passed" cannot record selfProofPassed=false',
				});
			}
			if (artifact.evidencePreservedAfterCleanup === false) {
				ctx.addIssue({
					code: "custom",
					path: ["evidencePreservedAfterCleanup"],
					message:
						'status "passed" cannot record evidencePreservedAfterCleanup=false',
				});
			}
		}
		if (
			artifact.selfProofPassed === true &&
			(!artifact.happyPathPassed || !artifact.failureCasePassed)
		) {
			ctx.addIssue({
				code: "custom",
				path: ["selfProofPassed"],
				message:
					"selfProofPassed=true requires both happyPathPassed and failureCasePassed to be true",
			});
		}
		if (
			artifact.selfProofPassed === true &&
			(artifact.featuresChecked?.length ?? 0) === 0
		) {
			ctx.addIssue({
				code: "custom",
				path: ["featuresChecked"],
				message:
					"selfProofPassed=true requires at least one entry in featuresChecked",
			});
		}
		if (
			artifact.evidencePreservedAfterCleanup === true &&
			!artifact.output.trim()
		) {
			ctx.addIssue({
				code: "custom",
				path: ["evidencePreservedAfterCleanup"],
				message:
					"evidencePreservedAfterCleanup=true requires non-empty recorded output",
			});
		}
		if (
			artifact.status === "failed" &&
			artifact.happyPathPassed &&
			artifact.failureCasePassed &&
			!artifact.reason?.trim()
		) {
			ctx.addIssue({
				code: "custom",
				path: ["status"],
				message:
					'status "failed" requires either happyPathPassed=false, failureCasePassed=false, or a failure reason',
			});
		}
	});

export type RuntimeVerifyArtifact = z.infer<typeof RuntimeVerifyArtifactSchema>;

export interface RecordRuntimeVerifyInput {
	head: string;
	recipePath: string | null;
	recipeKind?: VerifyRecipeKind;
	happyPathPassed: boolean;
	failureCasePassed: boolean;
	output: string;
	status: "passed" | "failed" | "skipped";
	reason?: string;
	selfProofPassed?: boolean;
	evidencePreservedAfterCleanup?: boolean;
	featuresChecked?: string[];
	env?: Record<string, string | undefined>;
}

export interface RecordRuntimeVerifyResult {
	ok: true;
	path: string;
	artifact: RuntimeVerifyArtifact;
}

export interface CheckRuntimeVerifyOptions {
	repoRoot: string;
	changeName: string;
	head?: string;
	changeDir?: string;
	surfaces?: readonly string[];
}

export interface RuntimeVerifyCheckResult {
	ok: boolean;
	status: RuntimeVerifyStatus;
	shouldRun: boolean;
	matchedSurfaces: RelevantVerifySurface[];
	discovery: VerifyDiscoveryResult;
	artifactPath: string;
	artifact: RuntimeVerifyArtifact | null;
	stale: boolean;
	errors: string[];
	briefSection: "Verified" | "What the checks do not prove";
	briefSnippet: string;
}

interface DiscoveryCandidate {
	path: string;
	kind: Exclude<VerifyRecipeKind, "none">;
	hostNeutral: boolean;
}

const DISCOVERY_CANDIDATES: readonly DiscoveryCandidate[] = [
	{
		path: ".delivery/verify.md",
		kind: "delivery-verify",
		hostNeutral: true,
	},
	{
		path: ".agents/skills/verify/SKILL.md",
		kind: "agent-skill",
		hostNeutral: true,
	},
	{
		path: ".cursor/skills/verify/SKILL.md",
		kind: "host-skill",
		hostNeutral: false,
	},
	{
		path: ".claude/skills/verify/SKILL.md",
		kind: "host-skill",
		hostNeutral: false,
	},
	{
		path: "scripts/verify.sh",
		kind: "script",
		hostNeutral: true,
	},
	{
		path: "scripts/check.sh",
		kind: "script",
		hostNeutral: true,
	},
];

const SAFE_CHANGE_NAME = /^[A-Za-z0-9._-]+$/;

function toPosix(path: string): string {
	return path.split(sep).join("/");
}

export async function assertSafeRepoRoot(repoRoot: string): Promise<string> {
	if (!repoRoot || repoRoot.includes("\0")) {
		throw new Error(`invalid repository root: "${repoRoot}"`);
	}
	const absRoot = resolve(repoRoot);
	if (dirname(absRoot) === absRoot) {
		throw new Error(`invalid repository root: "${repoRoot}"`);
	}
	try {
		const info = await lstat(absRoot);
		if (info.isSymbolicLink() || !info.isDirectory()) {
			throw new Error(`invalid repository root: "${repoRoot}"`);
		}
	} catch (error) {
		if (error instanceof Error && error.message.startsWith("invalid ")) {
			throw error;
		}
		throw new Error(`invalid repository root: "${repoRoot}"`);
	}
	return absRoot;
}

export function assertSafeChangeName(changeName: string): string {
	const trimmed = changeName.trim();
	if (
		!trimmed ||
		trimmed === "." ||
		trimmed === ".." ||
		trimmed.includes("..") ||
		trimmed.includes("/") ||
		trimmed.includes("\\") ||
		!SAFE_CHANGE_NAME.test(trimmed)
	) {
		throw new Error(
			`invalid change name "${changeName}": must be a single safe path segment`,
		);
	}
	return trimmed;
}

function assertRelativePathInsideRoot(
	absRoot: string,
	relPath: string,
): { absPath: string; relPosix: string } {
	if (!relPath || relPath.includes("\0") || isAbsolute(relPath)) {
		throw new Error(`refusing path traversal outside repository: "${relPath}"`);
	}
	const normalizedParts = relPath.split(/[\\/]+/).filter(Boolean);
	if (
		normalizedParts.length === 0 ||
		normalizedParts.some((part) => part === "." || part === "..")
	) {
		throw new Error(`refusing path traversal outside repository: "${relPath}"`);
	}
	const absPath = resolve(absRoot, ...normalizedParts);
	const rel = relative(absRoot, absPath);
	if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
		throw new Error(`refusing path traversal outside repository: "${relPath}"`);
	}
	return { absPath, relPosix: toPosix(rel) };
}

async function isRegularSafeFileInsideRoot(
	absRoot: string,
	relPosix: string,
): Promise<boolean> {
	const segments = relPosix.split("/");
	let current = absRoot;
	for (let i = 0; i < segments.length; i += 1) {
		current = join(current, segments[i] as string);
		try {
			const info = await lstat(current);
			if (info.isSymbolicLink()) return false;
			if (i < segments.length - 1) {
				if (!info.isDirectory()) return false;
			} else if (!info.isFile()) {
				return false;
			}
		} catch {
			return false;
		}
	}
	return true;
}

export async function assertNoSymlinkAncestorsOrTarget(
	absRoot: string,
	relPosix: string,
): Promise<void> {
	const segments = relPosix.split("/");
	let current = absRoot;
	for (let i = 0; i < segments.length; i += 1) {
		current = join(current, segments[i] as string);
		try {
			const info = await lstat(current);
			if (info.isSymbolicLink()) {
				throw new Error(`refusing to access symlinked path: "${current}"`);
			}
			if (i < segments.length - 1 && !info.isDirectory()) {
				throw new Error(`expected directory at "${current}"`);
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				continue;
			}
			throw error;
		}
	}
}

export async function discoverVerifyRecipe(
	repoRoot: string,
): Promise<VerifyDiscoveryResult> {
	const absRoot = await assertSafeRepoRoot(repoRoot);
	for (const candidate of DISCOVERY_CANDIDATES) {
		if (await isRegularSafeFileInsideRoot(absRoot, candidate.path)) {
			return {
				ok: true,
				found: true,
				kind: candidate.kind,
				path: candidate.path,
				hostNeutral: candidate.hostNeutral,
			};
		}
	}
	return {
		ok: true,
		found: false,
		kind: "none",
		path: null,
		hostNeutral: false,
	};
}

export const DEFAULT_RECIPE_PATH = ".delivery/verify.md";

const REQUIRED_FEATURE_HEADINGS = [
	"sub-features",
	"how to get to it",
	"driving it with",
	"observable end state",
	"gotchas",
] as const;

const REQUIRED_RECIPE_SECTIONS = [
	"boot / start",
	"happy-path check",
	"expected-failure check",
	"cleanup",
	"self-proof",
	"evidence survives cleanup",
	"feature map",
] as const;

export function featureMapDirFor(recipeRel: string): string {
	const dir = posix.dirname(recipeRel);
	const base = posix.basename(recipeRel);
	const stem = base.replace(/\.[^.]+$/, "");
	const leaf = base === "SKILL.md" ? "features" : `${stem}/features`;
	return dir === "." ? leaf : `${dir}/${leaf}`;
}

function featureLinks(recipeRel: string): {
	recipeToFeatures: string;
	featuresToRecipe: string;
} {
	const base = posix.basename(recipeRel);
	if (base === "SKILL.md") {
		return {
			recipeToFeatures: "features/README.md",
			featuresToRecipe: `../${base}`,
		};
	}
	const stem = base.replace(/\.[^.]+$/, "");
	return {
		recipeToFeatures: `${stem}/features/README.md`,
		featuresToRecipe: `../../${base}`,
	};
}

export async function scaffoldVerifyContract(
	repoRoot: string,
	options: ScaffoldOptions = {},
): Promise<ScaffoldResult> {
	const absRoot = await assertSafeRepoRoot(repoRoot);
	if (
		options.appKind !== undefined &&
		!(APP_KINDS as readonly string[]).includes(options.appKind)
	) {
		throw new Error(
			`invalid app kind "${String(options.appKind)}": expected one of ${APP_KINDS.join(", ")}`,
		);
	}
	const targetRel = options.targetPath ?? DEFAULT_RECIPE_PATH;
	const target = assertRelativePathInsideRoot(absRoot, targetRel);
	await assertNoSymlinkAncestorsOrTarget(absRoot, target.relPosix);

	const profile = await interviewRepo(absRoot);
	const appKind: AppKind = options.appKind ?? inferAppKind(profile) ?? "cli";
	const links = featureLinks(target.relPosix);
	const rendered = renderContract({
		appKind,
		profile,
		recipePath: target.relPosix,
		recipeToFeaturesLink: links.recipeToFeatures,
		featuresToRecipeLink: links.featuresToRecipe,
		featureMapLabel: links.recipeToFeatures,
	});

	const featureDir = featureMapDirFor(target.relPosix);
	const files: { rel: string; content: string }[] = [
		{ rel: target.relPosix, content: rendered.recipe },
		{ rel: `${featureDir}/README.md`, content: rendered.readme },
		...rendered.features.map((feature) => ({
			rel: `${featureDir}/${feature.slug}.md`,
			content: feature.content,
		})),
	];

	const leaks = files.flatMap((file) =>
		findPlaceholders(file.content).map(
			(finding) => `${file.rel}:${finding.line} ${finding.token}`,
		),
	);
	if (leaks.length > 0) {
		throw new Error(
			`refusing to write a contract containing placeholder tokens: ${leaks.join(", ")}`,
		);
	}

	const resolved: {
		abs: string;
		rel: string;
		content: string;
		existed: boolean;
	}[] = [];
	for (const file of files) {
		const safe = assertRelativePathInsideRoot(absRoot, file.rel);
		await assertNoSymlinkAncestorsOrTarget(absRoot, safe.relPosix);
		let existed = false;
		try {
			const info = await lstat(safe.absPath);
			if (info.isSymbolicLink()) {
				throw new Error(`refusing to write symlinked path: "${safe.absPath}"`);
			}
			existed = true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		if (existed && !options.force) {
			throw new Error(
				`${safe.relPosix} already exists; pass --force to overwrite it`,
			);
		}
		resolved.push({
			abs: safe.absPath,
			rel: safe.relPosix,
			content: file.content,
			existed,
		});
	}

	for (const file of [...resolved].reverse()) {
		await mkdir(dirname(file.abs), { recursive: true });
		const tmpPath = `${file.abs}.${process.pid}.tmp`;
		await writeFile(tmpPath, file.content, "utf8");
		await rename(tmpPath, file.abs);
	}

	return {
		ok: true,
		path: target.relPosix,
		appKind,
		overwritten: resolved[0]?.existed ?? false,
		featureMapPath: `${featureDir}/README.md`,
		featurePaths: resolved.slice(2).map((file) => file.rel),
		launchDetected: rendered.launchDetected,
	};
}

function normalizeSurfaceToken(raw: string): string {
	const cleaned = raw
		.trim()
		.toLowerCase()
		.replace(/[\s_]+/g, "-");
	if (cleaned === "userfacing") return "user-facing";
	return cleaned;
}

function stripNonScopeSections(markdown: string): string {
	const lines = markdown.split(/\r?\n/);
	const kept: string[] = [];
	let skipLevel: number | null = null;
	for (const line of lines) {
		const heading = line.match(/^(#{1,6})\s+(.+?)\s*$/);
		if (heading) {
			const level = (heading[1] as string).length;
			const title = (heading[2] as string).toLowerCase();
			if (skipLevel !== null && level <= skipLevel) {
				skipLevel = null;
			}
			if (/^(?:out\s+of\s+scope|non[- ]goals?)\b/.test(title)) {
				skipLevel = level;
				continue;
			}
		}
		if (skipLevel === null) kept.push(line);
	}
	return kept.join("\n");
}

function lineDeclaresSurface(
	line: string,
	surfacePattern: RegExp,
	negatedPattern: RegExp,
): boolean {
	if (!surfacePattern.test(line)) return false;
	if (negatedPattern.test(line)) return false;
	return true;
}

const USER_FACING_PATTERN = /\buser[- ]facing\b/i;
const USER_FACING_NEGATED =
	/\b(?:no|not|without|non[- ]|zero|never)\s+(?:[^.\n]{0,25}\s+)?user[- ]facing\b|\bdoes\s+not\s+(?:touch|affect|change|declare)\s+[^.\n]{0,30}\buser[- ]facing\b/i;

const CONTRACT_PATTERN =
	/\bcontract(?:\s+(?:surface|endpoint|api|cli|schema|regression|change))?\b/i;
const CONTRACT_NEGATED =
	/\b(?:no|not|without|non[- ]|zero|never)\s+(?:[^.\n]{0,25}\s+)?contract\b|\bdoes\s+not\s+(?:touch|affect|change|declare)\s+[^.\n]{0,30}\bcontract\b/i;

function extractSurfacesFromMarkdown(
	markdown: string,
): RelevantVerifySurface[] {
	const body = stripNonScopeSections(markdown);
	const matched = new Set<RelevantVerifySurface>();
	let inFence = false;
	for (const rawLine of body.split(/\r?\n/)) {
		if (/^\s*```/.test(rawLine)) {
			inFence = !inFence;
			continue;
		}
		if (inFence) continue;
		const line = rawLine.trim();
		if (!line) continue;
		if (lineDeclaresSurface(line, USER_FACING_PATTERN, USER_FACING_NEGATED)) {
			matched.add("user-facing");
		}
		if (lineDeclaresSurface(line, CONTRACT_PATTERN, CONTRACT_NEGATED)) {
			matched.add("contract");
		}
	}
	return (["user-facing", "contract"] as const).filter((surface) =>
		matched.has(surface),
	);
}

export async function shouldRunRuntimeVerify(
	options: ShouldRunOptions,
): Promise<ShouldRunResult> {
	if (options.surfaces !== undefined) {
		const detectedSurfaces = Array.from(
			new Set(
				options.surfaces
					.map((entry) => normalizeSurfaceToken(entry))
					.filter(Boolean),
			),
		);
		const matchedSurfaces = (["user-facing", "contract"] as const).filter(
			(surface) => detectedSurfaces.includes(surface),
		);
		return {
			shouldRun: matchedSurfaces.length > 0,
			matchedSurfaces,
			detectedSurfaces,
			reason:
				matchedSurfaces.length > 0
					? `Change declares ${matchedSurfaces.join(" and ")} surface(s).`
					: "Change declares no user-facing or contract surface.",
		};
	}

	const matched = new Set<RelevantVerifySurface>();
	if (options.changeDir) {
		const absChangeDir = resolve(options.changeDir);
		for (const file of ["proposal.md", "design.md"]) {
			const fullPath = join(absChangeDir, file);
			try {
				const info = await lstat(fullPath);
				if (info.isSymbolicLink() || !info.isFile()) continue;
				const text = await readFile(fullPath, "utf8");
				for (const surface of extractSurfacesFromMarkdown(text)) {
					matched.add(surface);
				}
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
		}
	}

	const matchedSurfaces = (["user-facing", "contract"] as const).filter(
		(surface) => matched.has(surface),
	);
	return {
		shouldRun: matchedSurfaces.length > 0,
		matchedSurfaces,
		detectedSurfaces: [...matchedSurfaces],
		reason:
			matchedSurfaces.length > 0
				? `Change spec declares ${matchedSurfaces.join(" and ")} surface(s).`
				: "Change declares no user-facing or contract surface.",
	};
}

export function sliceUtf8ToMaxBytes(text: string, maxBytes: number): string {
	if (maxBytes <= 0) return "";
	if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
	// Binary search over code-unit length, then back off a lone high surrogate if split.
	let low = 0;
	let high = text.length;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		const candidate = text.slice(0, mid);
		if (Buffer.byteLength(candidate, "utf8") <= maxBytes) {
			low = mid;
		} else {
			high = mid - 1;
		}
	}
	let cut = low;
	if (cut > 0) {
		const code = text.charCodeAt(cut - 1);
		if (code >= 0xd800 && code <= 0xdbff) {
			cut -= 1;
		}
	}
	return text.slice(0, cut);
}

export function boundVerifyOutput(
	raw: string,
	env?: Record<string, string | undefined>,
): { output: string; truncated: boolean } {
	const scrubbed = scrubCommandOutput(raw, env);
	if (Buffer.byteLength(scrubbed, "utf8") <= MAX_OUTPUT_BYTES) {
		return { output: scrubbed, truncated: false };
	}
	const notice = `\n[output truncated to ${MAX_OUTPUT_BYTES} bytes]`;
	const budget = MAX_OUTPUT_BYTES - Buffer.byteLength(notice, "utf8");
	const clipped = sliceUtf8ToMaxBytes(scrubbed, budget);
	return {
		output: `${clipped}${notice}`,
		truncated: true,
	};
}

export function runtimeVerifyArtifactRelativePath(changeName: string): string {
	const safe = assertSafeChangeName(changeName);
	return `.review/${safe}/runtime-verify.json`;
}

export async function recordRuntimeVerify(
	repoRoot: string,
	changeName: string,
	input: RecordRuntimeVerifyInput,
): Promise<RecordRuntimeVerifyResult> {
	const absRoot = await assertSafeRepoRoot(repoRoot);
	const relPosix = runtimeVerifyArtifactRelativePath(changeName);
	const { absPath } = assertRelativePathInsideRoot(absRoot, relPosix);
	await assertNoSymlinkAncestorsOrTarget(absRoot, relPosix);

	const { output, truncated } = boundVerifyOutput(
		input.output,
		input.env ?? process.env,
	);
	const artifact = RuntimeVerifyArtifactSchema.parse({
		version: 1,
		head: input.head.trim(),
		recipePath: input.recipePath,
		...(input.recipeKind ? { recipeKind: input.recipeKind } : {}),
		happyPathPassed: input.happyPathPassed,
		failureCasePassed: input.failureCasePassed,
		output,
		...(truncated ? { truncated: true } : {}),
		status: input.status,
		...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
		...(input.selfProofPassed !== undefined
			? { selfProofPassed: input.selfProofPassed }
			: {}),
		...(input.evidencePreservedAfterCleanup !== undefined
			? { evidencePreservedAfterCleanup: input.evidencePreservedAfterCleanup }
			: {}),
		...(input.featuresChecked !== undefined
			? { featuresChecked: input.featuresChecked }
			: {}),
		recordedAt: new Date().toISOString(),
	});

	await mkdir(dirname(absPath), { recursive: true });
	const tmpPath = `${absPath}.${process.pid}.tmp`;
	await writeFile(tmpPath, `${JSON.stringify(artifact, null, 2)}\n`, "utf8");
	await rename(tmpPath, absPath);

	return {
		ok: true,
		path: relPosix,
		artifact,
	};
}

function describeProofClauses(artifact: RuntimeVerifyArtifact): string {
	const parts: string[] = [];
	if (artifact.selfProofPassed === true) parts.push("self-proof passed");
	if (artifact.evidencePreservedAfterCleanup === true) {
		parts.push("evidence preserved after cleanup");
	}
	if (artifact.featuresChecked && artifact.featuresChecked.length > 0) {
		parts.push(`features checked: ${artifact.featuresChecked.join(", ")}`);
	}
	return parts.length > 0 ? `; ${parts.join("; ")}` : "";
}

function describeFailedProof(artifact: RuntimeVerifyArtifact): string {
	const parts: string[] = [];
	if (artifact.selfProofPassed === false) parts.push("self-proof failed");
	if (artifact.evidencePreservedAfterCleanup === false) {
		parts.push("evidence was not preserved after cleanup");
	}
	return parts.length > 0 ? `; ${parts.join("; ")}` : "";
}

export function formatReadinessSnippet(params: {
	status: RuntimeVerifyStatus;
	shouldRun: boolean;
	matchedSurfaces: readonly RelevantVerifySurface[];
	discovery: VerifyDiscoveryResult;
	artifactPath: string;
	artifact: RuntimeVerifyArtifact | null;
	expectedHead?: string;
	stale: boolean;
}): { section: "Verified" | "What the checks do not prove"; snippet: string } {
	const shortExpected = params.expectedHead?.slice(0, 9);
	const shortArtifact = params.artifact?.head.slice(0, 9);

	if (params.status === "passed" && params.artifact && !params.stale) {
		const proof = describeProofClauses(params.artifact);
		return {
			section: "Verified",
			snippet: `Verified: pre-MR runtime verification passed at \`${shortArtifact}\` using \`${params.artifact.recipePath}\` (happy path and expected failure case${proof}; evidence: \`${params.artifactPath}\`).`,
		};
	}

	if (params.status === "failed" && params.artifact) {
		const happy = params.artifact.happyPathPassed ? "passed" : "failed";
		const failure = params.artifact.failureCasePassed ? "passed" : "failed";
		const detail = `${params.artifact.reason ? `; ${params.artifact.reason}` : ""}${describeFailedProof(params.artifact)}`;
		return {
			section: "What the checks do not prove",
			snippet: `Pre-MR runtime verification failed at \`${shortArtifact}\` using \`${params.artifact.recipePath ?? "unknown recipe"}\` (happy path: ${happy}, expected failure case: ${failure}${detail}; evidence: \`${params.artifactPath}\`).`,
		};
	}

	if (params.stale && params.artifact && shortExpected) {
		return {
			section: "What the checks do not prove",
			snippet: `Pre-MR runtime verification is stale at \`${shortExpected}\` (last recorded at \`${shortArtifact}\` in \`${params.artifactPath}\`); re-run \`${params.discovery.path ?? params.artifact.recipePath ?? ".delivery/verify.md"}\`.`,
		};
	}

	if (params.status === "skipped") {
		const why = params.artifact?.reason ? `: ${params.artifact.reason}` : "";
		return {
			section: "What the checks do not prove",
			snippet: `Pre-MR runtime verification was skipped${why} (evidence: \`${params.artifactPath}\`).`,
		};
	}

	if (!params.shouldRun) {
		return {
			section: "What the checks do not prove",
			snippet:
				"Pre-MR runtime verification was not run (change declares no user-facing or contract surface).",
		};
	}

	if (!params.discovery.found) {
		return {
			section: "What the checks do not prove",
			snippet:
				"Pre-MR runtime verification was not run: no runtime verification recipe was found (scaffold `.delivery/verify.md` via `/delivery init`).",
		};
	}

	const surfaceLabel =
		params.matchedSurfaces.length > 0
			? params.matchedSurfaces.join("/")
			: "user-facing/contract";
	return {
		section: "What the checks do not prove",
		snippet: `Pre-MR runtime verification was not run for this ${surfaceLabel} change (missing \`${params.artifactPath}\` from \`${params.discovery.path}\`).`,
	};
}

export async function checkRuntimeVerify(
	options: CheckRuntimeVerifyOptions,
): Promise<RuntimeVerifyCheckResult> {
	const absRoot = await assertSafeRepoRoot(options.repoRoot);
	const artifactPath = runtimeVerifyArtifactRelativePath(options.changeName);
	const { absPath } = assertRelativePathInsideRoot(absRoot, artifactPath);
	const discovery = await discoverVerifyRecipe(absRoot);
	const runDecision = await shouldRunRuntimeVerify({
		changeDir: options.changeDir,
		surfaces: options.surfaces,
	});

	await assertNoSymlinkAncestorsOrTarget(absRoot, artifactPath);

	let artifact: RuntimeVerifyArtifact | null = null;
	const errors: string[] = [];
	let exists = false;
	try {
		const info = await lstat(absPath);
		if (info.isSymbolicLink() || !info.isFile()) {
			errors.push(`artifact path is not a regular file: ${artifactPath}`);
		} else {
			exists = true;
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}

	if (exists) {
		try {
			const rawText = await readFile(absPath, "utf8");
			const decoded = JSON.parse(rawText);
			artifact = RuntimeVerifyArtifactSchema.parse(decoded);
		} catch (error) {
			errors.push(
				`invalid runtime verification artifact (${artifactPath}): ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}
	}

	const expectedHead = options.head?.trim() || undefined;
	const stale =
		artifact !== null &&
		expectedHead !== undefined &&
		artifact.head !== expectedHead;

	const status: RuntimeVerifyStatus =
		artifact === null || stale ? "missing" : artifact.status;

	const { section, snippet } = formatReadinessSnippet({
		status,
		shouldRun: runDecision.shouldRun,
		matchedSurfaces: runDecision.matchedSurfaces,
		discovery,
		artifactPath,
		artifact,
		expectedHead,
		stale,
	});

	return {
		ok: errors.length === 0,
		status,
		shouldRun: runDecision.shouldRun,
		matchedSurfaces: runDecision.matchedSurfaces,
		discovery,
		artifactPath,
		artifact,
		stale,
		errors,
		briefSection: section,
		briefSnippet: snippet,
	};
}

export interface DoctorCheck {
	id: string;
	ok: boolean;
	detail: string;
}

export interface DoctorResult {
	ok: boolean;
	recipePath: string | null;
	appKind: AppKind | null;
	checks: DoctorCheck[];
	problems: string[];
}

export interface DoctorOptions {
	pathEnv?: string;
}

export async function readSafeRegularFile(
	absRoot: string,
	relPosix: string,
): Promise<string | null> {
	if (!(await isRegularSafeFileInsideRoot(absRoot, relPosix))) return null;
	return readFile(join(absRoot, ...relPosix.split("/")), "utf8");
}

async function findOnPath(name: string, pathEnv: string): Promise<boolean> {
	for (const dir of pathEnv.split(delimiter)) {
		if (!dir) continue;
		const candidate = join(dir, name);
		try {
			const info = await stat(candidate);
			if (!info.isFile()) continue;
			await access(candidate, constants.X_OK);
			return true;
		} catch {
			// keep looking
		}
	}
	return false;
}

function sectionBody(content: string, heading: string): string | null {
	const lines = content.split(/\r?\n/);
	let capturing = false;
	let found = false;
	const body: string[] = [];
	let inFence = false;
	for (const line of lines) {
		if (/^\s*```/.test(line)) inFence = !inFence;
		const match = !inFence ? line.match(/^##\s+(.+?)\s*$/) : null;
		if (match) {
			if (capturing) break;
			if ((match[1] as string).trim().toLowerCase() === heading) {
				capturing = true;
				found = true;
			}
			continue;
		}
		if (capturing) body.push(line);
	}
	return found ? body.join("\n") : null;
}

function fencedCommandLines(body: string): string[] {
	const out: string[] = [];
	let inFence = false;
	for (const raw of body.split(/\r?\n/)) {
		if (/^\s*```/.test(raw)) {
			inFence = !inFence;
			continue;
		}
		if (!inFence) continue;
		const line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		out.push(line);
	}
	return out;
}

const ENV_ASSIGNMENTS = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+/;

function topLevelHeadings(content: string): Set<string> {
	const headings = new Set<string>();
	let inFence = false;
	for (const line of content.split(/\r?\n/)) {
		if (/^\s*```/.test(line)) inFence = !inFence;
		if (inFence) continue;
		const match = line.match(/^#{2,3}\s+(.+?)\s*$/);
		if (match) headings.add((match[1] as string).trim().toLowerCase());
	}
	return headings;
}

export async function doctorVerifyContract(
	repoRoot: string,
	options: DoctorOptions = {},
): Promise<DoctorResult> {
	const absRoot = await assertSafeRepoRoot(repoRoot);
	const pathEnv = options.pathEnv ?? process.env.PATH ?? "";
	const checks: DoctorCheck[] = [];
	const add = (id: string, ok: boolean, detail: string) => {
		checks.push({ id, ok, detail });
	};
	const finish = (
		recipePath: string | null,
		appKind: AppKind | null,
	): DoctorResult => ({
		ok: checks.every((check) => check.ok),
		recipePath,
		appKind,
		checks,
		problems: checks.filter((check) => !check.ok).map((check) => check.detail),
	});

	const discovery = await discoverVerifyRecipe(absRoot);
	if (!discovery.found || !discovery.path) {
		add(
			"recipe-found",
			false,
			"no runtime verification recipe was found (run `runtime-verify.ts scaffold` to generate one)",
		);
		return finish(null, null);
	}
	const recipePath = discovery.path;
	add("recipe-found", true, `recipe discovered at ${recipePath}`);

	const content = await readSafeRegularFile(absRoot, recipePath);
	if (content === null) {
		add(
			"recipe-readable",
			false,
			`recipe ${recipePath} is not a readable regular file`,
		);
		return finish(recipePath, null);
	}

	if (discovery.kind === "script") {
		const leaks = findPlaceholders(content).map(
			(finding) => `${recipePath}:${finding.line} ${finding.token}`,
		);
		add(
			"placeholders",
			leaks.length === 0,
			leaks.length === 0
				? "no placeholder tokens found"
				: `placeholder tokens found: ${leaks.join(", ")}`,
		);
		add(
			"feature-map",
			true,
			"not applicable: script recipes carry no feature map",
		);
		return finish(recipePath, null);
	}

	const kindMatch = content.match(/^App kind:\s*`(cli|web|api|service)`\s*$/m);
	const appKind = (kindMatch?.[1] as AppKind | undefined) ?? null;
	add(
		"app-kind",
		appKind !== null,
		appKind !== null
			? `app kind is ${appKind}`
			: 'recipe does not declare "App kind: `cli|web|api|service`"',
	);

	const headings = topLevelHeadings(content);
	const missingSections = REQUIRED_RECIPE_SECTIONS.filter(
		(name) => !headings.has(name),
	);
	add(
		"sections",
		missingSections.length === 0,
		missingSections.length === 0
			? "all required sections are present"
			: `recipe is missing required sections: ${missingSections.join(", ")}`,
	);

	const bootBody = sectionBody(content, "boot / start") ?? "";
	const bootLines = fencedCommandLines(bootBody);
	add(
		"launch-command",
		bootLines.length > 0,
		bootLines.length > 0
			? "Boot / Start declares concrete launch commands"
			: "Boot / Start declares no concrete launch command",
	);

	const targetProblems: string[] = [];
	let pkgScripts: Record<string, unknown> | null | undefined;
	let makefile: string | null | undefined;
	for (const raw of bootLines) {
		const line = raw.replace(ENV_ASSIGNMENTS, "");
		const scriptMatch = line.match(/^(?:bun|npm|pnpm)\s+run\s+([^\s]+)/);
		const yarnMatch = line.match(/^yarn\s+(?:run\s+)?([^\s]+)/);
		const yarnScript =
			yarnMatch && !["install", "add", "run"].includes(yarnMatch[1] as string)
				? (yarnMatch[1] as string)
				: null;
		const scriptName = scriptMatch?.[1] ?? yarnScript;
		if (scriptName) {
			if (pkgScripts === undefined) {
				const text = await readSafeRegularFile(absRoot, "package.json");
				try {
					pkgScripts =
						text === null
							? null
							: ((JSON.parse(text) as { scripts?: Record<string, unknown> })
									.scripts ?? {});
				} catch {
					pkgScripts = null;
				}
			}
			if (pkgScripts === null) {
				targetProblems.push(
					`launch command "${line}" needs a readable package.json`,
				);
			} else if (!(scriptName in pkgScripts)) {
				targetProblems.push(
					`package.json has no script "${scriptName}" used by "${line}"`,
				);
			}
			continue;
		}
		const fileMatch = line.match(
			/^(?:node|bun|python3?|npx tsx)\s+([^\s-][^\s]*\.(?:[cm]?[jt]sx?|py))\b/,
		);
		const relMatch = line.match(/^(\.\/[^\s]+)/);
		const filePath = fileMatch?.[1] ?? relMatch?.[1];
		if (filePath) {
			const normalized = posix.normalize(filePath.replace(/^\.\//, ""));
			if (
				normalized.startsWith("..") ||
				isAbsolute(normalized) ||
				!(await isRegularSafeFileInsideRoot(absRoot, normalized))
			) {
				targetProblems.push(
					`launch file "${filePath}" does not exist in the repository`,
				);
			}
			continue;
		}
		const makeMatch = line.match(/^make\s+([A-Za-z0-9_-]+)/);
		if (makeMatch) {
			if (makefile === undefined) {
				makefile =
					(await readSafeRegularFile(absRoot, "Makefile")) ??
					(await readSafeRegularFile(absRoot, "makefile"));
			}
			const target = makeMatch[1] as string;
			if (
				makefile === null ||
				!new RegExp(`^${target}\\s*:(?!=)`, "m").test(makefile)
			) {
				targetProblems.push(`Makefile has no target "${target}"`);
			}
		}
	}
	add(
		"launch-targets",
		targetProblems.length === 0,
		targetProblems.length === 0
			? "launch commands point at scripts and files that exist"
			: targetProblems.join("; "),
	);

	const required = [...content.matchAll(/Requires on PATH:\s*`([^`]+)`/g)].map(
		(match) => (match[1] as string).trim(),
	);
	const missingBins: string[] = [];
	const invalidBins: string[] = [];
	for (const name of required) {
		if (!/^[A-Za-z0-9._+-]+$/.test(name)) {
			invalidBins.push(name);
			continue;
		}
		if (!(await findOnPath(name, pathEnv))) missingBins.push(name);
	}
	const prereqProblems = [
		...invalidBins.map((name) => `invalid prerequisite name "${name}"`),
		...missingBins.map(
			(name) => `required command "${name}" was not found on PATH`,
		),
	];
	add(
		"prerequisites",
		prereqProblems.length === 0,
		prereqProblems.length === 0
			? required.length === 0
				? "no prerequisite commands declared"
				: `all ${required.length} prerequisite commands found on PATH`
			: prereqProblems.join("; "),
	);

	const mapDir = featureMapDirFor(recipePath);
	const links = featureLinks(recipePath);
	const mapProblems: string[] = [];
	const scanned: { rel: string; text: string }[] = [
		{ rel: recipePath, text: content },
	];
	const featureSection = sectionBody(content, "feature map");
	if (
		featureSection === null ||
		!featureSection.includes(links.recipeToFeatures)
	) {
		mapProblems.push(
			`recipe Feature map section does not link ${links.recipeToFeatures}`,
		);
	}
	const readmeRel = `${mapDir}/README.md`;
	const readme = await readSafeRegularFile(absRoot, readmeRel);
	if (readme === null) {
		mapProblems.push(`feature map index ${readmeRel} is missing`);
	} else {
		scanned.push({ rel: readmeRel, text: readme });
		const linked = [
			...new Set(
				[...readme.matchAll(/\]\(([A-Za-z0-9._-]+\.md)\)/g)]
					.map((match) => match[1] as string)
					.filter((name) => name !== "README.md"),
			),
		];
		if (linked.length === 0) {
			mapProblems.push(`${readmeRel} lists no feature files`);
		}
		for (const name of linked) {
			const rel = `${mapDir}/${name}`;
			const text = await readSafeRegularFile(absRoot, rel);
			if (text === null) {
				mapProblems.push(`feature file ${rel} is missing`);
				continue;
			}
			scanned.push({ rel, text });
			const have = topLevelHeadings(text);
			const absent = REQUIRED_FEATURE_HEADINGS.filter(
				(wanted) => ![...have].some((heading) => heading.startsWith(wanted)),
			);
			if (absent.length > 0) {
				mapProblems.push(`${rel} is missing sections: ${absent.join(", ")}`);
			}
		}
	}
	add(
		"feature-map",
		mapProblems.length === 0,
		mapProblems.length === 0
			? `feature map present at ${mapDir}/`
			: mapProblems.join("; "),
	);

	const leaks = scanned.flatMap((file) =>
		findPlaceholders(file.text).map(
			(finding) => `${file.rel}:${finding.line} ${finding.token}`,
		),
	);
	add(
		"placeholders",
		leaks.length === 0,
		leaks.length === 0
			? "no placeholder tokens found"
			: `placeholder tokens found: ${leaks.join(", ")}`,
	);

	return finish(recipePath, appKind);
}

const USAGE = [
	"usage: runtime-verify.ts discover <repoRoot>",
	"       runtime-verify.ts doctor <repoRoot>",
	"       runtime-verify.ts scaffold <repoRoot> [--app-kind <cli|web|api|service>] [--force]",
	"       runtime-verify.ts record <repoRoot> --change <name> --head <sha> --status <passed|failed|skipped> [--recipe <path>] [--happy-path <true|false>] [--failure-case <true|false>] [--output <text> | --output-file <path>] [--reason <text>] [--self-proof <true|false>] [--evidence-preserved <true|false>] [--features <csv>] [--input <json>]",
	"       runtime-verify.ts check <repoRoot> --change <name> [--head <sha>] [--change-dir <dir>] [--surfaces <csv>] [--format <json|brief>] [--require-passed] [--require-self-proof]",
].join("\n");

function parseBooleanFlag(flag: string, value: string | undefined): boolean {
	if (value === "true") return true;
	if (value === "false") return false;
	throw new Error(`${flag} requires "true" or "false"`);
}

function takeValue(
	args: readonly string[],
	index: number,
	flag: string,
): string {
	const value = args[index + 1];
	if (value === undefined) {
		throw new Error(`${flag} requires a value`);
	}
	return value;
}

export async function runRuntimeVerifyCli(
	args: readonly string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	const command = args[0];
	const repoRoot = args[1];
	if (!command || !repoRoot) {
		return { exitCode: 2, stdout: "", stderr: `${USAGE}\n` };
	}

	try {
		if (command === "discover") {
			if (args.length !== 2) {
				return { exitCode: 2, stdout: "", stderr: `${USAGE}\n` };
			}
			const result = await discoverVerifyRecipe(repoRoot);
			return {
				exitCode: 0,
				stdout: `${JSON.stringify(result, null, 2)}\n`,
				stderr: "",
			};
		}

		if (command === "doctor") {
			if (args.length !== 2) {
				return { exitCode: 2, stdout: "", stderr: `${USAGE}\n` };
			}
			const result = await doctorVerifyContract(repoRoot);
			return {
				exitCode: result.ok ? 0 : 1,
				stdout: `${JSON.stringify(result, null, 2)}\n`,
				stderr:
					result.problems.length > 0 ? `${result.problems.join("\n")}\n` : "",
			};
		}

		if (command === "scaffold") {
			let appKind: AppKind | undefined;
			let force = false;
			for (let i = 2; i < args.length; i += 1) {
				const token = args[i] ?? "";
				if (token === "--force") {
					force = true;
					continue;
				}
				if (token === "--app-kind") {
					const raw = takeValue(args, i, "--app-kind");
					if (!(APP_KINDS as readonly string[]).includes(raw)) {
						return {
							exitCode: 2,
							stdout: "",
							stderr: `invalid --app-kind "${raw}": expected ${APP_KINDS.join("|")}\n`,
						};
					}
					appKind = raw as AppKind;
					i += 1;
					continue;
				}
				return {
					exitCode: 2,
					stdout: "",
					stderr: `unknown argument: ${token}\n${USAGE}\n`,
				};
			}
			const result = await scaffoldVerifyContract(repoRoot, { appKind, force });
			return {
				exitCode: 0,
				stdout: `${JSON.stringify(result, null, 2)}\n`,
				stderr: "",
			};
		}

		if (command === "record") {
			let changeName: string | undefined;
			let head: string | undefined;
			let status: "passed" | "failed" | "skipped" | undefined;
			let recipePath: string | null = null;
			let happyPathPassed = false;
			let failureCasePassed = false;
			let output = "";
			let outputFile: string | undefined;
			let reason: string | undefined;
			let inputFile: string | undefined;
			let selfProofPassed: boolean | undefined;
			let evidencePreservedAfterCleanup: boolean | undefined;
			let featuresChecked: string[] | undefined;

			for (let i = 2; i < args.length; i += 1) {
				const token = args[i] ?? "";
				if (token === "--change") {
					changeName = takeValue(args, i, token);
					i += 1;
				} else if (token === "--head") {
					head = takeValue(args, i, token);
					i += 1;
				} else if (token === "--status") {
					const raw = takeValue(args, i, token);
					if (raw !== "passed" && raw !== "failed" && raw !== "skipped") {
						return {
							exitCode: 2,
							stdout: "",
							stderr: "--status must be passed, failed, or skipped\n",
						};
					}
					status = raw;
					i += 1;
				} else if (token === "--recipe") {
					const raw = takeValue(args, i, token);
					recipePath = raw === "null" || raw === "" ? null : raw;
					i += 1;
				} else if (token === "--happy-path") {
					happyPathPassed = parseBooleanFlag(token, takeValue(args, i, token));
					i += 1;
				} else if (token === "--failure-case") {
					failureCasePassed = parseBooleanFlag(
						token,
						takeValue(args, i, token),
					);
					i += 1;
				} else if (token === "--output") {
					output = takeValue(args, i, token);
					i += 1;
				} else if (token === "--output-file") {
					outputFile = takeValue(args, i, token);
					i += 1;
				} else if (token === "--reason") {
					reason = takeValue(args, i, token);
					i += 1;
				} else if (token === "--self-proof") {
					selfProofPassed = parseBooleanFlag(token, takeValue(args, i, token));
					i += 1;
				} else if (token === "--evidence-preserved") {
					evidencePreservedAfterCleanup = parseBooleanFlag(
						token,
						takeValue(args, i, token),
					);
					i += 1;
				} else if (token === "--features") {
					featuresChecked = takeValue(args, i, token)
						.split(",")
						.map((entry) => entry.trim())
						.filter(Boolean);
					i += 1;
				} else if (token === "--input") {
					inputFile = takeValue(args, i, token);
					i += 1;
				} else {
					return {
						exitCode: 2,
						stdout: "",
						stderr: `unknown argument: ${token}\n${USAGE}\n`,
					};
				}
			}

			if (inputFile) {
				const parsed = JSON.parse(await readFile(inputFile, "utf8")) as Partial<
					RecordRuntimeVerifyInput & { change?: string; changeName?: string }
				>;
				changeName = changeName ?? parsed.changeName ?? parsed.change;
				head = head ?? parsed.head;
				status = status ?? parsed.status;
				if (parsed.recipePath !== undefined) recipePath = parsed.recipePath;
				if (parsed.happyPathPassed !== undefined) {
					happyPathPassed = parsed.happyPathPassed;
				}
				if (parsed.failureCasePassed !== undefined) {
					failureCasePassed = parsed.failureCasePassed;
				}
				if (parsed.output !== undefined) output = parsed.output;
				if (parsed.reason !== undefined) reason = parsed.reason;
				selfProofPassed = selfProofPassed ?? parsed.selfProofPassed;
				evidencePreservedAfterCleanup =
					evidencePreservedAfterCleanup ?? parsed.evidencePreservedAfterCleanup;
				featuresChecked = featuresChecked ?? parsed.featuresChecked;
			}

			if (outputFile) {
				output = await readFile(outputFile, "utf8");
			}

			if (!changeName || !head || !status) {
				return { exitCode: 2, stdout: "", stderr: `${USAGE}\n` };
			}

			const result = await recordRuntimeVerify(repoRoot, changeName, {
				head,
				recipePath,
				happyPathPassed,
				failureCasePassed,
				output,
				status,
				reason,
				selfProofPassed,
				evidencePreservedAfterCleanup,
				featuresChecked,
			});
			return {
				exitCode: 0,
				stdout: `${JSON.stringify(result, null, 2)}\n`,
				stderr: "",
			};
		}

		if (command === "check") {
			let changeName: string | undefined;
			let head: string | undefined;
			let changeDir: string | undefined;
			let surfaces: string[] | undefined;
			let format: "json" | "brief" = "json";
			let requirePassed = false;
			let requireSelfProof = false;

			for (let i = 2; i < args.length; i += 1) {
				const token = args[i] ?? "";
				if (token === "--change") {
					changeName = takeValue(args, i, token);
					i += 1;
				} else if (token === "--head") {
					head = takeValue(args, i, token);
					i += 1;
				} else if (token === "--change-dir") {
					changeDir = takeValue(args, i, token);
					i += 1;
				} else if (token === "--surfaces") {
					const raw = takeValue(args, i, token);
					surfaces = raw
						.split(",")
						.map((entry) => entry.trim())
						.filter(Boolean);
					i += 1;
				} else if (token === "--format") {
					const raw = takeValue(args, i, token);
					if (raw !== "json" && raw !== "brief") {
						return {
							exitCode: 2,
							stdout: "",
							stderr: "--format must be json or brief\n",
						};
					}
					format = raw;
					i += 1;
				} else if (token === "--require-passed") {
					requirePassed = true;
				} else if (token === "--require-self-proof") {
					requireSelfProof = true;
				} else {
					return {
						exitCode: 2,
						stdout: "",
						stderr: `unknown argument: ${token}\n${USAGE}\n`,
					};
				}
			}

			if (!changeName) {
				return { exitCode: 2, stdout: "", stderr: `${USAGE}\n` };
			}

			const result = await checkRuntimeVerify({
				repoRoot,
				changeName,
				head,
				changeDir,
				surfaces,
			});

			const failedRequirement =
				requirePassed && result.shouldRun && result.status !== "passed";
			const failedSelfProof =
				requireSelfProof &&
				!(
					result.status === "passed" &&
					result.artifact?.selfProofPassed === true &&
					result.artifact.evidencePreservedAfterCleanup === true
				);
			const exitCode =
				!result.ok || failedRequirement || failedSelfProof ? 1 : 0;
			const stdout =
				format === "brief"
					? `${result.briefSnippet}\n`
					: `${JSON.stringify(result, null, 2)}\n`;
			const stderrLines = [...result.errors];
			if (failedSelfProof) {
				stderrLines.push(
					"self-proof required: artifact must record selfProofPassed=true and evidencePreservedAfterCleanup=true at this head",
				);
			}
			const stderr =
				stderrLines.length > 0 ? `${stderrLines.join("\n")}\n` : "";
			return { exitCode, stdout, stderr };
		}

		return { exitCode: 2, stdout: "", stderr: `${USAGE}\n` };
	} catch (error) {
		return {
			exitCode: 1,
			stdout: "",
			stderr: `${error instanceof Error ? error.message : String(error)}\n`,
		};
	}
}

if (import.meta.main) {
	const result = await runRuntimeVerifyCli(process.argv.slice(2));
	if (result.stdout) process.stdout.write(result.stdout);
	if (result.stderr) process.stderr.write(result.stderr);
	process.exit(result.exitCode);
}
