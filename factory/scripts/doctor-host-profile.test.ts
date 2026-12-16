import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installCursorMutationHook } from "./cursor-settings";
import {
	type DoctorCheck,
	doctorReadiness,
	formatDoctorReport,
	formatDoctorVerdict,
	hostProfileDoctorCheck,
	runDoctor,
} from "./doctor";
import { READ_ONLY_STAGES, parseRuntimeManifest } from "./runtime-manifest";
import { canStartStage } from "./stage-gating";

const FACTORY_ROOT = join(import.meta.dir, "..");
const PACK_ROOT = join(FACTORY_ROOT, "..");

interface Fixture {
	root: string;
	factory: string;
	repo: string;
}

async function git(cwd: string, ...args: string[]) {
	const proc = Bun.spawn(["git", ...args], {
		cwd,
		stdout: "ignore",
		stderr: "ignore",
	});
	await proc.exited;
}

async function fixture(manifest: unknown, evidence: boolean): Promise<Fixture> {
	const root = await mkdtemp(join(tmpdir(), "doctor-host-profile-"));
	const factory = join(root, "skills", "_factory");
	const delivery = join(root, "skills", "delivery");
	const repo = join(root, "repo");
	await mkdir(factory, { recursive: true });
	await mkdir(delivery, { recursive: true });
	await mkdir(repo, { recursive: true });
	for (const [src, dest] of [
		[join(FACTORY_ROOT, "package.json"), "package.json"],
		[join(FACTORY_ROOT, "model-catalogue.json"), "model-catalogue.json"],
	] as const) {
		await writeFile(join(factory, dest), await Bun.file(src).text());
	}
	for (const name of ["SDLC-CONSTITUTION.md", "sdlc-constitution.json"]) {
		await writeFile(
			join(delivery, name),
			await Bun.file(join(PACK_ROOT, "skills", "delivery", name)).text(),
		);
	}
	await symlink(
		join(FACTORY_ROOT, "node_modules"),
		join(factory, "node_modules"),
	);
	await writeFile(
		join(factory, "runtime-manifest.json"),
		JSON.stringify(manifest),
	);
	if (evidence) {
		await writeFile(join(factory, ".mutation-guard-enforced"), "verified\n");
	}
	await git(repo, "init", "-q");
	return { root, factory, repo };
}

const process_run = {
	available: true,
	mode: "native",
	invocation: "bun",
};

function guard(
	enforcement: "enforced" | "unenforced",
	invocation = "hook.pre-mutation",
) {
	return {
		available: true,
		mode: "native",
		invocation,
		enforcement,
	};
}

async function diagnose(
	box: Fixture,
	env: Record<string, string | undefined> = {},
) {
	return runDoctor({
		factoryRoot: box.factory,
		cwd: box.repo,
		env: { HOME: box.root, ...env },
		which: () => null,
	});
}

function profileCheck(checks: DoctorCheck[]) {
	return checks.find((check) => check.name === "Host profile");
}

