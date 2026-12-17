import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { loadConfig } from "../../scripts/config";
import { findChange } from "../../scripts/find-change";
import {
	normalizeUsageHost,
	readHostUsage,
	snapshotFromHostUsage,
} from "../../scripts/host-usage-reader";
import { sanitizeHumanText } from "../../scripts/human-text";
import { resolveStateRoot } from "../../scripts/improvement-state";
import {
	type ParsedVerdictRow,
	parseVerdictRows,
	resolveActiveHost,
	sanitizeAttributionHost,
	sanitizeAttributionModel,
} from "../../scripts/ledger-store";
import type { SessionProvider } from "../../scripts/monitor-types";
import { loadRunObservations } from "../../scripts/record-routing";
import { type SkippedDispatch, loadRunSkips } from "../../scripts/record-skip";
import type { RoutingObservation } from "../../scripts/routing-observation";
import { tierRelation } from "../../scripts/routing-report";
import {
	assertSafeRunId,
	readSpend,
	unmeasuredDispatches as spendUnmeasuredDispatches,
} from "../../scripts/run-spend";
import { resolveGitRepositoryRoot } from "../../scripts/safe-git";
import {
	type ModelTier,
	SAFE_PATH_SEGMENT,
	SafePathSegment,
} from "../../scripts/task-profile";
import {
	WorkerDispatch,
	type WorkerWatchEntry,
	journalStatus,
	watchWorkers,
} from "../../scripts/worker-watch";
import {
	type CharTotals,
	DONE_KEY_STATUS,
	type LedgerKeyRow,
	type ModelSessionSummary,
	type RunSessionReport,
	type RunSpendSummary,
	SDLC_STAGES,
	SKIPPED_WORKER_STAGE,
	type SdlcStage,
	type SessionDispatchRecord,
	SessionDispatchRecordSchema,
	type SessionDispatchRouting,
	type SessionDispatchStatus,
	type SessionDispatchView,
	type SessionFinishInput,
	SessionFinishInputSchema,
	type SessionRecordInput,
	SessionRecordInputSchema,
	type SessionStartInput,
	SessionStartInputSchema,
	type SessionUsage,
	type SessionWorkerView,
	type SessionsReport,
	type SkippedSubagentView,
	type StageSessionSummary,
	type SubagentSessionSummary,
	type TokenTotals,
	WORK_ITEM_KEY_PATTERN,
	normalizeSessionUsage,
} from "./schema";

export function sessionsDir(stateRoot: string, runId: string): string {
	return join(stateRoot, "runs", assertSafeRunId(runId), "sessions");
}

export function sessionDispatchPath(
	stateRoot: string,
	runId: string,
	dispatchId: string,
): string {
	const safeId = SafePathSegment.parse(dispatchId);
	return join(sessionsDir(stateRoot, runId), `${safeId}.json`);
}

function defaultFactoryRoot(): string {
	return (
		process.env.FACTORY_ROOT?.trim() ||
		process.env.DELIVERY_FACTORY_ROOT?.trim() ||
		resolve(import.meta.dir, "..", "..")
	);
}

function insidePath(parent: string, child: string): boolean {
	const rel = relative(resolve(parent), resolve(child));
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function assertOutsideInstalledSkill(
	stateRoot: string,
	factoryRoot: string,
): void {
	const roots = [
		factoryRoot,
		join(resolve(factoryRoot), "..", "delivery"),
		join(resolve(factoryRoot), "..", "skills", "delivery"),
	];
	if (roots.some((root) => insidePath(root, stateRoot))) {
		throw new Error(
			`state root '${stateRoot}' is inside the installed skill; session records belong under the run's state root`,
		);
	}
}

function newDispatchId(now: Date): string {
	const stamp = now.toISOString().replace(/[-:.TZ]/g, "");
	const rand = crypto.randomUUID().slice(0, 8);
	return `disp-${stamp}-${rand}`;
}

export async function startSessionDispatch(
	stateRoot: string,
	runId: string,
	input: SessionStartInput,
	options: {
		factoryRoot?: string;
		manifestPath?: string;
		env?: Record<string, string | undefined>;
		now?: () => Date;
		repoRoot?: string;
		hostProviders?: readonly SessionProvider[];
	} = {},
): Promise<{ record: SessionDispatchRecord; path: string }> {
	const parsed = SessionStartInputSchema.parse(input);
	assertOutsideInstalledSkill(
		stateRoot,
		options.factoryRoot ?? defaultFactoryRoot(),
	);
	const safeRunId = assertSafeRunId(runId);
	const now = options.now?.() ?? new Date();
	const id = parsed.id ?? newDispatchId(now);
	const resolvedHost =
		parsed.host ??
		sanitizeAttributionHost(
			resolveActiveHost({
				manifestPath: options.manifestPath,
				env: options.env,
			}),
		);
	const startedAt = parsed.startedAt ?? now.toISOString();
	let startUsageSnapshot = parsed.startUsageSnapshot;
	if (
		startUsageSnapshot === undefined &&
		options.repoRoot !== undefined &&
		normalizeUsageHost(resolvedHost) !== undefined
	) {
		try {
			const baseline = await readHostUsage({
				host: resolvedHost as string,
				repoRoot: options.repoRoot,
				sessionId: parsed.sessionId,
				env: options.env,
				now,
				providers: options.hostProviders,
			});
			if (baseline.source === "tokens") {
				startUsageSnapshot = snapshotFromHostUsage(baseline, startedAt);
			}
		} catch {
			// Baseline snapshot is opportunistic; start never fails on an unreadable host store.
		}
	}
	const record = SessionDispatchRecordSchema.parse({
		version: 1,
		id,
		runId: safeRunId,
		stage: parsed.stage,
		subagent: parsed.subagent,
		model: parsed.model,
		...(parsed.tier !== undefined ? { tier: parsed.tier } : {}),
		...(parsed.key !== undefined ? { key: parsed.key } : {}),
		...(resolvedHost !== undefined ? { host: resolvedHost } : {}),
		...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
		status: "running",
		startedAt,
		...(startUsageSnapshot !== undefined ? { startUsageSnapshot } : {}),
		...(parsed.taskId !== undefined ? { taskId: parsed.taskId } : {}),
		...(parsed.note !== undefined
			? { note: sanitizeHumanText(parsed.note) }
			: {}),
	});
	const dir = sessionsDir(stateRoot, safeRunId);
	await mkdir(dir, { recursive: true });
	const target = join(dir, `${record.id}.json`);
	const staged = join(dir, `.${record.id}.${crypto.randomUUID()}.tmp`);
	await writeFile(staged, `${JSON.stringify(record, null, 2)}\n`, {
		flag: "wx",
	});
	try {
		await link(staged, target);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "EEXIST") {
			throw new Error(
				`session dispatch '${record.id}' already exists; not overwritten`,
			);
		}
		throw error;
	} finally {
		await rm(staged, { force: true }).catch(() => {});
	}
	return { record, path: target };
}

