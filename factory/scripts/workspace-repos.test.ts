import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	MAX_CANDIDATES,
	discoverWorkspace,
	resolveWorkspace,
} from "./workspace-repos";

let root: string;
let home: string;
const savedHome = process.env.HOME;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dsk-9-ws-"));
	home = mkdtempSync(join(tmpdir(), "dsk-9-home-"));
	process.env.HOME = home;
});

afterEach(() => {
	process.env.HOME = savedHome;
	rmSync(root, { recursive: true, force: true });
	rmSync(home, { recursive: true, force: true });
});

function repo(...segments: string[]): string {
	const dir = join(root, ...segments);
	mkdirSync(join(dir, ".git"), { recursive: true });
	return dir;
}

function workTree(gitdir: string, ...segments: string[]): string {
	const dir = join(root, ...segments);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, ".git"), `gitdir: ${gitdir}\n`);
	return dir;
}

function snapshot(dir: string): string[] {
	const out: string[] = [];
	const walk = (current: string) => {
		for (const name of readdirSync(current)) {
			const full = join(current, name);
			out.push(`${full}:${statSync(full).mtimeMs}`);
			if (statSync(full).isDirectory()) walk(full);
		}
	};
	walk(dir);
	return out.sort();
}

function cli(...args: string[]) {
	const proc = Bun.spawnSync(
		["bun", join(import.meta.dir, "workspace-repos.ts"), ...args],
		{ env: { ...process.env, HOME: home } },
	);
	const stdout = proc.stdout.toString();
	return {
		code: proc.exitCode,
		json: stdout.trim() ? JSON.parse(stdout) : null,
	};
}

function chosen(cwd: string) {
	const found = discoverWorkspace(cwd);
	if (found.state !== "choose")
		throw new Error(`expected choose: ${found.state}`);
	return found;
}

