import { expect, test } from "bun:test";
import { providerFailureMessage, safeProviderError } from "./provider-error";

test("keeps one actionable provider error line", () => {
	expect(
		providerFailureMessage({
			subject: "The forge provider",
			operation: "create",
			code: 1,
			stderr:
				"Cannot determine the GitLab project from the repository origin; set GL_PROJECT.\nstack details",
		}),
	).toBe(
		"The forge provider failed create (exit 1): Cannot determine the GitLab project from the repository origin; set GL_PROJECT.",
	);
});

test("redacts credentials before presenting provider errors", () => {
	const error = safeProviderError(
		"token=glpat-secret https://user:password@example.test/project lin_api_linearsecret123",
	);
	expect(error).toContain("[credential redacted]");
	expect(error).toContain("https://[redacted]@example.test/project");
	expect(error).not.toContain("glpat-secret");
	expect(error).not.toContain("password");
	expect(error).not.toContain("lin_api_linearsecret123");
});

test("redacts Authorization Bearer headers without leaving the token exposed", () => {
	const error = safeProviderError(
		"HTTP 401 Authorization: Bearer secret_bearer_token_9876543210 failed",
	);
	expect(error).toContain("[credential redacted]");
	expect(error).not.toContain("secret_bearer_token_9876543210");
});

test("omits empty provider stderr", () => {
	expect(safeProviderError("\n")).toBeUndefined();
});
