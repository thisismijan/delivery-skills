import { describe, expect, test } from "bun:test";
import {
	type NotePublicationDeps,
	checkNotePublication,
} from "./note-publication";

const REPO = "/repo";
const REVIEW = "/repo/.review";
const CLEAN = "/repo/.review/mr-1/summary.md";

function deps(
	entries: Record<string, { real: string; content?: string }>,
): NotePublicationDeps {
	return {
		realpath: (path: string) => {
			const hit = entries[path];
			if (!hit) throw new Error(`realpath missing ${path}`);
			return hit.real;
		},
		readFile: (path: string) => {
			const hit = Object.values(entries).find((entry) => entry.real === path);
			if (!hit || hit.content === undefined) {
				throw new Error(`readFile missing ${path}`);
			}
			return hit.content;
		},
	};
}

const baseFs = {
	[REPO]: { real: REPO },
	[REVIEW]: { real: REVIEW },
	[CLEAN]: { real: CLEAN, content: "Holdout review passed." },
};

describe("checkNotePublication", () => {
	test("refuses a path that traverses out of the review directory", () => {
		const bodyPath = "/repo/.review/../secret.md";
		const result = checkNotePublication(
			{ bodyPath, repoRoot: REPO },
			deps({
				...baseFs,
				[bodyPath]: { real: "/repo/secret.md", content: "ok" },
			}),
		);
		expect(result.allowed).toBe(false);
		expect(result.reason).toMatch(/review/i);
	});

	test("refuses an absolute path outside the review directory", () => {
		const result = checkNotePublication(
			{ bodyPath: "/tmp/note.md", repoRoot: REPO },
			deps({
				...baseFs,
				"/tmp/note.md": { real: "/tmp/note.md", content: "ok" },
			}),
		);
		expect(result.allowed).toBe(false);
	});

	test("refuses a symlink that escapes the review directory", () => {
		const bodyPath = "/repo/.review/escape.md";
		const result = checkNotePublication(
			{ bodyPath, repoRoot: REPO },
			deps({
				...baseFs,
				[bodyPath]: { real: "/etc/passwd", content: "root:x" },
			}),
		);
		expect(result.allowed).toBe(false);
	});

	test.each([
		".env",
		"id_rsa",
		"id_rsa.pub",
		"credentials",
		"credentials.json",
		"tls.pem",
		"id_ed25519",
		"ID_ED25519",
		"id_ed25519.pub",
		"id_ecdsa",
		".key",
		"server.key",
		"PRIVATE.KEY",
		"token",
		"TOKEN",
		"token.txt",
		"token.json",
		"token.env",
		"jira-token.json",
		"jira-token",
		"jira-token.txt",
	])("refuses secret-bearing name %s", (name) => {
		const bodyPath = `${REVIEW}/${name}`;
		const result = checkNotePublication(
			{ bodyPath, repoRoot: REPO, content: "plain note" },
			deps({
				...baseFs,
				[bodyPath]: { real: bodyPath, content: "plain note" },
			}),
		);
		expect(result.allowed).toBe(false);
		expect(result.reason).toMatch(/secret|sensitive|name/i);
	});

	test.each([
		"token glpat-abcdefghijklmnopqrstuvwxyz",
		"Authorization: Bearer ghp_abcdefghijklmnopqrstuv",
		"sk-live-abcdefghijklmnopqrstuvwxyz",
		"-----BEGIN PRIVATE KEY-----\nMIIE",
		"-----BEGIN RSA PRIVATE KEY-----",
	])("refuses secret-like content", (content) => {
		const result = checkNotePublication(
			{ bodyPath: CLEAN, repoRoot: REPO, content },
			deps(baseFs),
		);
		expect(result.allowed).toBe(false);
		expect(result.reason).toMatch(/secret|content|token|key/i);
	});

	const B36 = "aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY2zA4";
	const B40 = `${B36}cD6e`;
	const T = {
		atlassian: `ATATT${"3x"}AbCdEf0123456789_-=xyz`,
		jfrogRef: `cmVmdG${"tu"}OjAxOjE3OTg3NjE2MDA6A1b2C3d4E5f6`,
		jfrogKey: `AKC${"p"}8xYz0123456789AbCdEfGhIjKlMnOpQrStUv`,
		glcbt: `glcbt${"-"}2a_${B36.slice(0, 24)}`,
		gloas: `gloas${"-"}${B40}`,
		glrt: `glrt${"-"}${B36.slice(0, 24)}`,
		glrtV2: `glrt${"-"}t1_${B36.slice(0, 24)}`,
		ghu: `ghu${"_"}${B36}`,
		ghs: `ghs${"_"}${B36}`,
		ghr: `ghr${"_"}${B36}`,
	};

	test("refuses a glrt token after an underscore", () => {
		const result = checkNotePublication(
			{ bodyPath: CLEAN, repoRoot: REPO, content: `RUNNER_${T.glrt}` },
			deps(baseFs),
		);
		expect(result.allowed).toBe(false);
	});

	test.each(Object.entries(T))("refuses %s token content", (_k, tok) => {
		const result = checkNotePublication(
			{ bodyPath: CLEAN, repoRoot: REPO, content: `leaked ${tok} here` },
			deps(baseFs),
		);
		expect(result.allowed).toBe(false);
		expect(result.reason).toMatch(/secret/i);
	});

	test.each([
		"token.md",
		"jira-token.md",
		"token-refresh-review.md",
		"tokens.md",
		"jira-token-rotation.md",
		"keyboard.md",
		"monkey.md",
		"notes.key.md",
		"summary.md",
	])("allows safe review name %s", (name) => {
		const bodyPath = `${REVIEW}/${name}`;
		const result = checkNotePublication(
			{ bodyPath, repoRoot: REPO, content: "Holdout review passed." },
			deps({ ...baseFs, [bodyPath]: { real: bodyPath } }),
		);
		expect(result).toEqual({ allowed: true });
	});

	test.each([
		"We should rotate the ATATT prefix tokens and the glrt prefix.",
		"ghu_ and ghs_ and ghr_ prefixes are listed in the guide.",
		"glcbt- gloas- glrt- are new GitLab prefixes.",
		"Discussed the token refresh flow and ssh key handling.",
		"Renamed ghs_config to ghs_settings",
		"Placeholder ghu_XXXXXXXX in the docs.",
		"see glcbt-token-rotation-plan doc",
		"the gloas-application-secret flow",
	])("allows non-secret body mentioning token names", (content) => {
		const result = checkNotePublication(
			{ bodyPath: CLEAN, repoRoot: REPO, content },
			deps(baseFs),
		);
		expect(result).toEqual({ allowed: true });
	});

	test("allows a body under the review directory with a safe name and clean content", () => {
		const result = checkNotePublication(
			{ bodyPath: CLEAN, repoRoot: REPO, content: "Holdout review passed." },
			deps(baseFs),
		);
		expect(result).toEqual({ allowed: true });
	});
});
