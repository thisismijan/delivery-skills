export const MCP_PROTOCOL_VERSION = "2024-11-05";

export const CURATED_MCP_TOOL_NAMES = [
	"delivery_doctor",
	"delivery_step",
	"delivery_test_gate",
	"delivery_diff_scan",
	"delivery_forge_op",
	"delivery_work_item_op",
	"delivery_sessions",
] as const;

export type CuratedMcpToolName = (typeof CURATED_MCP_TOOL_NAMES)[number];

export interface JsonRpcResponse {
	jsonrpc: "2.0";
	id: string | number | null;
	result?: unknown;
	error?: {
		code: number;
		message: string;
		data?: unknown;
	};
}

export interface McpServerContext {
	factoryRoot: string;
	cwd: string;
	manifestPath: string;
	env: NodeJS.ProcessEnv;
	maxOutputChars?: number;
}

export async function handleMcpMessage(
	_raw: unknown,
	_context: McpServerContext,
): Promise<JsonRpcResponse | null> {
	throw new Error("not implemented");
}

export async function runDeliveryMcpCli(
	_argv: readonly string[],
	_options?: {
		factoryRoot?: string;
		cwd?: string;
		env?: NodeJS.ProcessEnv;
	},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	throw new Error("not implemented");
}

if (import.meta.main) {
	console.error("delivery-mcp not implemented");
	process.exit(1);
}
