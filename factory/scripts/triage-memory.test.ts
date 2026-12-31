import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	TRIAGE_RUBRIC_PATHS,
	TRIAGE_SAFETY_FLOOR_TOPICS,
	discoverTriageRubric,
	evaluateReviewerComment,
	parseTriageRubric,
	proposeTriageRuleFromRetro,
	readTriageRubricAt,
	safetyFloorTopics,
	validateTriageRule,
} from "./triage-memory";

const SCRIPT = join(import.meta.dir, "triage-memory.ts");
const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
	const dir = mkdtempSync(join(tmpdir(), "triage-memory-"));
	dirs.push(dir);
	return dir;
}

function write(root: string, path: string, body: string): string {
	const file = join(root, path);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, body);
	return file;
}

const UNUSED_IMPORT_RULE = [
	"## Rule: unused-import-in-generated",
	"- Pattern: unused import",
	"- Topic: style",
	"- Skip when: the file is under a generated directory and the import is emitted by the generator.",
	"- Do not skip when: the file is hand-written or the import changes runtime behaviour.",
	"- Reply: The generator emits this import; the file is regenerated on every build.",
	"",
].join("\n");

const RUBRIC = `# Automated-reviewer triage rubric\n\n${UNUSED_IMPORT_RULE}`;

function bot(body: string, extra: Record<string, unknown> = {}) {
	return { id: "c1", body, automatedReviewer: true, ...extra };
}

function run(...args: string[]) {
	const proc = Bun.spawnSync(["bun", SCRIPT, ...args], {
		stdout: "pipe",
		stderr: "pipe",
	});
	return {
		code: proc.exitCode,
		stdout: proc.stdout.toString(),
		stderr: proc.stderr.toString(),
	};
}

describe("rubric parsing and validation", () => {
	test("a complete bounded rule is accepted", () => {
		const parsed = parseTriageRubric(RUBRIC);
		expect(parsed.rejected).toEqual([]);
		expect(parsed.rules).toHaveLength(1);
		expect(parsed.rules[0]).toMatchObject({
			id: "unused-import-in-generated",
			pattern: "unused import",
			topic: "style",
		});
	});

	test("Match is accepted as a synonym for Pattern", () => {
		const parsed = parseTriageRubric(RUBRIC.replace("- Pattern:", "- Match:"));
		expect(parsed.rules[0]?.pattern).toBe("unused import");
	});

	test("a rule missing Skip when fails closed and is never applied", () => {
		const parsed = parseTriageRubric(RUBRIC.replace(/- Skip when:.*\n/, ""));
		expect(parsed.rules).toEqual([]);
		expect(parsed.rejected[0]?.id).toBe("unused-import-in-generated");
		expect(parsed.rejected[0]?.problems.join(" ")).toMatch(/Skip when/);
		const result = evaluateReviewerComment(
			bot("This has an unused import."),
			parsed,
		);
		expect(result.action).toBe("normal-review");
		expect(result.ruleId).toBeUndefined();
	});

	test("a rule missing Do not skip when fails closed and is never applied", () => {
		const parsed = parseTriageRubric(
			RUBRIC.replace(/- Do not skip when:.*\n/, ""),
		);
		expect(parsed.rules).toEqual([]);
		expect(parsed.rejected[0]?.problems.join(" ")).toMatch(/Do not skip when/);
		expect(
			evaluateReviewerComment(bot("unused import here"), parsed).action,
		).toBe("normal-review");
	});

	test("empty or placeholder bounds fail closed", () => {
		for (const bound of ["", "   ", "TODO(operator): fill in", "<describe>"]) {
			const verdict = validateTriageRule({
				id: "x",
				pattern: "unused import",
				skipWhen: bound,
				doNotSkipWhen: "the import changes behaviour",
			});
			expect(verdict.ok).toBe(false);
		}
	});

	test("a rule without an id or pattern fails closed", () => {
		expect(
			validateTriageRule({
				id: "",
				pattern: "x",
				skipWhen: "a",
				doNotSkipWhen: "b",
			}).ok,
		).toBe(false);
		expect(
			validateTriageRule({
				id: "ok",
				pattern: "",
				skipWhen: "a",
				doNotSkipWhen: "b",
			}).ok,
		).toBe(false);
	});

	test("an invalid or oversized regex pattern fails closed", () => {
		expect(
			validateTriageRule({
				id: "r",
				pattern: "/(unclosed/",
				skipWhen: "a",
				doNotSkipWhen: "b",
			}).ok,
		).toBe(false);
		expect(
			validateTriageRule({
				id: "r",
				pattern: "a".repeat(500),
				skipWhen: "a",
				doNotSkipWhen: "b",
			}).ok,
		).toBe(false);
	});

	test("duplicate rule ids are both rejected", () => {
		const parsed = parseTriageRubric(`${RUBRIC}\n${UNUSED_IMPORT_RULE}`);
		expect(parsed.rules).toEqual([]);
		expect(parsed.rejected).toHaveLength(2);
	});

	test("one bad rule does not disable a good one", () => {
		const bad = ["## Rule: no-bounds", "- Pattern: missing docstring", ""].join(
			"\n",
		);
		const parsed = parseTriageRubric(`${RUBRIC}\n${bad}`);
		expect(parsed.rules.map((rule) => rule.id)).toEqual([
			"unused-import-in-generated",
		]);
		expect(parsed.rejected.map((rule) => rule.id)).toEqual(["no-bounds"]);
	});
});

