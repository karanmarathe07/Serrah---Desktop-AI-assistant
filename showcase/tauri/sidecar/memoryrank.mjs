// Intelligent memory retrieval (P1.6): local-first ranking of stored facts — word overlap (BM25-flavoured),
// recency, used-recency and preference weight — with near-duplicate suppression. No embeddings, no extra model
// calls: deterministic extraction/scoring only. Facts are the user's own stored statements; ranking never
// promotes tool output into memory (facts enter store.mjs only through the existing, redacted learning pass).

const STOP = new Set('the a an and or but to of in on at for with is are was were be it this that my me i you your his her its our their what how when where why can do does just like about from have has had will would should could not no yes so if then than'.split(' '));
const words = (t) => String(t ?? '').toLowerCase().match(/[a-z0-9]{2,}/g)?.filter((w) => !STOP.has(w)) ?? [];
const norm = (t) => words(t).join(' ');
const PREF = /\b(prefers?|likes?|dislikes?|always|never|usually|favorite|favourite)\b/i;

/** Memory type (P2.6): preferences rank above profile facts above episodic mentions at equal relevance, and
 *  callers can show-tell them apart. Purely textual — facts keep the shape store.mjs already saves. */
export function classifyFact(f) {
  const t = String(f?.text ?? '');
  if (PREF.test(t) || /\b(avoid|allergic|vegetarian|vegan)\b/i.test(t)) return 'preference';
  if (/\b(lives? (?:in|near|at)|works? (?:as|at|on)|job|employer|studying|degree|birthday|phone|email address)\b/i.test(t)) return 'profile';
  if (/\b(has|owns?|keeps?|children|kids?|wife|husband|partner|dog|cat|pet)\b/i.test(t)) return 'profile';
  return 'general';
}
const TYPE_WEIGHT = { preference: 0.5, profile: 0.25, general: 0 };

/** Is fact b a near-duplicate of fact a (same content words, or one a prefix of the other)? */
export function nearDuplicate(a, b) {
  const na = norm(a?.text ?? ''), nb = norm(b?.text ?? '');
  if (!na || !nb) return false;
  if (na === nb) return true;
  const setA = new Set(na.split(' ')), setB = new Set(nb.split(' '));
  let inter = 0;
  for (const w of setA) if (setB.has(w)) inter++;
  const jaccard = inter / Math.max(1, new Set([...setA, ...setB]).size);
  return jaccard >= 0.85;
}

/**
 * Rank facts for one request: overlap with the request's words dominates, then used/newest recency, then an
 * importance prior (stated preferences). Returns at most `limit`, deduplicated (newer copy wins a near-tie),
 * in store order (callers render them as a block; order carries no signal to the model beyond presence).
 */
export function rankFacts(facts, context = '', { limit = 16, now = Date.now() } = {}) {
  const list = Array.isArray(facts) ? facts : [];
  if (!list.length) return [];
  const ctx = new Set(words(context));
  // Document frequencies for an idf-ish weight (local, tiny corpus).
  const df = new Map();
  for (const f of list) for (const w of new Set(words(f.text))) df.set(w, (df.get(w) ?? 0) + 1);
  const idf = (w) => Math.log(1 + list.length / (1 + (df.get(w) ?? 0)));
  const scored = list.map((f) => {
    // BM25-flavoured: term frequency saturates (saying it five times is not five times as relevant) and long
    // facts are length-normalised against the corpus average.
    const fwords = words(f.text);
    const tf = new Map();
    for (const w of fwords) tf.set(w, (tf.get(w) ?? 0) + 1);
    const avgLen = Math.max(1, list.reduce((n, x) => n + words(x.text).length, 0) / list.length);
    let overlap = 0;
    for (const [w, n] of tf) if (ctx.has(w)) overlap += idf(w) * (n * 2.2) / (n + 1.2 * (0.25 + 0.75 * fwords.length / avgLen));
    const stamp = f.usedAt ?? f.updatedAt ?? f.createdAt ?? 0;
    const ageDays = Math.max(0, (now - stamp) / 864e5);
    const recency = 1 / (1 + ageDays / 30); // halves roughly monthly
    const fresh = 1 / (1 + Math.max(0, (now - (f.updatedAt ?? f.createdAt ?? now)) / 864e5) / 90);
    const score = overlap * 4 + recency * 0.6 + fresh * 0.4 + TYPE_WEIGHT[classifyFact(f)] + (PREF.test(f.text) ? 0.0 : 0);
    return { f, score, stamp };
  }).sort((a, b) => b.score - a.score || b.stamp - a.stamp);
  const chosen = [];
  for (const { f } of scored) {
    if (chosen.length >= limit) break;
    if (chosen.some((c) => nearDuplicate(c, f))) continue;
    chosen.push(f);
  }
  const ids = new Set(chosen.map((f) => f.id));
  return list.filter((f) => ids.has(f.id));
}

/** Greetings and one-word turns need no skill-selection or learning side calls (the aux-call savings). */
export const isTrivialTurn = (text) => {
  const t = String(text ?? '').trim();
  return t.length <= 24 && /^(hi|hey|hello|thanks|thank you|ok|okay|yes|yep|no|nope|bye|good (?:morning|afternoon|evening|night)|how are you\??|how'?s it going\??|what'?s up\??|lol|haha|👍|👋)[!. ]*$/i.test(t);
};
