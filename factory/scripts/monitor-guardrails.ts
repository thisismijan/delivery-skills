import { randomUUID } from "node:crypto";
import {
	lstat,
	mkdir,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { CostSummary, SessionCostTelemetry } from "./monitor-cost";
import { type AgentSession, sanitizeMessage } from "./monitor-types";

export const GuardrailsConfig = z
	.object({
		enabled: z.boolean(),
		maxStalledMinutes: z.number().int().min(1).max(1440),
		autoStopSpinning: z.boolean(),
		monthlyUsdAlertThreshold: z.number().nonnegative().max(1_000_000),
		maxActiveCap: z.number().int().min(1).max(500),
	})
	.strict();
export type GuardrailsConfig = z.infer<typeof GuardrailsConfig>;

export const DEFAULT_GUARDRAILS_CONFIG: Readonly<GuardrailsConfig> = {
	enabled: false,
	maxStalledMinutes: 15,
	autoStopSpinning: false,
	monthlyUsdAlertThreshold: 100,
	maxActiveCap: 10,
};

export const GuardrailAlertKind = z.enum([
	"monthly_usd_threshold",
	"max_active_cap",
	"spinning_session",
	"stalled_session",
	"config_error",
]);
export type GuardrailAlertKind = z.infer<typeof GuardrailAlertKind>;

export const GuardrailAlert = z.object({
	kind: GuardrailAlertKind,
	severity: z.enum(["warning", "critical"]),
	sessionId: z.string().optional(),
	message: z.string(),
});
export type GuardrailAlert = z.infer<typeof GuardrailAlert>;

export const GuardrailAction = z.object({
	sessionId: z.string(),
	action: z.enum(["stopped", "skipped", "failed"]),
	reason: z.string(),
});
export type GuardrailAction = z.infer<typeof GuardrailAction>;

export interface GuardrailEvaluation {
	enabled: boolean;
	alerts: GuardrailAlert[];
	actions: GuardrailAction[];
}

export interface GuardrailStopResult {
	ok: boolean;
	status: "stopped" | "skipped" | "failed";
	message: string;
}

export interface GuardrailEnforcerOptions {
	/** Per-session cooldown between auto-stop attempts in ms. */
	cooldownMs?: number;
	/** Maximum auto-stop attempts per session before backing off. */
	maxAttempts?: number;
	/** How long recent actions are surfaced to read-only polls in ms. */
	actionRetentionMs?: number;
}

export interface GuardrailEnforcer {
	enforce(input: {
		config: GuardrailsConfig;
		sessions: readonly AgentSession[];
		costSummary: CostSummary;
		sessionCosts: Readonly<Record<string, SessionCostTelemetry>>;
		stopSession: (session: AgentSession) => Promise<GuardrailStopResult>;
		monitorSessionIds?: ReadonlySet<string>;
		now: Date;
	}): Promise<GuardrailEvaluation>;
	recentActions(now: Date): GuardrailAction[];
}

export function guardrailsConfigPath(stateRoot: string): string {
	return join(stateRoot, "monitor-guardrails.json");
}

async function assertNotSymlink(
	targetPath: string,
	label: string,
	allowMissing: boolean,
): Promise<void> {
	try {
		const st = await lstat(targetPath);
		if (st.isSymbolicLink()) {
			throw new Error(`Guardrails ${label} must not be a symlink`);
		}
	} catch (error) {
		if (
			allowMissing &&
			error instanceof Error &&
			"code" in error &&
			error.code === "ENOENT"
		) {
			return;
		}
		throw error;
	}
}

export async function loadGuardrailsConfig(
	filePath: string,
): Promise<GuardrailsConfig> {
	await assertNotSymlink(dirname(filePath), "directory", true);
	await assertNotSymlink(filePath, "config file", true);
	try {
		const raw = JSON.parse(await readFile(filePath, "utf8"));
		return GuardrailsConfig.parse(raw);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			return { ...DEFAULT_GUARDRAILS_CONFIG };
		}
		throw error;
	}
}

export async function saveGuardrailsConfig(
	filePath: string,
	config: GuardrailsConfig,
): Promise<GuardrailsConfig> {
	const parsed = GuardrailsConfig.parse(config);
	const parent = dirname(filePath);
	await assertNotSymlink(parent, "directory", true);
	await mkdir(parent, { recursive: true });
	await assertNotSymlink(parent, "directory", false);
	await assertNotSymlink(filePath, "config file", true);
	const temp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
	try {
		await writeFile(temp, `${JSON.stringify(parsed, null, 2)}\n`, {
			mode: 0o600,
			flag: "wx",
		});
		await assertNotSymlink(filePath, "config file", true);
		await rename(temp, filePath);
	} catch (error) {
		await rm(temp, { force: true }).catch(() => {});
		throw error;
	}
	return parsed;
}

function isMonitorSelfSession(
	session: AgentSession,
	monitorSessionIds?: ReadonlySet<string>,
): boolean {
	if (monitorSessionIds?.has(session.id)) return true;
	if (session.provider === "monitor") return true;
	if (session.id.startsWith("monitor:")) return true;
	return false;
}

