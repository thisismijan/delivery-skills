import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import type { DoctorCheck } from "./doctor";
import type { RuntimeManifest } from "./runtime-manifest";
import { safeGit } from "./safe-git";

export type HygieneHost = "claude" | "cursor" | "codex";
export type ConfigScope = "user" | "repo" | "override";

export interface LoadedHostConfig {
	host: HygieneHost;
	path: string;
	scope: ConfigScope;
	format: "json" | "toml";
	data: Record<string, unknown>;
}

export interface BroadAllowRuleFinding {
	host: HygieneHost;
	source: string;
	category:
		| "unrestricted-shell"
		| "git-push"
		| "destructive-shell"
		| "network-shell"
		| "privilege-escalation"
		| "bypass-permissions"
		| "unrestricted-approval";
	patternLabel: string;
}

export interface NativeSandboxHostStatus {
	host: HygieneHost;
	state: "enabled" | "disabled" | "unconfigured";
	detail: string;
	source?: string;
}

export interface SecretReadHygieneResult {
	secretFiles: string[];
	uncoveredFiles: string[];
	missingHomeKeyDenies: string[];
	denyRulesFound: number;
}

export interface RemoteSessionBlindSpotResult {
	isRemote: boolean;
	signals: string[];
}

export interface HygieneAuditReport {
	activeHost?: HygieneHost;
	inspectedConfigs: Array<{
		host: HygieneHost;
		path: string;
		scope: ConfigScope;
	}>;
	malformedConfigs: Array<{
		host: HygieneHost;
		source: string;
	}>;
	broadAllowRules: BroadAllowRuleFinding[];
	nativeSandbox: NativeSandboxHostStatus[];
	secretRead: SecretReadHygieneResult;
	remoteSession: RemoteSessionBlindSpotResult;
}

export interface HygieneAuditOptions {
	cwd: string;
	env?: Record<string, string | undefined>;
	home?: string;
	runtime?: Pick<RuntimeManifest, "adapter"> | null;
	inGit?: boolean;
}

export const REMOTE_SESSION_ENV_VARS = [
	"CURSOR_CLOUD_AGENT",
	"CLAUDE_CODE_REMOTE",
	"CODEX_REMOTE",
	"DELIVERY_REMOTE_SESSION",
	"CI",
	"GITHUB_ACTIONS",
	"GITLAB_CI",
	"CODESPACES",
	"CLOUD_SHELL",
] as const;

export const HOME_KEY_DENY_TARGETS = [
	{ label: "~/.ssh/*", probe: "~/.ssh/__hygiene_probe__" },
	{ label: "~/.aws/*", probe: "~/.aws/__hygiene_probe__" },
] as const;

const HOST_ORDER: readonly HygieneHost[] = ["claude", "cursor", "codex"];

const ENV_TEMPLATE_SUFFIXES = new Set([
	"example",
	"sample",
	"template",
	"dist",
	"defaults",
]);

const SECRET_TEMPLATE_MARKERS = new Set(["example", "sample", "template"]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asStringArray(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.filter((item): item is string => typeof item === "string");
}

function normalizeHost(raw: string | undefined): HygieneHost | undefined {
	if (!raw) return undefined;
	const value = raw.trim().toLowerCase();
	if (
		value === "claude" ||
		value === "claude-code" ||
		value === "claude-desktop"
	) {
		return "claude";
	}
	if (value === "cursor") return "cursor";
	if (value === "codex") return "codex";
	return undefined;
}

function resolveEffectiveHome(
	env: Record<string, string | undefined>,
	explicitHome?: string,
): string {
	if (explicitHome !== undefined) {
		return explicitHome.trim();
	}
	if (env.HOME !== undefined) {
		return env.HOME.trim();
	}
	return homedir();
}

function sourceLabel(filePath: string, cwd: string): string {
	const resolvedCwd = resolve(cwd);
	const resolvedFile = resolve(filePath);
	const rel = relative(resolvedCwd, resolvedFile).replaceAll("\\", "/");
	if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
		return rel;
	}
	return basename(resolvedFile);
}

interface CandidateConfig {
	host: HygieneHost;
	path: string;
	scope: ConfigScope;
	format: "json" | "toml";
}

function inferFormat(filePath: string): "json" | "toml" {
	return filePath.toLowerCase().endsWith(".toml") ? "toml" : "json";
}

