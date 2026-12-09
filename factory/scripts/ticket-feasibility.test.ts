import { expect, test } from "bun:test";
import { routeAfterFeasibility } from "./draft-route";
import { inspectTicketFeasibility } from "./ticket-feasibility";
import { parseFeasibilityVerdict } from "./verdicts";
import { WorkItem } from "./work-item-provider";

function item(body: string, ref = "KEY-1"): WorkItem {
	return WorkItem.parse({
		version: 1,
		provider: "sample",
		ref,
		type: "story",
		title: "Export dashboard data",
		body,
		blockedBy: [],
		notes: [],
	});
}

const ordinary = `# Export dashboard data

## Context

Operators need a CSV of the current dashboard.

## User stories

- As an operator I want to export dashboard rows so that I can analyse them offline.

## What to build

Add an export control that downloads the visible rows as CSV.

## Acceptance criteria

- [ ] Given the dashboard is open, When the operator exports, Then a CSV file downloads

## Out of scope

Authentication changes.

## Blocked by

Nothing.
`;

test("a complete ticket with no questions skips the analyst as feasible", async () => {
	const result = await inspectTicketFeasibility(item(ordinary));
	expect(result.skipAnalyst).toBe(true);
	if (result.skipAnalyst) {
		expect(result.verdict.feasible).toBe("yes");
		expect(result.verdict.complexitySignal).toBe("medium");
		expect(result.verdict.approachSketch).toMatch(/export control/i);
		expect(parseFeasibilityVerdict(JSON.stringify(result.verdict))).toEqual(
			result.verdict,
		);
	}
});

test("authentication in what to build skips the analyst", async () => {
	const body = ordinary.replace(
		"Add an export control that downloads the visible rows as CSV.",
		"Add authentication for the export control.",
	);
	const result = await inspectTicketFeasibility(item(body));
	expect(result.skipAnalyst).toBe(true);
	if (result.skipAnalyst) {
		expect(result.verdict.feasible).toBe("needs_human");
		expect(result.verdict.complexitySignal).toBe("high");
		expect(parseFeasibilityVerdict(JSON.stringify(result.verdict))).toEqual(
			result.verdict,
		);
	}
});

test("a mention only in out of scope is not treated as sensitive", async () => {
	const result = await inspectTicketFeasibility(item(ordinary));
	expect(result.skipAnalyst).toBe(true);
	if (result.skipAnalyst) {
		expect(result.verdict.feasible).toBe("yes");
	}
});

test("authorization or a token protocol in what to build skips the analyst", async () => {
	for (const phrase of [
		"Add authorization for the export control.",
		"Add OAuth for the export control.",
		"Issue a JWT for the export control.",
	]) {
		const body = ordinary.replace(
			"Add an export control that downloads the visible rows as CSV.",
			phrase,
		);
		const result = await inspectTicketFeasibility(item(body));
		expect(result.skipAnalyst).toBe(true);
		if (result.skipAnalyst) {
			expect(result.verdict.feasible).toBe("needs_human");
		}
	}
});

test("cryptography in what to build skips the analyst as needs_human", async () => {
	for (const phrase of [
		"Add cryptographic signing for the export control.",
		"Configure TLS for the export endpoint.",
		"Integrate with the PKI infrastructure.",
		"Rotate the KMS encryption keys.",
		"Add cipher negotiation for the wire protocol.",
		"Implement post-quantum key exchange.",
	]) {
		const body = ordinary.replace(
			"Add an export control that downloads the visible rows as CSV.",
			phrase,
		);
		const result = await inspectTicketFeasibility(item(body));
		expect(result.skipAnalyst).toBe(true);
		if (result.skipAnalyst) {
			expect(result.verdict.feasible).toBe("needs_human");
			expect(result.verdict.complexitySignal).toBe("high");
		}
	}
});

