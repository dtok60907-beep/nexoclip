import { requireMarketingTenant, marketingErrorResponse } from '../../../../../../src/lib/marketingAuth.js';
import { getPool } from '../../../../../../src/db/pool.js';
import { getThread, updateThread } from '../../../../../../src/services/marketingArtifactsService.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(request, { params }) {
  try {
    const { workspace, user } = await requireMarketingTenant(request);
    const { approvalId } = await params;
    const body = await request.json().catch(() => ({}));
    const canvasProjectId = String(body?.canvasProjectId || '').trim().slice(0, 120);
    if (!canvasProjectId) {
      return Response.json({ error: 'canvasProjectId wajib diisi.' }, { status: 400 });
    }

    const db = getPool();
    let apprRes = await db.query(
      `SELECT * FROM marketing_approvals WHERE workspace_id = $1 AND id = $2 LIMIT 1`,
      [workspace.id, approvalId],
    );
    if (!apprRes.rows[0] && user?.id) {
      apprRes = await db.query(
        `SELECT a.* FROM marketing_approvals a
         JOIN workspace_members wm ON wm.workspace_id = a.workspace_id AND wm.user_id = $2
         WHERE a.id = $1 LIMIT 1`,
        [approvalId, user.id],
      );
    }
    const existing = apprRes.rows[0];
    if (!existing) {
      return Response.json({ error: 'Approval card tidak ditemukan.' }, { status: 404 });
    }

    const nextPayload = { ...(existing.payload_json || {}), canvasProjectId };
    const nextResult = { ...(existing.result_json || {}), canvasProjectId };
    const updRes = await db.query(
      `UPDATE marketing_approvals
       SET payload_json = $2::jsonb, result_json = $3::jsonb, updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [existing.id, JSON.stringify(nextPayload), JSON.stringify(nextResult)],
    );
    const updated = updRes.rows[0];

    if (updated?.thread_id) {
      try {
        const effWs = updated.workspace_id || workspace.id;
        // Propagate canvasProjectId ONLY to sibling approvals inside this exact same chat thread
        // so Step 1 & Step 2 share 1 Canvas while every New Chat stays 100% isolated.
        await db.query(
          `UPDATE marketing_approvals
           SET payload_json = jsonb_set(COALESCE(payload_json, '{}'::jsonb), '{canvasProjectId}', to_jsonb($3::text), true),
               result_json = jsonb_set(COALESCE(result_json, '{}'::jsonb), '{canvasProjectId}', to_jsonb($3::text), true),
               updated_at = now()
           WHERE workspace_id = $1 AND thread_id = $2 AND id <> $4`,
          [effWs, updated.thread_id, canvasProjectId, updated.id],
        );
        const thread = await getThread(effWs, updated.thread_id, { db });
        if (thread && Array.isArray(thread.messages_json)) {
          const nextMsgs = thread.messages_json.map((m) =>
            Array.isArray(m?.approvalRefs)
              ? {
                  ...m,
                  approvalRefs: m.approvalRefs.map((r) =>
                    r?.id === updated.id
                      ? updated
                      : r
                        ? {
                            ...r,
                            payload_json: { ...(r.payload_json || {}), canvasProjectId },
                            result_json: { ...(r.result_json || {}), canvasProjectId },
                          }
                        : r,
                  ),
                }
              : m,
          );
          await updateThread(effWs, thread.id, { messages: nextMsgs }, { db });
        }
      } catch {}
    }

    return Response.json({ approval: updated });
  } catch (error) {
    return marketingErrorResponse(error);
  }
}
