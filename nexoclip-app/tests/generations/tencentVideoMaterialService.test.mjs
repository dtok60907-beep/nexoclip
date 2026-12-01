import test from 'node:test';
import assert from 'node:assert/strict';
import { createTencentVideoMaterialService } from '../../src/services/tencentVideoMaterialService.js';

test('registers once, waits until Tencent reports DONE, and reuses the material id', async () => {
  const calls = [];
  let stored = null;
  const pool = {
    async connect() {
      return {
        async query(sql, values = []) {
          calls.push(sql);
          if (sql.includes('SELECT provider_asset_id')) return { rows: stored ? [stored] : [] };
          if (sql.includes('SELECT filename, content_type')) return { rows: [{ filename: 'portrait.jpg', content_type: 'image/jpeg' }] };
          if (sql.includes('INSERT INTO tencent_vega_materials')) {
            stored = { provider_asset_id: values[2], asset_type: values[3], status: values[4] };
            return { rows: [stored] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  let pollCount = 0;
  const providerRouter = {
    async createVideoMaterial(input) { calls.push(input); return { id: 'vega-material-1' }; },
    async getVideoMaterial() { calls.push('poll'); pollCount += 1; return { status: pollCount === 1 ? 'WAIT' : 'DONE' }; },
  };
  const ensure = createTencentVideoMaterialService({ pool, storage: {}, providerRouter, sleep: async () => {} });

  assert.equal(await ensure({ workspaceId: 'w1', assetId: 'a1', sourceUrl: 'https://cdn.example/portrait.jpg' }), 'asset://vega-material-1');
  stored = { ...stored, status: 'active' };
  assert.equal(await ensure({ workspaceId: 'w1', assetId: 'a1', sourceUrl: 'https://cdn.example/portrait.jpg' }), 'asset://vega-material-1');
  assert.equal(calls.filter(call => typeof call === 'object').length, 1);
  assert.equal(calls.filter(call => call === 'poll').length, 2);
});
