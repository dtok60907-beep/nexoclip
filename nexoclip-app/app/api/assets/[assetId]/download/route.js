import { SESSION_COOKIE } from '../../../../../src/lib/auth/session.js';
import { getCurrentSession } from '../../../../../src/services/authService.js';
import { getPool } from '../../../../../src/db/pool.js';
import { resolveTenantContext } from '../../../../../src/services/tenantContext.js';
import { attachmentDisposition, createAssetDownload, createStorage, DISPLAY_DOWNLOAD_CACHE } from '../../../../../src/services/assetService.js';

export const runtime = 'nodejs';

export function createAssetDownloadGetHandler({
  resolveContext = resolveTenantContext,
  getDownload = createAssetDownload,
  storageFactory = createStorage,
  lookupAssetWorkspace = async (token, assetId) => {
    const session = await getCurrentSession(token);
    if (!session?.user_id) return null;
    const res = await getPool().query(
      `SELECT a.workspace_id
       FROM assets a
       JOIN workspace_members wm ON wm.workspace_id = a.workspace_id AND wm.user_id = $2
       WHERE a.id = $1
       LIMIT 1`,
      [assetId, session.user_id],
    );
    return res.rows[0]?.workspace_id || null;
  },
} = {}) {
  return async function GET(request, { params }) {
    try {
      const url = new URL(request.url);
      const token = request.cookies.get(SESSION_COOKIE)?.value;
      const { assetId } = await params;
      let workspaceId = request.headers.get('x-workspace-id') || url.searchParams.get('workspace_id');
      if (!workspaceId && token && assetId) {
        workspaceId = await lookupAssetWorkspace(token, assetId).catch(() => null);
      }
      if (!workspaceId) throw Object.assign(new Error('workspace_id is required'), { status: 400 });
      const tenant = await resolveContext({ token, workspaceId });
      const variant = url.searchParams.get('variant') === 'thumb' ? 'thumb' : null;
      // ?download=1: save the file instead of showing it (e.g. a rendered video).
      const attachment = url.searchParams.get('download') === '1' && !variant;
      const storage = storageFactory();
      const result = await getDownload(tenant.workspace.id, assetId, storage, DISPLAY_DOWNLOAD_CACHE, { variant, attachment });
      if (!result) return Response.json({ error: 'Asset not found' }, { status: 404 });
      const target = result.download.url;
      // ?resolve=1: say where the file is instead of redirecting (the Motion player's sandboxed frame has no
      // session, so it is handed the short-lived storage URL; a local file is fetched by the page and passed in).
      if (url.searchParams.get('resolve') === '1') {
        return Response.json(new URL(target).protocol === 'local:' ? { local: true } : { url: target }, { headers: { 'Cache-Control': 'private, no-store' } });
      }
      // ?stream=1: the file's bytes through this app (the Motion studio hands them to its sandboxed player, which
      // may not fetch storage URLs on other origins).
      if (url.searchParams.get('stream') === '1' && new URL(target).protocol !== 'local:') {
        const upstream = await fetch(target, { signal: AbortSignal.timeout(60_000) });
        if (!upstream.ok) return Response.json({ error: 'Asset download unavailable' }, { status: 502 });
        return new Response(upstream.body, { headers: {
          'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
          'Cache-Control': 'private, max-age=600', 'Vary': 'Cookie', 'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "sandbox; default-src 'none'",
        } });
      }
      // local:// is a signed server-side storage capability, not a browser URL.
      // Read only after session, membership and workspace-scoped asset lookup.
      if (new URL(target).protocol === 'local:') {
        if(!attachment&&/^video\//i.test(result.asset?.content_type||'')&&typeof storage.getRange==='function') {
          const object=await storage.getRange(target,request.headers.get('range'));
          const {range,size}=object;
          if(request.method==='HEAD')await object.body.cancel();
          return new Response(request.method==='HEAD'?null:object.body,{status:range?206:200,headers:{
            'Content-Type':object.contentType||'video/mp4','Content-Length':String(range?range.end-range.start+1:size),
            'Accept-Ranges':'bytes',...(range?{'Content-Range':`bytes ${range.start}-${range.end}/${size}`} : {}),
            'Cache-Control':'private, max-age=600','Vary':'Cookie','X-Content-Type-Options':'nosniff',
            'Content-Security-Policy':"sandbox; default-src 'none'",
          }});
        }
        const object = await storage.get(target);
        const contentType = object.contentType || 'application/octet-stream';
        const inline = /^(image\/(png|jpeg|webp|gif|avif|bmp)|video\/|audio\/)/i.test(contentType);
        return new Response(new Uint8Array(object.body), { headers: {
          'Content-Type': contentType,
          'Content-Length': String(object.body.length),
          'Content-Disposition': attachment ? attachmentDisposition(result.asset?.filename) : inline ? 'inline' : 'attachment',
          'Cache-Control': 'private, max-age=600',
          'Vary': 'Cookie',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "sandbox; default-src 'none'",
        } });
      }
      return new Response(null, { status: 302, headers: { Location: target, 'Cache-Control': 'private, max-age=600', Vary: 'Cookie' } });
    } catch (error) {
      if(error.status===416)return new Response(null,{status:416,headers:{'Content-Range':`bytes */${error.size}`,'Cache-Control':'private,no-store'}});
      const status = error.code === 'ENOENT' ? 404 : error.status || (error.message === 'Authentication required' ? 401 : error.message === 'Workspace access denied' ? 403 : 500);
      return Response.json({ error: status >= 500 ? 'Asset download unavailable' : status === 404 ? 'Asset not found' : error.message }, { status, headers: { 'Cache-Control': 'private, no-store' } });
    }
  };
}
export const GET = createAssetDownloadGetHandler();
