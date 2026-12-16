import type { SessionProvider } from "./monitor-types";

export interface CodexProcess {
	pid: number;
	command: string;
	cwd?: string;
}

export interface CodexCliProviderOptions {
	codexDir?: string;
	repoRoot?: string;
	stateRoot?: string;
	env?: Record<string, string | undefined>;
	listProcesses?: () => Promise<CodexProcess[]>;
	killProcessTree?: (pid: number) => Promise<{ ok: boolean; message: string }>;
	idleLimitMinutes?: number;
}

export function createCodexCliProvider(
	_options: CodexCliProviderOptions = {},
): SessionProvider {
	return {
		id: "codex-cli",
		async listSessions() {
			throw new Error("codex-cli provider is not implemented");
		},
		async stopSession() {
			throw new Error("codex-cli provider is not implemented");
		},
	};
}
