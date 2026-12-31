import { parseVerdictRows } from "./ledger-store";
import type { SettleDecision } from "./reviewer-settle";
import type { ContractCheckResult } from "./sdlc-constitution";

export const CHANGE_CONFLICTS = "The change has conflicts.";

export type LandKind = "change" | "archive";
export type LandDecision = "land" | "wait" | "stop";

export interface LandRequest {
	ref: string;
	headRevision: string;
	kind: LandKind;
	ticketKey: string;
	readNoteIds: string[];
}

export interface LandChangeEvidence {
	state: "open" | "closed" | "merged";
	draft: boolean;
	revisions: { head: string };
	pipeline:
		| { available: false }
		| { available: true; status: string; revision: string; current: boolean };
	mergeability:
		| { available: false }
		| { available: true; conflicts: boolean; status: string };
}

export interface LandApprovalEvidence {
	headRevision: string;
	approval:
		| { available: false }
		| { available: true; approvedBy: string[]; rulesMet: boolean };
}

export interface LandDiscussionEvidence {
	headRevision: string;
	discussions: Array<{ notes: Array<{ id: string; system: boolean }> }>;
}

export interface LandFileEvidence {
	headRevision: string;
	files: Array<{ path: string; previousPath?: string }>;
}

export const TRUNK_IMPACT_CLASSES = [
	"disjoint",
	"lockfile-only",
	"overlapping-or-ci-config",
	"caller-or-dependency",
] as const;
export type TrunkImpactClass = (typeof TRUNK_IMPACT_CLASSES)[number];

export const DEFAULT_MAX_REBASE_ATTEMPTS = 3;

export interface CallerDriftHit {
	symbol: string;
	path: string;
	line?: number;
}

export interface TrunkImpact {
	kind: TrunkImpactClass;
	overlappingPaths: string[];
	ciConfigPaths: string[];
	lockfilePaths: string[];
	callerDriftHits: CallerDriftHit[];
	requiresReReview: boolean;
	reason: string;
}

export interface LandGateInput {
	request: LandRequest;
	change: LandChangeEvidence;
	approvals: LandApprovalEvidence;
	discussions: LandDiscussionEvidence;
	files?: LandFileEvidence;
	ledger: string;
	contract: ContractCheckResult;
	contractHash?: string;
	settle: SettleDecision;
	trunkImpact?: Pick<TrunkImpact, "kind" | "requiresReReview"> & {
		reason?: string;
	};
	rebaseAttempts?: number;
	maxRebaseAttempts?: number;
}

export interface LandGateResult {
	decision: LandDecision;
	reasons: string[];
}

const PIPELINE_PASSED = new Set(["success"]);
const PIPELINE_RUNNING = new Set([
	"created",
	"pending",
	"preparing",
	"running",
	"scheduled",
	"waiting_for_resource",
	"queued",
	"in_progress",
]);
const MERGEABILITY_PENDING = new Set([
	"checking",
	"unchecked",
	"unknown",
	"approvals_syncing",
]);

