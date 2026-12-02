import { SESSION_COOKIE } from '../../../../src/lib/auth/session.js';
import { getCurrentSession } from '../../../../src/services/authService.js';
import { isPlatformOperator, operatorError } from '../../../../src/services/economicsService.js';
import { getPool } from '../../../../src/db/pool.js';
import { markupMultiplier, PRICING_REFERENCE_USD_IDR, CREDITS_PER_USD } from '../../../../src/services/generationPricing.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  try {
    const token = request.cookies.get(SESSION_COOKIE)?.value;
    if (!token) return Response.json({ error: 'Authentication required' }, { status: 401 });
    const session = await getCurrentSession(token);
    const userId = session?.user_id || session?.user?.id;
    if (!userId) return Response.json({ error: 'Authentication required' }, { status: 401 });
    if (!isPlatformOperator(userId)) throw operatorError();

    const pool = getPool();
    const [
      usersRes,
      subsRes,
      revenueRes,
      creditsRes,
      jobsRes,
      affRes,
      recentOrdersRes,
      recentUsersRes,
    ] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*)::int AS total_users,
          COUNT(*) FILTER (WHERE created_at > now() - INTERVAL '7 days')::int AS new_users_7d,
          COUNT(*) FILTER (WHERE created_at > now() - INTERVAL '30 days')::int AS new_users_30d
        FROM users
      `),
      pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE status = 'active' AND current_period_end > now())::int AS active_subs,
          COALESCE(SUM(monthly_value_idr) FILTER (WHERE status = 'active' AND current_period_end > now()), 0)::bigint AS mrr_idr
        FROM workspace_subscriptions
      `).catch(() => ({ rows: [{ active_subs: 0, mrr_idr: 0 }] })),
      pool.query(`
        SELECT
          COALESCE((SELECT SUM(amount_idr) FROM subscription_orders WHERE status = 'completed' AND COALESCE(is_sandbox, false) = false), 0)::bigint AS sub_rev_all_idr,
          COALESCE((SELECT SUM(amount_idr) FROM subscription_orders WHERE status = 'completed' AND COALESCE(is_sandbox, false) = false AND completed_at > now() - INTERVAL '30 days'), 0)::bigint AS sub_rev_30d_idr,
          COALESCE((SELECT SUM(amount_idr) FROM credit_topups WHERE status = 'completed' AND COALESCE(is_sandbox, false) = false), 0)::bigint AS topup_rev_all_idr,
          COALESCE((SELECT SUM(amount_idr) FROM credit_topups WHERE status = 'completed' AND COALESCE(is_sandbox, false) = false AND completed_at > now() - INTERVAL '30 days'), 0)::bigint AS topup_rev_30d_idr,
          (SELECT COUNT(*)::int FROM subscription_orders WHERE status = 'pending') + (SELECT COUNT(*)::int FROM credit_topups WHERE status = 'pending') AS pending_orders
      `).catch(() => ({ rows: [{ sub_rev_all_idr: 0, sub_rev_30d_idr: 0, topup_rev_all_idr: 0, topup_rev_30d_idr: 0, pending_orders: 0 }] })),
      pool.query(`
        SELECT
          COALESCE(SUM(balance), 0)::numeric AS total_outstanding_credits,
          COUNT(*) FILTER (WHERE balance > 0)::int AS funded_workspaces
        FROM credit_accounts
      `).catch(() => ({ rows: [{ total_outstanding_credits: 0, funded_workspaces: 0 }] })),
      pool.query(`
        SELECT
          COUNT(*)::int AS jobs_24h,
          COUNT(*) FILTER (WHERE status IN ('succeeded', 'completed'))::int AS succeeded_24h,
          COUNT(*) FILTER (WHERE status = 'failed')::int AS failed_24h,
          COUNT(*) FILTER (WHERE status IN ('queued', 'running', 'processing'))::int AS active_now
        FROM generation_jobs
        WHERE created_at > now() - INTERVAL '24 hours'
      `).catch(() => ({ rows: [{ jobs_24h: 0, succeeded_24h: 0, failed_24h: 0, active_now: 0 }] })),
      pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM affiliates) AS total_affiliates,
          (SELECT COUNT(*)::int FROM affiliate_referrals) AS total_referrals,
          (SELECT COALESCE(SUM(amount_idr), 0)::bigint FROM affiliate_payouts WHERE status IN ('requested','approved')) AS pending_payout_idr
      `).catch(() => ({ rows: [{ total_affiliates: 0, total_referrals: 0, pending_payout_idr: 0 }] })),
      pool.query(`
        SELECT * FROM (
          SELECT id, order_id, plan_code AS item, amount_idr, status, created_at, 'subscription' AS kind
          FROM subscription_orders
          WHERE COALESCE(is_sandbox, false) = false
          UNION ALL
          SELECT id, order_id, package_code AS item, amount_idr, status, created_at, 'topup' AS kind
          FROM credit_topups
          WHERE COALESCE(is_sandbox, false) = false
        ) combined
        ORDER BY created_at DESC
        LIMIT 8
      `).catch(() => ({ rows: [] })),
      pool.query(`
        SELECT u.id, u.email, u.display_name, u.created_at,
               COALESCE(ca.balance, 0)::numeric AS balance
        FROM users u
        LEFT JOIN workspace_members wm ON wm.user_id = u.id
        LEFT JOIN credit_accounts ca ON ca.workspace_id = wm.workspace_id
        ORDER BY u.created_at DESC
        LIMIT 8
      `).catch(() => ({ rows: [] })),
    ]);

    const rev = revenueRes.rows[0] || {};
    const markup = markupMultiplier();
    const costPerCreditIdr = Math.round((PRICING_REFERENCE_USD_IDR / (CREDITS_PER_USD * markup)) * 100) / 100;

    return Response.json({
      kpis: {
        totalUsers: Number(usersRes.rows[0]?.total_users || 0),
        newUsers7d: Number(usersRes.rows[0]?.new_users_7d || 0),
        newUsers30d: Number(usersRes.rows[0]?.new_users_30d || 0),
        activeSubs: Number(subsRes.rows[0]?.active_subs || 0),
        mrrIdr: Number(subsRes.rows[0]?.mrr_idr || 0),
        revenue30dIdr: Number(rev.sub_rev_30d_idr || 0) + Number(rev.topup_rev_30d_idr || 0),
        revenueAllIdr: Number(rev.sub_rev_all_idr || 0) + Number(rev.topup_rev_all_idr || 0),
        pendingOrders: Number(rev.pending_orders || 0),
        outstandingCredits: Math.round(Number(creditsRes.rows[0]?.total_outstanding_credits || 0) * 10) / 10,
        fundedWorkspaces: Number(creditsRes.rows[0]?.funded_workspaces || 0),
        jobs24h: Number(jobsRes.rows[0]?.jobs_24h || 0),
        jobsSucceeded24h: Number(jobsRes.rows[0]?.succeeded_24h || 0),
        jobsFailed24h: Number(jobsRes.rows[0]?.failed_24h || 0),
        jobsActiveNow: Number(jobsRes.rows[0]?.active_now || 0),
        totalAffiliates: Number(affRes.rows[0]?.total_affiliates || 0),
        totalReferrals: Number(affRes.rows[0]?.total_referrals || 0),
        pendingAffiliatePayoutIdr: Number(affRes.rows[0]?.pending_payout_idr || 0),
        markupPercent: Math.round((markup - 1) * 100),
        costPerCreditIdr,
      },
      recentOrders: recentOrdersRes.rows,
      recentUsers: recentUsersRes.rows,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    const status = err?.status || 500;
    return Response.json({ error: status >= 500 ? 'Gagal memuat overview admin.' : err.message }, { status });
  }
}
