import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	BranchProtectionForgeInput,
	CreateForgeChangeInput,
	FORGE_OPERATIONS,
	ForgeBranchProtection,
	ForgeChange,
	ForgeDiff,
	ForgeDryRun,
	ForgeFiles,
	ForgePipeline,
	ForgeReceipt,
	ForgeRecentMergedResult,
	PROVIDER_NATIVE_FORGE_PATTERN,
	PROVIDER_NATIVE_FORGE_REGEX_SOURCE,
	PublishForgeNoteInput,
	RecentMergedForgeChangesInput,
	normalizeForgeSessionResult,
	parseForgeCliArgs,
	parseForgeOperationInput,
	parseForgeOperationResult,
	planForgeOperation,
	runForgeOperation,
} from "./forge-provider";
import {
	defaultRuntimeManifest,
	defaultRuntimeManifestPath,
	parseRuntimeManifest,
} from "./runtime-manifest";
import { resolveGitRepositoryRoot, safeGit } from "./safe-git";

async function withRoot(fn: (root: string) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "forge-provider-"));
	try {
		await fn(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

function change(
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		version: 1,
		provider: "sample-forge",
		ref: "change-1",
		state: "open",
		draft: true,
		branches: { source: "topic", target: "main" },
		revisions: { head: "abc123def" },
		title: "Keep the forge generic",
		description: "normalized",
		author: "factory",
		url: "https://example.invalid/changes/change-1",
		pipeline: { available: false },
		mergeability: { available: false },
		...overrides,
	};
}

function evidence(
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		version: 1,
		provider: "sample-forge",
		ref: "change-1",
		headRevision: "abc123def",
		...overrides,
	};
}

function receipt(
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		version: 1,
		provider: "sample-forge",
		ref: "change-1",
		operation: "note",
		noteId: "note-1",
		url: "https://example.invalid/notes/1",
		...overrides,
	};
}

async function fakeAdapter(
	root: string,
	name: string,
	body: string,
): Promise<string> {
	const path = join(root, name);
	await writeFile(path, `#!/usr/bin/env bun\n${body}\n`);
	await chmod(path, 0o755);
	return path;
}

async function recordingAdapter(
	root: string,
	name: string,
	stdout: string,
	exitCode = 0,
): Promise<{ executable: string; log: string }> {
	const log = join(root, `${name}.log`);
	const executable = await fakeAdapter(
		root,
		name,
		`import { writeFile } from "node:fs/promises";
await writeFile(${JSON.stringify(log)}, JSON.stringify({
  argv: process.argv.slice(2),
  stdin: await Bun.stdin.text(),
}));
await Bun.stderr.write("diagnostic".repeat(1_000));
process.stdout.write(${JSON.stringify(stdout)});
process.exit(${exitCode});`,
	);
	return { executable, log };
}

function runtime(options: {
	forge: string;
	review?: string;
	forgeProvider?: string;
	reviewProvider?: string;
}) {
	const base = defaultRuntimeManifest(true);
	return parseRuntimeManifest({
		version: 1,
		capabilities: {
			...base.capabilities,
			"forge.change": {
				available: true,
				mode: "adapter",
				provider: options.forgeProvider ?? "sample-forge",
				invocation: options.forge,
			},
			"review.publish": {
				available: true,
				mode: "adapter",
				provider: options.reviewProvider ?? "sample-forge",
				invocation: options.review ?? options.forge,
			},
		},
	});
}

test("normalized operations exclude merge, close, and thread resolution", () => {
	expect([...FORGE_OPERATIONS]).toEqual([
		"find",
		"read",
		"pipeline",
		"files",
		"diff",
		"commits",
		"discussions",
		"anchors",
		"approvals",
		"create",
		"set-draft",
		"note",
		"reply",
		"land",
		"failures",
		"retry",
		"recent-merged",
		"branch-protection",
	]);
	for (const operation of ["merge", "close", "delete", "approve", "resolve"]) {
		expect(FORGE_OPERATIONS).not.toContain(operation);
	}
});