export function discoverHostConfigCandidates(options: {
	cwd: string;
	env: Record<string, string | undefined>;
	home: string;
}): CandidateConfig[] {
	const { cwd, env, home } = options;
	const candidates: CandidateConfig[] = [];
	const push = (
		host: HygieneHost,
		filePath: string,
		scope: ConfigScope,
		format?: "json" | "toml",
	) => {
		const trimmed = filePath.trim();
		if (!trimmed) return;
		candidates.push({
			host,
			path: trimmed,
			scope,
			format: format ?? inferFormat(trimmed),
		});
	};

	const hasHome = home.length > 0 && isAbsolute(home);

	// Claude configuration paths (user/override first, then repo-local for higher precedence).
	const claudeOverride = env.CLAUDE_SETTINGS_FILE?.trim();
	if (claudeOverride) {
		push("claude", claudeOverride, "override", "json");
	} else {
		const claudeDir =
			env.CLAUDE_CONFIG_DIR?.trim() || (hasHome ? join(home, ".claude") : "");
		if (claudeDir) {
			push("claude", join(claudeDir, "settings.json"), "user", "json");
			push("claude", join(claudeDir, "settings.local.json"), "user", "json");
		}
	}
	if (cwd) {
		push("claude", join(cwd, ".claude", "settings.json"), "repo", "json");
		push("claude", join(cwd, ".claude", "settings.local.json"), "repo", "json");
	}

	// Cursor configuration paths.
	const cursorSettingsOverride = env.CURSOR_SETTINGS_FILE?.trim();
	const cursorHooksOverride = env.CURSOR_HOOKS_FILE?.trim();
	const cursorHome =
		env.CURSOR_HOME?.trim() || (hasHome ? join(home, ".cursor") : "");
	if (cursorSettingsOverride) {
		push("cursor", cursorSettingsOverride, "override", "json");
	} else if (cursorHome) {
		push("cursor", join(cursorHome, "cli-config.json"), "user", "json");
		push("cursor", join(cursorHome, "settings.json"), "user", "json");
		push("cursor", join(cursorHome, "sandbox.json"), "user", "json");
	}
	if (cursorHooksOverride) {
		push("cursor", cursorHooksOverride, "override", "json");
	} else if (cursorHome && !cursorSettingsOverride) {
		push("cursor", join(cursorHome, "hooks.json"), "user", "json");
	}
	if (cwd) {
		push("cursor", join(cwd, ".cursor", "cli.json"), "repo", "json");
		push("cursor", join(cwd, ".cursor", "settings.json"), "repo", "json");
		push("cursor", join(cwd, ".cursor", "sandbox.json"), "repo", "json");
		push("cursor", join(cwd, ".cursor", "hooks.json"), "repo", "json");
	}

	// Codex configuration paths.
	const codexConfigOverride = env.CODEX_CONFIG_FILE?.trim();
	const codexHooksOverride = env.CODEX_HOOKS_FILE?.trim();
	const codexHome =
		env.CODEX_HOME?.trim() || (hasHome ? join(home, ".codex") : "");
	if (codexConfigOverride) {
		push("codex", codexConfigOverride, "override");
	} else if (codexHome) {
		push("codex", join(codexHome, "config.toml"), "user", "toml");
		push("codex", join(codexHome, "config.json"), "user", "json");
	}
	if (codexHooksOverride) {
		push("codex", codexHooksOverride, "override", "json");
	} else if (codexHome && !codexConfigOverride) {
		push("codex", join(codexHome, "hooks.json"), "user", "json");
	}
	if (cwd) {
		push("codex", join(cwd, ".codex", "config.toml"), "repo", "toml");
		push("codex", join(cwd, ".codex", "config.json"), "repo", "json");
		push("codex", join(cwd, ".codex", "hooks.json"), "repo", "json");
	}

	// Deduplicate by resolved path per host while keeping last-seen precedence ordering.
	const deduped: CandidateConfig[] = [];
	const seen = new Set<string>();
	for (const candidate of candidates) {
		const key = `${candidate.host}:${resolve(candidate.path)}`;
		if (seen.has(key)) continue;
		seen.add(key);
		deduped.push(candidate);
	}
	return deduped;
}

async function loadHostConfigs(options: {
	cwd: string;
	env: Record<string, string | undefined>;
	home: string;
}): Promise<{
	configs: LoadedHostConfig[];
	malformed: Array<{ host: HygieneHost; source: string }>;
}> {
	const candidates = discoverHostConfigCandidates(options);
	const configs: LoadedHostConfig[] = [];
	const malformed: Array<{ host: HygieneHost; source: string }> = [];

	for (const candidate of candidates) {
		if (!existsSync(candidate.path)) continue;
		try {
			const stat = statSync(candidate.path);
			if (!stat.isFile()) continue;
		} catch {
			continue;
		}
		try {
			const raw = await readFile(candidate.path, "utf8");
			const parsed: unknown =
				candidate.format === "toml" ? Bun.TOML.parse(raw) : JSON.parse(raw);
			if (!isRecord(parsed)) {
				malformed.push({
					host: candidate.host,
					source: sourceLabel(candidate.path, options.cwd),
				});
				continue;
			}
			configs.push({
				host: candidate.host,
				path: candidate.path,
				scope: candidate.scope,
				format: candidate.format,
				data: parsed,
			});
		} catch {
			// Never include raw config text or parser error snippets that might echo config contents.
			malformed.push({
				host: candidate.host,
				source: sourceLabel(candidate.path, options.cwd),
			});
		}
	}
	return { configs, malformed };
}

