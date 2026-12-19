import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { writeJson } from './store.mjs';

const READ_ONLY = new Set(['read_file', 'list_files', 'search_files', 'web_fetch', 'web_search', 'browser_snapshot', 'browser_get', 'browser_console', 'browser_errors', 'browser_network', 'take_screenshot', 'read_window', 'read_form_field', 'find_window_form_field', 'list_windows', 'list_skills', 'plan_steps', 'check_form_text_limit', 'find_form_field', 'find_form_text_limits']);

export function createRecoveryJournal(file) {
  let initial = [];
  let unreadable = false;
  try {
    initial = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(initial) || !initial.every((entry) => entry && typeof entry.id === 'string' && /^[a-f0-9]{64}$/.test(entry.key) && /^[\w-]{1,120}$/.test(entry.name) && ['started', 'completed', 'failed'].includes(entry.status))) throw new Error('Invalid recovery checkpoint');
  } catch (error) {
    unreadable = error?.code !== 'ENOENT';
    initial = [];
  }
  const previous = new Set(initial.map((entry) => entry.id));
  let entries = initial;
  let writes = Promise.resolve();
  const update = (change) => {
    const next = writes.then(async () => {
      const revised = change(entries);
      if (revised === entries) return;
      await writeJson(file, revised, { strict: true });
      entries = revised;
    });
    writes = next.catch(() => {});
    return next;
  };

  return {
    async begin(name, args, action, request) {
      if ((READ_ONLY.has(name) && !args?.clear) || name === 'review_recovery') return null;
      const key = createHash('sha256').update(action).digest('hex');
      const id = randomUUID();
      await update((current) => {
        if (unreadable || current.length >= 256) throw new Error('Recovery needs review before another action. Use review_recovery to help the user check the earlier work.');
        const prior = current.find((entry) => previous.has(entry.id) && entry.key === key);
        if (prior) throw new Error(prior.status === 'completed'
          ? 'This action completed in the previous session. Continue with the remaining steps.'
          : 'The earlier action may have taken effect. Verify its outcome and ask the user before attempting it again.');
        return [...current, { id, name, key, request, status: 'started' }];
      });
      return id;
    },
    settle(id, status) {
      return id ? update((current) => current.map((entry) => entry.id === id ? { ...entry, status } : entry)) : Promise.resolve();
    },
    finish(request) {
      return update((current) => {
        const active = (entry) => !previous.has(entry.id) && entry.request === request;
        if (!current.some(active) || current.some((entry) => active(entry) && entry.status !== 'completed')) return current;
        return current.filter((entry) => !active(entry));
      });
    },
    summary() {
      if (unreadable) return 'The recovery checkpoint could not be read. Ask the user to check earlier work before continuing.';
      return entries.filter((entry) => previous.has(entry.id)).slice(-20)
        .map(({ name, status }) => `${name}: ${status === 'completed' ? 'completed' : 'outcome needs verification'}`).join('\n');
    },
    async acknowledge() {
      await update((current) => current.filter((entry) => !previous.has(entry.id)));
      previous.clear();
      unreadable = false;
    },
  };
}