test("malformed change, evidence, and receipt schemas fail before adapter execution", () => {
	expect(() => ForgeChange.parse({ ...change(), title: "" })).toThrow();
	expect(() => ForgeChange.parse({ ...change(), iid: 12 })).toThrow();
	expect(() =>
		parseForgeOperationResult("read", { version: 1, provider: "sample-forge" }),
	).toThrow();
	expect(() =>
		ForgeDiff.parse(evidence({ unifiedDiff: "partial", complete: false })),
	).toThrow();
	expect(() =>
		ForgeFiles.parse(
			evidence({
				files: [
					{
						path: "src/a.ts",
						status: "renamed",
						additions: 1,
						deletions: 0,
					},
				],
			}),
		),
	).toThrow(/previous path/);
	expect(() =>
		ForgeReceipt.parse({ version: 1, provider: "sample-forge", ref: "1" }),
	).toThrow();
	expect(() =>
		ForgePipeline.parse({
			version: 1,
			provider: "sample-forge",
			revision: "merge-sha",
			pipeline: {
				available: true,
				status: "success",
				revision: "different-sha",
			},
		}),
	).toThrow(/requested revision/);
});

test("pipeline evidence is bound to the exact requested revision", async () => {
	await withRoot(async (root) => {
		const { executable } = await recordingAdapter(
			root,
			"pipeline",
			JSON.stringify({
				version: 1,
				provider: "sample-forge",
				revision: "merge-sha",
				pipeline: {
					available: true,
					status: "success",
					revision: "merge-sha",
					url: "https://example.invalid/pipelines/1",
				},
			}),
		);
		const result = await runForgeOperation({
			operation: "pipeline",
			repositoryRoot: root,
			runtime: runtime({ forge: `exec:${executable}` }),
			input: { revision: "merge-sha" },
		});
		expect(result).toMatchObject({
			revision: "merge-sha",
			pipeline: { available: true, status: "success" },
		});
	});
});

test("unapproved mutations fail before adapter execution", async () => {
	await withRoot(async (root) => {
		const { executable, log } = await recordingAdapter(
			root,
			"unapproved",
			JSON.stringify(receipt({ operation: "create" })),
		);
		const live = runtime({ forge: `exec:${executable}` });
		await expect(
			runForgeOperation({
				operation: "create",
				repositoryRoot: root,
				runtime: live,
				input: {
					approved: false,
					title: "No",
					sourceBranch: "topic",
					targetBranch: "main",
				},
			}),
		).rejects.toThrow();
		expect(() =>
			parseForgeOperationInput("create", {
				title: "No",
				sourceBranch: "topic",
				targetBranch: "main",
			}),
		).toThrow();
		expect(() =>
			CreateForgeChangeInput.parse({
				title: "No",
				sourceBranch: "topic",
				targetBranch: "main",
			}),
		).toThrow();
		expect(() =>
			PublishForgeNoteInput.parse({
				ref: "change-1",
				bodyPath: ".review/note.md",
			}),
		).toThrow();
		expect(await Bun.file(log).exists()).toBe(false);
	});
});

test("human-owned lifecycle operations never invoke an adapter", async () => {
	await withRoot(async (root) => {
		const { executable, log } = await recordingAdapter(
			root,
			"human-owned",
			JSON.stringify(receipt()),
		);
		const live = runtime({ forge: `exec:${executable}` });
		for (const operation of ["merge", "close", "resolve"]) {
			await expect(
				runForgeOperation({
					operation,
					repositoryRoot: root,
					runtime: live,
					input: { approved: true, ref: "change-1" },
				}),
			).rejects.toThrow(/human/i);
		}
		expect(await Bun.file(log).exists()).toBe(false);
	});
});

test("read receives versioned JSON and returns a validated change", async () => {
	await withRoot(async (root) => {
		const adapter = await fakeAdapter(
			root,
			"read-ok",
			`const request = JSON.parse(await Bun.stdin.text());
await Bun.stderr.write("diagnostic".repeat(100_000));
console.log(JSON.stringify({
  version: 1,
  provider: request.provider,
  ref: request.input.ref,
  state: "open",
  draft: true,
  branches: { source: "topic", target: "main" },
  revisions: { head: "abc123def" },
  title: process.argv[2],
  description: "normalized",
  author: "factory",
  url: "https://example.invalid/changes/" + request.input.ref,
  pipeline: { available: false },
  mergeability: { available: false },
}));`,
		);
		expect(
			await runForgeOperation({
				operation: "read",
				repositoryRoot: root,
				runtime: runtime({ forge: `exec:${adapter}` }),
				input: { ref: "native:42" },
			}),
		).toMatchObject({
			provider: "sample-forge",
			ref: "native:42",
			title: "read",
			pipeline: { available: false },
		});
	});
});

