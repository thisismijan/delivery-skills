import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	readFileSync,
	readdirSync,
	statSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export const MAX_CANDIDATES = 25;
const MAX_DEPTH = 2;
const SKIPPED_NAMES = new Set([
	"node_modules",
	"vendor",
	"dist",
	"build",
	"target",
]);

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const WORKSPACE_DISCOVER_INVOCATION = "scripts/workspace-repos.ts discover <cwd>";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const WORKSPACE_RESOLVE_INVOCATION = "scripts/workspace-repos.ts resolve <cwd> [<pick> [<listId>]]";

export type Candidate = {
	path: string;
	name: string;
	hasDeliveryState: boolean;
};

export type WorkspaceDiscovery =
	| { state: "repo"; repoRoot: string }
	| {
			state: "choose" | "none";
			workspace: string;
			candidates: Candidate[];
			truncated: boolean;
			listId: string;
			question: string;
	  }
	| { state: "stop"; reason: string };

export type WorkspaceResolution =
	| { state: "repo"; repoRoot: string }
	| { state: "stop"; reason: string };

type Marker = { kind: "ok" } | { kind: "dangling"; gitdir: string };

function marker(dir: string): Marker | null {
	const git = join(dir, ".git");
	let stat: ReturnType<typeof statSync>;
	try {
		stat = statSync(git);
	} catch {
		return null;
	}
	if (stat.isDirectory()) return { kind: "ok" };
	if (!stat.isFile()) return null;
	let first: string;
	try {
		first = readFileSync(git, "utf8").split("\n")[0] ?? "";
	} catch {
		return { kind: "dangling", gitdir: git };
	}
	const target = first.match(/^gitdir:\s*(.+?)\s*$/)?.[1];
	if (!target) return { kind: "dangling", gitdir: git };
	const gitdir = resolve(dir, target);
	return existsSync(gitdir) ? { kind: "ok" } : { kind: "dangling", gitdir };
}

function danglingReason(dir: string, gitdir: string): string {
	return `${dir} is a linked work tree whose git directory ${gitdir} does not exist, so it is not a usable repository.`;
}

type Found =
	| { kind: "root"; repoRoot: string }
	| { kind: "dangling"; reason: string }
	| { kind: "none" };

function findWorkTree(start: string): Found {
	let dir = resolve(start);
	for (;;) {
		const found = marker(dir);
		if (found?.kind === "ok") return { kind: "root", repoRoot: dir };
		if (found?.kind === "dangling") {
			return { kind: "dangling", reason: danglingReason(dir, found.gitdir) };
		}
		const parent = dirname(dir);
		if (parent === dir) return { kind: "none" };
		dir = parent;
	}
}

function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

function scan(workspace: string): {
	candidates: Candidate[];
	truncated: boolean;
} {
	const candidates: Candidate[] = [];
	let truncated = false;
	const visit = (dir: string, prefix: string, depth: number): void => {
		let names: string[];
		try {
			names = readdirSync(dir).sort();
		} catch {
			return;
		}
		for (const entry of names) {
			if (truncated) return;
			if (entry.startsWith(".") || SKIPPED_NAMES.has(entry)) continue;
			const path = join(dir, entry);
			let stat: ReturnType<typeof lstatSync>;
			try {
				stat = lstatSync(path);
			} catch {
				continue;
			}
			if (!stat.isDirectory()) continue;
			const found = marker(path);
			const name = prefix ? `${prefix}/${entry}` : entry;
			if (found?.kind === "ok") {
				if (candidates.length >= MAX_CANDIDATES) {
					truncated = true;
					return;
				}
				candidates.push({
					path,
					name,
					hasDeliveryState: existsSync(join(path, ".delivery")),
				});
			} else if (found === null && depth < MAX_DEPTH) {
				visit(path, name, depth + 1);
			}
		}
	};
	visit(workspace, "", 1);
	return { candidates, truncated };
}

function listIdOf(candidates: Candidate[]): string {
	return createHash("sha256")
		.update(candidates.map((candidate) => candidate.path).join("\n"))
		.digest("hex")
		.slice(0, 12);
}

type Listing = {
	candidates: Candidate[];
	truncated: boolean;
	enclosing: string | null;
};

function listing(workspace: string, here: Found): Listing | null {
	if (here.kind === "none") return { ...scan(workspace), enclosing: null };
	if (here.kind !== "root" || here.repoRoot === workspace) return null;
	const nested = scan(workspace);
	if (nested.candidates.length === 0) return null;
	const enclosing: Candidate = {
		path: here.repoRoot,
		name: `${basename(here.repoRoot)} (enclosing)`,
		hasDeliveryState: existsSync(join(here.repoRoot, ".delivery")),
	};
	const all = [enclosing, ...nested.candidates];
	return {
		candidates: all.slice(0, MAX_CANDIDATES),
		truncated: nested.truncated || all.length > MAX_CANDIDATES,
		enclosing: here.repoRoot,
	};
}

