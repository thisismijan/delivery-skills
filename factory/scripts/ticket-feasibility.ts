import {
	type ApproachConfirmation,
	approachConfirmations,
	refusedApprovalSource,
} from "./feasibility-approval";
import type { FeasibilityVerdict } from "./verdicts";
import { hasOpenQuestion, sectionBody, verifyTicket } from "./verify-ticket";
import { WorkItem } from "./work-item-provider";

export type TicketFeasibilityResult =
	| { skipAnalyst: false }
	| { skipAnalyst: true; verdict: FeasibilityVerdict };

export const SENSITIVE_PATTERNS = [
	/\bauthentication\b/i,
	/\bauthorization\b/i,
	/\bsecrets?\b/i,
	/\bcredentials?\b/i,
	/\boauth\b/i,
	/\boidc\b/i,
	/\bjwt\b/i,
	/\bdata migrations?\b/i,
	/\bschema migrations?\b/i,
	/\bdatabase migrations?\b/i,
	/\bcryptograph(y|ic)\b/i,
	/\bTLS\b/i,
	/\bPKI\b/i,
	/\bX\.?509\b/i,
	/\bKMS\b/i,
	/\bciphers?\b/i,
	/\bencryption\b/i,
	/\bkey[-\s]?exchange\b/i,
	/\bpost[-\s]?quantum\b/i,
] as const;

const SENSITIVE_RISK =
	"Named authentication, authorization, secrets, credentials, a token protocol, a migration, or cryptography, TLS, PKI, KMS, encryption, or key exchange in what to build or the acceptance criteria";

const SCOPED_SECTIONS = ["What to build", "Acceptance criteria"] as const;

function approachSketch(body: string): string {
	const text = sectionBody(body, "What to build").replace(/\s+/g, " ").trim();
	return text || "Implement the behaviour named in the ticket.";
}

function confirmedApproach(confirmation: ApproachConfirmation): string {
	return `${confirmation.confirmedBy} confirmed the approach for ${confirmation.key} at ${confirmation.time}: ${confirmation.approach}. Their words: "${confirmation.words}"`;
}

// `approvals` is markdown holding an Approvals section: the run ledger, or in
// an isolated worker the file the coordinator extracted for this key.
export async function inspectTicketFeasibility(
	item: WorkItem,
	approvals?: string,
): Promise<TicketFeasibilityResult> {
	const body = `${item.body}\n`;
	const scoped = SCOPED_SECTIONS.map((name) => sectionBody(body, name)).join(
		"\n",
	);
	const hit = SENSITIVE_PATTERNS.find((pattern) => pattern.test(scoped));
	if (hit) {
		const confirmation =
			approvals === undefined
				? undefined
				: approachConfirmations(approvals, item.ref).at(-1);
		if (confirmation) {
			return {
				skipAnalyst: true,
				verdict: {
					feasible: "yes",
					approachSketch: confirmedApproach(confirmation),
					affectedAreas: [],
					contractsTouched: [],
					risks: [SENSITIVE_RISK],
					complexitySignal: "high",
				},
			};
		}
		return {
			skipAnalyst: true,
			verdict: {
				feasible: "needs_human",
				approachSketch:
					"This ticket names authentication, authorization, secrets, credentials, a token protocol, or a migration. A human must confirm a safe approach before it is specified.",
				affectedAreas: [],
				contractsTouched: [],
				risks: [SENSITIVE_RISK],
				complexitySignal: "high",
			},
		};
	}
	const result = await verifyTicket(body);
	if (!result.ok || result.warnings.length > 0) {
		return { skipAnalyst: false };
	}
	if (hasOpenQuestion(body)) return { skipAnalyst: false };
	return {
		skipAnalyst: true,
		verdict: {
			feasible: "yes",
			approachSketch: approachSketch(body),
			affectedAreas: [],
			contractsTouched: [],
			risks: [],
			complexitySignal: "medium",
		},
	};
}

if (import.meta.main) {
	const [inputPath, approvalsPath] = process.argv.slice(2);
	if (!inputPath) {
		console.error(
			"usage: ticket-feasibility.ts <work-item.json> [approvals.md]",
		);
		process.exit(2);
	}
	if (approvalsPath) {
		const refused = refusedApprovalSource(
			approvalsPath,
			process.env.DELIVERY_WORKER_JOURNAL,
		);
		if (refused) {
			console.error(refused);
			process.exit(2);
		}
	}
	try {
		const item = WorkItem.parse(await Bun.file(inputPath).json());
		const approvals = approvalsPath
			? await Bun.file(approvalsPath).text()
			: undefined;
		console.log(
			JSON.stringify(await inspectTicketFeasibility(item, approvals), null, 2),
		);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
