import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	APPROACH_CONFIRMED_PHRASE,
	approachConfirmations,
	refusedApprovalSource,
} from "./feasibility-approval";

const RECORDED =
	'- 2026-12-01T16:09:10Z MDF-6993 — sign-in approach confirmed as proposed in the draft escalation note draft-mdf-6993: authorization code with PKCE, loopback redirect, endpoints from OIDC discovery on the published issuer, fake identity provider for tests — Sheikh Ahmed (operator) — "Confirm the sign-in approach as proposed for MDF-6993"';
const OTHER_KEY =
	'- 2026-12-01T16:10:00Z MDF-6994 — session approach confirmed: reuse the signed-in session — Sheikh Ahmed (operator) — "Confirm it for MDF-6994"';
const PLAN =
	'- 2026-12-01T15:30:34Z run — plan approved — Sheikh Ahmed (operator) — "approve the breakdown"';

function ledger(lines: string[]): string {
	return `# Run\n\n## Approvals\n\n${lines.join("\n")}\n\n## Stops\n`;
}

describe("approachConfirmations", () => {
	test("reads the recorded MDF-6993 line", () => {
		expect(approachConfirmations(ledger([RECORDED]), "MDF-6993")).toEqual([
			{
				line: RECORDED,
				time: "2026-12-01T16:09:10Z",
				key: "MDF-6993",
				approach:
					"sign-in approach confirmed as proposed in the draft escalation note draft-mdf-6993: authorization code with PKCE, loopback redirect, endpoints from OIDC discovery on the published issuer, fake identity provider for tests",
				confirmedBy: "Sheikh Ahmed (operator)",
				words: "Confirm the sign-in approach as proposed for MDF-6993",
			},
		]);
	});

	test("the phrase is the one the line format names", () => {
		expect(APPROACH_CONFIRMED_PHRASE).toBe("approach confirmed");
	});

	test("ignores lines that are not a confirmation for exactly that key", () => {
		const rejected = [
			OTHER_KEY,
			PLAN,
			'- 2026-12-01T15:30:34Z run — continuous-delivery: yes — Sheikh Ahmed (operator) — "/delivery auto MDF-6989"',
			RECORDED.replace("Z MDF-6993 —", "Z MDF-6993 at abc123 —"),
			RECORDED.replace("Z MDF-6993 —", "Z MDF-69930 —"),
			RECORDED.replace("approach confirmed", "approach proposed"),
			RECORDED.replace("2026-12-01T16:09:10Z", "2026-12-01"),
			RECORDED.replace(
				'"Confirm the sign-in approach as proposed for MDF-6993"',
				'""',
			),
			RECORDED.replace(" — Sheikh Ahmed (operator) —", " —"),
		];
		expect(approachConfirmations(ledger(rejected), "MDF-6993")).toEqual([]);
	});

	test("matches the phrase without regard to case", () => {
		const upper = RECORDED.replace("approach confirmed", "Approach Confirmed");
		expect(approachConfirmations(ledger([upper]), "MDF-6993")).toHaveLength(1);
	});
});

describe("refusedApprovalSource", () => {
	const journal = "/state/workers/MDF-6989/MDF-6993.md";

	test("refuses the run ledger and the journal itself for a worker", () => {
		expect(
			refusedApprovalSource("/state/runs/MDF-6989.md", journal),
		).not.toBeNull();
		expect(refusedApprovalSource(journal, journal)).not.toBeNull();
	});

	test("accepts the coordinator's approvals file for a worker", () => {
		expect(
			refusedApprovalSource(
				"/state/workers/MDF-6989/MDF-6993.approvals.md",
				journal,
			),
		).toBeNull();
	});

	test("accepts the run ledger outside a worker", () => {
		expect(
			refusedApprovalSource("/state/runs/MDF-6989.md", undefined),
		).toBeNull();
	});
});

describe("command line", () => {
	let root = "";
	let runLedger = "";
	let journal = "";
	let approvals = "";
	let workItem = "";

	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), "feasibility-approval-"));
		await mkdir(join(root, "runs"), { recursive: true });
		await mkdir(join(root, "workers", "MDF-6989"), { recursive: true });
		runLedger = join(root, "runs", "MDF-6989.md");
		journal = join(root, "workers", "MDF-6989", "MDF-6993.md");
		approvals = join(root, "workers", "MDF-6989", "MDF-6993.approvals.md");
		workItem = join(root, "work-item.json");
		await writeFile(runLedger, ledger([PLAN, RECORDED, OTHER_KEY]));
		await writeFile(journal, ledger([RECORDED]));
		await writeFile(
			workItem,
			JSON.stringify({
				version: 1,
				provider: "sample",
				ref: "MDF-6993",
				type: "story",
				title: "Sign in through the browser",
				body: "# Sign in\n\n## What to build\n\nSign in with OIDC.\n\n## Acceptance criteria\n\n- [ ] Given a browser, When the operator signs in, Then the session starts\n",
				blockedBy: [],
				notes: [],
			}),
		);
	});

	afterAll(async () => {
		await rm(root, { recursive: true, force: true });
	});

	async function run(
		script: string,
		args: string[],
		env: Record<string, string> = {},
	) {
		const base = Object.fromEntries(
			Object.entries(process.env).filter(
				(pair): pair is [string, string] =>
					pair[1] !== undefined && pair[0] !== "DELIVERY_WORKER_JOURNAL",
			),
		);
		const proc = Bun.spawn(["bun", join(import.meta.dir, script), ...args], {
			env: { ...base, ...env },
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

	test("extract prints only the key's confirmation lines, unchanged", async () => {
		const result = await run("feasibility-approval.ts", [
			"extract",
			runLedger,
			"MDF-6993",
		]);
		expect(result.code).toBe(0);
		expect(result.stdout).toBe(`## Approvals\n\n${RECORDED}\n`);
	});

	test("extract exits 1 when the key has no confirmation", async () => {
		const result = await run("feasibility-approval.ts", [
			"extract",
			runLedger,
			"MDF-6995",
		]);
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
	});

	test("extract refuses to run inside a worker", async () => {
		const result = await run(
			"feasibility-approval.ts",
			["extract", runLedger, "MDF-6993"],
			{ DELIVERY_WORKER_JOURNAL: journal },
		);
		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
	});

	test("a worker cannot hand the run ledger or its journal to the feasibility check", async () => {
		for (const source of [runLedger, journal]) {
			const result = await run("ticket-feasibility.ts", [workItem, source], {
				DELIVERY_WORKER_JOURNAL: journal,
			});
			expect(result.code).toBe(2);
			expect(result.stdout).toBe("");
		}
	});

	test("a worker reads the coordinator's approvals file", async () => {
		const extract = await run("feasibility-approval.ts", [
			"extract",
			runLedger,
			"MDF-6993",
		]);
		await writeFile(approvals, extract.stdout);
		const result = await run("ticket-feasibility.ts", [workItem, approvals], {
			DELIVERY_WORKER_JOURNAL: journal,
		});
		expect(result.code).toBe(0);
		const verdict = JSON.parse(result.stdout).verdict;
		expect(verdict.feasible).toBe("yes");
		expect(verdict.complexitySignal).toBe("high");
	});

	test("outside a worker the run ledger itself is read", async () => {
		const result = await run("ticket-feasibility.ts", [workItem, runLedger]);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout).verdict.feasible).toBe("yes");
		const none = await run("ticket-feasibility.ts", [workItem]);
		expect(none.code).toBe(0);
		expect(JSON.parse(none.stdout).verdict.feasible).toBe("needs_human");
	});
});
