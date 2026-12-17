import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import type { RuntimeManifest } from "./runtime-manifest";
import { parseRuntimeManifest } from "./runtime-manifest";

export const ADVERTISED_CAPABILITIES = [
	"forge.change",
	"review.publish",
	"tracker.item",
	"observability.signals",
] as const;
export type AdvertisedCapability = (typeof ADVERTISED_CAPABILITIES)[number];

export const SafeProviderId = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);
export const SafeExecutableName = z
	.string()
	.regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const SafeEnvVarName = z.string().regex(/^[A-Z][A-Z0-9_]*$/);
const SafeSettingKey = z.string().regex(/^[a-z][a-zA-Z0-9]*$/);
const SafeHomeFile = z
	.string()
	.min(1)
	.max(200)
	.regex(/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/)
	.refine(
		(value) =>
			value.split("/").every((segment) => segment !== "." && segment !== ".."),
		"homeFile must not contain path traversal segments",
	);

const CredentialClause = z
	.object({
		env: z.array(SafeEnvVarName).min(1).optional(),
		fileEnv: SafeEnvVarName.optional(),
		homeFile: SafeHomeFile.optional(),
		cliAuth: z.enum(["gh", "glab"]).optional(),
		remedy: z.string().trim().min(1).max(300).optional(),
	})
	.strict()
	.refine(
		(clause) =>
			clause.env !== undefined ||
			clause.fileEnv !== undefined ||
			clause.homeFile !== undefined ||
			clause.cliAuth !== undefined,
		"credential clause must specify at least one of env, fileEnv, homeFile, or cliAuth",
	);
export type CredentialClause = z.infer<typeof CredentialClause>;

const CredentialGroup = z
	.object({
		anyOf: z.array(CredentialClause).min(1),
		remedy: z.string().trim().min(1).max(300).optional(),
	})
	.strict();
export type CredentialGroup = z.infer<typeof CredentialGroup>;

export const CredentialsSpec = z
	.object({
		allOf: z
			.array(z.union([CredentialGroup, CredentialClause]))
			.min(1)
			.optional(),
		anyOf: z.array(CredentialClause).min(1).optional(),
		remedy: z.string().trim().min(1).max(300).optional(),
	})
	.strict()
	.refine(
		(spec) => spec.allOf !== undefined || spec.anyOf !== undefined,
		"credentials must specify allOf and/or anyOf",
	);
export type CredentialsSpec = z.infer<typeof CredentialsSpec>;

const McpOperationAlias = z
	.object({
		tools: z.array(z.string().trim().min(1)).min(1),
		arguments: z.record(z.string(), z.unknown()).optional(),
	})
	.strict();

export const McpAliasesSpec = z
	.object({
		servers: z.array(z.string().trim().min(1)).min(1).optional(),
		forbidden: z.array(z.string().trim().min(1)).optional(),
		operations: z
			.record(z.string().trim().min(1), McpOperationAlias)
			.optional(),
	})
	.strict();
export type McpAliasesSpec = z.infer<typeof McpAliasesSpec>;

export const ProviderManifestV1 = z
	.object({
		name: SafeProviderId,
		version: z.literal(1),
		kind: z.enum(["forge", "tracker", "spec-tool"]),
		capabilities: z.array(z.string().min(1)).optional(),
		tools: z.array(z.string().min(1)),
	})
	.strict();
export type ProviderManifestV1 = z.infer<typeof ProviderManifestV1>;

