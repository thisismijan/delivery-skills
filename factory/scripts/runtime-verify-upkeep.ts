import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { scrubCommandOutput } from "./output-scrub";
import {
	assertNoSymlinkAncestorsOrTarget,
	assertSafeChangeName,
	assertSafeRepoRoot,
	discoverVerifyRecipe,
	featureMapDirFor,
	readSafeRegularFile,
	sliceUtf8ToMaxBytes,
} from "./runtime-verify";
import { safeGit } from "./safe-git";

// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const RUNTIME_VERIFY_UPKEEP_PLAN_INVOCATION = "scripts/runtime-verify-upkeep.ts plan";
// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const RUNTIME_VERIFY_UPKEEP_TRIAGE_INVOCATION = "scripts/runtime-verify-upkeep.ts triage";
// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const RUNTIME_VERIFY_UPKEEP_CHECK_INVOCATION = "scripts/runtime-verify-upkeep.ts check";

export const UPKEEP_CLASSIFICATIONS = [
	"doc-drift",
	"harness-gap",
	"product-regression",
] as const;
export type UpkeepClassification = (typeof UPKEEP_CLASSIFICATIONS)[number];

export const UPKEEP_FEATURE_STATUSES = ["drifted", "stale", "clean"] as const;
export type UpkeepFeatureStatus = (typeof UPKEEP_FEATURE_STATUSES)[number];

export const MAX_UPKEEP_FINDINGS = 20;
export const MAX_UPKEEP_REPORT_BYTES = 48 * 1024;
const MAX_FEATURE_FILE_BYTES = 256 * 1024;
const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_REFS_PER_FEATURE = 200;
const MAX_UNMAPPED_CHANGES = 200;
const MAX_FEATURES = 100;
const FIELD_LIMITS = {
	feature: 100,
	behavior: 300,
	evidence: 500,
	proposal: 300,
} as const;

const SAFE_FEATURE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
const SAFE_REF_NAME = /^[A-Za-z0-9._@-]+$/;
const SAFE_GIT_REF = /^[A-Za-z0-9_][A-Za-z0-9._/@~^-]*$/;
const REF_EXTENSIONS = new Set([
	"ts",
	"tsx",
	"js",
	"jsx",
	"mjs",
	"cjs",
	"py",
	"rb",
	"go",
	"rs",
	"java",
	"kt",
	"swift",
	"php",
	"cs",
	"c",
	"cpp",
	"h",
	"hpp",
	"sh",
	"bash",
	"zsh",
	"json",
	"yaml",
	"yml",
	"toml",
	"md",
	"mdx",
	"html",
	"css",
	"scss",
	"vue",
	"svelte",
	"sql",
	"lock",
	"txt",
	"ini",
	"cfg",
	"mk",
	"gradle",
]);
const IGNORED_CHANGE_PREFIXES = [".git/", ".review/", "node_modules/"];

export type UpkeepScanPhase = "start" | "end";

export interface ScanFeatureDriftOptions {
	changedFiles?: readonly string[];
	sinceRef?: string;
	onFeatureScan?: (event: {
		feature: string;
		phase: UpkeepScanPhase;
	}) => void | Promise<void>;
}

export interface FeatureDriftEntry {
	feature: string;
	file: string;
	status: UpkeepFeatureStatus;
	references: string[];
	changedReferences: string[];
	missingReferences: string[];
	refusedReferences: string[];
}

export interface UpkeepPlanStep {
	order: number;
	feature: string;
	file: string;
	status: UpkeepFeatureStatus;
	liveCheck: "required";
	reason: string;
}

export interface FeatureDriftScan {
	ok: true;
	scanMode: "parallel";
	executionMode: "serial";
	recipePath: string;
	featureMapPath: string;
	changedFiles: string[];
	features: FeatureDriftEntry[];
	plan: UpkeepPlanStep[];
	unmappedChanges: string[];
	unmappedChangesTruncated: boolean;
	summary: Record<UpkeepFeatureStatus, number>;
}

