import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	SAMPLE_WORKER_JOURNALS_INVOCATION,
	listWorkerJournals,
	samplePlan,
	selectSamples,
} from "./sample-worker-journals";

describe("sample-worker-journals", () => {
	test("invocation names sample", () => {
		expect(SAMPLE_WORKER_JOURNALS_INVOCATION).toContain(
			"sample-worker-journals.ts sample",
		);
	});

	test("failures rank before large successes and install is always false", async () => {
		const root = await mkdtemp(join(tmpdir(), "sample-wj-"));
		const dir = join(root, "workers", "run-1");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "ok.md"), `status: ok\n${"x".repeat(5000)}`);
		writeFileSync(join(dir, "bad.md"), "status: failed\nexit code 1\n");
		writeFileSync(join(dir, "meh.md"), "still running\n");
		const listed = listWorkerJournals(root, "run-1");
		expect(listed).toHaveLength(3);
		const selected = selectSamples(listed);
		expect(selected[0]?.failed).toBe(true);
		expect(selected[0]?.path.endsWith("bad.md")).toBe(true);
		const plan = samplePlan({ stateRoot: root, runId: "run-1" });
		expect(plan.install).toBe(false);
		expect(plan.samples.some((s) => s.failed)).toBe(true);
	});

	test("stopped marker ranks as failed", async () => {
		const root = await mkdtemp(join(tmpdir(), "sample-wj-stop-"));
		const dir = join(root, "workers", "run-stop");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "big-ok.md"), `ok\n${"y".repeat(8000)}`);
		writeFileSync(
			join(dir, "stopped.md"),
			"worker done\n[stopped: timeout after 30s]\n",
		);
		const listed = listWorkerJournals(root, "run-stop");
		const stopped = listed.find((j) => j.path.endsWith("stopped.md"));
		expect(stopped?.failed).toBe(true);
		expect(selectSamples(listed)[0]?.path.endsWith("stopped.md")).toBe(true);
	});

	test("sample CLI resolves state root under the repo", async () => {
		const repo = await mkdtemp(join(tmpdir(), "sample-wj-cli-"));
		const dir = join(repo, ".delivery", "workers", "run-cli");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "only.md"), "status: failed\nexit code 1\n");
		const proc = Bun.spawn({
			cmd: [
				"bun",
				join(import.meta.dir, "sample-worker-journals.ts"),
				"sample",
				repo,
				"run-cli",
			],
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(stderr).toBe("");
		expect(exitCode).toBe(0);
		const plan = JSON.parse(stdout) as {
			install: boolean;
			samples: { path: string; failed: boolean }[];
		};
		expect(plan.install).toBe(false);
		expect(plan.samples).toHaveLength(1);
		expect(plan.samples[0]?.failed).toBe(true);
		expect(plan.samples[0]?.path).toContain(
			join(".delivery", "workers", "run-cli", "only.md"),
		);
	});

	test("explicit limit caps the sample", () => {
		const journals = [
			{ path: "a", bytes: 10, failed: true },
			{ path: "b", bytes: 9, failed: true },
			{ path: "c", bytes: 8, failed: false },
		];
		expect(selectSamples(journals, 1)).toHaveLength(1);
		expect(selectSamples(journals, 0)).toHaveLength(0);
	});
});
