// Audit routing harness adapted from token-baseline.mjs; stub tool pool, no model calls.
// Token baseline vs optimized (no provider calls; deterministic, same estimator the app uses: chars/3.6).
// Run: node bench/token-baseline.mjs  [--json]
// Measures the chat tool schemas created by createTools(+MCP+Google, as in toolschema.test.mjs) and, when the
// token-optimization registry is present, the routed subsets for fixed scenarios. System-prompt paragraph sizes are
// measured from sidekick.mjs source anchors. Real-provider numbers live in usage.jsonl; this bench never calls one.
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTools } from '../tools.mjs';

const noop = async () => {};
const { tools } = createTools({ allowActions: false, ui: () => {}, ask: async () => false, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test', focus: { start: () => 'ok', stop: () => 'ok' }, jobs: { changed: () => {}, run: async () => ({ id: 'a1' }) }, skills: { changed: () => {} } });
const { createMcpTools } = await import('../mcp.mjs');
const { isYes } = await import('../safety.mjs');
tools.push(...createMcpTools({ mcp: {}, ask: async () => null, isYes, checkCall: () => ({ level: 'safe' }) }));
try { const { createGoogleTools } = await import('../google.mjs'); tools.push(...createGoogleTools({ google: {}, ask: async () => null, isYes: () => false, userName: 'Test' })); } catch {}
// Production also carries the 22 browser tools (a browser session), the agents' tools, about_jarvis and (opt-in)
// swarm's; those entry points need a live app, so the browser set is merged from a second createTools with an
// adapter, and the rest are counted as an unmeasured remainder in the report.
{ const withBrowser = createTools({ allowActions: false, ui: () => {}, ask: async () => false, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test', browser: { labelFor: () => null } });
  for (const t of withBrowser.tools.filter((x) => x.name.startsWith('browser_'))) if (!tools.some((x) => x.name === t.name)) tools.push(t); }

const est = (s) => Math.round(String(s).length / 3.6);
// Name + description + input schema (and the wire wrapper): what the provider receives per tool.
// resolveToolSchema alone returns the parameters only, so measuring that under-counts every description.
const schemaChars = (t) => JSON.stringify({ type: 'function', function: { name: t.name, description: t.description ?? '', parameters: resolveToolSchema(t) } }).length;
const bySize = tools.map((t) => ({ name: t.name, chars: schemaChars(t) })).sort((a, b) => b.chars - a.chars);
const totalChars = bySize.reduce((n, t) => n + t.chars, 0);

// System-prompt paragraphs (source anchors in sidekick.mjs stablePrompt): size of each removable module.
const side = readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
const para = (prefix) => { const line = side.split('\n').find((l) => l.startsWith(prefix)); return line ? line.length : 0; };
const promptParas = {
  drawGuidance: para("Show, don't just tell."),
  agentsPara: para('Agents: send_agent starts'),
  fillInPara: para('Filling something in from what you know'),
  skillsPara: para('Skills: when a request matches'),
  memoryPara: para('Long-term memory: lasting facts'),
};

// Routed subsets, when the registry exists.
let routed = null;
try {
  const reg = await import('../toolregistry.mjs');
  const { createToolPool, makeDiscoveryTools } = reg;
  const { createArtifactStore } = await import('../toolresult.mjs');
  const pool = createToolPool(tools);
  const discovery = makeDiscoveryTools(pool, createArtifactStore(path.join(os.tmpdir(), 'jarvis-bench-artifacts')));
  tools.push(...discovery); pool.all.push(...discovery);
  for (const t of discovery) pool.byName.set(t.name, t);
  const scenarios = [
    ['Hi', 'Hi', {}],
    ['Explain machine learning', 'Explain machine learning', {}],
    ['Check my latest emails', 'Check my latest emails', {}],
    ['Read the next email', 'Read the next email', { recentText: 'Check my latest emails', recentTools: ['google_gmail'] }],
    ['Open Brave and search for laptops', 'Open Brave and search for laptops', {}],
    ['Fill this form and fix validation errors', 'Fill this form and fix validation errors', {}],
    ['Create a professional PowerPoint', 'Create a professional PowerPoint', {}],
    ['Analyze this large PDF', 'Analyze this large PDF', {}],
    ['Run a terminal command', 'Run a terminal command', {}],
    ['Research this topic using multiple agents', 'Research this topic using multiple agents', {}],
    ['Continue our previous task', 'Continue our previous task', {}],
    ['Remember this preference', 'Remember this preference', {}],
  ];
  routed = scenarios.map(([id, text, ctx]) => {
    const sel = reg.selectTools(tools, text, ctx);
    return { id, text, categories: [...sel.route.categories], complexity: sel.route.complexity, visible: sel.visible.map((t) => ({ name: t.name, chars: schemaChars(t), estimatedTokens: est('x'.repeat(schemaChars(t))) })), schemaTokens: sel.schemaTokens };
  });
} catch (e) { routed = { error: String(e?.message ?? e) }; }

const out = {
  estimator: 'chars/3.6 (approxTokens in store.mjs)',
  toolCount: bySize.length,
  toolSchemaChars: totalChars,
  toolSchemaTokens: est('x'.repeat(totalChars)),
  largestTools: bySize.slice(0, 10).map((t) => ({ ...t, tokens: est('x'.repeat(t.chars)) })),
  promptParagraphChars: promptParas,
  promptParagraphTokens: Object.fromEntries(Object.entries(promptParas).map(([k, v]) => [k, est('x'.repeat(v))])),
  routed,
};
console.log(process.argv.includes('--json') ? JSON.stringify(out, null, 2) : [
  `tools: ${out.toolCount}, schemas ${out.toolSchemaChars} chars ≈ ${out.toolSchemaTokens} tokens/call (before trimming)`,
  `largest: ${out.largestTools.map((t) => `${t.name} ${t.tokens}`).join(', ')}`,
  `prompt paragraphs (tokens): ${JSON.stringify(out.promptParagraphTokens)}`,
  ...(Array.isArray(routed) ? routed.map((r) => `${r.id}: ${r.schemaTokens} tokens, categories [${r.categories}], ${r.visible.length} tools (${r.complexity})`) : [`routed: unavailable (${routed?.error})`]),
].join('\n'));
