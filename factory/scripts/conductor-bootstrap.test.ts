import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootstrapFacts } from "./conductor-bootstrap";
import { createSpendRecord, writeSpend } from "./run-spend";
import { freezeAgainstLiveConstitution } from "./sdlc-constitution";

const script = join(import.meta.dir, "conductor-bootstrap.ts");
const HUMAN_OWNED = [
	"merge",
	"tracker-close",
	"release-risk",
	"gate-override",
	"skill-install",
];

function draft(runId: string) {
	return {
		version: 1,
		runId,
		planVersion: 1,
		goal: "Show spend",
		scope: ["Add a panel"],
		nonGoals: ["Billing"],
		tickets: [
			{
				key: "WORK-2101",
				title: "Add a panel",
				acceptance: ["Given costs, when loaded, then grouped"],
				blockedBy: [],
			},
		],
		permittedWrites: ["implementation", "tests", "gates"],
		humanOwned: HUMAN_OWNED,
		approval: { who: "operator", words: "yes", at: "2026-10-18T00:00:00.000Z" },
	};
}

function stateRoot(): string {
	const root = mkdtempSync(join(tmpdir(), "bootstrap-"));
	mkdirSync(join(root, "runs"), { recursive: true });
	return root;
}

async function run(
	root: string,
	env: Record<string, string>,
	args: string[] = ["LOCAL-9", "WORK-2101", "[groomed]"],
) {
	const proc = Bun.spawn(["bun", script, root, ...args], {
		env: { ...process.env, DELIVERY_STATE_ROOT: root, ...env },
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

describe("conductor bootstrap", () => {
	test("an active run prints next action, spend, and contract identity", async () => {
		const root = stateRoot();
		const frozen = freezeAgainstLiveConstitution(draft("LOCAL-9") as never);
		writeFileSync(
			join(root, "runs", "LOCAL-9.run-contract.json"),
			JSON.stringify(frozen),
		);
		await writeSpend(
			root,
			"LOCAL-9",
			0,
			createSpendRecord({ runId: "LOCAL-9", limit: 10, unit: "dispatches" }),
		);
		const facts = await bootstrapFacts({
			repoRoot: root,
			runId: "LOCAL-9",
			args: "WORK-2101",
			status: "[executing]",
			env: {
				DELIVERY_STATE_ROOT: root,
				BUDGET_MODE: "report",
				BUDGET_LIMIT: "10",
			},
		});
		expect(facts.runId).toBe("LOCAL-9");
		expect(facts.nextAction.kind).toBe("stop");
		expect(facts.spend).toMatchObject({
			mode: "report",
			recorded: true,
			spent: 0,
			ceiling: 10,
		});
		expect(facts.contract).toEqual({
			path: join(root, "runs", "LOCAL-9.run-contract.json"),
			hash: frozen.contractHash,
		});
	});

	test("budget off prints null spend and still prints next action", async () => {
		const root = stateRoot();
		const out = await run(root, { BUDGET_MODE: "off" });
		expect(out.code).toBe(0);
		const facts = JSON.parse(out.stdout);
		expect(facts.spend).toBeNull();
		expect(facts.contract).toBeNull();
		expect(facts.nextAction.kind).toBeDefined();
	});

	test("a tampered contract fails closed with no output", async () => {
		const root = stateRoot();
		const frozen = freezeAgainstLiveConstitution(draft("LOCAL-9") as never);
		writeFileSync(
			join(root, "runs", "LOCAL-9.run-contract.json"),
			JSON.stringify({ ...frozen, goal: "something else" }),
		);
		const out = await run(root, { BUDGET_MODE: "off" });
		expect(out.code).toBe(1);
		expect(out.stdout).toBe("");
		expect(out.stderr).toContain("conductor bootstrap failed");
	});

	test("an unsafe run id and missing arguments fail closed", async () => {
		const root = stateRoot();
		expect((await run(root, {}, ["../x", "WORK-2101", "-"])).code).toBe(1);
		expect((await run(root, {}, [])).code).toBe(2);
	});
});