function toPosixRel(raw: string): string {
	return raw.replaceAll("\\", "/");
}

export function normalizeChangedPath(raw: string): string {
	if (
		typeof raw !== "string" ||
		raw.length === 0 ||
		raw.includes("\0") ||
		raw.includes("\\") ||
		isAbsolute(raw) ||
		raw.startsWith("/")
	) {
		throw new Error(`refusing path traversal outside repository: "${raw}"`);
	}
	const parts = raw.split("/").filter((part) => part !== "" && part !== ".");
	if (parts.length === 0 || parts.some((part) => part === "..")) {
		throw new Error(`refusing path traversal outside repository: "${raw}"`);
	}
	return parts.join("/");
}

function gitChangedFiles(absRoot: string, sinceRef: string): string[] {
	if (!SAFE_GIT_REF.test(sinceRef) || sinceRef.includes("..")) {
		throw new Error(`invalid --since ref "${sinceRef}"`);
	}
	const run = safeGit(absRoot, [
		"diff",
		"--name-only",
		"--no-renames",
		"-z",
		sinceRef,
		"--",
	]);
	if (run.code !== 0) {
		throw new Error(
			run.stderr.trim() || `git diff against "${sinceRef}" failed`,
		);
	}
	return run.stdout
		.split("\0")
		.filter((entry) => entry.length > 0)
		.map((entry) => normalizeChangedPath(entry));
}

function stripFencedBlocks(markdown: string): string {
	return markdown.replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm, "");
}

interface ExtractedRefs {
	safe: string[];
	refused: string[];
}

