import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { TEST_PATH } from "./diff-scan";
import { detectStatefulSubsystems } from "./formal-verify";
import { impactPaths } from "./plan-drift";
import { plannedPaths } from "./planned-paths";
import { NON_CODE_PREFIXES } from "./review-fanout";
import { safeGit } from "./safe-git";
import { type Zone, loadZones, zoneHits, zonesRoot } from "./zone-map";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const CHARACTERIZE_INVOCATION = "scripts/characterize.ts check <repoRoot> <changeDir>";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const CHARACTERIZE_ARCHETYPES_INVOCATION = "scripts/characterize.ts archetypes <repoRoot> <changeDir>";

const DOC_PATH = /(^|\/)docs?\/|\.(md|mdx|txt|rst|adoc)$/i;

export const FORMAL_VERIFY_FLAG = "--formal-verify";

const SOURCE =
	/\.(c|cc|cpp|cs|go|java|js|jsx|kt|mjs|cjs|php|py|rb|rs|scala|swift|ts|tsx)$/;
const MAX_TEST_BYTES = 1_000_000;

export type PinReason = "no test references it" | "yellow zone";

export interface Characterization {
	uncovered: string[];
	covered: { path: string; tests: string[] }[];
	// Every file to pin before the change's tests, with why.
	pinned: { path: string; reason: PinReason }[];
	characterize: boolean;
}

// Opt-in only: never part of a default classification.
export const FORMAL_VERIFICATION_ARCHETYPE = "formal-verification" as const;

export type TestArchetype =
	| "differential"
	| "property-based"
	| "end-to-end"
	| "example-unit"
	| typeof FORMAL_VERIFICATION_ARCHETYPE;

export interface ArchetypeRecommendation {
	archetype: TestArchetype;
	rationale: string;
	signals: string[];
	checklist: string[];
}

export interface ArchetypeClassification {
	primary: TestArchetype;
	archetypes: TestArchetype[];
	recommendations: ArchetypeRecommendation[];
}

const EXCLUDED_HEADING =
	/^(out\s+of\s+scope|non[- ]?goals?|rejected\s+alternatives?)$/i;

const DIFFERENTIAL_TEXT_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
	{
		label: "migration",
		pattern: /\b(migrat(?:e|es|ed|ing|ion|ions)|cutover|backfill)\b/i,
	},
	{
		label: "rewrite or replacement",
		pattern:
			/\b(rewrit(?:e|es|ing)|rewritten|replac(?:e|es|ed|ing|ement)\s+(?:the\s+)?(?:legacy|old|existing|current)|drop-in\s+replacement|swap(?:ping)?\s+(?:out|over)|port(?:ing)?\s+(?:from|to))\b/i,
	},
	{
		label: "behavior-preserving refactor",
		pattern:
			/\b(behaviou?r[- ]preserving|preserv(?:e|es|ed|ing)\s+(?:existing\s+)?behaviou?r|without\s+changing\s+(?:existing\s+)?behaviou?r|no\s+behaviou?r(?:al)?\s+change|refactor(?:s|ed|ing)?|parity|equivalence|identical\s+(?:behaviou?r|outputs?)|same\s+(?:behaviou?r|outputs?))\b/i,
	},
];

const PROPERTY_TEXT_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
	{
		label: "parser or serializer",
		pattern:
			/\b(parsers?|lexers?|tokenizers?|serializers?|deserializers?|codecs?|encoders?|decoders?)\b/i,
	},
	{
		label: "state machine",
		pattern: /\b(state\s+machines?|finite[- ]state|state\s+transitions?)\b/i,
	},
	{
		label: "router",
		pattern: /\b(routers?|route\s+matchers?|request\s+routing)\b/i,
	},
	{
		label: "scheduler",
		pattern: /\b(schedulers?|wave\s+schedul(?:er|ing))\b/i,
	},
	{
		label: "policy or guard evaluator",
		pattern:
			/\b((?:policy|guard|rule|permission|access[- ]control)\s+evaluat(?:or|ors|ion|ing))\b/i,
	},
	{
		label: "normalizer or matcher",
		pattern:
			/\b(normalizers?|canonicalizers?|sanitizers?|pattern\s+matchers?|invariants?)\b/i,
	},
];

const PROPERTY_PATH_PATTERN =
	/(^|[\/._-])(parser|parse|lexer|tokenizer|codec|serializer|serialize|deserialize|encoder|decoder|state[-_]?machine|fsm|transition|router|routing|route[-_]?matcher|scheduler|schedule|policy|guard|evaluator|normalizer|normalize|canonicalizer|sanitizer|matcher|glob|resolver)([\/._-]|$)/i;

