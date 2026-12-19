// Every tool call's outcome, and a stop for loops: Classic, Live and the operator agent run the same tools, so their
// execute is wrapped here once. Each call logs a 'tool_outcome' line (ok or not, whether its result differs from that
// tool's last one, how many identical calls in a row saw nothing change, a short reason): counts only, never what the
// screen showed or what was typed. A screen tool's failure also logs its own words (errorText), with everything quoted
// in them (screen text, what was typed), web addresses, emails and paths taken out. The change signal is the tool's own result (act_in_app's text ends with the window's
// title and controls as they are after the steps; a screenshot's picture), so nothing extra is captured for it.
import { createHash } from 'node:crypto';

// ponytail: identical calls that saw nothing change before the next one is refused. 3 because Eric's Live call
// scrolled a page behind a modal 17 times; a real retry rarely needs more than two. Raise it if real retries get cut off.
export const LOOP_LIMIT = 3;
export const LOOP_MESSAGE = `nothing changed after ${LOOP_LIMIT} tries: stop, take_screenshot, look at what's actually on screen and try a different step (e.g. open the control first), or ask the user.`;

// ponytail: with goals on, the same goal failing twice, or 3 failed act_in_app calls, ends act_in_app for the request.
// Eric's Live call tried one goal (tick Public, then Save) 12 ways in one turn; raise these if real work gets cut off.
export const GOAL_LIMIT = 2;
export const FAIL_LIMIT = 3;
// ponytail: checks that ran nothing (a stale screenshot) that are free per request before they count as failures, so
// take_screenshot then a stale click_at can't alternate forever. Eric's v0.2.9 Live call needed 2 in one turn.
export const RAN_NOTHING_FREE = 3;
export const STUCK_MESSAGE = "these app steps keep failing: stop, take_screenshot once to see what's actually on screen, then either hand it to the operator (send_agent with type operator and a complete brief) or tell the user what's blocking it. No more act_in_app this request.";
// A goal: act_in_app's first click, by its text or id, so rewordings of one attempt count as one. Clicks by screenshot
// pixels (click_at) are one goal, AT, wherever they land.
const AT = 'act_in_app|@pixels';
const goalOf = (name, args) => {
  const s = name === 'act_in_app' && Array.isArray(args?.steps) ? args.steps.find((x) => x?.do === 'click' || x?.do === 'click_text' || x?.do === 'click_at') : null;
  return !s ? null : s.do === 'click_at' ? AT : `${name}|${String(s.text ?? s.id ?? '').trim().toLowerCase()}`;
};

// Select all, or a delete key: a plan that clears what's there.
const wipes = (args) => (Array.isArray(args?.steps) ? args.steps : []).some((x) => x?.do === 'key'
  && /^((cmd|command|meta)\+a|delete|backspace|forward_?delete)$/i.test(String(x.key ?? '').replace(/\s/g, '')));
