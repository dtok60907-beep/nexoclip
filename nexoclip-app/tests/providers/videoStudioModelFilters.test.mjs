import test from 'node:test';
import assert from 'node:assert/strict';
import {
  v2vModels,
  openRouterV2VModels,
  OPENROUTER_V2V_MODEL_MAP,
  OPENROUTER_VIDEO_MODEL_MAP,
  OPENROUTER_MULTI_REFERENCE_MODELS,
} from '../../packages/studio/src/models.js';

test('openRouterV2VModels only contains models present in OPENROUTER_V2V_MODEL_MAP', () => {
  assert.ok(openRouterV2VModels.length > 0, 'expected at least one mapped V2V model');
  for (const model of openRouterV2VModels) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(OPENROUTER_V2V_MODEL_MAP, model.id),
      `${model.id} should be a key in OPENROUTER_V2V_MODEL_MAP`,
    );
  }
});

test('openRouterV2VModels excludes pure-MuAPI V2V models with no OpenRouter mapping', () => {
  const unmapped = v2vModels.find((m) => !OPENROUTER_V2V_MODEL_MAP[m.id]);
  assert.ok(unmapped, 'fixture assumption broken: expected at least one unmapped v2v model to exist');
  assert.equal(
    openRouterV2VModels.some((m) => m.id === unmapped.id),
    false,
    `${unmapped.id} has no OpenRouter mapping and must not appear in openRouterV2VModels`,
  );
});

test('openRouterV2VModels includes direct MuleRouter V2V models', () => {
  const ids = openRouterV2VModels.map((m) => m.id);
  assert.ok(ids.includes('wan2.7-video-extend'));
  assert.ok(ids.includes('wan2.7-video-edit'));
  assert.equal(ids.includes('runway-aleph-v2v'), false);
});

test('OPENROUTER_VIDEO_MODEL_MAP routes Seedance 2.5 to Tencent Vega and retains other direct models', () => {
  const expected = {
    'kling-video-v4': 'tencent/kling-video-v4',
    'wand-vega-video-1.5-pro': 'tencent/wand-vega-video-1.5-pro',
    'wan2.6-text-to-video': 'alibaba/wan-2.6',
    'wan2.6-image-to-video': 'alibaba/wan-2.6',
    'seedance-2.5-text-to-video': 'tencent/wand-vega-video-1.5-pro',
    'seedance-2.5-text-to-video-480p': 'tencent/wand-vega-video-1.5-pro',
    'seedance-2.5-image-to-video': 'tencent/wand-vega-video-1.5-pro',
    'seedance-2.5-image-to-video-480p': 'tencent/wand-vega-video-1.5-pro',
    'seedance-2.5-first-last-frame': 'tencent/wand-vega-video-1.5-pro',
    'seedance-2.5-first-last-frame-480p': 'tencent/wand-vega-video-1.5-pro',
    'seedance-2.5-omni-reference': 'tencent/wand-vega-video-1.5-pro',
    'seedance-2.5-omni-reference-480p': 'tencent/wand-vega-video-1.5-pro',
  };
  for (const [modelId, mapped] of Object.entries(expected)) {
    assert.equal(OPENROUTER_VIDEO_MODEL_MAP[modelId], mapped, `mapping for ${modelId}`);
  }
});

test('reference-to-video / omni-reference ids are flagged as multi-reference', () => {
  const expectedMultiRef = [
    'kling-video-v4',
    'wand-vega-video-1.5-pro',
    'seedance-2.5-omni-reference',
    'seedance-2.5-omni-reference-480p',
  ];
  for (const id of expectedMultiRef) {
    assert.ok(OPENROUTER_MULTI_REFERENCE_MODELS.has(id), `${id} should be in OPENROUTER_MULTI_REFERENCE_MODELS`);
  }
});

test('first-last-frame and plain image-to-video ids are NOT flagged as multi-reference', () => {
  const notMultiRef = [
    'seedance-2.5-first-last-frame',
    'seedance-2.5-first-last-frame-480p',
    'seedance-2.5-unfiltered-first-last-frame',
    'seedance-2.5-unfiltered-first-last-frame-480p',
    'kling-video-v4-frame',
    'wand-vega-video-1.5-pro-frame',
    'wan2.6-image-to-video',
  ];
  for (const id of notMultiRef) {
    assert.equal(OPENROUTER_MULTI_REFERENCE_MODELS.has(id), false, `${id} should NOT be in OPENROUTER_MULTI_REFERENCE_MODELS`);
  }
});

test('Video Tools includes Wan 3.0 & Berry direct reference-video variants (no OpenRouter Runway)', () => {
  assert.deepEqual(Object.keys(OPENROUTER_V2V_MODEL_MAP).sort(), [
    'berry-1.0',
    'berry-1.0-pro',
    'berry-1.0-turbo',
    'berry-1.0-turbo-pro',
    'w3.0-video',
    'w3.0-video-prime',
    'w3.0-video-prime-pro',
    'w3.0-video-pro',
    'wan2.7-video-edit',
    'wan2.7-video-extend',
  ]);
});

test('every credited Seedance model in the Studio sends a resolution, defaulting to 720p where offered', async () => {
  const models = await import('../../packages/studio/src/models.js');
  const seedance = [...models.t2vModels.map((m) => [m, models.getResolutionsForVideoModel(m.id)]), ...models.i2vModels.map((m) => [m, models.getResolutionsForI2VModel(m.id)])]
    .filter(([m]) => /^seedance-2\.5-/.test(m.id) && Boolean(models.OPENROUTER_VIDEO_MODEL_MAP[m.id]));
  assert.ok(seedance.length > 0);
  for (const [model, resolutions] of seedance) {
    assert.ok(resolutions.length > 0, `${model.id} offers no resolution`);
    if (model.id.endsWith('-480p')) assert.deepEqual(resolutions, ['480p'], model.id);
  }
  assert.equal(models.OPENROUTER_VIDEO_MODEL_MAP['seedance-v2.0-t2v'], undefined);
});
