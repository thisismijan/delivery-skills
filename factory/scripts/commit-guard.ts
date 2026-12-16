// The host runs this before every shell or tool call (a PreToolUse hook for
// Claude Code or Codex, a hooks.json entry for Cursor) in any repository that
// installs the pack. Instructions in prose can be ignored; this check cannot,
// so the attribution rule and the human-owned actions are enforced here.

export interface GuardResult {
	blocked: boolean;
	reason?: string;
}

const HUMAN_OWNED_MERGE =
	"Only a human may merge, close, approve, or resolve threads: these are human-owned actions.";
const HUMAN_OWNED_TICKET =
	"Only a human may close or delete a work item (a human-owned action), and a ticket changes column only through board-status.ts sync.";
const NO_FORCE_PUSH = "A force push is refused.";
const NO_HARD_RESET = "A hard reset can throw work away, so it is refused.";
const UNREADABLE_MESSAGE =
	"The guard cannot inspect text this commit or merge request command reads from a file. Give the message or description inline instead.";

const NO_ALIAS =
	"A git, gh, or glab alias can hide a refused command, so defining one here is refused.";
const NO_SUBSTITUTION =
	"A push or reset whose arguments use shell substitution or variables cannot be inspected, so it is refused.";
const NO_CLI_EXPANSION =
	"A gh or glab subcommand built by shell expansion cannot be inspected, so it is refused.";
const TOO_DEEP = "Command nesting exceeds guard inspection depth.";

