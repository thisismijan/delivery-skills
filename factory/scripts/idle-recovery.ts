import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	readFileSync,
	readdirSync,
	realpathSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { findChange } from "./find-change";
import { ForgeFindResult } from "./forge-provider";
import { resolveStateRoot } from "./improvement-state";
import {
	CONCURRENCY_CONFLICT_EXIT_CODE,
	ConcurrencyConflict,
	ledgerEntryLines,
	ledgerGeneration,
	transitionIdleKeyInLedger,
} from "./ledger-store";
import { safeGit } from "./safe-git";
import {
	GateEvidenceSchema,
	type TestGateResult,
	evaluateGate,
} from "./test-gate";
import { verifyChangeArtifacts } from "./verify-change";
import { WorkerDispatch, liveWorkers } from "./worker-watch";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const IDLE_RECOVERY_CHECK_INVOCATION = "scripts/idle-recovery.ts check <repoRoot> <runId> <KEY> <find-result.json> [--worktree <path>] [--dispatch <dispatch.json>]";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const IDLE_RECOVERY_APPLY_INVOCATION = "scripts/idle-recovery.ts apply <repoRoot> <runId> <expected-generation> <KEY> <find-result.json> --who <who> --words <words> [--worktree <path>] [--dispatch <dispatch.json>]";

export type IdleResumeCheckpoint = "implement" | "red-gate" | "execute-fresh";

export interface IdleWorktreeInspection {
	path: string;
	branch?: string;
	head: string;
	changedFiles: string[];
	untrackedFiles: string[];
	unpushedCommits: number;
}

export interface IdleRedGateInspection {
	path: string;
	commit: string;
	expectedTestPaths: string[];
}

export interface IdleRecoveryCheckResult {
	ok: boolean;
	key: string;
	runId: string;
	generation?: number;
	currentStatus?: string;
	changeName?: string;
	resumeFrom?: IdleResumeCheckpoint;
	worktree?: IdleWorktreeInspection;
	redGate?: IdleRedGateInspection;
	approvalRequired: true;
	reasons: string[];
}

export interface IdleRecoveryApplyResult {
	ok: boolean;
	exitCode: number;
	key: string;
	runId: string;
	generation?: number;
	previousStatus?: string;
	status?: "[executing]";
	changeName?: string;
	resumeFrom?: IdleResumeCheckpoint;
	worktree?: IdleWorktreeInspection;
	redGate?: IdleRedGateInspection;
	approvalLine?: string;
	reasons: string[];
}

const KEY_PATTERN = /^[A-Z][A-Z0-9]+-\d+$/;
const RUN_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/i;
const CANNED_WORDS =
	/^(?:yes|y|ok|okay|approve|approved|lgtm|confirm|confirmed|go|continue|proceed|ack|acknowledged)$/i;

function canonical(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

function sha256File(path: string): string | null {
	try {
		const st = lstatSync(path);
		if (!st.isFile() || st.isSymbolicLink()) return null;
		return createHash("sha256").update(readFileSync(path)).digest("hex");
	} catch {
		return null;
	}
}

function findKeyStatus(markdown: string, key: string): string | null {
	let inKeys = false;
	for (const line of markdown.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed.toLowerCase() === "## keys") {
			inKeys = true;
			continue;
		}
		if (inKeys && line.startsWith("## ")) break;
		if (!inKeys || !trimmed.startsWith("|")) continue;
		const cells = line.split("|").map((cell) => cell.trim());
		if (cells.length >= 8 && cells[1] === key) {
			return cells[6] ?? null;
		}
	}
	return null;
}

function findKeptWorktreeFromDecisions(
	markdown: string,
	key: string,
): string | undefined {
	const decisions = ledgerEntryLines(markdown, "Decisions");
	const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const pattern = new RegExp(
		`kept worktree\\s+(.+?)\\s+for\\s+${escaped}:`,
		"i",
	);
	let found: string | undefined;
	for (const line of decisions) {
		const match = pattern.exec(line);
		if (match?.[1]) found = match[1].trim();
	}
	return found;
}