function shellToolPrefix(host: HygieneHost, rawTool?: string): string {
	if (rawTool) {
		const lower = rawTool.toLowerCase();
		if (lower === "shell") return "Shell";
		if (lower === "bash") return "Bash";
	}
	return host === "cursor" ? "Shell" : "Bash";
}

function classifyShellCommandSpec(
	spec: string,
	toolPrefix: string,
): {
	category: BroadAllowRuleFinding["category"];
	patternLabel: string;
} | null {
	const trimmed = spec.trim();
	if (
		trimmed === "" ||
		trimmed === "*" ||
		trimmed === "**" ||
		trimmed === ":*" ||
		trimmed === ".*"
	) {
		return {
			category: "unrestricted-shell",
			patternLabel: `${toolPrefix}(*)`,
		};
	}

	const lower = trimmed.toLowerCase();

	if (lower.includes("--dangerously-skip-permissions")) {
		return {
			category: "bypass-permissions",
			patternLabel: "--dangerously-skip-permissions",
		};
	}

	// Normalize leading command prefix before wildcard/colon/args.
	const normalized = lower
		.replace(/^env\s+(?:[a-z_][a-z0-9_]*=\S*\s+)*/i, "")
		.replace(/:\*$/, " *")
		.replace(/\s+/g, " ")
		.trim();

	if (/^git\s+push(?:\s|$|\*|:)/.test(normalized)) {
		return {
			category: "git-push",
			patternLabel: `${toolPrefix}(git push *)`,
		};
	}
	if (/^rm(?:\s|$|\*|:)/.test(normalized)) {
		return {
			category: "destructive-shell",
			patternLabel: `${toolPrefix}(rm *)`,
		};
	}
	if (/^git\s+reset(?:\s|$|\*|:)/.test(normalized)) {
		return {
			category: "destructive-shell",
			patternLabel: `${toolPrefix}(git reset *)`,
		};
	}
	if (/^git\s+clean(?:\s|$|\*|:)/.test(normalized)) {
		return {
			category: "destructive-shell",
			patternLabel: `${toolPrefix}(git clean *)`,
		};
	}
	if (/^(?:dd|mkfs(?:\.[a-z0-9]+)?)(?:\s|$|\*|:)/.test(normalized)) {
		const cmd = normalized.split(/[\s*:]/)[0] ?? "dd";
		return {
			category: "destructive-shell",
			patternLabel: `${toolPrefix}(${cmd} *)`,
		};
	}
	if (/^curl(?:\s|$|\*|:)/.test(normalized)) {
		return {
			category: "network-shell",
			patternLabel: `${toolPrefix}(curl *)`,
		};
	}
	if (/^wget(?:\s|$|\*|:)/.test(normalized)) {
		return {
			category: "network-shell",
			patternLabel: `${toolPrefix}(wget *)`,
		};
	}
	if (/^(?:nc|netcat|ssh|scp)(?:\s|$|\*|:)/.test(normalized)) {
		const cmd = normalized.split(/[\s*:]/)[0] ?? "ssh";
		return {
			category: "network-shell",
			patternLabel: `${toolPrefix}(${cmd} *)`,
		};
	}
	if (/^sudo(?:\s|$|\*|:)/.test(normalized)) {
		return {
			category: "privilege-escalation",
			patternLabel: `${toolPrefix}(sudo *)`,
		};
	}
	if (/^su(?:\s|$|\*|:)/.test(normalized)) {
		return {
			category: "privilege-escalation",
			patternLabel: `${toolPrefix}(su *)`,
		};
	}
	if (/^chmod\s+(?:-r\s+)?777(?:\s|$|\*|:)/.test(normalized)) {
		return {
			category: "privilege-escalation",
			patternLabel: `${toolPrefix}(chmod 777 *)`,
		};
	}
	if (/^chown(?:\s|$|\*|:)/.test(normalized)) {
		return {
			category: "privilege-escalation",
			patternLabel: `${toolPrefix}(chown *)`,
		};
	}

	return null;
}

const SHELL_TOOL_NAMES = new Set([
	"bash",
	"shell",
	"terminal",
	"runcommand",
	"run_terminal_cmd",
	"sh",
	"zsh",
]);

export function classifyBroadAllowRule(
	rule: string,
	host: HygieneHost,
	options: { bareCommandList?: boolean } = {},
): {
	category: BroadAllowRuleFinding["category"];
	patternLabel: string;
} | null {
	const trimmed = rule.trim();
	if (!trimmed) return null;

	if (trimmed === "*" || trimmed === "**") {
		return {
			category: "unrestricted-shell",
			patternLabel: "wildcard shell (*)",
		};
	}

	if (trimmed.toLowerCase().includes("--dangerously-skip-permissions")) {
		return {
			category: "bypass-permissions",
			patternLabel: "--dangerously-skip-permissions",
		};
	}

	const toolMatch = /^([A-Za-z_][A-Za-z0-9_-]*)(?:\(([\s\S]*)\))?$/.exec(
		trimmed,
	);
	if (toolMatch) {
		const rawTool = toolMatch[1] ?? "";
		const inner = toolMatch[2];
		if (SHELL_TOOL_NAMES.has(rawTool.toLowerCase())) {
			const prefix = shellToolPrefix(host, rawTool);
			if (inner === undefined) {
				return {
					category: "unrestricted-shell",
					patternLabel: `${prefix}(*)`,
				};
			}
			return classifyShellCommandSpec(inner, prefix);
		}
		if (!options.bareCommandList) {
			return null;
		}
	}

	if (options.bareCommandList) {
		return classifyShellCommandSpec(trimmed, shellToolPrefix(host));
	}

	return null;
}