describe("safety floor", () => {
	test("the floor lists every required topic", () => {
		for (const topic of [
			"security",
			"auth",
			"privacy",
			"billing",
			"data",
			"migration",
			"schema",
			"idempotency",
			"concurrency",
		]) {
			expect([...TRIAGE_SAFETY_FLOOR_TOPICS] as string[]).toContain(topic);
		}
	});

	const examples: Record<string, string> = {
		security: "possible security issue in this handler",
		auth: "the authorization check is skipped on this path",
		privacy: "this logs a privacy-sensitive value (PII)",
		billing: "the payment amount is rounded before billing",
		data: "this can cause data loss on retry",
		migration: "this migration is not reversible",
		schema: "the schema change drops a column",
		idempotency: "this handler is not idempotent",
		concurrency: "race condition between the two writers",
	};

	for (const topic of TRIAGE_SAFETY_FLOOR_TOPICS) {
		test(`a rule targeting ${topic} is rejected fail-closed`, () => {
			for (const field of ["pattern", "topic", "skipWhen"] as const) {
				const rule = {
					id: `skip-${topic}`,
					pattern: "harmless wording",
					topic: "style",
					skipWhen: "the comment is cosmetic",
					doNotSkipWhen: "behaviour changes",
					[field]: `${topic} finding`,
				};
				const verdict = validateTriageRule(rule);
				expect(verdict.ok).toBe(false);
				expect(verdict.safetyFloorBlocked).toBe(true);
			}
		});

		test(`an incoming ${topic} comment bypasses a matching skip rule`, () => {
			const body = examples[topic] ?? topic;
			const permissive = parseTriageRubric(
				[
					"## Rule: catch-all",
					"- Pattern: /./",
					"- Skip when: the comment repeats a known false positive.",
					"- Do not skip when: the code under the comment changed.",
					"",
				].join("\n"),
			);
			expect(permissive.rules).toHaveLength(1);
			const result = evaluateReviewerComment(bot(body), permissive);
			expect(result.action).toBe("normal-review");
			expect(result.safetyFloorTriggered).toBe(true);
			expect(result.ruleId).toBeUndefined();
			expect(safetyFloorTopics(body)).toContain(topic);
		});
	}

	test("common variants hit the floor", () => {
		for (const text of [
			"authentication",
			"authorisation",
			"CSRF token",
			"XSS",
			"SQL injection",
			"encryption at rest",
			"deadlock",
			"database",
		]) {
			expect(safetyFloorTopics(text).length).toBeGreaterThan(0);
		}
	});

	test("ordinary words are not mistaken for floor topics", () => {
		for (const text of [
			"the author of this function",
			"metadata field naming",
			"rename this variable",
			"unused import",
		]) {
			expect(safetyFloorTopics(text)).toEqual([]);
		}
	});

	test("a floor topic in the Do not skip when bound is allowed", () => {
		const verdict = validateTriageRule({
			id: "r",
			pattern: "unused import",
			skipWhen: "the file is generated",
			doNotSkipWhen: "the import touches auth or migration code",
		});
		expect(verdict.ok).toBe(true);
	});

	test("a floor topic in the anchored path forces normal review", () => {
		const parsed = parseTriageRubric(RUBRIC);
		const result = evaluateReviewerComment(
			bot("unused import", {
				anchor: { path: "db/migrations/001_init.sql" },
			}),
			parsed,
		);
		expect(result.action).toBe("normal-review");
		expect(result.safetyFloorTriggered).toBe(true);
	});

	test("evaluation re-validates rules handed in directly", () => {
		const result = evaluateReviewerComment(bot("unused import"), {
			rules: [
				{
					id: "smuggled",
					pattern: "unused import",
					skipWhen: "",
					doNotSkipWhen: "",
				},
			],
			rejected: [],
		});
		expect(result.action).toBe("normal-review");
	});
});

