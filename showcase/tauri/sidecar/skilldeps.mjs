// Declarative compatibility checks only. A skill's text is never executed here.
import { access, mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { dataPaths } from './datadir.mjs';

export async function findExecutable(name, { env = process.env, platform = process.platform } = {}) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(name)) return false;
  const extensions = platform === 'win32' && !/\.(exe|cmd|bat|com)$/i.test(name) ? ['.exe', '.cmd', '.bat', '.com'] : [''];
  for (const dir of (env.PATH || '').split(platform === 'win32' ? ';' : ':').filter(Boolean)) {
    for (const ext of extensions) {
      if (!path.isAbsolute(dir)) continue;
      const candidate = path.join(dir, name + ext);
      try {
        await access(candidate, platform === 'win32' ? constants.F_OK : constants.X_OK);
        if ((await stat(candidate)).isFile()) return true;
      } catch {}
    }
  }
  return false;
}

export const skillRuntimeEnabled = () => process.env.JARVIS_SKILL_RUNTIME === '1';
const platformName = (name) => name === 'macos' ? 'darwin' : name === 'windows' ? 'win32' : name;

function verificationFile(skill, executable) {
  if (typeof skill !== 'string' || !skill || skill.length > 200 || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(executable)) throw new Error('Invalid dependency identifier.');
  const folder = createHash('sha256').update(skill).digest('hex');
  return path.join(dataPaths().dir, 'skill-dependencies', folder, `${executable}.unverified`);
}

export async function markDependencyVerification(skill, executable, verified) {
  const file = verificationFile(skill, executable);
  if (verified) { await unlink(file).catch((error) => { if (error.code !== 'ENOENT') throw error; }); return; }
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, '', { mode: 0o600 });
}

export async function unverifiedDependencies(skill) {
  const directory = path.dirname(verificationFile(skill, 'placeholder'));
  try {
    return (await readdir(directory)).filter((name) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}\.unverified$/.test(name)).map((name) => name.slice(0, -'.unverified'.length));
  } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

