import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	constitutionSkewDoctorCheck,
	doctorReadiness,
	formatDoctorReport,
	runDoctor,
} from "./doctor";
import {
	defaultRuntimeManifest,
	overlayRuntimeManifest,
	parseRuntimeManifest,
} from "./runtime-manifest";
import { freezeRunContract, loadConstitution } from "./sdlc-constitution";

const PACK_FACTORY_ROOT = join(import.meta.dir, "..");
const INSTALLED_HASH = `sha256:${"a".repeat(64)}`;
const OTHER_HASH = `sha256:${"b".repeat(64)}`;
const THIRD_HASH = `sha256:${"c".repeat(64)}`;

function sampleDraft(runId: string) {
	return {
		version: 1 as const,
		runId,
		planVersion: 1,
		goal: `Goal for ${runId}`,
		scope: [`${runId}: slice`],
		nonGoals: [],
		tickets: [
			{
				key: "XHP-4",
				title: "Add multi-host sync and skew check",
				acceptance: ["Doctor detects constitution skew."],
				blockedBy: [],
			},
		],
		permittedWrites: ["implementation", "tests", "ledger"],
		humanOwned: [
			"merge" as const,
			"tracker-close" as const,
			"release-risk" as const,
			"gate-override" as const,
			"skill-install" as const,
		],
		approval: {
			who: "operator",
			words: "approved",
			at: "2026-12-08T12:00:00Z",
		},
	};
}

