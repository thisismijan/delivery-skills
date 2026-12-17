import { readFileSync } from "node:fs";
import { join } from "node:path";

// Critical stage workflows are the ones an operator or auto follows step by
// step. A step with no way to check its result, or a failure with only a blind
// retry, makes a run stall or loop. Growing or shrinking this list is a
// deliberate change.
export const PACK_ROOT = join(import.meta.dir, "..", "..");

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const SKILL_QUALITY_CHECK_INVOCATION = "scripts/skill-quality.ts check";

export type WorkflowQualitySpec = {
	/** Path from the pack root. */
	file: string;
	/** Headings whose numbered items or numbered subheadings are the steps. */
	stepSections: string[];
};

export const SKILL_QUALITY_ALLOWLIST: WorkflowQualitySpec[] = [
	{
		file: "skills/delivery/workflows/auto.md",
		stepSections: ["Start", "The loop"],
	},
	{
		file: "skills/delivery/workflows/pipeline-monitoring.md",
		stepSections: ["Wait without polling"],
	},
	{
		file: "skills/delivery/workflows/ticket-to-mr.md",
		stepSections: ["Steps"],
	},
	{
		file: "skills/delivery/workflows/mr-review-to-ready.md",
		stepSections: ["Steps"],
	},
	{
		file: "skills/delivery/workflows/quick.md",
		stepSections: ["Steps"],
	},
	{
		file: "skills/delivery/workflows/debug.md",
		stepSections: ["Steps"],
	},
];

const VERIFY_CUE =
	/\bverify\b|\bcheck(?:s|ed)?\b|`[^`\n]*(?:\.ts|\.sh|\.json|\bbun\b)[^`\n]*`|```/i;

type Step = { number: string; title: string; body: string };

type Section = { level: number; title: string; body: string[] };

function sections(text: string): Section[] {
	const found: Section[] = [];
	let inFence = false;
	for (const line of text.split("\n")) {
		if (/^\s*```/.test(line)) inFence = !inFence;
		const heading = inFence ? null : line.match(/^(#{1,6})\s+(.*?)\s*$/);
		if (heading) {
			found.push({
				level: (heading[1] as string).length,
				title: heading[2] as string,
				body: [],
			});
		} else found.at(-1)?.body.push(line);
	}
	return found;
}

// A section's own text plus its subsections, up to the next heading of the
// same or a higher level.
function sectionText(all: Section[], index: number): string {
	const start = all[index] as Section;
	const lines = [...start.body];
	for (const next of all.slice(index + 1)) {
		if (next.level <= start.level) break;
		lines.push(`${"#".repeat(next.level)} ${next.title}`, ...next.body);
	}
	return lines.join("\n");
}

function stepsIn(all: Section[], index: number): Step[] {
	const start = all[index] as Section;
	const steps: Step[] = [];
	for (const [offset, sub] of all.slice(index + 1).entries()) {
		if (sub.level <= start.level) break;
		const numbered = sub.title.match(/^(\d+)\.\s+(.*)$/);
		if (numbered)
			steps.push({
				number: numbered[1] as string,
				title: numbered[2] as string,
				body: sectionText(all, index + 1 + offset),
			});
	}
	let current: Step | undefined;
	let inFence = false;
	for (const line of start.body) {
		const item = inFence ? null : line.match(/^(\d+)\.\s+(.*)$/);
		if (/^\s*```/.test(line)) inFence = !inFence;
		if (item) {
			current = {
				number: item[1] as string,
				title: item[2] as string,
				body: line,
			};
			steps.push(current);
		} else if (current && (inFence || /^\s+\S/.test(line) || line === "")) {
			current.body += `\n${line}`;
		} else if (current && !/^\d+\./.test(line)) {
			current.body += `\n${line}`;
			if (line.trim() === "") current = undefined;
		}
	}
	return steps;
}

function stepTitle(step: Step): string {
	const first = step.title.replace(/\*\*/g, "").trim();
	const sentence = first.match(/^.*?[.:](?=\s|$)/)?.[0] ?? first;
	return sentence.length > 60 ? `${sentence.slice(0, 57)}...` : sentence;
}

function recoveryIssues(file: string, all: Section[]): string[] {
	const missing = `${file}: no \`## Error recovery\` section with a Failure | Fix table.`;
	const index = all.findIndex(
		(s) => s.level === 2 && s.title.toLowerCase() === "error recovery",
	);
	if (index < 0) return [missing];
	const rows = sectionText(all, index)
		.split("\n")
		.filter((line) => line.trim().startsWith("|"))
		.map((line) =>
			line
				.trim()
				.replace(/^\||\|$/g, "")
				.split("|")
				.map((cell) => cell.trim()),
		);
	const [header, divider, ...body] = rows;
	const failureColumn = header?.findIndex((c) => c.toLowerCase() === "failure");
	const fixColumn = header?.findIndex((c) => c.toLowerCase() === "fix");
	const isDivider = divider?.every((c) => /^:?-+:?$/.test(c));
	if (
		failureColumn === undefined ||
		fixColumn === undefined ||
		failureColumn < 0 ||
		fixColumn < 0 ||
		!isDivider ||
		body.length === 0
	)
		return [missing];
	const issues: string[] = [];
	for (const row of body) {
		const failure = row[failureColumn] ?? "";
		const fix = (row[fixColumn] ?? "").replace(/[.!\s]+$/g, "").toLowerCase();
		if (fix === "try again" || fix === "")
			issues.push(
				`${file}: recovery row "${failure}" has only "${fix === "" ? "" : "try again"}" as its fix. Name a script, command, or escalate path.`,
			);
	}
	return issues;
}

export function workflowQualityIssues(
	spec: WorkflowQualitySpec,
	text: string,
): string[] {
	const all = sections(text);
	const issues: string[] = [];
	for (const name of spec.stepSections) {
		const index = all.findIndex(
			(s) => s.title.toLowerCase() === name.toLowerCase(),
		);
		const steps = index < 0 ? [] : stepsIn(all, index);
		if (steps.length === 0) {
			issues.push(`${spec.file}: section "${name}" has no numbered steps.`);
			continue;
		}
		for (const step of steps)
			if (!VERIFY_CUE.test(step.body))
				issues.push(
					`${spec.file}: step ${step.number} (${stepTitle(step)}) has no soft verify. Add a command, script, or \`Verify:\` cue.`,
				);
	}
	return [...issues, ...recoveryIssues(spec.file, all)];
}

export function checkAllowlist(
	read: (path: string) => string = (path) => readFileSync(path, "utf8"),
	allowlist = SKILL_QUALITY_ALLOWLIST,
): string[] {
	return allowlist.flatMap((spec) =>
		workflowQualityIssues(spec, read(join(PACK_ROOT, spec.file))),
	);
}

if (import.meta.main) {
	const [command] = process.argv.slice(2);
	if (command === "check") {
		const issues = checkAllowlist();
		for (const issue of issues) console.error(issue);
		process.exit(issues.length > 0 ? 1 : 0);
	} else {
		console.error(`usage: ${SKILL_QUALITY_CHECK_INVOCATION}`);
		process.exit(2);
	}
}
