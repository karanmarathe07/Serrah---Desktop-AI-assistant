import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Same output as bundle.sh, without requiring a Unix shell on Windows.
const root = path.dirname(fileURLToPath(import.meta.url));
process.chdir(root);
const dist = path.join(root, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(path.join(dist, 'node_modules'), { recursive: true });
const external = ['@huggingface/transformers', 'ogg-opus-decoder', '@mozilla/readability', 'turndown', 'turndown-plugin-gfm', 'unpdf'];
const banner = "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);";
for (const entry of ['sidekick', 'agentrun']) {
  const outfile = path.join(dist, `${entry}.mjs`);
  if (process.env.ESBUILD) {
    const result = spawnSync(process.env.ESBUILD, [`${entry}.mjs`, '--bundle', '--platform=node', '--format=esm', '--target=node22', `--outfile=${outfile}`,
      ...external.map((name) => `--external:${name}`), `--banner:js=${banner}`, '--log-level=warning'], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`esbuild failed with status ${result.status}`);
  } else {
    const { build } = await import('esbuild');
    await build({ entryPoints: [`${entry}.mjs`], bundle: true, platform: 'node', format: 'esm', target: 'node22',
      outfile, external, banner: { js: banner }, logLevel: 'warning' });
  }
}
const branded = spawnSync(process.execPath, ['rebrand.mjs', 'dist/sidekick.mjs', 'dist/agentrun.mjs'], { stdio: 'inherit' });
if (branded.error) throw branded.error;
if (branded.status !== 0) throw new Error(`Rebranding failed with status ${branded.status}`);
const done = new Set();
function copyDependency(name, from) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const src = path.join(dir, 'node_modules', name);
    if (existsSync(path.join(src, 'package.json'))) {
      if (dir !== root || done.has(name)) return;
      done.add(name);
      cpSync(src, path.join(dist, 'node_modules', name), { recursive: true, dereference: true });
      const pkg = JSON.parse(readFileSync(path.join(src, 'package.json'), 'utf8'));
      for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) copyDependency(dep, src);
      return;
    }
    if (dir === root) { console.error(`bundle: ${name} isn't installed; web_fetch will read pages as plain text`); return; }
    const parent = path.dirname(dir);
    if (parent === dir) return;
  }
}
for (const name of ['linkedom', '@mozilla/readability', 'turndown', 'turndown-plugin-gfm', 'unpdf', '@huggingface/transformers']) copyDependency(name, root);
// Include the locally provisioned model; inference must not fetch a user's chat or model data remotely.
if (existsSync(path.join(root, 'model-cache', 'Xenova', 'all-MiniLM-L6-v2', 'onnx', 'model_quantized.onnx'))) cpSync(path.join(root, 'model-cache'), path.join(dist, 'model-cache'), { recursive: true });
if (existsSync(path.join(root, 'bundled-assets', 'speech', 'Qwen3-ASR-0.6B-Q8_0.gguf'))) cpSync(path.join(root, 'bundled-assets', 'speech'), path.join(dist, 'bundled-assets', 'speech'), { recursive: true });
if (existsSync(path.join(root, 'bundled-assets', 'browser', 'agent-browser.exe'))) cpSync(path.join(root, 'bundled-assets', 'browser'), path.join(dist, 'bundled-assets', 'browser'), { recursive: true });
// Bundle only the clean Chromium runtime; Playwright's .links can contain local developer paths.
const chromium = path.join(root, 'bundled-assets', 'playwright', 'chromium-1254');
if (existsSync(path.join(chromium, 'chrome-win64', 'chrome.exe'))) cpSync(chromium, path.join(dist, 'bundled-assets', 'playwright', 'chromium-1254'), { recursive: true });
cpSync(path.join(root, 'THIRD-PARTY-BUNDLE.md'), path.join(dist, 'THIRD-PARTY-BUNDLE.md'));
mkdirSync(path.join(dist, 'beats'), { recursive: true });
for (const name of readdirSync('beats')) if (name === 'index.json' || name.endsWith('.pcm')) cpSync(path.join('beats', name), path.join(dist, 'beats', name));
writeFileSync(path.join(dist, 'package.json'), '{"type":"module"}\n');
