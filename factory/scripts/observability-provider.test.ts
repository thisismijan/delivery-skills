import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	OBSERVABILITY_OPERATIONS,
	OBSERVABILITY_PROVIDER_INVOCATION,
	ObservabilityCompareResult,
	ObservabilityIssueResult,
	evaluateComparison,
	normalizeObservabilitySessionResult,
	observabilityProviderHelp,
	planObservabilityOperation,
	runObservabilityOperation,
} from "./observability-provider";
import {
	type RuntimeManifest,
	defaultRuntimeManifest,
	overlayRuntimeManifest,
	parseRuntimeManifest,
} from "./runtime-manifest";

const SCRIPT = join(import.meta.dir, "observability-provider.ts");
const REPO_ROOT = join(import.meta.dir, "..", "..");

function runtimeWithObservability(
	provider: string,
	executablePath: string,
	adapter = "cursor",
): RuntimeManifest {
	return overlayRuntimeManifest(
		defaultRuntimeManifest(true),
		parseRuntimeManifest({
			version: 1,
			adapter,
			capabilities: {
				"observability.signals": {
					available: true,
					mode: "adapter",
					invocation: `exec:${executablePath}`,
					provider,
				},
			},
		}),
	);
}

async function createFakeAdapter(
	dir: string,
	name: string,
	body: string,
): Promise<string> {
	const path = join(dir, name);
	await writeFile(path, `#!/usr/bin/env bun\n${body}\n`);
	await chmod(path, 0o755);
	return path;
}

