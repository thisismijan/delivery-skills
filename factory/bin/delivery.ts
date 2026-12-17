import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { runDeliveryInitCli } from "../scripts/delivery-init";
import { runDeliveryMcpCli } from "../scripts/delivery-mcp";
import { formatDoctorReport, runDoctor } from "../scripts/doctor";
import { runIdleRecoveryCli } from "../scripts/idle-recovery";
import { resolveStateRoot } from "../scripts/improvement-state";
import { runMonitorCli } from "../scripts/monitor-server";
import { resolveGitRepositoryRoot } from "../scripts/safe-git";
import { loadConstitution } from "../scripts/sdlc-constitution";
import { runSessionsCli } from "../scripts/sessions";
import { runStepGateCli } from "../scripts/step-gate";

export interface DeliveryCliOptions {
	factoryRoot?: string;
	cwd?: string;
	env?: NodeJS.ProcessEnv;
}

export interface DeliveryCliResult {
	exitCode: number;
	stdout: string;
	stderr: string;
	keepAlive?: boolean;
}

const USAGE = [
	"usage: delivery <command> [args...]",
	"",
	"Commands:",
	"  doctor                  Diagnose installed runtime and target repository",
	"  init [flags]            Initialize target repository (.gitignore and work-item provider)",
	"  status [id-or-key]      Summarize run ledgers in the target repository",
	"  sessions <subcommand>   Inspect, evaluate, or record subagent sessions",
	"  monitor [flags]         Start the loopback session monitor server",
	"  mcp [flags]             Start the local stdio JSON-RPC MCP server",
	"  step <stage> [flags]    Run atomic fail-closed stage-entry gate",
	"  recover-idle <cmd>      Verify or apply operator-approved recovery for [stopped: worker idle]",
	"  upgrade [flags]         Show or run the pack upgrade command",
	"  version, --version      Print pack version, constitution hash, and factory root",
].join("\n");

export function resolveFactoryRoot(
	env: Record<string, string | undefined> = process.env,
): string {
	const explicit = env.DELIVERY_FACTORY_ROOT?.trim();
	if (explicit) return explicit;
	return resolve(import.meta.dir, "..");
}

function readPackVersion(factoryRoot: string): string {
	try {
		const pkg = JSON.parse(
			readFileSync(join(factoryRoot, "package.json"), "utf8"),
		) as { version?: string; packageManager?: string };
		return pkg.version ?? "0.1.0";
	} catch {
		return "0.1.0";
	}
}

function runVersion(
	args: readonly string[],
	factoryRoot: string,
): DeliveryCliResult {
	const version = readPackVersion(factoryRoot);
	let constitutionHash = "unavailable";
	let constitutionVersion: number | null = null;
	try {
		const bundle = loadConstitution(factoryRoot);
		constitutionHash = bundle.hash;
		constitutionVersion = bundle.document.version;
	} catch {
		// Leave unavailable if constitution is absent.
	}
	if (args.includes("--json")) {
		return {
			exitCode: 0,
			stdout: `${JSON.stringify({
				version,
				constitutionVersion,
				constitutionHash,
				factoryRoot,
			})}\n`,
			stderr: "",
		};
	}
	return {
		exitCode: 0,
		stdout: [
			`delivery ${version}`,
			`constitution: v${constitutionVersion ?? "?"} ${constitutionHash}`,
			`factory-root: ${factoryRoot}`,
		]
			.join("\n")
			.concat("\n"),
		stderr: "",
	};
}

interface StatusKeySummary {
	key: string;
	title: string;
	stage: string;
	mr: string;
	status: string;
}

interface StatusRunSummary {
	runId: string;
	path: string;
	title: string;
	ids: string[];
	generation: number | null;
	keys: StatusKeySummary[];
}

