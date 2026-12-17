import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	LOCAL_MARKER,
	formatLocalMarker,
	snapshotLocalDiff,
} from "./local-review";

const SCRIPT = join(import.meta.dir, "local-review.ts");

const GIT_ENV = {
	...process.env,
	GIT_AUTHOR_NAME: "Test Author",
	GIT_AUTHOR_EMAIL: "test@example.invalid",
	GIT_COMMITTER_NAME: "Test Author",
	GIT_COMMITTER_EMAIL: "test@example.invalid",
};

const scratchDirs: string[] = [];
afterEach(() => {
	for (const dir of scratchDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function createRepo() {
	const root = mkdtempSync(join(tmpdir(), "local-review-"));
	scratchDirs.push(root);

	const git = (...args: string[]) => {
		const proc = Bun.spawnSync(["git", ...args], {
			cwd: root,
			stdout: "pipe",
			stderr: "pipe",
			env: GIT_ENV,
		});
		if (proc.exitCode !== 0) {
			throw new Error(
				`git ${args.join(" ")} failed: ${proc.stderr.toString()}`,
			);
		}
		return proc.stdout.toString().trim();
	};

	const write = (relPath: string, content: string | Uint8Array) => {
		const full = join(root, relPath);
		mkdirSync(dirname(full), { recursive: true });
		writeFileSync(full, content);
	};

	const commit = (
		files: Record<string, string | Uint8Array | null>,
		message = "commit",
	) => {
		for (const [relPath, content] of Object.entries(files)) {
			if (content === null) {
				rmSync(join(root, relPath), { force: true });
			} else {
				write(relPath, content);
			}
		}
		git("add", "-A");
		git("commit", "--quiet", "-m", message);
		return git("rev-parse", "HEAD");
	};

	git("init", "--quiet", "-b", "main");
	git("config", "commit.gpgsign", "false");

	return { root, git, write, commit };
}

function runCli(...args: string[]) {
	const proc = Bun.spawnSync(["bun", SCRIPT, ...args], {
		stdout: "pipe",
		stderr: "pipe",
	});
	return {
		code: proc.exitCode,
		out: proc.stdout.toString(),
		err: proc.stderr.toString(),
	};
}

function sha256(content: string | Buffer): string {
	return createHash("sha256").update(content).digest("hex");
}

describe("local-review snapshot --local", () => {
	test("captures staged, unstaged, and untracked non-ignored files while excluding gitignored files", () => {
		const repo = createRepo();
		const headSha = repo.commit({
			".gitignore": "*.log\nignored/\n",
			"src/staged.ts": "export const staged = 1;\n",
			"src/unstaged.ts": "export const unstaged = 1;\n",
		});

		// Staged edit
		repo.write("src/staged.ts", "export const staged = 2;\n");
		repo.git("add", "src/staged.ts");

		// Unstaged edit
		repo.write("src/unstaged.ts", "export const unstaged = 2;\n");

		// Untracked non-ignored source file
		repo.write("src/untracked.ts", "export const untracked = 3;\n");

		// Gitignored files that must be excluded
		repo.write("debug.log", "secret log line\n");
		repo.write("ignored/private.ts", "export const ignored = true;\n");

		const run = runCli("snapshot", repo.root, "--local");
		expect(run.code).toBe(0);
		const snap = JSON.parse(run.out);

		expect(snap.mode).toBe("local");
		expect(snap.empty).toBe(false);
		expect(snap.baseSha).toBe(headSha);
		expect(snap.headSha).toBeNull();
		expect(snap.paths).toEqual([
			"src/staged.ts",
			"src/unstaged.ts",
			"src/untracked.ts",
		]);
		expect(snap.binary).toEqual([]);
		expect(snap.digest).toMatch(/^[0-9a-f]{64}$/);
		expect(snap.slug).toBe(`working-tree-${snap.digest.slice(0, 12)}`);
		expect(snap.marker).toBe(formatLocalMarker(snap.slug, snap.digest));
		expect(LOCAL_MARKER.test(snap.marker)).toBe(true);

		expect(snap.patchPath).toBe(
			join(repo.root, ".review", "local", snap.slug, "diff.patch"),
		);
		expect(snap.snapshotPath).toBe(
			join(repo.root, ".review", "local", snap.slug, "snapshot.json"),
		);
		expect(existsSync(snap.patchPath)).toBe(true);
		expect(existsSync(snap.snapshotPath)).toBe(true);

		const patchText = readFileSync(snap.patchPath, "utf8");
		expect(sha256(patchText)).toBe(snap.digest);
		expect(patchText).toContain("export const staged = 2;");
		expect(patchText).toContain("export const unstaged = 2;");
		expect(patchText).toContain("export const untracked = 3;");
		expect(patchText).not.toContain("debug.log");
		expect(patchText).not.toContain("ignored/private.ts");
		expect(patchText).not.toContain("secret log line");

		// Mutating files after snapshot leaves the frozen patch untouched
		repo.write("src/unstaged.ts", "export const unstaged = 999;\n");
		repo.write("src/untracked.ts", "export const untracked = 999;\n");
		expect(readFileSync(snap.patchPath, "utf8")).toBe(patchText);
		expect(sha256(readFileSync(snap.patchPath, "utf8"))).toBe(snap.digest);
	});

	test("produces a deterministic SHA-256 digest across repeated runs without self-polluting from .review/", () => {
		const repo = createRepo();
		repo.commit({ "src/a.ts": "export const a = 1;\n" });
		repo.write("src/a.ts", "export const a = 2;\n");
		repo.write("src/b.ts", "export const b = 1;\n");

		const first = runCli("snapshot", repo.root, "--local");
		expect(first.code).toBe(0);
		const snap1 = JSON.parse(first.out);

		const second = runCli("snapshot", repo.root, "--local");
		expect(second.code).toBe(0);
		const snap2 = JSON.parse(second.out);

		expect(snap2.digest).toBe(snap1.digest);
		expect(snap2.slug).toBe(snap1.slug);
		expect(snap2.paths).toEqual(snap1.paths);
		expect(readFileSync(snap2.patchPath, "utf8")).toBe(
			readFileSync(snap1.patchPath, "utf8"),
		);
		expect(readFileSync(snap2.snapshotPath, "utf8")).toBe(
			readFileSync(snap1.snapshotPath, "utf8"),
		);
	});

	test("separates tracked and untracked binary files from text paths", () => {
		const repo = createRepo();
		repo.commit({ "src/app.ts": "export const v = 1;\n" });
		repo.write("src/app.ts", "export const v = 2;\n");
		repo.write(
			"assets/staged.png",
			new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
		);
		repo.git("add", "assets/staged.png");
		repo.write(
			"assets/untracked.bin",
			new Uint8Array([0x00, 0x01, 0x02, 0xff]),
		);

		const run = runCli("snapshot", repo.root, "--local");
		expect(run.code).toBe(0);
		const snap = JSON.parse(run.out);
		expect(snap.paths).toEqual(["src/app.ts"]);
		expect(snap.binary).toEqual(["assets/staged.png", "assets/untracked.bin"]);
	});

	test("reports empty: true with exit 0 when there are no local changes", () => {
		const repo = createRepo();
		repo.commit({ "src/app.ts": "export const v = 1;\n" });

		const run = runCli("snapshot", repo.root, "--local");
		expect(run.code).toBe(0);
		const snap = JSON.parse(run.out);
		expect(snap.empty).toBe(true);
		expect(snap.paths).toEqual([]);
		expect(snap.binary).toEqual([]);
		expect(snap.patchPath).toBeNull();
		expect(existsSync(join(repo.root, ".review"))).toBe(false);
	});

	test("separates non-code openspec and .delivery files into excluded", () => {
		const repo = createRepo();
		repo.commit({ "src/app.ts": "export const v = 1;\n" });
		repo.write("src/app.ts", "export const v = 2;\n");
		repo.write("openspec/changes/x/proposal.md", "# spec\n");
		repo.write(".delivery/zones", "red src/auth\n");

		const run = runCli("snapshot", repo.root, "--local");
		expect(run.code).toBe(0);
		const snap = JSON.parse(run.out);
		expect(snap.paths).toEqual(["src/app.ts"]);
		expect(snap.excluded).toEqual([
			".delivery/zones",
			"openspec/changes/x/proposal.md",
		]);
	});

	test("fails closed when an untracked file exceeds size limit", () => {
		const repo = createRepo();
		repo.commit({ "src/app.ts": "export const v = 1;\n" });
		repo.write("src/huge.txt", "a".repeat(2048));

		expect(() =>
			snapshotLocalDiff({
				repoRoot: repo.root,
				mode: "local",
				maxUntrackedFileBytes: 1024,
			}),
		).toThrow(/exceeds/i);
		expect(existsSync(join(repo.root, ".review"))).toBe(false);
	});
});

describe("local-review snapshot --range", () => {
	test("resolves exact 40-char base and head SHAs, separates binaries, and writes immutable snapshot", () => {
		const repo = createRepo();
		const baseSha = repo.commit({
			"src/app.ts": "export const v = 1;\n",
		});
		repo.git("checkout", "-q", "-b", "feat/local-test");
		const headSha = repo.commit({
			"src/app.ts": "export const v = 2;\n",
			"src/feature.ts": "export function feat() { return 42; }\n",
			"assets/icon.bin": new Uint8Array([0, 1, 2, 0, 255]),
		});

		const run = runCli("snapshot", repo.root, "--range", "main..HEAD");
		expect(run.code).toBe(0);
		const snap = JSON.parse(run.out);

		expect(snap.mode).toBe("range");
		expect(snap.empty).toBe(false);
		expect(snap.baseSha).toBe(baseSha);
		expect(snap.headSha).toBe(headSha);
		expect(snap.baseSha).toMatch(/^[0-9a-f]{40}$/);
		expect(snap.headSha).toMatch(/^[0-9a-f]{40}$/);
		expect(snap.paths).toEqual(["src/app.ts", "src/feature.ts"]);
		expect(snap.binary).toEqual(["assets/icon.bin"]);
		expect(snap.digest).toMatch(/^[0-9a-f]{64}$/);
		expect(existsSync(snap.patchPath)).toBe(true);
		expect(sha256(readFileSync(snap.patchPath, "utf8"))).toBe(snap.digest);
		expect(snap.marker).toBe(formatLocalMarker(snap.slug, snap.digest));
	});

	test("reports empty: true with exit 0 when range has no diff", () => {
		const repo = createRepo();
		repo.commit({ "src/app.ts": "export const v = 1;\n" });

		const run = runCli("snapshot", repo.root, "--range", "HEAD..HEAD");
		expect(run.code).toBe(0);
		const snap = JSON.parse(run.out);
		expect(snap.empty).toBe(true);
		expect(snap.paths).toEqual([]);
		expect(snap.binary).toEqual([]);
	});

	test("rejects option-injection refs and invalid range syntax without executing unsafe git flags", () => {
		const repo = createRepo();
		repo.commit({ "src/app.ts": "export const v = 1;\n" });
		const injectedFile = join(repo.root, "injected-output.txt");

		const maliciousRanges = [
			`--output=${injectedFile}..HEAD`,
			`main..--output=${injectedFile}`,
			"-p..HEAD",
			"HEAD..-n",
			"main;echo pwn..HEAD",
			"main..HEAD$(id)",
			"main...HEAD",
			"main",
			"..HEAD",
			"main..",
			"nonexistent-branch..HEAD",
		];

		for (const range of maliciousRanges) {
			const run = runCli("snapshot", repo.root, "--range", range);
			expect(run.code).not.toBe(0);
			expect(run.out.trim()).toBe("");
			expect(existsSync(injectedFile)).toBe(false);
		}
	});
});

describe("code-review-max local mode skill wiring", () => {
	const packRoot = join(import.meta.dir, "..", "..");

	test("SKILL.md routes --local and <base>..<head> to reference/local-mode.md with stamp isolation", () => {
		const skill = readFileSync(
			join(packRoot, "skills", "code-review-max", "SKILL.md"),
			"utf8",
		);
		const localMode = readFileSync(
			join(packRoot, "skills", "code-review-max", "reference", "local-mode.md"),
			"utf8",
		);
		expect(skill).toContain("--local");
		expect(skill).toContain("<base>..<head>");
		expect(skill).toContain("reference/local-mode.md");
		expect(localMode).toContain("local-review.ts");
		expect(localMode).toContain("--patch");
		expect(localMode).toContain(
			"<!-- code-review-max:local=<slug> digest=<sha256> -->",
		);
		expect(localMode).toMatch(/never satisfy/i);
	});
});