export async function finishSessionDispatch(
	stateRoot: string,
	runId: string,
	dispatchId: string,
	input: SessionFinishInput,
	options: {
		factoryRoot?: string;
		now?: () => Date;
		fromHost?: boolean;
		repoRoot?: string;
		host?: string;
		sessionId?: string;
		manifestPath?: string;
		env?: Record<string, string | undefined>;
		hostProviders?: readonly SessionProvider[];
	} = {},
): Promise<{ record: SessionDispatchRecord; path: string }> {
	const parsed = SessionFinishInputSchema.parse(input);
	assertOutsideInstalledSkill(
		stateRoot,
		options.factoryRoot ?? defaultFactoryRoot(),
	);
	const safeRunId = assertSafeRunId(runId);
	const path = sessionDispatchPath(stateRoot, safeRunId, dispatchId);
	let existing: SessionDispatchRecord;
	try {
		existing = SessionDispatchRecordSchema.parse(
			JSON.parse(await readFile(path, "utf8")),
		);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			throw new Error(
				`session dispatch '${dispatchId}' not found for run '${safeRunId}'`,
			);
		}
		throw error;
	}
	const now = options.now?.() ?? new Date();
	const endedAt = parsed.endedAt ?? parsed.usage?.endedAt ?? now.toISOString();
	const computedWall = Math.max(
		0,
		Date.parse(endedAt) - Date.parse(existing.startedAt),
	);
	let resolvedUsageInput = parsed.usage;
	let matchedSessionId = existing.sessionId;
	if (options.fromHost && resolvedUsageInput === undefined) {
		const resolvedHost =
			options.host ??
			existing.host ??
			resolveActiveHost({
				manifestPath: options.manifestPath,
				env: options.env,
			});
		const lookupSessionId =
			options.sessionId ??
			existing.sessionId ??
			existing.startUsageSnapshot?.sessionId;
		const sinceIso =
			lookupSessionId === undefined ? existing.startedAt : undefined;
		const hostResult = await readHostUsage({
			host: resolvedHost,
			repoRoot: options.repoRoot ?? stateRoot,
			sessionId: lookupSessionId,
			sinceIso,
			startSnapshot: existing.startUsageSnapshot,
			env: options.env,
			now,
			providers: options.hostProviders,
		});
		if (hostResult.source === "tokens") {
			matchedSessionId = matchedSessionId ?? hostResult.sessionId;
			resolvedUsageInput = {
				source: "tokens",
				totalTokens: hostResult.totalTokens,
				...(hostResult.inputTokens !== undefined
					? { inputTokens: hostResult.inputTokens }
					: {}),
				...(hostResult.outputTokens !== undefined
					? { outputTokens: hostResult.outputTokens }
					: {}),
				...(hostResult.cachedInputTokens !== undefined
					? { cachedInputTokens: hostResult.cachedInputTokens }
					: {}),
			};
		} else {
			resolvedUsageInput = { source: "unavailable" };
		}
	}
	const usage = resolvedUsageInput
		? normalizeSessionUsage({
				...resolvedUsageInput,
				startedAt: resolvedUsageInput.startedAt ?? existing.startedAt,
				endedAt: resolvedUsageInput.endedAt ?? endedAt,
				wallTimeMs:
					resolvedUsageInput.wallTimeMs ??
					parsed.wallTimeMs ??
					(Number.isFinite(computedWall) ? computedWall : undefined),
			})
		: existing.usage;
	const wallTimeMs =
		parsed.wallTimeMs ??
		usage?.wallTimeMs ??
		(Number.isFinite(computedWall) ? computedWall : undefined);
	const updated = SessionDispatchRecordSchema.parse({
		...existing,
		...(matchedSessionId !== undefined ? { sessionId: matchedSessionId } : {}),
		status: parsed.status ?? "completed",
		endedAt,
		...(wallTimeMs !== undefined ? { wallTimeMs } : {}),
		...(usage !== undefined ? { usage } : {}),
		...(parsed.note !== undefined
			? { note: sanitizeHumanText(parsed.note) }
			: {}),
	});
	const dir = sessionsDir(stateRoot, safeRunId);
	const temp = join(dir, `.${updated.id}.${crypto.randomUUID()}.tmp`);
	try {
		await writeFile(temp, `${JSON.stringify(updated, null, 2)}\n`, {
			flag: "wx",
		});
		await rename(temp, path);
	} catch (error) {
		await rm(temp, { force: true }).catch(() => {});
		throw error;
	}
	return { record: updated, path };
}

export async function recordSessionDispatch(
	stateRoot: string,
	runId: string,
	input: SessionRecordInput,
	options: {
		factoryRoot?: string;
		manifestPath?: string;
		env?: Record<string, string | undefined>;
		now?: () => Date;
	} = {},
): Promise<{ record: SessionDispatchRecord; path: string }> {
	const parsed = SessionRecordInputSchema.parse(input);
	assertOutsideInstalledSkill(
		stateRoot,
		options.factoryRoot ?? defaultFactoryRoot(),
	);
	const safeRunId = assertSafeRunId(runId);
	const now = options.now?.() ?? new Date();
	const id = parsed.id ?? newDispatchId(now);
	const status = parsed.status ?? "completed";
	const startedAt =
		parsed.startedAt ?? parsed.usage?.startedAt ?? now.toISOString();
	const endedAt =
		status === "running"
			? undefined
			: (parsed.endedAt ?? parsed.usage?.endedAt ?? now.toISOString());
	const computedWall =
		endedAt !== undefined
			? Math.max(0, Date.parse(endedAt) - Date.parse(startedAt))
			: undefined;
	const usage = parsed.usage
		? normalizeSessionUsage({
				...parsed.usage,
				startedAt: parsed.usage.startedAt ?? startedAt,
				...(endedAt !== undefined
					? { endedAt: parsed.usage.endedAt ?? endedAt }
					: {}),
				...(parsed.usage.wallTimeMs !== undefined
					? { wallTimeMs: parsed.usage.wallTimeMs }
					: parsed.wallTimeMs !== undefined
						? { wallTimeMs: parsed.wallTimeMs }
						: computedWall !== undefined && Number.isFinite(computedWall)
							? { wallTimeMs: computedWall }
							: {}),
			})
		: undefined;
	const wallTimeMs =
		parsed.wallTimeMs ??
		usage?.wallTimeMs ??
		(computedWall !== undefined && Number.isFinite(computedWall)
			? computedWall
			: undefined);
	const resolvedHost =
		parsed.host ??
		sanitizeAttributionHost(
			resolveActiveHost({
				manifestPath: options.manifestPath,
				env: options.env,
			}),
		);
	const record = SessionDispatchRecordSchema.parse({
		version: 1,
		id,
		runId: safeRunId,
		stage: parsed.stage,
		subagent: parsed.subagent,
		model: parsed.model,
		...(parsed.tier !== undefined ? { tier: parsed.tier } : {}),
		...(parsed.key !== undefined ? { key: parsed.key } : {}),
		...(resolvedHost !== undefined ? { host: resolvedHost } : {}),
		...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
		status,
		startedAt,
		...(endedAt !== undefined ? { endedAt } : {}),
		...(wallTimeMs !== undefined ? { wallTimeMs } : {}),
		...(usage !== undefined ? { usage } : {}),
		...(parsed.taskId !== undefined ? { taskId: parsed.taskId } : {}),
		...(parsed.note !== undefined
			? { note: sanitizeHumanText(parsed.note) }
			: {}),
	});
	const dir = sessionsDir(stateRoot, safeRunId);
	await mkdir(dir, { recursive: true });
	const target = join(dir, `${record.id}.json`);
	const staged = join(dir, `.${record.id}.${crypto.randomUUID()}.tmp`);
	await writeFile(staged, `${JSON.stringify(record, null, 2)}\n`, {
		flag: "wx",
	});
	try {
		await link(staged, target);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "EEXIST") {
			throw new Error(
				`session dispatch '${record.id}' already exists; not overwritten`,
			);
		}
		throw error;
	} finally {
		await rm(staged, { force: true }).catch(() => {});
	}
	return { record, path: target };
}

