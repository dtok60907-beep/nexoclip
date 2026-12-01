export async function findTencentVideoMaterial(db, workspaceId, assetId) {
  const result = await db.query(
    `SELECT provider_asset_id, asset_type, status FROM tencent_vega_materials
     WHERE workspace_id = $1 AND local_asset_id = $2`,
    [workspaceId, assetId],
  );
  return result.rows[0] || null;
}

export async function saveTencentVideoMaterial(db, { workspaceId, assetId, providerAssetId, assetType, status, error = null }) {
  const result = await db.query(
    `INSERT INTO tencent_vega_materials
       (workspace_id, local_asset_id, provider_asset_id, asset_type, status, error)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (workspace_id, local_asset_id) DO UPDATE SET
       provider_asset_id = EXCLUDED.provider_asset_id,
       asset_type = EXCLUDED.asset_type,
       status = EXCLUDED.status,
       error = EXCLUDED.error,
       updated_at = now()
     RETURNING provider_asset_id, asset_type, status`,
    [workspaceId, assetId, providerAssetId, assetType, status, error],
  );
  return result.rows[0];
}
