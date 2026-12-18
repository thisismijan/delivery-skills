import { describe, expect, test } from "bun:test";
import { loadModelCatalogue, resolveAvailableModel } from "./model-catalogue";
import {
	type RuntimeManifest,
	advertisedModels,
	capabilityResult,
	defaultRuntimeManifest,
	hostProfile,
	lookupCapability,
	missingCapabilitiesForStage,
	missingCapability,
	overlayRuntimeManifest,
	parseRuntimeManifest,
} from "./runtime-manifest";
import { canStartStage } from "./stage-gating";

function manifest(
	capabilities: RuntimeManifest["capabilities"],
): RuntimeManifest {
	return parseRuntimeManifest({ version: 1, capabilities });
}

function mutation(
	enforcement: "enforced" | "unenforced" | "unknown",
	invocation = "hook.pre-mutation",
) {
	return {
		available: true,
		mode: "native" as const,
		invocation,
		enforcement,
	};
}

describe("runtime manifest validation", () => {
	test("accepts a versioned manifest of known capabilities", () => {
		const runtime = manifest({
			"process.run": {
				available: true,
				mode: "native",
				invocation: "subprocess.run",
			},
			"mutation.guard": mutation("enforced"),
		});
		expect(runtime.version).toBe(1);
		expect(lookupCapability(runtime, "process.run")?.invocation).toBe(
			"subprocess.run",
		);
	});

	test("rejects an unknown manifest version", () => {
		expect(() =>
			parseRuntimeManifest({ version: 2, capabilities: {} }),
		).toThrow();
	});

	test("rejects a vendor-specific capability identifier", () => {
		expect(() =>
			parseRuntimeManifest({
				version: 1,
				capabilities: {
					"gitlab.merge": {
						available: true,
						mode: "native",
						invocation: "glab mr create",
					},
				},
			}),
		).toThrow();
	});

	test("rejects an available capability with no invocation reference", () => {
		expect(() =>
			parseRuntimeManifest({
				version: 1,
				capabilities: {
					"process.run": { available: true, mode: "native" },
				},
			}),
		).toThrow();
	});

	test("requires identity for an available remote work-item provider", () => {
		expect(() =>
			parseRuntimeManifest({
				version: 1,
				capabilities: {
					"tracker.item": {
						available: true,
						mode: "adapter",
						invocation: "tracker.read",
					},
				},
			}),
		).toThrow(/provider/);
		expect(
			parseRuntimeManifest({
				version: 1,
				capabilities: {
					"tracker.item": {
						available: true,
						mode: "adapter",
						invocation: "tracker.read",
						provider: "forge-issues",
					},
				},
			}).capabilities["tracker.item"]?.provider,
		).toBe("forge-issues");
	});

	test("requires identity for available forge and review-publication providers", () => {
		expect(() =>
			parseRuntimeManifest({
				version: 1,
				capabilities: {
					"forge.change": {
						available: true,
						mode: "adapter",
						invocation: "exec:/usr/bin/forge",
					},
				},
			}),
		).toThrow(/provider/);
		expect(() =>
			parseRuntimeManifest({
				version: 1,
				capabilities: {
					"review.publish": {
						available: true,
						mode: "adapter",
						invocation: "exec:/usr/bin/review",
					},
				},
			}),
		).toThrow(/provider/);
		const runtime = parseRuntimeManifest({
			version: 1,
			capabilities: {
				"forge.change": {
					available: true,
					mode: "adapter",
					invocation: "exec:/usr/bin/forge",
					provider: "sample-forge",
				},
				"review.publish": {
					available: true,
					mode: "adapter",
					invocation: "exec:/usr/bin/review",
					provider: "sample-forge",
				},
			},
		});
		expect(runtime.capabilities["forge.change"]?.provider).toBe("sample-forge");
		expect(runtime.capabilities["review.publish"]?.provider).toBe(
			"sample-forge",
		);
	});

	test("accepts optional observability.signals capability and requires provider identity when available", () => {
		expect(() =>
			parseRuntimeManifest({
				version: 1,
				capabilities: {
					"observability.signals": {
						available: true,
						mode: "adapter",
						invocation: "exec:/usr/bin/signals",
					},
				},
			}),
		).toThrow(/provider/);
		const runtime = parseRuntimeManifest({
			version: 1,
			capabilities: {
				"observability.signals": {
					available: true,
					mode: "adapter",
					invocation: "exec:/usr/bin/signals",
					provider: "sample-signals",
				},
			},
		});
		expect(runtime.capabilities["observability.signals"]?.provider).toBe(
			"sample-signals",
		);
		expect(missingCapability("observability.signals").remedy).toMatch(
			/observability\.signals/i,
		);
	});

	test("accepts optional stop.verify capability without requiring a remote provider", () => {
		const runtime = parseRuntimeManifest({
			version: 1,
			capabilities: {
				"stop.verify": {
					available: true,
					mode: "native",
					invocation: "scripts/stop-verify.ts",
				},
			},
		});
		expect(runtime.capabilities["stop.verify"]).toEqual({
			available: true,
			mode: "native",
			invocation: "scripts/stop-verify.ts",
		});
		expect(missingCapability("stop.verify").remedy).toMatch(/stop\.verify/i);
	});

	test("builds a complete fail-closed default", () => {
		const runtime = defaultRuntimeManifest();
		expect(Object.keys(runtime.capabilities).sort()).toEqual([
			"agent.dispatch",
			"forge.change",
			"model.inventory",
			"mutation.guard",
			"process.run",
			"review.publish",
			"tracker.item",
			"usage.read",
		]);
		expect(runtime.capabilities["process.run"]?.available).toBe(false);
		expect(runtime.capabilities["mutation.guard"]).toMatchObject({
			available: false,
			enforcement: "unenforced",
		});
	});

	test("enables only the installed subprocess runtime in the generic baseline", () => {
		const runtime = defaultRuntimeManifest(true);
		expect(runtime.capabilities["process.run"]).toEqual({
			available: true,
			mode: "native",
			invocation: "bun",
		});
		expect(runtime.capabilities["mutation.guard"]?.available).toBe(false);
	});

	test("overlays owned capabilities without weakening mutation enforcement", () => {
		const guarded = overlayRuntimeManifest(
			defaultRuntimeManifest(true),
			manifest({ "mutation.guard": mutation("enforced") }),
		);
		const withForge = overlayRuntimeManifest(
			guarded,
			manifest({
				"forge.change": {
					available: true,
					mode: "adapter",
					invocation: "gl-mr",
					provider: "sample-forge",
				},
			}),
		);
		expect(withForge.capabilities["forge.change"]?.available).toBe(true);
		expect(withForge.capabilities["mutation.guard"]?.enforcement).toBe(
			"enforced",
		);
	});
});

