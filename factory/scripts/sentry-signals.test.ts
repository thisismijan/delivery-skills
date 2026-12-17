import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type SentrySignalsDeps,
	handleSentrySignalsCli,
	runSentrySignals,
} from "../../providers/sentry/sentry-signals";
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
	"sentry",
	"fixtures",
);
const sentrySetup = join(
	import.meta.dir,
	"..",
	"..",
	"providers",
	"sentry",
	"setup.sh",
);
const sentryManifestPath = join(
	import.meta.dir,
	"..",
	"..",
	"providers",
	"sentry",
	"provider.json",
);
const TOKEN = "sntrys_sentry_secret_fixture_token_never_leak";

function loadFixture(name: string): unknown {
	return JSON.parse(readFileSync(join(fixtures, name), "utf8")) as unknown;
}

interface RecordedCall {
	url: string;
	method: string;
	headers: Record<string, string>;
}

function envelope(
	input: Record<string, unknown>,
	settings: Record<string, string> = { org: "acme", project: "checkout-api" },
) {
	return {
		version: 1,
		provider: "sentry",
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
): { deps: SentrySignalsDeps; calls: RecordedCall[] } {
	const calls: RecordedCall[] = [];
	return {
		calls,
		deps: {
			env: envOverride ?? { SENTRY_AUTH_TOKEN: TOKEN },
			readFile: async () => {
				throw new Error("token file should not be read when env token is set");
			},
			fileExists: () => false,
			now: () => new Date("2026-12-16T12:00:00.000Z"),
			fetch: async (url, init) => {
				const call: RecordedCall = {
					url,
					method: init?.method ?? "GET",
					headers: init?.headers ?? {},
				};
				calls.push(call);
				expect(call.method).toBe("GET");
				expect(call.url).not.toContain(TOKEN);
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

test("sentry-signals issue normalizes payload and redacts bearer tokens in stack frames and breadcrumbs before stdout", async () => {
	const { deps, calls } = recordingDeps((call) => {
		expect(call.headers.Authorization).toBe(`Bearer ${TOKEN}`);
		if (call.url.endsWith("/events/latest/")) {
			return loadFixture("issue-latest-event.json");
		}
		return loadFixture("issue-detail.json");
	});

	let stdout = "";
	let stderr = "";
	const code = await handleSentrySignalsCli({
		argv: ["issue"],
		stdin: JSON.stringify(
			envelope({
				idOrUrl: "https://sentry.io/organizations/acme/issues/4815162342/",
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
	expect(calls).toHaveLength(2);
	expect(calls[0]?.url).toContain("/organizations/acme/issues/4815162342/");
	expect(stdout).not.toContain("eyJhbGciOiJIUzI1NiJ9");
	expect(stdout).not.toContain("live_bearer_secret_9876543210");
	expect(stdout).not.toContain(TOKEN);
	expect(stdout).toContain("[REDACTED]");

	const parsed = ObservabilityIssueResult.parse(JSON.parse(stdout));
	expect(parsed.provider).toBe("sentry");
	expect(parsed.id).toBe("4815162342");
	expect(parsed.count).toBe(148);
	expect(parsed.userCount).toBe(23);
	expect(parsed.release).toBe("checkout-api@2.4.1");
	expect(parsed.sanitizedStackFrames.length).toBeGreaterThan(0);
});

test("sentry-signals baseline queries sessions stats via GET and normalizes metrics", async () => {
	const { deps, calls } = recordingDeps(() =>
		loadFixture("sessions-baseline.json"),
	);
	const result = ObservabilityBaselineResult.parse(
		await runSentrySignals(
			"baseline",
			envelope({
				service: "checkout-api",
				windowMinutes: 30,
				release: "checkout-api@2.4.0",
			}),
			deps,
		),
	);
	expect(calls).toHaveLength(1);
	expect(calls[0]?.url).toContain("/organizations/acme/sessions/");
	expect(result.provider).toBe("sentry");
	expect(result.errorRate).toBeCloseTo(0.002, 6);
	expect(result.errorCount).toBe(20);
	expect(result.p95LatencyMs).toBe(180);
	expect(result.windowMinutes).toBe(30);
});

test("sentry-signals compare classifies error-rate spike as regressed with exact deltas", async () => {
	const { deps } = recordingDeps(() => loadFixture("sessions-regressed.json"));
	const result = ObservabilityCompareResult.parse(
		await runSentrySignals(
			"compare",
			envelope({
				baseline: {
					errorRate: 0.002,
					errorCount: 20,
					capturedAt: "2026-12-16T11:30:00Z",
					windowMinutes: 30,
				},
				service: "checkout-api",
				release: "checkout-api@2.4.1",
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

test("sentry-signals compare classifies empty data window or unreachable endpoint as inconclusive", async () => {
	const empty = recordingDeps(() => loadFixture("sessions-empty.json"));
	const emptyResult = ObservabilityCompareResult.parse(
		await runSentrySignals(
			"compare",
			envelope({
				baseline: { errorRate: 0.002, errorCount: 20 },
				service: "checkout-api",
				release: "checkout-api@2.4.1",
				afterWindowMinutes: 15,
			}),
			empty.deps,
		),
	);
	expect(emptyResult.status).toBe("inconclusive");
	expect(emptyResult.deltas.afterErrorRate).toBeNull();
	expect(emptyResult.missingEvidence?.length).toBeGreaterThan(0);

	const down = recordingDeps(() => new Error("connect ECONNREFUSED sentry.io"));
	const downResult = ObservabilityCompareResult.parse(
		await runSentrySignals(
			"compare",
			envelope({
				baseline: { errorRate: 0.002, errorCount: 20 },
				service: "checkout-api",
				release: "checkout-api@2.4.1",
				afterWindowMinutes: 15,
			}),
			down.deps,
		),
	);
	expect(downResult.status).toBe("inconclusive");
	expect(downResult.missingEvidence?.join(" ")).toMatch(/unreachable/i);
});

test("sentry-signals refuses mutating operations and never leaks SENTRY_AUTH_TOKEN on 401/403/404", async () => {
	for (const op of ["resolve", "mute", "delete", "ignore", "update"]) {
		const { deps, calls } = recordingDeps(() => ({}));
		await expect(
			runSentrySignals(op, envelope({ idOrUrl: "123" }), deps),
		).rejects.toThrow(/read-only|refuses/i);
		expect(calls).toHaveLength(0);
	}

	for (const status of [401, 403, 404]) {
		const { deps } = recordingDeps(() => ({
			status,
			body: { detail: `Denied for token ${TOKEN}` },
		}));
		let message = "";
		try {
			await runSentrySignals("issue", envelope({ idOrUrl: "123" }), deps);
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}
		expect(message).toContain(String(status));
		expect(message).not.toContain(TOKEN);
	}
});

test("sentry provider.json v2 and setup.sh install standalone executable and advertise observability.signals", async () => {
	const root = await mkdtemp(join(tmpdir(), "sentry-provider-setup-"));
	try {
		const bin = join(root, "bin");
		await mkdir(bin, { recursive: true });
		const proc = Bun.spawn(["bash", sentrySetup], {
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
		expect(`${stdout}\n${stderr}`).not.toContain(TOKEN);

		const installed = Bun.file(join(bin, "sentry-signals"));
		expect(await installed.exists()).toBe(true);
		const source = await installed.text();
		expect(source.startsWith("#!/usr/bin/env bun")).toBe(true);
		expect(source).not.toContain("DELIVERY_PACK_ROOT");

		const manifest = parseProviderManifest(
			JSON.parse(readFileSync(sentryManifestPath, "utf8")),
		);
		expect(manifest.version).toBe(2);
		expect(manifest.kind).toBe("observability");

		const ready = evaluateProvider(manifest, {
			binDir: bin,
			env: { SENTRY_AUTH_TOKEN: TOKEN, HOME: root },
			which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
		});
		expect(ready.ready).toBe(true);
		expect(ready.runtime.capabilities["observability.signals"]).toEqual({
			available: true,
			mode: "adapter",
			invocation: `exec:${join(bin, "sentry-signals")}`,
			provider: "sentry",
		});
		expect(JSON.stringify(ready)).not.toContain(TOKEN);

		const missing = evaluateProvider(manifest, {
			binDir: bin,
			env: { HOME: root },
			which: (name) => (name === "bun" ? "/usr/bin/bun" : null),
		});
		expect(missing.ready).toBe(false);
		expect(missing.reasons.join("\n")).toContain("SENTRY_AUTH_TOKEN");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
