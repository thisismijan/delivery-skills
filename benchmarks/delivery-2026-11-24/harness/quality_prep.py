"""Write blind, per-ticket diff bundles and judge prompts for the code-quality review."""
import json
import os
import random
import subprocess

import orch

OUT = "/tmp/dbench/quality"
EXCLUDE = [":(exclude)openspec", ":(exclude).delivery", ":(exclude).review", ":(exclude)bun.lock", ":(exclude)package-lock.json"]

PROMPT = """# Judge code changes for one ticket

You are reviewing several independent implementations of the same ticket in the same codebase. Each was
produced by a different engineer. Judge each one on its own merits, as a careful senior reviewer would.
Correctness against hidden acceptance tests is measured separately, so do not try to run anything.

Read the ticket at `{ticket}`. The original codebase is at `{base}` (read files there for context).
The implementations are diffs against that codebase: {files}.

Score each implementation from 1 (poor) to 10 (excellent) on:
- design: structure, naming, readability, and fit with the existing code;
- tests: whether its new tests are meaningful, cover the ticket's rules and edge cases, and are durable;
- scope: whether it changes only what the ticket needs, without unrelated edits or churn;
- robustness: handling of edge cases and errors the ticket implies, beyond the happy path.

Then give an overall score from 1 to 10 and one sentence on its biggest strength and biggest weakness.
An implementation marked as empty made no code change: score it 1 on everything.

Write only this JSON to `{out}`, then reply with the word done:
{{"scores": [{{"label": "A", "design": 0, "tests": 0, "scope": 0, "robustness": 0, "overall": 0, "note": "..."}}]}}
Include every label: {labels}.
"""


def main():
    random.seed(17)
    mapping = {}
    for lang in orch.LANGS:
        for level in orch.LEVELS:
            d = f"{OUT}/{lang}-{level}"
            os.makedirs(d, exist_ok=True)
            models = list(orch.MODELS)
            random.shuffle(models)
            labels = [chr(ord("A") + i) for i in range(len(models))]
            files = []
            for label, model in zip(labels, models):
                run = f"{orch.ROOT}/runs/{model}/{lang}-{level}"
                base = open(f"{run}/base-commit").read().strip()
                diff = subprocess.run(["git", "diff", f"{base}..HEAD", "--", ".", *EXCLUDE], cwd=f"{run}/repo", capture_output=True, text=True).stdout
                path = f"{d}/{label}.diff"
                open(path, "w").write(diff if diff.strip() else "(empty: this implementation made no code change)\n")
                files.append(f"`{path}`")
                mapping[f"{lang}-{level}/{label}"] = model
            ticket = f"{orch.ROOT}/projects/{lang}/tickets/{level}.md"
            base_repo = f"{orch.ROOT}/projects/{lang}/repo"
            for judge in ("opus47", "carbon"):
                open(f"{d}/prompt-{judge}.md", "w").write(PROMPT.format(ticket=ticket, base=base_repo, files=", ".join(files), out=f"{d}/scores-{judge}.json", labels=", ".join(labels)))
    json.dump(mapping, open(f"{OUT}/mapping.json", "w"), indent=1)
    print("prepared", len(mapping))


if __name__ == "__main__":
    main()
