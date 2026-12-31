import { existsSync, lstatSync, realpathSync } from "node:fs";
import { isAbsolute, normalize, relative, sep } from "node:path";
import { z } from "zod";
import { helpText, isHelpRequest } from "./cli-help";
import { DeliveryLevel } from "./levels";

export const PROOF_BY_RUN_SURFACES = [
	"Auth",
	"Crypto",
	"Data",
	"Contract",
] as const;

export type ProofByRunSurface = (typeof PROOF_BY_RUN_SURFACES)[number];

export const ProofByRunPlanInput = z
	.object({
		optIn: z.boolean().default(false),
		level: DeliveryLevel.optional(),
		redZone: z.boolean().default(false),
		surfaces: z.array(z.string().min(1)).default([]),
	})
	.strict();

export type ProofByRunPlanInput = z.input<typeof ProofByRunPlanInput>;

export interface ProofByRunEligibility {
	enabled: boolean;
	reasons: string[];
}

function proofSurface(surface: string): ProofByRunSurface | undefined {
	const wanted = surface.trim().toLowerCase();
	return PROOF_BY_RUN_SURFACES.find((name) => name.toLowerCase() === wanted);
}

export function shouldEnableProofByRun(
	input: ProofByRunPlanInput,
): ProofByRunEligibility {
	const parsed = ProofByRunPlanInput.parse(input);
	if (!parsed.optIn) {
		return {
			enabled: false,
			reasons: [
				"proof-by-run was not opted in, so the normal review runs with no extra worktree",
			],
		};
	}
	const triggers: string[] = [];
	if (parsed.level === "max") triggers.push("level max");
	if (parsed.redZone) triggers.push("red zone");
	const surfaces = [
		...new Set(
			parsed.surfaces
				.map(proofSurface)
				.filter((name): name is ProofByRunSurface => name !== undefined),
		),
	];
	for (const surface of surfaces) triggers.push(`surface ${surface}`);
	if (triggers.length === 0) {
		return {
			enabled: false,
			reasons: [
				`opted in, but no high-risk trigger: needs level max, a red zone, or one of ${PROOF_BY_RUN_SURFACES.join(", ")}`,
			],
		};
	}
	return { enabled: true, reasons: triggers };
}

export const MAX_REPRO_COMMAND_LENGTH = 1000;

export interface ReproCommandCheck {
	valid: boolean;
	liveProbe: boolean;
	reasons: string[];
}

const REMOTE_SHELLS = new Set([
	"ssh",
	"scp",
	"sftp",
	"rsync",
	"telnet",
	"nc",
	"ncat",
	"netcat",
	"ftp",
	"socat",
]);

const ENVIRONMENT_CLIS = new Set([
	"kubectl",
	"helm",
	"terraform",
	"tofu",
	"pulumi",
	"aws",
	"gcloud",
	"gsutil",
	"az",
	"doctl",
	"oc",
]);

const DATABASE_CLIENTS = new Set([
	"psql",
	"mysql",
	"mariadb",
	"mongo",
	"mongosh",
	"redis-cli",
	"cqlsh",
	"sqlcmd",
	"clickhouse-client",
]);

const HTTP_CLIENTS = new Set(["curl", "wget", "http", "https", "xh"]);

const SYSTEM_COMMANDS = new Set([
	"sudo",
	"su",
	"doas",
	"mkfs",
	"dd",
	"shutdown",
	"reboot",
	"halt",
	"poweroff",
	"mount",
	"umount",
	"systemctl",
	"service",
	"crontab",
	"chown",
	"kill",
	"pkill",
	"killall",
]);

const UNBOUNDED_COMMANDS = new Set(["nohup", "watch", "disown", "setsid"]);

const HIDDEN_COMMANDS = new Set(["eval", "exec", "source", ".", "xargs"]);

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);

const INLINE_CODE_INTERPRETERS: ReadonlyArray<{
	names: RegExp;
	flags: ReadonlySet<string>;
}> = [
	{ names: /^python(?:\d+(?:\.\d+)*)?$/, flags: new Set(["-c"]) },
	{
		names: /^(?:node|nodejs|bun|deno)$/,
		flags: new Set(["-e", "--eval", "-p", "--print"]),
	},
	{ names: /^(?:ruby|perl|php)$/, flags: new Set(["-e", "-r"]) },
];

