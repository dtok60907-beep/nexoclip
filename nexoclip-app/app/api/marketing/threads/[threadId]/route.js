import { requireMarketingTenant, marketingErrorResponse } from '../../../../../src/lib/marketingAuth.js';
import { deleteThread, getThread, listArtifacts, getCampaignWithDetails, updateThread } from '../../../../../src/services/marketingArtifactsService.js';
import { getWorkspaceBrandKit } from '../../../../../src/repositories/brandKitRepository.js';
import { getPool } from '../../../../../src/db/pool.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request, { params }) {
  try {
    const { workspace } = await requireMarketingTenant(request);
    const { threadId } = await params;
    const thread = await getThread(workspace.id, threadId);
    if (!thread) return Response.json({ error: 'Sesi tidak ditemukan.' }, { status: 404 });
    const db = getPool();
    const [artifacts, campaign, approvalsRes, brandKit] = await Promise.all([
      listArtifacts(workspace.id, { threadId: thread.id }),
      thread.linked_campaign_id ? getCampaignWithDetails(workspace.id, thread.linked_campaign_id) : Promise.resolve(null),
      db.query(
        `SELECT * FROM marketing_approvals WHERE workspace_id = $1 AND thread_id = $2 ORDER BY created_at DESC LIMIT 40`,
        [workspace.id, thread.id],
      ),
      getWorkspaceBrandKit(db, workspace.id).catch(() => null),
    ]);
    const savedBrandAvatar = Array.isArray(brandKit?.avatars)
      ? brandKit.avatars.find((a) => a?.referenceSheet?.imageUrl || a?.referenceSheet?.assetId)
      : null;
    // Always hydrate approvalRefs inside messages_json with live DB status/result
    // so page refresh never snaps completed/executing/failed cards back to pending,
    // and attach reused My Brand avatar to completed scene_kit cards if avatar was reused.
    const liveApprovalMap = new Map(
      (approvalsRes.rows || []).map((row) => {
        if (
          row.action_type === 'generate_scene_kit' &&
          row.status === 'completed' &&
          row.result_json &&
          !row.result_json.avatar &&
          savedBrandAvatar
        ) {
          const avName = String(savedBrandAvatar.name || 'Brand Creator').trim();
          const avUrl = savedBrandAvatar.referenceSheet.imageUrl || `/api/assets/${savedBrandAvatar.referenceSheet.assetId}/download?workspace_id=${encodeURIComponent(workspace.id)}`;
          return [
            row.id,
            {
              ...row,
              result_json: {
                ...row.result_json,
                avatar: {
                  name: avName,
                  tag: avName.replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, ''),
                  url: avUrl,
                  assetId: savedBrandAvatar.referenceSheet.assetId || '',
                  description: savedBrandAvatar.description || '',
                  savedToMyBrand: true,
                  reusedFromMyBrand: true,
                  sheetType: 'character_sheet',
                },
              },
            },
          ];
        }
        return [row.id, row];
      }),
    );
    if (liveApprovalMap.size > 0 && Array.isArray(thread.messages_json)) {
      thread.messages_json = thread.messages_json.map((m) =>
        Array.isArray(m?.approvalRefs)
          ? {
              ...m,
              approvalRefs: m.approvalRefs.map((ref) => (ref?.id && liveApprovalMap.has(ref.id) ? liveApprovalMap.get(ref.id) : ref)),
            }
          : m,
      );
    }
    return Response.json({ thread, artifacts, campaign });
  } catch (error) {
    return marketingErrorResponse(error);
  }
}

export async function PATCH(request, { params }) {
  try {
    const { workspace } = await requireMarketingTenant(request);
    const { threadId } = await params;
    const body = await request.json().catch(() => ({}));
    const thread = await updateThread(workspace.id, threadId, {
      title: body.title,
      mode: body.mode,
      brandContextEnabled: body.brandContextEnabled,
      selectedProductIds: body.selectedProductIds,
      linkedCampaignId: body.linkedCampaignId,
    });
    if (!thread) return Response.json({ error: 'Sesi tidak ditemukan.' }, { status: 404 });
    return Response.json({ thread });
  } catch (error) {
    return marketingErrorResponse(error);
  }
}

export async function DELETE(request, { params }) {
  try {
    const { workspace } = await requireMarketingTenant(request);
    const { threadId } = await params;
    const deleted = await deleteThread(workspace.id, threadId);
    if (!deleted) return Response.json({ error: 'Sesi tidak ditemukan.' }, { status: 404 });
    return Response.json({ ok: true });
  } catch (error) {
    return marketingErrorResponse(error);
  }
}
