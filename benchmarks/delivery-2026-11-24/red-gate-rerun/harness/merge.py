"""Merge the five red-gate reruns into the benchmark's scores, tokens and quality judgements."""
import glob, json, os, shutil, sys
sys.argv = ["x"]; sys.path.insert(0, "/tmp/dbench")
import token_cost as tc
A = "/tmp/dbench2/agg"
key = lambda r: f"{r['model']}/{r['lang']}-{r['level']}"
rerun = {key(r): r for r in json.load(open("/tmp/dbench2/scores-rerun.json"))}
scores = [rerun.get(key(r), r) for r in json.load(open("/tmp/dbench/scores.json"))]
json.dump(scores, open(f"{A}/scores.json", "w"), indent=1)
tr = {os.path.basename(os.path.dirname(f)): f for f in glob.glob("/tmp/cursor/cloud-agent-transcripts/*/bc-*/transcript.json")}
tokens = json.load(open("/tmp/dbench/tokens.json"))
fields = ("calls", "uncachedInput", "cachedInput", "output")
for run in rerun:
    total = dict.fromkeys(fields, 0); total["costUsd"] = 0.0; agents = []
    for line in open("/tmp/dbench/launched.jsonl"):
        e = json.loads(line)
        if e["run"] == run and e["stage"] == "draft": agents.append(e["agent"])
    for line in open("/tmp/dbench2/launched.jsonl"):
        e = json.loads(line)
        if e["run"] == run and e["agent"] != "bc-f8d1ee62-4f86-54e9-be50-5b719c5d63b2" and e["agent"] not in agents: agents.append(e["agent"])
    for a in agents:
        t = tc.transcript_tokens(json.load(open(tr[a]))["messages"])
        for k in fields: total[k] += t[k]
        total["costUsd"] += tc.cost(run.split("/")[0], t)
    total["agents"] = len(agents)
    tokens[run] = total
json.dump(tokens, open(f"{A}/tokens.json", "w"), indent=1)
shutil.rmtree(f"{A}/quality", ignore_errors=True)
shutil.copytree("/tmp/dbench/quality", f"{A}/quality")
for t in ("python-medium", "python-hard", "python-very-hard", "java-hard"):
    for f in glob.glob(f"/tmp/dbench2/quality/{t}/*"):
        if f.endswith(".diff") or "/scores-" in f: shutil.copy(f, f"{A}/quality/{t}/")
print("merged", {r: round(tokens[r]["costUsd"], 2) for r in rerun})