function inspectLinkedWorktree(
	repoRoot: string,
	worktreePath: string,
):
	| { ok: true; worktree: IdleWorktreeInspection }
	| { ok: false; reason: string } {
	if (!existsSync(worktreePath)) {
		return {
			ok: false,
			reason: `preserved worktree ${worktreePath} does not exist`,
		};
	}
	const stat = lstatSync(worktreePath);
	if (stat.isSymbolicLink() || !stat.isDirectory()) {
		return {
			ok: false,
			reason: `worktree path ${worktreePath} is not a real directory`,
		};
	}
	const root = canonical(worktreePath);
	const repoCanon = canonical(repoRoot);
	const topRun = safeGit(root, ["rev-parse", "--show-toplevel"]);
	if (topRun.code !== 0 || canonical(topRun.stdout.trim()) !== root) {
		return {
			ok: false,
			reason: `${worktreePath} is not the top of a git worktree`,
		};
	}
	const gitDirRun = safeGit(root, ["rev-parse", "--git-dir"]);
	const commonDirRun = safeGit(root, ["rev-parse", "--git-common-dir"]);
	const repoCommonRun = safeGit(repoCanon, ["rev-parse", "--git-common-dir"]);
	if (
		gitDirRun.code !== 0 ||
		commonDirRun.code !== 0 ||
		repoCommonRun.code !== 0
	) {
		return {
			ok: false,
			reason: `could not verify git metadata for worktree ${worktreePath}`,
		};
	}
	const gitDir = canonical(resolve(root, gitDirRun.stdout.trim()));
	const commonDir = canonical(resolve(root, commonDirRun.stdout.trim()));
	const repoCommonDir = canonical(
		resolve(repoCanon, repoCommonRun.stdout.trim()),
	);
	if (gitDir === commonDir) {
		return {
			ok: false,
			reason: `${worktreePath} is the primary checkout, not a worker worktree`,
		};
	}
	if (commonDir !== repoCommonDir) {
		return {
			ok: false,
			reason: `${worktreePath} belongs to a different repository`,
		};
	}
	if (dirname(gitDir) !== join(commonDir, "worktrees")) {
		return {
			ok: false,
			reason: `${worktreePath} points at a git directory outside the repository worktrees folder`,
		};
	}
	const worktreeConfig = join(gitDir, "config.worktree");
	if (
		existsSync(worktreeConfig) &&
		readFileSync(worktreeConfig, "utf8").trim() !== ""
	) {
		return {
			ok: false,
			reason: `${worktreePath} has a non-empty config.worktree; inspect it by hand`,
		};
	}

	const statusRun = safeGit(root, [
		"status",
		"--porcelain=v1",
		"--untracked-files=all",
		"--ignore-submodules=none",
	]);
	if (statusRun.code !== 0) {
		return {
			ok: false,
			reason: `git status failed in worktree ${worktreePath}`,
		};
	}
	const changedFiles: string[] = [];
	const untrackedFiles: string[] = [];
	for (const line of statusRun.stdout.split("\n")) {
		if (!line) continue;
		const pathPart = line.slice(3).trim();
		if (line.startsWith("??")) {
			untrackedFiles.push(pathPart);
		} else {
			changedFiles.push(pathPart);
		}
	}

	const branchRun = safeGit(root, [
		"symbolic-ref",
		"--quiet",
		"--short",
		"HEAD",
	]);
	const branch = branchRun.code === 0 ? branchRun.stdout.trim() : undefined;
	const headRun = safeGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
	if (headRun.code !== 0) {
		return {
			ok: false,
			reason: `worktree ${worktreePath} has no readable HEAD commit`,
		};
	}
	const head = headRun.stdout.trim();
	const repoHeadRun = safeGit(repoCanon, [
		"rev-parse",
		"--verify",
		"--quiet",
		"HEAD",
	]);
	let unpushedCommits = 0;
	if (repoHeadRun.code === 0) {
		const countRun = safeGit(root, [
			"rev-list",
			"--count",
			`${repoHeadRun.stdout.trim()}..${head}`,
		]);
		if (countRun.code === 0) {
			unpushedCommits = Number.parseInt(countRun.stdout.trim(), 10) || 0;
		}
	}

	return {
		ok: true,
		worktree: {
			path: root,
			...(branch ? { branch } : {}),
			head,
			changedFiles,
			untrackedFiles,
			unpushedCommits,
		},
	};
}

