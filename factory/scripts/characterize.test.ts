import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	CHARACTERIZE_ARCHETYPES_INVOCATION,
	CHARACTERIZE_INVOCATION,
	FORMAL_VERIFICATION_ARCHETYPE,
	characterization,
	checkCharacterization,
	classifyChangeArchetypes,
	classifyTestArchetypes,
	isCharacterizable,
	references,
} from "./characterize";
import { parseZones } from "./zone-map";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
	const run = Bun.spawnSync(
		[
			"git",
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.test",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{ cwd, stdout: "pipe", stderr: "pipe" },
	);
	if (run.exitCode !== 0) throw new Error(run.stderr.toString());
}

function write(root: string, path: string, text: string) {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}

function repo() {
	const root = mkdtempSync(join(tmpdir(), "characterize-"));
	roots.push(root);
	git(root, "init", "-q", "-b", "main");
	write(
		root,
		"src/billing/rules.ts",
		"export const fee = (n: number) => n * 2;\n",
	);
	write(root, "src/ui/button.ts", "export const label = () => 'Pay';\n");
	write(root, "src/ui/button.css", ".b {}\n");
	write(
		root,
		"tests/rules.test.ts",
		'import { fee } from "../src/billing/rules";\n',
	);
	git(root, "add", ".");
	git(root, "commit", "-q", "-m", "init");
	return root;
}

