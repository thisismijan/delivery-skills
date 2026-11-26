import {
	link,
	mkdir,
	readFile,
	readdir,
	rm,
	writeFile,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import { resolveStateRoot } from "./improvement-state";
import { assertSafeRunId } from "./run-spend";

export const PAPERCUT_SEVERITIES = ["friction", "bug", "docs"] as const;
export type PapercutSeverity = (typeof PAPERCUT_SEVERITIES)[number];

export const PAPERCUT_FILE_INVOCATION =
	'bun "${FACTORY_ROOT}/scripts/papercut.ts" file <repo-root> <run-id> --stage <stage> --script <script-or-skill> --tried <text> --expected <text> --actual <text> --fix <text> --severity <friction|bug|docs> [--evidence <path>]';

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const text = z.string().trim().min(1);

export const PapercutInput = z
	.object({
		id: z
			.string()
			.regex(ID_PATTERN)
			.refine((id) => !id.includes(".."))
			.optional(),
		stage: text,
		scriptOrSkill: text,
		tried: text,
		expected: text,
		actual: text,
		suggestedFix: text,
		severity: z.enum(PAPERCUT_SEVERITIES),
		evidencePath: text.optional(),
	})
	.strict();
export type PapercutInput = z.infer<typeof PapercutInput>;

export const Papercut = PapercutInput.extend({
	id: z.string().regex(ID_PATTERN),
	at: z.string().datetime(),
}).strict();
export type Papercut = z.infer<typeof Papercut>;

export interface PapercutGroup {
	scriptOrSkill: string;
	count: number;
	severities: Record<PapercutSeverity, number>;
	ids: string[];
}

export function papercutDir(stateRoot: string, runId: string): string {
	return join(stateRoot, "runs", assertSafeRunId(runId), "papercuts");
}

function defaultFactoryRoot(): string {
	return process.env.FACTORY_ROOT?.trim() || resolve(import.meta.dir, "..");
}

function insidePath(parent: string, child: string): boolean {
	const rel = relative(resolve(parent), resolve(child));
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function assertOutsideInstalledSkill(
	stateRoot: string,
	factoryRoot: string,
): void {
	const roots = [
		factoryRoot,
		join(resolve(factoryRoot), "..", "delivery"),
		join(resolve(factoryRoot), "..", "skills", "delivery"),
	];
	if (roots.some((root) => insidePath(root, stateRoot))) {
		throw new Error(
			`state root '${stateRoot}' is inside the installed skill; papercuts belong under the run's state root`,
		);
	}
}

function newId(): string {
	const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "");
	const rand = crypto.randomUUID().slice(0, 8);
	return `pc-${stamp}-${rand}`;
}

export async function filePapercut(
	stateRoot: string,
	runId: string,
	input: PapercutInput,
	options: { factoryRoot?: string; now?: () => Date } = {},
): Promise<Papercut> {
	const parsed = PapercutInput.parse(input);
	assertOutsideInstalledSkill(
		stateRoot,
		options.factoryRoot ?? defaultFactoryRoot(),
	);
	const dir = papercutDir(stateRoot, runId);
	await mkdir(dir, { recursive: true });
	const report = Papercut.parse({
		...parsed,
		id: parsed.id ?? newId(),
		at: (options.now?.() ?? new Date()).toISOString(),
	});
	// Readers fail on a half-written report, so it is written aside and then
	// published with link(), which is atomic and refuses an existing id.
	const staged = join(dir, `.${report.id}.${crypto.randomUUID()}.tmp`);
	await writeFile(staged, `${JSON.stringify(report, null, 2)}\n`, {
		flag: "wx",
	});
	try {
		await link(staged, join(dir, `${report.id}.json`));
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "EEXIST") {
			throw new Error(
				`papercut '${report.id}' already exists; not overwritten`,
			);
		}
		throw error;
	} finally {
		await rm(staged, { force: true });
	}
	return report;
}

export async function listPapercuts(
	stateRoot: string,
	runId: string,
): Promise<Papercut[]> {
	const dir = papercutDir(stateRoot, runId);
	let names: string[];
	try {
		names = (await readdir(dir)).filter((n) => n.endsWith(".json"));
	} catch (error) {
		if (
			error instanceof Error &&
			"code" in error &&
			(error.code === "ENOENT" || error.code === "ENOTDIR")
		) {
			return [];
		}
		throw error;
	}
	const reports = await Promise.all(
		names.map(async (name) => {
			const path = join(dir, name);
			try {
				return Papercut.parse(JSON.parse(await readFile(path, "utf8")));
			} catch (error) {
				const reason =
					error instanceof z.ZodError
						? "it does not match the papercut fields"
						: error instanceof Error
							? error.message
							: String(error);
				throw new Error(`papercut '${path}' could not be read: ${reason}`);
			}
		}),
	);
	return reports.sort(
		(a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id),
	);
}

export function groupPapercuts(reports: readonly Papercut[]): PapercutGroup[] {
	const groups = new Map<string, PapercutGroup>();
	for (const report of reports) {
		let group = groups.get(report.scriptOrSkill);
		if (!group) {
			group = {
				scriptOrSkill: report.scriptOrSkill,
				count: 0,
				severities: { friction: 0, bug: 0, docs: 0 },
				ids: [],
			};
			groups.set(report.scriptOrSkill, group);
		}
		group.count += 1;
		group.severities[report.severity] += 1;
		group.ids.push(report.id);
	}
	return [...groups.values()].sort(
		(a, b) =>
			b.count - a.count || a.scriptOrSkill.localeCompare(b.scriptOrSkill),
	);
}

export function fileUsage(): string {
	return `usage: ${PAPERCUT_FILE_INVOCATION} [--id <id>]`;
}

function parseFlags(args: string[]): Record<string, string> {
	const out: Record<string, string> = {};
	for (let i = 0; i < args.length; i += 2) {
		const key = args[i];
		const value = args[i + 1];
		if (!key?.startsWith("--") || value === undefined) {
			throw new Error(`bad argument '${key ?? ""}'`);
		}
		out[key.slice(2)] = value;
	}
	return out;
}

if (import.meta.main) {
	const [command, repoRoot, runId, ...rest] = process.argv.slice(2);
	if (
		(command !== "file" && command !== "list" && command !== "group") ||
		!repoRoot ||
		!runId
	) {
		console.error(
			`${fileUsage()}\n       papercut.ts list|group <repo-root> <run-id>`,
		);
		process.exit(2);
	}
	try {
		const stateRoot = resolveStateRoot(process.env, repoRoot);
		if (command === "file") {
			const f = parseFlags(rest);
			const report = await filePapercut(stateRoot, runId, {
				id: f.id,
				stage: f.stage as string,
				scriptOrSkill: f.script as string,
				tried: f.tried as string,
				expected: f.expected as string,
				actual: f.actual as string,
				suggestedFix: f.fix as string,
				severity: f.severity as PapercutSeverity,
				evidencePath: f.evidence,
			});
			console.log(JSON.stringify(report));
		} else {
			const reports = await listPapercuts(stateRoot, runId);
			console.log(
				JSON.stringify(command === "list" ? reports : groupPapercuts(reports)),
			);
		}
	} catch (error) {
		if (error instanceof z.ZodError || /bad argument/.test(String(error))) {
			console.error(fileUsage());
			console.error(error instanceof Error ? error.message : String(error));
			process.exit(2);
		}
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
