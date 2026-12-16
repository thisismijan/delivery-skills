import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIEF_LINT_CHECK_INVOCATION, lintBrief } from "./brief-lint";

const good = `KEY         LOCAL-3 — Pointer briefs
GOAL        one sentence, the outcome
SCOPE       what is in, what is explicitly out
RULED-OUT   pasted logs; rediscovering accepted Lessons
CONTEXT     .delivery/runs/LOCAL-3.md
            openspec/changes/local-3-pointer-only-worker-briefs-and-query/
ACCEPTANCE  how the operator will know it is done
VERIFY      the gates that must pass
FORBIDDEN   merge, work outside SCOPE
START       /delivery auto LOCAL-3
`;

describe("brief-lint", () => {
	test("invocation is the check command", () => {
		expect(BRIEF_LINT_CHECK_INVOCATION).toBe("scripts/brief-lint.ts check");
	});

	test("pointer CONTEXT passes", () => {
		expect(lintBrief(good)).toEqual([]);
	});

	test("pasted logs fail the lint", () => {
		const withFence = good.replace(
			"CONTEXT     .delivery/runs/LOCAL-3.md\n            openspec/changes/local-3-pointer-only-worker-briefs-and-query/",
			"CONTEXT     ```\n2026-11-29T04:00:00Z ERROR boom\nTRACE more\n```",
		);
		expect(lintBrief(withFence).join("\n")).toMatch(/fenced|CONTEXT/i);

		const withTimestamp = good.replace(
			"CONTEXT     .delivery/runs/LOCAL-3.md\n            openspec/changes/local-3-pointer-only-worker-briefs-and-query/",
			"CONTEXT     2026-11-29T04:00:00Z worker crashed on assert\n            .delivery/runs/LOCAL-3.md",
		);
		expect(lintBrief(withTimestamp).join("\n")).toMatch(/paste|log/i);

		const withLevel = good.replace(
			"CONTEXT     .delivery/runs/LOCAL-3.md\n            openspec/changes/local-3-pointer-only-worker-briefs-and-query/",
			"CONTEXT     ERROR boom at gate\n            .delivery/runs/LOCAL-3.md",
		);
		expect(lintBrief(withLevel).join("\n")).toMatch(/paste|log/i);
	});

	test("missing ruled-out fails the lint", () => {
		const bad = good
			.split("\n")
			.filter((line) => !line.startsWith("RULED-OUT"))
			.join("\n");
		expect(lintBrief(bad).join("\n")).toMatch(/RULED-OUT|ruled-out/i);
	});

	test("missing goal fails the lint", () => {
		const bad = good
			.split("\n")
			.filter((line) => !line.startsWith("GOAL"))
			.join("\n");
		expect(lintBrief(bad).join("\n")).toMatch(/GOAL/i);
	});
});

