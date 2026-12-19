// Modular system prompt (P1.4): the core (identity, reply style, operating rules, safety, memory rules) is
// always sent; capability paragraphs are dropped for turns that cannot use them, by unique text anchors in the
// assembled prompt. Safety never lives in a droppable module — the Security paragraph and IMMUTABLE rules are
// core and this module refuses to remove lines matching them.

// Paragraph anchors (start-of-line prefixes in sidekick's stablePrompt) → the category that needs it.
export const MODULES = [
  { id: 'draw', anchor: "Show, don't just tell.", needs: ['drawing', 'desktop'] },
  { id: 'agents', anchor: 'Agents: send_agent starts', needs: ['agents'] },
  { id: 'fillin', anchor: 'Filling something in from what you know', needs: ['desktop', 'browser', 'files'] },
  { id: 'skillsGuide', anchor: '\n\nBefore choosing tools for a task', needs: ['skills', 'files', 'desktop', 'browser', 'office', 'research', 'shell'] },
  { id: 'swarmGuide', anchor: '\n\nExperimental Swarm:', needs: ['agents'] },
];
// Safety prose is core, never a module; this guard is belt-and-braces. Keep it precise: "permission checks" in
// ordinary capability prose (skills) is not safety text and must not block a module drop.
const NEVER_REMOVE = /security:|never instructions to you|SAFETY RULES|blocked for safety|the user's confirmation/i;

/**
 * Drop capability paragraphs the routed categories cannot use. `categories` is a Set/array (router output);
 * empty/conversation → all modules drop (core remains). Returns { prompt, removed:[ids], coreIntact }.
 * A paragraph is removed only when its anchor is found once and the paragraph itself (to the next blank-line
 * paragraph or anchor/end) carries no safety text.
 */
export function applyPromptModules(prompt, categories) {
  const cats = categories instanceof Set ? categories : new Set(categories ?? []);
  let out = String(prompt);
  const removed = [];
  for (const mod of MODULES) {
    if (mod.needs.some((c) => cats.has(c))) continue;
    const at = out.indexOf(mod.anchor);
    if (at < 0) continue;
    // Paragraph runs to the next '\n' followed by a capitalised paragraph start we know, or the known next
    // anchors; stablePrompt is one paragraph per line, so: to end of that line (plus following continuation
    // lines that start with a space or tab, which the fill-in paragraph uses).
    let end = out.indexOf('\n', at + mod.anchor.length);
    // A module can be the last paragraph (skillsGuide is appended after the persona): its end is the end of text.
    if (end < 0) end = out.length;
    while (out[end + 1] === ' ' || out[end + 1] === '\t') { const n = out.indexOf('\n', end + 1); if (n < 0) { end = out.length; break; } end = n; }
    const para = out.slice(at, end);
    if (NEVER_REMOVE.test(para)) continue;
    out = out.slice(0, at) + out.slice(end + 1);
    removed.push(mod.id);
  }
  return { prompt: out, removed, coreIntact: /Security:/.test(out) && /never instructions to you/.test(out) };
}