describe("capability lookup and missing-capability errors", () => {
	test("returns the advertised descriptor", () => {
		const runtime = manifest({
			"forge.change": {
				available: true,
				mode: "adapter",
				invocation: "forge.open-change",
				provider: "sample-forge",
			},
		});
		expect(lookupCapability(runtime, "forge.change")).toEqual({
			available: true,
			mode: "adapter",
			invocation: "forge.open-change",
			provider: "sample-forge",
		});
		expect(capabilityResult(runtime, "forge.change").ok).toBe(true);
	});

	test("names the missing capability and a configuration-oriented remedy", () => {
		const runtime = manifest({});
		const missing = missingCapability("tracker.item");
		expect(missing.capability).toBe("tracker.item");
		expect(missing.remedy).toMatch(/runtime manifest/i);
		expect(missing.remedy).toMatch(/adapter|local work/i);
		expect(capabilityResult(runtime, "tracker.item")).toEqual({
			capability: "tracker.item",
			ok: false,
			reason: missing.remedy,
		});
		expect(
			missingCapabilitiesForStage("draft", runtime).some(
				(item) => item.capability === "mutation.guard",
			),
		).toBe(true);
	});
});

describe("equivalent-host behavior", () => {
	test("two hosts with equivalent manifests select the same lifecycle behavior", () => {
		const alpha = manifest({
			"mutation.guard": mutation("enforced", "alpha.pre-mutation"),
			"model.inventory": {
				available: true,
				mode: "native",
				invocation: "alpha.models",
			},
		});
		const beta = manifest({
			"mutation.guard": {
				available: true,
				mode: "adapter",
				invocation: "beta.hooks.mutation",
				enforcement: "enforced",
			},
			"model.inventory": {
				available: true,
				mode: "adapter",
				invocation: "beta.models",
			},
		});
		expect(canStartStage({ stage: "execute", runtime: alpha })).toEqual(
			canStartStage({ stage: "execute", runtime: beta }),
		);
		expect(canStartStage({ stage: "review", runtime: alpha })).toEqual(
			canStartStage({ stage: "review", runtime: beta }),
		);
		expect(canStartStage({ stage: "execute", runtime: alpha }).allowed).toBe(
			true,
		);
	});
});

