import { splitLevel } from "./levels";
import { cells, knownVerbs, readSkill, section } from "./next-action";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const ENTRY_ROUTE_INVOCATION = 'scripts/entry-route.ts "<args>"';

export type EntryRoute =
	| { route: "canonical"; args: string; entry: string }
	| { route: "natural"; args: string; entry: string }
	| { route: "clarify"; question: string; options: string[] }
	| { route: "prose" };

const MAX_NATURAL_TOKENS = 20;
const PHASE0_HEADING = "## Phase 0 — Entry detection";

type Intent = "status" | "sessions" | "help" | "doctor" | "review" | "ship";
const INTENT_ORDER: Intent[] = [
	"status",
	"sessions",
	"help",
	"doctor",
	"review",
	"ship",
];

const TRIGGERS: Record<Intent, string[]> = {
	status: ["status", "progress", "catch", "where"],
	sessions: ["sessions", "session"],
	help: ["help", "commands"],
	doctor: ["doctor", "diagnose", "diagnosis", "diagnostics", "health"],
	review: ["review"],
	ship: ["ship", "release", "shippable"],
};

const FILLER = new Set([
	"please",
	"kindly",
	"can",
	"could",
	"would",
	"will",
	"you",
	"we",
	"i",
	"me",
	"us",
	"my",
	"our",
	"the",
	"a",
	"an",
	"to",
	"for",
	"of",
	"on",
	"about",
	"with",
	"at",
	"in",
	"is",
	"are",
	"it",
	"its",
	"this",
	"that",
	"now",
	"just",
	"so",
	"what",
	"whats",
	"how",
	"show",
	"give",
	"tell",
	"see",
	"get",
	"check",
	"run",
	"do",
	"does",
	"if",
	"then",
	"up",
	"mr",
	"pr",
	"change",
	"number",
	"no",
	"iid",
	"request",
	"current",
	"latest",
	"and",
	"or",
]);

const ALLOWED: Record<Intent, string[]> = {
	status: [
		"going",
		"doing",
		"stand",
		"standing",
		"state",
		"delivery",
		"report",
		"overall",
	],
	sessions: ["all", "active", "running", "list"],
	help: ["available", "list", "usage"],
	doctor: [
		"readiness",
		"ready",
		"install",
		"installation",
		"setup",
		"environment",
		"runtime",
		"delivery",
		"host",
	],
	review: ["code"],
	ship: ["ready", "readiness"],
};

const POLITE_PREFIXES: string[][] = [
	["please"],
	["kindly"],
	["can", "you"],
	["could", "you"],
	["would", "you"],
	["will", "you"],
	["i", "want", "to"],
	["i", "would", "like", "to"],
	["id", "like", "to"],
	["i", "need", "to"],
	["lets"],
	["let", "us"],
	["go", "ahead", "and"],
	["just"],
	["help", "me"],
];

const IDEA_VERBS = new Set([
	"build",
	"draft",
	"discover",
	"groom",
	"improve",
	"execute",
	"triage",
]);
const REFUSED_WORDS = ["merge", "land", "close"];

function mutatingVerbs(): Set<string> {
	const routed = new Set<string>(INTENT_ORDER);
	return new Set([
		...[...knownVerbs(readSkill())].filter((verb) => !routed.has(verb)),
		...IDEA_VERBS,
		...REFUSED_WORDS,
	]);
}
const QUESTION_STARTS = new Set([
	"what",
	"whats",
	"where",
	"how",
	"is",
	"are",
	"did",
	"does",
	"do",
	"can",
	"could",
	"should",
	"why",
	"when",
	"which",
]);

type Row = { pattern: RegExp; entry: string };

