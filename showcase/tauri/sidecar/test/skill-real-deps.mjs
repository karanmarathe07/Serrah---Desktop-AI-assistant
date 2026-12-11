// Opt-in network test of published skill metadata and real npm installs in an isolated prefix.
// Run: node test/skill-real-deps.mjs. No lifecycle scripts or authenticated service calls run.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-real-skill-deps-'));
const prefix = path.join(root, 'npm');
await fs.mkdir(prefix);
process.env.JARVIS_DATA_DIR = root;
process.env.JARVIS_SKILL_RUNTIME = '1';
process.env.npm_config_prefix = prefix;
process.env.PATH = `${process.platform === 'win32' ? prefix : path.join(prefix, 'bin')}${path.delimiter}${process.env.PATH}`;

try {
  const { fetchSkills, installSkill, skillMetadata } = await import('../skills.mjs');
  const { skillReadiness } = await import('../skilldeps.mjs');
  const { createTools } = await import('../tools.mjs');
  const noop = () => {};
  const approvals = [];
  const { tools } = createTools({ allowActions: () => true, skipAllow: () => true, ui: noop,
    ask: async (prompt) => { approvals.push(prompt.placeholder); return 'Install'; }, openUrl: noop,
    onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '',
    userName: 'Test', workdir: root, skills: {} });
  for (const name of ['mcporter', 'xurl']) {
    const { skills: [skill] } = await fetchSkills(`https://github.com/openclaw/openclaw/tree/main/skills/${name}`, { local: true });
    await installSkill(skill);
    const report = await skillReadiness(skillMetadata(skill.text), tools);
    assert.ok(report.installs.some((item) => item.executable === name), `${name} installer was detected`);
    const setup = tools.find((tool) => tool.name === 'setup_skill_dependency');
    if (name === 'mcporter') {
      assert.match(await setup.execute({ name, executable: name }), /version check succeeded/);
      console.log('mcporter: publisher recipe installed and version check succeeded');
    } else {
      await assert.rejects(setup.execute({ name, executable: name }), /version check failed/);
      assert.match(await tools.find((tool) => tool.name === 'use_skill').execute({ name }), /have not passed verification/);
      const { unverifiedDependencies } = await import('../skilldeps.mjs');
      assert.deepEqual(await unverifiedDependencies(name), [name]);
      console.log('xurl: installer reported the missing post-install binary');
    }
  }
  assert.equal(approvals.length, 2);
  assert.ok(approvals.every((prompt) => prompt.includes('--ignore-scripts') && prompt.includes('--version')));
} finally {
  const resolved = await fs.realpath(root);
  const temp = await fs.realpath(os.tmpdir());
  if (path.dirname(resolved) !== temp || !path.basename(resolved).startsWith('jarvis-real-skill-deps-')) throw new Error('Unexpected test directory');
  await fs.rm(resolved, { recursive: true, force: true });
}
