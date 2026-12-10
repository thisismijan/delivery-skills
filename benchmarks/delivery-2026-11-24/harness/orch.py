"""Coordinator for the delivery benchmark.

prepare           build every run directory and render its prompts
status            route finished reviews and print the next dispatch for each run
launched <run> <stage> <attempt> <agentId>   record a dispatch
"""
import json
import os
import shutil
import subprocess
import sys

import scrub

ROOT = "/tmp/dbench"
F = "/cursor/stores/user/skills/_factory"
MODELS = ["claude-opus-5-5-high", "claude-sonnet-5-5-high", "gpt-5.6-sol-high", "gpt-5.6-terra-high",
          "gemini-4-neon-high", "glm-5.2-high", "kimi-k3-high", "composer-2.5"]
LANGS = ["python", "typescript", "java"]
LEVELS = ["easy", "medium", "hard", "very-hard"]
MAX_ATTEMPTS = 2
LEDGER = f"{ROOT}/launched.jsonl"


def runs():
    for m in MODELS:
        for lang in LANGS:
            for lvl in LEVELS:
                yield m, lang, lvl, f"{ROOT}/runs/{m}/{lang}-{lvl}"


def sh(argv, cwd, env=None):
    return subprocess.run(argv, cwd=cwd, capture_output=True, text=True, env={**os.environ, **(env or {})})


def render(name, run, **kv):
    common = open(f"{ROOT}/prompts/common.md").read()
    text = open(f"{ROOT}/prompts/{name}.md").read().replace("{COMMON}", common)
    for k, v in {"RUN": run, **kv}.items():
        text = text.replace("{" + k + "}", str(v))
    return text


