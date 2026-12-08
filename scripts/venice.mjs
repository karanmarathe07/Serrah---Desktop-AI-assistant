// Venice AI client. OpenAI-compatible, so this is a plain fetch wrapper — no SDK needed.
// The key is read from VENICE_API_KEY at call time and never stored in source.
const BASE_URL = process.env.VENICE_BASE_URL || 'https://api.venice.ai/api/v1';
const DEFAULT_MODEL = process.env.VENICE_MODEL || 'zai-org-glm-5-2';

function key() {
  const value = process.env.VENICE_API_KEY;
  if (!value) throw new Error('VENICE_API_KEY is not set. Put it in .env and run node with --env-file=.env');
  return value;
}

async function request(path, init = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    signal: AbortSignal.timeout(60_000),
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key()}`,
      ...init.headers,
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Venice ${res.status} ${path}: ${text.slice(0, 600)}`);
  return JSON.parse(text);
}

// POST /chat/completions
export async function chat(messages, { model = DEFAULT_MODEL, temperature, maxTokens, ...rest } = {}) {
  return request('/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model,
      messages,
      ...(temperature === undefined ? {} : { temperature }),
      ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }),
      ...rest,
    }),
  });
}

// GET /models — useful for checking the model id and what is enabled on the account.
export async function models() {
  return request('/models');
}

export { BASE_URL, DEFAULT_MODEL };
