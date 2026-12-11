import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  checkSkillRequirements, declaredExecutables, dependencyRecord, findExecutable, findExecutablePath,
  inspectNpmPostinstall, markDependencyVerification, parseVersionOutput, readDependencyRegistry,
  refreshExecutablePath, removeDependencyRecord, rollbackCommandFor, skillReadiness, unverifiedDependencies,
} from '../skilldeps.mjs';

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

// Version output must look like a version, not an error or a missing-binary shim.
assert.equal(parseVersionOutput('mcporter 1.2.3').version, '1.2.3');
assert.equal(parseVersionOutput('agent-browser 0.45.0\n').version, '0.45.0');
assert.equal(parseVersionOutput('xurl version 1.3.4').version, '1.3.4');
assert.equal(parseVersionOutput('v2.0').version, '2.0');
assert.equal(parseVersionOutput('go version go1.27.5 windows/amd64').version, '1.27.5');
assert.equal(parseVersionOutput('xurl binary not found. Try reinstalling'), null);
assert.equal(parseVersionOutput('Error: something failed (1.2.3)'), null);
assert.equal(parseVersionOutput('(no output)'), null);

// Windows PATH refresh reads the registry, expands variables, and keeps the old PATH.
const refreshed = { Path: 'C:\\old', USERPROFILE: 'C:\\Users\\test', APPDATA: 'C:\\Users\\test\\AppData\\Roaming' };
const dirs = refreshExecutablePath({ platform: 'win32', env: refreshed, readWindowsPath: () => 'C:\\new;%USERPROFILE%\\go\\bin' });
assert.ok(dirs.includes('C:\\old'));
assert.ok(dirs.includes('C:\\new'));
assert.ok(dirs.includes('C:\\Users\\test\\go\\bin'));
assert.ok(dirs.some((dir) => /AppData\\Roaming\\npm$/i.test(dir)));
assert.ok(refreshed.Path.includes('C:\\new'));

// An npm query is metadata only: the script body is never returned or executed.
assert.deepEqual(await inspectNpmPostinstall('@xdevplatform/xurl', { run: async () => ({ stdout: '{"postinstall":"node install.js"}' }) }), { known: true, scripts: ['postinstall'] });
assert.deepEqual(await inspectNpmPostinstall('mcporter', { run: async () => ({ stdout: '{}' }) }), { known: true, scripts: [] });
assert.deepEqual(await inspectNpmPostinstall('mcporter', { run: async () => ({ error: new Error('offline') }) }), { known: false, scripts: [] });

assert.deepEqual([...declaredExecutables({ metadata: { serrah: { commands: ['gocli'], install: [{ command: 'uvcli' }] } }, 'allowed-tools': 'Bash(agent-browser:*)' })], ['gocli', 'uvcli', 'agent-browser']);
assert.equal(rollbackCommandFor({ manager: 'npm', package: '@scope/tool@1.2.3' }), 'npm uninstall --global @scope/tool');
assert.equal(rollbackCommandFor({ manager: 'uv', package: 'tool==1.2.3' }), 'uv tool uninstall tool');
assert.equal(rollbackCommandFor({ manager: 'go', package: 'example.com/tool@v1.2.3' }), null);