export function extractSourceReferences(markdown: string): ExtractedRefs {
	const safe = new Set<string>();
	const refused = new Set<string>();
	for (const match of stripFencedBlocks(markdown).matchAll(/`([^`\n]+)`/g)) {
		let token = (match[1] as string).trim();
		token = token.replace(/:\d+(?::\d+)?$/, "");
		if (token === "" || /\s/.test(token) || token.startsWith("/")) continue;
		if (token.startsWith("-") || token.startsWith("$")) continue;
		if (!/^[A-Za-z0-9._@/-]+$/.test(token)) continue;
		const hasSlash = token.includes("/");
		const parts = token.split("/").filter((part) => part !== "");
		if (parts.some((part) => part === "..")) {
			if (hasSlash) refused.add(token);
			continue;
		}
		const cleaned = parts.filter((part) => part !== ".");
		if (cleaned.length === 0) continue;
		const last = cleaned[cleaned.length - 1] as string;
		const ext = /\.([A-Za-z][A-Za-z0-9]{0,7})$/.exec(last)?.[1]?.toLowerCase();
		const pathLike = cleaned.length > 1 || (ext && REF_EXTENSIONS.has(ext));
		if (!pathLike) continue;
		if (!cleaned.every((part) => SAFE_REF_NAME.test(part))) continue;
		safe.add(cleaned.join("/"));
		if (safe.size >= MAX_REFS_PER_FEATURE) break;
	}
	return { safe: [...safe], refused: [...refused] };
}

async function referenceState(
	absRoot: string,
	rel: string,
): Promise<"present" | "missing" | "unsafe"> {
	let current = absRoot;
	for (const segment of rel.split("/")) {
		current = join(current, segment);
		try {
			const info = await lstat(current);
			if (info.isSymbolicLink()) return "unsafe";
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "ENOENT" || code === "ENOTDIR") return "missing";
			throw error;
		}
	}
	return "present";
}

function referenceMatches(reference: string, changed: string): boolean {
	return changed === reference || changed.startsWith(`${reference}/`);
}

async function scanOneFeature(
	absRoot: string,
	mapDir: string,
	fileName: string,
	changed: readonly string[],
	hook: ScanFeatureDriftOptions["onFeatureScan"],
): Promise<FeatureDriftEntry> {
	const feature = fileName.replace(/\.md$/, "");
	const rel = `${mapDir}/${fileName}`;
	await hook?.({ feature, phase: "start" });
	await assertNoSymlinkAncestorsOrTarget(absRoot, rel);
	const text = await readSafeRegularFile(absRoot, rel);
	if (text === null) {
		throw new Error(`feature file ${rel} is missing; run doctor first`);
	}
	if (Buffer.byteLength(text, "utf8") > MAX_FEATURE_FILE_BYTES) {
		throw new Error(
			`feature file ${rel} exceeds ${MAX_FEATURE_FILE_BYTES} bytes`,
		);
	}
	const refs = extractSourceReferences(text);
	const changedReferences: string[] = [];
	const missingReferences: string[] = [];
	const refusedReferences = [...refs.refused];
	for (const reference of refs.safe) {
		if (changed.some((entry) => referenceMatches(reference, entry))) {
			changedReferences.push(reference);
			continue;
		}
		const state = await referenceState(absRoot, reference);
		if (state === "missing") missingReferences.push(reference);
		else if (state === "unsafe") refusedReferences.push(reference);
	}
	const status: UpkeepFeatureStatus =
		changedReferences.length > 0
			? "drifted"
			: missingReferences.length > 0 || refusedReferences.length > 0
				? "stale"
				: "clean";
	await hook?.({ feature, phase: "end" });
	return {
		feature,
		file: rel,
		status,
		references: refs.safe,
		changedReferences,
		missingReferences,
		refusedReferences,
	};
}

function planReason(entry: FeatureDriftEntry): string {
	if (entry.status === "drifted") {
		return `source changed: ${entry.changedReferences.join(", ")}`;
	}
	if (entry.status === "stale") {
		return [
			...entry.missingReferences.map((ref) => `missing ${ref}`),
			...entry.refusedReferences.map((ref) => `refused ${ref}`),
		].join(", ");
	}
	return "source unchanged; the live pass is still required";
}

export async function scanFeatureDrift(
	repoRoot: string,
	options: ScanFeatureDriftOptions = {},
): Promise<FeatureDriftScan> {
	const absRoot = await assertSafeRepoRoot(repoRoot);
	if (options.changedFiles === undefined && options.sinceRef === undefined) {
		throw new Error("scanFeatureDrift needs changedFiles or sinceRef");
	}
	const changed = new Set<string>();
	for (const raw of options.changedFiles ?? []) {
		changed.add(normalizeChangedPath(toPosixRel(raw)));
	}
	if (options.sinceRef !== undefined) {
		for (const entry of gitChangedFiles(absRoot, options.sinceRef)) {
			changed.add(entry);
		}
	}
	const changedFiles = [...changed].sort();

	const discovery = await discoverVerifyRecipe(absRoot);
	if (!discovery.found || discovery.path === null) {
		throw new Error(
			"no runtime verification recipe found; generate one with runtime-verify.ts scaffold",
		);
	}
	const mapDir = featureMapDirFor(discovery.path);
	const readmeRel = `${mapDir}/README.md`;
	await assertNoSymlinkAncestorsOrTarget(absRoot, readmeRel);
	const readme = await readSafeRegularFile(absRoot, readmeRel);
	if (readme === null) {
		throw new Error(
			`feature map index ${readmeRel} is missing; run doctor first`,
		);
	}
	const names = [
		...new Set(
			[...readme.matchAll(/\]\(([^)\s]+)\)/g)]
				.map((match) => (match[1] as string).split("#")[0] as string)
				.filter((name) => name !== "README.md" && SAFE_FEATURE_FILE.test(name)),
		),
	];
	if (names.length === 0) {
		throw new Error(`${readmeRel} lists no feature files`);
	}
	if (names.length > MAX_FEATURES) {
		throw new Error(
			`${readmeRel} lists more than ${MAX_FEATURES} feature files`,
		);
	}

	const features = await Promise.all(
		names.map((name) =>
			scanOneFeature(
				absRoot,
				mapDir,
				name,
				changedFiles,
				options.onFeatureScan,
			),
		),
	);

	const rank: Record<UpkeepFeatureStatus, number> = {
		drifted: 0,
		stale: 1,
		clean: 2,
	};
	const plan: UpkeepPlanStep[] = features
		.map((entry, index) => ({ entry, index }))
		.sort(
			(a, b) =>
				rank[a.entry.status] - rank[b.entry.status] || a.index - b.index,
		)
		.map(({ entry }, order) => ({
			order: order + 1,
			feature: entry.feature,
			file: entry.file,
			status: entry.status,
			liveCheck: "required" as const,
			reason: planReason(entry),
		}));

	const mapped = changedFiles.filter((file) =>
		features.some((entry) =>
			entry.references.some((reference) => referenceMatches(reference, file)),
		),
	);
	const unmapped = changedFiles.filter(
		(file) =>
			!mapped.includes(file) &&
			!file.startsWith(`${mapDir}/`) &&
			!IGNORED_CHANGE_PREFIXES.some((prefix) => file.startsWith(prefix)),
	);

	const summary: Record<UpkeepFeatureStatus, number> = {
		drifted: 0,
		stale: 0,
		clean: 0,
	};
	for (const entry of features) summary[entry.status] += 1;

	return {
		ok: true,
		scanMode: "parallel",
		executionMode: "serial",
		recipePath: discovery.path,
		featureMapPath: readmeRel,
		changedFiles,
		features,
		plan,
		unmappedChanges: unmapped.slice(0, MAX_UNMAPPED_CHANGES),
		unmappedChangesTruncated: unmapped.length > MAX_UNMAPPED_CHANGES,
		summary,
	};
}

export function normalizeUpkeepClassification(raw: unknown): unknown {
	if (typeof raw !== "string") return raw;
	return raw
		.trim()
		.toLowerCase()
		.replace(/[\s_]+/g, "-");
}

const requiredText = (label: string) =>
	z
		.string({ required_error: `${label} is required` })
		.refine((value) => value.trim().length > 0, {
			message: `${label} must not be empty`,
		});

const ClassificationSchema = z.preprocess(
	normalizeUpkeepClassification,
	z.enum(UPKEEP_CLASSIFICATIONS, {
		errorMap: () => ({
			message: `classification must be one of ${UPKEEP_CLASSIFICATIONS.join(", ")}`,
		}),
	}),
);

export const UpkeepTriageSchema = z
	.object({
		feature: requiredText("feature"),
		classification: ClassificationSchema,
		observedBehavior: requiredText("observedBehavior"),
		expectedBehavior: requiredText("expectedBehavior"),
		evidence: requiredText("evidence"),
		mayRewriteExpectation: z.boolean().optional(),
		proposedExpectationChange: z.string().optional(),
		updatesFeatureDoc: z.boolean().optional(),
	})
	.strict()
	.superRefine((finding, ctx) => {
		const proposes =
			(finding.proposedExpectationChange ?? "").trim().length > 0;
		if (finding.classification === "product-regression") {
			if (finding.mayRewriteExpectation === true || proposes) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message:
						"a product-regression never rewrites expectations; report it and leave the feature doc unchanged",
				});
			}
			if (finding.updatesFeatureDoc === true) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message:
						"a product-regression never updates the feature doc to match the broken behavior",
				});
			}
		}
		if (finding.classification === "harness-gap" && proposes) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"a harness-gap fix changes the harness, never the expected behavior",
			});
		}
	});
export type UpkeepFindingInput = z.input<typeof UpkeepTriageSchema>;

export const UPKEEP_ALLOWED_ACTIONS = {
	"doc-drift": "update-feature-doc",
	"harness-gap": "fix-harness",
	"product-regression": "report-only",
} as const satisfies Record<UpkeepClassification, string>;

const TriageEntrySchema = z
	.object({
		feature: z.string().min(1),
		classification: z.enum(UPKEEP_CLASSIFICATIONS),
		observedBehavior: z.string().min(1),
		expectedBehavior: z.string().min(1),
		evidence: z.string().min(1),
		mayRewriteExpectation: z.boolean(),
		allowedAction: z.enum(["update-feature-doc", "fix-harness", "report-only"]),
		proposedExpectationChange: z.string().optional(),
		updatesFeatureDoc: z.boolean().optional(),
	})
	.strict()
	.superRefine((entry, ctx) => {
		if (UPKEEP_ALLOWED_ACTIONS[entry.classification] !== entry.allowedAction) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: `allowedAction ${entry.allowedAction} does not match ${entry.classification}`,
			});
		}
		if (
			entry.classification !== "doc-drift" &&
			entry.mayRewriteExpectation !== false
		) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: `${entry.classification} must set mayRewriteExpectation to false`,
			});
		}
	});
export type UpkeepTriageEntry = z.infer<typeof TriageEntrySchema>;

export const UpkeepReportSchema = z
	.object({
		version: z.literal(1).default(1),
		recordedAt: z.string().optional(),
		findings: z.array(TriageEntrySchema).max(MAX_UPKEEP_FINDINGS),
		counts: z
			.object({
				"doc-drift": z.number().int().min(0),
				"harness-gap": z.number().int().min(0),
				"product-regression": z.number().int().min(0),
			})
			.strict(),
		hasProductRegression: z.boolean(),
	})
	.strict()
	.superRefine((report, ctx) => {
		for (const name of UPKEEP_CLASSIFICATIONS) {
			const actual = report.findings.filter(
				(entry) => entry.classification === name,
			).length;
			if (report.counts[name] !== actual) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message: `counts.${name} is ${report.counts[name]} but ${actual} findings carry it`,
				});
			}
		}
		const regressions = report.counts["product-regression"] > 0;
		if (report.hasProductRegression !== regressions) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: "hasProductRegression does not match the findings",
			});
		}
	});
export type UpkeepReport = z.infer<typeof UpkeepReportSchema>;

export function classifyUpkeepFinding(finding: unknown): UpkeepTriageEntry {
	const parsed = UpkeepTriageSchema.safeParse(finding);
	if (!parsed.success) {
		throw new Error(
			`invalid upkeep finding: ${parsed.error.issues
				.map(
					(issue) => `${issue.path.join(".") || "finding"}: ${issue.message}`,
				)
				.join("; ")}`,
		);
	}
	const value = parsed.data;
	const proposal = (value.proposedExpectationChange ?? "").trim();
	return {
		feature: value.feature.trim(),
		classification: value.classification,
		observedBehavior: value.observedBehavior.trim(),
		expectedBehavior: value.expectedBehavior.trim(),
		evidence: value.evidence.trim(),
		mayRewriteExpectation: value.classification === "doc-drift",
		allowedAction: UPKEEP_ALLOWED_ACTIONS[value.classification],
		...(value.classification === "doc-drift" && proposal
			? { proposedExpectationChange: proposal }
			: {}),
		...(value.updatesFeatureDoc === true && value.classification === "doc-drift"
			? { updatesFeatureDoc: true }
			: {}),
	};
}

export function assertNoSilentMasking(report: unknown): void {
	const findings = (report as { findings?: unknown } | null)?.findings;
	if (!Array.isArray(findings)) {
		throw new Error("upkeep report has no findings array");
	}
	const offenders: string[] = [];
	for (const raw of findings) {
		const entry = (raw ?? {}) as Record<string, unknown>;
		if (
			normalizeUpkeepClassification(entry.classification) !==
			"product-regression"
		) {
			continue;
		}
		const feature =
			typeof entry.feature === "string" ? entry.feature : "unknown";
		const proposal =
			typeof entry.proposedExpectationChange === "string"
				? entry.proposedExpectationChange.trim()
				: "";
		if (
			entry.mayRewriteExpectation !== false ||
			proposal.length > 0 ||
			entry.updatesFeatureDoc === true
		) {
			offenders.push(feature);
		}
	}
	if (offenders.length > 0) {
		throw new Error(
			`silent masking refused: product-regression finding(s) propose rewriting expectations (${offenders.join(", ")})`,
		);
	}
}

function boundField(
	value: string,
	maxBytes: number,
	env?: Record<string, string | undefined>,
): string {
	const scrubbed = scrubCommandOutput(value, env);
	if (Buffer.byteLength(scrubbed, "utf8") <= maxBytes) return scrubbed;
	const notice = " [truncated]";
	return `${sliceUtf8ToMaxBytes(scrubbed, maxBytes - notice.length)}${notice}`;
}

function sanitizeEntry(
	entry: UpkeepTriageEntry,
	env?: Record<string, string | undefined>,
): UpkeepTriageEntry {
	const next: UpkeepTriageEntry = {
		...entry,
		feature: boundField(entry.feature, FIELD_LIMITS.feature, env),
		observedBehavior: boundField(
			entry.observedBehavior,
			FIELD_LIMITS.behavior,
			env,
		),
		expectedBehavior: boundField(
			entry.expectedBehavior,
			FIELD_LIMITS.behavior,
			env,
		),
		evidence: boundField(entry.evidence, FIELD_LIMITS.evidence, env),
	};
	if (entry.proposedExpectationChange !== undefined) {
		next.proposedExpectationChange = boundField(
			entry.proposedExpectationChange,
			FIELD_LIMITS.proposal,
			env,
		);
	}
	return next;
}

function countFindings(
	findings: readonly UpkeepTriageEntry[],
): UpkeepReport["counts"] {
	const counts = { "doc-drift": 0, "harness-gap": 0, "product-regression": 0 };
	for (const entry of findings) counts[entry.classification] += 1;
	return counts;
}

export function buildUpkeepReport(
	findings: readonly unknown[],
	env?: Record<string, string | undefined>,
): UpkeepReport {
	if (!Array.isArray(findings)) {
		throw new Error("upkeep findings must be an array");
	}
	if (findings.length > MAX_UPKEEP_FINDINGS) {
		throw new Error(
			`too many upkeep findings (${findings.length}); the limit is ${MAX_UPKEEP_FINDINGS}`,
		);
	}
	const errors: string[] = [];
	const entries: UpkeepTriageEntry[] = [];
	findings.forEach((raw, index) => {
		try {
			entries.push(sanitizeEntry(classifyUpkeepFinding(raw), env));
		} catch (error) {
			errors.push(
				`finding ${index}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	});
	if (errors.length > 0) throw new Error(errors.join("\n"));
	const report: UpkeepReport = {
		version: 1,
		findings: entries,
		counts: countFindings(entries),
		hasProductRegression: entries.some(
			(entry) => entry.classification === "product-regression",
		),
	};
	assertNoSilentMasking(report);
	return report;
}