test("absent, mismatched, relative, failed, noisy, and malformed adapters fail safely", async () => {
	await withRoot(async (root) => {
		await expect(
			runForgeOperation({
				operation: "read",
				repositoryRoot: root,
				runtime: defaultRuntimeManifest(true),
				input: { ref: "change-1" },
			}),
		).rejects.toThrow(/runtime manifest/i);

		const { executable: mismatchExe, log: mismatchLog } =
			await recordingAdapter(root, "mismatch", JSON.stringify(change()));
		await expect(
			runForgeOperation({
				operation: "note",
				repositoryRoot: root,
				runtime: runtime({
					forge: `exec:${mismatchExe}`,
					review: `exec:${mismatchExe}`,
					forgeProvider: "alpha-forge",
					reviewProvider: "beta-forge",
				}),
				input: {
					approved: true,
					ref: "change-1",
					bodyPath: ".review/ok.md",
				},
			}),
		).rejects.toThrow(/same provider|different providers/i);
		expect(await Bun.file(mismatchLog).exists()).toBe(false);

		await expect(
			runForgeOperation({
				operation: "read",
				repositoryRoot: root,
				runtime: runtime({ forge: "exec:relative/adapter" }),
				input: { ref: "change-1" },
			}),
		).rejects.toThrow(/absolute path/);

		await expect(
			runForgeOperation({
				operation: "read",
				repositoryRoot: root,
				runtime: runtime({ forge: "host:forge" }),
				input: { ref: "change-1" },
			}),
		).rejects.toThrow(/executable bridge/);

		const failed = await fakeAdapter(
			root,
			"failed",
			`await Bun.stderr.write("token=secret-value");
process.exit(9);`,
		);
		await expect(
			runForgeOperation({
				operation: "read",
				repositoryRoot: root,
				runtime: runtime({ forge: `exec:${failed}` }),
				input: { ref: "change-1" },
			}),
		).rejects.toThrow(/exit 9/);
		await expect(
			runForgeOperation({
				operation: "read",
				repositoryRoot: root,
				runtime: runtime({ forge: `exec:${failed}` }),
				input: { ref: "change-1" },
			}),
		).rejects.not.toThrow(/secret-value|token=/);
		await expect(
			runForgeOperation({
				operation: "read",
				repositoryRoot: root,
				runtime: runtime({ forge: `exec:${failed}` }),
				input: { ref: "change-1" },
			}),
		).rejects.toThrow(/\[credential redacted\]/);

		const malformed = await fakeAdapter(
			root,
			"malformed",
			'console.log("not-json")',
		);
		await expect(
			runForgeOperation({
				operation: "read",
				repositoryRoot: root,
				runtime: runtime({ forge: `exec:${malformed}` }),
				input: { ref: "change-1" },
			}),
		).rejects.toThrow(/JSON/);

		const incomplete = await fakeAdapter(
			root,
			"incomplete",
			`console.log(JSON.stringify(${JSON.stringify({ version: 1, provider: "sample-forge", ref: "change-1" })}))`,
		);
		await expect(
			runForgeOperation({
				operation: "read",
				repositoryRoot: root,
				runtime: runtime({ forge: `exec:${incomplete}` }),
				input: { ref: "change-1" },
			}),
		).rejects.toThrow();

		const truncated = await fakeAdapter(
			root,
			"truncated",
			`console.log(JSON.stringify(${JSON.stringify(
				evidence({ unifiedDiff: "partial", complete: false }),
			)}))`,
		);
		await expect(
			runForgeOperation({
				operation: "diff",
				repositoryRoot: root,
				runtime: runtime({ forge: `exec:${truncated}` }),
				input: { ref: "change-1" },
			}),
		).rejects.toThrow();
	});
});

