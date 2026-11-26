import { describe, expect, test } from "bun:test";
import {
	MAX_ENVELOPE_BYTES,
	MAX_SUMMARY_BYTES,
	parseWorkerResult,
	validateWorkerResult,
} from "./worker-result-bounds";

const fitting = {
	summary: "Two jobs failed on the same lint rule.",
	facts: ["job lint failed", "job test passed"],
	evidencePaths: [],
	truncated: false,
};

describe("worker result bounds", () => {
	test("accepts a fitting envelope", () => {
		const result = validateWorkerResult(fitting);
		expect(result.ok).toBe(true);
	});

	test("rejects a summary over 2 KiB", () => {
		const result = validateWorkerResult({
			...fitting,
			summary: "a".repeat(MAX_SUMMARY_BYTES + 1),
		});
		expect(result.ok).toBe(false);
	});

	test("rejects total JSON over 8 KiB", () => {
		const text = JSON.stringify({
			...fitting,
			facts: Array.from({ length: 20 }, () => "f".repeat(500)),
		});
		expect(text.length).toBeGreaterThan(MAX_ENVELOPE_BYTES);
		expect(parseWorkerResult(text).ok).toBe(false);
	});

	test("rejects truncated with empty evidencePaths", () => {
		const result = validateWorkerResult({ ...fitting, truncated: true });
		expect(result.ok).toBe(false);
	});

	test("accepts truncated with evidencePaths", () => {
		const result = validateWorkerResult({
			...fitting,
			truncated: true,
			evidencePaths: [".delivery/worker/ci-log.txt"],
		});
		expect(result.ok).toBe(true);
	});

	test("rejects malformed JSON and missing fields", () => {
		expect(parseWorkerResult("not json").ok).toBe(false);
		expect(validateWorkerResult({ summary: "x" }).ok).toBe(false);
	});
});

describe("worker result hardening", () => {
	test("rejects an empty evidence path", () => {
		for (const bad of ["", "  "]) {
			expect(
				validateWorkerResult({ ...fitting, evidencePaths: [bad] }).ok,
			).toBe(false);
		}
		expect(
			validateWorkerResult({ ...fitting, truncated: true, evidencePaths: [""] })
				.ok,
		).toBe(false);
	});

	test("with roots, evidence paths must sit under one", () => {
		const roots = ["/state/journal"];
		const ok = validateWorkerResult(
			{ ...fitting, evidencePaths: ["/state/journal/a/log.txt"] },
			{ roots },
		);
		expect(ok.ok).toBe(true);
		for (const path of [
			"/etc/passwd",
			"/state/journal/../secret",
			"/state/journal",
			"/state/journal-other/x",
		]) {
			expect(
				validateWorkerResult({ ...fitting, evidencePaths: [path] }, { roots })
					.ok,
			).toBe(false);
		}
	});

	test("extra fields on an in-process object count toward the 8 KiB cap", () => {
		const result = validateWorkerResult({
			...fitting,
			extra: "x".repeat(MAX_ENVELOPE_BYTES),
		});
		expect(result.ok).toBe(false);
	});

	test("check CLI exits 1 when an evidence path sits outside --root", async () => {
		const { mkdtempSync, writeFileSync } = await import("node:fs");
		const { join } = await import("node:path");
		const { tmpdir } = await import("node:os");
		const dir = mkdtempSync(join(tmpdir(), "wrb-cli-"));
		const root = join(dir, "allowed");
		const file = join(dir, "result.json");
		writeFileSync(
			file,
			JSON.stringify({
				summary: "ok",
				facts: [],
				evidencePaths: [join(dir, "outside", "log.txt")],
				truncated: true,
			}),
		);
		const cli = join(import.meta.dir, "worker-result-bounds.ts");
		const proc = Bun.spawnSync(["bun", cli, "check", "--root", root, file]);
		expect(proc.exitCode).toBe(1);
		expect(proc.stderr.toString()).toMatch(/outside the allowed roots/);
	});
});
