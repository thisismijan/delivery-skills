const STYLE = `
:root{
  color-scheme:light;
  --paper:#F2F4F7;
  --surface:#FFFFFF;
  --surface-subtle:#F8FAFC;
  --surface-hover:#F1F5F9;
  --dag-surface:#FAFBFC;
  --well:#E8EDF3;
  --line:#DCE2EA;
  --line-strong:#C5CFD9;
  --line-hover:#9FB0C2;
  --ink:#131922;
  --on-ink:#FFFFFF;
  --slate:#526071;
  --muted:#738294;
  --signal-live:#0E8A5F;
  --signal-live-bg:#E6F6EF;
  --signal-live-border:#B7E4D1;
  --signal-idle:#B7791F;
  --signal-idle-bg:#FDF5E6;
  --signal-idle-border:#ECD6A8;
  --signal-stop:#C53030;
  --signal-stop-bg:#FCECEC;
  --signal-stop-border:#F1B6B6;
  --danger-border:#E7B5B5;
  --estop-bg:#C53030;
  --estop-hover:#A91E1E;
  --on-stop:#FFFFFF;
  --accent:#1D4ED8;
  --accent-bg:#EAF0FF;
  --accent-border:#C7D8FE;
  --primary-bg:#1D4ED8;
  --primary-hover:#1E40AF;
  --on-accent:#FFFFFF;
  --attention:#B45309;
  --attention-bg:#FEF3C7;
  --attention-border:#F59E0B;
  --attention-rail:#D97706;
  --inbox-bg:#FFFBEB;
  --unviewed:#4338CA;
  --unviewed-bg:#EEF2FF;
  --unviewed-border:#A5B4FC;
  --unviewed-btn-border:#C7D2FE;
  --unviewed-hover-bg:#E0E7FF;
  --unviewed-hover-border:#818CF8;
  --unviewed-rail:#4F46E5;
  --focus-ring:#2563EB;
  --spinning-surface:#FFF8F8;
  --kbd-hint:#64748B;
  --tab-hover:rgba(255,255,255,.65);
  --seg-hover:rgba(255,255,255,.55);
  --backdrop:rgba(19,25,34,.45);
  --shadow-sm:0 1px 2px rgba(19,25,34,.08);
  --shadow-md:0 12px 30px rgba(19,25,34,.16);
  --shadow-lg:0 18px 40px rgba(19,25,34,.18);
  --dag-edge:#94A3B8;
  --dag-node-bg:#FFFFFF;
  --dag-node-border:#CBD5E1;
  --sans:ui-sans-serif,-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",sans-serif;
  --mono:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;
}
:root[data-theme="light"]{
  color-scheme:light;
}
@media (prefers-color-scheme:dark){
  :root:not([data-theme="light"]){
    color-scheme:dark;
    --paper:#0D1117;
    --surface:#161B22;
    --surface-subtle:#1C232D;
    --surface-hover:#222B37;
    --dag-surface:#111720;
    --well:#212834;
    --line:#2C3644;
    --line-strong:#3E4B5E;
    --line-hover:#586982;
    --ink:#E6EDF5;
    --on-ink:#0D1117;
    --slate:#A3B1C2;
    --muted:#7F8FA4;
    --signal-live:#34D399;
    --signal-live-bg:#0F2D23;
    --signal-live-border:#1D5C46;
    --signal-idle:#FBBF24;
    --signal-idle-bg:#2D2310;
    --signal-idle-border:#664D19;
    --signal-stop:#F87171;
    --signal-stop-bg:#33171B;
    --signal-stop-border:#6E2B32;
    --danger-border:#6E2B32;
    --estop-bg:#DC2626;
    --estop-hover:#B91C1C;
    --on-stop:#FFFFFF;
    --accent:#60A5FA;
    --accent-bg:#152642;
    --accent-border:#284B80;
    --primary-bg:#2563EB;
    --primary-hover:#1D4ED8;
    --on-accent:#FFFFFF;
    --attention:#FBBF24;
    --attention-bg:#2F220E;
    --attention-border:#8A5E14;
    --attention-rail:#F59E0B;
    --inbox-bg:#2A200E;
    --unviewed:#A5B4FC;
    --unviewed-bg:#1E2142;
    --unviewed-border:#3E4585;
    --unviewed-btn-border:#3E4585;
    --unviewed-hover-bg:#272C57;
    --unviewed-hover-border:#6366F1;
    --unviewed-rail:#818CF8;
    --focus-ring:#60A5FA;
    --spinning-surface:#261417;
    --kbd-hint:#8B9BB0;
    --tab-hover:rgba(255,255,255,.07);
    --seg-hover:rgba(255,255,255,.06);
    --backdrop:rgba(4,8,14,.68);
    --shadow-sm:0 1px 2px rgba(0,0,0,.35);
    --shadow-md:0 12px 30px rgba(0,0,0,.48);
    --shadow-lg:0 18px 40px rgba(0,0,0,.55);
    --dag-edge:#64748B;
    --dag-node-bg:#161B22;
    --dag-node-border:#3E4B5E;
  }
}
:root[data-theme="dark"]{
  color-scheme:dark;
  --paper:#0D1117;
  --surface:#161B22;
  --surface-subtle:#1C232D;
  --surface-hover:#222B37;
  --dag-surface:#111720;
  --well:#212834;
  --line:#2C3644;
  --line-strong:#3E4B5E;
  --line-hover:#586982;
  --ink:#E6EDF5;
  --on-ink:#0D1117;
  --slate:#A3B1C2;
  --muted:#7F8FA4;
  --signal-live:#34D399;
  --signal-live-bg:#0F2D23;
  --signal-live-border:#1D5C46;
  --signal-idle:#FBBF24;
  --signal-idle-bg:#2D2310;
  --signal-idle-border:#664D19;
  --signal-stop:#F87171;
  --signal-stop-bg:#33171B;
  --signal-stop-border:#6E2B32;
  --danger-border:#6E2B32;
  --estop-bg:#DC2626;
  --estop-hover:#B91C1C;
  --on-stop:#FFFFFF;
  --accent:#60A5FA;
  --accent-bg:#152642;
  --accent-border:#284B80;
  --primary-bg:#2563EB;
  --primary-hover:#1D4ED8;
  --on-accent:#FFFFFF;
  --attention:#FBBF24;
  --attention-bg:#2F220E;
  --attention-border:#8A5E14;
  --attention-rail:#F59E0B;
  --inbox-bg:#2A200E;
  --unviewed:#A5B4FC;
  --unviewed-bg:#1E2142;
  --unviewed-border:#3E4585;
  --unviewed-btn-border:#3E4585;
  --unviewed-hover-bg:#272C57;
  --unviewed-hover-border:#6366F1;
  --unviewed-rail:#818CF8;
  --focus-ring:#60A5FA;
  --spinning-surface:#261417;
  --kbd-hint:#8B9BB0;
  --tab-hover:rgba(255,255,255,.07);
  --seg-hover:rgba(255,255,255,.06);
  --backdrop:rgba(4,8,14,.68);
  --shadow-sm:0 1px 2px rgba(0,0,0,.35);
  --shadow-md:0 12px 30px rgba(0,0,0,.48);
  --shadow-lg:0 18px 40px rgba(0,0,0,.55);
  --dag-edge:#64748B;
  --dag-node-bg:#161B22;
  --dag-node-border:#3E4B5E;
}
*{box-sizing:border-box}
body{
  margin:0;
  background:var(--paper);
  color:var(--ink);
  font:13.5px/1.45 var(--sans);
  -webkit-font-smoothing:antialiased;
}
.shell{
  max-width:1360px;
  margin:0 auto;
  padding:20px 24px 48px;
}
.topbar{
  display:flex;
  flex-wrap:wrap;
  align-items:center;
  justify-content:space-between;
  gap:14px;
  padding-bottom:14px;
}
.brand{
  display:flex;
  align-items:baseline;
  gap:12px;
  flex-wrap:wrap;
}
.brand h1{
  margin:0;
  font-size:20px;
  font-weight:650;
  letter-spacing:-0.02em;
  color:var(--ink);
}
.live-stamp{
  display:inline-flex;
  align-items:center;
  gap:6px;
  font:12px var(--mono);
  color:var(--slate);
  font-variant-numeric:tabular-nums;
}
.pulse{
  width:7px;
  height:7px;
  border-radius:50%;
  background:var(--signal-live);
  box-shadow:0 0 0 3px var(--signal-live-bg);
}
.controls{
  display:flex;
  flex-wrap:wrap;
  gap:8px;
  align-items:center;
}
button,select,input{
  font:inherit;
  color:var(--ink);
  background:var(--surface);
  border:1px solid var(--line-strong);
  border-radius:7px;
  padding:6px 11px;
  line-height:1.3;
}
button{
  cursor:pointer;
  font-weight:500;
  transition:background-color .12s ease,border-color .12s ease,color .12s ease;
}
button:hover:not(:disabled){
  background:var(--well);
  border-color:var(--line-hover);
}
button:focus-visible,select:focus-visible,input:focus-visible{
  outline:2px solid var(--accent);
  outline-offset:1px;
}
button.danger{
  color:var(--signal-stop);
  border-color:var(--danger-border);
  background:var(--surface);
}
button.danger:hover:not(:disabled){
  background:var(--signal-stop-bg);
  border-color:var(--signal-stop);
}
button.primary{
  color:var(--on-accent);
  background:var(--primary-bg);
  border-color:var(--primary-bg);
}
button.primary:hover:not(:disabled){
  background:var(--primary-hover);
  border-color:var(--primary-hover);
}
button.ghost{
  background:transparent;
  border-color:transparent;
  color:var(--slate);
  padding:6px 8px;
}
button.ghost:hover:not(:disabled){
  background:var(--well);
  color:var(--ink);
}
button:disabled{
  opacity:.42;
  cursor:not-allowed;
}
label.toggle{
  display:inline-flex;
  gap:6px;
  align-items:center;
  color:var(--slate);
  font-size:12.5px;
  cursor:pointer;
  padding:5px 8px;
  border-radius:7px;
}
label.toggle input{
  margin:0;
  padding:0;
  accent-color:var(--ink);
}

/* Primary Mission Control tabs */
.tabbar{
  display:flex;
  flex-wrap:wrap;
  align-items:center;
  justify-content:space-between;
  gap:10px;
  margin-bottom:14px;
}
.tabs{
  display:inline-flex;
  background:var(--well);
  padding:4px;
  border-radius:9px;
  gap:4px;
}
.tab-btn{
  border:none;
  background:transparent;
  color:var(--slate);
  padding:6px 14px;
  border-radius:7px;
  font-size:13px;
  font-weight:600;
}
.tab-btn:hover:not(:disabled){
  background:var(--tab-hover);
  color:var(--ink);
}
.tab-btn.active{
  background:var(--surface);
  color:var(--ink);
  box-shadow:var(--shadow-sm);
}
.panel[hidden]{display:none}

/* Unified horizontal telemetry rail */
.telemetry{
  display:flex;
  flex-wrap:wrap;
  align-items:stretch;
  background:var(--surface);
  border:1px solid var(--line);
  border-radius:10px;
  margin-bottom:14px;
  overflow:visible;
}
.kpi{
  padding:11px 18px;
  border-right:1px solid var(--line);
  min-width:118px;
  display:flex;
  flex-direction:column;
  justify-content:center;
}
.kpi .label{
  color:var(--slate);
  font-size:12px;
  font-weight:500;
}
.kpi .value{
  font:650 22px/1.15 var(--sans);
  letter-spacing:-0.02em;
  font-variant-numeric:tabular-nums;
  margin-top:2px;
}
.kpi .value.live{color:var(--signal-live)}
.kpi .value.tokens-val{font-family:var(--mono);font-size:19px}
.provider-strip{
  flex:1;
  min-width:240px;
  padding:10px 14px;
  display:flex;
  flex-wrap:wrap;
  align-items:center;
  gap:6px;
}
.provider-chip{
  display:inline-flex;
  align-items:center;
  gap:6px;
  padding:4px 9px;
  border-radius:6px;
  border:1px solid var(--line);
  background:var(--paper);
  font-size:12px;
  color:var(--slate);
  cursor:pointer;
}
.provider-chip:hover:not(:disabled){
  border-color:var(--line-strong);
  color:var(--ink);
}
button.provider-chip.active,
button.provider-chip.active:hover:not(:disabled){
  background:var(--ink);
  border-color:var(--ink);
  color:var(--on-ink);
}
.provider-chip .p-dot{
  width:6px;
  height:6px;
  border-radius:50%;
  background:var(--muted);
}
.provider-chip.available .p-dot{background:var(--signal-live)}
.provider-chip.degraded .p-dot{background:var(--signal-idle)}
.provider-chip.failed .p-dot{background:var(--signal-stop)}
.provider-chip .p-count{
  font:600 11.5px var(--mono);
  font-variant-numeric:tabular-nums;
  opacity:.85;
}

/* Notices & action banner */
.notices{display:flex;flex-direction:column;gap:6px;margin-bottom:12px}
.notices:empty{margin-bottom:0}
.notice{
  border:1px solid var(--line);
  border-left:3px solid var(--signal-idle);
  background:var(--signal-idle-bg);
  border-radius:7px;
  padding:7px 12px;
  font-size:12.5px;
  color:var(--ink);
}
.notice.failed{
  border-left-color:var(--signal-stop);
  background:var(--signal-stop-bg);
}
.notice b{font-family:var(--mono);font-size:12px}
.banner{
  border:1px solid var(--line);
  border-left:3px solid var(--accent);
  background:var(--accent-bg);
  border-radius:7px;
  padding:8px 12px;
  margin-bottom:12px;
  font:12px/1.45 var(--mono);
  white-space:pre-wrap;
  overflow-wrap:anywhere;
  color:var(--ink);
}

/* Filter & grouping toolbar */
.toolbar{
  background:var(--surface);
  border:1px solid var(--line);
  border-radius:10px;
  padding:10px 12px;
  margin-bottom:16px;
  display:flex;
  flex-direction:column;
  gap:9px;
}
.toolbar-row{
  display:flex;
  flex-wrap:wrap;
  gap:8px;
  align-items:center;
}
.segmented{
  display:inline-flex;
  background:var(--well);
  padding:3px;
  border-radius:8px;
  gap:2px;
}
.seg-btn{
  border:none;
  background:transparent;
  color:var(--slate);
  padding:4px 10px;
  border-radius:6px;
  font-size:12.5px;
  font-weight:500;
}
.seg-btn:hover:not(:disabled){
  background:var(--seg-hover);
  color:var(--ink);
}
.seg-btn.active{
  background:var(--surface);
  color:var(--ink);
  box-shadow:var(--shadow-sm);
}
.seg-count{
  font:11px var(--mono);
  color:var(--muted);
  margin-left:4px;
  font-variant-numeric:tabular-nums;
}
.search-input{
  flex:1;
  min-width:170px;
}
#filter-repo{
  max-width:195px;
  text-overflow:ellipsis;
}
.runid-input{
  width:140px;
  font-family:var(--mono);
  font-size:12px;
}
.chip-toggle{
  background:var(--paper);
  border:1px solid var(--line-strong);
  color:var(--slate);
  font-size:12px;
  padding:5px 10px;
  border-radius:7px;
}
.chip-toggle.on{
  background:var(--accent-bg);
  border-color:var(--accent);
  color:var(--accent);
}
.toolbar-spacer{flex:1}
.field-inline{
  display:inline-flex;
  align-items:center;
  gap:6px;
  font-size:12.5px;
  color:var(--slate);
}

/* Grouped session ledgers */
.groups{
  display:flex;
  flex-direction:column;
  gap:14px;
}
.group{
  background:var(--surface);
  border:1px solid var(--line);
  border-radius:10px;
  overflow:hidden;
}
.group-header{
  width:100%;
  display:flex;
  flex-wrap:wrap;
  align-items:center;
  gap:10px;
  padding:10px 14px;
  background:var(--surface-subtle);
  border:none;
  border-bottom:1px solid var(--line);
  border-radius:0;
  text-align:left;
}
.group-header:hover:not(:disabled){
  background:var(--surface-hover);
}
.group.collapsed .group-header{
  border-bottom:none;
}
.group-caret{
  font:600 11px var(--mono);
  color:var(--muted);
  width:14px;
  display:inline-block;
  text-align:center;
}
.group-title{
  font-weight:650;
  font-size:14px;
  letter-spacing:-0.01em;
  color:var(--ink);
}
.group-meta{
  display:inline-flex;
  align-items:center;
  gap:6px;
  flex-wrap:wrap;
  margin-left:auto;
}
.tag{
  display:inline-flex;
  align-items:center;
  gap:5px;
  font-size:11.5px;
  padding:2px 8px;
  border-radius:5px;
  border:1px solid var(--line);
  background:var(--surface);
  color:var(--slate);
  font-variant-numeric:tabular-nums;
}
.tag.mono{font-family:var(--mono)}
.tag.live{
  background:var(--signal-live-bg);
  border-color:var(--signal-live-border);
  color:var(--signal-live);
  font-weight:600;
}
.tag.idle{
  background:var(--signal-idle-bg);
  border-color:var(--signal-idle-border);
  color:var(--signal-idle);
}
.tag.stop{
  background:var(--signal-stop-bg);
  border-color:var(--signal-stop-border);
  color:var(--signal-stop);
  font-weight:600;
}
.tag.needs-input{
  background:var(--attention-bg);
  border-color:var(--attention-border);
  color:var(--attention);
  font-weight:600;
}
.tag.unviewed{
  background:var(--unviewed-bg);
  border-color:var(--unviewed-border);
  color:var(--unviewed);
  font-weight:600;
}
.kpi .value.attention-val{color:var(--attention)}
.kpi .value.usd-val{font-family:var(--mono);font-size:19px}
.kpi.kpi-usd{position:relative}
.kpi .usd-caret{
  font-size:10px;
  color:var(--muted);
  margin-left:3px;
}
.kpi .value.usd-trigger{
  display:inline-flex;
  align-items:baseline;
  padding:0;
  margin-top:2px;
  border:none;
  border-radius:4px;
  background:transparent;
  color:var(--ink);
  text-align:left;
  cursor:pointer;
  font:650 19px/1.15 var(--mono);
  letter-spacing:-0.02em;
  font-variant-numeric:tabular-nums;
}
.kpi .value.usd-trigger:hover:not(:disabled){
  background:transparent;
  color:var(--accent);
  text-decoration:underline;
  text-underline-offset:3px;
}
.kpi .value.usd-trigger[aria-expanded="true"]{
  color:var(--accent);
}
.usd-popover{
  position:absolute;
  top:calc(100% + 6px);
  left:0;
  z-index:60;
  min-width:340px;
  max-width:min(460px, calc(100vw - 32px));
  background:var(--surface);
  border:1px solid var(--line-strong);
  border-radius:10px;
  box-shadow:var(--shadow-md);
  padding:12px 14px;
  color:var(--ink);
}
.usd-popover[hidden]{display:none}
.usd-popover-head{
  display:flex;
  align-items:baseline;
  justify-content:space-between;
  gap:12px;
  padding-bottom:8px;
  margin-bottom:8px;
  border-bottom:1px solid var(--line);
}
.usd-popover-title{
  font-size:12.5px;
  font-weight:650;
  color:var(--ink);
}
.usd-popover-total{
  font:650 14px var(--mono);
  font-variant-numeric:tabular-nums;
  color:var(--ink);
}
.usd-popover-list{
  display:flex;
  flex-direction:column;
  gap:8px;
}
.usd-popover-row{
  padding:8px 10px;
  border:1px solid var(--line);
  border-radius:7px;
  background:var(--paper);
}
.usd-popover-row-top{
  display:flex;
  align-items:baseline;
  justify-content:space-between;
  gap:10px;
}
.usd-popover-provider{
  font:600 12.5px var(--mono);
  color:var(--ink);
}
.usd-popover-amount{
  font:650 13px var(--mono);
  font-variant-numeric:tabular-nums;
  color:var(--ink);
}
.usd-popover-meta{
  display:flex;
  flex-wrap:wrap;
  gap:8px;
  margin-top:3px;
  font-size:11.5px;
  color:var(--slate);
}
.usd-popover-tokens{
  font-family:var(--mono);
  font-variant-numeric:tabular-nums;
}
.usd-popover-sessions{
  font-variant-numeric:tabular-nums;
}
.usd-popover-note{
  margin-top:4px;
  font-size:11.5px;
  line-height:1.35;
  color:var(--muted);
  overflow-wrap:anywhere;
}
.usd-popover-empty{
  font-size:12.5px;
  color:var(--slate);
  padding:4px 0;
}
.view-btn{
  padding:4px 9px;
  font-size:11.5px;
  color:var(--unviewed);
  border-color:var(--unviewed-btn-border);
  background:var(--unviewed-bg);
}
.view-btn:hover:not(:disabled){
  background:var(--unviewed-hover-bg);
  border-color:var(--unviewed-hover-border);
}
.tag.provider{
  color:var(--accent);
  background:var(--accent-bg);
  border-color:var(--accent-border);
  font-family:var(--mono);
}
.tag.repo{
  color:var(--ink);
  background:var(--well);
  border-color:var(--line-strong);
  font-family:var(--mono);
  font-weight:500;
}
.tag.tokens{
  background:var(--signal-live-bg);
  border-color:var(--signal-live-border);
  color:var(--signal-live);
  font-family:var(--mono);
  font-weight:600;
}
.tag.cost{
  background:var(--signal-idle-bg);
  border-color:var(--signal-idle-border);
  color:var(--signal-idle);
  font-family:var(--mono);
  font-weight:600;
}
.tag.burn-rate{
  background:var(--accent-bg);
  border-color:var(--accent-border);
  color:var(--accent);
  font-family:var(--mono);
}
.tag.spinning{
  background:var(--signal-stop-bg);
  border-color:var(--signal-stop-border);
  color:var(--signal-stop);
  font-family:var(--mono);
  font-weight:600;
}
.tag.unavailable{
  border-style:dashed;
  color:var(--muted);
  cursor:help;
}
.group-rows{
  display:flex;
  flex-direction:column;
}
.group.collapsed .group-rows{
  display:none;
}

/* Individual agent flight-strip row */
.card{
  display:grid;
  grid-template-columns:4px minmax(0,1fr) auto;
  gap:0 14px;
  align-items:center;
  padding:11px 14px 11px 0;
  border-bottom:1px solid var(--line);
}
.card.spinning{
  background:var(--spinning-surface);
}
.card:last-child{border-bottom:none}
.status-rail{
  align-self:stretch;
  background:var(--line-strong);
  border-radius:0 2px 2px 0;
}
.status-rail.active{background:var(--signal-live)}
.status-rail.idle{background:var(--signal-idle)}
.status-rail.needs_input{background:var(--attention-rail)}
.card.focused{border-color:var(--focus-ring);box-shadow:0 0 0 1px var(--focus-ring)}
.card.needs-input{border-left:3px solid var(--attention-rail)}
.card.unviewed{border-left:3px solid var(--focus-ring)}
.followup-row{display:flex;gap:6px;align-items:center;margin-top:6px}
.followup-input{flex:1;min-width:0}
.kbd-hint{color:var(--kbd-hint);font:11px var(--mono);margin:4px 0 8px}
.status-rail.finished_unviewed{background:var(--unviewed-rail)}
.card-main{
  min-width:0;
  display:flex;
  flex-direction:column;
  gap:4px;
}
.card-top{
  display:flex;
  flex-wrap:wrap;
  align-items:baseline;
  gap:8px;
}
.task{
  font-weight:600;
  font-size:14px;
  color:var(--ink);
  overflow-wrap:anywhere;
  max-width:74ch;
}
.activity{
  color:var(--slate);
  font-size:12.5px;
  overflow-wrap:anywhere;
  max-width:78ch;
}
.card-sub{
  display:flex;
  flex-wrap:wrap;
  align-items:center;
  gap:6px;
  margin-top:2px;
}
.card-right{
  display:flex;
  align-items:center;
  gap:10px;
  flex-wrap:wrap;
  justify-content:flex-end;
}
.duration{
  font:600 12.5px var(--mono);
  color:var(--ink);
  font-variant-numeric:tabular-nums;
  min-width:58px;
  text-align:right;
}
.kill-btn,.peek-btn,.open-btn{
  padding:4px 10px;
  font-size:12px;
}
.peek-drawer{
  grid-column:2 / -1;
  border-top:1px solid var(--line);
  margin-top:8px;
  padding-top:8px;
  display:flex;
  flex-direction:column;
  gap:6px;
  font-size:12px;
}
.peek-question{
  border:1px solid var(--attention-border);
  border-left:3px solid var(--attention-rail);
  background:var(--attention-bg);
  border-radius:6px;
  padding:5px 8px;
  color:var(--attention);
  overflow-wrap:anywhere;
}
.peek-meta{
  display:flex;
  gap:6px;
  flex-wrap:wrap;
}
.peek-events{
  margin:0;
  padding-left:16px;
  display:flex;
  flex-direction:column;
  gap:4px;
  font:12px var(--mono);
}
.peek-event{
  overflow-wrap:anywhere;
}
.peek-status{
  color:var(--muted);
  font-style:italic;
}

/* Runs & Inbox + Digest views */
.boundary-note{
  background:var(--surface);
  border:1px solid var(--line);
  border-left:3px solid var(--slate);
  border-radius:8px;
  padding:9px 12px;
  font-size:12.5px;
  color:var(--slate);
  margin-bottom:14px;
}
.run-card,.digest-card{
  background:var(--surface);
  border:1px solid var(--line);
  border-radius:10px;
  padding:14px 16px;
  margin-bottom:14px;
  display:flex;
  flex-direction:column;
  gap:12px;
}
.run-head{
  display:flex;
  flex-wrap:wrap;
  align-items:center;
  gap:8px;
}
.run-head h2,.digest-card h2{
  margin:0;
  font-size:15px;
  font-weight:650;
}
.budget-box{
  background:var(--paper);
  border:1px solid var(--line);
  border-radius:8px;
  padding:10px 12px;
  display:flex;
  flex-direction:column;
  gap:6px;
}
.budget-meta{
  display:flex;
  flex-wrap:wrap;
  justify-content:space-between;
  gap:8px;
  font:12px var(--mono);
}
.budget-track{
  height:8px;
  border-radius:999px;
  background:var(--well);
  overflow:hidden;
}
.budget-fill{
  height:100%;
  background:var(--signal-live);
}
.budget-fill.warn{background:var(--signal-idle)}
.budget-fill.over{background:var(--signal-stop)}
.dag-wrap{
  overflow-x:auto;
  background:var(--dag-surface);
  border:1px solid var(--line);
  border-radius:8px;
  padding:10px;
}
.wave-groups{
  display:flex;
  flex-direction:column;
  gap:12px;
}
.wave-section{
  display:flex;
  flex-direction:column;
  gap:8px;
}
.wave-head{
  display:flex;
  flex-wrap:wrap;
  align-items:center;
  gap:8px;
}
.wave-head h3{
  margin:0;
  font-size:13px;
  font-weight:650;
  color:var(--ink);
}
.wave-ticket-grid{
  display:grid;
  grid-template-columns:repeat(auto-fill,minmax(260px,1fr));
  gap:10px;
}
.wave-ticket-card{
  display:flex;
  flex-direction:column;
  justify-content:space-between;
  gap:8px;
  padding:10px 12px;
  border:1px solid var(--line);
  border-radius:8px;
  background:var(--paper);
}
.wave-ticket-top{
  display:flex;
  flex-wrap:wrap;
  align-items:center;
  gap:6px;
}
.wave-ticket-title{
  font-size:13px;
  font-weight:550;
  color:var(--ink);
  line-height:1.35;
}
.wave-ticket-meta{
  display:flex;
  flex-wrap:wrap;
  align-items:center;
  gap:6px;
}
.wave-ticket-actions{
  display:flex;
  justify-content:flex-start;
  margin-top:2px;
}
a.mr-link{
  color:var(--accent);
  background:var(--accent-bg);
  border-color:var(--line-strong);
  text-decoration:none;
}
a.mr-link:hover{
  text-decoration:underline;
}
.inbox-section{
  display:flex;
  flex-direction:column;
  gap:10px;
}
.inbox-card{
  border:1px solid var(--attention-border);
  background:var(--inbox-bg);
  border-radius:8px;
  padding:11px 12px;
  display:flex;
  flex-direction:column;
  gap:8px;
}
.inbox-form{
  display:flex;
  flex-wrap:wrap;
  gap:8px;
  align-items:center;
}
.approval-words{
  flex:1;
  min-width:260px;
}
.approval-ceiling{
  width:120px;
  font-family:var(--mono);
}
.drawer{
  background:var(--surface);
  border:1px solid var(--line-strong);
  border-radius:10px;
  padding:14px 16px;
  margin-bottom:14px;
  display:flex;
  flex-direction:column;
  gap:10px;
}
.drawer[hidden]{display:none}
.drawer pre{
  margin:0;
  padding:10px;
  background:var(--paper);
  border:1px solid var(--line);
  border-radius:7px;
  font:12px/1.45 var(--mono);
  overflow:auto;
  max-height:320px;
  white-space:pre-wrap;
  overflow-wrap:anywhere;
}
.cluster-card{
  border:1px solid var(--line);
  border-radius:8px;
  padding:10px 12px;
  background:var(--paper);
  display:flex;
  flex-direction:column;
  gap:6px;
}
.cmd-chip{
  font:12px var(--mono);
  padding:4px 8px;
  border-radius:6px;
  background:var(--surface);
  border:1px solid var(--line-strong);
  color:var(--ink);
  display:inline-block;
}

/* Modal confirmation */
.dialog-backdrop{
  position:fixed;
  inset:0;
  background:var(--backdrop);
  display:flex;
  align-items:center;
  justify-content:center;
  z-index:20;
  padding:16px;
}
.dialog-backdrop[hidden]{display:none}
.dialog{
  background:var(--surface);
  border:1px solid var(--line-strong);
  border-radius:12px;
  padding:18px 20px;
  max-width:560px;
  width:100%;
  max-height:80vh;
  overflow:auto;
  display:flex;
  flex-direction:column;
  gap:10px;
  box-shadow:var(--shadow-lg);
}
.dialog h2{
  margin:0;
  font-size:16px;
  font-weight:650;
  letter-spacing:-0.01em;
}
.dialog ul{
  margin:0;
  padding:8px 12px 8px 26px;
  background:var(--paper);
  border:1px solid var(--line);
  border-radius:7px;
  font:12px/1.5 var(--mono);
}
.dialog .field{
  display:flex;
  justify-content:space-between;
  align-items:center;
  gap:10px;
  font-size:13px;
}
.dialog .field input[type="number"]{
  width:120px;
}
.dialog .error{
  color:var(--signal-stop);
  font-size:12px;
}
.dialog .buttons{
  display:flex;
  gap:8px;
  justify-content:flex-end;
  margin-top:4px;
}
button.estop{
  background:var(--estop-bg);
  border-color:var(--estop-bg);
  color:var(--on-stop);
  font-weight:600;
}
button.estop:hover:not(:disabled){
  background:var(--estop-hover);
  border-color:var(--estop-hover);
}
.estop-presets{
  display:flex;
  flex-wrap:wrap;
  gap:6px;
}
.estop-list{
  display:flex;
  flex-direction:column;
  gap:8px;
}
.estop-option{
  display:flex;
  align-items:flex-start;
  gap:10px;
  padding:9px 11px;
  border:1px solid var(--line);
  border-radius:8px;
  background:var(--paper);
  cursor:pointer;
}
.estop-option.warn{
  border-color:var(--signal-stop-border);
  background:var(--signal-stop-bg);
}
.estop-option input{
  margin-top:3px;
}
.estop-option-body{
  display:flex;
  flex-direction:column;
  gap:2px;
}
.estop-option-title{
  font-weight:600;
  font-size:13px;
  color:var(--ink);
}
.estop-option-desc{
  font-size:12px;
  color:var(--slate);
}
.empty{
  background:var(--surface);
  border:1px dashed var(--line-strong);
  border-radius:10px;
  color:var(--slate);
  padding:32px 20px;
  text-align:center;
  font-size:13.5px;
}
.row{
  display:flex;
  flex-wrap:wrap;
  gap:6px;
  align-items:center;
}
.collision-radar{
  border:1px solid var(--signal-stop-border);
  border-left:4px solid var(--signal-stop);
  background:var(--signal-stop-bg);
  border-radius:10px;
  padding:10px 14px;
  margin-bottom:14px;
  display:flex;
  flex-direction:column;
  gap:8px;
}
.collision-radar[hidden]{display:none}
.collision-header{
  display:flex;
  align-items:center;
  gap:8px;
  flex-wrap:wrap;
  font-weight:650;
  color:var(--signal-stop);
}
.collision-list{
  display:flex;
  flex-direction:column;
  gap:6px;
}
.collision-item{
  background:var(--surface);
  border:1px solid var(--line);
  border-radius:8px;
  padding:8px 10px;
  display:flex;
  flex-direction:column;
  gap:5px;
}
.collision-item.high{border-left:3px solid var(--signal-stop)}
.collision-item.medium{border-left:3px solid var(--signal-idle)}
.collision-path{
  font:600 12px var(--mono);
  color:var(--ink);
  overflow-wrap:anywhere;
}
.tag.severity-high{
  color:var(--signal-stop);
  background:var(--signal-stop-bg);
  border-color:var(--signal-stop-border);
  font-weight:600;
}
.tag.severity-medium{
  color:var(--signal-idle);
  background:var(--signal-idle-bg);
  border-color:var(--signal-idle-border);
  font-weight:600;
}
.view-toggle{
  display:inline-flex;
  background:var(--well);
  padding:3px;
  border-radius:8px;
  gap:2px;
}
button.toggle-btn{
  border:none;
  background:transparent;
  color:var(--slate);
  padding:4px 10px;
  border-radius:6px;
  font-size:12.5px;
  font-weight:500;
}
button.toggle-btn:hover:not(:disabled){
  background:var(--seg-hover);
  color:var(--ink);
}
button.toggle-btn.active{
  background:var(--surface);
  color:var(--accent);
  box-shadow:var(--shadow-sm);
}
.groups[hidden],.cards[hidden],.timeline-panel[hidden]{display:none}
.timeline-panel{
  background:var(--surface);
  border:1px solid var(--line);
  border-radius:10px;
  padding:14px 16px;
  display:flex;
  flex-direction:column;
  gap:12px;
}
.timeline-toolbar{
  display:flex;
  flex-wrap:wrap;
  gap:10px;
  align-items:center;
  justify-content:space-between;
}
.timeline-summary{
  display:flex;
  flex-wrap:wrap;
  gap:6px;
  align-items:center;
}
.tag.wait-pill{
  color:var(--signal-idle);
  background:var(--signal-idle-bg);
  border-color:var(--signal-idle-border);
  font-weight:600;
}
.timeline-legend{
  display:flex;
  gap:10px;
  align-items:center;
  font-size:11.5px;
  color:var(--slate);
}
.legend-swatch{
  display:inline-block;
  width:10px;
  height:10px;
  border-radius:3px;
  margin-right:4px;
  vertical-align:middle;
}
.legend-swatch.state-active{background:var(--signal-live)}
.legend-swatch.state-wait{background:var(--signal-idle)}
.legend-swatch.state-idle{background:var(--slate);opacity:.45}
.legend-swatch.state-finished{background:var(--muted)}
.timeline-rows{
  display:flex;
  flex-direction:column;
  gap:10px;
}
.timeline-axis-row{
  display:grid;
  grid-template-columns:minmax(180px,260px) 1fr;
  gap:10px;
  align-items:end;
}
.timeline-axis{
  position:relative;
  height:18px;
  border-bottom:1px solid var(--line);
}
.timeline-tick{
  position:absolute;
  bottom:3px;
  transform:translateX(-50%);
  font-family:var(--mono);
  font-size:10.5px;
  color:var(--slate);
  white-space:nowrap;
  user-select:none;
}
.timeline-tick-start{transform:none}
.timeline-tick-end{transform:translateX(-100%)}
.timeline-row{
  display:grid;
  grid-template-columns:minmax(180px,260px) 1fr;
  gap:10px;
  align-items:center;
}
.timeline-label{
  display:flex;
  flex-direction:column;
  gap:3px;
  min-width:0;
}
.timeline-task{
  font-weight:600;
  font-size:12.5px;
  color:var(--ink);
  overflow-wrap:anywhere;
}
.timeline-track{
  position:relative;
  height:22px;
  background:var(--paper);
  border:1px solid var(--line);
  border-radius:6px;
  overflow:hidden;
}
.timeline-bar{
  position:absolute;
  top:2px;
  bottom:2px;
  border-radius:4px;
  min-width:4px;
}
.timeline-bar.state-active{background:var(--signal-live)}
.timeline-bar.state-wait{background:var(--signal-idle)}
.timeline-bar.state-idle{background:var(--slate);opacity:.45}
.timeline-bar.state-finished{background:var(--muted);opacity:.75}
@media (max-width:760px){
  .shell{padding:14px 12px 36px}
  .card{grid-template-columns:4px minmax(0,1fr);gap:8px 10px}
  .card-right{grid-column:2;justify-content:flex-start}
  .duration{text-align:left;min-width:0}
  .kpi{min-width:96px;padding:9px 12px}
}
@media (prefers-reduced-motion:reduce){
  button{transition:none}
}
`;