const plan = await skillReadiness({ metadata: { serrah: {
  commands: ['report-cli'],
  install: [
    { manager: 'npm', package: '@example/report-cli@1.2.3', command: 'report-cli' },
    { manager: 'npm', package: 'report-cli@1.2.3 & echo unsafe', command: 'report-cli' },
  ],
} } }, [], { find: async () => false });
assert.deepEqual(plan.installs.map((x) => x.command), ['npm install --global --ignore-scripts @example/report-cli@1.2.3']);
assert.equal(plan.installs[0].manager, 'npm');
assert.equal(plan.installs[0].version, '1.2.3');
assert.equal(plan.installs[0].rollbackCommand, 'npm uninstall --global @example/report-cli');
const extra = await skillReadiness({ metadata: { serrah: { commands: ['gocli', 'uvcli'], install: [
  { manager: 'go', package: 'example.com/project/cmd/gocli@v1.2.3', command: 'gocli' },
  { manager: 'go', package: 'example.com/project@latest', command: 'gocli' },
  { manager: 'uv', package: 'uvcli==1.2.3', command: 'uvcli' },
  { manager: 'uv', package: 'uvcli==1.2.3;evil', command: 'uvcli' },
] } } }, [], { find: async () => false });
assert.deepEqual(extra.installs.map((x) => x.command), ['go install example.com/project/cmd/gocli@v1.2.3', 'uv tool install --no-build uvcli==1.2.3']);
assert.equal(extra.manualInstalls.length, 0, 'a valid recipe wins over a rejected duplicate');
const invalidGo = await skillReadiness({ metadata: { serrah: { commands: ['gocli'], install: [{ manager: 'go', package: 'example.com/project@latest', command: 'gocli' }] } } }, [], { find: async () => false });
assert.match(invalidGo.manual[0], /not a valid, pinned module path/);
const invalidUv = await skillReadiness({ metadata: { serrah: { commands: ['uvcli'], install: [{ manager: 'uv', package: 'uvcli==1.2.3;evil', command: 'uvcli' }] } } }, [], { find: async () => false });
assert.match(invalidUv.manual[0], /not pinned to an exact version/);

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
  'winget install --source winget --exact --id Company.Thing --version 2.0 --accept-package-agreements --accept-source-agreements',
]);
const community = await skillReadiness({ metadata: { openclaw: {
  requires: { anyBins: ['first-tool', 'second-tool'] },
  install: [{ kind: 'node', package: '@example/cli', bins: ['first-tool'] }, { kind: 'node', package: 'unsafe;run', bins: ['second-tool'] }],
} } }, [], { platform: 'win32', find: async () => false });
assert.match(community.issues.join(' '), /One of these executables is required/);
assert.deepEqual(community.installs.map((x) => x.command), ['npm install --global --ignore-scripts @example/cli']);
const communityReady = await skillReadiness({ metadata: { openclaw: { requires: { anyBins: ['first-tool', 'second-tool'] } } } }, [], { find: async (name) => name === 'second-tool' });
assert.equal(communityReady.issues.length, 0);
const macRecipe = await skillReadiness({ metadata: { openclaw: { os: ['macos'], requires: { bins: ['missing-cli'], config: ['service.enabled'] }, install: [{ kind: 'brew', formula: 'missing-cli', bins: ['missing-cli'] }] } } }, [], { platform: 'darwin', find: async () => false });
assert.match(macRecipe.issues.join(' '), /External configuration requirements need manual verification/);
assert.deepEqual(macRecipe.installs.map((x) => x.command), ['brew install missing-cli']);
const brewTap = await skillReadiness({ metadata: { serrah: { commands: ['xurl'], install: [{ manager: 'brew', package: 'xdevplatform/tap/xurl', command: 'xurl' }] } } }, [], { platform: 'darwin', find: async () => false });
assert.deepEqual(brewTap.installs.map((x) => x.command), ['brew install xdevplatform/tap/xurl']);
assert.equal(brewTap.installs[0].rollbackCommand, 'brew uninstall xurl');
const unsafeManager = await skillReadiness({ metadata: { serrah: { commands: ['thing'], install: [{ manager: 'curl', package: 'https://example.org/install.sh', command: 'thing' }] } } }, [], { find: async () => false });
assert.equal(unsafeManager.installs.length, 0);
assert.match(unsafeManager.manual[0], /not supported automatically/);

// Exercise the real tool entry points against an isolated catalog.
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-deps-'));
process.env.JARVIS_DATA_DIR = data;
process.env.JARVIS_SKILL_RUNTIME = '1';
process.env.JARVIS_SKILL_DEPS_PREFLIGHT = '0';
const isWin = process.platform === 'win32';

