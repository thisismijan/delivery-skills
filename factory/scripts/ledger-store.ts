import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { HOST_ID_PATTERN, parseRuntimeManifest } from "./runtime-manifest";

const ID = /^[a-z0-9][a-z0-9-]*$/i;
const OWNER_FILE = "owner.json";

export const UNKNOWN_HOST = "unknown";
export const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const MAX_HOST_LENGTH = 64;
const MODEL_SECRET_PREFIX =
	/^(?:ghp_|gho_|ghs_|ghu_|ghr_|github_pat_|glpat-|glrt-|gldt-|glptt-|gloas-|xox|sk-|AKIA)/;
const MODEL_SECRET_KEYWORD =
	/(?:token|secret|passw|passphrase|pwd|credential|auth|api_key|apikey|api-key|(?<![A-Za-z0-9_-])key)[A-Za-z0-9_-]*:/i;

export interface LedgerAttribution {
	host?: string;
	model?: string;
}

export interface ResolveHostOptions {
	host?: string;
	manifestPath?: string;
	env?: Record<string, string | undefined>;
}

export interface VerdictRowInput {
	date: string;
	mr: string;
	kind: string;
	head: string;
	base?: string;
	patchId?: string;
	verdict: string;
	by: string;
	host?: string;
	model?: string;
}

export interface ParsedVerdictRow {
	date: string;
	mr: string;
	kind: string;
	head: string;
	base: string;
	patchId: string;
	verdict: string;
	by: string;
	host?: string;
	model?: string;
}

export interface ParsedDecisionEntry {
	raw: string;
	body: string;
	host?: string;
	model?: string;
}

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const LEDGER_WRITE_INVOCATION = "scripts/ledger-store.ts <root> <id> <expected-generation|-1> <input.md>";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const LEDGER_RECOVER_INVOCATION = "scripts/ledger-store.ts recover <root> <id>";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const LEDGER_APPEND_VERDICT_INVOCATION = "scripts/ledger-store.ts append-verdict <root> <id> <expected-generation> <verdict.json> [--host <host>] [--model <model>] [--manifest <runtime-manifest.json>]";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const LEDGER_APPEND_DECISION_INVOCATION = "scripts/ledger-store.ts append-decision <root> <id> <expected-generation> <entry> [--host <host>] [--model <model>] [--manifest <runtime-manifest.json>]";
export const LEDGER_TIME_FORMAT = "yyyy-mm-ddThh:mm:ssZ";
export const CONCURRENCY_CONFLICT_EXIT_CODE = 4;

const LEDGER_TIME_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const LEDGER_TIME_EXAMPLE = "2026-11-09T13:34:05Z";
const TIMED_BULLET = /^- (\S+)(?: |$)/;
const ENTRY_SECTIONS = [
	{ name: "Stops", heading: "## stops" },
	{ name: "Approvals", heading: "## approvals" },
] as const;

export function isLedgerTime(text: string): boolean {
	if (!LEDGER_TIME_SHAPE.test(text)) return false;
	const instant = new Date(text);
	if (Number.isNaN(instant.getTime())) return false;
	return instant.toISOString().replace(".000Z", "Z") === text;
}

export function sectionEntries(markdown: string, heading: string): string[] {
	const entries: string[] = [];
	let inside = false;
	for (const line of markdown.split(/\r?\n/)) {
		if (line.trim().toLowerCase() === heading) {
			inside = true;
		} else if (line.startsWith("## ")) {
			inside = false;
		} else if (inside && line.trim() !== "") {
			entries.push(line.trim());
		}
	}
	return entries;
}

export function ledgerEntryLines(
	markdown: string,
	section: "Stops" | "Approvals" | "Decisions",
): string[] {
	return sectionEntries(markdown, `## ${section.toLowerCase()}`);
}

export function ledgerLineTime(line: string): string | undefined {
	const time = TIMED_BULLET.exec(line.trim())?.[1];
	return time !== undefined && isLedgerTime(time) ? time : undefined;
}

export function sanitizeAttributionHost(
	value: string | undefined,
): string | undefined {
	if (value === undefined) return undefined;
	const trimmed = value.trim();
	if (!trimmed || trimmed === "-" || trimmed.length > MAX_HOST_LENGTH) {
		return undefined;
	}
	return HOST_ID_PATTERN.test(trimmed) ? trimmed : undefined;
}

export function sanitizeAttributionModel(
	value: string | undefined,
): string | undefined {
	if (value === undefined) return undefined;
	const trimmed = value.trim();
	if (!trimmed || trimmed === "-") return undefined;
	if (!MODEL_ID_PATTERN.test(trimmed)) return undefined;
	if (MODEL_SECRET_PREFIX.test(trimmed) || MODEL_SECRET_KEYWORD.test(trimmed)) {
		return undefined;
	}
	return trimmed;
}

export function sanitizeAttribution(
	input?: LedgerAttribution,
): LedgerAttribution {
	const host = sanitizeAttributionHost(input?.host);
	const model = sanitizeAttributionModel(input?.model);
	return {
		...(host !== undefined ? { host } : {}),
		...(model !== undefined ? { model } : {}),
	};
}