def prepare(only=None):
    for m, lang, lvl, run in runs():
        if only and lang not in only:
            continue
        if os.path.exists(run):
            continue
        os.makedirs(f"{run}/prompts")
        repo = f"{run}/repo"
        shutil.copytree(f"{ROOT}/projects/{lang}/repo", repo, symlinks=True)
        ticket = open(f"{ROOT}/projects/{lang}/tickets/{lvl}.md").read()
        title = ticket.splitlines()[0].lstrip("# ").strip()
        body = ticket.split("\n", 1)[1].strip()
        r = sh(["bun", f"{F}/scripts/delivery-init.ts", "--work-items", "local-files"], repo, {"DELIVERY_FACTORY_ROOT": F})
        assert r.returncode == 0, r.stderr
        json.dump({"approved": True, "auditId": f"bench-{lang}-{lvl}", "type": "story", "title": title, "body": body}, open(f"{run}/ticket-input.json", "w"))
        r = sh(["bun", f"{F}/scripts/work-item-provider.ts", "create", ".", f"{F}/runtime-manifest.json", f"{run}/ticket-input.json"], repo, {"DELIVERY_FACTORY_ROOT": F})
        assert r.returncode == 0, r.stderr
        sh(["git", "add", "-A"], repo)
        r = sh(["git", "-c", "user.name=Bench", "-c", "user.email=bench@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "chore: delivery setup and ticket LOCAL-1"], repo)
        assert r.returncode == 0, r.stderr + r.stdout
        open(f"{run}/prompts/draft.md", "w").write(render("draft", run))
        open(f"{run}/prompts/build.md", "w").write(render("build", run))
        open(f"{run}/base-commit", "w").write(sh(["git", "rev-parse", "HEAD"], repo).stdout)
    print("prepared")


def ledger():
    out = {}
    if os.path.exists(LEDGER):
        for line in open(LEDGER):
            e = json.loads(line)
            out[(e["run"], e["stage"], e["attempt"])] = e["agent"]
    return out


def load(path):
    try:
        return json.load(open(path))
    except Exception:
        return None


def next_action(run, led):
    rel = os.path.relpath(run, f"{ROOT}/runs")
    draft = load(f"{run}/stage-draft.json")
    if not draft:
        return ("draft", 1) if (rel, "draft", 1) not in led else ("running", "draft")
    if draft.get("outcome") != "ready":
        return ("done", "draft-stopped")
    attempt = 1
    while True:
        build = load(f"{run}/stage-build.json")
        stage = "build" if attempt == 1 else "fix"
        if (rel, stage, attempt) not in led:
            return (stage, attempt)
        # The fix agent rewrites stage-build.json; wait until it names this attempt's packet.
        marker = f"{run}/build-done-{attempt}"
        if not build or not os.path.exists(marker):
            if build and os.path.getmtime(f"{run}/stage-build.json") > float(open(f"{run}/launched-{stage}-{attempt}").read()):
                open(marker, "w").write("")
            else:
                return ("running", f"{stage} {attempt}")
        build = load(f"{run}/stage-build.json")
        if build.get("outcome") != "ready-for-review":
            return ("done", f"build-stopped-{attempt}")
        review_dir = build["reviewDir"]
        if not os.path.isabs(review_dir):
            review_dir = os.path.join(run, "repo", review_dir)
        verdict = f"{review_dir}/holdout-verdict-{attempt}.json"
        if (rel, "review", attempt) not in led:
            return ("review", attempt)
        if not os.path.exists(verdict):
            return ("running", f"review {attempt}")
        route_path = f"{review_dir}/route-{attempt}.json"
        if not os.path.exists(route_path):
            r = sh(["bun", f"{F}/scripts/review-route.ts", verdict, str(attempt), str(MAX_ATTEMPTS)], f"{run}/repo")
            open(route_path, "w").write(
                scrub.scrub_output(r.stdout)
                if r.returncode == 0
                else json.dumps({"action": "malformed", "stderr": scrub.scrub_output(r.stderr)})
            )
        route = load(route_path) or {"action": "malformed"}
        action = route.get("action")
        if action == "approve":
            return ("done", f"approved-{attempt}")
        if action == "fix" and attempt < MAX_ATTEMPTS:
            attempt += 1
            continue
        return ("done", f"{action}-{attempt}")


def status():
    led = ledger()
    counts, todo = {}, []
    for m, lang, lvl, run in runs():
        if not os.path.exists(run):
            continue
        a = next_action(run, led)
        key = a[0] if a[0] in ("running", "done") else "todo"
        counts[key] = counts.get(key, 0) + 1
        if a[0] not in ("running", "done"):
            todo.append((os.path.relpath(run, f"{ROOT}/runs"), a[0], a[1], m))
    for rel, stage, attempt, m in todo:
        run = f"{ROOT}/runs/{rel}"
        if stage in ("review", "fix"):
            build = load(f"{run}/stage-build.json")
            draft = load(f"{run}/stage-draft.json")
            rd = build["reviewDir"]
            cd = draft.get("changeDir") or ""
            if stage == "review":
                text = render("review", run, REVIEW_DIR=rd, CHANGE_DIR=cd, ATTEMPT=attempt)
            else:
                route = load(os.path.join(run, "repo", rd, f"route-{attempt - 1}.json") if not os.path.isabs(rd) else f"{rd}/route-{attempt - 1}.json")
                text = render("fix", run, REVIEW_DIR=rd, ATTEMPT=attempt - 1, ACTION=(route or {}).get("action", "fix"))
            open(f"{run}/prompts/{stage}-{attempt}.md", "w").write(text)
        resume = ""
        if stage == "fix":
            resume = ledger().get((rel, "build", 1), "")
        print(json.dumps({"run": rel, "stage": stage, "attempt": attempt, "model": m, "prompt": f"{run}/prompts/{stage}{'' if stage in ('draft', 'build') else '-' + str(attempt)}.md", "resume": resume}))
    print(json.dumps(counts), file=sys.stderr)


def launched(rel, stage, attempt, agent):
    import time
    with open(LEDGER, "a") as f:
        f.write(json.dumps({"run": rel, "stage": stage, "attempt": int(attempt), "agent": agent}) + "\n")
    open(f"{ROOT}/runs/{rel}/launched-{stage}-{attempt}", "w").write(str(time.time()))


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "prepare":
        prepare(sys.argv[2:] or None)
    elif cmd == "status":
        status()
    elif cmd == "launched":
        launched(*sys.argv[2:6])
