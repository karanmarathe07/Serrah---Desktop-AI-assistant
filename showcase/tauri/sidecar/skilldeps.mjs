// Declarative compatibility checks only. A skill's text is never executed here.
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants, readdirSync } from 'node:fs';
import { access, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { dataPaths } from './datadir.mjs';

const EXECUTABLE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
const NPM_SPEC = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@\d+\.\d+\.\d{1,9})?$/;
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const PIP_SPEC = /^([a-zA-Z0-9][a-zA-Z0-9._-]*)==(\d+(?:\.\d+){1,3})$/;
const GO_SPEC = /^([a-z0-9][a-z0-9.-]*\.[a-z]{2,}\/[A-Za-z0-9._~+/-]+)@v(\d+\.\d+\.\d+)$/;
const BREW_SPEC = /^[a-z0-9][a-z0-9+._-]{0,60}(?:\/[a-z0-9][a-z0-9+._-]{0,60}){0,2}$/;
const WINGET_ID = /^[A-Za-z0-9]+(?:\.[A-Za-z0-9_-]+)+$/;
const WINGET_VERSION = /^\d+(?:\.\d+){1,3}$/;
const SUPPORTED_MANAGERS = new Set(['npm', 'brew', 'pip', 'uv', 'go', 'winget']);

const platformName = (name) => name === 'macos' ? 'darwin' : name === 'windows' ? 'win32' : name;
const trim = (value, max) => String(value ?? '').trim().slice(0, max);

function pathKey(env) {
  return Object.keys(env).find((name) => /^path$/i.test(name)) ?? 'PATH';
}

