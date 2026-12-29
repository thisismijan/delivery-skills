import { lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type DoctorReport, formatDoctorReport, runDoctor } from "./doctor";
import {
	type CodeownersAuditResult,
	auditCodeowners,
	detectForgeForCodeowners,
	resolveCodeownersScaffoldPath,
	scaffoldCodeowners,
} from "./governance-check";
import { loadMcpInventory, resolveHostId } from "./mcp-inventory";
import { routeMcpInventory, trackerProvidersFromMcp } from "./mcp-route";
import {
	type ProjectSkillName,
	type ProjectSkillsDiscoveryResult,
	discoverProjectSkills,
	formatProjectSkillsInitLine,
	parseProjectSkillSelection,
	scaffoldProjectSkills,
} from "./project-skills";
import { loadRuntimeManifest } from "./runtime-manifest";
import type { RuntimeManifest } from "./runtime-manifest";
import {
	APP_KINDS,
	type AppKind,
	type VerifyDiscoveryResult,
	discoverVerifyRecipe,
	scaffoldVerifyContract,
} from "./runtime-verify";
import { safeGitArgv } from "./safe-git";
import {
	type ToolchainProfile,
	detectToolchain,
	writeToolchainProfile,
} from "./toolchain-profile";
import {
	type ProviderSettings,
	type WorkItemSelectionStatus,
	configureWorkItemProvider,
	describeSelection,
	parseSettingArguments,
	workItemOptions,
	workItemSelectionStatus,
} from "./work-item-config";

// biome-ignore format: workflow contracts require one literal invocation
export const DELIVERY_INIT_INVOCATION = 'scripts/delivery-init.ts';

const DELIVERY_IGNORES = [".delivery/", ".review/"] as const;

export function withDeliveryIgnores(input: string): string {
	const lines = input.split(/\r?\n/);
	const existing = new Set(lines.map((line) => line.trim()));
	const output = input.length === 0 ? [] : [...lines];
	while (output.at(-1) === "") output.pop();
	for (const entry of DELIVERY_IGNORES) {
		if (!existing.has(entry)) output.push(entry);
	}
	return `${output.join("\n")}\n`;
}

