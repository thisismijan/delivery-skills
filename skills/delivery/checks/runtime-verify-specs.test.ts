import { describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DELIVERY_ROOT = join(import.meta.dir, "..");
const SKILLS_ROOT = join(import.meta.dir, "..", "..");
const PACK_ROOT = join(import.meta.dir, "..", "..", "..");
const FACTORY_SCRIPTS = join(PACK_ROOT, "factory", "scripts");
const IN_CHECKOUT = ["README.md", "factory", "adapters"].every((name) =>
	existsSync(join(PACK_ROOT, name)),
);
const CHECKOUT_ONLY_REASON =
	"needs a delivery-skills checkout: README.md, factory/ and adapters/ are not installed";
function checkoutOnly(name: string, body: () => void): void {
	if (IN_CHECKOUT) describe(name, body);
	else test.skip(`${name} (${CHECKOUT_ONLY_REASON})`, () => {});
}

import type * as GenericBoundary from "../../../factory/scripts/generic-boundary";
import type * as RuntimeVerify from "../../../factory/scripts/runtime-verify";
import type * as RuntimeVerifyUpkeep from "../../../factory/scripts/runtime-verify-upkeep";

const genericBoundary = (
	IN_CHECKOUT ? await import(join(FACTORY_SCRIPTS, "generic-boundary.ts")) : {}
) as typeof GenericBoundary;
const runtimeVerify = (
	IN_CHECKOUT ? await import(join(FACTORY_SCRIPTS, "runtime-verify.ts")) : {}
) as typeof RuntimeVerify;
const runtimeVerifyUpkeep = (
	IN_CHECKOUT
		? await import(join(FACTORY_SCRIPTS, "runtime-verify-upkeep.ts"))
		: {}
) as typeof RuntimeVerifyUpkeep;

const { scanText } = genericBoundary;
const { findPlaceholders, scaffoldVerifyContract } = runtimeVerify;
const {
	RUNTIME_VERIFY_UPKEEP_CHECK_INVOCATION,
	RUNTIME_VERIFY_UPKEEP_PLAN_INVOCATION,
	RUNTIME_VERIFY_UPKEEP_TRIAGE_INVOCATION,
	UPKEEP_CLASSIFICATIONS,
} = runtimeVerifyUpkeep;

function spec(name: string): string {
	return readFileSync(join(DELIVERY_ROOT, "workflows", name), "utf8");
}

describe("LOCAL-10 pre-MR runtime app verification", () => {
	const executeSkill = readFileSync(
		join(SKILLS_ROOT, "execute", "SKILL.md"),
		"utf8",
	);
	const executeRuntimeVerifyRef = () =>
		readFileSync(
			join(SKILLS_ROOT, "execute", "reference", "runtime-verify.md"),
			"utf8",
		);
	const executeUpkeepRef = () =>
		readFileSync(
			join(SKILLS_ROOT, "execute", "reference", "runtime-verify-upkeep.md"),
			"utf8",
		);

	test("setup.md discovers existing verify recipes and offers host-neutral .delivery/verify.md scaffolding", () => {
		const setupDoc = spec("setup.md");
		expect(setupDoc).toContain('runtime-verify.ts" discover');
		expect(setupDoc).toContain(".delivery/verify.md");
		expect(setupDoc).toContain("--scaffold-verify");
		expect(setupDoc).not.toMatch(
			/\b(claude|cursor|codex|anthropic|gitlab|github|glab|jira|atlassian)\b/i,
		);
	});

	test("execute wires runtime verification between local gates and MR creation via reference/runtime-verify.md", () => {
		expect(executeSkill).toContain("reference/runtime-verify.md");
		expect(executeSkill).toContain("runtime-verify.json");
		expect(executeSkill.indexOf("reference/runtime-verify.md")).toBeGreaterThan(
			executeSkill.indexOf("bar-guard.ts"),
		);
		expect(executeSkill.indexOf("reference/runtime-verify.md")).toBeLessThan(
			executeSkill.indexOf('forge-provider.ts" create'),
		);

		const refDoc = executeRuntimeVerifyRef();
		expect(refDoc).toContain("runtime-verify.ts");
		expect(refDoc).toMatch(/User-facing/i);
		expect(refDoc).toMatch(/Contract/i);
		expect(refDoc).toMatch(/happy path/i);
		expect(refDoc).toMatch(/expected failure/i);
		expect(refDoc).toContain("runtime-verify.json");
		expect(refDoc).not.toMatch(
			/\b(claude|cursor|codex|anthropic|gitlab|github|glab|jira|atlassian)\b/i,
		);
	});

	test("release-readiness.md checks runtime-verify.json and cites verified output or lists the gap under What the checks do not prove", () => {
		const readinessDoc = spec("release-readiness.md");
		expect(readinessDoc).toContain('runtime-verify.ts" check');
		expect(readinessDoc).toContain("runtime-verify.json");
		expect(readinessDoc).toContain("What the checks do not prove");
		expect(readinessDoc).not.toMatch(
			/\b(claude|cursor|codex|anthropic|gitlab|github|glab|jira|atlassian)\b/i,
		);
	});

	test("setup.md and the execute reference document the repo-interviewing generator, doctor, feature map, self-proof, and evidence survival", () => {
		const setupDoc = spec("setup.md");
		expect(setupDoc).toContain("repo-interviewing");
		expect(setupDoc).toContain("feature map");
		expect(setupDoc).toContain("`doctor`");
		expect(setupDoc).toContain("read-only");
		expect(setupDoc).toContain("runtime-verify.md");

		const refDoc = executeRuntimeVerifyRef();
		expect(refDoc).toContain('runtime-verify.ts" scaffold');
		expect(refDoc).toContain('runtime-verify.ts" doctor');
		expect(refDoc).toContain("findPlaceholders");
		expect(refDoc).toMatch(/placeholder/i);
		expect(refDoc).toContain("features/README.md");
		expect(refDoc).toMatch(/user POV/);
		expect(refDoc).toMatch(/strictly read-only/);
		expect(refDoc).toMatch(/never executes the shell commands/i);
		expect(refDoc).toMatch(/Self-proof/i);
		expect(refDoc).toMatch(/survives cleanup|never deletes recorded evidence/i);
		for (const field of [
			"selfProofPassed",
			"evidencePreservedAfterCleanup",
			"featuresChecked",
			"--self-proof",
			"--evidence-preserved",
			"--require-self-proof",
		]) {
			expect(refDoc).toContain(field);
		}
		for (const surface of [
			"package.json",
			"Makefile",
			"pyproject.toml",
			"Cargo.toml",
			"go.mod",
			"README.md",
		]) {
			expect(refDoc).toContain(surface);
		}
	});

	test("runtime verification docs keep the generic boundary and avoid em and en dashes", () => {
		for (const doc of [
			spec("setup.md"),
			executeRuntimeVerifyRef(),
			executeUpkeepRef(),
		]) {
			expect(doc).not.toMatch(/[\u2013\u2014]/);
		}
		for (const doc of [
			spec("setup.md"),
			executeRuntimeVerifyRef(),
			executeUpkeepRef(),
			spec("release-readiness.md"),
		]) {
			expect(doc).not.toMatch(
				/\b(claude|cursor|codex|anthropic|gitlab|github|glab|jira|atlassian)\b/i,
			);
		}
	});

	test("the upkeep reference documents parallel drift scan, serial live checks, strict triage, and no silent masking", () => {
		const upkeepDoc = executeUpkeepRef();
		expect(upkeepDoc).toContain('executionMode: "serial"');
		expect(upkeepDoc).toMatch(/concurrently/);
		expect(upkeepDoc).toMatch(/Never drive features in\s+parallel/);
		expect(upkeepDoc).toContain("assertNoSilentMasking");
		expect(upkeepDoc).toContain("mayRewriteExpectation");
		expect(upkeepDoc).toMatch(/never edits product code/);
		expect(upkeepDoc).toMatch(/never makes a\s+failure disappear/);
		expect(upkeepDoc).toMatch(/symlink/);
		expect(upkeepDoc).toMatch(/path traversal|`\.\.` segments/);

		const refDoc = executeRuntimeVerifyRef();
		expect(refDoc).toContain("runtime-verify-upkeep.md");
		expect(refDoc).toMatch(/doc drift, harness gap, or product\s+regression/);
	});

	checkoutOnly("runtime verification checkout-only script checks", () => {
		test("setup.md stays within its recorded size ceiling", () => {
			const ceilings = JSON.parse(
				readFileSync(
					join(PACK_ROOT, "factory", "skill-size-ceilings.json"),
					"utf8",
				),
			) as Record<string, number>;
			const setupBytes = readFileSync(
				join(DELIVERY_ROOT, "workflows", "setup.md"),
			).byteLength;
			expect(setupBytes).toBeLessThanOrEqual(
				ceilings["skills/delivery/workflows/setup.md"] as number,
			);
		});

		test("generated contracts satisfy the same boundary and dash rules the docs follow", async () => {
			const root = mkdtempSync(join(tmpdir(), "runtime-verify-specs-"));
			try {
				writeFileSync(
					join(root, "package.json"),
					JSON.stringify({
						name: "demo",
						scripts: { dev: "vite" },
						dependencies: { vite: "^5.0.0" },
					}),
				);
				const result = await scaffoldVerifyContract(root);
				for (const rel of [
					result.path,
					result.featureMapPath,
					...result.featurePaths,
				]) {
					const text = readFileSync(join(root, rel), "utf8");
					expect(findPlaceholders(text), rel).toEqual([]);
					expect(text, rel).not.toMatch(/[\u2013\u2014]/);
					expect(scanText(text, rel), rel).toEqual([]);
				}
				const recipe = readFileSync(join(root, result.path), "utf8");
				for (const heading of [
					"## Boot / Start",
					"## Happy-Path Check",
					"## Expected-Failure Check",
					"## Cleanup",
					"## Self-proof",
					"## Evidence survives cleanup",
					"## Feature map",
				]) {
					expect(recipe).toContain(heading);
				}
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		});

		test("the upkeep reference matches script invocations, classifications, and generic boundary scanner", () => {
			const upkeepDoc = executeUpkeepRef();
			const refDoc = executeRuntimeVerifyRef();
			for (const invocation of [
				RUNTIME_VERIFY_UPKEEP_PLAN_INVOCATION,
				RUNTIME_VERIFY_UPKEEP_TRIAGE_INVOCATION,
				RUNTIME_VERIFY_UPKEEP_CHECK_INVOCATION,
			]) {
				const [script, subcommand] = invocation.split(" ");
				expect(upkeepDoc).toContain(
					`${(script as string).replace("scripts/", "")}" ${subcommand}`,
				);
			}
			for (const label of UPKEEP_CLASSIFICATIONS) {
				expect(upkeepDoc).toContain(`\`${label}\``);
				expect(upkeepDoc).toContain(`\`${label.replace("-", " ")}\``);
			}
			for (const doc of [upkeepDoc, refDoc]) {
				expect(scanText(doc, "runtime-verify-upkeep.md")).toEqual([]);
			}
		});

		test("the upkeep doc and its pointer keep the post-merge verify ceiling untouched", () => {
			const ceilings = JSON.parse(
				readFileSync(
					join(PACK_ROOT, "factory", "skill-size-ceilings.json"),
					"utf8",
				),
			) as Record<string, number>;
			const postMerge = readFileSync(
				join(DELIVERY_ROOT, "workflows", "post-merge-verify.md"),
			).byteLength;
			expect(ceilings["skills/delivery/workflows/post-merge-verify.md"]).toBe(
				8215,
			);
			expect(postMerge).toBeLessThanOrEqual(8215);
		});
	});
});