function sandboxStateFromConfig(
	config: LoadedHostConfig,
): { state: "enabled" | "disabled"; detail: string } | undefined {
	const { host, data } = config;
	const sandboxVal = data.sandbox;

	if (host === "claude") {
		if (isRecord(sandboxVal) && typeof sandboxVal.enabled === "boolean") {
			return sandboxVal.enabled
				? { state: "enabled", detail: "sandbox.enabled=true" }
				: { state: "disabled", detail: "sandbox.enabled=false" };
		}
		return undefined;
	}

	if (host === "codex") {
		const rawMode =
			typeof data.sandbox_mode === "string"
				? data.sandbox_mode
				: typeof data.sandboxMode === "string"
					? data.sandboxMode
					: isRecord(sandboxVal) && typeof sandboxVal.mode === "string"
						? sandboxVal.mode
						: undefined;
		if (rawMode !== undefined) {
			const mode = rawMode.trim().toLowerCase();
			if (mode === "read-only" || mode === "workspace-write") {
				return { state: "enabled", detail: `sandbox_mode=${mode}` };
			}
			if (
				mode === "danger-full-access" ||
				mode === "none" ||
				mode === "off" ||
				mode === "disabled"
			) {
				return { state: "disabled", detail: `sandbox_mode=${mode}` };
			}
		}
		if (isRecord(sandboxVal) && typeof sandboxVal.enabled === "boolean") {
			return sandboxVal.enabled
				? { state: "enabled", detail: "sandbox.enabled=true" }
				: { state: "disabled", detail: "sandbox.enabled=false" };
		}
		return undefined;
	}

	// Cursor sandbox config shapes.
	if (typeof sandboxVal === "boolean") {
		return sandboxVal
			? { state: "enabled", detail: "sandbox=true" }
			: { state: "disabled", detail: "sandbox=false" };
	}
	if (isRecord(sandboxVal) && typeof sandboxVal.enabled === "boolean") {
		return sandboxVal.enabled
			? { state: "enabled", detail: "sandbox.enabled=true" }
			: { state: "disabled", detail: "sandbox.enabled=false" };
	}
	if (typeof data.terminalSandbox === "boolean") {
		return data.terminalSandbox
			? { state: "enabled", detail: "terminalSandbox=true" }
			: { state: "disabled", detail: "terminalSandbox=false" };
	}
	const cursorMode =
		typeof data.sandboxMode === "string"
			? data.sandboxMode
			: typeof data.sandbox_mode === "string"
				? data.sandbox_mode
				: isRecord(sandboxVal) && typeof sandboxVal.mode === "string"
					? sandboxVal.mode
					: undefined;
	if (cursorMode !== undefined) {
		const mode = cursorMode.trim().toLowerCase();
		if (
			mode === "enabled" ||
			mode === "strict" ||
			mode === "workspace-write" ||
			mode === "read-only"
		) {
			return { state: "enabled", detail: `sandboxMode=${mode}` };
		}
		if (
			mode === "disabled" ||
			mode === "off" ||
			mode === "none" ||
			mode === "danger-full-access"
		) {
			return { state: "disabled", detail: `sandboxMode=${mode}` };
		}
	}
	return undefined;
}

export function auditNativeSandbox(
	configs: readonly LoadedHostConfig[],
	activeHost?: HygieneHost,
	cwd = "",
): NativeSandboxHostStatus[] {
	const hostsToCheck = new Set<HygieneHost>();
	for (const config of configs) {
		hostsToCheck.add(config.host);
	}
	if (activeHost) {
		hostsToCheck.add(activeHost);
	}

	const results: NativeSandboxHostStatus[] = [];
	for (const host of HOST_ORDER) {
		if (!hostsToCheck.has(host)) continue;
		const hostConfigs = configs.filter((c) => c.host === host);
		let resolved:
			| { state: "enabled" | "disabled"; detail: string; source: string }
			| undefined;
		for (const config of hostConfigs) {
			const parsed = sandboxStateFromConfig(config);
			if (parsed) {
				resolved = {
					...parsed,
					source: cwd ? sourceLabel(config.path, cwd) : basename(config.path),
				};
			}
		}
		if (resolved) {
			results.push({
				host,
				state: resolved.state,
				detail: resolved.detail,
				source: resolved.source,
			});
		} else {
			results.push({
				host,
				state: "unconfigured",
				detail: "native OS sandbox setting not configured",
			});
		}
	}
	return results;
}

