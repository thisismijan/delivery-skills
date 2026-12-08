import {
	DEFAULT_MODEL_ESCALATE_AFTER_FIX_ATTEMPTS,
	DEFAULT_MODEL_ESCALATE_AFTER_ROUNDS,
	loadConfig,
} from "./config";
import type { ImplementerTier } from "./levels";

export type Model = "sonnet" | "opus";

export const STEPS = [
	"assess",
	"feasibility",
	"author",
	"validate",
	"write-tests",
	"implement",
	"self-review",
	"review",
] as const;

export type Step = (typeof STEPS)[number];

export const COMPLEXITY_SIGNALS = ["low", "medium", "high"] as const;

export interface ModelSelectionInput {
	step: Step;
	complexitySignal?: "low" | "medium" | "high";
	frontierJustification?: string;
	implementerTier?: ImplementerTier;
	/** Completed review / address-comments rounds so far (1 = first round). */
	roundsTaken?: number;
	/** 1-based green-gate or comment fix attempt within the current loop. */
	fixAttempt?: number;
	/** Escalate implement to opus once roundsTaken reaches this (inclusive). */
	escalateAfterRounds?: number;
	/** Escalate implement to opus once fixAttempt reaches this (inclusive). */
	escalateAfterFixAttempts?: number;
}

export const DEFAULT_ESCALATE_AFTER_ROUNDS =
	DEFAULT_MODEL_ESCALATE_AFTER_ROUNDS;
export const DEFAULT_ESCALATE_AFTER_FIX_ATTEMPTS =
	DEFAULT_MODEL_ESCALATE_AFTER_FIX_ATTEMPTS;

const USAGE =
	"usage: select-model <step> [complexitySignal] [justification] [--rounds <n>] [--fix-attempt <n>]";

function earnsFrontierImplementer(input: ModelSelectionInput): boolean {
	if (input.implementerTier === "frontier") return true;
	const justified = (input.frontierJustification ?? "").trim() !== "";
	return input.complexitySignal === "high" && justified;
}

function earnsRoundEscalation(input: ModelSelectionInput): boolean {
	const afterRounds =
		input.escalateAfterRounds ?? DEFAULT_ESCALATE_AFTER_ROUNDS;
	const afterFixes =
		input.escalateAfterFixAttempts ?? DEFAULT_ESCALATE_AFTER_FIX_ATTEMPTS;
	const rounds = input.roundsTaken ?? 0;
	const attempt = input.fixAttempt ?? 0;
	return (
		(rounds > 0 && rounds >= afterRounds) ||
		(attempt > 0 && attempt >= afterFixes)
	);
}

// Every step runs on sonnet except: review is always opus; implementation
// moves to opus for frontier level / high+justified work; and implementation
// also moves to opus after enough review rounds or fix attempts, so a stuck
// loop does not keep paying for the cheaper model. A level can raise a step
// to opus but never lowers one.
export function selectModel(selection: ModelSelectionInput): Model {
	if (selection.step === "review") return "opus";
	if (selection.step !== "implement") return "sonnet";
	if (earnsFrontierImplementer(selection)) return "opus";
	if (earnsRoundEscalation(selection)) return "opus";
	return "sonnet";
}

export function parseSelectModelArgs(argv: string[]): ModelSelectionInput {
	const [step, ...rest] = argv;
	if (!step) throw new Error(USAGE);
	if (!(STEPS as readonly string[]).includes(step)) {
		throw new Error(
			`unknown step "${step}"; expected one of: ${STEPS.join(", ")}`,
		);
	}
	let complexitySignal: ModelSelectionInput["complexitySignal"];
	let frontierJustification: string | undefined;
	let roundsTaken: number | undefined;
	let fixAttempt: number | undefined;
	const positional: string[] = [];
	for (let i = 0; i < rest.length; i++) {
		const token = rest[i] ?? "";
		if (token === "--rounds") {
			const raw = rest[++i];
			const n = Number(raw);
			if (!Number.isInteger(n) || n < 0) {
				throw new Error("--rounds needs a non-negative integer");
			}
			roundsTaken = n;
			continue;
		}
		if (token === "--fix-attempt") {
			const raw = rest[++i];
			const n = Number(raw);
			if (!Number.isInteger(n) || n < 1) {
				throw new Error("--fix-attempt needs a positive integer");
			}
			fixAttempt = n;
			continue;
		}
		if (token === "-") {
			positional.push(token);
			continue;
		}
		if (token.startsWith("-")) {
			throw new Error(`unknown flag ${token}`);
		}
		positional.push(token);
	}
	if (positional[0] && positional[0] !== "-") {
		if (!(COMPLEXITY_SIGNALS as readonly string[]).includes(positional[0])) {
			throw new Error(
				`invalid complexitySignal "${positional[0]}"; expected one of: ${COMPLEXITY_SIGNALS.join(", ")} or -`,
			);
		}
		complexitySignal = positional[0] as ModelSelectionInput["complexitySignal"];
	}
	if (positional[1] !== undefined && positional[1] !== "-") {
		frontierJustification = positional[1];
	}
	return {
		step: step as Step,
		complexitySignal,
		frontierJustification,
		roundsTaken,
		fixAttempt,
	};
}

if (import.meta.main) {
	try {
		const parsed = parseSelectModelArgs(process.argv.slice(2));
		const config = loadConfig();
		const model = selectModel({
			...parsed,
			implementerTier: config.implementerTier,
			escalateAfterRounds: config.modelEscalateAfterRounds,
			escalateAfterFixAttempts: config.modelEscalateAfterFixAttempts,
		});
		console.log(model);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(
			error instanceof Error && error.message.startsWith("usage:") ? 2 : 1,
		);
	}
}
