import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
	type ExecuteRecovery,
	type ExecuteRecoveryEvidence,
	recoverExecuting,
} from "./execute-recovery";
import { type DeliveryLevel, splitLevel } from "./levels";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const NEXT_ACTION_INVOCATION = "scripts/next-action.ts <args> <status|-> [context.json]";

export type LedgerWriter = {
	write: (markdown: string) => void | Promise<void>;
};

export type ClassifiedEntry = (
	| { kind: "bare-key"; key: string }
	| { kind: "explicit-verb"; verb: string; rest: string }
	| { kind: "unknown"; args: string }
	| { kind: "other"; args: string }
) & { level?: DeliveryLevel };

export type NextAction =
	| {
			kind: "run";
			verb: string;
			singleStep: boolean;
			iid?: number;
			level?: DeliveryLevel;
			host?: "127.0.0.1";
			port?: number;
			command?: string;
	  }
	| { kind: "stop"; reason: string; nextCommand?: string }
	| { kind: "wait"; reason: string }
	| { kind: "escalate"; reason: string };

export type NextActionInput = {
	args: string;
	status: string | null;
	recovery?: ExecuteRecoveryEvidence;
	continuousDelivery?: boolean;
	blockersMerged?: boolean;
	noGoNext?: "address" | "wait" | "risk-acceptance" | "acknowledgement";
	remainingKeys?: number;
	/** True when Approvals records a raised ceiling or continuation for the current budget pause. */
	budgetApproval?: boolean;
	/** True when Approvals records an operator-approved recover-idle transition for [stopped: worker idle]. */
	idleRecoveryApproved?: boolean;
};

const AttributableEvidence = z.union([
	z.object({ present: z.literal(false) }),
	z.object({ present: z.literal(true), attributed: z.literal(true) }),
	z.object({ present: z.literal(true), attributed: z.literal(false) }),
]);

const RecoveryEvidence = z.object({
	key: z.string().min(1),
	owner: z.object({
		status: z.enum(["none", "inactive", "active", "unknown"]),
	}),
	mergeRequest: z.discriminatedUnion("status", [
		z.object({ status: z.literal("none") }),
		z.object({
			status: z.literal("matching"),
			iid: z.number().int().positive(),
		}),
		z.object({ status: z.literal("conflicting") }),
	]),
	branch: AttributableEvidence.optional(),
	gate: AttributableEvidence.optional(),
	dirtyWorktree: AttributableEvidence.optional(),
});

export const NextActionContext = z.object({
	recovery: RecoveryEvidence.optional(),
	continuousDelivery: z.boolean().optional(),
	blockersMerged: z.boolean().optional(),
	noGoNext: z
		.enum(["address", "wait", "risk-acceptance", "acknowledgement"])
		.optional(),
	remainingKeys: z.number().int().nonnegative().optional(),
	budgetApproval: z.boolean().optional(),
	idleRecoveryApproved: z.boolean().optional(),
});

const TICKET_KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const IID = /^\d+$/;
const COMMAND_WORD = /^[a-z][a-z0-9-]*$/;
const ALWAYS_ALLOWED = new Set([
	"status",
	"sessions",
	"monitor",
	"help",
	"auto",
	"improve",
]);

const MONITOR_LOOPBACK = "127.0.0.1" as const;
const MONITOR_DEFAULT_PORT = 4319;
const MONITOR_MIN_PORT = 1024;
const MONITOR_MAX_PORT = 65535;
const CANONICAL_POSITIVE_INT = /^[1-9]\d*$/;