export async function skillReadiness(metadata, tools, options = {}) {
  const requirements = metadata?.metadata?.serrah ?? {};
  const legacy = metadata?.metadata?.openclaw;
  const declared = (value) => Array.isArray(value) ? value.slice(0, 30) : [];
  const allowed = typeof metadata?.['allowed-tools'] === 'string' ? metadata['allowed-tools'] : '';
  const shellCommands = [...allowed.matchAll(/\bBash\(([\w.-]+):\*\)/g)].map((match) => match[1]);
  const result = await checkSkillRequirements({
    ...requirements,
    platforms: requirements.platforms ?? legacy?.os,
    commands: [...new Set([...declared(requirements.commands), ...declared(legacy?.requires?.bins), ...shellCommands])].slice(0, 30),
  }, options);
  const available = new Set(tools.map((tool) => tool.name));
  const requiredTools = Array.isArray(requirements.tools) ? requirements.tools.slice(0, 30) : [];
  const issues = [];
  if (!result.supported) issues.push(`Unsupported platform (${result.platform}).`);
  if (result.invalid.length) issues.push('Invalid executable requirements.');
  for (const tool of requiredTools) {
    if (typeof tool !== 'string' || !available.has(tool)) issues.push(`Required tool unavailable: ${String(tool).slice(0, 120)}.`);
  }
  for (const { name, installed } of result.commands) {
    if (!installed) issues.push(`Executable missing from PATH: ${name}.`);
  }
  const alternatives = await checkSkillRequirements({ commands: declared(legacy?.requires?.anyBins) }, options);
  if (alternatives.invalid.length) issues.push('Invalid alternative executable requirements.');
  if (alternatives.commands.length && !alternatives.commands.some((command) => command.installed)) {
    issues.push(`One of these executables is required: ${alternatives.commands.map((command) => command.name).join(', ')}.`);
  }
  const foreignConfig = declared(legacy?.requires?.config).filter((item) => typeof item === 'string' && /^[\w.-]{1,120}$/.test(item));
  if (foreignConfig.length) issues.push(`External configuration requirements need manual verification: ${foreignConfig.join(', ')}.`);
  const env = options.env ?? process.env;
  const authNames = declared(legacy?.requires?.env).filter((name) => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,79}$/.test(name));
  const missingEnv = authNames.filter((name) => !env[name]);
  if (missingEnv.length) issues.push(`Required environment variables are unset: ${missingEnv.join(', ')}. Use the provider’s setup instructions.`);
  const missing = new Set(result.commands.filter(({ installed }) => !installed).map(({ name }) => name));
  if (!alternatives.commands.some((command) => command.installed)) {
    for (const { name } of alternatives.commands) missing.add(name);
  }
  const installs = [];
  const recipes = [...declared(requirements.install)];
  for (const recipe of declared(legacy?.install)) {
    if (Array.isArray(recipe?.os) && !recipe.os.map(platformName).includes(result.platform)) continue;
    for (const executable of declared(recipe?.bins)) {
      if (recipe.kind === 'node') recipes.push({ manager: 'npm', package: recipe.package, command: executable });
      if (recipe.kind === 'brew') recipes.push({ manager: 'brew', package: recipe.formula, command: executable });
    }
  }
  for (const item of recipes) {
    if (!result.supported || !missing.has(item?.command) || typeof item.package !== 'string' || item.package.length > 120) continue;
    const pkg = item.package;
    let command;
    if (item.manager === 'npm' && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@\d+\.\d+\.\d{1,9})?$/.test(pkg)) {
      command = 'npm install --global --ignore-scripts ' + pkg;
    } else if (item.manager === 'brew' && ['darwin', 'linux'].includes(result.platform) && /^[a-z0-9][a-z0-9+._-]{0,99}$/.test(pkg)) {
      command = 'brew install ' + pkg;
    } else if (item.manager === 'pip' && /^[a-zA-Z0-9][a-zA-Z0-9._-]*==\d+(?:\.\d+){1,3}$/.test(pkg)) {
      const python = result.platform === 'win32' ? 'python' : 'python3';
      command = python + ' -m pip install --user --only-binary=:all: --no-input ' + pkg;
    } else if (item.manager === 'uv' && /^[a-zA-Z0-9][a-zA-Z0-9._-]*==\d+(?:\.\d+){1,3}$/.test(pkg)) {
      command = 'uv tool install --only-binary :all: ' + pkg;
    } else if (item.manager === 'go' && /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}\/[A-Za-z0-9._~+\/-]+@v\d+\.\d+\.\d+$/.test(pkg) && !pkg.includes('..') && !pkg.includes('//')) {
      command = 'go install ' + pkg;
    } else if (item.manager === 'winget' && result.platform === 'win32' && /^[A-Za-z0-9]+(?:\.[A-Za-z0-9_-]+)+$/.test(pkg) && typeof item.version === 'string' && /^\d+(?:\.\d+){1,3}$/.test(item.version)) {
      command = 'winget install --source winget --exact --id ' + pkg + ' --version ' + item.version;
    }
    if (command) installs.push({ executable: item.command, command });
  }
  let setupUrl = null;
  if (typeof requirements.setupUrl === 'string') {
    try {
      const url = new URL(requirements.setupUrl);
      if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) setupUrl = url.href;
    } catch {}
  }
  const authenticationMentioned = /(?:^#{1,4}\s*(?:authentication|auth|sign[ -]?in|login)\b|\b(?:requires?|prerequisite)[^\n]{0,100}\b(?:authentication|auth|sign[ -]?in|login)\b)/im.test(options.text ?? '');
  return { issues, installs, setupUrl, missingEnv, authentication: result.authentication, authenticationMentioned, compatibility: metadata?.compatibility };
}

/** Only explicitly declared requirements are checked. Missing metadata is not proof of compatibility. */
export async function checkSkillRequirements(requirements = {}, { platform = process.platform, find = findExecutable } = {}) {
  const platforms = Array.isArray(requirements.platforms) ? requirements.platforms.map(platformName) : [];
  const commands = Array.isArray(requirements.commands) ? requirements.commands : [];
  const invalid = commands.filter((c) => typeof c !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(c));
  const results = await Promise.all(commands.filter((c) => !invalid.includes(c)).map(async (name) => ({ name, installed: await find(name) })));
  return { platform, supported: !platforms.length || platforms.includes(platform), commands: results, invalid, authentication: Array.isArray(requirements.authentication) ? requirements.authentication.filter((x) => typeof x === 'string').slice(0, 20) : [] };
}
