import { expect, test } from "bun:test";
import { MAX_FOLLOWUP_LENGTH, sendSessionFollowup } from "./monitor-followup";

const cloudSession = (id = "cursor-cloud:bc-123") => ({
	id,
	provider: "cursor-cloud",
});

test("rejects empty and whitespace-only follow-up text without network calls", async () => {
	let called = 0;
	const fetchFn = (async () => {
		called++;
		return new Response("{}", { status: 200 });
	}) as unknown as typeof fetch;

	for (const text of ["", "   ", "\n\t  "]) {
		const result = await sendSessionFollowup(cloudSession(), text, {
			env: { CURSOR_API_KEY: "secret-key" },
			fetchFn,
		});
		expect(result.ok).toBe(false);
		expect(result.status).toBe("invalid");
		expect(result.id).toBe("cursor-cloud:bc-123");
	}
	expect(called).toBe(0);
});

test("rejects follow-up text exceeding MAX_FOLLOWUP_LENGTH without network calls", async () => {
	let called = 0;
	const fetchFn = (async () => {
		called++;
		return new Response("{}", { status: 200 });
	}) as unknown as typeof fetch;

	const tooLong = "a".repeat(MAX_FOLLOWUP_LENGTH + 1);
	const result = await sendSessionFollowup(cloudSession(), tooLong, {
		env: { CURSOR_API_KEY: "secret-key" },
		fetchFn,
	});
	expect(result.ok).toBe(false);
	expect(result.status).toBe("invalid");
	expect(called).toBe(0);
});

test("returns clean structured refusal for unsupported providers without network calls", async () => {
	let called = 0;
	const fetchFn = (async () => {
		called++;
		return new Response("{}", { status: 200 });
	}) as unknown as typeof fetch;

	for (const provider of [
		"delivery",
		"claude-code",
		"codex-cli",
		"cursor-cli",
		"cursor-ide",
	]) {
		const result = await sendSessionFollowup(
			{ id: `${provider}:1`, provider },
			"Please continue",
			{ env: { CURSOR_API_KEY: "secret-key" }, fetchFn },
		);
		expect(result).toEqual({
			id: `${provider}:1`,
			ok: false,
			status: "unsupported",
			message: `Provider '${provider}' does not support session follow-ups`,
		});
	}
	expect(called).toBe(0);
});

test("rejects malformed cursor-cloud session id and missing API key without network calls", async () => {
	let called = 0;
	const fetchFn = (async () => {
		called++;
		return new Response("{}", { status: 200 });
	}) as unknown as typeof fetch;

	const badId = await sendSessionFollowup(
		{ id: "cursor-cloud:", provider: "cursor-cloud" },
		"hello",
		{ env: { CURSOR_API_KEY: "secret-key" }, fetchFn },
	);
	expect(badId.ok).toBe(false);
	expect(badId.status).toBe("invalid");

	const noKey = await sendSessionFollowup(cloudSession(), "hello", {
		env: {},
		fetchFn,
	});
	expect(noKey).toEqual({
		id: "cursor-cloud:bc-123",
		ok: false,
		status: "failed",
		message: "CURSOR_API_KEY is not set",
	});
	expect(called).toBe(0);
});

test("forwards valid follow-up to Cursor Cloud API with Basic auth and trimmed prompt text", async () => {
	const requests: {
		url: string;
		method?: string;
		headers: Record<string, string>;
		body: unknown;
	}[] = [];
	const fetchFn = (async (
		input: string | URL | Request,
		init?: RequestInit,
	) => {
		requests.push({
			url: String(input),
			method: init?.method,
			headers: (init?.headers ?? {}) as Record<string, string>,
			body: JSON.parse(String(init?.body ?? "{}")),
		});
		return new Response(JSON.stringify({ id: "bc/agent 1" }), { status: 200 });
	}) as unknown as typeof fetch;

	const result = await sendSessionFollowup(
		cloudSession("cursor-cloud:bc/agent 1"),
		"  Ship the fix  ",
		{
			env: { CURSOR_API_KEY: "my-api-key" },
			fetchFn,
		},
	);

	expect(result).toEqual({
		id: "cursor-cloud:bc/agent 1",
		ok: true,
		status: "sent",
		message: "Follow-up sent to bc/agent 1",
	});
	expect(requests).toHaveLength(1);
	expect(requests[0]?.url).toBe(
		"https://api.cursor.com/v0/agents/bc%2Fagent%201/followup",
	);
	expect(requests[0]?.method).toBe("POST");
	expect(requests[0]?.headers.Authorization).toBe(
		`Basic ${Buffer.from("my-api-key:").toString("base64")}`,
	);
	expect(requests[0]?.headers["Content-Type"]).toBe("application/json");
	expect(requests[0]?.body).toEqual({ prompt: { text: "Ship the fix" } });
});

