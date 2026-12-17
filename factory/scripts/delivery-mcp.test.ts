import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDeliveryCli } from "../bin/delivery";
import {
	CURATED_MCP_TOOL_NAMES,
	type JsonRpcResponse,
	type McpServerContext,
	handleMcpMessage,
} from "./delivery-mcp";
import { REDACTED } from "./output-scrub";
import {
	type RuntimeManifest,
	defaultRuntimeManifest,
} from "./runtime-manifest";

setDefaultTimeout(30_000);

const FACTORY_ROOT = join(import.meta.dir, "..");
const MCP_SCRIPT = join(import.meta.dir, "delivery-mcp.ts");
const DELIVERY_BIN = join(FACTORY_ROOT, "bin", "delivery.ts");

async function withTempRoot(
	fn: (root: string) => Promise<void>,
): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "delivery-mcp-"));
	try {
		await fn(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

function runGit(cwd: string, args: string[]): string {
	const proc = Bun.spawnSync(["git", ...args], {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
	});
	if (proc.exitCode !== 0) {
		throw new Error(
			`git ${args.join(" ")} failed: ${proc.stderr.toString().trim()}`,
		);
	}
	return proc.stdout.toString().trim();
}

async function initTempGitRepo(root: string): Promise<string> {
	const repo = join(root, "repo");
	await mkdir(repo, { recursive: true });
	runGit(repo, ["init", "-q", "-b", "main"]);
	runGit(repo, ["config", "user.email", "test@example.com"]);
	runGit(repo, ["config", "user.name", "Test User"]);
	await writeFile(join(repo, "README.md"), "# Temp Repo\n");
	runGit(repo, ["add", "README.md"]);
	runGit(repo, ["commit", "-q", "-m", "chore: initial commit"]);
	return repo;
}

function buildManifest(options: {
	enforced: boolean;
	profile?: "read-only";
	forgeExecutable?: string;
	trackerExecutable?: string;
}): RuntimeManifest {
	const base = defaultRuntimeManifest(true);
	const manifest: RuntimeManifest = {
		...base,
		...(options.profile ? { profile: options.profile } : {}),
		capabilities: {
			...base.capabilities,
			"mutation.guard": options.enforced
				? {
						available: true,
						mode: "adapter",
						invocation: "hook:verified",
						enforcement: "enforced",
					}
				: {
						available: false,
						mode: "unavailable",
						enforcement: "unenforced",
					},
			...(options.forgeExecutable
				? {
						"forge.change": {
							available: true,
							mode: "adapter",
							provider: "test-forge",
							invocation: `exec:${options.forgeExecutable}`,
						},
						"review.publish": {
							available: true,
							mode: "adapter",
							provider: "test-forge",
							invocation: `exec:${options.forgeExecutable}`,
						},
					}
				: {}),
			...(options.trackerExecutable
				? {
						"tracker.item": {
							available: true,
							mode: "adapter",
							provider: "test-tracker",
							invocation: `exec:${options.trackerExecutable}`,
						},
					}
				: {}),
		},
	};
	return manifest;
}

async function writeManifest(
	dir: string,
	manifest: RuntimeManifest,
): Promise<string> {
	const path = join(dir, "runtime-manifest.json");
	await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
	return path;
}

async function writeLocalWorkItemConfig(repoRoot: string): Promise<void> {
	await mkdir(join(repoRoot, ".delivery"), { recursive: true });
	await writeFile(
		join(repoRoot, ".delivery", "work-items.json"),
		JSON.stringify(
			{
				version: 1,
				confirmedAt: "2026-12-17T00:00:00Z",
				provider: { kind: "local-files", id: "local-files" },
			},
			null,
			2,
		),
	);
}

async function writeSpyAdapter(
	dir: string,
	name: string,
	markerPath: string,
	body: string,
): Promise<string> {
	const scriptPath = join(dir, name);
	await writeFile(
		scriptPath,
		`#!/usr/bin/env bash\nset -euo pipefail\necho "$1" >> "${markerPath}"\n${body}\n`,
	);
	await chmod(scriptPath, 0o755);
	return scriptPath;
}

interface CallToolResultShape {
	content: Array<{ type: string; text: string }>;
	isError?: boolean;
}

function parseToolResult(response: JsonRpcResponse | null): {
	isError: boolean;
	text: string;
	parsed: Record<string, unknown>;
} {
	expect(response).not.toBeNull();
	expect(response?.error).toBeUndefined();
	const result = response?.result as CallToolResultShape;
	expect(Array.isArray(result.content)).toBe(true);
	expect(result.content[0]?.type).toBe("text");
	const text = result.content[0]?.text ?? "";
	return {
		isError: Boolean(result.isError),
		text,
		parsed: JSON.parse(text) as Record<string, unknown>,
	};
}

async function runStdioSession(
	cmd: string[],
	lines: string[],
	options: { cwd: string; env?: NodeJS.ProcessEnv },
): Promise<{
	exitCode: number;
	stdoutLines: string[];
	responses: JsonRpcResponse[];
	stderr: string;
}> {
	const proc = Bun.spawn(cmd, {
		cwd: options.cwd,
		env: options.env ?? process.env,
		stdin: "pipe",
		stdout: "pipe",
		stderr: "pipe",
	});
	proc.stdin.write(`${lines.join("\n")}\n`);
	proc.stdin.end();
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	const stdoutLines = stdout.split(/\r?\n/).filter((line) => line.length > 0);
	const responses = stdoutLines.map(
		(line) => JSON.parse(line) as JsonRpcResponse,
	);
	return { exitCode, stdoutLines, responses, stderr };
}

describe("delivery-mcp (1.1 initialize, tools/list, and delivery_doctor over stdio)", () => {
	test("in-memory handleMcpMessage completes handshake, lists exact 7 curated tools, and answers ping", async () => {
		await withTempRoot(async (root) => {
			const repo = await initTempGitRepo(root);
			const manifestPath = await writeManifest(
				root,
				buildManifest({ enforced: false }),
			);
			const ctx: McpServerContext = {
				factoryRoot: FACTORY_ROOT,
				cwd: repo,
				manifestPath,
				env: { ...process.env },
			};

			const init = await handleMcpMessage(
				{
					jsonrpc: "2.0",
					id: 1,
					method: "initialize",
					params: {
						protocolVersion: "2024-11-05",
						capabilities: {},
						clientInfo: { name: "test-client", version: "1.0.0" },
					},
				},
				ctx,
			);
			expect(init?.jsonrpc).toBe("2.0");
			expect(init?.id).toBe(1);
			expect(init?.error).toBeUndefined();
			const initResult = init?.result as {
				protocolVersion: string;
				capabilities: { tools: Record<string, unknown> };
				serverInfo: { name: string; version: string };
			};
			expect(initResult.protocolVersion).toBe("2024-11-05");
			expect(initResult.serverInfo.name).toBe("delivery-mcp");
			expect(initResult.capabilities.tools).toBeDefined();

			const notified = await handleMcpMessage(
				{ jsonrpc: "2.0", method: "notifications/initialized" },
				ctx,
			);
			expect(notified).toBeNull();

			const pong = await handleMcpMessage(
				{ jsonrpc: "2.0", id: 2, method: "ping" },
				ctx,
			);
			expect(pong).toEqual({ jsonrpc: "2.0", id: 2, result: {} });

			const listed = await handleMcpMessage(
				{ jsonrpc: "2.0", id: 3, method: "tools/list" },
				ctx,
			);
			const tools = (
				listed?.result as {
					tools: Array<{
						name: string;
						description: string;
						inputSchema: {
							type: string;
							additionalProperties?: boolean;
							properties: Record<string, unknown>;
						};
					}>;
				}
			).tools;
			expect(tools.map((t) => t.name)).toEqual([...CURATED_MCP_TOOL_NAMES]);
			for (const tool of tools) {
				expect(tool.description.length).toBeGreaterThan(10);
				expect(tool.inputSchema.type).toBe("object");
				expect(tool.inputSchema.additionalProperties).toBe(false);
				expect(Object.keys(tool.inputSchema.properties).length).toBeGreaterThan(
					0,
				);
			}

			const unknownMethod = await handleMcpMessage(
				{ jsonrpc: "2.0", id: 4, method: "resources/list" },
				ctx,
			);
			expect(unknownMethod?.error?.code).toBe(-32601);

			const unknownTool = await handleMcpMessage(
				{
					jsonrpc: "2.0",
					id: 5,
					method: "tools/call",
					params: { name: "delivery_nonexistent", arguments: {} },
				},
				ctx,
			);
			const unknownToolOut = parseToolResult(unknownTool);
			expect(unknownToolOut.isError).toBe(true);
		});
	});

	test("spawning delivery-mcp.ts and delivery mcp over piped stdio emits only JSON-RPC 2.0 frames and serves delivery_doctor", async () => {
		await withTempRoot(async (root) => {
			const repo = await initTempGitRepo(root);
			const manifestPath = await writeManifest(
				root,
				buildManifest({ enforced: false }),
			);

			const messages = [
				JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "initialize",
					params: {
						protocolVersion: "2024-11-05",
						capabilities: {},
						clientInfo: { name: "stdio-test", version: "1.0.0" },
					},
				}),
				JSON.stringify({
					jsonrpc: "2.0",
					method: "notifications/initialized",
				}),
				JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
				JSON.stringify({
					jsonrpc: "2.0",
					id: 3,
					method: "tools/call",
					params: { name: "delivery_doctor", arguments: { repoRoot: repo } },
				}),
				JSON.stringify({ jsonrpc: "2.0", id: 4, method: "ping" }),
			];

			for (const cmd of [
				["bun", MCP_SCRIPT, "--repo", repo, "--manifest", manifestPath],
				[
					"bun",
					DELIVERY_BIN,
					"mcp",
					"--repo",
					repo,
					"--manifest",
					manifestPath,
				],
			]) {
				const session = await runStdioSession(cmd, messages, {
					cwd: repo,
					env: { ...process.env, DELIVERY_FACTORY_ROOT: FACTORY_ROOT },
				});
				expect(session.exitCode, session.stderr).toBe(0);
				// notifications/initialized produces no response -> 4 responses for 4 requests
				expect(session.responses).toHaveLength(4);
				for (const resp of session.responses) {
					expect(resp.jsonrpc).toBe("2.0");
				}
				const listed = session.responses[1]?.result as {
					tools: Array<{ name: string }>;
				};
				expect(listed.tools.map((t) => t.name)).toEqual([
					...CURATED_MCP_TOOL_NAMES,
				]);

				const doctor = parseToolResult(session.responses[2] ?? null);
				expect(doctor.isError).toBe(false);
				const report = doctor.parsed.report as {
					checks: unknown[];
					readOnlyReady: boolean;
					profile: string;
				};
				expect(Array.isArray(report.checks)).toBe(true);
				expect(typeof report.readOnlyReady).toBe("boolean");
				expect(report.profile).toBe("read-only");
				expect(session.responses[3]).toEqual({
					jsonrpc: "2.0",
					id: 4,
					result: {},
				});
			}

			const helpRes = await runDeliveryCli(["mcp", "--help"], {
				factoryRoot: FACTORY_ROOT,
				cwd: repo,
			});
			expect(helpRes.exitCode).toBe(0);
			expect(helpRes.stdout).toContain("delivery mcp");
		});
	});
});

