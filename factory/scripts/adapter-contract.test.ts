import { expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
	ADAPTER_CAPABILITY_IDS,
	adapterRuntimeManifest,
	validateAdapterManifest,
} from "./adapter-contract";
import { parseRuntimeManifest } from "./runtime-manifest";
import { canStartStage } from "./stage-gating";

const packRoot = join(import.meta.dir, "..", "..");
const adaptersRoot = join(packRoot, "adapters");
const installer = readFileSync(join(packRoot, "install.sh"), "utf8");

function adapterDirs(): string[] {
	return readdirSync(adaptersRoot).filter((name) => {
		const path = join(adaptersRoot, name);
		return statSync(path).isDirectory();
	});
}

const COMPLETE_CAPABILITIES = ADAPTER_CAPABILITY_IDS.map((id) => ({
	id,
	available: id !== "mutation.guard",
	mode: id === "mutation.guard" ? "unenforced" : "native",
	...(id === "tracker.item"
		? { provider: "sample-work-items" }
		: id === "forge.change" || id === "review.publish"
			? { provider: "sample-forge" }
			: {}),
}));

test("validateAdapterManifest accepts a complete portable document", () => {
	expect(
		validateAdapterManifest(
			{ name: "sample", version: 1, capabilities: COMPLETE_CAPABILITIES },
			"sample",
		),
	).toEqual([]);
});

test("adapter declarations generate the runtime manifest used by stage gates", () => {
	const generated = adapterRuntimeManifest(
		{ name: "sample", version: 1, capabilities: COMPLETE_CAPABILITIES },
		"sample",
	);
	expect(generated.adapter).toBe("sample");
	const runtime = parseRuntimeManifest(generated);
	expect(runtime.adapter).toBe("sample");
	expect(runtime.capabilities["mutation.guard"]).toMatchObject({
		available: false,
		mode: "unavailable",
		enforcement: "unenforced",
	});
	expect(runtime.capabilities["process.run"]).toMatchObject({
		available: true,
		mode: "native",
	});
});

test("static adapter declaration cannot claim mutation enforcement", () => {
	const capabilities = COMPLETE_CAPABILITIES.map((capability) =>
		capability.id === "mutation.guard"
			? { ...capability, available: true, mode: "native" }
			: capability,
	);
	const raw = { name: "sample", version: 1, capabilities };
	expect(
		adapterRuntimeManifest(raw, "sample").capabilities["mutation.guard"],
	).toMatchObject({ available: true, enforcement: "unenforced" });
	expect(
		adapterRuntimeManifest(raw, "sample", {
			mutationGuardVerified: true,
		}).capabilities["mutation.guard"],
	).toMatchObject({ available: true, enforcement: "enforced" });
});

test("available work-item adapters must declare their provider identity", () => {
	const capabilities = COMPLETE_CAPABILITIES.map((capability) =>
		capability.id === "tracker.item"
			? { id: capability.id, available: true, mode: "provider" }
			: capability,
	);
	expect(
		validateAdapterManifest(
			{ name: "sample", version: 1, capabilities },
			"sample",
		).join("\n"),
	).toMatch(/provider is required/);
});

test("available forge and review adapters must declare their provider identity", () => {
	for (const id of ["forge.change", "review.publish"] as const) {
		const capabilities = COMPLETE_CAPABILITIES.map((capability) =>
			capability.id === id
				? { id: capability.id, available: true, mode: "provider" }
				: capability,
		);
		expect(
			validateAdapterManifest(
				{ name: "sample", version: 1, capabilities },
				"sample",
			).join("\n"),
		).toMatch(/provider is required/);
	}
});

test("validateAdapterManifest rejects a host-named incomplete document", () => {
	expect(
		validateAdapterManifest({ name: "other", version: 2 }, "sample"),
	).toEqual([
		"name must match directory 'sample'",
		"version must be 1",
		"capabilities must be an array",
	]);
});

test("validateAdapterManifest rejects names that are not adapter ids", () => {
	for (const name of ["", "Sample", "my host", "../evil", "-lead", 3]) {
		expect(
			validateAdapterManifest(
				{ name, version: 1, capabilities: COMPLETE_CAPABILITIES },
				String(name),
			),
		).toContain("name is not a valid adapter id");
	}
});

