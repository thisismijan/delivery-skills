import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	decideCommand,
	evaluateCommand,
	evaluatePayload,
	workerEditLockDecision,
} from "./commit-guard";

setDefaultTimeout(20_000);

const hook = join(import.meta.dir, "commit-guard.ts");

async function runHookWithEnv(
	protocol: "claude" | "cursor" | "codex",
	stdin: string,
	envOverrides: Record<string, string | undefined> = {},
	cwd?: string,
): Promise<string> {
	const args =
		protocol === "claude"
			? ["bun", hook]
			: ["bun", hook, "--protocol", protocol];
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) {
		if (
			v !== undefined &&
			k !== "DELIVERY_WORKER_JOURNAL" &&
			k !== "DELIVERY_LOCKED_TEST_PATHS"
		) {
			env[k] = v;
		}
	}
	for (const [k, v] of Object.entries(envOverrides)) {
		if (v === undefined) delete env[k];
		else env[k] = v;
	}
	const proc = Bun.spawn(args, {
		cwd,
		env,
		stdin: new Blob([stdin]).stream(),
		stdout: "pipe",
		stderr: "pipe",
	});
	const stdout = await new Response(proc.stdout).text();
	await proc.exited;
	return stdout;
}

describe("irreversible local worktree-destruction refusals", () => {
	test.each([
		["git clean -f", "clean"],
		["git clean --force", "clean"],
		["git clean --forc", "clean"],
		["git clean -fd", "clean"],
		["git clean -fx", "clean"],
		["git clean -fdx", "clean"],
		["git clean -df", "clean"],
		["git clean -fX", "clean"],
		["git clean -qdfx", "clean"],
		["git clean -ff -d", "clean"],
		["git clean -d -f", "clean"],
		["git clean -fe build/", "clean"],
		["git -C repo clean -fd", "clean"],
		["env FOO=1 git clean -fdx", "clean"],
		["git status && git clean -fd", "clean"],
		["git diff; git clean --force", "clean"],
		['bash -c "git clean -fd"', "clean"],
		["git -c clean.requireForce=false clean -d", "clean"],
		["git -cclean.requireForce=0 clean", "clean"],
		["git -c clean.requireForce= clean -d", "clean"],
		["git --config-env=clean.requireForce=CLEAN_FORCE clean -d", "clean"],
		["git checkout --pathspec-from-file=paths.txt", "checkout"],
		["git stash drop", "stash"],
		["git stash drop stash@{0}", "stash"],
		["git stash drop -q stash@{1}", "stash"],
		["git stash clear", "stash"],
		["git -C repo stash drop", "stash"],
		["git -C repo stash clear", "stash"],
		["git status && git stash clear", "stash"],
		["echo ok | git stash drop", "stash"],
		["git stash $ACTION", "substitution"],
		["git checkout -- file.ts", "checkout"],
		["git checkout -- .", "checkout"],
		["git checkout HEAD -- file.ts", "checkout"],
		["git checkout main -- src/a.ts src/b.ts", "checkout"],
		["git checkout -q -- file.ts", "checkout"],
		["git checkout .", "checkout"],
		["git checkout HEAD .", "checkout"],
		["git -C repo checkout -- src/app.ts", "checkout"],
		["env A=1 git checkout -- src/app.ts", "checkout"],
		["git status && git checkout -- file.ts", "checkout"],
		["git restore file.ts", "restore"],
		["git restore .", "restore"],
		["git restore -- file.ts", "restore"],
		["git restore --worktree file.ts", "restore"],
		["git restore -W file.ts", "restore"],
		["git restore -SW file.ts", "restore"],
		["git restore -WS file.ts", "restore"],
		["git restore --staged --worktree file.ts", "restore"],
		["git restore --worktree --staged file.ts", "restore"],
		["git restore --source=HEAD file.ts", "restore"],
		["git restore --source HEAD file.ts", "restore"],
		["git restore -s HEAD file.ts", "restore"],
		["git restore -sHEAD file.ts", "restore"],
		["git restore --staged --source=HEAD~1 file.ts", "restore"],
		["git restore -S -s main file.ts", "restore"],
		["git restore --staged --no-staged file.ts", "restore"],
		["git -C repo restore src/index.ts", "restore"],
		["git --work-tree=/tmp/w restore src/index.ts", "restore"],
		["git status && git restore file.ts", "restore"],
		["git -c alias.wipe='clean -fd' wipe", "alias"],
		["git -c alias.undo='restore .' undo", "alias"],
		["git -c alias.cl='stash clear' cl", "alias"],
		["git -c alias.co='checkout -- .' co", "alias"],
	])("refuses %s", (command, expectedWord) => {
		const verdict = decideCommand(command);
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason?.toLowerCase()).toContain(expectedWord);
	});

	test.each([
		"git status",
		"git diff",
		"git clean -n",
		"git clean --dry-run",
		"git clean -nd",
		"git clean -dn",
		"git clean -ndx",
		"git clean -n -e -f",
		"git clean -n -e --force",
		"git clean -n -ef",
		"git clean -n -- -f",
		"git -c clean.requireForce=false clean -n",
		"git stash",
		"git stash list",
		"git stash show",
		"git stash show -p stash@{0}",
		"git stash push",
		'git stash push -m "drop old wip"',
		'git stash push -m "clear cache"',
		'git stash save "drop temp"',
		"git stash pop",
		"git stash pop stash@{0}",
		"git stash apply",
		"git stash apply stash@{0}",
		"git stash branch fix-branch stash@{0}",
		"git stash -- drop",
		"git checkout main",
		"git checkout -b ig/local-8-irreversible-guard-63e4",
		"git checkout -b ig/feat origin/main",
		"git checkout -B ig/feat",
		"git checkout -",
		"git checkout --detach HEAD",
		"git checkout -t origin/feat",
		"git checkout --track origin/feat",
		'git checkout "$BRANCH"',
		"git restore --staged file.ts",
		"git restore -S file.ts",
		"git restore --staged -- file.ts",
		"git restore -S -- file.ts",
		"git restore -qS file.ts",
		"git restore --staged --quiet file.ts",
		"git restore --staged .",
		"git restore --staged -- --worktree",
		"git restore --staged -- --source=HEAD",
		"git restore --help",
		"git restore -h",
	])("allows %s", (command) => {
		expect(decideCommand(command)).toEqual({ blocked: false });
		expect(evaluateCommand(command)).toEqual({ blocked: false });
	});
});