const SCRIPT_BODY = `
"use strict";
var BASE_TITLE = "Delivery Mission Control";
var PREF_ALERTS = "monitor.alerts";
var PREF_CHIME = "monitor.chime";
var PREF_THEME = "monitor.theme";
var state = {
  timer: null,
  autoRefresh: true,
  activeTab: "sessions",
  theme: "light",
  snapshot: null,
  runsSnapshot: null,
  digestSnapshot: null,
  collisions: null,
  timeline: null,
  view: "cards",
  timelineWindow: "24h",
  serverFilterSummary: "",
  reqId: 0,
  runsReqId: 0,
  digestReqId: 0,
  controller: null,
  collisionsController: null,
  timelineReqId: 0,
  timelineController: null,
  statusFilter: "",
  repoFilter: "",
  searchText: "",
  tokensOnly: false,
  killableOnly: false,
  attentionFilter: "",
  notifyPauses: false,
  seenRunPause: {},
  runsBootstrapped: false,
  alertsEnabled: false,
  chimeEnabled: false,
  prevStatuses: null,
  viewedIds: {},
  focusedId: null,
  drafts: {},
  sending: {},
  dialogOpen: false,
  usdPopoverOpen: false,
  audioCtx: null,
  viewedKeys: (function () {
    try {
      if (typeof localStorage === "undefined") return {};
      var raw = localStorage.getItem("delivery-monitor:viewed");
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  })(),
  groupBy: "session",
  collapsed: {},
  peekId: null,
  peekData: null,
  peekError: null,
  peekLoading: false,
  peekReqId: 0
};
var $ = function (id) { return document.getElementById(id); };

function sessionViewKey(s) {
  return s.id + "|" + s.startedAt + "|" + s.status + "|" + s.currentActivity;
}

function saveViewedKeys() {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("delivery-monitor:viewed", JSON.stringify(state.viewedKeys));
    }
  } catch (_) {}
}

var UNVIEWED_RECENCY_WINDOW_MS = 24 * 60 * 60 * 1000;

function snapshotNowMs() {
  var raw = state.snapshot && state.snapshot.generatedAt;
  if (typeof raw === "string" && raw) {
    var parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function sessionCompletionMs(s) {
  if (!s) return null;
  if (s.attention && s.attention.updatedAt !== undefined) {
    if (typeof s.attention.updatedAt !== "string" || !s.attention.updatedAt) return null;
    var attMs = Date.parse(s.attention.updatedAt);
    return Number.isFinite(attMs) ? attMs : null;
  }
  if (typeof s.startedAt !== "string" || !s.startedAt) return null;
  var startMs = Date.parse(s.startedAt);
  if (!Number.isFinite(startMs)) return null;
  var durMs = typeof s.durationSeconds === "number" && Number.isFinite(s.durationSeconds) && s.durationSeconds > 0
    ? s.durationSeconds * 1000
    : 0;
  return startMs + durMs;
}

function effectiveAttention(s) {
  if (!s || !s.attention) return null;
  if (s.attention.state === "finished_unviewed") {
    return isUnviewedFinished(s) ? s.attention : null;
  }
  return s.attention;
}

function markSessionViewed(s) {
  state.viewedKeys[sessionViewKey(s)] = Date.now();
  saveViewedKeys();
  renderView();
}

function markAllViewed() {
  var list = state.snapshot ? state.snapshot.sessions : [];
  var changed = false;
  list.forEach(function (s) {
    var att = effectiveAttention(s);
    if (att && att.state === "finished_unviewed") {
      state.viewedKeys[sessionViewKey(s)] = Date.now();
      changed = true;
    }
  });
  if (changed) {
    saveViewedKeys();
    renderView();
  }
}

function el(tag, className, text) {
  var node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function readPref(key) {
  try {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(key) === "1";
  } catch (_) {
    return false;
  }
}

function writePref(key, on) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, on ? "1" : "0");
    }
  } catch (_) {}
}

function readStoredTheme() {
  try {
    if (typeof localStorage === "undefined") return null;
    var raw = localStorage.getItem(PREF_THEME);
    return raw === "light" || raw === "dark" ? raw : null;
  } catch (_) {
    return null;
  }
}

function writeStoredTheme(theme) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(PREF_THEME, theme);
    }
  } catch (_) {}
}

function getSystemTheme() {
  try {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      var mql = window.matchMedia("(prefers-color-scheme: dark)");
      return mql && mql.matches ? "dark" : "light";
    }
  } catch (_) {}
  return "light";
}

function applyTheme(theme) {
  var resolved = theme === "dark" ? "dark" : "light";
  state.theme = resolved;
  var root = typeof document !== "undefined" ? document.documentElement : null;
  if (root) {
    if (typeof root.setAttribute === "function") {
      root.setAttribute("data-theme", resolved);
    }
    if (root.style) {
      root.style.colorScheme = resolved;
    }
  }
  var toggleBtn = $("theme-toggle");
  if (toggleBtn) {
    var isDark = resolved === "dark";
    toggleBtn.textContent = isDark ? "Light mode" : "Dark mode";
    if (typeof toggleBtn.setAttribute === "function") {
      toggleBtn.setAttribute("aria-pressed", isDark ? "true" : "false");
      var actionLabel = isDark ? "Switch to light mode" : "Switch to dark mode";
      toggleBtn.setAttribute("aria-label", actionLabel);
      toggleBtn.setAttribute("title", actionLabel);
    }
  }
}

function initTheme() {
  var stored = readStoredTheme();
  applyTheme(stored || getSystemTheme());
  var toggleBtn = $("theme-toggle");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", function () {
      var next = state.theme === "dark" ? "light" : "dark";
      writeStoredTheme(next);
      applyTheme(next);
    });
  }
  try {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      var mql = window.matchMedia("(prefers-color-scheme: dark)");
      if (mql && typeof mql.addEventListener === "function") {
        mql.addEventListener("change", function (e) {
          if (readStoredTheme() !== null) return;
          applyTheme(e && e.matches ? "dark" : "light");
        });
      }
    }
  } catch (_) {}
}

function hasClass(node, cls) {
  return typeof node.className === "string" && node.className.split(" ").indexOf(cls) !== -1;
}

function findByClass(root, cls) {
  if (!root) return null;
  if (hasClass(root, cls)) return root;
  var kids = root.children || [];
  for (var i = 0; i < kids.length; i++) {
    var found = findByClass(kids[i], cls);
    if (found) return found;
  }
  return null;
}

function findAllByClass(root, cls, out) {
  if (!root) return out;
  if (hasClass(root, cls)) out.push(root);
  var kids = root.children || [];
  for (var i = 0; i < kids.length; i++) {
    findAllByClass(kids[i], cls, out);
  }
  return out;
}

function isNeedsInput(s) {
  if (s.status === "needs_input") return true;
  var att = effectiveAttention(s);
  return !!(att && att.state === "needs_input");
}

function isUnviewedFinished(s) {
  if (!s) return false;
  if (!s.attention || s.attention.state !== "finished_unviewed") return false;
  if (state.viewedIds[s.id] || state.viewedKeys[sessionViewKey(s)]) return false;
  var completedMs = sessionCompletionMs(s);
  if (completedMs === null) return false;
  return (snapshotNowMs() - completedMs) <= UNVIEWED_RECENCY_WINDOW_MS;
}

function updateTitle() {
  var sessions = state.snapshot ? state.snapshot.sessions : [];
  var count = 0;
  for (var i = 0; i < sessions.length; i++) {
    var s = sessions[i];
    if (isNeedsInput(s) || isUnviewedFinished(s)) {
      count++;
    }
  }
  document.title = count > 0 ? "(" + count + "!) " + BASE_TITLE : BASE_TITLE;
}

function playChime() {
  try {
    var Ctx = typeof AudioContext !== "undefined"
      ? AudioContext
      : (typeof webkitAudioContext !== "undefined" ? webkitAudioContext : null);
    if (!Ctx) return;
    if (!state.audioCtx) state.audioCtx = new Ctx();
    var ctx = state.audioCtx;
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      ctx.resume();
    }
    var now = ctx.currentTime || 0;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = "sine";
    if (osc.frequency && typeof osc.frequency.setValueAtTime === "function") {
      osc.frequency.setValueAtTime(660, now);
      if (typeof osc.frequency.exponentialRampToValueAtTime === "function") {
        osc.frequency.exponentialRampToValueAtTime(880, now + 0.14);
      }
    }
    if (gain.gain && typeof gain.gain.setValueAtTime === "function") {
      gain.gain.setValueAtTime(0.06, now);
      if (typeof gain.gain.exponentialRampToValueAtTime === "function") {
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
      }
    }
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.19);
  } catch (_) {}
}

function notifySession(s) {
  try {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    var heading = isNeedsInput(s) ? "Session needs input" : "Session finished";
    new Notification(heading, {
      body: s.provider + ": " + s.task,
      tag: s.id + ":" + (isNeedsInput(s) ? "needs_input" : s.status)
    });
  } catch (_) {}
}

function processTransitions(sessions) {
  for (var i = 0; i < sessions.length; i++) {
    if (sessions[i].status !== "finished") {
      delete state.viewedIds[sessions[i].id];
    }
  }
  if (state.prevStatuses === null) {
    state.prevStatuses = {};
    for (var j = 0; j < sessions.length; j++) {
      var seed = sessions[j];
      state.prevStatuses[seed.id] = isNeedsInput(seed) ? "needs_input" : seed.status;
    }
    return;
  }
  var transitions = [];
  for (var k = 0; k < sessions.length; k++) {
    var s = sessions[k];
    var cur = isNeedsInput(s) ? "needs_input" : s.status;
    var prev = state.prevStatuses[s.id];
    if ((cur === "needs_input" || cur === "finished") && prev !== cur) {
      transitions.push(s);
    }
    state.prevStatuses[s.id] = cur;
  }
  if (transitions.length > 0) {
    if (state.alertsEnabled) {
      transitions.forEach(notifySession);
    }
    if (state.chimeEnabled) {
      playChime();
    }
  }
}

function canReply(s) {
  return isNeedsInput(s) || (s.runtime === "cloud" && s.capabilities.canKill);
}

function cardClassName(s) {
  var cls = "card";
  if (s.cost && s.cost.spinning) cls += " spinning";
  if (s.id === state.focusedId) cls += " focused";
  if (isNeedsInput(s)) cls += " needs-input";
  else if (isUnviewedFinished(s)) cls += " unviewed";
  return cls;
}

function syncFocusedCards() {
  var sessions = visibleSessions();
  var byId = {};
  for (var i = 0; i < sessions.length; i++) {
    byId[sessions[i].id] = sessions[i];
  }
  var cards = findAllByClass($("cards"), "card", []);
  for (var j = 0; j < cards.length; j++) {
    var s = byId[cards[j]._sessionId];
    if (s) cards[j].className = cardClassName(s);
  }
}

function sendFollowup(s, input, btn) {
  if (state.sending[s.id]) return;
  var raw = input.value;
  var text = raw.trim();
  if (!text) return;
  state.sending[s.id] = true;
  input.disabled = true;
  btn.disabled = true;
  postJson("/api/sessions/" + encodeURIComponent(s.id) + "/followup", { text: text })
    .then(function (data) {
      delete state.sending[s.id];
      if (data && data.ok) {
        if (state.drafts[s.id] === undefined || state.drafts[s.id] === raw) {
          delete state.drafts[s.id];
        }
        if (input.value === raw) {
          input.value = "";
        }
        showBanner("Follow-up sent: " + (data.message || "ok"));
        refresh();
      } else {
        showBanner("Follow-up " + (data && data.status ? data.status : "failed") + ": " + (data && data.message ? data.message : "refused"));
        input.disabled = false;
        btn.disabled = false;
        if (state.snapshot) renderView();
      }
    })
    .catch(function (err) {
      delete state.sending[s.id];
      showBanner("Follow-up failed: " + err.message);
      input.disabled = false;
      btn.disabled = false;
      if (state.snapshot) renderView();
    });
}

function isEditableTarget(target) {
  if (!target) return false;
  var tag = String(target.tagName || target.tag || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return false;
}

var KEYBOARD_SHORTCUTS = [
  { key: "j", desc: "Focus next session card" },
  { key: "k", desc: "Focus previous session card" },
  { key: "v", desc: "Mark focused session as viewed" },
  { key: "o", desc: "Focus follow-up input or open MR on focused session" },
  { key: "/", desc: "Focus session search input" },
  { key: "p", desc: "Toggle Peek panel on focused session" },
  { key: "Escape", desc: "Close topmost overlay, or clear and blur search" },
  { key: "?", desc: "Toggle keyboard shortcuts cheatsheet" }
];

function isConfirmDialogOpen() {
  var confirmDlg = $("confirm-dialog");
  return Boolean(state.dialogOpen || (confirmDlg && !confirmDlg.hidden));
}

function isGuardrailsDialogOpen() {
  var guardrailsDlg = $("guardrails-dialog");
  return Boolean(guardrailsDlg && !guardrailsDlg.hidden && guardrailsDlg.firstChild);
}

function isShortcutsDialogOpen() {
  var shortcutsDlg = $("shortcuts-dialog");
  return Boolean(shortcutsDlg && !shortcutsDlg.hidden && shortcutsDlg.firstChild);
}

function isVerdictDrawerOpen() {
  var drawer = $("verdict-drawer");
  return Boolean(drawer && !drawer.hidden);
}

function isVisiblePeekOpen() {
  if (state.activeTab !== "sessions" || !state.peekId) return false;
  var visible = visibleSessions();
  for (var i = 0; i < visible.length; i++) {
    if (visible[i].id === state.peekId) return true;
  }
  return false;
}

function closeShortcutsDialog() {
  var dlg = $("shortcuts-dialog");
  if (!dlg) return;
  dlg.hidden = true;
  dlg.replaceChildren();
}

function openShortcutsDialog() {
  var dlg = $("shortcuts-dialog");
  if (!dlg) return;
  if (!dlg._backdropWired) {
    dlg._backdropWired = true;
    dlg.addEventListener("click", function (ev) {
      if (ev && ev.target === dlg) closeShortcutsDialog();
    });
  }
  var box = el("div", "dialog");
  box.appendChild(el("h2", "", "Keyboard shortcuts"));
  var list = el("div", "shortcut-list");
  list.style.display = "flex";
  list.style.flexDirection = "column";
  list.style.gap = "8px";
  KEYBOARD_SHORTCUTS.forEach(function (item) {
    var row = el("div", "field shortcut-row");
    row.appendChild(el("kbd", "tag mono shortcut-key", item.key));
    row.appendChild(el("span", "shortcut-desc", item.desc));
    list.appendChild(row);
  });
  box.appendChild(list);
  var buttons = el("div", "buttons");
  var closeBtn = el("button", "shortcuts-close", "Close");
  closeBtn.type = "button";
  closeBtn.addEventListener("click", closeShortcutsDialog);
  buttons.appendChild(closeBtn);
  box.appendChild(buttons);
  dlg.replaceChildren(box);
  dlg.hidden = false;
  if (typeof closeBtn.focus === "function") closeBtn.focus();
}

function isModalDialogOpen() {
  return Boolean(
    isConfirmDialogOpen() ||
    isGuardrailsDialogOpen() ||
    isShortcutsDialogOpen()
  );
}

function nodeContains(container, target) {
  if (!container || !target) return false;
  if (container === target) return true;
  if (typeof container.contains === "function") {
    try { return container.contains(target); } catch (_) {}
  }
  var kids = container.children;
  if (kids && kids.length) {
    for (var i = 0; i < kids.length; i++) {
      if (nodeContains(kids[i], target)) return true;
    }
  }
  return false;
}

function onKeyDown(e) {
  if (!e || e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.key === "Escape") {
    if (isShortcutsDialogOpen()) {
      if (typeof e.preventDefault === "function") e.preventDefault();
      closeShortcutsDialog();
      return;
    }
    if (isConfirmDialogOpen()) {
      if (typeof e.preventDefault === "function") e.preventDefault();
      closeDialog();
      return;
    }
    if (isGuardrailsDialogOpen()) {
      if (typeof e.preventDefault === "function") e.preventDefault();
      closeGuardrailsDialog();
      return;
    }
    if (isVerdictDrawerOpen()) {
      if (typeof e.preventDefault === "function") e.preventDefault();
      var verdictDrawer = $("verdict-drawer");
      if (verdictDrawer) {
        verdictDrawer.hidden = true;
        verdictDrawer.replaceChildren();
      }
      return;
    }
    if (state.usdPopoverOpen) {
      if (typeof e.preventDefault === "function") e.preventDefault();
      setUsdPopoverOpen(false);
      var usdTrigger = $("kpi-monthly-usd");
      if (usdTrigger && typeof usdTrigger.focus === "function") usdTrigger.focus();
      return;
    }
    if (isVisiblePeekOpen()) {
      if (typeof e.preventDefault === "function") e.preventDefault();
      togglePeek({ id: state.peekId });
      return;
    }
    if (state.activeTab === "sessions") {
      var filterSearch = $("filter-search");
      var hasQuery = Boolean((filterSearch && filterSearch.value) || state.searchText);
      var searchFocused = Boolean(
        filterSearch && (
          (typeof document !== "undefined" && document.activeElement === filterSearch) ||
          e.target === filterSearch
        )
      );
      if (hasQuery || searchFocused) {
        if (typeof e.preventDefault === "function") e.preventDefault();
        if (hasQuery) {
          state.searchText = "";
          if (filterSearch) filterSearch.value = "";
          renderView();
        }
        if (filterSearch && typeof filterSearch.blur === "function") {
          filterSearch.blur();
        }
      }
    }
    return;
  }

  if (isEditableTarget(e.target)) return;

  if (e.key === "?") {
    if (isShortcutsDialogOpen()) {
      if (typeof e.preventDefault === "function") e.preventDefault();
      closeShortcutsDialog();
      return;
    }
    if (isModalDialogOpen()) return;
    if (typeof e.preventDefault === "function") e.preventDefault();
    openShortcutsDialog();
    return;
  }

  if (isModalDialogOpen()) return;
  if (state.activeTab !== "sessions") return;

  if (e.key === "/") {
    var searchEl = $("filter-search");
    if (searchEl) {
      if (typeof e.preventDefault === "function") e.preventDefault();
      if (typeof searchEl.focus === "function") searchEl.focus();
    }
    return;
  }

  var sessions = visibleSessions();
  if (sessions.length === 0) return;

  var idx = -1;
  for (var i = 0; i < sessions.length; i++) {
    if (sessions[i].id === state.focusedId) {
      idx = i;
      break;
    }
  }

  if (e.key === "j" || e.key === "k") {
    if (typeof e.preventDefault === "function") e.preventDefault();
    var nextIdx = e.key === "j"
      ? (idx === -1 ? 0 : Math.min(sessions.length - 1, idx + 1))
      : (idx === -1 ? sessions.length - 1 : Math.max(0, idx - 1));
    state.focusedId = sessions[nextIdx].id;
    syncFocusedCards();
    var cardNodes = findAllByClass($("cards"), "card", []);
    for (var c = 0; c < cardNodes.length; c++) {
      if (cardNodes[c]._sessionId === state.focusedId && typeof cardNodes[c].scrollIntoView === "function") {
        cardNodes[c].scrollIntoView({ block: "nearest" });
        break;
      }
    }
    return;
  }

  if (idx === -1) return;
  var focused = sessions[idx];

  if (e.key === "p") {
    if (typeof e.preventDefault === "function") e.preventDefault();
    togglePeek(focused);
    return;
  }

  if (e.key === "v") {
    if (typeof e.preventDefault === "function") e.preventDefault();
    state.viewedIds[focused.id] = true;
    markSessionViewed(focused);
    return;
  }

  if (e.key === "o") {
    if (typeof e.preventDefault === "function") e.preventDefault();
    var allCards = findAllByClass($("cards"), "card", []);
    var focusedCard = null;
    for (var k = 0; k < allCards.length; k++) {
      if (allCards[k]._sessionId === focused.id) {
        focusedCard = allCards[k];
        break;
      }
    }
    var replyInput = findByClass(focusedCard, "followup-input");
    if (replyInput && typeof replyInput.focus === "function") {
      replyInput.focus();
      return;
    }
    if (focused.delivery && focused.delivery.mr && /^https?:\\/\\//i.test(focused.delivery.mr)) {
      if (typeof window !== "undefined" && typeof window.open === "function") {
        window.open(focused.delivery.mr, "_blank", "noopener,noreferrer");
        return;
      }
    }
    if (focusedCard && typeof focusedCard.focus === "function") {
      focusedCard.focus();
    }
  }
}

function svgEl(tag, attrs, text) {
  var node = typeof document.createElementNS === "function"
    ? document.createElementNS("http://www.w3.org/2000/svg", tag)
    : document.createElement(tag);
  if (attrs && typeof node.setAttribute === "function") {
    Object.keys(attrs).forEach(function (k) {
      node.setAttribute(k, String(attrs[k]));
    });
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatDuration(seconds) {
  var s = Math.max(0, Math.floor(seconds));
  var d = Math.floor(s / 86400);
  var h = Math.floor((s % 86400) / 3600);
  var m = Math.floor((s % 3600) / 60);
  if (d > 0) return d + "d " + h + "h";
  return h > 0 ? h + "h " + m + "m" : m + "m " + (s % 60) + "s";
}

function formatRecency(lastActiveAt, nowMs) {
  if (typeof lastActiveAt !== "string" || lastActiveAt.trim() === "") return null;
  var ts = Date.parse(lastActiveAt);
  if (!isFinite(ts)) return null;
  var refMs = typeof nowMs === "number" && isFinite(nowMs) ? nowMs : Date.now();
  var diffSec = Math.max(0, Math.floor((refMs - ts) / 1000));
  if (diffSec < 60) return "active just now";
  var m = Math.floor(diffSec / 60);
  if (m < 60) return "active " + m + "m ago";
  var h = Math.floor(diffSec / 3600);
  if (h < 24) return "active " + h + "h ago";
  var d = Math.floor(diffSec / 86400);
  return "active " + d + "d ago";
}

function formatTokens(n) {
  return n.toLocaleString("en-US");
}

function formatExactTokens(n) {
  if (typeof n !== "number" || !isFinite(n) || n <= 0) return "0";
  return Math.round(n).toLocaleString("en-US");
}

function formatCompactTokens(n) {
  if (typeof n !== "number" || !isFinite(n) || n <= 0) return "0";
  var v = Math.round(n);
  if (v < 1000) return String(v);
  var tiers = [
    { divisor: 1000, suffix: "K" },
    { divisor: 1000000, suffix: "M" },
    { divisor: 1000000000, suffix: "B" }
  ];
  var idx = v >= 1000000000 ? 2 : (v >= 1000000 ? 1 : 0);
  while (true) {
    var tier = tiers[idx];
    if (v < tier.divisor * 10) {
      var rounded2 = Math.round(v / (tier.divisor / 100));
      if (rounded2 < 1000) return (rounded2 / 100).toFixed(2) + tier.suffix;
    }
    if (v < tier.divisor * 100) {
      var rounded1 = Math.round(v / (tier.divisor / 10));
      if (rounded1 < 1000) return (rounded1 / 10).toFixed(1) + tier.suffix;
    }
    var rounded0 = Math.round(v / tier.divisor);
    if (rounded0 >= 1000 && idx < tiers.length - 1) {
      idx += 1;
      continue;
    }
    return rounded0.toFixed(0) + tier.suffix;
  }
}

function setNodeTitle(node, text) {
  if (!node) return;
  node.title = text;
  if (typeof node.setAttribute === "function") {
    node.setAttribute("title", text);
  }
}

function renderUsdPopover() {
  var popover = $("monthly-usd-popover");
  if (!popover) return;
  var costSummary = state.snapshot && state.snapshot.costSummary ? state.snapshot.costSummary : null;
  var totalUsd = costSummary && typeof costSummary.monthlyUsd === "number" ? costSummary.monthlyUsd : 0;
  var headingText = "Monthly USD breakdown" + (costSummary && costSummary.month ? " (" + costSummary.month + ")" : "");

  var head = el("div", "usd-popover-head");
  head.appendChild(el("div", "usd-popover-title", headingText));
  head.appendChild(el("div", "usd-popover-total", formatUsd(totalUsd)));

  var rows = costSummary && Array.isArray(costSummary.byProvider) ? costSummary.byProvider : [];
  if (!costSummary || rows.length === 0) {
    var empty = el("div", "usd-popover-empty", "No monthly provider cost data recorded yet.");
    popover.replaceChildren(head, empty);
    return;
  }

  var list = el("div", "usd-popover-list");
  rows.forEach(function (p) {
    var row = el("div", "usd-popover-row");
    var top = el("div", "usd-popover-row-top");
    top.appendChild(el("span", "usd-popover-provider", String(p.provider || "unknown")));
    top.appendChild(el("span", "usd-popover-amount", formatUsd(p.monthlyUsd)));
    row.appendChild(top);

    var meta = el("div", "usd-popover-meta");
    var tokCount = typeof p.totalTokens === "number" && isFinite(p.totalTokens) ? p.totalTokens : 0;
    var tokSpan = el("span", "usd-popover-tokens", formatCompactTokens(tokCount) + " tokens");
    setNodeTitle(tokSpan, formatExactTokens(tokCount) + " tokens");
    meta.appendChild(tokSpan);

    var measured = typeof p.measuredSessions === "number" && isFinite(p.measuredSessions)
      ? Math.max(0, Math.floor(p.measuredSessions))
      : 0;
    var unmeasured = typeof p.unmeasuredSessions === "number" && isFinite(p.unmeasuredSessions)
      ? Math.max(0, Math.floor(p.unmeasuredSessions))
      : 0;
    meta.appendChild(el("span", "usd-popover-sessions", measured + " measured · " + unmeasured + " unmeasured"));
    row.appendChild(meta);

    if (p.pricingNote) {
      row.appendChild(el("div", "usd-popover-note", String(p.pricingNote)));
    }
    list.appendChild(row);
  });

  popover.replaceChildren(head, list);
}

function setUsdPopoverOpen(open) {
  state.usdPopoverOpen = Boolean(open);
  var popover = $("monthly-usd-popover");
  var trigger = $("kpi-monthly-usd");
  if (popover) {
    if (state.usdPopoverOpen) {
      renderUsdPopover();
      popover.hidden = false;
    } else {
      popover.hidden = true;
    }
  }
  if (trigger && typeof trigger.setAttribute === "function") {
    trigger.setAttribute("aria-expanded", state.usdPopoverOpen ? "true" : "false");
  }
}

function toggleUsdPopover() {
  setUsdPopoverOpen(!state.usdPopoverOpen);
}

function onDocumentClick(e) {
  if (!state.usdPopoverOpen) return;
  var target = e && e.target ? e.target : null;
  var popover = $("monthly-usd-popover");
  var trigger = $("kpi-monthly-usd");
  if (nodeContains(trigger, target) || nodeContains(popover, target)) return;
  setUsdPopoverOpen(false);
}

function formatUsd(n) {
  if (typeof n !== "number" || !isFinite(n)) return "$0.00";
  if (n > 0 && n < 0.01) return "$" + n.toFixed(4);
  return "$" + n.toFixed(2);
}

function tag(text, className, title) {
  var node = el("span", "tag" + (className ? " " + className : ""), text);
  if (title) node.title = title;
  return node;
}

function providerLabel(id) {
  var map = {
    "cursor-cloud": "Cursor Cloud",
    "cursor-ide": "Cursor IDE",
    "cursor-cli": "Cursor CLI",
    "claude-code": "Claude Code",
    "claude-desktop": "Claude Desktop",
    "codex-cli": "Codex CLI",
    "delivery": "Delivery workers"
  };
  return map[id] || id;
}

function extractBranch(activity) {
  if (!activity) return "";
  var match = /\\(branch ([^,)]+)/.exec(activity);
  return match && match[1] ? match[1].trim() : "";
}

function sessionGroupInfo(s, mode) {
  if (mode === "flat") {
    return { key: "flat:all", title: "All matching agents", badge: "" };
  }
  if (mode === "repo") {
    return s.repo
      ? { key: "repo:" + s.repo, title: s.repo, badge: "repo" }
      : { key: "repo:unassigned", title: "No repository detected", badge: "" };
  }
  if (mode === "provider") {
    return { key: "provider:" + s.provider, title: providerLabel(s.provider), badge: s.runtime };
  }
  if (mode === "status") {
    var labels = { active: "Active agents", idle: "Idle agents", finished: "Finished agents" };
    return { key: "status:" + s.status, title: labels[s.status] || s.status, badge: s.status };
  }
  if (s.delivery && s.delivery.runId) {
    return {
      key: "delivery:" + s.delivery.runId,
      title: "Delivery run " + s.delivery.runId,
      badge: s.repo || "run"
    };
  }
  if (s.provider === "claude-desktop") {
    return {
      key: "claude-desktop:" + (s.repo || "general"),
      title: s.repo ? "Claude Desktop (" + s.repo + ")" : "Claude Desktop",
      badge: "desktop"
    };
  }
  if (s.provider === "cursor-ide") {
    var rawId = s.id.indexOf("cursor-ide:") === 0 ? s.id.slice(11) : s.id;
    var batch = /^task-\\d+_tool_(.+)$/.exec(rawId);
    if (batch && batch[1]) {
      return {
        key: "ide-batch:" + batch[1],
        title: "Cursor IDE subagents " + batch[1].slice(0, 8),
        badge: s.repo || "ide"
      };
    }
    return {
      key: "ide:chats" + (s.repo ? ":" + s.repo : ""),
      title: s.repo ? "Cursor IDE (" + s.repo + ")" : "Cursor IDE chats",
      badge: "ide"
    };
  }
  if (s.provider === "cursor-cloud") {
    var branch = extractBranch(s.currentActivity);
    if (s.repo && branch) {
      return {
        key: "cloud:" + s.repo + ":" + branch,
        title: s.repo + " (" + branch + ")",
        badge: "cloud"
      };
    }
    if (s.repo) {
      return {
        key: "cloud:" + s.repo,
        title: s.repo,
        badge: "cloud"
      };
    }
    if (branch) {
      return {
        key: "cloud-branch:" + branch,
        title: "Cursor Cloud (" + branch + ")",
        badge: "cloud"
      };
    }
    return { key: "cloud:general", title: "Cursor Cloud", badge: "cloud" };
  }
  return {
    key: "provider:" + s.provider + (s.repo ? ":" + s.repo : ""),
    title: s.repo ? providerLabel(s.provider) + " (" + s.repo + ")" : providerLabel(s.provider),
    badge: s.runtime
  };
}

function visibleSessions() {
  var list = state.snapshot ? state.snapshot.sessions : [];
  var q = state.searchText.trim().toLowerCase();
  return list.filter(function (s) {
    if (state.statusFilter && s.status !== state.statusFilter) return false;
    if (state.repoFilter && (s.repo || "") !== state.repoFilter) return false;
    if (state.tokensOnly && !s.tokens.available) return false;
    if (state.killableOnly && !s.capabilities.canKill) return false;
    if (state.attentionFilter) {
      var att = effectiveAttention(s);
      if (!att || att.state !== state.attentionFilter) return false;
    }
    if (q) {
      var hay = [
        s.id,
        s.task,
        s.currentActivity,
        s.repo || "",
        s.provider,
        s.runtime,
        s.delivery ? s.delivery.runId + " " + s.delivery.key + " " + (s.delivery.mr || "") : ""
      ].join(" ").toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  });
}

function renderCollisions(report) {
  var radar = $("collision-radar");
  if (!radar) return;
  var collisions = report && Array.isArray(report.collisions) ? report.collisions : [];
  state.collisions = report;
  radar.replaceChildren();
  if (collisions.length === 0) {
    radar.hidden = true;
    return;
  }
  radar.hidden = false;
  var header = el("div", "collision-header");
  header.appendChild(el("span", "", "Collision Radar"));
  header.appendChild(tag(collisions.length + " overlapping file" + (collisions.length === 1 ? "" : "s"), "severity-high"));
  radar.appendChild(header);

  var list = el("div", "collision-list");
  collisions.forEach(function (c) {
    var item = el("div", "collision-item " + (c.severity === "high" ? "high" : "medium"));
    var top = el("div", "row");
    top.appendChild(tag(c.severity, c.severity === "high" ? "severity-high" : "severity-medium"));
    top.appendChild(tag(c.repo, "provider"));
    top.appendChild(el("span", "collision-path", c.path));
    item.appendChild(top);

    var who = el("div", "row");
    (c.sessions || []).forEach(function (s) {
      var label = s.provider + " / " + s.id + (s.branch ? " (" + s.branch + ")" : "") + (s.task ? " - " + s.task : "");
      who.appendChild(tag(label, "collision-session"));
    });
    item.appendChild(who);
    list.appendChild(item);
  });
  radar.appendChild(list);
}

var TIMELINE_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
var TIMELINE_TICK_COUNT = 5;

function timelinePad2(n) {
  return n < 10 ? "0" + n : String(n);
}

function formatTimelineTime(ms, includeDate) {
  if (typeof ms !== "number" || !isFinite(ms)) return "";
  var d = new Date(ms);
  var hm = timelinePad2(d.getHours()) + ":" + timelinePad2(d.getMinutes());
  if (!includeDate) return hm;
  return TIMELINE_MONTHS[d.getMonth()] + " " + d.getDate() + " " + hm;
}

function timelineStateClass(st) {
  if (st === "active") return "state-active";
  if (st === "idle") return "state-idle";
  if (st === "finished") return "state-finished";
  return "state-wait";
}

function timelineStateLabel(st) {
  if (st === "active") return "Active";
  if (st === "needs_input") return "Needs input";
  if (st === "finished_unviewed") return "Finished (unviewed)";
  if (st === "idle") return "Idle";
  if (st === "finished") return "Finished";
  return String(st || "Unknown");
}

function setNodeTitle(node, text) {
  var value = String(text || "");
  node.title = value;
  if (typeof node.setAttribute === "function") {
    node.setAttribute("title", value);
  }
}

function formatTimelineSegmentTooltip(iv) {
  var st = Date.parse(iv.start);
  var en = Date.parse(iv.end);
  var startLabel = isFinite(st) ? formatTimelineTime(st, true) : String(iv.start || "");
  var endLabel = isFinite(en) ? formatTimelineTime(en, true) : String(iv.end || "");
  var dur = formatDuration((iv.durationMs || 0) / 1000);
  return timelineStateLabel(iv.state) + ": " + startLabel + " - " + endLabel + " (" + dur + ")";
}

function renderTimelineAxis(winStart, winEnd, win) {
  var axisRow = el("div", "timeline-axis-row");
  axisRow.appendChild(el("div", "timeline-axis-spacer"));
  var axis = el("div", "timeline-axis");
  var span = winEnd - winStart;
  for (var i = 0; i < TIMELINE_TICK_COUNT; i++) {
    var ratio = i / (TIMELINE_TICK_COUNT - 1);
    var tickMs = winStart + span * ratio;
    var includeDate = win === "7d" || i === 0 || i === TIMELINE_TICK_COUNT - 1;
    var cls = "timeline-tick";
    if (i === 0) cls += " timeline-tick-start";
    else if (i === TIMELINE_TICK_COUNT - 1) cls += " timeline-tick-end";
    var tick = el("span", cls, formatTimelineTime(tickMs, includeDate));
    if (tick.style) {
      tick.style.left = (ratio * 100).toFixed(2) + "%";
    }
    setNodeTitle(tick, formatTimelineTime(tickMs, true));
    axis.appendChild(tick);
  }
  axisRow.appendChild(axis);
  return axisRow;
}

function renderTimeline(report) {
  state.timeline = report;
  var summary = $("timeline-summary");
  var rowsBox = $("timeline-rows");
  if (!summary || !rowsBox) return;
  summary.replaceChildren();
  rowsBox.replaceChildren();

  var waitMs = report && typeof report.totalHumanWaitMs === "number" ? report.totalHumanWaitMs : 0;
  var activeMs = report && typeof report.totalActiveMs === "number" ? report.totalActiveMs : 0;
  summary.appendChild(tag("Human wait: " + formatDuration(waitMs / 1000), "wait-pill timeline-wait-pill"));
  summary.appendChild(tag("Active: " + formatDuration(activeMs / 1000), "tokens"));
  if (report && report.longestWaitSession) {
    var lw = report.longestWaitSession;
    summary.appendChild(tag("Longest wait: " + lw.id + " (" + formatDuration(lw.waitMs / 1000) + ")", "wait-pill"));
  }

  var sessions = report && Array.isArray(report.sessions) ? report.sessions : [];
  if (sessions.length === 0) {
    rowsBox.appendChild(el("div", "empty", "No timeline activity in the selected window."));
    return;
  }

  var winStart = Date.parse(report.windowStart);
  var winEnd = Date.parse(report.windowEnd);
  var span = Math.max(1, winEnd - winStart);
  if (isFinite(winStart) && isFinite(winEnd) && winEnd > winStart) {
    rowsBox.appendChild(renderTimelineAxis(winStart, winEnd, report.window));
  }

  sessions.forEach(function (s) {
    var row = el("div", "timeline-row");
    var label = el("div", "timeline-label");
    var meta = el("div", "row");
    meta.appendChild(tag(s.provider, "provider"));
    meta.appendChild(tag(s.currentState, s.currentState === "active" ? "live" : ""));
    if (s.humanWaitMs > 0) {
      meta.appendChild(tag("wait " + formatDuration(s.humanWaitMs / 1000), "wait-pill"));
    }
    label.appendChild(meta);
    label.appendChild(el("div", "timeline-task", s.task || s.id));
    row.appendChild(label);

    var track = el("div", "timeline-track");
    (s.intervals || []).forEach(function (iv) {
      var st = Date.parse(iv.start);
      var en = Date.parse(iv.end);
      var leftPct = Math.max(0, Math.min(100, ((st - winStart) / span) * 100));
      var widthPct = Math.max(0.6, Math.min(100 - leftPct, ((en - st) / span) * 100));
      var bar = el("div", "timeline-bar " + timelineStateClass(iv.state));
      if (bar.style) {
        bar.style.left = leftPct.toFixed(2) + "%";
        bar.style.width = widthPct.toFixed(2) + "%";
      }
      setNodeTitle(bar, formatTimelineSegmentTooltip(iv));
      track.appendChild(bar);
    });
    row.appendChild(track);
    rowsBox.appendChild(row);
  });
}

function setView(view) {
  state.view = view;
  var cardsBtn = $("view-cards");
  var tlBtn = $("view-timeline");
  var cardsEl = $("cards");
  var tlEl = $("timeline-panel");
  if (cardsBtn) cardsBtn.className = "toggle-btn" + (view === "cards" ? " active" : "");
  if (tlBtn) tlBtn.className = "toggle-btn" + (view === "timeline" ? " active" : "");
  if (cardsEl) cardsEl.hidden = view !== "cards";
  if (tlEl) tlEl.hidden = view !== "timeline";
  if (view === "timeline") refreshTimeline();
}

function setTimelineWindow(win) {
  state.timelineWindow = win;
  var b24 = $("timeline-24h");
  var b7 = $("timeline-7d");
  if (b24) b24.className = "toggle-btn" + (win === "24h" ? " active" : "");
  if (b7) b7.className = "toggle-btn" + (win === "7d" ? " active" : "");
  refreshTimeline();
}

function fetchOptionalJson(url, opts) {
  return fetch(url, opts)
    .then(function (res) {
      if (!res || !res.ok) return null;
      return res.json();
    })
    .catch(function () { return null; });
}

function refreshTimeline() {
  var win = state.timelineWindow;
  var tlReqId = ++state.timelineReqId;
  if (state.timelineController) state.timelineController.abort();
  var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  state.timelineController = controller;
  var opts = controller ? { cache: "no-store", signal: controller.signal } : { cache: "no-store" };
  return fetchOptionalJson("/api/timeline?window=" + encodeURIComponent(win), opts)
    .then(function (data) {
      if (tlReqId !== state.timelineReqId) return;
      state.timelineController = null;
      if (data && data.window === state.timelineWindow) renderTimeline(data);
    });
}

function renderPeekDrawer(s) {
  var drawer = el("div", "peek-drawer");
  if (state.peekLoading) {
    drawer.appendChild(el("div", "peek-status", "Loading peek..."));
    return drawer;
  }
  if (state.peekError) {
    drawer.appendChild(el("div", "peek-status", "Peek failed: " + state.peekError));
    return drawer;
  }
  var data = state.peekData;
  if (!data || data.sessionId !== s.id) {
    drawer.appendChild(el("div", "peek-status", "No peek data."));
    return drawer;
  }
  if (data.pendingQuestion) {
    drawer.appendChild(el("div", "peek-question", "Needs input: " + data.pendingQuestion));
  }
  var meta = el("div", "peek-meta");
  if (data.branch) meta.appendChild(tag("branch: " + data.branch, "mono"));
  if (data.diffStat && data.diffStat.summary) meta.appendChild(tag("diff: " + data.diffStat.summary, "mono"));
  if (data.mrUrl) meta.appendChild(tag("MR/PR: " + data.mrUrl, "mono"));
  if (meta.children.length > 0) drawer.appendChild(meta);

  if (data.events && data.events.length > 0) {
    var list = el("ul", "peek-events");
    data.events.forEach(function (ev) {
      var item = el("li", "peek-event");
      item.appendChild(tag(ev.kind, "mono"));
      item.appendChild(el("span", "", " " + ev.text));
      list.appendChild(item);
    });
    drawer.appendChild(list);
  } else {
    drawer.appendChild(el("div", "peek-status", "No recent events."));
  }
  return drawer;
}

function togglePeek(s) {
  if (state.peekId === s.id) {
    state.peekId = null;
    state.peekData = null;
    state.peekError = null;
    state.peekLoading = false;
    state.peekReqId += 1;
    renderView();
    return;
  }
  var reqId = ++state.peekReqId;
  state.peekId = s.id;
  state.peekData = null;
  state.peekError = null;
  state.peekLoading = true;
  renderView();
  fetch("/api/sessions/" + encodeURIComponent(s.id) + "/peek", { cache: "no-store" })
    .then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) throw new Error(data && data.error ? data.error : "HTTP " + res.status);
        return data;
      });
    })
    .then(function (data) {
      if (reqId !== state.peekReqId || state.peekId !== s.id) return;
      state.peekData = data;
      state.peekLoading = false;
      renderView();
    })
    .catch(function (err) {
      if (reqId !== state.peekReqId || state.peekId !== s.id) return;
      state.peekError = err && err.message ? err.message : "unknown error";
      state.peekLoading = false;
      renderView();
    });
}

function openSession(s) {
  var banner = $("result-banner");
  postJson("/api/sessions/" + encodeURIComponent(s.id) + "/open", {})
    .then(function (data) {
      var prefix = data && data.ok ? "Opened " : "Open failed for ";
      banner.textContent = prefix + s.id + ": " + (data && data.message ? data.message : "done");
      banner.hidden = false;
    })
    .catch(function (err) {
      banner.textContent = "Open failed for " + s.id + ": " + (err && err.message ? err.message : "unknown error");
      banner.hidden = false;
    });
}

function serverFilterParts() {
  var parts = [];
  var provider = $("filter-provider").value;
  var runtime = $("filter-runtime").value;
  var runId = $("filter-runId").value.trim();
  if (provider) parts.push("provider=" + provider);
  if (runtime) parts.push("runtime=" + runtime);
  if (runId) parts.push("runId=" + runId);
  return parts;
}

function activeFilterSummary() {
  var parts = state.serverFilterSummary ? [state.serverFilterSummary] : [];
  if (state.statusFilter) parts.push("status=" + state.statusFilter);
  if (state.repoFilter) parts.push("repo=" + state.repoFilter);
  if (state.searchText.trim()) parts.push("search=" + state.searchText.trim());
  if (state.tokensOnly) parts.push("tokensOnly=true");
  if (state.killableOnly) parts.push("killableOnly=true");
  if (state.attentionFilter) parts.push("attention=" + state.attentionFilter);
  return "Filter: " + (parts.length ? parts.join(", ") : "none (all sessions)");
}

function renderNotices(providers, guardrails) {
  var box = $("notices");
  box.replaceChildren();
  providers.forEach(function (p) {
    if (p.mode === "available" && !p.message) return;
    if (p.mode === "absent" && !p.message) return;
    var notice = el("div", "notice" + (p.mode === "failed" ? " failed" : ""));
    notice.appendChild(el("b", "", p.provider));
    notice.appendChild(el("span", "", " " + p.mode + (p.message ? ": " + p.message : "")));
    box.appendChild(notice);
  });
  if (guardrails && guardrails.alerts && guardrails.alerts.length) {
    guardrails.alerts.forEach(function (alert) {
      var notice = el("div", "notice" + (alert.severity === "critical" ? " failed" : ""));
      notice.appendChild(el("b", "", "guardrail"));
      notice.appendChild(el("span", "", " " + alert.message));
      box.appendChild(notice);
    });
  }
}

function formatProviderTooltip(p) {
  var mode = p && p.mode === "available" ? "ok" : String((p && p.mode) || "unknown");
  var count = p && typeof p.sessionCount === "number" ? p.sessionCount : 0;
  var summary = p.provider + " — " + mode + " (" + count + (count === 1 ? " session" : " sessions") + ")";
  if (p && p.message) {
    summary += ": " + p.message;
  }
  return summary;
}

function setProviderFilter(provider) {
  var select = $("filter-provider");
  if (!select) return;
  var next = select.value === provider ? "" : provider;
  if (next) {
    var kids = select.children || [];
    var hasOpt = false;
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].value === next) {
        hasOpt = true;
        break;
      }
    }
    if (!hasOpt) {
      var opt = el("option", "", next);
      opt.value = next;
      select.appendChild(opt);
    }
  }
  select.value = next;
  onFilterChange();
}

function renderProviderStrip(providers) {
  var strip = $("provider-strip");
  if (!strip) return;
  strip.replaceChildren();
  var activeProvider = $("filter-provider").value;
  providers.forEach(function (p) {
    var selected = activeProvider === p.provider;
    var modeClass = (p.mode === "available" || p.mode === "degraded" || p.mode === "failed" || p.mode === "absent")
      ? p.mode
      : "absent";
    var btn = el("button", "provider-chip " + modeClass + (selected ? " active" : ""));
    btn.type = "button";
    if (typeof btn.setAttribute === "function") {
      btn.setAttribute("type", "button");
      btn.setAttribute("aria-pressed", selected ? "true" : "false");
    }
    setNodeTitle(btn, formatProviderTooltip(p));
    btn.appendChild(el("span", "p-dot"));
    btn.appendChild(el("span", "", p.provider));
    btn.appendChild(el("span", "p-count", String(p.sessionCount)));
    btn.addEventListener("click", function () {
      setProviderFilter(p.provider);
    });
    strip.appendChild(btn);
  });
}

function renderStatusCounts(allSessions) {
  var counts = { "": allSessions.length, active: 0, idle: 0, finished: 0 };
  allSessions.forEach(function (s) {
    if (counts[s.status] !== undefined) counts[s.status] += 1;
  });
  ["all", "active", "idle", "finished"].forEach(function (key) {
    var btn = $("status-" + key);
    if (!btn) return;
    var statusValue = key === "all" ? "" : key;
    btn.className = "seg-btn" + (state.statusFilter === statusValue ? " active" : "");
    var countNode = $("count-" + key);
    if (countNode) countNode.textContent = String(counts[statusValue]);
  });
}

function renderCard(s) {
  var att = effectiveAttention(s);
  var card = el("div", cardClassName(s));
  card.tabIndex = -1;
  card._sessionId = s.id;
  card.addEventListener("click", function () {
    state.focusedId = s.id;
    syncFocusedCards();
  });
  card.appendChild(el("div", "status-rail " + (att ? att.state : s.status)));

  var main = el("div", "card-main");
  var top = el("div", "card-top");
  top.appendChild(el("div", "task", s.task));
  if (att) {
    top.appendChild(
      tag(
        att.state === "needs_input" ? "Needs input" : "Unviewed",
        att.state === "needs_input" ? "needs-input" : "unviewed",
        att.reason
      )
    );
  }
  if (s.cost && s.cost.spinning) {
    top.appendChild(tag("SPINNING", "spinning", s.cost.spinningReason || "Spinning session detected"));
  }
  if (s.repo) top.appendChild(tag(s.repo, "repo", "Repository"));
  top.appendChild(tag(s.provider, "provider"));
  top.appendChild(tag(s.runtime, "mono"));
  top.appendChild(tag(s.status, s.status === "active" ? "live" : (s.status === "idle" ? "idle" : "")));
  main.appendChild(top);

  main.appendChild(el("div", "activity", s.currentActivity));

  if (s.delivery) {
    var sub = el("div", "card-sub");
    var d = s.delivery;
    var label = d.runId + " / " + d.key + (d.mr ? " " + d.mr : "");
    if (d.runTokens !== undefined) label += " (run " + formatTokens(d.runTokens) + ")";
    sub.appendChild(tag(label, "mono", ".delivery/ run / key"));
    main.appendChild(sub);
  }

  if (canReply(s)) {
    var replyRow = el("div", "followup-row");
    var input = el("input", "followup-input");
    input.type = "text";
    input.placeholder = "Send follow-up...";
    input.value = state.drafts[s.id] || "";
    input._followupSessionId = s.id;
    var send = el("button", "followup-send", "Send");
    send.type = "button";
    if (state.sending[s.id]) {
      input.disabled = true;
      send.disabled = true;
    }
    input.addEventListener("input", function () {
      state.drafts[s.id] = input.value;
    });
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        if (typeof e.preventDefault === "function") e.preventDefault();
        sendFollowup(s, input, send);
      }
    });
    send.addEventListener("click", function () {
      sendFollowup(s, input, send);
    });
    replyRow.appendChild(input);
    replyRow.appendChild(send);
    main.appendChild(replyRow);
  }

  card.appendChild(main);

  var right = el("div", "card-right");
  if (s.tokens.available) {
    right.appendChild(tag(formatTokens(s.tokens.totalTokens) + " tokens", "tokens"));
  } else {
    right.appendChild(tag("Unavailable", "unavailable", s.tokens.reason));
  }
  if (s.cost && typeof s.cost.estimatedUsd === "number") {
    right.appendChild(tag(formatUsd(s.cost.estimatedUsd), "cost", "Estimated USD (" + s.cost.pricingSource + ")"));
  }
  if (s.cost && typeof s.cost.tokensPerMinute === "number" && s.cost.tokensPerMinute > 0) {
    right.appendChild(tag(formatTokens(Math.round(s.cost.tokensPerMinute)) + " tok/min", "burn-rate", "Live burn rate"));
  }
  var durationText = formatDuration(s.durationSeconds);
  var snapshotRefMs = state.snapshot && state.snapshot.generatedAt
    ? Date.parse(state.snapshot.generatedAt)
    : NaN;
  var recencyText = formatRecency(
    s.lastActiveAt,
    isFinite(snapshotRefMs) ? snapshotRefMs : Date.now()
  );
  var durationEl = el("span", "duration", recencyText || durationText);
  if (recencyText) {
    setNodeTitle(
      durationEl,
      "Total duration since start: " + durationText + " (started " + s.startedAt + ", last active " + s.lastActiveAt + ")"
    );
  }
  right.appendChild(durationEl);

  if (att && att.state === "finished_unviewed") {
    var viewedBtn = el("button", "view-btn", "Mark viewed");
    viewedBtn.type = "button";
    viewedBtn.title = "Dismiss unviewed badge for this result";
    viewedBtn.addEventListener("click", function () { markSessionViewed(s); });
    right.appendChild(viewedBtn);
  }

  var peek = el("button", "peek-btn", state.peekId === s.id ? "Hide Peek" : "Peek");
  peek.type = "button";
  peek.addEventListener("click", function () { togglePeek(s); });
  right.appendChild(peek);

  var openBtn = el("button", "open-btn", "Open");
  openBtn.type = "button";
  openBtn.addEventListener("click", function () { openSession(s); });
  right.appendChild(openBtn);

  var kill = el("button", "kill-btn danger", "Kill");
  kill.type = "button";
  if (!s.capabilities.canKill) {
    kill.disabled = true;
    kill.title = s.capabilities.killReason || "This session cannot be killed";
  }
  kill.addEventListener("click", function () { confirmKillOne(s); });
  right.appendChild(kill);

  card.appendChild(right);
  if (state.peekId === s.id) {
    card.appendChild(renderPeekDrawer(s));
  }
  return card;
}

function buildGroups(sessions) {
  var order = [];
  var map = {};
  sessions.forEach(function (s) {
    var info = sessionGroupInfo(s, state.groupBy);
    if (!map[info.key]) {
      map[info.key] = {
        key: info.key,
        title: info.title,
        badge: info.badge,
        sessions: [],
        activeCount: 0,
        needsInputCount: 0,
        unviewedCount: 0,
        tokens: 0
      };
      order.push(map[info.key]);
    }
    var g = map[info.key];
    g.sessions.push(s);
    if (s.status === "active") g.activeCount += 1;
    var att = effectiveAttention(s);
    if (att && att.state === "needs_input") g.needsInputCount += 1;
    if (att && att.state === "finished_unviewed") g.unviewedCount += 1;
    if (s.tokens.available) g.tokens += s.tokens.totalTokens;
  });
  return order;
}

function renderGroup(group) {
  var isCollapsed = !!state.collapsed[group.key];
  var section = el("section", "group" + (isCollapsed ? " collapsed" : ""));

  var header = el("button", "group-header");
  header.type = "button";
  var caret = el("span", "group-caret", isCollapsed ? ">" : "v");
  header.appendChild(caret);
  header.appendChild(el("span", "group-title", group.title));
  if (group.badge) header.appendChild(tag(group.badge, "mono"));

  var meta = el("span", "group-meta");
  if (group.needsInputCount > 0) {
    meta.appendChild(tag(group.needsInputCount + " needs input", "needs-input"));
  }
  if (group.unviewedCount > 0) {
    meta.appendChild(tag(group.unviewedCount + " unviewed", "unviewed"));
  }
  if (group.activeCount > 0) {
    meta.appendChild(tag(group.activeCount + " active", "live"));
  }
  if (group.tokens > 0) {
    meta.appendChild(tag(formatTokens(group.tokens) + " tokens", "tokens"));
  }
  meta.appendChild(tag(group.sessions.length + (group.sessions.length === 1 ? " agent" : " agents"), "mono"));
  header.appendChild(meta);

  header.addEventListener("click", function () {
    state.collapsed[group.key] = !state.collapsed[group.key];
    renderView();
  });
  section.appendChild(header);

  var rows = el("div", "group-rows");
  group.sessions.forEach(function (s) { rows.appendChild(renderCard(s)); });
  section.appendChild(rows);
  return section;
}

function closeDialog() {
  var dialog = $("confirm-dialog");
  state.dialogOpen = false;
  dialog.hidden = true;
  dialog.replaceChildren();
}

function openDialog(title, lines, targetIds, confirmLabel, onConfirm) {
  var dialog = $("confirm-dialog");
  state.dialogOpen = true;
  var box = el("div", "dialog");
  box.appendChild(el("h2", "", title));
  lines.forEach(function (line) { box.appendChild(el("div", "", line)); });
  if (targetIds.length) {
    var list = el("ul");
    targetIds.forEach(function (id) { list.appendChild(el("li", "target-id", id)); });
    box.appendChild(list);
  }
  var buttons = el("div", "buttons");
  var no = el("button", "confirm-no", "Cancel");
  no.type = "button";
  no.addEventListener("click", closeDialog);
  var yes = el("button", "confirm-yes danger", confirmLabel);
  yes.type = "button";
  yes.addEventListener("click", function () {
    closeDialog();
    onConfirm();
  });
  buttons.appendChild(no);
  buttons.appendChild(yes);
  box.appendChild(buttons);
  dialog.replaceChildren(box);
  dialog.hidden = false;
}

function showBanner(text) {
  var banner = $("result-banner");
  if (!banner) return;
  banner.textContent = text;
  banner.hidden = false;
}

function showResult(counts, details) {
  var text = "Stopped: " + counts.stopped + " | Skipped: " + counts.skipped + " | Failed: " + counts.failed;
  details.forEach(function (line) { text += "\\n" + line; });
  showBanner(text);
}

function postJson(url, body) {
  var headers = {
    "Content-Type": "application/json",
    "X-Delivery-CSRF": CSRF_TOKEN
  };
  return fetch(url, {
    method: "POST",
    headers: headers,
    body: JSON.stringify(body)
  }).then(function (res) {
    return res.json().catch(function () { return null; }).then(function (data) {
      if (!res.ok) {
        var msg = data && data.error ? data.error : "HTTP " + res.status;
        if (res.status === 403 && !/reload/i.test(msg)) {
          msg += " — reload the page to refresh the session CSRF token if the monitor server restarted";
        }
        throw new Error(msg);
      }
      return data;
    });
  });
}

function reportOutcome(promise) {
  return promise.then(function (data) {
    var results = data.results || [data];
    var counts = data.results
      ? { stopped: data.stopped, skipped: data.skipped, failed: data.failed }
      : { stopped: data.status === "stopped" ? 1 : 0, skipped: data.status === "skipped" ? 1 : 0, failed: data.status === "failed" ? 1 : 0 };
    var details = results
      .filter(function (r) { return r.status && (r.status !== "stopped" || (r.category && r.category !== "session")); })
      .map(function (r) { return r.id + " " + r.status + ": " + r.message; });
    showResult(counts, details);
  }).catch(function (err) {
    showResult({ stopped: 0, skipped: 0, failed: 1 }, ["request failed: " + err.message]);
  }).then(refresh);
}

function confirmKillOne(s) {
  openDialog(
    "Stop this agent?",
    ["Session: " + s.id, "Task: " + s.task],
    [],
    "Kill",
    function () {
      reportOutcome(postJson("/api/sessions/" + encodeURIComponent(s.id) + "/kill", {}));
    }
  );
}

function killTargets() {
  var sessions = visibleSessions();
  return {
    ids: sessions.filter(function (s) { return s.capabilities.canKill; }).map(function (s) { return s.id; }),
    readOnly: sessions.filter(function (s) { return !s.capabilities.canKill; }).length
  };
}

function confirmKillAll() {
  var targets = killTargets();
  if (targets.ids.length === 0) return;
  var ids = targets.ids.slice();
  openDialog(
    "Kill " + ids.length + " session" + (ids.length === 1 ? "" : "s") + "?",
    [activeFilterSummary(), targets.readOnly + " read-only session(s) will be skipped", "Only these exact sessions will be stopped:"],
    ids,
    "Kill All",
    function () {
      reportOutcome(postJson("/api/sessions/kill-all", { targetIds: ids }));
    }
  );
}

function confirmEmergencyStop() {
  var dialog = $("confirm-dialog");
  var box = el("div", "dialog");
  box.appendChild(el("h2", "", "Emergency Stop"));
  box.appendChild(el("div", "activity", "Choose which layers to stop immediately. Targets apply globally across all repos and providers."));

  var allKillable = state.snapshot
    ? state.snapshot.sessions.filter(function (s) { return s.capabilities.canKill; }).length
    : 0;

  var checks = {};
  var defs = [
    {
      key: "sessions",
      checked: true,
      warn: false,
      title: "Killable agent sessions (" + allKillable + " currently detected)",
      desc: "Stops all CLI sessions (claude-code, cursor-cli, codex-cli), live Cursor Cloud agents, and sandboxed delivery workers."
    },
    {
      key: "workers",
      checked: true,
      warn: false,
      title: "Workspace & desktop agent workers",
      desc: "Kills cursor-agent-worker helpers and active Claude Desktop child claude runners while keeping the desktop apps open."
    },
    {
      key: "claudeDesktop",
      checked: false,
      warn: true,
      title: "Quit Claude Desktop (Claude.app)",
      desc: "Shuts down the Claude Desktop app and all open local/Cowork tabs."
    },
    {
      key: "cursorIde",
      checked: false,
      warn: true,
      title: "Quit Cursor IDE (Cursor.app)",
      desc: "Nuclear option: shuts down Cursor IDE and closes all open Cursor windows and agent chats."
    },
    {
      key: "force",
      checked: false,
      warn: false,
      title: "Force kill (SIGKILL immediately)",
      desc: "Skip graceful SIGTERM shutdown wait for local workers and desktop apps."
    }
  ];

  var yes = el("button", "estop", "Execute Emergency Stop");
  yes.type = "button";
  function syncConfirmState() {
    var anyTarget = Boolean(
      (checks.sessions && checks.sessions.checked) ||
      (checks.workers && checks.workers.checked) ||
      (checks.claudeDesktop && checks.claudeDesktop.checked) ||
      (checks.cursorIde && checks.cursorIde.checked)
    );
    yes.disabled = !anyTarget;
  }

  var presets = el("div", "estop-presets");
  var presetSafe = el("button", "ghost", "Preset: Agents + Workers");
  presetSafe.type = "button";
  presetSafe.addEventListener("click", function () {
    checks.sessions.checked = true;
    checks.workers.checked = true;
    checks.claudeDesktop.checked = false;
    checks.cursorIde.checked = false;
    syncConfirmState();
  });
  var presetNuclear = el("button", "danger", "Preset: Nuclear (Everything)");
  presetNuclear.type = "button";
  presetNuclear.addEventListener("click", function () {
    checks.sessions.checked = true;
    checks.workers.checked = true;
    checks.claudeDesktop.checked = true;
    checks.cursorIde.checked = true;
    syncConfirmState();
  });
  presets.appendChild(presetSafe);
  presets.appendChild(presetNuclear);
  box.appendChild(presets);

  var list = el("div", "estop-list");
  defs.forEach(function (def) {
    var row = el("label", "estop-option" + (def.warn ? " warn" : ""));
    var input = el("input");
    input.type = "checkbox";
    input.checked = def.checked;
    input.value = def.key;
    input.addEventListener("change", syncConfirmState);
    checks[def.key] = input;
    var body = el("div", "estop-option-body");
    body.appendChild(el("div", "estop-option-title", def.title));
    body.appendChild(el("div", "estop-option-desc", def.desc));
    row.appendChild(input);
    row.appendChild(body);
    list.appendChild(row);
  });
  box.appendChild(list);

  var buttons = el("div", "buttons");
  var no = el("button", "", "Cancel");
  no.type = "button";
  no.addEventListener("click", function () { dialog.hidden = true; });
  yes.addEventListener("click", function () {
    dialog.hidden = true;
    reportOutcome(postJson("/api/emergency-stop", {
      sessions: Boolean(checks.sessions.checked),
      workers: Boolean(checks.workers.checked),
      claudeDesktop: Boolean(checks.claudeDesktop.checked),
      cursorIde: Boolean(checks.cursorIde.checked),
      force: Boolean(checks.force.checked)
    }));
  });
  buttons.appendChild(no);
  buttons.appendChild(yes);
  box.appendChild(buttons);
  dialog.replaceChildren(box);
  syncConfirmState();
  dialog.hidden = false;
}

function closeGuardrailsDialog() {
  var dialog = $("guardrails-dialog");
  dialog.hidden = true;
  dialog.replaceChildren();
}

function checkboxField(labelText, className, checked) {
  var row = el("label", "field");
  row.appendChild(el("span", "", labelText));
  var input = el("input", className);
  input.type = "checkbox";
  input.checked = !!checked;
  row.appendChild(input);
  return { row: row, input: input };
}

function numberField(labelText, className, value, opts) {
  var group = el("div", "gr-field-group");
  var row = el("label", "field");
  row.appendChild(el("span", "", labelText));
  var control = el("span", "gr-field-control");
  control.style.display = "inline-flex";
  control.style.alignItems = "center";
  control.style.gap = "6px";
  var input = el("input", className);
  input.type = "number";
  input.value = String(value);
  control.appendChild(input);
  if (opts && opts.unit) {
    control.appendChild(el("span", "tag mono gr-unit", opts.unit));
  }
  row.appendChild(control);
  group.appendChild(row);
  if (opts && opts.helper) {
    var helper = el("div", "activity gr-helper", opts.helper);
    helper.style.marginTop = "2px";
    group.appendChild(helper);
  }
  return { row: group, input: input };
}

function parseFiniteGuardrailNumber(raw) {
  if (raw === null || raw === undefined) return null;
  var text = String(raw).trim();
  if (!text) return null;
  var n = Number(text);
  return isFinite(n) ? n : null;
}

function computeGuardrailsPreview(enabled, rawUsd, rawCap, snapshot) {
  if (!enabled || !snapshot) return [];
  var warnings = [];
  var liveMonthlyUsd = snapshot.costSummary && typeof snapshot.costSummary.monthlyUsd === "number" && isFinite(snapshot.costSummary.monthlyUsd)
    ? snapshot.costSummary.monthlyUsd
    : null;
  var enteredUsd = parseFiniteGuardrailNumber(rawUsd);
  if (liveMonthlyUsd !== null && enteredUsd !== null && enteredUsd > 0 && liveMonthlyUsd >= enteredUsd) {
    warnings.push(
      "Monthly USD threshold ($" + enteredUsd.toFixed(2) + " USD/month) would trigger immediately against current live monthly spend ($" + liveMonthlyUsd.toFixed(2) + ")."
    );
  }
  var liveActive = Array.isArray(snapshot.sessions)
    ? snapshot.sessions.filter(function (s) { return s && s.status === "active"; }).length
    : null;
  var enteredCap = parseFiniteGuardrailNumber(rawCap);
  if (liveActive !== null && enteredCap !== null && enteredCap > 0 && liveActive > enteredCap) {
    warnings.push(
      "Max active sessions cap (" + enteredCap + " sessions) would trigger immediately against current live active sessions (" + liveActive + ")."
    );
  }
  return warnings;
}

function renderGuardrailsDialog(cfg) {
  var dialog = $("guardrails-dialog");
  var box = el("div", "dialog");
  box.appendChild(el("h2", "", "Guardrails Configuration"));

  var enabledF = checkboxField("Enable guardrails", "gr-enabled", cfg.enabled);
  var stalledF = numberField("Max stalled minutes", "gr-max-stalled", cfg.maxStalledMinutes, {
    unit: "minutes",
    helper: "Alerts when an active session shows no progress for this many minutes (1-1440)."
  });
  var autoStopF = checkboxField("Auto-stop spinning (canKill only)", "gr-auto-stop", cfg.autoStopSpinning);
  var usdF = numberField("Monthly USD alert threshold", "gr-usd-threshold", cfg.monthlyUsdAlertThreshold, {
    unit: "USD/month",
    helper: "Alerts when live monthly USD spend reaches this amount (0 disables)."
  });
  var capF = numberField("Max active sessions cap", "gr-max-active", cfg.maxActiveCap, {
    unit: "sessions",
    helper: "Alerts when active sessions exceed this cap (1-500)."
  });

  box.appendChild(enabledF.row);
  box.appendChild(stalledF.row);
  box.appendChild(autoStopF.row);
  box.appendChild(usdF.row);
  box.appendChild(capF.row);

  var previewNode = el("div", "notice gr-preview-warning", "");
  previewNode.setAttribute("role", "status");
  previewNode.hidden = true;
  function updatePreview() {
    var warnings = computeGuardrailsPreview(
      !!enabledF.input.checked,
      usdF.input.value,
      capF.input.value,
      state.snapshot
    );
    if (warnings.length === 0) {
      previewNode.textContent = "";
      previewNode.hidden = true;
    } else {
      previewNode.textContent = "Preview warning: " + warnings.join(" ");
      previewNode.hidden = false;
    }
  }
  enabledF.input.addEventListener("change", updatePreview);
  enabledF.input.addEventListener("input", updatePreview);
  usdF.input.addEventListener("input", updatePreview);
  usdF.input.addEventListener("change", updatePreview);
  capF.input.addEventListener("input", updatePreview);
  capF.input.addEventListener("change", updatePreview);
  updatePreview();
  box.appendChild(previewNode);

  var errNode = el("div", "error gr-error", "");
  if (cfg && cfg.configError) {
    errNode.textContent = "Config error (loaded defaults): " + cfg.configError;
    errNode.hidden = false;
  } else {
    errNode.hidden = true;
  }
  box.appendChild(errNode);

  var buttons = el("div", "buttons");
  var cancel = el("button", "gr-cancel", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", closeGuardrailsDialog);
  var save = el("button", "gr-save", "Save");
  save.type = "button";
  save.addEventListener("click", function () {
    errNode.hidden = true;
    var payload = {
      enabled: !!enabledF.input.checked,
      maxStalledMinutes: Number(stalledF.input.value),
      autoStopSpinning: !!autoStopF.input.checked,
      monthlyUsdAlertThreshold: Number(usdF.input.value),
      maxActiveCap: Number(capF.input.value)
    };
    postJson("/api/guardrails", payload).then(function () {
      closeGuardrailsDialog();
      var banner = $("result-banner");
      banner.textContent = "Guardrails saved";
      banner.hidden = false;
      refresh();
    }).catch(function (err) {
      errNode.textContent = err.message;
      errNode.hidden = false;
    });
  });
  buttons.appendChild(cancel);
  buttons.appendChild(save);
  box.appendChild(buttons);
  dialog.replaceChildren(box);
  dialog.hidden = false;
}

function openGuardrailsDialog() {
  fetch("/api/guardrails", { cache: "no-store" })
    .then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    })
    .then(renderGuardrailsDialog)
    .catch(function (err) {
      var banner = $("result-banner");
      banner.textContent = "Failed to load guardrails: " + err.message;
      banner.hidden = false;
    });
}

function openVerdictDrawer(runId, ticket) {
  var drawer = $("verdict-drawer");
  if (!drawer) return;
  drawer.replaceChildren();

  var head = el("div", "run-head");
  head.appendChild(el("h2", "", "Read-only inspector: " + runId + " / " + ticket.key));
  if (ticket.change) head.appendChild(tag(ticket.change, "mono"));
  var closeBtn = el("button", "ghost", "Close");
  closeBtn.type = "button";
  closeBtn.addEventListener("click", function () {
    drawer.hidden = true;
    drawer.replaceChildren();
  });
  head.appendChild(closeBtn);
  drawer.appendChild(head);

  if (ticket.holdoutVerdict) {
    var v = ticket.holdoutVerdict;
    drawer.appendChild(el("div", "activity", "Holdout verdict (" + v.satisfied + ")"));
    drawer.appendChild(el("pre", "", v.summary));
    if (v.findings && v.findings.length > 0) {
      var list = el("ul");
      v.findings.forEach(function (f) { list.appendChild(el("li", "", f)); });
      drawer.appendChild(list);
    }
  }
  if (ticket.diffExcerpt) {
    var diffLabel = "Scrubbed diff excerpt (" + ticket.diffExcerpt.totalChars + " bytes" + (ticket.diffExcerpt.truncated ? ", truncated" : "") + ")";
    drawer.appendChild(el("div", "activity", diffLabel));
    drawer.appendChild(el("pre", "", ticket.diffExcerpt.text));
  }
  drawer.hidden = false;
}

function buildDagSvg(tickets) {
  var cols = {};
  var maxWave = 0;
  tickets.forEach(function (t) {
    var w = t.wave || 0;
    if (w > maxWave) maxWave = w;
    if (!cols[w]) cols[w] = [];
    cols[w].push(t);
  });
  var maxRows = 1;
  Object.keys(cols).forEach(function (w) {
    if (cols[w].length > maxRows) maxRows = cols[w].length;
  });
  var nodeW = 160;
  var nodeH = 44;
  var colGap = 56;
  var rowGap = 18;
  var pad = 14;
  var width = pad * 2 + (maxWave + 1) * nodeW + maxWave * colGap;
  var height = pad * 2 + maxRows * nodeH + Math.max(0, maxRows - 1) * rowGap;

  var svg = svgEl("svg", {
    width: width,
    height: height,
    viewBox: "0 0 " + width + " " + height,
    role: "img",
    "aria-label": "Ticket dependency graph"
  });

  var pos = {};
  for (var w = 0; w <= maxWave; w++) {
    var items = cols[w] || [];
    items.forEach(function (t, rowIdx) {
      pos[t.key] = {
        x: pad + w * (nodeW + colGap),
        y: pad + rowIdx * (nodeH + rowGap)
      };
    });
  }

  tickets.forEach(function (t) {
    var to = pos[t.key];
    if (!to || !t.blockedBy) return;
    t.blockedBy.forEach(function (dep) {
      var from = pos[dep];
      if (!from) return;
      svg.appendChild(svgEl("line", {
        x1: from.x + nodeW,
        y1: from.y + nodeH / 2,
        x2: to.x,
        y2: to.y + nodeH / 2,
        stroke: "var(--dag-edge)",
        "stroke-width": 1.5
      }));
    });
  });

  tickets.forEach(function (t) {
    var p = pos[t.key];
    if (!p) return;
    var fill = "var(--dag-node-bg)";
    var stroke = "var(--dag-node-border)";
    if (/\\[paused:/i.test(t.status)) { fill = "var(--signal-stop-bg)"; stroke = "var(--signal-stop)"; }
    else if (/\\[(?:waiting|stopped):/i.test(t.status)) { fill = "var(--attention-bg)"; stroke = "var(--attention-rail)"; }
    else if (/\\[(?:merged|verified|done)/i.test(t.status)) { fill = "var(--signal-live-bg)"; stroke = "var(--signal-live)"; }

    svg.appendChild(svgEl("rect", {
      x: p.x,
      y: p.y,
      width: nodeW,
      height: nodeH,
      rx: 6,
      fill: fill,
      stroke: stroke,
      "stroke-width": 1.5
    }));
    svg.appendChild(svgEl("text", {
      x: p.x + 8,
      y: p.y + 18,
      "font-size": 12,
      "font-weight": 600,
      fill: "var(--ink)"
    }, t.key));
    svg.appendChild(svgEl("text", {
      x: p.x + 8,
      y: p.y + 34,
      "font-size": 10.5,
      fill: "var(--slate)"
    }, (t.stage || "-") + " · " + (t.status || "-")));
  });

  return svg;
}

function forgeKindFromHost(hostname) {
  var host = String(hostname || "").toLowerCase();
  if (/^gitlab(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(host)) return "gitlab";
  if (/^github(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(host)) return "github";
  return null;
}

function parseValidatedForgeUrl(raw) {
  if (typeof raw !== "string") return null;
  var trimmed = raw.trim();
  if (!trimmed) return null;
  if (/[\\s\\x00-\\x1f\\x7f]/.test(trimmed)) return null;
  if (
    trimmed.indexOf("?") !== -1 ||
    trimmed.indexOf("#") !== -1 ||
    trimmed.indexOf("\\\\") !== -1 ||
    trimmed.indexOf("@") !== -1
  ) {
    return null;
  }
  var parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  var kind = forgeKindFromHost(parsed.hostname);
  if (!kind) return null;
  var rawMatch = /^https:\\/\\/([^/]+)(\\/.*)?$/i.exec(trimmed);
  if (!rawMatch) return null;
  var rawPath = rawMatch[2] || "";
  if (rawPath.indexOf("//") !== -1) return null;
  var stripped = rawPath.replace(/\\/+$/, "");
  var segments = stripped ? stripped.slice(1).split("/") : [];
  for (var i = 0; i < segments.length; i++) {
    var seg = segments[i];
    if (!seg || seg === "." || seg === ".." || !/^[A-Za-z0-9._-]+$/.test(seg)) {
      return null;
    }
  }
  return { kind: kind, origin: parsed.origin, segments: segments };
}

function resolveMrHttpsUrl(targetRepo, mrRef) {
  if (mrRef === null || mrRef === undefined) return null;
  var rawMr = String(mrRef).trim();
  if (!rawMr) return null;

  if (rawMr.indexOf(":") !== -1) {
    if (!/^https:\\/\\//i.test(rawMr)) return null;
    var direct = parseValidatedForgeUrl(rawMr);
    if (!direct) return null;
    var dSegs = direct.segments;
    if (direct.kind === "gitlab") {
      if (dSegs.length < 5) return null;
      if (dSegs[dSegs.length - 3] !== "-" || dSegs[dSegs.length - 2] !== "merge_requests") return null;
      if (!/^[1-9]\\d*$/.test(dSegs[dSegs.length - 1])) return null;
      for (var g = 0; g < dSegs.length - 3; g++) {
        if (dSegs[g] === "-") return null;
      }
      return direct.origin + "/" + dSegs.join("/");
    }
    if (direct.kind === "github") {
      if (dSegs.length !== 4 || dSegs[2] !== "pull" || !/^[1-9]\\d*$/.test(dSegs[3])) return null;
      return direct.origin + "/" + dSegs.join("/");
    }
    return null;
  }

  var numMatch = /^(?:PR\\s*#|[!#])?([1-9]\\d*)$/i.exec(rawMr);
  if (!numMatch || !numMatch[1]) return null;
  var mrNum = numMatch[1];

  var repo = parseValidatedForgeUrl(targetRepo);
  if (!repo || repo.segments.length < 2) return null;
  var repoSegs = repo.segments.slice();
  var lastIdx = repoSegs.length - 1;
  var lastSeg = repoSegs[lastIdx];
  if (/\\.git$/i.test(lastSeg)) {
    var trimmedLast = lastSeg.slice(0, -4);
    if (!trimmedLast || trimmedLast === "." || trimmedLast === "..") return null;
    repoSegs[lastIdx] = trimmedLast;
  }

  if (repo.kind === "gitlab") {
    for (var r = 0; r < repoSegs.length; r++) {
      if (repoSegs[r] === "-") return null;
    }
    return repo.origin + "/" + repoSegs.join("/") + "/-/merge_requests/" + mrNum;
  }
  if (repo.kind === "github") {
    if (repoSegs.length !== 2) return null;
    return repo.origin + "/" + repoSegs.join("/") + "/pull/" + mrNum;
  }
  return null;
}

function formatMrLabel(mrRef, targetRepo) {
  var rawMr = String(mrRef || "").trim();
  if (/^\\d+$/.test(rawMr)) {
    var parsedRepo = parseValidatedForgeUrl(targetRepo);
    return (parsedRepo && parsedRepo.kind === "github" ? "#" : "!") + rawMr;
  }
  return rawMr;
}

function renderMrBadge(mrRef, targetRepo) {
  var label = formatMrLabel(mrRef, targetRepo);
  var href = resolveMrHttpsUrl(targetRepo, mrRef);
  if (href) {
    var link = el("a", "tag mono mr-link", label);
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    if (typeof link.setAttribute === "function") {
      link.setAttribute("href", href);
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    }
    return link;
  }
  return tag(label, "mono");
}

function groupTicketsByWave(run) {
  var tickets = Array.isArray(run.tickets) ? run.tickets : [];
  var waves = Array.isArray(run.waves) ? run.waves : [];
  var placed = {};
  var indexByKey = {};
  tickets.forEach(function (t, idx) {
    if (t && t.key && indexByKey[t.key] === undefined) {
      indexByKey[t.key] = idx;
    }
  });

  var groups = [];
  if (waves.length > 0) {
    waves.forEach(function (w) {
      var list = [];
      var keys = Array.isArray(w.keys) ? w.keys : [];
      keys.forEach(function (k) {
        var idx = indexByKey[k];
        if (idx !== undefined && !placed[idx]) {
          placed[idx] = true;
          list.push(tickets[idx]);
        }
      });
      tickets.forEach(function (t, idx) {
        if (!placed[idx] && typeof t.wave === "number" && isFinite(t.wave) && t.wave === w.wave) {
          placed[idx] = true;
          list.push(t);
        }
      });
      if (list.length > 0 || keys.length > 0) {
        groups.push({
          label: "Wave " + w.wave,
          status: w.status || null,
          tickets: list
        });
      }
    });
  }

  var extraByWave = {};
  var extraWaveNums = [];
  var ungrouped = [];
  tickets.forEach(function (t, idx) {
    if (placed[idx]) return;
    placed[idx] = true;
    if (typeof t.wave === "number" && isFinite(t.wave)) {
      if (!extraByWave[t.wave]) {
        extraByWave[t.wave] = [];
        extraWaveNums.push(t.wave);
      }
      extraByWave[t.wave].push(t);
    } else {
      ungrouped.push(t);
    }
  });

  extraWaveNums.sort(function (a, b) { return a - b; });
  extraWaveNums.forEach(function (num) {
    groups.push({
      label: "Wave " + num,
      status: null,
      tickets: extraByWave[num]
    });
  });

  if (ungrouped.length > 0) {
    groups.push({
      label: "Other tickets",
      status: null,
      tickets: ungrouped
    });
  }

  return groups;
}

function renderRunCard(run) {
  var card = el("article", "run-card");
  var head = el("div", "run-head");
  head.appendChild(el("h2", "", run.runId + (run.title && run.title !== run.runId ? " — " + run.title : "")));
  head.appendChild(tag("gen " + run.generation, "mono"));
  if (run.level) head.appendChild(tag("level " + run.level, "mono"));
  if (run.continuousDelivery) head.appendChild(tag("continuous-delivery", "mono"));
  head.appendChild(tag(
    run.status,
    run.status === "paused" ? "stop" : (run.status === "waiting" ? "needs-input" : (run.status === "completed" ? "live" : ""))
  ));
  card.appendChild(head);

  if (run.budget) {
    var b = run.budget;
    var box = el("div", "budget-box");
    var meta = el("div", "budget-meta");
    meta.appendChild(el("span", "", "Spend: " + b.spent + " / " + b.ceiling + " " + b.unit + " (" + b.percent + "%)"));
    meta.appendChild(el("span", "", "source: " + b.source + (b.paused ? " · PAUSED (" + (b.pauseKind || "budget") + ")" : "")));
    box.appendChild(meta);
    var track = el("div", "budget-track");
    var fill = el("div", "budget-fill" + (b.percent >= 100 || b.paused ? " over" : (b.percent >= b.softFraction * 100 ? " warn" : "")));
    if (fill.style) fill.style.width = Math.min(100, Math.max(0, b.percent)) + "%";
    track.appendChild(fill);
    box.appendChild(track);
    card.appendChild(box);
  }

  if (run.tickets && run.tickets.length > 0) {
    var dagWrap = el("div", "dag-wrap");
    dagWrap.appendChild(buildDagSvg(run.tickets));
    card.appendChild(dagWrap);
  }

  var waveGroups = groupTicketsByWave(run);
  if (waveGroups.length > 0) {
    var groupsWrap = el("div", "wave-groups");
    waveGroups.forEach(function (group) {
      var section = el("section", "wave-section");
      var wHead = el("div", "wave-head");
      wHead.appendChild(el("h3", "", group.label));
      wHead.appendChild(tag(group.tickets.length + (group.tickets.length === 1 ? " ticket" : " tickets"), "mono"));
      if (group.status) {
        wHead.appendChild(tag(
          group.status,
          group.status === "paused" ? "stop" : (group.status === "waiting" ? "needs-input" : (group.status === "done" ? "live" : "mono"))
        ));
      }
      section.appendChild(wHead);

      if (group.tickets.length > 0) {
        var grid = el("div", "wave-ticket-grid");
        group.tickets.forEach(function (t) {
          var tCard = el("div", "wave-ticket-card");
          var tTop = el("div", "wave-ticket-top");
          tTop.appendChild(tag(t.key, "mono"));
          if (t.stage) tTop.appendChild(tag(t.stage, "mono"));
          if (t.mr) tTop.appendChild(renderMrBadge(t.mr, run.targetRepo));
          tCard.appendChild(tTop);

          tCard.appendChild(el("div", "wave-ticket-title", t.title || ""));

          var tMeta = el("div", "wave-ticket-meta");
          tMeta.appendChild(tag(
            t.status,
            /\\[paused:/i.test(t.status) ? "stop" : (/\\[(?:waiting|stopped):/i.test(t.status) ? "needs-input" : (/\\[(?:merged|verified|done)/i.test(t.status) ? "live" : ""))
          ));
          if (t.blockedBy && t.blockedBy.length > 0) {
            tMeta.appendChild(tag("blocked by: " + t.blockedBy.join(", "), "mono"));
          }
          tCard.appendChild(tMeta);

          if (t.holdoutVerdict || t.diffExcerpt) {
            var actions = el("div", "wave-ticket-actions");
            var inspect = el("button", "inspect-btn", "Inspect verdict / diff");
            inspect.type = "button";
            inspect.addEventListener("click", function () { openVerdictDrawer(run.runId, t); });
            actions.appendChild(inspect);
            tCard.appendChild(actions);
          }
          grid.appendChild(tCard);
        });
        section.appendChild(grid);
      }
      groupsWrap.appendChild(section);
    });
    card.appendChild(groupsWrap);
  }

  if (run.inboxItems && run.inboxItems.length > 0) {
    var inbox = el("div", "inbox-section");
    run.inboxItems.forEach(function (item) {
      var box = el("div", "inbox-card");
      var top = el("div", "card-top");
      top.appendChild(tag("Inbox: " + item.kind, "needs-input"));
      top.appendChild(tag(item.targetId, "mono"));
      if (item.mr) top.appendChild(renderMrBadge(item.mr, run.targetRepo));
      box.appendChild(top);
      box.appendChild(el("div", "activity", item.summary));
      if (item.missingFact) box.appendChild(el("div", "activity", "Missing fact: " + item.missingFact));
      if (item.ownerCheck) box.appendChild(el("div", "activity", "Owner check: " + item.ownerCheck));
      box.appendChild(el("div", "activity", "Type your own confirmation naming: " + item.requiredPhrase));

      var form = el("div", "inbox-form");
      var wordsInput = el("input", "approval-words");
      wordsInput.type = "text";
      wordsInput.value = "";
      wordsInput.placeholder = "Type confirmation naming '" + item.requiredPhrase + "'";
      form.appendChild(wordsInput);

      var ceilingInput = null;
      if (item.kind === "budget-raise") {
        ceilingInput = el("input", "approval-ceiling");
        ceilingInput.type = "number";
        ceilingInput.placeholder = "New ceiling";
        form.appendChild(ceilingInput);
      }

      var submit = el("button", "approval-submit primary", "Record approval (CAS)");
      submit.type = "button";
      submit.addEventListener("click", function () {
        var payload = {
          kind: item.kind,
          expectedGeneration: run.generation,
          targetId: item.targetId,
          operatorWords: wordsInput.value
        };
        if (item.mr) payload.mr = item.mr;
        if (ceilingInput && ceilingInput.value) {
          payload.newCeiling = Number(ceilingInput.value);
        }
        postJson("/api/runs/" + encodeURIComponent(run.runId) + "/approve", payload)
          .then(function (res) {
            showBanner("Recorded " + item.kind + " approval for " + run.runId + " (generation " + res.generation + ")");
            refreshRuns();
          })
          .catch(function (err) {
            showBanner("Approval rejected: " + err.message);
          });
      });
      form.appendChild(submit);
      box.appendChild(form);
      inbox.appendChild(box);
    });
    card.appendChild(inbox);
  }

  return card;
}

function checkPauseNotifications(data) {
  if (!data || !Array.isArray(data.runs)) return;
  var nextMap = {};
  var transitions = [];
  data.runs.forEach(function (run) {
    var pauseKey = (run.status === "waiting" || run.status === "paused")
      ? (run.status + ":" + (run.pauseReason || ""))
      : "";
    nextMap[run.runId] = pauseKey;
    if (state.runsBootstrapped && pauseKey && state.seenRunPause[run.runId] !== pauseKey) {
      transitions.push(run);
    }
  });
  state.seenRunPause = nextMap;
  state.runsBootstrapped = true;

  if (!state.notifyPauses || transitions.length === 0) return;
  transitions.forEach(function (run) {
    var title = "Delivery run " + run.runId + " needs attention";
    var body = run.pauseReason || ("Status: " + run.status);
    showBanner(title + " — " + body);
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      try {
        new Notification(title, { body: body });
      } catch (_) {}
    }
  });
}

function renderRuns(data) {
  if (!data || !Array.isArray(data.runs)) return;
  state.runsSnapshot = data;
  checkPauseNotifications(data);
  var badge = $("count-inbox");
  if (badge && data.summary) {
    badge.textContent = String(data.summary.pendingInboxCount || 0);
  }
  var container = $("runs-list");
  if (!container) return;
  container.replaceChildren();
  if (data.runs.length === 0) {
    container.appendChild(el("div", "empty", "No delivery runs found under .delivery/runs."));
    return;
  }
  data.runs.forEach(function (run) {
    container.appendChild(renderRunCard(run));
  });
}

function isRedundantMeasuredRunsLine(line) {
  var text = String(line == null ? "" : line).trim();
  if (!text) return true;
  if (/^measured\\s+(?:token\\s+)?runs\\s*:/i.test(text)) return true;
  if (/^unmeasured\\s+(?:token\\s+)?runs\\s*:/i.test(text)) return true;
  if (/\\bmeasured\\s+(?:token\\s+)?runs\\b/i.test(text) && /\\bunmeasured\\s+(?:token\\s+)?runs\\b/i.test(text)) return true;
  return false;
}

function safeDigestCount(value) {
  var n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function renderDigest(data) {
  if (!data || !Array.isArray(data.clusters)) return;
  state.digestSnapshot = data;
  var view = $("digest-view");
  if (!view) return;
  view.replaceChildren();

  var summaryCard = el("section", "digest-card");
  summaryCard.appendChild(el("h2", "", "Cross-run Health & Improvement Digest"));
  var hasCostTrends = Boolean(data.costTrends && typeof data.costTrends === "object");
  var seenSummary = Object.create(null);
  (Array.isArray(data.summary) ? data.summary : []).forEach(function (line) {
    var text = String(line == null ? "" : line).trim();
    if (!text) return;
    if (seenSummary[text]) return;
    if (hasCostTrends && isRedundantMeasuredRunsLine(text)) return;
    seenSummary[text] = true;
    summaryCard.appendChild(el("div", "activity", text));
  });
  if (hasCostTrends) {
    var ct = data.costTrends;
    var measuredRuns = safeDigestCount(ct.measuredRuns);
    var unmeasuredRuns = safeDigestCount(ct.unmeasuredRuns);
    var tokenLabel = ct.averages && ct.averages.tokens && ct.averages.tokens.value !== null && ct.averages.tokens.value !== undefined
      ? formatTokens(ct.averages.tokens.value) + " tokens/ticket"
      : "not measured (no tokens fabricated)";
    var costLine = "Measured runs: " + measuredRuns + " | Unmeasured runs: " + unmeasuredRuns + " | Avg tokens: " + tokenLabel;
    if (!seenSummary[costLine]) {
      seenSummary[costLine] = true;
      summaryCard.appendChild(el("div", "activity", costLine));
    }
  }
  view.appendChild(summaryCard);

  var hotspotsCard = el("section", "digest-card stage-hotspots-card");
  hotspotsCard.appendChild(el("h2", "", "Stage hotspots"));
  var hotspots = Array.isArray(data.stageHotspots)
    ? data.stageHotspots.filter(function (h) { return Boolean(h && typeof h === "object"); })
    : [];
  if (hotspots.length === 0) {
    hotspotsCard.appendChild(el("div", "empty", "No stage hotspots recorded yet."));
  } else {
    hotspots.forEach(function (h) {
      var stageName = h.stage != null && String(h.stage).trim() !== ""
        ? String(h.stage)
        : "unknown";
      var dispatches = safeDigestCount(h.dispatches);
      var reviewRounds = safeDigestCount(h.reviewRounds);
      var failed = safeDigestCount(h.failed);
      var stopped = safeDigestCount(h.stopped);
      var row = el("div", "cluster-card stage-hotspot-row");
      var top = el("div", "card-top");
      top.appendChild(el("div", "task", stageName));
      top.appendChild(tag("dispatches: " + dispatches, "mono"));
      top.appendChild(tag("review rounds: " + reviewRounds, reviewRounds > 0 ? "needs-input" : "mono"));
      top.appendChild(tag("failed: " + failed, failed > 0 ? "stop" : "mono"));
      top.appendChild(tag("stopped: " + stopped, stopped > 0 ? "idle" : "mono"));
      row.appendChild(top);
      hotspotsCard.appendChild(row);
    });
  }
  view.appendChild(hotspotsCard);

  var clustersCard = el("section", "digest-card");
  clustersCard.appendChild(el("h2", "", "Top recurring papercut clusters (read-only)"));
  if (data.clusters.length === 0) {
    clustersCard.appendChild(el("div", "empty", "No papercuts recorded across runs yet."));
  } else {
    data.clusters.forEach(function (cluster) {
      var c = el("div", "cluster-card");
      var top = el("div", "card-top");
      top.appendChild(el("div", "task", cluster.scriptOrSkill));
      top.appendChild(tag(cluster.count + " report(s)", "needs-input"));
      top.appendChild(tag("runs: " + cluster.affectedRuns.join(", "), "mono"));
      c.appendChild(top);
      (cluster.samples || []).forEach(function (sample) {
        c.appendChild(el("div", "activity", "[" + sample.severity + "] " + sample.runId + " (" + sample.stage + "): expected " + sample.expected + " | actual " + sample.actual));
      });
      c.appendChild(el("div", "cmd-chip", "Seed command: " + cluster.seedCommand));
      clustersCard.appendChild(c);
    });
  }
  view.appendChild(clustersCard);

  if (data.spendSummaries && data.spendSummaries.length > 0) {
    var spendCard = el("section", "digest-card");
    spendCard.appendChild(el("h2", "", "Recorded spend summaries"));
    data.spendSummaries.forEach(function (sp) {
      spendCard.appendChild(el("div", "activity", sp.runId + ": " + sp.spent + " / " + sp.ceiling + " " + sp.unit + " (" + sp.source + ")"));
    });
    view.appendChild(spendCard);
  }
}

function setActiveTab(tab) {
  state.activeTab = tab;
  var tabs = ["sessions", "runs", "digest"];
  tabs.forEach(function (name) {
    var btn = $("tab-" + name);
    var panel = $("panel-" + name);
    if (btn) btn.className = "tab-btn" + (tab === name ? " active" : "");
    if (panel) panel.hidden = tab !== name;
  });
  if (tab === "runs") refreshRuns();
  if (tab === "digest") refreshDigest();
}

function syncToggleButtons() {
  var tokBtn = $("filter-tokens");
  if (tokBtn) tokBtn.className = "chip-toggle" + (state.tokensOnly ? " on" : "");
  var killBtn = $("filter-killable");
  if (killBtn) killBtn.className = "chip-toggle" + (state.killableOnly ? " on" : "");
  var inputBtn = $("filter-needs-input");
  if (inputBtn) inputBtn.className = "chip-toggle" + (state.attentionFilter === "needs_input" ? " on" : "");
  var unviewedBtn = $("filter-unviewed");
  if (unviewedBtn) unviewedBtn.className = "chip-toggle" + (state.attentionFilter === "finished_unviewed" ? " on" : "");
}

function renderView() {
  if (!state.snapshot) return;
  var all = state.snapshot.sessions;
  var sessions = visibleSessions();
  var groups = buildGroups(sessions);

  var active = sessions.filter(function (s) { return s.status === "active"; }).length;
  var needsInputTotal = 0;
  var unviewedTotal = 0;
  all.forEach(function (s) {
    var att = effectiveAttention(s);
    if (att && att.state === "needs_input") needsInputTotal += 1;
    if (att && att.state === "finished_unviewed") unviewedTotal += 1;
  });
  var kpiAttention = $("kpi-attention");
  if (kpiAttention) {
    kpiAttention.textContent = String(needsInputTotal + unviewedTotal);
    kpiAttention.title = needsInputTotal + " needs input | " + unviewedTotal + " finished unviewed";
  }
  var countInput = $("count-needs-input");
  if (countInput) countInput.textContent = String(needsInputTotal);
  var countUnviewed = $("count-unviewed");
  if (countUnviewed) countUnviewed.textContent = String(unviewedTotal);
  var markAllBtn = $("mark-all-viewed");
  if (markAllBtn) markAllBtn.disabled = unviewedTotal === 0;
  var sessionTokens = sessions.reduce(function (sum, s) {
    return sum + (s.tokens.available ? s.tokens.totalTokens : 0);
  }, 0);
  var monthly = state.snapshot.monthlyTokens;
  var activeProvider = $("filter-provider").value;
  var kpiTokensLabel = $("kpi-tokens-label");
  var kpiTokensNode = $("kpi-tokens");
  if (monthly) {
    if (kpiTokensLabel) kpiTokensLabel.textContent = "Tokens (" + monthly.monthLabel + ")";
    var scopedMonthly = activeProvider
      ? monthly.byProvider
          .filter(function (p) { return p.provider === activeProvider; })
          .reduce(function (sum, p) { return sum + p.totalTokens; }, 0)
      : monthly.totalTokens;
    kpiTokensNode.textContent = formatCompactTokens(scopedMonthly);
    var breakdown = monthly.byProvider
      .map(function (p) { return p.provider + ": " + formatTokens(p.totalTokens) + " (" + p.sessionCount + " sessions)"; })
      .join(" | ");
    setNodeTitle(
      kpiTokensNode,
      formatExactTokens(scopedMonthly) + " tokens (" + monthly.monthLabel + (breakdown ? " - " + breakdown : " - no recorded tokens yet") + ")"
    );
  } else {
    if (kpiTokensLabel) kpiTokensLabel.textContent = "Tokens (month)";
    kpiTokensNode.textContent = formatCompactTokens(sessionTokens);
    setNodeTitle(kpiTokensNode, formatExactTokens(sessionTokens) + " tokens");
  }
  $("kpi-active").textContent = String(active);
  $("kpi-sessions").textContent = String(sessions.length);
  var kpiGroups = $("kpi-groups");
  if (kpiGroups) kpiGroups.textContent = String(groups.length);
  var monthlyEl = $("kpi-monthly-usd");
  if (monthlyEl) {
    var monthlyUsd = state.snapshot.costSummary && typeof state.snapshot.costSummary.monthlyUsd === "number"
      ? state.snapshot.costSummary.monthlyUsd
      : 0;
    monthlyEl.textContent = formatUsd(monthlyUsd);
    if (state.snapshot.costSummary && state.snapshot.costSummary.byProvider && state.snapshot.costSummary.byProvider.length) {
      setNodeTitle(monthlyEl, state.snapshot.costSummary.byProvider.map(function (p) {
        return p.provider + ": " + formatUsd(p.monthlyUsd);
      }).join(" | "));
    } else {
      setNodeTitle(monthlyEl, "");
    }
  }
  if (state.usdPopoverOpen) {
    renderUsdPopover();
  }
  $("kpi-updated").textContent = new Date(state.snapshot.generatedAt).toLocaleTimeString();

  renderStatusCounts(all);
  renderProviderStrip(state.snapshot.providers);
  syncToggleButtons();

  var activeEl = document.activeElement;
  var activeReplyId = activeEl && activeEl._followupSessionId ? activeEl._followupSessionId : null;
  var cards = $("cards");
  cards.replaceChildren();
  if (sessions.length === 0) {
    cards.appendChild(el("div", "empty", all.length === 0 ? "No active or recent agent sessions found." : "No sessions match the current filters. Clear a filter to see all " + all.length + " sessions."));
  } else {
    groups.forEach(function (g) { cards.appendChild(renderGroup(g)); });
    if (activeReplyId) {
      var inputs = findAllByClass(cards, "followup-input", []);
      for (var fi = 0; fi < inputs.length; fi++) {
        if (inputs[fi]._followupSessionId === activeReplyId && typeof inputs[fi].focus === "function") {
          inputs[fi].focus();
          break;
        }
      }
    }
  }
  $("kill-all").disabled = killTargets().ids.length === 0;
  updateTitle();
}

function render(snapshot, serverSummary) {
  state.snapshot = snapshot;
  state.serverFilterSummary = serverSummary;
  processTransitions(snapshot.sessions);
  renderNotices(snapshot.providers, snapshot.guardrails);

  var select = $("filter-provider");
  var current = select.value;
  select.replaceChildren(el("option", "", "All providers"));
  select.firstChild.value = "";
  snapshot.providers.forEach(function (p) {
    var option = el("option", "", p.provider);
    option.value = p.provider;
    select.appendChild(option);
  });
  select.value = current;

  var repoSelect = $("filter-repo");
  if (repoSelect) {
    var seenRepos = {};
    var repos = [];
    snapshot.sessions.forEach(function (s) {
      if (s.repo && !seenRepos[s.repo]) {
        seenRepos[s.repo] = true;
        repos.push(s.repo);
      }
    });
    repos.sort();
    repoSelect.replaceChildren(el("option", "", "All repos"));
    repoSelect.firstChild.value = "";
    repos.forEach(function (r) {
      var opt = el("option", "", r);
      opt.value = r;
      repoSelect.appendChild(opt);
    });
    repoSelect.value = state.repoFilter;
  }

  renderView();
}

function query(forceRefresh) {
  var params = new URLSearchParams();
  var provider = $("filter-provider").value;
  var runtime = $("filter-runtime").value;
  var runId = $("filter-runId").value.trim();
  if (provider) params.set("provider", provider);
  if (runtime) params.set("runtime", runtime);
  if (runId) params.set("runId", runId);
  if (forceRefresh) params.set("refresh", "1");
  var text = params.toString();
  return text ? "?" + text : "";
}

function refreshRuns() {
  var reqId = ++state.runsReqId;
  return fetch("/api/runs", { cache: "no-store" })
    .then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    })
    .then(function (data) {
      if (reqId !== state.runsReqId) return;
      renderRuns(data);
    })
    .catch(function () {});
}

function refreshDigest() {
  var reqId = ++state.digestReqId;
  return fetch("/api/digest", { cache: "no-store" })
    .then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    })
    .then(function (data) {
      if (reqId !== state.digestReqId) return;
      renderDigest(data);
    })
    .catch(function () {});
}

var AUTO_REFRESH_INTERVAL_MS = 10000;

function isDocumentHidden() {
  return Boolean(typeof document !== "undefined" && document.hidden === true);
}

function scheduleNext() {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  if (!state.autoRefresh || isDocumentHidden()) return;
  state.timer = setTimeout(function () {
    state.timer = null;
    if (!state.autoRefresh || isDocumentHidden()) return;
    refresh();
  }, AUTO_REFRESH_INTERVAL_MS);
}

function onVisibilityChange() {
  if (isDocumentHidden()) {
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    return;
  }
  if (state.autoRefresh) {
    refresh();
  }
}

function refresh(refreshOpts) {
  var forceRefresh = Boolean(refreshOpts && refreshOpts.force === true);
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  var reqId = ++state.reqId;
  var serverSummary = serverFilterParts().join(", ");
  if (state.controller) state.controller.abort();
  var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  state.controller = controller;
  if (!state.snapshot) {
    var cards = $("cards");
    if (cards && !cards.firstChild) {
      cards.replaceChildren(el("div", "empty", "Loading sessions..."));
    }
  }
  var opts = controller ? { cache: "no-store", signal: controller.signal } : { cache: "no-store" };
  function settle() {
    if (reqId !== state.reqId) return;
    state.controller = null;
    scheduleNext();
  }
  refreshRuns();
  if (state.activeTab === "digest") refreshDigest();
  return fetch("/api/sessions" + query(forceRefresh), opts)
    .then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    })
    .then(function (data) {
      if (reqId !== state.reqId) return;
      render(data, serverSummary);
      settle();
      if (state.collisionsController) state.collisionsController.abort();
      var colController = typeof AbortController !== "undefined" ? new AbortController() : null;
      state.collisionsController = colController;
      var colOpts = colController ? { cache: "no-store", signal: colController.signal } : { cache: "no-store" };
      fetchOptionalJson("/api/collisions", colOpts).then(function (col) {
        if (reqId !== state.reqId) return;
        state.collisionsController = null;
        if (col && Array.isArray(col.collisions)) renderCollisions(col);
      });
      if (state.view === "timeline") {
        refreshTimeline();
      }
    })
    .catch(function (err) {
      if (reqId !== state.reqId || (err && err.name === "AbortError")) return;
      var box = $("notices");
      box.replaceChildren();
      var notice = el("div", "notice failed");
      notice.appendChild(el("b", "", "monitor"));
      notice.appendChild(el("span", "", " refresh failed: " + err.message));
      box.appendChild(notice);
      settle();
    });
}

function setAutoRefresh(on) {
  state.autoRefresh = !!on;
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  if (state.autoRefresh && !state.controller) {
    scheduleNext();
  }
}

function onFilterChange() {
  state.prevStatuses = null;
  if (state.snapshot && state.snapshot.providers) {
    renderProviderStrip(state.snapshot.providers);
  }
  refresh();
}

state.alertsEnabled = readPref(PREF_ALERTS);
state.chimeEnabled = readPref(PREF_CHIME);
if ($("alerts-toggle")) {
  $("alerts-toggle").checked = state.alertsEnabled;
  $("alerts-toggle").addEventListener("change", function (e) {
    state.alertsEnabled = !!e.target.checked;
    writePref(PREF_ALERTS, state.alertsEnabled);
    if (state.alertsEnabled && typeof Notification !== "undefined" && Notification.permission === "default" && typeof Notification.requestPermission === "function") {
      try { Notification.requestPermission(); } catch (_) {}
    }
  });
}
if ($("chime-toggle")) {
  $("chime-toggle").checked = state.chimeEnabled;
  $("chime-toggle").addEventListener("change", function (e) {
    state.chimeEnabled = !!e.target.checked;
    writePref(PREF_CHIME, state.chimeEnabled);
  });
}
if (typeof document.addEventListener === "function") {
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("click", onDocumentClick);
  document.addEventListener("visibilitychange", onVisibilityChange);
}

var monthlyUsdTrigger = $("kpi-monthly-usd");
if (monthlyUsdTrigger) {
  monthlyUsdTrigger.addEventListener("click", function () {
    toggleUsdPopover();
  });
}

$("refresh").addEventListener("click", function () {
  refresh({ force: true });
});
var guardrailsBtn = $("guardrails-btn");
if (guardrailsBtn) guardrailsBtn.addEventListener("click", openGuardrailsDialog);
$("kill-all").addEventListener("click", confirmKillAll);
var estopBtn = $("emergency-stop");
if (estopBtn) estopBtn.addEventListener("click", confirmEmergencyStop);
$("auto-refresh").addEventListener("change", function (e) { setAutoRefresh(e.target.checked); });
if ($("view-cards")) $("view-cards").addEventListener("click", function () { setView("cards"); });
if ($("view-timeline")) $("view-timeline").addEventListener("click", function () { setView("timeline"); });
if ($("timeline-24h")) $("timeline-24h").addEventListener("click", function () { setTimelineWindow("24h"); });
if ($("timeline-7d")) $("timeline-7d").addEventListener("click", function () { setTimelineWindow("7d"); });
["filter-provider", "filter-runtime"].forEach(function (id) {
  $(id).addEventListener("change", onFilterChange);
});
$("filter-runId").addEventListener("input", onFilterChange);

["sessions", "runs", "digest"].forEach(function (name) {
  var tabBtn = $("tab-" + name);
  if (tabBtn) {
    tabBtn.addEventListener("click", function () { setActiveTab(name); });
  }
});

var notifyToggle = $("notify-pauses");
if (notifyToggle) {
  notifyToggle.addEventListener("change", function (e) {
    state.notifyPauses = Boolean(e.target.checked);
    if (state.notifyPauses && typeof Notification !== "undefined" && Notification.permission === "default" && typeof Notification.requestPermission === "function") {
      Notification.requestPermission();
    }
  });
}

["all", "active", "idle", "finished"].forEach(function (key) {
  var btn = $("status-" + key);
  if (!btn) return;
  btn.addEventListener("click", function () {
    state.statusFilter = key === "all" ? "" : key;
    renderView();
  });
});

var searchInput = $("filter-search");
if (searchInput) {
  searchInput.addEventListener("input", function () {
    state.searchText = searchInput.value;
    renderView();
  });
}

var tokToggle = $("filter-tokens");
if (tokToggle) {
  tokToggle.addEventListener("click", function () {
    state.tokensOnly = !state.tokensOnly;
    renderView();
  });
}

var killToggle = $("filter-killable");
if (killToggle) {
  killToggle.addEventListener("click", function () {
    state.killableOnly = !state.killableOnly;
    renderView();
  });
}

var needsInputToggle = $("filter-needs-input");
if (needsInputToggle) {
  needsInputToggle.addEventListener("click", function () {
    state.attentionFilter = state.attentionFilter === "needs_input" ? "" : "needs_input";
    renderView();
  });
}

var unviewedToggle = $("filter-unviewed");
if (unviewedToggle) {
  unviewedToggle.addEventListener("click", function () {
    state.attentionFilter = state.attentionFilter === "finished_unviewed" ? "" : "finished_unviewed";
    renderView();
  });
}

var markAllViewedBtn = $("mark-all-viewed");
if (markAllViewedBtn) {
  markAllViewedBtn.addEventListener("click", markAllViewed);
}

var repoSelect = $("filter-repo");
if (repoSelect) {
  repoSelect.addEventListener("change", function () {
    state.repoFilter = repoSelect.value || "";
    renderView();
  });
}

var groupSelect = $("group-by");
if (groupSelect) {
  groupSelect.addEventListener("change", function () {
    state.groupBy = groupSelect.value || "session";
    state.collapsed = {};
    renderView();
  });
}

var resetBtn = $("filter-reset");
if (resetBtn) {
  resetBtn.addEventListener("click", function () {
    state.statusFilter = "";
    state.repoFilter = "";
    state.searchText = "";
    state.tokensOnly = false;
    state.killableOnly = false;
    state.attentionFilter = "";
    if (searchInput) searchInput.value = "";
    if (repoSelect) repoSelect.value = "";
    var needsServer = $("filter-provider").value !== "" || $("filter-runtime").value !== "" || $("filter-runId").value !== "";
    $("filter-provider").value = "";
    $("filter-runtime").value = "";
    $("filter-runId").value = "";
    if (needsServer) {
      onFilterChange();
    } else {
      renderView();
    }
  });
}

initTheme();
var verdictDrawerInit = $("verdict-drawer");
if (verdictDrawerInit) verdictDrawerInit.hidden = true;
var shortcutsDialogInit = $("shortcuts-dialog");
if (shortcutsDialogInit) shortcutsDialogInit.hidden = true;
setUsdPopoverOpen(false);
setActiveTab("sessions");
state.autoRefresh = $("auto-refresh").checked;
refresh();
`;

