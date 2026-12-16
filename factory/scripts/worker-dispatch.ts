import { realpathSync } from "node:fs";
import {
	type RuntimeManifest,
	capabilitySatisfied,
	defaultRuntimeManifestPath,
	loadRuntimeManifest,
	lookupCapability,
	missingCapability,
} from "./runtime-manifest";
import { type SandboxCheck, checkSandbox } from "./sandbox-run";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const WORKER_DISPATCH_CHECK_INVOCATION = "scripts/worker-dispatch.ts check <repoRoot> [<runtime-manifest.json>]";

// An adapter is verified only when it ships in this pack with its own tests.
// A manifest, an overlay, or an adapter file can name one and never verify it.
export const VERIFIED_RECONCILIATION_ADAPTERS: ReadonlySet<string> = new Set();

export const REMOTE_UNVERIFIED_MESSAGE =
	"remote-worker dispatch has no verified remote reconciliation adapter; the fan-out stops and does not fall back to serial or local execution";
export const NO_DISPATCH_MESSAGE =
	"no worker dispatch capability: the manifest advertises neither worker.dispatch nor agent.dispatch";

export type WorkerDispatchMode =
	| "container-sandbox"
	| "local-worktree"
	| "remote-worker";

export type WorkerDispatchDecision =
	| {
			ok: true;
			mode: WorkerDispatchMode;
			hostDispatch: boolean;
			invocation?: string;
			adapter?: string;
			reasons: string[];
	  }
	| {
			ok: false;
			kind: "capability" | "sandbox";
			mode?: "remote-worker";
			reasons: string[];
			remedy: string;
	  };

export function resolveWorkerDispatch(input: {
	runtime: RuntimeManifest;
	sandbox: SandboxCheck;
	verifiedAdapters?: ReadonlySet<string>;
}): WorkerDispatchDecision {
	const { runtime, sandbox } = input;
	const verified = input.verifiedAdapters ?? VERIFIED_RECONCILIATION_ADAPTERS;
	const declared = lookupCapability(runtime, "worker.dispatch");
	const advertised = declared?.available === true ? declared : undefined;

	if (advertised?.dispatch === "remote-worker") {
		const adapter = advertised.reconciliation?.adapter;
		if (adapter !== undefined && verified.has(adapter)) {
			return {
				ok: true,
				mode: "remote-worker",
				hostDispatch: false,
				invocation: advertised.invocation,
				adapter,
				reasons: [
					`Workers run remotely and adapter ${adapter} reconciles their journals.`,
				],
			};
		}
		return {
			ok: false,
			kind: "capability",
			mode: "remote-worker",
			reasons: [
				adapter === undefined
					? REMOTE_UNVERIFIED_MESSAGE
					: `${REMOTE_UNVERIFIED_MESSAGE}; adapter ${adapter} is unverified`,
			],
			remedy:
				"Advertise worker.dispatch with dispatch local-worktree, or use a reconciliation adapter that ships with this pack and is verified.",
		};
	}

	if (sandbox.state === "unusable") {
		return {
			ok: false,
			kind: "sandbox",
			reasons: sandbox.reasons,
			remedy:
				"Fix the confirmed sandbox (engine and image), or remove .delivery/sandbox.json; a confirmed sandbox never falls back to plain worktrees.",
		};
	}
	if (sandbox.state === "ready") {
		return {
			ok: true,
			mode: "container-sandbox",
			hostDispatch: false,
			reasons: sandbox.reasons,
		};
	}
	if (advertised?.dispatch === "local-worktree") {
		return {
			ok: true,
			mode: "local-worktree",
			hostDispatch: true,
			invocation: advertised.invocation,
			reasons: [
				"The host starts workers in worktrees on this machine; no container sandbox is needed.",
			],
		};
	}
	if (capabilitySatisfied(runtime, "agent.dispatch")) {
		return {
			ok: true,
			mode: "local-worktree",
			hostDispatch: false,
			invocation: lookupCapability(runtime, "agent.dispatch")?.invocation,
			reasons: sandbox.reasons,
		};
	}
	return {
		ok: false,
		kind: "capability",
		reasons: [NO_DISPATCH_MESSAGE],
		remedy: `${missingCapability("worker.dispatch").remedy} ${missingCapability("agent.dispatch").remedy}`,
	};
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const [command, repoRoot, manifestPath] = args;
	if (command !== "check" || !repoRoot || args.length > 3) {
		console.error(`usage: ${WORKER_DISPATCH_CHECK_INVOCATION}`);
		process.exit(2);
	}
	try {
		const root = realpathSync(repoRoot);
		const runtime = await loadRuntimeManifest(
			manifestPath ?? defaultRuntimeManifestPath(),
		);
		const declared = lookupCapability(runtime, "worker.dispatch");
		const remote =
			declared?.available === true && declared.dispatch === "remote-worker";
		const decision = resolveWorkerDispatch({
			runtime,
			sandbox: remote
				? { state: "not-configured", reasons: [] }
				: checkSandbox(root),
		});
		console.log(JSON.stringify(decision, null, 2));
		process.exit(decision.ok ? 0 : decision.kind === "capability" ? 3 : 1);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