describe("pre-triage evaluation", () => {
	test("a matching bounded rule yields a candidate skip that still needs a reply", () => {
		const result = evaluateReviewerComment(
			bot("There is an unused import on line 3."),
			parseTriageRubric(RUBRIC),
		);
		expect(result.action).toBe("candidate-skip-with-reply");
		expect(result.ruleId).toBe("unused-import-in-generated");
		expect(result.safetyFloorTriggered).toBe(false);
		expect(result.reason).toMatch(/Skip when/);
		expect(result.reason).toMatch(/Do not skip when/);
		expect(result.reason).toMatch(/reply/i);
	});

	test("no matching rule yields normal review with a reason", () => {
		const result = evaluateReviewerComment(
			bot("Consider renaming this variable."),
			parseTriageRubric(RUBRIC),
		);
		expect(result.action).toBe("normal-review");
		expect(result.reason.length).toBeGreaterThan(0);
	});

	test("a comment from a person is never matched against the rubric", () => {
		const result = evaluateReviewerComment(
			{ id: "c2", body: "unused import", automatedReviewer: false },
			parseTriageRubric(RUBRIC),
		);
		expect(result.action).toBe("normal-review");
	});

	test("a malformed comment throws rather than being dropped", () => {
		expect(() =>
			evaluateReviewerComment({ id: "c" }, parseTriageRubric(RUBRIC)),
		).toThrow();
	});

	test("a regex pattern is matched case-insensitively", () => {
		const parsed = parseTriageRubric(
			RUBRIC.replace(
				"- Pattern: unused import",
				"- Pattern: /unused\\s+imports?/",
			),
		);
		expect(
			evaluateReviewerComment(bot("UNUSED   IMPORTS here"), parsed).action,
		).toBe("candidate-skip-with-reply");
	});

	test("a contract-test drift claim naming a test file triggers test-first with a concrete hint", () => {
		const result = evaluateReviewerComment(
			bot(
				'Contract test drift: `scripts/forge-comments.test.ts` still asserts the old shape, so the test "parses discussions" will fail.',
			),
			parseTriageRubric(RUBRIC),
		);
		expect(result.action).toBe("test-first-shortcut");
		expect(result.testCommandHint).toContain("scripts/forge-comments.test.ts");
		expect(result.testCommandHint).toContain("parses discussions");
		expect(result.safetyFloorTriggered).toBe(false);
	});

	test("a broken assertion claim triggers test-first even when a skip rule matches", () => {
		const result = evaluateReviewerComment(
			bot(
				"unused import aside, the assertion in tests/test_orders.py no longer matches the new return value.",
			),
			parseTriageRubric(RUBRIC),
		);
		expect(result.action).toBe("test-first-shortcut");
		expect(result.testCommandHint).toContain("tests/test_orders.py");
	});

	test("a drift claim without a named file still asks to find and run the implied test", () => {
		const result = evaluateReviewerComment(
			bot("The test expectations are out of date after this change."),
			parseTriageRubric(RUBRIC),
		);
		expect(result.action).toBe("test-first-shortcut");
		expect(result.testCommandHint).toMatch(/implied/);
	});

	test("the safety floor outranks the test-first shortcut", () => {
		const result = evaluateReviewerComment(
			bot("The auth contract test in auth.test.ts is now broken."),
			parseTriageRubric(RUBRIC),
		);
		expect(result.action).toBe("normal-review");
		expect(result.safetyFloorTriggered).toBe(true);
	});
});

