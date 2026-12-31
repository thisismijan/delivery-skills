import { readFileSync } from "node:fs";
import {
	CONCURRENCY_CONFLICT_EXIT_CODE,
	ConcurrencyConflict,
	type ParsedDecisionEntry,
	type ParsedVerdictRow,
	appendDecisionToLedger,
	ledgerEntryLines,
	ledgerGeneration,
	parseDecisionAttribution,
	parseDecisionEntries,
	parseVerdictRows,
	sectionEntries,
} from "./ledger-store";
import {
	type ModelCatalogue,
	ModelInventory,
	catalogueModels,
	familyOf,
	loadModelCatalogue,
	resolveSecondFamily,
} from "./model-catalogue";
import type { ModelTier } from "./task-profile";
import { type ToolEvent, normalizePath, toolEvents } from "./transcript-cost";

// An end-of-run check of the run ledger against the transcript of the session
// that wrote it. It only reads. When the ledger claims something the transcript
// does not show, or the transcript shows a change the ledger never recorded, it
// writes the correction as a new Decisions line. An earlier line is never
// edited or removed.

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const DECISION_TRAIL_CHECK_INVOCATION = "scripts/decision-trail-audit.ts check <ledger.md> <transcript.json> [--json]";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const DECISION_TRAIL_ATTENTION_PLAN_INVOCATION = "scripts/decision-trail-audit.ts attention-plan <worker-model> <inventory.json> [--auditor <model>]";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const DECISION_TRAIL_ATTENTION_INVOCATION = "scripts/decision-trail-audit.ts attention <ledger.md> <transcript.json> <worker-model> <inventory.json> [--auditor <model>] [--tsv-pointer <text>]";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const DECISION_TRAIL_APPEND_INVOCATION = "scripts/decision-trail-audit.ts append-superseding <root> <id> <expected-generation> <transcript.json> [--host <host>] [--model <model>] [--manifest <runtime-manifest.json>]";

export const DECISION_TRAIL_EXIT_DISCREPANCY = 3;
export const SUPERSEDING_PREFIX = "superseding audit:";

const USAGE = [
	`usage: ${DECISION_TRAIL_CHECK_INVOCATION}`,
	`       ${DECISION_TRAIL_ATTENTION_PLAN_INVOCATION}`,
	`       ${DECISION_TRAIL_ATTENTION_INVOCATION}`,
	`       ${DECISION_TRAIL_APPEND_INVOCATION}`,
].join("\n");

const MAX_LISTED = 5;
const MAX_UNRECORDED = 10;

export type DiscrepancyCode =
	| "claimed-file-unobserved"
	| "claimed-gate-unobserved"
	| "claimed-gate-failed"
	| "claimed-script-unobserved"
	| "verdict-unobserved"
	| "verdict-contradicted"
	| "mutation-unrecorded";

export interface Discrepancy {
	code: DiscrepancyCode;
	subject: string;
	detail: string;
}

export interface DecisionTrailReport {
	discrepancies: Discrepancy[];
	superseding: string[];
	checked: {
		decisions: number;
		verdicts: number;
		events: number;
		mutatedPaths: number;
	};
}

export interface AuditOptions {
	now?: Date;
}

const FILE_EXTENSIONS = new Set([
	"ts",
	"tsx",
	"js",
	"jsx",
	"mjs",
	"cjs",
	"json",
	"jsonc",
	"md",
	"mdx",
	"py",
	"rs",
	"go",
	"rb",
	"java",
	"kt",
	"swift",
	"c",
	"h",
	"cpp",
	"css",
	"scss",
	"html",
	"yml",
	"yaml",
	"toml",
	"sh",
	"sql",
	"txt",
	"tsv",
	"csv",
	"lock",
	"xml",
	"gradle",
	"tf",
]);

const MUTATING_TOOL =
	/^(?:write|str_?replace|edit|multi_?edit|edit_?notebook|notebook_?edit|delete|apply_?patch|create_?file|search_?replace|remove)/i;