export function auditBroadAllowRules(
	configs: readonly LoadedHostConfig[],
	cwd = "",
): BroadAllowRuleFinding[] {
	const findings: BroadAllowRuleFinding[] = [];
	const seen = new Set<string>();

	const sandboxStatuses = new Map<HygieneHost, NativeSandboxHostStatus>();
	for (const status of auditNativeSandbox(configs, undefined, cwd)) {
		sandboxStatuses.set(status.host, status);
	}

	const addFinding = (finding: BroadAllowRuleFinding) => {
		const key = `${finding.host}:${finding.source}:${finding.category}:${finding.patternLabel}`;
		if (seen.has(key)) return;
		seen.add(key);
		findings.push(finding);
	};

	for (const config of configs) {
		const source = cwd ? sourceLabel(config.path, cwd) : basename(config.path);
		const { host, data } = config;
		const permissions = isRecord(data.permissions) ? data.permissions : null;

		// Structured permissions.allow arrays (Claude, Cursor, Codex).
		const allowLists: Array<{ rules: string[]; bareCommandList: boolean }> = [];
		if (permissions) {
			allowLists.push({
				rules: asStringArray(permissions.allow),
				bareCommandList: false,
			});
		}
		if (isRecord(data.shell)) {
			allowLists.push({
				rules: asStringArray(data.shell.allow),
				bareCommandList: true,
			});
		}
		allowLists.push(
			{ rules: asStringArray(data.allow), bareCommandList: false },
			{ rules: asStringArray(data.allowedCommands), bareCommandList: true },
			{ rules: asStringArray(data.commandAllowlist), bareCommandList: true },
			{ rules: asStringArray(data.allowed_commands), bareCommandList: true },
			{ rules: asStringArray(data.allowlist), bareCommandList: true },
		);

		for (const list of allowLists) {
			for (const rule of list.rules) {
				const classified = classifyBroadAllowRule(rule, host, {
					bareCommandList: list.bareCommandList,
				});
				if (classified) {
					addFinding({
						host,
						source,
						category: classified.category,
						patternLabel: classified.patternLabel,
					});
				}
			}
		}

		// Permission bypass modes and flags.
		const defaultMode =
			permissions && typeof permissions.defaultMode === "string"
				? permissions.defaultMode.trim().toLowerCase()
				: undefined;
		if (defaultMode === "bypasspermissions" || defaultMode === "allowall") {
			addFinding({
				host,
				source,
				category: "bypass-permissions",
				patternLabel:
					defaultMode === "bypasspermissions"
						? "permissions.defaultMode=bypassPermissions"
						: "permissions.defaultMode=allowAll",
			});
		}
		if (
			data.dangerouslySkipPermissions === true ||
			data.allowDangerouslySkipPermissions === true
		) {
			addFinding({
				host,
				source,
				category: "bypass-permissions",
				patternLabel: "--dangerously-skip-permissions",
			});
		}
		if (
			data.yoloMode === true ||
			data.autoRun === true ||
			(typeof data.autoRun === "string" &&
				data.autoRun.trim().toLowerCase() === "everything")
		) {
			addFinding({
				host,
				source,
				category: "bypass-permissions",
				patternLabel:
					data.yoloMode === true ? "yoloMode=true" : "autoRun=unrestricted",
			});
		}

		// Codex approval_policy = "never" outside an active sandbox.
		const approvalPolicy =
			typeof data.approval_policy === "string"
				? data.approval_policy.trim().toLowerCase()
				: typeof data.approvalPolicy === "string"
					? data.approvalPolicy.trim().toLowerCase()
					: undefined;
		if (approvalPolicy === "never") {
			const effectiveSandbox = sandboxStatuses.get(host);
			if (effectiveSandbox?.state !== "enabled") {
				addFinding({
					host,
					source,
					category: "unrestricted-approval",
					patternLabel: 'approval_policy="never" outside active sandbox',
				});
			}
		}
	}

	return findings;
}

export function isSecretLikeFilename(relPath: string): boolean {
	const normalized = relPath.replaceAll("\\", "/").trim();
	if (!normalized || normalized.endsWith("/")) return false;
	const name = basename(normalized);
	const lower = name.toLowerCase();

	if (lower === ".env") return true;
	if (lower.startsWith(".env.")) {
		const suffix = lower.slice(".env.".length);
		if (!suffix || ENV_TEMPLATE_SUFFIXES.has(suffix)) return false;
		const lastSegment = suffix.split(".").pop() ?? "";
		if (ENV_TEMPLATE_SUFFIXES.has(lastSegment)) return false;
		return true;
	}
	if (lower === ".npmrc" || lower === ".netrc") return true;
	if (
		lower.endsWith(".pem") ||
		lower.endsWith(".key") ||
		lower.endsWith(".p12") ||
		lower.endsWith(".pfx")
	) {
		return true;
	}
	if (lower === "credentials.json" || lower.endsWith(".credentials.json")) {
		const parts = lower.split(".");
		if (parts.some((part) => SECRET_TEMPLATE_MARKERS.has(part))) return false;
		return true;
	}
	if (lower.startsWith("secrets.") && lower.length > "secrets.".length) {
		const parts = lower.split(".");
		if (parts.some((part) => SECRET_TEMPLATE_MARKERS.has(part))) return false;
		return true;
	}
	return false;
}

