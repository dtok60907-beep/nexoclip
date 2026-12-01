import test from 'node:test'
import assert from 'node:assert/strict'
import { getImageModels, getVideoModels, getModelById } from './fal-models'
import { withBasePath } from './base-path'

test('Canvas exposes only Seedance 2.5 on Tencent and Kling 4.0 on Tencent for video', () => {
  assert.deepEqual(getVideoModels().map((model) => [model.id, model.name, model.provider, model.providerModel]), [
    ['kling-video-v4', 'Kling 4.0', 'tencent', 'kling-video-v4'],
    ['seedance-2.5', 'Seedance 2.5', 'tencent', 'wand-vega-video-1.5-pro'],
  ])
  assert.equal(getModelById('seedance-2.5-unfiltered'), undefined)
})

test('Seedream image models remain available through BytePlus', () => {
  assert.ok(getImageModels().some((model) => model.id === 'seedream-5-pro' && model.provider === 'byteplus'))
  assert.ok(getImageModels().every((model) => ['mulerouter', 'byteplus'].includes(model.provider)))
})

test('base path does not duplicate /spite', () => {
  assert.equal(withBasePath('/api/generate/status', '/spite'), '/spite/api/generate/status')
  assert.equal(withBasePath('/spite/api/generate/status', '/spite'), '/spite/api/generate/status')
})
