import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { decideStage3Readiness } from "./stage3-readiness";
import {
	ViewSnapshot,
	escapeTsvCell,
	exportView,
	renderSnapshot,
	renderSnapshotTsv,
} from "./view-export";

const SCRIPT = join(import.meta.dir, "view-export.ts");
const HEAD = "a".repeat(40);
const OLD_HEAD = "b".repeat(40);
const BASE = "c".repeat(40);
const IID = "740";
const RUN = "demo-run";
const WITHHELD = "[withheld: may carry a secret]";

const made: string[] = [];
afterAll(() => {
	for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function repo(): string {
	const dir = mkdtempSync(join(tmpdir(), "dsk-11-view-export-"));
	made.push(dir);
	return dir;
}

function put(root: string, path: string, text: string): string {
	const full = join(root, path);
	mkdirSync(join(full, ".."), { recursive: true });
	writeFileSync(full, text);
	return full;
}

function ledgerText(extra?: { stops?: string[] }): string {
	return [
		"# Demo run",
		"",
		`Ids: ${RUN}, DEMO-1, DEMO-2`,
		"Created: 2026-12-16",
		"Generation: 7",
		"",
		"## Keys",
		"",
		"| Key | Title | Stage | MR | Blocked by | Status |",
		"|-----|-------|-------|----|------------|--------|",
		`| DEMO-1 | First change | Stage 5 | !${IID} | | [merged !${IID}] |`,
		"| DEMO-2 | Second change | Stage 2 | | DEMO-1, DEMO-3 | [groomed] |",
		"",
		"## Verdicts",
		"",
		"| Date | MR | Kind | Head | Base | Patch-id | Verdict | By | Host | Model |",
		"|------|----|------|------|------|----------|---------|----|------|-------|",
		`| 2026-12-16 | !${IID} | review | ${HEAD} | ${BASE} | | ready | worker-a | host-a | model-a |`,
		"",
		"## Decisions",
		"",
		"- 2026-12-16 run - a decision line that the export never copies",
		"",
		"## Approvals",
		"",
		"## Stops",
		"",
		...(extra?.stops ?? []).map((line) => `- ${line}`),
		"",
	].join("\n");
}

function maxPass(options?: {
	iid?: string;
	head?: string;
	verdict?: string | null;
	marker?: string | null;
}): string {
	const iid = options?.iid ?? IID;
	const head = options?.head ?? HEAD;
	const verdict = options?.verdict === undefined ? "PASS" : options.verdict;
	const marker =
		options?.marker === undefined
			? `<!-- code-review-max:mr=${iid} head=${head} -->`
			: options.marker;
	return [
		`## Code review max: !${iid}`,
		"",
		`**Head:** \`${head}\``,
		...(verdict === null ? [] : [`**Verdict:** ${verdict}`]),
		"",
		"### Findings",
		"",
		"No findings.",
		"",
		...(marker === null ? [] : [marker]),
		"",
	].join("\n");
}

function approachPass(options?: {
	head?: string;
	verdict?: string | null;
	marker?: string | null;
}): string {
	const head = options?.head ?? HEAD;
	const verdict =
		options?.verdict === undefined ? "the approach is sound" : options.verdict;
	const marker =
		options?.marker === undefined
			? `<!-- mr-review:${head} -->`
			: options.marker;
	return [
		`## Second-pass review: !${IID}`,
		"",
		...(verdict === null ? [] : [`**Verdict:** ${verdict}`]),
		"",
		"Correctness pass: no open findings.",
		"",
		...(marker === null ? [] : [marker]),
		"",
	].join("\n");
}

function briefText(options?: {
	iid?: string;
	verdict?: string | null;
	commit?: string;
}): string {
	const iid = options?.iid ?? IID;
	const verdict = options?.verdict === undefined ? "GO" : options.verdict;
	const commit = options?.commit ?? HEAD.slice(0, 7);
	return [
		`## Release readiness: !${iid} DEMO-1 - First change`,
		"",
		...(verdict === null
			? ["The checks are listed below."]
			: [
					`**${verdict}**. Checked at commit ${commit}. Pushing again voids this verdict unless the change itself stays the same.`,
				]),
		"",
		"The change is small and two-way.",
		"",
		"### Should fix",
		"- A doc line is missing.",
		"",
		"### Rollback",
		"- Trigger: a failing check",
		"- Steps: revert the change",
		"",
	].join("\n");
}

function pin(root: string, head: string, name: string, text: string): string {
	return put(root, `.review/mr-${IID}/${head}/${name}`, text);
}

function fullFixture(): string {
	const root = repo();
	put(root, `.delivery/runs/${RUN}.md`, ledgerText());
	pin(root, HEAD, "max.md", maxPass());
	pin(root, HEAD, "summary.md", approachPass());
	pin(root, HEAD, "readiness.md", briefText());
	return root;
}

interface Run {
	code: number;
	stdout: string;
	stderr: string;
}

function run(args: string[], env?: Record<string, string>): Run {
	const clean = { ...process.env };
	for (const name of [
		"DELIVERY_STATE_ROOT",
		"DELIVERY_WORKER_JOURNAL",
		"DELIVERY_LEVEL",
	]) {
		delete clean[name];
	}
	const proc = Bun.spawnSync(["bun", SCRIPT, ...args], {
		stdout: "pipe",
		stderr: "pipe",
		env: { ...clean, ...env },
	});
	return {
		code: proc.exitCode ?? 1,
		stdout: proc.stdout.toString(),
		stderr: proc.stderr.toString(),
	};
}

function exportJson(args: string[], env?: Record<string, string>) {
	const result = run(args, env);
	return { ...result, json: result.stdout ? JSON.parse(result.stdout) : null };
}

function tree(root: string): Record<string, string> {
	const out: Record<string, string> = {};
	const walk = (dir: string) => {
		for (const name of readdirSync(dir).sort()) {
			const full = join(dir, name);
			const stat = lstatSync(full);
			const key = relative(root, full);
			if (stat.isDirectory()) {
				out[key] = `dir:${stat.mtimeMs}`;
				walk(full);
			} else if (stat.isSymbolicLink()) {
				out[key] = "link";
			} else {
				out[key] =
					`file:${stat.mtimeMs}:${stat.size}:${readFileSync(full, "utf8")}`;
			}
		}
	};
	walk(root);
	return out;
}

const REVIEW = (root: string, extra: string[] = []) => [
	"review",
	root,
	"--mr",
	IID,
	"--head",
	HEAD,
	...extra,
];
const READINESS = (root: string, extra: string[] = []) => [
	"readiness",
	root,
	"--mr",
	IID,
	"--head",
	HEAD,
	...extra,
];

describe("view export: a schema-validated snapshot", () => {
	test("a status snapshot lists the run and its keys", () => {
		const root = fullFixture();
		const result = exportJson(["status", root]);
		expect(result.code).toBe(0);
		const snapshot = ViewSnapshot.parse(result.json);
		expect(snapshot.view).toBe("status");
		if (snapshot.view !== "status") throw new Error("wrong view");
		expect(snapshot.run).toEqual({
			id: RUN,
			title: "Demo run",
			generation: 7,
			created: "2026-12-16",
		});
		expect(snapshot.keys).toEqual([
			{
				key: "DEMO-1",
				title: "First change",
				stage: "Stage 5",
				mr: `!${IID}`,
				blockedBy: [],
				status: `[merged !${IID}]`,
			},
			{
				key: "DEMO-2",
				title: "Second change",
				stage: "Stage 2",
				mr: null,
				blockedBy: ["DEMO-1", "DEMO-3"],
				status: "[groomed]",
			},
		]);
		expect(snapshot.verdicts).toEqual([
			{
				date: "2026-12-16",
				mr: `!${IID}`,
				kind: "review",
				head: HEAD,
				verdict: "ready",
				by: "worker-a",
			},
		]);
		expect(snapshot.evidence).toEqual([
			{
				name: "ledger",
				path: `.delivery/runs/${RUN}.md`,
				state: "current",
				detail: expect.any(String),
			},
		]);
		expect(snapshot.complete).toBe(true);
		expect(result.stdout).not.toContain("a decision line");
	});

	test("the status view honours the state root override", () => {
		const root = repo();
		const state = repo();
		put(state, `runs/${RUN}.md`, ledgerText());
		const result = exportJson(["status", root], { DELIVERY_STATE_ROOT: state });
		expect(result.code).toBe(0);
		expect(result.json.run.id).toBe(RUN);
	});

	test("a review snapshot reports both pinned passes", () => {
		const root = fullFixture();
		const result = exportJson(REVIEW(root));
		expect(result.code).toBe(0);
		const snapshot = ViewSnapshot.parse(result.json);
		if (snapshot.view !== "review") throw new Error("wrong view");
		expect(snapshot.mr).toBe(IID);
		expect(snapshot.expectedHead).toBe(HEAD);
		expect(snapshot.pinnedHeads).toEqual([HEAD]);
		expect(snapshot.evidence.map((item) => [item.name, item.state])).toEqual([
			["max-pass", "current"],
			["approach-pass", "current"],
		]);
		expect(snapshot.evidence.map((item) => item.verdict)).toEqual([
			"PASS",
			"the approach is sound",
		]);
		expect(snapshot.evidence[0]?.path).toBe(`.review/mr-${IID}/${HEAD}/max.md`);
		const helper = decideStage3Readiness({
			iid: IID,
			head: HEAD,
			maxPass: maxPass(),
			approachPass: approachPass(),
		});
		expect(snapshot.decision).toEqual(helper);
		expect(snapshot.decision?.decision).toBe("ready");
		expect(snapshot.complete).toBe(true);
	});

	test("a readiness snapshot reports the pinned brief", () => {
		const root = fullFixture();
		const result = exportJson(READINESS(root));
		expect(result.code).toBe(0);
		const snapshot = ViewSnapshot.parse(result.json);
		if (snapshot.view !== "readiness") throw new Error("wrong view");
		expect(snapshot.decision).toBe("GO");
		expect(snapshot.evidence).toEqual([
			{
				name: "readiness-brief",
				path: `.review/mr-${IID}/${HEAD}/readiness.md`,
				state: "current",
				detail: expect.any(String),
				verdict: "GO",
			},
		]);
		expect(snapshot.brief?.title).toBe(
			`Release readiness: !${IID} DEMO-1 - First change`,
		);
		expect(snapshot.brief?.checkedAt).toBe(HEAD.slice(0, 7));
		expect(snapshot.brief?.lead).toEqual(["The change is small and two-way."]);
		expect(snapshot.brief?.sections).toEqual([
			{ title: "Should fix", lines: ["- A doc line is missing."] },
			{
				title: "Rollback",
				lines: ["- Trigger: a failing check", "- Steps: revert the change"],
			},
		]);
	});

	test("the repository head is the default expected head", () => {
		const root = repo();
		put(root, "file.txt", "x");
		const git = (...args: string[]) =>
			Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe" });
		git("init", "-q");
		git("add", ".");
		Bun.spawnSync(
			[
				"git",
				"-c",
				"user.name=t",
				"-c",
				"user.email=t@example.test",
				"-c",
				"commit.gpgsign=false",
				"commit",
				"-q",
				"-m",
				"x",
			],
			{ cwd: root, stdout: "pipe" },
		);
		const head = git("rev-parse", "HEAD").stdout.toString().trim();
		pin(root, head, "max.md", maxPass({ head }));
		pin(root, head, "summary.md", approachPass({ head }));
		const result = exportJson(["review", root, "--mr", IID]);
		expect(result.code).toBe(0);
		expect(result.json.expectedHead).toBe(head);
	});

	test("the export changes nothing on disk", () => {
		const root = fullFixture();
		pin(root, OLD_HEAD, "max.md", maxPass({ head: OLD_HEAD }));
		const before = tree(root);
		for (const args of [
			["status", root],
			REVIEW(root),
			READINESS(root),
			["review", root, "--mr", "999", "--head", HEAD],
		]) {
			run(args);
		}
		expect(tree(root)).toEqual(before);
	});

	test("equal files give equal output", () => {
		const root = fullFixture();
		for (const args of [["status", root], REVIEW(root), READINESS(root)]) {
			const first = run(args);
			const second = run(args);
			expect(first.stdout).not.toBe("");
			expect(second.stdout).toBe(first.stdout);
			expect(first.stdout.endsWith("\n")).toBe(true);
		}
	});

	test("the library result renders to the printed bytes", () => {
		const root = fullFixture();
		const result = exportView({
			view: "review",
			repoRoot: root,
			mr: IID,
			head: HEAD,
		});
		if (!result.ok) throw new Error(result.error);
		expect(renderSnapshot(result.snapshot)).toBe(run(REVIEW(root)).stdout);
	});
});

describe("view export: evidence that is not current", () => {
	test("absent review artifacts are marked missing", () => {
		const root = repo();
		const result = exportJson(REVIEW(root));
		expect(result.code).toBe(3);
		const snapshot = ViewSnapshot.parse(result.json);
		if (snapshot.view !== "review") throw new Error("wrong view");
		expect(snapshot.evidence.map((item) => item.state)).toEqual([
			"missing",
			"missing",
		]);
		expect(snapshot.evidence.map((item) => item.verdict)).toEqual([null, null]);
		expect(snapshot.decision).toBeNull();
		expect(snapshot.pinnedHeads).toEqual([]);
		expect(snapshot.complete).toBe(false);
		expect(existsSync(join(root, ".review"))).toBe(false);
	});

	test("a pass whose marker names another head is stale", () => {
		const root = repo();
		pin(root, HEAD, "max.md", maxPass({ head: OLD_HEAD }));
		pin(root, HEAD, "summary.md", approachPass({ head: OLD_HEAD }));
		const result = exportJson(REVIEW(root));
		expect(result.code).toBe(3);
		expect(
			result.json.evidence.map((item: { state: string }) => item.state),
		).toEqual(["stale", "stale"]);
		expect(result.json.decision).toBeNull();
	});

	test("passes pinned only at an older head are stale and list that head", () => {
		const root = repo();
		pin(root, OLD_HEAD, "max.md", maxPass({ head: OLD_HEAD }));
		pin(root, OLD_HEAD, "summary.md", approachPass({ head: OLD_HEAD }));
		const result = exportJson(REVIEW(root));
		expect(result.code).toBe(3);
		expect(
			result.json.evidence.map((item: { state: string }) => item.state),
		).toEqual(["stale", "stale"]);
		expect(result.json.pinnedHeads).toEqual([OLD_HEAD]);
		expect(result.json.decision).toBeNull();
	});

	test("a marker for another merge request is malformed", () => {
		const root = repo();
		pin(root, HEAD, "max.md", maxPass({ iid: "741" }));
		pin(root, HEAD, "summary.md", approachPass());
		const result = exportJson(REVIEW(root));
		expect(result.code).toBe(3);
		expect(result.json.evidence[0].state).toBe("malformed");
		expect(result.json.evidence[1].state).toBe("current");
		expect(result.json.decision).toBeNull();
	});

	test("a pass with no marker or no verdict line is malformed", () => {
		for (const [max, approach] of [
			[maxPass({ marker: null }), approachPass()],
			[maxPass({ verdict: null }), approachPass()],
			[maxPass(), approachPass({ marker: null })],
			[maxPass(), approachPass({ verdict: null })],
			[maxPass({ verdict: "MAYBE" }), approachPass()],
		] as const) {
			const root = repo();
			pin(root, HEAD, "max.md", max);
			pin(root, HEAD, "summary.md", approach);
			const result = exportJson(REVIEW(root));
			expect(result.code).toBe(3);
			expect(
				result.json.evidence.map((item: { state: string }) => item.state),
			).toContain("malformed");
			expect(result.json.decision).toBeNull();
		}
	});

	test("a symbolic link or an oversized file is malformed and never read", () => {
		const root = repo();
		const outside = put(repo(), "secret.md", maxPass());
		mkdirSync(join(root, `.review/mr-${IID}/${HEAD}`), { recursive: true });
		symlinkSync(outside, join(root, `.review/mr-${IID}/${HEAD}/max.md`));
		pin(
			root,
			HEAD,
			"summary.md",
			approachPass().replace(
				"Correctness pass: no open findings.",
				"x".repeat(1024 * 1024),
			),
		);
		const result = exportJson(REVIEW(root));
		expect(result.code).toBe(3);
		expect(
			result.json.evidence.map((item: { state: string }) => item.state),
		).toEqual(["malformed", "malformed"]);
		expect(result.json.evidence[1].detail).toMatch(/1 MiB/);
		expect(result.json.decision).toBeNull();
	});

	test("a pass absent at every head is missing even when another head is pinned", () => {
		const root = repo();
		pin(root, OLD_HEAD, "max.md", maxPass({ head: OLD_HEAD }));
		const result = exportJson(REVIEW(root));
		expect(result.code).toBe(3);
		expect(
			result.json.evidence.map((item: { state: string }) => item.state),
		).toEqual(["stale", "missing"]);
		expect(result.json.decision).toBeNull();
	});

	test("pinned heads come out sorted whatever order the folders were made in", () => {
		const heads = ["d".repeat(40), "b".repeat(40), "e".repeat(40)];
		const outputs = [heads, [...heads].reverse()].map((order) => {
			const root = repo();
			for (const head of order) {
				pin(root, head, "max.md", maxPass({ head }));
			}
			return exportJson(REVIEW(root)).json.pinnedHeads;
		});
		expect(outputs[0]).toEqual([...heads].sort());
		expect(outputs[1]).toEqual(outputs[0]);
	});

	test("a blocking review is reported as written", () => {
		const root = repo();
		pin(root, HEAD, "max.md", maxPass({ verdict: "BLOCK" }));
		pin(root, HEAD, "summary.md", approachPass());
		const result = exportJson(REVIEW(root));
		expect(result.code).toBe(0);
		const helper = decideStage3Readiness({
			iid: IID,
			head: HEAD,
			maxPass: maxPass({ verdict: "BLOCK" }),
			approachPass: approachPass(),
		});
		expect(helper.decision).toBe("stay-draft");
		expect(result.json.decision).toEqual(helper);
		expect(result.json.evidence[0].verdict).toBe("BLOCK");
	});

	test("the view calls a pass ready only when the Stage 3 helper does", () => {
		const approachVerdicts = [
			"the approach is sound",
			"The Approach Is Sound.",
			"the approach is sound with reservations",
			"sound with reservations",
			"a better option is worth taking",
			"the approach needs rework",
			"unclear",
		];
		for (const maxVerdict of ["PASS", "BLOCK", "MAYBE"]) {
			for (const verdict of approachVerdicts) {
				const root = repo();
				pin(root, HEAD, "max.md", maxPass({ verdict: maxVerdict }));
				pin(root, HEAD, "summary.md", approachPass({ verdict }));
				const helper = decideStage3Readiness({
					iid: IID,
					head: HEAD,
					maxPass: maxPass({ verdict: maxVerdict }),
					approachPass: approachPass({ verdict }),
				});
				const view = exportJson(REVIEW(root)).json;
				expect(view.decision?.decision === "ready").toBe(
					helper.decision === "ready",
				);
			}
		}
	});

	test("a missing brief is marked missing and gives no verdict", () => {
		const root = repo();
		const result = exportJson(READINESS(root));
		expect(result.code).toBe(3);
		expect(result.json.evidence[0].state).toBe("missing");
		expect(result.json.decision).toBeNull();
		expect(result.json.brief).toBeNull();
	});

	test("a brief for another head is stale and gives no verdict", () => {
		const stampOnly = repo();
		pin(stampOnly, HEAD, "readiness.md", briefText({ commit: "dddddd0" }));
		const olderFolder = repo();
		put(
			olderFolder,
			`.review/mr-${IID}/${OLD_HEAD}/readiness.md`,
			briefText({ commit: OLD_HEAD.slice(0, 7) }),
		);
		for (const root of [stampOnly, olderFolder]) {
			const result = exportJson(READINESS(root));
			expect(result.code).toBe(3);
			expect(result.json.evidence[0].state).toBe("stale");
			expect(result.json.decision).toBeNull();
			expect(result.json.brief).toBeNull();
		}
	});

	test("a brief with no verdict line or for another change is malformed", () => {
		for (const text of [
			briefText({ verdict: null }),
			briefText({ iid: "741" }),
			briefText({ verdict: "MAYBE" }),
			"not a brief",
		]) {
			const root = repo();
			pin(root, HEAD, "readiness.md", text);
			const result = exportJson(READINESS(root));
			expect(result.code).toBe(3);
			expect(result.json.evidence[0].state).toBe("malformed");
			expect(result.json.decision).toBeNull();
		}
	});

	test("a NO-GO brief is reported as written", () => {
		const root = repo();
		pin(root, HEAD, "readiness.md", briefText({ verdict: "NO-GO" }));
		const result = exportJson(READINESS(root));
		expect(result.code).toBe(0);
		expect(result.json.decision).toBe("NO-GO");
	});

	test("a snapshot cannot carry a verdict beside evidence that is not current", () => {
		const root = fullFixture();
		const snapshot = exportJson(REVIEW(root)).json;
		expect(ViewSnapshot.safeParse(snapshot).success).toBe(true);
		const forged = {
			...snapshot,
			complete: false,
			evidence: snapshot.evidence.map((item: object, index: number) =>
				index === 0 ? { ...item, state: "stale", verdict: null } : item,
			),
		};
		expect(ViewSnapshot.safeParse(forged).success).toBe(false);
		const readiness = exportJson(READINESS(root)).json;
		const forgedReadiness = {
			...readiness,
			complete: false,
			evidence: [{ ...readiness.evidence[0], state: "missing", verdict: null }],
		};
		expect(ViewSnapshot.safeParse(forgedReadiness).success).toBe(false);
	});
});

describe("view export: fail closed on unusable input", () => {
	function expectRefusal(result: Run, pattern: RegExp) {
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toMatch(pattern);
	}

	test("no run ledger", () => {
		expectRefusal(run(["status", repo()]), /ledger/i);
	});

	test("two run ledgers without a run id, and a named run resolves it", () => {
		const root = repo();
		put(root, ".delivery/runs/one.md", ledgerText());
		put(root, ".delivery/runs/two.md", ledgerText());
		expectRefusal(run(["status", root]), /--run/);
		const named = exportJson(["status", root, "--run", "two"]);
		expect(named.code).toBe(0);
		expect(named.json.run.id).toBe("two");
	});

	test("a ledger with no Keys table", () => {
		const root = repo();
		put(root, `.delivery/runs/${RUN}.md`, "# Run\n\nNothing here.\n");
		expectRefusal(run(["status", root]), /Keys/);
	});

	test("a ledger whose Keys table has no rows yet gives an empty key list", () => {
		const root = repo();
		put(
			root,
			`.delivery/runs/${RUN}.md`,
			[
				"# Fresh run",
				"",
				"## Keys",
				"",
				"| Key | Title | Stage | MR | Blocked by | Status |",
				"|-----|-------|-------|----|------------|--------|",
				"",
				"## Verdicts",
				"",
				"## Stops",
				"",
			].join("\n"),
		);
		const result = exportJson(["status", root]);
		expect(result.code).toBe(0);
		expect(result.json.keys).toEqual([]);
	});

	test("a retro postmortem file is not counted as a run ledger", () => {
		const root = repo();
		put(root, `.delivery/runs/${RUN}.md`, ledgerText());
		put(root, `.delivery/runs/${RUN}-postmortem.md`, "# Postmortem\n");
		const result = exportJson(["status", root]);
		expect(result.code).toBe(0);
		expect(result.json.run.id).toBe(RUN);
	});

	test("a run folder that cannot be listed is refused with its own reason", () => {
		const root = repo();
		put(root, ".delivery/runs", "not a folder");
		expectRefusal(run(["status", root]), /cannot be read/i);
	});

	test("a run id that climbs out of the runs folder", () => {
		const root = repo();
		put(root, ".delivery/runs/x.md", ledgerText());
		expectRefusal(run(["status", root, "--run", "../runs/x"]), /run id/i);
	});

	test("an invalid head or merge request number", () => {
		const root = fullFixture();
		expectRefusal(run(["review", root, "--mr", IID, "--head", "abc"]), /head/i);
		expectRefusal(
			run(["review", root, "--mr", "../x", "--head", HEAD]),
			/merge request/i,
		);
		expectRefusal(run(["review", root, "--head", HEAD]), /--mr/);
		expectRefusal(run(["readiness", root, "--head", HEAD]), /--mr/);
	});

	test("no head can be resolved", () => {
		expectRefusal(run(["review", repo(), "--mr", IID]), /head/i);
	});

	test("an unknown view and an unknown flag", () => {
		expectRefusal(run(["bogus", repo()]), /usage/i);
		expectRefusal(run(["status", repo(), "--nope", "1"]), /usage|unknown/i);
		expectRefusal(run([]), /usage/i);
	});

	test("a missing repository folder", () => {
		expectRefusal(run(["status", join(repo(), "absent")]), /repo/i);
	});
});

describe("view export: output reaches a pipe whole", () => {
	test("a snapshot larger than the pipe buffer arrives complete", () => {
		const root = repo();
		const rows = Array.from(
			{ length: 5000 },
			(_, index) =>
				`| 2026-12-16 | !${IID} | review | ${HEAD} | ${BASE} | | ready | worker-${index} | host-a | model-a |`,
		);
		put(
			root,
			`.delivery/runs/${RUN}.md`,
			ledgerText().replace(
				`| 2026-12-16 | !${IID} | review | ${HEAD} | ${BASE} | | ready | worker-a | host-a | model-a |`,
				rows.join("\n"),
			),
		);
		const expected = exportView({ view: "status", repoRoot: root, env: {} });
		if (!expected.ok) throw new Error(expected.error);
		const text = renderSnapshot(expected.snapshot);
		expect(text.length).toBeGreaterThan(500_000);
		const piped = Bun.spawnSync(
			["sh", "-c", `bun "$0" status "$1" | wc -c`, SCRIPT, root],
			{
				stdout: "pipe",
				stderr: "pipe",
				env: { ...process.env, DELIVERY_STATE_ROOT: undefined },
			},
		);
		expect(Number(piped.stdout.toString().trim())).toBe(
			Buffer.byteLength(text),
		);
	});
});

describe("view export: free text is guarded", () => {
	test("a private key block in a stop is withheld whole", () => {
		const root = repo();
		put(
			root,
			`.delivery/runs/${RUN}.md`,
			ledgerText().replace(
				"## Stops\n",
				[
					"## Stops",
					"",
					"- 2026-12-16 stopped with a key attached:",
					"-----BEGIN OPENSSH PRIVATE KEY-----",
					"b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW",
					"-----END OPENSSH PRIVATE KEY-----",
					"- 2026-12-16 a later plain stop",
				].join("\n"),
			),
		);
		const result = exportJson(["status", root]);
		expect(result.stdout).not.toContain("b3BlbnNzaC1rZXk");
		expect(result.json.stops).toContain(WITHHELD);
		expect(result.json.stops).toContain("- 2026-12-16 a later plain stop");
	});

	test("a private key block in a readiness brief is withheld whole", () => {
		const root = repo();
		pin(
			root,
			HEAD,
			"readiness.md",
			`${briefText()}\n### Evidence\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n-----END RSA PRIVATE KEY-----\n- after\n`,
		);
		const result = exportJson(READINESS(root));
		expect(result.stdout).not.toContain("MIIEow");
		expect(result.json.brief.sections.at(-1).lines).toEqual([
			WITHHELD,
			"- after",
		]);
	});

	test("a bare high-entropy token is withheld and a commit hash is kept", () => {
		const root = repo();
		put(
			root,
			`.delivery/runs/${RUN}.md`,
			ledgerText({
				stops: [
					"deploy blocked, raw value Zq8vR2mN4pL7xK9wT3yB6hJ1cF5dG0sA used",
					`waiting on commit ${HEAD}`,
				],
			}),
		);
		const result = exportJson(["status", root]);
		expect(result.json.stops).toEqual([
			WITHHELD,
			`- waiting on commit ${HEAD}`,
		]);
	});

	test("a user info URL is withheld even when the verdict is long", () => {
		const root = repo();
		const pad = "p".repeat(150);
		pin(root, HEAD, "max.md", maxPass());
		pin(
			root,
			HEAD,
			"summary.md",
			approachPass({
				verdict: `the approach is sound; see ${pad} https://ci-bot:S3cr3tPassw0rdValue@git.example.test/x`,
			}),
		);
		const result = exportJson(REVIEW(root));
		expect(result.stdout).not.toContain("S3cr3t");
	});

	test("secret-looking text in a key title, run title, and brief lead is withheld", () => {
		const root = repo();
		put(
			root,
			`.delivery/runs/${RUN}.md`,
			ledgerText()
				.replace("First change", "token: glpat-abcdefghijklmnopqrstuvwx")
				.replace("# Demo run", "# password: hunter2hunter2"),
		);
		pin(
			root,
			HEAD,
			"readiness.md",
			briefText().replace(
				"The change is small and two-way.",
				"api_key: abcdefabcdef",
			),
		);
		const status = exportJson(["status", root]);
		expect(status.stdout).not.toContain("glpat-");
		expect(status.stdout).not.toContain("hunter2");
		expect(status.json.keys[0].title).toBe(WITHHELD);
		const readiness = exportJson(READINESS(root));
		expect(readiness.stdout).not.toContain("abcdefabcdef");
		expect(readiness.json.brief.lead).toEqual([WITHHELD]);
	});

	test("a secret-looking stop line is withheld", () => {
		const root = repo();
		put(
			root,
			`.delivery/runs/${RUN}.md`,
			ledgerText({
				stops: [
					"2026-12-16 DEMO-2 stopped: waiting for a decision",
					"2026-12-16 DEMO-2 stopped: token: glpat-abcdefghijklmnopqrstuvwx",
				],
			}),
		);
		const result = exportJson(["status", root]);
		expect(result.code).toBe(0);
		expect(result.json.stops).toEqual([
			"- 2026-12-16 DEMO-2 stopped: waiting for a decision",
			WITHHELD,
		]);
		expect(result.stdout).not.toContain("glpat-");
	});

	test("a secret-looking brief line is withheld", () => {
		const root = repo();
		pin(
			root,
			HEAD,
			"readiness.md",
			`${briefText()}\n### Notes\n- password: hunter2hunter2\n`,
		);
		const result = exportJson(READINESS(root));
		expect(result.json.brief.sections.at(-1)).toEqual({
			title: "Notes",
			lines: [WITHHELD],
		});
		expect(result.stdout).not.toContain("hunter2");
	});

	test("a verdict row with a secret-looking cell is withheld", () => {
		const root = repo();
		const text = ledgerText().replace(
			"| worker-a |",
			"| api_key: abcdefabcdef |",
		);
		put(root, `.delivery/runs/${RUN}.md`, text);
		const result = exportJson(["status", root]);
		expect(result.json.verdicts[0].by).toBe(WITHHELD);
		expect(result.stdout).not.toContain("abcdefabcdef");
	});
});

function statusSnapshot(extra?: { stops?: string[] }): ViewSnapshot {
	const root = repo();
	put(root, `.delivery/runs/${RUN}.md`, ledgerText(extra));
	const result = exportView({ view: "status", repoRoot: root, env: {} });
	if (!result.ok) throw new Error(result.error);
	return result.snapshot;
}

describe("view export: formula-safe TSV cells", () => {
	test("a cell that would run as a formula gets one leading apostrophe", () => {
		const cases: Array<[string, string]> = [
			["=1+1", "'=1+1"],
			["=CMD|' /C calc'!A0", "'=CMD|' /C calc'!A0"],
			["+1+1", "'+1+1"],
			["-2+3", "'-2+3"],
			["@SUM(A1:A2)", "'@SUM(A1:A2)"],
			['   =HYPERLINK("http://x")', '\'   =HYPERLINK("http://x")'],
			["\n=1+1", "'\\n=1+1"],
			["\u00a0=1+1", "'\u00a0=1+1"],
		];
		for (const [raw, safe] of cases) {
			expect(escapeTsvCell(raw)).toBe(safe);
		}
	});

	test("a leading tab or carriage return is guarded and then flattened", () => {
		expect(escapeTsvCell("\tvalue")).toBe("'\\tvalue");
		expect(escapeTsvCell("\rvalue")).toBe("'\\rvalue");
		expect(escapeTsvCell("\r\n=1")).toBe("'\\n=1");
	});

	test("a leading double quote cannot open a quoted field", () => {
		expect(escapeTsvCell('"a\tb')).toBe("'\"a\\tb");
	});

	test("a safe cell is left as it is", () => {
		for (const raw of [
			"",
			"plain",
			"a=b",
			"1-2",
			"x@y",
			"name: =later",
			"[]",
		]) {
			expect(escapeTsvCell(raw)).toBe(raw);
		}
	});

	test("tabs and line breaks never survive inside a cell", () => {
		const raw = "a\tb\nc\r\nd\re\u2028f\u0085g\u0000h\\i";
		const cell = escapeTsvCell(raw);
		for (const bad of ["\t", "\r", "\n", "\u2028", "\u0085", "\u0000"]) {
			expect(cell.includes(bad)).toBe(false);
		}
		expect(cell).toBe("a\\tb\\nc\\nd\\re\\nf\\ng h\\\\i");
	});

	test("a snapshot renders to a fixed number of columns on every line", () => {
		const snapshot = statusSnapshot({
			stops: [
				"2026-12-16 =cmd|' /C calc'!A0\tinjected\tcolumns",
				"2026-12-16 +1+1",
				"-2+3",
				"@SUM(A1:A2)",
			],
		});
		const tsv = renderSnapshotTsv(snapshot);
		const lines = tsv.split("\n");
		expect(lines.at(-1)).toBe("");
		expect(lines[0]).toBe("path\tvalue");
		for (const line of lines.slice(0, -1)) {
			expect(line.split("\t")).toHaveLength(2);
		}
		const cells = lines.slice(1, -1).map((line) => line.split("\t")[1] ?? "");
		expect(cells).toContain("'- -2+3");
		expect(cells).toContain("'- @SUM(A1:A2)");
		expect(cells).toContain("'- 2026-12-16 +1+1");
		expect(
			cells.some((cell) =>
				cell.startsWith("'- 2026-12-16 =cmd|' /C calc'!A0\\tinjected"),
			),
		).toBe(true);
		const dangerous = cells.filter((cell) => /^[=+\-@]/.test(cell));
		expect(dangerous).toEqual([]);
	});

	test("a dangerous value in any column is guarded", () => {
		const snapshot = statusSnapshot({ stops: ["=1+1", "+2", "@x"] });
		const injected = ViewSnapshot.parse({
			...snapshot,
			run: { ...(snapshot as { run: object }).run, title: "=SUM(1,2)" },
		});
		const tsv = renderSnapshotTsv(injected);
		expect(tsv).toContain("run.title\t'=SUM(1,2)\n");
		for (const line of tsv.split("\n").slice(1, -1)) {
			for (const cell of line.split("\t")) {
				expect(cell).not.toMatch(/^[=+\-@]/);
			}
		}
	});

	test("the TSV is byte-identical for equal input and carries no new data", () => {
		const snapshot = statusSnapshot();
		expect(renderSnapshotTsv(snapshot)).toBe(renderSnapshotTsv(snapshot));
		const tsv = renderSnapshotTsv(snapshot);
		expect(tsv).toContain("view\tstatus\n");
		expect(tsv).toContain("keys[0].key\tDEMO-1\n");
		expect(tsv).toContain("keys[1].blockedBy[1]\tDEMO-3\n");
		expect(tsv).toContain("complete\ttrue\n");
	});

	test("the JSON export stays exactly the pretty printed snapshot", () => {
		const snapshot = statusSnapshot();
		expect(renderSnapshot(snapshot)).toBe(
			`${JSON.stringify(snapshot, null, 2)}\n`,
		);
	});
});

describe("view export: the tsv format", () => {
	test("--format tsv prints the table and keeps the exit code rules", () => {
		const root = repo();
		put(root, `.delivery/runs/${RUN}.md`, ledgerText());
		const result = run(["status", root, "--format", "tsv"]);
		expect(result.code).toBe(0);
		expect(result.stdout.startsWith("path\tvalue\n")).toBe(true);
		expect(result.stdout).toContain("run.id\tdemo-run\n");
		expect(() => JSON.parse(result.stdout)).toThrow();
	});

	test("--format json and no format print the same JSON", () => {
		const root = repo();
		put(root, `.delivery/runs/${RUN}.md`, ledgerText());
		const plain = run(["status", root]);
		const json = run(["status", root, "--format", "json"]);
		expect(json.stdout).toBe(plain.stdout);
		expect(JSON.parse(plain.stdout).view).toBe("status");
	});

	test("an incomplete view still exits 3 in tsv", () => {
		const root = repo();
		const result = run([
			"review",
			root,
			"--mr",
			IID,
			"--head",
			HEAD,
			"--format",
			"tsv",
		]);
		expect(result.code).toBe(3);
		expect(result.stdout).toContain("complete\tfalse\n");
		expect(result.stdout).toContain("evidence[0].state\tmissing\n");
	});

	test("a stop that may carry a secret stays withheld in tsv", () => {
		const root = repo();
		put(
			root,
			`.delivery/runs/${RUN}.md`,
			ledgerText().replace(
				"## Stops\n",
				[
					"## Stops",
					"",
					"-----BEGIN OPENSSH PRIVATE KEY-----",
					"b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW",
					"-----END OPENSSH PRIVATE KEY-----",
					"- 2026-12-16 token ghp_abcdefghijklmnopqrstuvwxyz0123456789 leaked",
				].join("\n"),
			),
		);
		const result = run(["status", root, "--format", "tsv"]);
		expect(result.stdout).not.toContain("b3BlbnNzaC1rZXk");
		expect(result.stdout).not.toContain("ghp_abcdefghijkl");
		expect(result.stdout).toContain(WITHHELD);
	});

	test("an unknown format is a usage error", () => {
		const root = repo();
		const result = run(["status", root, "--format", "csv"]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("unknown format: csv");
	});

	test("the export writes no file in tsv", () => {
		const root = repo();
		put(root, `.delivery/runs/${RUN}.md`, ledgerText());
		const before = tree(root);
		run(["status", root, "--format", "tsv"]);
		expect(tree(root)).toEqual(before);
	});
});