test("unsafe note bodies never reach an adapter", async () => {
	await withRoot(async (root) => {
		const { executable, log } = await recordingAdapter(
			root,
			"unsafe-note",
			JSON.stringify(receipt()),
		);
		const live = runtime({ forge: `exec:${executable}` });
		await mkdir(join(root, ".review"), { recursive: true });
		await writeFile(join(root, "outside.md"), "escaped");
		await writeFile(
			join(root, ".review", "summary.md"),
			"-----BEGIN PRIVATE KEY-----\nMIIE\n",
		);
		await writeFile(join(root, ".review", ".env"), "plain note");

		await expect(
			runForgeOperation({
				operation: "note",
				repositoryRoot: root,
				runtime: live,
				input: {
					approved: true,
					ref: "change-1",
					bodyPath: join(root, "outside.md"),
				},
			}),
		).rejects.toThrow(/review/i);
		await expect(
			runForgeOperation({
				operation: "note",
				repositoryRoot: root,
				runtime: live,
				input: {
					approved: true,
					ref: "change-1",
					bodyPath: join(root, ".review", "summary.md"),
				},
			}),
		).rejects.toThrow(/secret/i);
		await expect(
			runForgeOperation({
				operation: "reply",
				repositoryRoot: root,
				runtime: live,
				input: {
					approved: true,
					ref: "change-1",
					discussionId: "thread-1",
					bodyPath: join(root, ".review", ".env"),
				},
			}),
		).rejects.toThrow(/secret|name/i);
		expect(await Bun.file(log).exists()).toBe(false);
	});
});

test("dry-run publication validates and renders without invoking an adapter", async () => {
	await withRoot(async (root) => {
		const { executable, log } = await recordingAdapter(
			root,
			"dry-run",
			JSON.stringify(receipt()),
		);
		await mkdir(join(root, ".review"), { recursive: true });
		await writeFile(
			join(root, ".review", "summary.md"),
			"Holdout review passed.\n",
		);
		const result = await runForgeOperation({
			operation: "note",
			repositoryRoot: root,
			runtime: runtime({ forge: `exec:${executable}` }),
			input: {
				dryRun: true,
				ref: "change-1",
				bodyPath: join(root, ".review", "summary.md"),
				anchor: { path: "src/a.ts", line: 12 },
			},
		});
		expect(ForgeDryRun.parse(result)).toMatchObject({
			dryRun: true,
			provider: "sample-forge",
			operation: "note",
			input: {
				ref: "change-1",
				body: "Holdout review passed.\n",
				anchor: { path: "src/a.ts", line: 12 },
			},
		});
		expect(JSON.stringify(result)).not.toMatch(/bodyPath/);
		expect(await Bun.file(log).exists()).toBe(false);
	});
});

test("approved publication sends the checked body to the review adapter", async () => {
	await withRoot(async (root) => {
		const { executable, log } = await recordingAdapter(
			root,
			"publish",
			JSON.stringify(receipt({ noteId: "n-9" })),
		);
		await mkdir(join(root, ".review"), { recursive: true });
		await writeFile(
			join(root, ".review", "summary.md"),
			"Holdout review passed.\n",
		);
		expect(
			await runForgeOperation({
				operation: "note",
				repositoryRoot: root,
				runtime: runtime({
					forge: `exec:${join(root, "unused-forge")}`,
					review: `exec:${executable}`,
				}),
				input: {
					approved: true,
					ref: "change-1",
					bodyPath: ".review/summary.md",
				},
			}),
		).toMatchObject({
			operation: "note",
			noteId: "n-9",
			provider: "sample-forge",
		});
		const recorded = JSON.parse(await Bun.file(log).text()) as {
			argv: string[];
			stdin: string;
		};
		expect(recorded.argv).toEqual(["note"]);
		const envelope = JSON.parse(recorded.stdin) as {
			version: number;
			provider: string;
			input: { body?: string; bodyPath?: string };
		};
		expect(envelope).toMatchObject({
			version: 1,
			provider: "sample-forge",
			input: { body: "Holdout review passed.\n", ref: "change-1" },
		});
		expect(envelope.input.bodyPath).toBeUndefined();
	});
});

test("plan prefers recorded session tools over a missing adapter", async () => {
	await withRoot(async (root) => {
		await mkdir(join(root, ".delivery", "runtime"), { recursive: true });
		await writeFile(
			join(root, ".delivery", "runtime", "mcp-inventory.json"),
			`${JSON.stringify({
				version: 1,
				recordedAt: "2026-10-20T09:00:00.000Z",
				tools: [
					{
						server: "GitLab",
						name: "get_merge_request",
						status: "ready",
					},
				],
			})}\n`,
		);
		const planned = await planForgeOperation({
			operation: "read",
			repositoryRoot: root,
			runtime: defaultRuntimeManifest(true),
			input: { ref: "12" },
		});
		expect(planned).toMatchObject({
			transport: "mcp",
			provider: "gitlab",
			tool: { name: "get_merge_request" },
			arguments: { merge_request_iid: "12" },
		});
	});
});