function parseLedgerSummary(path: string): StatusRunSummary {
	const text = readFileSync(path, "utf8");
	const lines = text.split(/\r?\n/);
	const title =
		lines
			.find((line) => line.startsWith("# "))
			?.slice(2)
			.trim() ?? basename(path, ".md");
	const idsLine = lines.find((line) => line.startsWith("Ids:"));
	const ids = idsLine
		? idsLine
				.slice("Ids:".length)
				.split(",")
				.map((item) => item.trim())
				.filter(Boolean)
		: [];
	const genLine = lines.find((line) => line.startsWith("Generation:"));
	const parsedGen = genLine
		? Number(genLine.slice("Generation:".length).trim())
		: Number.NaN;
	const generation = Number.isInteger(parsedGen) ? parsedGen : null;

	const keys: StatusKeySummary[] = [];
	let inKeys = false;
	for (const line of lines) {
		if (line.trim().toLowerCase() === "## keys") {
			inKeys = true;
			continue;
		}
		if (inKeys && line.startsWith("## ")) break;
		if (!inKeys) continue;
		if (!line.trim().startsWith("|")) continue;
		const cells = line
			.trim()
			.replace(/^\||\|$/g, "")
			.split("|")
			.map((cell) => cell.trim());
		if (
			cells.length < 6 ||
			cells[0]?.toLowerCase() === "key" ||
			cells.every((cell) => /^-+$/.test(cell))
		) {
			continue;
		}
		keys.push({
			key: cells[0] ?? "",
			title: cells[1] ?? "",
			stage: cells[2] ?? "",
			mr: cells[3] ?? "",
			status: cells[5] ?? "",
		});
	}

	return {
		runId: basename(path, ".md"),
		path,
		title,
		ids,
		generation,
		keys,
	};
}

function runStatus(
	args: readonly string[],
	options: { cwd: string; env: NodeJS.ProcessEnv },
): DeliveryCliResult {
	let repoFlag: string | undefined;
	let jsonOutput = false;
	const positional: string[] = [];
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as string;
		if (arg === "--json") {
			jsonOutput = true;
		} else if (arg === "--repo") {
			const next = args[i + 1];
			if (!next || next.startsWith("--")) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: "--repo requires a path\n",
				};
			}
			repoFlag = next;
			i += 1;
		} else if (arg === "--help" || arg === "-h") {
			return {
				exitCode: 0,
				stdout:
					"usage: delivery status [run-id-or-key] [--repo <root>] [--json]\n",
				stderr: "",
			};
		} else if (arg.startsWith("--")) {
			return {
				exitCode: 2,
				stdout: "",
				stderr: `unknown flag ${arg}\n`,
			};
		} else {
			positional.push(arg);
		}
	}

	const repoRoot = repoFlag
		? resolve(repoFlag)
		: (resolveGitRepositoryRoot(options.cwd) ?? resolve(options.cwd));
	const stateRoot = resolveStateRoot(options.env, repoRoot);
	const runsDir = join(stateRoot, "runs");
	const filter = positional[0];

	let runs: StatusRunSummary[] = [];
	if (existsSync(runsDir)) {
		runs = readdirSync(runsDir)
			.filter((entry) => entry.endsWith(".md"))
			.sort()
			.map((entry) => parseLedgerSummary(join(runsDir, entry)));
		if (filter) {
			runs = runs.filter(
				(run) =>
					run.runId === filter ||
					run.ids.includes(filter) ||
					run.keys.some((row) => row.key === filter),
			);
		}
	}

	if (jsonOutput) {
		return {
			exitCode: 0,
			stdout: `${JSON.stringify({ repoRoot, stateRoot, runs })}\n`,
			stderr: "",
		};
	}

	if (runs.length === 0) {
		const message = filter
			? `No delivery run matching '${filter}' under ${runsDir}.`
			: `No delivery runs recorded under ${runsDir}.`;
		return { exitCode: 0, stdout: `${message}\n`, stderr: "" };
	}

	const output: string[] = [];
	for (const run of runs) {
		output.push(`${run.runId} — ${run.title}`);
		if (run.keys.length === 0) {
			output.push("  (no keys recorded)");
		} else {
			for (const row of run.keys) {
				const mrPart = row.mr ? ` ${row.mr}` : "";
				output.push(`  ${row.key}  ${row.status}  ${row.stage}${mrPart}`);
			}
		}
	}
	return { exitCode: 0, stdout: `${output.join("\n")}\n`, stderr: "" };
}

