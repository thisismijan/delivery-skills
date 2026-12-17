import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	REQUIRED_TRAJECTORIES,
	type TrajectoryFixture,
	type TrajectoryStep,
	checkTrajectory,
	loadFixtures,
	stepLabel,
	workflowMismatches,
} from "./trajectory-check";

const script = join(import.meta.dir, "trajectory-check.ts");

function fixtureFor(id: string): TrajectoryFixture {
	const fixture = loadFixtures().find((f) => f.id === id);
	if (!fixture) throw new Error(`no fixture ${id}`);
	return fixture;
}

function trace(id: string): string[] {
	return fixtureFor(id).steps.map(
		(step) =>
			`bun "\${FACTORY_ROOT}/scripts/${step.script}" ${step.args ?? ""} <arg>`,
	);
}

async function cli(args: string[]) {
	const proc = Bun.spawn(["bun", script, ...args], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { stdout, stderr, code };
}

describe("trajectory check", () => {
	test("the required fixtures are present", () => {
		expect(
			loadFixtures()
				.map((f) => f.id)
				.sort(),
		).toEqual([...REQUIRED_TRAJECTORIES].sort());
	});

	for (const id of REQUIRED_TRAJECTORIES) {
		test(`a complete trace passes ${id}`, () => {
			expect(checkTrajectory(fixtureFor(id), trace(id))).toEqual({ ok: true });
		});
	}

	test("a trace without the spend preflight fails and names the step", () => {
		const fixture = fixtureFor("spend-before-fan-out");
		const partial = trace("spend-before-fan-out").filter(
			(l) => !l.includes("run-spend.ts"),
		);
		expect(checkTrajectory(fixture, partial)).toEqual({
			ok: false,
			missing: ["scripts/run-spend.ts preflight-batch"],
		});
	});

	test("a holdout-before-publish trace without bar-guard fails and names the step", () => {
		const fixture = fixtureFor("holdout-before-publish");
		const partial = trace("holdout-before-publish").filter(
			(l) => !l.includes("bar-guard.ts"),
		);
		expect(checkTrajectory(fixture, partial)).toEqual({
			ok: false,
			missing: ["scripts/bar-guard.ts"],
		});
	});

	test("steps out of order fail", () => {
		const fixture = fixtureFor("land-through-gate");
		const result = checkTrajectory(
			fixture,
			[...trace("land-through-gate")].reverse(),
		);
		expect(result.ok).toBe(false);
	});

	test("an argument must match as a whole word", () => {
		const fixture = fixtureFor("land-through-gate");
		const lines = [
			"scripts/forge-provider.ts reader x",
			"scripts/forge-provider.ts landing x",
		];
		expect(checkTrajectory(fixture, lines).ok).toBe(false);
	});

	test("the command exits non-zero and names the missing step", async () => {
		const dir = mkdtempSync(join(tmpdir(), "trajectory-"));
		const path = join(dir, "trace.json");
		writeFileSync(path, JSON.stringify(["scripts/config.ts ready-wave x"]));
		const failed = await cli(["check", "spend-before-fan-out", path]);
		expect(failed.code).toBe(1);
		expect(failed.stderr).toContain(
			"missing step: scripts/run-spend.ts preflight-batch",
		);
		writeFileSync(path, JSON.stringify(trace("spend-before-fan-out")));
		expect((await cli(["check", "spend-before-fan-out", path])).code).toBe(0);
		expect((await cli(["list"])).stdout.split("\n")).toContain(
			"land-through-gate",
		);
	});

	test("every fixture step is named by a workflow it points at", () => {
		for (const fixture of loadFixtures()) {
			expect(workflowMismatches(fixture)).toEqual([]);
		}
	});

	test("a workflow that drops a mandated script is reported", () => {
		const fixture = fixtureFor("spend-before-fan-out");
		const mismatches = workflowMismatches(
			fixture,
			() => "scripts/config.ts ready-wave only",
		);
		expect(mismatches).toEqual([
			expect.stringContaining(stepLabel(fixture.steps[1] as TrajectoryStep)),
		]);
	});
});
