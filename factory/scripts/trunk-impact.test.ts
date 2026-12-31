import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTrunkImpact } from "./trunk-impact";

const DIFF = [
	"+++ b/src/new.ts",
	"@@ -1,1 +4,2 @@",
	" keep",
	"+const total = legacySum(items);",
].join("\n");

test("trunk-impact returns the class and the caller sweep together", () => {
	const result = runTrunkImpact({
		branchFiles: ["src/lib.ts"],
		trunkFiles: ["src/new.ts"],
		deletedOrRenamedSymbols: ["legacySum"],
		trunkDiffText: DIFF,
	});
	expect(result.impact.kind).toBe("caller-or-dependency");
	expect(result.sweep).toEqual([
		{ symbol: "legacySum", path: "src/new.ts", line: 5 },
	]);
});

test("trunk-impact rejects unknown fields and exits 3 only when re-review is needed", () => {
	expect(() =>
		runTrunkImpact({ branchFiles: [], trunkFiles: [], x: 1 }),
	).toThrow();
	const dir = mkdtempSync(join(tmpdir(), "trunk-impact-"));
	try {
		const run = (payload: unknown) => {
			const path = join(dir, "in.json");
			writeFileSync(path, JSON.stringify(payload));
			return Bun.spawnSync([
				"bun",
				join(import.meta.dir, "trunk-impact.ts"),
				path,
			]);
		};
		expect(
			run({ branchFiles: ["a.ts"], trunkFiles: ["docs/x.md"] }).exitCode,
		).toBe(0);
		expect(run({ branchFiles: ["a.ts"], trunkFiles: ["a.ts"] }).exitCode).toBe(
			3,
		);
		expect(
			Bun.spawnSync(["bun", join(import.meta.dir, "trunk-impact.ts")]).exitCode,
		).toBe(2);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
