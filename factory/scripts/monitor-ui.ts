const STYLE = `
:root{color-scheme:dark;--bg:#0b0e14;--glass:rgba(255,255,255,.045);--line:rgba(255,255,255,.09);--text:#e6e9ef;--muted:#8b93a5;--green:#3ddc97;--amber:#f5b942;--grey:#6b7385;--red:#ff6b6b;--blue:#6ea8fe;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
*{box-sizing:border-box}
body{margin:0;padding:16px 20px;background:radial-gradient(1200px 600px at 10% -10%,#1a2236 0,var(--bg) 60%) fixed;color:var(--text);font:13px/1.4 system-ui,-apple-system,Segoe UI,sans-serif}
header{display:flex;flex-wrap:wrap;gap:12px;align-items:stretch;margin-bottom:12px}
.kpi{background:var(--glass);border:1px solid var(--line);border-radius:10px;padding:8px 14px;min-width:130px;backdrop-filter:blur(10px)}
.kpi .label{color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:.08em}
.kpi .value{font:600 22px var(--mono)}
.kpi .value.small{font-size:13px;padding-top:7px}
.spacer{flex:1}
.controls{display:flex;gap:8px;align-items:center}
button,select,input{background:var(--glass);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px 10px;font:inherit}
button{cursor:pointer}
button:hover{border-color:var(--blue)}
label.toggle{display:flex;gap:6px;align-items:center;color:var(--muted);cursor:pointer}
.filters{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}
.notices{display:flex;flex-direction:column;gap:6px;margin-bottom:12px}
.notice{border:1px solid var(--line);border-left:3px solid var(--amber);background:var(--glass);border-radius:8px;padding:6px 10px;font-size:12px}
.notice.failed{border-left-color:var(--red)}
.notice b{font-family:var(--mono)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:10px}
.card{background:var(--glass);border:1px solid var(--line);border-radius:12px;padding:10px 12px;backdrop-filter:blur(10px);display:flex;flex-direction:column;gap:6px}
.row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.dot{width:9px;height:9px;border-radius:50%;background:var(--grey)}
.dot.active{background:var(--green);box-shadow:0 0 8px var(--green)}
.dot.idle{background:var(--amber)}
.duration{margin-left:auto;font:600 14px var(--mono)}
.task{font-weight:600;font-size:14px;overflow-wrap:anywhere}
.activity{color:var(--muted);overflow-wrap:anywhere}
.pill{font:11px var(--mono);border:1px solid var(--line);border-radius:999px;padding:1px 8px;color:var(--muted)}
.pill.provider{color:var(--blue)}
.pill.tokens{color:var(--green)}
.pill.unavailable{opacity:.7;cursor:help;border-style:dashed}
.pill.on{color:var(--green);border-color:rgba(61,220,151,.4)}
.pill.off{opacity:.5;text-decoration:line-through}
.empty{color:var(--muted);padding:24px;text-align:center}
`;

