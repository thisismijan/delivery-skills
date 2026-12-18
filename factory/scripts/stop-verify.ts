// Host-agnostic stop-verification hook runner for autonomous worker and remote
// sessions. Runs fast repository checks from .delivery/toolchain.json or
// scripts/check.sh, returning bounded 8 KiB failure feedback for up to three
// consecutive attempts across Claude, Codex, and Cursor hook protocols.

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
	access,
	lstat,
	mkdir,
	readFile,
	rename,
	unlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { ToolchainProfileSchema } from "./toolchain-profile";

export type StopProtocol = "claude" | "cursor" | "codex";

export const MAX_FEEDBACK_BYTES = 8192;
export const MAX_STOP_RETRIES = 3;
export const DEFAULT_CHECK_TIMEOUT_MS = 120_000;

export interface StopHookPayload {
	cwd?: string;
	workspace_roots?: string[];
	session_id?: string;
	conversation_id?: string;
	stop_hook_active?: boolean;
	loop_count?: number;
}

export interface VerificationCheck {
	name: string;
	argv: string[];
	cwd: string;
}

export interface CheckExecutionResult {
	ok: boolean;
	check: VerificationCheck;
	exitCode: number | null;
	timedOut: boolean;
	output: string;
}

export interface StopVerifyOptions {
	env?: Record<string, string | undefined>;
	cwd?: string;
	protocol?: StopProtocol;
	stateDir?: string;
	timeoutMs?: number;
}

export interface StopVerifyOutcome {
	action: "noop" | "pass" | "retry" | "exhausted";
	exitCode: number;
	stdout: string;
	stderr: string;
	attempt?: number;
	failingCheck?: string;
}

interface RetryState {
	attempts: number;
	lastCheck?: string;
	updatedAt: string;
}

export function parseStopProtocol(argv: string[]): StopProtocol {
	const at = argv.indexOf("--protocol");
	const value = at >= 0 ? argv[at + 1] : undefined;
	if (value === "cursor") return "cursor";
	if (value === "codex") return "codex";
	return "claude";
}

function isTruthyFlag(value: string | undefined): boolean {
	if (typeof value !== "string") return false;
	const normalized = value.trim().toLowerCase();
	return normalized === "1" || normalized === "true";
}

export function isStopVerificationActive(
	env: Record<string, string | undefined> = process.env,
): boolean {
	const journal = env.DELIVERY_WORKER_JOURNAL;
	if (typeof journal === "string" && journal.trim() !== "") return true;
	return (
		isTruthyFlag(env.DELIVERY_REMOTE_VERIFY) ||
		isTruthyFlag(env.CLAUDE_CODE_REMOTE) ||
		isTruthyFlag(env.CURSOR_CLOUD_AGENT) ||
		isTruthyFlag(env.CODEX_REMOTE)
	);
}

function sliceToUtf8Bytes(text: string, maxBytes: number): string {
	if (maxBytes <= 0 || text === "") return "";
	if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
	let out = "";
	let bytes = 0;
	for (const ch of text) {
		const chBytes = Buffer.byteLength(ch, "utf8");
		if (bytes + chBytes > maxBytes) break;
		out += ch;
		bytes += chBytes;
	}
	return out;
}

export function truncateUtf8Bytes(
	text: string,
	maxBytes = MAX_FEEDBACK_BYTES,
): string {
	if (maxBytes <= 0) return "";
	if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
	const longMarker = `\n...[truncated to ${maxBytes} bytes]`;
	const shortMarker = "\n...[truncated]";
	const marker =
		Buffer.byteLength(longMarker, "utf8") < maxBytes
			? longMarker
			: Buffer.byteLength(shortMarker, "utf8") < maxBytes
				? shortMarker
				: "";
	const budget = maxBytes - Buffer.byteLength(marker, "utf8");
	return `${sliceToUtf8Bytes(text, budget)}${marker}`;
}

function serializeBoundedJson(
	key: string,
	message: string,
	maxBytes = MAX_FEEDBACK_BYTES,
): string {
	const overhead = Buffer.byteLength(JSON.stringify({ [key]: "" }), "utf8");
	let budget = Math.max(0, maxBytes - overhead);
	let candidate = truncateUtf8Bytes(message, budget);
	let encoded = JSON.stringify({ [key]: candidate });
	while (Buffer.byteLength(encoded, "utf8") > maxBytes && budget > 0) {
		const excess = Buffer.byteLength(encoded, "utf8") - maxBytes;
		budget = Math.max(0, budget - Math.max(excess, 16));
		candidate = truncateUtf8Bytes(message, budget);
		encoded = JSON.stringify({ [key]: candidate });
	}
	return encoded;
}