function readManifestAdapter(manifestPath: string): string | undefined {
	if (!existsSync(manifestPath)) return undefined;
	try {
		const parsed = parseRuntimeManifest(
			JSON.parse(readFileSync(manifestPath, "utf8")),
		);
		return sanitizeAttributionHost(parsed.adapter);
	} catch {
		return undefined;
	}
}

export function resolveActiveHost(options: ResolveHostOptions = {}): string {
	const explicitHost = sanitizeAttributionHost(options.host);
	if (explicitHost !== undefined) return explicitHost;

	if (options.manifestPath) {
		const fromManifest = readManifestAdapter(options.manifestPath);
		if (fromManifest !== undefined) return fromManifest;
	}

	const env = options.env ?? process.env;
	const envHost = sanitizeAttributionHost(env.DELIVERY_HOST);
	if (envHost !== undefined) return envHost;

	if (env.FACTORY_ROOT) {
		const fromFactory = readManifestAdapter(
			join(env.FACTORY_ROOT, "runtime-manifest.json"),
		);
		if (fromFactory !== undefined) return fromFactory;
	}

	return UNKNOWN_HOST;
}

export function formatAttributionTag(attribution?: LedgerAttribution): string {
	const clean = sanitizeAttribution(attribution);
	const parts: string[] = [];
	if (clean.host !== undefined) parts.push(`host=${clean.host}`);
	if (clean.model !== undefined) parts.push(`model=${clean.model}`);
	return parts.length > 0 ? `[${parts.join(" ")}]` : "";
}

function collapseInline(text: string): string {
	return text.replace(/\s*\r?\n\s*/g, " ").trim();
}

function escapeTableCell(value: string): string {
	return collapseInline(value).replace(/(?<!\\)\|/g, "\\|");
}

export function splitTableCells(line: string): string[] {
	const trimmed = line.trim();
	const parts = trimmed
		.split(/(?<!\\)\|/)
		.map((cell) => cell.trim().replace(/\\\|/g, "|"));
	if (trimmed.startsWith("|")) parts.shift();
	if (/(?<!\\)\|$/.test(trimmed)) parts.pop();
	return parts;
}

export function formatDecisionEntry(
	entry: string,
	attribution?: LedgerAttribution,
): string {
	const normalized = collapseInline(entry);
	const bullet = normalized.startsWith("- ") ? normalized : `- ${normalized}`;
	const tag = formatAttributionTag(attribution);
	return tag ? `${bullet} ${tag}` : bullet;
}

export function formatVerdictRow(
	row: VerdictRowInput,
	options: { includeAttributionColumns?: boolean } = {},
): string {
	const clean = sanitizeAttribution({ host: row.host, model: row.model });
	const withAttribution =
		options.includeAttributionColumns === true ||
		clean.host !== undefined ||
		clean.model !== undefined;
	const baseCells = [
		escapeTableCell(row.date),
		escapeTableCell(row.mr),
		escapeTableCell(row.kind),
		escapeTableCell(row.head),
		escapeTableCell(row.base ?? ""),
		escapeTableCell(row.patchId ?? ""),
		escapeTableCell(row.verdict),
		escapeTableCell(row.by),
	];
	if (withAttribution) {
		baseCells.push(
			escapeTableCell(clean.host ?? ""),
			escapeTableCell(clean.model ?? ""),
		);
	}
	return `| ${baseCells.join(" | ")} |`;
}

export function parseDecisionAttribution(line: string): ParsedDecisionEntry {
	const raw = line.trim();
	const trailing = /\s+\[([^\]]+)\]\s*$/.exec(raw);
	if (!trailing || trailing[1] === undefined) {
		return { raw, body: raw };
	}
	const tokens = trailing[1]
		.trim()
		.split(/[\s,]+/)
		.filter((token) => token.length > 0);
	if (tokens.length === 0) return { raw, body: raw };
	let rawHost: string | undefined;
	let rawModel: string | undefined;
	for (const token of tokens) {
		const eq = token.indexOf("=");
		if (eq <= 0) return { raw, body: raw };
		const key = token.slice(0, eq).toLowerCase();
		const value = token.slice(eq + 1);
		if (key === "host") rawHost = value;
		else if (key === "model") rawModel = value;
		else return { raw, body: raw };
	}
	const clean = sanitizeAttribution({ host: rawHost, model: rawModel });
	const body = raw.slice(0, trailing.index).trimEnd();
	return {
		raw,
		body,
		...(clean.host !== undefined ? { host: clean.host } : {}),
		...(clean.model !== undefined ? { model: clean.model } : {}),
	};
}

export function parseDecisionEntries(markdown: string): ParsedDecisionEntry[] {
	return ledgerEntryLines(markdown, "Decisions").map(parseDecisionAttribution);
}

const VERDICT_SEPARATOR = /^[|\s:-]+$/;

interface VerdictColumnMap {
	date?: number;
	mr?: number;
	kind?: number;
	head?: number;
	base?: number;
	patchId?: number;
	verdict?: number;
	by?: number;
	host?: number;
	model?: number;
	allowPositionalAttribution: boolean;
}

