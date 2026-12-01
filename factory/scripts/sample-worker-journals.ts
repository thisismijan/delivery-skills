import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { resolveStateRoot } from "./improvement-state";
import { assertSafeRunId } from "./run-spend";

export const SAMPLE_WORKER_JOURNALS_INVOCATION =
	"scripts/sample-worker-journals.ts sample <repo-root> <run-id> [--limit <n>]";

export type JournalSample = {
	path: string;
	bytes: number;
	failed: boolean;
};

const FAILED =
	/(?:\[stopped:[^\]]*\]|\b(?:exit(?:ed)?\s*(?:code\s*)?(?:1|non-zero)|status:\s*failed|failed-gate)\b)/i;

export function listWorkerJournals(
	stateRoot: string,
	runId: string,
): JournalSample[] {
	const dir = join(stateRoot, "workers", runId);
	let names: string[] = [];
	try {
		names = readdirSync(dir).filter((name) => name.endsWith(".md"));
	} catch {
		return [];
	}
	return names.map((name) => {
		const path = join(dir, name);
		const bytes = statSync(path).size;
		const text = readFileSync(path, "utf8");
		return { path, bytes, failed: FAILED.test(text) };
	});
}

/** Failures first, then largest journals. Default: ceil(n/5), at least one when any failed. */
export function selectSamples(
	journals: JournalSample[],
	limit?: number,
): JournalSample[] {
	const ranked = [...journals].sort((a, b) => {
		if (a.failed !== b.failed) return a.failed ? -1 : 1;
		return b.bytes - a.bytes;
	});
	const hasFailed = journals.some((j) => j.failed);
	const auto =
		journals.length === 0
			? 0
			: Math.max(hasFailed ? 1 : 0, Math.ceil(journals.length / 5));
	const n = limit ?? auto;
	return ranked.slice(0, Math.max(0, n));
}

export function samplePlan(input: {
	stateRoot: string;
	runId: string;
	limit?: number;
}): { samples: JournalSample[]; install: false } {
	const samples = selectSamples(
		listWorkerJournals(input.stateRoot, input.runId),
		input.limit,
	);
	return { samples, install: false };
}

if (import.meta.main) {
	const [command, repoRoot, runId, ...rest] = process.argv.slice(2);
	if (command !== "sample" || !repoRoot || !runId) {
		console.error(`usage: bun ${SAMPLE_WORKER_JOURNALS_INVOCATION}`);
		process.exit(2);
	}
	assertSafeRunId(runId);
	let limit: number | undefined;
	for (let i = 0; i < rest.length; i++) {
		if (rest[i] === "--limit" && rest[i + 1]) {
			limit = Number(rest[++i]);
			if (!Number.isFinite(limit) || limit < 0) {
				console.error("limit must be a non-negative number");
				process.exit(2);
			}
		}
	}
	const stateRoot = resolveStateRoot(process.env, repoRoot);
	const plan = samplePlan({ stateRoot, runId, limit });
	console.log(JSON.stringify(plan, null, 2));
}