const GIT_NETWORK = new Set([
	"push",
	"fetch",
	"pull",
	"clone",
	"ls-remote",
	"remote",
	"submodule",
]);

const WRAPPERS = new Set(["timeout", "env", "nice", "command", "time"]);

const ENV_FLAG =
	/^--?(env|environment|stage|context|profile|target|host|url|endpoint|server|cluster)$/i;
const ENV_NAME =
	/(ENV|ENVIRONMENT|STAGE|HOST|URL|URI|ENDPOINT|CONTEXT|PROFILE|TARGET|CLUSTER)$/i;
const LIVE_WORD = /(^|[^a-z])(prod|production|preprod|staging)([^a-z]|$)/i;
const DOMAIN_LIKE =
	/^[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|net|org|io|dev|cloud|internal|local|app|co|ai|svc)(:\d+)?$/i;
const URL_PATTERN = /[a-z][a-z0-9+.-]*:\/\/[^\s'"]*/gi;
const CODE_FILE =
	/^[\w@+-][\w@+.-]*\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|kts|cs|php|swift|sh|json|ya?ml|toml|sql|ex|exs|scala|c|cc|cpp|h)$/i;
const RELATIVE_PATH = /^(\.\/)?[\w@+.-]+(\/[\w@+.*[\]-]*)+$/;

interface Lexed {
	segments: string[][];
	errors: string[];
}

function lex(command: string): Lexed {
	const segments: string[][] = [[]];
	const errors: string[] = [];
	let current = "";
	let started = false;
	let quote: '"' | "'" | undefined;
	const push = () => {
		if (started) segments[segments.length - 1]?.push(current);
		current = "";
		started = false;
	};
	const split = () => {
		push();
		segments.push([]);
	};
	for (let index = 0; index < command.length; index++) {
		const ch = command[index] as string;
		const next = command[index + 1];
		if (quote === "'") {
			if (ch === "'") quote = undefined;
			else current += ch;
			continue;
		}
		if (ch === "$" || ch === "`") {
			errors.push(
				"shell expansion ($ or backtick) hides what runs, so the command cannot be checked",
			);
			continue;
		}
		if (quote === '"') {
			if (ch === '"') quote = undefined;
			else current += ch;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			started = true;
			continue;
		}
		if (ch === "\\") {
			current += next ?? "";
			started = true;
			index++;
			continue;
		}
		if (/\s/.test(ch)) {
			push();
			continue;
		}
		if (ch === ";") {
			split();
			continue;
		}
		if (ch === "|") {
			if (next === "|") index++;
			split();
			continue;
		}
		if (ch === "&") {
			if (next === "&") {
				index++;
				split();
				continue;
			}
			if (current.endsWith(">") || next === ">") {
				current += ch;
				started = true;
				continue;
			}
			errors.push("a background job (&) is not a bounded repro");
			split();
			continue;
		}
		if ((ch === "<" || ch === ">") && next === "(") {
			errors.push("process substitution hides what runs");
		}
		current += ch;
		started = true;
	}
	if (quote) errors.push("the command has an unbalanced quote");
	push();
	return {
		segments: segments.filter((segment) => segment.length > 0),
		errors,
	};
}

