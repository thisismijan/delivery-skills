import { describe, expect, test } from "bun:test";
import { REDACTED, scrubCommandOutput } from "./output-scrub";

const JFROG_REF = `cmVmdG${"tu"}OjAxOjE3OTg3NjE2MDA6${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`;
const JFROG_KEY = `AKC${"p"}8xYz0123456789AbCdEfGhIjKlMnOpQrStUv`;
const GITLAB_ROUTABLE = `glpat${"-"}AbCdEfGhIjKlMnOpQrStUvWxYz01234567890123456.01.171vwbyyi`;
const ATLASSIAN_TOK = `ATATT${"3x"}FfGF0AbCdEf0123456789_-=xyz987654321`;
const GITHUB_TOK = `ghp${"_"}1234567890abcdefghijklmnopqrstuvwxyz`;
const AWS_KEY = `AKI${"A"}IOSFODNN7EXAMPLE`;
const NPM_TOK = `npm${"_"}AbCdEfGhIjKlMnOpQrStUvWxYz012345`;
const PYPI_TOK = `pypi${"-"}AgEIcHlwaS5vcmcCJDEyMzQ1Njc4OTA`;
const JWT_TOK = `${"eyJ"}hbGciOiJIUzI1NiJ9.${"eyJ"}zdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl`;

