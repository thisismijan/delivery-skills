import type { SessionProvider } from "./monitor-types";

export interface CursorCloudProviderOptions {
	env?: Record<string, string | undefined>;
	apiBaseUrl?: string;
	fetchFn?: typeof fetch;
	timeoutMs?: number;
}

export function createCursorCloudProvider(
	_options?: CursorCloudProviderOptions,
): SessionProvider {
	throw new Error("createCursorCloudProvider is not implemented");
}
