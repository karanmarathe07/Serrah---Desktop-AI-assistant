// Provider-aware token budgeting (P2.8): profiles, conservative per-provider estimates calibrated against
// actual usage, and the per-complexity history caps the context engine uses. Estimates only ever steer how
// much history/tools we send; the provider's own usage numbers stay the accounting truth (sidekick usage).

// Conservative chars-per-token priors (lower = higher estimate = safer). json/code tokenize denser than prose,
// so a single ratio is never trusted far: calibrate() bends it toward each model's real measured ratio.
const PRIORS = { anthropic: 3.6, openai: 3.9, google: 3.8, xai: 3.5, deepseek: 3.4, local: 3.3 };
const DEFAULT_CPT = 3.4;
const calibrated = new Map(); // `${provider}/${model}` → EMA of actual chars/token

export function charsPerToken(provider = '', model = '') {
  const k = `${provider}/${model}`;
  return calibrated.get(k) ?? PRIORS[provider] ?? DEFAULT_CPT;
}

/** Bend the estimate for one model toward what the provider actually counted. `actualTokens` for `chars` sent. */
export function calibrate(provider, model, chars, actualTokens) {
  if (!(chars > 0) || !(actualTokens > 0)) return;
  const ratio = chars / actualTokens;
  if (!(ratio > 1 && ratio < 12)) return; // implausible: a different payload than we think; ignore
  const k = `${provider}/${model}`, prev = calibrated.get(k);
  calibrated.set(k, prev === undefined ? ratio : prev * 0.7 + ratio * 0.3);
}

/** Estimated tokens for text on a provider/model (see priors). */
export const estimateTokens = (text, { provider = '', model = '' } = {}) =>
  Math.ceil(String(text ?? '').length / charsPerToken(provider, model));

/** Approximate one model input; image payloads and provider-specific framing are not tokenized here. */
export function estimateModelInput(messages, { system = '', schemaChars = 0, provider = '', model = '' } = {}) {
  let hasImage = false;
  const serialized = JSON.stringify(messages ?? [], (key, value) => {
    if (value && typeof value === 'object' && (value.type === 'image' || value.type === 'image_url')) {
      hasImage = true;
      return { type: value.type, omittedImage: true };
    }
    return value;
  });
  const systemIncluded = (messages ?? []).some((m) => m.role === 'system' || m.role === 'developer');
  const chars = serialized.length + (systemIncluded ? 0 : String(system).length) + Math.max(0, schemaChars);
  return { chars, estimatedTokens: estimateTokens('x'.repeat(chars), { provider, model }), imageInputUnestimated: hasImage };
}

// Context-engine strategies (Phase 2, P2): Legacy = pre-optimization behaviour (fitContext only, no stale-live
// stripping or old-result compression); Lean = the balanced defaults; Quota Saver = Lean with tighter caps and
// harder old-result compression. Capabilities are identical under every strategy — only how much history is
// re-sent changes. JARVIS_CONTEXT_STRATEGY (or config.contextStrategy) overrides the profile's strategy.
export const STRATEGIES = {
  legacy: { label: 'Legacy', stripStaleLive: false, compressOldResults: true, oldResultLimit: 1200, capScale: 1.25, workingNote: false },
  lean: { label: 'Lean', stripStaleLive: true, compressOldResults: true, oldResultLimit: 1200, capScale: 1, workingNote: true },
  quota: { label: 'Quota Saver', stripStaleLive: true, compressOldResults: true, oldResultLimit: 600, capScale: 0.5, workingNote: true },
  extended: { label: 'Extended', stripStaleLive: true, compressOldResults: false, oldResultLimit: Infinity, capScale: 2.5, workingNote: true },
};

const PROFILE_ALIASES = { legacy: 'performance', lean: 'balanced', 'quota-saver': 'quota', quota_saver: 'quota', saver: 'quota' };
export const PROFILES = {
  balanced: { label: 'Balanced', strategy: 'lean', stripStaleLive: true, compressOldResults: true, capScale: 1 },
  quota: { label: 'Quota Saver', strategy: 'quota', stripStaleLive: true, compressOldResults: true, capScale: 0.5 },
  performance: { label: 'Performance', strategy: 'legacy', stripStaleLive: false, compressOldResults: true, capScale: 1.25 },
  extended: { label: 'Extended Context', strategy: 'extended', stripStaleLive: true, compressOldResults: false, capScale: 2.5 },
};

/** The active profile: JARVIS_TOKEN_PROFILE wins, then config.tokenProfile, else Balanced. Unknown → Balanced. */
export function tokenProfile(config = {}) {
  const raw = String(process.env.JARVIS_TOKEN_PROFILE || config.tokenProfile || 'balanced').toLowerCase();
  const name = PROFILE_ALIASES[raw] ?? (PROFILES[raw] ? raw : 'balanced');
  const strategyName = String(process.env.JARVIS_CONTEXT_STRATEGY || config.contextStrategy || PROFILES[name].strategy).toLowerCase();
  const strategy = STRATEGIES[strategyName] ? strategyName : PROFILES[name].strategy;
  return { name, ...PROFILES[name], strategy, ...STRATEGIES[strategy] };
}

// Initial history targets per complexity (expandable, never a hard cut of the current exchange).
export const COMPLEXITY_CAPS = { conversation: 4000, simple: 8000, standard: 16000, complex: 32000, extended: Infinity };

/** History token cap for a complexity under a profile; still bounded by the provider window budget upstream. */
export function historyCap(complexity, profile) {
  const base = COMPLEXITY_CAPS[complexity] ?? COMPLEXITY_CAPS.standard;
  return base === Infinity ? Infinity : Math.round(base * (profile?.capScale ?? 1));
}

/** Adaptive model-call budget per complexity (P1.5). Budgets expand when the router sees a bigger task. */
export const CALL_BUDGETS = { conversation: 4, simple: 8, standard: 16, complex: 24, extended: 24 };
export const callBudget = (complexity) => CALL_BUDGETS[complexity] ?? CALL_BUDGETS.standard;

/**
 * Execution budget with justified expansion (P2.5): the base budget for the complexity, expanded only when
 * the task itself signals more stages (several categories, an explicit multi-step/agents/swarm shape, or a
 * long instruction). Expansion is capped and never shrinks a task the router already sized generously.
 */
export function executionBudget(complexity, { categories = 0, multiStep = false, toolsPlanned = 0 } = {}) {
  let budget = callBudget(complexity);
  if (multiStep || categories >= 3) budget = Math.max(budget, 24);
  if (toolsPlanned > 12) budget = Math.max(budget, 32);
  return Math.min(budget, 40);
}

/** Cache-aware profile traits for usage anchoring (P2.8): cached input is still processed input on most
 *  quotas, so budgets count cacheRead/cacheWrite at full weight by default; only `cacheFree` providers
 *  (none assumed by default) may discount them. Never treated as zero-cost silently. */
export const CACHE_WEIGHT = { input: 1, cacheRead: 1, cacheWrite: 1, output: 1 };
export const weightedTokens = (u = {}) =>
  Math.max(0, u.in ?? u.inputTokens ?? 0) * CACHE_WEIGHT.input
  + Math.max(0, u.cacheRead ?? 0) * CACHE_WEIGHT.cacheRead
  + Math.max(0, u.cacheWrite ?? 0) * CACHE_WEIGHT.cacheWrite
  + Math.max(0, u.out ?? u.outputTokens ?? 0) * CACHE_WEIGHT.output;