const DEFAULT_VERDICT_COLUMNS: VerdictColumnMap = {
	date: 0,
	mr: 1,
	kind: 2,
	head: 3,
	base: 4,
	patchId: 5,
	verdict: 6,
	by: 7,
	host: 8,
	model: 9,
	allowPositionalAttribution: true,
};

function verdictHeaderColumns(headerCells: string[]): VerdictColumnMap | null {
	const lower = headerCells.map((cell) => cell.toLowerCase());
	const hasMr = lower.includes("mr");
	const hasKind = lower.includes("kind");
	if (!hasMr || !hasKind) return null;
	const indexOf = (name: string) => {
		const idx = lower.indexOf(name);
		return idx >= 0 ? idx : undefined;
	};
	return {
		date: indexOf("date"),
		mr: indexOf("mr"),
		kind: indexOf("kind"),
		head: indexOf("head"),
		base: indexOf("base"),
		patchId: indexOf("patch-id"),
		verdict: indexOf("verdict"),
		by: indexOf("by"),
		host: indexOf("host"),
		model: indexOf("model"),
		allowPositionalAttribution: lower.length >= 8,
	};
}

export function parseVerdictRows(markdown: string): ParsedVerdictRow[] {
	const rows: ParsedVerdictRow[] = [];
	let columns: VerdictColumnMap = DEFAULT_VERDICT_COLUMNS;
	for (const line of sectionEntries(markdown, "## verdicts")) {
		if (!line.startsWith("|")) continue;
		if (VERDICT_SEPARATOR.test(line)) continue;
		const rowCells = splitTableCells(line);
		const header = verdictHeaderColumns(rowCells);
		if (header !== null) {
			columns = header;
			continue;
		}
		const cell = (idx: number | undefined) =>
			idx !== undefined ? (rowCells[idx] ?? "") : "";
		const mr = cell(columns.mr);
		const kind = cell(columns.kind);
		const head = cell(columns.head);
		const verdict = cell(columns.verdict);
		if (!mr || !kind || !head || !verdict) continue;
		const rawHost =
			columns.host !== undefined
				? rowCells[columns.host]
				: columns.allowPositionalAttribution
					? rowCells[8]
					: undefined;
		const rawModel =
			columns.model !== undefined
				? rowCells[columns.model]
				: columns.allowPositionalAttribution
					? rowCells[9]
					: undefined;
		const clean = sanitizeAttribution({ host: rawHost, model: rawModel });
		rows.push({
			date: cell(columns.date),
			mr,
			kind,
			head,
			base: cell(columns.base),
			patchId: cell(columns.patchId),
			verdict,
			by: cell(columns.by),
			...(clean.host !== undefined ? { host: clean.host } : {}),
			...(clean.model !== undefined ? { model: clean.model } : {}),
		});
	}
	return rows;
}

const VERDICT_HEADER_10 =
	"| Date | MR | Kind | Head | Base | Patch-id | Verdict | By | Host | Model |";
const VERDICT_SEP_10 =
	"|------|----|------|------|------|----------|---------|----|------|-------|";

export function appendDecisionEntry(
	markdown: string,
	entry: string,
	attribution?: LedgerAttribution,
): string {
	const formatted = formatDecisionEntry(entry, attribution);
	const lines = markdown.split("\n");
	const start = lines.findIndex(
		(line) => line.trim().toLowerCase() === "## decisions",
	);
	if (start === -1) {
		const trimmed = markdown.replace(/\s+$/, "");
		return `${trimmed}\n\n## Decisions\n\n${formatted}\n`;
	}
	let end = lines.findIndex(
		(line, index) => index > start && line.startsWith("## "),
	);
	if (end === -1) end = lines.length;
	let at = end;
	while (at > start + 1 && lines[at - 1]?.trim() === "") at -= 1;
	const terminator = lines[at - 1]?.endsWith("\r") ? "\r" : "";
	lines.splice(at, 0, `${formatted}${terminator}`);
	return lines.join("\n");
}

export function appendApprovalEntry(markdown: string, entry: string): string {
	const normalized = collapseInline(entry);
	const formatted = normalized.startsWith("- ")
		? normalized
		: `- ${normalized}`;
	if (ledgerLineTime(formatted) === undefined) {
		throw new Error(
			`approval line must start with a UTC timestamp (${LEDGER_TIME_FORMAT})`,
		);
	}
	const lines = markdown.split("\n");
	const start = lines.findIndex(
		(line) => line.trim().toLowerCase() === "## approvals",
	);
	if (start === -1) {
		const trimmed = markdown.replace(/\s+$/, "");
		return `${trimmed}\n\n## Approvals\n\n${formatted}\n`;
	}
	let end = lines.findIndex(
		(line, index) => index > start && line.startsWith("## "),
	);
	if (end === -1) end = lines.length;
	let at = end;
	while (at > start + 1 && lines[at - 1]?.trim() === "") at -= 1;
	const terminator = lines[at - 1]?.endsWith("\r") ? "\r" : "";
	lines.splice(at, 0, `${formatted}${terminator}`);
	return lines.join("\n");
}