test("scrubs credentials and control characters from HTTP and network errors", async () => {
	const key = "super-secret-cursor-key-98765";
	const basic = Buffer.from(`${key}:`).toString("base64");

	const authFail = await sendSessionFollowup(cloudSession(), "hello", {
		env: { CURSOR_API_KEY: key },
		fetchFn: (async () =>
			new Response("Unauthorized", { status: 401 })) as unknown as typeof fetch,
	});
	expect(authFail.ok).toBe(false);
	expect(authFail.status).toBe("failed");
	expect(authFail.message).toContain("401");
	expect(authFail.message).not.toContain(key);
	expect(authFail.message).not.toContain(basic);

	const serverFail = await sendSessionFollowup(cloudSession(), "hello", {
		env: { CURSOR_API_KEY: key },
		fetchFn: (async () =>
			new Response("boom", { status: 502 })) as unknown as typeof fetch,
	});
	expect(serverFail.ok).toBe(false);
	expect(serverFail.status).toBe("failed");
	expect(serverFail.message).toContain("502");

	const netFail = await sendSessionFollowup(cloudSession(), "hello", {
		env: { CURSOR_API_KEY: key },
		fetchFn: (async () => {
			throw new Error(
				`connect failed\nkey=${key} auth=Basic ${basic} raw=${encodeURIComponent(key)}\u0007`,
			);
		}) as unknown as typeof fetch,
	});
	expect(netFail.ok).toBe(false);
	expect(netFail.status).toBe("failed");
	expect(netFail.message).not.toContain(key);
	expect(netFail.message).not.toContain(basic);
	expect(netFail.message).not.toContain("\n");
	expect(netFail.message).not.toContain("\u0007");
	expect(netFail.message).toContain("[redacted]");
});

test("accepts exact MAX_FOLLOWUP_LENGTH and whitespace-padded MAX_FOLLOWUP_LENGTH text", async () => {
	const bodies: unknown[] = [];
	const fetchFn = (async (
		_input: string | URL | Request,
		init?: RequestInit,
	) => {
		bodies.push(JSON.parse(String(init?.body ?? "{}")));
		return new Response("{}", { status: 200 });
	}) as unknown as typeof fetch;

	const exact = "a".repeat(MAX_FOLLOWUP_LENGTH);
	const exactRes = await sendSessionFollowup(cloudSession(), exact, {
		env: { CURSOR_API_KEY: "my-api-key" },
		fetchFn,
	});
	expect(exactRes.ok).toBe(true);
	expect(exactRes.status).toBe("sent");

	const padded = `  \n${exact}\t  `;
	const paddedRes = await sendSessionFollowup(cloudSession(), padded, {
		env: { CURSOR_API_KEY: "my-api-key" },
		fetchFn,
	});
	expect(paddedRes.ok).toBe(true);
	expect(paddedRes.status).toBe("sent");
	expect(bodies).toEqual([
		{ prompt: { text: exact } },
		{ prompt: { text: exact } },
	]);
});

test("aborts follow-up request when AbortSignal timeout expires", async () => {
	let receivedSignal: AbortSignal | null | undefined;
	const fetchFn = (async (
		_input: string | URL | Request,
		init?: RequestInit,
	) => {
		receivedSignal = init?.signal;
		return await new Promise<Response>((_resolve, reject) => {
			if (!init?.signal) {
				reject(new Error("missing abort signal"));
				return;
			}
			if (init.signal.aborted) {
				reject(init.signal.reason ?? new Error("aborted"));
				return;
			}
			init.signal.addEventListener("abort", () => {
				reject(init.signal?.reason ?? new Error("aborted"));
			});
		});
	}) as unknown as typeof fetch;

	const result = await sendSessionFollowup(cloudSession(), "hello", {
		env: { CURSOR_API_KEY: "my-api-key" },
		fetchFn,
		timeoutMs: 10,
	});
	expect(receivedSignal).toBeDefined();
	expect(receivedSignal?.aborted).toBe(true);
	expect(result.ok).toBe(false);
	expect(result.status).toBe("failed");
});