async function fakeNpm(dir, { scripts = '{}', installExit = 0, version = '1.0.0', name } = {}) {
  await fs.mkdir(dir, { recursive: true });
  const npm = path.join(dir, isWin ? 'npm.cmd' : 'npm');
  if (isWin) {
    const body = [
      '@echo off',
      'if "%1"=="view" (',
      `  echo ${scripts}`,
      '  exit /b 0',
      ')',
      'if "%1"=="install" (',
      ...(installExit ? ['  exit /b 1'] : [
        `  echo @echo off> "%~dp0${name}.cmd"`,
        `  echo echo ${version}>> "%~dp0${name}.cmd"`,
        '  exit /b 0',
      ]),
      ')',
      'if "%1"=="uninstall" (',
      `  del /q "%~dp0${name}.cmd" 2>nul`,
      '  exit /b 0',
      ')',
      'exit /b 0',
    ];
    await fs.writeFile(npm, body.join('\r\n') + '\r\n', { mode: 0o700 });
  } else {
    const install = installExit
      ? '  install) exit 1 ;;'
      : `  install) printf '#!/bin/sh\\nprintf "${version}\\n"\\n' > "$(dirname "$0")/${name}"; chmod +x "$(dirname "$0")/${name}" ;;`;
    await fs.writeFile(npm, ['#!/bin/sh', 'case "$1" in', `  view) printf '%s\\n' '${scripts}' ;;`, install, `  uninstall) rm -f "$(dirname "$0")/${name}" ;;`, 'esac', 'exit 0', ''].join('\n'), { mode: 0o700 });
  }
  return npm;
}

async function fakeExecutable(dir, name, version) {
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, name + (isWin ? '.cmd' : ''));
  await fs.writeFile(file, isWin ? `@echo off\r\necho ${version}\r\n` : `#!/bin/sh\nprintf "${version}\\n"\n`, { mode: 0o700 });
  return file;
}

function toolsFor(answers, { createTools, args = {} } = {}) {
  const prompts = [];
  const made = createTools({
    allowActions: () => true, skipAllow: () => true, ui: () => {},
    ask: async (prompt) => { prompts.push(prompt); const next = typeof answers === 'function' ? answers(prompt) : answers.shift(); return next; },
    openUrl: () => {}, onCommitments: () => {}, showList: () => {}, fmtWhen: String, commitmentsText: () => '',
    userName: 'Test', workdir: data, skills: {}, ...args,
  });
  return { tools: made.tools, prompts };
}

