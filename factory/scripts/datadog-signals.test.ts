import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type DatadogSignalsDeps,
	handleDatadogSignalsCli,
	runDatadogSignals,
} from "../../providers/datadog/datadog-signals";
import {
	ObservabilityBaselineResult,
	ObservabilityCompareResult,
	ObservabilityIssueResult,
} from "./observability-provider";
import { evaluateProvider, parseProviderManifest } from "./provider-contract";

const fixtures = join(
	import.meta.dir,
	"..",
	"..",
	"providers",
	"datadog",
	"fixtures",
);
const datadogSetup = join(
	import.meta.dir,
	"..",
	"..",
	"providers",
	"datadog",
	"setup.sh",
);
const datadogManifestPath = join(
	import.meta.dir,
	"..",
	"..",
	"providers",
	"datadog",
	"provider.json",
);
const API_KEY = "dd_api_key_fixture_secret_never_leak";
const APP_KEY = "dd_app_key_fixture_secret_never_leak";

function loadFixture(name: string): unknown {
	return JSON.parse(readFileSync(join(fixtures, name), "utf8")) as unknown;
}

interface RecordedCall {
	url: string;
	method: string;
	headers: Record<string, string>;
	body?: unknown;
}

function envelope(
	input: Record<string, unknown>,
	settings: Record<string, string> = {
		site: "datadoghq.com",
		service: "payments-api",
	},
) {
	return {
		version: 1,
		provider: "datadog",
		repositoryRoot: "/tmp/app",
		settings,
		input,
	};
}

function recordingDeps(
	handler: (
		call: RecordedCall,
	) => { status?: number; body: unknown } | Error | unknown,
	envOverride?: Record<string, string | undefined>,
): { deps: DatadogSignalsDeps; calls: RecordedCall[] } {
	const calls: RecordedCall[] = [];
	return {
		calls,
		deps: {
			env: envOverride ?? { DD_API_KEY: API_KEY, DD_APP_KEY: APP_KEY },
			readFile: async () => {
				throw new Error("key file should not be read when env keys are set");
			},
			fileExists: () => false,
			now: () => new Date("2026-12-16T12:00:00.000Z"),
			fetch: async (url, init) => {
				const call: RecordedCall = {
					url,
					method: init?.method ?? "GET",
					headers: init?.headers ?? {},
					...(init?.body ? { body: JSON.parse(init.body) } : {}),
				};
				calls.push(call);
				expect(call.url).not.toContain(API_KEY);
				expect(call.url).not.toContain(APP_KEY);
				const result = handler(call);
				if (result instanceof Error) throw result;
				if (
					typeof result === "object" &&
					result !== null &&
					"body" in result &&
					"status" in result
				) {
					const typed = result as { status: number; body: unknown };
					return {
						ok: typed.status >= 200 && typed.status < 300,
						status: typed.status,
						text: async () =>
							typeof typed.body === "string"
								? typed.body
								: JSON.stringify(typed.body),
					};
				}
				return {
					ok: true,
					status: 200,
					text: async () => JSON.stringify(result),
				};
			},
		},
	};
}

test("datadog-signals issue fetches via GET with DD keys and redacts bearer tokens and secrets", async () => {
	const { deps, calls } = recordingDeps((call) => {
		expect(call.method).toBe("GET");
		expect(call.headers["DD-API-KEY"]).toBe(API_KEY);
		expect(call.headers["DD-APPLICATION-KEY"]).toBe(APP_KEY);
		return loadFixture("issue-detail.json");
	});

	let stdout = "";
	let stderr = "";
	const code = await handleDatadogSignalsCli({
		argv: ["issue"],
		stdin: JSON.stringify(
			envelope({
				idOrUrl: "https://app.datadoghq.com/error-tracking/issue/issue-dd-7788",
			}),
		),
		deps,
		stdout: (chunk) => {
			stdout += chunk;
		},
		stderr: (chunk) => {
			stderr += chunk;
		},
	});

	expect(code, stderr).toBe(0);
	expect(calls).toHaveLength(1);
	expect(calls[0]?.url).toContain(
		"https://api.datadoghq.com/api/v2/error-tracking/issues/issue-dd-7788",
	);
	expect(stdout).not.toContain("dd_bearer_secret_token_998877");
	expect(stdout).not.toContain(API_KEY);
	expect(stdout).not.toContain(APP_KEY);
	expect(stdout).toContain("[REDACTED]");

	const parsed = ObservabilityIssueResult.parse(JSON.parse(stdout));
	expect(parsed.provider).toBe("datadog");
	expect(parsed.id).toBe("issue-dd-7788");
	expect(parsed.count).toBe(85);
	expect(parsed.userCount).toBe(14);
});

test("datadog-signals baseline queries metrics v2 via read-only POST and normalizes metrics", async () => {
	const { deps, calls } = recordingDeps((call) => {
		expect(call.method).toBe("POST");
		expect(call.url).toBe("https://api.datadoghq.com/api/v2/query/timeseries");
		expect(call.headers["DD-API-KEY"]).toBe(API_KEY);
		expect(call.headers["DD-APPLICATION-KEY"]).toBe(APP_KEY);
		return loadFixture("timeseries-baseline.json");
	});

	const result = ObservabilityBaselineResult.parse(
		await runDatadogSignals(
			"baseline",
			envelope({
				service: "payments-api",
				windowMinutes: 30,
				release: "sha-base123",
			}),
			deps,
		),
	);
	expect(calls).toHaveLength(1);
	expect(result.provider).toBe("datadog");
	expect(result.errorRate).toBeCloseTo(0.002, 6);
	expect(result.errorCount).toBe(20);
	expect(result.p95LatencyMs).toBe(140);
});