test("plan isolates host-scoped MCP inventories by runtime adapter", async () => {
	await withRoot(async (root) => {
		await mkdir(join(root, ".delivery", "runtime"), { recursive: true });
		await writeFile(
			join(root, ".delivery", "runtime", "mcp-inventory.claude-code.json"),
			`${JSON.stringify({
				version: 1,
				host: "claude-code",
				recordedAt: "2026-12-09T09:00:00.000Z",
				tools: [
					{
						server: "GitLab",
						name: "get_merge_request",
						status: "ready",
					},
				],
			})}\n`,
		);
		const claudeRuntime = parseRuntimeManifest({
			...defaultRuntimeManifest(true),
			adapter: "claude-code",
		});
		const cursorRuntime = parseRuntimeManifest({
			...defaultRuntimeManifest(true),
			adapter: "cursor",
		});
		expect(
			await planForgeOperation({
				operation: "read",
				repositoryRoot: root,
				runtime: claudeRuntime,
				input: { ref: "12" },
			}),
		).toMatchObject({ transport: "mcp", provider: "gitlab" });
		await expect(
			planForgeOperation({
				operation: "read",
				repositoryRoot: root,
				runtime: cursorRuntime,
				input: { ref: "12" },
			}),
		).rejects.toThrow(/forge/i);
	});
});

async function runForgeCli(options: {
	args: string[];
	cwd: string;
	env?: Record<string, string | undefined>;
}): Promise<{ code: number; stdout: string; stderr: string }> {
	const cleanEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (
			value !== undefined &&
			key !== "FACTORY_ROOT" &&
			key !== "DELIVERY_FACTORY_ROOT" &&
			key !== "DELIVERY_STATE_ROOT"
		) {
			cleanEnv[key] = value;
		}
	}
	for (const [key, value] of Object.entries(options.env ?? {})) {
		if (value === undefined) delete cleanEnv[key];
		else cleanEnv[key] = value;
	}
	const proc = Bun.spawn(
		["bun", join(import.meta.dir, "forge-provider.ts"), ...options.args],
		{
			cwd: options.cwd,
			stdout: "pipe",
			stderr: "pipe",
			env: cleanEnv,
		},
	);
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, stdout, stderr };
}

test("parseForgeCliArgs distinguishes short, explicit, plan, normalize, help, and usage errors", () => {
	expect(parseForgeCliArgs(["--help"])).toEqual({
		kind: "help",
		operation: undefined,
	});
	expect(parseForgeCliArgs(["--help", "note"])).toEqual({
		kind: "help",
		operation: "note",
	});
	expect(parseForgeCliArgs(["read", "in.json"])).toEqual({
		kind: "run",
		operation: "read",
		inputPath: "in.json",
	});
	expect(
		parseForgeCliArgs(["read", "/repo", "/manifest.json", "in.json"]),
	).toEqual({
		kind: "run",
		operation: "read",
		repositoryRoot: "/repo",
		manifestPath: "/manifest.json",
		inputPath: "in.json",
	});
	expect(parseForgeCliArgs(["plan", "read", "in.json"])).toEqual({
		kind: "plan",
		operation: "read",
		inputPath: "in.json",
	});
	expect(
		parseForgeCliArgs(["plan", "read", "/repo", "/manifest.json", "in.json"]),
	).toEqual({
		kind: "plan",
		operation: "read",
		repositoryRoot: "/repo",
		manifestPath: "/manifest.json",
		inputPath: "in.json",
	});
	expect(
		parseForgeCliArgs(["normalize", "read", "gitlab", "raw.json"]),
	).toEqual({
		kind: "normalize",
		operation: "read",
		provider: "gitlab",
		rawPath: "raw.json",
	});
	expect(
		parseForgeCliArgs(["normalize", "note", "gitlab", "raw.json", "in.json"]),
	).toEqual({
		kind: "normalize",
		operation: "note",
		provider: "gitlab",
		rawPath: "raw.json",
		inputPath: "in.json",
	});
	for (const bad of [
		[],
		["read"],
		["read", "/repo", "in.json"],
		["read", "/repo", "/manifest.json", "in.json", "extra"],
		["plan", "read"],
		["plan", "read", "/repo", "in.json"],
		["normalize", "read", "gitlab"],
		["read", ""],
	]) {
		expect(parseForgeCliArgs(bad).kind, JSON.stringify(bad)).toBe("usage");
	}
});

