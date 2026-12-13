// Execution activity (Priority 4.5): a small, calm record of what the backend is really doing, shared by Classic and
// Live. The sidecar is the only source of events; this file never invents a step, a time or a status. Everything it
// shows arrives already validated and sanitized (execution-trace.mjs) and is written with textContent, never HTML.
//
// Simple at first glance: the last two or three real operations, or one compact line once a request has finished.
// Technical when expanded: the command, exit code, output preview, provider/model, retry count and so on, each row
// expandable. The overlay is click-through, so the host asks Jarvis.activityHit(x, y) before taking a click; Linux
// asks for Jarvis.activityRect() to shape the window.
// API: Jarvis.executionActivity.update({ events, replace, settings })  .show() .hide() .hit(x, y) .rect()
(() => {
  const R = window.Jarvis;
  if (typeof document === 'undefined' || !R) return;
  const MAX_ROWS = 3;
  const LINGER_MS = 12000;

  const STATUS = {
    queued: ['◌', 'Queued', 'wait'], waiting: ['◌', 'Waiting', 'wait'], running: ['◌', 'Running', 'run'],
    streaming: ['◌', 'Streaming', 'run'], recovering: ['↻', 'Recovering', 'run'], cancelling: ['■', 'Cancelling', 'warn'],
    completed: ['✓', 'Completed', 'ok'], recovered: ['✓', 'Recovered', 'ok'], failed: ['✕', 'Failed', 'bad'],
    cancelled: ['■', 'Cancelled', 'muted'], interrupted: ['⚠', 'Interrupted', 'warn'], uncertain: ['?', 'Outcome uncertain', 'warn'],
    partial: ['⚠', 'Partly completed', 'warn'], skipped: ['–', 'Skipped', 'muted'],
  };
  const FINAL = new Set(['completed', 'recovered', 'failed', 'cancelled', 'interrupted', 'uncertain', 'partial', 'skipped']);
  const LABEL = {
    Execution: 'Execution', Agent: 'Agent', Model: 'Model', Router: 'Router', Browser: 'Browser', Dependency: 'Dependency',
    Skill: 'Skill', Terminal: 'Terminal', Desktop: 'Desktop', MCP: 'MCP', Memory: 'Memory', Checkpoint: 'Checkpoint',
    Permission: 'Permission', Recovery: 'Recovery', Tool: 'Tool',
  };
  const FIELDS = [
    ['command', 'Command'], ['workingDirectory', 'Directory'], ['exitCode', 'Exit code'], ['durationMs', 'Duration', 'ms'],
    ['provider', 'Provider'], ['model', 'Model'], ['attempt', 'Attempt'], ['strategy', 'Strategy'],
    ['errorCategory', 'Error category'], ['url', 'URL'], ['target', 'Target'], ['app', 'App'], ['server', 'Server'],
    ['skill', 'Skill'], ['dependency', 'Dependency'], ['executable', 'Executable'], ['version', 'Version'],
    ['manager', 'Installer'], ['package', 'Package'], ['action', 'Action'], ['count', 'Count'], ['verified', 'Verified'],
    ['changed', 'Changed'], ['decision', 'Decision'], ['reason', 'Reason'], ['summary', 'Detail'],
  ];

  const css = `
.ea { position: fixed; left: 50%; bottom: 54px; transform: translateX(-50%) translateY(8px); z-index: 8;
  width: min(430px, calc(100vw - 32px)); box-sizing: border-box; padding: 8px 10px 7px; border-radius: 11px;
  background: rgba(4, 10, 10, .92); border: 1px solid rgba(120, 255, 226, .16); color: #dcfff6;
  box-shadow: 0 10px 30px rgba(0, 0, 0, .45); backdrop-filter: blur(10px);
  font: 400 12.5px/18px "Martian Mono", "Jarvis Arabic", "Jarvis Devanagari", ui-monospace, Menlo, monospace;
  opacity: 0; visibility: hidden; transition: opacity .18s ease, transform .22s ease; contain: layout style paint; }
.ea.on { opacity: 1; visibility: visible; transform: translateX(-50%) translateY(0); pointer-events: auto; }
.ea-head { display: flex; align-items: center; gap: 7px; cursor: pointer; min-height: 20px; user-select: none;
  outline: none; border-radius: 6px; padding: 1px 3px; margin: -1px -3px; }
.ea-head:hover { background: rgba(120, 255, 226, .07); }
.ea-head:focus-visible { box-shadow: 0 0 0 2px rgba(120, 255, 226, .45); }
.ea-mode { flex: none; font-size: 9px; letter-spacing: .12em; text-transform: uppercase; color: rgba(220, 255, 246, .42); }
.ea-sum { flex: 1; text-overflow: ellipsis; overflow: hidden; white-space: nowrap; color: rgba(220, 255, 246, .82); }
.ea-chev { flex: none; color: rgba(220, 255, 246, .55); font-size: 11px; }
.ea-close { flex: none; margin-left: 2px; padding: 0 5px; border: 0; border-radius: 5px; background: transparent; color: rgba(220, 255, 246, .55);
  font: inherit; font-size: 11px; line-height: 18px; cursor: pointer; }
.ea-close:hover { background: rgba(120, 255, 226, .12); color: #dcfff6; }
.ea-close:focus-visible { outline: 2px solid rgba(120, 255, 226, .45); outline-offset: -1px; }
.ea-rows { margin-top: 5px; display: grid; gap: 1px; }
.ea-row { display: flex; align-items: baseline; gap: 7px; padding: 1px 3px; border-radius: 5px; min-width: 0; }
.ea-row:hover { background: rgba(120, 255, 226, .05); }
.ea-ico { flex: none; width: 13px; text-align: center; color: #78ffe2; }
.ea-ico.ok { color: #78ffe2; } .ea-ico.bad { color: #ff9b9b; } .ea-ico.warn { color: #ffcf7a; } .ea-ico.muted { color: rgba(220,255,246,.45); }
.ea-ico.run { color: #78ffe2; animation: eaPulse 1.5s ease-in-out infinite; }
@keyframes eaPulse { 0%, 100% { opacity: .42; } 50% { opacity: 1; } }
.ea-cat { flex: none; font-size: 10px; letter-spacing: .06em; text-transform: uppercase; color: rgba(120, 255, 226, .74); width: 70px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ea-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: rgba(220, 255, 246, .92); }
.ea-time { flex: none; font-size: 10px; color: rgba(220, 255, 246, .42); }
.ea-list { margin-top: 6px; max-height: 190px; overflow: auto; overscroll-behavior: contain; display: grid; gap: 2px;
  border-top: 1px solid rgba(120, 255, 226, .12); padding-top: 6px; }
.ea-op { border-radius: 6px; }
.ea-op > summary { list-style: none; cursor: pointer; padding: 2px 3px; border-radius: 6px; }
.ea-op > summary::-webkit-details-marker { display: none; }
.ea-op > summary:hover { background: rgba(120, 255, 226, .05); }
.ea-op > summary:focus-visible { outline: 2px solid rgba(120, 255, 226, .45); outline-offset: -1px; }
.ea-meta { padding: 4px 6px 6px 23px; display: grid; grid-template-columns: auto 1fr; gap: 1px 10px;
  color: rgba(220, 255, 246, .66); font-size: 11.5px; }
.ea-meta dt { color: rgba(220, 255, 246, .4); white-space: nowrap; }
.ea-meta dd { margin: 0; overflow-wrap: anywhere; font-family: ui-monospace, Menlo, monospace; }
.ea-out { grid-column: 1 / -1; margin: 4px 0 0; padding: 5px 7px; max-height: 96px; overflow: auto; white-space: pre-wrap;
  overflow-wrap: anywhere; background: rgba(0, 0, 0, .35); border-radius: 5px; color: rgba(220, 255, 246, .74); font-size: 11px; }
.ea-empty { display: none; }
`;

  const style = document.createElement('style');
  style.textContent = css;
  (document.head || document.documentElement).appendChild(style);

  const root = document.createElement('div');
  root.className = 'ea';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Execution activity');

  const head = document.createElement('div');
  head.className = 'ea-head';
  head.tabIndex = 0;
  head.setAttribute('role', 'button');
  head.setAttribute('aria-expanded', 'false');
  const modeEl = document.createElement('span'); modeEl.className = 'ea-mode';
  const sumEl = document.createElement('span'); sumEl.className = 'ea-sum'; sumEl.setAttribute('aria-live', 'polite');
  const chevEl = document.createElement('span'); chevEl.className = 'ea-chev'; chevEl.textContent = '⌄';
  const closeEl = document.createElement('button');
  closeEl.type = 'button';
  closeEl.className = 'ea-close';
  closeEl.textContent = '✕';
  closeEl.title = 'Close';
  closeEl.setAttribute('aria-label', 'Close execution activity');
  head.append(modeEl, sumEl, chevEl, closeEl);

  const rows = document.createElement('div'); rows.className = 'ea-rows';
  const list = document.createElement('div'); list.className = 'ea-list'; list.hidden = true;
  root.append(head, rows, list);
  (document.body || document.documentElement).appendChild(root);

  const ops = new Map();
  let settings = { show: true, details: false };
  let expanded = false;
  let stretched = false;
  let hideAt = 0;
  let frame = 0;

  const text = (el, value) => { el.textContent = String(value ?? ''); };
  const statusOf = (s) => STATUS[s] ?? [ '·', s || 'Unknown', 'muted' ];
  const fmtMs = (ms) => (!Number.isFinite(ms) || ms < 0 ? '' : ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s`);
  const fmtBool = (v) => (v === true ? 'yes' : v === false ? 'no' : '');

  function executionFor(event) {
    // The execution row carries the authoritative final state and counts (metadata is built by the trace, not guessed).
    for (const op of ops.values()) {
      if (op.executionId === event.executionId && op.category === 'Execution' && FINAL.has(op.status)) return op;
    }
    return null;
  }

  function allFor(executionId) {
    return [...ops.values()].filter((e) => e.executionId === executionId).sort((a, b) => (a.startedAt ?? a.timestamp ?? 0) - (b.startedAt ?? b.timestamp ?? 0) || (a.sequence ?? 0) - (b.sequence ?? 0));
  }

  function summaryLine(ex, executionOps) {
    const md = ex.metadata ?? {};
    const actions = Number.isFinite(md.actionCount) ? md.actionCount : executionOps.filter((e) => e.category !== 'Execution').length;
    const done = Number.isFinite(md.completedCount) ? md.completedCount : executionOps.filter((e) => e.status === 'completed' || e.status === 'recovered').length;
    const failed = Number.isFinite(md.failedCount) ? md.failedCount : executionOps.filter((e) => e.status === 'failed').length;
    const uncertain = Number.isFinite(md.uncertainCount) ? md.uncertainCount : executionOps.filter((e) => e.status === 'uncertain' || e.status === 'interrupted').length;
    const recoveries = executionOps.filter((e) => e.category === 'Recovery').length;
    const dur = fmtMs(md.durationMs ?? (ex.timestamp && ex.startedAt ? ex.timestamp - ex.startedAt : undefined));
    if (ex.status === 'failed') return `Execution failed${failed ? ` · ${failed} failed` : ''}${dur ? ` · ${dur}` : ''}`;
    if (ex.status === 'cancelled') return `Cancelled${done ? ` · ${done} completed` : ''}${dur ? ` · ${dur}` : ''}`;
    if (ex.status === 'interrupted') return `Interrupted${done ? ` · ${done} preserved` : ''}${uncertain ? ` · ${uncertain} uncertain` : ''}`;
    if (ex.status === 'uncertain') return `Outcome uncertain${done ? ` · ${done} completed` : ''}${uncertain ? ` · ${uncertain} to check` : ''}`;
    if (ex.status === 'partial' || (failed > 0 && done > 0)) return `Partly completed · ${done} of ${actions} actions${dur ? ` · ${dur}` : ''}`;
    return `Completed${dur ? ` · ${dur}` : ''}${actions ? ` · ${actions} action${actions === 1 ? '' : 's'}` : ''}${recoveries ? ` · ${recoveries} recover${recoveries === 1 ? 'y' : 'ies'}` : ''}`;
  }

  function render() {
    if (!settings.show) { root.classList.remove('on'); return; }
    const executions = new Map();
    for (const op of ops.values()) if (!executions.has(op.executionId) || op.timestamp > executions.get(op.executionId).timestamp) executions.set(op.executionId, op);
    const latest = [...executions.values()].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)).at(-1);
    if (!latest) { root.classList.remove('on'); return; }
    const executionOps = allFor(latest.executionId);
    const final = executionFor(latest);
    const shown = executionOps.filter((e) => e.category !== 'Execution').slice(-MAX_ROWS);
    const headText = final
      ? `${statusOf(final.status)[0]} ${summaryLine(final, executionOps)}`
      : `${statusOf(latest.status)[0]} ${latest.status === 'waiting' ? 'Waiting for the model' : 'Working'}${executionOps.length > 1 ? ` · ${Math.max(0, executionOps.length - 1)} step${executionOps.length === 2 ? '' : 's'}` : ''}`;
    text(sumEl, headText);
    text(modeEl, (latest.mode ?? '').toUpperCase());
    root.classList.toggle('on', true);
    head.setAttribute('aria-expanded', String(expanded));
    chevEl.textContent = expanded ? '⌃' : '⌄';

    rows.replaceChildren();
    if (!expanded) {
      for (const op of shown) rows.appendChild(rowFor(op, false));
    }
    rows.hidden = expanded;

    list.hidden = !expanded;
    if (expanded) {
      list.replaceChildren();
      const listed = executionOps.filter((e) => e.category !== 'Execution');
      for (const op of listed) list.appendChild(rowFor(op, true));
      if (!listed.length) list.appendChild(el('div', { className: 'ea-meta', textContent: 'Nothing recorded yet.' }));
    }
    // Keep the card from being a permanent console: once finished and untouched, it folds away after a while. An
    // expanded history stays until they close it.
    hideAt = final && !expanded ? performance.now() + LINGER_MS : 0;
    if (hideAt && !inFrame()) scheduleLinger();
    else clearFrame();
  }

  function el(tag, props = {}) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'textContent') node.textContent = String(v);
      else if (k === 'className') node.className = String(v);
      else node.setAttribute(k, String(v));
    }
    return node;
  }

  function rowFor(op, detailed) {
    const [icon, label, tone] = statusOf(op.status);
    const line = el('div', { className: 'ea-row' });
    line.append(el('span', { className: `ea-ico ${tone}`, textContent: icon, 'aria-hidden': 'true' }));
    line.append(el('span', { className: 'ea-cat', textContent: LABEL[op.category] ?? op.category }));
    const title = el('span', { className: 'ea-title', title: op.summary ? `${op.title} — ${op.summary}` : op.title, textContent: op.title ?? op.tool ?? 'Operation' });
    line.append(title);
    const ms = op.metadata?.durationMs;
    if (Number.isFinite(ms)) line.append(el('span', { className: 'ea-time', textContent: fmtMs(ms) }));
    line.setAttribute('aria-label', `${LABEL[op.category] ?? op.category}: ${op.title ?? op.tool}. ${label}.`);
    if (!detailed) return line;

    const box = el('details', { className: 'ea-op' });
    const sum = el('summary');
    sum.appendChild(line);
    box.appendChild(sum);
    const meta = el('dl', { className: 'ea-meta' });
    const md = op.metadata ?? {};
    for (const [key, labelText, kind] of FIELDS) {
      const value = kind === 'ms' ? fmtMs(md[key]) : key === 'verified' || key === 'changed' ? fmtBool(md[key]) : md[key];
      if (value == null || value === '') continue;
      meta.append(el('dt', { textContent: labelText }), el('dd', { textContent: value }));
    }
    meta.append(el('dt', { textContent: 'Status' }), el('dd', { textContent: label }));
    if (Number.isFinite(op.timestamp)) meta.append(el('dt', { textContent: 'At' }), el('dd', { textContent: new Date(op.timestamp).toLocaleTimeString() }));
    if (md.output) meta.append(el('dt', { textContent: 'Output' }), el('pre', { className: 'ea-out', textContent: md.output }));
    if (meta.childElementCount) box.appendChild(meta);
    return box;
  }

  function scheduleLinger() {
    clearFrame();
    const check = () => {
      frame = 0;
      if (!root.classList.contains('on')) return;
      if (performance.now() >= hideAt) { root.classList.remove('on'); return; }
      frame = requestAnimationFrame(check);
    };
    frame = requestAnimationFrame(check);
  }
  const inFrame = () => !!frame;
  function clearFrame() { if (frame) { cancelAnimationFrame(frame); frame = 0; } }

  function update(msg = {}) {
    if (msg.settings) settings = { show: msg.settings.show !== false, details: msg.settings.details === true };
    if (!settings.show) { clearFrame(); root.classList.remove('on'); return; }
    if (Array.isArray(msg.events)) {
      if (msg.replace) ops.clear();
      for (const e of msg.events) if (e && e.operationId) ops.set(e.operationId, e);
      // Bounded client state too: the server sends at most a couple of hundred, but never let a reconnect grow it.
      if (ops.size > 240) for (const k of [...ops.keys()].slice(0, ops.size - 240)) ops.delete(k);
    }
    const settingsChanged = msg.settings != null;
    if (settingsChanged && settings.details && !stretched) { expanded = true; stretched = true; }
    if (!msg.events && !settingsChanged) return;
    render();
  }

  function toggle() {
    if (!root.classList.contains('on')) return;
    expanded = !expanded;
    render();
  }

  // The ✕ closes the card until the next activity arrives (the header click toggles the history instead).
  function closeCard() {
    expanded = false;
    head.setAttribute('aria-expanded', 'false');
    chevEl.textContent = '⌄';
    hideAt = 0;
    clearFrame();
    root.classList.remove('on');
  }
  closeEl.addEventListener('click', (e) => { e.stopPropagation(); closeCard(); });
  closeEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); closeCard(); } });

  head.addEventListener('click', toggle);
  head.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
    else if (e.key === 'Escape' && expanded) { expanded = false; render(); }
  });
  root.addEventListener('pointerdown', (e) => { if (e.target.closest('details, summary')) e.stopPropagation(); });

  function hit(x, y) {
    if (!root.classList.contains('on')) return false;
    const r = root.getBoundingClientRect();
    return x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2;
  }
  function rect() {
    if (!root.classList.contains('on')) return null;
    const r = root.getBoundingClientRect();
    return [Math.floor(r.left), Math.floor(r.top), Math.ceil(r.width), Math.ceil(r.height)];
  }

  R.executionActivity = {
    update,
    show: () => { if (!ops.size) return; root.classList.add('on'); render(); },
    hide: () => { clearFrame(); root.classList.remove('on'); },
    hit,
    rect,
    /** For tests and the panel-independent overlay: what is on screen now. */
    events: () => [...ops.values()],
  };
  // The overlay asks these before letting a click through (Windows/macOS) or shaping the window (Linux).
  R.activityHit = hit;
  R.activityRect = rect;
})();
