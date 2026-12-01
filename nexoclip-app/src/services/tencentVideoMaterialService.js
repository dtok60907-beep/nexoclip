import { findTencentVideoMaterial, saveTencentVideoMaterial } from '../repositories/tencentVideoMaterialRepository.js';

const POLL_INTERVAL_MS = 4_000;
const MAX_POLLS = 60;

function materialType(contentType) {
  if (contentType?.startsWith('image/')) return 'Image';
  if (contentType?.startsWith('video/')) return 'Video';
  if (contentType?.startsWith('audio/')) return 'Audio';
  return null;
}

export function createTencentVideoMaterialService({
  pool,
  storage,
  providerRouter,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  if (!pool || !storage || !providerRouter) throw new TypeError('pool, storage, and provider router are required');

  return async function ensureMaterial({ workspaceId, assetId, sourceUrl }) {
    const client = await pool.connect();
    let locked = false;
    try {
      // Serialize first registration across workers so one local asset creates one provider material.
      await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [`tencent-vega:${workspaceId}:${assetId}`]);
      locked = true;
      const existing = await findTencentVideoMaterial(client, workspaceId, assetId);
      if (existing?.status === 'active') return `asset://${existing.provider_asset_id}`;

      const assetResult = await client.query(
        'SELECT filename, content_type FROM assets WHERE workspace_id = $1 AND id = $2 LIMIT 1',
        [workspaceId, assetId],
      );
      const asset = assetResult.rows[0];
      const assetType = materialType(asset?.content_type);
      if (!asset || !assetType) throw Object.assign(new Error('Tencent materials support image, video, and audio workspace assets only.'), { code: 'TENCENT_MATERIAL_INVALID_ASSET', status: 422 });
      if (!/^https:\/\//i.test(String(sourceUrl || ''))) throw Object.assign(new Error('Tencent material source URL is unavailable.'), { code: 'TENCENT_MATERIAL_SOURCE_UNAVAILABLE', status: 503 });

      const providerAssetId = existing?.status === 'processing'
        ? existing.provider_asset_id
        : (await providerRouter.createVideoMaterial({
          url: sourceUrl,
          assetType,
          assetName: String(asset.filename || assetId).slice(0, 120),
        })).id;
      if (existing?.status !== 'processing') {
        await saveTencentVideoMaterial(client, {
          workspaceId, assetId, providerAssetId, assetType, status: 'processing',
        });
      }

      for (let attempt = 0; attempt < MAX_POLLS; attempt += 1) {
        const material = await providerRouter.getVideoMaterial(providerAssetId);
        const status = String(material?.status || '').toUpperCase();
        if (status === 'DONE') {
          await saveTencentVideoMaterial(client, {
            workspaceId, assetId, providerAssetId, assetType, status: 'active',
          });
          return `asset://${providerAssetId}`;
        }
        if (status === 'FAIL') {
          await saveTencentVideoMaterial(client, {
            workspaceId, assetId, providerAssetId, assetType, status: 'failed',
            error: { message: String(material?.message || 'Tencent could not process this material.').slice(0, 240) },
          });
          await providerRouter.deleteVideoMaterial(providerAssetId).catch(() => {});
          throw Object.assign(new Error('Tencent could not process one of the referenced materials.'), { code: 'TENCENT_MATERIAL_PROCESSING_FAILED', status: 422 });
        }
        await sleep(POLL_INTERVAL_MS);
      }
      throw Object.assign(new Error('Tencent material processing timed out. Retry generation to reuse the registered material.'), { code: 'TENCENT_MATERIAL_TIMEOUT', status: 504 });
    } finally {
      if (locked) await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [`tencent-vega:${workspaceId}:${assetId}`]).catch(() => {});
      client.release();
    }
  };
}