test("defaultRuntimeManifestPath honors FACTORY_ROOT, then DELIVERY_FACTORY_ROOT, then script root", () => {
	expect(
		defaultRuntimeManifestPath(
			{
				FACTORY_ROOT: "/factory-a",
				DELIVERY_FACTORY_ROOT: "/factory-b",
			},
			"/fallback/scripts",
		),
	).toBe("/factory-a/runtime-manifest.json");
	expect(
		defaultRuntimeManifestPath(
			{
				FACTORY_ROOT: "   ",
				DELIVERY_FACTORY_ROOT: "/factory-b",
			},
			"/fallback/scripts",
		),
	).toBe("/factory-b/runtime-manifest.json");
	expect(defaultRuntimeManifestPath({}, "/fallback/scripts")).toBe(
		"/fallback/runtime-manifest.json",
	);
});

test("resolveGitRepositoryRoot resolves repo root from root or subdirectory and fails outside git", async () => {
	await withRoot(async (root) => {
		const repo = join(root, "repo");
		const nested = join(repo, "sub", "dir");
		await mkdir(nested, { recursive: true });
		expect(safeGit(repo, ["init"]).code).toBe(0);
		const expected = safeGit(repo, [
			"rev-parse",
			"--show-toplevel",
		]).stdout.trim();
		expect(resolveGitRepositoryRoot(repo)).toBe(expected);
		expect(resolveGitRepositoryRoot(nested)).toBe(expected);

		const nonGit = join(root, "plain");
		await mkdir(nonGit, { recursive: true });
		expect(() => resolveGitRepositoryRoot(nonGit)).toThrow(/git repository/i);
	});
});

test("forge-provider CLI defaults repoRoot and manifest in short form and preserves explicit positional args", async () => {
	await withRoot(async (root) => {
		const repo = join(root, "repo");
		const nested = join(repo, "nested");
		const factoryDir = join(root, "factory");
		const nonGit = join(root, "outside");
		await mkdir(nested, { recursive: true });
		await mkdir(factoryDir, { recursive: true });
		await mkdir(nonGit, { recursive: true });
		expect(safeGit(repo, ["init"]).code).toBe(0);

		const adapter = await fakeAdapter(
			root,
			"fake-forge-cli.ts",
			`await Bun.stdin.text();
process.stdout.write(${JSON.stringify(`${JSON.stringify(change())}\n`)});`,
		);
		const manifestPath = join(factoryDir, "runtime-manifest.json");
		await writeFile(
			manifestPath,
			`${JSON.stringify(runtime({ forge: `exec:${adapter}` }))}\n`,
		);
		const inputPath = join(repo, "read-input.json");
		await writeFile(inputPath, `${JSON.stringify({ ref: "change-1" })}\n`);

		const explicit = await runForgeCli({
			args: ["read", repo, manifestPath, inputPath],
			cwd: nonGit,
		});
		expect(explicit.code).toBe(0);

		const shortFromRoot = await runForgeCli({
			args: ["read", inputPath],
			cwd: repo,
			env: { FACTORY_ROOT: factoryDir },
		});
		expect(shortFromRoot.code).toBe(0);
		expect(JSON.parse(shortFromRoot.stdout)).toEqual(
			JSON.parse(explicit.stdout),
		);

		const shortFromNested = await runForgeCli({
			args: ["read", inputPath],
			cwd: nested,
			env: { DELIVERY_FACTORY_ROOT: factoryDir },
		});
		expect(shortFromNested.code).toBe(0);
		expect(JSON.parse(shortFromNested.stdout)).toEqual(
			JSON.parse(explicit.stdout),
		);

		const explicitPlan = await runForgeCli({
			args: ["plan", "read", repo, manifestPath, inputPath],
			cwd: nonGit,
		});
		expect(explicitPlan.code).toBe(0);
		const shortPlan = await runForgeCli({
			args: ["plan", "read", inputPath],
			cwd: repo,
			env: { FACTORY_ROOT: factoryDir },
		});
		expect(shortPlan.code).toBe(0);
		expect(JSON.parse(shortPlan.stdout)).toEqual(
			JSON.parse(explicitPlan.stdout),
		);

		const outsideGit = await runForgeCli({
			args: ["read", inputPath],
			cwd: nonGit,
			env: { FACTORY_ROOT: factoryDir },
		});
		expect(outsideGit.code).toBe(1);
		expect(outsideGit.stderr).toMatch(/git repository/i);

		const missingManifest = await runForgeCli({
			args: ["read", inputPath],
			cwd: repo,
			env: {
				FACTORY_ROOT: join(root, "missing-factory"),
				DELIVERY_FACTORY_ROOT: factoryDir,
			},
		});
		expect(missingManifest.code).toBe(1);

		const partialDirect = await runForgeCli({
			args: ["read", repo, inputPath],
			cwd: repo,
			env: { FACTORY_ROOT: factoryDir },
		});
		expect(partialDirect.code).toBe(2);

		const partialPlan = await runForgeCli({
			args: ["plan", "read", repo, inputPath],
			cwd: repo,
			env: { FACTORY_ROOT: factoryDir },
		});
		expect(partialPlan.code).toBe(2);
	});
});