export function appendVerdictEntry(
	markdown: string,
	row: VerdictRowInput,
): string {
	const clean = sanitizeAttribution({ host: row.host, model: row.model });
	const hasAttribution = clean.host !== undefined || clean.model !== undefined;
	const lines = markdown.split("\n");
	const start = lines.findIndex(
		(line) => line.trim().toLowerCase() === "## verdicts",
	);
	if (start === -1) {
		const trimmed = markdown.replace(/\s+$/, "");
		const formatted = formatVerdictRow(row, {
			includeAttributionColumns: true,
		});
		return `${trimmed}\n\n## Verdicts\n\n${VERDICT_HEADER_10}\n${VERDICT_SEP_10}\n${formatted}\n`;
	}
	let end = lines.findIndex(
		(line, index) => index > start && line.startsWith("## "),
	);
	if (end === -1) end = lines.length;

	let headerIdx = -1;
	let sepIdx = -1;
	let lastTableIdx = -1;
	for (let i = start + 1; i < end; i += 1) {
		const trimmed = (lines[i] ?? "").trim();
		if (!trimmed.startsWith("|")) continue;
		if (headerIdx === -1 && !VERDICT_SEPARATOR.test(trimmed)) {
			headerIdx = i;
		} else if (
			headerIdx !== -1 &&
			sepIdx === -1 &&
			VERDICT_SEPARATOR.test(trimmed)
		) {
			sepIdx = i;
		}
		lastTableIdx = i;
	}

	const eol = (idx: number) => (lines[idx]?.endsWith("\r") ? "\r" : "");
	if (headerIdx === -1) {
		const formatted = formatVerdictRow(row, {
			includeAttributionColumns: true,
		});
		let at = end;
		while (at > start + 1 && lines[at - 1]?.trim() === "") at -= 1;
		const cr = eol(at - 1);
		lines.splice(
			at,
			0,
			`${VERDICT_HEADER_10}${cr}`,
			`${VERDICT_SEP_10}${cr}`,
			`${formatted}${cr}`,
		);
		return lines.join("\n");
	}

	const headerCells = splitTableCells(lines[headerIdx] ?? "");
	const lowerHeader = headerCells.map((cell) => cell.toLowerCase());
	let tableHasAttribution =
		lowerHeader.includes("host") || lowerHeader.includes("model");
	if (hasAttribution && !tableHasAttribution && headerCells.length === 8) {
		const headerCr = eol(headerIdx);
		lines[headerIdx] = `${VERDICT_HEADER_10}${headerCr}`;
		if (sepIdx !== -1) {
			lines[sepIdx] = `${VERDICT_SEP_10}${eol(sepIdx)}`;
		} else {
			lines.splice(headerIdx + 1, 0, `${VERDICT_SEP_10}${headerCr}`);
			lastTableIdx += 1;
		}
		tableHasAttribution = true;
	}

	const formatted = formatVerdictRow(row, {
		includeAttributionColumns: tableHasAttribution,
	});
	const insertAt = lastTableIdx + 1;
	lines.splice(insertAt, 0, `${formatted}${eol(lastTableIdx)}`);
	return lines.join("\n");
}

const LEADING_DATE = /^- (\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}Z)?)(?=\s|$)/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function attributionSortKey(rawDate: string): string {
	const trimmed = rawDate.trim();
	if (isLedgerTime(trimmed)) return trimmed;
	if (DATE_ONLY.test(trimmed)) return `${trimmed}T00:00:00Z`;
	return "";
}

export function latestLedgerAttribution(
	markdown: string,
	options: {
		skipDecisionLine?: (line: string) => boolean;
		skipValue?: (value: string) => boolean;
	} = {},
): LedgerAttribution {
	const keepValue = (value: string | undefined): string | undefined =>
		value !== undefined && !options.skipValue?.(value) ? value : undefined;
	const events: Array<{
		sortKey: string;
		order: number;
		host?: string;
		model?: string;
	}> = [];
	let order = 0;

	for (const line of ledgerEntryLines(markdown, "Decisions")) {
		if (options.skipDecisionLine?.(line)) continue;
		const parsed = parseDecisionAttribution(line);
		const host = keepValue(parsed.host);
		const model = keepValue(parsed.model);
		if (host === undefined && model === undefined) continue;
		const dateToken = LEADING_DATE.exec(line)?.[1] ?? "";
		events.push({
			sortKey: attributionSortKey(dateToken),
			order: order++,
			host,
			model,
		});
	}

	for (const row of parseVerdictRows(markdown)) {
		const host = keepValue(row.host);
		const model = keepValue(row.model);
		if (host === undefined && model === undefined) continue;
		events.push({
			sortKey: attributionSortKey(row.date),
			order: order++,
			host,
			model,
		});
	}

	events.sort((a, b) => {
		if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
		return a.order - b.order;
	});

	let host: string | undefined;
	let model: string | undefined;
	for (const event of events) {
		if (event.host !== undefined && event.model !== undefined) {
			host = event.host;
			model = event.model;
		} else if (event.host !== undefined) {
			if (host !== undefined && event.host !== host) {
				model = undefined;
			}
			host = event.host;
		} else if (event.model !== undefined) {
			model = event.model;
		}
	}

	return {
		...(host !== undefined ? { host } : {}),
		...(model !== undefined ? { model } : {}),
	};
}

