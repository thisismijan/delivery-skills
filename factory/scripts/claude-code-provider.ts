import type { SessionProvider } from "./monitor-types";

export interface ClaudeCodeProviderOptions {
	claudeDir?: string;
	repoRoot?: string;
	stateRoot?: string;
	env?: Record<string, string | undefined>;
	isPidAlive?: (pid: number) => boolean;
	killProcessTree?: (pid: number) => Promise<{ ok: boolean; message: string }>;
	idleLimitMinutes?: number;
}

export function createClaudeCodeProvider(
	_options: ClaudeCodeProviderOptions = {},
): SessionProvider {
	throw new Error("createClaudeCodeProvider is not implemented");
}
