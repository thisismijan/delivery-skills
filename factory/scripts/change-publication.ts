import { readFileSync } from "node:fs";
import { z } from "zod";
import { helpText, isHelpRequest } from "./cli-help";
import { ForgeFindResult } from "./forge-provider";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const CHANGE_PUBLICATION_INVOCATION =
	"scripts/change-publication.ts reconcile <reconcile-input.json>";

const nonEmpty = z.string().trim().min(1);

export const ReconcileInput = z
	.object({
		sourceBranch: nonEmpty,
		registered: z.array(nonEmpty).default([]),
		find: ForgeFindResult,
	})
	.strict();
export type ReconcileInput = z.input<typeof ReconcileInput>;

export type PublicationDecision =
	| { action: "create" }
	| { action: "update"; ref: string; draft: boolean }
	| { action: "escalate"; reason: string };

// A host can report a change as "!97", "#97", or a URL with a trailing slash.
const canonical = (value: string) =>
	value.trim().replace(/^[#!]/, "").replace(/\/+$/, "");

const escalate = (reason: string): PublicationDecision => ({
	action: "escalate",
	reason,
});

// Decides whether a ticket branch needs a new change, an update to the one
// that exists, or a human. `create` is reachable only when the forge lookup and
// the host's own registrations both show no change for the branch.
export function reconcileChangePublication(raw: unknown): PublicationDecision {
	const input = ReconcileInput.parse(raw);
	const open = input.find.changes.filter(
		(change) =>
			change.state === "open" && change.branches.source === input.sourceBranch,
	);
	if (open.length > 1) {
		return escalate(
			`More than one open change exists for branch ${input.sourceBranch} (${open.map((change) => change.ref).join(", ")}). Delivery will not guess which one to update or open another.`,
		);
	}
	const [existing] = open;
	const known = existing ? [existing.ref, existing.url].map(canonical) : [];
	const stray = input.registered.filter(
		(entry) => !known.includes(canonical(entry)),
	);
	if (stray.length > 0) {
		return escalate(
			existing
				? `The host registered ${stray.join(", ")} for branch ${input.sourceBranch}, but the open change is ${existing.ref}. Delivery will not open a second change.`
				: `The host registered ${stray.join(", ")} for branch ${input.sourceBranch}, but no open change exists for it. Delivery will not open a second change.`,
		);
	}
	if (existing) {
		return { action: "update", ref: existing.ref, draft: existing.draft };
	}
	return { action: "create" };
}

const USAGE = `usage: ${CHANGE_PUBLICATION_INVOCATION}`;
const EXIT_ESCALATE = 3;

function help(): string {
	return helpText({
		usage: [
			"change-publication.ts reconcile <reconcile-input.json>",
			"change-publication.ts --help",
		],
		inputs: { reconcile: ReconcileInput },
		notes: [
			"find is the result of the forge find operation for the source branch. registered lists the change refs or URLs the host already recorded for that branch (empty on a host that records none); a leading # or !, surrounding spaces, and a trailing slash are ignored when it is matched.",
			"Prints one JSON decision: create, update with the existing change ref, or escalate with a reason. Exits 0 for create and update, 3 for escalate, 1 for input it cannot read or validate, and 2 for a usage error.",
		],
	});
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (isHelpRequest(args)) {
		console.log(help());
		process.exit(0);
	}
	const [command, path] = args;
	if (command !== "reconcile" || !path || args.length !== 2) {
		console.error(USAGE);
		process.exit(2);
	}
	let decision: PublicationDecision;
	try {
		decision = reconcileChangePublication(
			JSON.parse(readFileSync(path, "utf8")),
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(`change-publication: cannot reconcile: ${message}`);
		process.exit(1);
	}
	console.log(JSON.stringify(decision));
	process.exit(decision.action === "escalate" ? EXIT_ESCALATE : 0);
}
