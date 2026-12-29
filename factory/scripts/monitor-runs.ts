import {
	closeSync,
	existsSync,
	lstatSync,
	openSync,
	readFileSync,
	readSync,
	readdirSync,
	statSync,
} from "node:fs";
import { basename, join } from "node:path";
import { findChange } from "./find-change";
import { resolveStateRoot } from "./improvement-state";
import {
	appendApprovalToLedger,
	ledgerEntryLines,
	ledgerGeneration,
	splitTableCells,
} from "./ledger-store";
import {
	NEEDS_VALIDATION_ACK_PHRASE,
	needsValidationAcknowledgements,
	parseNeedsValidationItems,
} from "./needs-validation";
import { scrubCommandOutput } from "./output-scrub";
import { openNeedsValidation } from "./readiness-decision";
import { formatReviewSummary } from "./review-summary";
import { redZoneApproved } from "./risk-zones";
import {
	type BudgetUnit,
	type DispatchTier,
	type SpendSource,
	assertSafeRunId,
	checkBudget,
	raiseCeiling,
	readSpend,
	unmeasuredDispatches,
	writeSpend,
} from "./run-spend";
import { MAX_MARKER } from "./stage3-readiness";
import { parseReviewVerdict } from "./verdicts";

export const ALLOWED_APPROVAL_KINDS = [
	"red-zone",
	"needs-validation",
	"budget-raise",
] as const;
export type ApprovalKind = (typeof ALLOWED_APPROVAL_KINDS)[number];

export interface HoldoutVerdictSummary {
	satisfied: "yes" | "changes_requested" | "reject";
	specFaithful: boolean;
	testsMeaningful: boolean;
	codeMatchesSpec: boolean;
	readyForMain: boolean;
	findings: string[];
	shouldEscalate: boolean;
	summary: string;
}

export interface DiffExcerpt {
	text: string;
	truncated: boolean;
	totalChars: number;
}

export interface RunTicketNode {
	key: string;
	title: string;
	stage: string;
	mr: string | null;
	blockedBy: string[];
	status: string;
	wave: number;
	change: string | null;
	holdoutVerdict: HoldoutVerdictSummary | null;
	diffExcerpt: DiffExcerpt | null;
}

export interface RunWaveSummary {
	wave: number;
	keys: string[];
	status: "done" | "active" | "waiting" | "paused" | "pending";
}

export interface RunBudgetSummary {
	spent: number;
	ceiling: number;
	limit: number;
	unit: BudgetUnit;
	source: SpendSource;
	softFraction: number;
	softArmed: boolean;
	generation: number;
	percent: number;
	unmeasuredDispatches: number;
	dispatchesByTier: Record<DispatchTier, number>;
	paused: boolean;
	pauseKind?: "soft" | "hard" | "preflight" | "unmeasured";
}

export interface InboxItem {
	id: string;
	kind: ApprovalKind;
	targetId: string;
	requiredPhrase: string;
	summary: string;
	key?: string;
	mr?: string;
	path?: string;
	title?: string;
	missingFact?: string;
	ownerCheck?: string;
	spent?: number;
	ceiling?: number;
	unit?: BudgetUnit;
}

export interface MonitorRun {
	runId: string;
	file: string;
	title: string;
	targetRepo: string | null;
	created: string | null;
	generation: number;
	level: string | null;
	continuousDelivery: boolean;
	status: "active" | "waiting" | "paused" | "completed";
	pauseReason: string | null;
	tickets: RunTicketNode[];
	waves: RunWaveSummary[];
	budget: RunBudgetSummary | null;
	inboxItems: InboxItem[];
}

export interface MonitorRunsSnapshot {
	generatedAt: string;
	stateRoot: string;
	runs: MonitorRun[];
	unreadable: { file: string; reason: string }[];
	summary: {
		totalRuns: number;
		activeRuns: number;
		waitingRuns: number;
		pausedRuns: number;
		completedRuns: number;
		pendingInboxCount: number;
	};
}

export interface InboxApprovalInput {
	repoRoot: string;
	stateRoot?: string;
	runId: string;
	kind: ApprovalKind;
	expectedGeneration: number;
	targetId: string;
	operatorWords: string;
	newCeiling?: number;
	mr?: string;
	now?: Date;
	env?: Record<string, string | undefined>;
}

export interface InboxApprovalResult {
	ok: true;
	runId: string;
	kind: ApprovalKind;
	targetId: string;
	generation: number;
	line: string;
	approvedCeiling?: number;
	spendGeneration?: number;
}

export class InboxValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "InboxValidationError";
	}
}