export function parseStopPayload(raw: string): StopHookPayload {
	const trimmed = raw.trim();
	if (trimmed === "") return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		return {};
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return {};
	}
	const rec = parsed as Record<string, unknown>;
	const payload: StopHookPayload = {};
	if (typeof rec.cwd === "string" && rec.cwd.trim() !== "") {
		payload.cwd = rec.cwd.trim();
	}
	if (Array.isArray(rec.workspace_roots)) {
		const roots = rec.workspace_roots.filter(
			(item): item is string => typeof item === "string" && item.trim() !== "",
		);
		if (roots.length > 0) payload.workspace_roots = roots;
	}
	if (typeof rec.session_id === "string" && rec.session_id.trim() !== "") {
		payload.session_id = rec.session_id.trim();
	}
	if (
		typeof rec.conversation_id === "string" &&
		rec.conversation_id.trim() !== ""
	) {
		payload.conversation_id = rec.conversation_id.trim();
	}
	if (typeof rec.stop_hook_active === "boolean") {
		payload.stop_hook_active = rec.stop_hook_active;
	}
	if (
		typeof rec.loop_count === "number" &&
		Number.isInteger(rec.loop_count) &&
		rec.loop_count >= 0
	) {
		payload.loop_count = rec.loop_count;
	}
	return payload;
}

async function isRegularFile(path: string): Promise<boolean> {
	try {
		const info = await lstat(path);
		return !info.isSymbolicLink() && info.isFile();
	} catch {
		return false;
	}
}

