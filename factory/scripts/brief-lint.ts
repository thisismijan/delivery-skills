import { posix } from "node:path";

export const BRIEF_LINT_CHECK_INVOCATION = "scripts/brief-lint.ts check";

export interface BriefLintOptions {
	hostDispatch?: boolean;
	workersDir?: string;
	repoRoot?: string;
}

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

const REQUIRED = ["KEY", "GOAL", "SCOPE", "RULED-OUT", "CONTEXT"] as const;

const FIELD =
	/^(KEY|GOAL|SCOPE|RULED-OUT|CONTEXT|ACCEPTANCE|VERIFY|FORBIDDEN|START|WORKTREE|JOURNAL)\s+(.*)$/;

const LOG_TIMESTAMP =
	/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/;
const LOG_LEVEL = /^\s*(ERROR|WARN|WARNING|TRACE|FATAL|DEBUG)\b/;

export type BriefFields = Partial<Record<(typeof REQUIRED)[number], string>>;

type HostField = "WORKTREE" | "JOURNAL";

function parseFields(text: string): {
	fields: BriefFields;
	issues: string[];
	host: Partial<Record<HostField, string>>;
	duplicates: HostField[];
} {
	const fields: BriefFields = {};
	const issues: string[] = [];
	const host: Partial<Record<HostField, string>> = {};
	const duplicates: HostField[] = [];
	let current: (typeof REQUIRED)[number] | "OTHER" | null = null;
	let inFence = false;
	const contextLines: string[] = [];

	for (const raw of text.split("\n")) {
		const line = raw.replace(/\s+$/, "");
		if (/^\s*```/.test(line)) {
			inFence = !inFence;
			if (current === "CONTEXT") {
				issues.push("CONTEXT must not contain a fenced code block");
			}
			continue;
		}
		const match = inFence ? null : line.match(FIELD);
		if (match) {
			const name = match[1] as string;
			const rest = (match[2] ?? "").trim();
			if ((REQUIRED as readonly string[]).includes(name)) {
				current = name as (typeof REQUIRED)[number];
				fields[current] = rest;
				if (current === "CONTEXT" && rest) contextLines.push(rest);
			} else {
				current = "OTHER";
				if (name === "WORKTREE" || name === "JOURNAL") {
					if (host[name] !== undefined) duplicates.push(name);
					else host[name] = rest;
				}
			}
			continue;
		}
		if (current === "CONTEXT" && line.trim() !== "") {
			contextLines.push(line.trim());
			const existing = fields.CONTEXT ?? "";
			fields.CONTEXT = existing ? `${existing}\n${line.trim()}` : line.trim();
		}
	}

	for (const name of REQUIRED) {
		if (!fields[name] || fields[name]?.trim() === "") {
			issues.push(`missing ${name}`);
		}
	}

	for (const line of contextLines) {
		if (LOG_TIMESTAMP.test(line) || LOG_LEVEL.test(line)) {
			issues.push("CONTEXT must not paste log bodies");
			break;
		}
	}

	return { fields, issues, host, duplicates };
}

// An absolute path in normal form. It may hold spaces, because the default
// state root sits inside the repository path.
function pathProblem(name: HostField, value: string): string | null {
	if (value === "") return `missing ${name}`;
	// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
	if (/[\u0000-\u001f\u007f]/.test(value)) {
		return `${name} must not contain a control character`;
	}
	if (!value.startsWith("/")) return `${name} must be an absolute path`;
	if (
		posix.normalize(value) !== value ||
		(value.length > 1 && value.endsWith("/"))
	) {
		return `${name} must be a normalized path (no . or .. segment, doubled or trailing slash)`;
	}
	return null;
}

function pinDir(value: string): string {
	return posix.normalize(value).replace(/(.)\/+$/, "$1");
}

function hostDispatchIssues(
	parsed: ReturnType<typeof parseFields>,
	options: BriefLintOptions,
): string[] {
	const issues: string[] = [];
	for (const [flag, pin] of [
		["--repo-root", options.repoRoot],
		["--workers-dir", options.workersDir],
	] as const) {
		if (pin !== undefined && !pin.startsWith("/")) {
			issues.push(`${flag} must be an absolute path`);
		}
	}
	for (const name of parsed.duplicates) issues.push(`duplicate ${name}`);
	const worktree = parsed.host.WORKTREE;
	const journal = parsed.host.JOURNAL;
	const worktreeIssue = pathProblem("WORKTREE", worktree ?? "");
	if (worktreeIssue) issues.push(worktreeIssue);
	else if (
		options.repoRoot !== undefined &&
		worktree === pinDir(options.repoRoot)
	) {
		issues.push("WORKTREE must not be the repository root");
	}
	const journalIssue = pathProblem("JOURNAL", journal ?? "");
	if (journalIssue) {
		issues.push(journalIssue);
		return issues;
	}
	const key = (parsed.fields.KEY ?? "").split(/\s+/)[0] ?? "";
	const parts = (journal ?? "").split("/");
	const file = parts[parts.length - 1];
	const run = parts[parts.length - 2];
	if (file !== `${key}.md` || parts[parts.length - 3] !== "workers") {
		issues.push(
			`JOURNAL must end in /workers/<run-id>/${key}.md for this brief's key`,
		);
	} else if (run === undefined || !RUN_ID.test(run)) {
		issues.push("JOURNAL has an invalid run id folder");
	}
	if (
		options.workersDir !== undefined &&
		journal !== `${pinDir(options.workersDir)}/${key}.md`
	) {
		issues.push(
			`JOURNAL must be exactly ${pinDir(options.workersDir)}/${key}.md (the workers-dir pin)`,
		);
	}
	return issues;
}

/** Returns human-readable problems; empty means the brief may be emitted. */
export function lintBrief(
	text: string,
	options: BriefLintOptions = {},
): string[] {
	const parsed = parseFields(text);
	if (!options.hostDispatch) return parsed.issues;
	return [...parsed.issues, ...hostDispatchIssues(parsed, options)];
}

function parseArgs(
	args: string[],
): { path: string; options: BriefLintOptions } | null {
	const [command, path, ...rest] = args;
	if (command !== "check" || !path) return null;
	const options: BriefLintOptions = {};
	for (let index = 0; index < rest.length; index++) {
		const flag = rest[index];
		if (flag === "--host-dispatch") {
			options.hostDispatch = true;
		} else if (flag === "--workers-dir" || flag === "--repo-root") {
			const value = rest[++index];
			if (!value || !value.startsWith("/")) return null;
			if (flag === "--workers-dir") {
				if (options.workersDir !== undefined) return null;
				options.workersDir = value;
			} else {
				if (options.repoRoot !== undefined) return null;
				options.repoRoot = value;
			}
		} else {
			return null;
		}
	}
	if (
		!options.hostDispatch &&
		(options.workersDir !== undefined || options.repoRoot !== undefined)
	) {
		return null;
	}
	return { path, options };
}

if (import.meta.main) {
	const parsed = parseArgs(process.argv.slice(2));
	if (!parsed) {
		console.error(
			`usage: bun ${BRIEF_LINT_CHECK_INVOCATION} <brief.md> [--host-dispatch [--workers-dir <abs-dir>] [--repo-root <abs-dir>]]`,
		);
		process.exit(2);
	}
	const text = await Bun.file(parsed.path).text();
	const issues = lintBrief(text, parsed.options);
	if (issues.length > 0) {
		for (const issue of issues) console.error(issue);
		process.exit(1);
	}
}
