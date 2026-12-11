import { existsSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { ForgeChange } from "./forge-provider";
import { workerRunLedger } from "./risk-zones";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const BLOCKER_STATUS_EXTRACT_INVOCATION = "scripts/blocker-status.ts extract <run-ledger> [blocker-ref...]";

const MERGED_STATUS = /^\[(?:(?:merged|verified)\s+!\d+|retro done)\]$/;
const TABLE_SEPARATOR = /^[|\s:-]+$/;

const BlockerChanges = z.record(z.string().trim().min(1), ForgeChange);

export interface BlockerRow {
	key: string;
	status: string;
}

export function isMergedLedgerStatus(status: string): boolean {
	return MERGED_STATUS.test(status.trim());
}

function splitCells(line: string): string[] {
	const trimmed = line.trim();
	const parts = trimmed
		.split(/(?<!\\)\|/)
		.map((cell) => cell.trim().replace(/\\\|/g, "|"));
	if (trimmed.startsWith("|")) parts.shift();
	if (/(?<!\\)\|$/.test(trimmed)) parts.pop();
	return parts;
}

function keysTables(markdown: string): string[][] {
	const tables: string[][] = [];
	const lines = markdown.split(/\r?\n/);
	let insideKeys = false;
	let current: string[] = [];

	const flush = () => {
		if (current.length > 0) {
			tables.push(current);
			current = [];
		}
	};

	for (const line of lines) {
		if (line.trim().toLowerCase() === "## keys") {
			flush();
			insideKeys = true;
			continue;
		}
		if (line.startsWith("## ")) {
			flush();
			insideKeys = false;
			continue;
		}
		if (!insideKeys) continue;
		if (line.trimStart().startsWith("|")) {
			current.push(line.trim());
		} else {
			flush();
		}
	}
	flush();
	return tables;
}

export function mergedRowsFromLedger(markdown: string): BlockerRow[] {
	const statusesByKey = new Map<string, string[]>();
	for (const table of keysTables(markdown)) {
		const headerLine = table[0];
		if (!headerLine) continue;
		const header = splitCells(headerLine);
		const keyIndex = header.findIndex((col) => col.toLowerCase() === "key");
		const statusIndex = header.findIndex(
			(col) => col.toLowerCase() === "status",
		);
		if (keyIndex < 0 || statusIndex < 0) continue;
		const hasSeparator =
			table[1] !== undefined && TABLE_SEPARATOR.test(table[1]);
		for (const raw of table.slice(hasSeparator ? 2 : 1)) {
			const row = splitCells(raw);
			if (row.length !== header.length) continue;
			const key = (row[keyIndex] ?? "").trim();
			const status = (row[statusIndex] ?? "").trim();
			if (!key) continue;
			const existing = statusesByKey.get(key);
			if (existing) existing.push(status);
			else statusesByKey.set(key, [status]);
		}
	}
	const merged: BlockerRow[] = [];
	for (const [key, statuses] of statusesByKey) {
		if (statuses.every(isMergedLedgerStatus)) {
			merged.push({ key, status: statuses.at(-1) as string });
		}
	}
	return merged;
}

export function mergedBlockersFromLedger(markdown: string): Set<string> {
	return new Set(mergedRowsFromLedger(markdown).map((row) => row.key));
}

export function mergedBlockersFromChanges(raw: unknown): Set<string> {
	const parsed = BlockerChanges.parse(raw);
	const merged = new Set<string>();
	for (const [ref, change] of Object.entries(parsed)) {
		if (change.state === "merged") {
			merged.add(ref.trim());
		}
	}
	return merged;
}

export function mergedBlockersFromEvidence(
	content: string,
	path: string,
): Set<string> {
	const trimmed = content.trimStart();
	if (path.toLowerCase().endsWith(".json") || trimmed.startsWith("{")) {
		return mergedBlockersFromChanges(JSON.parse(content));
	}
	return mergedBlockersFromLedger(content);
}

export function unmergedBlockers(
	blockedBy: readonly string[],
	merged: ReadonlySet<string>,
): string[] {
	const seen = new Set<string>();
	const remaining: string[] = [];
	for (const ref of blockedBy) {
		if (merged.has(ref) || seen.has(ref)) continue;
		seen.add(ref);
		remaining.push(ref);
	}
	return remaining;
}

function samePath(left: string, right: string): boolean {
	const real = (path: string) =>
		existsSync(path) ? realpathSync(path) : resolve(path);
	return real(left) === real(right);
}

// An isolated worker never reads the shared run ledger, and its own journal is
// a file it writes, so neither can prove a blocker has merged.
export function refusedBlockerSource(
	path: string,
	journal: string | undefined,
): string | null {
	if (!journal) return null;
	const runLedger = workerRunLedger(journal);
	if (runLedger !== null && samePath(path, runLedger)) {
		return "An isolated worker never reads the run ledger. Pass the blocker status file the coordinator wrote for this key.";
	}
	if (samePath(path, journal)) {
		return "An isolated worker cannot pass its own journal as blocker evidence. Pass the blocker status file the coordinator wrote for this key.";
	}
	return null;
}

function formatBlockerTable(rows: readonly BlockerRow[]): string {
	return [
		"## Keys",
		"",
		"| Key | Status |",
		"|-----|--------|",
		...rows.map((row) => `| ${row.key} | ${row.status} |`),
	].join("\n");
}

if (import.meta.main) {
	const [command, ledgerPath, ...requestedRaw] = process.argv.slice(2);
	if (command !== "extract" || !ledgerPath) {
		console.error(`usage: ${BLOCKER_STATUS_EXTRACT_INVOCATION}`);
		process.exit(2);
	}
	if (process.env.DELIVERY_WORKER_JOURNAL) {
		console.error(
			"An isolated worker never reads the run ledger; only the coordinator extracts blocker status.",
		);
		process.exit(2);
	}
	try {
		const rows = mergedRowsFromLedger(readFileSync(ledgerPath, "utf8"));
		if (requestedRaw.length > 0) {
			const requested = [...new Set(requestedRaw.map((ref) => ref.trim()))];
			if (requested.some((ref) => ref === "")) {
				console.error(`usage: ${BLOCKER_STATUS_EXTRACT_INVOCATION}`);
				process.exit(2);
			}
			const byKey = new Map(rows.map((row) => [row.key, row]));
			const missing = requested.filter((ref) => !byKey.has(ref));
			if (missing.length > 0) {
				console.error(
					`The run ledger does not record merged status for: ${missing.join(", ")}.`,
				);
				process.exit(1);
			}
			console.log(
				formatBlockerTable(
					requested.map((ref) => byKey.get(ref) as BlockerRow),
				),
			);
		} else {
			if (rows.length === 0) {
				console.error("The run ledger records no merged keys.");
				process.exit(1);
			}
			console.log(formatBlockerTable(rows));
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(2);
	}
}