function hasSection(markdown: string, heading: string): boolean {
	return markdown
		.split(/\r?\n/)
		.some((line) => line.trim().toLowerCase() === heading);
}

function unmatched(lines: string[], against: string[]): string[] {
	const available = new Map<string, number>();
	for (const line of against) {
		available.set(line, (available.get(line) ?? 0) + 1);
	}
	return lines.filter((line) => {
		const count = available.get(line) ?? 0;
		if (count === 0) return true;
		available.set(line, count - 1);
		return false;
	});
}

export function ledgerEntryProblems(previous: string, next: string): string[] {
	const form = `a UTC time written as ${LEDGER_TIME_FORMAT}, for example ${LEDGER_TIME_EXAMPLE}.`;
	const lost: string[] = [];
	const added: string[] = [];
	const lostSections: string[] = [];
	for (const { name, heading } of ENTRY_SECTIONS) {
		if (hasSection(previous, heading) && !hasSection(next, heading)) {
			lostSections.push(
				`ledger lost its ${name} section; every section is kept.`,
			);
			continue;
		}
		const before = sectionEntries(previous, heading);
		const after = sectionEntries(next, heading);
		for (const line of unmatched(before, after)) {
			lost.push(
				`ledger ${name} section lost an older line: "${line}". Older lines are kept exactly as written; new lines start with ${form}`,
			);
		}
		for (const line of unmatched(after, before)) {
			if (ledgerLineTime(line) !== undefined) continue;
			added.push(
				`ledger ${name} line has no UTC time: "${line}". Start new Stops and Approvals lines with ${form}`,
			);
		}
	}
	return [...lostSections, ...lost, ...added];
}

export class ConcurrencyConflict extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ConcurrencyConflict";
	}
}

export interface LockOwner {
	pid: number;
	host: string;
	timestamp: string;
}

export interface RecoverLockReport {
	cleared: boolean;
	reason: string;
	owner?: LockOwner;
}

export interface LedgerLockOptions {
	isAlive?: (pid: number) => boolean;
}

export interface LedgerTarget {
	root: string;
	id: string;
	workerJournal: boolean;
}

export function ledgerTarget(
	root: string,
	id: string,
	journalPath = process.env.DELIVERY_WORKER_JOURNAL,
): LedgerTarget {
	if (!journalPath) return { root, id, workerJournal: false };
	if (!isAbsolute(journalPath) || !journalPath.endsWith(".md")) {
		throw new Error("DELIVERY_WORKER_JOURNAL must be an absolute .md path");
	}
	const journalId = basename(journalPath, ".md");
	if (!ID.test(journalId)) {
		throw new Error("DELIVERY_WORKER_JOURNAL must have a file-safe name");
	}
	return {
		root: dirname(journalPath),
		id: journalId,
		workerJournal: true,
	};
}

export function ledgerGeneration(markdown: string): number {
	const match = markdown.match(/^Generation:\s*(\d+)\s*$/m);
	if (!match) return 0;
	const generation = match[1];
	if (generation === undefined) return 0;
	return Number.parseInt(generation, 10);
}

function stampGeneration(markdown: string, generation: number): string {
	const header = `Generation: ${generation}`;
	if (/^Generation:\s*\d+\s*$/m.test(markdown)) {
		return markdown.replace(/^Generation:\s*\d+\s*$/m, header);
	}
	const nl = markdown.indexOf("\n");
	if (nl === -1) return `${markdown}\n\n${header}\n`;
	return `${markdown.slice(0, nl + 1)}\n${header}\n${markdown.slice(nl + 1)}`;
}

export function nextLedger(markdown: string, expected: number): string {
	const actual = ledgerGeneration(markdown);
	if (actual !== expected) {
		throw new ConcurrencyConflict(
			`stale ledger generation: expected ${expected}, found ${actual}`,
		);
	}
	return stampGeneration(markdown, actual + 1);
}

function processIsAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		const code =
			error instanceof Error && "code" in error ? error.code : undefined;
		return code === "EPERM";
	}
}

function lockPath(root: string, id: string): string {
	return join(root, `${id}.md.lock`);
}

async function pathExists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

async function readOwner(lock: string): Promise<LockOwner | undefined> {
	try {
		const parsed = JSON.parse(
			await readFile(join(lock, OWNER_FILE), "utf8"),
		) as {
			pid?: unknown;
			host?: unknown;
			timestamp?: unknown;
		};
		if (
			typeof parsed.pid !== "number" ||
			typeof parsed.host !== "string" ||
			typeof parsed.timestamp !== "string"
		) {
			return undefined;
		}
		return { pid: parsed.pid, host: parsed.host, timestamp: parsed.timestamp };
	} catch {
		return undefined;
	}
}

