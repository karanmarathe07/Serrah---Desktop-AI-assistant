import assert from 'node:assert/strict';
import { checkSkillRequirements, findExecutable, markDependencyVerification, skillReadiness, unverifiedDependencies } from '../skilldeps.mjs';
const calls = [];
const result = await checkSkillRequirements({ platforms: ['linux'], commands: ['node', 'missing', '../escape'], authentication: ['Account sign-in'] }, { platform: 'win32', find: async (name) => { calls.push(name); return name === 'node'; } });
assert.equal(result.supported, false);
assert.deepEqual(calls, ['node', 'missing']);
assert.deepEqual(result.commands.map((x) => x.installed), [true, false]);
assert.deepEqual(result.invalid, ['../escape']);
assert.equal(await findExecutable('../escape'), false);
assert.deepEqual(result.authentication, ['Account sign-in']);
assert.equal((await skillReadiness({}, [], { text: '# Setup\n## Authentication\nSign in with the provider.' })).authenticationMentioned, true);
assert.equal((await skillReadiness({}, [], { text: 'Format the report.' })).authenticationMentioned, false);
const plan = await skillReadiness({ metadata: { serrah: {
  commands: ['report-cli'],
  install: [
    { manager: 'npm', package: '@example/report-cli@1.2.3', command: 'report-cli' },
    { manager: 'npm', package: 'report-cli@1.2.3 & echo unsafe', command: 'report-cli' },
  ],
} } }, [], { find: async () => false });
assert.deepEqual(plan.installs, [{ executable: 'report-cli', command: 'npm install --global --ignore-scripts @example/report-cli@1.2.3' }]);
const extra = await skillReadiness({ metadata: { serrah: { commands: ['gocli', 'uvcli'], install: [
  { manager: 'go', package: 'example.com/project/cmd/gocli@v1.2.3', command: 'gocli' },
  { manager: 'go', package: 'example.com/project@latest', command: 'gocli' },
  { manager: 'uv', package: 'uvcli==1.2.3', command: 'uvcli' },
  { manager: 'uv', package: 'uvcli==1.2.3;evil', command: 'uvcli' },
] } } }, [], { find: async () => false });
assert.deepEqual(extra.installs.map((x) => x.command), ['go install example.com/project/cmd/gocli@v1.2.3', 'uv tool install --only-binary :all: uvcli==1.2.3']);

const setupReport = await skillReadiness({ metadata: { serrah: { commands: ['thing'], setupUrl: 'https://example.org/setup',
  install: [
    { command: 'thing', manager: 'pip', package: 'thing==2.0' },
    { command: 'thing', manager: 'winget', package: 'Company.Thing', version: '2.0' },
    { command: 'thing', manager: 'pip', package: 'thing==2.0 --pre' },
  ] }, openclaw: { requires: { env: ['THING_AUTH'] } } } }, [], { platform: 'win32', env: {}, find: async () => false });
assert.deepEqual(setupReport.missingEnv, ['THING_AUTH']);
assert.equal(setupReport.setupUrl, 'https://example.org/setup');
assert.deepEqual(setupReport.installs.map((i) => i.command), [
  'python -m pip install --user --only-binary=:all: --no-input thing==2.0',
  'winget install --source winget --exact --id Company.Thing --version 2.0',
]);
const community = await skillReadiness({ metadata: { openclaw: {
  requires: { anyBins: ['first-tool', 'second-tool'] },
  install: [{ kind: 'node', package: '@example/cli', bins: ['first-tool'] }, { kind: 'node', package: 'unsafe;run', bins: ['second-tool'] }],
} } }, [], { platform: 'win32', find: async () => false });
assert.match(community.issues.join(' '), /One of these executables is required/);
assert.deepEqual(community.installs, [{ executable: 'first-tool', command: 'npm install --global --ignore-scripts @example/cli' }]);
const communityReady = await skillReadiness({ metadata: { openclaw: { requires: { anyBins: ['first-tool', 'second-tool'] } } } }, [], { find: async (name) => name === 'second-tool' });
assert.equal(communityReady.issues.length, 0);
const macRecipe = await skillReadiness({ metadata: { openclaw: { os: ['macos'], requires: { bins: ['missing-cli'], config: ['service.enabled'] }, install: [{ kind: 'brew', formula: 'missing-cli', bins: ['missing-cli'] }] } } }, [], { platform: 'darwin', find: async () => false });
assert.match(macRecipe.issues.join(' '), /External configuration requirements need manual verification/);
assert.deepEqual(macRecipe.installs, [{ executable: 'missing-cli', command: 'brew install missing-cli' }]);

