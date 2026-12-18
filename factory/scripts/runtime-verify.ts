import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { scrubCommandOutput } from "./output-scrub";

// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const RUNTIME_VERIFY_DISCOVER_INVOCATION = "scripts/runtime-verify.ts discover";
// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const RUNTIME_VERIFY_SCAFFOLD_INVOCATION = "scripts/runtime-verify.ts scaffold";
// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const RUNTIME_VERIFY_RECORD_INVOCATION = "scripts/runtime-verify.ts record";
// biome-ignore format: workflow contracts read each invocation as one double-quoted literal
export const RUNTIME_VERIFY_CHECK_INVOCATION = "scripts/runtime-verify.ts check";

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

async function assertSafeRepoRoot(repoRoot: string): Promise<string> {
	if (!repoRoot || repoRoot.includes("\0")) {
		throw new Error(`invalid repository root: "${repoRoot}"`);
	}
	const absRoot = resolve(repoRoot);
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

async function assertNoSymlinkAncestorsOrTarget(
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

function renderVerifyTemplate(appKind: AppKind): string {
	const presets: Record<
		AppKind,
		{
			boot: string;
			happyPath: string;
			expectedFailure: string;
			cleanup: string;
		}
	> = {
		cli: {
			boot: [
				"- Confirm the CLI entrypoint builds and prints usage without errors:",
				"  `./bin/app --help` (replace with this repository's real CLI command).",
			].join("\n"),
			happyPath: [
				"- Run the primary user command with valid sample inputs against a temporary directory or fixture:",
				"  `./bin/app <primary-subcommand> <valid-arg>`",
				"- Assert exit code `0` and expected stdout/output artifact.",
			].join("\n"),
			expectedFailure: [
				"- Invoke the command with an invalid flag or malformed input:",
				"  `./bin/app <primary-subcommand> --invalid-flag`",
				"- Assert a non-zero exit code and a clear, actionable error message on stderr.",
			].join("\n"),
			cleanup: [
				"- Remove any temporary files or scratch directories created during verification.",
				"- Confirm `git status` shows no untracked scratch files.",
			].join("\n"),
		},
		web: {
			boot: [
				"- Start the web application locally on an ephemeral port (avoid colliding with existing services):",
				"  `PORT=4173 <dev-or-preview-command>`",
				"- Wait for the root page or health endpoint to return HTTP `200`.",
			].join("\n"),
			happyPath: [
				"- Request the primary user-facing route and verify key rendered content or core flow succeeds:",
				"  `curl -fsS http://127.0.0.1:4173/`",
				"- Exercise the main interactive or form flow touched by the change.",
			].join("\n"),
			expectedFailure: [
				"- Request an unknown route or submit invalid input to confirm graceful error handling:",
				"  `curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:4173/does-not-exist`",
				"- Assert the expected `4xx` response without a server crash or stack trace leak.",
			].join("\n"),
			cleanup: [
				"- Stop the local web server process and confirm the port is released.",
				"- Remove any temporary test state created during verification.",
			].join("\n"),
		},
		api: {
			boot: [
				"- Start the API server locally on an ephemeral port with test-safe configuration:",
				"  `PORT=4080 <start-api-command>`",
				"- Wait until the health/readiness endpoint returns HTTP `200`.",
			].join("\n"),
			happyPath: [
				"- Send a valid request to the changed contract endpoint and verify status code and response shape:",
				"  `curl -fsS http://127.0.0.1:4080/health`",
				"- Verify key response fields match the documented contract.",
			].join("\n"),
			expectedFailure: [
				"- Send a request with invalid payload or missing required parameters:",
				"  `curl -sS -w '\\n%{http_code}' -X POST -H 'content-type: application/json' -d '{}' http://127.0.0.1:4080/<endpoint>`",
				"- Assert a deterministic `4xx` error status and structured error body.",
			].join("\n"),
			cleanup: [
				"- Terminate the local API server process and verify the port is free.",
				"- Clean up any local database rows, temp files, or fixtures created during the check.",
			].join("\n"),
		},
		service: {
			boot: [
				"- Start the background service or worker with local test configuration:",
				"  `<start-service-command>`",
				"- Confirm startup logs or readiness probe report the service healthy.",
			].join("\n"),
			happyPath: [
				"- Enqueue or trigger one representative job/event and observe successful processing.",
				"- Verify expected state transition, emitted event, or output artifact.",
			].join("\n"),
			expectedFailure: [
				"- Trigger a malformed message or invalid job payload.",
				"- Confirm the service rejects or dead-letters it cleanly without crashing the process.",
			].join("\n"),
			cleanup: [
				"- Stop the background service cleanly (`SIGTERM`) and wait for shutdown.",
				"- Remove any local queue files, temp directories, or scratch state.",
			].join("\n"),
		},
	};

	const chosen = presets[appKind];
	return [
		"# Runtime Verification Contract",
		"",
		`App kind: \`${appKind}\``,
		"",
		"Host-neutral pre-MR verification recipe executed between green gates and",
		"holdout review on changes touching `User-facing` or `Contract` surfaces.",
		"Replace the placeholder commands below with this repository's real commands.",
		"",
		"## Boot / Start",
		"",
		chosen.boot,
		"",
		"## Happy-Path Check",
		"",
		chosen.happyPath,
		"",
		"## Expected-Failure Check",
		"",
		chosen.expectedFailure,
		"",
		"## Cleanup",
		"",
		chosen.cleanup,
		"",
		"## Recording Evidence",
		"",
		"Record bounded, scrubbed evidence (`<= 8 KiB`) for holdout review and release readiness:",
		"",
		"```sh",
		'bun "${FACTORY_ROOT}/scripts/runtime-verify.ts" record "<repoRoot>" \\',
		'  --change "<changeName>" --head "$(git rev-parse HEAD)" \\',
		'  --recipe ".delivery/verify.md" --happy-path true --failure-case true \\',
		'  --status passed --output-file "<raw-output-file>"',
		"```",
		"",
	].join("\n");
}

export async function scaffoldVerifyContract(
	repoRoot: string,
	options: ScaffoldOptions = {},
): Promise<ScaffoldResult> {
	const absRoot = await assertSafeRepoRoot(repoRoot);
	const appKind = options.appKind ?? "cli";
	if (!(APP_KINDS as readonly string[]).includes(appKind)) {
		throw new Error(
			`invalid app kind "${String(appKind)}": expected one of ${APP_KINDS.join(", ")}`,
		);
	}
	const targetRel = options.targetPath ?? ".delivery/verify.md";
	const { absPath, relPosix } = assertRelativePathInsideRoot(
		absRoot,
		targetRel,
	);
	await assertNoSymlinkAncestorsOrTarget(absRoot, relPosix);

	let existed = false;
	try {
		const info = await lstat(absPath);
		if (info.isSymbolicLink()) {
			throw new Error(`refusing to write symlinked path: "${absPath}"`);
		}
		existed = true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}

	if (existed && !options.force) {
		throw new Error(`${relPosix} already exists; pass --force to overwrite it`);
	}

	await mkdir(dirname(absPath), { recursive: true });
	const tmpPath = `${absPath}.${process.pid}.tmp`;
	await writeFile(tmpPath, renderVerifyTemplate(appKind), "utf8");
	await rename(tmpPath, absPath);

	return {
		ok: true,
		path: relPosix,
		appKind,
		overwritten: existed,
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

function sliceUtf8ToMaxBytes(text: string, maxBytes: number): string {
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
		return {
			section: "Verified",
			snippet: `Verified: pre-MR runtime verification passed at \`${shortArtifact}\` using \`${params.artifact.recipePath}\` (happy path and expected failure case; evidence: \`${params.artifactPath}\`).`,
		};
	}

	if (params.status === "failed" && params.artifact) {
		const happy = params.artifact.happyPathPassed ? "passed" : "failed";
		const failure = params.artifact.failureCasePassed ? "passed" : "failed";
		const detail = params.artifact.reason ? `; ${params.artifact.reason}` : "";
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

const USAGE = [
	"usage: runtime-verify.ts discover <repoRoot>",
	"       runtime-verify.ts scaffold <repoRoot> [--app-kind <cli|web|api|service>] [--force]",
	"       runtime-verify.ts record <repoRoot> --change <name> --head <sha> --status <passed|failed|skipped> [--recipe <path>] [--happy-path <true|false>] [--failure-case <true|false>] [--output <text> | --output-file <path>] [--reason <text>] [--input <json>]",
	"       runtime-verify.ts check <repoRoot> --change <name> [--head <sha>] [--change-dir <dir>] [--surfaces <csv>] [--format <json|brief>] [--require-passed]",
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

		if (command === "scaffold") {
			let appKind: AppKind = "cli";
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
			const exitCode = !result.ok || failedRequirement ? 1 : 0;
			const stdout =
				format === "brief"
					? `${result.briefSnippet}\n`
					: `${JSON.stringify(result, null, 2)}\n`;
			const stderr =
				result.errors.length > 0 ? `${result.errors.join("\n")}\n` : "";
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