export async function evaluateGuardrails(input: {
	config: GuardrailsConfig;
	sessions: readonly AgentSession[];
	costSummary: CostSummary;
	sessionCosts: Readonly<Record<string, SessionCostTelemetry>>;
	stopSession?: (session: AgentSession) => Promise<GuardrailStopResult>;
	monitorSessionIds?: ReadonlySet<string>;
}): Promise<GuardrailEvaluation> {
	const { config, sessions, costSummary, sessionCosts, stopSession } = input;
	if (!config.enabled) {
		return { enabled: false, alerts: [], actions: [] };
	}

	const alerts: GuardrailAlert[] = [];
	const actions: GuardrailAction[] = [];

	if (
		config.monthlyUsdAlertThreshold > 0 &&
		costSummary.monthlyUsd >= config.monthlyUsdAlertThreshold
	) {
		alerts.push({
			kind: "monthly_usd_threshold",
			severity: "warning",
			message: `Monthly spend $${costSummary.monthlyUsd.toFixed(2)} reached alert threshold $${config.monthlyUsdAlertThreshold.toFixed(2)}`,
		});
	}

	const activeSessions = sessions.filter((s) => s.status === "active");
	if (activeSessions.length > config.maxActiveCap) {
		alerts.push({
			kind: "max_active_cap",
			severity: "warning",
			message: `Active sessions (${activeSessions.length}) exceeded cap (${config.maxActiveCap})`,
		});
	}

	for (const session of activeSessions) {
		if (
			!session.capabilities.hasLiveActivity ||
			session.attention?.state === "needs_input"
		) {
			continue;
		}

		const cost = sessionCosts[session.id];
		const isSpinning = cost?.spinning === true;
		const stalledMinutes = cost?.stalledMinutes ?? 0;
		const isStalled = stalledMinutes >= config.maxStalledMinutes;

		if (!isSpinning && !isStalled) continue;

		const reason =
			isSpinning && cost?.spinningReason
				? cost.spinningReason
				: `Stalled for ${stalledMinutes}m (limit ${config.maxStalledMinutes}m)`;

		alerts.push({
			kind: isSpinning ? "spinning_session" : "stalled_session",
			severity: "critical",
			sessionId: session.id,
			message: `${session.id}: ${reason}`,
		});

		if (!config.autoStopSpinning || !stopSession) continue;

		if (isMonitorSelfSession(session, input.monitorSessionIds)) {
			actions.push({
				sessionId: session.id,
				action: "skipped",
				reason: "Monitor self-protection: cannot stop monitor",
			});
			continue;
		}

		if (!session.capabilities.canKill) {
			actions.push({
				sessionId: session.id,
				action: "skipped",
				reason: sanitizeMessage(
					session.capabilities.killReason ??
						"Read-only session cannot be auto-stopped",
				),
			});
			continue;
		}

		try {
			const res = await stopSession(session);
			actions.push({
				sessionId: session.id,
				action: res.status,
				reason: sanitizeMessage(res.message),
			});
		} catch (error) {
			actions.push({
				sessionId: session.id,
				action: "failed",
				reason: sanitizeMessage(
					error instanceof Error ? error.message : String(error),
				),
			});
		}
	}

	return { enabled: true, alerts, actions };
}

const DEFAULT_COOLDOWN_MS = 60_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_ACTION_RETENTION_MS = 300_000;
const ATTEMPT_STALE_MS = 3_600_000;

export function createGuardrailEnforcer(
	options: GuardrailEnforcerOptions = {},
): GuardrailEnforcer {
	const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
	const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
	const actionRetentionMs =
		options.actionRetentionMs ?? DEFAULT_ACTION_RETENTION_MS;

	const inFlight = new Set<string>();
	const attempts = new Map<
		string,
		{ lastAttemptAtMs: number; count: number }
	>();
	let lastBatch: { recordedAtMs: number; actions: GuardrailAction[] } | null =
		null;

	return {
		async enforce(input) {
			const nowMs = input.now.getTime();
			const currentIds = new Set(input.sessions.map((s) => s.id));
			const pruneThreshold = Math.max(cooldownMs * 2, ATTEMPT_STALE_MS);
			for (const [id, entry] of attempts) {
				if (
					!currentIds.has(id) &&
					!inFlight.has(id) &&
					nowMs - entry.lastAttemptAtMs > pruneThreshold
				) {
					attempts.delete(id);
				}
			}

			if (!input.config.enabled) {
				lastBatch = null;
				return { enabled: false, alerts: [], actions: [] };
			}

			const result = await evaluateGuardrails({
				config: input.config,
				sessions: input.sessions,
				costSummary: input.costSummary,
				sessionCosts: input.sessionCosts,
				...(input.monitorSessionIds === undefined
					? {}
					: { monitorSessionIds: input.monitorSessionIds }),
				stopSession: async (target) => {
					if (inFlight.has(target.id)) {
						return {
							ok: false,
							status: "skipped",
							message: "Stop already in flight",
						};
					}
					const prev = attempts.get(target.id);
					if (prev && prev.count >= maxAttempts) {
						return {
							ok: false,
							status: "skipped",
							message: `Auto-stop attempt limit (${maxAttempts}) reached`,
						};
					}
					if (prev && nowMs - prev.lastAttemptAtMs < cooldownMs) {
						return {
							ok: false,
							status: "skipped",
							message: "Auto-stop cooldown active",
						};
					}
					inFlight.add(target.id);
					attempts.set(target.id, {
						lastAttemptAtMs: nowMs,
						count: (prev?.count ?? 0) + 1,
					});
					try {
						return await input.stopSession(target);
					} finally {
						inFlight.delete(target.id);
					}
				},
			});

			if (result.actions.length > 0) {
				const hasOutcome = result.actions.some((a) => a.action !== "skipped");
				const prevHasOutcome =
					lastBatch !== null &&
					nowMs - lastBatch.recordedAtMs <= actionRetentionMs &&
					lastBatch.actions.some((a) => a.action !== "skipped");
				if (hasOutcome || !prevHasOutcome) {
					lastBatch = { recordedAtMs: nowMs, actions: result.actions };
				}
			}
			return result;
		},

		recentActions(now: Date): GuardrailAction[] {
			if (!lastBatch) return [];
			if (now.getTime() - lastBatch.recordedAtMs > actionRetentionMs) {
				return [];
			}
			return [...lastBatch.actions];
		},
	};
}
