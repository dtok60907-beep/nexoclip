import test from 'node:test'
import assert from 'node:assert/strict'
import { getModelById } from './fal-models'

test('Canvas video Seedance label now routes to Tencent Vega while Seedream stays on BytePlus', () => {
  const seedance = getModelById('seedance-2.5')
  assert.equal(seedance?.provider, 'tencent')
  assert.equal(seedance?.providerModel, 'wand-vega-video-1.5-pro')
  assert.equal(getModelById('seedance-2.5-unfiltered'), undefined)

  const seedream = getModelById('seedream-5-pro')
  assert.equal(seedream?.provider, 'byteplus')
  assert.equal(seedream?.providerModel, 'dola-seed-5-0-pro-260628')
})