const E2E_TEXT_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
	{
		label: "user-facing flow",
		pattern:
			/\b(user[- ]facing|user[- ]visible|user\s+flows?|end[- ]to[- ]end|e2e|(?:onboarding|checkout|sign[- ]?in)\s+flow)\b/i,
	},
	{
		label: "CLI contract surface",
		pattern:
			/\b(cli\s+(?:command|subcommand|interface|entry\s*point|contract|flag|usage)|command[- ]line\s+(?:interface|contract|entry\s*point))\b/i,
	},
	{
		label: "API contract surface",
		pattern:
			/\b((?:http|rest|rpc|grpc|graphql|public|external)\s+(?:api|endpoint|contract)|api\s+(?:endpoint|contract|route|surface)|webhook\s+endpoint)\b/i,
	},
];

const E2E_PATH_PATTERN =
	/(^|[\/._-])(cli|bin|cmd|commands?|endpoints?|handlers?|controllers?|api|graphql|grpc|pages?|screens?|flows?|e2e)([\/._-]|$)/i;

const ARCHETYPE_METADATA: Record<
	TestArchetype,
	{ rationale: string; checklist: string[] }
> = {
	differential: {
		rationale:
			"Change describes a migration, replacement, or behavior-preserving refactor where regressions can hide behind assertions that mirror the new code.",
		checklist: [
			"Capture baseline outputs from the current implementation on representative real inputs before making production edits.",
			"Pin baseline expectations before edits and assert exact equivalence against the updated implementation after edits.",
			"Include edge and boundary inputs from existing behavior so silent drift is caught.",
		],
	},
	"property-based": {
		rationale:
			"Change touches invariant-heavy logic (parsing, serialization, state transitions, routing, scheduling, normalization, matching, or policy evaluation) where example-only assertions miss edge combinations.",
		checklist: [
			"State the explicit mathematical or structural invariants (such as round-trip, idempotence, ordering, determinism, or fail-closed denial).",
			"Exercise each invariant across varied or deterministically generated inputs (boundaries, permutations, malformed inputs, and combinations).",
			"Use the repository's existing test utilities or built-in deterministic generators; do not auto-install third-party property-testing libraries.",
		],
	},
	"end-to-end": {
		rationale:
			"Change declares a user-facing flow or public API or CLI contract surface that should be proved across the real entry point.",
		checklist: [
			"Exercise the real public entry point (CLI, API handler, or user flow boundary) without mocking internal collaborators.",
			"Cover at least one end-to-end happy path and one expected failure or rejection case across the contract boundary.",
			"Assert observable contract outputs, exit or status codes, and side effects.",
		],
	},
	[FORMAL_VERIFICATION_ARCHETYPE]: {
		rationale:
			"Opted-in change touches a stateful safety-floor subsystem (concurrency, distributed state, retries, state machines, consensus, lock or lease or dedupe, idempotency) where interleavings and failure orderings escape example tests.",
		checklist: [
			"Model the stateful protocol and its safety invariants in the repository's existing model-checking tool; do not auto-install model-checking binaries onto any machine.",
			"Record a red-proof: a deliberately broken variant of the design that the model rejects, with the observed counterexample, so the model is shown to catch the bug it exists for.",
			"Record a green-proof on the real design and the `syncCommit` the model last matched, then run `formal-verify.ts drift` to list covered paths changed since.",
		],
	},
	"example-unit": {
		rationale:
			"Ordinary feature change with no migration, invariant-heavy module, or top-level contract surface signals; standard example-based unit tests and existing characterization pinning apply.",
		checklist: [
			"Cover each acceptance criterion and edge case through the narrowest stable public seam.",
			"Honor existing characterization pinning for untested or yellow-zone files before writing the change's tests.",
		],
	},
};

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stemOf(path: string): string {
	return basename(path, extname(path));
}

// A test references a source file when its own name carries the file's stem,
// or it names the stem as a module: after a path separator or a dot, inside
// quotes, or after import, from, use, or require.
export function references(
	sourcePath: string,
	testPath: string,
	testText: string,
): boolean {
	const stem = stemOf(sourcePath);
	if (stem.length < 2) return false;
	const testName = basename(testPath).toLowerCase();
	const lower = stem.toLowerCase();
	if (
		new RegExp(`(^|[._-])${escapeRegExp(lower)}([._-]|test|tests|spec|$)`).test(
			testName.replace(/\.[^.]+$/, ""),
		) ||
		testName.startsWith(`${lower}test`) ||
		testName.startsWith(`${lower}.`)
	) {
		return true;
	}
	const s = escapeRegExp(stem);
	return new RegExp(
		`[/.'"]${s}(\\.[A-Za-z]+)?['"]|[/.]${s}\\b|\\b(import|from|use|require)\\s+${s}\\b|\\b${s}::`,
	).test(testText);
}