export const ProviderManifestV2 = z
	.object({
		name: SafeProviderId,
		displayName: z.string().trim().min(1).max(64).optional(),
		version: z.literal(2),
		kind: z.enum(["forge", "tracker", "spec-tool", "observability"]),
		capabilities: z.array(z.string().min(1)).optional(),
		executables: z.record(z.string().min(1), SafeExecutableName).optional(),
		tools: z.array(SafeExecutableName).optional(),
		cli: SafeExecutableName.optional(),
		credentials: CredentialsSpec.optional(),
		requiredSettings: z.array(SafeSettingKey).optional(),
		optionalSettings: z.array(SafeSettingKey).optional(),
		mcpRequiredSettings: z.array(SafeSettingKey).optional(),
		mcpAliases: McpAliasesSpec.optional(),
	})
	.strict()
	.superRefine((manifest, ctx) => {
		for (const capability of manifest.capabilities ?? []) {
			if (!isAdvertisedCapability(capability)) {
				ctx.addIssue({
					code: "custom",
					path: ["capabilities"],
					message: `unknown provider capability '${capability}'; provider capabilities must be forge.change, review.publish, tracker.item, or observability.signals`,
				});
			}
		}
		for (const capability of Object.keys(manifest.executables ?? {})) {
			if (!isAdvertisedCapability(capability)) {
				ctx.addIssue({
					code: "custom",
					path: ["executables", capability],
					message: `unknown executable capability '${capability}'; provider capabilities must be forge.change, review.publish, tracker.item, or observability.signals`,
				});
			}
		}
		if (
			manifest.kind === "forge" ||
			manifest.kind === "tracker" ||
			manifest.kind === "observability"
		) {
			const claimed = advertisedProviderCapabilities(manifest);
			if (claimed.length === 0) {
				ctx.addIssue({
					code: "custom",
					path: ["capabilities"],
					message: `${manifest.kind} provider must declare at least one capability`,
				});
			}
			for (const capability of claimed) {
				if (!manifest.executables?.[capability]) {
					ctx.addIssue({
						code: "custom",
						path: ["executables", capability],
						message: `missing executable mapping for capability '${capability}'`,
					});
				}
			}
		}
	});
export type ProviderManifestV2 = z.infer<typeof ProviderManifestV2>;

export type ProviderManifest =
	| ProviderManifestV2
	| {
			name: string;
			version: number;
			kind: "forge" | "tracker" | "spec-tool" | "observability";
			capabilities?: readonly string[];
			executables?: Readonly<Record<string, string>>;
			tools?: readonly string[];
			displayName?: string;
			cli?: string;
			credentials?: CredentialsSpec;
			requiredSettings?: readonly string[];
			optionalSettings?: readonly string[];
			mcpRequiredSettings?: readonly string[];
			mcpAliases?: McpAliasesSpec;
	  };

export interface ProviderLookupOptions {
	factoryRoot?: string;
	providersDir?: string;
	manifest?: ProviderManifestV2;
}

export interface ProviderReadiness {
	name: string;
	ready: boolean;
	reasons: string[];
	runtime: RuntimeManifest;
}

function unavailableRuntime(): RuntimeManifest {
	return parseRuntimeManifest({ version: 1, capabilities: {} });
}

export function isAdvertisedCapability(
	value: string,
): value is AdvertisedCapability {
	return (ADVERTISED_CAPABILITIES as readonly string[]).includes(value);
}

export function parseProviderManifest(
	raw: unknown,
): ProviderManifestV1 | ProviderManifestV2 {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new Error("provider manifest must be a JSON object");
	}
	const version = (raw as { version?: unknown }).version;
	if (version === 2) {
		return ProviderManifestV2.parse(raw);
	}
	if (version === 1) {
		return ProviderManifestV1.parse(raw);
	}
	throw new Error("provider manifest version must be 1 or 2");
}

export function advertisedProviderCapabilities(
	provider: Pick<ProviderManifest, "kind" | "capabilities">,
): AdvertisedCapability[] {
	if (provider.capabilities && provider.capabilities.length > 0) {
		const advertised: AdvertisedCapability[] = [];
		for (const value of provider.capabilities) {
			if (isAdvertisedCapability(value) && !advertised.includes(value)) {
				advertised.push(value);
			}
		}
		return advertised;
	}
	if (provider.kind === "forge") return ["forge.change", "review.publish"];
	if (provider.kind === "tracker") return ["tracker.item"];
	if (provider.kind === "observability") return ["observability.signals"];
	return [];
}

function unknownAdvertisedCapabilities(
	provider: Pick<ProviderManifest, "capabilities" | "executables">,
): string[] {
	const raw = [
		...(provider.capabilities ?? []),
		...Object.keys(provider.executables ?? {}),
	];
	if (raw.length === 0) return [];
	return [...new Set(raw.filter((value) => !isAdvertisedCapability(value)))];
}

