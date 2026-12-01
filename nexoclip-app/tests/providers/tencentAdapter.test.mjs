import test from 'node:test';
import assert from 'node:assert/strict';
import { createTencentAdapter, TOKENHUB_USD_PER_MILLION_TOKENS } from '../../src/providers/tencent/adapter.js';
import { createProviderRouter } from '../../src/providers/providerRouter.js';
import { getDirectProvider } from '../../src/providers/providerRegistry.js';
import {
  estimateVideoCostUsd,
  estimateGenerationCredits,
  actualVideoCostUsd,
  actualGenerationCostUsd,
  actualGenerationCredits,
} from '../../src/services/generationPricing.js';

test('registry maps Kling 4.0 and Wand Vega 1.5 Pro to direct tencent provider', () => {
  assert.equal(getDirectProvider('kling-video-v4')?.provider, 'tencent');
  assert.equal(getDirectProvider('tencent/kling-video-v4')?.provider, 'tencent');
  assert.equal(getDirectProvider('ep-vbgrgxps')?.provider, 'tencent');
  assert.equal(getDirectProvider('wand-vega-video-1.5-pro')?.provider, 'tencent');
  assert.equal(getDirectProvider('tencent/wand-vega-video-1.5-pro')?.provider, 'tencent');
  assert.equal(getDirectProvider('ep-ai4g9eov')?.provider, 'tencent');
});