test("datadog-signals compare classifies error-rate spike as regressed with exact deltas", async () => {
	const { deps } = recordingDeps(() =>
		loadFixture("timeseries-regressed.json"),
	);
	const result = ObservabilityCompareResult.parse(
		await runDatadogSignals(
			"compare",
			envelope({
				baseline: {
					errorRate: 0.002,
					errorCount: 20,
					capturedAt: "2026-12-16T11:30:00Z",
					windowMinutes: 30,
				},
				service: "payments-api",
				release: "sha-bad456",
				afterWindowMinutes: 15,
			}),
			deps,
		),
	);
	expect(result.status).toBe("regressed");
	expect(result.deltas.beforeErrorRate).toBe(0.002);
	expect(result.deltas.afterErrorRate).toBeCloseTo(0.045, 6);
	expect(result.deltas.errorRateDelta).toBeCloseTo(0.043, 6);
	expect(result.deltas.errorRateRatio).toBeCloseTo(22.5, 4);
});

test("datadog-signals compare classifies empty series or unreachable endpoint as inconclusive", async () => {
	const empty = recordingDeps(() => loadFixture("timeseries-empty.json"));
	const emptyResult = ObservabilityCompareResult.parse(
		await runDatadogSignals(
			"compare",
			envelope({
				baseline: { errorRate: 0.002, errorCount: 20 },
				service: "payments-api",
				release: "sha-empty",
				afterWindowMinutes: 15,
			}),
			empty.deps,
		),
	);
	expect(emptyResult.status).toBe("inconclusive");
	expect(emptyResult.deltas.afterErrorRate).toBeNull();
	expect(emptyResult.missingEvidence?.length).toBeGreaterThan(0);

	const down = recordingDeps(
		() => new Error("connect ETIMEDOUT api.datadoghq.com"),
	);
	const downResult = ObservabilityCompareResult.parse(
		await runDatadogSignals(
			"compare",
			envelope({
				baseline: { errorRate: 0.002, errorCount: 20 },
				service: "payments-api",
				release: "sha-down",
				afterWindowMinutes: 15,
			}),
			down.deps,
		),
	);
	expect(downResult.status).toBe("inconclusive");
	expect(downResult.missingEvidence?.join(" ")).toMatch(/unreachable/i);
});

test("datadog-signals refuses mutating operations and never leaks DD_API_KEY or DD_APP_KEY on 401/403/404", async () => {
	for (const op of ["resolve", "mute", "delete", "downtime", "update"]) {
		const { deps, calls } = recordingDeps(() => ({}));
		await expect(
			runDatadogSignals(op, envelope({ idOrUrl: "123" }), deps),
		).rejects.toThrow(/read-only|refuses/i);
		expect(calls).toHaveLength(0);
	}

	for (const status of [401, 403, 404]) {
		const { deps } = recordingDeps(() => ({
			status,
			body: { errors: [`Rejected ${API_KEY} and ${APP_KEY}`] },
		}));
		let message = "";
		try {
			await runDatadogSignals("issue", envelope({ idOrUrl: "123" }), deps);
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}
		expect(message).toContain(String(status));
		expect(message).not.toContain(API_KEY);
		expect(message).not.toContain(APP_KEY);
	}
});

test("datadog provider.json v2 requires both DD_API_KEY and DD_APP_KEY and setup.sh installs standalone executable", async () => {
	const root = await mkdtemp(join(tmpdir(), "datadog-provider-setup-"));
	try {
		const bin = join(root, "bin");
		await mkdir(bin, { recursive: true });
		const proc = Bun.spawn(["bash", datadogSetup], {
			env: { ...process.env, DELIVERY_BIN_DIR: bin, HOME: root },
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(code, stderr).toBe(0);
		expect(`${stdout}\n${stderr}`).not.toContain(API_KEY);
		expect(`${stdout}\n${stderr}`).not.toContain(APP_KEY);

		const installed = Bun.file(join(bin, "datadog-signals"));
		expect(await installed.exists()).toBe(true);
		const source = await installed.text();
		expect(source.startsWith("#!/usr/bin/env bun")).toBe(true);
		expect(source).not.toContain("DELIVERY_PACK_ROOT");

		const manifest = parseProviderManifest(
			JSON.parse(readFileSync(datadogManifestPath, "utf8")),
		);
		expect(manifest.version).toBe(2);
		expect(manifest.kind).toBe("observability");

		const ready = evaluateProvider(manifest, {
			binDir: bin,
			env: { DD_API_KEY: API_KEY, DD_APP_KEY: APP_KEY, HOME: root },
			which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
		});
		expect(ready.ready).toBe(true);
		expect(ready.runtime.capabilities["observability.signals"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(bin, "datadog-signals")}`,
			provider: "datadog",
		});
		expect(JSON.stringify(ready)).not.toContain(API_KEY);
		expect(JSON.stringify(ready)).not.toContain(APP_KEY);

		// Missing DD_APP_KEY alone fails closed
		const partial = evaluateProvider(manifest, {
			binDir: bin,
			env: { DD_API_KEY: API_KEY, HOME: root },
			which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
		});
		expect(partial.ready).toBe(false);
		expect(partial.reasons.join("\n")).toContain("DD_APP_KEY");
		expect(JSON.stringify(partial)).not.toContain(API_KEY);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
