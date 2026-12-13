// Opt-in network test of published skill metadata and real installs in isolated prefixes.
// Run: node test/skill-real-deps.mjs. No lifecycle scripts, authenticated service calls or browser sessions run.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-real-skill-deps-'));
const prefix = path.join(root, 'npm');
const uvBin = path.join(root, 'uv-bin');
await fs.mkdir(prefix);
await fs.mkdir(uvBin);
process.env.JARVIS_DATA_DIR = root;
process.env.JARVIS_SKILL_RUNTIME = '1';
process.env.npm_config_prefix = prefix;
process.env.UV_TOOL_DIR = path.join(root, 'uv-tools');
process.env.UV_TOOL_BIN_DIR = uvBin;
process.env.PATH = `${uvBin}${path.delimiter}${prefix}${path.delimiter}${process.env.PATH}`;

const has = (command) => spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [command], { encoding: 'utf8' }).status === 0;

let failure = null;
try {
  const { fetchSkills, installSkill, skillMetadata } = await import('../skills.mjs');
  const { dependencyRecord, skillReadiness, unverifiedDependencies } = await import('../skilldeps.mjs');
  const { createTools } = await import('../tools.mjs');
  const noop = () => {};
  const approvals = [];
  const { tools } = createTools({ allowActions: () => true, skipAllow: () => true, ui: noop,
    ask: async (prompt) => { approvals.push(prompt.placeholder); return prompt.choices?.[0] ?? 'Install'; }, openUrl: noop,
    onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '',
    userName: 'Test', workdir: root, skills: {} });
  const call = (name, args) => tools.find((tool) => tool.name === name).execute(args);

  for (const name of ['mcporter', 'xurl']) {
    const { skills: [skill] } = await fetchSkills(`https://github.com/openclaw/openclaw/tree/main/skills/${name}`, { local: true });
    await installSkill(skill);
    const report = await skillReadiness(skillMetadata(skill.text), tools);
    assert.ok(report.installs.some((item) => item.executable === name), `${name} installer was detected`);
    if (name === 'mcporter') {
      assert.match(await call('use_skill', { name }), /needs setup/);
      assert.match(await call('use_skill', { name, recover: true }), /^Skill mcporter:/);
      const record = await dependencyRecord(name, name);
      assert.equal(record.status, 'verified');
      assert.match(record.version, /^\d+\.\d+/);
      console.log(`mcporter: publisher recipe installed and version ${record.version} verified`);
    } else {
      // @xdevplatform/xurl's npm package downloads its binary in a post-install script. Serrah must refuse that and
      // leave the skill unready, not install a broken shim.
      await assert.rejects(call('setup_skill_dependency', { name, executable: name }), /won't run post-install scripts/);
      assert.equal(await dependencyRecord(name, name), null);
      assert.deepEqual(await unverifiedDependencies(name), []);
      assert.match(await call('use_skill', { name }), /needs setup/);
      console.log('xurl: post-install script detected; manual install required and skill left unready');
    }
  }

  // Agent Browser is a real installed publisher skill with an allowed-tools requirement and no declared installer.
  {
    const { skills: [skill] } = await fetchSkills('https://github.com/vercel-labs/agent-browser/tree/main/skills/agent-browser', { local: true });
    await installSkill(skill);
    const report = await skillReadiness(skillMetadata(skill.text), tools);
    if (has('agent-browser')) {
      assert.equal(report.issues.length, 0, report.issues.join(' '));
      assert.match(await call('use_skill', { name: 'agent-browser' }), /^Skill agent-browser: /);
      console.log('agent-browser: installed publisher skill loaded with its declared executable present');
    } else {
      assert.match(report.manual.join(' '), /Install it manually/);
      console.log('agent-browser: executable missing; manual guidance shown');
    }
  }

  // A real uv tool in an isolated tool folder and bin directory.
  {
    await installSkill({ slug: 'uv-cowsay', name: 'uv-cowsay', files: [], text: '---\nname: uv-cowsay\nmetadata:\n  serrah:\n    commands: [cowsay]\n    install:\n      - manager: uv\n        package: cowsay==6.1\n        command: cowsay\n---\nSay moo.' });
    const report = await skillReadiness(skillMetadata((await import('../skills.mjs')).readSkill('uv-cowsay').text), tools);
    assert.ok(report.installs.some((item) => item.executable === 'cowsay' && item.manager === 'uv'));
    assert.match(await call('setup_skill_dependency', { name: 'uv-cowsay', executable: 'cowsay' }), /version 6\.1.*version check succeeded/);
    const record = await dependencyRecord('uv-cowsay', 'cowsay');
    assert.equal(record.status, 'verified');
    assert.equal(record.version, '6.1');
    assert.match(await call('rollback_skill_dependency', { name: 'uv-cowsay', executable: 'cowsay' }), /Rolled back/);
    assert.equal(await dependencyRecord('uv-cowsay', 'cowsay'), null);
    console.log('uv: pinned wheel installed, version 6.1 verified, and rolled back');
  }

  // A real Go install when the toolchain is available; otherwise report the limitation.
  if (has('go')) {
    const gobin = path.join(root, 'go-bin');
    await fs.mkdir(gobin);
    process.env.GOBIN = gobin;
    process.env.PATH = `${gobin}${path.delimiter}${process.env.PATH}`;
    await installSkill({ slug: 'go-actionlint', name: 'go-actionlint', files: [], text: '---\nname: go-actionlint\nmetadata:\n  serrah:\n    commands: [actionlint]\n    install:\n      - manager: go\n        package: github.com/rhysd/actionlint/cmd/actionlint@v1.7.7\n        command: actionlint\n---\nLint workflows.' });
    assert.match(await call('setup_skill_dependency', { name: 'go-actionlint', executable: 'actionlint' }), /version \d+\.\d+.*version check succeeded/);
    const record = await dependencyRecord('go-actionlint', 'actionlint');
    assert.equal(record.manager, 'go');
    assert.match(record.version, /^\d+\.\d+/);
    console.log(`go: pinned module installed and version ${record.version} verified`);
  } else {
    console.log('go: skipped (Go toolchain not installed on this machine)');
  }

  assert.ok(approvals.filter((prompt) => prompt.includes('Install dependency')).every((prompt) => prompt.includes('--version')), 'every install prompt shows the version check');
  assert.ok(approvals.some((prompt) => prompt.includes('--ignore-scripts')), 'npm approval shows --ignore-scripts');
  console.log(`real skill dependencies: passed (${approvals.length} explicit approvals)`);
} catch (error) {
  failure = error;
} finally {
  try {
    const resolved = await fs.realpath(root);
    const temp = await fs.realpath(os.tmpdir());
    if (path.dirname(resolved) !== temp || !path.basename(resolved).startsWith('jarvis-real-skill-deps-')) throw new Error('Unexpected test directory');
    // Windows can hold a just-finished executable open for a moment (antivirus, the shell shim). Retry, then leave
    // the folder for the system's temp cleanup rather than turning a passed test into an EBUSY failure.
    for (let attempt = 0; ; attempt++) {
      try { await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); break; }
      catch (error) {
        if (attempt >= 6 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  } catch (error) {
    console.error(`cleanup warning (${error.code ?? 'error'}): ${error.message}`);
  }
}
if (failure) throw failure;