async function lockConflict(
	lock: string,
	options?: LedgerLockOptions,
): Promise<ConcurrencyConflict> {
	const owner = await readOwner(lock);
	if (!owner) {
		return new ConcurrencyConflict("ledger is locked by another writer");
	}
	const alive = (options?.isAlive ?? processIsAlive)(owner.pid);
	if (owner.host === hostname() && !alive) {
		return new ConcurrencyConflict(
			`ledger is locked by inactive owner pid ${owner.pid} on ${owner.host}; run recover`,
		);
	}
	return new ConcurrencyConflict(
		`ledger is locked by pid ${owner.pid} on ${owner.host}`,
	);
}

export async function recoverLock(
	root: string,
	id: string,
	options?: LedgerLockOptions,
): Promise<RecoverLockReport> {
	if (!ID.test(id)) throw new Error("invalid ledger id");
	const lock = lockPath(root, id);
	if (!(await pathExists(lock))) {
		return { cleared: false, reason: "no lock" };
	}
	const owner = await readOwner(lock);
	if (!owner) {
		return { cleared: false, reason: "owner record is unreadable" };
	}
	if (owner.host !== hostname()) {
		return {
			cleared: false,
			reason: `owner host ${owner.host} cannot be checked from ${hostname()}`,
			owner,
		};
	}
	if ((options?.isAlive ?? processIsAlive)(owner.pid)) {
		return {
			cleared: false,
			reason: `owner pid ${owner.pid} is still active on ${owner.host}`,
			owner,
		};
	}
	await rm(lock, { recursive: true, force: true });
	return {
		cleared: true,
		reason: `cleared lock owned by pid ${owner.pid} on ${owner.host}`,
		owner,
	};
}

async function withLedgerLock<T>(
	path: string,
	options: LedgerLockOptions | undefined,
	body: () => Promise<T>,
): Promise<T> {
	const lock = `${path}.lock`;
	await mkdir(dirname(path), { recursive: true });
	try {
		await mkdir(lock);
	} catch (error) {
		if (await pathExists(lock)) throw await lockConflict(lock, options);
		throw error;
	}
	try {
		const ownerTemp = join(lock, `owner.${process.pid}.${randomUUID()}.tmp`);
		try {
			await writeFile(
				ownerTemp,
				JSON.stringify({
					pid: process.pid,
					host: hostname(),
					timestamp: new Date().toISOString(),
				}),
			);
			await rename(ownerTemp, join(lock, OWNER_FILE));
		} catch (error) {
			await rm(ownerTemp, { force: true });
			throw error;
		}
		return await body();
	} finally {
		await rm(lock, { recursive: true, force: true });
	}
}

async function replaceFile(path: string, markdown: string): Promise<void> {
	const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
	try {
		await writeFile(temp, markdown, { mode: 0o600, flag: "wx" });
		await rename(temp, path);
	} catch (error) {
		await rm(temp, { force: true });
		throw error;
	}
}

/**
 * Adopts a ledger carried from another machine in one locked write, keeping
 * its generation. The local ledger must be absent or strictly older.
 */
