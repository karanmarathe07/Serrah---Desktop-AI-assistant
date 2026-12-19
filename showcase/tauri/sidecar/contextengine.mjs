// Intelligent context management (P0.2): five layers assembled before every model call (inside
// transformContext, after fitContext+withLive in sidekick.mjs). Operates on copies only — the durable session
// (original conversation, folded archive, checkpoints) is never mutated here, and tool-call/result pairing is
// preserved (messages are rewritten in place, never dropped or reordered).
//   Core              identity/safety/current request: always intact (system prompt is outside this function).
//   Recent            the newest exchanges verbatim.
//   Working memory    objectives, recent errors, tools in play — extracted deterministically, appended compactly
//                     to the newest user message only when there is something live to carry.
//   Long-term memory  retrieved by memoryrank.mjs into the live block (sidekick), not duplicated here.
//   Artifacts         full outputs behind read_artifact references (toolresult.mjs).
// Obsolete live-state/memory copies in older user messages are stripped from the model-facing copy (the newest
// carries the current one); older long tool results compress to head/errors/tail with their artifact ids kept.
import { compressText } from './toolresult.mjs';
import { estimateTokens, historyCap } from './tokenbudget.mjs';

export const LIVE_RE = /<live-state>[\s\S]*?<\/live-state>\n*\n?/g;

// When older live blocks will be stripped, the newest block must carry even unchanged memory.
export const shouldSendLiveMemory = (signature, carried, stripOlder) => stripOlder || signature !== carried;

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p?.text ?? p?.content ?? '').join(' ') : '');
const msgChars = (m) => (m.role === 'tool' ? m.content.reduce((n, r) => n + textOf(r.content).length, 0) : textOf(m.content).length);

/** Strip live blocks from every user message except the last one (which sidekick just refreshed). */
export function stripStaleLive(msgs) {
  let lastUser = -1;
  msgs.forEach((m, i) => { if (m.role === 'user') lastUser = i; });
  return msgs.map((m, i) => {
    if (i === lastUser || m.role !== 'user' || !LIVE_RE.test(textOf(m.content))) { LIVE_RE.lastIndex = 0; return m; }
    LIVE_RE.lastIndex = 0;
    if (typeof m.content === 'string') return { ...m, content: m.content.replace(LIVE_RE, '') };
    return { ...m, content: m.content.map((p, j) => (j === 0 && p?.type === 'text' ? { ...p, text: p.text.replace(LIVE_RE, '') } : p)) };
  });
}

/**
 * Compress tool results from before the newest request: by then their detail has been answered from, so the
 * model-facing copy keeps the shape (first line, errors, tail) and the artifact id when one was recorded.
 * Results already carrying a "[Compressed:" note are left alone (the original is stored). Pairing untouched.
 */
export function compressOldResults(msgs, { limit = 1200, store = null } = {}) {
  let current = -1;
  msgs.forEach((m, i) => { if (m.role === 'user') current = i; });
  const names = new Map();
  for (const m of msgs) if (m.role === 'assistant' && Array.isArray(m.content)) for (const p of m.content) if (p?.type === 'tool_call') names.set(p.id, p.name);
  return msgs.map((m, i) => {
    if (i >= current || m.role !== 'tool') return m;
    let changed = false;
    const content = m.content.map((r) => {
      const t = textOf(r.content);
      // Error results are active evidence: never pruned here (the live transformer already kept their lines).
      if (r.isError || /\b(error|failed|failure|exception|traceback|warning|denied|blocked|fatal|invalid|timed out)\b/i.test(t) || t.length <= limit || t.includes('[Compressed:') || t.includes('artifact ') || !store?.store) return r;
      // Never discard non-text blocks such as screenshots while converting a result.
      if (Array.isArray(r.content) && (r.content.length !== 1 || r.content[0]?.type !== 'text')) return r;
      const c = compressText(t, { limit });
      if (!c.compressed) return r;
      let id;
      try { id = store.store(t); } catch { return r; }
      if (!/^[a-f0-9]{16}$/.test(id ?? '')) return r;
      changed = true;
      const note = `\n[Older ${names.get(r.toolCallId) ?? 'tool'} result trimmed for context; full untrusted original: artifact ${id}, use read_artifact.]`;
      return typeof r.content === 'string' ? { ...r, content: c.text + note } : { ...r, content: [{ type: 'text', text: c.text + note }] };
    });
    return changed ? { ...m, content } : m;
  });
}