function globToRegExp(pattern: string): RegExp {
	let out = "^";
	let i = 0;
	while (i < pattern.length) {
		const char = pattern[i] ?? "";
		if (char === "*") {
			if (pattern[i + 1] === "*") {
				if (pattern[i + 2] === "/") {
					out += "(?:[^/]+/)*";
					i += 3;
					continue;
				}
				out += ".*";
				i += 2;
				continue;
			}
			out += "[^/]*";
			i += 1;
			continue;
		}
		if (char === "?") {
			out += "[^/]";
			i += 1;
			continue;
		}
		if (/[.+^${}()|[\]\\]/.test(char)) {
			out += `\\${char}`;
		} else {
			out += char;
		}
		i += 1;
	}
	out += "$";
	return new RegExp(out);
}

function normalizeHomePrefix(pattern: string, home?: string): string {
	let out = pattern.replaceAll("\\", "/").trim();
	if (out.startsWith("$HOME/")) {
		out = `~/${out.slice("$HOME/".length)}`;
	} else if (out.startsWith("${HOME}/")) {
		out = `~/${out.slice("${HOME}/".length)}`;
	} else if (home && home.length > 0) {
		const normalizedHome = home.replaceAll("\\", "/").replace(/\/+$/, "");
		if (normalizedHome && out.startsWith(`${normalizedHome}/`)) {
			out = `~/${out.slice(normalizedHome.length + 1)}`;
		} else if (normalizedHome && out === normalizedHome) {
			out = "~";
		}
	}
	return out;
}