function resolveInsideRoot(root: string, filePath: string): string | null {
	const candidate = isAbsolute(filePath)
		? resolve(filePath)
		: resolve(root, filePath);
	const rel = relative(root, candidate);
	if (rel.startsWith("..") || isAbsolute(rel)) return null;
	return candidate;
}

function inspectRedGateArtifacts(
	worktreeRoot: string,
	changeName: string,
):
	| { kind: "none" }
	| { kind: "valid"; gate: IdleRedGateInspection }
	| { kind: "invalid"; reason: string } {
	const reviewDir = join(worktreeRoot, ".review", changeName);
	if (!existsSync(reviewDir)) return { kind: "none" };
	let entries: string[];
	try {
		entries = readdirSync(reviewDir)
			.filter((name) => /^red-gate-.*\.json$/.test(name))
			.sort();
	} catch {
		return {
			kind: "invalid",
			reason: `could not read review folder ${reviewDir}`,
		};
	}
	if (entries.length === 0) return { kind: "none" };

	const validGates: IdleRedGateInspection[] = [];
	const invalidReasons: string[] = [];

	for (const fileName of entries) {
		const fullPath = join(reviewDir, fileName);
		let parsed: unknown;
		try {
			parsed = JSON.parse(readFileSync(fullPath, "utf8"));
		} catch {
			invalidReasons.push(`malformed red-gate artifact ${fileName}`);
			continue;
		}
		if (typeof parsed !== "object" || parsed === null) {
			invalidReasons.push(`red-gate artifact ${fileName} is not a JSON object`);
			continue;
		}
		const record = parsed as Record<string, unknown>;
		const evidenceResult = GateEvidenceSchema.safeParse(record.evidence);
		if (!evidenceResult.success) {
			invalidReasons.push(
				`red-gate artifact ${fileName} is missing valid GateEvidence`,
			);
			continue;
		}
		const gateResult: TestGateResult = {
			passed: Boolean(record.passed),
			exitCode: typeof record.exitCode === "number" ? record.exitCode : -1,
			output: typeof record.output === "string" ? record.output : "",
			timedOut: Boolean(record.timedOut),
			executedExpectedTests: Boolean(record.executedExpectedTests),
			expectedTestPaths: Array.isArray(record.expectedTestPaths)
				? (record.expectedTestPaths.filter(
						(item): item is string => typeof item === "string",
					) as string[])
				: evidenceResult.data.expectedTestPaths,
			evidence: evidenceResult.data,
		};
		const evaluation = evaluateGate(gateResult, "red");
		if (!evaluation.ok) {
			invalidReasons.push(
				`red-gate artifact ${fileName} did not satisfy the red gate: ${evaluation.reason}`,
			);
			continue;
		}
		// Verify every expected test path still exists in the preserved worktree
		// with the exact SHA-256 hash recorded when the red gate ran.
		let hashMismatch: string | null = null;
		for (const [testPath, expectedHash] of Object.entries(
			evidenceResult.data.testHashes,
		)) {
			const resolved = resolveInsideRoot(worktreeRoot, testPath);
			if (!resolved) {
				hashMismatch = `red-gate artifact ${fileName} names test path outside worktree: ${testPath}`;
				break;
			}
			const actualHash = sha256File(resolved);
			if (actualHash !== expectedHash) {
				hashMismatch = `red-gate artifact ${fileName} is stale: expected test hash mismatch for ${testPath}`;
				break;
			}
		}
		if (hashMismatch) {
			invalidReasons.push(hashMismatch);
			continue;
		}
		validGates.push({
			path: fullPath,
			commit: evidenceResult.data.commit,
			expectedTestPaths: evidenceResult.data.expectedTestPaths,
		});
	}

	if (invalidReasons.length > 0 && validGates.length === 0) {
		return { kind: "invalid", reason: invalidReasons.join("; ") };
	}
	if (validGates.length === 0) return { kind: "none" };
	const selected = validGates[validGates.length - 1] as IdleRedGateInspection;
	return { kind: "valid", gate: selected };
}