describe("delivery-mcp (1.2 mutating tools refuse execution when mutation.guard is unenforced)", () => {
	test("delivery_forge_op create, delivery_step execute, delivery_test_gate, delivery_work_item_op create, and delivery_sessions start refuse with zero side effects", async () => {
		await withTempRoot(async (root) => {
			const repo = await initTempGitRepo(root);
			await writeLocalWorkItemConfig(repo);
			const markerPath = join(root, "spy-invoked.log");
			const spyForge = await writeSpyAdapter(
				root,
				"spy-forge.sh",
				markerPath,
				'echo \'{"version":1,"provider":"test-forge","ref":"!1","operation":"create","url":"https://example.test/1"}\'',
			);
			const manifestPath = await writeManifest(
				root,
				buildManifest({ enforced: false, forgeExecutable: spyForge }),
			);
			const ctx: McpServerContext = {
				factoryRoot: FACTORY_ROOT,
				cwd: repo,
				manifestPath,
				env: { ...process.env },
			};

			// 1. delivery_forge_op create
			const forgeCreate = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: {
							name: "delivery_forge_op",
							arguments: {
								operation: "create",
								repoRoot: repo,
								manifestPath,
								input: {
									approved: true,
									draft: true,
									title: "ROAD-11 test",
									sourceBranch: "feat/test",
									targetBranch: "main",
									description: "desc",
								},
							},
						},
					},
					ctx,
				),
			);
			expect(forgeCreate.isError).toBe(true);
			expect(forgeCreate.text.toLowerCase()).toMatch(/mutation|guard|enforced/);
			expect(await Bun.file(markerPath).exists()).toBe(false);

			// 2. delivery_step execute
			const stepExec = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 2,
						method: "tools/call",
						params: {
							name: "delivery_step",
							arguments: {
								stage: "execute",
								repoRoot: repo,
								manifestPath,
								ticketKey: "ROAD-11",
							},
						},
					},
					ctx,
				),
			);
			expect(stepExec.isError).toBe(true);
			expect(stepExec.text.toLowerCase()).toMatch(/mutation|guard|enforced/);

			// 3. delivery_test_gate
			const gateOutPath = join(repo, ".review", "should-not-exist.json");
			const testGate = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 3,
						method: "tools/call",
						params: {
							name: "delivery_test_gate",
							arguments: {
								gate: "green",
								repoRoot: repo,
								manifestPath,
								cwd: repo,
								argv: ["bun", "--version"],
								expectedTestPaths: ["README.md"],
								outPath: gateOutPath,
							},
						},
					},
					ctx,
				),
			);
			expect(testGate.isError).toBe(true);
			expect(testGate.text.toLowerCase()).toMatch(/mutation|guard|enforced/);
			expect(await Bun.file(gateOutPath).exists()).toBe(false);

			// 4. delivery_work_item_op create
			const wiCreate = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 4,
						method: "tools/call",
						params: {
							name: "delivery_work_item_op",
							arguments: {
								operation: "create",
								repoRoot: repo,
								manifestPath,
								input: {
									approved: true,
									auditId: "audit:test-1",
									title: "Should not create",
									body: "Body",
								},
							},
						},
					},
					ctx,
				),
			);
			expect(wiCreate.isError).toBe(true);
			expect(wiCreate.text.toLowerCase()).toMatch(/mutation|guard|enforced/);
			expect(
				await Bun.file(
					join(repo, ".delivery", "work-items", "LOCAL-1.json"),
				).exists(),
			).toBe(false);

			// 5. delivery_sessions start
			const sessionStart = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 5,
						method: "tools/call",
						params: {
							name: "delivery_sessions",
							arguments: {
								action: "start",
								approved: true,
								repoRoot: repo,
								manifestPath,
								runId: "run-1",
								stage: "execute",
								subagent: "implementer",
								model: "claude-sonnet-5-5",
							},
						},
					},
					ctx,
				),
			);
			expect(sessionStart.isError).toBe(true);
			expect(sessionStart.text.toLowerCase()).toMatch(
				/mutation|guard|enforced/,
			);

			// Read-only tools still succeed without mutation.guard
			const wiList = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 6,
						method: "tools/call",
						params: {
							name: "delivery_work_item_op",
							arguments: {
								operation: "list",
								repoRoot: repo,
								manifestPath,
							},
						},
					},
					ctx,
				),
			);
			expect(wiList.isError).toBe(false);
		});
	});
});