/** Deterministic working-memory extraction: objective (newest request), tools in play, recent errors, plus the
 *  structured handles a later turn may need (artifact ids, commitment/fact refs) so they survive compression. */
export function workingMemory(msgs) {
  let objective = '', lastUserAt = -1;
  const liveRe = new RegExp(LIVE_RE.source, 'g');
  msgs.forEach((m, i) => { if (m.role === 'user') { objective = textOf(m.content).replace(liveRe, '').trim().slice(0, 200); lastUserAt = i; } });
  const tools = new Set(), errors = [], artifacts = [], refs = [];
  for (let i = Math.max(0, msgs.length - 24); i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === 'assistant' && Array.isArray(m.content)) for (const p of m.content) if (p?.type === 'tool_call') tools.add(p.name);
    if (m.role === 'tool') for (const r of m.content) if (r.isError) errors.push(textOf(r.content).replace(/\s+/g, ' ').slice(0, 120));
    const t = textOf(m.content);
    for (const hit of t.matchAll(/artifact ([a-f0-9]{16})/g)) artifacts.push(hit[1]);
    for (const hit of t.matchAll(/\b[cf][a-z0-9]{5,}\b/g)) refs.push(hit[0]);
  }
  return {
    objective, lastUserAt,
    toolsInPlay: [...tools].slice(-8),
    recentErrors: errors.slice(-3),
    artifacts: [...new Set(artifacts)].slice(-8),
    refs: [...new Set(refs)].slice(-12),
  };
}

const approxMsgTokens = (m, opts) => estimateTokens('x'.repeat(msgChars(m)), opts);

/**
 * On-demand history retrieval (P2.3): BM25-flavoured scoring over message texts — local, deterministic, no
 * model call. Returns the best-matching messages (newest wins a near-tie) with a short snippet; callers keep
 * the durable history untouched and only pull these passages into the current context.
 */
export function searchMessages(msgs, query, { limit = 8 } = {}) {
  const terms = [...new Set(String(query ?? '').toLowerCase().match(/[a-z0-9]{2,}/g) ?? [])];
  if (!terms.length || !Array.isArray(msgs)) return [];
  const docs = msgs.map((m, i) => ({ m, i, text: textOf(m.content).replace(/\s+/g, ' ').trim(), words: (textOf(m.content).toLowerCase().match(/[a-z0-9]{2,}/g) ?? []) }));
  const N = Math.max(1, docs.length);
  const df = new Map(terms.map((t) => [t, docs.filter((d) => d.words.includes(t)).length]));
  const avgLen = Math.max(1, docs.reduce((n, d) => n + d.words.length, 0) / N);
  const scored = docs.map((d) => {
    let score = 0;
    for (const t of terms) {
      const tf = d.words.filter((w) => w === t).length;
      if (!tf) continue;
      const idf = Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5));
      score += idf * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * d.words.length / avgLen));
    }
    return { ...d, score };
  }).filter((d) => d.score > 0 && d.text).sort((a, b) => b.score - a.score || b.i - a.i);
  return scored.slice(0, limit).map((d) => ({
    index: d.i, role: d.m.role, score: Math.round(d.score * 100) / 100,
    text: d.text.length > 400 ? `${d.text.slice(0, 200)} … ${d.text.slice(-180)}` : d.text,
  }));
}

/**
 * Assemble the model-facing context. profile: tokenProfile(); complexity from the router. The history cap is
 * expandable: messages after the newest user request are never compressed, and fitContext's budget (applied
 * before this) remains the hard safety net. Returns { messages, diagnostics } — diagnostics are estimates,
 * labelled estimatedTokens, for usage.jsonl (never silently presented as provider totals).
 */