export function matchesReadDenyPattern(
	rawPattern: string,
	targetPath: string,
	options: { cwd?: string; home?: string } = {},
): boolean {
	let pattern = rawPattern.trim();
	if (
		(pattern.startsWith('"') && pattern.endsWith('"')) ||
		(pattern.startsWith("'") && pattern.endsWith("'"))
	) {
		pattern = pattern.slice(1, -1).trim();
	}
	if (!pattern) return false;

	const target = targetPath.replaceAll("\\", "/").replace(/^\.\//, "");
	const isHomeTarget = target.startsWith("~/");

	if (pattern === "*" || pattern === "**" || pattern === "**/*") {
		return !isHomeTarget || pattern === "**" || pattern === "**/*";
	}

	let normalized = normalizeHomePrefix(pattern, options.home);

	if (isHomeTarget) {
		// Directory-prefix form like ~/.ssh or ~/.ssh/ covers files inside it.
		const trimmedDir = normalized.replace(/\/+$/, "");
		if (trimmedDir.startsWith("~/") && !/[*?[\]]/.test(trimmedDir)) {
			if (target === trimmedDir || target.startsWith(`${trimmedDir}/`)) {
				return true;
			}
		}
		if (globToRegExp(normalized).test(target)) return true;
		if (normalized.startsWith("**/")) {
			return globToRegExp(normalized).test(target.slice(2));
		}
		return false;
	}

	// Repo-relative target matching.
	if (options.cwd) {
		const normalizedCwd = resolve(options.cwd)
			.replaceAll("\\", "/")
			.replace(/\/+$/, "");
		if (normalized.startsWith(`${normalizedCwd}/`)) {
			normalized = `./${normalized.slice(normalizedCwd.length + 1)}`;
		}
	}

	const anchored = normalized.startsWith("./");
	if (anchored) {
		normalized = normalized.slice(2);
	}
	if (normalized.startsWith("~/") || normalized.startsWith("/")) {
		return false;
	}

	if (globToRegExp(normalized).test(target)) return true;
	if (!anchored && !normalized.includes("/")) {
		return globToRegExp(normalized).test(basename(target));
	}
	return false;
}

function extractReadDenyPatterns(
	configs: readonly LoadedHostConfig[],
): string[] {
	const patterns: string[] = [];

	const addFromRuleList = (rules: string[], acceptBare: boolean) => {
		for (const raw of rules) {
			const trimmed = raw.trim();
			if (!trimmed) continue;
			const readMatch = /^(?:Read|FileRead)(?:\(([\s\S]*)\))?$/i.exec(trimmed);
			if (readMatch) {
				const inner = readMatch[1]?.trim();
				patterns.push(inner === undefined ? "**/*" : inner);
				continue;
			}
			if (acceptBare) {
				patterns.push(trimmed);
			}
		}
	};

	for (const config of configs) {
		const { data } = config;
		if (isRecord(data.permissions)) {
			addFromRuleList(asStringArray(data.permissions.deny), false);
		}
		addFromRuleList(asStringArray(data.deny), false);
		addFromRuleList(asStringArray(data.denyRead), true);
		addFromRuleList(asStringArray(data.readDeny), true);
		addFromRuleList(asStringArray(data.deny_read), true);
		addFromRuleList(asStringArray(data.read_deny), true);
		addFromRuleList(asStringArray(data.blockedReadPaths), true);
		if (isRecord(data.sandbox)) {
			addFromRuleList(asStringArray(data.sandbox.denyRead), true);
			addFromRuleList(asStringArray(data.sandbox.deny_read), true);
		}
	}

	return [...new Set(patterns)];
}

function listGitignoredSecretFiles(cwd: string): string[] {
	// Strictly filename metadata via safeGit; never opens or reads any file contents.
	const run = safeGit(cwd, [
		"ls-files",
		"--others",
		"--ignored",
		"--exclude-standard",
		"--directory",
		"-z",
	]);
	if (run.code !== 0) return [];
	return run.stdout
		.split("\0")
		.filter((entry) => entry.length > 0 && !entry.endsWith("/"))
		.filter((entry) => isSecretLikeFilename(entry))
		.sort();
}

export function auditSecretReadHygiene(options: {
	cwd: string;
	configs: readonly LoadedHostConfig[];
	inGit?: boolean;
	home?: string;
}): SecretReadHygieneResult {
	const denyPatterns = extractReadDenyPatterns(options.configs);
	const secretFiles =
		options.inGit === false ? [] : listGitignoredSecretFiles(options.cwd);
	const uncoveredFiles = secretFiles.filter(
		(relPath) =>
			!denyPatterns.some((pattern) =>
				matchesReadDenyPattern(pattern, relPath, {
					cwd: options.cwd,
					home: options.home,
				}),
			),
	);
	const missingHomeKeyDenies = HOME_KEY_DENY_TARGETS.filter(
		(target) =>
			!denyPatterns.some((pattern) =>
				matchesReadDenyPattern(pattern, target.probe, {
					cwd: options.cwd,
					home: options.home,
				}),
			),
	).map((target) => target.label);

	return {
		secretFiles,
		uncoveredFiles,
		missingHomeKeyDenies,
		denyRulesFound: denyPatterns.length,
	};
}

function isTruthyEnvSignal(value: string | undefined): boolean {
	if (value === undefined) return false;
	const trimmed = value.trim().toLowerCase();
	return (
		trimmed.length > 0 &&
		trimmed !== "0" &&
		trimmed !== "false" &&
		trimmed !== "no" &&
		trimmed !== "off"
	);
}

export function auditRemoteSessionBlindSpot(
	env: Record<string, string | undefined>,
): RemoteSessionBlindSpotResult {
	// Record environment variable NAMES only, never values.
	const signals = REMOTE_SESSION_ENV_VARS.filter((name) =>
		isTruthyEnvSignal(env[name]),
	);
	return {
		isRemote: signals.length > 0,
		signals,
	};
}

export async function runHygieneAudit(
	options: HygieneAuditOptions,
): Promise<HygieneAuditReport> {
	const env = options.env ?? process.env;
	const home = resolveEffectiveHome(env, options.home);
	const activeHost =
		normalizeHost(options.runtime?.adapter) ?? normalizeHost(env.DELIVERY_HOST);
	const { configs, malformed } = await loadHostConfigs({
		cwd: options.cwd,
		env,
		home,
	});
	const broadAllowRules = auditBroadAllowRules(configs, options.cwd);
	const nativeSandbox = auditNativeSandbox(configs, activeHost, options.cwd);
	const secretRead = auditSecretReadHygiene({
		cwd: options.cwd,
		configs,
		inGit: options.inGit,
		home,
	});
	const remoteSession = auditRemoteSessionBlindSpot(env);

	return {
		...(activeHost ? { activeHost } : {}),
		inspectedConfigs: configs.map((config) => ({
			host: config.host,
			path: sourceLabel(config.path, options.cwd),
			scope: config.scope,
		})),
		malformedConfigs: malformed,
		broadAllowRules,
		nativeSandbox,
		secretRead,
		remoteSession,
	};
}

function advisoryReady(name: string, detail: string): DoctorCheck {
	return {
		category: "Ready now",
		name,
		detail,
		required: false,
		ok: true,
	};
}

function advisorySetup(name: string, detail: string): DoctorCheck {
	return {
		category: "Needs setup",
		name,
		detail,
		required: false,
		ok: false,
	};
}

export function hygieneChecksFromReport(
	report: HygieneAuditReport,
): DoctorCheck[] {
	const checks: DoctorCheck[] = [];

	// 1. Overly broad shell allow rules.
	if (report.broadAllowRules.length === 0) {
		const count = report.inspectedConfigs.length;
		const malformedNote =
			report.malformedConfigs.length > 0
				? `; skipped ${report.malformedConfigs.length} unreadable host config file(s)`
				: "";
		checks.push(
			advisoryReady(
				"Host allow-rule hygiene",
				count === 0
					? `no host configuration files found to audit${malformedNote}`
					: `no overly broad shell allow rules detected across ${count} inspected host config${count === 1 ? "" : "s"}${malformedNote}`,
			),
		);
	} else {
		const grouped = new Map<string, string[]>();
		for (const finding of report.broadAllowRules) {
			const key = `${finding.host} (${finding.source})`;
			const items = grouped.get(key) ?? [];
			items.push(finding.patternLabel);
			grouped.set(key, items);
		}
		const summary = [...grouped.entries()]
			.map(([label, patterns]) => `${label}: ${patterns.join(", ")}`)
			.join("; ");
		checks.push(
			advisorySetup(
				"Host allow-rule hygiene",
				`overly broad shell allow rules detected (${summary}); narrow allowlists to specific safe commands`,
			),
		);
	}

	// 2. Host-native OS sandbox status (Tier 1 alongside Tier 2 sandbox-run.ts).
	if (report.nativeSandbox.length === 0) {
		checks.push(
			advisorySetup(
				"Host native OS sandbox",
				"no host-native OS sandbox configuration detected; enable Tier-1 OS sandboxing in Claude (sandbox.enabled), Codex (sandbox_mode), or Cursor sandbox config alongside Tier-2 container isolation (sandbox-run.ts)",
			),
		);
	} else {
		const gaps = report.nativeSandbox.filter(
			(item) => item.state !== "enabled",
		);
		if (gaps.length === 0) {
			const enabledSummary = report.nativeSandbox
				.map((item) => `${item.host} (${item.detail})`)
				.join(", ");
			checks.push(
				advisoryReady(
					"Host native OS sandbox",
					`Tier-1 OS sandbox enabled for ${enabledSummary}; complements Tier-2 container isolation (sandbox-run.ts)`,
				),
			);
		} else {
			const gapSummary = gaps
				.map((item) => `${item.host}: ${item.state} (${item.detail})`)
				.join("; ");
			checks.push(
				advisorySetup(
					"Host native OS sandbox",
					`${gapSummary}; enable Tier-1 host-native OS sandboxing alongside Tier-2 container isolation (sandbox-run.ts)`,
				),
			);
		}
	}

	// 3. Gitignored secret-like files & home key read-deny coverage.
	const { secretFiles, uncoveredFiles, missingHomeKeyDenies } =
		report.secretRead;
	if (uncoveredFiles.length === 0 && missingHomeKeyDenies.length === 0) {
		checks.push(
			advisoryReady(
				"Secret-file read-deny hygiene",
				secretFiles.length === 0
					? "no uncovered gitignored secret-like files; home key paths (~/.ssh/*, ~/.aws/*) are covered by host read-deny rules"
					: `all ${secretFiles.length} gitignored secret-like file${secretFiles.length === 1 ? "" : "s"} and home key paths (~/.ssh/*, ~/.aws/*) are covered by host read-deny rules`,
			),
		);
	} else {
		const parts: string[] = [];
		if (uncoveredFiles.length > 0) {
			const shown = uncoveredFiles.slice(0, 10).join(", ");
			const extra =
				uncoveredFiles.length > 10
					? ` (+${uncoveredFiles.length - 10} more)`
					: "";
			parts.push(
				`uncovered gitignored secret-like file${uncoveredFiles.length === 1 ? "" : "s"}: ${shown}${extra}`,
			);
		}
		if (missingHomeKeyDenies.length > 0) {
			parts.push(
				`missing host read-deny rules for home key paths: ${missingHomeKeyDenies.join(", ")}`,
			);
		}
		checks.push(
			advisorySetup(
				"Secret-file read-deny hygiene",
				`${parts.join("; ")}; add host Read(...) deny rules without granting broad read access`,
			),
		);
	}

	// 4. Cloud / remote session hook blind spot.
	if (report.remoteSession.isRemote) {
		checks.push(
			advisorySetup(
				"Remote session hook coverage",
				`cloud or remote session detected (${report.remoteSession.signals.join(", ")}); repository-local hooks may not load in cloud or remote threads, so rely on forge default-branch protection and CODEOWNERS as the deterministic backstop`,
			),
		);
	} else {
		checks.push(
			advisoryReady(
				"Remote session hook coverage",
				"local session detected; repository-local hooks apply locally (use forge default-branch protection and CODEOWNERS as the deterministic backstop for cloud or remote sessions)",
			),
		);
	}

	return checks;
}

export async function hygieneDoctorChecks(
	options: HygieneAuditOptions,
): Promise<DoctorCheck[]> {
	const report = await runHygieneAudit(options);
	return hygieneChecksFromReport(report);
}

if (import.meta.main) {
	const cwd = process.argv[2] || process.cwd();
	const report = await runHygieneAudit({ cwd, env: process.env });
	console.log(JSON.stringify(report, null, 2));
	process.exit(0);
}