const SCRIPT = `
"use strict";
var state = { timer: null, snapshot: null, reqId: 0, controller: null };
var $ = function (id) { return document.getElementById(id); };

function el(tag, className, text) {
  var node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatDuration(seconds) {
  var s = Math.max(0, Math.floor(seconds));
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  return h > 0 ? h + "h " + m + "m" : m + "m " + (s % 60) + "s";
}

function formatTokens(n) {
  return n.toLocaleString("en-US");
}

function pill(text, className, title) {
  var node = el("span", "pill" + (className ? " " + className : ""), text);
  if (title) node.title = title;
  return node;
}

function renderNotices(providers) {
  var box = $("notices");
  box.replaceChildren();
  providers.forEach(function (p) {
    if (p.mode === "available" && !p.message) return;
    var notice = el("div", "notice" + (p.mode === "failed" ? " failed" : ""));
    notice.appendChild(el("b", "", p.provider));
    notice.appendChild(el("span", "", " " + p.mode + (p.message ? ": " + p.message : "")));
    box.appendChild(notice);
  });
}

function renderCard(s) {
  var card = el("div", "card");
  var top = el("div", "row");
  top.appendChild(el("span", "dot " + s.status));
  top.appendChild(pill(s.provider, "provider"));
  top.appendChild(pill(s.runtime));
  top.appendChild(pill(s.status));
  top.appendChild(el("span", "duration", formatDuration(s.durationSeconds)));
  card.appendChild(top);
  card.appendChild(el("div", "task", s.task));
  card.appendChild(el("div", "activity", s.currentActivity));

  var meta = el("div", "row");
  if (s.tokens.available) {
    meta.appendChild(pill(formatTokens(s.tokens.totalTokens) + " tokens", "tokens"));
  } else {
    meta.appendChild(pill("Unavailable", "unavailable", s.tokens.reason));
  }
  if (s.delivery) {
    var d = s.delivery;
    var label = d.runId + " / " + d.key + (d.mr ? " " + d.mr : "");
    if (d.runTokens !== undefined) label += " (run " + formatTokens(d.runTokens) + ")";
    meta.appendChild(pill(label, "", ".delivery/ run / key"));
  }
  card.appendChild(meta);

  var caps = el("div", "row");
  ["canKill", "hasTokens", "hasLiveActivity"].forEach(function (name) {
    var on = s.capabilities[name];
    var title = name === "canKill" && s.capabilities.killReason ? s.capabilities.killReason : "";
    caps.appendChild(pill(name, on ? "on" : "off", title));
  });
  card.appendChild(caps);
  return card;
}

function render(snapshot) {
  state.snapshot = snapshot;
  var sessions = snapshot.sessions;
  var active = sessions.filter(function (s) { return s.status === "active"; }).length;
  var tokens = sessions.reduce(function (sum, s) {
    return sum + (s.tokens.available ? s.tokens.totalTokens : 0);
  }, 0);
  $("kpi-active").textContent = String(active);
  $("kpi-sessions").textContent = String(sessions.length);
  $("kpi-tokens").textContent = formatTokens(tokens);
  $("kpi-updated").textContent = new Date(snapshot.generatedAt).toLocaleTimeString();
  renderNotices(snapshot.providers);

  var select = $("filter-provider");
  var current = select.value;
  select.replaceChildren(el("option", "", "all providers"));
  select.firstChild.value = "";
  snapshot.providers.forEach(function (p) {
    var option = el("option", "", p.provider);
    option.value = p.provider;
    select.appendChild(option);
  });
  select.value = current;

  var cards = $("cards");
  cards.replaceChildren();
  if (sessions.length === 0) cards.appendChild(el("div", "empty", "No sessions match."));
  sessions.forEach(function (s) { cards.appendChild(renderCard(s)); });
}

function query() {
  var params = new URLSearchParams();
  var provider = $("filter-provider").value;
  var runtime = $("filter-runtime").value;
  var runId = $("filter-runId").value.trim();
  if (provider) params.set("provider", provider);
  if (runtime) params.set("runtime", runtime);
  if (runId) params.set("runId", runId);
  var text = params.toString();
  return text ? "?" + text : "";
}

function refresh() {
  var reqId = ++state.reqId;
  if (state.controller) state.controller.abort();
  var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  state.controller = controller;
  var opts = controller ? { cache: "no-store", signal: controller.signal } : { cache: "no-store" };
  return fetch("/api/sessions" + query(), opts)
    .then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    })
    .then(function (data) {
      if (reqId !== state.reqId) return;
      render(data);
    })
    .catch(function (err) {
      if (reqId !== state.reqId || (err && err.name === "AbortError")) return;
      var box = $("notices");
      box.replaceChildren();
      var notice = el("div", "notice failed");
      notice.appendChild(el("b", "", "monitor"));
      notice.appendChild(el("span", "", " refresh failed: " + err.message));
      box.appendChild(notice);
    });
}

function setAutoRefresh(on) {
  if (state.timer) clearInterval(state.timer);
  state.timer = on ? setInterval(refresh, 3000) : null;
}

$("refresh").addEventListener("click", refresh);
$("auto-refresh").addEventListener("change", function (e) { setAutoRefresh(e.target.checked); });
["filter-provider", "filter-runtime"].forEach(function (id) {
  $(id).addEventListener("change", refresh);
});
$("filter-runId").addEventListener("input", refresh);
refresh();
setAutoRefresh($("auto-refresh").checked);
`;

export function renderMonitorHtml(): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent session monitor</title>
<style>${STYLE}</style>
</head>
<body>
<header>
<div class="kpi"><div class="label">Active</div><div class="value" id="kpi-active">0</div></div>
<div class="kpi"><div class="label">Sessions</div><div class="value" id="kpi-sessions">0</div></div>
<div class="kpi"><div class="label">Tokens</div><div class="value" id="kpi-tokens">0</div></div>
<div class="kpi"><div class="label">Updated</div><div class="value small" id="kpi-updated">-</div></div>
<div class="spacer"></div>
<div class="controls">
<button id="refresh" type="button">Refresh</button>
<label class="toggle"><input id="auto-refresh" type="checkbox" checked> Auto-refresh 3s</label>
</div>
</header>
<div class="notices" id="notices"></div>
<div class="filters">
<select id="filter-provider" aria-label="Provider filter"><option value="">all providers</option></select>
<select id="filter-runtime" aria-label="Runtime filter">
<option value="">all runtimes</option>
<option value="local">local</option>
<option value="cloud">cloud</option>
</select>
<input id="filter-runId" type="search" placeholder="delivery runId" aria-label="Delivery runId filter">
</div>
<main class="cards" id="cards"></main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