test("PROVIDER_NATIVE_FORGE_PATTERN matches provider-native helpers and ignores forge-provider", () => {
	const pattern = new RegExp(PROVIDER_NATIVE_FORGE_REGEX_SOURCE);
	for (const helper of [
		"gl-mr",
		"scripts/gl-note.ts",
		"glab mr update 12 --ready",
	]) {
		expect(PROVIDER_NATIVE_FORGE_PATTERN.test(helper), helper).toBe(true);
		expect(pattern.test(helper), helper).toBe(true);
	}
	for (const safe of [
		"forge-provider",
		"scripts/forge-provider.ts read",
		"gitlab-runner",
	]) {
		expect(PROVIDER_NATIVE_FORGE_PATTERN.test(safe), safe).toBe(false);
		expect(pattern.test(safe), safe).toBe(false);
	}
});

test("recent-merged is strictly read-only, defaults limit to 50, caps at 100, and validates normalized records", async () => {
	expect(RecentMergedForgeChangesInput.parse({})).toEqual({ limit: 50 });
	expect(RecentMergedForgeChangesInput.parse({ limit: 25 })).toEqual({
		limit: 25,
	});
	expect(RecentMergedForgeChangesInput.parse({ limit: 100 })).toEqual({
		limit: 100,
	});
	expect(() => RecentMergedForgeChangesInput.parse({ limit: 0 })).toThrow();
	expect(() => RecentMergedForgeChangesInput.parse({ limit: 101 })).toThrow();
	expect(() => RecentMergedForgeChangesInput.parse({ limit: -5 })).toThrow();
	expect(() => RecentMergedForgeChangesInput.parse({ limit: 12.5 })).toThrow();

	const valid = ForgeRecentMergedResult.parse({
		version: 1,
		provider: "sample-forge",
		changes: [
			{
				ref: "101",
				title: 'Revert "feat(auth): refresh token rotation"',
				url: "https://example.invalid/changes/101",
				mergedAt: "2026-12-17T10:00:00.000Z",
				isRevert: true,
				labels: ["revert"],
				notes: [
					{
						author: "alice",
						body: "Missing null check when session is expired.",
						createdAt: "2026-12-17T09:30:00.000Z",
					},
				],
			},
		],
	});
	expect(valid.changes).toHaveLength(1);

	await withRoot(async (root) => {
		const { executable, log } = await recordingAdapter(
			root,
			"recent-merged",
			JSON.stringify(valid),
		);
		const result = await runForgeOperation({
			operation: "recent-merged",
			repositoryRoot: root,
			runtime: runtime({ forge: `exec:${executable}` }),
			input: {},
		});
		expect(result).toEqual(valid);
		const recorded = JSON.parse(await Bun.file(log).text()) as {
			argv: string[];
			stdin: string;
		};
		expect(recorded.argv).toEqual(["recent-merged"]);
		expect(JSON.parse(recorded.stdin)).toMatchObject({
			version: 1,
			provider: "sample-forge",
			input: { limit: 50 },
		});
	});

	const normalized = normalizeForgeSessionResult({
		operation: "recent-merged",
		provider: "gitlab",
		raw: [
			{
				iid: 77,
				title: "Revert: fix cache invalidation",
				web_url: "https://gitlab.example/acme/app/-/merge_requests/77",
				merged_at: "2026-12-16T12:00:00.000Z",
				labels: ["bug", "revert"],
				notes: [
					{
						author: { username: "bob" },
						body: "Add null check on cache miss.",
						created_at: "2026-12-16T11:30:00.000Z",
					},
				],
			},
		],
		input: { limit: 10 },
	});
	expect(ForgeRecentMergedResult.parse(normalized)).toMatchObject({
		version: 1,
		provider: "gitlab",
		changes: [
			{
				ref: "77",
				isRevert: true,
				labels: ["bug", "revert"],
				notes: [{ author: "bob", body: "Add null check on cache miss." }],
			},
		],
	});

	expect(() =>
		normalizeForgeSessionResult({
			operation: "recent-merged",
			provider: "gitlab",
			raw: { error: "upstream timeout" },
		}),
	).toThrow(/merged-changes listing/i);

	await withRoot(async (root) => {
		const { executable } = await recordingAdapter(
			root,
			"recent-merged-plan",
			JSON.stringify(valid),
		);
		expect(
			await planForgeOperation({
				operation: "recent-merged",
				repositoryRoot: root,
				runtime: runtime({ forge: `exec:${executable}` }),
				input: { limit: 25 },
			}),
		).toEqual({
			transport: "adapter",
			provider: "sample-forge",
			operation: "recent-merged",
		});
	});
});