function buildQuestion(
	state: "choose" | "none",
	workspace: string,
	candidates: Candidate[],
	truncated: boolean,
	enclosing: string | null,
): string {
	if (state === "none") {
		return `No git repository was found under ${workspace}. Delivery never clones a repository. Reply with the path of an existing local repository, or start the session inside one. Delivery checks and changes nothing until you answer.`;
	}
	const lines = candidates.map((candidate, index) => {
		const hint = candidate.hasDeliveryState ? ", has delivery state" : "";
		return `${index + 1}. ${candidate.name} (${candidate.path}${hint})`;
	});
	const cap = truncated
		? [`The list is truncated at ${MAX_CANDIDATES} repositories.`]
		: [];
	return [
		enclosing
			? `${workspace} is inside the repository ${enclosing} and also holds other repositories. Delivery found these:`
			: `No git repository is open here. Delivery found these repositories under ${workspace}:`,
		...lines,
		...cap,
		"Delivery never clones a repository. Reply with a number, a name, or the path of another local repository, and confirm the one delivery should use. Delivery checks and changes nothing until you answer.",
	].join("\n");
}

export function discoverWorkspace(cwd: string): WorkspaceDiscovery {
	const workspace = resolve(cwd);
	if (!isDirectory(workspace)) {
		return { state: "stop", reason: `${workspace} is not a directory.` };
	}
	const found = findWorkTree(workspace);
	if (found.kind === "dangling") return { state: "stop", reason: found.reason };
	const listed = listing(workspace, found);
	if (found.kind === "root" && listed === null) {
		return { state: "repo", repoRoot: found.repoRoot };
	}
	const { candidates, truncated, enclosing } = listed ?? {
		candidates: [],
		truncated: false,
		enclosing: null,
	};
	const state = candidates.length === 0 ? "none" : "choose";
	return {
		state,
		workspace,
		candidates,
		truncated,
		listId: listIdOf(candidates),
		question: buildQuestion(state, workspace, candidates, truncated, enclosing),
	};
}

function expandHome(pick: string): string | null {
	if (pick !== "~" && !pick.startsWith("~/")) return pick;
	const home = process.env.HOME ?? "";
	if (!isAbsolute(home)) return null;
	return pick === "~" ? home : join(home, pick.slice(2));
}

function stopped(reason: string): WorkspaceResolution {
	return { state: "stop", reason };
}

export function resolveWorkspace(
	cwd: string,
	pick?: string,
	listId?: string,
): WorkspaceResolution {
	const workspace = resolve(cwd);
	if (!isDirectory(workspace)) {
		return stopped(`${workspace} is not a directory.`);
	}
	const answer = (pick ?? "").trim();
	const here = findWorkTree(workspace);
	if (answer === "") {
		if (here.kind === "dangling") return stopped(here.reason);
		if (here.kind === "root" && listing(workspace, here) === null) {
			return { state: "repo", repoRoot: here.repoRoot };
		}
		return stopped(
			"No repository was chosen. Run discovery and answer its question.",
		);
	}

	const scanned = listing(workspace, here);
	if (/^\d+$/.test(answer)) {
		if (!scanned) {
			return stopped(
				`'${answer}' is a list number, but no list was shown for a session directory inside a repository. Name a path instead.`,
			);
		}
		if (!listId) {
			return stopped(
				`'${answer}' needs the list identifier from the discovery output, so the list that was shown can be checked.`,
			);
		}
		if (listId !== listIdOf(scanned.candidates)) {
			return stopped(
				`The workspace changed since the list was shown, so '${answer}' may name another repository. Run discovery again.`,
			);
		}
		const chosen = scanned.candidates[Number(answer) - 1];
		if (!chosen) {
			return stopped(
				`'${answer}' is not a candidate number. Choose 1 to ${scanned.candidates.length}.`,
			);
		}
		return { state: "repo", repoRoot: chosen.path };
	}

	const trimmed = answer.length > 1 ? answer.replace(/\/+$/, "") : answer;
	const byName = scanned?.candidates.find(
		(candidate) => candidate.name === trimmed,
	);
	if (byName) return { state: "repo", repoRoot: byName.path };

	const expanded = expandHome(trimmed);
	if (expanded === null) {
		return stopped(
			`'${answer}' starts with ~ but the home directory is not set. Send the full path.`,
		);
	}
	const target = resolve(workspace, expanded);
	if (isDirectory(target)) {
		const found = findWorkTree(target);
		if (found.kind === "root")
			return { state: "repo", repoRoot: found.repoRoot };
		if (found.kind === "dangling") return stopped(found.reason);
	}
	return stopped(
		`'${answer}' is not a candidate number, a candidate name, or the path of a directory inside a git work tree.`,
	);
}

function usage(): never {
	console.error(
		`usage: ${WORKSPACE_DISCOVER_INVOCATION}\n       ${WORKSPACE_RESOLVE_INVOCATION}`,
	);
	process.exit(2);
}

if (import.meta.main) {
	const [operation, cwd, pick, listId] = process.argv.slice(2);
	if (!cwd || (operation !== "discover" && operation !== "resolve")) usage();
	const result =
		operation === "discover"
			? discoverWorkspace(cwd)
			: resolveWorkspace(cwd, pick, listId);
	console.log(JSON.stringify(result));
	process.exit(result.state === "repo" ? 0 : result.state === "stop" ? 1 : 3);
}
