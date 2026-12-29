import { afterEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSpendRecord } from "./run-spend";
import {
	freezeAgainstLiveConstitution,
	freezeRunContract,
} from "./sdlc-constitution";
import { hasSecretLike } from "./state-handoff";

const script = join(import.meta.dir, "state-handoff.ts");
const constitution = join(import.meta.dir, "sdlc-constitution.ts");
const bootstrap = join(import.meta.dir, "conductor-bootstrap.ts");
const RUN = "demo-run";
const SHA = "a".repeat(40);
const HUMAN_OWNED = [
	"merge",
	"tracker-close",
	"release-risk",
	"gate-override",
	"skill-install",
];

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function repo(): string {
	const dir = mkdtempSync(join(tmpdir(), "state-handoff-"));
	dirs.push(dir);
	return dir;
}

function draft() {
	return {
		version: 1,
		runId: RUN,
		planVersion: 1,
		goal: "Show spend",
		scope: ["Add a panel"],
		nonGoals: ["Billing"],
		tickets: [
			{
				key: "WORK-1",
				title: "Add a panel",
				acceptance: ["Given costs, when loaded, then grouped"],
				blockedBy: [],
			},
		],
		permittedWrites: [
			"implementation",
			"tests",
			"gates",
			"change-request",
			"draft-change-request",
			"tracker-comment",
			"board-status",
			"routing-artifacts",
		],
		humanOwned: HUMAN_OWNED,
		approval: { who: "operator", words: "yes", at: "2026-10-18T00:00:00.000Z" },
	};
}

const CONTRACT = freezeAgainstLiveConstitution(draft());

interface LedgerOptions {
	generation?: number;
	extra?: string;
	status?: string;
	named?: string | false;
}

function ledger(options: LedgerOptions = {}): string {
	const named =
		options.named === false
			? ""
			: `Run contract: .delivery/runs/${RUN}.run-contract.json (${options.named ?? CONTRACT.contractHash})\n`;
	return `# Demo run

Ids: ${RUN}, WORK-1, ../evil
Generation: ${options.generation ?? 3}
${named}Remote: ssh://git@gitlab.example.com/acme/app.git

## Keys

| Key | Title | Stage | MR | Blocked by | Status |
|-----|-------|-------|----|------------|--------|
| WORK-1 | Add a panel | review | !7 | none | ${options.status ?? "[paused: budget]"} |

## Stops

- 2026-10-18T00:00:00Z paused for the operator at ${SHA}
${options.extra ?? ""}`;
}

function workItem(ref = "WORK-1", body = "Group costs by service"): string {
	return `${JSON.stringify(
		{
			version: 1,
			provider: "local",
			ref,
			type: "task",
			title: "Add a panel",
			body,
			blockedBy: [],
			notes: [],
		},
		null,
		2,
	)}\n`;
}

function spend(generation = 4, approvedCeiling = 20): string {
	const record = {
		...createSpendRecord({ runId: RUN, limit: 10, unit: "dispatches" }),
		generation,
		approvedCeiling,
		spent: 6,
	};
	return `${JSON.stringify(record, null, 2)}\n`;
}

interface SeedOptions extends LedgerOptions {
	contract?: unknown;
	spend?: string | false;
	stateRoot?: string;
}

function seed(root: string, options: SeedOptions = {}): void {
	const state = options.stateRoot ?? join(root, ".delivery");
	const runs = join(state, "runs");
	mkdirSync(runs, { recursive: true });
	writeFileSync(join(runs, `${RUN}.md`), ledger(options));
	if (options.contract !== false) {
		writeFileSync(
			join(runs, `${RUN}.run-contract.json`),
			JSON.stringify(options.contract ?? CONTRACT),
		);
	}
	if (options.spend !== false) {
		writeFileSync(join(runs, `${RUN}.spend.json`), options.spend ?? spend());
	}
	mkdirSync(join(root, ".delivery", "work-items"), { recursive: true });
	writeFileSync(
		join(root, ".delivery", "work-items", "WORK-1.json"),
		workItem(),
	);
	const dir = join(root, ".review", "mr-7", SHA);
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, "max.md"),
		`# Review\n\nNo findings.\n\n<!-- code-review-max:mr=7 head=${SHA} -->\n`,
	);
	writeFileSync(
		join(dir, "review-scope.json"),
		`{"files":["a.ts"],"head":"${SHA}"}`,
	);
}

