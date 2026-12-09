import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	DEFAULT_INVENTORY_MAX_AGE_HOURS,
	MCP_INVENTORY_PATH,
	type McpInventory,
	inventoryFreshness,
	loadMcpInventory,
	mcpInventoryPath,
	writeMcpInventory,
} from "./mcp-inventory";

const NOW = Date.parse("2026-11-22T12:00:00.000Z");

function inventory(recordedAt: string, tools = 1): McpInventory {
	return {
		version: 1,
		recordedAt,
		tools: Array.from({ length: tools }, (_, index) => ({
			server: "GitLab",
			name: `tool_${index}`,
			status: "ready" as const,
		})),
	};
}

test("a recent, non-empty inventory is reused", () => {
	expect(
		inventoryFreshness(inventory("2026-11-22T09:00:00.000Z"), { nowMs: NOW }),
	).toEqual({
		fresh: true,
		reason: `recorded within ${DEFAULT_INVENTORY_MAX_AGE_HOURS} hours`,
		recordedAt: "2026-11-22T09:00:00.000Z",
		ageHours: 3,
	});
});

test("a missing, old, future-dated, undated, or empty inventory is recorded again", () => {
	expect(inventoryFreshness(null, { nowMs: NOW })).toMatchObject({
		fresh: false,
		reason: "no inventory is recorded",
	});
	expect(
		inventoryFreshness(inventory("2026-11-21T23:00:00.000Z"), { nowMs: NOW }),
	).toMatchObject({ fresh: false, reason: "recorded more than 12 hours ago" });
	expect(
		inventoryFreshness(inventory("2026-11-22T13:00:00.000Z"), { nowMs: NOW }),
	).toMatchObject({
		fresh: false,
		reason: "the recorded time is in the future",
	});
	expect(
		inventoryFreshness(inventory("yesterday"), { nowMs: NOW }),
	).toMatchObject({ fresh: false, reason: "the recorded time is not a date" });
	expect(
		inventoryFreshness(inventory("2026-11-22T11:00:00.000Z", 0), {
			nowMs: NOW,
		}),
	).toMatchObject({ fresh: false, reason: "the recorded inventory is empty" });
	expect(
		inventoryFreshness(inventory("2026-11-22T09:00:00.000Z"), {
			nowMs: NOW,
			maxAgeHours: 2,
		}),
	).toMatchObject({ fresh: false, reason: "recorded more than 2 hours ago" });
});

async function fresh(root: string, ...args: string[]) {
	const child = Bun.spawn(
		["bun", join(import.meta.dir, "mcp-inventory.ts"), "fresh", root, ...args],
		{ stdout: "pipe", stderr: "pipe", env: { ...process.env } },
	);
	const [stdout, code] = await Promise.all([
		new Response(child.stdout).text(),
		child.exited,
	]);
	return { code, result: stdout.trim() ? JSON.parse(stdout) : null };
}

