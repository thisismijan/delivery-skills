import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import {
	HostId,
	type RuntimeManifest,
	loadRuntimeManifest,
} from "./runtime-manifest";

export const MCP_INVENTORY_PATH = ".delivery/runtime/mcp-inventory.json";

const ToolStatus = z.enum(["ready", "needs-auth", "error"]);

export const McpToolRecord = z
	.object({
		server: z.string().trim().min(1).max(200),
		name: z.string().trim().min(1).max(200),
		status: ToolStatus.default("ready"),
	})
	.strict();
export type McpToolRecord = z.infer<typeof McpToolRecord>;

export const McpInventory = z
	.object({
		version: z.literal(1),
		host: HostId.optional(),
		recordedAt: z.string().trim().min(1),
		tools: z.array(McpToolRecord),
	})
	.strict();
export type McpInventory = z.infer<typeof McpInventory>;

export function parseMcpInventory(input: unknown): McpInventory {
	return McpInventory.parse(input);
}

export function resolveHostId(
	options: {
		host?: string;
		env?: Record<string, string | undefined>;
		runtime?: Pick<RuntimeManifest, "adapter"> | null;
	} = {},
): string | undefined {
	const explicit = options.host?.trim();
	if (explicit) return HostId.parse(explicit);
	const fromEnv = (options.env ?? process.env).DELIVERY_HOST?.trim();
	if (fromEnv) return HostId.parse(fromEnv);
	if (options.runtime?.adapter) return HostId.parse(options.runtime.adapter);
	return undefined;
}

export async function resolveHostFromManifest(
	options: {
		host?: string;
		env?: Record<string, string | undefined>;
		factoryRoot?: string;
		manifestPath?: string;
	} = {},
): Promise<string | undefined> {
	const direct = resolveHostId(options);
	if (direct) return direct;
	const env = options.env ?? process.env;
	const manifestPath =
		options.manifestPath ??
		join(
			options.factoryRoot ??
				env.DELIVERY_FACTORY_ROOT ??
				join(import.meta.dir, ".."),
			"runtime-manifest.json",
		);
	try {
		const manifest = await loadRuntimeManifest(manifestPath);
		return manifest.adapter;
	} catch {
		return undefined;
	}
}

export function mcpInventoryRelativePath(host?: string): string {
	if (host !== undefined) {
		const validHost = HostId.parse(host);
		return `.delivery/runtime/mcp-inventory.${validHost}.json`;
	}
	return MCP_INVENTORY_PATH;
}

export function mcpInventoryPath(
	repositoryRoot: string,
	host?: string,
): string {
	return join(repositoryRoot, mcpInventoryRelativePath(host));
}

