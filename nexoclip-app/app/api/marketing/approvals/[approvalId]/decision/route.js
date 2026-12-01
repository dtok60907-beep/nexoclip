import { requireMarketingTenant, marketingErrorResponse } from '../../../../../../src/lib/marketingAuth.js';
import { decideApproval, syncApprovalIntoThreadMessages } from '../../../../../../src/services/marketingExecutionService.js';
import { getPool } from '../../../../../../src/db/pool.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function POST(request, { params }) {
  try {
    const { workspace, user } = await requireMarketingTenant(request);
    const { approvalId } = await params;
    const body = await request.json().catch(() => ({}));
    const decision = body?.decision === 'reject' ? 'reject' : 'approve';

    // Resolve actual workspace when user has multiple workspaces and header fell back.
    const db = getPool();
    let effectiveWorkspaceId = workspace.id;
    const checkRes = await db.query(
      `SELECT workspace_id FROM marketing_approvals WHERE workspace_id = $1 AND id = $2 LIMIT 1`,
      [workspace.id, approvalId],
    );
    if (!checkRes.rows[0] && user?.id) {
      const altRes = await db.query(
        `SELECT a.workspace_id FROM marketing_approvals a
         JOIN workspace_members wm ON wm.workspace_id = a.workspace_id AND wm.user_id = $2
         WHERE a.id = $1 LIMIT 1`,
        [approvalId, user.id],
      );
      if (altRes.rows[0]?.workspace_id) effectiveWorkspaceId = altRes.rows[0].workspace_id;
    }

    const approval = await decideApproval({
      workspaceId: effectiveWorkspaceId,
      userId: user.id,
      approvalId,
      decision,
    });

    await syncApprovalIntoThreadMessages({ workspaceId: effectiveWorkspaceId, approval });

    return Response.json({ approval });
  } catch (error) {
    return marketingErrorResponse(error);
  }
}