describe("delivery-mcp (1.3 forbidden operations, note-jail, approved flag, and argv enforcement)", () => {
	test("rejects forbidden forge and work-item operations fail-closed without invoking any provider executable", async () => {
		await withTempRoot(async (root) => {
			const repo = await initTempGitRepo(root);
			await writeLocalWorkItemConfig(repo);
			const forgeMarker = join(root, "forge-spy.log");
			const trackerMarker = join(root, "tracker-spy.log");
			const spyForge = await writeSpyAdapter(
				root,
				"spy-forge.sh",
				forgeMarker,
				'echo \'{"version":1,"provider":"test-forge","ref":"!1","operation":"note","noteId":"n1"}\'',
			);
			const spyTracker = await writeSpyAdapter(
				root,
				"spy-tracker.sh",
				trackerMarker,
				"echo '[]'",
			);
			const manifestPath = await writeManifest(
				root,
				buildManifest({
					enforced: true,
					forgeExecutable: spyForge,
					trackerExecutable: spyTracker,
				}),
			);
			const ctx: McpServerContext = {
				factoryRoot: FACTORY_ROOT,
				cwd: repo,
				manifestPath,
				env: { ...process.env },
			};

			for (const forbiddenOp of [
				"merge",
				"close",
				"delete",
				"approve",
				"resolve",
			]) {
				const res = parseToolResult(
					await handleMcpMessage(
						{
							jsonrpc: "2.0",
							id: `forge-${forbiddenOp}`,
							method: "tools/call",
							params: {
								name: "delivery_forge_op",
								arguments: {
									operation: forbiddenOp,
									repoRoot: repo,
									manifestPath,
									input: { ref: "!1", approved: true },
								},
							},
						},
						ctx,
					),
				);
				expect(res.isError).toBe(true);
				expect(res.text.toLowerCase()).toMatch(
					/forbidden|human|unsupported|allowed/,
				);
			}
			expect(await Bun.file(forgeMarker).exists()).toBe(false);

			for (const forbiddenOp of ["delete", "close", "cancel", "transition"]) {
				const res = parseToolResult(
					await handleMcpMessage(
						{
							jsonrpc: "2.0",
							id: `wi-${forbiddenOp}`,
							method: "tools/call",
							params: {
								name: "delivery_work_item_op",
								arguments: {
									operation: forbiddenOp,
									repoRoot: repo,
									manifestPath,
									input: { ref: "LOCAL-1", approved: true },
								},
							},
						},
						ctx,
					),
				);
				expect(res.isError).toBe(true);
			}
			expect(await Bun.file(trackerMarker).exists()).toBe(false);
		});
	});

	test("enforces approved: true and .review/ note-jail on delivery_forge_op and delivery_work_item_op", async () => {
		await withTempRoot(async (root) => {
			const repo = await initTempGitRepo(root);
			await writeLocalWorkItemConfig(repo);
			const forgeMarker = join(root, "forge-spy.log");
			const spyForge = await writeSpyAdapter(
				root,
				"spy-forge.sh",
				forgeMarker,
				'echo \'{"version":1,"provider":"test-forge","ref":"!1","operation":"note","noteId":"n-42"}\'',
			);
			const manifestPath = await writeManifest(
				root,
				buildManifest({ enforced: true, forgeExecutable: spyForge }),
			);
			const ctx: McpServerContext = {
				factoryRoot: FACTORY_ROOT,
				cwd: repo,
				manifestPath,
				env: { ...process.env },
			};

			// Missing approved: true on create
			const unapprovedCreate = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: {
							name: "delivery_forge_op",
							arguments: {
								operation: "create",
								repoRoot: repo,
								manifestPath,
								input: {
									draft: true,
									title: "Unapproved",
									sourceBranch: "feat/x",
									targetBranch: "main",
									description: "desc",
								},
							},
						},
					},
					ctx,
				),
			);
			expect(unapprovedCreate.isError).toBe(true);
			expect(unapprovedCreate.text).toContain("approved");
			expect(await Bun.file(forgeMarker).exists()).toBe(false);

			// Note body outside .review/ refused by note-jail
			await mkdir(join(repo, ".review"), { recursive: true });
			const outsideNote = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 2,
						method: "tools/call",
						params: {
							name: "delivery_forge_op",
							arguments: {
								operation: "note",
								repoRoot: repo,
								manifestPath,
								input: {
									approved: true,
									ref: "!1",
									bodyPath: join(repo, "README.md"),
								},
							},
						},
					},
					ctx,
				),
			);
			expect(outsideNote.isError).toBe(true);
			expect(outsideNote.text.toLowerCase()).toContain("review directory");
			expect(await Bun.file(forgeMarker).exists()).toBe(false);

			// Symlink escaping .review/ refused by note-jail
			const escapedLink = join(repo, ".review", "escape.md");
			await symlink(join(repo, "README.md"), escapedLink);
			const symlinkNote = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 3,
						method: "tools/call",
						params: {
							name: "delivery_forge_op",
							arguments: {
								operation: "note",
								repoRoot: repo,
								manifestPath,
								input: {
									approved: true,
									ref: "!1",
									bodyPath: escapedLink,
								},
							},
						},
					},
					ctx,
				),
			);
			expect(symlinkNote.isError).toBe(true);
			expect(await Bun.file(forgeMarker).exists()).toBe(false);

			// Valid note inside .review/ with approved: true succeeds
			const validNotePath = join(repo, ".review", "summary.md");
			await writeFile(validNotePath, "Holdout review passed.\n");
			const okNote = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 4,
						method: "tools/call",
						params: {
							name: "delivery_forge_op",
							arguments: {
								operation: "note",
								repoRoot: repo,
								manifestPath,
								input: {
									approved: true,
									ref: "!1",
									bodyPath: validNotePath,
								},
							},
						},
					},
					ctx,
				),
			);
			expect(okNote.isError).toBe(false);
			expect(okNote.parsed.noteId).toBe("n-42");

			// Work item note without approved: true is refused
			const createdItem = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 5,
						method: "tools/call",
						params: {
							name: "delivery_work_item_op",
							arguments: {
								operation: "create",
								repoRoot: repo,
								manifestPath,
								input: {
									approved: true,
									auditId: "audit:wi-1",
									title: "Sample item",
									body: "Details",
								},
							},
						},
					},
					ctx,
				),
			);
			expect(createdItem.isError).toBe(false);
			const unapprovedNote = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 6,
						method: "tools/call",
						params: {
							name: "delivery_work_item_op",
							arguments: {
								operation: "note",
								repoRoot: repo,
								manifestPath,
								input: {
									ref: "LOCAL-1",
									auditId: "audit:note-1",
									body: "Should be blocked",
								},
							},
						},
					},
					ctx,
				),
			);
			expect(unapprovedNote.isError).toBe(true);
			expect(unapprovedNote.text).toContain("approved");
		});
	});

	test("delivery_test_gate rejects shell strings and shell -c wrappers fail-closed", async () => {
		await withTempRoot(async (root) => {
			const repo = await initTempGitRepo(root);
			const manifestPath = await writeManifest(
				root,
				buildManifest({ enforced: true }),
			);
			const ctx: McpServerContext = {
				factoryRoot: FACTORY_ROOT,
				cwd: repo,
				manifestPath,
				env: { ...process.env },
			};

			// String instead of argv array
			const stringArgv = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: {
							name: "delivery_test_gate",
							arguments: {
								gate: "green",
								argv: "bun test",
								expectedTestPaths: ["sample.test.ts"],
							},
						},
					},
					ctx,
				),
			);
			expect(stringArgv.isError).toBe(true);

			// command shell string field
			const commandField = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 2,
						method: "tools/call",
						params: {
							name: "delivery_test_gate",
							arguments: {
								gate: "green",
								command: "bun test && rm -rf /",
								expectedTestPaths: ["sample.test.ts"],
							},
						},
					},
					ctx,
				),
			);
			expect(commandField.isError).toBe(true);

			// Shell -c smuggling via argv
			const shellWrapper = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 3,
						method: "tools/call",
						params: {
							name: "delivery_test_gate",
							arguments: {
								gate: "green",
								repoRoot: repo,
								manifestPath,
								argv: ["sh", "-c", "echo sample.test.ts"],
								expectedTestPaths: ["sample.test.ts"],
							},
						},
					},
					ctx,
				),
			);
			expect(shellWrapper.isError).toBe(true);
			expect(shellWrapper.text.toLowerCase()).toContain("shell");
		});
	});
});