test("a schema migration in acceptance criteria skips the analyst", async () => {
	const body = ordinary.replace(
		"Then a CSV file downloads",
		"Then a schema migration rewrites the rows",
	);
	const result = await inspectTicketFeasibility(item(body));
	expect(result.skipAnalyst).toBe(true);
	if (result.skipAnalyst) {
		expect(result.verdict.feasible).toBe("needs_human");
	}
});

test("a data migration in acceptance criteria skips the analyst", async () => {
	const body = ordinary.replace(
		"Then a CSV file downloads",
		"Then a data migration rewrites the rows",
	);
	const result = await inspectTicketFeasibility(item(body));
	expect(result.skipAnalyst).toBe(true);
	if (result.skipAnalyst) {
		expect(result.verdict.feasible).toBe("needs_human");
	}
});

test("a question in what to build still uses the analyst", async () => {
	const body = ordinary.replace(
		"Add an export control that downloads the visible rows as CSV.",
		"Add an export control? Confirm the file format.",
	);
	expect(await inspectTicketFeasibility(item(body))).toEqual({
		skipAnalyst: false,
	});
});

test("a URL query string does not count as an open question", async () => {
	const body = ordinary.replace(
		"Add an export control that downloads the visible rows as CSV.",
		"Call https://example.test/export?format=csv and keep `GET /rows?limit=10`.",
	);
	const result = await inspectTicketFeasibility(item(body));
	expect(result.skipAnalyst).toBe(true);
	if (result.skipAnalyst) {
		expect(result.verdict.feasible).toBe("yes");
	}
});

test("optional syntax does not count as an open question", async () => {
	const body = ordinary.replace(
		"Add an export control that downloads the visible rows as CSV.",
		"Accept timeout?: number, read user?.id, and fall back with ?? none.",
	);
	const result = await inspectTicketFeasibility(item(body));
	expect(result.skipAnalyst).toBe(true);
	if (result.skipAnalyst) {
		expect(result.verdict.feasible).toBe("yes");
	}
});

// The approval the operator recorded for MDF-6993 in run MDF-6989, copied
// exactly from that run ledger.
const RECORDED_APPROVAL =
	'- 2026-12-01T16:09:10Z MDF-6993 — sign-in approach confirmed as proposed in the draft escalation note draft-mdf-6993: authorization code with PKCE, loopback redirect, endpoints from OIDC discovery on the published issuer, fake identity provider for tests — Sheikh Ahmed (operator) — "Confirm the sign-in approach as proposed for MDF-6993"';

const RUN_WIDE_APPROVALS = [
	'- 2026-12-01T15:30:34Z run — plan approved — Sheikh Ahmed (operator) — "approve the breakdown"',
	'- 2026-12-01T15:30:34Z run — continuous-delivery: yes — Sheikh Ahmed (operator) — "/delivery auto MDF-6989"',
	'- 2026-12-01T15:30:34Z run MDF-6989 — MDF-6993 approach confirmed for the whole run — Sheikh Ahmed (operator) — "go ahead with every key"',
];

function ledger(lines: string[]): string {
	return `# Run\n\n## Decisions\n\n## Approvals\n\n${lines.join("\n")}\n\n## Stops\n`;
}

const signIn = ordinary.replace(
	"Add an export control that downloads the visible rows as CSV.",
	"Sign in through the browser with OIDC and keep the token in memory.",
);

// The control in each escalation test: the same ledger with the recorded
// approval added proceeds, so the escalation comes from the missing line.
async function proceedsWith(lines: string[]) {
	const result = await inspectTicketFeasibility(
		item(signIn, "MDF-6993"),
		ledger([...lines, RECORDED_APPROVAL]),
	);
	expect(result.skipAnalyst && result.verdict.feasible).toBe("yes");
}

async function escalatedToday() {
	const result = await inspectTicketFeasibility(item(signIn, "MDF-6993"));
	if (!result.skipAnalyst)
		throw new Error("a sensitive ticket skips the analyst");
	return result.verdict;
}