test("every shipped adapter declares a runtime-validated manifest", () => {
	const dirs = adapterDirs();
	expect(dirs.length).toBeGreaterThan(0);
	for (const name of dirs) {
		const manifestPath = join(adaptersRoot, name, "adapter.json");
		expect(existsSync(manifestPath)).toBe(true);
		const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
		expect(validateAdapterManifest(raw, name)).toEqual([]);
	}
});

test("the shipped cursor adapter keeps mutating stages blocked until the hook is verified", () => {
	const raw = JSON.parse(
		readFileSync(join(adaptersRoot, "cursor", "adapter.json"), "utf8"),
	) as unknown;
	const runtime = parseRuntimeManifest(adapterRuntimeManifest(raw, "cursor"));
	expect(canStartStage({ stage: "execute", runtime }).allowed).toBe(false);
	const verified = parseRuntimeManifest(
		adapterRuntimeManifest(raw, "cursor", { mutationGuardVerified: true }),
	);
	expect(canStartStage({ stage: "execute", runtime: verified }).allowed).toBe(
		true,
	);
});

test("the shipped codex adapter keeps mutating stages blocked until the hook is verified", () => {
	const raw = JSON.parse(
		readFileSync(join(adaptersRoot, "codex", "adapter.json"), "utf8"),
	) as unknown;
	const runtime = parseRuntimeManifest(adapterRuntimeManifest(raw, "codex"));
	expect(canStartStage({ stage: "execute", runtime }).allowed).toBe(false);
	const verified = parseRuntimeManifest(
		adapterRuntimeManifest(raw, "codex", { mutationGuardVerified: true }),
	);
	expect(canStartStage({ stage: "execute", runtime: verified }).allowed).toBe(
		true,
	);
});

test("adapter capability identifiers match the portable runtime contract", () => {
	expect(ADAPTER_CAPABILITY_IDS).toEqual([
		"process.run",
		"agent.dispatch",
		"model.inventory",
		"forge.change",
		"tracker.item",
		"review.publish",
		"mutation.guard",
		"usage.read",
	]);
});

test("generic installer keeps named-host flags out of the core interface", () => {
	expect(installer).toContain("--skills-dir");
	expect(installer).toContain("--adapter");
	expect(installer).not.toMatch(/hosts=\(cursor claude\)/);
	expect(installer).not.toContain("hosts+=(cursor claude store)");
	expect(installer).not.toMatch(/\$HOME\/\.cursor\/skills/);
	expect(installer).not.toMatch(/\$HOME\/\.claude\/skills/);
});

test("named-host compatibility wrappers live with their adapters", () => {
	expect(
		readFileSync(join(adaptersRoot, "cursor", "install.sh"), "utf8"),
	).toContain("--adapter cursor");
	expect(
		readFileSync(join(adaptersRoot, "cursor", "install-store.sh"), "utf8"),
	).toContain("--skills-dir");
	expect(
		readFileSync(join(adaptersRoot, "claude-code", "install.sh"), "utf8"),
	).toContain("--adapter claude-code");
	expect(
		readFileSync(join(adaptersRoot, "codex", "install.sh"), "utf8"),
	).toContain("--adapter codex");
	expect(readFileSync(join(adaptersRoot, "compat.sh"), "utf8")).toMatch(
		/--cursor|--claude|--codex|--store|--all/,
	);
});

const ADAPTER_DISPATCH = {
	id: "worker.dispatch",
	available: true,
	mode: "native",
	dispatch: "local-worktree",
};

function adapterDoc(extra: unknown[], base = COMPLETE_CAPABILITIES) {
	return { name: "sample", version: 1, capabilities: [...base, ...extra] };
}

test("an adapter declares host-managed worker dispatch", () => {
	const doc = adapterDoc([ADAPTER_DISPATCH]);
	expect(validateAdapterManifest(doc, "sample")).toEqual([]);
	const runtime = parseRuntimeManifest(adapterRuntimeManifest(doc, "sample"));
	expect(runtime.capabilities["worker.dispatch"]).toMatchObject({
		available: true,
		mode: "native",
		invocation: "adapter:sample:worker.dispatch",
		dispatch: "local-worktree",
	});
});