// Existing source files a change plans to touch that no test references, plus
// referenced ones the owner marked yellow; new files have no current behaviour
// to pin and are never listed.
export function characterization(
	sources: string[],
	tests: { path: string; text: string }[],
	zones: Zone[] | null = null,
): Characterization {
	const uncovered: string[] = [];
	const covered: Characterization["covered"] = [];
	for (const path of sources) {
		const hits = tests
			.filter((test) => references(path, test.path, test.text))
			.map((test) => test.path);
		if (hits.length === 0) uncovered.push(path);
		else covered.push({ path, tests: hits });
	}
	const yellow =
		zones === null
			? []
			: zoneHits(
					covered.map((entry) => entry.path),
					zones,
				).yellow.map((hit) => hit.path);
	const pinned = [
		...uncovered.map((path) => ({
			path,
			reason: "no test references it" as const,
		})),
		...yellow.map((path) => ({ path, reason: "yellow zone" as const })),
	];
	return { uncovered, covered, pinned, characterize: pinned.length > 0 };
}

export function isCharacterizable(path: string): boolean {
	return (
		SOURCE.test(path) &&
		!TEST_PATH.test(path) &&
		!NON_CODE_PREFIXES.some((prefix) => path.startsWith(prefix))
	);
}

export async function checkCharacterization(
	repoRoot: string,
	changeDir: string,
): Promise<Characterization & { planned: string[] }> {
	const { planned, tracked } = await plannedPaths(repoRoot, changeDir);
	const sources = tracked.filter(isCharacterizable);
	const listed = safeGit(repoRoot, ["ls-files", "-z"]);
	if (listed.code !== 0)
		throw new Error(listed.stderr.trim() || "git ls-files failed");
	const tests = listed.stdout
		.split("\0")
		.filter((path) => path && TEST_PATH.test(path) && SOURCE.test(path))
		.flatMap((path) => {
			try {
				const text = readFileSync(join(repoRoot, path), "utf8");
				return text.length > MAX_TEST_BYTES ? [] : [{ path, text }];
			} catch {
				return [];
			}
		});
	const zones = loadZones(zonesRoot(repoRoot));
	return { planned, ...characterization(sources, tests, zones) };
}