test("branch-protection is strictly read-only, defaults branch to optional, validates normalized records, and supports session normalization", async () => {
	expect(FORGE_OPERATIONS).toContain("branch-protection");
	expect(BranchProtectionForgeInput.parse({})).toEqual({});
	expect(BranchProtectionForgeInput.parse({ branch: "main" })).toEqual({
		branch: "main",
	});
	expect(() => BranchProtectionForgeInput.parse({ branch: "   " })).toThrow();
	expect(() =>
		BranchProtectionForgeInput.parse({ branch: "main", mutate: true }),
	).toThrow();

	const protectedResult = ForgeBranchProtection.parse({
		version: 1,
		provider: "sample-forge",
		branch: "main",
		accessible: true,
		protected: true,
		directPushRestricted: true,
		forcePushBlocked: true,
		requiresReview: true,
		requiresChecks: true,
	});
	expect(protectedResult.protected).toBe(true);

	const inaccessibleResult = ForgeBranchProtection.parse({
		version: 1,
		provider: "sample-forge",
		branch: "main",
		accessible: false,
		protected: false,
		directPushRestricted: null,
		forcePushBlocked: null,
		requiresReview: null,
		requiresChecks: null,
		note: "Token scope cannot read branch protection settings.",
	});
	expect(inaccessibleResult.accessible).toBe(false);

	await withRoot(async (root) => {
		const { executable, log } = await recordingAdapter(
			root,
			"branch-protection",
			JSON.stringify(protectedResult),
		);
		const result = await runForgeOperation({
			operation: "branch-protection",
			repositoryRoot: root,
			runtime: runtime({ forge: `exec:${executable}` }),
			input: {},
		});
		expect(result).toEqual(protectedResult);
		const recorded = JSON.parse(await Bun.file(log).text()) as {
			argv: string[];
			stdin: string;
		};
		expect(recorded.argv).toEqual(["branch-protection"]);
		expect(JSON.parse(recorded.stdin)).toMatchObject({
			version: 1,
			provider: "sample-forge",
			input: {},
		});
		expect(
			await planForgeOperation({
				operation: "branch-protection",
				repositoryRoot: root,
				runtime: runtime({ forge: `exec:${executable}` }),
				input: { branch: "main" },
			}),
		).toEqual({
			transport: "adapter",
			provider: "sample-forge",
			operation: "branch-protection",
		});
	});

	const normalizedGithub = normalizeForgeSessionResult({
		operation: "branch-protection",
		provider: "github",
		raw: {
			required_pull_request_reviews: { required_approving_review_count: 1 },
			required_status_checks: { contexts: ["ci/test"] },
			allow_force_pushes: { enabled: false },
		},
		input: { branch: "main" },
	});
	expect(ForgeBranchProtection.parse(normalizedGithub)).toMatchObject({
		provider: "github",
		branch: "main",
		accessible: true,
		protected: true,
		directPushRestricted: true,
		forcePushBlocked: true,
		requiresReview: true,
		requiresChecks: true,
	});
});
