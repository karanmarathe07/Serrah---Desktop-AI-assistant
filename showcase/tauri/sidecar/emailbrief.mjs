// A local, account-isolated daily Gmail briefing. Email text is data, not instructions.
export const localDay = (time = Date.now()) => {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const decode = (result) => {
  const content = typeof result === 'string' ? result : typeof result?.content === 'string' ? result.content : (result?.content ?? []).map((x) => x.text ?? '').join('\n');
  const value = JSON.parse(content);
  if (!Array.isArray(value.threads)) throw new Error('Gmail returned an unexpected search response.');
  return value;
};
const clean = (value, max) => String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export async function emailBrief({ google, emails }) {
  const accounts = google.status().accounts;
  return Promise.all(emails.map(async (email) => {
    const account = accounts.find((a) => a.email.toLowerCase() === email.toLowerCase());
    if (!account || !account.services.gmail) return { email, error: 'Account not connected or Gmail disabled.' };
    try {
      const data = decode(await google.call(account.id, 'search_threads', { query: 'in:inbox is:important is:unread', pageSize: 10 }));
      return { email, threads: data.threads.map((t) => ({ id: clean(t.id, 100), subject: clean(t.subject, 100), sender: clean(typeof t.sender === 'string' ? t.sender : t.sender?.email ?? t.sender?.name, 80), snippet: clean(t.snippet, 160) })), omitted: !!data.omittedContent, nextPage: !!data.nextPageToken };
    } catch (error) { return { email, error: clean(error?.message || 'Unable to retrieve mail.', 180) }; }
  }));
}