function urlHost(url: string): string {
	const rest = url.slice(url.indexOf("://") + 3);
	const authority = rest.split(/[/?#]/)[0] ?? "";
	const host = authority.slice(authority.lastIndexOf("@") + 1);
	if (host.startsWith("[")) return host.slice(1, host.indexOf("]"));
	return host.replace(/:\d*$/, "");
}

export function isLoopbackHost(host: string): boolean {
	const name = host.toLowerCase().replace(/^\[|\]$/g, "");
	return (
		name === "localhost" || name === "::1" || /^127(\.\d{1,3}){3}$/.test(name)
	);
}

function tokenValue(token: string): string {
	const redirect = token.replace(/^\d*[<>]+&?/, "");
	const eq = redirect.indexOf("=");
	return redirect.startsWith("-") && eq >= 0
		? redirect.slice(eq + 1)
		: redirect;
}

function escapesWorktree(value: string): string | undefined {
	for (const part of value.split("=")) {
		if (part === "/dev/null") continue;
		if (part.startsWith("/") || part.startsWith("~")) {
			return `the path ${JSON.stringify(value)} leaves the worktree`;
		}
	}
	if (value.split(/[/\\=:]/).includes("..")) {
		return `the path ${JSON.stringify(value)} traverses out of the worktree`;
	}
	return undefined;
}

function isRepoLocalTarget(token: string): boolean {
	if (token.includes("://")) return false;
	const value = tokenValue(token).replace(/::.*$/, "");
	if (!value || value.startsWith("-") || escapesWorktree(value)) return false;
	if (/^\d*[<>]/.test(token)) return false;
	return RELATIVE_PATH.test(value) || CODE_FILE.test(value);
}

function stripPrefix(words: string[]): string[] {
	let index = 0;
	while (index < words.length) {
		const word = words[index] as string;
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
			index++;
			continue;
		}
		if (WRAPPERS.has(word)) {
			index++;
			while (
				index < words.length &&
				(/^-/.test(words[index] as string) ||
					/^\d+[smhd]?$/.test(words[index] as string))
			) {
				index++;
			}
			continue;
		}
		break;
	}
	return words.slice(index);
}

function hostFlagValues(args: string[]): string[] {
	const hosts: string[] = [];
	for (let index = 0; index < args.length; index++) {
		const arg = args[index] as string;
		const long = /^--host(?:name)?=(.+)$/.exec(arg);
		if (long?.[1]) hosts.push(long[1]);
		else if (arg === "-h" || arg === "--host" || arg === "--hostname") {
			const value = args[index + 1];
			if (value) hosts.push(value);
		} else if (/^-h./.test(arg)) hosts.push(arg.slice(2));
	}
	return hosts;
}

export function validateReproCommand(command: string): ReproCommandCheck {
	const reasons: string[] = [];
	let liveProbe = false;
	const live = (reason: string) => {
		liveProbe = true;
		reasons.push(reason);
	};
	const text = typeof command === "string" ? command.trim() : "";
	if (!text) {
		return {
			valid: false,
			liveProbe: false,
			reasons: ["the command is empty"],
		};
	}
	if (text.length > MAX_REPRO_COMMAND_LENGTH) {
		reasons.push(
			`the command is longer than ${MAX_REPRO_COMMAND_LENGTH} characters`,
		);
	}
	if (/[\n\r\0]/.test(text)) {
		reasons.push("the command must be one line with no NUL");
	}
	const lexed = lex(text);
	reasons.push(...new Set(lexed.errors));

	let hasTarget = false;
	for (const segment of lexed.segments) {
		for (const token of segment) {
			for (const url of token.match(URL_PATTERN) ?? []) {
				const host = urlHost(url);
				if (!isLoopbackHost(host)) {
					live(
						`the URL ${JSON.stringify(url)} reaches a live external host, not a loopback one`,
					);
				}
			}
			const value = tokenValue(token);
			if (!token.includes("://")) {
				const outside = escapesWorktree(value);
				if (outside) reasons.push(outside);
			}
			const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(token);
			if (
				assignment?.[1] &&
				ENV_NAME.test(assignment[1]) &&
				LIVE_WORD.test(assignment[2] ?? "")
			) {
				live(`${assignment[1]} points at a live environment`);
			}
			const host = value.includes("@") ? value.split("@").pop() : value;
			if (host && !token.includes("://") && DOMAIN_LIKE.test(host)) {
				live(`${JSON.stringify(value)} names an external host`);
			}
			if (isRepoLocalTarget(token)) hasTarget = true;
		}
		segment.forEach((token, index) => {
			const flag = /^(--?[\w-]+)=(.*)$/.exec(token);
			const name = flag?.[1] ?? token;
			const value = flag ? flag[2] : segment[index + 1];
			if (ENV_FLAG.test(name) && value && LIVE_WORD.test(value)) {
				live(`${name} selects a live environment`);
			}
		});

		const words = stripPrefix(segment);
		const [name, ...args] = words;
		if (!name) continue;
		if (HIDDEN_COMMANDS.has(name)) {
			reasons.push(`${name} hides what runs, so the command cannot be checked`);
		}
		if (
			name === "find" &&
			args.some(
				(arg) =>
					arg === "-exec" ||
					arg === "-execdir" ||
					arg === "-ok" ||
					arg === "-okdir",
			)
		) {
			reasons.push(
				"find -exec hides what runs, so the command cannot be checked",
			);
		}
		for (const interpreter of INLINE_CODE_INTERPRETERS) {
			if (
				interpreter.names.test(name) &&
				args.some(
					(arg) =>
						interpreter.flags.has(arg) ||
						[...interpreter.flags].some((flag) => arg.startsWith(`${flag}=`)),
				)
			) {
				reasons.push(
					`${name} inline code execution hides what runs, so the command cannot be checked`,
				);
			}
		}
		if (SHELLS.has(name)) {
			const hasStdinRedirect = segment.some(
				(token) => token === "<" || token.startsWith("<"),
			);
			const firstScriptArg = args.find((arg) => !arg.startsWith("-"));
			if (args.includes("-c")) {
				reasons.push(
					`${name} -c hides what runs, so the command cannot be checked`,
				);
			} else if (
				hasStdinRedirect ||
				!firstScriptArg ||
				!isRepoLocalTarget(firstScriptArg)
			) {
				reasons.push(
					`${name} without a repo-local script path hides what runs, so the command cannot be checked`,
				);
			}
		}
		for (const word of words) {
			const base = word.includes("/") ? (word.split("/").pop() ?? word) : word;
			if (REMOTE_SHELLS.has(base)) {
				live(`${base} reaches another machine`);
			}
			if (ENVIRONMENT_CLIS.has(base)) {
				live(`${base} acts on live infrastructure`);
			}
			if (DATABASE_CLIENTS.has(base)) {
				const hosts = [
					...hostFlagValues(args),
					...args.flatMap((arg) => arg.match(URL_PATTERN) ?? []).map(urlHost),
				];
				if (hosts.length === 0 || !hosts.every(isLoopbackHost)) {
					live(`${base} needs an explicit loopback host, never a remote one`);
				}
			}
		}
		if (HTTP_CLIENTS.has(name)) {
			const urls = args.flatMap((arg) => arg.match(URL_PATTERN) ?? []);
			if (urls.length === 0) {
				live(`${name} needs an explicit loopback URL`);
			}
		}
		if (SYSTEM_COMMANDS.has(name)) {
			reasons.push(`${name} changes the system, not the worktree`);
		}
		if (UNBOUNDED_COMMANDS.has(name)) {
			reasons.push(`${name} does not run to a bounded end`);
		}
		if (args.includes("--watch") || args.includes("--follow")) {
			reasons.push("a watch or follow mode does not run to a bounded end");
		}
		if (name === "tail" && args.some((arg) => /^-[a-zA-Z]*[fF]/.test(arg))) {
			reasons.push("tail -f does not run to a bounded end");
		}
		if (
			name === "rm" &&
			args.some((arg) => /^-[a-zA-Z]*[rR]/.test(arg) || arg === "--recursive")
		) {
			reasons.push("a recursive rm is destructive");
		}
		if (
			[
				"npm",
				"yarn",
				"pnpm",
				"bun",
				"docker",
				"cargo",
				"gem",
				"twine",
			].includes(name) &&
			args.some((arg) => ["publish", "push", "login", "deploy"].includes(arg))
		) {
			live(
				`${name} ${args.find((arg) => ["publish", "push", "login", "deploy"].includes(arg))} reaches a live registry or environment`,
			);
		}
		if (name === "git") {
			let index = 0;
			while (index < args.length && (args[index] as string).startsWith("-")) {
				const flag = args[index] as string;
				if (
					flag === "-C" ||
					flag.startsWith("--git-dir") ||
					flag.startsWith("--work-tree")
				) {
					reasons.push(`git ${flag} points git outside the worktree`);
				}
				index += flag === "-C" || flag === "-c" ? 2 : 1;
			}
			const sub = args[index];
			const rest = args.slice(index + 1);
			if (sub && GIT_NETWORK.has(sub)) {
				if (sub === "push") reasons.push("git push changes a shared remote");
				else live(`git ${sub} reaches a remote`);
			}
			if (sub === "reset" && rest.includes("--hard")) {
				reasons.push("git reset --hard discards work");
			}
			if (sub === "clean") reasons.push("git clean deletes files");
			if (sub === "worktree") {
				reasons.push("git worktree changes the checkout layout");
			}
		}
	}

	if (!hasTarget) {
		reasons.push(
			"the command names no repo-local target (a relative test, script, or source path)",
		);
	}
	const unique = [...new Set(reasons)];
	return { valid: unique.length === 0, liveProbe, reasons: unique };
}

export interface WorktreeIsolation {
	isolated: boolean;
	reasons: string[];
}

function resolved(path: string): string {
	const clean = normalize(path);
	return existsSync(clean) ? realpathSync(clean) : clean;
}

function inside(parent: string, child: string): boolean {
	const rel = relative(parent, child);
	return (
		rel === "" ||
		(!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))
	);
}