describe("observability-provider read-only guardrails", () => {
	test("refuses mutating operations fail-closed via API without invoking any provider", async () => {
		const root = await mkdtemp(join(tmpdir(), "obs-mutating-api-"));
		try {
			const marker = join(root, "adapter-called");
			const adapter = await createFakeAdapter(
				root,
				"fake-obs",
				`import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, "called");
console.log("{}");`,
			);
			const runtime = runtimeWithObservability("sentry", adapter);

			for (const op of [
				"resolve",
				"mute",
				"delete",
				"ignore",
				"update",
				"rollback",
				"silence",
				"close",
			]) {
				await expect(
					runObservabilityOperation({
						operation: op,
						repositoryRoot: root,
						runtime,
						input: { idOrUrl: "123" },
					}),
				).rejects.toThrow(/read-only|refuses|mutating|unsupported/i);

				await expect(
					planObservabilityOperation({
						operation: op,
						repositoryRoot: root,
						runtime,
						input: { idOrUrl: "123" },
					}),
				).rejects.toThrow(/read-only|refuses|mutating|unsupported/i);
			}
			expect(await Bun.file(marker).exists()).toBe(false);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("CLI refuses resolve, mute, and delete immediately with non-zero exit and zero provider calls", async () => {
		const root = await mkdtemp(join(tmpdir(), "obs-mutating-cli-"));
		try {
			const marker = join(root, "adapter-called");
			const adapter = await createFakeAdapter(
				root,
				"fake-obs",
				`import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, "called");
console.log("{}");`,
			);
			const manifestPath = join(root, "runtime-manifest.json");
			await writeFile(
				manifestPath,
				JSON.stringify(runtimeWithObservability("sentry", adapter), null, 2),
			);
			const inputPath = join(root, "input.json");
			await writeFile(inputPath, JSON.stringify({ idOrUrl: "ISSUE-1" }));

			for (const op of ["resolve", "mute", "delete"]) {
				const proc = Bun.spawn(
					["bun", SCRIPT, op, root, manifestPath, inputPath],
					{ stdout: "pipe", stderr: "pipe" },
				);
				const [stdout, stderr, code] = await Promise.all([
					new Response(proc.stdout).text(),
					new Response(proc.stderr).text(),
					proc.exited,
				]);
				expect(code, op).not.toBe(0);
				expect(stdout.trim(), op).toBe("");
				expect(stderr, op).toMatch(/read-only|refus|mutating/i);
			}
			expect(await Bun.file(marker).exists()).toBe(false);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("fails closed when observability.signals capability is missing", async () => {
		const root = await mkdtemp(join(tmpdir(), "obs-missing-cap-"));
		try {
			const runtime = defaultRuntimeManifest(true);
			await expect(
				runObservabilityOperation({
					operation: "issue",
					repositoryRoot: root,
					runtime,
					input: { idOrUrl: "12345" },
				}),
			).rejects.toThrow(/observability\.signals/i);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("help lists only strictly read-only issue, baseline, and compare operations", () => {
		expect(OBSERVABILITY_OPERATIONS).toEqual(["issue", "baseline", "compare"]);
		const help = observabilityProviderHelp();
		expect(help).toContain("issue:");
		expect(help).toContain("baseline:");
		expect(help).toContain("compare:");
		expect(help).not.toMatch(/\b(resolve|mute|delete)\b/i);
	});
});

describe("observability-provider comparison classification", () => {
	test("post-merge error-rate spike (0.002 -> 0.045) classifies as regressed with exact deltas", async () => {
		const root = await mkdtemp(join(tmpdir(), "obs-compare-regressed-"));
		try {
			const adapter = await createFakeAdapter(
				root,
				"fake-obs",
				`const raw = JSON.parse(await Bun.stdin.text());
console.log(JSON.stringify({
	version: 1,
	provider: "sentry",
	service: raw.input.service,
	release: raw.input.release,
	afterWindowMinutes: raw.input.afterWindowMinutes,
	status: "regressed",
	deltas: {
		beforeErrorRate: raw.input.baseline.errorRate,
		afterErrorRate: 0.045,
		errorRateDelta: 0.043,
		errorRateRatio: 22.5,
		beforeErrorCount: raw.input.baseline.errorCount,
		afterErrorCount: 450,
		errorCountDelta: 430,
	},
	evidence: ["errorRate jumped from 0.002 to 0.045 (+0.043, 22.5x)"],
}));`,
			);
			const runtime = runtimeWithObservability("sentry", adapter);
			const result = ObservabilityCompareResult.parse(
				await runObservabilityOperation({
					operation: "compare",
					repositoryRoot: root,
					runtime,
					input: {
						baseline: {
							errorRate: 0.002,
							errorCount: 20,
							capturedAt: "2026-12-16T10:00:00Z",
							windowMinutes: 30,
						},
						service: "checkout-api",
						release: "sha-abc1234",
						afterWindowMinutes: 15,
					},
				}),
			);
			expect(result.status).toBe("regressed");
			expect(result.deltas.beforeErrorRate).toBe(0.002);
			expect(result.deltas.afterErrorRate).toBe(0.045);
			expect(result.deltas.errorRateDelta).toBeCloseTo(0.043, 6);
			expect(result.deltas.errorRateRatio).toBeCloseTo(22.5, 4);
			expect(result.deltas.beforeErrorCount).toBe(20);
			expect(result.deltas.afterErrorCount).toBe(450);
			expect(result.deltas.errorCountDelta).toBe(430);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("zero metric points in post-deploy window classifies as inconclusive rather than ok", () => {
		const compared = evaluateComparison({
			provider: "datadog",
			service: "payments-api",
			release: "sha-def5678",
			afterWindowMinutes: 15,
			baseline: {
				errorRate: 0.002,
				errorCount: 12,
				capturedAt: "2026-12-16T10:00:00Z",
				windowMinutes: 30,
			},
			after: {
				errorRate: 0,
				errorCount: 0,
				dataPoints: 0,
			},
		});
		expect(compared.status).toBe("inconclusive");
		expect(compared.status).not.toBe("ok");
		expect(compared.deltas.afterErrorRate).toBeNull();
		expect(compared.missingEvidence?.join(" ")).toMatch(
			/zero metric points|no telemetry|missing/i,
		);
	});

	test("unreachable telemetry endpoint during compare classifies as inconclusive and names missing evidence", async () => {
		const root = await mkdtemp(join(tmpdir(), "obs-compare-unreachable-"));
		try {
			const adapter = await createFakeAdapter(
				root,
				"fake-obs",
				`console.error("telemetry endpoint unreachable: ECONNREFUSED with Bearer supersecrettokenvalue12345");
process.exit(1);`,
			);
			const runtime = runtimeWithObservability("datadog", adapter);
			const result = ObservabilityCompareResult.parse(
				await runObservabilityOperation({
					operation: "compare",
					repositoryRoot: root,
					runtime,
					input: {
						baseline: {
							errorRate: 0.002,
							errorCount: 10,
							capturedAt: "2026-12-16T10:00:00Z",
							windowMinutes: 30,
						},
						service: "payments-api",
						release: "sha-def5678",
						afterWindowMinutes: 15,
					},
				}),
			);
			expect(result.status).toBe("inconclusive");
			expect(result.deltas.afterErrorRate).toBeNull();
			expect(result.missingEvidence?.join(" ")).toMatch(/unreachable/i);
			expect(JSON.stringify(result)).not.toContain(
				"supersecrettokenvalue12345",
			);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("healthy steady post-deploy window with data points classifies as ok", () => {
		const compared = evaluateComparison({
			provider: "sentry",
			service: "checkout-api",
			release: "sha-ok999",
			afterWindowMinutes: 15,
			baseline: {
				errorRate: 0.002,
				errorCount: 20,
				p95LatencyMs: 120,
				capturedAt: "2026-12-16T10:00:00Z",
				windowMinutes: 30,
			},
			after: {
				errorRate: 0.0021,
				errorCount: 21,
				p95LatencyMs: 125,
				dataPoints: 15,
			},
		});
		expect(compared.status).toBe("ok");
		expect(compared.deltas.errorRateDelta).toBeCloseTo(0.0001, 6);
	});
});

describe("observability-provider output scrubbing and bounds", () => {
	test("scrubs bearer tokens, API keys, and env secrets from stack traces and breadcrumbs", async () => {
		const root = await mkdtemp(join(tmpdir(), "obs-scrub-"));
		const secretBearer = "tok_live_super_secret_bearer_99887766";
		const secretSentry = "sntrys_abcdef1234567890abcdef1234567890";
		try {
			const adapter = await createFakeAdapter(
				root,
				"fake-obs",
				`console.log(JSON.stringify({
	version: 1,
	provider: "sentry",
	id: "9001",
	title: "UpstreamError: Authorization: Bearer ${secretBearer}",
	culprit: "src/client.ts in fetchOrder (DD-API-KEY: dd_secret_value_123456789)",
	count: 42,
	userCount: 7,
	firstSeen: "2026-12-16T08:00:00Z",
	lastSeen: "2026-12-16T09:00:00Z",
	release: "1.4.0",
	sanitizedStackFrames: [
		{
			filename: "src/http.ts",
			function: "sendRequest",
			lineno: 44,
			contextLine: "headers: { Authorization: Bearer ${secretBearer}, token: ${secretSentry} }",
			inApp: true
		}
	],
	sanitizedBreadcrumbs: [
		"HTTP POST https://user:pass999@api.example.com/pay Authorization: Bearer ${secretBearer}"
	]
}));`,
			);
			const runtime = runtimeWithObservability("sentry", adapter);
			const result = ObservabilityIssueResult.parse(
				await runObservabilityOperation({
					operation: "issue",
					repositoryRoot: root,
					runtime,
					input: { idOrUrl: "9001" },
				}),
			);
			const serialized = JSON.stringify(result);
			expect(serialized).not.toContain(secretBearer);
			expect(serialized).not.toContain(secretSentry);
			expect(serialized).not.toContain("dd_secret_value_123456789");
			expect(serialized).not.toContain("user:pass999");
			expect(serialized).toContain("[REDACTED]");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("normalize scrubs raw session tool payloads", () => {
		const normalized = normalizeObservabilitySessionResult({
			operation: "issue",
			provider: "sentry",
			raw: {
				id: "555",
				title: "Auth failure Bearer very_secret_jwt_token_value_12345",
				culprit: "auth.ts",
				count: "19",
				userCount: 3,
				firstSeen: "2026-12-16T08:00:00Z",
				lastSeen: "2026-12-16T09:30:00Z",
				sanitizedStackFrames: [
					{
						filename: "auth.ts",
						function: "verify",
						lineno: 12,
						contextLine:
							"Authorization: Bearer very_secret_jwt_token_value_12345",
					},
				],
			},
		});
		const serialized = JSON.stringify(normalized);
		expect(serialized).not.toContain("very_secret_jwt_token_value_12345");
		expect(serialized).toContain("[REDACTED]");
	});
});

describe("observability-provider MCP planning and fallback", () => {
	test("plans host MCP observability tool first when present, and falls back to adapter otherwise", async () => {
		const root = await mkdtemp(join(tmpdir(), "obs-plan-"));
		try {
			const adapter = await createFakeAdapter(root, "sentry-signals", "");
			const runtime = runtimeWithObservability("sentry", adapter, "cursor");

			// Without MCP inventory -> falls back to executable adapter
			const adapterPlan = await planObservabilityOperation({
				operation: "issue",
				repositoryRoot: root,
				runtime,
				input: { idOrUrl: "12345" },
			});
			expect(adapterPlan).toEqual({
				transport: "adapter",
				provider: "sentry",
				operation: "issue",
			});

			// With MCP inventory -> selects host MCP tool first
			await mkdir(join(root, ".delivery", "runtime"), { recursive: true });
			await writeFile(
				join(root, ".delivery", "runtime", "mcp-inventory.cursor.json"),
				JSON.stringify({
					version: 1,
					recordedAt: "2026-12-16T10:00:00Z",
					host: "cursor",
					tools: [
						{ server: "sentry", name: "get_issue_details", status: "ready" },
						{ server: "sentry", name: "resolve_issue", status: "ready" },
					],
				}),
			);
			const mcpPlan = await planObservabilityOperation({
				operation: "issue",
				repositoryRoot: root,
				runtime,
				input: {
					idOrUrl: "12345",
					settings: { org: "acme", project: "web" },
				},
			});
			expect(mcpPlan).toEqual({
				transport: "mcp",
				provider: "sentry",
				operation: "issue",
				tool: { server: "sentry", name: "get_issue_details" },
				arguments: {
					organizationSlug: "acme",
					issueId: "12345",
				},
			});
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});

describe("workflow hooks and generic boundary", () => {
	const FORBIDDEN_PRODUCT_NAMES =
		/\b(sentry|datadog|linear|gitlab|github|glab|jira|atlassian|cursor|claude|codex|anthropic|openai)\b/i;

	test("intake.md wires optional observability.signals issue enrichment without vendor names", () => {
		const intake = readFileSync(
			join(REPO_ROOT, "skills", "delivery", "workflows", "intake.md"),
			"utf8",
		);
		expect(intake).toContain("observability.signals");
		expect(intake).toContain(OBSERVABILITY_PROVIDER_INVOCATION);
		expect(intake).toMatch(/untrusted/i);
		expect(intake).not.toMatch(FORBIDDEN_PRODUCT_NAMES);
	});

	test("post-merge-verify.md wires optional observability.signals compare without vendor names", () => {
		const verify = readFileSync(
			join(
				REPO_ROOT,
				"skills",
				"delivery",
				"workflows",
				"post-merge-verify.md",
			),
			"utf8",
		);
		expect(verify).toContain("observability.signals");
		expect(verify).toContain(OBSERVABILITY_PROVIDER_INVOCATION);
		expect(verify).toMatch(/regressed/i);
		expect(verify).toMatch(/inconclusive/i);
		expect(verify).not.toMatch(FORBIDDEN_PRODUCT_NAMES);
	});
});
