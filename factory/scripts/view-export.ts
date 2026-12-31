import {
	constants,
	closeSync,
	existsSync,
	fstatSync,
	lstatSync,
	openSync,
	readSync,
	readdirSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { resolveStateRoot } from "./improvement-state";
import {
	parseVerdictRows,
	sectionEntries,
	splitTableCells,
} from "./ledger-store";
import { highEntropy, structurallySuspicious } from "./resume-packet";
import { safeGit } from "./safe-git";
import {
	APPROACH_MARKER,
	MAX_MARKER,
	decideStage3Readiness,
} from "./stage3-readiness";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const VIEW_EXPORT_INVOCATION = "scripts/view-export.ts <status|review|readiness> <repo-root> [--run <id>] [--mr <iid>] [--head <sha>] [--format <json|tsv>]";

export const VIEW_EXPORT_EXIT_INCOMPLETE = 3;

const USAGE = `usage: ${VIEW_EXPORT_INVOCATION}`;
const WITHHELD = "[withheld: may carry a secret]";
const MAX_ARTIFACT_BYTES = 1024 * 1024;
const FULL_SHA = /^[0-9a-f]{40}$/;
const RUN_ID = /^[a-z0-9][a-z0-9-]*$/i;
const KEY_COLUMNS = ["Key", "Title", "Stage", "MR", "Blocked by", "Status"];
const BRIEF_TITLE = /^## Release readiness: !(\d+)(?:\s|$)/;
const BRIEF_VERDICT =
	/^\*\*(GO|NO-GO)\*\*\. Checked at commit ([0-9a-f]{7,40})\./;
const VERDICT_LINE = /\*\*Verdict:\*\*\s*(.+)/i;
const APPROACH_VERDICT =
	/approach is sound|sound with reservations|a better option is worth taking/i;
const MAX_VERDICT_TEXT = 200;
const KEY_BLOCK_START = /-----BEGIN[^\n]*PRIVATE KEY[^\n]*-----/i;
const KEY_BLOCK_END = /-----END/i;
const HEX_RUN = /\b[0-9a-f]{7,64}\b/g;

export const EvidenceState = z.enum([
	"current",
	"missing",
	"stale",
	"malformed",
]);
export type EvidenceState = z.infer<typeof EvidenceState>;

const Evidence = z
	.object({
		name: z.string(),
		path: z.string(),
		state: EvidenceState,
		detail: z.string(),
	})
	.strict();

const VerdictEvidence = Evidence.extend({
	verdict: z.string().nullable(),
}).strict();

const StatusSnapshot = z
	.object({
		schema: z.literal("delivery.view"),
		version: z.literal(1),
		view: z.literal("status"),
		run: z
			.object({
				id: z.string(),
				title: z.string(),
				generation: z.number().int().nullable(),
				created: z.string().nullable(),
			})
			.strict(),
		keys: z.array(
			z
				.object({
					key: z.string(),
					title: z.string(),
					stage: z.string(),
					mr: z.string().nullable(),
					blockedBy: z.array(z.string()),
					status: z.string(),
				})
				.strict(),
		),
		verdicts: z.array(
			z
				.object({
					date: z.string(),
					mr: z.string(),
					kind: z.string(),
					head: z.string(),
					verdict: z.string(),
					by: z.string(),
				})
				.strict(),
		),
		stops: z.array(z.string()),
		evidence: z.array(Evidence),
		complete: z.boolean(),
	})
	.strict();

const ReviewSnapshot = z
	.object({
		schema: z.literal("delivery.view"),
		version: z.literal(1),
		view: z.literal("review"),
		mr: z.string(),
		expectedHead: z.string(),
		pinnedHeads: z.array(z.string()),
		decision: z
			.object({
				decision: z.enum(["ready", "stay-draft"]),
				reason: z.string(),
			})
			.strict()
			.nullable(),
		evidence: z.array(VerdictEvidence),
		complete: z.boolean(),
	})
	.strict();

const ReadinessSnapshot = z
	.object({
		schema: z.literal("delivery.view"),
		version: z.literal(1),
		view: z.literal("readiness"),
		mr: z.string(),
		expectedHead: z.string(),
		pinnedHeads: z.array(z.string()),
		decision: z.enum(["GO", "NO-GO"]).nullable(),
		brief: z
			.object({
				title: z.string(),
				checkedAt: z.string(),
				lead: z.array(z.string()),
				sections: z.array(
					z.object({ title: z.string(), lines: z.array(z.string()) }).strict(),
				),
			})
			.strict()
			.nullable(),
		evidence: z.array(VerdictEvidence),
		complete: z.boolean(),
	})
	.strict();

export const ViewSnapshot = z
	.discriminatedUnion("view", [
		StatusSnapshot,
		ReviewSnapshot,
		ReadinessSnapshot,
	])
	.superRefine((snapshot, ctx) => {
		const allCurrent = snapshot.evidence.every(
			(item) => item.state === "current",
		);
		if (snapshot.complete !== allCurrent) {
			ctx.addIssue({
				code: "custom",
				path: ["complete"],
				message: "complete is true only when every evidence item is current",
			});
		}
		if (snapshot.view === "status") return;
		for (const [index, item] of snapshot.evidence.entries()) {
			if (item.state !== "current" && item.verdict !== null) {
				ctx.addIssue({
					code: "custom",
					path: ["evidence", index, "verdict"],
					message: "a verdict is allowed only from current evidence",
				});
			}
		}
		if (snapshot.view === "review") {
			if (snapshot.decision !== null && !allCurrent) {
				ctx.addIssue({
					code: "custom",
					path: ["decision"],
					message: "a decision is allowed only when both passes are current",
				});
			}
			return;
		}
		const brief = snapshot.evidence[0];
		if (
			snapshot.decision !== null &&
			(brief?.state !== "current" ||
				brief.verdict !== snapshot.decision ||
				snapshot.brief === null)
		) {
			ctx.addIssue({
				code: "custom",
				path: ["decision"],
				message:
					"a decision is allowed only from a current brief that states it",
			});
		}
	});
export type ViewSnapshot = z.infer<typeof ViewSnapshot>;

export type ViewName = "status" | "review" | "readiness";

export type ExportFormat = "json" | "tsv";

export interface ExportOptions {
	view: ViewName;
	repoRoot: string;
	runId?: string;
	mr?: string;
	head?: string;
	format?: ExportFormat;
	env?: Record<string, string | undefined>;
}

export type ExportResult =
	| { ok: true; snapshot: ViewSnapshot; complete: boolean }
	| { ok: false; error: string };

type Read =
	| { kind: "absent" }
	| { kind: "unsafe"; why: string }
	| { kind: "text"; text: string };

function readRegular(path: string): Read {
	let stat: ReturnType<typeof lstatSync>;
	try {
		stat = lstatSync(path);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			return { kind: "absent" };
		}
		return { kind: "unsafe", why: "cannot be read" };
	}
	if (stat.isSymbolicLink()) {
		return { kind: "unsafe", why: "is a symbolic link" };
	}
	if (!stat.isFile()) return { kind: "unsafe", why: "is not a regular file" };
	if (stat.size > MAX_ARTIFACT_BYTES) {
		return { kind: "unsafe", why: "is larger than 1 MiB" };
	}
	let fd: number | null = null;
	try {
		fd = openSync(
			path,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		const opened = fstatSync(fd);
		if (!opened.isFile()) {
			return { kind: "unsafe", why: "is not a regular file" };
		}
		if (opened.size > MAX_ARTIFACT_BYTES) {
			return { kind: "unsafe", why: "is larger than 1 MiB" };
		}
		const buffer = Buffer.alloc(MAX_ARTIFACT_BYTES + 1);
		let length = 0;
		while (length < buffer.length) {
			const count = readSync(fd, buffer, length, buffer.length - length, null);
			if (count === 0) break;
			length += count;
		}
		if (length > MAX_ARTIFACT_BYTES) {
			return { kind: "unsafe", why: "is larger than 1 MiB" };
		}
		return { kind: "text", text: buffer.toString("utf8", 0, length) };
	} catch {
		return { kind: "unsafe", why: "cannot be read" };
	} finally {
		if (fd !== null) closeSync(fd);
	}
}

function safeText(text: string): string {
	return structurallySuspicious(text) || highEntropy(text.replace(HEX_RUN, "x"))
		? WITHHELD
		: text;
}

function withholdKeyBlocks(lines: string[]): string[] {
	const out: string[] = [];
	let inBlock = false;
	for (const line of lines) {
		if (inBlock) {
			if (KEY_BLOCK_END.test(line)) inBlock = false;
			continue;
		}
		if (KEY_BLOCK_START.test(line)) {
			out.push(WITHHELD);
			inBlock = true;
			continue;
		}
		out.push(line);
	}
	return out;
}

function short(sha: string): string {
	return sha.slice(0, 7);
}

function lastNonEmptyLine(text: string): string {
	const lines = text.split("\n");
	for (let i = lines.length - 1; i >= 0; i--) {
		const line = (lines[i] as string).trim();
		if (line !== "") return line;
	}
	return "";
}

function resolveHead(repoRoot: string, head: string | undefined): string {
	if (head !== undefined) {
		const lower = head.trim().toLowerCase();
		if (!FULL_SHA.test(lower)) {
			throw new Error("the head must be a full 40 character commit hash");
		}
		return lower;
	}
	const run = safeGit(repoRoot, ["rev-parse", "HEAD"]);
	const resolved = run.stdout.trim().toLowerCase();
	if (run.code !== 0 || !FULL_SHA.test(resolved)) {
		throw new Error(
			"cannot resolve the repository head; pass --head <40 character commit hash>",
		);
	}
	return resolved;
}

function resolveIid(mr: string | undefined): string {
	if (mr === undefined) throw new Error("the view needs --mr <iid>");
	const match = /^!?(\d+)$/.exec(mr.trim());
	if (!match) throw new Error("invalid merge request number");
	return String(Number(match[1]));
}

function locateLedger(
	stateRoot: string,
	runId: string | undefined,
): { id: string; path: string } {
	const runs = join(stateRoot, "runs");
	if (runId !== undefined) {
		if (!RUN_ID.test(runId)) throw new Error("invalid run id");
		return { id: runId, path: join(runs, `${runId}.md`) };
	}
	let names: string[] = [];
	try {
		names = readdirSync(runs, { withFileTypes: true })
			.filter(
				(entry) =>
					entry.isFile() &&
					entry.name.endsWith(".md") &&
					!entry.name.endsWith("-postmortem.md"),
			)
			.map((entry) => entry.name.slice(0, -3))
			.filter((name) => RUN_ID.test(name))
			.sort();
	} catch (error) {
		if (
			!(error instanceof Error && "code" in error && error.code === "ENOENT")
		) {
			throw new Error("the run ledger folder cannot be read");
		}
	}
	if (names.length === 0) throw new Error("no run ledger under .delivery/runs");
	if (names.length > 1) {
		throw new Error(
			`several run ledgers: pass --run <id> (${names.join(", ")})`,
		);
	}
	const id = names[0] as string;
	return { id, path: join(runs, `${id}.md`) };
}

function parseKeys(ledger: string) {
	const lines = sectionEntries(ledger, "## keys").filter((line) =>
		line.startsWith("|"),
	);
	const header = lines[0] === undefined ? [] : splitTableCells(lines[0]);
	const at = KEY_COLUMNS.map((column) => header.indexOf(column));
	if (lines.length === 0 || at.some((index) => index < 0)) {
		throw new Error("the ledger has no Keys table with the expected columns");
	}
	const body = lines
		.slice(1)
		.filter((line) => !/^[|\s:-]+$/.test(line))
		.map(splitTableCells);
	return body.map((row, index) => {
		if (row.length !== header.length) {
			throw new Error(
				`Keys row ${index + 1} has a different number of cells than the header`,
			);
		}
		const get = (column: number) => safeText(row[column] ?? "");
		const mr = get(at[3] as number);
		return {
			key: get(at[0] as number),
			title: get(at[1] as number),
			stage: get(at[2] as number),
			mr: mr === "" ? null : mr,
			blockedBy: get(at[4] as number)
				.split(",")
				.map((item) => item.trim())
				.filter((item) => item !== ""),
			status: get(at[5] as number),
		};
	});
}

function statusView(
	repoRoot: string,
	runId: string | undefined,
	env: Record<string, string | undefined>,
): ViewSnapshot {
	const ledger = locateLedger(resolveStateRoot(env, repoRoot), runId);
	const read = readRegular(ledger.path);
	if (read.kind === "absent") throw new Error("the run ledger was not found");
	if (read.kind === "unsafe") {
		throw new Error(`the run ledger ${read.why}`);
	}
	const text = read.text;
	const title = /^# (.+)$/m.exec(text)?.[1]?.trim();
	const generation = /^Generation:\s*(\d+)\s*$/m.exec(text)?.[1];
	const created = /^Created:\s*(\d{4}-\d{2}-\d{2})\s*$/m.exec(text)?.[1];
	return ViewSnapshot.parse({
		schema: "delivery.view",
		version: 1,
		view: "status",
		run: {
			id: ledger.id,
			title: title === undefined ? ledger.id : safeText(title),
			generation: generation === undefined ? null : Number(generation),
			created: created ?? null,
		},
		keys: parseKeys(text),
		verdicts: parseVerdictRows(text).map((row) => ({
			date: safeText(row.date),
			mr: safeText(row.mr),
			kind: safeText(row.kind),
			head: safeText(row.head),
			verdict: safeText(row.verdict),
			by: safeText(row.by),
		})),
		stops: withholdKeyBlocks(sectionEntries(text, "## stops")).map(safeText),
		evidence: [
			{
				name: "ledger",
				path: `.delivery/runs/${ledger.id}.md`,
				state: "current",
				detail: "The run ledger was read.",
			},
		],
		complete: true,
	});
}

interface Pinned {
	mrDir: string;
	head: string;
	heads: string[];
}

function pinned(repoRoot: string, iid: string, head: string): Pinned {
	const mrDir = join(repoRoot, ".review", `mr-${iid}`);
	let heads: string[] = [];
	try {
		heads = readdirSync(mrDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && FULL_SHA.test(entry.name))
			.map((entry) => entry.name)
			.sort();
	} catch {
		heads = [];
	}
	return { mrDir, head, heads };
}

type PassCheck =
	| { state: "current"; detail: string; verdict: string }
	| { state: "stale" | "malformed"; detail: string };

interface Pass {
	text: string | null;
	evidence: z.infer<typeof VerdictEvidence>;
}

function evidenceFor(
	pins: Pinned,
	iid: string,
	name: string,
	file: string,
	check: (text: string) => PassCheck,
): Pass {
	const path = `.review/mr-${iid}/${pins.head}/${file}`;
	const done = (
		state: EvidenceState,
		detail: string,
		verdict: string | null,
		text: string | null,
	): Pass => ({
		text,
		evidence: { name, path, state, detail, verdict },
	});
	const headDir = join(pins.mrDir, pins.head);
	const dirStat = (() => {
		try {
			return lstatSync(headDir);
		} catch {
			return null;
		}
	})();
	if (dirStat !== null && !dirStat.isDirectory()) {
		return done(
			"malformed",
			"The pinned head folder is not a regular folder.",
			null,
			null,
		);
	}
	const read = readRegular(join(headDir, file));
	if (read.kind === "unsafe") {
		return done("malformed", `The pinned file ${read.why}.`, null, null);
	}
	if (read.kind === "absent") {
		const older = pins.heads.filter(
			(other) =>
				other !== pins.head &&
				readRegular(join(pins.mrDir, other, file)).kind !== "absent",
		);
		if (older.length > 0) {
			return done(
				"stale",
				`Pinned only for an older head: ${older.map(short).join(", ")}.`,
				null,
				null,
			);
		}
		return done("missing", "No pinned file exists for this head.", null, null);
	}
	const result = check(read.text);
	if (result.state === "current") {
		return done("current", result.detail, result.verdict, read.text);
	}
	return done(result.state, result.detail, null, null);
}

function maxCheck(iid: string, head: string) {
	return (text: string): PassCheck => {
		const marker = MAX_MARKER.exec(lastNonEmptyLine(text));
		if (!marker) {
			return {
				state: "malformed",
				detail: "The review has no valid trailing marker.",
			};
		}
		if (marker[1] !== iid) {
			return {
				state: "malformed",
				detail: "The review marker names a different merge request.",
			};
		}
		if ((marker[2] ?? "").toLowerCase() !== head) {
			return {
				state: "stale",
				detail: `The review marker names another head: ${short((marker[2] ?? "").toLowerCase())}.`,
			};
		}
		const verdict = VERDICT_LINE.exec(text)?.[1]?.trim().toUpperCase();
		if (verdict !== "PASS" && verdict !== "BLOCK") {
			return {
				state: "malformed",
				detail: "The review has no PASS or BLOCK verdict line.",
			};
		}
		return {
			state: "current",
			detail: "The review marker matches this head.",
			verdict,
		};
	};
}

function approachCheck(head: string) {
	return (text: string): PassCheck => {
		const marker = APPROACH_MARKER.exec(lastNonEmptyLine(text));
		if (!marker) {
			return {
				state: "malformed",
				detail: "The review has no valid trailing marker.",
			};
		}
		if ((marker[1] ?? "").toLowerCase() !== head) {
			return {
				state: "stale",
				detail: `The review marker names another head: ${short((marker[1] ?? "").toLowerCase())}.`,
			};
		}
		const verdict = VERDICT_LINE.exec(text)?.[1]?.trim();
		if (verdict === undefined || !APPROACH_VERDICT.test(verdict)) {
			return {
				state: "malformed",
				detail: "The review has no recognised verdict line.",
			};
		}
		return {
			state: "current",
			detail: "The review marker matches this head.",
			verdict: safeText(verdict).slice(0, MAX_VERDICT_TEXT),
		};
	};
}

function reviewView(repoRoot: string, iid: string, head: string): ViewSnapshot {
	const pins = pinned(repoRoot, iid, head);
	const max = evidenceFor(pins, iid, "max-pass", "max.md", maxCheck(iid, head));
	const approach = evidenceFor(
		pins,
		iid,
		"approach-pass",
		"summary.md",
		approachCheck(head),
	);
	const decision =
		max.text !== null && approach.text !== null
			? decideStage3Readiness({
					iid,
					head,
					maxPass: max.text,
					approachPass: approach.text,
				})
			: null;
	const evidence = [max.evidence, approach.evidence];
	return ViewSnapshot.parse({
		schema: "delivery.view",
		version: 1,
		view: "review",
		mr: iid,
		expectedHead: head,
		pinnedHeads: pins.heads,
		decision,
		evidence,
		complete: evidence.every((item) => item.state === "current"),
	});
}

type BriefCheck =
	| { state: "malformed" | "stale"; detail: string }
	| {
			state: "current";
			detail: string;
			verdict: "GO" | "NO-GO";
			brief: {
				title: string;
				checkedAt: string;
				lead: string[];
				sections: Array<{ title: string; lines: string[] }>;
			};
	  };

function parseBrief(text: string, iid: string, head: string): BriefCheck {
	const lines = withholdKeyBlocks(text.split("\n")).map((line) =>
		line.trimEnd(),
	);
	const first = lines.findIndex((line) => line.trim() !== "");
	const title = first < 0 ? null : BRIEF_TITLE.exec(lines[first] as string);
	if (title === null || first < 0) {
		return { state: "malformed", detail: "The brief has no readiness title." };
	}
	if (String(Number(title[1])) !== iid) {
		return {
			state: "malformed",
			detail: "The brief names a different merge request.",
		};
	}
	const verdictAt = lines.findIndex(
		(line, index) => index > first && line.trim() !== "",
	);
	const verdict =
		verdictAt < 0 ? null : BRIEF_VERDICT.exec(lines[verdictAt] as string);
	if (verdict === null || verdictAt < 0) {
		return {
			state: "malformed",
			detail: "The brief has no GO or NO-GO line.",
		};
	}
	const stamp = (verdict[2] as string).toLowerCase();
	if (!head.startsWith(stamp)) {
		return {
			state: "stale",
			detail: `The brief was checked at another commit: ${short(stamp)}.`,
		};
	}
	const lead: string[] = [];
	const sections: Array<{ title: string; lines: string[] }> = [];
	for (const line of lines.slice(verdictAt + 1)) {
		const heading = /^###\s+(.+)$/.exec(line);
		if (heading) {
			sections.push({
				title: safeText((heading[1] as string).trim()),
				lines: [],
			});
			continue;
		}
		const trimmed = line.trim();
		if (trimmed === "") continue;
		(sections.at(-1)?.lines ?? lead).push(safeText(trimmed));
	}
	return {
		state: "current",
		detail: "The brief stamp matches this head.",
		verdict: verdict[1] as "GO" | "NO-GO",
		brief: {
			title: safeText((lines[first] as string).replace(/^##\s+/, "").trim()),
			checkedAt: stamp,
			lead,
			sections,
		},
	};
}

function readinessView(
	repoRoot: string,
	iid: string,
	head: string,
): ViewSnapshot {
	const pins = pinned(repoRoot, iid, head);
	let parsed: BriefCheck | null = null;
	const item = evidenceFor(
		pins,
		iid,
		"readiness-brief",
		"readiness.md",
		(text) => {
			const result = parseBrief(text, iid, head);
			parsed = result;
			return result.state === "current"
				? { state: "current", detail: result.detail, verdict: result.verdict }
				: { state: result.state, detail: result.detail };
		},
	);
	const checked = parsed as BriefCheck | null;
	const brief =
		item.evidence.state === "current" && checked?.state === "current"
			? checked.brief
			: null;
	return ViewSnapshot.parse({
		schema: "delivery.view",
		version: 1,
		view: "readiness",
		mr: iid,
		expectedHead: head,
		pinnedHeads: pins.heads,
		decision: brief === null ? null : item.evidence.verdict,
		brief,
		evidence: [item.evidence],
		complete: item.evidence.state === "current",
	});
}

export function exportView(options: ExportOptions): ExportResult {
	try {
		const repoRoot = options.repoRoot;
		if (!existsSync(repoRoot) || !lstatSync(repoRoot).isDirectory()) {
			return { ok: false, error: `repository folder not found: ${repoRoot}` };
		}
		const env = options.env ?? process.env;
		let snapshot: ViewSnapshot;
		if (options.view === "status") {
			snapshot = statusView(repoRoot, options.runId, env);
		} else {
			const iid = resolveIid(options.mr);
			const head = resolveHead(repoRoot, options.head);
			snapshot =
				options.view === "review"
					? reviewView(repoRoot, iid, head)
					: readinessView(repoRoot, iid, head);
		}
		return { ok: true, snapshot, complete: snapshot.complete };
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

export function renderSnapshot(snapshot: ViewSnapshot): string {
	return `${JSON.stringify(snapshot, null, 2)}\n`;
}

const TSV_LINE_BREAK = /\r\n|[\r\n\u0085\u2028\u2029]/g;
const TSV_DANGEROUS_START = new Set(["=", "+", "-", "@", '"']);

function isBlankCode(code: number): boolean {
	return code <= 0x20 || code === 0x7f || code === 0xa0;
}

function startsDangerously(value: string): boolean {
	if (value.startsWith("\t") || value.startsWith("\r")) return true;
	for (const char of value) {
		if (isBlankCode(char.codePointAt(0) as number) || /\s/.test(char)) continue;
		return TSV_DANGEROUS_START.has(char);
	}
	return false;
}

function dropControls(value: string): string {
	let out = "";
	for (const char of value) {
		const code = char.codePointAt(0) as number;
		out += code < 0x20 || code === 0x7f ? " " : char;
	}
	return out;
}

// One TSV cell that is safe to open in a spreadsheet. A cell whose first
// non-blank character is `=`, `+`, `-`, or `@`, or that begins with a tab or
// carriage return, would run as a formula, so it gets a leading apostrophe. A
// leading double quote would open a quoted field that swallows the next tabs,
// so it is guarded the same way. Backslash, tab, and line breaks are then
// written as two-character escapes, so a cell can never end its column or row.
export function escapeTsvCell(value: string): string {
	const guarded = startsDangerously(value) ? `'${value}` : value;
	return dropControls(
		guarded
			.replace(/\\/g, "\\\\")
			.replace(/\t/g, "\\t")
			.replace(TSV_LINE_BREAK, (match) => (match === "\r" ? "\\r" : "\\n")),
	);
}

function tsvValue(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "string") return value;
	return String(value);
}

function tsvRows(value: unknown, path: string, rows: string[][]): void {
	if (Array.isArray(value)) {
		if (value.length === 0) rows.push([path, "[]"]);
		for (const [index, item] of value.entries()) {
			tsvRows(item, `${path}[${index}]`, rows);
		}
		return;
	}
	if (typeof value === "object" && value !== null) {
		const entries = Object.entries(value);
		if (entries.length === 0) rows.push([path, "{}"]);
		for (const [key, item] of entries) {
			tsvRows(item, path === "" ? key : `${path}.${key}`, rows);
		}
		return;
	}
	rows.push([path, tsvValue(value)]);
}

// A flat `path` and `value` table of the snapshot. It is derived from the same
// validated snapshot as the JSON export, so withheld text stays withheld.
export function renderSnapshotTsv(snapshot: ViewSnapshot): string {
	const checked = ViewSnapshot.parse(snapshot);
	const rows: string[][] = [["path", "value"]];
	tsvRows(checked, "", rows);
	return `${rows
		.map((row) => row.map((cell) => escapeTsvCell(cell)).join("\t"))
		.join("\n")}\n`;
}

function parseArgs(argv: string[]): ExportOptions | string {
	const [view, repoRoot, ...rest] = argv;
	if (view !== "status" && view !== "review" && view !== "readiness") {
		return USAGE;
	}
	if (repoRoot === undefined || repoRoot.startsWith("--")) return USAGE;
	const allowed =
		view === "status"
			? new Set(["--run", "--format"])
			: new Set(["--mr", "--head", "--format"]);
	const values = new Map<string, string>();
	for (let i = 0; i < rest.length; i += 2) {
		const flag = rest[i] as string;
		const value = rest[i + 1];
		if (!allowed.has(flag) || value === undefined || values.has(flag)) {
			return `${USAGE}\nunknown or repeated option: ${flag}`;
		}
		values.set(flag, value);
	}
	const format = values.get("--format");
	if (format !== undefined && format !== "json" && format !== "tsv") {
		return `${USAGE}\nunknown format: ${format}`;
	}
	return {
		view,
		repoRoot,
		...(values.has("--run") ? { runId: values.get("--run") } : {}),
		...(values.has("--mr") ? { mr: values.get("--mr") } : {}),
		...(values.has("--head") ? { head: values.get("--head") } : {}),
		...(format !== undefined ? { format } : {}),
	};
}

if (import.meta.main) {
	const options = parseArgs(process.argv.slice(2));
	if (typeof options === "string") {
		console.error(options);
		process.exitCode = 1;
	} else {
		const result = exportView(options);
		if (!result.ok) {
			console.error(result.error);
			process.exitCode = 1;
		} else {
			process.stdout.write(
				options.format === "tsv"
					? renderSnapshotTsv(result.snapshot)
					: renderSnapshot(result.snapshot),
			);
			process.exitCode = result.complete ? 0 : VIEW_EXPORT_EXIT_INCOMPLETE;
		}
	}
}