export function formatCompactTokens(n: number): string {
	if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return "0";
	const v = Math.round(n);
	if (v < 1_000) return String(v);
	const tiers = [
		{ divisor: 1_000, suffix: "K" },
		{ divisor: 1_000_000, suffix: "M" },
		{ divisor: 1_000_000_000, suffix: "B" },
	] as const;
	let idx = v >= 1_000_000_000 ? 2 : v >= 1_000_000 ? 1 : 0;
	for (;;) {
		const tier = tiers[idx] ?? tiers[2];
		if (v < tier.divisor * 10) {
			const rounded2 = Math.round(v / (tier.divisor / 100));
			if (rounded2 < 1_000)
				return `${(rounded2 / 100).toFixed(2)}${tier.suffix}`;
		}
		if (v < tier.divisor * 100) {
			const rounded1 = Math.round(v / (tier.divisor / 10));
			if (rounded1 < 1_000)
				return `${(rounded1 / 10).toFixed(1)}${tier.suffix}`;
		}
		const rounded0 = Math.round(v / tier.divisor);
		if (rounded0 >= 1_000 && idx < tiers.length - 1) {
			idx += 1;
			continue;
		}
		return `${rounded0.toFixed(0)}${tier.suffix}`;
	}
}

export function renderMonitorHtml(csrfToken = ""): string {
	if (!/^[a-f0-9]*$/i.test(csrfToken)) {
		throw new Error("CSRF token must be hexadecimal");
	}
	const script = `var CSRF_TOKEN = ${JSON.stringify(csrfToken)};\n${SCRIPT_BODY}`;
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Delivery Mission Control</title>
<style>${STYLE}</style>
</head>
<body>
<div class="shell">
<header class="topbar">
<div class="brand">
<h1>Delivery Mission Control</h1>
<span class="live-stamp"><span class="pulse"></span>Updated <span id="kpi-updated">-</span></span>
</div>
<div class="controls">
<label class="toggle"><input id="auto-refresh" type="checkbox" checked> Auto-refresh 10s</label>
<label class="toggle"><input id="alerts-toggle" type="checkbox"> Alerts</label>
<label class="toggle"><input id="chime-toggle" type="checkbox"> Chime</label>
<label class="toggle"><input id="notify-pauses" type="checkbox"> Notify on pause</label>
<button id="theme-toggle" class="ghost" type="button" aria-pressed="false" aria-label="Switch to dark mode" title="Switch to dark mode">Dark mode</button>
<button id="refresh" type="button">Refresh</button>
<button id="guardrails-btn" type="button">Guardrails</button>
<button id="kill-all" class="danger" type="button" disabled>Kill All</button>
<button id="emergency-stop" class="estop" type="button">Emergency Stop</button>
</div>
</header>
<section class="collision-radar" id="collision-radar" role="alert" hidden></section>

<nav class="tabbar" aria-label="Mission Control views">
<div class="tabs" role="tablist">
<button id="tab-sessions" class="tab-btn active" type="button" role="tab">Sessions</button>
<button id="tab-runs" class="tab-btn" type="button" role="tab">Runs &amp; Inbox<span class="seg-count" id="count-inbox">0</span></button>
<button id="tab-digest" class="tab-btn" type="button" role="tab">Digest</button>
</div>
</nav>

<section class="telemetry" aria-label="Session telemetry">
<div class="kpi"><div class="label">Active</div><div class="value live" id="kpi-active">0</div></div>
<div class="kpi"><div class="label">Attention</div><div class="value attention-val" id="kpi-attention">0</div></div>
<div class="kpi"><div class="label">Sessions</div><div class="value" id="kpi-sessions">0</div></div>
<div class="kpi"><div class="label">Groups</div><div class="value" id="kpi-groups">0</div></div>
<div class="kpi"><div class="label" id="kpi-tokens-label">Tokens (month)</div><div class="value tokens-val" id="kpi-tokens">0</div></div>
<div class="kpi kpi-usd"><div class="label">Monthly USD <span class="usd-caret" aria-hidden="true">&#9662;</span></div><button class="value usd-val usd-trigger" id="kpi-monthly-usd" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="monthly-usd-popover">$0.00</button><div class="usd-popover" id="monthly-usd-popover" role="dialog" aria-label="Monthly USD breakdown by provider" hidden></div></div>
<div class="provider-strip" id="provider-strip" aria-label="Provider status"></div>
</section>
<div class="notices" id="notices"></div>
<div class="banner" id="result-banner" role="status" hidden></div>
<div class="dialog-backdrop" id="confirm-dialog" role="dialog" aria-modal="true" hidden></div>
<div class="dialog-backdrop" id="guardrails-dialog" role="dialog" aria-modal="true" hidden></div>
<div class="dialog-backdrop" id="shortcuts-dialog" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" hidden></div>

<div id="panel-sessions" class="panel">
<section class="toolbar" aria-label="Filters and grouping">
<div class="toolbar-row">
<div class="segmented" role="group" aria-label="Status filter">
<button id="status-all" class="seg-btn active" type="button">All<span class="seg-count" id="count-all">0</span></button>
<button id="status-active" class="seg-btn" type="button">Active<span class="seg-count" id="count-active">0</span></button>
<button id="status-idle" class="seg-btn" type="button">Idle<span class="seg-count" id="count-idle">0</span></button>
<button id="status-finished" class="seg-btn" type="button">Finished<span class="seg-count" id="count-finished">0</span></button>
</div>
<input id="filter-search" class="search-input" type="search" placeholder="Search task, repo, activity, branch, or session ID" aria-label="Search sessions">
<select id="filter-repo" aria-label="Repository filter"><option value="">All repos</option></select>
<select id="filter-provider" aria-label="Provider filter"><option value="">All providers</option></select>
<select id="filter-runtime" aria-label="Runtime filter">
<option value="">All runtimes</option>
<option value="local">local</option>
<option value="cloud">cloud</option>
<option value="ide">ide</option>
<option value="desktop">desktop</option>
</select>
<input id="filter-runId" class="runid-input" type="search" placeholder="Delivery runId" aria-label="Delivery runId filter">
</div>
<div class="toolbar-row">
<div class="view-toggle" role="tablist" aria-label="Sessions view">
<button id="view-cards" class="toggle-btn active" type="button">Cards</button>
<button id="view-timeline" class="toggle-btn" type="button">Timeline</button>
</div>
<label class="field-inline">Group by
<select id="group-by" aria-label="Group sessions by">
<option value="session">Session / run</option>
<option value="repo">Repository</option>
<option value="provider">Provider</option>
<option value="status">Status</option>
<option value="flat">Flat list</option>
</select>
</label>
<button id="filter-tokens" class="chip-toggle" type="button">With tokens</button>
<button id="filter-killable" class="chip-toggle" type="button">Killable only</button>
<button id="filter-needs-input" class="chip-toggle" type="button">Needs input<span class="seg-count" id="count-needs-input">0</span></button>
<button id="filter-unviewed" class="chip-toggle" type="button">Unviewed<span class="seg-count" id="count-unviewed">0</span></button>
<span class="toolbar-spacer"></span>
<button id="mark-all-viewed" class="ghost" type="button" disabled>Mark all viewed</button>
<button id="filter-reset" class="ghost" type="button">Reset filters</button>
</div>
</section>
<div class="kbd-hint">Keys: j/k focus · v mark viewed · o open / reply · / search · p peek · Esc dismiss · ? shortcuts</div>
<main class="groups" id="cards"></main>
<section class="timeline-panel" id="timeline-panel" hidden>
<div class="timeline-toolbar">
<div class="view-toggle" role="group" aria-label="Timeline window">
<button id="timeline-24h" class="toggle-btn active" type="button">24h</button>
<button id="timeline-7d" class="toggle-btn" type="button">7d</button>
</div>
<div class="timeline-summary" id="timeline-summary"></div>
<div class="timeline-legend">
<span><span class="legend-swatch state-active"></span>Active</span>
<span><span class="legend-swatch state-wait"></span>Waiting on human</span>
<span><span class="legend-swatch state-idle"></span>Idle</span>
<span><span class="legend-swatch state-finished"></span>Finished</span>
</div>
</div>
<div class="timeline-rows" id="timeline-rows"></div>
</section>
</div>

<div id="panel-runs" class="panel" hidden>
<div class="boundary-note">Human-owned boundary: inbox approvals require your own typed confirmation phrase and persist strictly via compare-and-swap. Forge merges and <code>/delivery improve apply</code> never run from this UI.</div>
<section id="verdict-drawer" class="drawer" hidden></section>
<div id="runs-list"></div>
</div>

<div id="panel-digest" class="panel" hidden>
<div class="boundary-note">Read-only cross-run digest: ranks recurring papercut clusters and surfaces exact <code>/delivery improve</code> seed commands without fabricating tokens or modifying any skill file.</div>
<div id="digest-view"></div>
</div>
</div>
<script>${script}</script>
</body>
</html>
`;
}
