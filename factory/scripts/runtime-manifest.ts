import { join } from "node:path";
import { z } from "zod";

export const RUNTIME_MANIFEST_VERSION = 1 as const;

export const CAPABILITY_IDS = [
	"process.run",
	"agent.dispatch",
	"model.inventory",
	"forge.change",
	"tracker.item",
	"review.publish",
	"mutation.guard",
	"usage.read",
] as const;
export const OPTIONAL_CAPABILITY_IDS = [
	"worker.dispatch",
	"observability.signals",
	"stop.verify",
] as const;
export type CapabilityId =
	| (typeof CAPABILITY_IDS)[number]
	| (typeof OPTIONAL_CAPABILITY_IDS)[number];

export const CapabilityId = z.enum([
	...CAPABILITY_IDS,
	...OPTIONAL_CAPABILITY_IDS,
]);

export const CapabilityMode = z.enum(["native", "adapter", "unavailable"]);
export type CapabilityMode = z.infer<typeof CapabilityMode>;

export const MutationEnforcement = z.enum([
	"enforced",
	"unenforced",
	"unknown",
]);
export type MutationEnforcement = z.infer<typeof MutationEnforcement>;

export const WORKER_DISPATCH_MODES = [
	"local-worktree",
	"remote-worker",
] as const;
export type WorkerDispatchMode = (typeof WORKER_DISPATCH_MODES)[number];

export const HOST_PROFILES = ["read-only", "full-lifecycle"] as const;
export type HostProfile = (typeof HOST_PROFILES)[number];

export const HOST_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
export const HostId = z.string().regex(HOST_ID_PATTERN);

export const WorkerReconciliation = z.object({ adapter: HostId }).strict();
export type WorkerReconciliation = z.infer<typeof WorkerReconciliation>;

export const CapabilityDescriptor = z
	.object({
		available: z.boolean(),
		mode: CapabilityMode,
		invocation: z.string().min(1).optional(),
		provider: HostId.optional(),
		enforcement: MutationEnforcement.optional(),
		models: z.array(z.string().min(1)).optional(),
		dispatch: z.enum(WORKER_DISPATCH_MODES).optional(),
		reconciliation: WorkerReconciliation.optional(),
	})
	.strict()
	.superRefine((descriptor, ctx) => {
		if (
			descriptor.available &&
			(descriptor.invocation?.trim().length ?? 0) === 0
		) {
			ctx.addIssue({
				code: "custom",
				path: ["invocation"],
				message: "an available capability needs an invocation reference",
			});
		}
	});
export type CapabilityDescriptor = z.infer<typeof CapabilityDescriptor>;

export const RuntimeManifest = z
	.object({
		version: z.literal(RUNTIME_MANIFEST_VERSION),
		adapter: HostId.optional(),
		// Only a downgrade can be declared: a host reaches full-lifecycle by a
		// verified mutation guard and by nothing else.
		profile: z.literal("read-only").optional(),
		capabilities: z.record(CapabilityId, CapabilityDescriptor),
	})
	.strict()
	.superRefine((manifest, ctx) => {
		const remoteIdentity: Array<{
			id: CapabilityId;
			message: string;
		}> = [
			{
				id: "tracker.item",
				message: "an available remote work-item capability needs a provider id",
			},
			{
				id: "forge.change",
				message: "an available forge capability needs a provider id",
			},
			{
				id: "review.publish",
				message:
					"an available review-publication capability needs a provider id",
			},
			{
				id: "observability.signals",
				message: "an available observability capability needs a provider id",
			},
		];
		for (const { id, message } of remoteIdentity) {
			const descriptor = manifest.capabilities[id];
			if (descriptor?.available && !descriptor.provider) {
				ctx.addIssue({
					code: "custom",
					path: ["capabilities", id, "provider"],
					message,
				});
			}
		}
		for (const [id, descriptor] of Object.entries(manifest.capabilities)) {
			const issue = (field: string, message: string) =>
				ctx.addIssue({
					code: "custom",
					path: ["capabilities", id, field],
					message,
				});
			if (id !== "worker.dispatch") {
				if (descriptor.dispatch !== undefined) {
					issue("dispatch", "only worker.dispatch may declare a dispatch mode");
				}
				if (descriptor.reconciliation !== undefined) {
					issue(
						"reconciliation",
						"only worker.dispatch may declare a reconciliation adapter",
					);
				}
				continue;
			}
			if (!descriptor.available) {
				if (descriptor.dispatch !== undefined) {
					issue(
						"dispatch",
						"an unavailable worker.dispatch cannot declare a dispatch mode",
					);
				}
				if (descriptor.reconciliation !== undefined) {
					issue(
						"reconciliation",
						"an unavailable worker.dispatch cannot declare a reconciliation adapter",
					);
				}
				continue;
			}
			if (descriptor.dispatch === undefined) {
				issue("dispatch", "an available worker.dispatch needs a dispatch mode");
			}
			if (
				descriptor.reconciliation !== undefined &&
				descriptor.dispatch !== "remote-worker"
			) {
				issue(
					"reconciliation",
					"only a remote-worker dispatch may name a reconciliation adapter",
				);
			}
		}
	});