function section(markdown: string, title: string): string[] {
	const lines = markdown.split(/\r?\n/);
	const start = lines.findIndex((line) => line.trim() === `## ${title}`);
	if (start < 0) return [];
	const rest = lines.slice(start + 1);
	const end = rest.findIndex((line) => /^##\s/.test(line));
	return end < 0 ? rest : rest.slice(0, end);
}

function bareRef(value: string): string {
	return value.trim().replace(/^[!#]/, "");
}

function mentionsRef(cell: string, ref: string): boolean {
	const wanted = bareRef(ref);
	const found = cell.match(/[!#]?(\d+)/g) ?? [];
	return found.some((token) => bareRef(token) === wanted);
}

export interface LedgerReadinessVerdict {
	head: string;
	verdict: string;
	host?: string;
	model?: string;
}

export function ledgerReadiness(
	ledger: string,
	ref: string,
): LedgerReadinessVerdict | undefined {
	let latest: LedgerReadinessVerdict | undefined;
	for (const row of parseVerdictRows(ledger)) {
		if (row.kind.toLowerCase() !== "readiness") continue;
		if (!mentionsRef(row.mr, ref)) continue;
		latest = {
			head: row.head,
			verdict: row.verdict.toLowerCase(),
			...(row.host !== undefined ? { host: row.host } : {}),
			...(row.model !== undefined ? { model: row.model } : {}),
		};
	}
	return latest;
}

export function ledgerContinuousDelivery(ledger: string): boolean {
	return section(ledger, "Approvals").some((line) =>
		/continuous-delivery:\s*yes\b/i.test(line),
	);
}

export function ledgerContractHash(ledger: string): string | undefined {
	const line = ledger
		.split(/\r?\n/)
		.find((entry) => /^Run contract:/i.test(entry.trim()));
	return line?.match(/\((sha256:[0-9a-f]{64})\)/)?.[1];
}

function underOpenSpec(path: string): boolean {
	return path.startsWith("openspec/") && !path.split("/").includes("..");
}

export function decideLand(input: LandGateInput): LandGateResult {
	const stop: string[] = [];
	const wait: string[] = [];
	const { request, change } = input;
	const head = request.headRevision;

	if (!input.contract.ok) {
		stop.push(
			`The run contract does not permit landing: ${input.contract.reason ?? "unknown reason"}.`,
		);
	}
	const recordedHash = ledgerContractHash(input.ledger);
	if (!recordedHash || recordedHash !== input.contractHash) {
		stop.push(
			"The run ledger does not name the frozen run contract this land uses.",
		);
	}
	if (!ledgerContinuousDelivery(input.ledger)) {
		stop.push("The run ledger has no continuous-delivery approval.");
	}
	if (request.kind === "change") {
		const readiness = ledgerReadiness(input.ledger, request.ref);
		if (!readiness) {
			stop.push("The run ledger has no readiness verdict for this change.");
		} else if (readiness.verdict !== "go") {
			stop.push("The latest readiness verdict for this change is not GO.");
		} else if (readiness.head !== head) {
			stop.push("The readiness GO was given at a different commit.");
		}
	} else {
		const files = input.files;
		if (!files || files.headRevision !== head) {
			stop.push("The changed files were not read at the head being landed.");
		} else if (files.files.length === 0) {
			stop.push("The archive change touches no files.");
		} else {
			const outside = files.files.filter(
				(file) =>
					!underOpenSpec(file.path) ||
					(file.previousPath !== undefined &&
						!underOpenSpec(file.previousPath)),
			);
			if (outside.length > 0) {
				stop.push(
					`An archive change may only touch openspec files; it also touches ${outside.map((file) => file.path).join(", ")}.`,
				);
			}
		}
	}

	if (change.state === "merged") stop.push("The change is already merged.");
	else if (change.state !== "open") stop.push("The change is not open.");
	if (change.draft) stop.push("The change is still a draft.");
	if (change.revisions.head !== head) {
		stop.push("The change has new commits since the verdict.");
	}

	if (!change.pipeline.available) {
		stop.push("No pipeline ran on the change.");
	} else if (
		change.pipeline.revision !== head &&
		change.pipeline.current !== true
	) {
		stop.push("The pipeline did not run on the head being landed.");
	} else if (PIPELINE_RUNNING.has(change.pipeline.status)) {
		wait.push("The pipeline is still running.");
	} else if (!PIPELINE_PASSED.has(change.pipeline.status)) {
		stop.push(`The pipeline did not pass (${change.pipeline.status}).`);
	}

	if (!change.mergeability.available) {
		stop.push("The forge did not report whether the change can merge.");
	} else if (change.mergeability.conflicts) {
		stop.push(CHANGE_CONFLICTS);
	} else if (MERGEABILITY_PENDING.has(change.mergeability.status)) {
		wait.push("The forge is still checking whether the change can merge.");
	}

	if (input.approvals.headRevision !== head) {
		stop.push("Approvals were not read at the head being landed.");
	} else if (!input.approvals.approval.available) {
		stop.push("The forge did not report approvals for this change.");
	} else if (
		input.approvals.approval.approvedBy.length === 0 ||
		!input.approvals.approval.rulesMet
	) {
		wait.push("The change is waiting for a person to approve it.");
	}

	if (input.discussions.headRevision !== head) {
		stop.push("Comments were not read at the head being landed.");
	} else {
		const seen = new Set(request.readNoteIds);
		const fresh = input.discussions.discussions
			.flatMap((discussion) => discussion.notes)
			.filter((note) => !note.system && !seen.has(note.id));
		if (fresh.length > 0) {
			stop.push(
				`${fresh.length} comment${fresh.length === 1 ? "" : "s"} arrived after the readiness check; read and answer ${fresh.length === 1 ? "it" : "them"} first.`,
			);
		}
	}

	if (input.settle.decision === "wait") wait.push(...input.settle.reasons);
	else if (input.settle.decision !== "settled") {
		stop.push(...input.settle.reasons);
	}

	const attempts = input.rebaseAttempts;
	if (attempts !== undefined) {
		const cap = input.maxRebaseAttempts ?? DEFAULT_MAX_REBASE_ATTEMPTS;
		if (!Number.isFinite(attempts) || attempts >= cap) {
			stop.push(
				`The rebase-loop cap was reached (${attempts} of ${cap} attempts); the target keeps moving, so stop for a person instead of rebasing again.`,
			);
		}
	}
	const impact = input.trunkImpact;
	const impactRequiresReReview =
		impact !== undefined &&
		(impact.requiresReReview ||
			impact.kind === "overlapping-or-ci-config" ||
			impact.kind === "caller-or-dependency");
	if (impactRequiresReReview) {
		stop.push(
			`The target moved after review (${impact.kind}${impact.reason ? `: ${impact.reason}` : ""}); rebase and run a delta review before landing.`,
		);
	}

	if (stop.length > 0) return { decision: "stop", reasons: stop };
	if (wait.length > 0) return { decision: "wait", reasons: wait };
	return { decision: "land", reasons: [] };
}

const LOCKFILES = new Set([
	"bun.lock",
	"bun.lockb",
	"package-lock.json",
	"yarn.lock",
	"pnpm-lock.yaml",
	"Cargo.lock",
	"poetry.lock",
	"go.sum",
]);

const CI_CONFIG_PREFIXES = [".github/workflows/", ".circleci/", ".buildkite/"];
const CI_CONFIG_BASENAMES = new Set([
	".gitlab-ci.yml",
	"Makefile",
	"Dockerfile",
	"tsconfig.json",
	"package.json",
	"biome.json",
	"biome.jsonc",
	"bunfig.toml",
	"Jenkinsfile",
	"Cargo.toml",
	"pyproject.toml",
	"go.mod",
	".tool-versions",
]);

function normalizePath(path: string): string {
	return path.trim().replace(/\\/g, "/").replace(/^\.\//, "");
}

function baseName(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

export function isLockfilePath(path: string): boolean {
	return LOCKFILES.has(baseName(normalizePath(path)));
}

export function isCiConfigPath(path: string): boolean {
	const clean = normalizePath(path);
	const name = baseName(clean);
	return (
		CI_CONFIG_PREFIXES.some(
			(prefix) => clean.startsWith(prefix) || clean.includes(`/${prefix}`),
		) ||
		CI_CONFIG_BASENAMES.has(name) ||
		/^Dockerfile\./.test(name) ||
		/^tsconfig\..+\.json$/.test(name) ||
		/^docker-compose.*\.ya?ml$/.test(name)
	);
}

export type TrunkAddedLine = string | { line: number; text: string };

export interface TrunkCallerSweepInput {
	branchDeletedOrRenamedSymbols: readonly string[];
	trunkAddedLinesByPath: Readonly<Record<string, readonly TrunkAddedLine[]>>;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function sweepTrunkCallersForDeletedOrRenamedSymbols(
	input: TrunkCallerSweepInput,
): CallerDriftHit[] {
	const hits: CallerDriftHit[] = [];
	const seen = new Set<string>();
	const symbols = [
		...new Set(
			input.branchDeletedOrRenamedSymbols
				.map((symbol) => symbol.trim())
				.filter((symbol) => symbol.length > 0),
		),
	];
	const patterns = symbols.map((symbol) => ({
		symbol,
		pattern: new RegExp(`(?<![\\w$])${escapeRegExp(symbol)}(?![\\w$])`),
	}));
	for (const path of Object.keys(input.trunkAddedLinesByPath).sort()) {
		const lines = input.trunkAddedLinesByPath[path] ?? [];
		lines.forEach((entry, index) => {
			const text = typeof entry === "string" ? entry : entry.text;
			const line = typeof entry === "string" ? undefined : entry.line;
			for (const { symbol, pattern } of patterns) {
				if (!pattern.test(text)) continue;
				const key = `${symbol}\u0000${path}\u0000${line ?? `i${index}`}`;
				if (seen.has(key)) continue;
				seen.add(key);
				hits.push({ symbol, path, ...(line !== undefined ? { line } : {}) });
			}
		});
	}
	return hits;
}

export function parseAddedLinesFromDiff(
	diffText: string,
): Record<string, Array<{ line: number; text: string }>> {
	const added: Record<string, Array<{ line: number; text: string }>> = {};
	let path: string | undefined;
	let next = 0;
	for (const raw of diffText.split(/\r?\n/)) {
		if (raw.startsWith("+++ ")) {
			const target = raw.slice(4).trim();
			path = target === "/dev/null" ? undefined : target.replace(/^b\//, "");
			continue;
		}
		if (raw.startsWith("--- ") || raw.startsWith("diff --git")) continue;
		const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
		if (hunk) {
			next = Number(hunk[1]);
			continue;
		}
		if (!path) continue;
		if (raw.startsWith("+")) {
			const bucket = added[path] ?? [];
			added[path] = bucket;
			bucket.push({ line: next, text: raw.slice(1) });
			next += 1;
		} else if (raw.startsWith(" ")) {
			next += 1;
		}
	}
	return added;
}

function stripExtension(path: string): string {
	return path.replace(/\.[A-Za-z0-9]+$/, "");
}

function dependencyHits(
	branchFiles: readonly string[],
	added: Record<string, Array<{ line: number; text: string }>>,
): CallerDriftHit[] {
	const stems = branchFiles.map((file) => stripExtension(normalizePath(file)));
	const hits: CallerDriftHit[] = [];
	for (const path of Object.keys(added).sort()) {
		for (const { line, text } of added[path] ?? []) {
			if (!/\b(import|require|from|export)\b/.test(text)) continue;
			for (const match of text.matchAll(/["'](\.{1,2}\/[^"']+)["']/g)) {
				const specifier = stripExtension(
					(match[1] ?? "").replace(/^(?:\.{1,2}\/)+/, ""),
				).replace(/\/$/, "");
				if (!specifier) continue;
				const depends = stems.some(
					(stem) =>
						stem === specifier ||
						stem.endsWith(`/${specifier}`) ||
						stem.endsWith(`/${specifier}/index`),
				);
				if (depends) hits.push({ symbol: match[1] ?? specifier, path, line });
			}
		}
	}
	return hits;
}

function unique(values: string[]): string[] {
	return [...new Set(values)].sort();
}

export function classifyTrunkImpact(input: {
	branchFiles: readonly string[];
	trunkFiles: readonly string[];
	deletedOrRenamedSymbols?: readonly string[];
	trunkDiffText?: string;
}): TrunkImpact {
	const branchFiles = unique(input.branchFiles.map(normalizePath));
	const trunkFiles = unique(input.trunkFiles.map(normalizePath));
	const branchSet = new Set(branchFiles);
	const overlappingPaths = trunkFiles.filter((path) => branchSet.has(path));
	const ciConfigPaths = trunkFiles.filter(isCiConfigPath);
	const lockfilePaths = trunkFiles.filter(isLockfilePath);

	const added = parseAddedLinesFromDiff(input.trunkDiffText ?? "");
	const symbolHits = sweepTrunkCallersForDeletedOrRenamedSymbols({
		branchDeletedOrRenamedSymbols: input.deletedOrRenamedSymbols ?? [],
		trunkAddedLinesByPath: added,
	});
	const callerDriftHits = [
		...symbolHits,
		...dependencyHits(branchFiles, added),
	];

	const result = (
		kind: TrunkImpactClass,
		requiresReReview: boolean,
		reason: string,
	): TrunkImpact => ({
		kind,
		overlappingPaths,
		ciConfigPaths,
		lockfilePaths,
		callerDriftHits,
		requiresReReview,
		reason,
	});

	if (callerDriftHits.length > 0) {
		const first = callerDriftHits[0];
		return result(
			"caller-or-dependency",
			true,
			`the target added ${callerDriftHits.length} caller${callerDriftHits.length === 1 ? "" : "s"} of or dependenc${callerDriftHits.length === 1 ? "y" : "ies"} on what the change deleted, renamed, or changed (first: ${first?.symbol} in ${first?.path})`,
		);
	}
	if (overlappingPaths.length > 0 || ciConfigPaths.length > 0) {
		const parts = [
			overlappingPaths.length > 0
				? `edits files the change also edits (${overlappingPaths.join(", ")})`
				: "",
			ciConfigPaths.length > 0
				? `touches build or CI config (${ciConfigPaths.join(", ")})`
				: "",
		].filter(Boolean);
		return result(
			"overlapping-or-ci-config",
			true,
			`the target ${parts.join(" and ")}`,
		);
	}
	if (trunkFiles.length > 0 && lockfilePaths.length === trunkFiles.length) {
		return result("lockfile-only", false, "the target only changed lockfiles");
	}
	return result(
		"disjoint",
		false,
		trunkFiles.length === 0
			? "the target did not move"
			: "the target changed files the change does not touch",
	);
}
