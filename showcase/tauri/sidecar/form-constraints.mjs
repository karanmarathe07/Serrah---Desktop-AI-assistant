// Deterministic, local checks for text entered into a form. Never logs or returns input text.
// HTML maxlength is measured in UTF-16 code units. Word counts here use whitespace-delimited
// tokens, so a site's own counting rules and server validation remain authoritative.
export function inspectTextLimit({text, maximum, minimum = 0, unit}) {
  if (typeof text !== 'string' || text.length > 100000) throw new Error('Text must be at most 100000 UTF-16 code units.');
  if (!['words', 'characters'].includes(unit)) throw new Error('The limit unit must be words or characters.');
  if (!Number.isSafeInteger(maximum) || maximum < 0 || !Number.isSafeInteger(minimum) || minimum < 0 || minimum > maximum) throw new Error('Invalid limits.');
  const trimmed = text.trim();
  const words = trimmed ? trimmed.split(/\s+/u).length : 0;
  const characters = text.length;
  const actual = unit === 'words' ? words : characters;
  return {unit, actual, minimum, maximum, withinLimit: actual >= minimum && actual <= maximum, words, characters};
}

const experienceNames = ['work experience', 'professional experience', 'employment history', 'work history', 'experience details'];
const normalized = text => String(text ?? '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function findFormFields({target, controls}) {
  const query = normalized(target);
  if (!query || !Array.isArray(controls) || controls.length > 200) throw new Error('Supply a target and at most 200 controls.');
  const experience = experienceNames.includes(query);
  return controls.map(({id, label, role}) => {
    if (typeof id !== 'string' || id.length > 120 || typeof label !== 'string' || label.length > 300) return null;
    const name = normalized(label);
    const score = name === query ? 100 : experience && experienceNames.includes(name) ? 90 : name.includes(query) && query.length >= 4 ? 60 : 0;
    return score ? {id, label, role:typeof role === 'string' ? role.slice(0, 60) : '', score} : null;
  }).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 8);
}

// Extract only explicit upper limits. Ambiguous numbers and unsupported wording are not guessed.
export function findTextLimits(message) {
  if (typeof message !== 'string' || message.length > 5000) throw new Error('Validation message must be text under 5000 characters.');
  const rules = [
    /\b(?:maximum|max|limit(?:ed)?(?:\s+of)?|no\s+more\s+than|at\s+most|up\s+to)\s*[:=]?\s*(\d{1,6})\s*(words?|characters?|chars?)\b/gi,
    /\b(\d{1,6})\s*(words?|characters?|chars?)\s*(?:maximum|max|limit)\b/gi,
  ];
  const seen = new Set(), limits = [];
  for (const rule of rules) for (const match of message.matchAll(rule)) {
    const maximum = Number(match[1]);
    const unit = /^word/i.test(match[2]) ? 'words' : 'characters';
    const key = `${unit}:${maximum}`;
    if (maximum <= 100000 && !seen.has(key)) { seen.add(key); limits.push({unit, maximum}); }
  }
  return limits.slice(0, 10);
}