// Shell text is split into simple commands of unquoted words in one linear
// pass, so quoting, escapes, and line continuations cannot hide a flag, and no
// pattern rescans the text from every occurrence of a command name.
const SHELL_SEPARATORS = new Set([";", "&", "|", "\n", "(", ")", "`"]);
// A command cut short by one of these continues inside a substitution.
const SUBSTITUTION_OPENERS = new Set(["(", "`"]);
const DOUBLE_QUOTE_ESCAPES = new Set(['"', "\\", "$", "`"]);
const WHITESPACE = /\s/;
const NESTED_COMMAND = /[\s;&|()`]/;
// A quoted word that holds a command (bash -c "...", "$(...)") is read again,
// at most this many levels deep; deeper text is refused.
const MAX_NESTING = 4;

export interface ShellCommand {
	words: string[];
	endsInSubstitution: boolean;
}

const ANSI_C_ESCAPES: Readonly<Record<string, string>> = {
	a: "\x07",
	b: "\b",
	e: "\x1b",
	E: "\x1b",
	f: "\f",
	n: "\n",
	r: "\r",
	t: "\t",
	v: "\v",
	"\\": "\\",
	"'": "'",
	'"': '"',
	"?": "?",
};
const ANSI_C_NUMERIC: ReadonlyArray<readonly [string, RegExp, number]> = [
	["x", /^[0-9a-fA-F]{1,2}/, 16],
	["u", /^[0-9a-fA-F]{1,4}/, 16],
	["U", /^[0-9a-fA-F]{1,8}/, 16],
];
const OCTAL_DIGITS = /^[0-7]{1,3}/;

function codePoint(digits: string, radix: number): string {
	const value = Number.parseInt(digits, radix);
	return value <= 0x10ffff ? String.fromCodePoint(value) : "\ufffd";
}

// Decodes the body of a $'...' word starting at `start`, the character after
// the opening quote, and returns the index of the closing quote.
function ansiCQuoted(
	text: string,
	start: number,
): { value: string; end: number } {
	let value = "";
	let i = start;
	for (; i < text.length; i++) {
		const c = text.charAt(i);
		if (c === "'") break;
		if (c !== "\\") {
			value += c;
			continue;
		}
		const next = text.charAt(i + 1);
		const after = text.slice(i + 2, i + 10);
		const numeric = ANSI_C_NUMERIC.find(([prefix]) => prefix === next);
		const digits = numeric?.[1].exec(after)?.[0];
		const octal = OCTAL_DIGITS.exec(text.slice(i + 1, i + 4))?.[0];
		const simple = ANSI_C_ESCAPES[next];
		if (numeric && digits) {
			value += codePoint(digits, numeric[2]);
			i += 1 + digits.length;
		} else if (octal) {
			value += codePoint(octal, 8);
			i += octal.length;
		} else if (next === "c" && i + 2 < text.length) {
			value += String.fromCharCode(text.charCodeAt(i + 2) & 0x1f);
			i += 2;
		} else if (simple !== undefined) {
			value += simple;
			i += 1;
		} else {
			value += c;
		}
	}
	// Bash ends the string at the first NUL and drops the rest of the quote.
	const nul = value.indexOf("\0");
	return { value: nul >= 0 ? value.slice(0, nul) : value, end: i };
}

export function shellCommands(text: string): ShellCommand[] {
	const commands: ShellCommand[] = [];
	let words: string[] = [];
	let word = "";
	let inWord = false;
	let quote = "";
	const endWord = () => {
		if (inWord) words.push(word);
		word = "";
		inWord = false;
	};
	const endCommand = (separator: string) => {
		endWord();
		if (words.length > 0) {
			commands.push({
				words,
				endsInSubstitution: SUBSTITUTION_OPENERS.has(separator),
			});
		}
		words = [];
	};
	for (let i = 0; i < text.length; i++) {
		const c = text.charAt(i);
		if (quote === "'") {
			if (c === "'") quote = "";
			else word += c;
		} else if (quote === '"') {
			const next = text.charAt(i + 1);
			if (c === '"') quote = "";
			else if (c === "\\" && next === "\n") i++;
			else if (c === "\\" && DOUBLE_QUOTE_ESCAPES.has(next)) {
				word += next;
				i++;
			} else word += c;
		} else if (c === "\\") {
			const next = text.charAt(i + 1);
			i++;
			if (next !== "" && next !== "\n") {
				word += next;
				inWord = true;
			}
		} else if (c === "$" && text.charAt(i + 1) === '"') {
			quote = '"';
			inWord = true;
			i++;
		} else if (c === "$" && text.charAt(i + 1) === "'") {
			const quoted = ansiCQuoted(text, i + 2);
			word += quoted.value;
			inWord = true;
			i = quoted.end;
		} else if (c === "'" || c === '"') {
			quote = c;
			inWord = true;
		} else if (SHELL_SEPARATORS.has(c)) {
			endCommand(c);
		} else if (WHITESPACE.test(c)) {
			endWord();
		} else {
			word += c;
			inWord = true;
		}
	}
	endCommand("");
	return commands;
}

interface ShellFindings {
	cliMerge: boolean;
	ticketClose: boolean;
	forcePush: boolean;
	hardReset: boolean;
	alias: boolean;
	substitution: boolean;
	cliExpansion: boolean;
	tooDeep: boolean;
	publishesText: boolean;
	textFromFile: boolean;
	// Every command with quotes and escapes removed, one per line, so the
	// text patterns also see what the shell will run.
	unquoted: string[];
}

const GIT_GLOBALS_WITH_VALUE = new Set([
	"-C",
	"-c",
	"--git-dir",
	"--work-tree",
	"--namespace",
	"--config-env",
	"--super-prefix",
	"--attr-source",
]);
const FORGE_CLI_OPTIONS_WITH_VALUE = new Set([
	"-R",
	"--repo",
	"--hostname",
	"-g",
	"--group",
]);
const PUSH_OPTIONS_WITH_VALUE = new Set([
	"-o",
	"--push-option",
	"--repo",
	"--receive-pack",
	"--exec",
]);
const COMMIT_OPTIONS_WITH_VALUE = new Set([
	"-m",
	"--message",
	"-C",
	"-c",
	"--reuse-message",
	"--reedit-message",
	"-t",
	"--template",
	"--author",
	"--date",
	"--trailer",
]);
const REVIEW_OPTIONS_WITH_VALUE = new Set([
	"-b",
	"--body",
	"-F",
	"--body-file",
	"-R",
	"--repo",
]);
const PR_OPTIONS_WITH_VALUE = new Set(["-b", "--body", "-t", "--title"]);
const MR_MERGE_ACTIONS = new Set([
	"merge",
	"accept",
	"close",
	"approve",
	"delete",
	"del",
]);
const PR_MERGE_ACTIONS = new Set(["merge", "close"]);
const ISSUE_CLOSE_ACTIONS = new Set(["close", "delete", "del"]);
const ALIAS_DEFINITIONS = new Set(["set", "import"]);
const FALSE_FLAG_VALUE = /^(?:0|f|false)$/i;
const LETTER = /[a-zA-Z]/;
const UNEXPANDED = /[$`]/;
const SHELL_EXPANSION = /[$`{*?[]/;
const ALIAS_KEY = /^alias\./i;
const ALIAS_HIDES_REFUSAL = /push|reset|force|hard|=!|^!/i;

// True when a cluster of short options such as -uf sets `flag` before any
// option in `takesValue`, whose value would swallow the rest of the word.
function setsShortFlag(
	word: string,
	flag: string,
	takesValue: string,
): boolean {
	if (word.length < 2 || word[0] !== "-" || word[1] === "-") return false;
	for (const letter of word.slice(1)) {
		if (letter === flag) return true;
		if (takesValue.includes(letter) || !LETTER.test(letter)) return false;
	}
	return false;
}

// Git accepts any unambiguous prefix of a long option, such as --force-w.
function abbreviates(word: string, option: string, shortest: number): boolean {
	const name = word.split("=", 1)[0] ?? "";
	return name.length >= shortest && option.startsWith(name);
}

function forcesPush(word: string, previous: string): boolean {
	if (PUSH_OPTIONS_WITH_VALUE.has(previous)) return false;
	return (
		word.startsWith("+") ||
		abbreviates(word, "--force-with-lease", 5) ||
		abbreviates(word, "--force-if-includes", 5) ||
		setsShortFlag(word, "f", "o")
	);
}

function resetsHard(word: string): boolean {
	return abbreviates(word, "--hard", 5);
}

function readsCommitFile(word: string, previous: string): boolean {
	if (COMMIT_OPTIONS_WITH_VALUE.has(previous)) return false;
	return (
		word === "--file" ||
		word.startsWith("--file=") ||
		setsShortFlag(word, "F", "mCctS")
	);
}

function approvesReview(word: string, previous: string): boolean {
	if (REVIEW_OPTIONS_WITH_VALUE.has(previous)) return false;
	if (word.startsWith("--approve=")) {
		return !FALSE_FLAG_VALUE.test(word.slice("--approve=".length));
	}
	return word === "--approve" || setsShortFlag(word, "a", "bFR");
}

function readsPrBodyFile(word: string, previous: string): boolean {
	if (PR_OPTIONS_WITH_VALUE.has(previous)) return false;
	return (
		word === "--body-file" ||
		word.startsWith("--body-file=") ||
		setsShortFlag(word, "F", "aBbHlmprtTR")
	);
}

function readsMrDescriptionFile(word: string): boolean {
	return (
		word === "--description-file" || word.startsWith("--description-file=")
	);
}

// from[j] is true when some word at index j or later satisfies the test, so
// each invocation looks up its arguments in constant time.
function suffixMatches(
	words: string[],
	test: (word: string, previous: string) => boolean,
): boolean[] {
	const from = new Array<boolean>(words.length + 2).fill(false);
	for (let j = words.length - 1; j >= 0; j--) {
		from[j] =
			(from[j + 1] ?? false) || test(words[j] ?? "", words[j - 1] ?? "");
	}
	return from;
}

// next[j] is the index of the first word at or after j that is neither an
// option nor the value of an option in `withValue`.
function positionalIndex(words: string[], withValue: Set<string>): number[] {
	const next = new Array<number>(words.length + 2).fill(words.length);
	for (let j = words.length - 1; j >= 0; j--) {
		const word = words[j] ?? "";
		if (withValue.has(word)) {
			next[j] = next[Math.min(j + 2, words.length)] ?? words.length;
		} else if (word.startsWith("-")) {
			next[j] = next[j + 1] ?? words.length;
		} else {
			next[j] = j;
		}
	}
	return next;
}

const isProgram = (word: string, name: string) =>
	word === name || word.endsWith(`/${name}`);

function inspectWords(command: ShellCommand, findings: ShellFindings): void {
	const { words } = command;
	const gitNext = positionalIndex(words, GIT_GLOBALS_WITH_VALUE);
	const forgeNext = positionalIndex(words, FORGE_CLI_OPTIONS_WITH_VALUE);
	const force = suffixMatches(words, forcesPush);
	const hard = suffixMatches(words, resetsHard);
	const unexpanded = suffixMatches(words, (word) => UNEXPANDED.test(word));
	const alias = suffixMatches(words, (word) => ALIAS_KEY.test(word));
	const aliasRefusal = suffixMatches(words, (word) =>
		ALIAS_HIDES_REFUSAL.test(word),
	);
	const commitFile = suffixMatches(words, readsCommitFile);
	const approve = suffixMatches(words, approvesReview);
	const prFile = suffixMatches(words, readsPrBodyFile);
	const mrFile = suffixMatches(words, readsMrDescriptionFile);
	const at = (index: number) => forgeNext[index] ?? words.length;
	for (let j = 0; j < words.length; j++) {
		const program = words[j] ?? "";
		if (isProgram(program, "git")) {
			if (alias[j + 1] && aliasRefusal[j + 1]) findings.alias = true;
			const sub = gitNext[j + 1] ?? words.length;
			const name = words[sub];
			const rest = sub + 1;
			if (name === "push" || name === "reset") {
				if (unexpanded[rest] || command.endsInSubstitution) {
					findings.substitution = true;
				}
			}
			if (name === "push" && force[rest]) findings.forcePush = true;
			if (name === "reset" && hard[rest]) findings.hardReset = true;
			if (name === "commit" || name === "merge") {
				findings.publishesText = true;
				if (commitFile[rest]) findings.textFromFile = true;
			}
			continue;
		}
		const gh = isProgram(program, "gh");
		if (!gh && !isProgram(program, "glab")) continue;
		const area = at(j + 1);
		const actionAt = at(area + 1);
		const action = words[actionAt] ?? "";
		if (
			SHELL_EXPANSION.test(words[area] ?? "") ||
			SHELL_EXPANSION.test(action)
		) {
			findings.cliExpansion = true;
		}
		if (words[area] === "alias" && ALIAS_DEFINITIONS.has(action)) {
			findings.alias = true;
		}
		if (words[area] === "issue" && ISSUE_CLOSE_ACTIONS.has(action)) {
			findings.ticketClose = true;
		}
		if (gh && words[area] === "pr") {
			findings.publishesText = true;
			if (PR_MERGE_ACTIONS.has(action)) findings.cliMerge = true;
			if (action === "review" && approve[actionAt + 1]) {
				findings.cliMerge = true;
			}
			if (prFile[area + 1]) findings.textFromFile = true;
		}
		if (!gh && words[area] === "mr") {
			findings.publishesText = true;
			if (MR_MERGE_ACTIONS.has(action)) findings.cliMerge = true;
			if (mrFile[area + 1]) findings.textFromFile = true;
		}
	}
}

export function inspectShell(text: string): ShellFindings {
	const findings: ShellFindings = {
		cliMerge: false,
		ticketClose: false,
		forcePush: false,
		hardReset: false,
		alias: false,
		substitution: false,
		cliExpansion: false,
		tooDeep: false,
		publishesText: false,
		textFromFile: false,
		unquoted: [],
	};
	const visit = (source: string, depth: number) => {
		for (const command of shellCommands(source)) {
			inspectWords(command, findings);
			findings.unquoted.push(command.words.join(" "));
			for (const word of command.words) {
				if (!NESTED_COMMAND.test(word)) continue;
				if (depth >= MAX_NESTING) findings.tooDeep = true;
				else visit(word, depth + 1);
			}
		}
	};
	visit(text, 0);
	return findings;
}

const CREDIT_LINES: ReadonlyArray<readonly [RegExp, string]> = [
	[/co-authored-by:/i, "a Co-Authored-By trailer"],
	[/generated with \[?claude/i, 'a "Generated with Claude" line'],
	[/🤖\s*generated with/i, 'a "Generated with" attribution line'],
];

function attributionIn(line: string, shell: ShellFindings): GuardResult {
	if (!shell.publishesText) return { blocked: false };
	if (shell.textFromFile) {
		return { blocked: true, reason: UNREADABLE_MESSAGE };
	}
	const unquoted = shell.unquoted.join("\n");
	const credit = CREDIT_LINES.find(
		([pattern]) => pattern.test(line) || pattern.test(unquoted),
	);
	return credit === undefined ? { blocked: false } : creditRefusal(credit[1]);
}

function creditRefusal(credit: string): GuardResult {
	return {
		blocked: true,
		reason: `The text of this commit or merge request command contains ${credit}. This repository does not allow a commit or merge request description to credit any AI or tool. Delete that line and run the command again.`,
	};
}

export function isAttributionViolation(line: string): GuardResult {
	if (line === "") return { blocked: false };
	return attributionIn(line, inspectShell(line));
}

const CLI_MERGE_OR_CLOSE_MR =
	/\bglab\s+mr\s+(?:merge|accept|close|approve|delete|del)\b/i;
const CLI_MERGE_OR_CLOSE_PR = /\bgh\s+pr\s+(?:merge|close)\b/i;
// Claude Code names MCP tools mcp__<server>__<tool>, and \b does not match
// between "_" and a letter, so tool names are bounded by alphanumerics instead.
const TRACKER_WRITE_TOOL =
	/(?<![A-Za-z0-9])(?:transitionJiraIssue|editJiraIssue|executeWrite|executeDestructive)(?![A-Za-z0-9])/i;
const MR_ACCEPT_OR_REVIEW_TOOL =
	/(?<![A-Za-z0-9])(?:accept_merge_request|save_merge_request_review)(?![A-Za-z0-9])/i;
const MR_SAVE_TOOL = /(?<![A-Za-z0-9])save_merge_request(?![A-Za-z0-9])/i;
const MR_CLOSE_STATE = /"state_event"\s*:\s*"close"|state_event[=:]\s*close/i;
const WORK_ITEM_SAVE_TOOL = /(?<![A-Za-z0-9])save_work_item(?![A-Za-z0-9])/i;
const WORK_ITEM_STATE = /"(?:state|status)"\s*:|(?:state|status)[=:]/i;

// Checked in this order; the first match supplies the reason. Each pair must
// both match; the patterns are tested separately so neither rescans the text.
const REFUSALS: ReadonlyArray<readonly [RegExp, RegExp | null, string]> = [
	[CLI_MERGE_OR_CLOSE_MR, null, HUMAN_OWNED_MERGE],
	[CLI_MERGE_OR_CLOSE_PR, null, HUMAN_OWNED_MERGE],
	[TRACKER_WRITE_TOOL, null, HUMAN_OWNED_TICKET],
	[MR_ACCEPT_OR_REVIEW_TOOL, null, HUMAN_OWNED_MERGE],
	[MR_SAVE_TOOL, MR_CLOSE_STATE, HUMAN_OWNED_MERGE],
	[WORK_ITEM_SAVE_TOOL, WORK_ITEM_STATE, HUMAN_OWNED_TICKET],
];

const WRITE_METHOD =
	/(?:^|\s)(?:--method|--request|-[a-zA-Z]*X)[\s=]*["']?(POST|PUT|PATCH|DELETE)\b/i;
const ANY_METHOD = /(?:^|\s)(?:--method|--request|-[a-zA-Z]*X)/;
const API_FIELD_FLAG =
	/(?:^|\s)(?:-[fF]\S*|--(?:field|raw-field|input)(?:\s|=|$))/;
const FORGE_API_CALL = /\b(?:glab|gh)\s+api\b/i;
const HTTP_CLIENT = /(?:^|[\s;&|(])(?:curl|http|https|xh|xhs|wget)\s/i;
const HTTP_BODY_FLAG =
	/(?:^|\s)(?:-[a-zA-Z]*[dFT]|--(?:data(?:-[\w]+)?|json|form|post-data|post-file|upload-file)(?:\s|=|$))/;
const HTTP_GET_FLAG = /(?:^|\s)(?:-G|--get)\b/;
const HTTPIE_METHOD = /\s(?:POST|PUT|PATCH|DELETE)\s+\S/;
const MR_MERGE_ENDPOINT = /merge_requests\/[^\s/?]+\/merge(?:\b|\/|\?|"|$)/i;
const PR_MERGE_ENDPOINT = /pulls\/[^\s/?]+\/merge(?:\b|\/|\?|"|$)/i;
const MR_APPROVE_ENDPOINT =
	/merge_requests\/[^\s/?]+\/(?:un)?approve(?![A-Za-z0-9_-])/i;
const PR_REVIEW_ENDPOINT = /pulls\/[^\s/?]+\/reviews(?![A-Za-z0-9_-])/i;
const APPROVE_EVENT = /event["'\s]*[=:]\s*["']?APPROVE\b/i;
const DISCUSSION_ENDPOINT = /discussions\/[^\s/?]+/i;
const RESOLVED_TRUE = /resolved["'\s]*[=:]\s*["']?true\b/i;
// The resource itself, not a sub-resource such as /notes or /comments.
const CLOSABLE_ENDPOINT =
	/(?:merge_requests|pulls|issues)\/[^\s/?"']+(?=[\s"'?]|$)/i;
// The field may be attached to its flag, as in -fstate=closed.
const CLOSE_FIELD =
	/(?:^|[^A-Za-z0-9_]|-[fF])(?:state_event["'\s]*[=:]\s*["']?close|state["'\s]*[=:]\s*["']?closed)/i;
// A request body the guard cannot read: from a file or from standard input.
const UNREADABLE_BODY =
	/(?:^|\s)--input(?:\s|=)|(?:^|\s)(?:-[a-zA-Z]*d|--data(?:-[\w]+)?|--json)[\s=]*["']?@|(?:^|\s)(?:-[fF]|--(?:raw-)?field)[\s=]*["']?[\w.-]+=@|(?:^|\s)(?:-T|--upload-file)\s/;
const GRAPHQL_CALL = /\bgraphql\b/i;
const GRAPHQL_MUTATION =
	/\b(?:mergePullRequest|closePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|closeIssue|resolveReviewThread|mergeRequestAccept|mergeRequestSetAutoMerge|discussionToggleResolve)\b|\bstateEvent\s*:\s*["']?CLOSE/i;
const GRAPHQL_CLOSED = /\bCLOSED\b/;
const GRAPHQL_APPROVE = /\bAPPROVE\b/;
const GRAPHQL_CLOSE_MUTATION = /\b(?:updatePullRequest|updateIssue)\b/i;
const GRAPHQL_REVIEW_MUTATION =
	/\b(?:addPullRequestReview|submitPullRequestReview)\b/i;
// A query the guard cannot read: from a file or from a whole request body.
const GRAPHQL_UNREADABLE_QUERY =
	/(?:^|\s)(?:-[fF]\s*|--(?:raw-)?field[\s=]+)["']?query=@|(?:^|\s)--input(?:\s|=)/;
const JIRA_ISSUE_ENDPOINT = /\/rest\/api\/\d+\/issues?(?:\/|\?|$)/i;

function writesThroughApi(command: string): boolean {
	if (FORGE_API_CALL.test(command)) {
		if (WRITE_METHOD.test(command)) return true;
		return !ANY_METHOD.test(command) && API_FIELD_FLAG.test(command);
	}
	if (!HTTP_CLIENT.test(command)) return false;
	if (WRITE_METHOD.test(command) || HTTPIE_METHOD.test(command)) return true;
	return (
		!ANY_METHOD.test(command) &&
		!HTTP_GET_FLAG.test(command) &&
		HTTP_BODY_FLAG.test(command)
	);
}

function mergesOrClosesThroughGraphql(command: string): boolean {
	if (!GRAPHQL_CALL.test(command)) return false;
	return (
		GRAPHQL_MUTATION.test(command) ||
		(GRAPHQL_CLOSE_MUTATION.test(command) && GRAPHQL_CLOSED.test(command)) ||
		(GRAPHQL_REVIEW_MUTATION.test(command) && GRAPHQL_APPROVE.test(command)) ||
		GRAPHQL_UNREADABLE_QUERY.test(command)
	);
}

function mergesOrClosesThroughApi(command: string): boolean {
	const callsApi = FORGE_API_CALL.test(command) || HTTP_CLIENT.test(command);
	if (callsApi && mergesOrClosesThroughGraphql(command)) return true;
	if (!writesThroughApi(command)) return false;
	const merges =
		MR_MERGE_ENDPOINT.test(command) ||
		PR_MERGE_ENDPOINT.test(command) ||
		MR_APPROVE_ENDPOINT.test(command);
	if (merges) return true;
	const closable = CLOSABLE_ENDPOINT.test(command);
	const review = PR_REVIEW_ENDPOINT.test(command);
	const discussion = DISCUSSION_ENDPOINT.test(command);
	return (
		(closable && CLOSE_FIELD.test(command)) ||
		(review && APPROVE_EVENT.test(command)) ||
		(discussion && RESOLVED_TRUE.test(command)) ||
		((closable || review || discussion) && UNREADABLE_BODY.test(command))
	);
}

function writesJiraIssue(command: string): boolean {
	return WRITE_METHOD.test(command) && JIRA_ISSUE_ENDPOINT.test(command);
}

function refusalIn(text: string): string | undefined {
	const refusal = REFUSALS.find(
		([pattern, also]) =>
			pattern.test(text) && (also === null || also.test(text)),
	);
	if (refusal) return refusal[2];
	if (mergesOrClosesThroughApi(text)) return HUMAN_OWNED_MERGE;
	if (writesJiraIssue(text)) return HUMAN_OWNED_TICKET;
	return undefined;
}

function mutationIn(command: string, shell: ShellFindings): GuardResult {
	const refuse = (reason: string): GuardResult => ({ blocked: true, reason });
	if (shell.cliMerge) return refuse(HUMAN_OWNED_MERGE);
	if (shell.ticketClose) return refuse(HUMAN_OWNED_TICKET);
	if (shell.forcePush) return refuse(NO_FORCE_PUSH);
	if (shell.hardReset) return refuse(NO_HARD_RESET);
	if (shell.alias) return refuse(NO_ALIAS);
	if (shell.substitution) return refuse(NO_SUBSTITUTION);
	if (shell.cliExpansion) return refuse(NO_CLI_EXPANSION);
	const reason = refusalIn(command) ?? refusalIn(shell.unquoted.join("\n"));
	if (reason !== undefined) return refuse(reason);
	if (shell.tooDeep) return refuse(TOO_DEEP);
	return { blocked: false };
}

export function decideCommand(command: string): GuardResult {
	return mutationIn(command, inspectShell(command));
}

export function isForbiddenMutation(command: string): GuardResult {
	return decideCommand(command);
}

export function evaluateCommand(command: string): GuardResult {
	if (command === "") return { blocked: false };
	const shell = inspectShell(command);
	const mutation = mutationIn(command, shell);
	if (mutation.blocked) return mutation;
	return attributionIn(command, shell);
}

// A host can expose its own pull request tool beside the shell and MCP tools.
// Its verb and target state travel in structured fields, so the call is judged
// from those fields and its description text is only checked for attribution.
const NATIVE_PR_TOOL = /managepullrequest$/;
const NATIVE_PR_SAFE_ACTIONS = new Set([
	"create_pr",
	"update_pr",
	"get_ci_status",
	"set_pr_status",
]);
const NATIVE_PR_TEXT_ACTIONS = new Set(["create_pr", "update_pr"]);
// Keys compare in a normal form, lower case with no punctuation, so
// auto_merge, autoMerge, and Auto-Merge are one key.
const NATIVE_PR_MERGE_KEY = /automerge|^merge|^enablemerge/;
const NATIVE_PR_MERGE_SETTING =
	/^merge(?:commit|message|title|method|strategy)/;
const NATIVE_PR_CLOSE_KEY = /^(?:close|abandon)/;
const NATIVE_PR_STATE_KEYS = new Set(["status", "state", "stateevent"]);
const NATIVE_PR_MAX_DEPTH = 6;
const NATIVE_PR_OPEN = "open";

function recordIn(toolInput: unknown): Record<string, unknown> | undefined {
	let decoded = toolInput;
	if (typeof decoded === "string") {
		try {
			decoded = JSON.parse(decoded);
		} catch {
			return undefined;
		}
	}
	const isRecord =
		typeof decoded === "object" && decoded !== null && !Array.isArray(decoded);
	return isRecord ? (decoded as Record<string, unknown>) : undefined;
}

function isSet(value: unknown): boolean {
	return (
		value !== false && value !== null && value !== undefined && value !== ""
	);
}

const normalKey = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");

// True when any key at any depth asks for a merge or a close, or holds a
// state other than open. A payload nested deeper than the limit cannot be read,
// so it counts as a refusal.
function movesPullRequest(value: unknown, depth: number): boolean {
	if (typeof value !== "object" || value === null) return false;
	if (depth > NATIVE_PR_MAX_DEPTH) return true;
	const children = Array.isArray(value) ? value : Object.values(value);
	if (!Array.isArray(value)) {
		for (const [rawKey, child] of Object.entries(value)) {
			const key = normalKey(rawKey);
			const merges =
				NATIVE_PR_MERGE_KEY.test(key) &&
				!NATIVE_PR_MERGE_SETTING.test(key) &&
				isSet(child);
			const closes = NATIVE_PR_CLOSE_KEY.test(key) && isSet(child);
			const state = NATIVE_PR_STATE_KEYS.has(key) && child !== NATIVE_PR_OPEN;
			if (merges || closes || state) return true;
		}
	}
	return children.some((child) => movesPullRequest(child, depth + 1));
}

export function nativePullRequestDecision(
	toolName: string,
	toolInput: unknown,
): GuardResult | undefined {
	if (!NATIVE_PR_TOOL.test(normalKey(toolName))) return undefined;
	const refuse: GuardResult = { blocked: true, reason: HUMAN_OWNED_MERGE };
	const input = recordIn(toolInput);
	if (input === undefined) return refuse;
	const { action } = input;
	if (typeof action !== "string" || !NATIVE_PR_SAFE_ACTIONS.has(action)) {
		return refuse;
	}
	if (movesPullRequest(input, 0)) return refuse;
	if (action === "set_pr_status") {
		return input.status === NATIVE_PR_OPEN ? { blocked: false } : refuse;
	}
	if (!NATIVE_PR_TEXT_ACTIONS.has(action)) return { blocked: false };
	const text = [input.title, input.body]
		.filter((value): value is string => typeof value === "string")
		.join("\n");
	const credit = CREDIT_LINES.find(([pattern]) => pattern.test(text));
	return credit === undefined ? { blocked: false } : creditRefusal(credit[1]);
}

export type GuardProtocol = "claude" | "cursor" | "codex";

export function parseGuardProtocol(argv: string[]): GuardProtocol {
	const at = argv.indexOf("--protocol");
	const value = at >= 0 ? argv[at + 1] : undefined;
	if (value === "cursor") return "cursor";
	if (value === "codex") return "codex";
	return "claude";
}

function shellCommandIn(toolInput: unknown): string | undefined {
	if (typeof toolInput === "string") {
		let decoded: unknown;
		try {
			decoded = JSON.parse(toolInput);
		} catch {
			return undefined;
		}
		return shellCommandIn(decoded);
	}
	const isRecord =
		typeof toolInput === "object" &&
		toolInput !== null &&
		!Array.isArray(toolInput);
	if (!isRecord) return undefined;
	const { command } = toolInput as { command?: unknown };
	if (typeof command !== "string" || command === "") return undefined;
	return command;
}

type Payload =
	| { ok: true; command: string; verdict?: GuardResult }
	| { ok: false; reason: string };

const MALFORMED_PAYLOAD =
	"The guard payload is malformed, so the guard refuses instead of allowing the call.";
const PAYLOAD_WITHOUT_COMMAND =
	"The guard payload carries no command, so the guard refuses instead of allowing the call.";

export function commandFromPayload(raw: string): Payload {
	let payload: { command?: unknown; tool_name?: unknown; tool_input?: unknown };
	let toolName: string;
	try {
		payload = JSON.parse(raw);
		toolName = typeof payload.tool_name === "string" ? payload.tool_name : "";
	} catch {
		return { ok: false, reason: MALFORMED_PAYLOAD };
	}
	// Every tool other than the shell is judged on its name plus its encoded
	// input, so MCP writes meet the same refusals as CLI commands.
	if (toolName !== "" && toolName !== "Shell" && toolName !== "Bash") {
		const input = payload.tool_input;
		const encoded =
			typeof input === "string" ? input : JSON.stringify(input ?? {});
		const tool = toolName.replace(/^mcp__.+?__/, "");
		const command = `${tool} ${encoded}`;
		const verdict = nativePullRequestDecision(toolName, input);
		return verdict === undefined
			? { ok: true, command }
			: { ok: true, command, verdict };
	}
	const command =
		shellCommandIn(payload.tool_input) ??
		(typeof payload.command === "string" && payload.command !== ""
			? payload.command
			: undefined);
	if (command === undefined) {
		return { ok: false, reason: PAYLOAD_WITHOUT_COMMAND };
	}
	return { ok: true, command };
}

export function formatGuardStdout(
	protocol: GuardProtocol,
	result: GuardResult,
): string {
	const reason = result.reason ?? "Command refused.";
	if (protocol === "cursor") {
		if (!result.blocked) return JSON.stringify({ permission: "allow" });
		return JSON.stringify({
			permission: "deny",
			user_message: reason,
			agent_message: reason,
		});
	}
	if (!result.blocked) return "";
	const hookSpecificOutput = {
		hookEventName: "PreToolUse",
		permissionDecision: "deny",
		permissionDecisionReason: reason,
	};
	return JSON.stringify({ hookSpecificOutput });
}

export function evaluatePayload(raw: string): GuardResult {
	const payload = commandFromPayload(raw);
	if (!payload.ok) return { blocked: true, reason: payload.reason };
	return payload.verdict ?? evaluateCommand(payload.command);
}

if (import.meta.main) {
	const protocol = parseGuardProtocol(process.argv.slice(2));
	const verdict = evaluatePayload(await Bun.stdin.text());
	const stdout = formatGuardStdout(protocol, verdict);
	if (stdout !== "") console.log(stdout);
	process.exit(0);
}
