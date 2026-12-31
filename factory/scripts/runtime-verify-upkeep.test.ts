import { describe, expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scaffoldVerifyContract } from "./runtime-verify";
import {
	MAX_UPKEEP_FINDINGS,
	MAX_UPKEEP_REPORT_BYTES,
	UPKEEP_CLASSIFICATIONS,
	UpkeepTriageSchema,
	assertNoSilentMasking,
	buildUpkeepReport,
	checkUpkeepReport,
	classifyUpkeepFinding,
	extractSourceReferences,
	recordUpkeepReport,
	runUpkeepCli,
	scanFeatureDrift,
} from "./runtime-verify-upkeep";
import { safeGit } from "./safe-git";

async function withTempDir(fn: (root: string) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "runtime-verify-upkeep-"));
	try {
		await fn(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

const FEATURE_BODY = (title: string, refs: string[]) =>
	[
		`# ${title}`,
		"",
		`A person uses ${title}.`,
		"",
		"## Sub-features",
		"",
		...refs.map((ref) => `- Entry point: \`${ref}\``),
		"",
		"## How to get to it (user POV)",
		"",
		"- Open the app.",
		"",
		"## Driving it with the shell",
		"",
		"```sh",
		"echo `not/a/ref.ts`",
		"```",
		"",
		"## Observable end state",
		"",
		"- It works.",
		"",
		"## Gotchas",
		"",
		"- None.",
		"",
	].join("\n");

async function seedRepo(root: string): Promise<void> {
	await mkdir(join(root, ".delivery", "verify", "features"), {
		recursive: true,
	});
	await writeFile(join(root, ".delivery", "verify.md"), "# Contract\n");
	await writeFile(
		join(root, ".delivery", "verify", "features", "README.md"),
		[
			"# Features",
			"",
			"- [Login](login.md)",
			"- [Billing](billing.md)",
			"- [Search](search.md)",
			"- [Recipe](../../verify.md)",
			"",
		].join("\n"),
	);
	const features: Record<string, string[]> = {
		login: ["src/auth/login.ts", "src/auth"],
		billing: ["src/billing/invoice.ts"],
		search: ["src/search.ts", "src/gone/removed.ts"],
	};
	for (const [name, refs] of Object.entries(features)) {
		await writeFile(
			join(root, ".delivery", "verify", "features", `${name}.md`),
			FEATURE_BODY(name, refs),
		);
	}
	await mkdir(join(root, "src", "auth"), { recursive: true });
	await mkdir(join(root, "src", "billing"), { recursive: true });
	await writeFile(join(root, "src", "auth", "login.ts"), "export {};\n");
	await writeFile(join(root, "src", "billing", "invoice.ts"), "export {};\n");
	await writeFile(join(root, "src", "search.ts"), "export {};\n");
}

describe("scanFeatureDrift", () => {
	test("maps changed files to features concurrently and plans serial live execution", async () => {
		await withTempDir(async (root) => {
			await seedRepo(root);
			const started: string[] = [];
			const finished: string[] = [];
			let release: () => void = () => {};
			const barrier = new Promise<void>((resolveBarrier) => {
				release = resolveBarrier;
			});
			const scan = await scanFeatureDrift(root, {
				changedFiles: ["src/billing/invoice.ts", "docs/unrelated.md"],
				onFeatureScan: async ({ feature, phase }) => {
					if (phase === "start") {
						started.push(feature);
						if (started.length === 3) release();
						await barrier;
					} else {
						expect(started).toHaveLength(3);
						finished.push(feature);
					}
				},
			});
			expect(started.sort()).toEqual(["billing", "login", "search"]);
			expect(finished).toHaveLength(3);

			expect(scan.executionMode).toBe("serial");
			expect(scan.scanMode).toBe("parallel");
			expect(scan.recipePath).toBe(".delivery/verify.md");
			expect(scan.featureMapPath).toBe(".delivery/verify/features/README.md");
			const byName = Object.fromEntries(
				scan.features.map((entry) => [entry.feature, entry]),
			);
			expect(byName.billing?.status).toBe("drifted");
			expect(byName.billing?.changedReferences).toEqual([
				"src/billing/invoice.ts",
			]);
			expect(byName.search?.status).toBe("stale");
			expect(byName.search?.missingReferences).toEqual(["src/gone/removed.ts"]);
			expect(byName.login?.status).toBe("clean");
			expect(scan.summary).toEqual({ drifted: 1, stale: 1, clean: 1 });

			expect(scan.plan.map((step) => step.feature)).toEqual([
				"billing",
				"search",
				"login",
			]);
			expect(scan.plan.map((step) => step.order)).toEqual([1, 2, 3]);
			expect(scan.plan.every((step) => step.liveCheck === "required")).toBe(
				true,
			);
			expect(scan.unmappedChanges).toEqual(["docs/unrelated.md"]);
		});
	});

	test("a changed file under a referenced directory drifts the feature", async () => {
		await withTempDir(async (root) => {
			await seedRepo(root);
			const scan = await scanFeatureDrift(root, {
				changedFiles: ["src/auth/session.ts"],
			});
			const login = scan.features.find((entry) => entry.feature === "login");
			expect(login?.status).toBe("drifted");
			expect(login?.changedReferences).toEqual(["src/auth"]);
			expect(scan.unmappedChanges).toEqual([]);
		});
	});

	test("reads recent git changes through sinceRef", async () => {
		await withTempDir(async (root) => {
			await seedRepo(root);
			const git = (...args: string[]) => {
				const run = safeGit(root, [
					"-c",
					"user.name=t",
					"-c",
					"user.email=t@example.invalid",
					"-c",
					"commit.gpgsign=false",
					...args,
				]);
				expect(run.code, run.stderr).toBe(0);
			};
			git("init", "-q");
			git("add", "-A");
			git("commit", "-q", "-m", "base");
			await writeFile(join(root, "src", "search.ts"), "export const a = 1;\n");
			git("add", "-A");
			git("commit", "-q", "-m", "change");
			const scan = await scanFeatureDrift(root, { sinceRef: "HEAD~1" });
			expect(scan.changedFiles).toEqual(["src/search.ts"]);
			expect(
				scan.features.find((entry) => entry.feature === "search")?.status,
			).toBe("drifted");
			expect(scan.executionMode).toBe("serial");
		});
	});

	test("refuses option-like or malformed sinceRef values", async () => {
		await withTempDir(async (root) => {
			await seedRepo(root);
			for (const ref of ["--output=/tmp/x", "a..b", "$(id)", "-p"]) {
				await expect(scanFeatureDrift(root, { sinceRef: ref })).rejects.toThrow(
					/invalid --since ref/,
				);
			}
		});
	});

	test("requires changedFiles or sinceRef and refuses traversal in changed paths", async () => {
		await withTempDir(async (root) => {
			await seedRepo(root);
			await expect(scanFeatureDrift(root, {})).rejects.toThrow(
				/changedFiles or sinceRef/,
			);
			for (const bad of [
				"../outside.ts",
				"/etc/passwd",
				"src/../../x",
				"a\0b",
			]) {
				await expect(
					scanFeatureDrift(root, { changedFiles: [bad] }),
				).rejects.toThrow(/path traversal/);
			}
		});
	});

	test("refuses a symlinked feature file, feature directory, and index", async () => {
		await withTempDir(async (root) => {
			await seedRepo(root);
			const secret = join(root, "..", `secret-${Date.now()}.md`);
			await writeFile(secret, "# Secret\n`src/auth`\n");
			const loginPath = join(
				root,
				".delivery",
				"verify",
				"features",
				"login.md",
			);
			await rm(loginPath);
			await symlink(secret, loginPath);
			await expect(
				scanFeatureDrift(root, { changedFiles: ["src/search.ts"] }),
			).rejects.toThrow(/symlink/);
			await rm(secret, { force: true });
		});
		await withTempDir(async (root) => {
			await seedRepo(root);
			const real = join(root, "elsewhere");
			await mkdir(real);
			await rm(join(root, ".delivery", "verify", "features"), {
				recursive: true,
			});
			await symlink(real, join(root, ".delivery", "verify", "features"));
			await expect(
				scanFeatureDrift(root, { changedFiles: ["src/search.ts"] }),
			).rejects.toThrow(/symlink/);
		});
		await withTempDir(async (root) => {
			await seedRepo(root);
			const readme = join(root, ".delivery", "verify", "features", "README.md");
			const other = join(root, "other.md");
			await writeFile(other, "- [Login](login.md)\n");
			await rm(readme);
			await symlink(other, readme);
			await expect(
				scanFeatureDrift(root, { changedFiles: ["src/search.ts"] }),
			).rejects.toThrow(/symlink/);
		});
	});

	test("refuses a symlinked repository root", async () => {
		await withTempDir(async (root) => {
			await seedRepo(root);
			const link = join(root, "link-to-repo");
			await symlink(root, link);
			await expect(
				scanFeatureDrift(link, { changedFiles: ["src/search.ts"] }),
			).rejects.toThrow(/invalid repository root/);
		});
	});

	test("flags traversal and symlinked source references as stale instead of following them", async () => {
		await withTempDir(async (root) => {
			await seedRepo(root);
			await symlink("/etc", join(root, "src", "linked"));
			await writeFile(
				join(root, ".delivery", "verify", "features", "billing.md"),
				FEATURE_BODY("billing", [
					"../../outside/secret.ts",
					"src/linked/passwd",
					"src/billing/invoice.ts",
				]),
			);
			const scan = await scanFeatureDrift(root, {
				changedFiles: ["README.md"],
			});
			const billing = scan.features.find((e) => e.feature === "billing");
			expect(billing?.status).toBe("stale");
			expect(billing?.refusedReferences.sort()).toEqual([
				"../../outside/secret.ts",
				"src/linked/passwd",
			]);
			expect(billing?.references).not.toContain("../../outside/secret.ts");
		});
	});

	test("fails closed when the recipe, index, or a listed feature file is missing", async () => {
		await withTempDir(async (root) => {
			await expect(
				scanFeatureDrift(root, { changedFiles: ["a.ts"] }),
			).rejects.toThrow(/no runtime verification recipe/);
			await seedRepo(root);
			await rm(join(root, ".delivery", "verify", "features", "billing.md"));
			await expect(
				scanFeatureDrift(root, { changedFiles: ["a.ts"] }),
			).rejects.toThrow(/billing\.md is missing/);
			await rm(join(root, ".delivery", "verify", "features", "README.md"));
			await expect(
				scanFeatureDrift(root, { changedFiles: ["a.ts"] }),
			).rejects.toThrow(/README\.md is missing/);
		});
	});

	test("scans a map generated by scaffold", async () => {
		await withTempDir(async (root) => {
			await writeFile(
				join(root, "package.json"),
				JSON.stringify({
					name: "demo",
					bin: { demo: "bin/demo.js" },
					scripts: { dev: "vite" },
				}),
			);
			await mkdir(join(root, "bin"));
			await writeFile(join(root, "bin", "demo.js"), "#!/usr/bin/env node\n");
			const generated = await scaffoldVerifyContract(root, { appKind: "cli" });
			const scan = await scanFeatureDrift(root, {
				changedFiles: ["bin/demo.js"],
			});
			expect(scan.featureMapPath).toBe(generated.featureMapPath);
			expect(scan.features.length).toBe(generated.featurePaths.length);
			expect(scan.executionMode).toBe("serial");
			expect(scan.plan).toHaveLength(generated.featurePaths.length);
		});
	});
});

describe("extractSourceReferences", () => {
	test("keeps repo-relative paths and skips routes, flags, urls, fenced code, and variables", () => {
		const refs = extractSourceReferences(
			[
				"See `src/app.ts:42`, `./lib/util.js`, `package.json`, `src/commands/`.",
				"Not refs: `/about`, `--help`, `$EVIDENCE_DIR/x.txt`, `http://127.0.0.1:4173/`, `127.0.0.1`, `curl`, `a b/c`.",
				"Refused: `../escape/file.ts`.",
				"```sh",
				"cat `fenced/path.ts`",
				"```",
			].join("\n"),
		);
		expect(refs.safe.sort()).toEqual([
			"lib/util.js",
			"package.json",
			"src/app.ts",
			"src/commands",
		]);
		expect(refs.refused).toEqual(["../escape/file.ts"]);
	});
});

describe("strict triage classification", () => {
	const base = {
		feature: "login",
		observedBehavior: "Page returns 500",
		expectedBehavior: "Page returns 200",
		evidence: "curl exit 22, see .review/x/live.txt",
	};

	test("accepts the three canonical classes and their spaced spellings", () => {
		expect(UPKEEP_CLASSIFICATIONS).toEqual([
			"doc-drift",
			"harness-gap",
			"product-regression",
		]);
		for (const [raw, canonical] of [
			["doc-drift", "doc-drift"],
			["doc drift", "doc-drift"],
			["Harness Gap", "harness-gap"],
			["harness-gap", "harness-gap"],
			["product regression", "product-regression"],
			["  PRODUCT-REGRESSION ", "product-regression"],
		] as const) {
			expect(
				classifyUpkeepFinding({ ...base, classification: raw }),
			).toMatchObject({ classification: canonical });
		}
	});

	test("derives who may rewrite expectations and the allowed action", () => {
		expect(
			classifyUpkeepFinding({ ...base, classification: "doc-drift" }),
		).toMatchObject({
			mayRewriteExpectation: true,
			allowedAction: "update-feature-doc",
		});
		expect(
			classifyUpkeepFinding({ ...base, classification: "harness-gap" }),
		).toMatchObject({
			mayRewriteExpectation: false,
			allowedAction: "fix-harness",
		});
		const regression = classifyUpkeepFinding({
			...base,
			classification: "product-regression",
		});
		expect(regression.mayRewriteExpectation).toBe(false);
		expect(regression.allowedAction).toBe("report-only");
	});

	test("rejects unknown classes, near misses, and non-strings fail closed", () => {
		for (const classification of [
			"bug",
			"doc-drifts",
			"product",
			"",
			undefined,
			42,
			null,
		]) {
			expect(() => classifyUpkeepFinding({ ...base, classification })).toThrow(
				/invalid upkeep finding/,
			);
		}
	});

	test("requires non-empty feature, behaviors, and evidence", () => {
		for (const field of [
			"feature",
			"observedBehavior",
			"expectedBehavior",
			"evidence",
		] as const) {
			expect(() =>
				classifyUpkeepFinding({
					...base,
					classification: "doc-drift",
					[field]: undefined,
				}),
			).toThrow(new RegExp(field));
			expect(() =>
				classifyUpkeepFinding({
					...base,
					classification: "doc-drift",
					[field]: "   ",
				}),
			).toThrow(new RegExp(field));
		}
		expect(UpkeepTriageSchema.safeParse(null).success).toBe(false);
		expect(
			UpkeepTriageSchema.safeParse({
				...base,
				classification: "doc-drift",
				extra: true,
			}).success,
		).toBe(false);
	});

	test("product-regression refuses any proposal to rewrite expectations or the doc", () => {
		for (const patch of [
			{ mayRewriteExpectation: true },
			{ proposedExpectationChange: "expect 500 instead" },
			{ updatesFeatureDoc: true },
		]) {
			expect(() =>
				classifyUpkeepFinding({
					...base,
					classification: "product regression",
					...patch,
				}),
			).toThrow(/product-regression never/);
		}
		const kept = classifyUpkeepFinding({
			...base,
			classification: "product-regression",
			mayRewriteExpectation: false,
			proposedExpectationChange: "   ",
		});
		expect(kept.mayRewriteExpectation).toBe(false);
		expect(kept).not.toHaveProperty("proposedExpectationChange");
	});

	test("harness-gap cannot carry an expectation rewrite; doc-drift can", () => {
		expect(() =>
			classifyUpkeepFinding({
				...base,
				classification: "harness-gap",
				proposedExpectationChange: "weaker",
			}),
		).toThrow(/harness-gap/);
		expect(
			classifyUpkeepFinding({
				...base,
				classification: "doc-drift",
				proposedExpectationChange: "Page returns 302",
			}).proposedExpectationChange,
		).toBe("Page returns 302");
	});
});

describe("assertNoSilentMasking", () => {
	const entry = {
		feature: "login",
		classification: "product-regression",
		observedBehavior: "o",
		expectedBehavior: "e",
		evidence: "ev",
		mayRewriteExpectation: false,
		allowedAction: "report-only",
	};

	test("passes for reports that only report regressions", () => {
		expect(() => assertNoSilentMasking({ findings: [entry] })).not.toThrow();
		expect(() => assertNoSilentMasking({ findings: [] })).not.toThrow();
		expect(() =>
			assertNoSilentMasking({
				findings: [
					{
						...entry,
						classification: "doc-drift",
						mayRewriteExpectation: true,
					},
				],
			}),
		).not.toThrow();
	});

	test("fails closed when a regression proposes rewriting expectations", () => {
		for (const patch of [
			{ mayRewriteExpectation: true },
			{ mayRewriteExpectation: undefined },
			{ proposedExpectationChange: "now expect 500" },
			{ updatesFeatureDoc: true },
			{ classification: "product regression", mayRewriteExpectation: "yes" },
		]) {
			expect(() =>
				assertNoSilentMasking({ findings: [{ ...entry, ...patch }] }),
			).toThrow(/silent masking refused/);
		}
	});

	test("fails closed on malformed reports", () => {
		for (const bad of [null, undefined, {}, { findings: "x" }, 7]) {
			expect(() => assertNoSilentMasking(bad)).toThrow(/findings array/);
		}
	});
});

describe("report building, recording, and checking", () => {
	const finding = (classification: string, feature = "login") => ({
		feature,
		classification,
		observedBehavior: "saw failure",
		expectedBehavior: "expected success",
		evidence: "log line 12",
	});

	test("builds counts and flags regressions", () => {
		const report = buildUpkeepReport([
			finding("doc drift", "a"),
			finding("harness gap", "b"),
			finding("product regression", "c"),
		]);
		expect(report.counts).toEqual({
			"doc-drift": 1,
			"harness-gap": 1,
			"product-regression": 1,
		});
		expect(report.hasProductRegression).toBe(true);
		expect(buildUpkeepReport([]).hasProductRegression).toBe(false);
	});

	test("aggregates every invalid finding and bounds the finding count", () => {
		expect(() =>
			buildUpkeepReport([
				finding("nope"),
				{ ...finding("doc-drift"), evidence: "" },
			]),
		).toThrow(/finding 0[\s\S]*finding 1/);
		expect(() =>
			buildUpkeepReport(
				Array.from({ length: MAX_UPKEEP_FINDINGS + 1 }, () =>
					finding("doc-drift"),
				),
			),
		).toThrow(/too many upkeep findings/);
	});

	test("scrubs secrets and bounds text before it is written", async () => {
		await withTempDir(async (root) => {
			const secret = `ghp_${"a".repeat(30)}`;
			const report = buildUpkeepReport([
				{
					...finding("product-regression"),
					evidence: `Authorization: Bearer ${"x".repeat(30)} token ${secret} ${"y".repeat(5000)}`,
					observedBehavior: "é".repeat(1000),
				},
			]);
			const recorded = await recordUpkeepReport(root, "chg-1", report);
			expect(recorded.path).toBe(".review/chg-1/runtime-verify-upkeep.json");
			const text = await readFile(join(root, recorded.path), "utf8");
			expect(text).not.toContain(secret);
			expect(text).not.toContain("x".repeat(30));
			expect(text).toContain("[REDACTED]");
			expect(text).toContain("[truncated]");
			expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(
				MAX_UPKEEP_REPORT_BYTES,
			);
			expect(recorded.bytes).toBe(Buffer.byteLength(text, "utf8"));
			const result = await checkUpkeepReport(join(root, recorded.path));
			expect(result).toMatchObject({ ok: true, hasProductRegression: true });
			const strict = await checkUpkeepReport(join(root, recorded.path), {
				requireNoRegression: true,
			});
			expect(strict.ok).toBe(false);
			expect(strict.errors.join("\n")).toMatch(/product regression reported/);
		});
	});

	test("the largest allowed report fits the size bound", async () => {
		await withTempDir(async (root) => {
			const long = "z ".repeat(2000);
			const report = buildUpkeepReport(
				Array.from({ length: MAX_UPKEEP_FINDINGS }, (_, i) => ({
					feature: `${long}${i}`,
					classification: "doc-drift",
					observedBehavior: long,
					expectedBehavior: long,
					evidence: long,
					proposedExpectationChange: long,
				})),
			);
			const recorded = await recordUpkeepReport(root, "big", report);
			expect(recorded.bytes).toBeLessThanOrEqual(MAX_UPKEEP_REPORT_BYTES);
		});
	});

	test("record refuses masking, unsafe change names, and symlinked evidence dirs", async () => {
		await withTempDir(async (root) => {
			const masked = {
				version: 1,
				findings: [
					{
						feature: "login",
						classification: "product-regression",
						observedBehavior: "o",
						expectedBehavior: "e",
						evidence: "ev",
						mayRewriteExpectation: true,
						allowedAction: "report-only",
					},
				],
				counts: { "doc-drift": 0, "harness-gap": 0, "product-regression": 1 },
				hasProductRegression: true,
			};
			await expect(recordUpkeepReport(root, "ok", masked)).rejects.toThrow(
				/silent masking refused/,
			);
			await expect(stat(join(root, ".review"))).rejects.toThrow();
			const good = buildUpkeepReport([finding("doc-drift")]);
			for (const name of ["../x", "a/b", "", ".."]) {
				await expect(recordUpkeepReport(root, name, good)).rejects.toThrow(
					/invalid change name/,
				);
			}
			const real = join(root, "real");
			await mkdir(real);
			await mkdir(join(root, ".review"));
			await symlink(real, join(root, ".review", "linked"));
			await expect(recordUpkeepReport(root, "linked", good)).rejects.toThrow(
				/symlink/,
			);
		});
	});

	test("check fails closed on tampered, inconsistent, unscrubbed, or symlinked reports", async () => {
		await withTempDir(async (root) => {
			const write = async (name: string, value: unknown) => {
				const path = join(root, name);
				await writeFile(path, JSON.stringify(value));
				return path;
			};
			const good = buildUpkeepReport([finding("product-regression")]);

			const masked = await checkUpkeepReport(
				await write("masked.json", {
					...good,
					findings: [{ ...good.findings[0], mayRewriteExpectation: true }],
				}),
			);
			expect(masked.ok).toBe(false);
			expect(masked.errors.join("\n")).toMatch(/silent masking refused/);

			const wrongCounts = await checkUpkeepReport(
				await write("counts.json", {
					...good,
					counts: { "doc-drift": 1, "harness-gap": 0, "product-regression": 0 },
				}),
			);
			expect(wrongCounts.ok).toBe(false);

			const unknownClass = await checkUpkeepReport(
				await write("class.json", {
					...good,
					findings: [{ ...good.findings[0], classification: "flaky" }],
				}),
			);
			expect(unknownClass.ok).toBe(false);

			const leaked = await checkUpkeepReport(
				await write("leak.json", {
					...good,
					findings: [
						{ ...good.findings[0], evidence: `ghp_${"b".repeat(30)}` },
					],
				}),
			);
			expect(leaked.ok).toBe(false);
			expect(leaked.errors.join("\n")).toMatch(/unscrubbed/);

			await writeFile(join(root, "broken.json"), "{not json");
			expect((await checkUpkeepReport(join(root, "broken.json"))).ok).toBe(
				false,
			);
			expect((await checkUpkeepReport(join(root, "missing.json"))).ok).toBe(
				false,
			);

			const real = await write("real.json", good);
			await symlink(real, join(root, "link.json"));
			const linked = await checkUpkeepReport(join(root, "link.json"));
			expect(linked.ok).toBe(false);
			expect(linked.errors.join("\n")).toMatch(/symlink/);
		});
	});
});

describe("upkeep CLI", () => {
	test("plan prints the serial plan and requires a change source", async () => {
		await withTempDir(async (root) => {
			await seedRepo(root);
			const ok = await runUpkeepCli([
				"plan",
				root,
				"--changed",
				"src/billing/invoice.ts",
				"src/search.ts",
			]);
			expect(ok.exitCode).toBe(0);
			const parsed = JSON.parse(ok.stdout);
			expect(parsed.executionMode).toBe("serial");
			expect(parsed.summary).toEqual({ drifted: 2, stale: 0, clean: 1 });
			expect(parsed.plan[2].feature).toBe("login");

			expect((await runUpkeepCli(["plan", root])).exitCode).toBe(2);
			expect((await runUpkeepCli(["plan", root, "--bogus"])).exitCode).toBe(2);
			expect((await runUpkeepCli(["plan"])).exitCode).toBe(2);
			const traversal = await runUpkeepCli(["plan", root, "--changed", "../x"]);
			expect(traversal.exitCode).toBe(1);
			expect(traversal.stderr).toMatch(/path traversal/);
		});
	});

	test("triage then check round trips, records evidence, and rejects masking", async () => {
		await withTempDir(async (root) => {
			const findings = join(root, "findings.json");
			await writeFile(
				findings,
				JSON.stringify({
					findings: [
						{
							feature: "login",
							classification: "product regression",
							observedBehavior: "500",
							expectedBehavior: "200",
							evidence: "curl -f failed",
						},
						{
							feature: "search",
							classification: "doc drift",
							observedBehavior: "route renamed",
							expectedBehavior: "old route",
							evidence: "router.ts",
						},
					],
				}),
			);
			const triaged = await runUpkeepCli(["triage", findings]);
			expect(triaged.exitCode).toBe(0);
			expect(JSON.parse(triaged.stdout).hasProductRegression).toBe(true);

			const recorded = await runUpkeepCli([
				"triage",
				findings,
				"--record",
				root,
				"--change",
				"demo",
			]);
			expect(recorded.exitCode).toBe(0);
			const reportPath = join(
				root,
				".review",
				"demo",
				"runtime-verify-upkeep.json",
			);
			expect((await runUpkeepCli(["check", reportPath])).exitCode).toBe(0);
			const strict = await runUpkeepCli([
				"check",
				reportPath,
				"--require-no-regression",
			]);
			expect(strict.exitCode).toBe(1);

			const masking = join(root, "masking.json");
			await writeFile(
				masking,
				JSON.stringify([
					{
						feature: "login",
						classification: "product-regression",
						observedBehavior: "500",
						expectedBehavior: "200",
						evidence: "e",
						proposedExpectationChange: "expect 500",
					},
				]),
			);
			const refused = await runUpkeepCli(["triage", masking]);
			expect(refused.exitCode).toBe(1);
			expect(refused.stderr).toMatch(/product-regression never/);

			const bad = join(root, "bad.json");
			await writeFile(
				bad,
				JSON.stringify([{ feature: "x", classification: "?" }]),
			);
			expect((await runUpkeepCli(["triage", bad])).exitCode).toBe(1);
			await writeFile(bad, JSON.stringify({ nope: 1 }));
			expect((await runUpkeepCli(["triage", bad])).exitCode).toBe(1);
			expect(
				(await runUpkeepCli(["triage", findings, "--record", root])).exitCode,
			).toBe(2);
			expect((await runUpkeepCli(["check", reportPath, "--x"])).exitCode).toBe(
				2,
			);
			expect((await runUpkeepCli(["nope", "x"])).exitCode).toBe(2);
		});
	});

	test("runs as a standalone script", async () => {
		await withTempDir(async (root) => {
			await seedRepo(root);
			const proc = Bun.spawnSync(
				[
					"bun",
					join(import.meta.dir, "runtime-verify-upkeep.ts"),
					"plan",
					root,
					"--changed",
					"src/search.ts",
				],
				{ stdout: "pipe", stderr: "pipe" },
			);
			expect(proc.exitCode).toBe(0);
			expect(JSON.parse(proc.stdout.toString()).executionMode).toBe("serial");
			const bad = Bun.spawnSync(
				["bun", join(import.meta.dir, "runtime-verify-upkeep.ts")],
				{ stdout: "pipe", stderr: "pipe" },
			);
			expect(bad.exitCode).toBe(2);
		});
	});
});
