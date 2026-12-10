import {
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { parseAgent } from "./cursor-plugin";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const CODEX_AGENTS_INVOCATION = "scripts/codex-agents.ts install <agents-dir> <factory-root>";

export const MANAGED_AGENTS_FILE = ".delivery-agents.json";

const Managed = z
	.object({ managed: z.array(z.string().regex(/^[a-z0-9-]+$/)) })
	.strict();

function tomlBasicString(value: string): string {
	return JSON.stringify(value).replace(/\x7f/g, "\\u007f");
}

function tomlMultilineBasicString(value: string): string {
	const normalized = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	let escaped = "";
	let quotes = 0;
	for (const ch of normalized) {
		if (ch === '"') {
			quotes += 1;
			if (quotes === 3) {
				escaped += '\\"';
				quotes = 0;
			} else {
				escaped += '"';
			}
			continue;
		}
		quotes = 0;
		if (ch === "\\") {
			escaped += "\\\\";
		} else {
			const code = ch.charCodeAt(0);
			if ((code < 0x20 && code !== 0x09 && code !== 0x0a) || code === 0x7f) {
				escaped += `\\u${code.toString(16).padStart(4, "0")}`;
			} else {
				escaped += ch;
			}
		}
	}
	if (quotes > 0) {
		escaped = `${escaped.slice(0, -quotes)}${'\\"'.repeat(quotes)}`;
	}
	return `"""\n${escaped}"""`;
}

// Omit model so Codex inherits the parent or explicitly spawned model rather
// than letting a static TOML model override the skill's resolved choice.
export function codexAgent(text: string): { name: string; toml: string } {
	const agent = parseAgent(text);
	const lines = [
		`name = ${tomlBasicString(agent.name)}`,
		`description = ${tomlBasicString(agent.description)}`,
		`developer_instructions = ${tomlMultilineBasicString(agent.body.trim())}`,
		"",
	];
	return { name: agent.name, toml: lines.join("\n") };
}

function readManaged(agentsDir: string): string[] {
	const path = join(agentsDir, MANAGED_AGENTS_FILE);
	if (!existsSync(path)) return [];
	return Managed.parse(JSON.parse(readFileSync(path, "utf8"))).managed;
}

export function installCodexAgents(
	agentsDir: string,
	factoryRoot: string,
): { written: string[]; removed: string[] } {
	const previous = new Set(readManaged(agentsDir));
	const agents = readdirSync(join(factoryRoot, "agents"))
		.filter((file) => file.endsWith(".md"))
		.sort()
		.map((file) =>
			codexAgent(readFileSync(join(factoryRoot, "agents", file), "utf8")),
		);
	const conflicts = agents
		.map((agent) => agent.name)
		.filter(
			(name) =>
				existsSync(join(agentsDir, `${name}.toml`)) && !previous.has(name),
		);
	if (conflicts.length > 0) {
		throw new Error(
			`refusing to replace agents this pack did not install: ${conflicts.map((name) => join(agentsDir, `${name}.toml`)).join(", ")}`,
		);
	}
	mkdirSync(agentsDir, { recursive: true });
	const names = new Set(agents.map((agent) => agent.name));
	const removed = [...previous].filter((name) => !names.has(name)).sort();
	for (const name of removed)
		rmSync(join(agentsDir, `${name}.toml`), { force: true });
	for (const agent of agents)
		writeFileSync(join(agentsDir, `${agent.name}.toml`), agent.toml);
	writeFileSync(
		join(agentsDir, MANAGED_AGENTS_FILE),
		`${JSON.stringify({ managed: [...names].sort() }, null, 2)}\n`,
	);
	return { written: [...names].sort(), removed };
}

if (import.meta.main) {
	const [command, agentsDir, factoryRoot] = process.argv.slice(2);
	if (command !== "install" || !agentsDir || !factoryRoot) {
		console.error(`usage: ${CODEX_AGENTS_INVOCATION}`);
		process.exit(2);
	}
	try {
		const result = installCodexAgents(agentsDir, factoryRoot);
		console.log(
			`Codex agents -> ${agentsDir} (${result.written.length} installed)`,
		);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