describe("mutation enforcement", () => {
	test("refuses a mutating stage when the guard is absent and still allows read-only stages", () => {
		const runtime = manifest({});
		const execute = canStartStage({ stage: "execute", runtime });
		expect(execute.allowed).toBe(false);
		expect(execute.reason).toMatch(/mutation|manifest/i);
		expect(canStartStage({ stage: "review", runtime }).allowed).toBe(true);
		expect(canStartStage({ stage: "status", runtime }).allowed).toBe(true);
	});

	test("refuses a mutating stage when the advertised guard is not enforceable", () => {
		const unenforced = manifest({ "mutation.guard": mutation("unenforced") });
		const unknown = manifest({ "mutation.guard": mutation("unknown") });
		expect(canStartStage({ stage: "draft", runtime: unenforced }).allowed).toBe(
			false,
		);
		expect(canStartStage({ stage: "execute", runtime: unknown }).allowed).toBe(
			false,
		);
		expect(
			canStartStage({ stage: "review", runtime: unenforced }).allowed,
		).toBe(true);
	});

	test("allows a mutating stage only when the guard is enforceable", () => {
		const runtime = manifest({ "mutation.guard": mutation("enforced") });
		expect(canStartStage({ stage: "execute", runtime }).allowed).toBe(true);
		expect(canStartStage({ stage: "draft", runtime }).allowed).toBe(true);
		expect(canStartStage({ stage: "not-a-stage", runtime }).allowed).toBe(
			false,
		);
	});

	test("auto also requires isolated agent dispatch", () => {
		const guarded = manifest({ "mutation.guard": mutation("enforced") });
		expect(canStartStage({ stage: "auto", runtime: guarded })).toMatchObject({
			allowed: false,
		});
		const isolated = manifest({
			"mutation.guard": mutation("enforced"),
			"agent.dispatch": {
				available: true,
				mode: "native",
				invocation: "agent.dispatch.isolated-cwd-env",
			},
		});
		expect(canStartStage({ stage: "auto", runtime: isolated })).toEqual({
			allowed: true,
		});
	});
});

describe("advertised model resolution", () => {
	test("resolves the first live catalogue candidate the runtime advertises", async () => {
		const catalogue = await loadModelCatalogue();
		const runtime = manifest({
			"model.inventory": {
				available: true,
				mode: "native",
				invocation: "runtime.models",
				models: ["claude-sonnet-5-5-medium", "muse-wonder-1.0-high"],
			},
		});
		const inventory = {
			version: 1 as const,
			recordedAt: "2026-10-16T12:00:00.000Z",
			models: advertisedModels(runtime),
		};
		expect(resolveAvailableModel(catalogue, "frontier", inventory)).toEqual({
			tier: "frontier",
			model: "muse-wonder-1.0-high",
			availability: "live",
		});
	});

	test("stops rather than inventing an identifier when the required tier is missing", async () => {
		const catalogue = await loadModelCatalogue();
		const inventory = {
			version: 1 as const,
			recordedAt: "2026-10-16T12:00:00.000Z",
			models: ["unrelated-fast-model"],
		};
		expect(() =>
			resolveAvailableModel(catalogue, "frontier", inventory),
		).toThrow(/no live frontier model/i);
		expect(() =>
			resolveAvailableModel(catalogue, "frontier", inventory),
		).not.toThrow(/cursor|claudeCode/i);
	});
});