function phase0Rows(): Row[] {
	const rows: Row[] = [];
	for (const line of section(readSkill(), PHASE0_HEADING).split("\n")) {
		if (!line.startsWith("| `^")) continue;
		const row = cells(line);
		const entry = (row[2] ?? "").trim();
		for (const match of (row[1] ?? "").matchAll(/`(\^[^`]+)`/g)) {
			rows.push({ pattern: new RegExp(match[1] ?? ""), entry });
		}
	}
	return rows;
}

function matchRow(args: string): string | null {
	const text = args.trim();
	for (const { pattern, entry } of phase0Rows()) {
		if (pattern.test(text)) return entry;
	}
	return null;
}

function tokenise(text: string): string[] {
	return text
		.toLowerCase()
		.replace(/[\u2019]/g, "'")
		.split(/\s+/)
		.map((word) =>
			word.replace(/'/g, "").replace(/^[^a-z0-9!#]+|[^a-z0-9]+$/g, ""),
		)
		.filter((word) => word.length > 0);
}

function joinRequests(tokens: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < tokens.length; i++) {
		const word = tokens[i] ?? "";
		const next = tokens[i + 1];
		if ((word === "merge" || word === "pull") && next === "request") {
			out.push(word === "merge" ? "mr" : "pr");
			i++;
		} else {
			out.push(word);
		}
	}
	return out;
}

function stripPolite(tokens: string[]): string[] {
	let rest = tokens;
	for (let again = true; again; ) {
		again = false;
		for (const prefix of POLITE_PREFIXES) {
			const bare = prefix.length === rest.length;
			if (bare && prefix[0] === "help") continue;
			if (prefix.every((word, index) => rest[index] === word)) {
				rest = rest.slice(prefix.length);
				again = true;
				break;
			}
		}
	}
	return rest;
}

const LEVEL_ERROR = /^Name one delivery level/;
const KEY = /^[a-z][a-z0-9]+-\d+$/;
const NUMBER = /^[!#]?(\d+)$/;

function ask(question: string, options: string[], level: string): EntryRoute {
	const prefix = level ? `${level} ` : "";
	return {
		route: "clarify",
		question,
		options: options.map((option) => `${prefix}${option}`),
	};
}

function levelQuestion(error: unknown): EntryRoute {
	if (!(error instanceof Error) || !LEVEL_ERROR.test(error.message)) {
		throw error;
	}
	return ask(`${error.message} Send the request again with one level.`, [], "");
}

function optionsFor(
	intent: Intent,
	numbers: string[],
	keys: string[],
): string[] {
	switch (intent) {
		case "status":
			return [keys[0] ? `status ${keys[0]}` : "status"];
		case "sessions":
			return ["sessions"];
		case "help":
			return ["help"];
		case "doctor":
			return ["doctor"];
		case "review":
			return numbers.length > 0
				? numbers.map((n) => `review ${n}`)
				: ["review <number>"];
		case "ship":
			return numbers.length > 0
				? numbers.map((n) => `ship ${n}`)
				: ["ship <number>"];
	}
}

function slotsFit(intent: Intent, numbers: string[], keys: string[]): boolean {
	switch (intent) {
		case "status":
			return numbers.length === 0 && keys.length <= 1;
		case "review":
			return numbers.length === 1 && keys.length <= 1;
		case "ship":
			return numbers.length === 1 && keys.length === 0;
		default:
			return numbers.length === 0 && keys.length === 0;
	}
}

function mapped(
	intent: Intent,
	words: string[],
	numbers: string[],
	keys: string[],
): string {
	switch (intent) {
		case "status":
			return keys[0] ? `status ${keys[0]}` : "status";
		case "sessions":
			return words.includes("all") ? "sessions all" : "sessions";
		case "review":
			return keys[0]
				? `review ${numbers[0]} ${keys[0]}`
				: `review ${numbers[0]}`;
		case "ship":
			return `ship ${numbers[0]}`;
		default:
			return intent;
	}
}

function candidateCommands(
	numbers: string[],
	keys: string[],
	question: boolean,
): string[] {
	const options: string[] = [];
	for (const key of keys) options.push(key, `status ${key}`);
	for (const n of numbers) options.push(`review ${n}`, `ship ${n}`);
	if (options.length === 0 && question) options.push("status", "help");
	return options;
}

function routeNatural(raw: string): EntryRoute {
	let tokens = joinRequests(tokenise(raw));
	const asksForHelp = tokens.some(
		(word, index) => word === "help" && tokens[index + 1] === "me",
	);
	tokens = stripPolite(tokens);
	const verbs = new Set<string>([
		...knownVerbs(readSkill()),
		...Object.values(TRIGGERS).flat(),
	]);
	let level = "";
	try {
		const split = splitLevel(tokens.join(" "), verbs);
		level = split.level ?? "";
		tokens = stripPolite(
			split.args.split(" ").filter((word) => word.length > 0),
		);
	} catch (error) {
		return levelQuestion(error);
	}
	if (tokens.length === 0) {
		if (asksForHelp) {
			return {
				route: "natural",
				args: level ? `${level} help` : "help",
				entry: "Help",
			};
		}
		return ask(
			"Delivery cannot tell which entry you mean. Reply with one of these commands.",
			["help"],
			level,
		);
	}

	const numbers = tokens.flatMap((t) => NUMBER.exec(t)?.[1] ?? []);
	const keys = tokens.filter((t) => KEY.test(t)).map((t) => t.toUpperCase());
	const words = tokens.filter((t) => !NUMBER.test(t) && !KEY.test(t));
	const first = tokens[0] ?? "";
	const isQuestion = raw.trim().endsWith("?") || QUESTION_STARTS.has(first);

	if (mutatingVerbs().has(first)) {
		const target = keys[0] ?? numbers[0];
		if (target === undefined) {
			if (IDEA_VERBS.has(first)) return { route: "prose" };
			return ask(
				"Plain language cannot start or approve that step. Type the slash command for the step you want, or ask for help.",
				["help"],
				level,
			);
		}
		const verb = first === "build" ? "execute" : first;
		const command = `${verb} ${target}`;
		const known = !REFUSED_WORDS.includes(verb) && matchRow(command);
		if (known) {
			return ask(
				`Plain language cannot approve a stage. To run it, type \`/delivery ${level ? `${level} ` : ""}${command}\`.`,
				[command],
				level,
			);
		}
		return ask(
			"Plain language cannot start or approve that step. Type the slash command for the step you want, or ask for help.",
			["help"],
			level,
		);
	}

	const intents = new Set<Intent>(
		INTENT_ORDER.filter((intent) =>
			tokens.some((t) => TRIGGERS[intent].includes(t)),
		),
	);
	const readyWord = words.some((w) => w === "ready" || w === "readiness");
	if (readyWord && !intents.has("doctor") && !intents.has("ship")) {
		if (numbers.length > 0) intents.add("ship");
		else if (intents.size === 0) {
			return ask(
				"Readiness could mean the installed runtime or a change ready to ship. Which one do you mean?",
				["doctor", "ship <number>"],
				level,
			);
		}
	}

	if (intents.size === 0) {
		if (keys.length > 0 || numbers.length > 0 || isQuestion) {
			return ask(
				"Delivery cannot tell which entry you mean. Reply with one of these commands.",
				candidateCommands(numbers, keys, true),
				level,
			);
		}
		return { route: "prose" };
	}

	const ordered = INTENT_ORDER.filter((intent) => intents.has(intent));
	if (ordered.length > 1) {
		return ask(
			"That request names more than one entry. Reply with the one you want.",
			ordered.flatMap((intent) => optionsFor(intent, numbers, keys)),
			level,
		);
	}

	const intent = ordered[0] as Intent;
	const allowed = new Set([...FILLER, ...ALLOWED[intent], ...TRIGGERS[intent]]);
	const unknown = words.filter((word) => !allowed.has(word));
	if (unknown.length === 0 && slotsFit(intent, numbers, keys)) {
		const args = mapped(intent, words, numbers, keys);
		const entry = matchRow(args);
		if (entry === null) {
			throw new Error(`entry-route: '${args}' matches no Phase 0 row`);
		}
		return { route: "natural", args: level ? `${level} ${args}` : args, entry };
	}

	const needsNumber = intent === "review" || intent === "ship";
	let question: string;
	if (needsNumber && numbers.length > 1) {
		question = `Name one change number for ${intent}. Reply with one of these commands.`;
	} else if (needsNumber && numbers.length === 0) {
		question = `Which change number should delivery ${intent}? Reply with the command and the change number.`;
	} else if (unknown.length > 0) {
		question =
			"Delivery cannot map that request to one entry. Reply with one of these commands.";
	} else {
		question = `The ${intent} entry does not take that detail. Reply with one of these commands.`;
	}
	const options = optionsFor(intent, numbers, keys);
	if (unknown.length > 0) options.push(`groom ${raw.trim()}`);
	return ask(question, options, level);
}

export function routeEntry(text: string): EntryRoute {
	const raw = text.trim();
	if (raw === "") return { route: "canonical", args: "", entry: "Help" };
	try {
		const verbs = knownVerbs(readSkill());
		const { args } = splitLevel(raw, verbs);
		if (args === "") return { route: "canonical", args: raw, entry: "Help" };
		const entry = matchRow(args);
		if (entry !== null) return { route: "canonical", args: raw, entry };
	} catch (error) {
		return levelQuestion(error);
	}
	if (raw.includes("\n") || raw.split(/\s+/).length > MAX_NATURAL_TOKENS) {
		return { route: "prose" };
	}
	return routeNatural(raw);
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args.length === 0) {
		console.error(`usage: ${ENTRY_ROUTE_INVOCATION}`);
		process.exit(2);
	}
	try {
		const result = routeEntry(args.join(" "));
		console.log(JSON.stringify(result));
		process.exit(result.route === "clarify" ? 3 : 0);
	} catch (error) {
		console.error(
			`entry-route: ${error instanceof Error ? error.message : String(error)}`,
		);
		process.exit(1);
	}
}