export function upkeepReportRelativePath(changeName: string): string {
	return `.review/${assertSafeChangeName(changeName)}/runtime-verify-upkeep.json`;
}

export interface RecordUpkeepResult {
	ok: true;
	path: string;
	bytes: number;
	report: UpkeepReport;
}

export async function recordUpkeepReport(
	repoRoot: string,
	changeName: string,
	report: unknown,
	env?: Record<string, string | undefined>,
): Promise<RecordUpkeepResult> {
	const absRoot = await assertSafeRepoRoot(repoRoot);
	const rel = upkeepReportRelativePath(changeName);
	assertNoSilentMasking(report);
	const parsed = UpkeepReportSchema.parse(report);
	const entries = parsed.findings.map((entry) => sanitizeEntry(entry, env));
	const finalReport: UpkeepReport = {
		...parsed,
		version: 1,
		recordedAt: new Date().toISOString(),
		findings: entries,
		counts: countFindings(entries),
		hasProductRegression: entries.some(
			(entry) => entry.classification === "product-regression",
		),
	};
	assertNoSilentMasking(finalReport);
	const body = `${JSON.stringify(finalReport, null, 2)}\n`;
	const bytes = Buffer.byteLength(body, "utf8");
	if (bytes > MAX_UPKEEP_REPORT_BYTES) {
		throw new Error(
			`upkeep report is ${bytes} bytes; the limit is ${MAX_UPKEEP_REPORT_BYTES}`,
		);
	}
	await assertNoSymlinkAncestorsOrTarget(absRoot, rel);
	const absPath = join(absRoot, ...rel.split("/"));
	await mkdir(join(absPath, ".."), { recursive: true });
	await assertNoSymlinkAncestorsOrTarget(absRoot, rel);
	const tmp = `${absPath}.${process.pid}.tmp`;
	await writeFile(tmp, body, { flag: "wx" });
	await rename(tmp, absPath);
	return { ok: true, path: rel, bytes, report: finalReport };
}