describe("retro promotion", () => {
	const strong = {
		pattern: "unused import in generated code",
		confidence: "strong",
		occurrences: 3,
		evidence: ["!12", "!19", "!27"],
	};

	test("a strong pattern proposes a bounded candidate rule that fails closed until reviewed", () => {
		const root = scratch();
		write(root, TRIAGE_RUBRIC_PATHS[0], RUBRIC);
		const before = readFileSync(join(root, TRIAGE_RUBRIC_PATHS[0]), "utf8");
		const listing = readdirSync(root, { recursive: true });

		const proposal = proposeTriageRuleFromRetro(strong);
		expect(proposal.ok).toBe(true);
		if (!proposal.ok) return;
		expect(proposal.markdown).toContain("## Rule: ");
		expect(proposal.markdown).toContain(
			"- Pattern: unused import in generated code",
		);
		expect(proposal.markdown).toContain("- Skip when:");
		expect(proposal.markdown).toContain("- Do not skip when:");
		expect(proposal.markdown).toContain("!27");
		const parsed = parseTriageRubric(proposal.markdown);
		expect(parsed.rules).toEqual([]);
		expect(parsed.rejected).toHaveLength(1);

		expect(readFileSync(join(root, TRIAGE_RUBRIC_PATHS[0]), "utf8")).toBe(
			before,
		);
		expect(readdirSync(root, { recursive: true })).toEqual(listing);
	});

	test("a filled-in proposal becomes a valid rule", () => {
		const proposal = proposeTriageRuleFromRetro(strong);
		if (!proposal.ok) throw new Error("expected a proposal");
		const filled = proposal.markdown
			.replace(/- Skip when:.*/, "- Skip when: the file is generated.")
			.replace(
				/- Do not skip when:.*/,
				"- Do not skip when: the file is hand-written.",
			);
		expect(parseTriageRubric(filled).rules).toHaveLength(1);
	});

	test("non-strong patterns are refused", () => {
		for (const confidence of ["candidate", "recurring"]) {
			expect(
				proposeTriageRuleFromRetro({ ...strong, confidence, occurrences: 5 })
					.ok,
			).toBe(false);
		}
		expect(proposeTriageRuleFromRetro({ ...strong, occurrences: 2 }).ok).toBe(
			false,
		);
	});

	test("safety-floor patterns are refused", () => {
		const refused = proposeTriageRuleFromRetro({
			...strong,
			pattern: "missing CSRF token check",
		});
		expect(refused.ok).toBe(false);
		if (refused.ok) return;
		expect(refused.safetyFloorBlocked).toBe(true);
		expect(proposeTriageRuleFromRetro({ ...strong, topic: "billing" }).ok).toBe(
			false,
		);
	});

	test("malformed input is refused", () => {
		expect(proposeTriageRuleFromRetro({ pattern: "" }).ok).toBe(false);
		expect(proposeTriageRuleFromRetro(null).ok).toBe(false);
	});
});

