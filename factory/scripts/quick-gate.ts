import { resolve } from "node:path";
import { type DiffScan, type Surface, gitDiff, scanDiff } from "./diff-scan";
import {
	CONTAINED_MAX_FILES,
	CONTAINED_MAX_LINES,
	measureReviewablePatch,
} from "./review-fanout";
import { type Zone, loadZones, zonesRoot } from "./zone-map";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const QUICK_GATE_INVOCATION = "scripts/quick-gate.ts check <repoRoot> <base-sha> <head-sha>";

export const QUICK_GATE_ESCALATE_EXIT_CODE = 3;

export const QUICK_BLOCKED_SURFACES = [
	"data",
	"contract",
	"config",
	"auth",
	"crypto",
	"infra",
	"dependencies",
] as const satisfies readonly Surface[];

const BLOCKED_SURFACE_SET = new Set<Surface>(QUICK_BLOCKED_SURFACES);

export interface QuickGateResult {
	eligible: boolean;
	fileCount: number;
	changedLines: number;
	limits: {
		maxFiles: number;
		maxLines: number;
	};
	reasons: string[];
	escalationCommand: string | null;
	scan: DiffScan;
}

function escalationCommandFor(briefPath?: string): string {
	const trimmed = briefPath?.trim();
	return trimmed ? `/delivery ${trimmed}` : "/delivery";
}

function assertValidRef(label: string, ref: string): void {
	if (!ref || ref.startsWith("-")) {
		throw new Error(`invalid ${label} revision: "${ref}"`);
	}
}

export function evaluateQuickGate(input: {
	diff: string;
	zones: Zone[] | null;
	briefPath?: string;
}): QuickGateResult {
	const scan = scanDiff(input.diff, input.zones);
	const measured = measureReviewablePatch(input.diff);
	const reasons: string[] = [];

	const blockedSurfaces = scan.surfaces.filter((surface) =>
		BLOCKED_SURFACE_SET.has(surface),
	);
	for (const surface of blockedSurfaces) {
		const paths = [
			...new Set(
				scan.marks
					.filter((mark) => mark.surface === surface)
					.map((mark) => mark.path),
			),
		];
		reasons.push(
			`touches sensitive surface "${surface}" (${paths.join(", ")})`,
		);
	}

	if (scan.oneWay.length > 0) {
		const paths = [...new Set(scan.oneWay.map((hit) => hit.path))];
		reasons.push(`contains one-way destructive signal (${paths.join(", ")})`);
	}

	const redHits = scan.zones?.red ?? [];
	if (redHits.length > 0) {
		const patterns = [...new Set(redHits.map((hit) => hit.pattern))];
		const paths = [...new Set(redHits.map((hit) => hit.path))];
		reasons.push(
			`touches .delivery/zones red zone (${patterns.join(", ")}; paths: ${paths.join(", ")})`,
		);
	}

	if (measured.changedFiles > CONTAINED_MAX_FILES) {
		reasons.push(
			`${measured.changedFiles} code files exceeds quick limit of ${CONTAINED_MAX_FILES}`,
		);
	}

	if (measured.changedLines >= CONTAINED_MAX_LINES) {
		reasons.push(
			`${measured.changedLines} changed lines meets or exceeds quick limit of ${CONTAINED_MAX_LINES}`,
		);
	}

	if (scan.loweredBar.length > 0) {
		const hits = scan.loweredBar.map((hit) => `${hit.kind} (${hit.path})`);
		reasons.push(`lowered-bar check failed: ${hits.join(", ")}`);
	}

	const eligible = reasons.length === 0;
	return {
		eligible,
		fileCount: measured.changedFiles,
		changedLines: measured.changedLines,
		limits: {
			maxFiles: CONTAINED_MAX_FILES,
			maxLines: CONTAINED_MAX_LINES,
		},
		reasons,
		escalationCommand: eligible ? null : escalationCommandFor(input.briefPath),
		scan,
	};
}

export async function checkQuickGate(options: {
	repoRoot: string;
	base: string;
	head: string;
	briefPath?: string;
}): Promise<QuickGateResult> {
	assertValidRef("base", options.base);
	assertValidRef("head", options.head);
	const repoAbs = resolve(options.repoRoot);
	const zones = loadZones(zonesRoot(repoAbs));
	const diff = await gitDiff(options.base, options.head, repoAbs);
	return evaluateQuickGate({
		diff,
		zones,
		briefPath: options.briefPath,
	});
}

function parseCliArgs(args: string[]): {
	repoRoot: string;
	base: string;
	head: string;
	briefPath?: string;
} | null {
	const [command, ...rest] = args;
	if (command !== "check") return null;
	const positional: string[] = [];
	let briefPath: string | undefined;
	for (let i = 0; i < rest.length; i += 1) {
		const arg = rest[i] as string;
		if (arg === "--brief") {
			const next = rest[i + 1];
			if (!next || next.startsWith("-")) return null;
			briefPath = next;
			i += 1;
			continue;
		}
		positional.push(arg);
	}
	if (positional.length !== 3) return null;
	const [repoRoot, base, head] = positional as [string, string, string];
	return { repoRoot, base, head, briefPath };
}

if (import.meta.main) {
	const parsed = parseCliArgs(process.argv.slice(2));
	if (!parsed) {
		console.error(`usage: ${QUICK_GATE_INVOCATION} [--brief <path>]`);
		process.exit(2);
	}
	try {
		const result = await checkQuickGate(parsed);
		console.log(JSON.stringify(result, null, 2));
		process.exit(result.eligible ? 0 : QUICK_GATE_ESCALATE_EXIT_CODE);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
