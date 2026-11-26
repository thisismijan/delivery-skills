import { isAbsolute, relative, resolve, sep } from "node:path";

// Size-capped envelope for advisory worker returns. Gating verdicts keep their
// own schemas in subagent-outputs.ts and are not bound by these caps.
export const MAX_SUMMARY_BYTES = 2 * 1024;
export const MAX_ENVELOPE_BYTES = 8 * 1024;

export interface WorkerResult {
	summary: string;
	facts: string[];
	evidencePaths: string[];
	truncated: boolean;
}

export type WorkerResultCheck =
	| { ok: true; result: WorkerResult }
	| { ok: false; reason: string };

const encoder = new TextEncoder();
const byteLength = (text: string): number => encoder.encode(text).length;
const isStringArray = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every((item) => typeof item === "string");

export interface WorkerResultOptions {
	/** When given, every evidence path must resolve inside one of these roots. */
	roots?: string[];
}

function insideRoot(path: string, roots: readonly string[]): boolean {
	return roots.some((root) => {
		const rel = relative(resolve(root), resolve(path));
		return (
			rel !== "" &&
			rel !== ".." &&
			!rel.startsWith(`..${sep}`) &&
			!isAbsolute(rel)
		);
	});
}

export function validateWorkerResult(
	value: unknown,
	options: WorkerResultOptions = {},
): WorkerResultCheck {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return { ok: false, reason: "result is not an object" };
	}
	const v = value as Record<string, unknown>;
	if (typeof v.summary !== "string") {
		return { ok: false, reason: "summary must be a string" };
	}
	if (!isStringArray(v.facts)) {
		return { ok: false, reason: "facts must be an array of strings" };
	}
	if (!isStringArray(v.evidencePaths)) {
		return { ok: false, reason: "evidencePaths must be an array of strings" };
	}
	if (typeof v.truncated !== "boolean") {
		return { ok: false, reason: "truncated must be a boolean" };
	}
	if (byteLength(v.summary) > MAX_SUMMARY_BYTES) {
		return { ok: false, reason: `summary exceeds ${MAX_SUMMARY_BYTES} bytes` };
	}
	if (v.evidencePaths.some((path) => path.trim() === "")) {
		return { ok: false, reason: "evidencePaths must not hold an empty path" };
	}
	if (options.roots) {
		const outside = v.evidencePaths.find(
			(path) => !insideRoot(path, options.roots as string[]),
		);
		if (outside !== undefined) {
			return {
				ok: false,
				reason: `evidence path '${outside}' is outside the allowed roots`,
			};
		}
	}
	let raw: string;
	try {
		raw = JSON.stringify(value);
	} catch {
		return { ok: false, reason: "result is not serializable JSON" };
	}
	if (byteLength(raw) > MAX_ENVELOPE_BYTES) {
		return { ok: false, reason: `result exceeds ${MAX_ENVELOPE_BYTES} bytes` };
	}
	const result: WorkerResult = {
		summary: v.summary,
		facts: v.facts,
		evidencePaths: v.evidencePaths,
		truncated: v.truncated,
	};
	if (byteLength(JSON.stringify(result)) > MAX_ENVELOPE_BYTES) {
		return { ok: false, reason: `result exceeds ${MAX_ENVELOPE_BYTES} bytes` };
	}
	if (result.truncated && result.evidencePaths.length === 0) {
		return { ok: false, reason: "truncated result needs evidencePaths" };
	}
	return { ok: true, result };
}

export function parseWorkerResult(
	text: string,
	options: WorkerResultOptions = {},
): WorkerResultCheck {
	if (byteLength(text) > MAX_ENVELOPE_BYTES) {
		return { ok: false, reason: `result exceeds ${MAX_ENVELOPE_BYTES} bytes` };
	}
	try {
		return validateWorkerResult(JSON.parse(text), options);
	} catch {
		return { ok: false, reason: "result is not valid JSON" };
	}
}

if (import.meta.main) {
	const argv = process.argv.slice(2);
	if (argv[0] !== "check") {
		console.error(
			"usage: worker-result-bounds.ts check [--root <path>]... <result.json>",
		);
		process.exit(2);
	}
	const roots: string[] = [];
	const positionals: string[] = [];
	for (let i = 1; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--root") {
			const root = argv[++i];
			if (!root) {
				console.error("incomplete: --root needs a path");
				process.exit(2);
			}
			roots.push(root);
			continue;
		}
		positionals.push(arg as string);
	}
	const path = positionals[0];
	if (!path || positionals.length !== 1) {
		console.error(
			"usage: worker-result-bounds.ts check [--root <path>]... <result.json>",
		);
		process.exit(2);
	}
	const check = parseWorkerResult(await Bun.file(path).text(), {
		roots: roots.length > 0 ? roots : undefined,
	});
	if (!check.ok) {
		console.error(`incomplete: ${check.reason}`);
		process.exit(1);
	}
	console.log(JSON.stringify(check.result));
}
