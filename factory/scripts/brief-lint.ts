export const BRIEF_LINT_CHECK_INVOCATION = "scripts/brief-lint.ts check";

const REQUIRED = ["KEY", "GOAL", "SCOPE", "RULED-OUT", "CONTEXT"] as const;

const FIELD =
	/^(KEY|GOAL|SCOPE|RULED-OUT|CONTEXT|ACCEPTANCE|VERIFY|FORBIDDEN|START)\s+(.*)$/;

const LOG_TIMESTAMP =
	/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/;
const LOG_LEVEL = /^\s*(ERROR|WARN|WARNING|TRACE|FATAL|DEBUG)\b/;

export type BriefFields = Partial<Record<(typeof REQUIRED)[number], string>>;

function parseFields(text: string): { fields: BriefFields; issues: string[] } {
	const fields: BriefFields = {};
	const issues: string[] = [];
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

	return { fields, issues };
}

/** Returns human-readable problems; empty means the brief may be emitted. */
export function lintBrief(text: string): string[] {
	return parseFields(text).issues;
}

if (import.meta.main) {
	const [command, path] = process.argv.slice(2);
	if (command !== "check" || !path) {
		console.error(`usage: bun ${BRIEF_LINT_CHECK_INVOCATION} <brief.md>`);
		process.exit(2);
	}
	const text = await Bun.file(path).text();
	const issues = lintBrief(text);
	if (issues.length > 0) {
		for (const issue of issues) console.error(issue);
		process.exit(1);
	}
}