describe("rubric discovery", () => {
	test("finds .agents/review-triage.md before .delivery/review-triage.md", () => {
		const root = scratch();
		write(root, ".delivery/review-triage.md", "# delivery");
		write(root, ".agents/review-triage.md", RUBRIC);
		const found = discoverTriageRubric(root);
		expect(found.found).toBe(true);
		if (!found.found) return;
		expect(found.path).toBe(".agents/review-triage.md");
		expect(found.markdown).toBe(RUBRIC);
	});

	test("falls back to .delivery/review-triage.md", () => {
		const root = scratch();
		write(root, ".delivery/review-triage.md", RUBRIC);
		const found = discoverTriageRubric(root);
		expect(found.found && found.path).toBe(".delivery/review-triage.md");
	});

	test("never reads a rubric from the ignored .review directory", () => {
		const root = scratch();
		write(root, ".review/review-triage.md", RUBRIC);
		write(root, ".review/.agents/review-triage.md", RUBRIC);
		expect(discoverTriageRubric(root).found).toBe(false);
		expect(TRIAGE_RUBRIC_PATHS.some((path) => path.includes(".review"))).toBe(
			false,
		);
		expect(() => readTriageRubricAt(root, ".review/review-triage.md")).toThrow(
			/\.review/,
		);
	});

	test("refuses a symlinked rubric file", () => {
		const root = scratch();
		const outside = write(scratch(), "evil.md", RUBRIC);
		mkdirSync(join(root, ".agents"));
		symlinkSync(outside, join(root, ".agents/review-triage.md"));
		write(root, ".delivery/review-triage.md", RUBRIC);
		const found = discoverTriageRubric(root);
		expect(found.found).toBe(false);
		if (found.found) return;
		expect(found.refused.join(" ")).toMatch(/symlink/);
	});

	test("refuses a symlinked parent directory", () => {
		const root = scratch();
		const outside = scratch();
		write(outside, "review-triage.md", RUBRIC);
		symlinkSync(outside, join(root, ".agents"));
		const found = discoverTriageRubric(root);
		expect(found.found).toBe(false);
		if (found.found) return;
		expect(found.refused.join(" ")).toMatch(/symlink/);
	});

	test("refuses path traversal and absolute paths", () => {
		const root = scratch();
		for (const path of [
			"../review-triage.md",
			".agents/../../x.md",
			"/etc/passwd",
			".agents\\review-triage.md",
		]) {
			expect(() => readTriageRubricAt(root, path)).toThrow();
		}
	});

	test("reports nothing found when no rubric is committed", () => {
		const found = discoverTriageRubric(scratch());
		expect(found).toEqual({ found: false, refused: [] });
	});
});

describe("CLI", () => {
	test("validate a repo with a good rubric exits 0", () => {
		const root = scratch();
		write(root, ".agents/review-triage.md", RUBRIC);
		const out = run("validate", root);
		expect(out.code).toBe(0);
		expect(JSON.parse(out.stdout)).toMatchObject({
			found: true,
			path: ".agents/review-triage.md",
			valid: ["unused-import-in-generated"],
			rejected: [],
		});
	});

	test("validate exits 3 when any rule is rejected", () => {
		const root = scratch();
		const file = write(
			root,
			".delivery/review-triage.md",
			"## Rule: bad\n- Pattern: security nit\n- Skip when: always\n- Do not skip when: never\n",
		);
		const out = run("validate", file);
		expect(out.code).toBe(3);
		const json = JSON.parse(out.stdout);
		expect(json.rejected[0].safetyFloorBlocked).toBe(true);
	});

	test("evaluate prints the pre-triage action", () => {
		const root = scratch();
		const rubric = write(root, "rubric.md", RUBRIC);
		const comment = write(
			root,
			"comment.json",
			JSON.stringify(bot("unused import")),
		);
		const out = run("evaluate", rubric, comment);
		expect(out.code).toBe(0);
		expect(JSON.parse(out.stdout).action).toBe("candidate-skip-with-reply");
	});

	test("propose prints a candidate and refuses a weak pattern with exit 3", () => {
		const root = scratch();
		const good = write(
			root,
			"good.json",
			JSON.stringify({
				pattern: "trailing comma",
				confidence: "strong",
				occurrences: 4,
			}),
		);
		const weak = write(
			root,
			"weak.json",
			JSON.stringify({
				pattern: "trailing comma",
				confidence: "recurring",
				occurrences: 2,
			}),
		);
		const ok = run("propose", good);
		expect(ok.code).toBe(0);
		expect(ok.stdout).toContain("- Do not skip when:");
		expect(run("propose", weak).code).toBe(3);
	});

	test("an unknown command prints usage and exits 2", () => {
		const out = run("nope");
		expect(out.code).toBe(2);
		expect(out.stderr).toMatch(/usage/);
	});

	test("safety floor catches unauthenticated, traversal, RCE, privilege escalation, leaks, and TOCTOU", () => {
		const cases = [
			"Endpoint is reachable unauthenticated",
			"Possible path traversal via the filename parameter",
			"Allows privilege escalation to admin",
			"Remote code execution via unsafe eval",
			"Passed to the shell unescaped (RCE)",
			"Leaks the API key in application logs",
			"TOCTOU race between check and use",
		];
		for (const body of cases) {
			expect(safetyFloorTopics(body).length, body).toBeGreaterThan(0);
		}
	});
});
