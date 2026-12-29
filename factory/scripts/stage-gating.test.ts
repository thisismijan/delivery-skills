import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRuntimeManifest } from "./runtime-manifest";
import {
	MUTATING_STAGES,
	READ_ONLY_STAGES,
	canStartStage,
	resumeCommand,
} from "./stage-gating";

const enforced = parseRuntimeManifest({
	version: 1,
	capabilities: {
		"mutation.guard": {
			available: true,
			mode: "native",
			invocation: "hook.pre-mutation",
			enforcement: "enforced",
		},
	},
});

const unenforced = parseRuntimeManifest({
	version: 1,
	capabilities: {
		"mutation.guard": {
			available: true,
			mode: "adapter",
			invocation: "hook.pre-mutation",
			enforcement: "unenforced",
		},
	},
});

const unknownGuard = parseRuntimeManifest({
	version: 1,
	capabilities: {
		"mutation.guard": {
			available: true,
			mode: "unavailable",
			invocation: "none",
			enforcement: "unknown",
		},
	},
});

const empty = parseRuntimeManifest({ version: 1, capabilities: {} });

describe("canStartStage", () => {
	test("denies a mutating stage without an enforceable guard and still allows read-only stages", () => {
		const execute = canStartStage({ stage: "execute", runtime: unenforced });
		expect(execute.allowed).toBe(false);
		expect(execute.reason).toMatch(/unenforced|mutation/i);
		expect(
			canStartStage({ stage: "review", runtime: unenforced }).allowed,
		).toBe(true);
		expect(
			canStartStage({ stage: "status", runtime: unenforced }).allowed,
		).toBe(true);
	});

	test("denies a mutating stage when mutation enforcement is unknown", () => {
		const result = canStartStage({ stage: "draft", runtime: unknownGuard });
		expect(result.allowed).toBe(false);
	});

	test("denies an unknown stage even on an enforced runtime", () => {
		const result = canStartStage({
			stage: "not-a-stage",
			runtime: enforced,
		});
		expect(result.allowed).toBe(false);
	});

	test("denies a mutating stage when the mutation capability is missing", () => {
		const result = canStartStage({
			stage: "execute",
			runtime: empty,
		});
		expect(result.allowed).toBe(false);
		expect(result.reason).toMatch(/mutation|manifest/i);
	});

	test("allows a mutating stage on an enforced runtime", () => {
		expect(canStartStage({ stage: "execute", runtime: enforced }).allowed).toBe(
			true,
		);
		expect(canStartStage({ stage: "draft", runtime: enforced }).allowed).toBe(
			true,
		);
		expect(canStartStage({ stage: "init", runtime: enforced }).allowed).toBe(
			true,
		);
		expect(canStartStage({ stage: "init", runtime: unenforced }).allowed).toBe(
			false,
		);
	});

	test("does not consult a host name when selecting stage behavior", () => {
		expect(enforced).not.toHaveProperty("host");
		expect(unenforced).not.toHaveProperty("name");
		const named = {
			name: "cursor",
			mutationEnforcement: "enforced" as const,
		};
		const result = canStartStage({
			stage: "execute",
			runtime: empty,
			host: named,
		} as never);
		expect(result.allowed).toBe(false);
	});
});

const readOnlyDeclaration = {
	version: 1,
	profile: "read-only",
	capabilities: {
		"mutation.guard": {
			available: true,
			mode: "native",
			invocation: "hook.pre-mutation",
			enforcement: "enforced",
		},
	},
};

const declaredReadOnly = () => parseRuntimeManifest(readOnlyDeclaration);

const GATING_SCRIPT = join(import.meta.dir, "stage-gating.ts");