test("fresh exits zero only for a reusable inventory, and a malformed one is recorded again", async () => {
	const root = await mkdtemp(join(tmpdir(), "mcp-inventory-"));
	try {
		expect(await fresh(root)).toMatchObject({
			code: 1,
			result: { fresh: false, reason: "no inventory is recorded" },
		});
		const path = join(root, MCP_INVENTORY_PATH);
		await mkdir(join(root, ".delivery", "runtime"), { recursive: true });
		await writeFile(path, JSON.stringify(inventory(new Date().toISOString())));
		expect(await fresh(root)).toMatchObject({
			code: 0,
			result: { fresh: true },
		});
		await writeFile(path, "{ not json");
		expect(await fresh(root)).toMatchObject({
			code: 1,
			result: { fresh: false },
		});
		expect((await fresh(root, "--max-age-hours", "0")).code).toBe(2);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("the reference guide states the reuse age the command uses", async () => {
	const guide = await Bun.file(
		join(import.meta.dir, "..", "..", "docs", "reference.md"),
	).text();
	expect(guide.replace(/\s+/g, " ")).toContain(
		`under ${DEFAULT_INVENTORY_MAX_AGE_HOURS} hours old`,
	);
});

async function runMcpCli(
	args: string[],
	env: Record<string, string | undefined> = {},
) {
	const child = Bun.spawn(
		["bun", join(import.meta.dir, "mcp-inventory.ts"), ...args],
		{ stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } },
	);
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	return { code, stdout, stderr };
}

test("host-scoped MCP caches isolate claude-code and cursor without clobbering", async () => {
	const root = await mkdtemp(join(tmpdir(), "mcp-host-"));
	try {
		const claudePath = await writeMcpInventory(
			root,
			inventory(new Date().toISOString(), 2),
			"claude-code",
		);
		expect(claudePath).toBe(mcpInventoryPath(root, "claude-code"));
		expect(claudePath).toEndWith(
			".delivery/runtime/mcp-inventory.claude-code.json",
		);

		// Cursor treats a fresh claude-code cache as absent and does not reuse it.
		expect(await loadMcpInventory(root, "cursor")).toBeNull();
		const cursorFresh = await runMcpCli(["fresh", root, "--host", "cursor"]);
		expect(cursorFresh.code).toBe(1);
		expect(JSON.parse(cursorFresh.stdout)).toMatchObject({
			fresh: false,
			reason: "no inventory is recorded",
		});

		// claude-code sees its own cache as fresh.
		const claudeFresh = await runMcpCli([
			"fresh",
			root,
			"--host",
			"claude-code",
		]);
		expect(claudeFresh.code).toBe(0);
		expect(JSON.parse(claudeFresh.stdout)).toMatchObject({ fresh: true });

		// Writing cursor cache leaves claude-code intact.
		const cursorPath = await writeMcpInventory(
			root,
			inventory(new Date().toISOString(), 1),
			"cursor",
		);
		expect(cursorPath).toBe(mcpInventoryPath(root, "cursor"));
		expect((await loadMcpInventory(root, "claude-code"))?.tools).toHaveLength(
			2,
		);
		expect((await loadMcpInventory(root, "cursor"))?.tools).toHaveLength(1);
		expect((await loadMcpInventory(root, "cursor"))?.host).toBe("cursor");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("inventoryFreshness rejects a cache belonging to a different host or unscoped when a host is required", () => {
	const claudeInv: McpInventory = {
		...inventory("2026-11-22T09:00:00.000Z"),
		host: "claude-code",
	};
	expect(
		inventoryFreshness(claudeInv, { nowMs: NOW, host: "cursor" }),
	).toMatchObject({
		fresh: false,
	});
	expect(
		inventoryFreshness(claudeInv, { nowMs: NOW, host: "claude-code" }),
	).toMatchObject({
		fresh: true,
	});
	expect(
		inventoryFreshness(inventory("2026-11-22T09:00:00.000Z"), {
			nowMs: NOW,
			host: "cursor",
		}),
	).toMatchObject({
		fresh: false,
	});
});

test("loadMcpInventory falls back to legacy unscoped cache only when unowned by another host", async () => {
	const root = await mkdtemp(join(tmpdir(), "mcp-legacy-"));
	try {
		await writeMcpInventory(root, inventory(new Date().toISOString(), 1));
		// Unscoped legacy cache is readable as fallback for cursor.
		expect((await loadMcpInventory(root, "cursor"))?.tools).toHaveLength(1);
		// Freshness with explicit host does NOT reuse an unscoped legacy cache.
		expect((await runMcpCli(["fresh", root, "--host", "cursor"])).code).toBe(1);

		// A legacy file explicitly tagged with claude-code is never reused by cursor.
		await writeFile(
			mcpInventoryPath(root),
			JSON.stringify({
				...inventory(new Date().toISOString(), 1),
				host: "claude-code",
			}),
		);
		expect(await loadMcpInventory(root, "cursor")).toBeNull();
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("fresh resolves host from runtime-manifest adapter and DELIVERY_HOST, and rejects invalid host ids", async () => {
	const root = await mkdtemp(join(tmpdir(), "mcp-manifest-host-"));
	try {
		const factoryRoot = join(root, "factory");
		await mkdir(factoryRoot, { recursive: true });
		await writeFile(
			join(factoryRoot, "runtime-manifest.json"),
			JSON.stringify({
				version: 1,
				adapter: "cursor",
				capabilities: {
					"process.run": { available: true, mode: "native", invocation: "bun" },
					"agent.dispatch": { available: false, mode: "unavailable" },
					"model.inventory": { available: false, mode: "unavailable" },
					"forge.change": { available: false, mode: "unavailable" },
					"tracker.item": { available: false, mode: "unavailable" },
					"review.publish": { available: false, mode: "unavailable" },
					"mutation.guard": {
						available: false,
						mode: "unavailable",
						enforcement: "unenforced",
					},
					"usage.read": { available: false, mode: "unavailable" },
				},
			}),
		);
		await writeMcpInventory(
			root,
			inventory(new Date().toISOString(), 1),
			"claude-code",
		);
		// Installed runtime manifest is cursor, so claude-code cache is treated as absent.
		expect(
			(
				await runMcpCli(["fresh", root], {
					DELIVERY_FACTORY_ROOT: factoryRoot,
				})
			).code,
		).toBe(1);
		// DELIVERY_HOST=claude-code overrides manifest adapter.
		expect(
			(
				await runMcpCli(["fresh", root], {
					DELIVERY_FACTORY_ROOT: factoryRoot,
					DELIVERY_HOST: "claude-code",
				})
			).code,
		).toBe(0);
		// Invalid host id fails closed.
		expect(() => mcpInventoryPath(root, "../evil")).toThrow();
		expect((await runMcpCli(["fresh", root, "--host", "../evil"])).code).toBe(
			2,
		);
		// Mismatched host on write is refused.
		await expect(
			writeMcpInventory(
				root,
				{ ...inventory(new Date().toISOString()), host: "claude-code" },
				"cursor",
			),
		).rejects.toThrow(/does not match/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
