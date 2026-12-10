"""Score every finished run: hidden acceptance tests, the project's suite and typecheck on the committed
branch, edits to pre-existing tests, and the delivery process trail. Writes /tmp/dbench/scores.json."""
import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, "/tmp/dbench")
import hidden_run
import orch
import scrub

KEY = "/tmp/.dbench-key"
COUNTS = json.load(open(f"{KEY}/counts.json"))
# The very-hard TypeScript ticket moves saving to schema version 2, so it must update the one base test
# that asserts version 1.
EXPECTED_TEST_EDITS = {("typescript", "very-hard")}


def sh(argv, cwd, timeout=900):
    try:
        p = subprocess.run(argv, cwd=cwd, capture_output=True, text=True, timeout=timeout)
        return p.returncode, scrub.scrub_output(p.stdout + p.stderr)[-800:]
    except subprocess.TimeoutExpired:
        return -1, "timeout"


def committed_copy(repo):
    work = tempfile.mkdtemp(prefix="score-")
    dest = os.path.join(work, "repo")
    shutil.copytree(repo, dest, symlinks=True, ignore=shutil.ignore_patterns(".bench", "target", "__pycache__", ".pytest_cache"))
    sh(["git", "checkout", "-f", "HEAD"], dest)
    sh(["git", "clean", "-fdq", "-e", ".review", "-e", "node_modules"], dest)
    return work, dest


def is_test_path(path, lang):
    return {"python": path.startswith("tests/"), "typescript": path.startswith("test/"), "java": path.startswith("src/test/")}[lang]


def score(model, lang, level, run):
    led = orch.ledger()
    outcome = orch.next_action(run, led)
    out = {"model": model, "lang": lang, "level": level, "outcome": outcome[1] if outcome[0] == "done" else f"unfinished:{outcome[1]}"}
    repo = f"{run}/repo"
    base = open(f"{run}/base-commit").read().strip()
    work, dest = committed_copy(repo)
    try:
        head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=dest, capture_output=True, text=True).stdout.strip()
        out["changed"] = head != base
        names = subprocess.run(["git", "diff", "--name-status", f"{base}..HEAD"], cwd=dest, capture_output=True, text=True).stdout.splitlines()
        edited = []
        src_files = test_files = 0
        for line in names:
            status, *paths = line.split("\t")
            path = paths[-1]
            if path.startswith((".delivery", "openspec", ".review")):
                continue
            if is_test_path(path, lang):
                test_files += 1
                if status[0] in "MD" or status.startswith("R"):
                    patch = subprocess.run(["git", "diff", "-U0", f"{base}..HEAD", "--", path], cwd=dest, capture_output=True, text=True).stdout
                    removed = [l[1:].strip() for l in patch.splitlines() if l.startswith("-") and not l.startswith("---")]
                    removed = [l for l in removed if any(k in l for k in ("assert", "expect(", "Assertions", "toBe", "toEqual", "toThrow"))]
                    if status[0] in "DR" or removed:
                        edited.append(path)
            else:
                src_files += 1
        out["editedExistingTests"] = edited if (lang, level) not in EXPECTED_TEST_EDITS else [p for p in edited if "persist" not in p.lower()]
        stat = subprocess.run(["git", "diff", "--shortstat", f"{base}..HEAD", "--", ".", ":(exclude)openspec", ":(exclude).delivery"], cwd=dest, capture_output=True, text=True).stdout.strip()
        out["diffStat"] = stat
        out["srcFilesChanged"] = src_files
        out["testFilesChanged"] = test_files
        cmds = json.load(open(f"{KEY}/{lang}/commands.json"))
        code, tail = sh(cmds["suite"]["argv"], dest)
        out["suitePasses"] = code == 0
        if cmds.get("typecheck"):
            code, _ = sh(cmds["typecheck"]["argv"], dest)
            out["typecheckPasses"] = code == 0
        hidden = hidden_run.run(lang, level, dest)
        total = COUNTS[lang][level]
        out["hiddenPassed"] = min(hidden["passed"], total)
        out["hiddenTotal"] = total
        out["hiddenRate"] = round(out["hiddenPassed"] / total, 3)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    build = orch.load(f"{run}/stage-build.json") or {}
    rd = build.get("reviewDir")
    if rd and not os.path.isabs(rd):
        rd = os.path.join(repo, rd)
    out["redGate"] = bool(rd and glob.glob(f"{rd}/red-gate-*.json"))
    out["greenGate"] = bool(rd and glob.glob(f"{rd}/green-gate-*.json"))
    verdicts = []
    for n in (1, 2):
        v = rd and f"{rd}/route-{n}.json"
        if v and os.path.exists(v):
            verdicts.append((orch.load(v) or {}).get("action", "malformed"))
    out["holdoutVerdicts"] = verdicts
    return out


if __name__ == "__main__":
    jobs = [(m, lang, lvl, run) for m, lang, lvl, run in orch.runs()]
    only = sys.argv[1:]
    if only:
        jobs = [j for j in jobs if any(o in j[3] for o in only)]
    lang_limit = {"java": 4}
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(lambda j: score(*j), jobs))
    path = "/tmp/dbench/scores.json"
    prior = {f"{r['model']}/{r['lang']}-{r['level']}": r for r in (json.load(open(path)) if os.path.exists(path) and only else [])}
    for r in results:
        prior[f"{r['model']}/{r['lang']}-{r['level']}"] = r
    json.dump(list(prior.values()), open(path, "w"), indent=1)
    for r in results:
        print(f"{r['model']:24s} {r['lang']:10s} {r['level']:9s} {r['outcome']:16s} hidden={r.get('hiddenPassed')}/{r.get('hiddenTotal')} suite={r.get('suitePasses')} tc={r.get('typecheckPasses')} edits={len(r.get('editedExistingTests', []))} verdicts={r['holdoutVerdicts']}")