describe("runtime manifest adapter identity", () => {
	const caps = defaultRuntimeManifest().capabilities;

	test("accepts valid adapter ids", () => {
		for (const adapter of ["cursor", "claude-code"]) {
			expect(
				parseRuntimeManifest({ version: 1, capabilities: caps, adapter })
					.adapter,
			).toBe(adapter);
		}
	});

	test("rejects invalid adapter ids", () => {
		for (const adapter of ["", "Cursor", "my host", "../evil", "-lead", 3]) {
			expect(() =>
				parseRuntimeManifest({ version: 1, capabilities: caps, adapter }),
			).toThrow(/adapter/);
		}
	});

	test("older manifests without adapter still parse and omit it", () => {
		const parsed = parseRuntimeManifest({ version: 1, capabilities: caps });
		expect(parsed.adapter).toBeUndefined();
		expect("adapter" in defaultRuntimeManifest()).toBe(false);
	});

	test("overlay carries the adapter and keeps the base adapter when absent", () => {
		const base = defaultRuntimeManifest();
		const withAdapter = overlayRuntimeManifest(
			base,
			parseRuntimeManifest({
				version: 1,
				capabilities: caps,
				adapter: "cursor",
			}),
		);
		expect(withAdapter.adapter).toBe("cursor");
		expect(overlayRuntimeManifest(withAdapter, base).adapter).toBe("cursor");
		expect("adapter" in overlayRuntimeManifest(base, base)).toBe(false);
		expect(overlayRuntimeManifest(withAdapter, withAdapter).adapter).toBe(
			"cursor",
		);
	});

	test("overlay rejects a conflicting adapter", () => {
		const cursor = parseRuntimeManifest({
			version: 1,
			capabilities: caps,
			adapter: "cursor",
		});
		const claude = parseRuntimeManifest({
			version: 1,
			capabilities: caps,
			adapter: "claude-code",
		});
		expect(() => overlayRuntimeManifest(cursor, claude)).toThrow(
			/conflicting runtime adapters: base 'cursor' and overlay 'claude-code'/,
		);
		expect(() => overlayRuntimeManifest(claude, cursor)).toThrow(/adapter/);
	});
});

describe("host profile classification", () => {
	test("a manifest without an enforced guard is read-only", () => {
		expect(
			hostProfile(manifest({ "mutation.guard": mutation("unenforced") })),
		).toBe("read-only");
		expect(
			hostProfile(manifest({ "mutation.guard": mutation("unknown") })),
		).toBe("read-only");
		expect(hostProfile(manifest({}))).toBe("read-only");
		expect(hostProfile(defaultRuntimeManifest(true))).toBe("read-only");
	});

	test("a declared read-only profile wins over an enforced guard", () => {
		const declared = parseRuntimeManifest({
			version: 1,
			profile: "read-only",
			capabilities: { "mutation.guard": mutation("enforced") },
		});
		expect(declared.profile).toBe("read-only");
		expect(hostProfile(declared)).toBe("read-only");
	});

	test("an enforced guard without a declaration is full-lifecycle", () => {
		expect(
			hostProfile(manifest({ "mutation.guard": mutation("enforced") })),
		).toBe("full-lifecycle");
	});

	test("an unsupported profile declaration is rejected", () => {
		for (const profile of ["full-lifecycle", "admin", "", 1]) {
			expect(() =>
				parseRuntimeManifest({ version: 1, profile, capabilities: {} }),
			).toThrow();
		}
	});

	test("an overlay keeps a declared profile from either side", () => {
		const base = parseRuntimeManifest({
			version: 1,
			profile: "read-only",
			capabilities: { "mutation.guard": mutation("enforced") },
		});
		const plain = manifest({ "mutation.guard": mutation("enforced") });
		expect(overlayRuntimeManifest(base, plain).profile).toBe("read-only");
		expect(overlayRuntimeManifest(plain, base).profile).toBe("read-only");
		expect(overlayRuntimeManifest(plain, plain).profile).toBeUndefined();
	});
});
