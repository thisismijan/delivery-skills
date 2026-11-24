import { Glob } from "bun";
import { evaluateGate } from "../../../../factory/scripts/test-gate.ts";

const artifacts = new URL("../../results/run-artifacts/", import.meta.url).pathname;
const counts = new Map<string, number>();
for await (const file of new Glob("*/*/red-gate-*.json").scan(artifacts)) {
	const report = await Bun.file(`${artifacts}${file}`).json();
	if (!report.output) continue;
	const lang = file.split("/")[1]?.split("-")[0];
	const kind = evaluateGate(report, "red").kind;
	const key = `${lang} old=${report.evaluation.ok ? "passed" : "refused"} new=${kind}`;
	counts.set(key, (counts.get(key) ?? 0) + 1);
}
for (const [key, n] of [...counts].sort()) console.log(key, n);