export function checkWorktreeIsolation(
	worktreePath: string,
	repoRoot: string,
): WorktreeIsolation {
	const reasons: string[] = [];
	for (const [label, path] of [
		["worktreePath", worktreePath],
		["repoRoot", repoRoot],
	] as const) {
		if (!path || !isAbsolute(path)) {
			reasons.push(`${label} must be an absolute path`);
		}
		if (/[\n\r\0]/.test(path))
			reasons.push(`${label} holds a line break or NUL`);
		if (path.split(/[/\\]/).some((part) => part === ".." || part === ".")) {
			reasons.push(`${label} holds a . or .. segment`);
		}
	}
	if (reasons.length > 0) return { isolated: false, reasons };
	if (existsSync(worktreePath) && lstatSync(worktreePath).isSymbolicLink()) {
		return {
			isolated: false,
			reasons: [
				"worktreePath is a symlink, so it may lead back to the primary checkout",
			],
		};
	}
	const worktree = resolved(worktreePath);
	const root = resolved(repoRoot);
	if (worktree === root) {
		reasons.push(
			"the repro ran in the primary checkout, not an isolated worktree",
		);
	} else if (inside(root, worktree)) {
		reasons.push("the worktree sits inside the primary checkout");
	} else if (inside(worktree, root)) {
		reasons.push("the worktree contains the primary checkout");
	}
	return { isolated: reasons.length === 0, reasons };
}

