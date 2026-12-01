import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveGenerationSettings, settingsForModelChange } from './generation-settings'

test('Seedance 2.5 defaults to Tencent-facing canvas settings', () => {
  const settings = resolveGenerationSettings('video', {})
  assert.equal(settings.modelId, 'seedance-2.5')
  assert.equal(settings.resolution, '720p')
  assert.equal(settings.aspectRatio, '9:16')
  assert.equal(settings.duration, '5s')
  assert.equal(settings.enableAudio, true)
  assert.equal(settings.draftMode, false)
  assert.equal(settings.editMode, false)
})

test('duration ranges follow the two Canvas video models', () => {
  assert.equal(resolveGenerationSettings('video', { modelId: 'seedance-2.5', duration: '3s' }).duration, '4s')
  assert.equal(resolveGenerationSettings('video', { modelId: 'seedance-2.5', duration: '31s' }).duration, '30s')
  assert.equal(resolveGenerationSettings('video', { modelId: 'kling-video-v4', duration: '2s' }).duration, '3s')
  assert.equal(resolveGenerationSettings('video', { modelId: 'kling-video-v4', duration: '31s' }).duration, '30s')
})

test('switching to Kling resets options unsupported by Tencent Seedance', () => {
  const patch = settingsForModelChange('video', 'kling-video-v4', {
    modelId: 'seedance-2.5', draftMode: true, enableAudio: false, resolution: '480p', returnLastFrame: true,
  })
  assert.deepEqual(patch, {
    modelId: 'kling-video-v4', aspectRatio: '9:16', resolution: '1080p', duration: '5s',
    enableAudio: false, draftMode: false, extendMode: false, editMode: false,
    outputFormat: 'mp4', watermark: false, returnLastFrame: true,
  })
})

test('image settings stay on the configured image model defaults', () => {
  const settings = resolveGenerationSettings('image', {})
  assert.equal(settings.modelId, 'nano-banana-pro')
  assert.ok(settings.aspectRatio.length > 0)
  assert.equal(settings.enableAudio, false)
})