function runUpgrade(
	args: readonly string[],
	factoryRoot: string,
	env: NodeJS.ProcessEnv,
): DeliveryCliResult {
	let fromCheckout: string | undefined;
	let dryRun = false;
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as string;
		if (arg === "--dry-run") {
			dryRun = true;
		} else if (arg === "--from") {
			const next = args[i + 1];
			if (!next || next.startsWith("--")) {
				return {
					exitCode: 2,
					stdout: "",
					stderr: "--from requires a checkout directory path\n",
				};
			}
			fromCheckout = resolve(next);
			i += 1;
		} else if (arg === "--help" || arg === "-h") {
			return {
				exitCode: 0,
				stdout:
					"usage: delivery upgrade [--from <pack-checkout>] [--dry-run]\n",
				stderr: "",
			};
		} else {
			return {
				exitCode: 2,
				stdout: "",
				stderr: `unknown argument ${arg}\n`,
			};
		}
	}

	const skillsDir = resolve(factoryRoot, "..");
	const manifestPath = join(factoryRoot, "runtime-manifest.json");
	let adapter: string | undefined;
	if (existsSync(manifestPath)) {
		try {
			const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
				adapter?: string;
			};
			if (typeof manifest.adapter === "string" && manifest.adapter.length > 0) {
				adapter = manifest.adapter;
			}
		} catch {
			// Ignore unreadable manifest when formatting upgrade command.
		}
	}

	const installArgs = [
		"./install.sh",
		"--skills-dir",
		skillsDir,
		...(adapter ? ["--adapter", adapter] : []),
	];

	if (!fromCheckout || dryRun) {
		return {
			exitCode: 0,
			stdout: [
				"Skill installation is operator-owned. Pull the delivery-skills checkout and run:",
				`  ${installArgs.join(" ")}`,
			]
				.join("\n")
				.concat("\n"),
			stderr: "",
		};
	}

	const installerPath = join(fromCheckout, "install.sh");
	if (!existsSync(installerPath)) {
		return {
			exitCode: 1,
			stdout: "",
			stderr: `installer not found at ${installerPath}\n`,
		};
	}

	const proc = Bun.spawnSync(["bash", installerPath, ...installArgs.slice(1)], {
		cwd: fromCheckout,
		env,
		stdout: "pipe",
		stderr: "pipe",
	});
	return {
		exitCode: proc.exitCode,
		stdout: proc.stdout.toString(),
		stderr: proc.stderr.toString(),
	};
}

export async function runDeliveryCli(
	argv: readonly string[],
	options: DeliveryCliOptions = {},
): Promise<DeliveryCliResult> {
	const env = options.env ?? process.env;
	const cwd = options.cwd ?? process.cwd();
	const factoryRoot = options.factoryRoot ?? resolveFactoryRoot(env);
	const [command, ...rest] = argv;

	if (
		!command ||
		command === "help" ||
		command === "--help" ||
		command === "-h"
	) {
		return { exitCode: 0, stdout: `${USAGE}\n`, stderr: "" };
	}

	if (command === "version" || command === "--version" || command === "-v") {
		return runVersion(rest, factoryRoot);
	}

	if (command === "doctor") {
		if (rest.includes("--help") || rest.includes("-h")) {
			return {
				exitCode: 0,
				stdout: "usage: delivery doctor\n",
				stderr: "",
			};
		}
		const report = await runDoctor({ factoryRoot, cwd, env });
		return {
			exitCode: report.readOnlyReady ? 0 : 1,
			stdout: `${formatDoctorReport(report)}\n`,
			stderr: "",
		};
	}

	if (command === "init") {
		if (rest.includes("--help") || rest.includes("-h")) {
			return {
				exitCode: 0,
				stdout:
					"usage: delivery init [--quick] [--work-items <provider-id>] [--setting key=value]... [--replace]\n",
				stderr: "",
			};
		}
		return runDeliveryInitCli(rest, { factoryRoot, cwd, env });
	}

	if (command === "status") {
		return runStatus(rest, { cwd, env });
	}

	if (command === "sessions") {
		return runSessionsCli(rest, { factoryRoot, cwd, env });
	}

	if (command === "monitor") {
		const outcome = runMonitorCli(rest, { cwd });
		return {
			exitCode: outcome.exitCode,
			stdout: outcome.stdout,
			stderr: outcome.stderr,
			keepAlive: outcome.handle !== undefined,
		};
	}

	if (command === "mcp") {
		return runDeliveryMcpCli(rest, { factoryRoot, cwd, env });
	}

	if (command === "step") {
		return runStepGateCli(rest, { factoryRoot, cwd, env });
	}

	if (command === "recover-idle") {
		return runIdleRecoveryCli(rest);
	}

	if (command === "upgrade") {
		return runUpgrade(rest, factoryRoot, env);
	}

	return {
		exitCode: 2,
		stdout: "",
		stderr: `unknown command '${command}'\n${USAGE}\n`,
	};
}

if (import.meta.main) {
	const result = await runDeliveryCli(process.argv.slice(2));
	if (result.stdout) process.stdout.write(result.stdout);
	if (result.stderr) process.stderr.write(result.stderr);
	if (!result.keepAlive) {
		process.exit(result.exitCode);
	}
}
