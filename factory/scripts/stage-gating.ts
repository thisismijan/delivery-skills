import {
	type HostProfile,
	MUTATING_STAGES,
	READ_ONLY_STAGES,
	type RuntimeManifest,
	capabilityResult,
	hostProfile,
	loadRuntimeManifest,
	requiredCapabilitiesForStage,
} from "./runtime-manifest";
import { SAFE_PATH_SEGMENT } from "./task-profile";

export { MUTATING_STAGES, READ_ONLY_STAGES } from "./runtime-manifest";

export interface HandoffBrief {
	stage: string;
	resumeCommand: string;
	brief: string;
}

export interface StageStartResult {
	allowed: boolean;
	reason?: string;
	profile?: HostProfile;
	handoff?: HandoffBrief;
}

interface ResumeShape {
	verb: string;
	// Absent: the entry takes no argument. Otherwise it takes exactly one,
	// matching the entry table in the conductor skill, unless `variadic`.
	argument?: { pattern: RegExp; placeholder: string };
	variadic?: boolean;
}

const KEY_OR_ID = {
	pattern: SAFE_PATH_SEGMENT,
	placeholder: "<work-item-key>",
};

const RESUME_SHAPES: Record<string, ResumeShape> = {
	init: { verb: "init" },
	draft: { verb: "draft", argument: KEY_OR_ID },
	execute: { verb: "execute", argument: KEY_OR_ID },
	quick: { verb: "quick", variadic: true },
	"address-comments": { verb: "address", argument: KEY_OR_ID },
	archive: {
		verb: "archive",
		argument: { pattern: /^[A-Za-z0-9-]+$/, placeholder: "<change-name>" },
	},
	"improve-apply": {
		verb: "improve apply",
		argument: {
			pattern: /^[a-z0-9][a-z0-9-]+$/,
			placeholder: "<candidate-id>",
		},
	},
	"improve-rollback": {
		verb: "improve rollback",
		argument: {
			pattern: /^[a-z0-9][a-z0-9-]+$/,
			placeholder: "<version>",
		},
	},
	auto: { verb: "auto", variadic: true },
	// Landing only happens inside an auto run, so that is the command to resume.
	land: { verb: "auto", variadic: true },
};

export function resumeCommand(stage: string, args: readonly string[]): string {
	const shape = RESUME_SHAPES[stage] ?? { verb: stage, variadic: true };
	if (shape.variadic) {
		for (const arg of args) {
			if (!SAFE_PATH_SEGMENT.test(arg)) {
				throw new Error(`unsafe resume argument '${arg}'`);
			}
		}
		return ["/delivery", shape.verb, ...args].join(" ");
	}
	if (!shape.argument) {
		if (args.length > 0) {
			throw new Error(`stage '${stage}' takes no resume argument`);
		}
		return `/delivery ${shape.verb}`;
	}
	if (args.length > 1) {
		throw new Error(`stage '${stage}' takes one resume argument`);
	}
	const [arg] = args;
	if (arg === undefined) {
		return `/delivery ${shape.verb} ${shape.argument.placeholder}`;
	}
	if (!shape.argument.pattern.test(arg)) {
		throw new Error(`unsafe resume argument '${arg}'`);
	}
	return `/delivery ${shape.verb} ${arg}`;
}

export function handoffBrief(
	stage: string,
	args: readonly string[],
): HandoffBrief {
	const command = resumeCommand(stage, args);
	const placeholder = /<[a-z-]+>/.exec(command)?.[0];
	const brief = [
		`Handoff brief: stage '${stage}' needs a full-lifecycle host`,
		`This host runs the read-only profile, so it cannot start '${stage}', which changes files, branches, or change requests.`,
		"Paste this on a host that can build:",
		`  ${command}`,
		...(placeholder
			? [`Replace ${placeholder} with the value for this stage first.`]
			: []),
		"Before you run it there, confirm that host reports the full-lifecycle profile:",
		'  bun "$FACTORY_ROOT/scripts/doctor.ts"',
		`Stages that still run on this host: ${[...READ_ONLY_STAGES].join(", ")}.`,
	].join("\n");
	return { stage, resumeCommand: command, brief };
}

function safeHandoffBrief(
	stage: string,
	args: readonly string[],
): HandoffBrief {
	try {
		return handoffBrief(stage, args);
	} catch {
		return handoffBrief(stage, []);
	}
}

export function canStartStage(input: {
	stage: string;
	runtime: RuntimeManifest;
	args?: readonly string[];
}): StageStartResult {
	if (READ_ONLY_STAGES.has(input.stage)) {
		return { allowed: true };
	}
	if (!MUTATING_STAGES.has(input.stage)) {
		return { allowed: false, reason: `Unknown stage '${input.stage}'.` };
	}
	const profile = hostProfile(input.runtime);
	const refuse = (reason: string | undefined): StageStartResult =>
		profile === "read-only"
			? {
					allowed: false,
					reason,
					profile,
					handoff: safeHandoffBrief(input.stage, input.args ?? []),
				}
			: { allowed: false, reason };
	if (input.runtime.profile === "read-only") {
		return refuse(
			`This host is configured for the read-only profile, so mutating stage '${input.stage}' must run on a full-lifecycle host.`,
		);
	}
	for (const capability of requiredCapabilitiesForStage(input.stage)) {
		const result = capabilityResult(input.runtime, capability);
		if (!result.ok) {
			return refuse(result.reason);
		}
	}
	return { allowed: true };
}

if (import.meta.main) {
	const [stage, manifestPath, ...resumeArgs] = process.argv.slice(2);
	const usage =
		"usage: stage-gating.ts <stage> <runtime-manifest.json> [resume-arg...]";
	if (!stage || !manifestPath) {
		console.error(usage);
		process.exit(2);
	}
	const runtime = await loadRuntimeManifest(manifestPath);
	const result = canStartStage({ stage, runtime, args: resumeArgs });
	console.log(
		JSON.stringify({ allowed: result.allowed, reason: result.reason }),
	);
	if (result.handoff) console.error(result.handoff.brief);
	process.exit(result.allowed ? 0 : 1);
}
