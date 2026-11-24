"""Estimate tokens and cost per run from fetched transcripts.

token_cost.py <fetch-dir> [<fetch-dir> ...]
Each model call re-reads the conversation so far. The part already sent on the previous call counts as a
cache read; the new part (the first call's whole prompt, then each later tool result or message) counts as
uncached input; the call's own text, visible reasoning, and tool calls count as output. Tokens are
characters / 4. A fixed system prompt and tool schema of SYSTEM_TOKENS is assumed for every call. Prices
are Cursor's published per-model rates in prices.json.
"""
import glob
import json
import os
import sys
from collections import defaultdict

CHARS_PER_TOKEN = 4
SYSTEM_TOKENS = 15000
PRICES = json.load(open("/tmp/dbench/prices.json"))["models"]


def size(value):
    if value is None:
        return 0
    return len(value) if isinstance(value, str) else len(json.dumps(value))


def transcript_tokens(messages):
    uncached = cached = output = calls = reasoning = 0
    context = SYSTEM_TOKENS * CHARS_PER_TOKEN
    sent = 0
    i = 0
    while i < len(messages):
        m = messages[i]
        if m.get("role") != "assistant":
            context += size(m.get("text")) + size(m.get("tool_result"))
            i += 1
            continue
        calls += 1
        cached += sent
        uncached += context - sent
        out = 0
        while i < len(messages) and messages[i].get("role") == "assistant":
            a = messages[i]
            out += size(a.get("text")) + size(a.get("thinking")) + size(a.get("tool_calls"))
            reasoning += size(a.get("thinking"))
            context += size(a.get("text")) + size(a.get("tool_calls"))
            i += 1
        output += out
        sent = context
    t = lambda c: c / CHARS_PER_TOKEN
    return {"calls": calls, "uncachedInput": t(uncached), "cachedInput": t(cached), "output": t(output), "visibleReasoning": t(reasoning)}


def cost(model, tok):
    p = PRICES[model]
    return (tok["uncachedInput"] * p["input"] + tok["cachedInput"] * p["cacheRead"] + tok["output"] * p["output"]) / 1e6


if __name__ == "__main__":
    transcripts = {}
    for d in sys.argv[1:]:
        for f in glob.glob(f"{d}/bc-*/transcript.json"):
            transcripts[os.path.basename(os.path.dirname(f))] = json.load(open(f))["messages"]
    per_run = defaultdict(lambda: {"calls": 0, "uncachedInput": 0, "cachedInput": 0, "output": 0, "visibleReasoning": 0, "costUsd": 0.0, "agents": 0, "missing": 0})
    seen = set()
    for line in open("/tmp/dbench/launched.jsonl"):
        e = json.loads(line)
        if e["agent"] in seen:
            continue
        seen.add(e["agent"])
        r = per_run[e["run"]]
        r["agents"] += 1
        msgs = transcripts.get(e["agent"])
        if msgs is None:
            r["missing"] += 1
            continue
        tok = transcript_tokens(msgs)
        model = e["run"].split("/")[0]
        for k in ("calls", "uncachedInput", "cachedInput", "output", "visibleReasoning"):
            r[k] += tok[k]
        r["costUsd"] += cost(model, tok)
    out = {k: {kk: (round(vv, 4) if isinstance(vv, float) else vv) for kk, vv in v.items()} for k, v in per_run.items()}
    json.dump(out, open("/tmp/dbench/tokens.json", "w"), indent=1)
    missing = sum(v["missing"] for v in out.values())
    print(f"{len(out)} runs, {len(seen)} agents, {missing} transcripts missing")
