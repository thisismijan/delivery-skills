import { afterEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	MANAGED_AGENTS_FILE,
	codexAgent,
	installCodexAgents,
} from "./codex-agents";
import { parseAgent } from "./cursor-plugin";

const factoryRoot = join(import.meta.dir, "..");
const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
});
function dir() {
	const root = mkdtempSync(join(tmpdir(), "codex-agents-"));
	roots.push(root);
	return root;
}
const agentFiles = readdirSync(join(factoryRoot, "agents"))
	.filter((file) => file.endsWith(".md"))
	.sort();

test("every factory agent installs as valid TOML omitting hardcoded model", () => {
	const agents = join(dir(), "agents");
	expect(installCodexAgents(agents, factoryRoot)).toEqual({
		written: agentFiles.map((file) => file.replace(/\.md$/, "")).sort(),
		removed: [],
	});
	for (const file of agentFiles) {
		const source = parseAgent(
			readFileSync(join(factoryRoot, "agents", file), "utf8"),
		);
		const rawToml = readFileSync(join(agents, `${source.name}.toml`), "utf8");
		const parsed = Bun.TOML.parse(rawToml) as Record<string, unknown>;
		expect(parsed.name).toBe(source.name);
		expect(parsed.description).toBe(source.description);
		expect(parsed.developer_instructions).toBe(source.body.trim());
		expect("model" in parsed).toBe(false);
	}
	expect(
		JSON.parse(readFileSync(join(agents, MANAGED_AGENTS_FILE), "utf8")).managed,
	).toHaveLength(agentFiles.length);
});

test("TOML escaping round-trips quotes, triple quotes, backslashes, and trailing quotes", () => {
	const cases = [
		'Say "hello" and \\path\\to\\file',
		'Contains """triple""" quotes and """"""six"""""" quotes',
		'Ends with one quote"',
		'Ends with two quotes""',
		'Ends with three quotes"""',
		'Ends with four quotes""""',
		'Ends with escaped quote\\"',
		"Line 1\r\nLine 2\tTabbed",
	];
	for (const body of cases) {
		const raw = [
			"---",
			"name: edge-case",
			'description: Handles "quotes" and \\slashes',
			"model: opus",
			"tools: Read",
			"---",
			body,
		].join("\n");
		const { name, toml } = codexAgent(raw);
		expect(name).toBe("edge-case");
		const parsed = Bun.TOML.parse(toml) as Record<string, unknown>;
		expect(parsed.name).toBe("edge-case");
		expect(parsed.description).toBe('Handles "quotes" and \\slashes');
		expect(parsed.developer_instructions).toBe(body.replace(/\r\n/g, "\n"));
	}
});

test("a reinstall replaces only managed agents and removes ones the factory dropped", () => {
	const agents = join(dir(), "agents");
	mkdirSync(agents, { recursive: true });
	writeFileSync(
		join(agents, "mine.toml"),
		'name = "mine"\ndescription = "x"\ndeveloper_instructions = "keep"\n',
	);
	writeFileSync(join(agents, "retired.toml"), 'name = "retired"\n');
	writeFileSync(
		join(agents, MANAGED_AGENTS_FILE),
		JSON.stringify({ managed: ["retired"] }),
	);
	expect(installCodexAgents(agents, factoryRoot).removed).toEqual(["retired"]);
	expect(existsSync(join(agents, "retired.toml"))).toBe(false);
	expect(readFileSync(join(agents, "mine.toml"), "utf8")).toContain(
		'name = "mine"',
	);
	expect(installCodexAgents(agents, factoryRoot).removed).toEqual([]);
});

test("an agent of the same name the pack did not install is never replaced", () => {
	const agents = join(dir(), "agents");
	mkdirSync(agents, { recursive: true });
	writeFileSync(join(agents, "holdout-reviewer.toml"), "the operator's own");
	expect(() => installCodexAgents(agents, factoryRoot)).toThrow(
		"refusing to replace agents this pack did not install",
	);
	expect(readFileSync(join(agents, "holdout-reviewer.toml"), "utf8")).toBe(
		"the operator's own",
	);
	expect(existsSync(join(agents, "implementer.toml"))).toBe(false);
});