export type RuntimeManifest = z.infer<typeof RuntimeManifest>;

export function defaultRuntimeManifest(
	processAvailable = false,
): RuntimeManifest {
	const capabilities = Object.fromEntries(
		CAPABILITY_IDS.map((id) => [
			id,
			id === "process.run" && processAvailable
				? {
						available: true,
						mode: "native" as const,
						invocation: "bun",
					}
				: {
						available: false,
						mode: "unavailable" as const,
						...(id === "mutation.guard"
							? { enforcement: "unenforced" as const }
							: {}),
					},
		]),
	);
	return RuntimeManifest.parse({
		version: RUNTIME_MANIFEST_VERSION,
		capabilities,
	});
}

export function overlayRuntimeManifest(
	base: RuntimeManifest,
	overlay: RuntimeManifest,
): RuntimeManifest {
	if (
		base.adapter !== undefined &&
		overlay.adapter !== undefined &&
		base.adapter !== overlay.adapter
	) {
		throw new Error(
			`conflicting runtime adapters: base '${base.adapter}' and overlay '${overlay.adapter}'`,
		);
	}
	const adapter = overlay.adapter ?? base.adapter;
	const profile = overlay.profile ?? base.profile;
	return RuntimeManifest.parse({
		version: RUNTIME_MANIFEST_VERSION,
		...(adapter !== undefined ? { adapter } : {}),
		...(profile !== undefined ? { profile } : {}),
		capabilities: {
			...base.capabilities,
			...overlay.capabilities,
		},
	});
}

export interface NormalizedCapabilityResult {
	capability: CapabilityId;
	ok: boolean;
	reason?: string;
	invocation?: string;
}

export interface MissingCapability {
	capability: CapabilityId;
	remedy: string;
}

export const MUTATING_STAGES = new Set([
	"init",
	"draft",
	"execute",
	"quick",
	"hillclimb",
	"address-comments",
	"land",
	"archive",
	"improve-apply",
	"improve-rollback",
	"auto",
]);

export const READ_ONLY_STAGES = new Set([
	"discover",
	"triage",
	"groom",
	"debug",
	"research",
	"review",
	"ship",
	"verify",
	"retro",
	"improve",
	"status",
	"monitor",
	"help",
]);

const MISSING_REMEDIES: Record<CapabilityId, string> = {
	"process.run":
		"Configure a runtime that can run subprocesses, then advertise process.run in the runtime manifest.",
	"agent.dispatch":
		"Configure a runtime that can dispatch subagents, then advertise agent.dispatch in the runtime manifest.",
	"model.inventory":
		"Record the models this runtime advertises, then advertise model.inventory in the runtime manifest.",
	"forge.change":
		"Install a forge adapter, record session integration tools, or keep work local, then advertise forge.change in the runtime manifest if merge-request operations are required.",
	"tracker.item":
		"Install a tracker adapter, record session integration tools, or use local work items, then advertise tracker.item in the runtime manifest if issue operations are required.",
	"review.publish":
		"Install a review adapter or record session integration tools, then advertise review.publish in the runtime manifest if published review notes are required.",
	"mutation.guard":
		"Configure an enforceable mutation boundary, then advertise mutation.guard with enforced mode in the runtime manifest.",
	"usage.read":
		"Configure a host that can report its session usage, then advertise usage.read in the runtime manifest; until then spend is recorded as a labelled dispatch estimate.",
	"worker.dispatch":
		"Declare how parallel workers are placed with worker.dispatch in the host's adapter file (dispatch local-worktree, or remote-worker with a verified reconciliation adapter), or advertise agent.dispatch for plain worktree workers.",
	"observability.signals":
		"Install an observability provider or record session integration tools, then advertise observability.signals in the runtime manifest if automated telemetry baselines and checks are required.",
	"stop.verify":
		"Wire the host adapter's stop hook to scripts/stop-verify.ts and advertise stop.verify in the runtime manifest so autonomous workers verify fast repository checks before stopping.",
};

