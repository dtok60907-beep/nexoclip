import test from 'node:test';
import assert from 'node:assert/strict';
import { createProviderRouter } from '../../src/providers/providerRouter.js';

test('routes Nano Banana image models directly to MuleRouter without Google or OpenRouter keys', async () => {
  const calls = [];
  const router = createProviderRouter({
    env: { MULEROUTER_API_KEY: 'mule-key' },
    fetch: async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
      if (String(url).endsWith('/vendors/google/v1/nano-banana/edit')) {
        return new Response(JSON.stringify({ id: 'nb-1', status: 'queued' }), { status: 200 });
      }
      if (String(url).endsWith('/vendors/google/v1/nano-banana/edit/nb-1')) {
        return new Response(JSON.stringify({ status: 'succeeded', outputs: ['https://cdn.example/nb.png'] }), { status: 200 });
      }
      throw new Error(`Unexpected url: ${url}`);
    },
  });
  const result = await router.generateImage({ model: 'google/gemini-2.5-flash-image', prompt: 'fox', aspectRatio: '1:1', resolution: '2K' });
  assert.equal(result.provider, 'mulerouter');
  assert.equal(calls[0].url, 'https://api.mulerouter.ai/vendors/google/v1/nano-banana/edit');
  assert.deepEqual(calls[0].body, { prompt: 'fox', resolution: '2K', aspect_ratio: '1:1' });
});

test('routes BytePlus image models directly without calling OpenRouter', async () => {
  const calls = [];
  const router = createProviderRouter({
    env: {
      OPENROUTER_API_KEY: 'invalid-router-key',
      BYTEPLUS_API_KEY: 'byteplus-key',
      BYTEPLUS_BASE_URL: 'https://ark.example/api/v3',
    },
    fetch: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/image.png' }] }), { status: 200 });
    },
  });

  const result = await router.generateImage({
    model: 'byteplus/seedream-4-5-251128',
    prompt: 'fox',
    aspectRatio: '1:1',
    resolution: '2K',
  });

  assert.equal(result.provider, 'byteplus');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://ark.example/api/v3/images/generations');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer byteplus-key');
  assert.equal(JSON.parse(calls[0].init.body).model, 'seedream-4-5-251128');
});

test('records direct provider dispatch and succeeded observations with usage', async () => {
  const observations = [];
  const router = createProviderRouter({
    env: { OPENAI_API_KEY: 'direct-key' },
    fetch: async () => new Response(JSON.stringify({ data: [{ b64_json: 'cG5n' }], usage: { input_tokens: 2, output_tokens: 3 } }), {
      headers: { 'x-request-id': 'direct-request-1' },
    }),
  });
  await router.generateImage({ model: 'openai/gpt-5-image', prompt: 'fox' }, { onProviderUsage: async (event) => observations.push(event) });
  assert.deepEqual(observations.map((event) => [event.provider, event.eventType]), [
    ['openai', 'dispatch'], ['openai', 'succeeded'],
  ]);
  assert.equal(observations[0].dispatchId, observations[1].dispatchId);
  assert.equal(observations[1].providerRequestId, 'direct-request-1');
  assert.deepEqual(observations[1].usage, { inputTokens: 2, imageOutputTokens: 3 });
});

test('does not submit or fall back when the pre-dispatch cost marker cannot be saved', async () => {
  let requests = 0;
  const router = createProviderRouter({
    env: { OPENROUTER_API_KEY: 'router-key', OPENAI_API_KEY: 'direct-key' },
    fetch: async () => { requests += 1; return new Response('', { status: 503 }); },
  });
  await assert.rejects(router.generateImage({ model: 'openai/gpt-5-image', prompt: 'fox' }, {
    onProviderUsage: async () => { throw new Error('Ledger unavailable'); },
  }), { code: 'COST_RECORDING_FAILED' });
  assert.equal(requests, 0);
});
