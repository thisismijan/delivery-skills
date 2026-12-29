import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export const TRAJECTORY_FIXTURE_DIR = join(
	import.meta.dir,
	"trajectory-fixtures",
);
export const PACK_ROOT = join(import.meta.dir, "..", "..");

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const TRAJECTORY_CHECK_INVOCATION =
	"scripts/trajectory-check.ts list|check <fixture-id> <trace.json>";

export const REQUIRED_TRAJECTORIES = [
	"freeze-before-mutate",
	"spend-before-fan-out",
	"holdout-before-publish",
	"execute-gates-before-publish",
	"quick-gate-before-publish",
	"land-through-gate",
	"query-before-dispatch",
] as const;

export const TrajectoryFixture = z
	.object({
		id: z.string().min(1),
		description: z.string().min(1),
		steps: z
			.array(
				z.object({
					script: z.string().min(1),
					args: z.string().min(1).optional(),
				}),
			)
			.min(1),
		workflows: z.array(z.string().min(1)).min(1),
	})
	.strict();
export type TrajectoryFixture = z.infer<typeof TrajectoryFixture>;
export type TrajectoryStep = TrajectoryFixture["steps"][number];

export function stepLabel(step: TrajectoryStep): string {
	return step.args
		? `scripts/${step.script} ${step.args}`
		: `scripts/${step.script}`;
}

export function loadFixtures(
	dir = TRAJECTORY_FIXTURE_DIR,
): TrajectoryFixture[] {
	return readdirSync(dir)
		.filter((name) => name.endsWith(".json"))
		.sort()
		.map((name) =>
			TrajectoryFixture.parse(
				JSON.parse(readFileSync(join(dir, name), "utf8")),
			),
		);
}

function stepMatches(step: TrajectoryStep, invocation: string): boolean {
	const at = invocation.indexOf(`scripts/${step.script}`);
	if (at < 0) return false;
	if (!step.args) return true;
	return invocation
		.slice(at + `scripts/${step.script}`.length)
		.split(/\s+/)
		.filter(Boolean)
		.some((word) => word.replace(/^["']|["']$/g, "") === step.args);
}

export type TrajectoryResult = { ok: true } | { ok: false; missing: string[] };

/** The trace is the ordered list of command lines the run executed. */
export function checkTrajectory(
	fixture: TrajectoryFixture,
	trace: readonly string[],
): TrajectoryResult {
	const missing: string[] = [];
	let cursor = 0;
	for (const step of fixture.steps) {
		let found = -1;
		for (let i = cursor; i < trace.length; i++) {
			if (stepMatches(step, trace[i] as string)) {
				found = i;
				break;
			}
		}
		if (found < 0) missing.push(stepLabel(step));
		else cursor = found + 1;
	}
	return missing.length === 0 ? { ok: true } : { ok: false, missing };
}

function docLabel(step: TrajectoryStep): string {
	return step.args ? `${step.script} ${step.args}` : step.script;
}

function normalise(text: string): string {
	return text.replace(/["'`]/g, "").replace(/\s+/g, " ");
}

/** Steps the fixture requires that none of its named workflows mention. */
export function workflowMismatches(
	fixture: TrajectoryFixture,
	read: (file: string) => string = (file) =>
		readFileSync(join(PACK_ROOT, file), "utf8"),
): string[] {
	const docs = fixture.workflows.map((file) => normalise(read(file)));
	return fixture.steps
		.filter((step) => !docs.some((doc) => doc.includes(docLabel(step))))
		.map(
			(step) =>
				`${fixture.id}: ${fixture.workflows.join(", ")} no longer names ${stepLabel(step)}`,
		);
}

if (import.meta.main) {
	const [command, id, tracePath] = process.argv.slice(2);
	if (command === "list") {
		for (const fixture of loadFixtures()) console.log(fixture.id);
	} else if (command === "check" && id && tracePath) {
		const fixture = loadFixtures().find((f) => f.id === id);
		if (!fixture) {
			console.error(`unknown trajectory fixture: ${id}`);
			process.exit(2);
		}
		const trace = z
			.array(z.string())
			.parse(JSON.parse(readFileSync(tracePath, "utf8")));
		const result = checkTrajectory(fixture, trace);
		if (!result.ok) {
			for (const step of result.missing) console.error(`missing step: ${step}`);
			process.exit(1);
		}
	} else {
		console.error(`usage: ${TRAJECTORY_CHECK_INVOCATION}`);
		process.exit(2);
	}
}