export async function adoptLedger(
	root: string,
	id: string,
	markdown: string,
	expectedBundleGeneration: number,
	options?: LedgerLockOptions,
): Promise<void> {
	if (!ID.test(id)) throw new Error("invalid ledger id");
	if (ledgerGeneration(markdown) !== expectedBundleGeneration) {
		throw new Error("adopted ledger does not carry the expected generation");
	}
	const path = join(root, `${id}.md`);
	await withLedgerLock(path, options, async () => {
		let existing: string | undefined;
		try {
			existing = await readFile(path, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		if (
			existing !== undefined &&
			ledgerGeneration(existing) >= expectedBundleGeneration
		) {
			throw new ConcurrencyConflict(
				"refusing to overwrite equal or newer ledger generation",
			);
		}
		const problems = ledgerEntryProblems(existing ?? "", markdown);
		if (problems.length > 0) throw new Error(problems.join("\n"));
		await replaceFile(path, markdown);
	});
}

export async function writeLedger(
	root: string,
	id: string,
	expected: number,
	markdown: string,
	options?: LedgerLockOptions,
): Promise<void> {
	if (!ID.test(id)) throw new Error("invalid ledger id");
	const path = join(root, `${id}.md`);
	await withLedgerLock(path, options, async () => {
		let current = "";
		try {
			current = await readFile(path, "utf8");
		} catch {
			if (expected !== -1) throw new Error("ledger does not exist");
		}
		if (expected === -1) {
			if (current) throw new Error("ledger already exists");
			if (ledgerGeneration(markdown) !== 0) {
				throw new Error("a new ledger must start at generation 0");
			}
		} else {
			const actual = ledgerGeneration(current);
			if (actual !== expected) {
				throw new ConcurrencyConflict(
					`stale ledger generation: expected ${expected}, found ${actual}`,
				);
			}
			if (ledgerGeneration(markdown) !== expected + 1) {
				throw new Error(
					"updated ledger must increment generation exactly once",
				);
			}
		}
		const problems = ledgerEntryProblems(current, markdown);
		if (problems.length > 0) throw new Error(problems.join("\n"));
		const temp = `${path}.${process.pid}.tmp`;
		await writeFile(temp, markdown, { mode: 0o600 });
		await rename(temp, path);
	});
}

export interface AppendLedgerOptions
	extends LedgerLockOptions,
		ResolveHostOptions {
	model?: string;
}

export interface AppendLedgerResult {
	generation: number;
	host: string;
	model?: string;
}

async function appendEntryToLedger(
	root: string,
	id: string,
	expected: number,
	transform: (current: string) => string,
	options?: LedgerLockOptions,
): Promise<number> {
	if (!ID.test(id)) throw new Error("invalid ledger id");
	if (!Number.isInteger(expected) || expected < 0) {
		throw new Error("expected generation must be a non-negative integer");
	}
	const path = join(root, `${id}.md`);
	return withLedgerLock(path, options, async () => {
		let current: string;
		try {
			current = await readFile(path, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				throw new Error("ledger does not exist");
			}
			throw error;
		}
		const actual = ledgerGeneration(current);
		if (actual !== expected) {
			throw new ConcurrencyConflict(
				`stale ledger generation: expected ${expected}, found ${actual}`,
			);
		}
		const updated = nextLedger(transform(current), expected);
		const problems = ledgerEntryProblems(current, updated);
		if (problems.length > 0) throw new Error(problems.join("\n"));
		await replaceFile(path, updated);
		return expected + 1;
	});
}

export async function appendVerdictToLedger(
	root: string,
	id: string,
	expected: number,
	row: VerdictRowInput,
	options: AppendLedgerOptions = {},
): Promise<AppendLedgerResult> {
	const env = options.env ?? process.env;
	const host = resolveActiveHost({
		host: options.host ?? row.host,
		manifestPath: options.manifestPath,
		env,
	});
	const model = sanitizeAttributionModel(
		options.model ?? row.model ?? env.DELIVERY_MODEL,
	);
	const generation = await appendEntryToLedger(
		root,
		id,
		expected,
		(current) =>
			appendVerdictEntry(current, {
				...row,
				host,
				...(model !== undefined ? { model } : {}),
			}),
		options,
	);
	return {
		generation,
		host,
		...(model !== undefined ? { model } : {}),
	};
}

export async function appendDecisionToLedger(
	root: string,
	id: string,
	expected: number,
	entry: string,
	options: AppendLedgerOptions = {},
): Promise<AppendLedgerResult> {
	if (entry.trim() === "") {
		throw new Error("decision entry must be non-empty");
	}
	const env = options.env ?? process.env;
	const host = resolveActiveHost({
		host: options.host,
		manifestPath: options.manifestPath,
		env,
	});
	const model = sanitizeAttributionModel(options.model ?? env.DELIVERY_MODEL);
	const generation = await appendEntryToLedger(
		root,
		id,
		expected,
		(current) =>
			appendDecisionEntry(current, entry, {
				host,
				...(model !== undefined ? { model } : {}),
			}),
		options,
	);
	return {
		generation,
		host,
		...(model !== undefined ? { model } : {}),
	};
}

export async function appendApprovalToLedger(
	root: string,
	id: string,
	expected: number,
	entry: string,
	options: LedgerLockOptions = {},
): Promise<{ generation: number; line: string }> {
	const normalized = collapseInline(entry);
	const line = normalized.startsWith("- ") ? normalized : `- ${normalized}`;
	if (ledgerLineTime(line) === undefined) {
		throw new Error(
			`approval line must start with a UTC timestamp (${LEDGER_TIME_FORMAT})`,
		);
	}
	const generation = await appendEntryToLedger(
		root,
		id,
		expected,
		(current) => appendApprovalEntry(current, line),
		options,
	);
	return { generation, line };
}

function replaceIdleStoppedKeyStatus(markdown: string, key: string): string {
	const lines = markdown.split(/\r?\n/);
	let inKeys = false;
	let replaced = false;
	const updated = lines.map((line) => {
		const trimmed = line.trim();
		if (trimmed.toLowerCase() === "## keys") {
			inKeys = true;
			return line;
		}
		if (inKeys && line.startsWith("## ")) {
			inKeys = false;
			return line;
		}
		if (!inKeys || !trimmed.startsWith("|")) return line;
		const parts = line.split("|");
		if (parts.length < 8) return line;
		const rowKey = parts[1]?.trim() ?? "";
		if (rowKey !== key) return line;
		const statusCell = parts[6]?.trim() ?? "";
		if (statusCell.toLowerCase() !== "[stopped: worker idle]") {
			throw new Error(
				`key ${key} is in status ${statusCell || "(empty)"}, expected [stopped: worker idle]`,
			);
		}
		parts[6] = " [executing] ";
		replaced = true;
		return parts.join("|");
	});
	if (!replaced) {
		throw new Error(`key ${key} not found in ## Keys table`);
	}
	return updated.join("\n");
}

export async function transitionIdleKeyInLedger(
	root: string,
	id: string,
	expected: number,
	input: {
		key: string;
		approvalEntry: string;
		decisionEntry: string;
	},
	options: AppendLedgerOptions = {},
): Promise<{
	generation: number;
	approvalLine: string;
	host: string;
	model?: string;
}> {
	const normalized = collapseInline(input.approvalEntry);
	const approvalLine = normalized.startsWith("- ")
		? normalized
		: `- ${normalized}`;
	if (ledgerLineTime(approvalLine) === undefined) {
		throw new Error(
			`approval line must start with a UTC timestamp (${LEDGER_TIME_FORMAT})`,
		);
	}
	if (input.decisionEntry.trim() === "") {
		throw new Error("decision entry must be non-empty");
	}
	const env = options.env ?? process.env;
	const host = resolveActiveHost({
		host: options.host,
		manifestPath: options.manifestPath,
		env,
	});
	const model = sanitizeAttributionModel(options.model ?? env.DELIVERY_MODEL);
	const generation = await appendEntryToLedger(
		root,
		id,
		expected,
		(current) => {
			const withStatus = replaceIdleStoppedKeyStatus(current, input.key);
			const withApproval = appendApprovalEntry(withStatus, approvalLine);
			return appendDecisionEntry(withApproval, input.decisionEntry, {
				host,
				...(model !== undefined ? { model } : {}),
			});
		},
		options,
	);
	return {
		generation,
		approvalLine,
		host,
		...(model !== undefined ? { model } : {}),
	};
}

function parseAppendFlags(
	rest: string[],
): { host?: string; model?: string; manifestPath?: string } | null {
	const flags: { host?: string; model?: string; manifestPath?: string } = {};
	for (let i = 0; i < rest.length; i += 2) {
		const flag = rest[i];
		const value = rest[i + 1];
		if (value === undefined) return null;
		if (flag === "--host") flags.host = value;
		else if (flag === "--model") flags.model = value;
		else if (flag === "--manifest") flags.manifestPath = value;
		else return null;
	}
	return flags;
}

function parseVerdictInputJson(raw: unknown): VerdictRowInput {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new Error("verdict input must be a JSON object");
	}
	const record = raw as Record<string, unknown>;
	const required = (field: string): string => {
		const value = record[field];
		if (typeof value !== "string" || value.trim() === "") {
			throw new Error(`verdict field '${field}' must be a non-empty string`);
		}
		return value;
	};
	const optional = (field: string): string | undefined => {
		const value = record[field];
		if (value === undefined) return undefined;
		if (typeof value !== "string") {
			throw new Error(`verdict field '${field}' must be a string`);
		}
		return value;
	};
	return {
		date: required("date"),
		mr: required("mr"),
		kind: required("kind"),
		head: required("head"),
		base: optional("base"),
		patchId: optional("patchId"),
		verdict: required("verdict"),
		by: required("by"),
		host: optional("host"),
		model: optional("model"),
	};
}

function parseNonNegativeInt(raw: string): number | null {
	return /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : null;
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	try {
		if (args[0] === "recover") {
			const root = args[1];
			const id = args[2];
			if (!root || !id || args.length !== 3) {
				console.error(`usage: ${LEDGER_RECOVER_INVOCATION}`);
				process.exit(2);
			}
			const target = ledgerTarget(root, id);
			console.log(JSON.stringify(await recoverLock(target.root, target.id)));
			process.exit(0);
		}
		if (args[0] === "append-verdict") {
			const [, root, id, expectedRaw, inputPath, ...rest] = args;
			const expected =
				expectedRaw !== undefined ? parseNonNegativeInt(expectedRaw) : null;
			const flags = parseAppendFlags(rest);
			if (!root || !id || expected === null || !inputPath || flags === null) {
				console.error(`usage: ${LEDGER_APPEND_VERDICT_INVOCATION}`);
				process.exit(2);
			}
			const target = ledgerTarget(root, id);
			const row = parseVerdictInputJson(await Bun.file(inputPath).json());
			const result = await appendVerdictToLedger(
				target.root,
				target.id,
				expected,
				row,
				flags,
			);
			console.log(JSON.stringify(result));
			process.exit(0);
		}
		if (args[0] === "append-decision") {
			const [, root, id, expectedRaw, entry, ...rest] = args;
			const expected =
				expectedRaw !== undefined ? parseNonNegativeInt(expectedRaw) : null;
			const flags = parseAppendFlags(rest);
			if (!root || !id || expected === null || !entry || flags === null) {
				console.error(`usage: ${LEDGER_APPEND_DECISION_INVOCATION}`);
				process.exit(2);
			}
			const target = ledgerTarget(root, id);
			const result = await appendDecisionToLedger(
				target.root,
				target.id,
				expected,
				entry,
				flags,
			);
			console.log(JSON.stringify(result));
			process.exit(0);
		}
		const [root, id, expectedRaw, input] = args;
		if (!root || !id || expectedRaw === undefined || !input) {
			console.error(`usage: ${LEDGER_WRITE_INVOCATION}`);
			process.exit(2);
		}
		const target = ledgerTarget(root, id);
		await writeLedger(
			target.root,
			target.id,
			Number.parseInt(expectedRaw, 10),
			await Bun.file(input).text(),
		);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(
			error instanceof ConcurrencyConflict ? CONCURRENCY_CONFLICT_EXIT_CODE : 1,
		);
	}
}