export class InboxNotFoundError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "InboxNotFoundError";
	}
}

const WORK_ITEM_KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const TARGET_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const FULL_SHA = /^[0-9a-f]{40}$/i;
const MAX_DIFF_READ_BYTES = 64 * 1024;
const MAX_DIFF_EXCERPT_CHARS = 6_000;
const MAX_ARTIFACT_BYTES = 1024 * 1024;
const DONE_STATUS = /^\[(?:merged|verified|retro done|done)\b/i;
const INACTIVE_STATUS =
	/^\[(?:(?:merged|verified|regressed)\b|stopped:|triage: (?:wont-fix|duplicate)\b|retro done\])/i;
const CANNED_WORDS =
	/^(?:yes|y|ok|okay|approve|approved|lgtm|confirm|confirmed|go|continue|proceed|ack|acknowledged)$/i;

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function listDirs(path: string): string[] {
	if (!existsSync(path)) return [];
	try {
		return readdirSync(path).filter((name) => {
			try {
				return statSync(join(path, name)).isDirectory();
			} catch {
				return false;
			}
		});
	} catch {
		return [];
	}
}

function collectChangeNames(repoRoot: string): string[] {
	const changes = join(repoRoot, "openspec", "changes");
	const active = listDirs(changes).filter((name) => name !== "archive");
	const archived = listDirs(join(changes, "archive")).map((name) =>
		name.replace(/^\d{4}-\d{2}-\d{2}-/, ""),
	);
	return [...new Set([...active, ...archived])];
}

function parseBlockedBy(raw: string): string[] {
	const trimmed = raw.trim();
	if (!trimmed || /^(-|none|n\/a|—|–)$/i.test(trimmed)) return [];
	return trimmed
		.split(/[,;]+/)
		.map((part) => part.trim())
		.filter((part) => part.length > 0 && !/^(-|none|n\/a)$/i.test(part));
}

function mrIidOf(mr: string | null): string | null {
	if (!mr) return null;
	const match = mr.trim().match(/^!?(\d+)$/);
	return match?.[1] ? String(Number(match[1])) : null;
}

function parseHeader(markdown: string): {
	title: string | null;
	targetRepo: string | null;
	created: string | null;
	levelFromLedger: string | null;
	continuousDelivery: boolean;
} {
	const lines = markdown.split(/\r?\n/);
	let title: string | null = null;
	let targetRepo: string | null = null;
	let created: string | null = null;
	for (const line of lines) {
		if (/^## /.test(line)) break;
		if (title === null && line.startsWith("# ")) {
			title = line.slice(2).trim() || null;
		}
		if (targetRepo === null) {
			const targetMatch = line.match(/^Target\s+repo:\s*(.+)$/i);
			if (targetMatch?.[1]) {
				const trimmed = targetMatch[1].trim();
				if (trimmed) targetRepo = scrubCommandOutput(trimmed);
			}
		}
		const createdMatch = line.match(/^Created:\s*(\S+)/);
		if (createdMatch?.[1]) created = createdMatch[1];
	}
	const levelMatch = markdown.match(/\blevel\s+(min|standard|max)\b/i);
	const levelFromLedger = levelMatch?.[1] ? levelMatch[1].toLowerCase() : null;
	const continuousDelivery = /\bcontinuous-delivery:\s*yes\b/i.test(markdown);
	return { title, targetRepo, created, levelFromLedger, continuousDelivery };
}

function readRunContract(
	stateRoot: string,
	runId: string,
): { level?: string; continuousDelivery?: boolean } {
	const path = join(stateRoot, "runs", `${runId}.run-contract.json`);
	if (!existsSync(path)) return {};
	try {
		const raw = JSON.parse(readFileSync(path, "utf8")) as {
			level?: unknown;
			continuousDelivery?: unknown;
		};
		return {
			...(typeof raw.level === "string" && raw.level.trim() !== ""
				? { level: raw.level.trim() }
				: {}),
			...(typeof raw.continuousDelivery === "boolean"
				? { continuousDelivery: raw.continuousDelivery }
				: {}),
		};
	} catch {
		return {};
	}
}

interface RawKeyRow {
	key: string;
	title: string;
	stage: string;
	mr: string | null;
	blockedBy: string[];
	status: string;
}

function parseKeysTable(markdown: string): RawKeyRow[] {
	const lines = markdown.split(/\r?\n/);
	let inKeys = false;
	const tableLines: string[] = [];
	for (const line of lines) {
		if (/^## /.test(line)) {
			if (inKeys) break;
			inKeys = line.trim().toLowerCase() === "## keys";
			continue;
		}
		if (!inKeys) continue;
		if (line.trim().startsWith("|")) {
			tableLines.push(line.trim());
		} else if (tableLines.length > 0) {
			break;
		}
	}
	if (tableLines.length === 0) return [];
	const header = splitTableCells(tableLines[0] ?? "").map((c) =>
		c.toLowerCase(),
	);
	const col = (name: string, fallback: number): number => {
		const idx = header.indexOf(name);
		return idx >= 0 ? idx : fallback;
	};
	const keyIdx = col("key", 0);
	const titleIdx = col("title", 1);
	const stageIdx = col("stage", 2);
	const mrIdx = col("mr", 3);
	const blockedIdx = col("blocked by", 4);
	const statusIdx = col("status", 5);

	const rows: RawKeyRow[] = [];
	for (const line of tableLines.slice(1)) {
		if (/^[|\s:-]+$/.test(line)) continue;
		const cells = splitTableCells(line);
		const key = (cells[keyIdx] ?? "").trim();
		if (!WORK_ITEM_KEY.test(key)) continue;
		const rawMr = (cells[mrIdx] ?? "").trim();
		const mrMatch = rawMr.match(/!?(\d+)/);
		const mr = mrMatch?.[1] ? `!${Number(mrMatch[1])}` : null;
		rows.push({
			key,
			title: scrubCommandOutput((cells[titleIdx] ?? "").trim()),
			stage: (cells[stageIdx] ?? "").trim(),
			mr,
			blockedBy: parseBlockedBy(cells[blockedIdx] ?? ""),
			status: scrubCommandOutput((cells[statusIdx] ?? "").trim()),
		});
	}
	return rows;
}

function computeWaves(rows: readonly RawKeyRow[]): Map<string, number> {
	const byKey = new Map(rows.map((r) => [r.key, r]));
	const memo = new Map<string, number>();

	const depthOf = (key: string, visiting: Set<string>): number => {
		const cached = memo.get(key);
		if (cached !== undefined) return cached;
		const row = byKey.get(key);
		if (!row || row.blockedBy.length === 0) {
			memo.set(key, 0);
			return 0;
		}
		visiting.add(key);
		let maxParent = -1;
		for (const dep of row.blockedBy) {
			if (!byKey.has(dep) || visiting.has(dep)) continue;
			const parentDepth = depthOf(dep, visiting);
			if (parentDepth > maxParent) maxParent = parentDepth;
		}
		visiting.delete(key);
		const wave = maxParent + 1;
		memo.set(key, wave);
		return wave;
	};

	for (const row of rows) {
		depthOf(row.key, new Set());
	}
	return memo;
}

function summarizeWaves(tickets: readonly RunTicketNode[]): RunWaveSummary[] {
	const grouped = new Map<number, RunTicketNode[]>();
	for (const ticket of tickets) {
		const list = grouped.get(ticket.wave) ?? [];
		list.push(ticket);
		grouped.set(ticket.wave, list);
	}
	return [...grouped.entries()]
		.sort(([a], [b]) => a - b)
		.map(([wave, list]) => {
			let status: RunWaveSummary["status"] = "pending";
			if (list.some((t) => /\[paused:/i.test(t.status))) {
				status = "paused";
			} else if (list.some((t) => /\[(?:waiting|stopped):/i.test(t.status))) {
				status = "waiting";
			} else if (list.every((t) => DONE_STATUS.test(t.status))) {
				status = "done";
			} else if (
				list.some(
					(t) => !/^\[?(?:pending|queued|blocked|-)?\]?$/i.test(t.status),
				)
			) {
				status = "active";
			}
			return {
				wave,
				keys: list.map((t) => t.key),
				status,
			};
		});
}

function readHoldoutVerdict(
	repoRoot: string,
	change: string | null,
): HoldoutVerdictSummary | null {
	if (!change) return null;
	const path = join(repoRoot, ".review", change, "holdout-verdict.json");
	if (!existsSync(path)) return null;
	try {
		const st = lstatSync(path);
		if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_ARTIFACT_BYTES) {
			return null;
		}
		const verdict = parseReviewVerdict(readFileSync(path, "utf8"));
		return {
			satisfied: verdict.satisfied,
			specFaithful: verdict.specFaithful,
			testsMeaningful: verdict.testsMeaningful,
			codeMatchesSpec: verdict.codeMatchesSpec,
			readyForMain: verdict.readyForMain,
			findings: verdict.findings.map((f) => scrubCommandOutput(f)),
			shouldEscalate: verdict.shouldEscalate,
			summary: scrubCommandOutput(formatReviewSummary(verdict)),
		};
	} catch {
		return null;
	}
}

function readDiffExcerpt(
	repoRoot: string,
	change: string | null,
): DiffExcerpt | null {
	if (!change) return null;
	const path = join(repoRoot, ".review", change, "diff.patch");
	if (!existsSync(path)) return null;
	try {
		const st = lstatSync(path);
		if (st.isSymbolicLink() || !st.isFile()) return null;
		const toRead = Math.min(st.size, MAX_DIFF_READ_BYTES);
		const buf = Buffer.alloc(toRead);
		const fd = openSync(path, "r");
		try {
			readSync(fd, buf, 0, toRead, 0);
		} finally {
			closeSync(fd);
		}
		const scrubbed = scrubCommandOutput(buf.toString("utf8"));
		const truncated =
			st.size > MAX_DIFF_READ_BYTES || scrubbed.length > MAX_DIFF_EXCERPT_CHARS;
		const text =
			scrubbed.length > MAX_DIFF_EXCERPT_CHARS
				? `${scrubbed.slice(0, MAX_DIFF_EXCERPT_CHARS)}\n... [truncated]`
				: scrubbed;
		return {
			text,
			truncated,
			totalChars: st.size,
		};
	} catch {
		return null;
	}
}

function readLatestMaxPass(
	repoRoot: string,
	iid: string,
): { head: string; markdown: string } | null {
	const base = join(repoRoot, ".review", `mr-${iid}`);
	try {
		const baseStat = lstatSync(base);
		if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) return null;
	} catch {
		return null;
	}
	let heads: string[];
	try {
		heads = readdirSync(base).filter((name) => FULL_SHA.test(name));
	} catch {
		return null;
	}
	const candidates: { head: string; mtime: number; markdown: string }[] = [];
	for (const head of heads) {
		const maxPath = join(base, head, "max.md");
		try {
			const st = lstatSync(maxPath);
			if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_ARTIFACT_BYTES) {
				continue;
			}
			const markdown = readFileSync(maxPath, "utf8");
			const lines = markdown.split("\n").filter((l) => l.trim() !== "");
			const last = (lines.at(-1) ?? "").trim();
			const marker = MAX_MARKER.exec(last);
			if (
				!marker ||
				marker[1] !== iid ||
				(marker[2] ?? "").toLowerCase() !== head.toLowerCase()
			) {
				continue;
			}
			candidates.push({ head, mtime: st.mtimeMs, markdown });
		} catch {
			// Skip unreadable artifact
		}
	}
	candidates.sort((a, b) => b.mtime - a.mtime || a.head.localeCompare(b.head));
	const latest = candidates[0];
	return latest ? { head: latest.head, markdown: latest.markdown } : null;
}

function isNeedsValidationAcknowledgedInApprovals(
	markdown: string,
	targetId: string,
): boolean {
	const escaped = escapeRegExp(targetId);
	const pattern = new RegExp(
		`\\b${escapeRegExp(NEEDS_VALIDATION_ACK_PHRASE)}\\s+${escaped}(?:\\s|$|[.,;:!?])`,
		"i",
	);
	return ledgerEntryLines(markdown, "Approvals").some((line) =>
		pattern.test(line),
	);
}

function detectInboxItems(input: {
	repoRoot: string;
	runId: string;
	markdown: string;
	tickets: readonly RunTicketNode[];
	budget: RunBudgetSummary | null;
}): InboxItem[] {
	const { repoRoot, runId, markdown, tickets, budget } = input;
	const items: InboxItem[] = [];
	const seenRedZone = new Set<string>();
	const seenNv = new Set<string>();

	const stops = ledgerEntryLines(markdown, "Stops");
	const keyByChange = new Map<string, string>();
	for (const ticket of tickets) {
		if (ticket.change) keyByChange.set(ticket.change, ticket.key);
	}

	// 1. Red-zone pending approvals from Stops and ticket statuses
	const addRedZone = (changeName: string, summary: string, key?: string) => {
		if (seenRedZone.has(changeName)) return;
		if (redZoneApproved(markdown, changeName)) return;
		seenRedZone.add(changeName);
		items.push({
			id: `red-zone:${changeName}`,
			kind: "red-zone",
			targetId: changeName,
			requiredPhrase: `red-zone ${changeName}`,
			summary: scrubCommandOutput(summary),
			...(key ? { key } : {}),
		});
	};

	for (const line of stops) {
		const match = /\bred-zone\s+([A-Za-z0-9][A-Za-z0-9._-]*)/i.exec(line);
		if (match?.[1]) {
			const changeName = match[1];
			const keyMatch = /\b([A-Z][A-Z0-9]+-\d+)\b/.exec(line);
			addRedZone(
				changeName,
				line,
				keyMatch?.[1] ?? keyByChange.get(changeName),
			);
		}
	}
	for (const ticket of tickets) {
		if (!/red-zone/i.test(ticket.status)) continue;
		const match = /\bred-zone\s+([A-Za-z0-9][A-Za-z0-9._-]*)/i.exec(
			ticket.status,
		);
		const changeName = match?.[1] ?? ticket.change;
		if (changeName) {
			addRedZone(
				changeName,
				`${ticket.key} (${ticket.title}): ${ticket.status}`,
				ticket.key,
			);
		}
	}

	// 2. Open needs-validation items from stamped .review/mr-<iid>/<head>/max.md
	const acknowledgements = needsValidationAcknowledgements(markdown);
	const seenMr = new Set<string>();
	for (const ticket of tickets) {
		if (INACTIVE_STATUS.test(ticket.status)) continue;
		const iid = mrIidOf(ticket.mr);
		if (!iid || seenMr.has(iid)) continue;
		seenMr.add(iid);
		const latest = readLatestMaxPass(repoRoot, iid);
		if (!latest) continue;
		const parsed = parseNeedsValidationItems(latest.markdown);
		const open = openNeedsValidation(iid, parsed.items, acknowledgements);
		for (const nv of open) {
			if (seenNv.has(nv.id)) continue;
			seenNv.add(nv.id);
			items.push({
				id: `needs-validation:${nv.id}`,
				kind: "needs-validation",
				targetId: nv.id,
				mr: iid,
				key: ticket.key,
				path: scrubCommandOutput(nv.path),
				title: scrubCommandOutput(nv.title),
				missingFact: scrubCommandOutput(nv.missingFact),
				ownerCheck: scrubCommandOutput(nv.ownerCheck),
				requiredPhrase: `${NEEDS_VALIDATION_ACK_PHRASE} ${nv.id}`,
				summary: scrubCommandOutput(`${nv.title} (${nv.path})`),
			});
		}
	}

	// 2b. Also detect needs-validation stops recorded in ## Stops or ticket status
	const addStopNv = (
		targetId: string,
		summary: string,
		meta: {
			mr?: string;
			key?: string;
			missingFact?: string;
			ownerCheck?: string;
		},
	) => {
		if (seenNv.has(targetId)) return;
		if (isNeedsValidationAcknowledgedInApprovals(markdown, targetId)) return;
		seenNv.add(targetId);
		items.push({
			id: `needs-validation:${targetId}`,
			kind: "needs-validation",
			targetId,
			requiredPhrase: `${NEEDS_VALIDATION_ACK_PHRASE} ${targetId}`,
			summary: scrubCommandOutput(summary),
			...(meta.mr ? { mr: meta.mr } : {}),
			...(meta.key ? { key: meta.key } : {}),
			...(meta.missingFact
				? { missingFact: scrubCommandOutput(meta.missingFact) }
				: {}),
			...(meta.ownerCheck
				? { ownerCheck: scrubCommandOutput(meta.ownerCheck) }
				: {}),
		});
	};

	for (const line of stops) {
		const match =
			/\bneeds-validation\s+(NV-[0-9a-f]{8}|[A-Za-z0-9][A-Za-z0-9._-]*)/i.exec(
				line,
			);
		if (!match?.[1]) continue;
		const targetId = match[1];
		const mrMatch = /!(\d+)/.exec(line);
		const keyMatch = /\b([A-Z][A-Z0-9]+-\d+)\b/.exec(line);
		const factMatch = /missing fact:\s*([^—]+?)(?:\s+—|$)/i.exec(line);
		const checkMatch = /owner check:\s*([^—]+?)(?:\s+—|$)/i.exec(line);
		const matchedTicket =
			tickets.find((t) => t.key === keyMatch?.[1]) ??
			tickets.find((t) => mrIidOf(t.mr) === mrMatch?.[1]);
		addStopNv(targetId, line, {
			mr: mrMatch?.[1] ?? mrIidOf(matchedTicket?.mr ?? null) ?? undefined,
			key: keyMatch?.[1] ?? matchedTicket?.key,
			missingFact: factMatch?.[1]?.trim(),
			ownerCheck: checkMatch?.[1]?.trim(),
		});
	}

	for (const ticket of tickets) {
		const match =
			/\bneeds-validation\s+(NV-[0-9a-f]{8}|[A-Za-z0-9][A-Za-z0-9._-]*)/i.exec(
				ticket.status,
			);
		if (!match?.[1]) continue;
		addStopNv(match[1], `${ticket.key} (${ticket.title}): ${ticket.status}`, {
			mr: mrIidOf(ticket.mr) ?? undefined,
			key: ticket.key,
		});
	}

	// 3. Budget pause inbox item
	const budgetTicketPaused = tickets.some((t) =>
		/\[paused:\s*budget\]/i.test(t.status),
	);
	if (budget?.paused || budgetTicketPaused) {
		const summary = budget
			? `Budget paused (${budget.pauseKind ?? "budget"}): spent ${budget.spent} of ${budget.ceiling} ${budget.unit} (${budget.source})`
			: `Run ${runId} is paused on budget`;
		items.push({
			id: `budget-raise:${runId}`,
			kind: "budget-raise",
			targetId: runId,
			requiredPhrase: "raise budget ceiling",
			summary,
			...(budget
				? { spent: budget.spent, ceiling: budget.ceiling, unit: budget.unit }
				: {}),
		});
	}

	return items;
}

function resolveRunStatus(
	tickets: readonly RunTicketNode[],
	budget: RunBudgetSummary | null,
	inboxItems: readonly InboxItem[],
): { status: MonitorRun["status"]; pauseReason: string | null } {
	const pausedTicket = tickets.find((t) => /\[paused:[^\]]+\]/i.test(t.status));
	if (budget?.paused || pausedTicket) {
		return {
			status: "paused",
			pauseReason: pausedTicket?.status || "[paused: budget]",
		};
	}
	const waitingTicket = tickets.find((t) =>
		/\[(?:waiting|stopped):[^\]]+\]/i.test(t.status),
	);
	if (waitingTicket || inboxItems.length > 0) {
		const firstInbox = inboxItems[0];
		return {
			status: "waiting",
			pauseReason:
				waitingTicket?.status ||
				(firstInbox
					? `[waiting: ${firstInbox.kind} ${firstInbox.targetId}]`
					: "[waiting: human]"),
		};
	}
	if (tickets.length > 0 && tickets.every((t) => DONE_STATUS.test(t.status))) {
		return { status: "completed", pauseReason: null };
	}
	return { status: "active", pauseReason: null };
}

