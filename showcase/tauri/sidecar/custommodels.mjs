// User-defined custom models: any model ID on a built-in provider (OpenAI, Anthropic, Gemini, OpenRouter…)
// or any OpenAI-compatible endpoint (Groq, Together, Fireworks, proxies, local servers…) with its own API key.
// Metadata lives in config.customModels; API keys stay in auth.json (never in settings.json).
import { localAuthStorageKey } from '@kenkaiiii/gg-core';

export const MAX_CUSTOM_MODELS = 32;
export const CUSTOM_ENDPOINT_PROVIDER = 'openai-compat';
const CUSTOM_KEY_PREFIX = 'custom:';
const LOCAL_CUSTOM_PREFIX = 'custom-';
const OK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Normalize an http(s) base URL (no embedded credentials, query or hash). Appends `/v1` only for bare OpenAI-compat hosts. */
export function customBaseUrl(text, { defaultV1 = false } = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
  const path = u.pathname.replace(/\/+$/, '');
  return `${u.origin}${path || (defaultV1 ? '/v1' : '')}`;
}

const okEntry = (m, allowedProviders) => m && typeof m === 'object'
  && typeof m.id === 'string' && OK_ID.test(m.id)
  && typeof m.provider === 'string' && (!allowedProviders || allowedProviders.includes(m.provider))
  && typeof m.modelId === 'string' && m.modelId.trim().length > 0 && !/[\r\n\0]/.test(m.modelId)
  && (m.baseUrl == null || (typeof m.baseUrl === 'string' && customBaseUrl(m.baseUrl) !== null));

