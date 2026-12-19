// Controlled local page and temporary recording; no personal browser profile or external site.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createAgentBrowser, resolveAgentBrowser, bundledChromium } from '../agent-browser.mjs';
const launcher = resolveAgentBrowser();
assert.equal(launcher?.source, 'bundled'); assert.ok(bundledChromium());
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-bundled-browser-'));
const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<title>Isolated fixture</title><h1>Test page</h1>'); });
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = createAgentBrowser({ session: `bundle-test-${process.pid}` });
try {
  await browser.open(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(await browser.get('title'), 'Isolated fixture');
  for (const ext of ['webm', 'mp4']) {
    const file = path.join(root, `clip.${ext}`);
    await browser.record({ action: 'start', file }); await sleep(1200); await browser.record({ action: 'stop' });
    assert.ok(fs.statSync(file).size > 0, `${ext} recording is not empty`);
  }
  console.log('bundled Chromium, browser control, WebM and MP4 recording: passed');
} finally {
  await browser.close().catch(() => {}); await new Promise((resolve) => server.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
}