export interface CredentialProbeOptions extends ProviderLookupOptions {
	which?: (name: string) => string | null;
	cliAuthenticated?: (
		cli: "gh" | "glab",
		env: Record<string, string | undefined>,
	) => boolean;
}

const CLI_AUTH_TIMEOUT_MS = 2000;

function cliAuthEnv(
	env: Record<string, string | undefined>,
): Record<string, string> {
	const clean: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) {
		if (value !== undefined) clean[key] = value;
	}
	const home = env.HOME?.trim();
	if (home) {
		if (!clean.XDG_CONFIG_HOME) clean.XDG_CONFIG_HOME = join(home, ".config");
		if (!clean.GH_CONFIG_DIR) clean.GH_CONFIG_DIR = join(home, ".config", "gh");
		if (!clean.GLAB_CONFIG_DIR) {
			clean.GLAB_CONFIG_DIR = join(home, ".config", "glab-cli");
		}
	}
	return clean;
}

function defaultCliAuthenticated(
	cli: "gh" | "glab",
	env: Record<string, string | undefined>,
	which?: (name: string) => string | null,
): boolean {
	if (!which && !env.PATH?.trim()) return false;
	const binary = which ? which(cli) : Bun.which(cli, { PATH: env.PATH ?? "" });
	if (!binary) return false;
	try {
		const result = Bun.spawnSync([binary, "auth", "status"], {
			env: cliAuthEnv(env),
			stdout: "ignore",
			stderr: "ignore",
			timeout: CLI_AUTH_TIMEOUT_MS,
		});
		return result.exitCode === 0;
	} catch {
		return false;
	}
}

function candidateManifestPaths(
	name: string,
	options?: ProviderLookupOptions,
): string[] {
	const paths: string[] = [];
	const add = (path: string) => {
		if (!paths.includes(path)) paths.push(path);
	};
	if (options?.providersDir) {
		add(join(options.providersDir, `${name}.json`));
		add(join(options.providersDir, name, "provider.json"));
	}
	if (options?.factoryRoot) {
		add(join(options.factoryRoot, "providers", `${name}.json`));
		add(join(options.factoryRoot, "..", "providers", name, "provider.json"));
	}
	const envFactory =
		process.env.FACTORY_ROOT?.trim() ||
		process.env.DELIVERY_FACTORY_ROOT?.trim();
	if (envFactory) {
		add(join(envFactory, "providers", `${name}.json`));
		add(join(envFactory, "..", "providers", name, "provider.json"));
	}
	add(join(import.meta.dir, "..", "providers", `${name}.json`));
	add(join(import.meta.dir, "..", "..", "providers", name, "provider.json"));
	return paths;
}

export function loadInstalledProviderManifest(
	name: string,
	options?: ProviderLookupOptions,
): ProviderManifestV2 | null {
	if (options?.manifest && options.manifest.name === name) {
		return options.manifest;
	}
	if (!SafeProviderId.safeParse(name).success) return null;
	for (const path of candidateManifestPaths(name, options)) {
		if (!existsSync(path)) continue;
		const parsed = parseProviderManifest(
			JSON.parse(readFileSync(path, "utf8")),
		);
		if (parsed.name !== name) {
			throw new Error(
				`provider manifest at ${path} declares '${parsed.name}', expected '${name}'`,
			);
		}
		if (parsed.version === 2) return parsed;
	}
	return null;
}

export function providerDisplayName(
	name: string,
	options?: ProviderLookupOptions,
): string {
	try {
		return loadInstalledProviderManifest(name, options)?.displayName ?? name;
	} catch {
		return name;
	}
}

export function requiredRepositorySettings(
	name: string,
	options?: ProviderLookupOptions & { viaMcp?: boolean },
): string[] {
	const manifest = loadInstalledProviderManifest(name, options);
	if (!manifest) return [];
	return [
		...new Set([
			...(manifest.requiredSettings ?? []),
			...(options?.viaMcp ? (manifest.mcpRequiredSettings ?? []) : []),
		]),
	];
}