test("a manifest without an enforced guard reports a ready read-only profile", async () => {
	const box = await fixture(
		{
			version: 1,
			capabilities: {
				"process.run": process_run,
				"mutation.guard": guard("unenforced"),
			},
		},
		false,
	);
	try {
		const report = await diagnose(box);
		expect(report.profile).toBe("read-only");
		expect(report.readOnlyReady).toBe(true);
		expect(report.fullLifecycleReady).toBe(false);
		const check = profileCheck(report.checks);
		expect(check).toMatchObject({
			category: "Ready now",
			required: false,
			ok: true,
		});
		for (const stage of READ_ONLY_STAGES) {
			expect(check?.detail).toContain(stage);
		}
		expect(check?.detail).toContain("full-lifecycle host");
		expect(check?.detail).not.toMatch(/[\u2013\u2014]/);
		const guardCheck = report.checks.find(
			(entry) => entry.name === "Mutation guard",
		);
		expect(guardCheck).toMatchObject({
			category: "Host limitation",
			ok: false,
		});
		const output = formatDoctorReport(report);
		expect(output).toContain("Read-only lifecycle is available");
		expect(output).not.toContain("Read-only lifecycle is not ready");
		expect(formatDoctorVerdict(report)).toContain(
			"Host profile is read-only; mutating stages need a full-lifecycle host.",
		);
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("a manifest configured for read-only mode reports a ready read-only profile", async () => {
	const box = await fixture(
		{
			version: 1,
			profile: "read-only",
			capabilities: {
				"process.run": process_run,
				"mutation.guard": guard("enforced"),
			},
		},
		true,
	);
	try {
		const report = await diagnose(box);
		expect(
			report.checks.find((check) => check.name === "Mutation guard"),
		).toMatchObject({ category: "Ready now", ok: true });
		expect(report.profile).toBe("read-only");
		expect(report.readOnlyReady).toBe(true);
		expect(report.fullLifecycleReady).toBe(false);
		expect(profileCheck(report.checks)).toMatchObject({
			category: "Ready now",
			ok: true,
		});
		expect(formatDoctorVerdict(report)).toContain("Host profile is read-only");
		expect(formatDoctorReport(report)).not.toContain("Full lifecycle is ready");
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("a verified mutation guard host reports the full-lifecycle profile", async () => {
	const box = await fixture(
		{
			version: 1,
			capabilities: {
				"process.run": process_run,
				"mutation.guard": guard("enforced"),
			},
		},
		true,
	);
	try {
		const report = await diagnose(box);
		expect(report.profile).toBe("full-lifecycle");
		expect(report.readOnlyReady).toBe(true);
		expect(report.fullLifecycleReady).toBe(true);
		expect(profileCheck(report.checks)).toMatchObject({
			category: "Ready now",
			ok: true,
		});
		expect(profileCheck(report.checks)?.detail).toContain("full-lifecycle");
		expect(formatDoctorReport(report)).toContain("Full lifecycle is ready");
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("an adapter host reports full-lifecycle only while its live hook carries the guard", async () => {
	const box = await fixture(
		{
			version: 1,
			adapter: "cursor",
			capabilities: {
				"process.run": process_run,
				"mutation.guard": guard("enforced", "adapters/cursor/hooks.json"),
			},
		},
		false,
	);
	try {
		const hooks = join(box.root, "hooks.json");
		const env = { CURSOR_HOOKS_FILE: hooks };
		const before = await diagnose(box, env);
		expect(
			before.checks.find((check) => check.name === "Mutation guard"),
		).toMatchObject({ category: "Needs setup", ok: false });
		expect(
			before.checks.find((check) => check.name === "Mutation guard")?.detail,
		).toContain("rerun the Cursor adapter");
		expect(before.profile).toBe("read-only");
		expect(before.fullLifecycleReady).toBe(false);
		expect(before.readOnlyReady).toBe(true);
		const declared = parseRuntimeManifest({
			version: 1,
			adapter: "cursor",
			capabilities: {
				"process.run": process_run,
				"mutation.guard": guard("enforced", "adapters/cursor/hooks.json"),
			},
		});
		expect(canStartStage({ stage: "execute", runtime: declared }).allowed).toBe(
			true,
		);
		expect(before.checks.find((c) => c.name === "Host profile")).toMatchObject({
			category: "Needs setup",
			ok: false,
		});
		expect(
			before.checks.find((c) => c.name === "Host profile")?.detail,
		).toContain("stage gating allows mutating stages");
		const verdict = formatDoctorVerdict(before);
		expect(verdict).toContain("stage gating still allows mutating stages");
		expect(verdict).not.toContain("need a full-lifecycle host");

		await installCursorMutationHook(
			hooks,
			box.factory,
			join(box.factory, ".mutation-guard-enforced"),
		);
		const after = await diagnose(box, env);
		expect(
			after.checks.find((check) => check.name === "Mutation guard"),
		).toMatchObject({ category: "Ready now", ok: true });
		expect(after.profile).toBe("full-lifecycle");
		expect(after.fullLifecycleReady).toBe(true);
		expect(after.checks.find((c) => c.name === "Host profile")).toMatchObject({
			category: "Ready now",
			ok: true,
		});
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("readiness derives the profile from the guard check unless read-only is declared", () => {
	const base: DoctorCheck = {
		category: "Ready now",
		name: "Runtime manifest",
		detail: "valid",
		required: true,
		ok: true,
	};
	const guardCheck = (ok: boolean): DoctorCheck => ({
		category: ok ? "Ready now" : "Host limitation",
		name: "Mutation guard",
		detail: "x",
		required: false,
		ok,
	});
	expect(doctorReadiness([base]).profile).toBe("read-only");
	expect(doctorReadiness([base, guardCheck(false)]).profile).toBe("read-only");
	expect(doctorReadiness([base, guardCheck(true)])).toMatchObject({
		profile: "full-lifecycle",
		fullLifecycleReady: true,
	});
	expect(doctorReadiness([base, guardCheck(true)], "read-only")).toMatchObject({
		profile: "read-only",
		readOnlyReady: true,
		fullLifecycleReady: false,
	});
});

test("a failing required prerequisite withholds the ready profile", async () => {
	const box = await fixture(
		{
			version: 1,
			capabilities: {
				"process.run": process_run,
				"mutation.guard": guard("unenforced"),
			},
		},
		false,
	);
	try {
		await rm(join(box.factory, "node_modules"), { force: true });
		const report = await diagnose(box);
		expect(report.readOnlyReady).toBe(false);
		expect(profileCheck(report.checks)).toMatchObject({
			category: "Needs setup",
			required: false,
			ok: false,
		});
		const output = formatDoctorReport(report);
		expect(output).toContain("Read-only lifecycle is not ready");
		expect(output).not.toContain("read-only profile ready");
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("a full-lifecycle profile is not reported ready while a lifecycle item is unresolved", async () => {
	const box = await fixture(
		{
			version: 1,
			capabilities: {
				"process.run": process_run,
				"mutation.guard": guard("enforced"),
			},
		},
		true,
	);
	try {
		await writeFile(
			join(box.factory, "package.json"),
			JSON.stringify({ packageManager: "bun@0.0.1" }),
		);
		const report = await diagnose(box);
		expect(report.profile).toBe("full-lifecycle");
		expect(report.readOnlyReady).toBe(true);
		expect(report.fullLifecycleReady).toBe(false);
		const check = profileCheck(report.checks);
		expect(check).toMatchObject({ category: "Needs setup", ok: false });
		expect(check?.detail).not.toContain("every stage can run");
		expect(formatDoctorReport(report)).not.toContain("Full lifecycle is ready");
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});

test("the host profile check follows the readiness flags", () => {
	expect(
		hostProfileDoctorCheck("full-lifecycle", {
			readOnlyReady: true,
			fullLifecycleReady: true,
		}),
	).toMatchObject({ category: "Ready now", ok: true });
	expect(
		hostProfileDoctorCheck("read-only", {
			readOnlyReady: true,
			fullLifecycleReady: false,
		}),
	).toMatchObject({ category: "Ready now", ok: true });
	expect(
		hostProfileDoctorCheck("read-only", {
			readOnlyReady: false,
			fullLifecycleReady: false,
		}),
	).toMatchObject({ category: "Needs setup", ok: false });
});

test("a guard marked enforced but unavailable is read-only in doctor and in stage gating", async () => {
	const manifest = {
		version: 1,
		capabilities: {
			"process.run": process_run,
			"mutation.guard": {
				available: false,
				mode: "unavailable",
				enforcement: "enforced",
			},
		},
	};
	const box = await fixture(manifest, true);
	try {
		const report = await diagnose(box);
		expect(report.profile).toBe("read-only");
		expect(report.fullLifecycleReady).toBe(false);
		const gate = canStartStage({
			stage: "execute",
			runtime: parseRuntimeManifest(manifest),
		});
		expect(gate.allowed).toBe(false);
		expect(gate.profile).toBe(report.profile);
		expect(formatDoctorReport(report)).not.toContain("Full lifecycle is ready");
	} finally {
		await rm(box.root, { recursive: true, force: true });
	}
});
