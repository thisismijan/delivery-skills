import { existsSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { isLedgerTime, sectionEntries } from "./ledger-store";
import { workerRunLedger } from "./risk-zones";

// A person's confirmation of the approach for one sensitive work item. The
// draft feasibility check counts it only when an Approvals line is scoped to
// exactly that key and its approved text holds this phrase.
export const APPROACH_CONFIRMED_PHRASE = "approach confirmed";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const FEASIBILITY_APPROVAL_EXTRACT_INVOCATION = "scripts/feasibility-approval.ts extract <run-ledger> <KEY>";

// - <time> <KEY> — <what was approved> — <who> — "<operator's words>"
const CONFIRMATION_LINE = /^- (\S+) (\S+) — (.+) — ([^—"]+) — "(.*)"$/;
const PHRASE = new RegExp(
	`\\b${APPROACH_CONFIRMED_PHRASE.replace(/ /g, "\\s+")}\\b`,
	"i",
);

export interface ApproachConfirmation {
	line: string;
	time: string;
	key: string;
	approach: string;
	confirmedBy: string;
	words: string;
}

export function approachConfirmations(
	approvals: string,
	key: string,
): ApproachConfirmation[] {
	const found: ApproachConfirmation[] = [];
	for (const line of sectionEntries(approvals, "## approvals")) {
		const match = CONFIRMATION_LINE.exec(line);
		if (!match) continue;
		const [, time = "", scope = "", approach = "", who = "", words = ""] =
			match;
		if (scope !== key || !isLedgerTime(time)) continue;
		if (!PHRASE.test(approach)) continue;
		if (who.trim() === "" || words.trim() === "") continue;
		found.push({
			line,
			time,
			key: scope,
			approach: approach.trim(),
			confirmedBy: who.trim(),
			words: words.trim(),
		});
	}
	return found;
}

function samePath(left: string, right: string): boolean {
	const real = (path: string) =>
		existsSync(path) ? realpathSync(path) : resolve(path);
	return real(left) === real(right);
}

// An isolated worker never reads the shared run ledger, and its own journal is
// a file it writes, so neither can carry an approval into its feasibility
// check. The coordinator's extract is the worker's only source.
export function refusedApprovalSource(
	path: string,
	journal: string | undefined,
): string | null {
	if (!journal) return null;
	const runLedger = workerRunLedger(journal);
	if (runLedger !== null && samePath(path, runLedger)) {
		return "An isolated worker never reads the run ledger. Pass the approvals file the coordinator wrote for this key.";
	}
	if (samePath(path, journal)) {
		return "An isolated worker cannot pass its own journal as approvals. Pass the approvals file the coordinator wrote for this key.";
	}
	return null;
}

if (import.meta.main) {
	const [command, ledgerPath, key] = process.argv.slice(2);
	if (command !== "extract" || !ledgerPath || !key) {
		console.error(`usage: ${FEASIBILITY_APPROVAL_EXTRACT_INVOCATION}`);
		process.exit(2);
	}
	if (process.env.DELIVERY_WORKER_JOURNAL) {
		console.error(
			"An isolated worker never reads the run ledger; only the coordinator extracts approvals.",
		);
		process.exit(2);
	}
	try {
		const found = approachConfirmations(readFileSync(ledgerPath, "utf8"), key);
		if (found.length === 0) {
			console.error(
				`The run ledger records no approach confirmation for ${key}.`,
			);
			process.exit(1);
		}
		console.log(
			`## Approvals\n\n${found.map((entry) => entry.line).join("\n")}`,
		);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(2);
	}
}