const VERB_KEYWORDS: Array<{ pattern: RegExp; verb: string }> = [
	{ pattern: /release readiness/i, verb: "ship" },
	{ pattern: /address comments/i, verb: "address" },
	{ pattern: /\baddress\b/i, verb: "address" },
	{ pattern: /\bdiscovery\b/i, verb: "discover" },
	{ pattern: /\bdiscover\b/i, verb: "discover" },
	{ pattern: /\bgroom\b/i, verb: "groom" },
	{ pattern: /\bdraft\b/i, verb: "draft" },
	{ pattern: /\bexecute\b/i, verb: "execute" },
	{ pattern: /\breview\b/i, verb: "review" },
	{ pattern: /\barchive\b/i, verb: "archive" },
	{ pattern: /\bverify\b/i, verb: "verify" },
	{ pattern: /\bretro\b/i, verb: "retro" },
	{ pattern: /\bimprovement\b/i, verb: "improve" },
	{ pattern: /\bimprove\b/i, verb: "improve" },
	{ pattern: /\bship\b/i, verb: "ship" },
];

export function skillRoot(): string {
	if (process.env.DELIVERY_SKILL_ROOT) return process.env.DELIVERY_SKILL_ROOT;
	const factoryRoot = join(import.meta.dir, "..");
	const installed = join(factoryRoot, "..", "delivery");
	if (existsSync(join(installed, "SKILL.md"))) return installed;
	return join(factoryRoot, "..", "skills", "delivery");
}

export function readSkill(): string {
	const root = skillRoot();
	const path = existsSync(join(root, "SKILL.md"))
		? join(root, "SKILL.md")
		: join(root, "delivery-SKILL.proposed.md");
	return readFileSync(path, "utf8");
}

function readNextStepTable(): string {
	return readFileSync(
		join(skillRoot(), "reference", "next-step-table.md"),
		"utf8",
	);
}