function pathParts(value, platform) {
  return String(value ?? '').split(platform === 'win32' ? ';' : ':').map((item) => item.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
}

function expandVars(value, env, platform) {
  if (platform !== 'win32') return String(value ?? '');
  return String(value ?? '').replace(/%([^%]+)%/g, (whole, name) => env[name] ?? env[name.toUpperCase()] ?? whole);
}

// Where package managers commonly put user-level tools even when the app started with an older PATH.
export function knownExecutableDirs({ platform = process.platform, env = process.env } = {}) {
  const home = env.USERPROFILE || env.HOME || os.homedir();
  const out = [];
  const add = (dir) => { if (dir && path.isAbsolute(dir)) out.push(path.normalize(dir)); };
  if (platform === 'win32') {
    add(env.APPDATA && path.join(env.APPDATA, 'npm'));
    add(env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
    add(home && path.join(home, 'go', 'bin'));
    add(home && path.join(home, '.local', 'bin'));
    add(home && path.join(home, '.cargo', 'bin'));
    add(home && path.join(home, 'scoop', 'shims'));
    add(env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'pnpm'));
    for (const base of [env.APPDATA && path.join(env.APPDATA, 'Python'), env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Python')]) {
      if (!base) continue;
      try { for (const name of readdirSync(base)) add(path.join(base, name, 'Scripts')); } catch {}
    }
  } else {
    add(home && path.join(home, '.local', 'bin'));
    add(home && path.join(home, 'go', 'bin'));
    add(home && path.join(home, '.cargo', 'bin'));
    add('/opt/homebrew/bin');
    add('/usr/local/bin');
    add('/home/linuxbrew/.linuxbrew/bin');
  }
  return [...new Set(out)];
}

/** The full path of the first matching executable, or null. */
export async function findExecutablePath(name, { env = process.env, platform = process.platform, dirs = null } = {}) {
  if (!EXECUTABLE.test(String(name ?? ''))) return null;
  const extensions = platform === 'win32' && !/\.(exe|cmd|bat|com)$/i.test(name) ? ['.exe', '.cmd', '.bat', '.com', ''] : [''];
  const search = dirs ?? [...pathParts(env[pathKey(env)], platform), ...knownExecutableDirs({ platform, env })];
  for (const dir of search) {
    if (!path.isAbsolute(dir)) continue;
    for (const ext of extensions) {
      const candidate = path.join(dir, name + ext);
      try {
        await access(candidate, platform === 'win32' ? constants.F_OK : constants.X_OK);
        if ((await stat(candidate)).isFile()) return candidate;
      } catch {}
    }
  }
  return null;
}

export async function findExecutable(name, options = {}) {
  return !!(await findExecutablePath(name, options));
}

// Windows installers (notably winget and some Python tools) change the registry PATH of the user or machine.
// A process keeps the PATH it started with, so reread the registry once after an install. Everything here is a
// lookup: no installer, shell profile or downloaded script is run.
export function readWindowsRegistryPath({ env = process.env } = {}) {
  const read = (key) => {
    try {
      const out = execFileSync('reg', ['query', key, '/v', 'Path'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      return out.match(/^\s*Path\s+REG_\w+\s+(.*)$/im)?.[1] ?? '';
    } catch { return ''; }
  };
  return [read('HKCU\\Environment'), read('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment')]
    .map((value) => expandVars(value, env, 'win32')).filter(Boolean).join(';');
}

/** Adds registry and user-level package folders to this process's PATH. Returns the resulting entries. */
export function refreshExecutablePath({ platform = process.platform, env = process.env, extra = [], readWindowsPath = readWindowsRegistryPath } = {}) {
  const key = pathKey(env);
  const dirs = pathParts(env[key], platform);
  if (platform === 'win32') {
    let registry = '';
    try { registry = readWindowsPath({ env }) || ''; } catch {}
    dirs.push(...pathParts(registry, platform));
  }
  dirs.push(...extra, ...knownExecutableDirs({ platform, env }));
  const seen = new Set();
  const next = [];
  for (const dir of dirs) {
    const normalized = path.normalize(dir);
    const identity = platform === 'win32' ? normalized.toLowerCase() : normalized;
    if (seen.has(identity)) continue;
    seen.add(identity);
    next.push(normalized);
  }
  env[key] = next.join(platform === 'win32' ? ';' : ':');
  return next;
}

export const skillRuntimeEnabled = () => process.env.JARVIS_SKILL_RUNTIME === '1';

function validSkillName(skill) {
  return typeof skill === 'string' && skill.length > 0 && skill.length <= 200;
}

function verificationFile(skill, executable) {
  if (!validSkillName(skill) || !EXECUTABLE.test(String(executable ?? ''))) throw new Error('Invalid dependency identifier.');
  const folder = createHash('sha256').update(skill).digest('hex');
  return path.join(dataPaths().dir, 'skill-dependencies', folder, `${executable}.unverified`);
}

const dependencyKey = (skill, executable) => `${createHash('sha256').update(String(skill)).digest('hex')}:${executable}`;
const registryFile = () => path.join(dataPaths().dir, 'skill-dependencies', 'registry.json');

function emptyRegistry() {
  return { version: 1, dependencies: {} };
}

/** The persistent dependency registry: manager, package, command, version and verification time per skill/executable. */
export async function readDependencyRegistry() {
  try {
    const parsed = JSON.parse(await readFile(registryFile(), 'utf8'));
    if (parsed && parsed.version === 1 && parsed.dependencies && typeof parsed.dependencies === 'object' && !Array.isArray(parsed.dependencies)) return parsed;
  } catch (error) { if (error.code !== 'ENOENT') { /* a corrupt registry is rebuilt; markers stay authoritative */ } }
  return emptyRegistry();
}

let registryQueue = Promise.resolve();
function updateRegistry(mutate) {
  const run = registryQueue.then(async () => {
    const data = await readDependencyRegistry();
    const result = await mutate(data);
    const file = registryFile();
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
    await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, file);
    return result;
  });
  registryQueue = run.then(() => {}, () => {});
  return run;
}

/** The stored record for one dependency, or null. */
export async function dependencyRecord(skill, executable) {
  if (!validSkillName(skill) || !EXECUTABLE.test(String(executable ?? ''))) return null;
  const data = await readDependencyRegistry();
  return data.dependencies[dependencyKey(skill, executable)] ?? null;
}

/** Records a successful verification, or a pending/failed one. Callers must not set verified until a version check passed. */
export async function markDependencyVerification(skill, executable, verified, details = {}) {
  const file = verificationFile(skill, executable);
  // Pending first, then the registry: if either step fails the .unverified marker (or registry entry) still
  // blocks the skill. A verified record is written before the marker is removed, so a write failure cannot
  // make an unverified dependency look ready.
  if (!verified) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, '', { mode: 0o600 });
  }
  await updateRegistry((data) => {
    const key = dependencyKey(skill, executable);
    const old = data.dependencies[key] ?? {};
    const now = Date.now();
    data.dependencies[key] = {
      skill,
      executable,
      status: verified ? 'verified' : 'pending',
      manager: details.manager ?? old.manager ?? null,
      package: details.package ?? old.package ?? null,
      command: details.command ?? old.command ?? null,
      version: verified ? (details.version ?? old.version ?? null) : null,
      installedAt: old.installedAt ?? (verified ? now : null),
      verifiedAt: verified ? now : null,
      pendingAt: verified ? null : now,
      updatedAt: now,
    };
  });
  if (verified) await unlink(file).catch((error) => { if (error.code !== 'ENOENT') throw error; });
}

/** Removes the pending marker and the registry record (a completed rollback). */
export async function removeDependencyRecord(skill, executable) {
  const file = verificationFile(skill, executable);
  // Drop the record first. If removing the marker then fails, the dependency is still blocked, not ready.
  await updateRegistry((data) => { delete data.dependencies[dependencyKey(skill, executable)]; });
  await unlink(file).catch((error) => { if (error.code !== 'ENOENT') throw error; });
}

export async function unverifiedDependencies(skill) {
  const directory = path.dirname(verificationFile(skill, 'placeholder'));
  const pending = new Set();
  try {
    for (const name of await readdir(directory)) {
      if (/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}\.unverified$/.test(name)) pending.add(name.slice(0, -'.unverified'.length));
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const data = await readDependencyRegistry();
  for (const entry of Object.values(data.dependencies)) {
    if (entry?.skill === skill && entry.status !== 'verified' && EXECUTABLE.test(String(entry.executable ?? ''))) pending.add(entry.executable);
  }
  return [...pending].sort();
}

/** A version-shaped first useful line, or null. Error text and "not found" shims never count. */
export function parseVersionOutput(output) {
  const lines = String(output ?? '').replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 12);
  for (const line of lines) {
    if (/(not found|not recognized|no such file|command not found|cannot find|failed|error|usage|denied)/i.test(line)) continue;
    // "go1.27.5" has no word boundary between "go" and the version, so allow Go's prefix explicitly.
    const match = /\b(?:version\s*|go\s*)?v?(\d+\.\d+(?:\.\d+)?)\b/i.exec(line);
    if (match) return { version: match[1], line: trim(line, 200) };
  }
  return null;
}

async function npmView(packageSpec) {
  // Metadata only. On Windows npm is a .cmd shim, so cmd.exe runs it with validated arguments instead of a shell
  // string built by Node.
  const args = ['view', packageSpec, 'scripts', '--json'];
  const file = process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : 'npm';
  const argv = process.platform === 'win32' ? ['/d', '/s', '/c', `npm ${args.join(' ')}`] : args;
  return new Promise((resolve) => {
    execFile(file, argv, {
      timeout: 20_000, windowsHide: true, maxBuffer: 1 << 20, encoding: 'utf8',
    }, (error, stdout, stderr) => resolve({ error, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }));
  });
}

/**
 * Look up an npm package's install scripts without executing them. Returns { known: false } when npm can't answer
 * (offline, not installed, unpublished); callers then keep --ignore-scripts as the safe fallback.
 */
export async function inspectNpmPostinstall(packageSpec, { run = npmView } = {}) {
  if (!NPM_SPEC.test(String(packageSpec ?? ''))) return { known: false, scripts: [] };
  let result;
  try { result = await run(packageSpec); } catch { return { known: false, scripts: [] }; }
  if (!result || result.error) return { known: false, scripts: [] };
  let scripts;
  try { scripts = JSON.parse(String(result.stdout ?? '').trim() || '{}'); } catch { return { known: false, scripts: [] }; }
  if (typeof scripts === 'string') { try { scripts = JSON.parse(scripts); } catch { return { known: false, scripts: [] }; } }
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return { known: false, scripts: [] };
  const names = ['preinstall', 'install', 'postinstall'].filter((name) => typeof scripts[name] === 'string' && scripts[name].trim());
  return { known: true, scripts: names };
}

function npmParts(packageSpec) {
  if (!NPM_SPEC.test(String(packageSpec ?? ''))) return null;
  const at = String(packageSpec).lastIndexOf('@');
  if (at > 0) return { name: packageSpec.slice(0, at), version: packageSpec.slice(at + 1) };
  return { name: packageSpec, version: null };
}

/** A safe uninstall command for a recorded dependency, or null when the manager has no supported rollback. */
export function rollbackCommandFor(record) {
  const manager = record?.manager;
  const pkg = record?.package;
  if (typeof pkg !== 'string') return null;
  if (manager === 'npm') {
    const parts = npmParts(pkg);
    return parts ? `npm uninstall --global ${parts.name}` : null;
  }
  if (manager === 'pip') {
    const match = PIP_SPEC.exec(pkg);
    if (!match) return null;
    const python = process.platform === 'win32' ? 'python' : 'python3';
    return `${python} -m pip uninstall --yes ${match[1]}`;
  }
  if (manager === 'uv') {
    const match = PIP_SPEC.exec(pkg);
    return match ? `uv tool uninstall ${match[1]}` : null;
  }
  if (manager === 'brew') {
    if (!BREW_SPEC.test(pkg)) return null;
    const formula = pkg.split('/').pop();
    return formula ? `brew uninstall ${formula}` : null;
  }
  if (manager === 'winget') {
    if (!WINGET_ID.test(String(pkg)) || !WINGET_VERSION.test(String(record.version ?? ''))) return null;
    return `winget uninstall --exact --id ${pkg} --version ${record.version} --accept-source-agreements`;
  }
  return null;
}

/** Executables a skill explicitly declares (requirements, install recipes or allowed-tools), as a Set. */
export function declaredExecutables(metadata) {
  const requirements = metadata?.metadata?.serrah ?? {};
  const legacy = metadata?.metadata?.openclaw;
  const allowed = typeof metadata?.['allowed-tools'] === 'string' ? metadata['allowed-tools'] : '';
  const out = new Set();
  const add = (name) => { if (typeof name === 'string' && EXECUTABLE.test(name)) out.add(name); };
  for (const name of Array.isArray(requirements.commands) ? requirements.commands : []) add(name);
  for (const item of Array.isArray(requirements.install) ? requirements.install : []) add(item?.command);
  for (const name of Array.isArray(legacy?.requires?.bins) ? legacy.requires.bins : []) add(name);
  for (const name of Array.isArray(legacy?.requires?.anyBins) ? legacy.requires.anyBins : []) add(name);
  for (const recipe of Array.isArray(legacy?.install) ? legacy.install : []) {
    for (const name of Array.isArray(recipe?.bins) ? recipe.bins : []) add(name);
  }
  for (const match of allowed.matchAll(/\bBash\(([\w.-]+):\*\)/g)) add(match[1]);
  return out;
}

function supportedPlan(item, platform) {
  const executable = item?.command;
  const manager = item?.manager;
  const pkg = item?.package;
  if (!EXECUTABLE.test(String(executable ?? ''))) return null;
  if (!SUPPORTED_MANAGERS.has(manager)) return { manual: `${manager || 'This'} installation is not supported automatically. Install ${executable} manually from the publisher, then use verify_skill_dependency.` };
  if (item.scripts === 'required' || item.postInstall === true || item.postinstall === true) {
    return { manual: `The publisher says ${executable} needs a post-install script. Serrah does not run post-install scripts. Install it yourself from the publisher, then use verify_skill_dependency.` };
  }
  if (typeof pkg !== 'string' || !pkg || pkg.length > 160) {
    return { manual: `The publisher's ${manager} recipe for ${executable} is incomplete, so Serrah won't run it. Install ${executable} manually from the publisher, then use verify_skill_dependency.` };
  }
  if (manager === 'npm') {
    const parts = npmParts(pkg);
    if (!parts) return { manual: `The publisher's npm recipe for ${executable} is not a valid, pinned package name, so Serrah won't run it. Install ${executable} manually from the publisher, then use verify_skill_dependency.` };
    return { plan: { executable, manager, package: pkg, version: parts.version, command: `npm install --global --ignore-scripts ${pkg}`, rollbackCommand: `npm uninstall --global ${parts.name}` } };
  }
  if (manager === 'brew') {
    if (!['darwin', 'linux'].includes(platform)) return { manual: `Homebrew is not available on ${platform}. Install ${executable} another way, then use verify_skill_dependency.` };
    if (!BREW_SPEC.test(pkg) || pkg.includes('..')) return { manual: `The publisher's Homebrew recipe for ${executable} is not valid, so Serrah won't run it. Install ${executable} manually from the publisher, then use verify_skill_dependency.` };
    return { plan: { executable, manager, package: pkg, version: null, command: `brew install ${pkg}`, rollbackCommand: `brew uninstall ${pkg.split('/').pop()}` } };
  }
  if (manager === 'pip' || manager === 'uv') {
    const match = PIP_SPEC.exec(pkg);
    if (!match) return { manual: `The publisher's ${manager} recipe for ${executable} is not pinned to an exact version, so Serrah won't run it. Install ${executable} manually from the publisher, then use verify_skill_dependency.` };
    const python = platform === 'win32' ? 'python' : 'python3';
    return manager === 'pip'
      ? { plan: { executable, manager, package: pkg, version: match[2], command: `${python} -m pip install --user --only-binary=:all: --no-input ${pkg}`, rollbackCommand: `${python} -m pip uninstall --yes ${match[1]}` } }
      : { plan: { executable, manager, package: pkg, version: match[2], command: `uv tool install --no-build ${pkg}`, rollbackCommand: `uv tool uninstall ${match[1]}` } };
  }
  if (manager === 'go') {
    const match = GO_SPEC.exec(pkg);
    if (!match || pkg.includes('..') || pkg.includes('//')) return { manual: `The publisher's Go recipe for ${executable} is not a valid, pinned module path, so Serrah won't run it. Install ${executable} manually from the publisher, then use verify_skill_dependency.` };
    return { plan: { executable, manager, package: pkg, version: match[2], command: `go install ${pkg}`, rollbackCommand: null } };
  }
  if (manager === 'winget') {
    if (platform !== 'win32') return { manual: `winget is only available on Windows. Install ${executable} another way, then use verify_skill_dependency.` };
    if (!WINGET_ID.test(pkg) || typeof item.version !== 'string' || !WINGET_VERSION.test(item.version)) return { manual: `The publisher's winget recipe for ${executable} is not exactly pinned, so Serrah won't run it. Install ${executable} manually from the publisher, then use verify_skill_dependency.` };
    return { plan: { executable, manager, package: pkg, version: item.version, command: `winget install --source winget --exact --id ${pkg} --version ${item.version} --accept-package-agreements --accept-source-agreements`, rollbackCommand: `winget uninstall --exact --id ${pkg} --version ${item.version} --accept-source-agreements` } };
  }
  return null;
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
  const manualReasons = new Map();
  const recipes = [...declared(requirements.install)];
  for (const recipe of declared(legacy?.install)) {
    if (Array.isArray(recipe?.os) && !recipe.os.map(platformName).includes(result.platform)) continue;
    for (const executable of declared(recipe?.bins)) {
      if (recipe.kind === 'node') recipes.push({ manager: 'npm', package: recipe.package, command: executable });
      else if (recipe.kind === 'brew') recipes.push({ manager: 'brew', package: recipe.formula, command: executable });
      else if (recipe.kind) manualReasons.set(executable, `${recipe.kind} installation is not supported automatically. Install ${executable} manually from the publisher, then use verify_skill_dependency.`);
    }
  }
  for (const item of recipes) {
    if (!result.supported || !missing.has(item?.command)) continue;
    const made = supportedPlan(item, result.platform);
    if (!made) continue;
    if (made.plan) installs.push(made.plan);
    else if (made.manual && !manualReasons.has(item.command)) manualReasons.set(item.command, made.manual);
  }
  const covered = new Set(installs.map((item) => item.executable));
  const manualInstalls = [];
  for (const executable of missing) {
    if (covered.has(executable)) continue;
    const reason = manualReasons.get(executable) || `No supported automatic installer is declared for ${executable}. Install it manually from the publisher, then use verify_skill_dependency.`;
    manualInstalls.push({ executable, reason: trim(reason, 600) });
  }
  let setupUrl = null;
  if (typeof requirements.setupUrl === 'string') {
    try {
      const url = new URL(requirements.setupUrl);
      if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) setupUrl = url.href;
    } catch {}
  }
  const authenticationMentioned = /(?:^#{1,4}\s*(?:authentication|auth|sign[ -]?in|login)\b|\b(?:requires?|prerequisite)[^\n]{0,100}\b(?:authentication|auth|sign[ -]?in|login)\b)/im.test(options.text ?? '');
  return { issues, installs, manualInstalls, manual: [...new Set(manualInstalls.map((item) => item.reason))], setupUrl, missingEnv, authentication: result.authentication, authenticationMentioned, compatibility: metadata?.compatibility };
}

/** Only explicitly declared requirements are checked. Missing metadata is not proof of compatibility. */
export async function checkSkillRequirements(requirements = {}, { platform = process.platform, find = findExecutable } = {}) {
  const platforms = Array.isArray(requirements.platforms) ? requirements.platforms.map(platformName) : [];
  const commands = Array.isArray(requirements.commands) ? requirements.commands : [];
  const invalid = commands.filter((c) => typeof c !== 'string' || !EXECUTABLE.test(c));
  const results = await Promise.all(commands.filter((c) => !invalid.includes(c)).map(async (name) => ({ name, installed: await find(name) })));
  return { platform, supported: !platforms.length || platforms.includes(platform), commands: results, invalid, authentication: Array.isArray(requirements.authentication) ? requirements.authentication.filter((x) => typeof x === 'string').slice(0, 20) : [] };
}