export function assembleContext(msgs, { complexity = 'standard', profile = null, windowBudgetTokens = Infinity, provider = '', model = '', artifactStore = null } = {}) {
  let out = msgs;
  // Pluggable strategy (tokenbudget.STRATEGIES): Legacy skips every transform here (fitContext upstream is the
  // only trim); Lean strips + compresses; Quota Saver compresses old results harder. Profiles without an
  // explicit strategy fall back to their strip/compress flags.
  const strategy = profile?.strategy ?? (profile?.stripStaleLive === false && profile?.compressOldResults === false ? 'legacy' : 'lean');
  const stripped = strategy === 'legacy' ? false : profile?.stripStaleLive !== false;
  const oldLimit = strategy === 'quota' ? 600 : (profile?.oldResultLimit === Infinity || profile?.oldResultLimit === undefined ? 1200 : profile.oldResultLimit);
  const beforeChars = out.reduce((n, m) => n + msgChars(m), 0);
  if (stripped) out = stripStaleLive(out);
  if (strategy !== 'legacy' && strategy !== 'extended' && profile?.compressOldResults !== false) out = compressOldResults(out, { limit: oldLimit, store: artifactStore });
  const wm = workingMemory(out);
  // Working-memory layer: only when work is genuinely in flight (recent errors, or tools used since the newest
  // request) — a bare greeting must not acquire a preamble.
  const inFlight = strategy !== 'legacy' && (wm.recentErrors.length > 0 || out.slice(wm.lastUserAt + 1).some((m) => m.role === 'assistant'));
  if (inFlight && wm.lastUserAt >= 0 && out[wm.lastUserAt]) {
    const note = `\n[Working context: objective and state so far are in this conversation; tools in play: ${wm.toolsInPlay.join(', ') || 'none'}${wm.recentErrors.length ? `; recent errors: ${wm.recentErrors.join(' | ')}` : ''}${wm.artifacts.length ? `; stored results: ${wm.artifacts.join(', ')}` : ''}. Compressed results keep artifact ids for read_artifact.]`;
    const m = out[wm.lastUserAt];
    out = out.map((x, i) => (i === wm.lastUserAt
      ? { ...x, content: typeof x.content === 'string' ? x.content + note : [...x.content, { type: 'text', text: note }] }
      : x));
  }
  const cap = Math.min(historyCap(complexity, profile), windowBudgetTokens === Infinity ? Infinity : windowBudgetTokens);
  const estOpts = { provider, model };
  const estTokens = out.reduce((n, m) => n + approxMsgTokens(m, estOpts), 0);
  const estBefore = estimateTokens('x'.repeat(beforeChars), estOpts);
  return {
    messages: out,
    diagnostics: {
      strategy,
      estimatedHistoryTokens: estTokens,
      estimatedHistoryChars: out.reduce((n, m) => n + msgChars(m), 0),
      estimatedSavingsTokens: Math.max(0, estBefore - estTokens),
      capTokens: cap === Infinity ? null : cap,
      overCap: cap !== Infinity && estTokens > cap,
      strippedLive: stripped,
      workingMemory: { toolsInPlay: wm.toolsInPlay, recentErrors: wm.recentErrors.length, artifacts: wm.artifacts.length, refs: wm.refs.length },
    },
  };
}

/** Incremental compaction support (P0.2): the fold summary is merged, not rebuilt — planFold already keeps the
 *  earlier summary and folds only the slice before the keep-window. This helper extracts the structured facts
 *  the fold must not lose (ids, named errors, commitments references) so the fold prompt stays small. */
export function foldPreserve(messages) {
  const keep = [];
  for (const m of messages) {
    const t = textOf(m.content);
    for (const hit of t.matchAll(/\b[cf][a-z0-9]{5,}\b|\bartifact [a-f0-9]{16}\b/g)) keep.push(hit[0]);
  }
  return [...new Set(keep)].slice(0, 40);
}