async function repositoryRoot(cwd: string): Promise<string> {
	const proc = Bun.spawn(safeGitArgv(["rev-parse", "--show-toplevel"]), {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0) {
		throw new Error(
			`run delivery init inside the target git repository${stderr.trim() ? `: ${stderr.trim()}` : ""}`,
		);
	}
	return stdout.trim();
}

export async function initializeTargetRepository(
	cwd: string,
	workItems?: {
		providerId: string;
		runtime: RuntimeManifest;
		replace?: boolean;
		settings?: ProviderSettings;
	},
	options?: {
		persistToolchain?: boolean;
		scaffoldVerify?: boolean | { appKind?: AppKind; force?: boolean };
		scaffoldCodeowners?: {
			confirmed: boolean;
			forge?: string;
			owners?: string[];
			force?: boolean;
		};
		scaffoldProjectSkills?: {
			confirmed: boolean;
			skills?: readonly ProjectSkillName[];
			force?: boolean;
		};
	},
): Promise<string> {
	const root = await repositoryRoot(cwd);
	const ignorePath = join(root, ".gitignore");
	try {
		if ((await lstat(ignorePath)).isSymbolicLink()) {
			throw new Error("refusing to write a symlinked .gitignore");
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	let current = "";
	try {
		current = await readFile(ignorePath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const next = withDeliveryIgnores(current);
	if (next !== current) await writeFile(ignorePath, next);
	if (workItems) {
		await configureWorkItemProvider({
			repositoryRoot: root,
			providerId: workItems.providerId,
			runtime: workItems.runtime,
			replace: workItems.replace,
			settings: workItems.settings,
		});
	}
	if (options?.persistToolchain) {
		const profile = await detectToolchain(root);
		if (profile.detected) {
			await writeToolchainProfile(root, profile);
		}
	}
	if (options?.scaffoldVerify) {
		const scaffoldOpts =
			typeof options.scaffoldVerify === "object" ? options.scaffoldVerify : {};
		await scaffoldVerifyContract(root, scaffoldOpts);
	}
	if (options?.scaffoldCodeowners) {
		await scaffoldCodeowners(root, options.scaffoldCodeowners);
	}
	if (options?.scaffoldProjectSkills) {
		await scaffoldProjectSkills(root, options.scaffoldProjectSkills);
	}
	return root;
}

export interface OriginRemoteHint {
	providerId: "github" | "gitlab";
	host: string;
}

export function parseOriginRemoteHint(
	remoteUrl: string,
): OriginRemoteHint | null {
	const trimmed = remoteUrl.trim();
	if (!trimmed) return null;
	let host = "";
	try {
		if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
			host = new URL(trimmed).hostname.toLowerCase();
		} else {
			const scp = trimmed.match(/^(?:[^@]+@)?([^:/]+):/);
			host = (scp?.[1] ?? "").toLowerCase();
		}
	} catch {
		return null;
	}
	if (!host) return null;
	if (
		host === "github.com" ||
		host.endsWith(".github.com") ||
		host.includes("github")
	) {
		return { providerId: "github", host };
	}
	if (
		host === "gitlab.com" ||
		host.endsWith(".gitlab.com") ||
		host.includes("gitlab")
	) {
		return { providerId: "gitlab", host };
	}
	return null;
}

export async function detectOriginRemoteHint(
	repositoryRootPath: string,
): Promise<OriginRemoteHint | null> {
	const proc = Bun.spawn(safeGitArgv(["remote", "get-url", "origin"]), {
		cwd: repositoryRootPath,
		stdout: "pipe",
		stderr: "ignore",
	});
	const [stdout, code] = await Promise.all([
		new Response(proc.stdout).text(),
		proc.exited,
	]);
	if (code !== 0) return null;
	return parseOriginRemoteHint(stdout);
}

export function formatInitHandoff(options: {
	root: string;
	selection: WorkItemSelectionStatus;
	runtime: RuntimeManifest;
	doctor: DoctorReport;
	mcpProviders?: readonly string[];
	quick?: boolean;
	remoteHint?: OriginRemoteHint | null;
	toolchain?: { profile: ToolchainProfile; persisted: boolean };
	verify?: { discovery: VerifyDiscoveryResult; scaffolded?: boolean };
	codeowners?: {
		audit: CodeownersAuditResult;
		recommendedPath: string;
		scaffoldedPath?: string;
	};
	projectSkills?: {
		discovery: ProjectSkillsDiscoveryResult;
		scaffolded?: readonly string[];
	};
}): string {
	const unresolved = formatDoctorReport(options.doctor, {
		onlyUnresolved: true,
	});
	const available = workItemOptions(options.runtime, options.mcpProviders);
	const hint = options.remoteHint ?? null;
	const hintMatched =
		hint !== null && available.some((option) => option.id === hint.providerId);
	const header =
		options.quick && options.selection.state === "ready"
			? `Target repository initialized (quick): ${options.root}`
			: `Target repository initialized: ${options.root}`;
	const toolchainLine = options.toolchain?.profile.detected
		? options.toolchain.persisted
			? `Toolchain profile: .delivery/toolchain.json (${options.toolchain.profile.ecosystems.join(", ")})`
			: `Detected toolchain (not yet saved): ${options.toolchain.profile.ecosystems.join(", ")}`
		: undefined;
	const verifyLine = options.verify
		? options.verify.scaffolded
			? "Runtime verification: .delivery/verify.md (scaffolded)"
			: options.verify.discovery.found
				? options.verify.discovery.hostNeutral
					? `Runtime verification: ${options.verify.discovery.path} (detected)`
					: `Runtime verification: ${options.verify.discovery.path} (detected host-local recipe; run with --scaffold-verify [cli|web|api|service] to create host-neutral .delivery/verify.md)`
				: "Runtime verification: none detected (optional: run with --scaffold-verify [cli|web|api|service] to create .delivery/verify.md)"
		: undefined;
	const codeownersLine = options.codeowners
		? options.codeowners.scaffoldedPath
			? `Governance CODEOWNERS: ${options.codeowners.scaffoldedPath} (scaffolded; init never modifies remote branch protection)`
			: options.codeowners.audit.found
				? options.codeowners.audit.missingCategories.length === 0
					? `Governance CODEOWNERS: ${options.codeowners.audit.path} (detected; all governance categories covered)`
					: `Governance CODEOWNERS: ${options.codeowners.audit.path} (detected; missing coverage for ${options.codeowners.audit.missingCategories.join(", ")})`
				: `Governance CODEOWNERS: none detected (optional: run with --scaffold-codeowners <@owner> to create ${options.codeowners.recommendedPath}; never modifies remote branch protection)`
		: undefined;
	const projectSkillsLine = options.projectSkills
		? formatProjectSkillsInitLine(
				options.projectSkills.discovery,
				options.projectSkills.scaffolded,
			)
		: undefined;
	return [
		unresolved,
		"",
		header,
		options.selection.state === "ready" && options.selection.selection
			? `Work-item provider: ${describeSelection(options.selection.selection)}`
			: "Work-item provider confirmation required:",
		...(toolchainLine ? [toolchainLine] : []),
		...(verifyLine ? [verifyLine] : []),
		...(codeownersLine ? [codeownersLine] : []),
		...(projectSkillsLine ? [projectSkillsLine] : []),
		...(options.selection.state === "ready"
			? options.quick
				? [
						"Skipped optional setup (placement settings, board map, worktree files, sandbox). Run /delivery init later to configure them.",
					]
				: []
			: [
					...available.map((option) => {
						const tag =
							hint && option.id === hint.providerId ? " (detected remote)" : "";
						return `  ${option.id}: ${option.label}${tag}`;
					}),
					...(hint
						? [
								hintMatched
									? `Remote hint (not auto-selected): origin points to ${hint.providerId} (${hint.host}).`
									: `Remote hint (not auto-selected): origin points to ${hint.providerId} (${hint.host}); install --provider ${hint.providerId} to enable it, or confirm local-files.`,
							]
						: []),
					options.quick
						? "Run again with --quick --work-items <provider-id> after confirming the choice."
						: "Run again with --work-items <provider-id> after confirming the choice.",
				]),
		"First commands:",
		"  /delivery help",
		"  /delivery discover <idea>",
		"  /delivery status",
	].join("\n");
}

export async function runDeliveryInitCli(
	args: string[],
	options: {
		factoryRoot?: string;
		cwd?: string;
		env?: Record<string, string | undefined>;
	} = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	try {
		const quick = args.includes("--quick");
		const detectToolchainFlag = args.includes("--detect-toolchain");
		const scaffoldVerifyIndex = args.indexOf("--scaffold-verify");
		let scaffoldVerifyOpt: { appKind?: AppKind; force?: boolean } | undefined;
		if (scaffoldVerifyIndex >= 0) {
			const maybeKind = args[scaffoldVerifyIndex + 1];
			let appKind: AppKind = "cli";
			if (maybeKind && !maybeKind.startsWith("-")) {
				if (!(APP_KINDS as readonly string[]).includes(maybeKind)) {
					throw new Error(
						`--scaffold-verify app kind must be one of ${APP_KINDS.join(", ")}`,
					);
				}
				appKind = maybeKind as AppKind;
			}
			scaffoldVerifyOpt = {
				appKind,
				force: args.includes("--force-verify"),
			};
		}
		const scaffoldCodeownersIndex = args.indexOf("--scaffold-codeowners");
		let scaffoldCodeownersOpt:
			| { confirmed: boolean; owners: string[]; force: boolean }
			| undefined;
		if (scaffoldCodeownersIndex >= 0) {
			const owners: string[] = [];
			const inlineArg = args[scaffoldCodeownersIndex + 1];
			if (inlineArg && !inlineArg.startsWith("-")) {
				owners.push(
					...inlineArg
						.split(",")
						.map((item) => item.trim())
						.filter(Boolean),
				);
			}
			for (let i = 0; i < args.length; i += 1) {
				if (args[i] === "--codeowners-owner") {
					const ownerArg = args[i + 1];
					if (!ownerArg || ownerArg.startsWith("-")) {
						throw new Error("--codeowners-owner requires an owner handle");
					}
					owners.push(
						...ownerArg
							.split(",")
							.map((item) => item.trim())
							.filter(Boolean),
					);
				}
			}
			const confirmed =
				owners.length > 0 || args.includes("--confirm-codeowners");
			if (!confirmed) {
				throw new Error(
					"--scaffold-codeowners requires explicit operator confirmation: pass owner handle(s) (for example --scaffold-codeowners @team) or --confirm-codeowners to scaffold with the @owner placeholder",
				);
			}
			scaffoldCodeownersOpt = {
				confirmed: true,
				owners,
				force: args.includes("--force-codeowners"),
			};
		}
		const scaffoldProjectSkillsIndex = args.indexOf(
			"--scaffold-project-skills",
		);
		let scaffoldProjectSkillsOpt:
			| {
					confirmed: boolean;
					skills?: ProjectSkillName[];
					force: boolean;
			  }
			| undefined;
		if (scaffoldProjectSkillsIndex >= 0) {
			const confirmed = args.includes("--confirm-project-skills");
			if (!confirmed) {
				throw new Error(
					"--scaffold-project-skills requires explicit operator confirmation: pass --confirm-project-skills",
				);
			}
			const inlineArg = args[scaffoldProjectSkillsIndex + 1];
			const skills =
				inlineArg && !inlineArg.startsWith("-")
					? parseProjectSkillSelection(inlineArg)
					: undefined;
			scaffoldProjectSkillsOpt = {
				confirmed: true,
				...(skills ? { skills } : {}),
				force: args.includes("--force-project-skills"),
			};
		}
		const providerIndex = args.indexOf("--work-items");
		const providerId = providerIndex >= 0 ? args[providerIndex + 1] : undefined;
		if (providerIndex >= 0 && !providerId) {
			throw new Error("--work-items requires a provider id");
		}
		const env = options.env ?? process.env;
		const cwd = options.cwd ?? process.cwd();
		const factoryRoot =
			options.factoryRoot ??
			env.DELIVERY_FACTORY_ROOT ??
			join(import.meta.dir, "..");
		const runtime = await loadRuntimeManifest(
			join(factoryRoot, "runtime-manifest.json"),
		);
		const repoRoot = await repositoryRoot(cwd);
		const currentSelection = await workItemSelectionStatus(repoRoot, runtime, {
			factoryRoot,
		});
		const remoteHint = await detectOriginRemoteHint(repoRoot);
		const forgeForCodeowners = detectForgeForCodeowners({
			runtime,
			remoteProviderId: remoteHint?.providerId ?? null,
		});
		const recommendedCodeownersPath =
			resolveCodeownersScaffoldPath(forgeForCodeowners);
		const previewOnly =
			quick && !providerId && currentSelection.state !== "ready";
		const shouldPersistToolchain =
			!previewOnly && (quick || detectToolchainFlag);
		const shouldScaffoldVerify =
			!previewOnly && scaffoldVerifyOpt !== undefined;
		const shouldScaffoldCodeowners =
			!previewOnly && scaffoldCodeownersOpt !== undefined;
		const shouldScaffoldProjectSkills =
			!previewOnly && scaffoldProjectSkillsOpt !== undefined;
		let scaffoldedProjectSkills: string[] | undefined;
		const root = previewOnly
			? repoRoot
			: await initializeTargetRepository(
					cwd,
					providerId
						? {
								providerId,
								runtime,
								replace: args.includes("--replace"),
								settings: parseSettingArguments(args),
							}
						: undefined,
					{
						persistToolchain: shouldPersistToolchain,
						...(shouldScaffoldVerify
							? { scaffoldVerify: scaffoldVerifyOpt }
							: {}),
						...(shouldScaffoldCodeowners && scaffoldCodeownersOpt
							? {
									scaffoldCodeowners: {
										...scaffoldCodeownersOpt,
										forge: forgeForCodeowners,
									},
								}
							: {}),
					},
				);
		if (shouldScaffoldProjectSkills && scaffoldProjectSkillsOpt) {
			const result = await scaffoldProjectSkills(
				root,
				scaffoldProjectSkillsOpt,
			);
			scaffoldedProjectSkills = result.written;
		}
		const toolchainProfile =
			previewOnly || shouldPersistToolchain
				? await detectToolchain(root)
				: undefined;
		const verifyDiscovery = await discoverVerifyRecipe(root);
		const codeownersAudit = await auditCodeowners(root);
		const projectSkillsDiscovery = await discoverProjectSkills(root);
		const selection = await workItemSelectionStatus(root, runtime, {
			factoryRoot,
		});
		const doctor = await runDoctor({
			factoryRoot,
			cwd: root,
			env,
		});
		const stdout = `${formatInitHandoff({
			root,
			selection,
			runtime,
			doctor,
			mcpProviders: trackerProvidersFromMcp(
				routeMcpInventory(
					await loadMcpInventory(root, resolveHostId({ runtime, env })),
				),
			),
			quick,
			remoteHint: quick ? remoteHint : null,
			...(toolchainProfile
				? {
						toolchain: {
							profile: toolchainProfile,
							persisted: shouldPersistToolchain && toolchainProfile.detected,
						},
					}
				: {}),
			verify: {
				discovery: verifyDiscovery,
				scaffolded: shouldScaffoldVerify,
			},
			codeowners: {
				audit: codeownersAudit,
				recommendedPath: recommendedCodeownersPath,
				...(shouldScaffoldCodeowners
					? { scaffoldedPath: recommendedCodeownersPath }
					: {}),
			},
			projectSkills: {
				discovery: projectSkillsDiscovery,
				...(scaffoldedProjectSkills
					? { scaffolded: scaffoldedProjectSkills }
					: {}),
			},
		})}\n`;
		return {
			exitCode: doctor.readOnlyReady && selection.state === "ready" ? 0 : 1,
			stdout,
			stderr: "",
		};
	} catch (error) {
		return {
			exitCode: 1,
			stdout: "",
			stderr: `${error instanceof Error ? error.message : String(error)}\n`,
		};
	}
}

if (import.meta.main) {
	const result = await runDeliveryInitCli(process.argv.slice(2));
	if (result.stdout) process.stdout.write(result.stdout);
	if (result.stderr) process.stderr.write(result.stderr);
	process.exit(result.exitCode);
}