function clauseSatisfied(
	clause: CredentialClause,
	env: Record<string, string | undefined>,
	options?: CredentialProbeOptions,
): boolean {
	if (clause.env) {
		for (const key of clause.env) {
			if (!env[key]?.trim()) return false;
		}
	}
	if (clause.fileEnv) {
		const path = env[clause.fileEnv]?.trim();
		if (!path || !existsSync(path)) return false;
	}
	if (clause.homeFile) {
		const home = env.HOME?.trim();
		if (!home || !existsSync(join(home, clause.homeFile))) return false;
	}
	if (clause.cliAuth) {
		const authenticated = options?.cliAuthenticated
			? options.cliAuthenticated(clause.cliAuth, env)
			: defaultCliAuthenticated(clause.cliAuth, env, options?.which);
		if (!authenticated) return false;
	}
	return true;
}

function formatClause(clause: CredentialClause): string {
	const parts: string[] = [];
	if (clause.env && clause.env.length > 0) {
		parts.push(clause.env.join(" and "));
	}
	if (clause.fileEnv) {
		parts.push(clause.fileEnv);
	}
	if (clause.homeFile) {
		parts.push(`~/${clause.homeFile}`);
	}
	if (clause.cliAuth) {
		parts.push(`authenticate with ${clause.cliAuth} auth login`);
	}
	return parts.join(" and ");
}

function formatAnyOfRemedy(
	clauses: readonly CredentialClause[],
	label: string,
	override?: string,
): string {
	if (override) return override;
	const credentialParts: string[] = [];
	const cliParts: string[] = [];
	for (const clause of clauses) {
		if (clause.cliAuth && !clause.env && !clause.fileEnv && !clause.homeFile) {
			cliParts.push(`authenticate with ${clause.cliAuth} auth login`);
		} else {
			credentialParts.push(formatClause(clause));
		}
	}
	const combined = [...credentialParts, ...cliParts];
	if (combined.length === 0) {
		return `configure credentials for ${label} access`;
	}
	if (combined.length === 1) {
		const only = combined[0] ?? "";
		return only.startsWith("authenticate with ")
			? `${only} for ${label} access`
			: `set ${only} for ${label} access`;
	}
	const head = combined.slice(0, -1).join(", ");
	const tail = combined.at(-1) ?? "";
	const prefix =
		credentialParts.length > 0
			? `set ${head}, or ${tail}`
			: `${head}, or ${tail}`;
	return `${prefix} for ${label} access`;
}

export function evaluateCredentials(
	spec: CredentialsSpec | undefined,
	label: string,
	env: Record<string, string | undefined>,
	options?: CredentialProbeOptions,
): { ready: boolean; reasons: string[] } {
	if (!spec) return { ready: true, reasons: [] };
	const reasons: string[] = [];
	if (spec.allOf) {
		for (const item of spec.allOf) {
			if ("anyOf" in item) {
				const ok = item.anyOf.some((clause) =>
					clauseSatisfied(clause, env, options),
				);
				if (!ok) {
					reasons.push(formatAnyOfRemedy(item.anyOf, label, item.remedy));
				}
			} else if (!clauseSatisfied(item, env, options)) {
				reasons.push(
					item.remedy ?? formatAnyOfRemedy([item], label, undefined),
				);
			}
		}
	}
	if (spec.anyOf) {
		const ok = spec.anyOf.some((clause) =>
			clauseSatisfied(clause, env, options),
		);
		if (!ok) {
			reasons.push(formatAnyOfRemedy(spec.anyOf, label, spec.remedy));
		}
	}
	return { ready: reasons.length === 0, reasons };
}

export function gitlabCredentialPresent(
	env: Record<string, string | undefined>,
	options?: CredentialProbeOptions,
): boolean {
	return credentialState("gitlab", env, options).ready;
}

export function githubCredentialPresent(
	env: Record<string, string | undefined>,
	options?: CredentialProbeOptions,
): boolean {
	return credentialState("github", env, options).ready;
}

export function jiraCredentialPresent(
	env: Record<string, string | undefined>,
	options?: CredentialProbeOptions,
): boolean {
	const manifest = loadInstalledProviderManifest("jira", options);
	const authGroup = manifest?.credentials?.allOf?.at(-1);
	if (!authGroup) return false;
	return evaluateCredentials(
		"anyOf" in authGroup ? { anyOf: authGroup.anyOf } : { anyOf: [authGroup] },
		manifest?.displayName ?? "Jira",
		env,
		options,
	).ready;
}