function stripExcludedSections(markdown: string): string {
	const kept: string[] = [];
	let inFence = false;
	let skipLevel: number | null = null;
	for (const line of markdown.split(/\r?\n/)) {
		if (/^\s*```/.test(line)) {
			inFence = !inFence;
			if (skipLevel === null) kept.push(line);
			continue;
		}
		const heading = inFence ? null : line.match(/^(#{1,6})\s+(.*?)\s*$/);
		if (heading) {
			const level = (heading[1] as string).length;
			const title = (heading[2] as string).trim();
			if (skipLevel !== null && level <= skipLevel) {
				skipLevel = null;
			}
			if (skipLevel === null && EXCLUDED_HEADING.test(title)) {
				skipLevel = level;
				continue;
			}
		}
		if (skipLevel === null) kept.push(line);
	}
	return kept.join("\n");
}

function matchTextSignals(
	text: string,
	rules: Array<{ label: string; pattern: RegExp }>,
): string[] {
	const signals: string[] = [];
	for (const rule of rules) {
		const match = text.match(rule.pattern);
		if (match) signals.push(`text:${rule.label} (${match[0].trim()})`);
	}
	return signals;
}

function matchPathSignals(paths: string[], pattern: RegExp): string[] {
	const signals: string[] = [];
	for (const path of paths) {
		if (NON_CODE_PREFIXES.some((prefix) => path.startsWith(prefix))) continue;
		const stem = path.replace(/\.[^/.]+$/, "");
		if (pattern.test(stem)) signals.push(`path:${path}`);
	}
	return signals;
}

function recommendationFor(
	archetype: TestArchetype,
	signals: string[],
): ArchetypeRecommendation {
	const meta = ARCHETYPE_METADATA[archetype];
	return {
		archetype,
		rationale: meta.rationale,
		signals,
		checklist: [...meta.checklist],
	};
}

export interface ArchetypeOptions {
	// Adds the formal-verification archetype when a stateful safety-floor
	// subsystem matches. Off by default so default output never changes.
	formalVerificationOptIn?: boolean;
}

export function classifyTestArchetypes(
	input: {
		text?: string;
		paths?: string[];
	} & ArchetypeOptions,
): ArchetypeClassification {
	const cleaned = stripExcludedSections(input.text ?? "");
	const paths = [...new Set((input.paths ?? []).filter(Boolean))].sort();

	const recommendations: ArchetypeRecommendation[] = [];

	const differentialSignals = matchTextSignals(
		cleaned,
		DIFFERENTIAL_TEXT_PATTERNS,
	);
	if (differentialSignals.length > 0) {
		recommendations.push(
			recommendationFor("differential", differentialSignals),
		);
	}

	const propertySignals = [
		...matchTextSignals(cleaned, PROPERTY_TEXT_PATTERNS),
		...matchPathSignals(paths, PROPERTY_PATH_PATTERN),
	];
	if (propertySignals.length > 0) {
		recommendations.push(recommendationFor("property-based", propertySignals));
	}

	const e2eSignals = [
		...matchTextSignals(cleaned, E2E_TEXT_PATTERNS),
		...matchPathSignals(paths, E2E_PATH_PATTERN),
	];
	if (e2eSignals.length > 0) {
		recommendations.push(recommendationFor("end-to-end", e2eSignals));
	}

	if (recommendations.length === 0) {
		recommendations.push(recommendationFor("example-unit", []));
	}

	if (input.formalVerificationOptIn === true) {
		const stateful = detectStatefulSubsystems({
			text: cleaned,
			paths: paths.filter(
				(path) =>
					!NON_CODE_PREFIXES.some((prefix) => path.startsWith(prefix)) &&
					!TEST_PATH.test(path) &&
					!DOC_PATH.test(path),
			),
		});
		if (stateful.length > 0) {
			recommendations.push(
				recommendationFor(
					FORMAL_VERIFICATION_ARCHETYPE,
					stateful.flatMap((match) => match.signals),
				),
			);
		}
	}

	const archetypes = recommendations.map((entry) => entry.archetype);
	return {
		primary: archetypes[0] as TestArchetype,
		archetypes,
		recommendations,
	};
}

function collectSpecFiles(specsDir: string): string[] {
	if (!existsSync(specsDir)) return [];
	const found: string[] = [];
	const walk = (dir: string) => {
		for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		)) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile() && entry.name === "spec.md") found.push(full);
		}
	};
	walk(specsDir);
	return found;
}

export async function classifyChangeArchetypes(
	repoRoot: string,
	targetPath: string,
	options: ArchetypeOptions = {},
): Promise<ArchetypeClassification & { planned: string[] }> {
	if (!existsSync(targetPath)) {
		throw new Error(`change path does not exist: ${targetPath}`);
	}
	const info = statSync(targetPath);
	if (info.isDirectory()) {
		const { planned, tracked } = await plannedPaths(repoRoot, targetPath);
		const texts: string[] = [];
		for (const candidate of ["proposal.md", "brief.md", "design.md"]) {
			const full = join(targetPath, candidate);
			if (existsSync(full) && statSync(full).isFile()) {
				texts.push(stripExcludedSections(readFileSync(full, "utf8")));
			}
		}
		for (const spec of collectSpecFiles(join(targetPath, "specs"))) {
			texts.push(stripExcludedSections(readFileSync(spec, "utf8")));
		}
		const paths = [...new Set([...planned, ...tracked])].sort();
		return {
			planned,
			...classifyTestArchetypes({
				text: texts.join("\n\n"),
				paths,
				...options,
			}),
		};
	}

	const raw = readFileSync(targetPath, "utf8");
	if (targetPath.endsWith(".json")) {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new Error(`expected JSON object in ${targetPath}`);
		}
		const record = parsed as Record<string, unknown>;
		const textParts = ["title", "summary", "body", "approachSketch"]
			.map((key) => record[key])
			.filter((value): value is string => typeof value === "string")
			.map(stripExcludedSections);
		const areas = Array.isArray(record.affectedAreas)
			? record.affectedAreas.filter(
					(value): value is string => typeof value === "string",
				)
			: [];
		const text = textParts.join("\n\n");
		const planned = [...new Set([...areas, ...impactPaths(text)])].sort();
		return {
			planned,
			...classifyTestArchetypes({ text, paths: planned, ...options }),
		};
	}

	const cleaned = stripExcludedSections(raw);
	const planned = impactPaths(cleaned).sort();
	return {
		planned,
		...classifyTestArchetypes({ text: cleaned, paths: planned, ...options }),
	};
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const formalVerificationOptIn = args.includes(FORMAL_VERIFY_FLAG);
	const [command, repoRoot, changeDir] = args.filter(
		(arg) => arg !== FORMAL_VERIFY_FLAG,
	);
	if (
		(command !== "check" && command !== "archetypes") ||
		!repoRoot ||
		!changeDir ||
		(command === "check" && formalVerificationOptIn)
	) {
		console.error(
			`usage: ${CHARACTERIZE_INVOCATION}\n       ${CHARACTERIZE_ARCHETYPES_INVOCATION} [${FORMAL_VERIFY_FLAG}]`,
		);
		process.exit(2);
	}
	try {
		if (command === "check") {
			const result = await checkCharacterization(repoRoot, changeDir);
			console.log(JSON.stringify(result, null, 2));
			process.exit(result.characterize ? 3 : 0);
		}
		const result = await classifyChangeArchetypes(repoRoot, changeDir, {
			formalVerificationOptIn,
		});
		console.log(JSON.stringify(result, null, 2));
		process.exit(0);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