describe("delivery-mcp (1.4 invalid schema, secret scrubbing, resilience, and oversized output capping)", () => {
	test("unknown extra fields and secret-bearing provider failures redact tokens and keep server alive for subsequent ping", async () => {
		await withTempRoot(async (root) => {
			const repo = await initTempGitRepo(root);
			const bearerSecret = "Bearer_SuperSecretToken_998877665544332211";
			const glpatSecret = "glpat-AbCdEfGhIjKlMnOpQrStUvWx";
			const envSecret = "EnvSecretValue_1234567890abcdef";
			const leakyForge = join(root, "leaky-forge.sh");
			await writeFile(
				leakyForge,
				`#!/usr/bin/env bash\necho "Authorization: Bearer ${bearerSecret} token=${glpatSecret} raw=${envSecret}" >&2\nexit 1\n`,
			);
			await chmod(leakyForge, 0o755);
			const manifestPath = await writeManifest(
				root,
				buildManifest({ enforced: true, forgeExecutable: leakyForge }),
			);

			const messages = [
				// Malformed JSON line
				"{not-json",
				// Unknown extra field on delivery_doctor
				JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: {
						name: "delivery_doctor",
						arguments: { repoRoot: repo, unexpectedExtra: "boom" },
					},
				}),
				// Failing provider leaking secrets on stderr
				JSON.stringify({
					jsonrpc: "2.0",
					id: 2,
					method: "tools/call",
					params: {
						name: "delivery_forge_op",
						arguments: {
							operation: "read",
							repoRoot: repo,
							manifestPath,
							input: { ref: "!99" },
						},
					},
				}),
				// Subsequent ping proves server stayed alive
				JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" }),
			];

			const session = await runStdioSession(
				["bun", MCP_SCRIPT, "--repo", repo, "--manifest", manifestPath],
				messages,
				{
					cwd: repo,
					env: {
						...process.env,
						DELIVERY_FACTORY_ROOT: FACTORY_ROOT,
						MY_API_TOKEN: envSecret,
					},
				},
			);
			expect(session.exitCode).toBe(0);
			expect(session.responses).toHaveLength(4);

			// Parse error
			expect(session.responses[0]?.error?.code).toBe(-32700);

			// Extra field rejected with isError: true
			const extraErr = parseToolResult(session.responses[1] ?? null);
			expect(extraErr.isError).toBe(true);

			// Secret-bearing error redacted in both stdout and stderr
			const leakyErr = parseToolResult(session.responses[2] ?? null);
			expect(leakyErr.isError).toBe(true);
			expect(leakyErr.text).toContain(REDACTED);
			for (const secret of [bearerSecret, glpatSecret, envSecret]) {
				expect(leakyErr.text).not.toContain(secret);
				expect(session.stderr).not.toContain(secret);
			}

			// Server stayed alive and answered ping
			expect(session.responses[3]).toEqual({
				jsonrpc: "2.0",
				id: 3,
				result: {},
			});
		});
	});

	test("caps oversized tool output and persists full scrubbed payload under .review/", async () => {
		await withTempRoot(async (root) => {
			const repo = await initTempGitRepo(root);
			const manifestPath = await writeManifest(
				root,
				buildManifest({ enforced: false }),
			);
			const ctx: McpServerContext = {
				factoryRoot: FACTORY_ROOT,
				cwd: repo,
				manifestPath,
				env: { ...process.env },
				maxOutputChars: 200,
			};

			const res = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: { name: "delivery_doctor", arguments: { repoRoot: repo } },
					},
					ctx,
				),
			);
			expect(res.isError).toBe(false);
			expect(res.parsed.truncated).toBe(true);
			const artifactPath = res.parsed.artifactPath as string;
			expect(artifactPath).toContain(join(repo, ".review"));
			const persisted = await readFile(artifactPath, "utf8");
			expect(persisted.length).toBeGreaterThan(200);
		});
	});
});