function manifestWithAdapter(adapter?: string) {
	return overlayRuntimeManifest(
		defaultRuntimeManifest(true),
		parseRuntimeManifest({
			version: 1,
			...(adapter ? { adapter } : {}),
			capabilities: {},
		}),
	);
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
	const dir = await mkdtemp(join(tmpdir(), "doctor-skew-"));
	try {
		await fn(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

test("passes cleanly when .delivery/runs does not exist", async () => {
	await withTempDir(async (dir) => {
		const check = await constitutionSkewDoctorCheck({
			cwd: dir,
			factoryRoot: join(dir, "skills", "_factory"),
			installedHash: INSTALLED_HASH,
			env: {},
		});
		expect(check).toMatchObject({
			category: "Ready now",
			name: "Constitution skew",
			ok: true,
		});
		expect(check.detail).toContain("no active run contracts");
	});
});

test("passes cleanly when runs directory has ledgers but no run contracts", async () => {
	await withTempDir(async (dir) => {
		const runsDir = join(dir, ".delivery", "runs");
		await mkdir(runsDir, { recursive: true });
		await writeFile(join(runsDir, "run-1.md"), "# Ledger\n");

		const check = await constitutionSkewDoctorCheck({
			cwd: dir,
			factoryRoot: join(dir, "skills", "_factory"),
			installedHash: INSTALLED_HASH,
			env: {},
		});
		expect(check).toMatchObject({
			category: "Ready now",
			name: "Constitution skew",
			ok: true,
		});
	});
});

test("passes cleanly when all active run contracts match the installed constitution hash", async () => {
	await withTempDir(async (dir) => {
		const runsDir = join(dir, ".delivery", "runs");
		await mkdir(runsDir, { recursive: true });
		const first = freezeRunContract(sampleDraft("run-alpha"), INSTALLED_HASH);
		const second = freezeRunContract(sampleDraft("run-beta"), INSTALLED_HASH);
		await writeFile(
			join(runsDir, "run-alpha.run-contract.json"),
			JSON.stringify(first, null, 2),
		);
		await writeFile(
			join(runsDir, "run-beta.run-contract.json"),
			JSON.stringify(second, null, 2),
		);

		const check = await constitutionSkewDoctorCheck({
			cwd: dir,
			factoryRoot: join(dir, "skills", "_factory"),
			installedHash: INSTALLED_HASH,
			env: {},
		});
		expect(check).toMatchObject({
			category: "Ready now",
			name: "Constitution skew",
			ok: true,
		});
		expect(check.detail).toContain("2 active run contracts");
		expect(check.detail).toContain(INSTALLED_HASH);
	});
});

test("reports skew with run id, expected and installed hashes, and exact reinstall command", async () => {
	await withTempDir(async (dir) => {
		const runsDir = join(dir, ".delivery", "runs");
		const skillsDir = join(dir, "cursor-skills");
		await mkdir(runsDir, { recursive: true });
		const skewed = freezeRunContract(sampleDraft("epic-skew"), OTHER_HASH);
		await writeFile(
			join(runsDir, "epic-skew.run-contract.json"),
			JSON.stringify(skewed, null, 2),
		);

		const check = await constitutionSkewDoctorCheck({
			cwd: dir,
			factoryRoot: join(skillsDir, "_factory"),
			installedHash: INSTALLED_HASH,
			env: {},
			runtime: manifestWithAdapter("cursor"),
		});
		expect(check).toMatchObject({
			category: "Needs setup",
			name: "Constitution skew",
			ok: false,
		});
		expect(check.detail).toContain("epic-skew");
		expect(check.detail).toContain(OTHER_HASH);
		expect(check.detail).toContain(INSTALLED_HASH);
		expect(check.detail).toContain(
			`./install.sh --skills-dir ${skillsDir} --adapter cursor`,
		);
		expect(check.detail).toContain("bash adapters/sync-hosts.sh");
	});
});

test("preserves installed providers in overlay order in the doctor reinstall command", async () => {
	await withTempDir(async (dir) => {
		const runsDir = join(dir, ".delivery", "runs");
		const skillsDir = join(dir, "cursor-skills");
		await mkdir(runsDir, { recursive: true });
		await writeFile(
			join(runsDir, "prov-skew.run-contract.json"),
			JSON.stringify(
				freezeRunContract(sampleDraft("prov-skew"), OTHER_HASH),
				null,
				2,
			),
		);

		const runtime = overlayRuntimeManifest(
			defaultRuntimeManifest(true),
			parseRuntimeManifest({
				version: 1,
				adapter: "cursor",
				capabilities: {
					"forge.change": {
						available: true,
						mode: "adapter",
						invocation: "exec:/bin/github-forge",
						provider: "github",
					},
					"review.publish": {
						available: true,
						mode: "adapter",
						invocation: "exec:/bin/github-forge",
						provider: "github",
					},
					"tracker.item": {
						available: true,
						mode: "adapter",
						invocation: "exec:/bin/jira-tracker",
						provider: "jira",
					},
				},
			}),
		);

		const check = await constitutionSkewDoctorCheck({
			cwd: dir,
			factoryRoot: join(skillsDir, "_factory"),
			installedHash: INSTALLED_HASH,
			env: {},
			runtime,
		});
		expect(check).toMatchObject({
			category: "Needs setup",
			name: "Constitution skew",
			ok: false,
		});
		expect(check.detail).toContain(
			`./install.sh --skills-dir ${skillsDir} --adapter cursor --provider github --provider jira`,
		);
	});
});

test("excludes local-files and unavailable providers from the doctor reinstall command", async () => {
	await withTempDir(async (dir) => {
		const runsDir = join(dir, ".delivery", "runs");
		const skillsDir = join(dir, "cursor-skills");
		await mkdir(runsDir, { recursive: true });
		await writeFile(
			join(runsDir, "local-skew.run-contract.json"),
			JSON.stringify(
				freezeRunContract(sampleDraft("local-skew"), OTHER_HASH),
				null,
				2,
			),
		);

		const runtime = overlayRuntimeManifest(
			defaultRuntimeManifest(true),
			parseRuntimeManifest({
				version: 1,
				adapter: "cursor",
				capabilities: {
					"forge.change": {
						available: true,
						mode: "adapter",
						invocation: "exec:/bin/gitlab-forge",
						provider: "gitlab",
					},
					"tracker.item": {
						available: true,
						mode: "adapter",
						invocation: "exec:/bin/local",
						provider: "local-files",
					},
				},
			}),
		);

		const check = await constitutionSkewDoctorCheck({
			cwd: dir,
			factoryRoot: join(skillsDir, "_factory"),
			installedHash: INSTALLED_HASH,
			env: {},
			runtime,
		});
		expect(check.detail).toContain(
			`./install.sh --skills-dir ${skillsDir} --adapter cursor --provider gitlab\``,
		);
		expect(check.detail).not.toContain("--provider local-files");
	});
});

test("respects DELIVERY_STATE_ROOT when scanning active run contracts", async () => {
	await withTempDir(async (dir) => {
		const repo = join(dir, "repo");
		const stateRoot = join(dir, "shared-state");
		await mkdir(repo, { recursive: true });
		await mkdir(join(stateRoot, "runs"), { recursive: true });
		const skewed = freezeRunContract(sampleDraft("shared-run"), THIRD_HASH);
		await writeFile(
			join(stateRoot, "runs", "shared-run.run-contract.json"),
			JSON.stringify(skewed, null, 2),
		);

		const check = await constitutionSkewDoctorCheck({
			cwd: repo,
			factoryRoot: join(dir, "claude skills", "_factory"),
			installedHash: INSTALLED_HASH,
			env: { DELIVERY_STATE_ROOT: stateRoot },
			runtime: manifestWithAdapter("claude-code"),
		});
		expect(check).toMatchObject({
			category: "Needs setup",
			name: "Constitution skew",
			ok: false,
		});
		expect(check.detail).toContain("shared-run");
		expect(check.detail).toContain(THIRD_HASH);
		expect(check.detail).toContain(INSTALLED_HASH);
		expect(check.detail).toContain(
			`./install.sh --skills-dir '${join(dir, "claude skills")}' --adapter claude-code`,
		);
	});
});

test("fails closed when an active run contract is unreadable or lacks constitutionHash", async () => {
	await withTempDir(async (dir) => {
		const runsDir = join(dir, ".delivery", "runs");
		await mkdir(runsDir, { recursive: true });
		await writeFile(join(runsDir, "broken.run-contract.json"), "{not-json");
		await writeFile(
			join(runsDir, "missing-hash.run-contract.json"),
			JSON.stringify({ runId: "missing-hash" }),
		);

		const check = await constitutionSkewDoctorCheck({
			cwd: dir,
			factoryRoot: PACK_FACTORY_ROOT,
			installedHash: INSTALLED_HASH,
			env: {},
		});
		expect(check).toMatchObject({
			category: "Needs setup",
			name: "Constitution skew",
			ok: false,
		});
		expect(check.detail).toContain("broken.run-contract.json");
		expect(check.detail).toContain("missing-hash.run-contract.json");
	});
});

test("constitution skew blocks fullLifecycleReady while leaving readOnlyReady intact", () => {
	const checks = [
		{
			category: "Ready now" as const,
			name: "Bun runtime",
			detail: "1.4.2",
			required: true,
			ok: true,
		},
		{
			category: "Ready now" as const,
			name: "Mutation guard",
			detail: "verified",
			required: false,
			ok: true,
		},
		{
			category: "Needs setup" as const,
			name: "Constitution skew",
			detail: `run epic-skew expects ${OTHER_HASH} (installed ${INSTALLED_HASH})`,
			required: false,
			ok: false,
		},
	];
	expect(doctorReadiness(checks)).toMatchObject({
		readOnlyReady: true,
		fullLifecycleReady: false,
	});
	const rendered = formatDoctorReport({
		checks,
		...doctorReadiness(checks),
	});
	expect(rendered).toContain("NEEDS SETUP");
	expect(rendered).toContain("Constitution skew");
	expect(rendered).not.toContain("Full lifecycle is ready");
});

test("reports only skewed contracts when matching and skewed contracts coexist", async () => {
	await withTempDir(async (dir) => {
		const runsDir = join(dir, ".delivery", "runs");
		await mkdir(runsDir, { recursive: true });
		await writeFile(
			join(runsDir, "matching-run.run-contract.json"),
			JSON.stringify(
				freezeRunContract(sampleDraft("matching-run"), INSTALLED_HASH),
				null,
				2,
			),
		);
		await writeFile(
			join(runsDir, "drifted-run.run-contract.json"),
			JSON.stringify(
				freezeRunContract(sampleDraft("drifted-run"), OTHER_HASH),
				null,
				2,
			),
		);

		const check = await constitutionSkewDoctorCheck({
			cwd: dir,
			factoryRoot: join(dir, "skills", "_factory"),
			installedHash: INSTALLED_HASH,
			env: {},
		});
		expect(check).toMatchObject({
			category: "Needs setup",
			name: "Constitution skew",
			ok: false,
		});
		expect(check.detail).toContain("drifted-run");
		expect(check.detail).not.toContain("matching-run");
		expect(check.detail).toContain(OTHER_HASH);
		expect(check.detail).toContain(INSTALLED_HASH);
	});
});

test("runDoctor reports constitution skew for an active mismatched contract and passes when matching", async () => {
	await withTempDir(async (dir) => {
		const live = loadConstitution(PACK_FACTORY_ROOT);
		const runsDir = join(dir, ".delivery", "runs");
		await mkdir(runsDir, { recursive: true });
		const skewedHash = live.hash === OTHER_HASH ? THIRD_HASH : OTHER_HASH;
		const skewed = freezeRunContract(sampleDraft("live-skew-run"), skewedHash);
		await writeFile(
			join(runsDir, "live-skew-run.run-contract.json"),
			JSON.stringify(skewed, null, 2),
		);

		const report = await runDoctor({
			factoryRoot: PACK_FACTORY_ROOT,
			cwd: dir,
			env: { HOME: dir },
			which: () => null,
		});
		const skewCheck = report.checks.find(
			(check) => check.name === "Constitution skew",
		);
		expect(skewCheck).toBeDefined();
		expect(skewCheck).toMatchObject({
			category: "Needs setup",
			ok: false,
		});
		expect(skewCheck?.detail).toContain("live-skew-run");
		expect(skewCheck?.detail).toContain(skewedHash);
		expect(skewCheck?.detail).toContain(live.hash);
		expect(skewCheck?.detail).toContain("./install.sh --skills-dir");
		expect(skewCheck?.detail).toContain("bash adapters/sync-hosts.sh");
		expect(report.fullLifecycleReady).toBe(false);

		const matching = freezeRunContract(sampleDraft("live-skew-run"), live.hash);
		await writeFile(
			join(runsDir, "live-skew-run.run-contract.json"),
			JSON.stringify(matching, null, 2),
		);
		const cleanReport = await runDoctor({
			factoryRoot: PACK_FACTORY_ROOT,
			cwd: dir,
			env: { HOME: dir },
			which: () => null,
		});
		expect(
			cleanReport.checks.find((check) => check.name === "Constitution skew"),
		).toMatchObject({
			category: "Ready now",
			ok: true,
		});
	});
});
