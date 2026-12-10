import unittest

import scrub


class ScrubOutputTests(unittest.TestCase):
    def test_scrubs_maven_debug_env_and_known_tokens(self):
        jfrog = "".join(["cmVmdG", "tuOjAxOjE3OTg3NjE2MDA6A1b2C3d4E5f6G7h8I9j0"])
        gitlab = "".join(["glpat", "-AbCdEfGhIjKlMnOpQrStUvWxYz01234567890123456.01.171vwbyyi"])
        jira = "".join(["ATATT", "3xFfGF0AbCdEf0123456789_-=xyz987654321"])
        raw = "\n".join([
            f"[DEBUG] env.IG_MAVEN_READ_TOKEN: {jfrog}",
            f"[DEBUG] env.GITLAB_TOKEN: {gitlab}",
            f"[DEBUG] env.JIRA_API_TOKEN: {jira}",
            "[DEBUG] env.JIRA_EMAIL: alice@example.internal",
            "[ERROR] Tests run: 1, Failures: 1 -- in com.example.library.HoldTest",
        ])
        cleaned = scrub.scrub_output(raw, env={})
        for secret in (jfrog, gitlab, "171vwbyyi", jira, "alice@example.internal"):
            self.assertNotIn(secret, cleaned)
        self.assertIn(f"[DEBUG] env.IG_MAVEN_READ_TOKEN: {scrub.REDACTED}", cleaned)
        self.assertIn("com.example.library.HoldTest", cleaned)

    def test_scrubs_live_sensitive_env_values_without_touching_pwd(self):
        secret = "opaque-harness-credential-998877"
        raw = f"error: {secret}\n/tmp/work/tests/test_a.py:12 failed"
        cleaned = scrub.scrub_output(
            raw,
            env={
                "CUSTOM_VENDOR_TOKEN": secret,
                "CLOUD_AGENT_ALL_SECRET_NAMES": "CUSTOM_VENDOR_TOKEN",
                "PWD": "/tmp/work",
            },
        )
        self.assertNotIn(secret, cleaned)
        self.assertIn(f"error: {scrub.REDACTED}", cleaned)
        self.assertIn("/tmp/work/tests/test_a.py:12 failed", cleaned)

    def test_scrubs_url_credentials_and_preserves_ssh_git(self):
        raw = (
            "https://x-access-token:opaque-secret@gitlab.com/org/repo.git\n"
            "ssh://git@gitlab.com/org/repo.git"
        )
        cleaned = scrub.scrub_output(raw, env={})
        self.assertIn(f"https://{scrub.REDACTED}@gitlab.com/org/repo.git", cleaned)
        self.assertIn("ssh://git@gitlab.com/org/repo.git", cleaned)


if __name__ == "__main__":
    unittest.main()