function absoluteBinDir(binDir: string): string {
	return isAbsolute(binDir) ? binDir : resolve(binDir);
}

function adapterCapability(
	ready: boolean,
	invocation: string,
	provider: string,
): Record<string, unknown> {
	return ready
		? {
				available: true,
				mode: "adapter",
				invocation,
				provider,
			}
		: { available: false, mode: "unavailable" };
}

export function toolsForProvider(
	name: string,
	capabilities: readonly AdvertisedCapability[],
	options?: ProviderLookupOptions,
): string[] {
	const manifest = loadInstalledProviderManifest(name, options);
	const mapping = manifest?.executables;
	if (!mapping) return [];
	return [
		...new Set(
			capabilities
				.map((capability) => mapping[capability])
				.filter((tool): tool is string => Boolean(tool)),
		),
	];
}

export function credentialState(
	nameOrManifest: string | ProviderManifestV2,
	env: Record<string, string | undefined>,
	options?: CredentialProbeOptions,
): { ready: boolean; reasons: string[] } {
	const manifest =
		typeof nameOrManifest === "string"
			? loadInstalledProviderManifest(nameOrManifest, options)
			: nameOrManifest;
	if (!manifest) {
		return {
			ready: false,
			reasons:
				typeof nameOrManifest === "string"
					? [`provider '${nameOrManifest}' has no installed provider manifest`]
					: [],
		};
	}
	return evaluateCredentials(
		manifest.credentials,
		manifest.displayName ?? manifest.name,
		env,
		options,
	);
}

function resolveExecutableMapping(
	provider: ProviderManifest,
	options?: ProviderLookupOptions,
): Readonly<Record<string, string>> | undefined {
	if (provider.version === 2 && provider.executables) {
		return provider.executables;
	}
	// Backward compatibility for v1 manifests: consult the corresponding v2 manifest if installed.
	const installed = loadInstalledProviderManifest(provider.name, options);
	if (installed?.executables) {
		return installed.executables;
	}
	if (provider.tools && provider.tools.length === 1) {
		const only = provider.tools[0];
		const claimed = advertisedProviderCapabilities(provider);
		if (
			only &&
			SafeExecutableName.safeParse(only).success &&
			claimed.length > 0
		) {
			return Object.fromEntries(claimed.map((cap) => [cap, only]));
		}
	}
	return undefined;
}