export interface CheckUpkeepOptions {
	requireNoRegression?: boolean;
}

export interface UpkeepCheckResult {
	ok: boolean;
	errors: string[];
	counts: UpkeepReport["counts"] | null;
	hasProductRegression: boolean;
}

async function readBoundedRegularFile(
	path: string,
	label: string,
): Promise<string> {
	const info = await lstat(path);
	if (info.isSymbolicLink()) {
		throw new Error(`refusing to read symlinked ${label}: "${path}"`);
	}
	if (!info.isFile())
		throw new Error(`${label} is not a regular file: "${path}"`);
	if (info.size > MAX_INPUT_BYTES) {
		throw new Error(`${label} exceeds ${MAX_INPUT_BYTES} bytes`);
	}
	return readFile(path, "utf8");
}

export async function checkUpkeepReport(
	reportPath: string,
	options: CheckUpkeepOptions = {},
): Promise<UpkeepCheckResult> {
	const errors: string[] = [];
	let raw: unknown;
	try {
		raw = JSON.parse(
			await readBoundedRegularFile(resolve(reportPath), "upkeep report"),
		);
	} catch (error) {
		return {
			ok: false,
			errors: [error instanceof Error ? error.message : String(error)],
			counts: null,
			hasProductRegression: false,
		};
	}
	try {
		assertNoSilentMasking(raw);
	} catch (error) {
		errors.push(error instanceof Error ? error.message : String(error));
	}
	const parsed = UpkeepReportSchema.safeParse(raw);
	if (!parsed.success) {
		errors.push(
			...parsed.error.issues.map(
				(issue) => `${issue.path.join(".") || "report"}: ${issue.message}`,
			),
		);
		return { ok: false, errors, counts: null, hasProductRegression: false };
	}
	const report = parsed.data;
	for (const [index, entry] of report.findings.entries()) {
		for (const field of [
			"feature",
			"observedBehavior",
			"expectedBehavior",
			"evidence",
		] as const) {
			if (scrubCommandOutput(entry[field]) !== entry[field]) {
				errors.push(
					`findings.${index}.${field} contains unscrubbed secret-like content`,
				);
			}
		}
	}
	if (options.requireNoRegression && report.hasProductRegression) {
		errors.push(
			"product regression reported: fix the product, do not rewrite verification",
		);
	}
	return {
		ok: errors.length === 0,
		errors,
		counts: report.counts,
		hasProductRegression: report.hasProductRegression,
	};
}