export function section(doc: string, heading: string): string {
	const lines = doc.split("\n");
	const start = lines.indexOf(heading);
	if (start < 0) throw new Error(`missing section ${heading}`);
	const level = heading.match(/^#+/)?.[0].length ?? 2;
	const body: string[] = [];
	let fenced = false;
	for (const line of lines.slice(start + 1)) {
		if (line.startsWith("```")) fenced = !fenced;
		const depth = line.match(/^(#+) /)?.[1]?.length;
		if (!fenced && depth !== undefined && depth <= level) break;
		body.push(line);
	}
	return body.join("\n");
}

export function cells(line: string): string[] {
	return line
		.split(/(?<!\\)\|/)
		.map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

export function knownVerbs(skill: string): Set<string> {
	const verbs = new Set<string>();
	const table = section(skill, "## Phase 0 — Entry detection");
	for (const line of table.split("\n")) {
		if (!line.startsWith("| `^")) continue;
		const row = cells(line);
		const matchCell = row[1] ?? "";
		for (const match of matchCell.matchAll(/`(\^[^`]+)`/g)) {
			const source = match[1] ?? "";
			const names = source.match(/^\^\(?([a-z|]+)/)?.[1];
			if (!names) continue;
			for (const name of names.split("|")) {
				if (name.length > 0) verbs.add(name);
			}
		}
	}
	return verbs;
}

function normaliseTag(tag: string): string {
	return tag
		.replace(/!(N|<iid>|\d+)/g, "!N")
		.replace(/<[^>]+>|[A-Z][A-Z0-9]+-\d+/g, "<x>")
		.replace(/\s+/g, " ")
		.trim();
}

function statusMatches(actual: string, tableTag: string): boolean {
	const have = normaliseTag(actual);
	const want = normaliseTag(tableTag);
	if (have === want) return true;
	const placeholder = want.indexOf("<x>");
	if (placeholder < 0) return false;
	const prefix = want.slice(0, placeholder).trimEnd();
	return have.startsWith(prefix);
}

function firstVerb(nextCell: string, status: string): string | null {
	if (/^\s*nothing\b/i.test(nextCell)) return null;
	let best: { index: number; verb: string } | null = null;
	for (const { pattern, verb } of VERB_KEYWORDS) {
		const index = nextCell.search(pattern);
		if (index < 0) continue;
		if (best === null || index < best.index) best = { index, verb };
	}
	if (best) return best.verb;
	if (/^\[waiting:/i.test(status.trim())) return "auto";
	if (/^\[paused: budget\]/i.test(status.trim())) return "auto";
	return null;
}

function nextVerbForStatus(status: string | null): string | null {
	if (status === null || status.trim() === "") return "draft";
	const actual = status.trim().startsWith("[")
		? status.trim()
		: `[${status.trim()}]`;
	const table = section(readNextStepTable(), "### Next step by status");
	for (const line of table.split("\n")) {
		if (
			!line.startsWith("| ") ||
			line.startsWith("| Status") ||
			line.startsWith("|---")
		) {
			continue;
		}
		const cols = cells(line);
		const statusCell = cols[1] ?? "";
		const nextCell = cols[2] ?? "";
		if (!statusCell.startsWith("`[")) continue;
		const tableTag = statusCell.slice(1, -1);
		if (!statusMatches(actual, tableTag)) continue;
		return firstVerb(nextCell, actual);
	}
	return null;
}

function prettyVerb(verb: string): string {
	if (verb === "ship") return "Release readiness";
	if (verb === "address") return "Address comments";
	return `${verb.charAt(0).toUpperCase()}${verb.slice(1)}`;
}

export function classifyEntry(args: string): ClassifiedEntry {
	const verbs = knownVerbs(readSkill());
	const { level, args: trimmed } = splitLevel(args, verbs);
	const withLevel = level ? { level } : {};
	if (TICKET_KEY.test(trimmed)) {
		return { kind: "bare-key", key: trimmed, ...withLevel };
	}
	const first = trimmed.split(/\s+/, 2)[0] ?? "";
	const rest = trimmed.slice(first.length).trim();
	if (verbs.has(first)) {
		return {
			kind: "explicit-verb",
			verb: first === "build" ? "execute" : first,
			rest,
			...withLevel,
		};
	}
	if (
		COMMAND_WORD.test(first) &&
		(rest === "" || TICKET_KEY.test(rest) || IID.test(rest))
	) {
		return { kind: "unknown", args: trimmed, ...withLevel };
	}
	return { kind: "other", args: trimmed, ...withLevel };
}

function stopped(reason: string, nextCommand?: string): NextAction {
	return nextCommand
		? { kind: "stop", reason, nextCommand }
		: { kind: "stop", reason };
}

function selectMonitorAction(rest: string): NextAction {
	const trimmed = rest.trim();
	if (trimmed === "") {
		return {
			kind: "run",
			verb: "monitor",
			singleStep: true,
			host: MONITOR_LOOPBACK,
			port: MONITOR_DEFAULT_PORT,
			command: `scripts/monitor-server.ts --port ${MONITOR_DEFAULT_PORT}`,
		};
	}
	const tokens = trimmed.split(/\s+/);
	if (
		tokens.some((token) => token === "--host" || token.startsWith("--host="))
	) {
		return stopped(
			`Monitor binds only to the ${MONITOR_LOOPBACK} loopback address and rejects --host. Pass no flags or --port with an integer from ${MONITOR_MIN_PORT} to ${MONITOR_MAX_PORT}.`,
		);
	}
	if (tokens.length === 2 && tokens[0] === "--port") {
		const rawPort = tokens[1] ?? "";
		if (CANONICAL_POSITIVE_INT.test(rawPort)) {
			const port = Number(rawPort);
			if (
				Number.isInteger(port) &&
				port >= MONITOR_MIN_PORT &&
				port <= MONITOR_MAX_PORT
			) {
				return {
					kind: "run",
					verb: "monitor",
					singleStep: true,
					host: MONITOR_LOOPBACK,
					port,
					command: `scripts/monitor-server.ts --port ${port}`,
				};
			}
		}
		return stopped(
			`Monitor --port must be an unprivileged integer from ${MONITOR_MIN_PORT} to ${MONITOR_MAX_PORT} on ${MONITOR_LOOPBACK} loopback only.`,
		);
	}
	if (tokens[0] === "--port" || tokens[0]?.startsWith("--port=")) {
		return stopped(
			`Monitor --port must be an unprivileged integer from ${MONITOR_MIN_PORT} to ${MONITOR_MAX_PORT} on ${MONITOR_LOOPBACK} loopback only.`,
		);
	}
	return stopped(
		`Monitor accepts only an optional --port <${MONITOR_MIN_PORT}-${MONITOR_MAX_PORT}> argument and binds only to ${MONITOR_LOOPBACK} loopback.`,
	);
}

function isExecuting(status: string | null): boolean {
	if (status === null || status.trim() === "") return false;
	const actual = status.trim().startsWith("[")
		? status.trim()
		: `[${status.trim()}]`;
	return statusMatches(actual, "[executing]");
}

function fromExecutingRecovery(
	recovery: ExecuteRecovery,
	entry: ClassifiedEntry,
	continuousDelivery = false,
): NextAction {
	if (recovery.kind === "review") {
		if (
			entry.kind === "explicit-verb" &&
			entry.verb !== "review" &&
			!ALWAYS_ALLOWED.has(entry.verb)
		) {
			return stopped(
				`${prettyVerb(entry.verb)} is not the next step for this ticket.`,
			);
		}
		return {
			kind: "run",
			verb: "review",
			singleStep: !continuousDelivery,
			iid: recovery.iid,
		};
	}
	if (recovery.kind === "wait") {
		return { kind: "wait", reason: recovery.reason };
	}
	if (recovery.kind === "escalate") {
		return { kind: "escalate", reason: recovery.reason };
	}
	if (entry.kind === "explicit-verb" && entry.verb === "execute") {
		return { kind: "run", verb: "execute", singleStep: true };
	}
	if (recovery.kind === "interrupted" && continuousDelivery) {
		return { kind: "run", verb: "execute", singleStep: false };
	}
	if (entry.kind === "explicit-verb" && !ALWAYS_ALLOWED.has(entry.verb)) {
		return stopped(
			`${prettyVerb(entry.verb)} is not the next step for this ticket.`,
		);
	}
	return stopped(recovery.reason, recovery.nextCommand);
}

export function selectNextAction(
	input: NextActionInput,
	writer?: LedgerWriter,
): NextAction {
	void writer;
	let entry: ClassifiedEntry;
	try {
		entry = classifyEntry(input.args);
	} catch (error) {
		return stopped(error instanceof Error ? error.message : String(error));
	}
	const action = selectForEntry(entry, input);
	return action.kind === "run" && entry.level
		? { ...action, level: entry.level }
		: action;
}

function selectForEntry(
	entry: ClassifiedEntry,
	input: NextActionInput,
): NextAction {
	if (entry.kind === "unknown" || entry.kind === "other") {
		return stopped("That is not a known delivery command.");
	}

	if (entry.kind === "explicit-verb" && entry.verb === "monitor") {
		return selectMonitorAction(entry.rest);
	}

	if (entry.kind === "explicit-verb" && entry.verb === "debug") {
		if (entry.rest.trim() === "") {
			return stopped("Debug requires a symptom to investigate.");
		}
		return { kind: "run", verb: "debug", singleStep: true };
	}

	if (entry.kind === "explicit-verb" && entry.verb === "research") {
		if (entry.rest.trim() === "") {
			return stopped("Research requires an idea or ask to evaluate.");
		}
		return { kind: "run", verb: "research", singleStep: true };
	}

	if (entry.kind === "explicit-verb" && entry.verb === "quick") {
		if (entry.rest.trim() === "") {
			return stopped("Quick requires a task description.");
		}
		return { kind: "run", verb: "quick", singleStep: true };
	}

	if (entry.kind === "explicit-verb" && entry.verb === "hillclimb") {
		if (entry.rest.trim() === "") {
			return stopped("Hillclimb requires a target metric or fixture.");
		}
		return { kind: "run", verb: "hillclimb", singleStep: true };
	}

	if (isExecuting(input.status)) {
		if (!input.recovery) {
			return stopped(
				"Delivery cannot tell a live execute run from a crash until the merge request and whether execute is still running have been checked.",
			);
		}
		return fromExecutingRecovery(
			recoverExecuting(input.recovery),
			entry,
			input.continuousDelivery,
		);
	}

	if (entry.kind === "explicit-verb" && ALWAYS_ALLOWED.has(entry.verb)) {
		return { kind: "run", verb: entry.verb, singleStep: true };
	}

	const status = input.status ?? "";
	if (statusMatches(status, "[paused: budget]")) {
		if (input.budgetApproval !== true) {
			return {
				kind: "wait",
				reason:
					"Budget pause needs an Approval that raises the ceiling or confirms continuation.",
			};
		}
		return { kind: "run", verb: "auto", singleStep: false };
	}

	const normalizedStatus = status.trim().startsWith("[")
		? status.trim().toLowerCase()
		: `[${status.trim().toLowerCase()}]`;
	if (normalizedStatus === "[stopped: worker idle]") {
		if (input.idleRecoveryApproved !== true) {
			return stopped(
				"Worker stopped as idle. Verify no worker is active, no open change exists, and saved artifacts match the approved spec with scripts/idle-recovery.ts check, then record operator approval with scripts/idle-recovery.ts apply before resuming.",
			);
		}
		if (!input.recovery) {
			return stopped(
				"Idle worker recovery requires verified recovery evidence (inactive owner, no open change, and attributable artifacts) before resuming.",
			);
		}
		return fromExecutingRecovery(
			recoverExecuting(input.recovery),
			entry,
			input.continuousDelivery,
		);
	}

	if (statusMatches(status, "[groomed]") && input.blockersMerged !== true) {
		return stopped(
			"Draft needs blocker evidence. Pass blockersMerged: true when blockedBy is empty or every recorded blocker is merged.",
		);
	}
	if (statusMatches(status, "[no-go <x>]")) {
		if (input.noGoNext === "wait") {
			return {
				kind: "wait",
				reason:
					"Release readiness is waiting on pipeline or conflict evidence.",
			};
		}
		if (input.noGoNext === "risk-acceptance") {
			return stopped(
				"Release readiness needs an explicit head-scoped risk acceptance.",
			);
		}
		if (input.noGoNext === "acknowledgement") {
			return stopped(
				"Release readiness needs the operator to acknowledge a fact to confirm before merging.",
			);
		}
		if (input.noGoNext !== "address") {
			return stopped(
				"Classify the NO-GO blocker before selecting the next action.",
			);
		}
	}
	if (statusMatches(status, "[verified <x>]")) {
		if (input.remainingKeys === undefined) {
			return stopped(
				"Check the run ledger for unfinished keys before starting retro.",
			);
		}
		if (input.remainingKeys > 0) {
			return stopped("Other delivery keys remain; choose the next ready key.");
		}
	}

	const next = nextVerbForStatus(input.status);

	if (entry.kind === "bare-key") {
		if (!next) {
			return stopped("There is no next delivery step for this ticket.");
		}
		return { kind: "run", verb: next, singleStep: true };
	}

	if (!next) {
		return stopped("There is no next delivery step for this ticket.");
	}
	if (entry.verb !== next) {
		return stopped(
			`${prettyVerb(entry.verb)} is not the next step for this ticket.`,
		);
	}
	return { kind: "run", verb: entry.verb, singleStep: true };
}

if (import.meta.main) {
	const args = process.argv[2] ?? "";
	const statusArg = process.argv[3];
	const status = !statusArg || statusArg === "-" ? null : statusArg;
	const contextPath = process.argv[4];
	const context = contextPath
		? NextActionContext.parse(await Bun.file(contextPath).json())
		: {};
	const result = selectNextAction({ args, status, ...context });
	console.log(JSON.stringify(result));
	process.exit(result.kind === "run" ? 0 : 1);
}
