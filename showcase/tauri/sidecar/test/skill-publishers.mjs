// Opt-in network check. Uses a temporary catalog and the production install/use/command tools.
// The approved operations below are fixed by this test; publisher text cannot choose a command.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const target = process.argv[2];
if (!['browser', 'gmail', 'react'].includes(target)) throw new Error('Select browser, gmail or react.');
const scratch = await mkdtemp(path.join(os.tmpdir(), 'serrah-publisher-'));
process.env.JARVIS_DATA_DIR = scratch;
process.env.JARVIS_SKILL_RUNTIME = '1';
const session = 'serrah-test-' + process.pid;
try {
  const { createTools } = await import('../tools.mjs');
  const { tools } = createTools({ allowActions: () => true, ask: async ({ choices }) => choices?.[0],
    ui: () => {}, userName: 'Tester', workdir: scratch, skills: {} });
  const call = (name, args) => tools.find((t) => t.name === name).execute(args);
  const cmd = (command) => call('run_command', { command });
  const publisher = target === 'browser' ? 'vercel-labs/agent-browser' : target === 'react' ? 'vercel-labs/agent-skills' : 'googleworkspace/cli';
  const names = target === 'browser' ? ['agent-browser'] : target === 'react' ? ['react-best-practices'] : ['gws-shared', 'gws-gmail-read'];
  for (const name of names) {
    await call('install_skill', { source: 'https://github.com/' + publisher + '/tree/main/skills/' + name });
    const slug = target === 'react' ? 'vercel-react-best-practices' : name;
    const instructions = await call('use_skill', { name: slug });
    assert.ok(instructions.startsWith('Skill ' + slug + ':'), 'Skill needs setup: ' + name);
  }
  if (target === 'browser') {
    const browser = 'agent-browser --session ' + session;
    try {
      await cmd(browser + ' open https://example.com');
      assert.match(await cmd(browser + ' get title'), /Example Domain/);
    } finally { await cmd(browser + ' close'); }
    console.log('Publisher skill installed and loaded. Browser read Example Domain.');
  } else if (target === 'react') {
    const rule = await call('use_skill', { name: 'vercel-react-best-practices', file: 'rules/async-parallel.md' });
    assert.match(rule, /Promise\.all/);
    console.log('Publisher skill installed and loaded. A supporting rule was read on demand.');
  } else {
    const triage = await cmd('gws gmail +triage --max 1 --query in:inbox --format json');
    const parsed = JSON.parse(triage.split('\\n[stderr]')[0]);
    const id = (Array.isArray(parsed) ? parsed : parsed.messages)?.[0]?.id;
    if (!/^[a-f0-9]+$/i.test(id ?? '')) throw new Error('No message ID available.');
    const result = await cmd('gws gmail +read --id ' + id + ' --format json');
    const { body } = JSON.parse(result.split('\\n[stderr]')[0]);
    if (typeof body !== 'string' || !body.trim()) throw new Error('No message body returned.');
    console.log('Publisher skill installed and loaded. Gmail returned a nonempty message body.');
  }
} catch (error) {
  // Command failures may contain provider output. Keep mail and account data private.
  console.error(target === 'gmail' ? 'Gmail verification incomplete (' +
    (/no credentials|authentication required|access denied/i.test(error.message) ? 'authorization required' : 'installation or read failed') + ').' : error.message);
  process.exitCode = 1;
} finally {
  await rm(scratch, { recursive: true, force: true });
}