export function parseRuntimeManifest(input: unknown): RuntimeManifest {
	return RuntimeManifest.parse(input);
}

export async function loadRuntimeManifest(
	path: string,
): Promise<RuntimeManifest> {
	return parseRuntimeManifest(await Bun.file(path).json());
}

export function defaultRuntimeManifestPath(
	env: Record<string, string | undefined> = process.env,
	scriptDir = import.meta.dir,
): string {
	const factoryRoot =
		env.FACTORY_ROOT?.trim() ||
		env.DELIVERY_FACTORY_ROOT?.trim() ||
		join(scriptDir, "..");
	return join(factoryRoot, "runtime-manifest.json");
}

export function lookupCapability(
	runtime: RuntimeManifest,
	id: CapabilityId,
): CapabilityDescriptor | undefined {
	return runtime.capabilities[id];
}

export function hostProfile(runtime: RuntimeManifest): HostProfile {
	if (runtime.profile === "read-only") return "read-only";
	return capabilitySatisfied(runtime, "mutation.guard")
		? "full-lifecycle"
		: "read-only";
}

export function missingCapability(id: CapabilityId): MissingCapability {
	return { capability: id, remedy: MISSING_REMEDIES[id] };
}

export function capabilitySatisfied(
	runtime: RuntimeManifest,
	id: CapabilityId,
): boolean {
	const descriptor = lookupCapability(runtime, id);
	if (!descriptor?.available) return false;
	if (id === "mutation.guard") return descriptor.enforcement === "enforced";
	return true;
}

export function capabilityResult(
	runtime: RuntimeManifest,
	id: CapabilityId,
): NormalizedCapabilityResult {
	const descriptor = lookupCapability(runtime, id);
	if (!capabilitySatisfied(runtime, id)) {
		return {
			capability: id,
			ok: false,
			reason: missingCapability(id).remedy,
			invocation: descriptor?.invocation,
		};
	}
	return {
		capability: id,
		ok: true,
		invocation: descriptor?.invocation,
	};
}

export function requiredCapabilitiesForStage(stage: string): CapabilityId[] {
	if (stage === "auto") return ["mutation.guard", "agent.dispatch"];
	if (MUTATING_STAGES.has(stage)) return ["mutation.guard"];
	return [];
}

export function missingCapabilitiesForStage(
	stage: string,
	runtime: RuntimeManifest,
): MissingCapability[] {
	return requiredCapabilitiesForStage(stage)
		.filter((id) => !capabilitySatisfied(runtime, id))
		.map(missingCapability);
}

export function advertisedModels(
	runtime: RuntimeManifest,
	inventory?: { models: string[] },
): string[] {
	if (inventory?.models) return [...inventory.models];
	const descriptor = lookupCapability(runtime, "model.inventory");
	if (!descriptor?.available) return [];
	return [...(descriptor.models ?? [])];
}

if (import.meta.main) {
	const [command, ...args] = process.argv.slice(2);
	if (command === "default") {
		const processAvailable = args.includes("--process");
		process.stdout.write(
			`${JSON.stringify(defaultRuntimeManifest(processAvailable), null, 2)}\n`,
		);
	} else if (command === "overlay" && args[0] && args[1]) {
		const base = await loadRuntimeManifest(args[0]);
		const overlay = await loadRuntimeManifest(args[1]);
		process.stdout.write(
			`${JSON.stringify(overlayRuntimeManifest(base, overlay), null, 2)}\n`,
		);
	} else {
		console.error(
			"usage: runtime-manifest.ts default [--process] | overlay <base.json> <overlay.json>",
		);
		process.exit(2);
	}
}