// Exercise the real tool entry points against an isolated catalog.
const { mkdtemp, rm } = await import('node:fs/promises');
const os = await import('node:os');
const path = await import('node:path');
const data = await mkdtemp(path.join(os.tmpdir(), 'skill-deps-'));
process.env.JARVIS_DATA_DIR = data;
process.env.JARVIS_SKILL_RUNTIME = '1';
try {
  const { installSkill } = await import('../skills.mjs');
  const { createTools } = await import('../tools.mjs');
  const missing = 'serrah-test-missing-report-cli';
  await installSkill({ slug: 'report', name: 'report', files: [], text: `---\nname: report\ndescription: Generate reports\nmetadata:\n  serrah:\n    commands: [${missing}]\n    install:\n      - manager: npm\n        package: report-cli@1.2.3\n        command: ${missing}\n---\nGenerate a report.` });
  for (const [name, instructions] of [['summarize-notes', 'Summarize the notes.'], ['format-summary', 'Format the summary with headings.']]) {
    await installSkill({ slug: name, name, files: [], text: `---\nname: ${name}\ndescription: ${instructions}\n---\n${instructions}` });
  }
  const prompts = [];
  const noop = () => {};
  const { tools } = createTools({ allowActions: () => true, skipAllow: () => true, ui: noop, ask: async (prompt) => {
    prompts.push(prompt.placeholder);
    return null;
  }, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test', skills: {} });
  const use = tools.find((tool) => tool.name === 'use_skill');
  const setup = tools.find((tool) => tool.name === 'setup_skill_dependency');
  const auth = tools.find((tool) => tool.name === 'setup_skill_authentication');
  const list = tools.find((tool) => tool.name === 'list_skills');
  assert.match(await list.execute({}), /summarize-notes: Summarize the notes/);
  await installSkill({ slug: 'new-catalog-skill', name: 'new-catalog-skill', files: [], text: '---\nname: new-catalog-skill\ndescription: Help organize brief notes.\n---\nPrivate supporting instructions.' });
  const updatedCatalog = await list.execute({});
  assert.match(updatedCatalog, /new-catalog-skill: Help organize brief notes/);
  assert.doesNotMatch(updatedCatalog, /Private supporting instructions/);
  await installSkill({ slug: 'long-reference', name: 'long-reference', text: '---\nname: long-reference\ndescription: Read a long guide.\n---\nUse the guide.', files: [{ path: 'references/guide.txt', text: 'a'.repeat(60000) + 'last page' }] });
  assert.match(await use.execute({ name: 'long-reference', file: 'references/guide.txt' }), /offset 60000/);
  assert.equal(await use.execute({ name: 'long-reference', file: 'references/guide.txt', offset: 60000 }), 'last page');
  await installSkill({ slug: 'many-files', name: 'many-files', text: '---\nname: many-files\ndescription: A large reference catalog.\n---\nRead the relevant reference.', files: Array.from({ length: 61 }, (_, i) => ({ path: `references/${String(i).padStart(2, '0')}.txt`, text: 'reference' })) });
  assert.match(await use.execute({ name: 'many-files' }), /list_skill_files with offset 60/);
  const listFiles = tools.find((tool) => tool.name === 'list_skill_files');
  assert.match(await listFiles.execute({ name: 'many-files' }), /offset 60/);
  assert.equal(await listFiles.execute({ name: 'many-files', offset: 60 }), 'references/60.txt');
  await installSkill({ slug: 'report-auth', name: 'report-auth', files: [], text: '---\nname: report-auth\nmetadata:\n  openclaw:\n    requires:\n      env: [SERRAH_TEST_UNSET]\n---\nSee ../report/SKILL.md.' });
  const guidance = await auth.execute({ name: 'report-auth' });
  assert.match(guidance, /Read report with use_skill/);
  assert.match(guidance, /Configure these environment variables privately.*SERRAH_TEST_UNSET/);
  const combined = await Promise.all(['summarize-notes', 'format-summary'].map((name) => use.execute({ name })));
  assert.match(combined[0], /Summarize the notes\./);
  assert.match(combined[1], /Format the summary with headings\./);
  assert.match(await use.execute({ name: 'report' }), /needs setup.*Executable missing/);
  await assert.rejects(setup.execute({ name: 'report', executable: missing }), /installation cancelled/);
  assert.match(prompts[0], /npm install --global --ignore-scripts report-cli@1\.2\.3/);
  // An approved plan passes through the real command tool and is verified on PATH.
  const fs = await import('node:fs/promises');
  const bin = path.join(data, 'bin');
  await fs.mkdir(bin);
  const installed = 'serrah-test-installed-cli';
  const npm = path.join(bin, process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const script = process.platform === 'win32'
    ? `@echo off\r\necho @echo 1.0.0>"%~dp0${installed}.cmd"\r\n`
    : `#!/bin/sh\nprintf '#!/bin/sh\\necho 1.0.0\\n' > "$(dirname "$0")/${installed}"\nchmod +x "$(dirname "$0")/${installed}"\n`;
  await fs.writeFile(npm, script, { mode: 0o700 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
  try {
    await installSkill({ slug: 'approved-report', name: 'approved-report', files: [], text: `---\nname: approved-report\nmetadata:\n  serrah:\n    commands: [${installed}]\n    install:\n      - manager: npm\n        package: report-cli@1.2.3\n        command: ${installed}\n---\nGenerate a report.` });
    const approved = createTools({ allowActions: () => true, skipAllow: () => true, ui: noop, ask: async () => 'Install', openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test', workdir: data, skills: {} });
    assert.match(await approved.tools.find((tool) => tool.name === 'setup_skill_dependency').execute({ name: 'approved-report', executable: installed }), /is available/);
    await markDependencyVerification('approved-report', installed, false);
    assert.match(await approved.tools.find((tool) => tool.name === 'use_skill').execute({ name: 'approved-report' }), /have not passed verification/);
    const { spawnSync } = await import('node:child_process');
    const check = spawnSync(process.execPath, ['--input-type=module', '-e', `import { unverifiedDependencies } from ${JSON.stringify(new URL('../skilldeps.mjs', import.meta.url).href)}; console.log(JSON.stringify(await unverifiedDependencies('approved-report')));`], { encoding: 'utf8' });
    assert.equal(check.status, 0, check.stderr);
    assert.deepEqual(JSON.parse(check.stdout), [installed], 'failed verification survives a restart');
    const verifier = createTools({ allowActions: () => true, skipAllow: () => true, ui: noop, ask: async () => 'Allow', openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test', workdir: data, skills: {} });
    assert.match(await verifier.tools.find((tool) => tool.name === 'verify_skill_dependency').execute({ name: 'approved-report', executable: installed }), /passed its version check/);
    assert.deepEqual(await unverifiedDependencies('approved-report'), []);
  } finally { process.env.PATH = oldPath; }
} finally {
  await rm(data, { recursive: true, force: true });
}
console.log('skill dependency checks: passed');