describe("host profiles in stage gating", () => {
	test("a read-only host runs every read-only stage", () => {
		for (const stage of READ_ONLY_STAGES) {
			expect(canStartStage({ stage, runtime: unenforced })).toEqual({
				allowed: true,
			});
			expect(canStartStage({ stage, runtime: empty })).toEqual({
				allowed: true,
			});
		}
	});

	test("a read-only host refuses a mutating stage with a paste-ready handoff brief", () => {
		const result = canStartStage({
			stage: "execute",
			runtime: unenforced,
			args: ["DSK-1"],
		});
		expect(result.allowed).toBe(false);
		expect(result.profile).toBe("read-only");
		expect(result.handoff?.stage).toBe("execute");
		expect(result.handoff?.resumeCommand).toBe("/delivery execute DSK-1");
		const brief = result.handoff?.brief ?? "";
		expect(brief.split("\n")).toContain("  /delivery execute DSK-1");
		expect(brief).toContain("execute");
		expect(brief).toContain("full-lifecycle");
		expect(brief).toContain("scripts/doctor.ts");
		for (const stage of READ_ONLY_STAGES) expect(brief).toContain(stage);
		expect(brief).not.toMatch(/[\u2013\u2014]/);
	});

	test("each mutating stage names its own resume command", () => {
		const expected: Record<string, string> = {
			init: "/delivery init",
			draft: "/delivery draft DSK-1",
			execute: "/delivery execute DSK-1",
			quick: "/delivery quick DSK-1",
			"address-comments": "/delivery address DSK-1",
			land: "/delivery auto DSK-1",
			archive: "/delivery archive dsk-1-change",
			"improve-apply": "/delivery improve apply cand-1",
			"improve-rollback": "/delivery improve rollback cand-1",
			auto: "/delivery auto DSK-1",
		};
		const argsFor: Record<string, string[]> = {
			init: [],
			archive: ["dsk-1-change"],
			"improve-apply": ["cand-1"],
			"improve-rollback": ["cand-1"],
		};
		expect(Object.keys(expected).sort()).toEqual([...MUTATING_STAGES].sort());
		for (const stage of MUTATING_STAGES) {
			const result = canStartStage({
				stage,
				runtime: unenforced,
				args: argsFor[stage] ?? ["DSK-1"],
			});
			expect(result.allowed).toBe(false);
			expect(result.handoff?.resumeCommand).toBe(expected[stage] as string);
			expect(result.handoff?.resumeCommand).not.toContain("\n");
		}
	});

	test("a stage that needs an argument shows a placeholder to fill in when none is given", () => {
		const draft = canStartStage({ stage: "draft", runtime: empty });
		expect(draft.handoff?.resumeCommand).toBe(
			"/delivery draft <work-item-key>",
		);
		expect(draft.handoff?.brief).toContain("Replace <work-item-key>");
		const archive = canStartStage({ stage: "archive", runtime: empty });
		expect(archive.handoff?.resumeCommand).toBe(
			"/delivery archive <change-name>",
		);
		const apply = canStartStage({ stage: "improve-apply", runtime: empty });
		expect(apply.handoff?.resumeCommand).toBe(
			"/delivery improve apply <candidate-id>",
		);
		const rollback = canStartStage({
			stage: "improve-rollback",
			runtime: empty,
		});
		expect(rollback.handoff?.resumeCommand).toBe(
			"/delivery improve rollback <version>",
		);
		const init = canStartStage({ stage: "init", runtime: empty });
		expect(init.handoff?.resumeCommand).toBe("/delivery init");
		expect(init.handoff?.brief).not.toContain("Replace");
		const auto = canStartStage({ stage: "auto", runtime: empty });
		expect(auto.handoff?.resumeCommand).toBe("/delivery auto");
	});

	test("a resume argument that the entry table would not accept is rejected when building the command", () => {
		const reject = (stage: string, args: string[]) =>
			expect(() => resumeCommand(stage, args)).toThrow();
		reject("init", ["DSK-1"]);
		reject("draft", ["DSK-1", "DSK-2"]);
		reject("execute", ["DSK-1; rm -rf /"]);
		reject("archive", ["my_change"]);
		reject("archive", ["a.b"]);
		reject("improve-apply", ["Cand-1"]);
		reject("auto", ["a b"]);
	});

	test("an argument the entry table would not accept never changes an answer and falls back to the placeholder", () => {
		const refused = canStartStage({
			stage: "execute",
			runtime: empty,
			args: ["DSK-1; rm -rf /"],
		});
		expect(refused.allowed).toBe(false);
		expect(refused.handoff?.resumeCommand).toBe(
			"/delivery execute <work-item-key>",
		);
		expect(
			canStartStage({ stage: "draft", runtime: empty, args: ["#123"] }).handoff
				?.resumeCommand,
		).toBe("/delivery draft <work-item-key>");
		for (const [stage, args] of [
			["draft", ["#123"]],
			["init", ["DSK-1"]],
			["improve-apply", ["Cand-1"]],
			["execute", ["A", "B"]],
		] as const) {
			expect(canStartStage({ stage, runtime: enforced, args })).toEqual({
				allowed: true,
			});
		}
	});

	test("a declared read-only host refuses even with an enforced guard", () => {
		const result = canStartStage({
			stage: "execute",
			runtime: declaredReadOnly(),
			args: ["DSK-1"],
		});
		expect(result.allowed).toBe(false);
		expect(result.profile).toBe("read-only");
		expect(result.reason).toMatch(/read-only/i);
		expect(result.handoff?.resumeCommand).toBe("/delivery execute DSK-1");
		expect(
			canStartStage({ stage: "review", runtime: declaredReadOnly() }).allowed,
		).toBe(true);
	});

	test("a full-lifecycle host keeps its answers and carries no brief", () => {
		const mutating = canStartStage({ stage: "execute", runtime: enforced });
		expect(mutating).toEqual({ allowed: true });
		const readOnly = canStartStage({ stage: "review", runtime: enforced });
		expect(readOnly).toEqual({ allowed: true });
	});

	test("a full-lifecycle host missing agent dispatch is refused without a brief", () => {
		const result = canStartStage({ stage: "auto", runtime: enforced });
		expect(result.allowed).toBe(false);
		expect(result.reason).toMatch(/dispatch/i);
		expect(result.profile).toBeUndefined();
		expect(result.handoff).toBeUndefined();
	});

	test("an unknown stage carries no brief", () => {
		const result = canStartStage({
			stage: "not-a-stage",
			runtime: unenforced,
			args: ["DSK-1"],
		});
		expect(result.allowed).toBe(false);
		expect(result.handoff).toBeUndefined();
	});

	test("the command prints the brief on stderr and keeps its json line and exit codes", async () => {
		const dir = await mkdtemp(join(tmpdir(), "stage-gating-cli-"));
		try {
			const manifest = join(dir, "runtime-manifest.json");
			await writeFile(
				manifest,
				JSON.stringify({
					version: 1,
					capabilities: {
						"mutation.guard": {
							available: true,
							mode: "adapter",
							invocation: "hook.pre-mutation",
							enforcement: "unenforced",
						},
					},
				}),
			);
			const run = async (...args: string[]) => {
				const proc = Bun.spawn(["bun", GATING_SCRIPT, ...args], {
					stdout: "pipe",
					stderr: "pipe",
				});
				const [stdout, stderr, code] = await Promise.all([
					new Response(proc.stdout).text(),
					new Response(proc.stderr).text(),
					proc.exited,
				]);
				return { stdout, stderr, code };
			};

			const refused = await run("execute", manifest, "DSK-1");
			expect(refused.code).toBe(1);
			const line = JSON.parse(refused.stdout.trim());
			expect(Object.keys(line).sort()).toEqual(["allowed", "reason"]);
			expect(line.allowed).toBe(false);
			expect(refused.stdout.trim().split("\n")).toHaveLength(1);
			expect(refused.stderr.split("\n")).toContain("  /delivery execute DSK-1");

			const allowed = await run("review", manifest);
			expect(allowed.code).toBe(0);
			expect(JSON.parse(allowed.stdout.trim())).toEqual({ allowed: true });
			expect(allowed.stderr).toBe("");

			const extra = await run("init", manifest, "DSK-1");
			expect(extra.code).toBe(1);
			expect(extra.stderr.split("\n")).toContain("  /delivery init");

			const unsafe = await run("execute", manifest, "DSK-1; rm -rf /");
			expect(unsafe.code).toBe(1);
			expect(JSON.parse(unsafe.stdout.trim()).allowed).toBe(false);
			expect(unsafe.stderr).toContain("/delivery execute <work-item-key>");
			expect(unsafe.stderr).not.toContain("rm -rf");

			const tracker = await run("draft", manifest, "#123");
			expect(tracker.code).toBe(1);
			expect(tracker.stderr).toContain("/delivery draft <work-item-key>");

			const enforcedManifest = join(dir, "enforced-runtime-manifest.json");
			await writeFile(
				enforcedManifest,
				JSON.stringify({
					version: 1,
					capabilities: {
						"mutation.guard": {
							available: true,
							mode: "adapter",
							invocation: "hook.pre-mutation",
							enforcement: "enforced",
						},
					},
				}),
			);
			for (const [stage, arg] of [
				["draft", "#123"],
				["draft", "owner/repo#123"],
				["init", "DSK-1"],
				["improve-apply", "Cand-1"],
			] as const) {
				const verified = await run(stage, enforcedManifest, arg);
				expect(verified.code).toBe(0);
				expect(JSON.parse(verified.stdout.trim())).toEqual({ allowed: true });
				expect(verified.stderr).toBe("");
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("monitor is a read-only stage that runs without mutation.guard or prior repository init", async () => {
		expect(READ_ONLY_STAGES.has("monitor")).toBe(true);
		expect(canStartStage({ stage: "monitor", runtime: unenforced })).toEqual({
			allowed: true,
		});
		expect(canStartStage({ stage: "monitor", runtime: empty })).toEqual({
			allowed: true,
		});
		expect(
			canStartStage({ stage: "monitor", runtime: declaredReadOnly() }),
		).toEqual({
			allowed: true,
		});

		const dir = await mkdtemp(join(tmpdir(), "monitor-uninit-repo-"));
		try {
			const manifest = join(dir, "runtime-manifest.json");
			await writeFile(
				manifest,
				JSON.stringify({
					version: 1,
					capabilities: {
						"mutation.guard": {
							available: false,
							mode: "unavailable",
							enforcement: "unenforced",
						},
					},
				}),
			);
			const initProc = Bun.spawn(["git", "init", "-q"], { cwd: dir });
			expect(await initProc.exited).toBe(0);

			const preflight = Bun.spawn(
				[
					"bun",
					join(import.meta.dir, "stage-preflight.ts"),
					"monitor",
					dir,
					manifest,
				],
				{ stdout: "pipe", stderr: "pipe" },
			);
			const [stdout, exitCode] = await Promise.all([
				new Response(preflight.stdout).text(),
				preflight.exited,
			]);
			expect(exitCode).toBe(0);
			const parsed = JSON.parse(stdout) as {
				ok: boolean;
				checks: Array<{ id: string; status: string; ok: boolean }>;
			};
			expect(parsed.ok).toBe(true);
			expect(
				parsed.checks.find((check) => check.id === "mutationGate")?.status,
			).toBe("passed");
			expect(
				parsed.checks.find((check) => check.id === "workItemConfig")?.status,
			).toBe("skipped");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("quick requires enforced mutation.guard and debug is read-only without mutation.guard", () => {
		expect(MUTATING_STAGES.has("quick")).toBe(true);
		expect(READ_ONLY_STAGES.has("debug")).toBe(true);
		expect(canStartStage({ stage: "quick", runtime: unenforced }).allowed).toBe(
			false,
		);
		expect(canStartStage({ stage: "quick", runtime: empty }).allowed).toBe(
			false,
		);
		expect(canStartStage({ stage: "quick", runtime: enforced }).allowed).toBe(
			true,
		);
		expect(canStartStage({ stage: "debug", runtime: unenforced })).toEqual({
			allowed: true,
		});
		expect(canStartStage({ stage: "debug", runtime: empty })).toEqual({
			allowed: true,
		});
		expect(
			canStartStage({ stage: "debug", runtime: declaredReadOnly() }),
		).toEqual({
			allowed: true,
		});
	});

	test("research is read-only without mutation.guard", () => {
		expect(READ_ONLY_STAGES.has("research")).toBe(true);
		expect(MUTATING_STAGES.has("research")).toBe(false);
		expect(canStartStage({ stage: "research", runtime: unenforced })).toEqual({
			allowed: true,
		});
		expect(canStartStage({ stage: "research", runtime: empty })).toEqual({
			allowed: true,
		});
		expect(
			canStartStage({ stage: "research", runtime: declaredReadOnly() }),
		).toEqual({
			allowed: true,
		});
	});
});
