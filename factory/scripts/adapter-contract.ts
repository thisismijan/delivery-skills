import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import {
	HOST_ID_PATTERN,
	WORKER_DISPATCH_MODES,
	type WorkerDispatchMode,
} from "./runtime-manifest";

export const ADAPTER_CAPABILITY_IDS = [
	"process.run",
	"agent.dispatch",
	"model.inventory",
	"forge.change",
	"tracker.item",
	"review.publish",
	"mutation.guard",
	"usage.read",
] as const;

export const OPTIONAL_ADAPTER_CAPABILITY_IDS = [
	"worker.dispatch",
	"stop.verify",
] as const;

export type AdapterCapabilityId =
	| (typeof ADAPTER_CAPABILITY_IDS)[number]
	| (typeof OPTIONAL_ADAPTER_CAPABILITY_IDS)[number];

const CAPABILITY_ID_SET = new Set<string>([
	...ADAPTER_CAPABILITY_IDS,
	...OPTIONAL_ADAPTER_CAPABILITY_IDS,
]);
const MODES = new Set(["native", "provider", "unenforced", "unavailable"]);

export interface AdapterCapability {
	id: AdapterCapabilityId;
	available: boolean;
	mode: string;
	invocation?: string;
	provider?: string;
	dispatch?: WorkerDispatchMode;
	reconciliation?: { adapter: string };
}

export interface AdapterManifest {
	name: string;
	version: number;
	capabilities: AdapterCapability[];
}

