import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

// Reads exported session transcripts after a run and reports where the main session's tool
// output went. It runs after the fact, so measuring costs the run nothing. It counts characters
// of tool output, not billed tokens: a transcript does not record the system prompt, thinking,
// or the model's own output.

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const TRANSCRIPT_COST_INVOCATION = "scripts/transcript-cost.ts <transcript.json>...";
export const TRANSCRIPT_COST_USAGE =
	"transcript-cost.ts <transcript.json>... [--json] [--required-file <path>]... [--required-files <json-or-csv>] [--strict-adherence] [--arm <baseline|candidate|ablation|negative-control> [--own-root <path>]... [--forbidden-root <path>]...]";
export const LARGE_READ_LINES = 350;
export const LARGE_SHELL_CHARS = 20_000;

export interface ToolEvent {
	tool: string;
	args: Record<string, unknown>;
	output: string;
}

export interface RunCost {
	name: string;
	steps: number;
	outputChars: number;
	carriedCharSteps: number;
	byKind: Record<string, { chars: number; calls: number; carried: number }>;
	rereadChars: number;
	largeWholeReads: Array<{ path: string; lines: number; chars: number }>;
	scriptSourceReads: string[];
	runtimeNotesReads: number;
	toolListings: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function outputText(result: unknown): string {
	if (result === undefined || result === null) return "";
	if (typeof result === "string") return result;
	const value = isRecord(result) && "value" in result ? result.value : result;
	if (typeof value === "string") return value;
	if (isRecord(value)) {
		for (const key of ["contents", "content", "output", "text"]) {
			const text = value[key];
			if (typeof text === "string") return text;
		}
	}
	return JSON.stringify(value);
}

// The exported transcript shape: `{ messages: [...] }`, where each tool message names its tool,
// its arguments, and its result.
export function toolEvents(transcript: unknown): ToolEvent[] {
	const messages = isRecord(transcript) ? transcript.messages : transcript;
	if (!Array.isArray(messages)) {
		throw new Error("a transcript is an object with a messages array");
	}
	const events: ToolEvent[] = [];
	for (const message of messages) {
		if (!isRecord(message) || message.role !== "tool") continue;
		if (message.tool_result === undefined || message.tool_result === null) {
			continue;
		}
		events.push({
			tool:
				typeof message.tool_name === "string" ? message.tool_name : "unknown",
			args: isRecord(message.tool_args) ? message.tool_args : {},
			output: outputText(message.tool_result),
		});
	}
	return events;
}

function readPath(args: Record<string, unknown>): string | undefined {
	for (const key of ["target_file", "path", "file_path"]) {
		if (typeof args[key] === "string") return args[key] as string;
	}
	return undefined;
}

function isRanged(args: Record<string, unknown>): boolean {
	return ["offset", "limit", "start_line", "end_line"].some(
		(key) => args[key] !== undefined && args[key] !== null,
	);
}

// The pack's own skill names, from the skills directory beside this factory: `<skills>/_factory`
// when installed, `<clone>/factory` beside `<clone>/skills` in a clone.
export function packSkillNames(scriptsDir: string = import.meta.dir): string[] {
	const factory = resolve(scriptsDir, "..");
	for (const dir of [
		resolve(factory, ".."),
		resolve(factory, "..", "skills"),
	]) {
		if (!existsSync(join(dir, "delivery", "SKILL.md"))) continue;
		return readdirSync(dir, { withFileTypes: true })
			.filter(
				(entry) =>
					entry.isDirectory() && existsSync(join(dir, entry.name, "SKILL.md")),
			)
			.map((entry) => entry.name);
	}
	return [];
}

export function readArea(
	path: string,
	skills: readonly string[] = packSkillNames(),
): string {
	if (
		/\/_factory\/|\/factory\/(scripts|agents|reference)\/|\/factory\/RUNTIME\.md$/.test(
			path,
		) ||
		skills.some((skill) => path.includes(`/skills/${skill}/`))
	) {
		return "skill or factory";
	}
	if (/\/\.delivery\/|\/\.review\/|\/openspec\/changes\//.test(path)) {
		return "run artifacts";
	}
	return "source";
}

export function shellKind(command: string, outputChars: number): string {
	const kind =
		/\bbun (run )?test\b|bun run (check|test|lint|typecheck)|biome|tsc\b|eslint|pytest|mvn|gradle|quiet-run\.ts|test-gate\.ts/.test(
			command,
		)
			? "shell: tests, lint, typecheck"
			: /git (diff|show)\b/.test(command)
				? "shell: git diff or show"
				: /\bgit\b/.test(command)
					? "shell: other git"
					: /forge-provider\.ts|work-item-provider\.ts/.test(command)
						? "shell: provider commands"
						: /\b(cat|sed -n|head|tail|nl|less|more)\b/.test(command)
							? "shell: file reads"
							: /\b(rg|grep|find|ls)\b/.test(command)
								? "shell: search and listing"
								: /\/scripts\/[\w-]+\.ts/.test(command)
									? "shell: other factory scripts"
									: "shell: other";
	return outputChars > LARGE_SHELL_CHARS ? `${kind} (over 20k chars)` : kind;
}

function eventKind(event: ToolEvent, skills: readonly string[]): string {
	const path = readPath(event.args);
	if (/read/i.test(event.tool) && path) {
		const lines = event.output ? event.output.split("\n").length : 0;
		const shape = isRanged(event.args)
			? "ranged"
			: lines > LARGE_READ_LINES
				? `whole, over ${LARGE_READ_LINES} lines`
				: "whole";
		return `read: ${readArea(path, skills)}, ${shape}`;
	}
	if (/terminal|shell|bash/i.test(event.tool)) {
		const command =
			typeof event.args.command === "string" ? event.args.command : "";
		return shellKind(command, event.output.length);
	}
	if (/grep|search|glob/i.test(event.tool)) return "search";
	if (/get_mcp_tools|list.*tools/i.test(event.tool)) return "host tool listing";
	if (/^mcp$|mcp/i.test(event.tool)) return "host tool calls";
	if (/replace|edit|write/i.test(event.tool)) return "edits";
	return `other: ${event.tool}`;
}

export function runCost(
	name: string,
	events: readonly ToolEvent[],
	skills: readonly string[] = packSkillNames(),
): RunCost {
	const cost: RunCost = {
		name,
		steps: events.length,
		outputChars: 0,
		carriedCharSteps: 0,
		byKind: {},
		rereadChars: 0,
		largeWholeReads: [],
		scriptSourceReads: [],
		runtimeNotesReads: 0,
		toolListings: 0,
	};
	const seen = new Set<string>();
	for (const [index, event] of events.entries()) {
		const chars = event.output.length;
		// Every later step re-sends this output as part of the context.
		const carried = chars * (events.length - index - 1);
		const kind = eventKind(event, skills);
		const entry = cost.byKind[kind] ?? { chars: 0, calls: 0, carried: 0 };
		entry.chars += chars;
		entry.calls += 1;
		entry.carried += carried;
		cost.byKind[kind] = entry;
		cost.outputChars += chars;
		cost.carriedCharSteps += carried;
		if (kind === "host tool listing") cost.toolListings += 1;
		const path = kind.startsWith("read:") ? readPath(event.args) : undefined;
		if (!path) continue;
		if (seen.has(path)) cost.rereadChars += chars;
		seen.add(path);
		if (kind.includes("over")) {
			cost.largeWholeReads.push({
				path,
				lines: event.output.split("\n").length,
				chars,
			});
		}
		if (
			/\/scripts\/[\w-]+\.ts$/.test(path) &&
			readArea(path, skills) === "skill or factory"
		) {
			cost.scriptSourceReads.push(basename(path));
		}
		if (basename(path) === "RUNTIME.md") cost.runtimeNotesReads += 1;
	}
	return cost;
}

export interface CostSummary {
	runs: RunCost[];
	outputChars: number;
	carriedCharSteps: number;
	byKind: Array<{
		kind: string;
		share: number;
		carriedShare: number;
		chars: number;
		calls: number;
	}>;
	rereadShare: number;
	runsReadingScriptSource: number;
	largeWholeReads: number;
	toolListingsPerRun: number;
}

export function summarize(runs: readonly RunCost[]): CostSummary {
	const totals = new Map<
		string,
		{ chars: number; calls: number; carried: number }
	>();
	let outputChars = 0;
	let carriedCharSteps = 0;
	let reread = 0;
	for (const run of runs) {
		outputChars += run.outputChars;
		carriedCharSteps += run.carriedCharSteps;
		reread += run.rereadChars;
		for (const [kind, entry] of Object.entries(run.byKind)) {
			const total = totals.get(kind) ?? { chars: 0, calls: 0, carried: 0 };
			total.chars += entry.chars;
			total.calls += entry.calls;
			total.carried += entry.carried;
			totals.set(kind, total);
		}
	}
	const share = (part: number, whole: number) =>
		whole === 0 ? 0 : part / whole;
	return {
		runs: [...runs],
		outputChars,
		carriedCharSteps,
		byKind: [...totals.entries()]
			.map(([kind, total]) => ({
				kind,
				share: share(total.chars, outputChars),
				carriedShare: share(total.carried, carriedCharSteps),
				chars: total.chars,
				calls: total.calls,
			}))
			.sort((left, right) => right.chars - left.chars),
		rereadShare: share(reread, outputChars),
		runsReadingScriptSource: runs.filter(
			(run) => run.scriptSourceReads.length > 0,
		).length,
		largeWholeReads: runs.reduce(
			(sum, run) => sum + run.largeWholeReads.length,
			0,
		),
		toolListingsPerRun: share(
			runs.reduce((sum, run) => sum + run.toolListings, 0),
			runs.length,
		),
	};
}

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

export function formatSummary(summary: CostSummary): string {
	const runs = summary.runs.length;
	const lines = [
		`${runs} session${runs === 1 ? "" : "s"}, ${summary.outputChars.toLocaleString("en-GB")} characters of tool output (about ${Math.round(summary.outputChars / 4).toLocaleString("en-GB")} tokens at four characters each).`,
		"These are characters of tool output, not billed tokens.",
		"",
		"Where the tool output went: share of all characters, then the share when each result counts again on every later step that re-sends it:",
		...summary.byKind.map(
			(entry) =>
				`  ${entry.kind}: ${percent(entry.share)}, ${percent(entry.carriedShare)} with re-sends, ${entry.calls} calls`,
		),
		"",
		`Re-reads of a file already read in the same session: ${percent(summary.rereadShare)} of all output.`,
		`Sessions that read a factory script's source: ${summary.runsReadingScriptSource} of ${runs}.`,
		`Whole-file reads over ${LARGE_READ_LINES} lines: ${summary.largeWholeReads}.`,
		`Host tool listings per session: ${summary.toolListingsPerRun.toFixed(1)}.`,
		"",
		"Per session (steps, characters of tool output):",
		...summary.runs.map(
			(run) =>
				`  ${run.name}: ${run.steps} steps, ${run.outputChars.toLocaleString("en-GB")} characters`,
		),
	];
	return lines.join("\n");
}

// A batch export keeps one `<id>/transcript.json` per session and names them in `index.json`
// beside those folders.
async function sessionName(path: string): Promise<string> {
	if (basename(path) !== "transcript.json") return basename(path);
	const id = basename(dirname(path));
	try {
		const index = JSON.parse(
			await readFile(join(dirname(dirname(path)), "index.json"), "utf8"),
		) as { agents?: Array<{ bcId?: string; name?: string }> };
		const named = index.agents?.find((agent) => agent.bcId === id)?.name;
		return named ? `${named} (${id})` : id;
	} catch {
		return id;
	}
}

export async function transcriptCost(
	paths: readonly string[],
): Promise<CostSummary> {
	const skills = packSkillNames();
	const runs: RunCost[] = [];
	for (const path of paths) {
		const events = toolEvents(JSON.parse(await readFile(path, "utf8")));
		runs.push(runCost(await sessionName(path), events, skills));
	}
	return summarize(runs);
}

// File-open adherence and cross-arm contamination. Both read the same extracted events, so they
// add no cost to the run and leave the character-cost summary untouched.

export const ARMS = [
	"baseline",
	"candidate",
	"ablation",
	"negativeControl",
] as const;
export type Arm = (typeof ARMS)[number];

export interface AdherenceReport {
	required: string[];
	opened: string[];
	unopened: string[];
	adherenceRatio: number;
	ok: boolean;
}

export interface ArmSpec {
	arm: Arm;
	ownRoots?: readonly string[];
	forbiddenRoots?: readonly string[];
}

export interface ContaminationViolation {
	path: string;
	tool: string;
	eventIndex: number;
	matchedForbiddenRoot: string;
	detail: string;
}

export interface ContaminationReport {
	ok: boolean;
	contaminated: boolean;
	violations: ContaminationViolation[];
}

// Collapses `.`, `..`, repeated and trailing slashes, and backslashes, so two spellings of one
// path compare equal. A leading `/` is kept, so an absolute path never equals a relative one.
export function normalizePath(path: string): string {
	const absolute = /^[\\/]/.test(path.trim());
	const parts: string[] = [];
	for (const part of path.trim().split(/[\\/]+/)) {
		if (part === "" || part === ".") continue;
		if (part === ".." && parts.length > 0 && parts[parts.length - 1] !== "..") {
			parts.pop();
		} else if (part !== ".." || !absolute) {
			parts.push(part);
		}
	}
	return (absolute ? "/" : "") + parts.join("/");
}

// A path is under a root, or is the root, only on a whole path segment: `skills/delivery` does
// not cover `skills/delivery-extra/a.md`. An absolute root matches only from the start; a
// relative root matches from any segment, so `candidate/out` covers `/work/candidate/out/a.md`.
function underRoot(path: string, root: string): boolean {
	if (root === "" || root === "/") return root === "/" && path.startsWith("/");
	if (path === root || path.startsWith(`${root}/`)) return true;
	if (root.startsWith("/")) return false;
	return path.endsWith(`/${root}`) || path.includes(`/${root}/`);
}

// An opened path satisfies a required one when they are equal or the opened path ends with the
// required one on a segment boundary, so an absolute read matches a repo-relative requirement.
function satisfies(opened: string, required: string): boolean {
	if (opened === required) return true;
	if (required.startsWith("/")) return false;
	return opened.endsWith(`/${required}`);
}

const SHELL_READ_COMMAND =
	/(?:^|[\s;&|(])(?:cat|head|tail|sed|nl|less|more|bat|tac|awk|wc|xxd)\s/;

// Splits a command into its path-like words: quotes dropped, `--flag=value` reduced to its value,
// flags and bare words (no `/`) left out.
export function shellPaths(command: string): string[] {
	const paths: string[] = [];
	for (const raw of command.split(/[\s;&|<>()]+/)) {
		let word = raw.replace(/^['"`]+|['"`]+$/g, "");
		if (word.startsWith("-")) {
			const equals = word.indexOf("=");
			if (equals === -1) continue;
			word = word.slice(equals + 1).replace(/^['"`]+|['"`]+$/g, "");
		}
		if (word.includes("/")) paths.push(word);
	}
	return paths;
}

const SEARCH_PATH_KEYS = [
	"path",
	"target_directory",
	"directory",
	"dir",
	"glob_pattern",
	"glob",
];

// The directory part of a glob: everything before the first segment that has a wildcard.
function globBase(pattern: string): string {
	const kept: string[] = [];
	for (const part of pattern.split("/")) {
		if (/[*?[{]/.test(part)) break;
		kept.push(part);
	}
	return kept.join("/");
}

interface Touch {
	path: string;
	tool: string;
	eventIndex: number;
	shell: boolean;
}

function readTouches(events: readonly ToolEvent[]): Touch[] {
	const touches: Touch[] = [];
	for (const [eventIndex, event] of events.entries()) {
		const add = (path: string, shell: boolean) => {
			if (path.trim() !== "") {
				touches.push({ path, tool: event.tool, eventIndex, shell });
			}
		};
		const command =
			typeof event.args.command === "string" ? event.args.command : "";
		if (/terminal|shell|bash/i.test(event.tool)) {
			for (const path of shellPaths(command)) add(path, true);
			continue;
		}
		if (/read|open|view/i.test(event.tool)) {
			const path = readPath(event.args);
			if (path) add(path, false);
			continue;
		}
		if (/grep|search|glob|list|find/i.test(event.tool)) {
			for (const key of SEARCH_PATH_KEYS) {
				const value = event.args[key];
				if (typeof value !== "string") continue;
				add(/glob/.test(key) ? globBase(value) : value, false);
			}
		}
	}
	return touches;
}

// Required files count as opened by a read tool or by a shell command that prints a file.
function openedPaths(events: readonly ToolEvent[]): Set<string> {
	const opened = new Set<string>();
	for (const event of events) {
		if (/terminal|shell|bash/i.test(event.tool)) {
			const command =
				typeof event.args.command === "string" ? event.args.command : "";
			if (!SHELL_READ_COMMAND.test(command)) continue;
			for (const path of shellPaths(command)) opened.add(normalizePath(path));
			continue;
		}
		if (/read|open|view/i.test(event.tool)) {
			const path = readPath(event.args);
			if (path) opened.add(normalizePath(path));
		}
	}
	return opened;
}

export function auditFileOpenAdherence(
	events: readonly ToolEvent[],
	requiredPaths: readonly string[],
): AdherenceReport {
	const required = [
		...new Set(requiredPaths.map(normalizePath).filter((path) => path !== "")),
	];
	const seen = openedPaths(events);
	const opened: string[] = [];
	const unopened: string[] = [];
	for (const path of required) {
		const hit = [...seen].some((candidate) => satisfies(candidate, path));
		(hit ? opened : unopened).push(path);
	}
	return {
		required,
		opened,
		unopened,
		adherenceRatio: required.length === 0 ? 1 : opened.length / required.length,
		ok: unopened.length === 0,
	};
}

const ARM_SEGMENT: Record<Arm, RegExp> = {
	baseline: /^baseline(?:[-_.]?\d+)?$/i,
	candidate: /^candidate(?:[-_.]?\d+)?$/i,
	ablation: /^ablation(?:[-_.]?\d+)?$/i,
	negativeControl: /^negative[-_]?control(?:[-_.]?\d+)?$/i,
};

const ARM_LABEL: Record<Arm, string> = {
	baseline: "/baseline/",
	candidate: "/candidate/",
	ablation: "/ablation/",
	negativeControl: "/negative-control/",
};

export function isArm(value: string): value is Arm {
	return (ARMS as readonly string[]).includes(value);
}

export function parseArm(value: string): Arm | undefined {
	const flat = value.toLowerCase().replace(/[-_]/g, "");
	return ARMS.find((arm) => arm.toLowerCase() === flat);
}

export function detectCrossArmContamination(
	events: readonly ToolEvent[],
	armSpec: ArmSpec,
): ContaminationReport {
	const own = (armSpec.ownRoots ?? []).map(normalizePath);
	const forbidden = (armSpec.forbiddenRoots ?? []).map((root) => ({
		root,
		normal: normalizePath(root),
	}));
	const siblings = ARMS.filter((arm) => arm !== armSpec.arm);
	const violations: ContaminationViolation[] = [];
	for (const touch of readTouches(events)) {
		const path = normalizePath(touch.path);
		const via = touch.shell ? "shell command" : `${touch.tool} call`;
		const explicit = forbidden.find(
			(entry) => entry.normal !== "" && underRoot(path, entry.normal),
		);
		if (explicit) {
			violations.push({
				path: touch.path,
				tool: touch.tool,
				eventIndex: touch.eventIndex,
				matchedForbiddenRoot: explicit.root,
				detail: `${via} touched ${touch.path}, under forbidden root ${explicit.root}`,
			});
			continue;
		}
		if (own.some((root) => underRoot(path, root))) continue;
		const sibling = siblings.find((arm) =>
			path.split("/").some((segment) => ARM_SEGMENT[arm].test(segment)),
		);
		if (sibling) {
			violations.push({
				path: touch.path,
				tool: touch.tool,
				eventIndex: touch.eventIndex,
				matchedForbiddenRoot: ARM_LABEL[sibling],
				detail: `${via} touched ${touch.path}, an artifact of the ${sibling} arm, from the ${armSpec.arm} arm`,
			});
		}
	}
	return {
		ok: violations.length === 0,
		contaminated: violations.length > 0,
		violations,
	};
}

export interface AuditOptions {
	requiredPaths: string[];
	strictAdherence: boolean;
	armSpec?: ArmSpec;
}

export interface RunAudit {
	name: string;
	adherence?: AdherenceReport;
	contamination?: ContaminationReport;
}

export interface TranscriptAudit {
	ok: boolean;
	runs: RunAudit[];
}

export function auditEvents(
	name: string,
	events: readonly ToolEvent[],
	options: AuditOptions,
): RunAudit {
	const run: RunAudit = { name };
	if (options.requiredPaths.length > 0) {
		run.adherence = auditFileOpenAdherence(events, options.requiredPaths);
	}
	if (options.armSpec) {
		run.contamination = detectCrossArmContamination(events, options.armSpec);
	}
	return run;
}

export function auditOk(runs: readonly RunAudit[], strict: boolean): boolean {
	return runs.every(
		(run) =>
			(run.contamination?.ok ?? true) &&
			(!strict || (run.adherence?.ok ?? true)),
	);
}

export interface CliOptions {
	paths: string[];
	json: boolean;
	audit: AuditOptions;
	auditRequested: boolean;
}

function splitRequiredFiles(value: string): string[] {
	const text = value.trim();
	if (text.startsWith("[")) {
		const parsed: unknown = JSON.parse(text);
		if (
			!Array.isArray(parsed) ||
			parsed.some((item) => typeof item !== "string")
		) {
			throw new Error("--required-files JSON must be an array of strings");
		}
		return parsed as string[];
	}
	return text
		.split(",")
		.map((item) => item.trim())
		.filter((item) => item !== "");
}

// Without any audit flag the options are exactly the old ones, so the old CLI is unchanged.
export function parseCliArgs(args: readonly string[]): CliOptions {
	const paths: string[] = [];
	const requiredPaths: string[] = [];
	const ownRoots: string[] = [];
	const forbiddenRoots: string[] = [];
	let json = false;
	let strictAdherence = false;
	let arm: Arm | undefined;
	let auditRequested = false;
	const value = (flag: string, index: number): string => {
		const next = args[index + 1];
		if (next === undefined || next.startsWith("--")) {
			throw new Error(`${flag} needs a value`);
		}
		return next;
	};
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index] as string;
		if (arg === "--json") json = true;
		else if (arg === "--strict-adherence") {
			strictAdherence = true;
			auditRequested = true;
		} else if (arg === "--required-file") {
			requiredPaths.push(value(arg, index));
			index += 1;
			auditRequested = true;
		} else if (arg === "--required-files") {
			requiredPaths.push(...splitRequiredFiles(value(arg, index)));
			index += 1;
			auditRequested = true;
		} else if (arg === "--arm") {
			const name = value(arg, index);
			arm = parseArm(name);
			if (!arm) {
				throw new Error(
					`--arm must be baseline, candidate, ablation, or negative-control, not ${name}`,
				);
			}
			index += 1;
			auditRequested = true;
		} else if (arg === "--own-root") {
			ownRoots.push(value(arg, index));
			index += 1;
		} else if (arg === "--forbidden-root") {
			forbiddenRoots.push(value(arg, index));
			index += 1;
		} else paths.push(arg);
	}
	if (!arm && (ownRoots.length > 0 || forbiddenRoots.length > 0)) {
		throw new Error("--own-root and --forbidden-root need --arm");
	}
	if (strictAdherence && requiredPaths.length === 0) {
		throw new Error(
			"--strict-adherence needs --required-file or --required-files",
		);
	}
	return {
		paths,
		json,
		auditRequested,
		audit: {
			requiredPaths,
			strictAdherence,
			armSpec: arm ? { arm, ownRoots, forbiddenRoots } : undefined,
		},
	};
}

export async function transcriptAudit(
	paths: readonly string[],
	options: AuditOptions,
): Promise<TranscriptAudit> {
	const runs: RunAudit[] = [];
	for (const path of paths) {
		const events = toolEvents(JSON.parse(await readFile(path, "utf8")));
		runs.push(auditEvents(await sessionName(path), events, options));
	}
	return { ok: auditOk(runs, options.strictAdherence), runs };
}

export function formatAudit(audit: TranscriptAudit): string {
	const lines = ["", "Transcript audit:"];
	for (const run of audit.runs) {
		lines.push(`  ${run.name}:`);
		if (run.adherence) {
			const report = run.adherence;
			lines.push(
				`    required files opened: ${report.opened.length} of ${report.required.length} (ratio ${report.adherenceRatio.toFixed(2)})`,
				...report.unopened.map((path) => `    unopened: ${path}`),
			);
		}
		if (run.contamination) {
			const report = run.contamination;
			lines.push(
				report.contaminated
					? `    cross-arm contamination: ${report.violations.length} violation${report.violations.length === 1 ? "" : "s"}`
					: "    cross-arm contamination: none",
				...report.violations.map(
					(violation) =>
						`    event ${violation.eventIndex} (${violation.tool}): ${violation.path}, matched ${violation.matchedForbiddenRoot}`,
				),
			);
		}
	}
	return lines.join("\n");
}

if (import.meta.main) {
	let cli: CliOptions;
	try {
		cli = parseCliArgs(process.argv.slice(2));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(2);
	}
	if (cli.paths.length === 0) {
		console.error(`usage: ${TRANSCRIPT_COST_USAGE}`);
		process.exit(2);
	}
	try {
		const summary = await transcriptCost(cli.paths);
		if (!cli.auditRequested) {
			console.log(
				cli.json ? JSON.stringify(summary, null, 2) : formatSummary(summary),
			);
		} else {
			const audit = await transcriptAudit(cli.paths, cli.audit);
			console.log(
				cli.json
					? JSON.stringify({ ...summary, audit }, null, 2)
					: formatSummary(summary) + formatAudit(audit),
			);
			if (!audit.ok) process.exit(1);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
