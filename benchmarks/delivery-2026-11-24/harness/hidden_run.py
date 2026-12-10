"""Run one level's hidden tests against a repository state and count the results.

hidden_run.py <lang> <level> <repo-dir> [--reference]
Copies the repository to a scratch directory, optionally applies the reference patch, copies in the
hidden files, runs the hidden command, and prints {"passed", "total", "ran"} as JSON.
"""
import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

import scrub

KEY = "/tmp/.dbench-key"


def count_junit(paths):
    total = failed = 0
    for p in paths:
        try:
            root = ET.parse(p).getroot()
        except Exception:
            continue
        for case in root.iter("testcase"):
            total += 1
            if any(child.tag in ("failure", "error", "skipped") for child in case):
                failed += 1
    return total, total - failed


def run(lang, level, repo, reference=False, timeout=900):
    work = tempfile.mkdtemp(prefix=f"hidden-{lang}-{level}-")
    dest = os.path.join(work, "repo")
    shutil.copytree(repo, dest, symlinks=True, ignore=shutil.ignore_patterns(".review", ".bench", "target", "__pycache__", ".pytest_cache"))
    if reference:
        r = subprocess.run(["git", "apply", f"{KEY}/{lang}/reference/{level}.patch"], cwd=dest, capture_output=True, text=True)
        if r.returncode != 0:
            raise SystemExit(f"reference patch failed: {scrub.scrub_output(r.stderr)}")
    files = f"{KEY}/{lang}/hidden/{level}/files"
    for src in glob.glob(f"{files}/**/*", recursive=True):
        if os.path.isfile(src):
            target = os.path.join(dest, os.path.relpath(src, files))
            os.makedirs(os.path.dirname(target), exist_ok=True)
            shutil.copy(src, target)
    cmd = json.load(open(f"{KEY}/{lang}/hidden/{level}/command.json"))
    for old in glob.glob(f"{dest}/.bench/*") + glob.glob(f"{dest}/target/surefire-reports/*"):
        os.remove(old) if os.path.isfile(old) else None
    try:
        proc = subprocess.run(cmd["argv"], cwd=os.path.join(dest, cmd.get("cwd", ".")), capture_output=True, text=True, timeout=timeout)
        out = scrub.scrub_output(proc.stdout + proc.stderr)
        code = proc.returncode
    except subprocess.TimeoutExpired:
        out, code = "timeout", -1
    reports = glob.glob(f"{dest}/.bench/**/*.xml", recursive=True) + glob.glob(f"{dest}/target/surefire-reports/*.xml")
    reports += glob.glob(f"{dest}/**/junit*.xml", recursive=True)
    total, passed = count_junit(sorted(set(reports)))
    shutil.rmtree(work, ignore_errors=True)
    return {"passed": passed, "total": total, "exit": code, "tail": out[-600:]}


if __name__ == "__main__":
    lang, level, repo = sys.argv[1:4]
    print(json.dumps(run(lang, level, repo, "--reference" in sys.argv)))