test("a recorded approach confirmation for the key lets a sensitive ticket proceed at high complexity", async () => {
	const result = await inspectTicketFeasibility(
		item(signIn, "MDF-6993"),
		ledger([...RUN_WIDE_APPROVALS, RECORDED_APPROVAL]),
	);
	expect(result.skipAnalyst).toBe(true);
	if (!result.skipAnalyst) return;
	expect(result.verdict.feasible).toBe("yes");
	expect(result.verdict.complexitySignal).toBe("high");
	expect(result.verdict.approachSketch).toContain(
		"authorization code with PKCE, loopback redirect, endpoints from OIDC discovery on the published issuer, fake identity provider for tests",
	);
	expect(result.verdict.approachSketch).toContain("Sheikh Ahmed (operator)");
	expect(result.verdict.approachSketch).not.toContain(
		"A human must confirm a safe approach",
	);
	expect(parseFeasibilityVerdict(JSON.stringify(result.verdict))).toEqual(
		result.verdict,
	);
	expect(routeAfterFeasibility(result.verdict).decision).toBe("proceed");
});

test("with no recorded approach confirmation a sensitive ticket escalates exactly as today", async () => {
	const today = await escalatedToday();
	expect(today.feasible).toBe("needs_human");
	expect(today.complexitySignal).toBe("high");
	const result = await inspectTicketFeasibility(
		item(signIn, "MDF-6993"),
		ledger([]),
	);
	expect(result).toEqual({ skipAnalyst: true, verdict: today });
	if (result.skipAnalyst) {
		expect(routeAfterFeasibility(result.verdict)).toEqual(
			routeAfterFeasibility(today),
		);
		expect(routeAfterFeasibility(result.verdict).decision).toBe("escalate");
	}
	await proceedsWith([]);
});

test("an approach confirmation naming another key still escalates exactly as today", async () => {
	const today = await escalatedToday();
	const otherKey = RECORDED_APPROVAL.replace("Z MDF-6993 —", "Z MDF-6994 —");
	const result = await inspectTicketFeasibility(
		item(signIn, "MDF-6993"),
		ledger([otherKey]),
	);
	expect(result).toEqual({ skipAnalyst: true, verdict: today });
	if (result.skipAnalyst) {
		expect(routeAfterFeasibility(result.verdict).decision).toBe("escalate");
	}
	const forThatKey = await inspectTicketFeasibility(
		item(signIn, "MDF-6994"),
		ledger([otherKey]),
	);
	expect(forThatKey.skipAnalyst && forThatKey.verdict.feasible).toBe("yes");
	await proceedsWith([otherKey]);
});

test("continuous delivery, a plan approval, or a run-scoped line is not an approach confirmation", async () => {
	const today = await escalatedToday();
	const result = await inspectTicketFeasibility(
		item(signIn, "MDF-6993"),
		ledger(RUN_WIDE_APPROVALS),
	);
	expect(result).toEqual({ skipAnalyst: true, verdict: today });
	await proceedsWith(RUN_WIDE_APPROVALS);
});

test("an approach confirmation outside the Approvals section does not count", async () => {
	const today = await escalatedToday();
	const result = await inspectTicketFeasibility(
		item(signIn, "MDF-6993"),
		`# Run\n\n## Decisions\n\n${RECORDED_APPROVAL}\n\n## Approvals\n\n## Stops\n`,
	);
	expect(result).toEqual({ skipAnalyst: true, verdict: today });
	await proceedsWith([]);
});

test("lowercase tls, pki, kms, and plural ciphers trigger needs_human at high complexity", async () => {
	for (const phrase of [
		"Rotate tls certificates across edge proxies.",
		"Update pki trust anchors for internal clients.",
		"Rotate kms envelope wrapping keys.",
		"Deprecate weak ciphers on the ingress listener.",
	]) {
		const body = ordinary.replace(
			"Add an export control that downloads the visible rows as CSV.",
			phrase,
		);
		const result = await inspectTicketFeasibility(item(body));
		expect(result.skipAnalyst).toBe(true);
		if (result.skipAnalyst) {
			expect(result.verdict.feasible).toBe("needs_human");
			expect(result.verdict.complexitySignal).toBe("high");
		}
	}
});