const SHELL_TOOL = /terminal|shell|bash/i;
const PATH_ARG_KEYS = [
	"path",
	"target_file",
	"file_path",
	"filePath",
	"target_notebook",
];
const PATCH_FILE_LINE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2(?=\n|$)/g;
const SHELL_MUTATION =
	/(?:^|[\s;&|(])(?:rm|mv|cp|touch|tee|truncate|install|chmod|mkdir)\s|(?:^|[\s;&|(])sed\s+(?:-\w*i|--in-place)|>>?\s*[^\s&|;>]|git\s+(?:apply|checkout|restore|mv|rm)\b/;
const NEGATION =
	/\b(?:not|never|without|unchanged|untouched|skipped|skip|failed|fails|failing|n't)\b/i;
const MUTATION_VERB =
	/\b(?:edit(?:ed)?|wrote|written|writes|create[sd]?|modif(?:y|ied|ies)|updated?|chang(?:e|ed|es)|delet(?:e|ed|es)|remov(?:e|ed|es)|added|add|fix(?:ed|es)?|implement(?:ed|s)?|patch(?:ed|es)?|renam(?:e|ed|es)|refactor(?:ed|s)?|rewr(?:ote|ite)|touched)\b/i;
const PASS_WORD = /\b(?:pass(?:ed|es)?|green|succeed(?:ed|s)?|clean)\b/i;
const RAN_WORD = /\b(?:ran|executed)\b/i;

interface GateSpec {
	name: string;
	words: RegExp;
	command: RegExp;
}

const GATES: GateSpec[] = [
	{
		name: "tests",
		words: /\b(?:tests?|test suite|unit tests?)\b/i,
		command:
			/\b(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test\b|\bpytest\b|\bvitest\b|\bjest\b|\bcargo\s+test\b|\bgo\s+test\b|\bmvn\s+test\b|\bgradle\s+test\b|\bunittest\b/i,
	},
	{
		name: "lint",
		words: /\blint(?:ing|er)?\b/i,
		command: /\blint\b|\bbiome\b|\beslint\b|\bruff\b|\bclippy\b|\bgolangci/i,
	},
	{
		name: "typecheck",
		words: /\btype-?checks?\b|\btsc\b/i,
		command: /\btsc\b|\btypecheck\b|\bmypy\b|\bpyright\b/i,
	},
	{
		name: "build",
		words: /\bbuild\b/i,
		command: /\bbuild\b|\bcargo\s+build\b|\bmake\b/i,
	},
	{
		name: "skill size",
		words: /\bskill[- ]size\b(?!\.ts)/i,
		command: /skill-size/i,
	},
	{
		name: "check",
		words: /\bchecks?\b/i,
		command: /\bcheck\b/i,
	},
];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function argText(event: ToolEvent): string {
	return `${JSON.stringify(event.args)}\n${event.output}`;
}

function shellCommand(event: ToolEvent): string {
	const command = event.args.command;
	return typeof command === "string" ? command : "";
}

function hasKnownExtension(word: string): boolean {
	const dot = word.lastIndexOf(".");
	if (dot <= 0) return false;
	return FILE_EXTENSIONS.has(word.slice(dot + 1).toLowerCase());
}

function trimToken(word: string): string {
	return word
		.replace(/^[`'"([{<]+/, "")
		.replace(/[`'"\])}>,;:!?]+$/, "")
		.replace(/\.+$/, "");
}

// Path-like words in free text: a word with a known file extension, or a
// slashed word that ends in one or starts as a plain path.
export function pathTokens(text: string): string[] {
	const found = new Set<string>();
	const withoutUrls = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ");
	for (const raw of withoutUrls.split(/\s+/)) {
		const word = trimToken(raw);
		if (word === "" || word.startsWith("-")) continue;
		const slashed = word.includes("/");
		const looksLikePath = slashed
			? hasKnownExtension(word) ||
				/^(?:\.{1,2}\/|\/)/.test(word) ||
				word.split("/").length > 2
			: hasKnownExtension(word);
		if (looksLikePath && !/[*?{}]/.test(word)) found.add(normalizePath(word));
	}
	return [...found].filter((token) => token !== "");
}

function satisfiesPath(observed: string, claimed: string): boolean {
	if (observed === claimed) return true;
	if (claimed.startsWith("/")) return false;
	if (observed.endsWith(`/${claimed}`)) return true;
	return false;
}

function pathMatches(observed: string, token: string): boolean {
	if (satisfiesPath(observed, token)) return true;
	if (token.includes("/")) return false;
	const base = observed.slice(observed.lastIndexOf("/") + 1);
	return base === token;
}

function stripHeredocs(command: string): string {
	return command.replace(HEREDOC, "");
}

function shellMutatedPaths(command: string): string[] {
	const flat = stripHeredocs(command);
	if (!SHELL_MUTATION.test(flat)) return [];
	const found = new Set<string>();
	for (const raw of flat.split(/[\s;&|<>()]+/)) {
		const word = trimToken(raw);
		if (word === "" || word.startsWith("-")) continue;
		if (word.includes("/") || hasKnownExtension(word)) {
			found.add(normalizePath(word));
		}
	}
	return [...found];
}

export interface ObservedMutation {
	path: string;
	tool: string;
}

export function observedMutations(
	events: readonly ToolEvent[],
): ObservedMutation[] {
	const seen = new Map<string, ObservedMutation>();
	const add = (path: string, tool: string) => {
		const normalized = normalizePath(path);
		if (normalized !== "" && !seen.has(normalized)) {
			seen.set(normalized, { path: normalized, tool });
		}
	};
	for (const event of events) {
		if (SHELL_TOOL.test(event.tool)) {
			for (const path of shellMutatedPaths(shellCommand(event))) {
				add(path, event.tool);
			}
			continue;
		}
		if (!MUTATING_TOOL.test(event.tool)) continue;
		for (const key of PATH_ARG_KEYS) {
			const value = event.args[key];
			if (typeof value === "string") add(value, event.tool);
		}
		for (const value of Object.values(event.args)) {
			if (typeof value !== "string") continue;
			for (const match of value.matchAll(PATCH_FILE_LINE)) {
				add((match[1] as string).trim(), event.tool);
			}
		}
	}
	return [...seen.values()];
}

function isSuperseding(entry: ParsedDecisionEntry): boolean {
	return entry.body.includes(SUPERSEDING_PREFIX);
}

function shortText(text: string, limit = 120): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > limit ? `${flat.slice(0, limit - 3)}...` : flat;
}

function bodyText(body: string): string {
	return body
		.replace(/^- /, "")
		.replace(/^\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?\s*/, "");
}

function decisionText(entry: ParsedDecisionEntry): string {
	return bodyText(entry.body);
}

function gateFailed(output: string): boolean {
	return (
		/\b[1-9]\d*\s+(?:fail(?:ed|ures?)?|errors?)\b/i.test(output) ||
		/^\s*FAIL\b/m.test(output) ||
		/error TS\d+/.test(output) ||
		/\bexit code:?\s*[1-9]/i.test(output)
	);
}

function claimedGateDiscrepancies(
	decision: ParsedDecisionEntry,
	events: readonly ToolEvent[],
): Discrepancy[] {
	const text = decisionText(decision);
	if (NEGATION.test(text)) return [];
	const claimsPass = PASS_WORD.test(text);
	const claimsRan = RAN_WORD.test(text);
	if (!claimsPass && !claimsRan) return [];
	const shell = events.filter((event) => SHELL_TOOL.test(event.tool));
	const out: Discrepancy[] = [];
	for (const gate of GATES) {
		if (!gate.words.test(text)) continue;
		const runs = shell.filter((event) =>
			gate.command.test(stripHeredocs(shellCommand(event))),
		);
		const claim = claimsPass ? "passed" : "ran";
		if (runs.length === 0) {
			out.push({
				code: "claimed-gate-unobserved",
				subject: gate.name,
				detail: `the Decisions line "${shortText(text)}" says ${gate.name} ${claim}, but the transcript has no matching command`,
			});
			continue;
		}
		const last = runs[runs.length - 1] as ToolEvent;
		if (claimsPass && gateFailed(last.output)) {
			out.push({
				code: "claimed-gate-failed",
				subject: gate.name,
				detail: `the Decisions line "${shortText(text)}" says ${gate.name} passed, but the last matching command in the transcript reported a failure`,
			});
		}
	}
	return out;
}

function claimedScriptDiscrepancies(
	decision: ParsedDecisionEntry,
	events: readonly ToolEvent[],
): Discrepancy[] {
	const text = decisionText(decision);
	if (NEGATION.test(text) || MUTATION_VERB.test(text)) return [];
	if (!RAN_WORD.test(text) && !PASS_WORD.test(text)) return [];
	const shell = events
		.filter((event) => SHELL_TOOL.test(event.tool))
		.map((event) => stripHeredocs(shellCommand(event)));
	const out: Discrepancy[] = [];
	for (const token of pathTokens(text)) {
		if (!(token.includes("scripts/") || token.endsWith(".sh"))) continue;
		const base = token.slice(token.lastIndexOf("/") + 1);
		if (shell.some((command) => command.includes(base))) continue;
		out.push({
			code: "claimed-script-unobserved",
			subject: token,
			detail: `the Decisions line "${shortText(text)}" says ${token} ran, but no transcript command runs it`,
		});
	}
	return out;
}

function claimedFileDiscrepancies(
	decision: ParsedDecisionEntry,
	mutated: readonly ObservedMutation[],
): Discrepancy[] {
	const text = decisionText(decision);
	if (NEGATION.test(text) || !MUTATION_VERB.test(text)) return [];
	const out: Discrepancy[] = [];
	for (const token of pathTokens(text)) {
		if (mutated.some((item) => pathMatches(item.path, token))) continue;
		out.push({
			code: "claimed-file-unobserved",
			subject: token,
			detail: `the Decisions line "${shortText(text)}" says ${token} changed, but the transcript shows no write to it`,
		});
	}
	return out;
}

function verdictEvidence(
	row: ParsedVerdictRow,
	events: readonly ToolEvent[],
): ToolEvent[] {
	const head = row.head.trim().toLowerCase();
	const iid = /^!?(\d+)$/.exec(row.mr.trim())?.[1];
	const hexHead = /^[0-9a-f]{7,40}$/.test(head) ? head.slice(0, 7) : null;
	return events.filter((event) => {
		const text = argText(event).toLowerCase();
		if (hexHead !== null) return text.includes(hexHead);
		return iid !== undefined && text.includes(`mr-${iid}`);
	});
}

function verdictDiscrepancies(
	row: ParsedVerdictRow,
	events: readonly ToolEvent[],
): Discrepancy[] {
	const subject = `${row.kind} ${row.mr} at ${row.head.slice(0, 7)}`;
	const evidence = verdictEvidence(row, events);
	if (evidence.length === 0) {
		return [
			{
				code: "verdict-unobserved",
				subject,
				detail: `the Verdicts table records a ${row.kind} verdict "${row.verdict}" for ${row.mr}, but the transcript never touches that head`,
			},
		];
	}
	const claimsGood = /^(?:pass|ready|go|approve|approved|sound)/i.test(
		row.verdict.trim(),
	);
	const contradicts = evidence.some((event) =>
		/\*{0,2}verdict:?\*{0,2}\s*(?:block|no-go|stay-draft)/i.test(event.output),
	);
	if (claimsGood && contradicts) {
		return [
			{
				code: "verdict-contradicted",
				subject,
				detail: `the Verdicts table records "${row.verdict}" for ${row.mr}, but the transcript shows a blocking verdict for the same head`,
			},
		];
	}
	return [];
}

function unrecordedMutations(
	mutated: readonly ObservedMutation[],
	decisions: readonly ParsedDecisionEntry[],
): Discrepancy[] {
	const mentioned = decisions.flatMap((entry) => pathTokens(entry.body));
	const out: Discrepancy[] = [];
	for (const item of mutated) {
		if (/(?:^|\/)\.(?:delivery|review)\//.test(item.path)) continue;
		if (mentioned.some((token) => pathMatches(item.path, token))) continue;
		out.push({
			code: "mutation-unrecorded",
			subject: item.path,
			detail: `the transcript shows a change to ${item.path}, but no Decisions line records it`,
		});
	}
	return out;
}

function ledgerTimestamp(now: Date): string {
	return now.toISOString().replace(".000Z", "Z");
}

export function supersedingEntry(discrepancy: Discrepancy, now: Date): string {
	return `- ${ledgerTimestamp(now)} ${SUPERSEDING_PREFIX} ${discrepancy.detail}; treat the earlier record as unverified.`;
}

function supersedingDetail(entry: string): string {
	const at = entry.indexOf(SUPERSEDING_PREFIX);
	return at < 0 ? "" : entry.slice(at + SUPERSEDING_PREFIX.length).trim();
}

export function auditDecisionTrail(
	ledgerText: string,
	transcriptEvents: readonly ToolEvent[],
	options: AuditOptions = {},
): DecisionTrailReport {
	const now = options.now ?? new Date();
	const decisions = parseDecisionEntries(ledgerText);
	const verdicts = parseVerdictRows(ledgerText);
	const mutated = observedMutations(transcriptEvents);
	const claims = decisions.filter((entry) => !isSuperseding(entry));
	const found: Discrepancy[] = [];
	for (const decision of claims) {
		found.push(
			...claimedFileDiscrepancies(decision, mutated),
			...claimedGateDiscrepancies(decision, transcriptEvents),
			...claimedScriptDiscrepancies(decision, transcriptEvents),
		);
	}
	for (const row of verdicts) {
		found.push(...verdictDiscrepancies(row, transcriptEvents));
	}
	found.push(...unrecordedMutations(mutated, decisions));

	const unique = new Map<string, Discrepancy>();
	for (const item of found) {
		unique.set(`${item.code}|${item.subject}|${item.detail}`, item);
	}
	const discrepancies = [...unique.values()];
	const recorded = new Set(
		decisions
			.filter(isSuperseding)
			.map((entry) => supersedingDetail(entry.body)),
	);
	const superseding: string[] = [];
	let unrecordedCount = 0;
	for (const item of discrepancies) {
		if (item.code === "mutation-unrecorded") {
			unrecordedCount += 1;
			if (unrecordedCount > MAX_UNRECORDED) continue;
		}
		const entry = supersedingEntry(item, now);
		if (recorded.has(supersedingDetail(entry))) continue;
		superseding.push(entry);
	}
	if (unrecordedCount > MAX_UNRECORDED) {
		const more = unrecordedCount - MAX_UNRECORDED;
		const entry = `- ${ledgerTimestamp(now)} ${SUPERSEDING_PREFIX} the transcript shows ${more} more unrecorded changes beyond those listed; review the transcript for them; treat the earlier record as unverified.`;
		if (!recorded.has(supersedingDetail(entry))) superseding.push(entry);
	}
	return {
		discrepancies,
		superseding,
		checked: {
			decisions: claims.length,
			verdicts: verdicts.length,
			events: transcriptEvents.length,
			mutatedPaths: mutated.length,
		},
	};
}

export interface AppendSupersedingOptions {
	host?: string;
	model?: string;
	manifestPath?: string;
	now?: Date;
	env?: Record<string, string | undefined>;
}

export interface AppendSupersedingResult {
	appended: string[];
	generation: number;
	report: DecisionTrailReport;
}

export async function appendSupersedingEntries(
	root: string,
	id: string,
	expected: number,
	transcriptEvents: readonly ToolEvent[],
	options: AppendSupersedingOptions = {},
): Promise<AppendSupersedingResult> {
	const path = `${root.replace(/\/+$/, "")}/${id}.md`;
	const text = readFileSync(path, "utf8");
	const actual = ledgerGeneration(text);
	if (actual !== expected) {
		throw new ConcurrencyConflict(
			`stale ledger generation: expected ${expected}, found ${actual}`,
		);
	}
	const report = auditDecisionTrail(text, transcriptEvents, {
		now: options.now,
	});
	let generation = expected;
	const appended: string[] = [];
	for (const entry of report.superseding) {
		const result = await appendDecisionToLedger(root, id, generation, entry, {
			host: options.host,
			model: options.model,
			manifestPath: options.manifestPath,
			env: options.env,
		});
		generation = result.generation;
		appended.push(entry);
	}
	return { appended, generation, report };
}

export interface AttentionPlanInput {
	catalogue: ModelCatalogue;
	inventory: ModelInventory;
	workerModel: string;
	proposedAuditorModel?: string;
}

export type AttentionPlan =
	| {
			ok: true;
			workerModel: string;
			workerFamily: string;
			auditor: { model: string; family: string; tier: ModelTier };
			reason: string;
	  }
	| { ok: false; workerModel: string; error: string };

const AUDITOR_TIERS: ModelTier[] = ["fast", "standard"];
const ALL_TIERS: ModelTier[] = ["fast", "standard", "frontier"];

function familyAnyTier(
	catalogue: ModelCatalogue,
	model: string,
): string | undefined {
	for (const tier of ALL_TIERS) {
		const family = familyOf(catalogue, tier, model);
		if (family) return family;
	}
	return undefined;
}

// Chooses the model that audits a run before handback. The auditor must be a
// different vendor family than the worker, and the plan fails closed when that
// cannot be shown: an unknown worker family, an unknown or same-family
// proposed auditor, a proposed auditor the runtime does not advertise, or no
// advertised model of another family.
export function planCrossVendorAttentionScan(
	input: AttentionPlanInput,
): AttentionPlan {
	const { catalogue, inventory, workerModel } = input;
	const refuse = (error: string): AttentionPlan => ({
		ok: false,
		workerModel,
		error,
	});
	const workerFamily = familyAnyTier(catalogue, workerModel);
	if (!workerFamily) {
		return refuse(
			`the worker model ${workerModel} has no known family, so a different vendor cannot be shown; no auditor is chosen`,
		);
	}
	const proposed = input.proposedAuditorModel?.trim();
	if (proposed) {
		const family = familyAnyTier(catalogue, proposed);
		if (!family) {
			return refuse(
				`the proposed auditor ${proposed} has no known family; refusing it`,
			);
		}
		if (family === workerFamily) {
			return refuse(
				`the proposed auditor ${proposed} is in the same family (${family}) as the worker model ${workerModel}; refusing it`,
			);
		}
		if (!inventory.models.includes(proposed)) {
			return refuse(
				`the proposed auditor ${proposed} is not advertised by the runtime inventory`,
			);
		}
		const tier =
			ALL_TIERS.find((candidate) =>
				catalogueModels(catalogue, candidate).some(
					(item) => item.id === proposed || item.aliases.includes(proposed),
				),
			) ?? "standard";
		return {
			ok: true,
			workerModel,
			workerFamily,
			auditor: { model: proposed, family, tier },
			reason: `${proposed} is in family ${family}, a different vendor than the worker family ${workerFamily}.`,
		};
	}
	for (const tier of AUDITOR_TIERS) {
		let choice: { model: string; family: string } | null = null;
		try {
			const second = resolveSecondFamily(catalogue, tier, inventory, {
				preferFamily: workerFamily,
			});
			for (const model of [second.primary.model, second.otherFamily?.model]) {
				if (model === undefined) continue;
				const family = familyOf(catalogue, tier, model);
				if (family && family !== workerFamily) {
					choice = { model, family };
					break;
				}
			}
		} catch {
			choice = null;
		}
		if (choice !== null) {
			return {
				ok: true,
				workerModel,
				workerFamily,
				auditor: { ...choice, tier },
				reason: `${choice.model} is a live ${tier} model in family ${choice.family}, a different vendor than the worker family ${workerFamily}.`,
			};
		}
	}
	return refuse(
		`no advertised fast or standard model is outside the worker family ${workerFamily}; no auditor is chosen`,
	);
}

export interface AttentionFindings {
	discrepancies: readonly Discrepancy[];
	unresolvedStops: readonly string[];
	highRiskDecisions: readonly string[];
	tsvPointer?: string;
	auditor?: AttentionPlan;
}

const HIGH_RISK =
	/\b(?:risk|accept(?:ed|ing)?|override[sd]?|overrid(?:e|ing)|bypass(?:ed)?|waive[sd]?|force[ds]?|forced|--no-verify|destructive|rollback|roll back|revert(?:ed)?|hotfix|without review|skipp?ed|disabled?|manual(?:ly)?)\b/i;
const RESOLVED_STOP = /\b(?:resolved|cleared|lifted|unblocked)\b/i;

export function unresolvedStops(ledgerText: string): string[] {
	return sectionEntries(ledgerText, "## stops")
		.map((line) => line.replace(/^- /, ""))
		.filter((line) => !RESOLVED_STOP.test(line));
}

export function highRiskDecisions(ledgerText: string): string[] {
	return ledgerEntryLines(ledgerText, "Decisions")
		.map((line) => bodyText(parseDecisionAttribution(line).body))
		.filter((body) => !body.includes(SUPERSEDING_PREFIX))
		.filter((body) => HIGH_RISK.test(body));
}

export function attentionFindings(
	ledgerText: string,
	report: DecisionTrailReport,
	extra: { tsvPointer?: string; auditor?: AttentionPlan } = {},
): AttentionFindings {
	return {
		discrepancies: report.discrepancies,
		unresolvedStops: unresolvedStops(ledgerText),
		highRiskDecisions: highRiskDecisions(ledgerText),
		...(extra.tsvPointer !== undefined ? { tsvPointer: extra.tsvPointer } : {}),
		...(extra.auditor !== undefined ? { auditor: extra.auditor } : {}),
	};
}

function prose(text: string): string {
	return shortText(text.replace(/[\u2012-\u2015\u2212]/g, "-"), 160);
}

function listLines(label: string, items: readonly string[]): string[] {
	if (items.length === 0) return [];
	const shown = items.slice(0, MAX_LISTED).map((item) => `  - ${prose(item)}`);
	const more = items.length - MAX_LISTED;
	return [
		`- ${label}: ${items.length}.`,
		...shown,
		...(more > 0 ? [`  - ${more} more not shown.`] : []),
	];
}

export function formatAttentionSection(findings: AttentionFindings): string {
	const lines = ["### Attention", ""];
	const body: string[] = [
		...listLines(
			"Ledger and transcript disagree",
			findings.discrepancies.map((item) => item.detail),
		),
		...listLines("Unresolved stops", findings.unresolvedStops),
		...listLines("High risk decisions", findings.highRiskDecisions),
	];
	if (body.length === 0) {
		body.push("- Nothing needs attention before handback.");
	}
	lines.push(...body);
	if (findings.auditor !== undefined) {
		lines.push(
			findings.auditor.ok
				? `- Auditor: ${findings.auditor.auditor.model} (${findings.auditor.auditor.family}), a different vendor than the worker model ${findings.auditor.workerModel}.`
				: `- Auditor: none chosen. ${prose(findings.auditor.error)}`,
		);
	}
	if (findings.tsvPointer !== undefined) {
		lines.push(`- Spreadsheet safe export: ${prose(findings.tsvPointer)}`);
	}
	return `${lines.join("\n")}\n`;
}

function flagValue(args: readonly string[], flag: string): string | undefined {
	const at = args.indexOf(flag);
	if (at < 0) return undefined;
	const value = args[at + 1];
	if (value === undefined || value.startsWith("--")) {
		throw new Error(`${flag} requires a value`);
	}
	return value;
}

function positionals(args: readonly string[], valueFlags: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		if (valueFlags.includes(arg)) {
			i += 1;
		} else if (!arg.startsWith("--")) {
			out.push(arg);
		}
	}
	return out;
}

async function readEvents(path: string): Promise<ToolEvent[]> {
	return toolEvents(JSON.parse(readFileSync(path, "utf8")));
}

async function readInventory(path: string): Promise<ModelInventory> {
	return ModelInventory.parse(JSON.parse(readFileSync(path, "utf8")));
}

export async function main(args: readonly string[]): Promise<number> {
	const [command, ...rest] = args;
	if (command === "check") {
		const [ledger, transcript] = positionals(rest, []);
		if (!ledger || !transcript) {
			console.error(USAGE);
			return 2;
		}
		const report = auditDecisionTrail(
			readFileSync(ledger, "utf8"),
			await readEvents(transcript),
		);
		if (rest.includes("--json")) {
			console.log(JSON.stringify(report, null, 2));
		} else if (report.discrepancies.length === 0) {
			console.log("The ledger and the transcript agree.");
		} else {
			for (const item of report.discrepancies) {
				console.log(`${item.code}: ${item.detail}`);
			}
		}
		return report.discrepancies.length === 0
			? 0
			: DECISION_TRAIL_EXIT_DISCREPANCY;
	}
	if (command === "attention-plan") {
		const [workerModel, inventoryFile] = positionals(rest, ["--auditor"]);
		if (!workerModel || !inventoryFile) {
			console.error(USAGE);
			return 2;
		}
		const plan = planCrossVendorAttentionScan({
			catalogue: await loadModelCatalogue(),
			inventory: await readInventory(inventoryFile),
			workerModel,
			proposedAuditorModel: flagValue(rest, "--auditor"),
		});
		console.log(JSON.stringify(plan));
		return plan.ok ? 0 : DECISION_TRAIL_EXIT_DISCREPANCY;
	}
	if (command === "attention") {
		const [ledger, transcript, workerModel, inventoryFile] = positionals(rest, [
			"--auditor",
			"--tsv-pointer",
		]);
		if (!ledger || !transcript || !workerModel || !inventoryFile) {
			console.error(USAGE);
			return 2;
		}
		const ledgerText = readFileSync(ledger, "utf8");
		const report = auditDecisionTrail(ledgerText, await readEvents(transcript));
		const plan = planCrossVendorAttentionScan({
			catalogue: await loadModelCatalogue(),
			inventory: await readInventory(inventoryFile),
			workerModel,
			proposedAuditorModel: flagValue(rest, "--auditor"),
		});
		process.stdout.write(
			formatAttentionSection(
				attentionFindings(ledgerText, report, {
					auditor: plan,
					tsvPointer: flagValue(rest, "--tsv-pointer"),
				}),
			),
		);
		return 0;
	}
	if (command === "append-superseding") {
		const [root, id, expectedRaw, transcript] = positionals(rest, [
			"--host",
			"--model",
			"--manifest",
		]);
		if (
			!root ||
			!id ||
			!expectedRaw ||
			!transcript ||
			!/^\d+$/.test(expectedRaw)
		) {
			console.error(USAGE);
			return 2;
		}
		const result = await appendSupersedingEntries(
			root,
			id,
			Number.parseInt(expectedRaw, 10),
			await readEvents(transcript),
			{
				host: flagValue(rest, "--host"),
				model: flagValue(rest, "--model"),
				manifestPath: flagValue(rest, "--manifest"),
			},
		);
		console.log(
			JSON.stringify({
				appended: result.appended.length,
				generation: result.generation,
				discrepancies: result.report.discrepancies.length,
			}),
		);
		return 0;
	}
	console.error(USAGE);
	return 2;
}

if (import.meta.main) {
	try {
		process.exitCode = await main(process.argv.slice(2));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode =
			error instanceof ConcurrencyConflict ? CONCURRENCY_CONFLICT_EXIT_CODE : 1;
	}
}