const sorted = (v) => (Array.isArray(v) ? v.map(sorted)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
/** What makes two calls "the same action": the tool and its arguments, except that scrolls are the same scroll on the
 *  same target whatever the amount. */
export function actionKey(name, args = {}) {
  const steps = args?.steps;
  if (name === 'act_in_app' && Array.isArray(steps) && steps.length && steps.every((s) => s?.do === 'scroll')) {
    return `act_in_app|scroll|${String(args.target ?? 'front').toLowerCase()}|${steps.map((s) => [s.direction ?? 'down', s.text ?? '', s.id ?? '', s.to_end ? 'end' : ''].join(':')).join(',')}`;
  }
  return `${name}|${JSON.stringify(sorted(args ?? {}))}`;
}
// A result's change signal: its text, plus each picture's bytes (a screenshot's text is a fixed caption, so the
// picture is what shows the screen moved).
const signalOf = (raw) => {
  const c = typeof raw === 'string' ? raw : raw?.content ?? '';
  return typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b?.type === 'text' ? b.text : b?.type === 'image' ? `image:${b.data ?? ''}` : '')).join('\n') : '';
};
// Looking is never refused: it is the step the guard itself asks for, and it changes nothing.
const LOOKS = new Set(['take_screenshot']);
// act_in_app without "Now showing:" (the helper sent no controls) says nothing about the screen, so it can't show a loop.
const saysNothing = (name, raw) => name === 'act_in_app' && typeof raw === 'string' && !/\nNow showing: /.test(raw);
const digest = (s) => createHash('sha1').update(String(s)).digest('hex').slice(0, 12);
// Why a call failed, as a short code from the helper's and the tools' error wording: never the message itself, which
// holds screen text and what was asked for. First match wins.
const REASONS = [
  [/^Blocked for safety/, 'blocked'], [/switched off/, 'actions_off'], [/said no/, 'declined'],
  [/^Stopped before (clicking|choosing)/, 'needs_yes'],
  [/Accessibility|Screen Recording permission/, 'permission'],
  [/timed out/i, 'timeout'],
  [/No matching window/i, 'no_window'],
  [/no visible text|no text "/, 'no_visible_text'],
  [/no control with id|id is out of date|No control \d+/, 'stale_id'],
  [/appears \d+ times on screen/, 'ambiguous'],
  [/typed, but the text field still shows|cursor isn't in a text field/, 'not_typed'],
  [/Take a (new )?screenshot( first)?[.,]|Look again first|Call read_window on this window first/, 'needs_look'],
  [/is in front instead of|came to the front|Couldn't bring/, 'wrong_app'],
  [/no text field called|no dropdown called/, 'no_field'],
];
const reasonOf = (msg) => REASONS.find(([re]) => re.test(msg))?.[1] ?? 'error';
// Only inspection calls with no page mutation are eligible for automatic retry.
const RETRYABLE_INSPECTIONS = new Set(['browser_snapshot', 'browser_get', 'browser_console', 'browser_errors', 'browser_network']);
const TRANSIENT_FAILURE = /\b(?:ECONNRESET|ECONNREFUSED|EAI_AGAIN|ETIMEDOUT|EPIPE)\b|socket hang up|connection (?:reset|closed)|temporarily unavailable/i;
const UNSAFE_FAILURE = /said no|declin(?:ed|e)|reject(?:ed|ion)|cancel(?:led|ed|ation)?|abort|permission|denied|blocked|unauthori[sz]ed/i;
function classifyFailure(error) {
  const message = String(error?.message ?? error);
  const code = error?.code ?? error?.cause?.code ?? '';
  const detail = `${code} ${message}`;
  if (/said no|declin(?:ed|e)|\buser rejected\b|cancel(?:led|ed|ation)?|AbortError/i.test(detail) || error?.name === 'AbortError') return 'intervention';
  if (/permission|denied|blocked|switched off|unauthori[sz]ed|\b(?:EACCES|EPERM)\b/i.test(detail)) return 'permission';
  if (/\bETIMEDOUT\b|timed? ?out/i.test(detail) || error?.name === 'TimeoutError') return 'timeout';
  if (/executable missing|command not found|missing from PATH|not recognized as an internal/i.test(detail)) return 'dependency';
  if (/invalid argument|invalid tool parameters|needs a selector|needs the attribute name/i.test(detail) || error?.name === 'ZodError') return 'arguments';
  if (TRANSIENT_FAILURE.test(detail) || /network|fetch failed|ENOTFOUND/i.test(detail)) return 'network';
  return 'tool';
}
async function runInspection(run, receiver, args, ctx, name, log, id, recovery) {
  for (let attempt = 1; ; attempt++) {
    if (attempt > 1) ctx?.signal?.throwIfAborted();
    try {
      return await run.call(receiver, args, ctx);
    } catch (error) {
      const message = String(error?.message ?? error);
      const detail = `${error?.code ?? error?.cause?.code ?? ''} ${message}`;
      if (attempt >= 3 || recovery.retries >= 6 || ctx?.signal?.aborted || !RETRYABLE_INSPECTIONS.has(name) || args?.clear || UNSAFE_FAILURE.test(detail) || !TRANSIENT_FAILURE.test(detail)) throw error;
      recovery.retries++;
      log('recovery_attempt', { id, name, attempt, reason: 'transient_connection' });
      await new Promise((resolve, reject) => {
        const signal = ctx?.signal;
        const timer = setTimeout(done, 150 * 2 ** (attempt - 1));
        function done() { signal?.removeEventListener('abort', cancel); resolve(); }
        function cancel() { clearTimeout(timer); signal?.removeEventListener('abort', cancel); reject(signal.reason ?? new Error('Cancelled')); }
        if (signal?.aborted) cancel();
        else signal?.addEventListener('abort', cancel, { once: true });
      });
    }
  }
}
// The tools whose error wording is Jarvis's own, with what came off the screen or from the model always in quotes.
// Not run_command or the web tools: their errors carry command output and page text.
const SCREEN_TOOLS = new Set(['act_in_app', 'read_window', 'read_form_field', 'take_screenshot', 'list_windows', 'draw']);
/** A failure's words, safe for the log, at most 200 characters. Out: everything from a message's first quote to its
 *  last (quoted text can hold quotes of its own, 5' 11" tall), and all after a quote left open; the user's name before
 *  "said no"; a window target, password lengths and key names; web addresses, domains, emails and paths. */
export const errorText = (msg) => String(msg)
  .replace(/[“”]/g, '"')
  .replace(/"[\s\S]*"|"[^"]*$/, '"…"')
  .replace(/'[^'\s][^']*?'(?=[\s.,:;)]|$)/g, "'…'")
  .replace(/^[^,.:"]*? said no\b/, '… said no')
  .replace(/(No matching window is open for )[^.]+\./, '$1….')
  .replace(/(the password field shows )[^.]*\./, '$1…')
  .replace(/(unknown (?:key|action) ).*$/, '$1…')
  .replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, '[url]')
  .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
  .replace(/\b[A-Za-z]:\\\S+/g, '[path]')
  .replace(/(^|[\s(])~?\/[^\s,;)]+/g, '$1[path]')
  .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi, '[domain]')
  .replace(/\s+/g, ' ').trim().slice(0, 200);
// Escape (closing a menu or popup that came up) is never what got stuck: a plan of just that, and waits, always runs.
const harmless = (args) => Array.isArray(args?.steps) && args.steps.length > 0 && args.steps.some((x) => x?.do === 'key')
  && args.steps.every((x) => x?.do === 'wait' || (x?.do === 'key' && /^(escape|esc)$/i.test(String(x.key ?? '').trim())));

// Only compare scrolls for the same app and target. Without a returned accessibility
// state we cannot distinguish a cycle from legitimate scrolling, so don't infer one.
function scrollCycleAction(name, args) {
  const steps = args?.steps;
  if (name !== 'act_in_app' || !Array.isArray(steps) || steps.length !== 1 || steps[0]?.do !== 'scroll') return null;
  const step = steps[0], direction = String(step.direction ?? 'down').toLowerCase();
  if (!['up', 'down', 'left', 'right'].includes(direction)) return null;
  return {target: digest(JSON.stringify([args.target ?? 'front', step.id ?? '', step.text ?? '', step.to_end ?? false])), direction};
}
const opposite = (a, b) => (a === 'up' && b === 'down') || (a === 'down' && b === 'up') || (a === 'left' && b === 'right') || (a === 'right' && b === 'left');
export const SCROLL_CYCLE_MESSAGE = 'Repeated scrolling returned to the same two views. Stop scrolling, inspect the relevant field and validation message, and use a different strategy or ask the user.';

/** Wraps each tool's execute in place (tools added later aren't wrapped) and returns the same array. request: the
 *  current request's number (a Classic message or a Live turn); the repeat count starts over with each new one.
 *  goals: also stop failing act_in_app by goal and count (GOAL_LIMIT, FAIL_LIMIT); off for the operator agent, whose
 *  whole job is one request. */
export function guardTools(tools, { log = () => {}, activity = null, request = () => 0, goals = false, journal, acquire = null } = {}) {
  const observer = log;
  let last = null; // the latest call that ran in this request: { key, sig, same, req }
  let cycle = {req: null, entries: [], same: []};
  let fails = { req: null, n: 0, by: new Map(), free: 0 }; // failed act_in_app calls this request, in all and by goal
  const lastSig = new Map(); // tool name → its latest result's digest
  const exitCodeOf = (error) => { const m = String(error?.message ?? '').match(/^Exit (-?\d+)\b/); return m ? Number(m[1]) : undefined; };
  const outputOf = (error) => { const s = String(error?.message ?? ''); const i = s.indexOf('\n'); return i >= 0 ? s.slice(i + 1) : ''; };
  let recovery;
  for (const t of tools) {
    const run = t.execute;
    if (typeof run !== 'function' || run.guarded) continue;
    t.execute = async function execute(args, ctx) {
      const key = actionKey(t.name, args), id = ctx?.toolCallId, t0 = Date.now(), req = request();
      if (cycle.req !== req) cycle = {req, entries: [], same: []};
      const currentCycle = cycle;
      const scroll = scrollCycleAction(t.name, args);
      // The daily log and the execution trace get the same milestones; only the trace gets bounded, sanitized previews
      // of a terminal command's output (execution-trace.mjs removes secrets again on its side).
      const log = (kind, data, extra) => {
        const payload = { ...data, turn: req };
        try { observer(kind, payload); } catch {}
        // The trace also gets the call's arguments, so its title can say what the tool is really doing; the sanitizer
        // keeps only allowlisted fields from them.
        if (activity) { try { activity(kind, { ...payload, ...(extra ?? {}), args }); } catch {} }
      };
      if (!recovery || recovery.req !== req) recovery = { req, held: new Set(), calls: 0, retries: 0 };
      const current = recovery;
      const fingerprint = digest(key);
      if (current.held.has(fingerprint) || (goals && ++current.calls > 60)) {
        log('tool_outcome', { id, name: t.name, ok: false, reason: 'recovery_stop' });
        throw new Error('Stopped this recovery. Check the previous outcome and ask the user before taking another action.');
      }
      if (last && last.req !== req) last = null;
      const history = currentCycle.entries;
      const repeated = currentCycle.same;
      if (scroll && repeated.length === 3 && repeated.every(entry => entry.target === scroll.target && entry.direction === scroll.direction && entry.sig === repeated[0].sig)) {
        log('tool_outcome', {id, name:t.name, ok:false, reason:'loop_guard', same:3});
        throw new Error(LOOP_MESSAGE);
      }
      if (scroll && history.length === 4 && history.every(entry => entry.target === scroll.target)
          && history[0].direction === history[2].direction && history[1].direction === history[3].direction
          && opposite(history[0].direction, history[1].direction) && scroll.direction === history[0].direction
          && history[0].sig === history[2].sig && history[1].sig === history[3].sig) {
        log('tool_outcome', { id, name:t.name, ok:false, reason:'scroll_cycle' });
        throw new Error(SCROLL_CYCLE_MESSAGE);
      }
      if (last?.key === key && last.same >= LOOP_LIMIT && !LOOKS.has(t.name)) {
        log('tool_outcome', { id, name: t.name, ok: false, reason: 'loop_guard', same: last.same });
        throw new Error(LOOP_MESSAGE);
      }
      const goal = goals ? goalOf(t.name, args) : null;
      if (fails.req !== req) fails = { req, n: 0, by: new Map(), pixels: 0, free: 0 };
      const mine = fails; // counted into the request this call started in, even if it ends in a later one
      // FAIL_LIMIT spent on words or ids still leaves clicking by pixels GOAL_LIMIT tries in all (worked or not: a
      // click_at rarely fails): a canvas page (Google Docs) has no words for click_text to find, and a click_at from a
      // fresh screenshot is a different way in. Never one that selects all or deletes: stuck is no time to wipe a page.
      const stuck = fails.n >= FAIL_LIMIT;
      if (goals && t.name === 'act_in_app' && !harmless(args) && ((stuck && (goal !== AT || fails.pixels >= GOAL_LIMIT || wipes(args))) || (goal && (fails.by.get(goal) ?? 0) >= GOAL_LIMIT))) {
        log('tool_outcome', { id, name: t.name, ok: false, reason: 'loop_guard', fails: fails.n });
        throw new Error(STUCK_MESSAGE);
      }
      if (goals && stuck && goal === AT) fails.pixels++;
      const cancelledBeforeCall = ctx?.signal?.aborted;
      const terminal = t.name === 'run_command' ? { command: args?.command } : null;
      try { log('tool_started', { id, name: t.name }, terminal); } catch {}
      let raw, err = null;
      let receipt;
      let release;
      try {
        if (journal) {
          ctx?.signal?.throwIfAborted();
          receipt = await journal.begin(t.name, args, `${t.name}|${JSON.stringify(sorted(args ?? {}))}`, req);
          ctx?.signal?.throwIfAborted();
        }
        if (acquire) { release = await acquire(t.name, args, ctx); ctx?.signal?.throwIfAborted(); }
        raw = await runInspection(run, this, args, ctx, t.name, log, id, current);
      } catch (e) { err = e; }
      finally { try { await release?.(); } catch (e) { err ??= e; } }
      const failure = err ?? (raw?.isError === true ? new Error(signalOf(raw) || 'Tool reported failure') : null);
      if (!ctx?.signal?.aborted && scroll && !failure && !saysNothing(t.name, raw)) {
        const entry = {...scroll, sig:digest(signalOf(raw).split('\nNow showing: ').at(-1))};
        currentCycle.entries.push(entry);
        currentCycle.entries = currentCycle.entries.slice(-4);
        currentCycle.same.push(entry);
        currentCycle.same = currentCycle.same.slice(-3);
      } else if (!ctx?.signal?.aborted) {
        if (LOOKS.has(t.name)) currentCycle.same = [];
        else if (t.name !== 'read_window' && t.name !== 'list_windows') { currentCycle.entries = []; currentCycle.same = []; }
      }
      if (receipt) {
        try { await journal.settle(receipt, failure || ctx?.signal?.aborted ? 'failed' : 'completed'); }
        catch { log('recovery_checkpoint_error', { id, name: t.name }); }
      }
      const category = failure && classifyFailure(failure);
      const inspection = RETRYABLE_INSPECTIONS.has(t.name) && !args?.clear;
      if (!cancelledBeforeCall && (category === 'intervention' || (!inspection && (ctx?.signal?.aborted || category === 'network' || category === 'timeout')))) current.held.add(fingerprint);
      if (ctx?.signal?.aborted) log('tool_outcome', { id, name: t.name, ok: false, reason: 'aborted', ms: Date.now() - t0 });
      else {
        const blind = !failure && saysNothing(t.name, raw);
        const sig = failure ? `error:${digest(failure.message ?? failure)}` : digest(signalOf(raw));
        const prev = blind ? null : lastSig.get(t.name);
        const same = !blind && last?.key === key && last.sig === sig ? last.same + 1 : 1;
        last = { key, sig, same, req };
        if (!failure && !blind) lastSig.set(t.name, sig);
        const msg = String(err?.message ?? err);
        const preview = terminal ? { ...terminal, exitCode: failure ? exitCodeOf(failure) : 0, output: failure ? (exitCodeOf(failure) !== undefined ? outputOf(failure) : '') : (typeof raw === 'string' ? raw : '') } : undefined;
        log('tool_outcome', { id, name: t.name, ok: !failure, changed: failure || prev == null ? null : sig !== prev, same, ms: Date.now() - t0, ...(failure ? { reason: reasonOf(String(failure.message ?? failure)), category, ...(SCREEN_TOOLS.has(t.name) ? { error: errorText(msg) } : {}) } : {}) }, preview);
      }
      // A goal that worked starts over (every page of a wizard ends in "Next": one goal, many pages). A check that
      // stopped the call before anything ran (ranNothing: the screenshot was out of date) isn't a try at it, for the first RAN_NOTHING_FREE in a request.
      if (goals && t.name === 'act_in_app' && !ctx?.signal?.aborted && !(err?.ranNothing && mine.free++ < RAN_NOTHING_FREE)) { if (err) { mine.n++; if (goal) mine.by.set(goal, (mine.by.get(goal) ?? 0) + 1); } else if (goal) mine.by.delete(goal); }
      if (err) throw err;
      return raw;
    };
    t.execute.guarded = true;
  }
  return tools;
}