/** Clean validated list of custom models from `config.customModels`. */
export function customModelList(saved, allowedProviders = null) {
  if (!Array.isArray(saved)) return [];
  const seen = new Set();
  const out = [];
  for (const m of saved) {
    if (!okEntry(m, allowedProviders) || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push({
      id: m.id,
      provider: m.provider,
      modelId: m.modelId.trim().slice(0, 200),
      label: (typeof m.label === 'string' && m.label.trim() ? m.label.trim() : m.modelId.trim()).slice(0, 60),
      ...(m.baseUrl ? { baseUrl: customBaseUrl(m.baseUrl, { defaultV1: m.provider === CUSTOM_ENDPOINT_PROVIDER }) } : {}),
      images: m.images !== false,
      ownKey: m.provider === CUSTOM_ENDPOINT_PROVIDER || !!m.baseUrl || m.ownKey === true,
      ...(typeof m.keyOf === 'string' && OK_ID.test(m.keyOf) && m.keyOf !== m.id ? { keyOf: m.keyOf } : {}),
    });
    if (out.length >= MAX_CUSTOM_MODELS) break;
  }
  return out;
}

/** The runtime provider ID passed to gg-core / gg-ai (`local` for OpenAI-compatible endpoints). */
export const runtimeProviderOf = (entry) => (entry.provider === CUSTOM_ENDPOINT_PROVIDER ? 'local' : entry.provider);

/** The runtime model ID passed to gg-core / gg-ai (`local/custom-<id>/<modelId>` for OpenAI-compatible endpoints). */
export const runtimeIdOf = (entry) => (entry.provider === CUSTOM_ENDPOINT_PROVIDER
  ? `local/${LOCAL_CUSTOM_PREFIX}${entry.id}/${entry.modelId}`
  : entry.modelId);

/** The auth.json credential key for custom entries that hold their own key/baseUrl, else null (uses the provider's). */
export const storageKeyOf = (entry) => {
  if (entry.provider === CUSTOM_ENDPOINT_PROVIDER) return localAuthStorageKey(`${LOCAL_CUSTOM_PREFIX}${entry.keyOf || entry.id}`);
  return entry.ownKey ? `${CUSTOM_KEY_PREFIX}${entry.id}` : null;
};

/** The local endpoint id (for `auth.setLocalEndpoint` / `auth.removeLocalEndpoint`) when `provider === 'openai-compat'`. */
export const localEndpointIdOf = (entry) => `${LOCAL_CUSTOM_PREFIX}${entry.keyOf || entry.id}`;

/** Build a gg-core ModelInfo object for `registerRuntimeModels`. */
export function toCustomModelInfo(entry) {
  const storageKey = storageKeyOf(entry);
  return {
    id: runtimeIdOf(entry),
    name: entry.label || entry.modelId,
    provider: runtimeProviderOf(entry),
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    supportsThinking: false,
    supportsImages: entry.images !== false,
    supportsVideo: false,
    costTier: 'medium',
    maxThinkingLevel: 'high',
    ...(storageKey ? { authStorageKeys: [storageKey] } : {}),
  };
}

/** Find a custom model matching a runtime `(provider, modelId)`. */
export const findCustomModel = (list, provider, runtimeModelId) => list.find(
  (m) => runtimeProviderOf(m) === provider && runtimeIdOf(m) === runtimeModelId,
) ?? null;

/** Custom models belonging to a runtime provider (`local`, `openai`, `anthropic`, etc.), as ModelInfo objects. */
export const customModelsFor = (list, runtimeProvider) => list
  .filter((m) => runtimeProviderOf(m) === runtimeProvider)
  .map(toCustomModelInfo);

/**
 * Validate and create a new custom model entry + credential action from UI input.
 * Returns `{ entry, key, saveProviderKey }` or `{ error }`.
 */
export function newCustomModel(saved, input = {}, { allowedProviders, providerLabel = (p) => p, hasProviderAuth = () => false } = {}) {
  const list = customModelList(saved, allowedProviders);
  const provider = String(input.provider ?? '').trim();
  if (!provider || (allowedProviders && !allowedProviders.includes(provider))) {
    return { error: 'Pick a provider or API format.' };
  }
  const modelId = String(input.modelId ?? '').trim().replace(/[\r\n\0]+/g, '');
  if (!modelId) return { error: 'Enter a model ID (for example gpt-4o or claude-sonnet-4-5).' };
  if (modelId.length > 200) return { error: 'That model ID is too long.' };

  const rawLabel = String(input.label ?? '').trim().replace(/\s+/g, ' ');
  const label = (rawLabel || modelId).slice(0, 60);

  const isCompat = provider === CUSTOM_ENDPOINT_PROVIDER;
  const rawUrl = String(input.baseUrl ?? '').trim();
  let baseUrl = null;
  if (isCompat) {
    baseUrl = customBaseUrl(rawUrl, { defaultV1: true });
    if (!baseUrl) return { error: 'Enter a valid base URL starting with http:// or https:// (like https://api.groq.com/openai/v1).' };
  } else if (rawUrl) {
    baseUrl = customBaseUrl(rawUrl, { defaultV1: false });
    if (!baseUrl) return { error: 'That base URL doesn\'t look right. It should start with http:// or https://' };
  }

  const key = String(input.key ?? '').trim().slice(0, 1000);
  const ownKey = isCompat || !!baseUrl;
  if (!isCompat && baseUrl && !key) {
    return { error: 'Paste an API key for this custom endpoint.' };
  }
  if (!isCompat && !baseUrl && !key && !hasProviderAuth(provider)) {
    return { error: `Paste an API key for ${providerLabel(provider)}, or connect ${providerLabel(provider)} first.` };
  }

  if (list.length >= MAX_CUSTOM_MODELS) {
    return { error: `You can add up to ${MAX_CUSTOM_MODELS} custom models. Remove one first.` };
  }
  if (list.some((m) => m.provider === provider && m.modelId === modelId && (m.baseUrl ?? '') === (baseUrl ?? ''))) {
    return { error: 'That custom model is already on the list.' };
  }

  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || 'model';
  const taken = new Set(list.map((m) => m.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;

  const entry = {
    id,
    provider,
    modelId,
    label,
    ...(baseUrl ? { baseUrl } : {}),
    images: input.images !== false,
    ownKey,
  };
  return {
    entry,
    key,
    saveProviderKey: !ownKey && !!key,
  };
}

/** Save the credential for a custom model that stores its own key/baseUrl. */
export async function saveCustomCredential(auth, entry, key) {
  if (entry.provider === CUSTOM_ENDPOINT_PROVIDER) {
    await auth.setLocalEndpoint(localEndpointIdOf(entry), entry.baseUrl, key || undefined);
    return;
  }
  if (entry.ownKey) {
    await auth.setCredentials(storageKeyOf(entry), {
      accessToken: key,
      refreshToken: '',
      expiresAt: Date.now() + 100 * 365 * 864e5,
      ...(entry.baseUrl ? { baseUrl: entry.baseUrl } : {}),
    });
  }
}

/** Remove the stored credential for a custom model that stores its own key/baseUrl. */
export async function removeCustomCredential(auth, entry) {
  if (entry.provider === CUSTOM_ENDPOINT_PROVIDER) {
    if (!entry.keyOf) await auth.removeLocalEndpoint(localEndpointIdOf(entry));
    return;
  }
  if (entry.ownKey) {
    await auth.clearCredentials(storageKeyOf(entry));
  }
}
