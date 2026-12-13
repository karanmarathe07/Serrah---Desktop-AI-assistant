import { createServer, get } from 'node:http';
import { createAgentBrowser, resolveAgentBrowser } from '../agent-browser.mjs';

const browserUserProfile = process.env.USERPROFILE;

export async function withRealBrowser(mode, run) {
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end('<title>Recovery fixture</title><main id="result">Verified in Chrome</main>');
  });
  const launcher = resolveAgentBrowser({ env: { ...process.env, JARVIS_AGENT_BROWSER: '' } });
  const browser = createAgentBrowser({ session: `recovery-${mode}-${process.pid}`, launcher });
  const testUserProfile = process.env.USERPROFILE;
  if (process.platform === 'win32' && browserUserProfile) process.env.USERPROFILE = browserUserProfile;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    await browser.open(`http://127.0.0.1:${server.address().port}/`);
    await run(browser);
  } finally {
    await browser.close().catch(() => {});
    if (testUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = testUserProfile;
    await new Promise((resolve) => server.close(resolve));
  }
}

// The model and browser adapter are test doubles, but the first request really loses its TCP connection.
export async function withResetBrowser(run) {
  let requests = 0;
  const server = createServer((req, res) => {
    if (++requests === 1) req.socket.destroy();
    else res.end('Inspection recovered');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    await run({ snapshot: ({ signal }) => new Promise((resolve, reject) => {
      get(`http://127.0.0.1:${server.address().port}/`, { signal }, (response) => {
        response.setEncoding('utf8');
        let snapshot = '';
        response.on('data', (chunk) => { snapshot += chunk; });
        response.on('end', () => resolve({ snapshot }));
        response.on('error', reject);
      }).on('error', reject);
    }) });
    if (requests !== 2) throw new Error(`Expected two requests, received ${requests}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
