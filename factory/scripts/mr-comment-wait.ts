import { readFileSync } from "node:fs";
import { loadConfig } from "./config";
import { needsNoAnswer } from "./forge-comments";
import type { ForgeChange, ForgeDiscussions } from "./forge-provider";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const MR_COMMENT_WAIT_INVOCATION =
	"scripts/mr-comment-wait.ts <change.json> <discussions.json> [<opened-at-iso>]";

export interface MrCommentWaitInput {
	change: Pick<ForgeChange, "state" | "draft" | "author" | "createdAt">;
	discussions: ForgeDiscussions;
	operators: readonly string[];
	now: Date;
	waitMinutes: number;
	openedAt?: string;
}

export type MrCommentWaitDecision =
	| {
			decision: "proceed";
			externalCommentIds: string[];
			reason: string;
	  }
	| {
			decision: "wait";
			until: string;
			remainingMinutes: number;
			reason: string;
	  }
	| {
			decision: "stop";
			reason: string;
	  };

function parseTime(value: string | undefined): number | undefined {
	if (!value || value.trim() === "") return undefined;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : undefined;
}

function stamp(ms: number): string {
	return `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * Decides whether Stage 3 should wait for external MR comments before running
 * /code-review-max and /mr-review, or carry on immediately.
 *
 * - External substantive comment present -> proceed immediately (so Stage 3
 *   deduplicates against it and /address-comments handles all comments in one
 *   batched round).
 * - waitMinutes elapsed since MR opened -> proceed immediately.
 * - Otherwise -> wait until openedAt + waitMinutes.
 */
export function decideMrCommentWait(
	input: MrCommentWaitInput,
): MrCommentWaitDecision {
	if (input.change.state !== "open") {
		return {
			decision: "stop",
			reason: `The change is ${input.change.state}, not open.`,
		};
	}
	const now = input.now.getTime();
	const operators = new Set(input.operators);
	const externalCommentIds: string[] = [];

	for (const discussion of input.discussions.discussions) {
		if (discussion.resolved) continue;
		for (const note of discussion.notes) {
			if (note.system || note.resolved) continue;
			const createdMs = parseTime(note.createdAt);
			if (createdMs !== undefined && createdMs > now) continue;
			if (!operators.has(note.author) && !needsNoAnswer(note.body)) {
				externalCommentIds.push(note.id);
			}
		}
	}

	if (externalCommentIds.length > 0) {
		return {
			decision: "proceed",
			externalCommentIds,
			reason: `${externalCommentIds.length} external MR comment${externalCommentIds.length === 1 ? "" : "s"} arrived; carry on to /code-review-max and /mr-review.`,
		};
	}

	const openedMs = parseTime(input.change.createdAt ?? input.openedAt);
	if (openedMs === undefined) {
		return {
			decision: "stop",
			reason:
				"The change did not report when it opened and no opened-at timestamp was passed, so delivery cannot compute the MR comment wait window.",
		};
	}

	const untilMs = openedMs + input.waitMinutes * 60_000;
	if (now >= untilMs) {
		return {
			decision: "proceed",
			externalCommentIds: [],
			reason: `No external MR comments arrived within ${input.waitMinutes} minutes since ${stamp(openedMs)}; carry on to /code-review-max and /mr-review.`,
		};
	}

	const remainingMinutes = Math.max(1, Math.ceil((untilMs - now) / 60_000));
	return {
		decision: "wait",
		until: new Date(untilMs).toISOString(),
		remainingMinutes,
		reason: `Waiting up to ${input.waitMinutes} minutes for MR comments until ${stamp(untilMs)} (${remainingMinutes} minute${remainingMinutes === 1 ? "" : "s"} left; carry on earlier if comments arrive).`,
	};
}

if (import.meta.main) {
	const [changePath, discussionsPath, openedAtArg] = process.argv.slice(2);
	if (!changePath || !discussionsPath) {
		console.error(`usage: ${MR_COMMENT_WAIT_INVOCATION}`);
		process.exit(2);
	}
	try {
		const schemas = await import("./forge-provider");
		const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
		const change = schemas.ForgeChange.parse(read(changePath));
		const discussions = schemas.ForgeDiscussions.parse(read(discussionsPath));
		if (discussions.headRevision !== change.revisions.head) {
			throw new Error(
				"The change moved between reads; read it again before deciding.",
			);
		}
		const config = loadConfig();
		const decision = decideMrCommentWait({
			change,
			discussions,
			operators: [change.author, ...config.factoryAuthors],
			now: new Date(),
			waitMinutes: config.mrCommentWaitMinutes,
			openedAt: openedAtArg,
		});
		console.log(JSON.stringify(decision, null, 2));
		process.exit(
			decision.decision === "proceed"
				? 0
				: decision.decision === "wait"
					? 3
					: 1,
		);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