describe("delivery-mcp (end-to-end tool handlers against a temp repo)", () => {
	test("delivery_test_gate, delivery_diff_scan, delivery_work_item_op, delivery_sessions, and delivery_step execute cleanly", async () => {
		await withTempRoot(async (root) => {
			const repo = await initTempGitRepo(root);
			await writeLocalWorkItemConfig(repo);
			const manifestPath = await writeManifest(
				root,
				buildManifest({ enforced: true }),
			);
			const ctx: McpServerContext = {
				factoryRoot: FACTORY_ROOT,
				cwd: repo,
				manifestPath,
				env: { ...process.env },
			};

			// Create a real test file and commit it for test-gate + diff-scan + bar-guard
			await mkdir(join(repo, "openspec", "changes", "sample-change"), {
				recursive: true,
			});
			await writeFile(
				join(repo, "openspec", "changes", "sample-change", "design.md"),
				"# Design\n\nNo bar exemptions.\n",
			);
			runGit(repo, ["add", "openspec/changes/sample-change/design.md"]);
			runGit(repo, ["commit", "-q", "-m", "docs: add sample design"]);

			await writeFile(
				join(repo, "sample.test.ts"),
				'import { expect, test } from "bun:test";\ntest("passes", () => { expect(1 + 1).toBe(2); });\n',
			);
			runGit(repo, ["checkout", "-q", "-b", "feat/sample"]);
			runGit(repo, ["add", "sample.test.ts"]);
			runGit(repo, ["commit", "-q", "-m", "test: add sample test"]);

			// 1. delivery_test_gate refuses outPath outside .review/
			const outsideReport = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: "gate-outside",
						method: "tools/call",
						params: {
							name: "delivery_test_gate",
							arguments: {
								gate: "green",
								repoRoot: repo,
								manifestPath,
								cwd: repo,
								argv: ["bun", "test", "sample.test.ts"],
								expectedTestPaths: ["sample.test.ts"],
								outPath: join(repo, "escape-report.json"),
							},
						},
					},
					ctx,
				),
			);
			expect(outsideReport.isError).toBe(true);
			expect(await Bun.file(join(repo, "escape-report.json")).exists()).toBe(
				false,
			);

			// 1b. delivery_test_gate (green) with report under .review/
			const reportPath = join(repo, ".review", "green-gate.json");
			const gateRes = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: {
							name: "delivery_test_gate",
							arguments: {
								gate: "green",
								repoRoot: repo,
								manifestPath,
								cwd: repo,
								argv: ["bun", "test", "sample.test.ts"],
								expectedTestPaths: ["sample.test.ts"],
								outPath: reportPath,
							},
						},
					},
					ctx,
				),
			);
			expect(gateRes.isError).toBe(false);
			expect((gateRes.parsed.evaluation as { ok: boolean }).ok).toBe(true);
			expect(await Bun.file(reportPath).exists()).toBe(true);

			// 2. delivery_diff_scan with bar-guard integration
			const diffRes = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 2,
						method: "tools/call",
						params: {
							name: "delivery_diff_scan",
							arguments: {
								repoRoot: repo,
								base: "main",
								head: "HEAD",
								changeDir: "openspec/changes/sample-change",
							},
						},
					},
					ctx,
				),
			);
			expect(diffRes.isError).toBe(false);
			const scan = diffRes.parsed.scan as { paths: string[] };
			expect(scan.paths).toContain("sample.test.ts");
			expect(diffRes.parsed.reviewFanout).toBeDefined();
			expect(diffRes.parsed.readinessFanout).toBeDefined();
			expect((diffRes.parsed.barGuard as { ok: boolean }).ok).toBe(true);

			// 3. delivery_work_item_op create -> read -> link -> note -> list
			const createWi = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 3,
						method: "tools/call",
						params: {
							name: "delivery_work_item_op",
							arguments: {
								operation: "create",
								repoRoot: repo,
								manifestPath,
								input: {
									approved: true,
									auditId: "audit:e2e-1",
									title: "End-to-end work item",
									body: "Full lifecycle test",
								},
							},
						},
					},
					ctx,
				),
			);
			expect(createWi.isError).toBe(false);
			expect(createWi.parsed.ref).toBe("LOCAL-1");

			const noteWi = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 4,
						method: "tools/call",
						params: {
							name: "delivery_work_item_op",
							arguments: {
								operation: "note",
								repoRoot: repo,
								manifestPath,
								input: {
									approved: true,
									ref: "LOCAL-1",
									auditId: "audit:e2e-note-1",
									body: "Verified via MCP",
								},
							},
						},
					},
					ctx,
				),
			);
			expect(noteWi.isError).toBe(false);

			// 4. delivery_sessions start -> inspect -> finish
			const started = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 5,
						method: "tools/call",
						params: {
							name: "delivery_sessions",
							arguments: {
								action: "start",
								approved: true,
								repoRoot: repo,
								manifestPath,
								runId: "run-e2e",
								stage: "execute",
								subagent: "implementer",
								model: "claude-sonnet-5-5",
								tier: "standard",
								id: "dispatch-1",
							},
						},
					},
					ctx,
				),
			);
			expect(started.isError).toBe(false);
			expect(started.parsed.id).toBe("dispatch-1");

			const inspected = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 6,
						method: "tools/call",
						params: {
							name: "delivery_sessions",
							arguments: {
								action: "inspect",
								repoRoot: repo,
								includeAll: true,
							},
						},
					},
					ctx,
				),
			);
			expect(inspected.isError).toBe(false);
			expect((inspected.parsed.totals as { spawned: number }).spawned).toBe(1);

			const finished = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 7,
						method: "tools/call",
						params: {
							name: "delivery_sessions",
							arguments: {
								action: "finish",
								approved: true,
								repoRoot: repo,
								manifestPath,
								runId: "run-e2e",
								dispatchId: "dispatch-1",
								status: "completed",
							},
						},
					},
					ctx,
				),
			);
			expect(finished.isError).toBe(false);
			expect(finished.parsed.status).toBe("completed");

			// 5. delivery_step with recorded model inventory succeeds for both read-only and enforced mutating stages
			await mkdir(join(repo, ".delivery", "routing"), { recursive: true });
			await writeFile(
				join(repo, ".delivery", "routing", "model-inventory.json"),
				JSON.stringify(
					{
						version: 1,
						recordedAt: "2026-12-17T00:00:00Z",
						models: ["claude-opus-4-7", "claude-sonnet-5-5"],
					},
					null,
					2,
				),
			);
			const stepExecOk = parseToolResult(
				await handleMcpMessage(
					{
						jsonrpc: "2.0",
						id: 8,
						method: "tools/call",
						params: {
							name: "delivery_step",
							arguments: {
								stage: "execute",
								repoRoot: repo,
								manifestPath,
								ticketKey: "ROAD-11",
							},
						},
					},
					ctx,
				),
			);
			expect(stepExecOk.isError).toBe(false);
			expect((stepExecOk.parsed.result as { ok: boolean }).ok).toBe(true);
		});
	});
});
