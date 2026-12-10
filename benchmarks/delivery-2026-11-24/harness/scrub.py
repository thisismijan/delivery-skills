"""Scrub leaked environment dumps, credentials, and token patterns from harness command output."""
import os
import re

REDACTED = "[REDACTED]"

_SENSITIVE_ENV_NAME = re.compile(
    r"(?:^|_)(?:TOKEN|SECRET|PASS(?:WORD|WD|PHRASE)?|API_?KEY|PRIVATE_?KEY|"
    r"AUTH_?TOKEN|AUTH_?KEY|AUTH_?HEADER|AUTHORIZATION|CREDENTIAL|PAT|"
    r"ACCESS_?KEY|CLIENT_?SECRET|SIGNING_?KEY|ENCRYPTION_?KEY|BEARER|COOKIE|"
    r"SESSION_?KEY|JIRA_EMAIL|JIRA_SITE)(?:$|_)",
    re.IGNORECASE,
)
_EXCLUDED_ENV_SUFFIX = re.compile(r"(?:^|_)(?:NAMES|PATH|FILE|DIR|SOCK)$", re.IGNORECASE)
_MIN_ENV_SECRET_LEN = 8

_LOGGER_ENV_LINE = re.compile(
    r"^(\s*\[(?:DEBUG|TRACE|INFO|WARN|ERROR)\]\s+env\.[A-Za-z_][A-Za-z0-9_]*\s*[:=]\s*).*$",
    re.MULTILINE,
)
_INLINE_LOGGER_ENV = re.compile(
    r'(\[(?:DEBUG|TRACE|INFO|WARN|ERROR)\]\s+env\.[A-Za-z_][A-Za-z0-9_]*\s*[:=]\s*)(?:[^\\"\r\n]|\\(?!n|r|"))*'
)
_SOURCE_EXTS = (
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".java",
    ".kt", ".go", ".rs", ".rb", ".cs", ".cpp", ".c", ".h",
    ".md", ".json", ".yaml", ".yml",
)
_SENSITIVE_ASSIGNMENT_LINE = re.compile(
    r"^(\s*(?:export\s+)?(?:env\.)?"
    r"([A-Za-z_][A-Za-z0-9_.-]*"
    r"(?:TOKEN|SECRET|PASS(?:WORD|WD|PHRASE)?|API_?KEY|PRIVATE_?KEY|CREDENTIAL|"
    r"AUTH_?TOKEN|AUTH_?KEY|ACCESS_?KEY|CLIENT_?SECRET|SIGNING_?KEY|ENCRYPTION_?KEY|"
    r"JIRA_(?:EMAIL|SITE)|_authToken)[A-Za-z0-9_.-]*)"
    r"(?:\s*=\s*|\s*:\s+)).*$",
    re.IGNORECASE | re.MULTILINE,
)
_PEM_PRIVATE_KEY_BLOCK = re.compile(
    r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"
)
_PEM_PRIVATE_KEY_HEADER = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[^\r\n]*")
_URL_CREDENTIALS = re.compile(r"([A-Za-z][A-Za-z0-9+.-]*://)[^\s/@\"'<>]+:[^\s/@\"'<>]+@")
_AUTH_HEADER = re.compile(
    r"(\bAuthorization\s*[:=]\s*(?:Bearer|Basic|Token|Digest|ApiKey)\s+)[^\s\"',;\\]+",
    re.IGNORECASE,
)
_BEARER_TOKEN = re.compile(r"(\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}")
_API_KEY_HEADER = re.compile(
    r"(\b(?:X-API-Key|X-Auth-Token|Private-Token|Job-Token)\s*[:=]\s*)[^\s\"',;\\]+",
    re.IGNORECASE,
)
_NPM_AUTH_TOKEN = re.compile(r"(\b_authToken\s*=\s*)[^\s\"',;\\]+")

_TOKEN_PATTERNS = [
    re.compile(r"(?<![A-Za-z0-9+/_-])cmVmdGtu[A-Za-z0-9+/=_-]{10,}"),
    re.compile(r"(?<![A-Za-z0-9])AKCp[A-Za-z0-9]{20,}"),
    re.compile(r"(?<![A-Za-z0-9])glpat-[A-Za-z0-9._-]{15,}"),
    re.compile(r"(?<![A-Za-z0-9])glrt-(?:t\d_)?[A-Za-z0-9._-]{15,}"),
    re.compile(r"(?<![A-Za-z0-9])gloas-[A-Za-z0-9._-]{20,}"),
    re.compile(r"(?<![A-Za-z0-9])glcbt-[0-9a-f]{1,5}_[A-Za-z0-9._-]{15,}"),
    re.compile(r"(?<![A-Za-z0-9])gldt-[A-Za-z0-9._-]{15,}"),
    re.compile(r"(?<![A-Za-z0-9])glptt-[A-Za-z0-9._-]{15,}"),
    re.compile(r"(?<![A-Za-z0-9])ATATT3x[A-Za-z0-9_=-]{10,}"),
    re.compile(r"(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{20,}"),
    re.compile(r"(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}"),
    re.compile(r"(?<![A-Za-z0-9])npm_[A-Za-z0-9]{20,}"),
    re.compile(r"(?<![A-Za-z0-9])pypi-[A-Za-z0-9_-]{20,}"),
    re.compile(r"(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])"),
    re.compile(r"(?<![A-Za-z0-9])sk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{20,}"),
    re.compile(r"(?<![A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{15,}"),
    re.compile(r"(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])"),
    re.compile(r"(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"),
]


def _sensitive_env_values(env):
    values = set()
    for name, raw in env.items():
        if not raw or not _SENSITIVE_ENV_NAME.search(name) or _EXCLUDED_ENV_SUFFIX.search(name):
            continue
        trimmed = raw.strip()
        if len(trimmed) >= _MIN_ENV_SECRET_LEN:
            values.add(trimmed)
    return sorted(values, key=len, reverse=True)


def _scrub_sensitive_assignment(match):
    key = match.group(2)
    if key.lower().endswith(_SOURCE_EXTS):
        return match.group(0)
    return match.group(1) + REDACTED


def scrub_output(text, env=None):
    if not text:
        return text
    cleaned = text
    source_env = os.environ if env is None else env
    for value in _sensitive_env_values(source_env):
        if value in cleaned:
            cleaned = cleaned.replace(value, REDACTED)
    cleaned = _PEM_PRIVATE_KEY_BLOCK.sub(REDACTED, cleaned)
    cleaned = _PEM_PRIVATE_KEY_HEADER.sub(REDACTED, cleaned)
    cleaned = _LOGGER_ENV_LINE.sub(r"\1" + REDACTED, cleaned)
    cleaned = _INLINE_LOGGER_ENV.sub(r"\1" + REDACTED, cleaned)
    cleaned = _SENSITIVE_ASSIGNMENT_LINE.sub(_scrub_sensitive_assignment, cleaned)
    cleaned = _URL_CREDENTIALS.sub(r"\1" + REDACTED + "@", cleaned)
    cleaned = _AUTH_HEADER.sub(r"\1" + REDACTED, cleaned)
    cleaned = _BEARER_TOKEN.sub(r"\1" + REDACTED, cleaned)
    cleaned = _API_KEY_HEADER.sub(r"\1" + REDACTED, cleaned)
    cleaned = _NPM_AUTH_TOKEN.sub(r"\1" + REDACTED, cleaned)
    for pattern in _TOKEN_PATTERNS:
        cleaned = pattern.sub(REDACTED, cleaned)
    return cleaned
