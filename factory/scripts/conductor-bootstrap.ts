import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config";
import { resolveStateRoot } from "./improvement-state";
import {
	type NextAction,
	NextActionContext,
	selectNextAction,
} from "./next-action";
import { assertSafeRunId, checkBudget, readSpend } from "./run-spend";
import { parseFrozenRunContract } from "./sdlc-constitution";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const CONDUCTOR_BOOTSTRAP_INVOCATION =
	"scripts/conductor-bootstrap.ts <repo-root> <run-id> <args> <status|-> [context.json]";

export type BootstrapSpend = {
	mode: "report" | "enforce";
	recorded: boolean;
	spent: number;
	ceiling: number | null;
	source: string | null;
	gate: "continue" | "report" | "pause";
};

export type BootstrapFacts = {
	runId: string;
	nextAction: NextAction;
	spend: BootstrapSpend | null;
	contract: { path: string; hash: string } | null;
};

export async function bootstrapFacts(input: {
	repoRoot: string;
	runId: string;
	args: string;
	status: string | null;
	context?: unknown;
	env?: NodeJS.ProcessEnv;
}): Promise<BootstrapFacts> {
	const env = input.env ?? process.env;
	assertSafeRunId(input.runId);
	const stateRoot = resolveStateRoot(env, input.repoRoot);
	const context = NextActionContext.parse(input.context ?? {});
	const nextAction = selectNextAction({
		args: input.args,
		status: input.status,
		...context,
	});

	const config = loadConfig(env);
	let spend: BootstrapSpend | null = null;
	if (config.budgetMode !== "off") {
		const record = await readSpend(stateRoot, input.runId);
		spend = record
			? {
					mode: config.budgetMode,
					recorded: true,
					spent: record.spent,
					ceiling: record.approvedCeiling,
					source: record.source,
					gate: checkBudget(record, config.budgetMode).action,
				}
			: {
					mode: config.budgetMode,
					recorded: false,
					spent: 0,
					ceiling: config.budgetLimit ?? null,
					source: null,
					gate: "continue",
				};
	}

	const path = join(stateRoot, "runs", `${input.runId}.run-contract.json`);
	let contract: BootstrapFacts["contract"] = null;
	if (existsSync(path)) {
		const frozen = parseFrozenRunContract(
			JSON.parse(readFileSync(path, "utf8")),
		);
		contract = { path, hash: frozen.contractHash };
	}

	return { runId: input.runId, nextAction, spend, contract };
}

if (import.meta.main) {
	const [repoRoot, runId, args, statusArg, contextPath] = process.argv.slice(2);
	if (!repoRoot || !runId || args === undefined) {
		console.error(`usage: ${CONDUCTOR_BOOTSTRAP_INVOCATION}`);
		process.exit(2);
	}
	try {
		const facts = await bootstrapFacts({
			repoRoot,
			runId,
			args,
			status: !statusArg || statusArg === "-" ? null : statusArg,
			context: contextPath ? await Bun.file(contextPath).json() : undefined,
		});
		console.log(JSON.stringify(facts));
	} catch (error) {
		console.error(
			`conductor bootstrap failed: ${error instanceof Error ? error.message : String(error)}`,
		);
		process.exit(1);
	}
}