test('Tencent adapter submits Kling 4.0 T2V, polls succeeded task, and computes exact USD cost', async () => {
  const calls = [];
  const adapter = createTencentAdapter({
    apiKey: 'test-tokenhub-key',
    fetch: async (url, init = {}) => {
      calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/wand/kling/text-to-video')) {
        return new Response(JSON.stringify({
          code: 0,
          data: [{ id: '1541306302-kling_video_v4-abc', status: 'queued' }],
          message: 'SUCCEED',
        }), { status: 200 });
      }
      if (url.endsWith('/wand/kling/tasks/1541306302-kling_video_v4-abc')) {
        return new Response(JSON.stringify({
          code: 0,
          data: [{
            id: '1541306302-kling_video_v4-abc',
            status: 'succeeded',
            outputs: [{ type: 'video', url: 'https://cos.example/kling.mp4', duration: '30.041' }],
          }],
          message: 'SUCCEED',
          tokenhub_usage: { total_tokens: 4406250 },
        }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const submitted = await adapter.submit({
    model: 'ep-vbgrgxps',
    prompt: 'Realistic UGC whey protein ad',
    resolution: '1080p',
    aspectRatio: '9:16',
    duration: 30,
  });
  assert.equal(submitted.provider, 'tencent');
  assert.equal(submitted.providerRequestId, 'tencent:kling:1541306302-kling_video_v4-abc');
  assert.equal(calls[0].body.settings.duration, 30);
  assert.equal(calls[0].body.settings.aspect_ratio, '9:16');
  assert.equal(calls[0].body.settings.resolution, '1080p');

  const polled = await adapter.poll(submitted.providerRequestId);
  assert.equal(polled.status, 'completed');
  assert.equal(polled.output, 'https://cos.example/kling.mp4');
  assert.equal(polled.usage.total_tokens, 4406250);
  assert.equal(polled.usage.costUsd, (4406250 * TOKENHUB_USD_PER_MILLION_TOKENS) / 1e6);
});

test('Tencent adapter submits Kling 4.0 I2V (first/last frame) and Omni (reference images)', async () => {
  const calls = [];
  const adapter = createTencentAdapter({
    apiKey: 'test-tokenhub-key',
    fetch: async (url, init = {}) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ code: 0, data: [{ id: 'kling-id', status: 'queued' }] }), { status: 200 });
    },
  });

  await adapter.submit({
    model: 'ep-vbgrgxps',
    prompt: 'Smooth pan',
    frameImages: [{ frame_type: 'first_frame', image_url: { url: 'https://cdn.example/start.jpg' } }],
    duration: 5,
    resolution: '1080p',
  });
  assert.ok(calls[0].url.endsWith('/wand/kling/image-to-video'));
  assert.deepEqual(calls[0].body.contents, [
    { type: 'prompt', text: 'Smooth pan' },
    { type: 'first_frame', url: 'https://cdn.example/start.jpg' },
  ]);

  await adapter.submit({
    model: 'ep-vbgrgxps',
    prompt: 'Creator @Image1 holding @Image2 matching @Video 1',
    referenceImages: ['https://cdn.example/char.jpg', 'https://cdn.example/prod.jpg'],
    referenceVideos: ['https://cdn.example/part1.mp4'],
    aspectRatio: '9:16',
    duration: 10,
    generateAudio: true,
  });
  assert.ok(calls[1].url.endsWith('/wand/kling/omni-video'));
  assert.equal(calls[1].body.contents.length, 4);
  assert.equal(calls[1].body.contents[0].text, 'Creator @image_1 holding @image_2 matching @video_1');
  assert.equal(calls[1].body.contents[1].type, 'refer_image');
  assert.equal(calls[1].body.contents[3].type, 'feature_video');
  assert.equal(calls[1].body.settings.audio, 'native');
});

test('Tencent adapter submits Wand Vega 1.5 Pro and polls succeeded video_url + usage', async () => {
  const calls = [];
  const adapter = createTencentAdapter({
    apiKey: 'test-tokenhub-key',
    fetch: async (url, init = {}) => {
      calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/wand/vega-videos/tasks')) {
        return new Response(JSON.stringify({ id: '1541306302-wand_vega_video_1_5_pro-xyz', status: 'queued' }), { status: 200 });
      }
      if (url.endsWith('/wand/vega-videos/tasks/1541306302-wand_vega_video_1_5_pro-xyz')) {
        return new Response(JSON.stringify({
          id: '1541306302-wand_vega_video_1_5_pro-xyz',
          model: 'wand-vega-video-1.5-pro',
          status: 'succeeded',
          duration: 30,
          ratio: '9:16',
          resolution: '1080P',
          content: { video_url: 'https://cos.example/vega.mp4' },
          tokenhub_usage: { total_tokens: 7460625 },
        }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const submitted = await adapter.submit({
    model: 'ep-ai4g9eov',
    prompt: 'Indonesian UGC ad',
    resolution: '1080p',
    aspectRatio: '9:16',
    duration: 30,
  });
  assert.equal(submitted.providerRequestId, 'tencent:vega:1541306302-wand_vega_video_1_5_pro-xyz');
  assert.equal(calls[0].body.resolution, '1080P');
  assert.equal(calls[0].body.ratio, '9:16');
  assert.equal(calls[0].body.duration, 30);
  assert.deepEqual(calls[0].body.content, [{ type: 'text', text: 'Indonesian UGC ad' }]);

  const polled = await adapter.poll(submitted.providerRequestId);
  assert.equal(polled.status, 'completed');
  assert.equal(polled.output, 'https://cos.example/vega.mp4');
  assert.equal(polled.usage.total_tokens, 7460625);
  assert.equal(polled.usage.costUsd, (7460625 * TOKENHUB_USD_PER_MILLION_TOKENS) / 1e6);
});

test('Tencent adapter registers, polls, and deletes Vega material-library assets', async () => {
  const calls = [];
  const adapter = createTencentAdapter({
    apiKey: 'test-tokenhub-key',
    fetch: async (url, init = {}) => {
      calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
      if ((init.method || 'GET') === 'POST') return new Response(JSON.stringify({ id: 'vega-material-1' }), { status: 201 });
      if (url.endsWith('/vega-video-assets/vega-material-1')) return new Response(JSON.stringify({ id: 'vega-material-1', status: 'DONE' }), { status: 200 });
      return new Response(JSON.stringify({ deleted: true }), { status: 200 });
    },
  });

  assert.deepEqual(await adapter.createVegaMaterial({ url: 'https://cdn.example/person.jpg', assetType: 'Image', assetName: 'person' }), { id: 'vega-material-1' });
  assert.equal((await adapter.getVegaMaterial('vega-material-1')).status, 'DONE');
  await adapter.deleteVegaMaterial('vega-material-1');
  assert.deepEqual(calls.map(call => call.method), ['POST', 'GET', 'POST']);
  assert.deepEqual(calls[0].body, { action: 'create', url: 'https://cdn.example/person.jpg', asset_type: 'Image', asset_name: 'person' });
  assert.deepEqual(calls[2].body, { action: 'delete', id: 'vega-material-1' });
});

test('providerRouter dispatches Tencent video and MuleRouter Nano Banana / GPT Image 2 without OpenRouter, Google, or OpenAI keys', async () => {
  const seenUrls = [];
  const bodies = {};
  const router = createProviderRouter({
    env: {
      TOKENHUB_API_KEY: 'th-key',
      MULEROUTER_API_KEY: 'mule-key',
    },
    fetch: async (url, init = {}) => {
      const u = String(url);
      seenUrls.push(u);
      if (init.body) bodies[u] = JSON.parse(init.body);
      if (u.endsWith('/wand/si-image/generation')) {
        return new Response(JSON.stringify({ request_id: 'req-img-1', data: [{ url: 'https://cdn.example/seedream-tencent.jpg', output_format: 'jpeg' }] }), { status: 200 });
      }
      if (u.includes('tokenhub-intl.tencentcloudmaas.com')) {
        return new Response(JSON.stringify({ id: 'vega-99', status: 'queued' }), { status: 200 });
      }
      if (u.endsWith('/vendors/google/v1/nano-banana-pro/edit')) {
        return new Response(JSON.stringify({ status: 'succeeded', outputs: ['https://cdn.example/nb-pro.png'] }), { status: 200 });
      }
      if (u.endsWith('/vendors/openai/v1/gpt-image-2/edit')) {
        return new Response(JSON.stringify({ status: 'succeeded', outputs: ['https://cdn.example/gpt2.png'] }), { status: 200 });
      }
      throw new Error(`Unexpected provider call: ${url}`);
    },
  });

  const video = await router.submitVideo({ model: 'tencent/wand-vega-video-1.5-pro', prompt: 'hello', duration: 5 });
  assert.equal(video.provider, 'tencent');

  const seedream = await router.generateImage({
    model: 'tencent/seedream-5.0-pro',
    prompt: 'a cat sitting on a windowsill at sunset',
    aspectRatio: '9:16',
    referenceImages: ['https://example.com/reference.jpg'],
  });
  assert.equal(seedream.provider, 'tencent');
  assert.deepEqual(bodies['https://tokenhub-intl.tencentcloudmaas.com/v1/wand/si-image/generation'], {
    model: 'ep-u7ss2xgp',
    prompt: 'a cat sitting on a windowsill at sunset',
    size: '1440x2560',
    images: ['https://example.com/reference.jpg'],
  });

  const nano = await router.generateImage({ model: 'google/gemini-3-pro-image', prompt: 'sunset', resolution: '2K', aspectRatio: '1:1' });
  assert.equal(nano.provider, 'mulerouter');
  assert.deepEqual(bodies['https://api.mulerouter.ai/vendors/google/v1/nano-banana-pro/edit'], {
    prompt: 'sunset',
    resolution: '2K',
    aspect_ratio: '1:1',
  });

  const gpt = await router.generateImage({ model: 'openai/gpt-image-2', prompt: 'sunset', aspectRatio: 'auto' });
  assert.equal(gpt.provider, 'mulerouter');
  assert.deepEqual(bodies['https://api.mulerouter.ai/vendors/openai/v1/gpt-image-2/edit'], {
    n: 1,
    size: 'auto',
    format: 'png',
    prompt: 'sunset',
  });

  assert.equal(seenUrls.some((u) => u.includes('openrouter.ai') || u.includes('googleapis.com') || u.includes('api.openai.com')), false);
});

test('Kling 4.0 pricing matches official TokenHub rates (with & without reference video)', async () => {
  const approx = (actual, expected, msg) => assert.ok(Math.abs(actual - expected) < 1e-9, `${msg}: expected ${expected}, got ${actual}`);
  // Without reference video: 720p = $0.14/s, 1080p = $0.21/s
  approx(estimateVideoCostUsd({ model: 'tencent/kling-video-v4', parameters: { resolution: '720p', duration: 10 } }), 1.40, 'Kling 720p 10s');
  approx(estimateVideoCostUsd({ model: 'tencent/kling-video-v4', parameters: { resolution: '1080p', duration: 10 } }), 2.10, 'Kling 1080p 10s');
  approx(estimateVideoCostUsd({ model: 'tencent/kling-video-v4', parameters: { resolution: '1080p', duration: 30 } }), 6.30, 'Kling 1080p 30s');

  // With reference video: 720p = $0.084/s, 1080p = $0.126/s
  // Input <= Output => total = output * 2
  approx(estimateVideoCostUsd({
    model: 'tencent/kling-video-v4',
    parameters: { resolution: '720p', duration: 10, referenceVideos: ['https://cdn.example/ref.mp4'], inputDuration: 6 },
  }), 0.084 * 20, 'Kling ref 720p input<=output');
  approx(estimateVideoCostUsd({
    model: 'tencent/kling-video-v4',
    parameters: { resolution: '1080p', duration: 10, referenceVideos: ['https://cdn.example/ref.mp4'], inputDuration: 10 },
  }), 0.126 * 20, 'Kling ref 1080p input==output');

  // Input > Output => total = input + output
  approx(estimateVideoCostUsd({
    model: 'tencent/kling-video-v4',
    parameters: { resolution: '720p', duration: 5, referenceVideos: ['https://cdn.example/ref.mp4'], inputDuration: 12 },
  }), 0.084 * 17, 'Kling ref 720p input>output');
  approx(estimateVideoCostUsd({
    model: 'tencent/kling-video-v4',
    parameters: { resolution: '1080p', duration: 5, referenceVideos: ['https://cdn.example/ref.mp4'], inputDuration: 12 },
  }), 0.126 * 17, 'Kling ref 1080p input>output');

  const settled = actualVideoCostUsd({ model: 'tencent/kling-video-v4' }, { costUsd: 7.05 });
  assert.equal(settled, 7.05);
});

test('Wand Vega 1.5 Pro customer credit charge matches Seedance 2.5 while tracking real TokenHub COGS', async () => {
  const env = { CREDIT_MARKUP_PERCENT: '60', USD_IDR_RATE: '17915' };
  for (const parameters of [
    { resolution: '720p', duration: 5 },
    { resolution: '1080p', duration: 10 },
    { resolution: '1080p', duration: 30 },
    { resolution: '720p', duration: 10, referenceVideos: ['https://cdn.example/ref.mp4'] },
    { resolution: '1080p', duration: 10, referenceVideos: ['https://cdn.example/ref.mp4'] },
  ]) {
    const vega = await estimateGenerationCredits({ kind: 'video', model: 'tencent/wand-vega-video-1.5-pro', parameters }, { env });
    const seedance = await estimateGenerationCredits({ kind: 'video', model: 'bytedance/seedance-2.5', parameters }, { env });
    assert.equal(vega.credits, seedance.credits, `credits mismatch for ${JSON.stringify(parameters)}`);
    assert.equal(vega.usd, seedance.usd, `usd mismatch for ${JSON.stringify(parameters)}`);
  }

  // On completion: customer credit settlement returns null (captures Seedance 2.5 reservation),
  // while actualGenerationCostUsd still records real TokenHub COGS ($11.937).
  const quote = await estimateGenerationCredits(
    { kind: 'video', model: 'tencent/wand-vega-video-1.5-pro', parameters: { resolution: '1080p', duration: 30 } },
    { env },
  );
  const job = { kind: 'video', model: 'tencent/wand-vega-video-1.5-pro', pricing_snapshot: quote.pricingSnapshot };
  const usage = { total_tokens: 7460625, costUsd: 11.937 };
  assert.equal(await actualGenerationCredits(job, usage, { env }), null);
  assert.equal(await actualGenerationCostUsd(job, usage), 11.937);
});

test('sanitizeImageBufferForVideoProvider converts wide transparent PNG banners (664x124) into opaque Kling-safe JPEG (>=300px, ratio <=2.4)', async () => {
  const { default: sharp } = await import('sharp');
  const { sanitizeImageBufferForVideoProvider } = await import('../../src/services/saasVideoGeneration.js');
  const wideBannerPng = await sharp({
    create: { width: 664, height: 124, channels: 4, background: { r: 91, g: 69, b: 242, alpha: 0 } },
  }).png().toBuffer();

  const fixed = await sanitizeImageBufferForVideoProvider(wideBannerPng);
  assert.equal(fixed.changed, true);
  assert.equal(fixed.contentType, 'image/jpeg');
  const fixedMeta = await sharp(fixed.buffer).metadata();
  assert.equal(fixedMeta.format, 'jpeg');
  assert.equal(fixedMeta.hasAlpha, false);
  assert.ok(fixedMeta.width >= 300 && fixedMeta.height >= 300);
  assert.ok(fixedMeta.width / fixedMeta.height <= 2.5 && fixedMeta.height / fixedMeta.width <= 2.5);

  const goodJpeg = await sharp({
    create: { width: 1280, height: 720, channels: 3, background: { r: 220, g: 220, b: 220 } },
  }).jpeg().toBuffer();
  const untouched = await sanitizeImageBufferForVideoProvider(goodJpeg);
  assert.equal(untouched.changed, false);
});
