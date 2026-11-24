"""Combine scores, quality judgements, and token estimates into the benchmark ranking."""
import collections
import json
import os
import statistics

import orch

Q = "/tmp/dbench/quality"
scores = {f"{r['model']}/{r['lang']}-{r['level']}": r for r in json.load(open("/tmp/dbench/scores.json"))}
tokens = json.load(open("/tmp/dbench/tokens.json"))
mapping = json.load(open(f"{Q}/mapping.json"))

quality = collections.defaultdict(dict)
judges = ["opus47", "carbon"]
for key, model in mapping.items():
    ticket, label = key.split("/")
    for j in judges:
        path = f"{Q}/{ticket}/scores-{j}.json"
        if not os.path.exists(path):
            continue
        try:
            entry = next(s for s in json.load(open(path))["scores"] if s["label"] == label)
        except Exception:
            continue
        quality[f"{model}/{ticket}"][j] = entry

rows = []
for model in orch.MODELS:
    runs = [k for k in scores if k.startswith(model + "/")]
    hp = sum(scores[k]["hiddenPassed"] for k in runs)
    ht = sum(scores[k]["hiddenTotal"] for k in runs)
    q_overall, q_axes = [], collections.defaultdict(list)
    per_judge = collections.defaultdict(list)
    for k in runs:
        for j, e in quality.get(k, {}).items():
            per_judge[j].append(e["overall"])
            for axis in ("design", "tests", "scope", "robustness"):
                q_axes[axis].append(e[axis])
        js = [e["overall"] for e in quality.get(k, {}).values()]
        if js:
            q_overall.append(statistics.mean(js))
    tok = [tokens[k] for k in runs if k in tokens]
    processed = sum(t["uncachedInput"] + t["cachedInput"] + t["output"] for t in tok)
    cost = sum(t["costUsd"] for t in tok)
    by_level = {}
    for lvl in orch.LEVELS:
        ks = [k for k in runs if k.endswith("-" + lvl)]
        by_level[lvl] = round(sum(scores[k]["hiddenPassed"] for k in ks) / sum(scores[k]["hiddenTotal"] for k in ks), 3)
    hidden_rate = hp / ht
    qmean = statistics.mean(q_overall) if q_overall else None
    rows.append({
        "model": model,
        "hiddenPassed": hp, "hiddenTotal": ht, "hiddenRate": round(hidden_rate, 3),
        "ticketsFullyCorrect": sum(1 for k in runs if scores[k]["hiddenPassed"] == scores[k]["hiddenTotal"]),
        "approved": sum(1 for k in runs if scores[k]["outcome"].startswith("approved")),
        "approvedFirstReview": sum(1 for k in runs if scores[k]["outcome"] == "approved-1"),
        "stopped": [k.split("/")[1] + ": " + scores[k]["outcome"] for k in runs if not scores[k]["outcome"].startswith("approved")],
        "testAssertionsChanged": [k.split("/")[1] for k in runs if scores[k].get("editedExistingTests")],
        "quality": round(qmean, 2) if qmean is not None else None,
        "qualityByJudge": {j: round(statistics.mean(v), 2) for j, v in per_judge.items()},
        "qualityAxes": {a: round(statistics.mean(v), 2) for a, v in q_axes.items()},
        "byLevel": by_level,
        "modelCalls": sum(t["calls"] for t in tok),
        "tokensProcessedM": round(processed / 1e6, 1),
        "outputTokensM": round(sum(t["output"] for t in tok) / 1e6, 2),
        "costUsd": round(cost, 2),
        "costPerFullyCorrectTicket": None,
    })
for r in rows:
    if r["ticketsFullyCorrect"]:
        r["costPerFullyCorrectTicket"] = round(r["costUsd"] / r["ticketsFullyCorrect"], 2)
    # Correctness carries most weight; judged quality refines it.
    r["score"] = round(100 * (0.7 * r["hiddenRate"] + 0.3 * ((r["quality"] or 0) / 10)), 1)
rows.sort(key=lambda r: (-r["score"], r["costUsd"]))
json.dump(rows, open("/tmp/dbench/results.json", "w"), indent=1)
for r in rows:
    print(f"{r['model']:24s} score={r['score']:5.1f} hidden={r['hiddenRate']:.0%} full={r['ticketsFullyCorrect']}/12 approved={r['approved']} q={r['quality']} {r['qualityByJudge']} cost=${r['costUsd']:6.2f} tok={r['tokensProcessedM']}M out={r['outputTokensM']}M calls={r['modelCalls']} $/correct={r['costPerFullyCorrectTicket']}")
    print(f"   levels={r['byLevel']} axes={r['qualityAxes']} stopped={r['stopped']} assertionEdits={r['testAssertionsChanged']}")
