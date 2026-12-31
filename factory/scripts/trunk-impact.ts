import { readFileSync } from "node:fs";
import { z } from "zod";
import {
	classifyTrunkImpact,
	parseAddedLinesFromDiff,
	sweepTrunkCallersForDeletedOrRenamedSymbols,
} from "./land-gate";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const TRUNK_IMPACT_INVOCATION = "scripts/trunk-impact.ts <input.json>";

export const TrunkImpactInput = z
	.object({
		branchFiles: z.array(z.string()),
		trunkFiles: z.array(z.string()),
		deletedOrRenamedSymbols: z.array(z.string()).optional(),
		trunkDiffText: z.string().optional(),
	})
	.strict();

export function runTrunkImpact(raw: unknown) {
	const input = TrunkImpactInput.parse(raw);
	const impact = classifyTrunkImpact(input);
	const sweep = sweepTrunkCallersForDeletedOrRenamedSymbols({
		branchDeletedOrRenamedSymbols: input.deletedOrRenamedSymbols ?? [],
		trunkAddedLinesByPath: parseAddedLinesFromDiff(input.trunkDiffText ?? ""),
	});
	return { impact, sweep };
}

if (import.meta.main) {
	const [inputPath] = process.argv.slice(2);
	if (!inputPath) {
		console.error(`usage: ${TRUNK_IMPACT_INVOCATION}`);
		process.exit(2);
	}
	try {
		const result = runTrunkImpact(JSON.parse(readFileSync(inputPath, "utf8")));
		console.log(JSON.stringify(result, null, 2));
		process.exit(result.impact.requiresReReview ? 3 : 0);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
