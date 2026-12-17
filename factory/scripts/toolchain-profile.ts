import { z } from "zod";
import type { GateCommand } from "./test-gate";

export const EcosystemSchema = z.enum([
	"bun",
	"vitest",
	"jest",
	"pytest",
	"go",
	"cargo",
	"maven",
	"gradle",
	"dotnet",
]);
export type Ecosystem = z.infer<typeof EcosystemSchema>;

const ArgvSchema = z.array(z.string().min(1)).min(1);

export const PackageToolchainSchema = z.object({
	ecosystem: EcosystemSchema,
	cwd: z.string().min(1),
	manifest: z.string().min(1),
	testAllArgv: ArgvSchema,
	testFileArgvTemplate: ArgvSchema,
	lintArgv: ArgvSchema.optional(),
	formatArgv: ArgvSchema.optional(),
	typecheckArgv: ArgvSchema.optional(),
});
export type PackageToolchain = z.infer<typeof PackageToolchainSchema>;

export const ToolchainProfileSchema = z.object({
	version: z.literal(1),
	repoRoot: z.string().min(1),
	detected: z.boolean(),
	ecosystems: z.array(EcosystemSchema),
	packages: z.array(PackageToolchainSchema),
	primary: PackageToolchainSchema.optional(),
	testAllArgv: ArgvSchema.optional(),
	testFileArgvTemplate: ArgvSchema.optional(),
	lintArgv: ArgvSchema.optional(),
	formatArgv: ArgvSchema.optional(),
	typecheckArgv: ArgvSchema.optional(),
});
export type ToolchainProfile = z.infer<typeof ToolchainProfileSchema>;

export interface BuildGateCommandOptions {
	timeoutMs?: number;
	cwd?: string;
}

export async function detectToolchain(
	_repoRoot: string,
): Promise<ToolchainProfile> {
	throw new Error("not implemented");
}

export function buildGateCommand(
	_profile: ToolchainProfile,
	_gate: "red" | "green",
	_paths: readonly string[],
	_options?: BuildGateCommandOptions,
): GateCommand {
	throw new Error("not implemented");
}

export async function writeToolchainProfile(
	_repoRoot: string,
	_profile: ToolchainProfile,
): Promise<string> {
	throw new Error("not implemented");
}

if (import.meta.main) {
	console.error("not implemented");
	process.exit(1);
}