function run(
	script_: string,
	args: string[],
	extraEnv: Record<string, string> = {},
) {
	const env: Record<string, string | undefined> = { ...process.env };
	for (const name of [
		"DELIVERY_STATE_ROOT",
		"DELIVERY_WORKER_JOURNAL",
		"DELIVERY_LEVEL",
		"FACTORY_ROOT",
	]) {
		delete env[name];
	}
	const proc = Bun.spawnSync(["bun", script_, ...args], {
		env: { ...env, ...extraEnv },
	});
	return {
		code: proc.exitCode,
		out: proc.stdout.toString(),
		err: proc.stderr.toString(),
	};
}

function exportBundle(
	root: string,
	bundle: string,
	env: Record<string, string> = {},
) {
	return run(script, ["export", root, RUN, bundle], env);
}

function importBundle(
	root: string,
	bundle: string,
	env: Record<string, string> = {},
) {
	return run(script, ["import", root, bundle], env);
}

interface TestBundle {
	runId: string;
	ledger: string;
	ledgerGeneration: number;
	runContract?: unknown;
	spend?: Record<string, unknown>;
	workItems: Array<{ ref: string; content: string }>;
	reviewArtifacts: Array<{
		mr: string;
		headSha: string;
		maxMd: string;
		reviewScope?: string;
	}>;
}

function tamper(path: string, edit: (bundle: TestBundle) => void) {
	const bundle = JSON.parse(readFileSync(path, "utf8"));
	edit(bundle);
	writeFileSync(path, JSON.stringify(bundle));
}

function allFiles(dir: string): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name))
		.sort();
}

function snapshot(root: string): Record<string, string> {
	return Object.fromEntries(
		allFiles(root).map((path) => [path, readFileSync(path, "utf8")]),
	);
}

function exported(): { a: string; bundle: string } {
	const a = repo();
	seed(a);
	const bundle = join(repo(), "bundle.json");
	const result = exportBundle(a, bundle);
	expect(result.err).toBe("");
	expect(result.code).toBe(0);
	return { a, bundle };
}