describe("workspace discovery", () => {
	test("A workspace root with several repositories lists them and asks once", () => {
		const alpha = repo("alpha");
		const beta = repo("group", "beta");
		const before = snapshot(root);
		const found = chosen(root);
		expect(found.candidates.map((c) => c.name)).toEqual([
			"alpha",
			"group/beta",
		]);
		expect(found.candidates.map((c) => c.path)).toEqual([alpha, beta]);
		for (const c of found.candidates) {
			expect(found.question).toContain(c.name);
			expect(found.question).toContain(c.path);
		}
		expect(found.question).toContain("Reply with");
		expect(found.truncated).toBe(false);
		expect(snapshot(root)).toEqual(before);
		const out = cli("discover", root);
		expect(out.code).toBe(3);
		expect(out.json.state).toBe("choose");
		expect(out.json.listId).toBe(found.listId);
	});

	test("A session directory outside any repository with no repository beneath it asks for a path", () => {
		mkdirSync(join(root, "plain", "deeper"), { recursive: true });
		const before = snapshot(root);
		const found = discoverWorkspace(root);
		expect(found.state).toBe("none");
		if (found.state !== "none") return;
		expect(found.candidates).toEqual([]);
		expect(found.question).toContain("never clones");
		expect(found.question).toContain("path");
		expect(snapshot(root)).toEqual(before);
		expect(cli("discover", root).code).toBe(3);
	});

	test("A single candidate still needs the operator's confirmation", () => {
		const only = repo("only");
		const found = discoverWorkspace(root);
		expect(found.state).toBe("choose");
		if (found.state !== "choose") return;
		expect(found.candidates.map((c) => c.path)).toEqual([only]);
		expect(found.question).toContain("confirm");
		expect(cli("discover", root).code).toBe(3);
	});

	test("A session directory inside a repository resolves without a question", () => {
		const app = repo("app");
		mkdirSync(join(app, "src", "deep"), { recursive: true });
		for (const cwd of [app, join(app, "src", "deep")]) {
			expect(discoverWorkspace(cwd)).toEqual({ state: "repo", repoRoot: app });
			expect(resolveWorkspace(cwd)).toEqual({ state: "repo", repoRoot: app });
		}
		const out = cli("discover", join(app, "src"));
		expect(out.code).toBe(0);
		expect(out.json).toEqual({ state: "repo", repoRoot: app });
	});

	test("A folder of linked work trees lists each work tree", () => {
		const real = join(root, "main-gitdir");
		mkdirSync(real, { recursive: true });
		const one = workTree(real, "trees", "one");
		const two = workTree(real, "trees", "two");
		const found = chosen(join(root, "trees"));
		expect(found.candidates.map((c) => c.path)).toEqual([one, two]);
	});

	test("A linked work tree whose git directory is gone is not a repository", () => {
		const gone = join(root, "missing-gitdir");
		const dead = workTree(gone, "trees", "dead");
		const live = repo("trees", "live");
		const listed = chosen(join(root, "trees"));
		expect(listed.candidates.map((c) => c.path)).toEqual([live]);
		const stopped = discoverWorkspace(dead);
		expect(stopped.state).toBe("stop");
		if (stopped.state !== "stop") return;
		expect(stopped.reason).toContain("git directory");
		expect(stopped.reason).toContain(gone);
		const out = cli("discover", dead);
		expect(out.code).toBe(1);
		expect(out.json.state).toBe("stop");
	});

	test("Dependency and hidden folders and nested repositories are not candidates", () => {
		const first = repo("repo");
		repo("repo", "nested");
		repo("node_modules", "dep");
		repo("vendor", "lib");
		repo(".hidden", "x");
		repo("a", "b", "c");
		const outside = mkdtempSync(join(tmpdir(), "dsk-9-out-"));
		mkdirSync(join(outside, ".git"), { recursive: true });
		symlinkSync(outside, join(root, "linked"));
		try {
			const found = chosen(root);
			expect(found.candidates.map((c) => c.path)).toEqual([first]);
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
	});

	test("A candidate reports whether it holds delivery state", () => {
		const withState = repo("with");
		mkdirSync(join(withState, ".delivery"));
		repo("without");
		const found = chosen(root);
		expect(
			Object.fromEntries(
				found.candidates.map((c) => [c.name, c.hasDeliveryState]),
			),
		).toEqual({ with: true, without: false });
	});

	test("A very large workspace is capped and says so", () => {
		const names: string[] = [];
		for (let i = 1; i <= MAX_CANDIDATES + 2; i++) {
			const name = `r${String(i).padStart(2, "0")}`;
			names.push(name);
			repo(name);
		}
		const found = chosen(root);
		expect(found.candidates).toHaveLength(MAX_CANDIDATES);
		expect(found.candidates.map((c) => c.name)).toEqual(
			names.slice(0, MAX_CANDIDATES),
		);
		expect(found.truncated).toBe(true);
		expect(found.question).toContain("truncated");
	});
});

describe("workspace resolution", () => {
	test("A number, a name, or a path selects a repository", () => {
		const first = repo("first");
		const second = repo("second");
		const elsewhere = mkdtempSync(join(tmpdir(), "dsk-9-else-"));
		mkdirSync(join(elsewhere, ".git"));
		try {
			const found = chosen(root);
			expect(resolveWorkspace(root, "2", found.listId)).toEqual({
				state: "repo",
				repoRoot: second,
			});
			expect(resolveWorkspace(root, "first")).toEqual({
				state: "repo",
				repoRoot: first,
			});
			expect(resolveWorkspace(root, elsewhere)).toEqual({
				state: "repo",
				repoRoot: elsewhere,
			});
			mkdirSync(join(elsewhere, "pkg"));
			expect(resolveWorkspace(root, join(elsewhere, "pkg"))).toEqual({
				state: "repo",
				repoRoot: elsewhere,
			});
			expect(resolveWorkspace(root, "first/").state).toBe("repo");
			const out = cli("resolve", root, "2", found.listId);
			expect(out.code).toBe(0);
			expect(out.json).toEqual({ state: "repo", repoRoot: second });
		} finally {
			rmSync(elsewhere, { recursive: true, force: true });
		}
	});

	test("A named path overrides a session directory that is already inside a repository", () => {
		const inside = repo("inside");
		const other = repo("other");
		expect(resolveWorkspace(inside)).toEqual({
			state: "repo",
			repoRoot: inside,
		});
		expect(resolveWorkspace(inside, other)).toEqual({
			state: "repo",
			repoRoot: other,
		});
		expect(resolveWorkspace(inside, "3", "abc").state).toBe("stop");
	});

	test("A workspace under an enclosing repository still lists the repositories it holds", () => {
		mkdirSync(join(root, ".git"), { recursive: true });
		const first = repo("work", "aaa");
		const second = repo("work", "bbb");
		const work = join(root, "work");
		const found = discoverWorkspace(work);
		if (found.state !== "choose") throw new Error(JSON.stringify(found));
		expect(found.candidates.map((candidate) => candidate.path)).toEqual([
			root,
			first,
			second,
		]);
		expect(found.question).toContain("inside the repository");
		expect(resolveWorkspace(work, "2", found.listId)).toEqual({
			state: "repo",
			repoRoot: first,
		});
		expect(resolveWorkspace(work, "1", found.listId)).toEqual({
			state: "repo",
			repoRoot: root,
		});
	});

	test("An empty answer for a workspace that needs a choice stops closed", () => {
		mkdirSync(join(root, ".git"), { recursive: true });
		repo("work", "aaa");
		expect(resolveWorkspace(join(root, "work"), "").state).toBe("stop");
	});

	test("The cap is reported when the enclosing repository makes the list one too long", () => {
		mkdirSync(join(root, ".git"), { recursive: true });
		for (let i = 0; i < 25; i++) {
			repo("work", `r${String(i).padStart(2, "0")}`);
		}
		const found = discoverWorkspace(join(root, "work"));
		if (found.state !== "choose") throw new Error(JSON.stringify(found));
		expect(found.candidates).toHaveLength(25);
		expect(found.truncated).toBe(true);
		expect(found.question).toContain("truncated at 25");
	});

	test("An enclosing repository counts against the cap and has its own name", () => {
		mkdirSync(join(root, ".git"), { recursive: true });
		for (let i = 0; i < 30; i++) {
			repo("work", `r${String(i).padStart(2, "0")}`);
		}
		const found = discoverWorkspace(join(root, "work"));
		if (found.state !== "choose") throw new Error(JSON.stringify(found));
		expect(found.candidates).toHaveLength(25);
		expect(found.truncated).toBe(true);
		expect(found.candidates[0]?.name).toContain("(enclosing)");
	});

	test("A subdirectory or root of a repository that holds no other repository resolves without a question", () => {
		mkdirSync(join(root, ".git"), { recursive: true });
		mkdirSync(join(root, "src", "deep"), { recursive: true });
		expect(discoverWorkspace(join(root, "src"))).toEqual({
			state: "repo",
			repoRoot: root,
		});
		repo("nested");
		expect(discoverWorkspace(root)).toEqual({ state: "repo", repoRoot: root });
	});

	test("A home-relative path selects a repository", () => {
		const app = join(home, "code", "app");
		mkdirSync(join(app, ".git"), { recursive: true });
		repo("anchor");
		expect(resolveWorkspace(root, "~/code/app")).toEqual({
			state: "repo",
			repoRoot: app,
		});
	});

	test("A home-relative path stops closed when no home directory is set", () => {
		repo("code", "app");
		repo("anchor");
		process.env.HOME = "";
		expect(resolveWorkspace(root, "~/code/app").state).toBe("stop");
		expect(resolveWorkspace(root, "~").state).toBe("stop");
	});

	test("A numbered answer for a list that has since changed stops closed", () => {
		repo("bbb");
		repo("ccc");
		const shown = chosen(root);
		repo("aaa");
		const result = resolveWorkspace(root, "1", shown.listId);
		expect(result.state).toBe("stop");
		if (result.state !== "stop") return;
		expect(result.reason).toContain("changed");
		const out = cli("resolve", root, "1", shown.listId);
		expect(out.code).toBe(1);
	});

	test("A number without a list identifier stops closed", () => {
		repo("one");
		repo("two");
		const result = resolveWorkspace(root, "1");
		expect(result.state).toBe("stop");
		if (result.state !== "stop") return;
		expect(result.reason).toContain("list");
		expect(cli("resolve", root, "1").code).toBe(1);
	});

	test("An answer that names no repository stops closed", () => {
		repo("one");
		repo("two");
		const shown = chosen(root);
		const plain = join(root, "plain");
		mkdirSync(plain);
		const before = snapshot(root);
		for (const answer of ["9", "nonesuch", plain]) {
			const result = resolveWorkspace(root, answer, shown.listId);
			expect(result.state).toBe("stop");
			if (result.state !== "stop") return;
			expect(result.reason).toContain(answer);
			expect("question" in result).toBe(false);
		}
		const out = cli("resolve", root, "nonesuch", shown.listId);
		expect(out.code).toBe(1);
		expect(out.json.state).toBe("stop");
		expect(snapshot(root)).toEqual(before);
	});

	test("A usage mistake exits with code 2", () => {
		expect(cli().code).toBe(2);
		expect(cli("discover").code).toBe(2);
		expect(cli("bogus", root).code).toBe(2);
	});
});