const SEVERITIES = ["Critical", "High", "Medium", "Low"] as const;
export type ProofSeverity = (typeof SEVERITIES)[number];

const RepoPath = z
	.string()
	.min(1)
	.refine(
		(path) =>
			!path.startsWith("/") &&
			!path.split(/[/\\]/).includes("..") &&
			!/[\n\r\0]/.test(path),
		"must be a repo-relative path with no .. segment",
	);

export const ProofByRunCandidate = z
	.object({
		id: z.string().min(1),
		title: z.string().min(1),
		severity: z.enum(SEVERITIES),
		path: RepoPath,
		reproCommand: z.string(),
		worktreePath: z.string(),
		repoRoot: z.string(),
		observedExitCode: z.number().int(),
		observedOutput: z.string(),
		expectedFailureObserved: z.boolean(),
		probedLiveEnv: z.boolean().optional(),
	})
	.strict();

export type ProofByRunCandidate = z.input<typeof ProofByRunCandidate>;

export type ProofByRunVerdictName =
	| "verified-blocking"
	| "verified-nonblocking"
	| "unverified-downgraded"
	| "rejected";

export interface ProofByRunVerdict {
	id: string;
	title: string;
	path: string;
	verdict: ProofByRunVerdictName;
	claimedSeverity: ProofSeverity;
	severity: ProofSeverity | null;
	blocking: boolean;
	reasons: string[];
	proof?: { command: string; exitCode: number; output: string };
}

export const MAX_PROOF_OUTPUT = 4000;

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal escapes from captured output
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: drops control bytes other than tab and newline
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