export async function checkIdleRecovery(options: {
	repoRoot: string;
	runId: string;
	key: string;
	find: unknown;
	worktreePath?: string;
	dispatchPath?: string;
	stateRoot?: string;
	env?: Record<string, string | undefined>;
}): Promise<IdleRecoveryCheckResult> {
	const reasons: string[] = [];
	const repoRoot = canonical(options.repoRoot);
	const key = options.key.trim();
	const runId = options.runId.trim();

	const fail = (
		extra: Partial<IdleRecoveryCheckResult> = {},
	): IdleRecoveryCheckResult => ({
		ok: false,
		key,
		runId,
		approvalRequired: true,
		reasons,
		...extra,
	});

	if (!KEY_PATTERN.test(key)) {
		reasons.push(`invalid work-item key '${key}'`);
		return fail();
	}
	if (!RUN_ID_PATTERN.test(runId)) {
		reasons.push(`invalid run id '${runId}'`);
		return fail();
	}

	const stateRoot =
		options.stateRoot ?? resolveStateRoot(options.env ?? process.env, repoRoot);
	const ledgerPath = join(stateRoot, "runs", `${runId}.md`);
	if (!existsSync(ledgerPath)) {
		reasons.push(`run ledger not found at ${ledgerPath}`);
		return fail();
	}
	const ledger = readFileSync(ledgerPath, "utf8");
	const generation = ledgerGeneration(ledger);
	const currentStatus = findKeyStatus(ledger, key);
	if (currentStatus === null) {
		reasons.push(`key ${key} not found in run ledger ${runId}`);
		return fail({ generation });
	}
	if (currentStatus.toLowerCase() !== "[stopped: worker idle]") {
		reasons.push(
			`key ${key} has status ${currentStatus}; idle recovery applies only to [stopped: worker idle]`,
		);
		return fail({ generation, currentStatus });
	}

	// 1. Verify no worker is still active for this key
	const dispatchPath =
		options.dispatchPath ?? join(stateRoot, "workers", runId, "dispatch.json");
	if (existsSync(dispatchPath)) {
		try {
			const dispatch = WorkerDispatch.parse(
				JSON.parse(readFileSync(dispatchPath, "utf8")),
			);
			const active = liveWorkers(dispatch).some((w) => w.key === key);
			if (active) {
				reasons.push(
					`worker for ${key} is still active in ${dispatchPath} (finishedAt is not set)`,
				);
			}
		} catch (error) {
			reasons.push(
				`dispatch state ${dispatchPath} is unreadable or malformed: ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}
	}

	// 2. Verify no open change exists on the forge
	try {
		const parsedFind = ForgeFindResult.parse(options.find);
		const open = parsedFind.changes.filter((change) => change.state === "open");
		if (open.length === 1) {
			reasons.push(
				`open change ${open[0]?.ref ?? ""} already exists for ${key}; run idle-reconcile.ts instead of idle recovery`,
			);
		} else if (open.length > 1) {
			reasons.push(
				`${open.length} open changes exist for ${key}; inspect them by hand before resuming`,
			);
		}
	} catch (error) {
		reasons.push(
			`find-result.json is malformed: ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
	}

	// 3. Inspect preserved worktree (explicit flag or recorded in Decisions)
	const discoveredWorktree =
		options.worktreePath ?? findKeptWorktreeFromDecisions(ledger, key);
	let worktree: IdleWorktreeInspection | undefined;
	if (discoveredWorktree) {
		const inspected = inspectLinkedWorktree(repoRoot, discoveredWorktree);
		if (!inspected.ok) {
			reasons.push(inspected.reason);
		} else {
			worktree = inspected.worktree;
		}
	}

	// 4. Verify approved OpenSpec change artifacts match the key
	const specRoot = worktree?.path ?? repoRoot;
	const changesDir = join(specRoot, "openspec", "changes");
	let changeName: string | undefined;
	if (!existsSync(changesDir)) {
		reasons.push(`approved spec directory not found at ${changesDir}`);
	} else {
		const entries = readdirSync(changesDir);
		const found = findChange(key, entries);
		if (!found.match) {
			reasons.push(
				found.ambiguous
					? `multiple OpenSpec changes match ${key}: ${found.candidates.join(", ")}`
					: `no approved OpenSpec change found for ${key} under ${changesDir}`,
			);
		} else {
			changeName = found.match;
			const verified = await verifyChangeArtifacts(
				join(changesDir, changeName),
			);
			if (!verified.ok) {
				const details = [
					...(verified.missing.length > 0
						? [`missing: ${verified.missing.join(", ")}`]
						: []),
					...verified.warnings,
				];
				reasons.push(
					`OpenSpec change ${changeName} failed verification: ${details.join("; ")}`,
				);
			}
		}
	}

	// 5. Inspect saved red-gate & worktree artifacts to pick exact safe checkpoint
	let redGate: IdleRedGateInspection | undefined;
	let resumeFrom: IdleResumeCheckpoint = "execute-fresh";
	if (worktree && changeName) {
		const gateCheck = inspectRedGateArtifacts(worktree.path, changeName);
		if (gateCheck.kind === "invalid") {
			reasons.push(gateCheck.reason);
		} else if (gateCheck.kind === "valid") {
			redGate = gateCheck.gate;
			resumeFrom = "implement";
		} else {
			const hasSavedWork =
				worktree.changedFiles.length > 0 ||
				worktree.untrackedFiles.length > 0 ||
				worktree.unpushedCommits > 0;
			resumeFrom = hasSavedWork ? "red-gate" : "execute-fresh";
		}
	}

	if (reasons.length > 0) {
		return fail({
			generation,
			currentStatus,
			...(changeName ? { changeName } : {}),
			...(worktree ? { worktree } : {}),
		});
	}

	return {
		ok: true,
		key,
		runId,
		generation,
		currentStatus,
		changeName,
		resumeFrom,
		...(worktree ? { worktree } : {}),
		...(redGate ? { redGate } : {}),
		approvalRequired: true,
		reasons: [],
	};
}

export async function applyIdleRecovery(options: {
	repoRoot: string;
	runId: string;
	expectedGeneration: number;
	key: string;
	find: unknown;
	who: string;
	words: string;
	worktreePath?: string;
	dispatchPath?: string;
	stateRoot?: string;
	env?: Record<string, string | undefined>;
	now?: Date;
}): Promise<IdleRecoveryApplyResult> {
	const who = options.who.trim();
	const words = options.words.trim();
	const reasons: string[] = [];

	if (!who) {
		reasons.push("operator identity (--who) must be non-empty");
	}
	if (!words || CANNED_WORDS.test(words)) {
		reasons.push(
			"operator confirmation (--words) must be a specific human confirmation phrase, not empty or a canned word",
		);
	}
	if (
		!Number.isInteger(options.expectedGeneration) ||
		options.expectedGeneration < 0
	) {
		reasons.push("expected generation must be a non-negative integer");
	}
	if (reasons.length > 0) {
		return {
			ok: false,
			exitCode: 3,
			key: options.key,
			runId: options.runId,
			reasons,
		};
	}

	const check = await checkIdleRecovery({
		repoRoot: options.repoRoot,
		runId: options.runId,
		key: options.key,
		find: options.find,
		worktreePath: options.worktreePath,
		dispatchPath: options.dispatchPath,
		stateRoot: options.stateRoot,
	});
	if (!check.ok || !check.resumeFrom) {
		return {
			ok: false,
			exitCode: 3,
			key: check.key,
			runId: check.runId,
			...(check.generation !== undefined
				? { generation: check.generation }
				: {}),
			...(check.currentStatus ? { previousStatus: check.currentStatus } : {}),
			reasons: check.reasons,
		};
	}

	const repoRoot = canonical(options.repoRoot);
	const stateRoot =
		options.stateRoot ?? resolveStateRoot(options.env ?? process.env, repoRoot);
	const runsRoot = join(stateRoot, "runs");
	const iso = (options.now ?? new Date())
		.toISOString()
		.replace(/\.\d{3}Z$/, "Z");
	const worktreePart = check.worktree
		? `, worktree: ${check.worktree.path}`
		: "";
	const safeWords = words.replace(/"/g, "'");
	const approvalEntry = `${iso} recover-idle ${check.key} (resume: ${check.resumeFrom}${worktreePart}) — ${who}: "${safeWords}"`;
	const decisionEntry = `recovered idle ${check.key} -> [executing] (resume: ${check.resumeFrom}${worktreePart})`;

	try {
		const written = await transitionIdleKeyInLedger(
			runsRoot,
			check.runId,
			options.expectedGeneration,
			{
				key: check.key,
				approvalEntry,
				decisionEntry,
			},
		);
		return {
			ok: true,
			exitCode: 0,
			key: check.key,
			runId: check.runId,
			generation: written.generation,
			previousStatus: "[stopped: worker idle]",
			status: "[executing]",
			...(check.changeName ? { changeName: check.changeName } : {}),
			resumeFrom: check.resumeFrom,
			...(check.worktree ? { worktree: check.worktree } : {}),
			...(check.redGate ? { redGate: check.redGate } : {}),
			approvalLine: written.approvalLine,
			reasons: [],
		};
	} catch (error) {
		if (error instanceof ConcurrencyConflict) {
			return {
				ok: false,
				exitCode: CONCURRENCY_CONFLICT_EXIT_CODE,
				key: check.key,
				runId: check.runId,
				reasons: [error.message],
			};
		}
		return {
			ok: false,
			exitCode: 3,
			key: check.key,
			runId: check.runId,
			reasons: [error instanceof Error ? error.message : String(error)],
		};
	}
}

function parseOptionalFlags(rest: readonly string[]): {
	worktreePath?: string;
	dispatchPath?: string;
	who?: string;
	words?: string;
} | null {
	const out: {
		worktreePath?: string;
		dispatchPath?: string;
		who?: string;
		words?: string;
	} = {};
	for (let i = 0; i < rest.length; i += 2) {
		const flag = rest[i];
		const value = rest[i + 1];
		if (value === undefined) return null;
		if (flag === "--worktree") out.worktreePath = value;
		else if (flag === "--dispatch") out.dispatchPath = value;
		else if (flag === "--who") out.who = value;
		else if (flag === "--words") out.words = value;
		else return null;
	}
	return out;
}

export async function runIdleRecoveryCli(
	args: readonly string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	const [sub, ...rest] = args;
	try {
		if (sub === "check") {
			const [repoRoot, runId, key, findPath, ...flagArgs] = rest;
			const flags = parseOptionalFlags(flagArgs);
			if (!repoRoot || !runId || !key || !findPath || flags === null) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `usage: ${IDLE_RECOVERY_CHECK_INVOCATION}\n`,
				};
			}
			const find = JSON.parse(readFileSync(findPath, "utf8"));
			const result = await checkIdleRecovery({
				repoRoot,
				runId,
				key,
				find,
				worktreePath: flags.worktreePath,
				dispatchPath: flags.dispatchPath,
			});
			return {
				exitCode: result.ok ? 0 : 3,
				stdout: `${JSON.stringify(result, null, 2)}\n`,
				stderr: "",
			};
		}
		if (sub === "apply") {
			const [repoRoot, runId, expectedRaw, key, findPath, ...flagArgs] = rest;
			const flags = parseOptionalFlags(flagArgs);
			const expected =
				expectedRaw !== undefined && /^\d+$/.test(expectedRaw)
					? Number.parseInt(expectedRaw, 10)
					: null;
			if (
				!repoRoot ||
				!runId ||
				expected === null ||
				!key ||
				!findPath ||
				flags === null ||
				!flags.who ||
				!flags.words
			) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: `usage: ${IDLE_RECOVERY_APPLY_INVOCATION}\n`,
				};
			}
			const find = JSON.parse(readFileSync(findPath, "utf8"));
			const result = await applyIdleRecovery({
				repoRoot,
				runId,
				expectedGeneration: expected,
				key,
				find,
				who: flags.who,
				words: flags.words,
				worktreePath: flags.worktreePath,
				dispatchPath: flags.dispatchPath,
			});
			return {
				exitCode: result.exitCode,
				stdout: `${JSON.stringify(result, null, 2)}\n`,
				stderr: "",
			};
		}
		return {
			exitCode: 2,
			stdout: "",
			stderr: `usage:\n  ${IDLE_RECOVERY_CHECK_INVOCATION}\n  ${IDLE_RECOVERY_APPLY_INVOCATION}\n`,
		};
	} catch (error) {
		return {
			exitCode: 1,
			stdout: "",
			stderr: `${error instanceof Error ? error.message : String(error)}\n`,
		};
	}
}

if (import.meta.main) {
	const result = await runIdleRecoveryCli(process.argv.slice(2));
	if (result.stdout) process.stdout.write(result.stdout);
	if (result.stderr) process.stderr.write(result.stderr);
	process.exit(result.exitCode);
}