export interface GeneratedRuntimeManifest {
	version: 1;
	adapter: string;
	capabilities: Record<
		string,
		{
			available: boolean;
			mode: "native" | "adapter" | "unavailable";
			invocation?: string;
			provider?: string;
			enforcement?: "enforced" | "unenforced";
			dispatch?: WorkerDispatchMode;
			reconciliation?: { adapter: string };
		}
	>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateWorkerDispatch(
	entry: Record<string, unknown>,
	index: number,
	errors: string[],
): void {
	const at = `capabilities[${index}]`;
	const hasDispatch = entry.dispatch !== undefined;
	const hasReconciliation = entry.reconciliation !== undefined;
	if (entry.id !== "worker.dispatch") {
		if (hasDispatch) {
			errors.push(`${at}.dispatch is only valid on worker.dispatch`);
		}
		if (hasReconciliation) {
			errors.push(`${at}.reconciliation is only valid on worker.dispatch`);
		}
		return;
	}
	if (entry.available !== true) {
		if (hasDispatch) {
			errors.push(`${at}.dispatch needs an available worker.dispatch`);
		}
		if (hasReconciliation) {
			errors.push(`${at}.reconciliation needs an available worker.dispatch`);
		}
		return;
	}
	if (entry.mode !== "native" && entry.mode !== "provider") {
		errors.push(`${at}.mode must be native or provider for worker.dispatch`);
	}
	if (
		typeof entry.dispatch !== "string" ||
		!(WORKER_DISPATCH_MODES as readonly string[]).includes(entry.dispatch)
	) {
		errors.push(
			`${at}.dispatch must be one of ${WORKER_DISPATCH_MODES.join(", ")}`,
		);
	}
	if (!hasReconciliation) return;
	if (entry.dispatch !== "remote-worker") {
		errors.push(`${at}.reconciliation is only valid on remote-worker dispatch`);
	}
	const reconciliation = entry.reconciliation;
	if (
		!isRecord(reconciliation) ||
		Object.keys(reconciliation).some((key) => key !== "adapter") ||
		typeof reconciliation.adapter !== "string" ||
		!HOST_ID_PATTERN.test(reconciliation.adapter)
	) {
		errors.push(`${at}.reconciliation must be { adapter: <valid host id> }`);
	}
}

export function validateAdapterManifest(
	raw: unknown,
	dirName: string,
): string[] {
	const errors: string[] = [];
	if (!isRecord(raw)) {
		return ["manifest must be an object"];
	}
	if (typeof raw.name !== "string" || !HOST_ID_PATTERN.test(raw.name)) {
		errors.push("name is not a valid adapter id");
	}
	if (raw.name !== dirName) {
		errors.push(`name must match directory '${dirName}'`);
	}
	if (raw.version !== 1) {
		errors.push("version must be 1");
	}
	if (!Array.isArray(raw.capabilities)) {
		errors.push("capabilities must be an array");
		return errors;
	}
	const seen = new Set<string>();
	for (const [index, entry] of raw.capabilities.entries()) {
		if (!isRecord(entry)) {
			errors.push(`capabilities[${index}] must be an object`);
			continue;
		}
		if (typeof entry.id !== "string" || !CAPABILITY_ID_SET.has(entry.id)) {
			errors.push(`capabilities[${index}].id is not a portable capability`);
		} else if (seen.has(entry.id)) {
			errors.push(`capability '${entry.id}' is duplicated`);
		} else {
			seen.add(entry.id);
		}
		if (typeof entry.available !== "boolean") {
			errors.push(`capabilities[${index}].available must be boolean`);
		}
		if (typeof entry.mode !== "string" || !MODES.has(entry.mode)) {
			errors.push(`capabilities[${index}].mode is not a known mode`);
		}
		if (
			entry.invocation !== undefined &&
			typeof entry.invocation !== "string"
		) {
			errors.push(`capabilities[${index}].invocation must be a string`);
		}
		if (
			entry.provider !== undefined &&
			(typeof entry.provider !== "string" ||
				!HOST_ID_PATTERN.test(entry.provider))
		) {
			errors.push(`capabilities[${index}].provider is not a valid provider id`);
		}
		validateWorkerDispatch(entry, index, errors);
		if (
			(entry.id === "tracker.item" ||
				entry.id === "forge.change" ||
				entry.id === "review.publish") &&
			entry.available === true &&
			entry.provider === undefined
		) {
			const kind =
				entry.id === "tracker.item"
					? "work-item"
					: entry.id === "review.publish"
						? "review-publication"
						: "forge";
			errors.push(
				`capabilities[${index}].provider is required for an available ${kind} capability`,
			);
		}
	}
	for (const id of ADAPTER_CAPABILITY_IDS) {
		if (!seen.has(id)) {
			errors.push(`missing capability '${id}'`);
		}
	}
	return errors;
}

export function adapterRuntimeManifest(
	raw: unknown,
	dirName: string,
	options: { mutationGuardVerified?: boolean } = {},
): GeneratedRuntimeManifest {
	const errors = validateAdapterManifest(raw, dirName);
	if (errors.length > 0) throw new Error(errors.join("; "));
	const manifest = raw as AdapterManifest;
	const capabilities: GeneratedRuntimeManifest["capabilities"] = {};
	for (const capability of manifest.capabilities) {
		const available = capability.available;
		const mode =
			!available || capability.mode === "unavailable"
				? "unavailable"
				: capability.mode === "provider"
					? "adapter"
					: "native";
		capabilities[capability.id] = {
			available,
			mode,
			...(available
				? {
						invocation:
							capability.invocation ??
							`adapter:${manifest.name}:${capability.id}`,
						...(capability.provider ? { provider: capability.provider } : {}),
					}
				: {}),
			...(available && capability.dispatch !== undefined
				? { dispatch: capability.dispatch }
				: {}),
			...(available && capability.reconciliation !== undefined
				? { reconciliation: { adapter: capability.reconciliation.adapter } }
				: {}),
			...(capability.id === "mutation.guard"
				? {
						enforcement:
							available &&
							capability.mode !== "unenforced" &&
							options.mutationGuardVerified
								? ("enforced" as const)
								: ("unenforced" as const),
					}
				: {}),
		};
	}
	return { version: 1, adapter: manifest.name, capabilities };
}

if (import.meta.main) {
	const command = process.argv[2];
	const path = process.argv[3];
	if (command !== "runtime" || !path) {
		console.error("usage: adapter-contract.ts runtime <adapter.json>");
		process.exit(2);
	}
	const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
	const evidencePath = process.argv[4];
	const runtime = adapterRuntimeManifest(raw, basename(dirname(path)), {
		mutationGuardVerified:
			evidencePath !== undefined &&
			readFileSync(evidencePath, "utf8").trim() === "verified",
	});
	process.stdout.write(`${JSON.stringify(runtime, null, 2)}\n`);
}