const USAGE = [
	"usage: runtime-verify-upkeep.ts plan <repoRoot> [--since <ref>] [--changed <paths...>]",
	"       runtime-verify-upkeep.ts triage <findings.json> [--record <repoRoot> --change <name>]",
	"       runtime-verify-upkeep.ts check <report.json> [--require-no-regression]",
].join("\n");

interface CliResult {
	exitCode: number;
	stdout: string;
	stderr: string;
}

function usageError(message?: string): CliResult {
	return {
		exitCode: 2,
		stdout: "",
		stderr: `${message ? `${message}\n` : ""}${USAGE}\n`,
	};
}

export async function runUpkeepCli(
	args: readonly string[],
): Promise<CliResult> {
	const command = args[0];
	const target = args[1];
	if (!command || !target) return usageError();
	try {
		if (command === "plan") {
			let sinceRef: string | undefined;
			const changed: string[] = [];
			let sawChanged = false;
			for (let i = 2; i < args.length; i += 1) {
				const token = args[i] as string;
				if (token === "--since") {
					const value = args[i + 1];
					if (value === undefined)
						return usageError("--since requires a value");
					sinceRef = value;
					i += 1;
				} else if (token === "--changed") {
					sawChanged = true;
					while (
						i + 1 < args.length &&
						!(args[i + 1] as string).startsWith("--")
					) {
						changed.push(args[i + 1] as string);
						i += 1;
					}
				} else {
					return usageError(`unknown argument: ${token}`);
				}
			}
			if (sinceRef === undefined && !sawChanged) {
				return usageError("plan needs --since <ref> or --changed <paths...>");
			}
			const scan = await scanFeatureDrift(target, {
				sinceRef,
				changedFiles: sawChanged ? changed : undefined,
			});
			return {
				exitCode: 0,
				stdout: `${JSON.stringify(scan, null, 2)}\n`,
				stderr: "",
			};
		}

		if (command === "triage") {
			let recordRoot: string | undefined;
			let changeName: string | undefined;
			for (let i = 2; i < args.length; i += 1) {
				const token = args[i] as string;
				const value = args[i + 1];
				if (token === "--record" || token === "--change") {
					if (value === undefined)
						return usageError(`${token} requires a value`);
					if (token === "--record") recordRoot = value;
					else changeName = value;
					i += 1;
				} else {
					return usageError(`unknown argument: ${token}`);
				}
			}
			if ((recordRoot === undefined) !== (changeName === undefined)) {
				return usageError("--record and --change must be used together");
			}
			const parsed = JSON.parse(
				await readBoundedRegularFile(resolve(target), "findings file"),
			) as unknown;
			const findings = Array.isArray(parsed)
				? parsed
				: ((parsed as { findings?: unknown } | null)?.findings ?? null);
			if (!Array.isArray(findings)) {
				throw new Error(
					"findings file must be an array or { findings: [...] }",
				);
			}
			const report = buildUpkeepReport(findings, process.env);
			if (recordRoot !== undefined && changeName !== undefined) {
				const recorded = await recordUpkeepReport(
					recordRoot,
					changeName,
					report,
					process.env,
				);
				return {
					exitCode: 0,
					stdout: `${JSON.stringify(recorded, null, 2)}\n`,
					stderr: "",
				};
			}
			return {
				exitCode: 0,
				stdout: `${JSON.stringify(report, null, 2)}\n`,
				stderr: "",
			};
		}

		if (command === "check") {
			let requireNoRegression = false;
			for (let i = 2; i < args.length; i += 1) {
				if (args[i] === "--require-no-regression") requireNoRegression = true;
				else return usageError(`unknown argument: ${args[i]}`);
			}
			const result = await checkUpkeepReport(target, { requireNoRegression });
			return {
				exitCode: result.ok ? 0 : 1,
				stdout: `${JSON.stringify(result, null, 2)}\n`,
				stderr: result.errors.length > 0 ? `${result.errors.join("\n")}\n` : "",
			};
		}

		return usageError();
	} catch (error) {
		return {
			exitCode: 1,
			stdout: "",
			stderr: `${error instanceof Error ? error.message : String(error)}\n`,
		};
	}
}

if (import.meta.main) {
	const result = await runUpkeepCli(process.argv.slice(2));
	if (result.stdout) process.stdout.write(result.stdout);
	if (result.stderr) process.stderr.write(result.stderr);
	process.exit(result.exitCode);
}