test("an adapter can name a reconciliation adapter on a remote entry", () => {
	const doc = adapterDoc([
		{
			...ADAPTER_DISPATCH,
			mode: "provider",
			dispatch: "remote-worker",
			reconciliation: { adapter: "sample-adapter" },
		},
	]);
	expect(validateAdapterManifest(doc, "sample")).toEqual([]);
	const runtime = parseRuntimeManifest(adapterRuntimeManifest(doc, "sample"));
	expect(runtime.capabilities["worker.dispatch"]).toMatchObject({
		mode: "adapter",
		dispatch: "remote-worker",
		reconciliation: { adapter: "sample-adapter" },
	});
});

test("a misplaced adapter dispatch field is rejected", () => {
	const errors = (extra: unknown[]) =>
		validateAdapterManifest(adapterDoc(extra), "sample").join("\n");
	expect(errors([{ ...ADAPTER_DISPATCH, dispatch: "anywhere" }])).toMatch(
		/dispatch/,
	);
	expect(
		errors([
			{ ...ADAPTER_DISPATCH, reconciliation: { adapter: "sample-adapter" } },
		]),
	).toMatch(/reconciliation/);
	expect(
		errors([
			{ ...ADAPTER_DISPATCH, dispatch: "remote-worker", reconciliation: {} },
		]),
	).toMatch(/reconciliation/);
	const withDispatchField = COMPLETE_CAPABILITIES.map((capability) =>
		capability.id === "process.run"
			? { ...capability, dispatch: "local-worktree" }
			: capability,
	);
	expect(
		validateAdapterManifest(
			adapterDoc([], withDispatchField as never),
			"sample",
		).join("\n"),
	).toMatch(/dispatch/);
});

test("an adapter entry the manifest would reject is rejected", () => {
	const errors = (entry: unknown) =>
		validateAdapterManifest(adapterDoc([entry]), "sample").join("\n");
	expect(
		errors({ id: "worker.dispatch", available: true, mode: "native" }),
	).toMatch(/dispatch/);
	expect(
		errors({
			id: "worker.dispatch",
			available: false,
			mode: "unavailable",
			dispatch: "local-worktree",
		}),
	).toMatch(/dispatch/);
	expect(
		errors({
			id: "worker.dispatch",
			available: false,
			mode: "unavailable",
			dispatch: undefined,
			reconciliation: { adapter: "sample-adapter" },
		}),
	).toMatch(/reconciliation/);
	expect(errors({ ...ADAPTER_DISPATCH, mode: "unenforced" })).toMatch(/mode/);
});

test("an adapter without the worker dispatch entry stays valid", () => {
	expect(
		validateAdapterManifest(
			{ name: "sample", version: 1, capabilities: COMPLETE_CAPABILITIES },
			"sample",
		),
	).toEqual([]);
	const runtime = adapterRuntimeManifest(
		{ name: "sample", version: 1, capabilities: COMPLETE_CAPABILITIES },
		"sample",
	);
	expect(runtime.capabilities["worker.dispatch"]).toBeUndefined();
	expect(ADAPTER_CAPABILITY_IDS).not.toContain("worker.dispatch");
});

test("cursor, claude-code, and codex adapters advertise native usage.read backed by host-usage-reader", () => {
	expect(
		existsSync(join(packRoot, "factory", "scripts", "host-usage-reader.ts")),
	).toBe(true);
	for (const name of ["cursor", "claude-code", "codex"] as const) {
		const raw = JSON.parse(
			readFileSync(join(adaptersRoot, name, "adapter.json"), "utf8"),
		) as unknown;
		expect(validateAdapterManifest(raw, name)).toEqual([]);
		const runtime = parseRuntimeManifest(adapterRuntimeManifest(raw, name));
		expect(runtime.capabilities["usage.read"]).toEqual({
			available: true,
			mode: "native",
			invocation: "scripts/host-usage-reader.ts",
		});
	}
});

test("adapters with stop hooks advertise optional native stop.verify backed by stop-verify.ts", () => {
	expect(
		existsSync(join(packRoot, "factory", "scripts", "stop-verify.ts")),
	).toBe(true);
	for (const name of [
		"cursor",
		"claude-code",
		"claude-desktop",
		"codex",
	] as const) {
		const raw = JSON.parse(
			readFileSync(join(adaptersRoot, name, "adapter.json"), "utf8"),
		) as unknown;
		expect(validateAdapterManifest(raw, name)).toEqual([]);
		const runtime = parseRuntimeManifest(adapterRuntimeManifest(raw, name));
		expect(runtime.capabilities["stop.verify"]).toEqual({
			available: true,
			mode: "native",
			invocation: "scripts/stop-verify.ts",
		});
	}
});