try {
  const { installSkill, skillMetadata } = await import('../skills.mjs');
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
  const verify = tools.find((tool) => tool.name === 'verify_skill_dependency');
  const rollback = tools.find((tool) => tool.name === 'rollback_skill_dependency');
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
  assert.deepEqual(await unverifiedDependencies('report'), [], 'a rejected install leaves no pending record');

  // Rejection and a timeout both cancel before any command runs.
  const rejected = toolsFor(['Don\'t install'], { createTools });
  await assert.rejects(rejected.tools.find((t) => t.name === 'setup_skill_dependency').execute({ name: 'report', executable: missing }), /cancelled; nothing was installed/);
  assert.equal(rejected.prompts.length, 1);
  assert.deepEqual(await unverifiedDependencies('report'), []);
  const timedOut = toolsFor([null], { createTools });
  await assert.rejects(timedOut.tools.find((t) => t.name === 'setup_skill_dependency').execute({ name: 'report', executable: missing }), /cancelled; nothing was installed/);

  // An abort after approval but before the install also leaves no pending record.
  const controller = new AbortController();
  const aborted = toolsFor(() => { controller.abort(); return 'Install'; }, { createTools });
  await assert.rejects(aborted.tools.find((t) => t.name === 'setup_skill_dependency').execute({ name: 'report', executable: missing }, { signal: controller.signal }), /cancelled; nothing was installed/);
  assert.deepEqual(await unverifiedDependencies('report'), []);

  // A successful approved install passes through run_command, refreshes PATH, records the version, and won't run twice.
  const bin = path.join(data, 'bin');
  await fs.mkdir(bin, { recursive: true });
  const installed = 'serrah-test-installed-cli';
  await fakeNpm(bin, { name: installed, version: '1.0.0' });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
  try {
    await installSkill({ slug: 'approved-report', name: 'approved-report', files: [], text: `---\nname: approved-report\nmetadata:\n  serrah:\n    commands: [${installed}]\n    install:\n      - manager: npm\n        package: report-cli@1.2.3\n        command: ${installed}\n---\nGenerate a report.` });
    const approved = toolsFor(['Install'], { createTools });
    assert.match(await approved.tools.find((t) => t.name === 'setup_skill_dependency').execute({ name: 'approved-report', executable: installed }), /version 1\.0\.0.*version check succeeded/);
    const record = await dependencyRecord('approved-report', installed);
    assert.equal(record.status, 'verified');
    assert.equal(record.version, '1.0.0');
    assert.equal(record.manager, 'npm');
    assert.equal(record.package, 'report-cli@1.2.3');
    assert.ok(await findExecutable(installed));
    assert.deepEqual(await unverifiedDependencies('approved-report'), []);
    const again = toolsFor(['Install'], { createTools });
    assert.match(await again.tools.find((t) => t.name === 'setup_skill_dependency').execute({ name: 'approved-report', executable: installed }), /already available \(version 1\.0\.0\)/);
    assert.equal(again.prompts.length, 0, 'a verified dependency is not installed again');
    assert.match(await again.tools.find((t) => t.name === 'verify_skill_dependency').execute({ name: 'approved-report', executable: installed }), /already verified/);

    // A version check that fails keeps the dependency unverified and offers rollback.
    const badBin = path.join(data, 'bad-bin');
    await fakeNpm(badBin, { name: installed, version: 'no version here' });
    process.env.PATH = `${badBin}${path.delimiter}${oldPath}`;
    await installSkill({ slug: 'bad-report', name: 'bad-report', files: [], text: `---\nname: bad-report\nmetadata:\n  serrah:\n    commands: [${installed}]\n    install:\n      - manager: npm\n        package: report-cli@1.2.3\n        command: ${installed}\n---\nGenerate a report.` });
    const bad = toolsFor(['Install', 'Allow'], { createTools });
    await assert.rejects(bad.tools.find((t) => t.name === 'setup_skill_dependency').execute({ name: 'bad-report', executable: installed }), /version check failed.*not marked it ready.*npm uninstall --global report-cli/);
    const pending = await dependencyRecord('bad-report', installed);
    assert.equal(pending.status, 'pending');
    assert.equal(pending.version, null);
    assert.deepEqual(await unverifiedDependencies('bad-report'), [installed]);
    assert.match(await bad.tools.find((t) => t.name === 'use_skill').execute({ name: 'bad-report' }), /have not passed verification/);
    assert.match(await bad.tools.find((t) => t.name === 'rollback_skill_dependency').execute({ name: 'bad-report', executable: installed }), /Rolled back/);
    assert.equal(await dependencyRecord('bad-report', installed), null);
    assert.deepEqual(await unverifiedDependencies('bad-report'), []);
  } finally {
    process.env.PATH = oldPath;
  }

  // A failed installer keeps the pending marker so the skill cannot be used.
  const failBin = path.join(data, 'fail-bin');
  const failing = 'serrah-test-failing-cli';
  await fakeNpm(failBin, { name: failing, installExit: 1 });
  const oldPath2 = process.env.PATH;
  process.env.PATH = `${failBin}${path.delimiter}${oldPath2}`;
  try {
    await installSkill({ slug: 'failed-install', name: 'failed-install', files: [], text: `---\nname: failed-install\nmetadata:\n  serrah:\n    commands: [${failing}]\n    install:\n      - manager: npm\n        package: failing-cli@1.0.0\n        command: ${failing}\n---\nFail.` });
    const failed = toolsFor(['Install'], { createTools });
    await assert.rejects(failed.tools.find((t) => t.name === 'setup_skill_dependency').execute({ name: 'failed-install', executable: failing }), /Installation did not complete/);
    assert.equal((await dependencyRecord('failed-install', failing)).status, 'pending');
    assert.deepEqual(await unverifiedDependencies('failed-install'), [failing]);
  } finally {
    process.env.PATH = oldPath2;
  }

  // A package with a post-install script is never installed: Xurl's npm package downloads its binary that way.
  process.env.JARVIS_SKILL_DEPS_PREFLIGHT = '1';
  const scriptBin = path.join(data, 'script-bin');
  const scripted = 'serrah-test-scripted-cli';
  await fakeNpm(scriptBin, { name: scripted, scripts: '{"postinstall":"node install.js"}' });
  const oldPath3 = process.env.PATH;
  process.env.PATH = `${scriptBin}${path.delimiter}${oldPath3}`;
  try {
    await installSkill({ slug: 'scripted', name: 'scripted', files: [], text: `---\nname: scripted\nmetadata:\n  serrah:\n    commands: [${scripted}]\n    install:\n      - manager: npm\n        package: scripted-cli@1.0.0\n        command: ${scripted}\n---\nScripted.` });
    const scriptedTools = toolsFor(['Install'], { createTools });
    await assert.rejects(scriptedTools.tools.find((t) => t.name === 'setup_skill_dependency').execute({ name: 'scripted', executable: scripted }), /won't run post-install scripts.*nothing was installed/);
    assert.equal(scriptedTools.prompts.length, 0);
    assert.equal(await dependencyRecord('scripted', scripted), null);
    assert.deepEqual(await unverifiedDependencies('scripted'), []);
    assert.match(await scriptedTools.tools.find((t) => t.name === 'use_skill').execute({ name: 'scripted' }), /needs setup.*setup_skill_dependency/i);
  } finally {
    process.env.PATH = oldPath3;
    process.env.JARVIS_SKILL_DEPS_PREFLIGHT = '0';
  }

  // A manually installed, declared executable can be verified even without a prior setup attempt.
  const manualBin = path.join(data, 'manual-bin');
  const manual = 'serrah-test-manual-cli';
  await fakeExecutable(manualBin, manual, '3.2.1');
  const oldPath4 = process.env.PATH;
  process.env.PATH = `${manualBin}${path.delimiter}${oldPath4}`;
  try {
    await installSkill({ slug: 'manual-skill', name: 'manual-skill', files: [], text: `---\nname: manual-skill\nmetadata:\n  serrah:\n    commands: [${manual}]\n---\nManual.` });
    const manualTools = toolsFor(['Allow'], { createTools });
    assert.match(await manualTools.tools.find((t) => t.name === 'verify_skill_dependency').execute({ name: 'manual-skill', executable: manual }), /passed its version check \(version 3\.2\.1\)/);
    assert.equal((await dependencyRecord('manual-skill', manual)).status, 'verified');
  } finally {
    process.env.PATH = oldPath4;
  }

  // The registry survives a restart and keeps the version, manager and package together.
  const persisted = spawnSync(process.execPath, ['--input-type=module', '-e', `import { dependencyRecord } from ${JSON.stringify(new URL('../skilldeps.mjs', import.meta.url).href)}; console.log(JSON.stringify(await dependencyRecord('approved-report', ${JSON.stringify(installed)})));`], { encoding: 'utf8', env: process.env });
  assert.equal(persisted.status, 0, persisted.stderr);
  assert.equal(JSON.parse(persisted.stdout).version, '1.0.0');
  const registry = await readDependencyRegistry();
  assert.equal(registry.version, 1);
  assert.ok(Object.values(registry.dependencies).some((entry) => entry.skill === 'approved-report' && entry.status === 'verified'));

  // Classic and Live share the same dependency tools (both call createTools with the skills catalog).
  for (const mode of ['classic', 'live']) {
    const made = createTools({ allowActions: () => true, ui: noop, ask: async () => null, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test', skills: { mode } });
    for (const name of ['setup_skill_dependency', 'verify_skill_dependency', 'rollback_skill_dependency']) assert.ok(made.tools.some((t) => t.name === name), `${name} is available in ${mode}`);
  }
  const noSkills = createTools({ allowActions: () => true, ui: noop, ask: async () => null, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test' });
  assert.ok(!noSkills.tools.some((t) => t.name === 'setup_skill_dependency'), 'no dependency tools without a skills catalog');
} finally {
  await fs.rm(data, { recursive: true, force: true });
}
console.log('skill dependency checks: passed');