export async function loadRunSessionDispatches(
	stateRoot: string,
	runId: string,
): Promise<{ records: SessionDispatchRecord[]; warnings: string[] }> {
	const safeRunId = assertSafeRunId(runId);
	const dir = sessionsDir(stateRoot, safeRunId);
	if (!existsSync(dir)) return { records: [], warnings: [] };
	const records: SessionDispatchRecord[] = [];
	const warnings: string[] = [];
	let entries: string[];
	try {
		entries = readdirSync(dir)
			.filter((name) => name.endsWith(".json"))
			.sort();
	} catch (error) {
		warnings.push(
			`could not list session records for ${safeRunId}: ${error instanceof Error ? error.message : String(error)}`,
		);
		return { records, warnings };
	}
	for (const name of entries) {
		const id = name.slice(0, -".json".length);
		if (!SAFE_PATH_SEGMENT.test(id)) {
			warnings.push(`skipped unsafe session file ${name} in run ${safeRunId}`);
			continue;
		}
		try {
			const parsed = SessionDispatchRecordSchema.parse(
				JSON.parse(await readFile(join(dir, name), "utf8")),
			);
			if (parsed.runId !== safeRunId || parsed.id !== id) {
				warnings.push(
					`session file ${name} identity does not match run ${safeRunId}`,
				);
				continue;
			}
			records.push(parsed);
		} catch (error) {
			warnings.push(
				`could not read session file ${name} in run ${safeRunId}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
	records.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
	return { records, warnings };
}

export function listDirs(path: string): string[] {
	if (!existsSync(path)) return [];
	try {
		return readdirSync(path)
			.filter((name) => {
				try {
					return statSync(join(path, name)).isDirectory();
				} catch {
					return false;
				}
			})
			.sort();
	} catch {
		return [];
	}
}

export function listFiles(path: string): string[] {
	if (!existsSync(path)) return [];
	try {
		return readdirSync(path)
			.filter((name) => {
				try {
					return statSync(join(path, name)).isFile();
				} catch {
					return false;
				}
			})
			.sort();
	} catch {
		return [];
	}
}

function parseLedger(markdown: string): {
	title: string | null;
	ids: string[];
	created: string | null;
	levelFromDecisions: string | null;
	keys: LedgerKeyRow[];
	verdicts: ParsedVerdictRow[];
} {
	const lines = markdown.split(/\r?\n/);
	let title: string | null = null;
	let ids: string[] = [];
	let created: string | null = null;
	for (const line of lines) {
		if (/^## /.test(line)) break;
		if (title === null && line.startsWith("# ")) {
			title = line.slice(2).trim() || null;
		}
		const idsMatch = line.match(/^Ids:\s*(.+)$/);
		if (idsMatch?.[1]) {
			ids = idsMatch[1]
				.split(",")
				.map((item) => item.trim())
				.filter((item) => item.length > 0);
		}
		const createdMatch = line.match(/^Created:\s*(\S+)/);
		if (createdMatch?.[1]) {
			created = createdMatch[1];
		}
	}

	const keys: LedgerKeyRow[] = [];
	let inKeys = false;
	for (const line of lines) {
		if (/^## /.test(line)) {
			inKeys = line.trim() === "## Keys";
			continue;
		}
		if (!inKeys || !line.trim().startsWith("|")) continue;
		const cells = line.split("|").map((cell) => cell.trim());
		const key = cells[1] ?? "";
		if (!WORK_ITEM_KEY_PATTERN.test(key)) continue;
		const mr = (cells[4] ?? "").match(/!?(\d+)/)?.[1] ?? null;
		keys.push({
			key,
			title: cells[2] ?? "",
			stage: cells[3] ?? "",
			mr,
			blockedBy: cells[5] ?? "",
			status: cells[6] ?? "",
		});
	}

	let levelFromDecisions: string | null = null;
	const levelMatch = markdown.match(/\blevel\s+(min|standard|max)\b/);
	if (levelMatch?.[1]) {
		levelFromDecisions = levelMatch[1];
	}

	const verdicts = parseVerdictRows(markdown);
	return { title, ids, created, levelFromDecisions, keys, verdicts };
}

function readContractLevel(stateRoot: string, runId: string): string | null {
	const path = join(stateRoot, "runs", `${runId}.run-contract.json`);
	if (!existsSync(path)) return null;
	try {
		const raw = JSON.parse(readFileSync(path, "utf8")) as { level?: unknown };
		return typeof raw.level === "string" && raw.level.trim() !== ""
			? raw.level.trim()
			: null;
	} catch {
		return null;
	}
}

export function changeFor(repoRoot: string, key: string): string | null {
	const changes = join(repoRoot, "openspec", "changes");
	const names = [
		...listDirs(changes).filter((name) => name !== "archive"),
		...listDirs(join(changes, "archive")).map((name) =>
			name.replace(/^\d{4}-\d{2}-\d{2}-/, ""),
		),
	];
	if (names.length === 0) return null;
	const found = findChange(key, [...new Set(names)]);
	return found.match;
}

function hasTokens(usage: SessionUsage | null | undefined): boolean {
	if (!usage) return false;
	return (
		usage.inputTokens !== undefined ||
		usage.outputTokens !== undefined ||
		usage.cachedInputTokens !== undefined ||
		usage.reasoningTokens !== undefined ||
		usage.totalTokens !== undefined
	);
}

export function sumTokens(
	dispatches: readonly SessionDispatchView[],
): TokenTotals {
	let input = 0;
	let output = 0;
	let cachedInput = 0;
	let reasoning = 0;
	let total = 0;
	let hasInput = false;
	let hasOutput = false;
	let hasCached = false;
	let hasReasoning = false;
	let measuredCount = 0;
	let unmeasuredCount = 0;
	for (const dispatch of dispatches) {
		const usage = dispatch.usage;
		if (!hasTokens(usage)) {
			unmeasuredCount += 1;
			continue;
		}
		measuredCount += 1;
		if (usage?.inputTokens !== undefined) {
			input += usage.inputTokens;
			hasInput = true;
		}
		if (usage?.outputTokens !== undefined) {
			output += usage.outputTokens;
			hasOutput = true;
		}
		if (usage?.cachedInputTokens !== undefined) {
			cachedInput += usage.cachedInputTokens;
			hasCached = true;
		}
		if (usage?.reasoningTokens !== undefined) {
			reasoning += usage.reasoningTokens;
			hasReasoning = true;
		}
		total +=
			usage?.totalTokens ??
			(usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);
	}
	return {
		input: hasInput ? input : null,
		output: hasOutput ? output : null,
		cachedInput: hasCached ? cachedInput : null,
		reasoning: hasReasoning ? reasoning : null,
		total: measuredCount > 0 ? total : null,
		measuredCount,
		unmeasuredCount,
	};
}

function sumChars(dispatches: readonly SessionDispatchView[]): CharTotals {
	let input = 0;
	let output = 0;
	let hasInput = false;
	let hasOutput = false;
	for (const dispatch of dispatches) {
		if (dispatch.usage?.inputChars !== undefined) {
			input += dispatch.usage.inputChars;
			hasInput = true;
		}
		if (dispatch.usage?.outputChars !== undefined) {
			output += dispatch.usage.outputChars;
			hasOutput = true;
		}
	}
	return {
		input: hasInput ? input : null,
		output: hasOutput ? output : null,
	};
}

export function sumCost(dispatches: readonly SessionDispatchView[]): {
	costUsd: number | null;
	measuredCount: number;
} {
	let total = 0;
	let measuredCount = 0;
	for (const dispatch of dispatches) {
		const cost = dispatch.usage?.costUsd;
		if (cost !== undefined) {
			total += cost;
			measuredCount += 1;
		}
	}
	return {
		costUsd:
			measuredCount > 0 ? Math.round(total * 1_000_000) / 1_000_000 : null,
		measuredCount,
	};
}

export function sumWallTime(
	dispatches: readonly SessionDispatchView[],
): number | null {
	let total = 0;
	let count = 0;
	for (const dispatch of dispatches) {
		const ms = dispatch.wallTimeMs ?? dispatch.usage?.wallTimeMs;
		if (ms !== undefined && ms !== null) {
			total += ms;
			count += 1;
		}
	}
	return count > 0 ? total : null;
}

function routingMetadataOf(obs: RoutingObservation): SessionDispatchRouting {
	return {
		shadowTier: obs.shadowTier,
		floorApplied: obs.floorApplied,
		gatesPassed: obs.currentOutcome.gatesPassed,
		repairs: obs.currentOutcome.repairs,
		escalations: obs.currentOutcome.escalations,
		workType: obs.profile.workType,
		domains: [...obs.profile.domains],
	};
}

function mapObservationToDispatch(
	obs: RoutingObservation,
	inferredKey: string | null,
): SessionDispatchView {
	const model = obs.currentModelId ?? obs.currentModel;
	const status: SessionDispatchStatus = obs.currentOutcome.gatesPassed
		? "completed"
		: obs.currentOutcome.terminal === "stop"
			? "stopped"
			: "failed";
	return {
		id: `routing:${obs.runId}:${obs.profile.taskId}`,
		origin: "routing-observation",
		runId: obs.runId,
		stage: obs.profile.stage,
		subagent: obs.profile.workType,
		model,
		tier: obs.currentTier,
		key: inferredKey,
		host: null,
		sessionId: null,
		status,
		startedAt: obs.context.usage.startedAt ?? obs.recordedAt,
		endedAt: obs.context.usage.endedAt ?? obs.recordedAt,
		wallTimeMs: obs.context.usage.wallTimeMs ?? null,
		usage: normalizeSessionUsage(obs.context.usage),
		taskId: obs.profile.taskId,
		note: null,
		routing: routingMetadataOf(obs),
	};
}

function parseReviewLensDispatches(
	repoRoot: string,
	runId: string,
	mr: string,
	key: string,
): SessionDispatchView[] {
	const mrDir = join(repoRoot, ".review", `mr-${mr}`);
	const heads = listDirs(mrDir);
	const out: SessionDispatchView[] = [];
	for (const head of heads) {
		const headDir = join(mrDir, head);
		const maxPath = join(headDir, "max.md");
		const lensModels: Array<{ lens: string; model: string }> = [];
		if (existsSync(maxPath)) {
			try {
				const text = readFileSync(maxPath, "utf8");
				const lines = text.split(/\r?\n/);
				let inLensModels = false;
				for (const line of lines) {
					if (/^###\s+Lens models\s*$/i.test(line.trim())) {
						inLensModels = true;
						continue;
					}
					if (inLensModels && /^#{1,3}\s+/.test(line.trim())) {
						inLensModels = false;
						continue;
					}
					if (!inLensModels) continue;
					const match = line.match(/^-\s+([^:]+):\s*(.+)$/);
					if (!match?.[1] || !match[2]) continue;
					const lens = match[1].trim();
					const model = sanitizeAttributionModel(match[2].trim());
					if (lens && model) {
						lensModels.push({ lens, model });
					}
				}
			} catch {
				// Ignore unreadable max.md here; review-artifact extraction is best-effort.
			}
		}
		if (lensModels.length === 0) {
			const coveragePath = join(headDir, "lens-coverage.json");
			if (existsSync(coveragePath)) {
				try {
					const parsed = JSON.parse(readFileSync(coveragePath, "utf8")) as {
						lenses?: unknown;
					};
					if (Array.isArray(parsed.lenses)) {
						for (const item of parsed.lenses) {
							if (typeof item === "string" && item.trim() !== "") {
								lensModels.push({ lens: item.trim(), model: "unknown" });
							} else if (
								item &&
								typeof item === "object" &&
								"name" in item &&
								typeof (item as { name?: unknown }).name === "string"
							) {
								const rawModel =
									"model" in item &&
									typeof (item as { model?: unknown }).model === "string"
										? sanitizeAttributionModel(
												(item as { model: string }).model,
											)
										: undefined;
								lensModels.push({
									lens: (item as { name: string }).name.trim(),
									model: rawModel ?? "unknown",
								});
							}
						}
					}
				} catch {
					// Ignore malformed lens-coverage.json.
				}
			}
		}
		for (const { lens, model } of lensModels) {
			out.push({
				id: `review:mr-${mr}:${head.slice(0, 12)}:${lens}`,
				origin: "review-artifact",
				runId,
				stage: "review",
				subagent: "review-lens",
				model,
				tier: null,
				key,
				host: null,
				sessionId: null,
				status: "completed",
				startedAt: null,
				endedAt: null,
				wallTimeMs: null,
				usage: null,
				taskId: null,
				note: `${lens} (!${mr} @ ${head.slice(0, 8)})`,
			});
		}
	}
	return out;
}

function loadWorkers(
	stateRoot: string,
	runId: string,
	now: Date,
	idleLimitMinutes: number,
	warnings: string[],
): SessionWorkerView[] {
	const workersDir = join(stateRoot, "workers", runId);
	const dispatchPath = join(workersDir, "dispatch.json");
	if (!existsSync(dispatchPath)) return [];
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(dispatchPath, "utf8"));
	} catch (error) {
		warnings.push(
			`could not read worker dispatch for ${runId}: ${error instanceof Error ? error.message : String(error)}`,
		);
		return [];
	}
	const parsed = WorkerDispatch.safeParse(raw);
	if (!parsed.success) {
		warnings.push(`invalid worker dispatch for ${runId}`);
		return [];
	}
	const liveByKey = new Map<string, WorkerWatchEntry>();
	try {
		const watched = watchWorkers({
			workersDir,
			dispatch: parsed.data,
			now,
			idleLimitMinutes,
		});
		for (const entry of watched.workers) {
			liveByKey.set(entry.key, entry);
		}
	} catch (error) {
		warnings.push(
			`could not watch workers for ${runId}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	return parsed.data.workers.map((worker): SessionWorkerView => {
		const watched = liveByKey.get(worker.key);
		if (watched) {
			return {
				key: worker.key,
				state: watched.state,
				status: watched.status ?? null,
				dispatchedAt: worker.dispatchedAt,
				finishedAt: worker.finishedAt ?? null,
				lastActivity: watched.lastActivity,
				idleMinutes: watched.idleMinutes,
				journal: watched.journal,
			};
		}
		const journalPath = join(workersDir, `${worker.key}.md`);
		const hasJournal = existsSync(journalPath);
		const status = hasJournal
			? journalStatus(readFileSync(journalPath, "utf8"), worker.key)
			: null;
		return {
			key: worker.key,
			state: "finished",
			status,
			dispatchedAt: worker.dispatchedAt,
			finishedAt: worker.finishedAt ?? null,
			lastActivity: worker.finishedAt ?? null,
			idleMinutes: null,
			journal: hasJournal,
		};
	});
}

function summarizeByStage(
	dispatches: readonly SessionDispatchView[],
	skipped: readonly SkippedSubagentView[],
): StageSessionSummary[] {
	const stageSet = new Set<SdlcStage>();
	for (const d of dispatches) stageSet.add(d.stage);
	for (const s of skipped) stageSet.add(s.stage);
	const orderedStages = SDLC_STAGES.filter((stage) => stageSet.has(stage));
	return orderedStages.map((stage) => {
		const mine = dispatches.filter((d) => d.stage === stage);
		const mySkips = skipped.filter((s) => s.stage === stage);
		const modelCounts = new Map<
			string,
			{ count: number; tier: ModelTier | null }
		>();
		const subagentCounts = new Map<string, number>();
		for (const item of mine) {
			const prev = modelCounts.get(item.model);
			modelCounts.set(item.model, {
				count: (prev?.count ?? 0) + 1,
				tier: prev?.tier ?? item.tier,
			});
			subagentCounts.set(
				item.subagent,
				(subagentCounts.get(item.subagent) ?? 0) + 1,
			);
		}
		const cost = sumCost(mine);
		return {
			stage,
			spawned: mine.length,
			running: mine.filter((d) => d.status === "running").length,
			completed: mine.filter((d) => d.status === "completed").length,
			failed: mine.filter((d) => d.status === "failed").length,
			stopped: mine.filter((d) => d.status === "stopped").length,
			skipped: mySkips.length,
			models: [...modelCounts.entries()]
				.map(([model, info]) => ({
					model,
					count: info.count,
					tier: info.tier,
				}))
				.sort((a, b) => b.count - a.count || a.model.localeCompare(b.model)),
			subagents: [...subagentCounts.entries()]
				.map(([subagent, count]) => ({ subagent, count }))
				.sort(
					(a, b) => b.count - a.count || a.subagent.localeCompare(b.subagent),
				),
			tokens: sumTokens(mine),
			chars: sumChars(mine),
			costUsd: cost.costUsd,
			costMeasuredCount: cost.measuredCount,
			wallTimeMs: sumWallTime(mine),
		};
	});
}

function summarizeByModel(
	dispatches: readonly SessionDispatchView[],
): ModelSessionSummary[] {
	const groups = new Map<string, SessionDispatchView[]>();
	for (const d of dispatches) {
		const list = groups.get(d.model) ?? [];
		list.push(d);
		groups.set(d.model, list);
	}
	return [...groups.entries()]
		.map(([model, items]) => {
			const tiers = [
				...new Set(
					items
						.map((item) => item.tier)
						.filter((tier): tier is ModelTier => tier !== null),
				),
			];
			const stages = SDLC_STAGES.filter((stage) =>
				items.some((item) => item.stage === stage),
			);
			const cost = sumCost(items);
			return {
				model,
				tiers,
				stages,
				spawned: items.length,
				tokens: sumTokens(items),
				chars: sumChars(items),
				costUsd: cost.costUsd,
				costMeasuredCount: cost.measuredCount,
				wallTimeMs: sumWallTime(items),
			};
		})
		.sort((a, b) => b.spawned - a.spawned || a.model.localeCompare(b.model));
}

function summarizeBySubagent(
	dispatches: readonly SessionDispatchView[],
): SubagentSessionSummary[] {
	const groups = new Map<string, SessionDispatchView[]>();
	for (const d of dispatches) {
		const list = groups.get(d.subagent) ?? [];
		list.push(d);
		groups.set(d.subagent, list);
	}
	return [...groups.entries()]
		.map(([subagent, items]) => {
			const stages = SDLC_STAGES.filter((stage) =>
				items.some((item) => item.stage === stage),
			);
			const models = [...new Set(items.map((item) => item.model))].sort();
			const cost = sumCost(items);
			return {
				subagent,
				stages,
				models,
				spawned: items.length,
				tokens: sumTokens(items),
				costUsd: cost.costUsd,
				wallTimeMs: sumWallTime(items),
			};
		})
		.sort(
			(a, b) => b.spawned - a.spawned || a.subagent.localeCompare(b.subagent),
		);
}

function computeTotals(
	dispatches: readonly SessionDispatchView[],
	skipped: readonly SkippedSubagentView[],
): RunSessionReport["totals"] {
	const cost = sumCost(dispatches);
	return {
		spawned: dispatches.length,
		running: dispatches.filter((d) => d.status === "running").length,
		completed: dispatches.filter((d) => d.status === "completed").length,
		failed: dispatches.filter((d) => d.status === "failed").length,
		stopped: dispatches.filter((d) => d.status === "stopped").length,
		skipped: skipped.length,
		tokens: sumTokens(dispatches),
		chars: sumChars(dispatches),
		costUsd: cost.costUsd,
		costMeasuredCount: cost.measuredCount,
		wallTimeMs: sumWallTime(dispatches),
	};
}

function runIdFromRoutingDir(name: string): boolean {
	return name !== "corpus" && SAFE_PATH_SEGMENT.test(name);
}

export async function inspectSessions(options: {
	repoRoot: string;
	target?: string;
	stage?: SdlcStage;
	includeAll?: boolean;
	env?: Record<string, string | undefined>;
	now?: Date;
}): Promise<SessionsReport> {
	const env = options.env ?? process.env;
	const repoRoot = resolve(options.repoRoot);
	const stateRoot = resolveStateRoot(env, repoRoot);
	const runsDir = join(stateRoot, "runs");
	const workersRoot = join(stateRoot, "workers");
	const routingRoot = join(repoRoot, ".delivery", "routing");
	const now = options.now ?? new Date();
	const idleLimitMinutes = (() => {
		try {
			return loadConfig(env).workerIdleMinutes;
		} catch {
			return 20;
		}
	})();
	const warnings: string[] = [];

	const discoveredRunIds = new Set<string>();
	const ledgerFiles = new Map<string, string>();
	if (existsSync(runsDir)) {
		for (const entry of readdirSync(runsDir).sort()) {
			const full = join(runsDir, entry);
			let stat: ReturnType<typeof statSync>;
			try {
				stat = statSync(full);
			} catch {
				continue;
			}
			if (stat.isFile()) {
				if (entry.endsWith(".md") && !entry.endsWith("-postmortem.md")) {
					const runId = basename(entry, ".md");
					if (SAFE_PATH_SEGMENT.test(runId)) {
						discoveredRunIds.add(runId);
						ledgerFiles.set(runId, full);
					}
				} else if (entry.endsWith(".spend.json")) {
					const runId = entry.slice(0, -".spend.json".length);
					if (SAFE_PATH_SEGMENT.test(runId)) {
						discoveredRunIds.add(runId);
					}
				}
			} else if (stat.isDirectory()) {
				if (
					SAFE_PATH_SEGMENT.test(entry) &&
					existsSync(join(full, "sessions"))
				) {
					discoveredRunIds.add(entry);
				}
			}
		}
	}
	for (const workerRunId of listDirs(workersRoot)) {
		if (SAFE_PATH_SEGMENT.test(workerRunId)) {
			discoveredRunIds.add(workerRunId);
		}
	}

	const allRoutingDirs = new Set(
		listDirs(routingRoot).filter(runIdFromRoutingDir),
	);
	const claimedRoutingDirs = new Set<string>();

	const routingCache = new Map<
		string,
		{ observations: RoutingObservation[]; skips: SkippedDispatch[] }
	>();
	async function readRoutingDir(dirName: string) {
		const cached = routingCache.get(dirName);
		if (cached) return cached;
		let observations: RoutingObservation[] = [];
		let skips: SkippedDispatch[] = [];
		try {
			observations = await loadRunObservations(routingRoot, dirName);
		} catch (error) {
			warnings.push(
				`could not read routing observations for ${dirName}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		try {
			skips = await loadRunSkips(routingRoot, dirName);
		} catch (error) {
			warnings.push(
				`could not read skipped dispatches for ${dirName}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		const value = { observations, skips };
		routingCache.set(dirName, value);
		return value;
	}

	async function buildRunReport(
		runId: string,
		isStandaloneRouting: boolean,
	): Promise<RunSessionReport | null> {
		const ledgerPath = ledgerFiles.get(runId);
		let parsedLedger: ReturnType<typeof parseLedger> | null = null;
		if (ledgerPath) {
			try {
				parsedLedger = parseLedger(readFileSync(ledgerPath, "utf8"));
			} catch (error) {
				warnings.push(
					`could not read ledger for ${runId}: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}

		const { records: directRecords, warnings: sessionWarnings } =
			isStandaloneRouting
				? { records: [], warnings: [] }
				: await loadRunSessionDispatches(stateRoot, runId);
		warnings.push(...sessionWarnings);

		const workers = isStandaloneRouting
			? []
			: loadWorkers(stateRoot, runId, now, idleLimitMinutes, warnings);

		let spendSummary: RunSpendSummary | null = null;
		if (!isStandaloneRouting) {
			try {
				const spendRecord = await readSpend(stateRoot, runId);
				if (spendRecord) {
					spendSummary = {
						spent: spendRecord.spent,
						ceiling: spendRecord.approvedCeiling,
						unit: spendRecord.unit,
						source: spendRecord.source,
						dispatchesByTier: {
							standard: spendRecord.dispatchesByTier.standard ?? 0,
							frontier: spendRecord.dispatchesByTier.frontier ?? 0,
							lens: spendRecord.dispatchesByTier.lens ?? 0,
						},
						unmeasuredDispatches: spendUnmeasuredDispatches(spendRecord),
						entryCount: spendRecord.entries.length,
					};
				}
			} catch (error) {
				warnings.push(
					`could not read spend record for ${runId}: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}

		const routingCandidates = new Map<string, string | null>();
		if (allRoutingDirs.has(runId)) {
			routingCandidates.set(
				runId,
				WORK_ITEM_KEY_PATTERN.test(runId) ? runId : null,
			);
		}
		for (const id of parsedLedger?.ids ?? []) {
			if (allRoutingDirs.has(id)) {
				routingCandidates.set(id, WORK_ITEM_KEY_PATTERN.test(id) ? id : null);
			}
		}
		for (const keyRow of parsedLedger?.keys ?? []) {
			if (allRoutingDirs.has(keyRow.key)) {
				routingCandidates.set(keyRow.key, keyRow.key);
			}
			const change = changeFor(repoRoot, keyRow.key);
			if (change && allRoutingDirs.has(change)) {
				routingCandidates.set(change, keyRow.key);
			}
			if (keyRow.mr) {
				for (const mrRun of [`review-mr-${keyRow.mr}`, `mr-${keyRow.mr}`]) {
					if (allRoutingDirs.has(mrRun)) {
						routingCandidates.set(mrRun, keyRow.key);
					}
				}
			}
		}
		for (const dirName of routingCandidates.keys()) {
			claimedRoutingDirs.add(dirName);
		}

		const dispatches: SessionDispatchView[] = directRecords.map((rec) => ({
			id: rec.id,
			origin: "session-log",
			runId: rec.runId,
			stage: rec.stage,
			subagent: rec.subagent,
			model: rec.model,
			tier: rec.tier ?? null,
			key: rec.key ?? null,
			host: rec.host ?? null,
			sessionId: rec.sessionId ?? null,
			status: rec.status,
			startedAt: rec.startedAt,
			endedAt: rec.endedAt ?? null,
			wallTimeMs: rec.wallTimeMs ?? rec.usage?.wallTimeMs ?? null,
			usage: rec.usage ?? null,
			taskId: rec.taskId ?? null,
			note: rec.note ?? null,
		}));

		const byTaskId = new Map<string, SessionDispatchView>();
		for (const item of dispatches) {
			if (item.taskId) byTaskId.set(item.taskId, item);
		}

		const skipped: SkippedSubagentView[] = [];
		const seenSkips = new Set<string>();
		for (const [dirName, inferredKey] of routingCandidates.entries()) {
			const { observations, skips } = await readRoutingDir(dirName);
			for (const obs of observations) {
				const existing = byTaskId.get(obs.profile.taskId);
				if (existing) {
					if (!hasTokens(existing.usage) && hasTokens(obs.context.usage)) {
						existing.usage = normalizeSessionUsage(obs.context.usage);
					}
					if (
						existing.wallTimeMs === null &&
						obs.context.usage.wallTimeMs !== undefined
					) {
						existing.wallTimeMs = obs.context.usage.wallTimeMs;
					}
					if (existing.tier === null) {
						existing.tier = obs.currentTier;
					}
					if (!existing.routing) {
						existing.routing = routingMetadataOf(obs);
					}
					continue;
				}
				dispatches.push(mapObservationToDispatch(obs, inferredKey));
			}
			for (const skip of skips) {
				const skipKey = `${skip.runId}:${skip.skipId}`;
				if (seenSkips.has(skipKey)) continue;
				seenSkips.add(skipKey);
				skipped.push({
					skipId: skip.skipId,
					runId: skip.runId,
					stage: SKIPPED_WORKER_STAGE[skip.worker],
					worker: skip.worker,
					reason: skip.reason,
					recordedAt: skip.recordedAt,
				});
			}
		}

		const hasLoggedReviewLens = new Set<string>();
		for (const item of dispatches) {
			if (item.stage === "review" && item.subagent === "review-lens") {
				hasLoggedReviewLens.add(item.key ?? "*");
			}
		}
		for (const keyRow of parsedLedger?.keys ?? []) {
			if (!keyRow.mr) continue;
			if (hasLoggedReviewLens.has(keyRow.key) || hasLoggedReviewLens.has("*")) {
				continue;
			}
			dispatches.push(
				...parseReviewLensDispatches(repoRoot, runId, keyRow.mr, keyRow.key),
			);
		}

		const hasAnyData =
			parsedLedger !== null ||
			dispatches.length > 0 ||
			skipped.length > 0 ||
			workers.length > 0 ||
			spendSummary !== null;
		if (!hasAnyData) return null;

		const ids = parsedLedger?.ids.length ? parsedLedger.ids : [runId];
		const keys = parsedLedger?.keys ?? [];
		const hasOpenKey = keys.some((row) => !DONE_KEY_STATUS.test(row.status));
		const hasRunningDispatch = dispatches.some((d) => d.status === "running");
		const hasActiveWorker = workers.some(
			(w) => w.state === "active" || w.state === "idle",
		);
		const active =
			hasRunningDispatch ||
			hasActiveWorker ||
			hasOpenKey ||
			(parsedLedger === null &&
				(dispatches.length > 0 || spendSummary !== null));

		const level =
			readContractLevel(stateRoot, runId) ??
			parsedLedger?.levelFromDecisions ??
			null;

		return {
			runId,
			title: parsedLedger?.title ?? null,
			ids,
			created: parsedLedger?.created ?? null,
			level,
			active,
			filterKey: null,
			keys,
			workers,
			dispatches,
			skipped,
			verdicts: parsedLedger?.verdicts ?? [],
			spend: spendSummary,
			byStage: [],
			byModel: [],
			bySubagent: [],
			totals: computeTotals(dispatches, skipped),
		};
	}

	const allRuns: RunSessionReport[] = [];
	for (const runId of [...discoveredRunIds].sort()) {
		const built = await buildRunReport(runId, false);
		if (built) allRuns.push(built);
	}
	for (const dirName of [...allRoutingDirs].sort()) {
		if (claimedRoutingDirs.has(dirName)) continue;
		const built = await buildRunReport(dirName, true);
		if (built) allRuns.push(built);
	}

	let selectedRuns = allRuns;
	let scope: SessionsReport["scope"] = options.includeAll ? "all" : "active";
	let hiddenCompletedRuns = 0;

	if (options.target) {
		scope = "target";
		const target = options.target.trim();
		selectedRuns = allRuns
			.filter((run) => {
				if (run.runId === target) return true;
				if (run.ids.includes(target)) return true;
				if (run.keys.some((k) => k.key === target)) return true;
				if (run.workers.some((w) => w.key === target)) return true;
				if (run.dispatches.some((d) => d.key === target || d.runId === target))
					return true;
				if (run.skipped.some((s) => s.runId === target)) return true;
				return false;
			})
			.map((run) => {
				const narrowToKey =
					target !== run.runId &&
					WORK_ITEM_KEY_PATTERN.test(target) &&
					run.keys.length > 1;
				if (!narrowToKey) return run;
				const keyRow = run.keys.find((k) => k.key === target);
				const change = changeFor(repoRoot, target);
				const matchingRunIds = new Set<string>([
					target,
					...(change ? [change] : []),
					...(keyRow?.mr ? [`review-mr-${keyRow.mr}`, `mr-${keyRow.mr}`] : []),
				]);
				const dispatches = run.dispatches.filter(
					(d) => d.key === target || matchingRunIds.has(d.runId),
				);
				const skipped = run.skipped.filter((s) => matchingRunIds.has(s.runId));
				const workers = run.workers.filter((w) => w.key === target);
				const keys = run.keys.filter((k) => k.key === target);
				return {
					...run,
					filterKey: target,
					keys,
					workers,
					dispatches,
					skipped,
				};
			});
	} else if (!options.includeAll) {
		const activeRuns = allRuns.filter((run) => run.active);
		if (activeRuns.length > 0) {
			hiddenCompletedRuns = allRuns.length - activeRuns.length;
			selectedRuns = activeRuns;
		} else {
			selectedRuns = allRuns;
		}
	}

	const stageFilter = options.stage ?? null;
	const finalizedRuns = selectedRuns.map((run) => {
		const dispatches = stageFilter
			? run.dispatches.filter((d) => d.stage === stageFilter)
			: run.dispatches;
		const skipped = stageFilter
			? run.skipped.filter((s) => s.stage === stageFilter)
			: run.skipped;
		return {
			...run,
			dispatches,
			skipped,
			byStage: summarizeByStage(dispatches, skipped),
			byModel: summarizeByModel(dispatches),
			bySubagent: summarizeBySubagent(dispatches),
			totals: computeTotals(dispatches, skipped),
		};
	});

	finalizedRuns.sort((a, b) => {
		if (a.active !== b.active) return a.active ? -1 : 1;
		return a.runId.localeCompare(b.runId);
	});

	const allDispatches = finalizedRuns.flatMap((r) => r.dispatches);
	const allSkipped = finalizedRuns.flatMap((r) => r.skipped);
	const allWorkers = finalizedRuns.flatMap((r) => r.workers);
	const grandTotals = computeTotals(allDispatches, allSkipped);

	return {
		repoRoot,
		stateRoot,
		scope,
		target: options.target?.trim() ?? null,
		stageFilter,
		hiddenCompletedRuns,
		runs: finalizedRuns,
		totals: {
			runs: finalizedRuns.length,
			activeRuns: finalizedRuns.filter((r) => r.active).length,
			workersActive: allWorkers.filter((w) => w.state === "active").length,
			workersIdle: allWorkers.filter((w) => w.state === "idle").length,
			workersFinished: allWorkers.filter((w) => w.state === "finished").length,
			...grandTotals,
		},
		warnings,
	};
}

export function fmtInt(value: number): string {
	return value.toLocaleString("en-GB");
}

export function fmtDuration(ms: number | null): string | null {
	if (ms === null) return null;
	if (ms < 1000) return `${ms}ms`;
	const totalSeconds = ms / 1000;
	if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = Math.round(totalSeconds % 60);
	return `${minutes}m ${seconds}s`;
}

export function fmtCost(costUsd: number | null): string | null {
	if (costUsd === null) return null;
	return `$${costUsd.toFixed(costUsd < 0.01 && costUsd > 0 ? 4 : 2)}`;
}

export function fmtTokens(tokens: TokenTotals, totalCount: number): string {
	if (tokens.measuredCount === 0) {
		return totalCount === 0
			? "none"
			: `not measured (0/${totalCount} measured)`;
	}
	const parts: string[] = [];
	if (tokens.input !== null) parts.push(`${fmtInt(tokens.input)} in`);
	if (tokens.output !== null) parts.push(`${fmtInt(tokens.output)} out`);
	const extras: string[] = [];
	if (tokens.cachedInput !== null && tokens.cachedInput > 0) {
		extras.push(`${fmtInt(tokens.cachedInput)} cached`);
	}
	if (tokens.reasoning !== null && tokens.reasoning > 0) {
		extras.push(`${fmtInt(tokens.reasoning)} reasoning`);
	}
	const detail =
		tokens.total !== null ? `${fmtInt(tokens.total)} total` : "partial";
	const ratio = `${tokens.measuredCount}/${totalCount} measured`;
	const extraText = extras.length > 0 ? `, ${extras.join(", ")}` : "";
	return `${parts.join(" / ")} (${detail}${extraText}; ${ratio})`;
}

function fmtSingleDispatchTokens(dispatch: SessionDispatchView): string {
	const u = dispatch.usage;
	if (!hasTokens(u)) {
		if (
			u &&
			u.source === "characters" &&
			(u.inputChars !== undefined || u.outputChars !== undefined)
		) {
			const cParts: string[] = [];
			if (u.inputChars !== undefined)
				cParts.push(`${fmtInt(u.inputChars)} in chars`);
			if (u.outputChars !== undefined)
				cParts.push(`${fmtInt(u.outputChars)} out chars`);
			return `not measured (${cParts.join(" / ")})`;
		}
		return "not measured";
	}
	const parts: string[] = [];
	if (u?.inputTokens !== undefined) parts.push(`${fmtInt(u.inputTokens)} in`);
	if (u?.outputTokens !== undefined)
		parts.push(`${fmtInt(u.outputTokens)} out`);
	const total =
		u?.totalTokens ?? (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0);
	if (parts.length === 0) return `${fmtInt(total)} total`;
	return `${parts.join(" / ")} (${fmtInt(total)} total)`;
}

export function plural(count: number, word: string): string {
	return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function formatSessionsReport(report: SessionsReport): string {
	const lines: string[] = [];
	const scopeLabel =
		report.target !== null
			? `target ${report.target}`
			: report.scope === "all"
				? `${plural(report.runs.length, "run")}`
				: report.totals.activeRuns > 0
					? `${plural(report.totals.activeRuns, "active run")}`
					: `${plural(report.runs.length, "recorded run")}, 0 active`;
	const stageLabel = report.stageFilter ? `, stage: ${report.stageFilter}` : "";
	lines.push(`Delivery sessions (${scopeLabel}${stageLabel})`);

	if (report.runs.length === 0) {
		lines.push("");
		lines.push(
			report.target
				? `No delivery sessions or runs matched '${report.target}'.`
				: "No delivery sessions or runs found under .delivery/.",
		);
		if (report.warnings.length > 0) {
			lines.push("");
			lines.push("Warnings:");
			for (const warning of report.warnings) {
				lines.push(`  - ${warning}`);
			}
		}
		return sanitizeHumanText(lines.join("\n"));
	}

	for (const run of report.runs) {
		lines.push("");
		const meta: string[] = [run.active ? "active" : "completed"];
		if (run.level) meta.push(`level: ${run.level}`);
		if (run.created) meta.push(`created: ${run.created}`);
		if (run.filterKey) meta.push(`filtered to ${run.filterKey}`);
		const title = run.title ? ` - ${run.title}` : "";
		lines.push(`Run: ${run.runId}${title} (${meta.join(", ")})`);

		if (run.keys.length > 0) {
			const keySummary = run.keys
				.map((k) => `${k.key} ${k.status || "[unknown]"}`)
				.join(", ");
			lines.push(`Keys (${run.keys.length}): ${keySummary}`);
		}

		if (run.workers.length > 0) {
			const workerSummary = run.workers
				.map((w) => {
					const status = w.status ? ` ${w.status}` : "";
					const idle =
						w.state !== "finished" && w.idleMinutes !== null
							? `, idle ${w.idleMinutes}m`
							: "";
					return `${w.key} (${w.state}${status}${idle})`;
				})
				.join(", ");
			lines.push(`Workers (${run.workers.length}): ${workerSummary}`);
		}

		if (run.spend) {
			const tiers = Object.entries(run.spend.dispatchesByTier)
				.filter(([, count]) => count > 0)
				.map(([tier, count]) => `${tier}: ${count}`)
				.join(", ");
			const tierText = tiers ? `; ${tiers}` : "";
			const unmeasuredText =
				run.spend.unmeasuredDispatches > 0
					? `; ${run.spend.unmeasuredDispatches} unmeasured`
					: "";
			lines.push(
				`Spend: ${run.spend.spent} of ${run.spend.ceiling} ${run.spend.unit} (${run.spend.source}${tierText}${unmeasuredText})`,
			);
		}

		if (run.byStage.length > 0) {
			lines.push("By SDLC stage:");
			for (const stage of run.byStage) {
				const statusParts: string[] = [];
				if (stage.running > 0) statusParts.push(`${stage.running} running`);
				if (stage.completed > 0)
					statusParts.push(`${stage.completed} completed`);
				if (stage.failed > 0) statusParts.push(`${stage.failed} failed`);
				if (stage.stopped > 0) statusParts.push(`${stage.stopped} stopped`);
				const statusText =
					statusParts.length > 0 ? ` (${statusParts.join(", ")})` : "";
				const skipText = stage.skipped > 0 ? `, ${stage.skipped} avoided` : "";
				const modelsText =
					stage.models.length > 0
						? ` | models: ${stage.models.map((m) => `${m.model} (${m.count})`).join(", ")}`
						: "";
				const tokensText =
					stage.spawned > 0
						? ` | tokens: ${fmtTokens(stage.tokens, stage.spawned)}`
						: "";
				const costText = fmtCost(stage.costUsd);
				const timeText = fmtDuration(stage.wallTimeMs);
				const tail = [
					costText ? `cost: ${costText}` : null,
					timeText ? `time: ${timeText}` : null,
				]
					.filter((item): item is string => item !== null)
					.join(" | ");
				lines.push(
					`  ${stage.stage.padEnd(10)} ${stage.spawned} spawned${statusText}${skipText}${modelsText}${tokensText}${tail ? ` | ${tail}` : ""}`,
				);
			}
		} else {
			lines.push("By SDLC stage: no subagent dispatches recorded yet.");
		}

		if (run.byModel.length > 0) {
			lines.push("By model:");
			for (const item of run.byModel) {
				const costText = fmtCost(item.costUsd);
				const timeText = fmtDuration(item.wallTimeMs);
				const tail = [
					costText ? `cost: ${costText}` : null,
					timeText ? `time: ${timeText}` : null,
				]
					.filter((part): part is string => part !== null)
					.join(" | ");
				lines.push(
					`  ${item.model}: ${plural(item.spawned, "dispatch")} (${item.stages.join(", ")}) | tokens: ${fmtTokens(item.tokens, item.spawned)}${tail ? ` | ${tail}` : ""}`,
				);
			}
		}

		if (run.dispatches.length > 0) {
			lines.push(`Subagents spawned (${run.dispatches.length}):`);
			for (const d of run.dispatches) {
				const keyLabel = d.key ? ` (${d.key})` : "";
				const tierLabel = d.tier ? ` (${d.tier})` : "";
				const noteLabel = d.note ? ` [${d.note}]` : "";
				const costText = fmtCost(d.usage?.costUsd ?? null);
				const timeText = fmtDuration(d.wallTimeMs);
				const tail = [
					`tokens: ${fmtSingleDispatchTokens(d)}`,
					costText ? `cost: ${costText}` : null,
					timeText ? `time: ${timeText}` : null,
				]
					.filter((part): part is string => part !== null)
					.join(" | ");
				lines.push(
					`  [${d.status}] ${d.stage} / ${d.subagent}${keyLabel}${noteLabel} | model: ${d.model}${tierLabel} | ${tail}`,
				);
			}
		}

		if (run.skipped.length > 0) {
			lines.push(`Workers avoided (${run.skipped.length}):`);
			for (const s of run.skipped) {
				lines.push(`  ${s.stage} / ${s.worker}: ${s.reason}`);
			}
		}
	}

	lines.push("");
	const totalStatusParts: string[] = [];
	if (report.totals.running > 0)
		totalStatusParts.push(`${report.totals.running} running`);
	if (report.totals.completed > 0)
		totalStatusParts.push(`${report.totals.completed} completed`);
	if (report.totals.failed > 0)
		totalStatusParts.push(`${report.totals.failed} failed`);
	if (report.totals.stopped > 0)
		totalStatusParts.push(`${report.totals.stopped} stopped`);
	const totalStatus =
		totalStatusParts.length > 0 ? ` (${totalStatusParts.join(", ")})` : "";
	const totalCost = fmtCost(report.totals.costUsd);
	const totalTime = fmtDuration(report.totals.wallTimeMs);
	const totalTail = [
		totalCost ? `cost: ${totalCost}` : null,
		totalTime ? `time: ${totalTime}` : null,
	]
		.filter((part): part is string => part !== null)
		.join(" | ");
	lines.push(
		`Totals: ${report.totals.spawned} spawned${totalStatus}, ${report.totals.skipped} avoided | tokens: ${fmtTokens(report.totals.tokens, report.totals.spawned)}${totalTail ? ` | ${totalTail}` : ""}`,
	);
	if (report.totals.tokens.unmeasuredCount > 0) {
		lines.push(
			`Note: ${plural(report.totals.tokens.unmeasuredCount, "dispatch")} have no host token counts. Unmeasured dispatches are never estimated.`,
		);
	}
	if (report.hiddenCompletedRuns > 0) {
		lines.push(
			`Note: ${plural(report.hiddenCompletedRuns, "completed run")} hidden. Pass --all (or /delivery sessions all) to include them.`,
		);
	}
	if (report.warnings.length > 0) {
		lines.push("");
		lines.push("Warnings:");
		for (const warning of report.warnings) {
			lines.push(`  - ${warning}`);
		}
	}
	return sanitizeHumanText(lines.join("\n"));
}