describe("brief-lint host dispatch", () => {
	const WORKERS = "/state root/.delivery/workers/run-1";
	const hostBrief = `KEY         DSK-9 - Host dispatch
GOAL        one sentence, the outcome
SCOPE       what is in, what is explicitly out
RULED-OUT   merge
CONTEXT     .delivery/runs/run-1.md
WORKTREE    /work trees/dsk-9
JOURNAL     ${WORKERS}/DSK-9.md
`;
	const host = { hostDispatch: true } as const;

	test("a complete host-dispatch brief passes", () => {
		expect(lintBrief(hostBrief, host)).toEqual([]);
		expect(
			lintBrief(hostBrief, {
				...host,
				workersDir: WORKERS,
				repoRoot: "/state root",
			}),
		).toEqual([]);
	});

	test("a missing or malformed path fails with each problem named", () => {
		const without = (name: string) =>
			hostBrief
				.split("\n")
				.filter((line) => !line.startsWith(name))
				.join("\n");
		expect(lintBrief(without("WORKTREE"), host).join("\n")).toMatch(/WORKTREE/);
		expect(lintBrief(without("JOURNAL"), host).join("\n")).toMatch(/JOURNAL/);
		const relative = hostBrief.replace("/work trees/dsk-9", "work/dsk-9");
		expect(lintBrief(relative, host).join("\n")).toMatch(/WORKTREE.*absolute/);
		const climbing = hostBrief.replace(WORKERS, `${WORKERS}/../other`);
		expect(lintBrief(climbing, host).join("\n")).toMatch(/JOURNAL.*normalized/);
		const otherKey = hostBrief.replace("DSK-9.md", "DSK-1.md");
		expect(lintBrief(otherKey, host).join("\n")).toMatch(/JOURNAL.*DSK-9\.md/);
		const noWorkers = hostBrief.replace("/workers/run-1/", "/jobs/run-1/");
		expect(lintBrief(noWorkers, host).join("\n")).toMatch(/JOURNAL/);
		const badRun = hostBrief.replace("/workers/run-1/", "/workers/-bad run/");
		expect(lintBrief(badRun, host).join("\n")).toMatch(/JOURNAL.*run id/);
		const both = hostBrief
			.replace("/work trees/dsk-9", "relative")
			.replace("DSK-9.md", "DSK-1.md");
		expect(lintBrief(both, host).length).toBeGreaterThanOrEqual(2);
	});

	test("path rules and fenced or repeated fields are judged", () => {
		const trailing = hostBrief.replace(
			"/work trees/dsk-9",
			"/work trees/dsk-9/",
		);
		expect(lintBrief(trailing, host).join("\n")).toMatch(
			/WORKTREE.*normalized/,
		);
		const doubled = hostBrief.replace("/work trees/dsk-9", "/work//dsk-9");
		expect(lintBrief(doubled, host).join("\n")).toMatch(/WORKTREE.*normalized/);
		const dotted = hostBrief.replace("/work trees/dsk-9", "/work/./dsk-9");
		expect(lintBrief(dotted, host).join("\n")).toMatch(/WORKTREE.*normalized/);
		const control = hostBrief.replace("/work trees/dsk-9", "/work\u0007/dsk-9");
		expect(lintBrief(control, host).join("\n")).toMatch(/WORKTREE.*control/);
		const twice = `${hostBrief}JOURNAL     ${WORKERS}/DSK-9.md\n`;
		expect(lintBrief(twice, host).join("\n")).toMatch(/duplicate JOURNAL/);
		const fenced = `${hostBrief}\`\`\`\nWORKTREE    /ignored\n\`\`\`\n`;
		expect(lintBrief(fenced, host)).toEqual([]);
	});

	test("a pin that is not absolute is reported and a normalized pin matches", () => {
		expect(
			lintBrief(hostBrief, { ...host, repoRoot: "state root" }).join("\n"),
		).toMatch(/--repo-root must be an absolute path/);
		expect(
			lintBrief(hostBrief, { ...host, workersDir: "workers" }).join("\n"),
		).toMatch(/--workers-dir must be an absolute path/);
		const inRepo = hostBrief.replace("/work trees/dsk-9", "/state root");
		expect(
			lintBrief(inRepo, { ...host, repoRoot: "/state root//" }).join("\n"),
		).toMatch(/WORKTREE.*repository root/);
		expect(
			lintBrief(hostBrief, { ...host, workersDir: `${WORKERS}//` }),
		).toEqual([]);
	});

	test("pinned coordinator context is enforced", () => {
		const other = hostBrief.replaceAll("run-1", "run-2");
		expect(
			lintBrief(other, { ...host, workersDir: WORKERS }).join("\n"),
		).toMatch(/JOURNAL.*workers-dir|JOURNAL.*exactly/);
		const inRepo = hostBrief.replace("/work trees/dsk-9", "/state root");
		expect(
			lintBrief(inRepo, { ...host, repoRoot: "/state root" }).join("\n"),
		).toMatch(/WORKTREE.*repository root/);
	});

	test("paths with spaces pass and a repeated field fails", () => {
		expect(lintBrief(hostBrief, host)).toEqual([]);
		const twice = `${hostBrief}WORKTREE    /other\n`;
		expect(lintBrief(twice, host).join("\n")).toMatch(/duplicate WORKTREE/);
	});

	test("the default lint is unchanged and keeps the two fields out of CONTEXT", () => {
		expect(lintBrief(good)).toEqual([]);
		expect(lintBrief(hostBrief)).toEqual([]);
		const logLike = hostBrief.replace(
			"WORKTREE    /work trees/dsk-9",
			"WORKTREE    2026-11-29T04:00:00Z not a path",
		);
		expect(lintBrief(logLike)).toEqual([]);
	});
});

describe("brief-lint command line", () => {
	const script = join(import.meta.dir, "brief-lint.ts");
	function run(args: string[], body: string) {
		const dir = mkdtempSync(join(tmpdir(), "dsk-8-lint-"));
		try {
			const path = join(dir, "brief.md");
			writeFileSync(path, body);
			const proc = Bun.spawnSync(["bun", script, "check", path, ...args], {
				stdout: "pipe",
				stderr: "pipe",
			});
			return { code: proc.exitCode, stderr: proc.stderr.toString() };
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
	const brief = `KEY         DSK-9 - Host dispatch
GOAL        g
SCOPE       s
RULED-OUT   r
CONTEXT     .delivery/runs/run-1.md
WORKTREE    /w/dsk-9
JOURNAL     /s/workers/run-1/DSK-9.md
`;

	test("host-dispatch and pins are accepted and judged", () => {
		expect(run(["--host-dispatch"], brief).code).toBe(0);
		expect(
			run(
				[
					"--host-dispatch",
					"--workers-dir",
					"/s/workers/run-1",
					"--repo-root",
					"/s",
				],
				brief,
			).code,
		).toBe(0);
		expect(
			run(["--host-dispatch", "--workers-dir", "/s/workers/run-2"], brief).code,
		).toBe(1);
		expect(
			run(["--host-dispatch"], brief.replace("WORKTREE", "XWORKTREE")).code,
		).toBe(1);
	});

	test("a pin without the host-dispatch option and unknown arguments are usage errors", () => {
		expect(run(["--workers-dir", "/s/workers/run-1"], brief).code).toBe(2);
		expect(run(["--repo-root", "/s"], brief).code).toBe(2);
		expect(run(["--bogus"], brief).code).toBe(2);
		expect(run(["--host-dispatch", "--workers-dir"], brief).code).toBe(2);
		expect(
			run(["--host-dispatch", "--repo-root", "--workers-dir", "/s"], brief)
				.code,
		).toBe(2);
		expect(run(["--host-dispatch", "--repo-root", "s"], brief).code).toBe(2);
		expect(
			run(
				["--host-dispatch", "--repo-root", "/s", "--repo-root", "/other"],
				brief,
			).code,
		).toBe(2);
		expect(run([], brief).code).toBe(0);
	});
});