describe("scrubCommandOutput", () => {
	test("redacts Maven -X debug env.* dumps including tokens and metadata", () => {
		const raw = [
			"[DEBUG] Reading user settings from /home/ubuntu/.m2/settings.xml",
			`[DEBUG] env.GITLAB_TOKEN: ${GITLAB_ROUTABLE}`,
			`[DEBUG] env.IG_MAVEN_READ_TOKEN: ${JFROG_REF}`,
			`[DEBUG] env.JIRA_API_TOKEN: ${ATLASSIAN_TOK}`,
			"[DEBUG] env.JIRA_EMAIL: alice@example.internal",
			"[DEBUG] env.JIRA_SITE: https://acme.atlassian.net",
			"[DEBUG] env.PATH: /usr/local/bin:/usr/bin",
			"[ERROR] Tests run: 2, Failures: 1 -- in com.example.library.HoldTest",
		].join("\n");

		const scrubbed = scrubCommandOutput(raw);
		expect(scrubbed).toContain(`[DEBUG] env.GITLAB_TOKEN: ${REDACTED}`);
		expect(scrubbed).toContain(`[DEBUG] env.IG_MAVEN_READ_TOKEN: ${REDACTED}`);
		expect(scrubbed).toContain(`[DEBUG] env.JIRA_API_TOKEN: ${REDACTED}`);
		expect(scrubbed).toContain(`[DEBUG] env.JIRA_EMAIL: ${REDACTED}`);
		expect(scrubbed).toContain(`[DEBUG] env.JIRA_SITE: ${REDACTED}`);
		expect(scrubbed).toContain(`[DEBUG] env.PATH: ${REDACTED}`);
		expect(scrubbed).not.toContain(GITLAB_ROUTABLE);
		expect(scrubbed).not.toContain("171vwbyyi");
		expect(scrubbed).not.toContain(JFROG_REF);
		expect(scrubbed).not.toContain(ATLASSIAN_TOK);
		expect(scrubbed).not.toContain("alice@example.internal");
		expect(scrubbed).toContain("com.example.library.HoldTest");
	});

	test("redacts logger-prefixed env.* entries inside JSON-serialized output", () => {
		const raw = JSON.stringify({
			output: `[DEBUG] env.IG_MAVEN_READ_TOKEN: ${JFROG_REF}\n[DEBUG] env.JIRA_EMAIL: bob@example.internal\n[ERROR] failed`,
		});
		const scrubbed = scrubCommandOutput(raw);
		expect(() => JSON.parse(scrubbed)).not.toThrow();
		expect(scrubbed).not.toContain(JFROG_REF);
		expect(scrubbed).not.toContain("bob@example.internal");
		expect(JSON.parse(scrubbed).output).toContain("[ERROR] failed");
	});

	test.each([
		["JFrog reference token", JFROG_REF],
		["JFrog API key", JFROG_KEY],
		["routable GitLab PAT", GITLAB_ROUTABLE],
		["Atlassian API token", ATLASSIAN_TOK],
		["GitHub PAT", GITHUB_TOK],
		["AWS access key", AWS_KEY],
		["npm token", NPM_TOK],
		["PyPI token", PYPI_TOK],
		["JWT", JWT_TOK],
	])("redacts %s appearing inline in logs", (_label, token) => {
		const scrubbed = scrubCommandOutput(`request failed with ${token} at end`);
		expect(scrubbed).toBe(`request failed with ${REDACTED} at end`);
	});

	test("redacts sensitive env assignments, URL credentials, auth headers, _authToken, and PEM keys", () => {
		const raw = [
			"export IG_SPEC_TOKEN=custom-opaque-secret-value",
			"DB_PASSWORD=supersecretpassword",
			"//registry.npmjs.org/:_authToken=secret-npm-value",
			"Cloning https://x-access-token:opaque-pass@gitlab.com/org/repo.git",
			"Cloning ssh://git@gitlab.com/org/repo.git",
			"Authorization: Bearer customBearerSecretValue99",
			"X-API-Key: custom-api-key-value",
			`${"-----BEGIN"} RSA PRIVATE KEY-----`,
			"MIIEpAIBAAKCAQEAtestkeymaterial",
			`${"-----END"} RSA PRIVATE KEY-----`,
		].join("\n");

		const scrubbed = scrubCommandOutput(raw);
		expect(scrubbed).toContain(`export IG_SPEC_TOKEN=${REDACTED}`);
		expect(scrubbed).toContain(`DB_PASSWORD=${REDACTED}`);
		expect(scrubbed).toContain(`//registry.npmjs.org/:_authToken=${REDACTED}`);
		expect(scrubbed).toContain(`https://${REDACTED}@gitlab.com/org/repo.git`);
		expect(scrubbed).toContain("ssh://git@gitlab.com/org/repo.git");
		expect(scrubbed).toContain(`Authorization: Bearer ${REDACTED}`);
		expect(scrubbed).toContain(`X-API-Key: ${REDACTED}`);
		expect(scrubbed).not.toContain("MIIEpAIBAAKCAQEAtestkeymaterial");
		expect(scrubbed).not.toContain("custom-opaque-secret-value");
		expect(scrubbed).not.toContain("supersecretpassword");
		expect(scrubbed).not.toContain("opaque-pass");
	});

	test("redacts exact values of sensitive env vars even when format is unknown, without touching PWD or PATH", () => {
		const customSecret = "opaque-vendor-credential-99887766";
		const env = {
			CUSTOM_VENDOR_TOKEN: customSecret,
			CLOUD_AGENT_ALL_SECRET_NAMES: "CUSTOM_VENDOR_TOKEN,GITLAB_TOKEN",
			PWD: "/tmp/repo/project",
			PATH: "/usr/local/bin:/usr/bin",
		};
		const raw = [
			`echoed ${customSecret} on stderr`,
			"/tmp/repo/project/src/test/token.test.ts:12:3 assertion failed",
			"Expected: 3",
			"Received: 2",
		].join("\n");

		const scrubbed = scrubCommandOutput(raw, env);
		expect(scrubbed).toContain(`echoed ${REDACTED} on stderr`);
		expect(scrubbed).not.toContain(customSecret);
		expect(scrubbed).toContain(
			"/tmp/repo/project/src/test/token.test.ts:12:3 assertion failed",
		);
		expect(scrubbed).toContain("Expected: 3");
		expect(scrubbed).toContain("Received: 2");
	});
});