function change(root: string, impact: string[]) {
	write(
		root,
		"openspec/changes/pay/proposal.md",
		`## Why\n\nx\n\n## Impact\n\n${impact.map((path) => `\`${path}\``).join(", ")}\n`,
	);
	return join(root, "openspec/changes/pay");
}

test("a change to a file no test references needs a characterization pass", async () => {
	const root = repo();
	const result = await checkCharacterization(
		root,
		change(root, [
			"src/billing/rules.ts",
			"src/ui/button.ts",
			"src/ui/new-widget.ts",
		]),
	);
	expect(result).toMatchObject({
		characterize: true,
		uncovered: ["src/ui/button.ts"],
		covered: [{ path: "src/billing/rules.ts", tests: ["tests/rules.test.ts"] }],
	});
});

test("behaviour already referenced by a test needs no pass, and new files are never listed", async () => {
	const root = repo();
	const result = await checkCharacterization(
		root,
		change(root, [
			"src/billing/rules.ts",
			"src/ui/new-widget.ts",
			"src/ui/button.css",
		]),
	);
	expect(result).toMatchObject({ characterize: false, uncovered: [] });
});

test("a planned folder is expanded to its existing source files", async () => {
	const root = repo();
	write(
		root,
		"openspec/changes/pay/.delivery.json",
		JSON.stringify({
			workItemKey: "W-1",
			complexitySignal: "low",
			affectedAreas: ["src/ui"],
		}),
	);
	const result = await checkCharacterization(root, change(root, []));
	expect(result.uncovered).toEqual(["src/ui/button.ts"]);
});

test("references are found by import, module path, or the test's own name", () => {
	expect(
		references(
			"billing/rules.py",
			"tests/test_other.py",
			"from billing.rules import fee",
		),
	).toBe(true);
	expect(
		references(
			"src/main/java/x/Rules.java",
			"src/test/java/x/OtherTest.java",
			"import x.Rules;",
		),
	).toBe(true);
	expect(
		references(
			"src/main/java/x/Rules.java",
			"src/test/java/x/RulesTest.java",
			"",
		),
	).toBe(true);
	expect(references("pkg/rules.go", "pkg/rules_test.go", "package pkg")).toBe(
		true,
	);
	expect(references("lib/rules.rb", "spec/rules_spec.rb", "")).toBe(true);
	expect(
		references(
			"src/rules.ts",
			"src/other.test.ts",
			'import { x } from "./rulesets";',
		),
	).toBe(false);
	expect(references("src/a.ts", "src/a.test.ts", "")).toBe(false);
	expect(characterization(["src/a/b.ts"], [])).toEqual({
		uncovered: ["src/a/b.ts"],
		covered: [],
		pinned: [{ path: "src/a/b.ts", reason: "no test references it" }],
		characterize: true,
	});
	expect(isCharacterizable("tests/rules.test.ts")).toBe(false);
	expect(isCharacterizable("openspec/changes/x/tool.ts")).toBe(false);
	expect(isCharacterizable("README.md")).toBe(false);
});

test("the CLI exits 3 when a pass is needed", async () => {
	const root = repo();
	const dir = change(root, ["src/ui/button.ts"]);
	const run = Bun.spawnSync(
		[
			process.execPath,
			join(import.meta.dir, "characterize.ts"),
			"check",
			root,
			dir,
		],
		{
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	expect(run.exitCode).toBe(3);
	expect(JSON.parse(run.stdout.toString()).uncovered).toEqual([
		"src/ui/button.ts",
	]);
});

test("execute runs the pass before the change's tests and the test writer has the mode", () => {
	const root = join(import.meta.dir, "..", "..");
	const execute = readFileSync(join(root, "skills/execute/SKILL.md"), "utf8")
		.replaceAll('"${FACTORY_ROOT}/scripts/', "scripts/")
		.replaceAll('.ts"', ".ts");
	expect(execute).toContain(CHARACTERIZE_INVOCATION);
	expect(execute.indexOf("3c. **Characterization pass.**")).toBeLessThan(
		execute.indexOf("4. **Write tests first.**"),
	);
	const pass = readFileSync(
		join(root, "skills/execute/reference/execution-edge-cases.md"),
		"utf8",
	);
	expect(pass.replace(/\s+/g, " ")).toContain("keep them out of the red gate");
	expect(execute.replace(/\s+/g, " ")).toContain(
		"read **Characterization pass** in `reference/execution-edge-cases.md` and pin them before step 4",
	);
	expect(execute.replace(/\s+/g, " ")).toContain(
		"Exit 3 lists `pinned` files, each with its reason (no test references it, or yellow zone)",
	);
	const writer = readFileSync(
		join(root, "factory/agents/test-writer.md"),
		"utf8",
	);
	expect(writer).toContain("## Characterization mode");
	expect(writer).toContain("These tests must pass on the current code.");
});

test("a referenced file in a yellow zone is pinned with that reason", async () => {
	const root = repo();
	write(root, ".delivery/zones", "yellow src/billing\n");
	const result = await checkCharacterization(
		root,
		change(root, ["src/billing/rules.ts"]),
	);
	expect(result).toMatchObject({
		characterize: true,
		uncovered: [],
		pinned: [{ path: "src/billing/rules.ts", reason: "yellow zone" }],
	});
	const run = Bun.spawnSync(
		[
			process.execPath,
			join(import.meta.dir, "characterize.ts"),
			"check",
			root,
			join(root, "openspec/changes/pay"),
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	expect(run.exitCode).toBe(3);
});

test("without a map, or outside yellow, a referenced file is not pinned; red is not yellow", () => {
	const tests = [
		{
			path: "tests/rules.test.ts",
			text: 'import { fee } from "../src/billing/rules";',
		},
	];
	const sources = ["src/billing/rules.ts"];
	expect(characterization(sources, tests)).toMatchObject({
		pinned: [],
		characterize: false,
	});
	expect(
		characterization(sources, tests, parseZones("yellow src/ui\n")),
	).toMatchObject({ pinned: [], characterize: false });
	expect(
		characterization(
			sources,
			tests,
			parseZones("red src/billing\nyellow src\n"),
		),
	).toMatchObject({ pinned: [], characterize: false });
	expect(
		characterization(
			["src/ui/x.ts", ...sources],
			tests,
			parseZones("yellow src\n"),
		).pinned,
	).toEqual([
		{ path: "src/ui/x.ts", reason: "no test references it" },
		{ path: "src/billing/rules.ts", reason: "yellow zone" },
	]);
});

test("migration and behavior-preserving refactor plans select the differential archetype", () => {
	const migration = classifyTestArchetypes({
		text: "## Why\n\nMigrate the billing engine to the new calculation pipeline with identical outputs.\n",
		paths: ["src/billing/rules.ts"],
	});
	expect(migration.primary).toBe("differential");
	expect(migration.archetypes).toEqual(["differential"]);
	const rec = migration.recommendations[0];
	expect(rec?.archetype).toBe("differential");
	expect(rec?.signals.length).toBeGreaterThan(0);
	expect(rec?.checklist.join(" ").toLowerCase()).toContain("before");
	expect(rec?.checklist.join(" ").toLowerCase()).toContain("equivalence");

	const refactor = classifyTestArchetypes({
		text: "## What Changes\n\nBehavior-preserving refactor of discount calculation internals.\n",
		paths: ["src/billing/rules.ts"],
	});
	expect(refactor.primary).toBe("differential");
	expect(refactor.archetypes).toEqual(["differential"]);

	const replacement = classifyTestArchetypes({
		text: "## What Changes\n\nDrop-in replacement for the legacy report builder.\n",
	});
	expect(replacement.primary).toBe("differential");
});

test("invariant-heavy modules select the property-based archetype without auto-installing packages", () => {
	const byPath = classifyTestArchetypes({
		text: "## Why\n\nSupport nested filters.\n",
		paths: ["src/query/query-parser.ts"],
	});
	expect(byPath.primary).toBe("property-based");
	expect(byPath.archetypes).toEqual(["property-based"]);
	const checklist = byPath.recommendations[0]?.checklist
		.join(" ")
		.toLowerCase();
	expect(checklist).toContain("invariant");
	expect(checklist).toContain("auto-install");

	for (const samplePath of [
		"src/order/state-machine.ts",
		"src/http/router.ts",
		"src/auth/policy-evaluator.ts",
		"src/jobs/scheduler.ts",
		"src/codec/serializer.ts",
		"src/text/normalizer.ts",
		"src/rules/commit-guard.ts",
	]) {
		const classified = classifyTestArchetypes({ paths: [samplePath] });
		expect(classified.archetypes, samplePath).toContain("property-based");
	}

	const byText = classifyTestArchetypes({
		text: "## What Changes\n\nAdd a new state machine and policy evaluator for approval transitions.\n",
	});
	expect(byText.primary).toBe("property-based");
	expect(byText.archetypes).toEqual(["property-based"]);
});

test("user-facing flows and API or CLI contract surfaces select the end-to-end archetype", () => {
	const cliContract = classifyTestArchetypes({
		text: "## What Changes\n\nExpose a new CLI subcommand for exporting audit snapshots.\n",
		paths: ["src/bin/audit.ts"],
	});
	expect(cliContract.primary).toBe("end-to-end");
	expect(cliContract.archetypes).toEqual(["end-to-end"]);
	const checklist = cliContract.recommendations[0]?.checklist
		.join(" ")
		.toLowerCase();
	expect(checklist).toContain("happy path");
	expect(checklist).toContain("failure");

	const userFlow = classifyTestArchetypes({
		text: "## Why\n\nAdd user-facing onboarding flow for repository setup.\n",
		paths: ["src/onboarding/setup.ts"],
	});
	expect(userFlow.primary).toBe("end-to-end");
	expect(userFlow.archetypes).toEqual(["end-to-end"]);

	const apiRoute = classifyTestArchetypes({
		text: "## What Changes\n\nAdd orders API endpoint.\n",
		paths: ["app/api/orders/route.ts"],
	});
	expect(apiRoute.primary).toBe("end-to-end");
	expect(apiRoute.archetypes).toEqual(["end-to-end"]);
});

test("combined signals return every matching archetype in priority order", () => {
	const parserRefactor = classifyTestArchetypes({
		text: "## Why\n\nBehavior-preserving refactor of the query parser.\n",
		paths: ["src/query/parser.ts"],
	});
	expect(parserRefactor.primary).toBe("differential");
	expect(parserRefactor.archetypes).toEqual(["differential", "property-based"]);
	expect(parserRefactor.recommendations.map((r) => r.archetype)).toEqual([
		"differential",
		"property-based",
	]);

	const cliRouterMigration = classifyTestArchetypes({
		text: "## What Changes\n\nMigrate the CLI command router to a new dispatch table with exact parity.\n",
		paths: ["src/cli/router.ts"],
	});
	expect(cliRouterMigration.primary).toBe("differential");
	expect(cliRouterMigration.archetypes).toEqual([
		"differential",
		"property-based",
		"end-to-end",
	]);
});

test("out-of-scope sections do not trigger false-positive archetypes on ordinary feature changes", async () => {
	const root = repo();
	write(root, ".delivery/zones", "yellow src/billing\n");
	write(
		root,
		"openspec/changes/ordinary/proposal.md",
		[
			"## Why",
			"",
			"Add a seasonal discount badge to the button label.",
			"",
			"## Impact",
			"",
			"`src/billing/rules.ts`, `src/ui/button.ts`",
			"",
			"## Out of Scope",
			"",
			"### Non-goals",
			"",
			"- Migrating legacy parsers.",
			"",
			"### Still out of scope",
			"",
			"- Rewriting the CLI router.",
			"",
		].join("\n"),
	);
	write(
		root,
		"openspec/changes/ordinary/design.md",
		[
			"## Architecture",
			"",
			"Update the discount badge copy.",
			"",
			"## Rejected Alternatives",
			"",
			"- Rewriting the parser or migrating the CLI router.",
			"",
		].join("\n"),
	);
	const changeDir = join(root, "openspec/changes/ordinary");

	const archetypes = await classifyChangeArchetypes(root, changeDir);
	expect(archetypes.primary).toBe("example-unit");
	expect(archetypes.archetypes).toEqual(["example-unit"]);
	expect(archetypes.recommendations).toHaveLength(1);

	const briefPath = join(root, ".review/ordinary-brief.md");
	write(
		root,
		".review/ordinary-brief.md",
		"## Why\n\nUpdate button copy.\n\n## Impact\n\n`src/ui/button.ts`\n\n## Out of Scope\n\n- Migrating `src/query/parser.ts`.\n",
	);
	const briefResult = await classifyChangeArchetypes(root, briefPath);
	expect(briefResult.archetypes).toEqual(["example-unit"]);
	expect(briefResult.planned).toEqual(["src/ui/button.ts"]);

	const check = await checkCharacterization(root, changeDir);
	expect(Object.keys(check).sort()).toEqual([
		"characterize",
		"covered",
		"pinned",
		"planned",
		"uncovered",
	]);
	expect(check).toMatchObject({
		characterize: true,
		uncovered: ["src/ui/button.ts"],
		pinned: [
			{ path: "src/ui/button.ts", reason: "no test references it" },
			{ path: "src/billing/rules.ts", reason: "yellow zone" },
		],
	});
});

test("archetypes CLI classifies change directories, work-item JSON files, and fails closed on missing input", async () => {
	const root = repo();
	write(
		root,
		"src/query/parser.ts",
		"export const parse = (s: string) => s;\n",
	);
	git(root, "add", ".");
	git(root, "commit", "-q", "-m", "add parser");

	const changeDir = join(root, "openspec/changes/parser-refactor");
	write(
		root,
		"openspec/changes/parser-refactor/proposal.md",
		"## Why\n\nRefactor parser internals while keeping identical behavior.\n\n## Impact\n\n`src/query/parser.ts`\n",
	);
	write(
		root,
		"openspec/changes/parser-refactor/design.md",
		"## Architecture\n\nPreserve token stream parity.\n",
	);

	const dirRun = Bun.spawnSync(
		[
			process.execPath,
			join(import.meta.dir, "characterize.ts"),
			"archetypes",
			root,
			changeDir,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	expect(dirRun.exitCode).toBe(0);
	const dirOutput = JSON.parse(dirRun.stdout.toString());
	expect(dirOutput.primary).toBe("differential");
	expect(dirOutput.archetypes).toEqual(["differential", "property-based"]);
	expect(dirOutput.planned).toEqual(["src/query/parser.ts"]);

	const workItemPath = join(root, ".review/work-item.json");
	write(
		root,
		".review/work-item.json",
		JSON.stringify({
			title: "Add CLI command for policy evaluator",
			body: "## What to build\n\nExpose a user-facing CLI subcommand backed by the policy evaluator.\n",
		}),
	);
	const fileRun = Bun.spawnSync(
		[
			process.execPath,
			join(import.meta.dir, "characterize.ts"),
			"archetypes",
			root,
			workItemPath,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	expect(fileRun.exitCode).toBe(0);
	const fileOutput = JSON.parse(fileRun.stdout.toString());
	expect(fileOutput.archetypes).toEqual(["property-based", "end-to-end"]);

	const missingRun = Bun.spawnSync(
		[
			process.execPath,
			join(import.meta.dir, "characterize.ts"),
			"archetypes",
			root,
			join(root, "openspec/changes/does-not-exist"),
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	expect(missingRun.exitCode).toBe(1);

	const usageRun = Bun.spawnSync(
		[process.execPath, join(import.meta.dir, "characterize.ts"), "unknown"],
		{ stdout: "pipe", stderr: "pipe" },
	);
	expect(usageRun.exitCode).toBe(2);

	const badJsonPath = join(root, ".review/not-an-object.json");
	write(root, ".review/not-an-object.json", '["array"]');
	const badJsonRun = Bun.spawnSync(
		[
			process.execPath,
			join(import.meta.dir, "characterize.ts"),
			"archetypes",
			root,
			badJsonPath,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	expect(badJsonRun.exitCode).toBe(1);

	const splitChangeDir = join(root, "openspec/changes/split-sections");
	write(
		root,
		"openspec/changes/split-sections/proposal.md",
		"## Why\n\nUpdate checkout.\n\n## Out of Scope\n\n- Rewriting parsers.\n",
	);
	write(
		root,
		"openspec/changes/split-sections/design.md",
		"### Approach\n\nAdd user-facing checkout flow.\n",
	);
	const splitResult = await classifyChangeArchetypes(root, splitChangeDir);
	expect(splitResult.archetypes).toEqual(["end-to-end"]);
});

test("draft classifies test archetypes and test-writer enforces declared archetypes", () => {
	const root = join(import.meta.dir, "..", "..");
	const draft = readFileSync(join(root, "skills/draft/SKILL.md"), "utf8")
		.replaceAll('"${FACTORY_ROOT}/scripts/', "scripts/")
		.replaceAll('.ts"', ".ts");
	expect(draft).toContain(CHARACTERIZE_ARCHETYPES_INVOCATION);
	expect(draft).toContain("reference/spec-authoring-cases.md");
	const flatDraft = draft.replace(/\s+/g, " ").toLowerCase();
	expect(flatDraft).toContain("differential");
	expect(flatDraft).toContain("property-based");
	expect(flatDraft).toContain("end-to-end");

	const draftRef = readFileSync(
		join(root, "skills/draft/reference/spec-authoring-cases.md"),
		"utf8",
	);
	expect(draftRef).toContain("## Test archetypes");
	const flatDraftRef = draftRef.replace(/\s+/g, " ").toLowerCase();
	expect(flatDraftRef).toContain("baseline");
	expect(flatDraftRef).toContain("invariant");
	expect(flatDraftRef).toContain("happy path");

	const writer = readFileSync(
		join(root, "factory/agents/test-writer.md"),
		"utf8",
	);
	expect(writer).toContain("## Test archetypes");
	const flatWriter = writer.replace(/\s+/g, " ").toLowerCase();
	expect(flatWriter).toContain("differential");
	expect(flatWriter).toContain("baseline");
	expect(flatWriter).toContain("property-based");
	expect(flatWriter).toContain("invariant");
	expect(flatWriter).toContain("end-to-end");
	expect(flatWriter).toMatch(/never.*install|do not.*install/);
});

const STATEFUL_CHANGES: Array<{ name: string; text: string; paths: string[] }> =
	[
		{
			name: "concurrency",
			text: "Fix a race condition between two workers taking the same job.",
			paths: ["src/queue/worker.ts"],
		},
		{
			name: "distributed-state",
			text: "Replicate session state across nodes with eventual consistency.",
			paths: ["src/session/store.ts"],
		},
		{
			name: "retries",
			text: "Add exponential backoff to the retry loop for failed deliveries.",
			paths: ["src/delivery/sender.ts"],
		},
		{
			name: "state-machine",
			text: "Extend the order state machine with a refund transition.",
			paths: ["src/orders/order.ts"],
		},
		{
			name: "consensus",
			text: "Change leader election so a quorum is required.",
			paths: ["src/cluster/election.ts"],
		},
		{
			name: "lease-dedupe",
			text: "Renew the lease before expiry and dedupe redelivered events.",
			paths: ["src/events/handler.ts"],
		},
		{
			name: "idempotency",
			text: "Make the payment endpoint idempotent with idempotency keys.",
			paths: ["src/payments/charge.ts"],
		},
	];

test("formal verification is never classified unless opted in", () => {
	for (const change of STATEFUL_CHANGES) {
		const plain = classifyTestArchetypes({
			text: change.text,
			paths: change.paths,
		});
		expect(plain.archetypes, change.name).not.toContain("formal-verification");
		expect(
			classifyTestArchetypes({
				text: change.text,
				paths: change.paths,
				formalVerificationOptIn: false,
			}),
			change.name,
		).toEqual(plain);
	}
});

test("default classification output is byte-identical with or without the option object", async () => {
	const sample = {
		text: "Refactor the parser, keeping identical behavior. Add a CLI command.",
		paths: ["src/query/parser.ts", "src/cli/main.ts"],
	};
	const baseline = classifyTestArchetypes(sample);
	expect(baseline.archetypes).toEqual([
		"differential",
		"property-based",
		"end-to-end",
	]);
	expect(JSON.stringify(classifyTestArchetypes(sample))).toBe(
		JSON.stringify(
			classifyTestArchetypes({ ...sample, formalVerificationOptIn: undefined }),
		),
	);
	expect(
		classifyTestArchetypes({ text: "Add a settings page.", paths: [] }),
	).toEqual({
		primary: "example-unit",
		archetypes: ["example-unit"],
		recommendations: [
			{
				archetype: "example-unit",
				rationale: expect.any(String),
				signals: [],
				checklist: expect.any(Array),
			},
		],
	});
});

test("opt-in adds formal-verification for each stateful safety-floor subsystem", () => {
	for (const change of STATEFUL_CHANGES) {
		const result = classifyTestArchetypes({
			text: change.text,
			paths: change.paths,
			formalVerificationOptIn: true,
		});
		expect(result.archetypes, change.name).toContain(
			FORMAL_VERIFICATION_ARCHETYPE,
		);
		const entry = result.recommendations.find(
			(item) => item.archetype === "formal-verification",
		);
		expect(entry?.signals.length, change.name).toBeGreaterThan(0);
		expect(entry?.checklist.join(" ")).toMatch(/red-proof/);
		expect(entry?.checklist.join(" ")).toMatch(/do not auto-install/);
		expect(result.primary, change.name).not.toBe("formal-verification");
	}
});

test("opt-in also triggers from stateful paths alone and keeps other archetypes first", () => {
	const byPath = classifyTestArchetypes({
		text: "Tighten timeouts.",
		paths: ["src/net/retry.ts"],
		formalVerificationOptIn: true,
	});
	expect(byPath.archetypes).toEqual(["example-unit", "formal-verification"]);
	expect(byPath.primary).toBe("example-unit");

	const withParser = classifyTestArchetypes({
		text: "Refactor the lease renewal parser.",
		paths: ["src/lease/parser.ts"],
		formalVerificationOptIn: true,
	});
	expect(withParser.archetypes).toEqual([
		"differential",
		"property-based",
		"formal-verification",
	]);
	expect(withParser.primary).toBe("differential");
});

test("opt-in does not trigger on plain UI, docs, lockfile, or out-of-scope text", () => {
	const cases = [
		{ text: "Restyle the settings page button.", paths: ["src/ui/button.ts"] },
		{ text: "Update the README install steps.", paths: ["README.md"] },
		{ text: "Bump dependencies.", paths: ["package-lock.json", "bun.lock"] },
		{
			text: "## Why\n\nAdd a banner.\n\n## Out of Scope\n\n- Retry logic and race conditions.\n",
			paths: ["src/ui/banner.ts"],
		},
		{
			text: "Add a note.",
			paths: ["docs/retry-guide.md", "tests/retry.test.ts"],
		},
	];
	for (const item of cases) {
		const result = classifyTestArchetypes({
			...item,
			formalVerificationOptIn: true,
		});
		expect(result.archetypes, item.text).not.toContain("formal-verification");
	}
});

test("classifyChangeArchetypes only records formal-verification when opted in", async () => {
	const root = repo();
	write(root, "src/jobs/lease.ts", "export const lease = 1;\n");
	git(root, "add", ".");
	git(root, "commit", "-q", "-m", "lease");
	const changeDir = join(root, "openspec/changes/lease-renewal");
	write(
		root,
		"openspec/changes/lease-renewal/proposal.md",
		"## Why\n\nWorkers race to renew the same lease.\n\n## Impact\n\n`src/jobs/lease.ts`\n",
	);
	const plain = await classifyChangeArchetypes(root, changeDir);
	expect(plain.archetypes).toEqual(["example-unit"]);
	const optedOut = await classifyChangeArchetypes(root, changeDir, {
		formalVerificationOptIn: false,
	});
	expect(optedOut).toEqual(plain);
	const optedIn = await classifyChangeArchetypes(root, changeDir, {
		formalVerificationOptIn: true,
	});
	expect(optedIn.archetypes).toEqual(["example-unit", "formal-verification"]);
	expect(optedIn.planned).toEqual(plain.planned);
});

test("archetypes CLI --formal-verify is opt-in and leaves default output unchanged", async () => {
	const root = repo();
	write(root, "src/jobs/lease.ts", "export const lease = 1;\n");
	git(root, "add", ".");
	git(root, "commit", "-q", "-m", "lease");
	const changeDir = join(root, "openspec/changes/lease-renewal");
	write(
		root,
		"openspec/changes/lease-renewal/proposal.md",
		"## Why\n\nWorkers race to renew the same lease.\n\n## Impact\n\n`src/jobs/lease.ts`\n",
	);
	const run = (...extra: string[]) =>
		Bun.spawnSync(
			[
				process.execPath,
				join(import.meta.dir, "characterize.ts"),
				"archetypes",
				root,
				changeDir,
				...extra,
			],
			{ stdout: "pipe", stderr: "pipe" },
		);
	const plain = run();
	expect(plain.exitCode).toBe(0);
	expect(JSON.parse(plain.stdout.toString()).archetypes).toEqual([
		"example-unit",
	]);
	const flagged = run("--formal-verify");
	expect(flagged.exitCode).toBe(0);
	expect(JSON.parse(flagged.stdout.toString()).archetypes).toEqual([
		"example-unit",
		"formal-verification",
	]);
	const flagFirst = Bun.spawnSync(
		[
			process.execPath,
			join(import.meta.dir, "characterize.ts"),
			"--formal-verify",
			"archetypes",
			root,
			changeDir,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	expect(JSON.parse(flagFirst.stdout.toString()).archetypes).toContain(
		"formal-verification",
	);
	const check = Bun.spawnSync(
		[
			process.execPath,
			join(import.meta.dir, "characterize.ts"),
			"check",
			root,
			changeDir,
			"--formal-verify",
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	expect(check.exitCode).toBe(2);
});

test("draft documents the opt-in formal verification archetype, red-proof, and drift check", () => {
	const root = join(import.meta.dir, "..", "..");
	const draft = readFileSync(join(root, "skills/draft/SKILL.md"), "utf8");
	expect(draft).toContain("--formal-verify");
	const ref = readFileSync(
		join(root, "skills/draft/reference/spec-authoring-cases.md"),
		"utf8",
	);
	expect(ref).toContain("### Opt-in formal verification");
	const flat = ref.replace(/\s+/g, " ");
	expect(flat).toContain("`formal-verification`");
	expect(flat).toContain("broken variant");
	expect(flat).toContain("`syncCommit`");
	expect(flat).toContain("formal-verify.ts");
	expect(flat).toMatch(/Never install a model-checking binary/);
});
