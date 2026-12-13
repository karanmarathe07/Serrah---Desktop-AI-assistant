import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { Agent } from '@kenkaiiii/gg-agent';
import { GoogleGenAI } from '@google/genai';
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { agentEvents } from '../agentstream.mjs';
import { createLimits, limitFrom, recoveryModel } from '../limits.mjs';
import { geminiConnect } from '../live.mjs';
import { createLiveBrain } from '../livebrain.mjs';

// Real provider clients and network transports against deterministic local endpoints.
const server = createServer(async (request, response) => {
  for await (const _chunk of request) { /* Drain the model request. */ }
  if (request.url.startsWith('/failed/')) {
    response.writeHead(404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'model not found', code: 'model_not_found' } }));
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (data) => response.write(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', model: 'gpt-4o-mini', choices: [{ index: 0, ...data }] })}\n\n`);
  send({ delta: { role: 'assistant', content: 'Recovered on backup' }, finish_reason: null });
  send({ delta: {}, finish_reason: 'stop' });
  response.end('data: [DONE]\n\n');
});

let connections = 0;
const sockets = [];
const ws = new WebSocketServer({ server, verifyClient: (_info, accept) => {
  if (++connections === 2) accept(false, 503, 'Service Unavailable');
  else accept(true);
} });
const responses = [];
ws.on('connection', (socket) => {
  sockets.push(socket);
  socket.on('message', (data) => {
    const message = JSON.parse(data);
    if (message.setup) socket.send(JSON.stringify({ setupComplete: {} }));
    if (message.toolResponse) responses.push(message.toolResponse);
  });
});

const until = async (check) => {
  const deadline = Date.now() + 8000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for model transport');
    await sleep(10);
  }
};
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const runClassic = async (route) => {
  const agent = new Agent({ model: 'gpt-4o-mini', provider: 'openai', baseUrl: `${baseUrl}/${route}/v1`,
    resolveCredentials: async () => ({ apiKey: 'test-key' }), system: 'Test', maxTurns: 1, tools: [] });
  let output = '';
  for await (const event of agentEvents(agent.prompt('Reply briefly.'))) {
    if (event.type === 'error') throw event.error;
    if (event.type === 'text_delta') output += event.text;
  }
  return output;
};

let brain;
try {
  const failure = await runClassic('failed').then(() => null, (error) => error);
  const limit = limitFrom(failure);
  assert.equal(limit?.kind, 'missing');
  const limits = createLimits();
  limits.mark('openai:primary', limit.until, limit.kind);
  const order = [{ provider: 'openai', spec: 'openai:primary' }, { provider: 'openai', spec: 'openai:backup' }];
  assert.equal(recoveryModel(order, limits, { toolStarted: true }), null);
  assert.equal(recoveryModel(order, limits)?.spec, 'openai:backup');
  assert.equal(await runClassic('backup'), 'Recovered on backup');

  class LocalGeminiSDK extends GoogleGenAI {
    constructor(options) { super({ ...options, httpOptions: { ...options.httpOptions, baseUrl } }); }
  }
  let actions = 0;
  const events = [];
  brain = createLiveBrain({ key: 'test-key', system: 'Test', emit: (event) => events.push(event),
    connect: geminiConnect('test-key', async () => ({ GoogleGenAI: LocalGeminiSDK })),
    tools: [{ name: 'fixture_action', description: 'Increment fixture counter', parameters: z.object({}), execute: async () => `Count ${++actions}` }] });
  await brain.start();
  assert.equal(brain.state, 'listening');
  const message = { toolCall: { functionCalls: [{ id: 'before-drop', name: 'fixture_action', args: {} }] } };
  sockets[0].send(JSON.stringify({ sessionResumptionUpdate: { resumable: true, newHandle: 'test-handle' } }));
  sockets[0].send(JSON.stringify(message));
  await until(() => responses.length === 1);
  sockets[0].terminate();
  await until(() => connections === 3 && brain.state === 'listening');
  sockets[1].send(JSON.stringify(message));
  await until(() => responses.length === 2);
  assert.deepEqual(responses[0], responses[1]);
  assert.equal(actions, 1);
  assert.ok(!events.some((event) => event.type === 'error'));
  console.log('Classic HTTP model failure and Live WebSocket recovery passed');
} finally {
  brain?.stop();
  for (const socket of sockets) socket.terminate();
  ws.close();
  await new Promise((resolve) => server.close(resolve));
}
