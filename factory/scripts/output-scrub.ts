export const REDACTED = "[REDACTED]";

const SENSITIVE_ENV_NAME =
	/(?:^|_)(?:TOKEN|SECRET|PASS(?:WORD|WD|PHRASE)?|API_?KEY|APP(?:LICATION)?_?KEY|PRIVATE_?KEY|AUTH_?TOKEN|AUTH_?KEY|AUTH_?HEADER|AUTHORIZATION|CREDENTIAL|PAT|ACCESS_?KEY|CLIENT_?SECRET|SIGNING_?KEY|ENCRYPTION_?KEY|BEARER|COOKIE|SESSION_?KEY|JIRA_EMAIL|JIRA_SITE)(?:$|_)/i;
const EXCLUDED_ENV_SUFFIX = /(?:^|_)(?:NAMES|PATH|FILE|DIR|SOCK)$/i;
const MIN_ENV_SECRET_LEN = 8;

const LOGGER_ENV_LINE =
	/^(\s*\[(?:DEBUG|TRACE|INFO|WARN|ERROR)\]\s+env\.[A-Za-z_][A-Za-z0-9_]*\s*[:=]\s*).*$/gm;
const INLINE_LOGGER_ENV =
	/(\[(?:DEBUG|TRACE|INFO|WARN|ERROR)\]\s+env\.[A-Za-z_][A-Za-z0-9_]*\s*[:=]\s*)(?:[^\\"\r\n]|\\(?!n|r|"))*/g;
const SENSITIVE_ASSIGNMENT_LINE =
	/^(\s*(?:export\s+)?(?:env\.)?[A-Za-z_][A-Za-z0-9_.-]*(?:TOKEN|SECRET|PASS(?:WORD|WD|PHRASE)?|API_?KEY|APP(?:LICATION)?_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH_?TOKEN|AUTH_?KEY|ACCESS_?KEY|CLIENT_?SECRET|SIGNING_?KEY|ENCRYPTION_?KEY|JIRA_(?:EMAIL|SITE)|_authToken)[A-Za-z0-9_.-]*(?<!\.(?:ts|tsx|js|jsx|mjs|cjs|py|java|kt|go|rs|rb|cs|cpp|c|h|md|json|yaml|yml))(?:\s*=\s*|\s*:\s+)).*$/gim;

const PEM_PRIVATE_KEY_BLOCK =
	/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const PEM_PRIVATE_KEY_HEADER = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[^\r\n]*/g;
const URL_CREDENTIALS =
	/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@"'<>]+:[^\s/@"'<>]+@/g;

const AUTH_HEADER =
	/(\bAuthorization\s*[:=]\s*(?:Bearer|Basic|Token|Digest|ApiKey)\s+)[^\s"',;\\]+/gi;
const BEARER_TOKEN = /(\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}/g;
const API_KEY_HEADER =
	/(\b(?:X-API-Key|X-Auth-Token|Private-Token|Job-Token|DD-API-KEY|DD-APPLICATION-KEY)\s*[:=]\s*)[^\s"',;\\]+/gi;
const NPM_AUTH_TOKEN = /(\b_authToken\s*=\s*)[^\s"',;\\]+/g;

export const SECRET_TOKEN_PATTERNS: readonly RegExp[] = [
	/(?<![A-Za-z0-9+/_-])cmVmdGtu[A-Za-z0-9+/=_-]{10,}/g,
	/(?<![A-Za-z0-9])AKCp[A-Za-z0-9]{20,}/g,
	/(?<![A-Za-z0-9])glpat-[A-Za-z0-9._-]{15,}/g,
	/(?<![A-Za-z0-9])glrt-(?:t\d_)?[A-Za-z0-9._-]{15,}/g,
	/(?<![A-Za-z0-9])gloas-[A-Za-z0-9._-]{20,}/g,
	/(?<![A-Za-z0-9])glcbt-[0-9a-f]{1,5}_[A-Za-z0-9._-]{15,}/g,
	/(?<![A-Za-z0-9])gldt-[A-Za-z0-9._-]{15,}/g,
	/(?<![A-Za-z0-9])glptt-[A-Za-z0-9._-]{15,}/g,
	/(?<![A-Za-z0-9])ATATT3x[A-Za-z0-9_=-]{10,}/g,
	/(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{20,}/g,
	/(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}/g,
	/(?<![A-Za-z0-9])npm_[A-Za-z0-9]{20,}/g,
	/(?<![A-Za-z0-9])pypi-[A-Za-z0-9_-]{20,}/g,
	/(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g,
	/(?<![A-Za-z0-9])sk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{20,}/g,
	/(?<![A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{15,}/g,
	/(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g,
	/(?<![A-Za-z0-9])sntry[su]_[A-Za-z0-9_=-]{15,}/g,
	/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];

function sensitiveEnvValues(env: Record<string, string | undefined>): string[] {
	const values = new Set<string>();
	for (const [name, raw] of Object.entries(env)) {
		if (
			!raw ||
			!SENSITIVE_ENV_NAME.test(name) ||
			EXCLUDED_ENV_SUFFIX.test(name)
		)
			continue;
		const trimmed = raw.trim();
		if (trimmed.length < MIN_ENV_SECRET_LEN) continue;
		values.add(trimmed);
	}
	return [...values].sort((left, right) => right.length - left.length);
}

// Scrubs leaked environment dumps, credentials, and token patterns from
// captured command output while keeping test paths and failure output intact.
export function scrubCommandOutput(
	output: string,
	env?: Record<string, string | undefined>,
): string {
	let cleaned = output;
	if (env) {
		for (const value of sensitiveEnvValues(env)) {
			if (cleaned.includes(value)) {
				cleaned = cleaned.replaceAll(value, REDACTED);
			}
		}
	}
	cleaned = cleaned
		.replace(PEM_PRIVATE_KEY_BLOCK, REDACTED)
		.replace(PEM_PRIVATE_KEY_HEADER, REDACTED)
		.replace(LOGGER_ENV_LINE, `$1${REDACTED}`)
		.replace(INLINE_LOGGER_ENV, `$1${REDACTED}`)
		.replace(SENSITIVE_ASSIGNMENT_LINE, `$1${REDACTED}`)
		.replace(URL_CREDENTIALS, `$1${REDACTED}@`)
		.replace(AUTH_HEADER, `$1${REDACTED}`)
		.replace(BEARER_TOKEN, `$1${REDACTED}`)
		.replace(API_KEY_HEADER, `$1${REDACTED}`)
		.replace(NPM_AUTH_TOKEN, `$1${REDACTED}`);
	for (const pattern of SECRET_TOKEN_PATTERNS) {
		cleaned = cleaned.replace(pattern, REDACTED);
	}
	return cleaned;
}