async function readInventoryFile(path: string): Promise<McpInventory | null> {
	try {
		return parseMcpInventory(JSON.parse(await readFile(path, "utf8")));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

export async function loadMcpInventory(
	repositoryRoot: string,
	hostOrOptions?: string | { host?: string; fallbackToLegacy?: boolean },
): Promise<McpInventory | null> {
	const host =
		typeof hostOrOptions === "string" ? hostOrOptions : hostOrOptions?.host;
	const fallbackToLegacy =
		typeof hostOrOptions === "string"
			? true
			: (hostOrOptions?.fallbackToLegacy ?? true);

	if (host !== undefined) {
		const validHost = HostId.parse(host);
		const scoped = await readInventoryFile(
			mcpInventoryPath(repositoryRoot, validHost),
		);
		if (scoped) {
			if (scoped.host !== undefined && scoped.host !== validHost) return null;
			return scoped;
		}
		if (!fallbackToLegacy) return null;
		const legacy = await readInventoryFile(mcpInventoryPath(repositoryRoot));
		if (!legacy) return null;
		if (legacy.host !== undefined && legacy.host !== validHost) return null;
		return legacy;
	}
	return readInventoryFile(mcpInventoryPath(repositoryRoot));
}

export async function writeMcpInventory(
	repositoryRoot: string,
	inventory: McpInventory,
	host?: string,
): Promise<string> {
	const parsed = parseMcpInventory(inventory);
	const targetHost = host !== undefined ? HostId.parse(host) : undefined;
	if (
		targetHost !== undefined &&
		parsed.host !== undefined &&
		parsed.host !== targetHost
	) {
		throw new Error(
			`MCP inventory host '${parsed.host}' does not match target host '${targetHost}'`,
		);
	}
	const effectiveHost = targetHost ?? parsed.host;
	const toWrite: McpInventory =
		effectiveHost !== undefined ? { ...parsed, host: effectiveHost } : parsed;
	const path = mcpInventoryPath(repositoryRoot, effectiveHost);
	await mkdir(dirname(path), { recursive: true });
	const temporary = `${path}.${process.pid}.tmp`;
	await writeFile(temporary, `${JSON.stringify(toWrite, null, 2)}\n`);
	await rename(temporary, path);
	return path;
}

// A run reuses a recently recorded inventory instead of listing every host tool again. Host tools
// rarely change within a working day, and a planned tool that turns out to be missing triggers a
// fresh recording anyway.
export const DEFAULT_INVENTORY_MAX_AGE_HOURS = 12;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface InventoryFreshness {
	fresh: boolean;
	reason: string;
	recordedAt?: string;
	ageHours?: number;
}

export function inventoryFreshness(
	inventory: McpInventory | null,
	options: { nowMs?: number; maxAgeHours?: number; host?: string } = {},
): InventoryFreshness {
	const maxAgeHours = options.maxAgeHours ?? DEFAULT_INVENTORY_MAX_AGE_HOURS;
	const expectedHost =
		options.host !== undefined ? HostId.parse(options.host) : undefined;
	if (!inventory) return { fresh: false, reason: "no inventory is recorded" };
	if (expectedHost !== undefined && inventory.host !== expectedHost) {
		return {
			fresh: false,
			reason: inventory.host
				? `inventory belongs to host ${inventory.host}, not ${expectedHost}`
				: `inventory is not scoped to host ${expectedHost}`,
			recordedAt: inventory.recordedAt,
		};
	}
	const recordedMs = Date.parse(inventory.recordedAt);
	if (Number.isNaN(recordedMs)) {
		return {
			fresh: false,
			reason: "the recorded time is not a date",
			recordedAt: inventory.recordedAt,
		};
	}
	const ageMs = (options.nowMs ?? Date.now()) - recordedMs;
	const ageHours = Math.round((ageMs / 3_600_000) * 10) / 10;
	const base = { recordedAt: inventory.recordedAt, ageHours };
	if (ageMs < -CLOCK_SKEW_MS) {
		return {
			...base,
			fresh: false,
			reason: "the recorded time is in the future",
		};
	}
	if (ageMs > maxAgeHours * 3_600_000) {
		return {
			...base,
			fresh: false,
			reason: `recorded more than ${maxAgeHours} hours ago`,
		};
	}
	if (inventory.tools.length === 0) {
		return { ...base, fresh: false, reason: "the recorded inventory is empty" };
	}
	return {
		...base,
		fresh: true,
		reason: `recorded within ${maxAgeHours} hours`,
	};
}

function parseOptionValue(
	args: readonly string[],
	flag: string,
): string | undefined {
	const index = args.indexOf(flag);
	if (index < 0) return undefined;
	const value = args[index + 1];
	if (!value || value.startsWith("--")) {
		throw new Error(`${flag} requires a value`);
	}
	return value;
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const [command, repositoryRoot, third] = args;
	try {
		const cliHost = parseOptionValue(args, "--host");
		if (cliHost !== undefined) HostId.parse(cliHost);
		const host = await resolveHostFromManifest({ host: cliHost });
		const inputPath = third && !third.startsWith("--") ? third : undefined;
		if (command === "write" && repositoryRoot && inputPath) {
			const path = await writeMcpInventory(
				repositoryRoot,
				parseMcpInventory(await Bun.file(inputPath).json()),
				host,
			);
			console.log(path);
		} else if (command === "fresh" && repositoryRoot) {
			const maxAgeRaw = parseOptionValue(args, "--max-age-hours");
			const maxAgeHours =
				maxAgeRaw !== undefined
					? Number(maxAgeRaw)
					: DEFAULT_INVENTORY_MAX_AGE_HOURS;
			if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) {
				console.error("--max-age-hours needs a positive number");
				process.exit(2);
			}
			let inventory: McpInventory | null;
			try {
				inventory = await loadMcpInventory(
					repositoryRoot,
					host !== undefined ? { host, fallbackToLegacy: false } : undefined,
				);
			} catch {
				inventory = null;
			}
			const freshness = inventoryFreshness(inventory, { maxAgeHours, host });
			console.log(JSON.stringify(freshness));
			process.exit(freshness.fresh ? 0 : 1);
		} else if (command === "read" && repositoryRoot) {
			const inventory = await loadMcpInventory(repositoryRoot, host);
			if (!inventory) process.exit(1);
			console.log(JSON.stringify(inventory, null, 2));
		} else {
			console.error(
				"usage: mcp-inventory.ts write <repository-root> <inventory.json> [--host <id>] | read <repository-root> [--host <id>] | fresh <repository-root> [--host <id>] [--max-age-hours <n>]",
			);
			process.exit(2);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(2);
	}
}
