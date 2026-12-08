import { afterEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxDoctorCheck } from "./doctor";
import {
	type EngineRun,
	SANDBOX_PATH,
	type SandboxConfig,
	type SandboxHost,
	checkSandbox,
	confirmSandbox,
	containerName,
	planSandbox,
	protectedGitPaths,
	runSandbox,
	stopSandbox,
} from "./sandbox-run";

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) {
		rmSync(root, { recursive: true, force: true });
	}
});

function git(cwd: string, ...args: string[]): void {
	const proc = Bun.spawnSync(["git", ...args], {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@example.invalid",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@example.invalid",
		},
	});
	if (proc.exitCode !== 0) {
		throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`);
	}
}

function repo(): {
	base: string;
	root: string;
	worktree: string;
	state: string;
} {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-run-")));
	roots.push(base);
	const root = join(base, "repo");
	mkdirSync(root);
	git(root, "init", "--quiet", "-b", "main");
	git(root, "config", "commit.gpgsign", "false");
	writeFileSync(join(root, "README.md"), "hello\n");
	git(root, "add", "README.md");
	git(root, "commit", "--quiet", "-m", "init");
	const worktree = join(base, "wt");
	git(root, "worktree", "add", "--quiet", "--detach", worktree);
	const state = join(base, "state");
	mkdirSync(state);
	return { base, root, worktree, state };
}

const config: SandboxConfig = {
	version: 1,
	engine: "podman",
	image: "registry.example/worker:1",
	network: "none",
	env: ["MODEL_API_TOKEN"],
	setup: [["bun", "install", "--frozen-lockfile"]],
	worker: ["agent", "--print", "/delivery auto {key}"],
	approval: {
		who: "operator",
		words: "use that sandbox",
		at: "2026-10-29T00:00:00.000Z",
	},
};

function fakeHost(options: {
	onPath?: boolean;
	image?: boolean;
	createCode?: number;
	attachedCodes?: number[];
}): SandboxHost & { calls: string[][] } {
	const calls: string[][] = [];
	const codes = [...(options.attachedCodes ?? [])];
	return {
		calls,
		which: (name) => (options.onPath === false ? null : `/usr/bin/${name}`),
		engine(argv): EngineRun {
			calls.push(argv);
			if (argv[1] === "image") {
				return {
					code: options.image === false ? 1 : 0,
					stdout: "",
					stderr: "",
				};
			}
			if (argv[1] === "run") {
				return {
					code: options.createCode ?? 0,
					stdout: "",
					stderr: options.createCode ? "no space" : "",
				};
			}
			return { code: 0, stdout: "", stderr: "" };
		},
		async attached(argv) {
			calls.push(argv);
			return codes.shift() ?? 0;
		},
		uid: () => 1000,
		gid: () => 1000,
	};
}

function plan(
	r: ReturnType<typeof repo>,
	overrides: Partial<SandboxConfig> = {},
) {
	return planSandbox({
		repoRoot: r.root,
		worktreePath: r.worktree,
		stateRoot: r.state,
		runId: "run-7",
		key: "ABC-12",
		config: { ...config, ...overrides },
		enginePath: "/usr/bin/podman",
		uid: 1000,
		gid: 1000,
		factoryRoot: r.base,
	});
}

function pairs(argv: string[], flag: string): string[] {
	return argv.flatMap((arg, index) =>
		arg === flag && argv[index + 1] ? [argv[index + 1] as string] : [],
	);
}

test("confirm refuses a config the operator did not approve or that is malformed", () => {
	const r = repo();
	const { approval: _approval, ...unapproved } = config;
	expect(() => confirmSandbox(r.root, unapproved)).toThrow();
	expect(() =>
		confirmSandbox(r.root, { ...config, env: ["DELIVERY_WORKER_JOURNAL"] }),
	).toThrow(/set by the sandbox runner/);
	expect(() =>
		confirmSandbox(r.root, { ...config, env: ["A_TOKEN", "A_TOKEN"] }),
	).toThrow(/listed once/);
	expect(() =>
		confirmSandbox(r.root, { ...config, image: "img --privileged" }),
	).toThrow(/image reference/);
	expect(() =>
		confirmSandbox(r.root, { ...config, worker: ["agent", "--print"] }),
	).toThrow(/\{key\}/);
	expect(() => confirmSandbox(r.root, { ...config, engine: "lxc" })).toThrow();
	expect(existsSync(join(r.root, SANDBOX_PATH))).toBe(false);
});

test("check falls back to plain worktrees only when nothing was confirmed", () => {
	const r = repo();
	expect(checkSandbox(r.root, fakeHost({})).state).toBe("not-configured");
	mkdirSync(join(r.root, ".delivery"), { recursive: true });
	writeFileSync(join(r.root, SANDBOX_PATH), "{not json");
	expect(checkSandbox(r.root, fakeHost({})).state).toBe("unusable");
	writeFileSync(join(r.root, SANDBOX_PATH), JSON.stringify({ version: 1 }));
	expect(checkSandbox(r.root, fakeHost({}))).toMatchObject({
		state: "unusable",
		reasons: [expect.stringContaining("malformed")],
	});
});

test("check needs the engine on PATH and the image present locally", () => {
	const r = repo();
	confirmSandbox(r.root, config);
	expect(checkSandbox(r.root, fakeHost({ onPath: false }))).toMatchObject({
		state: "unusable",
		reasons: ["podman is not on PATH."],
	});
	expect(checkSandbox(r.root, fakeHost({ image: false }))).toMatchObject({
		state: "unusable",
		reasons: [expect.stringContaining("not available locally")],
	});
	expect(checkSandbox(r.root, fakeHost({}))).toMatchObject({
		state: "ready",
		engine: "podman",
		network: "none",
	});
});

test("the plan mounts only the worktree, its git data, the state, and the pack", () => {
	const r = repo();
	const p = plan(r);
	const workers = join(r.state, "workers", "run-7");
	const common = join(r.root, ".git");
	const gitDir = join(common, "worktrees", "wt");
	const readOnly = [
		join(common, "config"),
		join(common, "hooks"),
		join(common, "info"),
		join(common, "packed-refs"),
		join(gitDir, "commondir"),
		join(gitDir, "gitdir"),
		join(gitDir, "config.worktree"),
		join(r.worktree, ".git"),
		join(common, "HEAD"),
		join(common, "index"),
		join(common, "refs", "heads", "main"),
		join(common, "refs", "replace"),
	];
	expect(pairs(p.create, "--volume")).toEqual([
		`${r.worktree}:${r.worktree}:rw`,
		`${common}:${common}:rw`,
		`${common}/worktrees:${common}/worktrees:ro`,
		`${gitDir}:${gitDir}:rw`,
		`${common}/refs:${common}/refs:rw`,
		`${common}/refs/heads:${common}/refs/heads:rw`,
		...readOnly.map((path) => `${path}:${path}:ro`),
		`${r.state}:${r.state}:ro`,
		`${workers}:${workers}:rw`,
		`${r.base}:${r.base}:ro`,
	]);
	expect(existsSync(workers)).toBe(true);
	expect(pairs(p.create, "--network")).toEqual(["none"]);
	expect(p.create).toContain("ALL");
	expect(p.create).toContain("no-new-privileges");
	expect(pairs(p.create, "--user")).toEqual(["1000:1000"]);
	expect(p.create).not.toContain("--privileged");
});

test("the plan passes only allow-listed variables by name, never their values", () => {
	const r = repo();
	const env = pairs(plan(r).create, "--env");
	expect(env).toContain("MODEL_API_TOKEN");
	expect(env).toContain(
		`DELIVERY_WORKER_JOURNAL=${join(r.state, "workers", "run-7", "ABC-12.md")}`,
	);
	expect(env).toContain(`DELIVERY_STATE_ROOT=${r.state}`);
	expect(env.filter((entry) => !entry.includes("=")).sort()).toEqual([
		"MODEL_API_TOKEN",
	]);
});

test("the plan passes the run's level so a worker runs at the coordinator's level", () => {
	const r = repo();
	expect(pairs(plan(r).create, "--env")).not.toContainEqual(
		expect.stringMatching(/^DELIVERY_LEVEL=/),
	);
	const withLevel = planSandbox({
		repoRoot: r.root,
		worktreePath: r.worktree,
		stateRoot: r.state,
		runId: "run-7",
		key: "ABC-12",
		config,
		enginePath: "/usr/bin/podman",
		uid: 1000,
		gid: 1000,
		factoryRoot: r.base,
		level: "min",
	});
	expect(pairs(withLevel.create, "--env")).toContain("DELIVERY_LEVEL=min");
	expect(() =>
		confirmSandbox(r.root, { ...config, env: ["DELIVERY_LEVEL"] }),
	).toThrow(/set by the sandbox runner/);
});

test("open network leaves the engine default; setup and the worker run inside", () => {
	const r = repo();
	const p = plan(r, { network: "open" });
	expect(p.create).not.toContain("--network");
	expect(p.setup).toEqual([
		[
			"/usr/bin/podman",
			"exec",
			"--workdir",
			r.worktree,
			"delivery-run-7-abc-12",
			"bun",
			"install",
			"--frozen-lockfile",
		],
	]);
	expect(p.worker.slice(-3)).toEqual([
		"agent",
		"--print",
		"/delivery auto ABC-12",
	]);
	expect(p.remove).toEqual([
		"/usr/bin/podman",
		"rm",
		"--force",
		"delivery-run-7-abc-12",
	]);
});

test("the plan refuses the main checkout, foreign repositories, and bad names", () => {
	const r = repo();
	expect(() =>
		planSandbox({
			repoRoot: r.root,
			worktreePath: r.root,
			stateRoot: r.state,
			runId: "run-7",
			key: "ABC-12",
			config,
			enginePath: "/usr/bin/podman",
			uid: 1,
			gid: 1,
		}),
	).toThrow(/main checkout/);
	const other = repo();
	expect(() =>
		planSandbox({
			repoRoot: r.root,
			worktreePath: other.worktree,
			stateRoot: r.state,
			runId: "run-7",
			key: "ABC-12",
			config,
			enginePath: "/usr/bin/podman",
			uid: 1,
			gid: 1,
		}),
	).toThrow(/not a worktree of this repository/);
	expect(() =>
		planSandbox({
			repoRoot: r.root,
			worktreePath: r.worktree,
			stateRoot: "relative/state",
			runId: "run-7",
			key: "ABC-12",
			config,
			enginePath: "/usr/bin/podman",
			uid: 1,
			gid: 1,
		}),
	).toThrow(/absolute/);
	expect(() => containerName("run 7", "ABC-12")).toThrow();
	expect(() => containerName("run-7", "abc-12")).toThrow();
});

test("run removes the container whether setup or the worker fails or succeeds", async () => {
	const r = repo();
	const p = plan(r);
	const ok = fakeHost({ attachedCodes: [0, 0] });
	expect(await runSandbox(p, ok)).toMatchObject({ exitCode: 0, reasons: [] });
	expect(ok.calls.at(-1)).toEqual(p.remove);

	const setupFails = fakeHost({ attachedCodes: [2] });
	expect(await runSandbox(p, setupFails)).toMatchObject({
		exitCode: 1,
		reasons: ["Setup step 1 failed with exit code 2."],
	});
	expect(setupFails.calls).not.toContainEqual(p.worker);
	expect(setupFails.calls.at(-1)).toEqual(p.remove);

	const workerFails = fakeHost({ attachedCodes: [0, 137] });
	expect(await runSandbox(p, workerFails)).toMatchObject({ exitCode: 137 });
	expect(workerFails.calls.at(-1)).toEqual(p.remove);

	const noStart = fakeHost({ createCode: 125 });
	expect(await runSandbox(p, noStart)).toMatchObject({
		exitCode: 1,
		reasons: [expect.stringContaining("did not start")],
	});
	expect(noStart.calls).not.toContainEqual(p.worker);
});

test("stop removes the named container for an idle worker", () => {
	const r = repo();
	expect(() => stopSandbox(r.root, "run-7", "ABC-12", fakeHost({}))).toThrow(
		/No .delivery\/sandbox.json/,
	);
	confirmSandbox(r.root, config);
	const host = fakeHost({});
	expect(stopSandbox(r.root, "run-7", "ABC-12", host)).toEqual({
		name: "delivery-run-7-abc-12",
		stopped: true,
	});
	expect(host.calls).toEqual([
		["/usr/bin/podman", "rm", "--force", "delivery-run-7-abc-12"],
	]);
});

test("doctor reports the sandbox state without making it required", () => {
	const ready = sandboxDoctorCheck({
		state: "ready",
		reasons: ["Workers run in containers with no network access."],
		engine: "podman",
		image: "img:1",
		network: "none",
	});
	expect(ready).toMatchObject({ ok: true, required: false });
	expect(
		sandboxDoctorCheck({ state: "not-configured", reasons: ["none"] }),
	).toMatchObject({ ok: true, required: false });
	expect(
		sandboxDoctorCheck({
			state: "unusable",
			reasons: ["podman is not on PATH."],
		}),
	).toMatchObject({
		ok: false,
		required: false,
		category: "Needs setup",
		detail: expect.stringContaining("Parallel auto stops"),
	});
});

test("a worker can commit but every path that could make the host run code through git is read-only", () => {
	const r = repo();
	const common = join(r.root, ".git");
	rmSync(join(common, "hooks"), { recursive: true, force: true });
	const p = plan(r);
	const volumes = pairs(p.create, "--volume");
	const commonAt = volumes.indexOf(`${common}:${common}:rw`);
	expect(commonAt).toBeGreaterThan(-1);
	for (const path of protectedGitPaths({
		common,
		gitDir: join(common, "worktrees", "wt"),
		worktree: r.worktree,
	})) {
		expect(existsSync(path)).toBe(true);
		expect(volumes.indexOf(`${path}:${path}:ro`)).toBeGreaterThan(commonAt);
	}
	expect(volumes.filter((volume) => volume.endsWith(":rw"))).toEqual([
		`${r.worktree}:${r.worktree}:rw`,
		`${common}:${common}:rw`,
		`${join(common, "worktrees", "wt")}:${join(common, "worktrees", "wt")}:rw`,
		`${join(common, "refs")}:${join(common, "refs")}:rw`,
		`${join(common, "refs", "heads")}:${join(common, "refs", "heads")}:rw`,
		`${join(r.state, "workers", "run-7")}:${join(r.state, "workers", "run-7")}:rw`,
	]);
});

test("the plan refuses a worktree whose git directory was redirected outside the repository", () => {
	const r = repo();
	const fake = join(r.base, "fake-git");
	mkdirSync(fake);
	writeFileSync(join(r.worktree, ".git"), `gitdir: ${fake}\n`);
	expect(() => plan(r)).toThrow();
});

function readOnlyVolumes(p: ReturnType<typeof plan>): string[] {
	return pairs(p.create, "--volume")
		.filter((volume) => volume.endsWith(":ro"))
		.map((volume) => volume.slice(0, volume.indexOf(":")));
}

test("the worktrees folder is read-only, the worker's own git directory is writable, and its links are read-only again", () => {
	const r = repo();
	const common = join(r.root, ".git");
	git(r.root, "worktree", "add", "--quiet", "--detach", join(r.base, "sib"));
	const own = join(r.base, "own");
	git(r.root, "worktree", "add", "--quiet", "-b", "feature", own);
	const volumes = pairs(plan({ ...r, worktree: own }).create, "--volume");
	const worktrees = join(common, "worktrees");
	const gitDir = join(worktrees, "own");
	const at = (volume: string) => volumes.indexOf(volume);
	expect(at(`${common}:${common}:rw`)).toBe(1);
	expect(at(`${worktrees}:${worktrees}:ro`)).toBe(2);
	expect(at(`${gitDir}:${gitDir}:rw`)).toBe(3);
	for (const name of ["commondir", "gitdir", "config.worktree"]) {
		const path = join(gitDir, name);
		expect(at(`${path}:${path}:ro`)).toBeGreaterThan(3);
	}
	expect(volumes.some((v) => v.startsWith(join(worktrees, "sib")))).toBe(false);
	const ro = readOnlyVolumes(plan({ ...r, worktree: own }));
	expect(ro).toEqual(
		expect.arrayContaining([
			join(common, "HEAD"),
			join(common, "index"),
			join(common, "refs", "heads", "main"),
		]),
	);
	expect(ro).not.toContain(join(common, "refs", "heads", "feature"));
	expect(ro.some((path) => path.startsWith(join(common, "objects")))).toBe(
		false,
	);
});

test("a traversal in origin/HEAD is refused instead of mounting a host file", () => {
	const r = repo();
	const remotes = join(r.root, ".git", "refs", "remotes", "origin");
	mkdirSync(remotes, { recursive: true });
	writeFileSync(
		join(remotes, "HEAD"),
		"ref: refs/remotes/origin/../../../../etc/hostname\n",
	);
	expect(() => plan(r)).toThrow("unsafe branch");
	writeFileSync(join(remotes, "HEAD"), "ref: refs/heads/../../config\n");
	expect(() => plan(r)).toThrow("refusing to trust");
});

test("a symbolic link planted as a default-branch ref or shared HEAD is refused", () => {
	const r = repo();
	const common = join(r.root, ".git");
	const target = join(r.base, "host-secret");
	writeFileSync(target, "secret\n");
	symlinkSync(target, join(common, "refs", "heads", "master"));
	expect(() => plan(r)).toThrow("symbolic link");
	rmSync(join(common, "refs", "heads", "master"));
	const remotes = join(common, "refs", "remotes", "origin");
	mkdirSync(remotes, { recursive: true });
	symlinkSync(target, join(remotes, "HEAD"));
	expect(() => plan(r)).toThrow("not a regular file");
});

test("a packed default branch gets a loose ref file that is mounted read-only", () => {
	const r = repo();
	const common = join(r.root, ".git");
	const ref = join(common, "refs", "heads", "main");
	git(r.root, "pack-refs", "--all");
	expect(existsSync(ref)).toBe(false);
	const ro = readOnlyVolumes(plan(r));
	expect(readFileSync(ref, "utf8")).toMatch(/^[0-9a-f]{40,64}\n$/);
	expect(ro).toContain(ref);
	expect(ro).toContain(join(common, "packed-refs"));
});

test("a default branch named by origin/HEAD is protected even when it is not main", () => {
	const r = repo();
	const common = join(r.root, ".git");
	git(r.root, "branch", "trunk");
	const remotes = join(common, "refs", "remotes", "origin");
	mkdirSync(remotes, { recursive: true });
	writeFileSync(join(remotes, "HEAD"), "ref: refs/remotes/origin/trunk\n");
	expect(readOnlyVolumes(plan(r))).toContain(
		join(common, "refs", "heads", "trunk"),
	);
});

test("a worker checked out on a default branch is refused", () => {
	const r = repo();
	const gitDir = join(r.root, ".git", "worktrees", "wt");
	writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/main\n");
	expect(() => plan(r)).toThrow("default branch main");
});

test("a commit on the worker's own branch leaves every read-only git file unchanged", () => {
	const r = repo();
	git(r.root, "worktree", "add", "--quiet", "--detach", join(r.base, "sib"));
	const files = readOnlyVolumes(plan(r)).filter((path) =>
		statSync(path).isFile(),
	);
	expect(files).toContain(join(r.root, ".git", "refs", "heads", "main"));
	const before = files.map((path) => readFileSync(path, "utf8"));
	const sibHead = join(r.root, ".git", "worktrees", "sib", "HEAD");
	const sibBefore = readFileSync(sibHead, "utf8");
	git(r.worktree, "switch", "--quiet", "-c", "ticket");
	writeFileSync(join(r.worktree, "change.txt"), "change\n");
	git(r.worktree, "add", "change.txt");
	git(r.worktree, "commit", "--quiet", "-m", "ticket change");
	expect(files.map((path) => readFileSync(path, "utf8"))).toEqual(before);
	expect(readFileSync(sibHead, "utf8")).toBe(sibBefore);
});

function volumeIndex(p: ReturnType<typeof plan>, path: string, mode: string) {
	return pairs(p.create, "--volume").indexOf(`${path}:${path}:${mode}`);
}

test("every folder above a protected ref is pinned read-write before the ref is mounted read-only", () => {
	const r = repo();
	const common = join(r.root, ".git");
	git(r.root, "branch", "release/x");
	const remotes = join(common, "refs", "remotes", "origin");
	mkdirSync(remotes, { recursive: true });
	writeFileSync(join(remotes, "HEAD"), "ref: refs/remotes/origin/release/x\n");
	const p = plan(r);
	const refs = join(common, "refs");
	const heads = join(refs, "heads");
	for (const [file, parents] of [
		[join(heads, "main"), [refs, heads]],
		[join(heads, "release", "x"), [refs, heads, join(heads, "release")]],
		[join(remotes, "HEAD"), [refs, join(refs, "remotes"), remotes]],
	] as const) {
		const ro = volumeIndex(p, file, "ro");
		expect(ro).toBeGreaterThan(-1);
		for (const parent of parents) {
			const rw = volumeIndex(p, parent, "rw");
			expect(rw).toBeGreaterThan(volumeIndex(p, common, "rw"));
			expect(rw).toBeLessThan(ro);
		}
	}
	expect(volumeIndex(p, join(common, "worktrees"), "rw")).toBe(-1);
});

test("a repository that stores refs in reftable is refused", () => {
	const r = repo();
	git(r.root, "config", "extensions.refStorage", "reftable");
	const [major = 0, minor = 0] = Bun.spawnSync(["git", "--version"])
		.stdout.toString()
		.replace(/^git version /, "")
		.split(".")
		.map(Number);
	const reachesCheck = major < 2 || (major === 2 && minor < 45);
	// From 2.45 git itself rejects a version 0 repository that names a ref
	// storage, so the plan fails earlier on git's own error.
	expect(() => plan(r)).toThrow(
		reachesCheck
			? /refs as files/
			: /refs as files|not a git checkout|not a worktree top level/,
	);
});

test("a symbolic link planted as the shared HEAD or index is refused", () => {
	for (const name of ["HEAD", "index"]) {
		const r = repo();
		const path = join(r.root, ".git", name);
		const copy = join(r.base, `${name}-copy`);
		writeFileSync(copy, readFileSync(path));
		rmSync(path);
		symlinkSync(copy, path);
		expect(() => plan(r)).toThrow(/symbolic link|not a git checkout/);
	}
});

test("a packed default branch under a symlinked refs/heads is refused before any folder is made", () => {
	const r = repo();
	const common = join(r.root, ".git");
	git(r.root, "branch", "release/x");
	git(r.root, "pack-refs", "--all");
	const remotes = join(common, "refs", "remotes", "origin");
	mkdirSync(remotes, { recursive: true });
	writeFileSync(join(remotes, "HEAD"), "ref: refs/remotes/origin/release/x\n");
	const outside = join(r.base, "outside");
	mkdirSync(outside);
	rmSync(join(common, "refs", "heads"), { recursive: true });
	symlinkSync(outside, join(common, "refs", "heads"));
	expect(() => plan(r)).toThrow("symbolic link");
	expect(existsSync(join(outside, "release"))).toBe(false);
});

test("refs/replace is mounted read-only inside a pinned refs folder, and a symlinked one is refused", () => {
	const r = repo();
	const common = join(r.root, ".git");
	const refs = join(common, "refs");
	const replace = join(refs, "replace");
	rmSync(replace, { recursive: true, force: true });
	const p = plan(r);
	expect(statSync(replace).isDirectory()).toBe(true);
	const ro = volumeIndex(p, replace, "ro");
	expect(ro).toBeGreaterThan(-1);
	expect(volumeIndex(p, refs, "rw")).toBeGreaterThan(-1);
	expect(volumeIndex(p, refs, "rw")).toBeLessThan(ro);
	rmSync(replace, { recursive: true });
	const outside = join(r.base, "outside-replace");
	mkdirSync(outside);
	symlinkSync(outside, replace);
	expect(() => plan(r)).toThrow("symbolic link");
});

test("packed-refs is created and mounted read-only even in a fresh repository", () => {
	const r = repo();
	const packed = join(r.root, ".git", "packed-refs");
	rmSync(packed, { force: true });
	const p = plan(r);
	expect(statSync(packed).isFile()).toBe(true);
	expect(volumeIndex(p, packed, "ro")).toBeGreaterThan(-1);
	git(r.worktree, "switch", "--quiet", "-c", "ticket");
	writeFileSync(join(r.worktree, "change.txt"), "change\n");
	git(r.worktree, "add", "change.txt");
	git(r.worktree, "commit", "--quiet", "-m", "ticket change");
	expect(readFileSync(packed, "utf8")).toBe("");
});
