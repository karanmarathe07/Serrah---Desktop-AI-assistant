// Manual live verification: output account and retrieval status only, never tokens or mail content.
import { createSecrets } from '../secrets.mjs';
import { DIR } from '../store.mjs';
import { createGoogleAccounts } from '../google.mjs';

const wanted = process.argv.slice(2).map((s) => s.toLowerCase());
if (!wanted.length) throw new Error('Provide the account email addresses to verify.');
const google = createGoogleAccounts({ secrets: createSecrets({ dataDir: DIR }), onElicit: async () => ({ action: 'decline' }) });
try {
  for (const email of wanted) {
    const a = google.status().accounts.find((x) => x.email.toLowerCase() === email);
    if (!a) { console.log(`${email}: not connected`); continue; }
    try {
      const result = await google.call(a.id, 'search_threads', { query: 'in:inbox', pageSize: 1 });
      const text = typeof result === 'string' ? result : typeof result?.content === 'string' ? result.content : (result?.content ?? []).map((v) => v.text ?? '').join('\n');
      let data; try { data = JSON.parse(text); } catch { data = null; }
      const threads = data?.threads ?? data?.result?.threads;
      console.log(`${email}: ${Array.isArray(threads) ? `${threads.length} thread(s)` : 'unrecognized response'}; content not printed`);
      if (threads?.[0]?.id) {
        const thread = await google.call(a.id, 'get_thread', { threadId: threads[0].id });
        const body = typeof thread === 'string' ? thread : typeof thread?.content === 'string' ? thread.content : (thread?.content ?? []).map((v) => v.text ?? '').join('\n');
        let parsed; try { parsed = JSON.parse(body); } catch { parsed = null; }
        const messages = parsed?.messages ?? parsed?.thread?.messages;
        console.log(`${email}: ${Array.isArray(messages) ? `${messages.length} message(s) retrieved` : 'thread response was not recognized'}; content not printed`);
      }
    } catch (e) { console.log(`${email}: retrieval failed: ${String(e.message).slice(0, 400)}`); }
  }
} finally { await google.dispose(); }