async function isExecutableRegularFile(path: string): Promise<boolean> {
	if (!(await isRegularFile(path))) return false;
	try {
		await access(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

async function pathExists(path: string): Promise<boolean> {
	try {
		await lstat(path);
		return true;
	} catch {
		return false;
	}
}

export async function findRepoRoot(startCwd: string): Promise<string> {
	const initial = resolve(startCwd);
	let current = initial;
	while (true) {
		if (
			(await isRegularFile(join(current, ".delivery", "toolchain.json"))) ||
			(await isExecutableRegularFile(join(current, "scripts", "check.sh"))) ||
			(await pathExists(join(current, ".git")))
		) {
			return current;
		}
		const parent = dirname(current);
		if (parent === current) return initial;
		current = parent;
	}
}

function isValidArgv(argv: readonly string[]): boolean {
	if (argv.length === 0) return false;
	for (const part of argv) {
		if (typeof part !== "string" || part === "" || part.includes("\0")) {
			return false;
		}
	}
	return true;
}

function resolveCheckCwd(repoRoot: string, pkgCwd: string): string | null {
	const resolved =
		pkgCwd === "." ? resolve(repoRoot) : resolve(repoRoot, pkgCwd);
	const rel = relative(resolve(repoRoot), resolved);
	if (rel.startsWith("..") || isAbsolute(rel)) return null;
	return resolved;
}

export async function discoverVerificationChecks(repoRoot: string): Promise<
	| {
			ok: true;
			source: "toolchain" | "check-script" | "none";
			checks: VerificationCheck[];
	  }
	| { ok: false; error: string }
> {
	const absRoot = resolve(repoRoot);
	const toolchainPath = join(absRoot, ".delivery", "toolchain.json");
	if (await isRegularFile(toolchainPath)) {
		let rawJson: unknown;
		try {
			rawJson = JSON.parse(await readFile(toolchainPath, "utf8")) as unknown;
		} catch (error) {
			return {
				ok: false,
				error: `Invalid .delivery/toolchain.json: ${error instanceof Error ? error.message : String(error)}`,
			};
		}
		const parsed = ToolchainProfileSchema.safeParse(rawJson);
		if (!parsed.success) {
			return {
				ok: false,
				error: `Invalid .delivery/toolchain.json schema: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`,
			};
		}
		const profile = parsed.data;
		if (profile.detected) {
			const pkg = profile.primary ?? profile.packages[0];
			const checkCwd = resolveCheckCwd(absRoot, pkg?.cwd ?? ".");
			if (checkCwd === null) {
				return {
					ok: false,
					error: `Invalid .delivery/toolchain.json package cwd "${pkg?.cwd ?? "."}": escapes repository root`,
				};
			}
			const candidates: Array<{ name: string; argv?: string[] }> = [
				{ name: "lint", argv: profile.lintArgv ?? pkg?.lintArgv },
				{
					name: "typecheck",
					argv: profile.typecheckArgv ?? pkg?.typecheckArgv,
				},
				{ name: "test", argv: profile.testAllArgv ?? pkg?.testAllArgv },
			];
			const checks: VerificationCheck[] = [];
			for (const candidate of candidates) {
				if (!candidate.argv) continue;
				if (!isValidArgv(candidate.argv)) {
					return {
						ok: false,
						error: `Invalid argv for ${candidate.name} in .delivery/toolchain.json`,
					};
				}
				checks.push({
					name: candidate.name,
					argv: [...candidate.argv],
					cwd: checkCwd,
				});
			}
			if (checks.length > 0) {
				return { ok: true, source: "toolchain", checks };
			}
		}
	}

	const checkScript = join(absRoot, "scripts", "check.sh");
	if (await isExecutableRegularFile(checkScript)) {
		return {
			ok: true,
			source: "check-script",
			checks: [{ name: "scripts/check.sh", argv: [checkScript], cwd: absRoot }],
		};
	}

	return { ok: true, source: "none", checks: [] };
}

export function stateFilePath(
	repoRoot: string,
	sessionKey: string,
	stateDir?: string,
): string {
	const uid =
		typeof process.getuid === "function" ? String(process.getuid()) : "user";
	const dir = stateDir || join(tmpdir(), `delivery-stop-verify-${uid}`);
	const digest = createHash("sha256")
		.update(`${resolve(repoRoot)}\0${sessionKey}`)
		.digest("hex")
		.slice(0, 16);
	return join(dir, `${digest}.json`);
}

async function readRetryState(filePath: string): Promise<RetryState> {
	try {
		const parsed = JSON.parse(await readFile(filePath, "utf8")) as unknown;
		if (
			typeof parsed === "object" &&
			parsed !== null &&
			!Array.isArray(parsed)
		) {
			const rec = parsed as Record<string, unknown>;
			if (
				typeof rec.attempts === "number" &&
				Number.isInteger(rec.attempts) &&
				rec.attempts >= 0
			) {
				return {
					attempts: rec.attempts,
					lastCheck:
						typeof rec.lastCheck === "string" ? rec.lastCheck : undefined,
					updatedAt:
						typeof rec.updatedAt === "string"
							? rec.updatedAt
							: new Date().toISOString(),
				};
			}
		}
	} catch {
		// Missing or malformed state resets cleanly to zero prior attempts.
	}
	return { attempts: 0, updatedAt: new Date().toISOString() };
}

async function writeRetryState(
	filePath: string,
	state: RetryState,
): Promise<boolean> {
	try {
		await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
		const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
		await writeFile(tmpPath, `${JSON.stringify(state, null, 2)}\n`, {
			mode: 0o600,
		});
		await rename(tmpPath, filePath);
		return true;
	} catch {
		return false;
	}
}

async function clearRetryState(filePath: string): Promise<void> {
	try {
		await unlink(filePath);
	} catch {
		// Ignore ENOENT or already-cleared state.
	}
}

function resolveTimeoutMs(
	optionsTimeout: number | undefined,
	env: Record<string, string | undefined>,
): number {
	if (
		typeof optionsTimeout === "number" &&
		Number.isFinite(optionsTimeout) &&
		optionsTimeout > 0
	) {
		return Math.floor(optionsTimeout);
	}
	const raw = env.DELIVERY_STOP_VERIFY_TIMEOUT_MS;
	if (typeof raw === "string" && raw.trim() !== "") {
		const parsed = Number.parseInt(raw.trim(), 10);
		if (Number.isInteger(parsed) && parsed > 0) return parsed;
	}
	return DEFAULT_CHECK_TIMEOUT_MS;
}

const MAX_CAPTURE_BYTES = 64 * 1024;

async function drainBoundedStream(
	stream: ReadableStream<Uint8Array> | number | undefined,
	signal: AbortSignal,
): Promise<string> {
	if (!stream || typeof stream === "number") return "";
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let captured = 0;
	const onAbort = () => {
		void reader.cancel().catch(() => {});
	};
	signal.addEventListener("abort", onAbort, { once: true });
	try {
		while (!signal.aborted) {
			const { value, done } = await reader.read();
			if (done) break;
			if (value && captured < MAX_CAPTURE_BYTES) {
				const remaining = MAX_CAPTURE_BYTES - captured;
				const slice =
					value.byteLength <= remaining ? value : value.subarray(0, remaining);
				chunks.push(slice);
				captured += slice.byteLength;
			}
		}
	} catch {
		// Stream cancellation on timeout is expected.
	} finally {
		signal.removeEventListener("abort", onAbort);
		reader.releaseLock();
	}
	return Buffer.concat(chunks).toString("utf8");
}

async function executeCheck(
	check: VerificationCheck,
	timeoutMs: number,
): Promise<CheckExecutionResult> {
	let proc: ReturnType<typeof Bun.spawn>;
	try {
		proc = Bun.spawn(check.argv, {
			cwd: check.cwd,
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
		});
	} catch (error) {
		return {
			ok: false,
			check,
			exitCode: null,
			timedOut: false,
			output: error instanceof Error ? error.message : String(error),
		};
	}

	const abort = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		try {
			proc.kill("SIGKILL");
		} catch {
			// Process may have already exited.
		}
		abort.abort();
	}, timeoutMs);

	let stdout = "";
	let stderr = "";
	let exitCode: number | null = null;
	try {
		[stdout, stderr, exitCode] = await Promise.all([
			drainBoundedStream(proc.stdout, abort.signal),
			drainBoundedStream(proc.stderr, abort.signal),
			proc.exited,
		]);
	} finally {
		clearTimeout(timer);
	}

	const combined = [stdout.trimEnd(), stderr.trimEnd()]
		.filter((part) => part !== "")
		.join("\n");
	if (timedOut) {
		const timeoutNote = `Check "${check.name}" timed out after ${timeoutMs}ms.`;
		return {
			ok: false,
			check,
			exitCode,
			timedOut: true,
			output: combined ? `${timeoutNote}\n${combined}` : timeoutNote,
		};
	}
	return {
		ok: exitCode === 0,
		check,
		exitCode,
		timedOut: false,
		output: combined,
	};
}

export function formatProtocolOutcome(
	protocol: StopProtocol,
	outcome: {
		action: "noop" | "pass" | "retry" | "exhausted";
		message?: string;
	},
): { exitCode: number; stdout: string; stderr: string } {
	if (outcome.action === "noop" || outcome.action === "pass") {
		return {
			exitCode: 0,
			stdout: protocol === "cursor" ? "{}" : "",
			stderr: "",
		};
	}
	const message = outcome.message ?? "Stop verification failed.";
	if (outcome.action === "retry") {
		if (protocol === "cursor") {
			return {
				exitCode: 0,
				stdout: serializeBoundedJson(
					"followup_message",
					message,
					MAX_FEEDBACK_BYTES,
				),
				stderr: "",
			};
		}
		return {
			exitCode: 2,
			stdout: "",
			stderr: truncateUtf8Bytes(message, MAX_FEEDBACK_BYTES),
		};
	}
	// outcome.action === "exhausted"
	if (protocol === "cursor") {
		return {
			exitCode: 0,
			stdout: serializeBoundedJson("user_message", message, MAX_FEEDBACK_BYTES),
			stderr: "",
		};
	}
	return {
		exitCode: 0,
		stdout: serializeBoundedJson("systemMessage", message, MAX_FEEDBACK_BYTES),
		stderr: "",
	};
}

function formatRetryMessage(
	attempt: number,
	checkName: string,
	command: string,
	exitCode: number | null,
	timedOut: boolean,
	output: string,
): string {
	const status = timedOut
		? "timed out"
		: exitCode === null
			? "spawn failed"
			: `exit ${exitCode}`;
	const lines = [
		`Stop verification failed (attempt ${attempt}/${MAX_STOP_RETRIES}): ${checkName} (${status}).`,
		`Command: ${command}`,
		"Fix the failure and re-verify before stopping.",
	];
	if (output.trim() !== "") {
		lines.push("", output.trimEnd());
	}
	return truncateUtf8Bytes(lines.join("\n"), MAX_FEEDBACK_BYTES);
}

function formatExhaustedNotice(
	checkName: string,
	command: string,
	exitCode: number | null,
	timedOut: boolean,
	output: string,
): string {
	const status = timedOut
		? "timed out"
		: exitCode === null
			? "spawn failed"
			: `exit ${exitCode}`;
	const lines = [
		`Stop verification notice: "${checkName}" (${status}) still failed after ${MAX_STOP_RETRIES} consecutive retry attempts. Clearing retry counter and allowing session to stop cleanly.`,
		`Command: ${command}`,
	];
	if (output.trim() !== "") {
		lines.push("", output.trimEnd());
	}
	return truncateUtf8Bytes(lines.join("\n"), MAX_FEEDBACK_BYTES);
}

export async function runStopVerification(
	rawStdin: string,
	options: StopVerifyOptions = {},
): Promise<StopVerifyOutcome> {
	const env = options.env ?? process.env;
	const protocol = options.protocol ?? "claude";

	if (!isStopVerificationActive(env)) {
		const formatted = formatProtocolOutcome(protocol, { action: "noop" });
		return { action: "noop", ...formatted };
	}

	const payload = parseStopPayload(rawStdin);
	const startCwd =
		options.cwd ?? payload.cwd ?? payload.workspace_roots?.[0] ?? process.cwd();
	const repoRoot = await findRepoRoot(startCwd);
	const sessionKey =
		payload.session_id ??
		payload.conversation_id ??
		(typeof env.DELIVERY_WORKER_JOURNAL === "string" &&
		env.DELIVERY_WORKER_JOURNAL.trim() !== ""
			? env.DELIVERY_WORKER_JOURNAL.trim()
			: "default");
	const stateDir = options.stateDir ?? env.DELIVERY_STOP_VERIFY_STATE_DIR;
	const statePath = stateFilePath(repoRoot, sessionKey, stateDir);

	const discovered = await discoverVerificationChecks(repoRoot);
	if (discovered.ok && discovered.checks.length === 0) {
		await clearRetryState(statePath);
		const formatted = formatProtocolOutcome(protocol, { action: "noop" });
		return { action: "noop", ...formatted };
	}

	let failedCheckName: string | undefined;
	let failedCommand = "";
	let failedExitCode: number | null = 1;
	let failedTimedOut = false;
	let failedOutput = "";

	if (!discovered.ok) {
		failedCheckName = ".delivery/toolchain.json";
		failedCommand = ".delivery/toolchain.json";
		failedExitCode = 1;
		failedOutput = discovered.error;
	} else {
		const timeoutMs = resolveTimeoutMs(options.timeoutMs, env);
		for (const check of discovered.checks) {
			const result = await executeCheck(check, timeoutMs);
			if (!result.ok) {
				failedCheckName = check.name;
				failedCommand = check.argv.join(" ");
				failedExitCode = result.exitCode;
				failedTimedOut = result.timedOut;
				failedOutput = result.output;
				break;
			}
		}
	}

	if (failedCheckName === undefined) {
		await clearRetryState(statePath);
		const formatted = formatProtocolOutcome(protocol, { action: "pass" });
		return { action: "pass", ...formatted };
	}

	const priorState = await readRetryState(statePath);
	const effectivePrior = Math.max(priorState.attempts, payload.loop_count ?? 0);
	const attempt = effectivePrior + 1;

	if (attempt <= MAX_STOP_RETRIES) {
		const saved = await writeRetryState(statePath, {
			attempts: attempt,
			lastCheck: failedCheckName,
			updatedAt: new Date().toISOString(),
		});
		if (saved || !payload.stop_hook_active) {
			const message = formatRetryMessage(
				attempt,
				failedCheckName,
				failedCommand,
				failedExitCode,
				failedTimedOut,
				failedOutput,
			);
			const formatted = formatProtocolOutcome(protocol, {
				action: "retry",
				message,
			});
			return {
				action: "retry",
				attempt,
				failingCheck: failedCheckName,
				...formatted,
			};
		}
	}

	await clearRetryState(statePath);
	const notice = formatExhaustedNotice(
		failedCheckName,
		failedCommand,
		failedExitCode,
		failedTimedOut,
		failedOutput,
	);
	const formatted = formatProtocolOutcome(protocol, {
		action: "exhausted",
		message: notice,
	});
	return {
		action: "exhausted",
		attempt,
		failingCheck: failedCheckName,
		...formatted,
	};
}

if (import.meta.main) {
	const protocol = parseStopProtocol(process.argv.slice(2));
	const raw = await Bun.stdin.text();
	const outcome = await runStopVerification(raw, { protocol });
	if (outcome.stdout !== "") {
		const needsNewline =
			!outcome.stdout.endsWith("\n") &&
			Buffer.byteLength(outcome.stdout, "utf8") < MAX_FEEDBACK_BYTES;
		process.stdout.write(needsNewline ? `${outcome.stdout}\n` : outcome.stdout);
	}
	if (outcome.stderr !== "") {
		const needsNewline =
			!outcome.stderr.endsWith("\n") &&
			Buffer.byteLength(outcome.stderr, "utf8") < MAX_FEEDBACK_BYTES;
		process.stderr.write(needsNewline ? `${outcome.stderr}\n` : outcome.stderr);
	}
	process.exit(outcome.exitCode);
}