export async function aggregateRuns(options: {
	repoRoot: string;
	stateRoot?: string;
	runId?: string;
	now?: Date;
	env?: Record<string, string | undefined>;
}): Promise<MonitorRunsSnapshot> {
	const now = options.now ?? new Date();
	const env = options.env ?? process.env;
	const stateRoot =
		options.stateRoot ?? resolveStateRoot(env, options.repoRoot);
	const runsDir = join(stateRoot, "runs");
	const runs: MonitorRun[] = [];
	const unreadable: { file: string; reason: string }[] = [];

	if (existsSync(runsDir)) {
		const changeNames = collectChangeNames(options.repoRoot);
		const files = readdirSync(runsDir)
			.filter((name) => name.endsWith(".md") && name.length > 3)
			.filter((name) => !name.endsWith("-postmortem.md"))
			.sort();

		for (const file of files) {
			const runId = basename(file, ".md");
			if (options.runId !== undefined && runId !== options.runId) continue;
			const fullPath = join(runsDir, file);
			try {
				if (!statSync(fullPath).isFile()) continue;
				const markdown = readFileSync(fullPath, "utf8");
				const header = parseHeader(markdown);
				const contract = readRunContract(stateRoot, runId);
				const rawRows = parseKeysTable(markdown);
				if (rawRows.length === 0 && header.created === null) {
					throw new Error("no Keys table or Created header");
				}
				const wavesByKey = computeWaves(rawRows);
				const tickets: RunTicketNode[] = rawRows.map((row) => {
					const change =
						changeNames.length > 0
							? findChange(row.key, changeNames).match
							: null;
					return {
						...row,
						wave: wavesByKey.get(row.key) ?? 0,
						change,
						holdoutVerdict: readHoldoutVerdict(options.repoRoot, change),
						diffExcerpt: readDiffExcerpt(options.repoRoot, change),
					};
				});
				const waves = summarizeWaves(tickets);

				let budget: RunBudgetSummary | null = null;
				try {
					const spend = await readSpend(stateRoot, runId);
					if (spend) {
						const gate = checkBudget(spend, "enforce");
						const ticketPaused = tickets.some((t) =>
							/\[paused:\s*budget\]/i.test(t.status),
						);
						const paused = gate.action === "pause" || ticketPaused;
						budget = {
							spent: spend.spent,
							ceiling: spend.approvedCeiling,
							limit: spend.limit,
							unit: spend.unit,
							source: spend.source,
							softFraction: spend.softFraction,
							softArmed: spend.softArmed,
							generation: spend.generation,
							percent:
								spend.approvedCeiling > 0
									? Math.round((spend.spent / spend.approvedCeiling) * 1000) /
										10
									: 0,
							unmeasuredDispatches: unmeasuredDispatches(spend),
							dispatchesByTier: {
								standard: spend.dispatchesByTier.standard ?? 0,
								frontier: spend.dispatchesByTier.frontier ?? 0,
								lens: spend.dispatchesByTier.lens ?? 0,
							},
							paused,
							...(gate.action === "pause" ? { pauseKind: gate.kind } : {}),
						};
					}
				} catch {
					// Corrupt spend file does not hide the rest of the run
				}

				const inboxItems = detectInboxItems({
					repoRoot: options.repoRoot,
					runId,
					markdown,
					tickets,
					budget,
				});
				const { status, pauseReason } = resolveRunStatus(
					tickets,
					budget,
					inboxItems,
				);

				runs.push({
					runId,
					file,
					title: scrubCommandOutput(header.title ?? runId),
					targetRepo: header.targetRepo,
					created: header.created,
					generation: ledgerGeneration(markdown),
					level: contract.level ?? header.levelFromLedger,
					continuousDelivery:
						contract.continuousDelivery ?? header.continuousDelivery,
					status,
					pauseReason,
					tickets,
					waves,
					budget,
					inboxItems,
				});
			} catch (error) {
				unreadable.push({
					file,
					reason: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}

	const statusRank: Record<MonitorRun["status"], number> = {
		paused: 0,
		waiting: 1,
		active: 2,
		completed: 3,
	};
	runs.sort(
		(a, b) =>
			statusRank[a.status] - statusRank[b.status] ||
			(b.created ?? "").localeCompare(a.created ?? "") ||
			a.runId.localeCompare(b.runId),
	);

	return {
		generatedAt: now.toISOString(),
		stateRoot,
		runs,
		unreadable,
		summary: {
			totalRuns: runs.length,
			activeRuns: runs.filter((r) => r.status === "active").length,
			waitingRuns: runs.filter((r) => r.status === "waiting").length,
			pausedRuns: runs.filter((r) => r.status === "paused").length,
			completedRuns: runs.filter((r) => r.status === "completed").length,
			pendingInboxCount: runs.reduce((sum, r) => sum + r.inboxItems.length, 0),
		},
	};
}

function sanitizeOperatorWords(raw: string): string {
	return scrubCommandOutput(raw)
		.replace(/[\r\n\t]+/g, " ")
		.replace(/\s+/g, " ")
		.replace(/"/g, "'")
		.trim();
}

function validateOperatorWords(input: {
	kind: ApprovalKind;
	targetId: string;
	operatorWords: string;
	newCeiling?: number;
}): string {
	const cleaned = sanitizeOperatorWords(input.operatorWords);
	if (cleaned.length === 0 || CANNED_WORDS.test(cleaned)) {
		throw new InboxValidationError(
			"operatorWords must be non-empty human confirmation prose, not a canned acknowledgement",
		);
	}
	if (cleaned.length > 500) {
		throw new InboxValidationError(
			"operatorWords must be 500 characters or fewer",
		);
	}
	if (input.kind === "red-zone") {
		const pattern = new RegExp(
			`\\bred-zone\\s+${escapeRegExp(input.targetId)}(?:\\s|$|[.,;:!?])`,
		);
		if (!pattern.test(cleaned)) {
			throw new InboxValidationError(
				`operatorWords must explicitly name 'red-zone ${input.targetId}'`,
			);
		}
		return cleaned;
	}
	if (input.kind === "needs-validation") {
		const pattern = new RegExp(
			`\\b${escapeRegExp(NEEDS_VALIDATION_ACK_PHRASE)}\\s+${escapeRegExp(input.targetId)}(?:\\s|$|[.,;:!?])`,
		);
		if (!pattern.test(cleaned)) {
			throw new InboxValidationError(
				`operatorWords must explicitly name '${NEEDS_VALIDATION_ACK_PHRASE} ${input.targetId}'`,
			);
		}
		return cleaned;
	}
	// budget-raise
	if (
		typeof input.newCeiling !== "number" ||
		!Number.isFinite(input.newCeiling) ||
		input.newCeiling <= 0
	) {
		throw new InboxValidationError(
			"budget-raise requires a positive numeric newCeiling",
		);
	}
	const mentionsBudget =
		cleaned.includes(String(input.newCeiling)) ||
		/\b(?:budget|ceiling|limit)\b/i.test(cleaned);
	if (!mentionsBudget || cleaned.length < 8) {
		throw new InboxValidationError(
			`operatorWords for budget-raise must explain the ceiling raise (mentioning '${input.newCeiling}' or budget/ceiling)`,
		);
	}
	return cleaned;
}

export async function applyInboxApproval(
	input: InboxApprovalInput,
): Promise<InboxApprovalResult> {
	try {
		assertSafeRunId(input.runId);
	} catch (error) {
		throw new InboxValidationError(
			error instanceof Error ? error.message : String(error),
		);
	}
	if (
		!TARGET_ID_PATTERN.test(input.targetId) ||
		input.targetId.includes("..")
	) {
		throw new InboxValidationError("targetId is invalid");
	}
	if (
		!Number.isInteger(input.expectedGeneration) ||
		input.expectedGeneration < 0
	) {
		throw new InboxValidationError(
			"expectedGeneration must be a non-negative integer",
		);
	}
	const words = validateOperatorWords({
		kind: input.kind,
		targetId: input.targetId,
		operatorWords: input.operatorWords,
		newCeiling: input.newCeiling,
	});

	const env = input.env ?? process.env;
	const stateRoot = input.stateRoot ?? resolveStateRoot(env, input.repoRoot);
	const runsDir = join(stateRoot, "runs");
	const ledgerPath = join(runsDir, `${input.runId}.md`);
	if (!existsSync(ledgerPath)) {
		throw new InboxNotFoundError(`Run ledger '${input.runId}' does not exist`);
	}

	const stamp = (input.now ?? new Date())
		.toISOString()
		.replace(/\.\d{3}Z$/, "Z");

	if (input.kind === "red-zone") {
		const line = `- ${stamp} red-zone ${input.targetId} — mission-control — operator — "${words}"`;
		const written = await appendApprovalToLedger(
			runsDir,
			input.runId,
			input.expectedGeneration,
			line,
		);
		return {
			ok: true,
			runId: input.runId,
			kind: input.kind,
			targetId: input.targetId,
			generation: written.generation,
			line: written.line,
		};
	}

	if (input.kind === "needs-validation") {
		let iid = input.mr ? mrIidOf(input.mr) : null;
		if (!iid) {
			const snap = await aggregateRuns({
				repoRoot: input.repoRoot,
				stateRoot,
				runId: input.runId,
				now: input.now,
				env,
			});
			const matched = snap.runs[0]?.inboxItems.find(
				(item) =>
					item.kind === "needs-validation" && item.targetId === input.targetId,
			);
			iid = matched?.mr ?? "0";
		}
		const line = `- ${stamp} !${iid} — ${NEEDS_VALIDATION_ACK_PHRASE} ${input.targetId} — operator — "${words}"`;
		const written = await appendApprovalToLedger(
			runsDir,
			input.runId,
			input.expectedGeneration,
			line,
		);
		return {
			ok: true,
			runId: input.runId,
			kind: input.kind,
			targetId: input.targetId,
			generation: written.generation,
			line: written.line,
		};
	}

	// budget-raise: validate spend record before mutating anything, then CAS ledger + CAS spend
	const spend = await readSpend(stateRoot, input.runId);
	if (!spend) {
		throw new InboxNotFoundError(
			`Spend record for run '${input.runId}' does not exist`,
		);
	}
	const newCeiling = input.newCeiling as number;
	if (!(newCeiling > spend.approvedCeiling)) {
		throw new InboxValidationError(
			`newCeiling (${newCeiling}) must be greater than current approvedCeiling (${spend.approvedCeiling})`,
		);
	}
	const line = `- ${stamp} budget-raise ${input.runId} — ceiling ${spend.approvedCeiling} -> ${newCeiling} ${spend.unit} — operator — "${words}"`;
	const ledgerResult = await appendApprovalToLedger(
		runsDir,
		input.runId,
		input.expectedGeneration,
		line,
	);
	const raised = raiseCeiling(spend, newCeiling);
	const spendResult = await writeSpend(
		stateRoot,
		input.runId,
		spend.generation,
		raised,
	);
	return {
		ok: true,
		runId: input.runId,
		kind: input.kind,
		targetId: input.targetId,
		generation: ledgerResult.generation,
		line: ledgerResult.line,
		approvedCeiling: spendResult.approvedCeiling,
		spendGeneration: spendResult.generation,
	};
}
