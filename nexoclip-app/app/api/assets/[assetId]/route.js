import { SESSION_COOKIE } from '../../../../src/lib/auth/session.js';
import { resolveTenantContext } from '../../../../src/services/tenantContext.js';
import { getCurrentSession } from '../../../../src/services/authService.js';
import { getDefaultWorkspace } from '../../../../src/services/workspaceService.js';
import { createStorage } from '../../../../src/services/assetService.js';
import { getPool } from '../../../../src/db/pool.js';
import { createBytePlusAssetsClient } from '../../../../src/providers/byteplusAssetsClient.js';
import { createProviderRouter } from '../../../../src/providers/providerRouter.js';
import { deleteTrustedWorkspaceAsset } from '../../../../src/services/unifiedAssetDeletionService.js';

function errorResponse(error) {
  const status = error.status || (error.message === 'Authentication required' ? 401 : error.message === 'Workspace access denied' ? 403 : 400);
  return Response.json({
    error: error.message,
    ...(error.code ? { code: error.code, retryable: Boolean(error.retryable) } : {}),
  }, { status });
}

// Canvas (Spite) is served under a base path (e.g. /canvas). SPITE_INTERNAL_URL
// is the bare service origin, so its routes need that base path appended —
// without it every cleanup call 404'd and every trusted-asset delete failed.
export function spiteCleanupUrl(localAssetId, env = process.env) {
  const internal = env.SPITE_INTERNAL_URL?.trim().replace(/\/$/, '');
  const publicUrl = env.NEXT_PUBLIC_SPITE_URL?.trim() || '';
  const publicPath = publicUrl.startsWith('/')
    ? publicUrl
    : /^https?:\/\//.test(publicUrl) ? new URL(publicUrl).pathname : '';
  const basePath = (env.SPITE_BASE_PATH?.trim() || publicPath).replace(/\/$/, '');
  let origin = null;
  if (internal && /^https?:\/\//.test(internal)) {
    origin = new URL(internal).pathname.replace(/\/$/, '') ? internal : `${internal}${basePath}`;
  } else if (/^https?:\/\//.test(publicUrl)) {
    origin = publicUrl.replace(/\/$/, '');
  }
  return origin ? `${origin}/api/assets/${encodeURIComponent(localAssetId)}?cleanup=1` : null;
}

function deleteWorkspaceAsset(workspaceId, localAssetId, cookie) {
  const provider = { deleteAsset: input => createBytePlusAssetsClient().deleteAsset(input) };
  const tencent = createProviderRouter();
  return deleteTrustedWorkspaceAsset({
    workspaceId, localAssetId, pool: getPool(), storage: createStorage(), bytePlusClient: provider,
    tencentVideoClient: { deleteMaterial: id => tencent.deleteVideoMaterial(id) },
    cleanupCanvasReferences: async () => {
      const url = spiteCleanupUrl(localAssetId);
      if (!url) {
        console.error('[asset-delete] Canvas cleanup URL is not configured', localAssetId);
        return { complete: false };
      }
      const response = await fetch(url, {
        method: 'DELETE', headers: { cookie: cookie || '' }, signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) console.error('[asset-delete] Canvas cleanup returned', response.status, localAssetId);
      return { complete: response.ok };
    },
    configuredProjectName: process.env.BYTEPLUS_PROJECT_NAME?.trim() || 'default',
  });
}

async function resolveDefaultTenant({ token }) {
  const session = await getCurrentSession(token);
  if (!session) throw Object.assign(new Error('Authentication required'), { status: 401 });
  const workspace = await getDefaultWorkspace(session.user_id);
  if (!workspace) throw Object.assign(new Error('Workspace access denied'), { status: 403 });
  return resolveTenantContext({ token, workspaceId: workspace.id });
}

export function createAssetDeleteHandler(deps = {}) {
  const resolveTenant = deps.resolveTenantContext || resolveDefaultTenant;
  const injectedDeleteAsset = deps.deleteWorkspaceAsset;
  const deleteAsset = injectedDeleteAsset || deleteWorkspaceAsset;
  return async function DELETE(request, { params }) {
    try {
      const tenant = await resolveTenant({ token: request.cookies.get(SESSION_COOKIE)?.value });
      const { assetId } = await params;
      const asset = injectedDeleteAsset
        ? await deleteAsset(tenant.workspace.id, assetId)
        : await deleteAsset(tenant.workspace.id, assetId, request.headers?.get?.('cookie'));
      if (!asset) return Response.json({ error: 'Asset not found' }, { status: 404 });
      return Response.json({ success: true });
    } catch (error) {
      return errorResponse(error);
    }
  };
}

export const DELETE = createAssetDeleteHandler();
