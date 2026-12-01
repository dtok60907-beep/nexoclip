CREATE TABLE IF NOT EXISTS tencent_vega_materials (
  workspace_id UUID NOT NULL,
  local_asset_id UUID NOT NULL,
  provider_asset_id TEXT NOT NULL,
  asset_type TEXT NOT NULL CHECK (asset_type IN ('Image', 'Video', 'Audio')),
  status TEXT NOT NULL CHECK (status IN ('processing', 'active', 'failed')),
  error JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, local_asset_id),
  FOREIGN KEY (workspace_id, local_asset_id) REFERENCES assets(workspace_id, id) ON DELETE CASCADE
);