export function evaluateProvider(
	provider: ProviderManifest,
	options: {
		binDir: string;
		env?: Record<string, string | undefined>;
		which?: (name: string) => string | null;
		factoryRoot?: string;
		providersDir?: string;
	},
): ProviderReadiness {
	const env = options.env ?? process.env;
	const which = options.which ?? ((name) => Bun.which(name));

	if (provider.kind === "spec-tool") {
		const cliName = provider.cli ?? provider.name;
		if (!SafeExecutableName.safeParse(cliName).success) {
			return {
				name: provider.name,
				ready: false,
				reasons: [`invalid executable name '${cliName}'`],
				runtime: unavailableRuntime(),
			};
		}
		const ready = which(cliName) !== null;
		const label =
			provider.displayName ?? (cliName === "openspec" ? "OpenSpec" : cliName);
		return {
			name: provider.name,
			ready,
			reasons: ready ? [] : [`install the ${label} CLI and rerun setup`],
			runtime: unavailableRuntime(),
		};
	}

	const validVersion = provider.version === 1 || provider.version === 2;
	const claimed = advertisedProviderCapabilities(provider);
	const unknown = unknownAdvertisedCapabilities(provider);
	const mapping = resolveExecutableMapping(provider, {
		factoryRoot: options.factoryRoot,
		providersDir: options.providersDir,
	});

	const unsafeExecutables = Object.values(mapping ?? {}).filter(
		(tool) => !SafeExecutableName.safeParse(tool).success,
	);

	if (!mapping || claimed.length === 0 || unsafeExecutables.length > 0) {
		const reasons: string[] = [];
		if (!validVersion) {
			reasons.push("provider manifest version must be 1 or 2");
		}
		if (unknown.length > 0) {
			reasons.push(
				"provider capabilities must be forge.change, review.publish, tracker.item, or observability.signals",
			);
		}
		for (const bad of unsafeExecutables) {
			reasons.push(`unsafe executable name '${bad}'`);
		}
		return {
			name: provider.name,
			ready: false,
			reasons:
				reasons.length > 0
					? reasons
					: ["provider has no portable readiness probe"],
			runtime: unavailableRuntime(),
		};
	}

	const binDir = absoluteBinDir(options.binDir);
	const reasons: string[] = [];
	if (!validVersion) {
		reasons.push("provider manifest version must be 1 or 2");
	}
	if (unknown.length > 0) {
		reasons.push(
			"provider capabilities must be forge.change, review.publish, tracker.item, or observability.signals",
		);
	}

	const bunReady = Boolean(which("bun"));
	if (!bunReady) reasons.push("bun is not on PATH");

	const credentials =
		provider.version === 2
			? evaluateCredentials(
					provider.credentials,
					provider.displayName ?? provider.name,
					env,
					{ which },
				)
			: credentialState(provider.name, env, {
					which,
					factoryRoot: options.factoryRoot,
					providersDir: options.providersDir,
				});
	reasons.push(...credentials.reasons);

	const needed = [
		...new Set(
			claimed
				.map((capability) => mapping[capability])
				.filter((tool): tool is string => Boolean(tool)),
		),
	];
	for (const tool of needed) {
		if (!existsSync(join(binDir, tool))) {
			reasons.push(`${tool} is not installed in ${binDir}`);
		}
	}

	const unmapped = claimed.filter((capability) => !mapping[capability]);
	if (unmapped.length > 0) {
		reasons.push("provider has no portable readiness probe");
	}

	const commonReady =
		validVersion &&
		unknown.length === 0 &&
		unmapped.length === 0 &&
		bunReady &&
		credentials.ready;

	const capabilities = Object.fromEntries(
		claimed.map((capability) => {
			const tool = mapping[capability];
			const executable = join(binDir, tool ?? capability);
			const ready = Boolean(commonReady && tool && existsSync(executable));
			return [
				capability,
				adapterCapability(ready, `exec:${executable}`, provider.name),
			];
		}),
	);

	return {
		name: provider.name,
		ready: reasons.length === 0,
		reasons,
		runtime: parseRuntimeManifest({ version: 1, capabilities }),
	};
}

export async function persistProviderManifest(
	providerPath: string,
	destinationPath: string,
): Promise<ProviderManifestV1 | ProviderManifestV2> {
	const parsed = parseProviderManifest(await Bun.file(providerPath).json());
	if (parsed.name !== basename(dirname(providerPath))) {
		throw new Error("provider name must match its directory");
	}
	await mkdir(dirname(destinationPath), { recursive: true });
	const temporary = `${destinationPath}.${process.pid}.tmp`;
	await writeFile(temporary, `${JSON.stringify(parsed, null, 2)}\n`);
	await rename(temporary, destinationPath);
	return parsed;
}

if (import.meta.main) {
	const [command, providerPath, target] = process.argv.slice(2);
	if (command === "persist" && providerPath && target) {
		try {
			await persistProviderManifest(providerPath, target);
			process.exit(0);
		} catch (error) {
			console.error(error instanceof Error ? error.message : String(error));
			process.exit(1);
		}
	}
	if (
		(command !== "runtime" && command !== "status") ||
		!providerPath ||
		!target
	) {
		console.error(
			"usage: provider-contract.ts <runtime|status> <provider.json> <bin-dir> | persist <provider.json> <dest.json>",
		);
		process.exit(2);
	}
	try {
		const provider = parseProviderManifest(await Bun.file(providerPath).json());
		if (provider.name !== basename(dirname(providerPath))) {
			throw new Error("provider name must match its directory");
		}
		const readiness = evaluateProvider(provider, { binDir: target });
		if (command === "runtime") {
			process.stdout.write(`${JSON.stringify(readiness.runtime, null, 2)}\n`);
		} else if (readiness.ready) {
			console.log(`Provider ${readiness.name}: ready`);
		} else {
			console.log(
				[
					`Provider ${readiness.name}: needs setup`,
					...readiness.reasons.map((reason) => `- ${reason}`),
				].join("\n"),
			);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