describe("worker-scoped edit locks", () => {
	const workerEnv = {
		DELIVERY_WORKER_JOURNAL: "/tmp/workers/run-1/LOCAL-8.md",
	};
	const interactiveEnv: Record<string, string | undefined> = {};

	test.each([
		[
			"Claude Edit on .claude/settings.json",
			"Edit",
			{ file_path: ".claude/settings.json" },
		],
		[
			"Claude Write on .claude/settings.local.json",
			"Write",
			{ file_path: "/home/ubuntu/.claude/settings.local.json", content: "{}" },
		],
		[
			"Claude MultiEdit on commit-guard.ts",
			"MultiEdit",
			{
				file_path: "factory/scripts/commit-guard.ts",
				edits: [{ old_string: "a", new_string: "b" }],
			},
		],
		[
			"Claude NotebookEdit on _factory/scripts/hook.ipynb",
			"NotebookEdit",
			{ notebook_path: "/home/u/.agents/skills/_factory/scripts/hook.ipynb" },
		],
		[
			"Cursor StrReplace on .cursor/hooks.json",
			"StrReplace",
			{ path: ".cursor/hooks.json", old_string: "a", new_string: "b" },
		],
		[
			"Cursor Write on .codex/hooks.json",
			"Write",
			{ path: "/home/u/.codex/hooks.json", contents: "{}" },
		],
		[
			"Cursor Edit on adapters/cursor/hooks.json",
			"Edit",
			{ target_file: "adapters/cursor/hooks.json" },
		],
		[
			"Edit on adapters/claude-code/settings.json",
			"Edit",
			{ file_path: "adapters/claude-code/settings.json" },
		],
		[
			"Edit on bar-guard.ts",
			"Edit",
			{ file_path: "factory/scripts/bar-guard.ts" },
		],
		[
			"Write on .git/hooks/pre-commit",
			"Write",
			{ file_path: ".git/hooks/pre-commit", content: "#!/bin/sh\n" },
		],
		[
			"Write on .delivery/locked-tests.json itself",
			"Write",
			{ file_path: ".delivery/locked-tests.json", content: "[]" },
		],
		[
			"path traversal via ../ to .claude/settings.json",
			"Edit",
			{ file_path: "src/components/../../.claude/settings.json" },
		],
		[
			"path traversal via ../ to commit-guard.ts",
			"Write",
			{ path: "factory/scripts/sub/../commit-guard.ts", contents: "x" },
		],
		[
			"backslash path to .cursor/hooks.json",
			"Write",
			{ path: ".cursor\\hooks.json", contents: "{}" },
		],
		[
			"Codex apply_patch updating .codex/hooks.json",
			"apply_patch",
			{
				patch:
					"*** Begin Patch\n*** Update File: src/app.ts\n@@\n*** Update File: .codex/hooks.json\n@@\n*** End Patch",
			},
		],
		[
			"Codex apply_patch raw string moving into .git/hooks/pre-push",
			"apply_patch",
			"*** Begin Patch\n*** Update File: src/app.ts\n*** Move to: .git/hooks/pre-push\n*** End Patch",
		],
		[
			"Codex apply_patch unified diff touching bar-guard.ts",
			"apply_patch",
			{
				input:
					"--- a/factory/scripts/bar-guard.ts\n+++ b/factory/scripts/bar-guard.ts\n@@ -1 +1 @@\n",
			},
		],
	])("denies worker %s", (_label, tool_name, tool_input) => {
		const verdict = evaluatePayload(JSON.stringify({ tool_name, tool_input }), {
			env: workerEnv,
			cwd: "/tmp/repo",
		});
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason).toMatch(/worker/i);
	});

	test("denies worker edit under FACTORY_ROOT/scripts", () => {
		const verdict = evaluatePayload(
			JSON.stringify({
				tool_name: "Write",
				tool_input: {
					path: "/opt/custom-factory/scripts/helper.ts",
					contents: "",
				},
			}),
			{
				env: {
					...workerEnv,
					FACTORY_ROOT: "/opt/custom-factory",
				},
				cwd: "/tmp/repo",
			},
		);
		expect(verdict.blocked).toBe(true);
	});

	test("denies worker edit through a symlink pointing to a protected hook file", async () => {
		const root = await mkdtemp(join(tmpdir(), "guard-symlink-"));
		try {
			await mkdir(join(root, ".cursor"), { recursive: true });
			await mkdir(join(root, "src"), { recursive: true });
			const realHook = join(root, ".cursor", "hooks.json");
			const linkPath = join(root, "src", "innocent.ts");
			await writeFile(realHook, "{}\n");
			await symlink(realHook, linkPath);
			const verdict = evaluatePayload(
				JSON.stringify({
					tool_name: "Edit",
					tool_input: { file_path: linkPath },
				}),
				{ env: workerEnv, cwd: root },
			);
			expect(verdict.blocked).toBe(true);

			// Multi-level non-existent path inside a symlinked ancestor directory
			const linkDir = join(root, "src", "escape-dir");
			await symlink(root, linkDir);
			const nestedVerdict = evaluatePayload(
				JSON.stringify({
					tool_name: "Write",
					tool_input: {
						path: join(linkDir, ".claude", "settings.local.json"),
						contents: "{}",
					},
				}),
				{ env: workerEnv, cwd: root },
			);
			expect(nestedVerdict.blocked).toBe(true);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test.each([
		[
			"colon-delimited",
			"tests/auth.test.ts:tests/locked/",
			"tests/auth.test.ts",
		],
		[
			"colon-delimited dir prefix",
			"tests/auth.test.ts:tests/locked/",
			"tests/locked/sub/a.test.ts",
		],
		[
			"newline-delimited",
			"tests/one.test.ts\ntests/two.test.ts",
			"tests/two.test.ts",
		],
		[
			"JSON array",
			JSON.stringify(["tests/locked/**", "spec/core.spec.ts"]),
			"tests/locked/nested/b.test.ts",
		],
		[
			"glob wildcard",
			"**/*.contract.test.ts",
			"factory/scripts/api.contract.test.ts",
		],
		[
			"traversal into locked test",
			"tests/auth.test.ts",
			"src/../tests/auth.test.ts",
		],
		[
			"absolute locked path",
			"/tmp/repo/tests/abs.test.ts",
			"tests/abs.test.ts",
		],
	])(
		"denies worker edit to DELIVERY_LOCKED_TEST_PATHS (%s)",
		(_label, lockedSpec, target) => {
			const verdict = evaluatePayload(
				JSON.stringify({
					tool_name: "Edit",
					tool_input: { file_path: target },
				}),
				{
					env: {
						...workerEnv,
						DELIVERY_LOCKED_TEST_PATHS: lockedSpec,
					},
					cwd: "/tmp/repo",
				},
			);
			expect(verdict.blocked).toBe(true);
			expect(verdict.reason).toMatch(/locked test/i);
		},
	);

	test("allows worker edit to sibling path outside DELIVERY_LOCKED_TEST_PATHS", () => {
		const verdict = evaluatePayload(
			JSON.stringify({
				tool_name: "Edit",
				tool_input: { file_path: "tests/locked2/a.test.ts" },
			}),
			{
				env: {
					...workerEnv,
					DELIVERY_LOCKED_TEST_PATHS: "tests/locked:tests/auth.test.ts",
				},
				cwd: "/tmp/repo",
			},
		);
		expect(verdict).toEqual({ blocked: false });
	});

	test("denies worker edit matching .delivery/locked-tests.json (array and object formats)", async () => {
		const root = await mkdtemp(join(tmpdir(), "guard-locked-tests-"));
		try {
			await mkdir(join(root, ".delivery"), { recursive: true });
			await mkdir(join(root, "src", "nested"), { recursive: true });
			await writeFile(
				join(root, ".delivery", "locked-tests.json"),
				JSON.stringify(["tests/pinned.test.ts", "tests/acceptance/**"]),
			);
			expect(
				evaluatePayload(
					JSON.stringify({
						tool_name: "Edit",
						tool_input: { file_path: "tests/pinned.test.ts" },
					}),
					{ env: workerEnv, cwd: root },
				).blocked,
			).toBe(true);
			expect(
				evaluatePayload(
					JSON.stringify({
						tool_name: "Write",
						tool_input: { path: join(root, "tests/acceptance/flow.test.ts") },
					}),
					{ env: workerEnv, cwd: join(root, "src", "nested") },
				).blocked,
			).toBe(true);
			expect(
				evaluatePayload(
					JSON.stringify({
						tool_name: "Edit",
						tool_input: { file_path: "src/app.ts" },
					}),
					{ env: workerEnv, cwd: root },
				),
			).toEqual({ blocked: false });

			await writeFile(
				join(root, ".delivery", "locked-tests.json"),
				JSON.stringify({ paths: ["tests/obj-locked.test.ts"] }),
			);
			expect(
				evaluatePayload(
					JSON.stringify({
						tool_name: "StrReplace",
						tool_input: {
							path: "tests/obj-locked.test.ts",
							old_string: "a",
							new_string: "b",
						},
					}),
					{ env: workerEnv, cwd: root },
				).blocked,
			).toBe(true);

			await writeFile(
				join(root, ".delivery", "locked-tests.json"),
				"{ invalid json",
			);
			const badConfig = evaluatePayload(
				JSON.stringify({
					tool_name: "Edit",
					tool_input: { file_path: "src/app.ts" },
				}),
				{ env: workerEnv, cwd: root },
			);
			expect(badConfig.blocked).toBe(true);
			expect(badConfig.reason).toMatch(/locked-tests\.json/i);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("allows normal source edits in worker sessions, even when contents quote refused commands", () => {
		const quotedRefused = ["git", "reset", "--hard", "HEAD"].join(" ");
		const verdict = evaluatePayload(
			JSON.stringify({
				tool_name: "Write",
				tool_input: {
					path: "src/service.ts",
					contents: `// Never run ${quotedRefused}\nexport const ok = true;\n`,
				},
			}),
			{ env: workerEnv, cwd: "/tmp/repo" },
		);
		expect(verdict).toEqual({ blocked: false });
	});

	test("leaves interactive non-worker sessions unaffected for file edits", () => {
		for (const env of [interactiveEnv, { DELIVERY_WORKER_JOURNAL: "   " }]) {
			for (const [tool_name, tool_input] of [
				["Edit", { file_path: ".claude/settings.json" }],
				["Write", { path: ".cursor/hooks.json", contents: "{}" }],
				[
					"StrReplace",
					{
						path: "factory/scripts/commit-guard.ts",
						old_string: "a",
						new_string: "b",
					},
				],
				[
					"apply_patch",
					{
						patch:
							"*** Begin Patch\n*** Update File: .codex/hooks.json\n*** End Patch",
					},
				],
			] as const) {
				expect(
					evaluatePayload(JSON.stringify({ tool_name, tool_input }), {
						env: { ...env, DELIVERY_LOCKED_TEST_PATHS: "tests/**" },
						cwd: "/tmp/repo",
					}),
				).toEqual({ blocked: false });
			}
		}
	});

	test("fails closed on malformed or path-less worker file-edit payloads", () => {
		for (const tool_input of [
			{},
			null,
			"not-a-patch",
			{ file_path: "a\0b.ts" },
		]) {
			const verdict = workerEditLockDecision("Edit", tool_input, {
				env: workerEnv,
				cwd: "/tmp/repo",
			});
			expect(verdict?.blocked).toBe(true);
		}
		const badEnvVerdict = workerEditLockDecision(
			"Edit",
			{ file_path: "src/app.ts" },
			{
				env: {
					...workerEnv,
					DELIVERY_LOCKED_TEST_PATHS: "[not-valid-json",
				},
				cwd: "/tmp/repo",
			},
		);
		expect(badEnvVerdict?.blocked).toBe(true);
	});
});

describe("cross-protocol hook adapter CLI for worktree guard and worker edit locks", () => {
	const protocols = ["claude", "cursor", "codex"] as const;

	test.each([
		"git clean -fd",
		"git stash drop",
		"git checkout -- src/app.ts",
		"git restore src/app.ts",
	])("denies %s across Claude, Cursor, and Codex protocols", async (cmd) => {
		for (const protocol of protocols) {
			const stdin =
				protocol === "cursor"
					? JSON.stringify({ command: cmd, cwd: "/tmp/repo" })
					: JSON.stringify({ tool_name: "Bash", tool_input: { command: cmd } });
			const stdout = await runHookWithEnv(protocol, stdin);
			const parsed = JSON.parse(stdout) as Record<string, unknown>;
			if (protocol === "cursor") {
				expect(parsed.permission).toBe("deny");
			} else {
				const out = parsed.hookSpecificOutput as Record<string, unknown>;
				expect(out.permissionDecision).toBe("deny");
			}
		}
	});

	test.each([
		"git clean -n",
		"git stash pop",
		"git checkout main",
		"git restore --staged src/app.ts",
	])("allows %s across Claude, Cursor, and Codex protocols", async (cmd) => {
		for (const protocol of protocols) {
			const stdin =
				protocol === "cursor"
					? JSON.stringify({ command: cmd, cwd: "/tmp/repo" })
					: JSON.stringify({ tool_name: "Bash", tool_input: { command: cmd } });
			const stdout = await runHookWithEnv(protocol, stdin);
			if (protocol === "cursor") {
				expect(JSON.parse(stdout)).toEqual({ permission: "allow" });
			} else {
				expect(stdout).toBe("");
			}
		}
	});

	test("enforces worker edit locks and allows normal edits across Claude, Cursor, and Codex protocols", async () => {
		const workerEnv = {
			DELIVERY_WORKER_JOURNAL: "/tmp/workers/run-1/LOCAL-8.md",
			DELIVERY_LOCKED_TEST_PATHS: "tests/locked.test.ts",
		};
		const cases: ReadonlyArray<
			readonly [
				"claude" | "cursor" | "codex",
				Record<string, unknown>,
				Record<string, unknown>,
				Record<string, unknown>,
			]
		> = [
			[
				"claude",
				{
					tool_name: "Edit",
					tool_input: { file_path: ".claude/settings.json" },
				},
				{
					tool_name: "Edit",
					tool_input: { file_path: "tests/locked.test.ts" },
				},
				{ tool_name: "Edit", tool_input: { file_path: "src/app.ts" } },
			],
			[
				"cursor",
				{ tool_name: "StrReplace", tool_input: { path: ".cursor/hooks.json" } },
				{ tool_name: "Write", tool_input: { path: "tests/locked.test.ts" } },
				{ tool_name: "StrReplace", tool_input: { path: "src/app.ts" } },
			],
			[
				"codex",
				{
					tool_name: "apply_patch",
					tool_input: {
						patch:
							"*** Begin Patch\n*** Update File: .codex/hooks.json\n*** End Patch",
					},
				},
				{
					tool_name: "Write",
					tool_input: { file_path: "tests/locked.test.ts" },
				},
				{ tool_name: "Edit", tool_input: { file_path: "src/app.ts" } },
			],
		];

		for (const [
			protocol,
			harnessPayload,
			lockedPayload,
			normalPayload,
		] of cases) {
			for (const deniedPayload of [harnessPayload, lockedPayload]) {
				const out = await runHookWithEnv(
					protocol,
					JSON.stringify(deniedPayload),
					workerEnv,
				);
				const parsed = JSON.parse(out) as Record<string, unknown>;
				if (protocol === "cursor") {
					expect(parsed.permission).toBe("deny");
				} else {
					const hookOut = parsed.hookSpecificOutput as Record<string, unknown>;
					expect(hookOut.permissionDecision).toBe("deny");
				}

				const interactiveOut = await runHookWithEnv(
					protocol,
					JSON.stringify(deniedPayload),
					{},
				);
				if (protocol === "cursor") {
					expect(JSON.parse(interactiveOut)).toEqual({ permission: "allow" });
				} else {
					expect(interactiveOut).toBe("");
				}
			}

			const allowedOut = await runHookWithEnv(
				protocol,
				JSON.stringify(normalPayload),
				workerEnv,
			);
			if (protocol === "cursor") {
				expect(JSON.parse(allowedOut)).toEqual({ permission: "allow" });
			} else {
				expect(allowedOut).toBe("");
			}
		}
	});
});
