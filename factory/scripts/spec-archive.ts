export interface SpecFoldSummary {
	capability: string;
	targetPath: string;
	created: boolean;
	added: string[];
	modified: string[];
	removed: string[];
}

export interface ArchiveResult {
	ok: boolean;
	dryRun: boolean;
	changeName: string;
	sourcePath: string;
	archivePath: string;
	date: string;
	tasks: { checked: number; unchecked: number };
	specs: SpecFoldSummary[];
}

export interface ArchiveOptions {
	dryRun?: boolean;
	date?: string;
	allowUnchecked?: boolean;
}

export async function listActiveChanges(_repoRoot: string): Promise<string[]> {
	throw new Error("not implemented");
}

export async function archiveChange(
	_repoRoot: string,
	_changeName: string,
	_options?: ArchiveOptions,
): Promise<ArchiveResult> {
	throw new Error("not implemented");
}

if (import.meta.main) {
	console.error("not implemented");
	process.exit(1);
}