export function scrubProofOutput(
	output: string,
	paths: { worktreePath?: string; repoRoot?: string } = {},
): string {
	let text = output
		.replace(ANSI, "")
		.replace(/\r\n?/g, "\n")
		.replace(CONTROL, "");
	for (const [path, label] of [
		[paths.worktreePath, "<worktree>"],
		[paths.repoRoot, "<repo>"],
	] as const) {
		if (path && path.length > 1) text = text.split(path).join(label);
	}
	text = text
		.replace(
			/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
			"[redacted private key]",
		)
		.replace(
			/\b(authorization\s*:\s*)(bearer\s+|basic\s+)?\S+/gi,
			"$1[redacted]",
		)
		.replace(/\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]")
		.replace(
			/\b([\w-]*(?:token|secret|password|passwd|api[_-]?key|access[_-]?key)[\w-]*)(\s*[=:]\s*)("?)[^\s"]+\3/gi,
			"$1$2[redacted]",
		)
		.replace(/\bAKIA[0-9A-Z]{16}\b/g, "[redacted key id]");
	text = text.trim();
	return text.length > MAX_PROOF_OUTPUT
		? text.slice(text.length - MAX_PROOF_OUTPUT)
		: text;
}

export function adjudicateProofByRunCandidate(
	input: unknown,
): ProofByRunVerdict {
	const result = ProofByRunCandidate.safeParse(input);
	if (!result.success) {
		const issues = result.error.issues
			.map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`)
			.join("; ");
		throw new Error(`the proof-by-run candidate is malformed (${issues})`);
	}
	const candidate = result.data;
	const base = {
		id: candidate.id,
		title: candidate.title,
		path: candidate.path,
		claimedSeverity: candidate.severity,
	};
	const rejected = (reasons: string[]): ProofByRunVerdict => ({
		...base,
		verdict: "rejected",
		severity: null,
		blocking: false,
		reasons,
	});

	if (candidate.probedLiveEnv === true) {
		return rejected([
			"the repro probed a live external environment, which review never does",
		]);
	}
	const command = validateReproCommand(candidate.reproCommand);
	if (!command.valid) return rejected(command.reasons);
	const isolation = checkWorktreeIsolation(
		candidate.worktreePath,
		candidate.repoRoot,
	);
	if (!isolation.isolated) return rejected(isolation.reasons);

	const output = scrubProofOutput(candidate.observedOutput, candidate);
	const downgrade = (reason: string): ProofByRunVerdict => ({
		...base,
		verdict: "unverified-downgraded",
		severity: "Low",
		blocking: false,
		reasons: [reason],
	});
	if (!candidate.expectedFailureObserved) {
		return downgrade(
			"the repro ran but did not show the claimed failure, so the claim has no executable proof",
		);
	}
	if (!output) {
		return downgrade(
			"the repro left no output after scrubbing, so the observed failure cannot be shown",
		);
	}
	const blocking = candidate.severity !== "Low";
	return {
		...base,
		verdict: blocking ? "verified-blocking" : "verified-nonblocking",
		severity: candidate.severity,
		blocking,
		reasons: [
			"a repo-local repro in an isolated worktree showed the claimed failure",
		],
		proof: {
			command: candidate.reproCommand.trim(),
			exitCode: candidate.observedExitCode,
			output,
		},
	};
}

const USAGE = [
	"usage: proof-by-run plan <input.json>",
	"       proof-by-run validate-command <command>",
	"       proof-by-run adjudicate <candidate.json>",
].join("\n");

export function proofByRunHelp(): string {
	return helpText({
		usage: USAGE.replace(/^usage: /, "")
			.split("\n")
			.map((line) => line.trim()),
		inputs: {
			plan: ProofByRunPlanInput,
			adjudicate: ProofByRunCandidate,
			"validate-command": null,
		},
		notes: [
			"A field marked ? is optional. validate-command exits 0 when the command is accepted and 3 when it is refused.",
		],
	});
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (isHelpRequest(args)) {
		console.log(proofByRunHelp());
		process.exit(0);
	}
	const [first, ...rest] = args;
	try {
		if (first === "plan" && rest.length === 1) {
			const input = ProofByRunPlanInput.parse(
				await Bun.file(rest[0] as string).json(),
			);
			console.log(JSON.stringify(shouldEnableProofByRun(input), null, 2));
		} else if (first === "validate-command" && rest.length > 0) {
			const check = validateReproCommand(rest.join(" "));
			console.log(JSON.stringify(check, null, 2));
			process.exit(check.valid ? 0 : 3);
		} else if (first === "adjudicate" && rest.length === 1) {
			const candidate = await Bun.file(rest[0] as string).json();
			console.log(
				JSON.stringify(adjudicateProofByRunCandidate(candidate), null, 2),
			);
		} else {
			console.error(USAGE);
			process.exit(2);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