describe("state-handoff", () => {
	test("round-trips a paused run into a fresh repo", () => {
		const a = repo();
		const b = repo();
		seed(a);
		mkdirSync(join(a, ".delivery", "runtime"), { recursive: true });
		writeFileSync(
			join(a, ".delivery", "runtime", "mcp-inventory.json"),
			'{"servers":[]}',
		);
		const bundle = join(repo(), "bundle.json");
		const result = exportBundle(a, bundle);
		expect(result.err).toBe("");
		expect(result.code).toBe(0);
		expect(statSync(bundle).mode & 0o777).toBe(0o600);
		const parsed = JSON.parse(readFileSync(bundle, "utf8"));
		expect(parsed.ledgerGeneration).toBe(3);
		expect(parsed.workItems.map((w: { ref: string }) => w.ref)).toEqual([
			"WORK-1",
		]);
		expect(parsed.reviewArtifacts).toHaveLength(1);
		expect(parsed.spend.approvedCeiling).toBe(20);
		expect(readFileSync(bundle, "utf8")).not.toContain("mcp-inventory");

		const imported = importBundle(b, bundle);
		expect(imported.err).toBe("");
		expect(imported.code).toBe(0);
		expect(JSON.parse(imported.out)).toMatchObject({
			generation: 3,
			workItemsWritten: ["WORK-1"],
			reviewArtifactsWritten: 1,
			contractWritten: true,
			spendWritten: true,
		});
		const runs = join(b, ".delivery", "runs");
		expect(readFileSync(join(runs, `${RUN}.md`), "utf8")).toBe(ledger());
		expect(
			readFileSync(join(b, ".delivery", "work-items", "WORK-1.json"), "utf8"),
		).toBe(workItem());
		expect(
			JSON.parse(readFileSync(join(runs, `${RUN}.spend.json`), "utf8")),
		).toEqual(JSON.parse(spend()));
		expect(existsSync(join(b, ".review", "mr-7", SHA, "max.md"))).toBe(true);
		expect(
			existsSync(join(b, ".review", "mr-7", SHA, "review-scope.json")),
		).toBe(true);
		const files = allFiles(join(b, ".delivery")).join("\n");
		expect(files).not.toContain(".lock");
		expect(files).not.toContain(".tmp");
		expect(files).not.toContain("mcp-inventory");
		expect(files).not.toContain("model-inventory");

		const contract = join(runs, `${RUN}.run-contract.json`);
		const check = run(constitution, ["check", contract, "execute", "WORK-1"]);
		expect(check.code).toBe(0);
		const facts = run(bootstrap, [b, RUN, "", "-"]);
		expect(facts.code).toBe(0);
		expect(JSON.parse(facts.out).contract.path).toBe(contract);
	});

	test("imports over an older local ledger and keeps its generation", () => {
		const a = repo();
		const b = repo();
		seed(a, { generation: 5 });
		seed(b, { generation: 2, spend: false });
		const bundle = join(repo(), "bundle.json");
		expect(exportBundle(a, bundle).code).toBe(0);
		expect(importBundle(b, bundle).code).toBe(0);
		expect(
			readFileSync(join(b, ".delivery", "runs", `${RUN}.md`), "utf8"),
		).toBe(ledger({ generation: 5 }));
	});

	test("adopts a high-generation ledger in one write", () => {
		const a = repo();
		seed(a, { generation: 50_000 });
		const bundle = join(repo(), "bundle.json");
		expect(exportBundle(a, bundle).code).toBe(0);
		const b = repo();
		const started = performance.now();
		const result = importBundle(b, bundle);
		expect(result.err).toBe("");
		expect(result.code).toBe(0);
		expect(performance.now() - started).toBeLessThan(10_000);
		expect(
			readFileSync(join(b, ".delivery", "runs", `${RUN}.md`), "utf8"),
		).toBe(ledger({ generation: 50_000 }));
	});

	test("any run, spend, or worker lock refuses export and writes no bundle", () => {
		for (const lock of [
			["runs", `${RUN}.md.lock`],
			["runs", `${RUN}.lock`],
			["runs", `${RUN}.spend.json.lock`],
			["workers", RUN, "WORK-1.md.lock"],
		]) {
			const a = repo();
			seed(a);
			mkdirSync(join(a, ".delivery", ...lock), { recursive: true });
			const bundle = join(a, "bundle.json");
			const result = exportBundle(a, bundle);
			expect(result.code).toBe(1);
			expect(result.err).toContain("lock");
			expect(existsSync(bundle)).toBe(false);
		}
	});

	test("an in-flight key refuses export and import", () => {
		for (const status of [
			"[executing]",
			"[in progress]",
			"[discovering]",
			"",
		]) {
			const a = repo();
			seed(a, { status });
			const bundle = join(a, "bundle.json");
			const result = exportBundle(a, bundle);
			expect(result.code).toBe(1);
			expect(result.err).toContain("WORK-1 is not paused");
			expect(existsSync(bundle)).toBe(false);
		}
		for (const status of [
			"[paused]",
			"[stopped: operator stopped]",
			"[waiting: pipeline]",
			"[groomed]",
			"[drafted]",
			"[ready !7]",
			"[go !7]",
			"[merged !7]",
		]) {
			const a = repo();
			seed(a, { status });
			expect(exportBundle(a, join(a, "bundle.json")).code).toBe(0);
		}
		const { bundle } = exported();
		tamper(bundle, (b) => {
			b.ledger = b.ledger.replace("[paused: budget]", "[executing]");
		});
		const b = repo();
		const result = importBundle(b, bundle);
		expect(result.code).toBe(1);
		expect(result.err).toContain("not paused");
		expect(existsSync(join(b, ".delivery"))).toBe(false);
	});

	test("the shared scanner catches every credential shape and spares hashes", () => {
		const secrets = [
			"Authorization: Bearer abcdefghijklmnop",
			"curl -H 'Bearer abcdefghij1234'",
			"key=abcdef123456",
			"api_key: hunter2hunter2",
			"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl",
			"-----BEGIN OPENSSH PRIVATE KEY-----",
			"-----BEGIN ENCRYPTED PRIVATE KEY-----",
			"https://deploy:hunter2@gitlab.example.com/acme/app.git",
			"https://oauth2@gitlab.example.com/acme/app.git",
			`gldt-${"a".repeat(20)}`,
			`glptt-${"b".repeat(20)}`,
			`glpat-${"c".repeat(20)}`,
			`ghs_${"d".repeat(36)}`,
			`ghr_${"e".repeat(36)}`,
			`ATATT3x${"f".repeat(30)}`,
			"Q29uZ3JhdHVsYXRpb25zIHlvdSBmb3VuZCBpdA9x",
			`${"0123456789abcdef".repeat(4)}`,
		];
		for (const secret of secrets) {
			expect([secret, hasSecretLike(`note: ${secret}`)]).toEqual([
				secret,
				true,
			]);
		}
		const benign = [
			`head ${SHA}`,
			`<!-- code-review-max:mr=7 head=${SHA} -->`,
			`Run contract: x.json (sha256:${"1".repeat(64)})`,
			"Remote: ssh://git@gitlab.example.com/acme/app.git",
			"git@gitlab.example.com:acme/app.git",
			"- 2026-10-18T00:00:00Z paused for the operator",
		];
		for (const line of benign) {
			expect([line, hasSecretLike(line)]).toEqual([line, false]);
		}
	});

	test("the SHA exemption never hides a 40-hex token", () => {
		const hex = "0123456789abcdef0123456789abcdef01234567";
		for (const secret of [
			`Remote: https://${hex}@github.com/acme/app.git`,
			`curl -H "Bearer ${hex}"`,
			`glcbt-1_${hex}`,
			`token_${hex}`,
		]) {
			expect([secret, hasSecretLike(secret)]).toEqual([secret, true]);
		}
		for (const line of [
			`head: ${hex}`,
			`<!-- code-review-max:mr=7 head=${hex} -->`,
			`https://gitlab.example.com/acme/app/-/commit/${hex}`,
			`range ${hex}..${SHA}`,
		]) {
			expect([line, hasSecretLike(line)]).toEqual([line, false]);
		}
	});

	test("only a run contract ticket's key skips the field-name scan", () => {
		const { bundle } = exported();
		tamper(bundle, (b) => {
			Object.assign(b.workItems[0] ?? {}, { key: "hunter2hunter2" });
		});
		const b = repo();
		const result = importBundle(b, bundle);
		expect(result.code).toBe(1);
		expect(result.err).toContain("secret-like content found in work item #1");
		expect(result.err).not.toContain("hunter2hunter2");
		expect(existsSync(join(b, ".delivery"))).toBe(false);
	});

	test("a secret in the ledger refuses export without leaking it", () => {
		for (const secret of [
			`glpat-${"x".repeat(20)}`,
			"Authorization: Bearer abcdefghijklmnop",
			"key=abcdef123456",
			"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl",
			"-----BEGIN RSA PRIVATE KEY-----",
			"https://deploy:hunter2@gitlab.example.com/acme/app.git",
		]) {
			const a = repo();
			seed(a, { extra: `- 2026-10-18T00:01:00Z saw ${secret}\n` });
			const bundle = join(a, "bundle.json");
			const result = exportBundle(a, bundle);
			expect(result.code).toBe(1);
			expect(result.err).toContain("ledger");
			expect(result.err + result.out).not.toContain(secret);
			expect(existsSync(bundle)).toBe(false);
		}
	});

	test("a secret in an invalid run contract is never echoed to stderr", () => {
		const token = `ghp_${"q".repeat(36)}`;
		const a = repo();
		seed(a, {
			contract: { ...CONTRACT, permittedWrites: [token] },
		});
		const bundle = join(a, "bundle.json");
		const result = exportBundle(a, bundle);
		expect(result.code).toBe(1);
		expect(result.err).toContain("run contract");
		expect(result.err + result.out).not.toContain(token);
		expect(existsSync(bundle)).toBe(false);

		const { bundle: good } = exported();
		tamper(good, (b) => {
			b.runContract = { ...CONTRACT, permittedWrites: [token] };
		});
		const b = repo();
		const imported = importBundle(b, good);
		expect(imported.code).toBe(1);
		expect(imported.err).toContain("run contract");
		expect(imported.err + imported.out).not.toContain(token);
		expect(existsSync(join(b, ".delivery"))).toBe(false);
	});

	test("a secret in a work item, review, or spend record refuses export", () => {
		const token = `ghp_${"y".repeat(36)}`;
		const a = repo();
		seed(a);
		writeFileSync(
			join(a, ".delivery", "work-items", "WORK-1.json"),
			workItem("WORK-1", `note ${token}`),
		);
		const bundle = join(a, "bundle.json");
		const item = exportBundle(a, bundle);
		expect(item.code).toBe(1);
		expect(item.err).toContain("WORK-1");
		expect(item.err).not.toContain(token);
		expect(existsSync(bundle)).toBe(false);

		const b = repo();
		seed(b);
		writeFileSync(
			join(b, ".review", "mr-7", SHA, "max.md"),
			`# Review\n\n${token}\n\n<!-- code-review-max:mr=7 head=${SHA} -->\n`,
		);
		const review = exportBundle(b, join(b, "bundle.json"));
		expect(review.code).toBe(1);
		expect(review.err).toContain("review");
		expect(review.err).not.toContain(token);
		expect(existsSync(join(b, "bundle.json"))).toBe(false);

		const c = repo();
		const record = JSON.parse(spend());
		record.checkpoints = [
			{
				at: "2026-10-18T00:00:00Z",
				kind: "report",
				spent: 1,
				ceiling: 20,
				source: "dispatch-estimate",
				note: `saw ${token}`,
			},
		];
		seed(c, { spend: JSON.stringify(record) });
		const spent = exportBundle(c, join(c, "bundle.json"));
		expect(spent.code).toBe(1);
		expect(spent.err).toContain("spend record");
		expect(spent.err).not.toContain(token);
		expect(existsSync(join(c, "bundle.json"))).toBe(false);
	});

	test("export skips unstamped review files and rejects bad run ids", () => {
		const a = repo();
		seed(a);
		writeFileSync(
			join(a, ".review", "mr-7", SHA, "max.md"),
			"# Review\n\n<!-- code-review-max:mr=8 head=bbbb -->\n",
		);
		const bundle = join(a, "bundle.json");
		expect(exportBundle(a, bundle).code).toBe(0);
		expect(JSON.parse(readFileSync(bundle, "utf8")).reviewArtifacts).toEqual(
			[],
		);
		const bad = run(script, ["export", a, "../x", join(a, "bad.json")]);
		expect(bad.code).toBe(1);
		expect(existsSync(join(a, "bad.json"))).toBe(false);
	});

	test("equal or newer local generation refuses import and leaves the ledger", () => {
		const { bundle } = exported();
		for (const generation of [3, 4]) {
			const b = repo();
			seed(b, { generation });
			const before = snapshot(b);
			const result = importBundle(b, bundle);
			expect(result.code).toBe(1);
			expect(result.err).toContain("equal or newer");
			expect(snapshot(b)).toEqual(before);
		}
	});

	test("a local lock or a divergent Stops line refuses import and writes nothing", () => {
		const { bundle } = exported();
		const locked = repo();
		mkdirSync(join(locked, ".delivery", "runs", `${RUN}.md.lock`), {
			recursive: true,
		});
		const lockedResult = importBundle(locked, bundle);
		expect(lockedResult.code).toBe(1);
		expect(lockedResult.err).toContain("lock");
		expect(allFiles(locked)).toEqual([]);
		expect(existsSync(join(locked, ".review"))).toBe(false);
		expect(existsSync(join(locked, ".delivery", "work-items"))).toBe(false);

		const diverged = repo();
		const runs = join(diverged, ".delivery", "runs");
		mkdirSync(runs, { recursive: true });
		writeFileSync(
			join(runs, `${RUN}.md`),
			ledger({
				generation: 1,
				extra: "- 2026-10-18T00:09:00Z stopped here only\n",
			}),
		);
		const before = snapshot(diverged);
		const result = importBundle(diverged, bundle);
		expect(result.code).toBe(1);
		expect(result.err).toContain("lost an older line");
		expect(snapshot(diverged)).toEqual(before);
		expect(existsSync(join(diverged, ".review"))).toBe(false);
		expect(existsSync(join(diverged, ".delivery", "work-items"))).toBe(false);
	});

	test("path traversal, mismatched stamps, and unrelated refs refuse import", () => {
		const { bundle } = exported();
		const cases: Array<(b: TestBundle) => void> = [
			(b) => {
				b.runId = "../escape";
			},
			(b) => {
				b.workItems = b.workItems.map((x) => ({ ...x, ref: "../../escape" }));
			},
			(b) => {
				b.workItems.push({ ref: "OTHER-1", content: workItem("OTHER-1") });
			},
			(b) => {
				b.workItems.push({ ...(b.workItems[0] as TestBundle["workItems"][0]) });
			},
			(b) => {
				b.workItems = b.workItems.map((x) => ({ ...x, content: "{not json" }));
			},
			(b) => {
				b.workItems = b.workItems.map((x) => ({
					...x,
					content: workItem("WORK-2"),
				}));
			},
			(b) => {
				b.reviewArtifacts = b.reviewArtifacts.map((x) => ({
					...x,
					mr: "../7",
				}));
			},
			(b) => {
				b.reviewArtifacts = b.reviewArtifacts.map((x) => ({
					...x,
					mr: "99",
					maxMd: `# Review\n<!-- code-review-max:mr=99 head=${SHA} -->`,
				}));
			},
			(b) => {
				b.reviewArtifacts = b.reviewArtifacts.map((x) => ({
					...x,
					headSha: "abc",
				}));
			},
			(b) => {
				b.reviewArtifacts = b.reviewArtifacts.map((x) => ({
					...x,
					maxMd: "# Review\n<!-- code-review-max:mr=9 head=x -->",
				}));
			},
			(b) => {
				b.reviewArtifacts = b.reviewArtifacts.map((x) => ({
					...x,
					reviewScope: "{broken",
				}));
			},
			(b) => {
				b.ledgerGeneration = 9;
			},
		];
		for (const edit of cases) {
			const bad = join(repo(), "bad.json");
			writeFileSync(bad, readFileSync(bundle, "utf8"));
			tamper(bad, edit);
			const b = repo();
			expect(importBundle(b, bad).code).toBe(1);
			expect(existsSync(join(b, ".delivery"))).toBe(false);
			expect(existsSync(join(b, ".review"))).toBe(false);
		}
	});

	test("a secret in the bundle refuses import, including in a work item ref", () => {
		const token = `ghp_${"z".repeat(36)}`;
		const edits: Array<(b: TestBundle) => void> = [
			(b) => {
				b.workItems = b.workItems.map((x) => ({
					...x,
					content: `{"t":"ATATT3x${"z".repeat(30)}"}`,
				}));
			},
			(b) => {
				b.workItems = b.workItems.map((x) => ({ ...x, ref: token }));
			},
			(b) => {
				b.ledger = b.ledger.replace(
					"paused for the operator",
					"Authorization: Bearer abcdefghijklmnop",
				);
			},
			(b) => {
				(b.spend as Record<string, unknown>).checkpoints = [{ note: token }];
			},
		];
		for (const edit of edits) {
			const { bundle } = exported();
			tamper(bundle, edit);
			const b = repo();
			const result = importBundle(b, bundle);
			expect(result.code).toBe(1);
			expect(result.err).toContain("secret-like");
			expect(result.err + result.out).not.toContain(token);
			expect(existsSync(join(b, ".delivery"))).toBe(false);
		}
	});

	test("a mismatched constitution hash refuses export and import", () => {
		const skewed = freezeRunContract(draft(), `sha256:${"0".repeat(64)}`);
		const a = repo();
		seed(a, { contract: skewed, named: skewed.contractHash });
		const bundle = join(a, "bundle.json");
		expect(exportBundle(a, bundle).code).toBe(1);
		expect(existsSync(bundle)).toBe(false);

		const { bundle: good } = exported();
		tamper(good, (b) => {
			b.runContract = skewed;
		});
		const b = repo();
		const result = importBundle(b, good);
		expect(result.code).toBe(1);
		expect(result.err).toContain("constitution");
		expect(existsSync(join(b, ".delivery"))).toBe(false);
	});

	test("a ledger that names a run contract requires the matching one", () => {
		const missing = repo();
		seed(missing, { contract: false });
		const noContract = exportBundle(missing, join(missing, "bundle.json"));
		expect(noContract.code).toBe(1);
		expect(noContract.err).toContain("names a run contract");

		const other = repo();
		seed(other, { named: `sha256:${"2".repeat(64)}` });
		const wrong = exportBundle(other, join(other, "bundle.json"));
		expect(wrong.code).toBe(1);
		expect(wrong.err).toContain("different run contract");

		const { bundle } = exported();
		tamper(bundle, (b) => {
			b.runContract = undefined;
		});
		const b = repo();
		const result = importBundle(b, bundle);
		expect(result.code).toBe(1);
		expect(result.err).toContain("names a run contract");
		expect(existsSync(join(b, ".delivery"))).toBe(false);

		const unnamed = repo();
		seed(unnamed, { contract: false, named: false });
		const plain = join(repo(), "bundle.json");
		expect(exportBundle(unnamed, plain).code).toBe(0);
		const target = repo();
		mkdirSync(join(target, ".delivery", "runs"), { recursive: true });
		writeFileSync(
			join(target, ".delivery", "runs", `${RUN}.run-contract.json`),
			JSON.stringify(CONTRACT),
		);
		const before = snapshot(target);
		const kept = importBundle(target, plain);
		expect(kept.code).toBe(1);
		expect(kept.err).toContain("exists locally but the bundle carries none");
		expect(snapshot(target)).toEqual(before);
	});

	test("the spend record carries over and is never reset", () => {
		const { bundle } = exported();
		const older = repo();
		mkdirSync(join(older, ".delivery", "runs"), { recursive: true });
		const spendFile = join(older, ".delivery", "runs", `${RUN}.spend.json`);
		writeFileSync(spendFile, spend(1, 10));
		expect(importBundle(older, bundle).code).toBe(0);
		expect(JSON.parse(readFileSync(spendFile, "utf8")).approvedCeiling).toBe(
			20,
		);

		const newer = repo();
		mkdirSync(join(newer, ".delivery", "runs"), { recursive: true });
		const newerFile = join(newer, ".delivery", "runs", `${RUN}.spend.json`);
		writeFileSync(newerFile, spend(9, 40));
		const before = snapshot(newer);
		const refused = importBundle(newer, bundle);
		expect(refused.code).toBe(1);
		expect(refused.err).toContain("spend record");
		expect(snapshot(newer)).toEqual(before);

		const a = repo();
		seed(a, { spend: false });
		const bare = join(repo(), "bundle.json");
		expect(exportBundle(a, bare).code).toBe(0);
		expect(JSON.parse(readFileSync(bare, "utf8")).spend).toBeUndefined();
		const keeps = repo();
		mkdirSync(join(keeps, ".delivery", "runs"), { recursive: true });
		const keptFile = join(keeps, ".delivery", "runs", `${RUN}.spend.json`);
		writeFileSync(keptFile, spend(2, 30));
		expect(importBundle(keeps, bare).code).toBe(0);
		expect(readFileSync(keptFile, "utf8")).toBe(spend(2, 30));
	});

	test("DELIVERY_STATE_ROOT moves runs but work items stay under the repo", () => {
		const a = repo();
		const stateA = repo();
		seed(a, { stateRoot: stateA });
		const bundle = join(repo(), "bundle.json");
		const result = exportBundle(a, bundle, { DELIVERY_STATE_ROOT: stateA });
		expect(result.err).toBe("");
		expect(result.code).toBe(0);
		const parsed = JSON.parse(readFileSync(bundle, "utf8"));
		expect(parsed.ledgerGeneration).toBe(3);
		expect(parsed.workItems.map((w: { ref: string }) => w.ref)).toEqual([
			"WORK-1",
		]);
		expect(parsed.spend).toBeDefined();

		const b = repo();
		const stateB = repo();
		const imported = importBundle(b, bundle, { DELIVERY_STATE_ROOT: stateB });
		expect(imported.err).toBe("");
		expect(imported.code).toBe(0);
		expect(existsSync(join(stateB, "runs", `${RUN}.md`))).toBe(true);
		expect(existsSync(join(stateB, "runs", `${RUN}.spend.json`))).toBe(true);
		expect(existsSync(join(b, ".delivery", "work-items", "WORK-1.json"))).toBe(
			true,
		);
		expect(existsSync(join(stateB, "work-items"))).toBe(false);
	});

	test("a symlink on the path refuses export and import", () => {
		const a = repo();
		seed(a);
		const elsewhere = repo();
		const items = join(a, ".delivery", "work-items");
		writeFileSync(join(elsewhere, "WORK-1.json"), workItem());
		rmSync(items, { recursive: true });
		symlinkSync(elsewhere, items);
		const bundle = join(a, "bundle.json");
		const result = exportBundle(a, bundle);
		expect(result.code).toBe(1);
		expect(result.err).toContain("symlink");
		expect(existsSync(bundle)).toBe(false);

		const { bundle: good } = exported();
		const b = repo();
		const outside = repo();
		symlinkSync(outside, join(b, ".review"));
		const imported = importBundle(b, good);
		expect(imported.code).toBe(1);
		expect(imported.err).toContain("symlink");
		expect(existsSync(join(b, ".delivery"))).toBe(false);
		expect(allFiles(outside)).toEqual([]);
	});

	test("review-scope.json is written even when max.md already exists", () => {
		const { bundle } = exported();
		const b = repo();
		const dir = join(b, ".review", "mr-7", SHA);
		mkdirSync(dir, { recursive: true });
		const local = `# Local review\n\n<!-- code-review-max:mr=7 head=${SHA} -->\n`;
		writeFileSync(join(dir, "max.md"), local);
		expect(importBundle(b, bundle).code).toBe(0);
		expect(readFileSync(join(dir, "max.md"), "utf8")).toBe(local);
		expect(readFileSync(join(dir, "review-scope.json"), "utf8")).toBe(
			`{"files":["a.ts"],"head":"${SHA}"}`,
		);
	});
});
