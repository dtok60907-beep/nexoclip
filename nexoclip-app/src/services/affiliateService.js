// MVP Affiliate Program service:
// - 20% recurring commission for 6 months on monthly subscriptions (10% flat on yearly to protect margin)
// - +15% bonus credits for referred buyers on their first paid subscription
// - H+7 anti-fraud commission hold + minimum Rp200.000 payout threshold + strict self-referral blocking
import { getPool } from '../db/pool.js';
import { appendCreditEntryInTransaction } from './creditService.js';

export const AFFILIATE_COOKIE = 'nexo_ref';
export const AFFILIATE_MONTHLY_RATE = 0.20;
export const AFFILIATE_YEARLY_RATE = 0.10;
export const AFFILIATE_RECURRING_MONTHS = 6;
export const AFFILIATE_BUYER_BONUS_PERCENT = 15;
export const AFFILIATE_HOLD_DAYS = 7;
export const AFFILIATE_MIN_PAYOUT_IDR = 200_000;

export function normalizeAffiliateCode(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 24);
}

function generateDefaultCode(email = '', userId = '') {
  const prefix = String(email || 'nexo')
    .split('@')[0]
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 10) || 'nexo';
  const suffix = String(userId || Math.random().toString(36).slice(2)).replace(/[^a-z0-9]/gi, '').slice(0, 4).toLowerCase();
  return `${prefix}${suffix}`;
}

export async function ensureAffiliateForUser(userId, { email = '', preferredCode = '' } = {}, db = getPool()) {
  const existing = await db.query('SELECT * FROM affiliates WHERE user_id = $1 LIMIT 1', [userId]);
  if (existing.rows[0]) return existing.rows[0];

  const base = normalizeAffiliateCode(preferredCode) || generateDefaultCode(email, userId);
  const candidates = [base, `${base}${Math.floor(10 + Math.random() * 89)}`, `nx${String(userId).replace(/-/g, '').slice(0, 8)}`];

  for (const code of candidates) {
    if (code.length < 3) continue;
    try {
      const inserted = await db.query(
        `INSERT INTO affiliates (user_id, code, commission_rate)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET updated_at = now()
         RETURNING *`,
        [userId, code, AFFILIATE_MONTHLY_RATE],
      );
      if (inserted.rows[0]) return inserted.rows[0];
    } catch (err) {
      if (err?.code !== '23505') throw err;
    }
  }
  const fallback = await db.query('SELECT * FROM affiliates WHERE user_id = $1 LIMIT 1', [userId]);
  return fallback.rows[0];
}

export async function updateAffiliateProfile(userId, patch = {}, db = getPool()) {
  const aff = await ensureAffiliateForUser(userId, {}, db);
  const nextCode = patch.code !== undefined ? normalizeAffiliateCode(patch.code) : aff.code;
  if (nextCode.length < 3) {
    throw Object.assign(new Error('Kode referral minimal 3 karakter (huruf/angka).'), { status: 400 });
  }
  const bank = patch.payoutBank !== undefined ? String(patch.payoutBank).trim().slice(0, 80) : aff.payout_bank;
  const acctNo = patch.payoutAccountNumber !== undefined ? String(patch.payoutAccountNumber).trim().slice(0, 60) : aff.payout_account_number;
  const acctName = patch.payoutAccountName !== undefined ? String(patch.payoutAccountName).trim().slice(0, 120) : aff.payout_account_name;

  try {
    const res = await db.query(
      `UPDATE affiliates
       SET code = $2, payout_bank = $3, payout_account_number = $4, payout_account_name = $5, updated_at = now()
       WHERE user_id = $1
       RETURNING *`,
      [userId, nextCode, bank, acctNo, acctName],
    );
    return res.rows[0];
  } catch (err) {
    if (err?.code === '23505') {
      throw Object.assign(new Error('Kode referral sudah dipakai orang lain. Pilih kode lain.'), { status: 409 });
    }
    throw err;
  }
}

export async function trackAffiliateClick(rawCode, db = getPool()) {
  const code = normalizeAffiliateCode(rawCode);
  if (!code || code.length < 3) return false;
  const res = await db.query(
    `UPDATE affiliates SET clicks = clicks + 1, updated_at = now() WHERE code = $1 AND status = 'active' RETURNING id`,
    [code],
  );
  return Boolean(res.rows[0]);
}

export async function recordAffiliateReferral({ refCode, userId, workspaceId = null }, db = getPool()) {
  const code = normalizeAffiliateCode(refCode);
  if (!code || !userId) return null;
  const affRes = await db.query(
    `SELECT id, user_id, code FROM affiliates WHERE code = $1 AND status = 'active' LIMIT 1`,
    [code],
  );
  const aff = affRes.rows[0];
  if (!aff) return null;
  // Strictly block self-referral
  if (String(aff.user_id) === String(userId)) return null;

  const ins = await db.query(
    `INSERT INTO affiliate_referrals (affiliate_id, referred_user_id, referred_workspace_id, ref_code)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (referred_user_id) DO NOTHING
     RETURNING *`,
    [aff.id, userId, workspaceId, aff.code],
  );
  return ins.rows[0] || null;
}

export async function recordAffiliateCommissionInTransaction(client, order, { now = new Date() } = {}) {
  if (!order?.id || !order?.workspace_id || Number(order.amount_idr || 0) <= 0) return null;

  // Find referral linked to this workspace or buyer user
  const refRes = await client.query(
    `SELECT r.id AS referral_id, r.affiliate_id, r.created_at AS referred_at,
            a.user_id AS affiliate_user_id, a.commission_rate, a.status AS affiliate_status
     FROM affiliate_referrals r
     JOIN affiliates a ON a.id = r.affiliate_id
     WHERE (r.referred_workspace_id = $1 OR r.referred_user_id = $2)
       AND a.status = 'active'
     ORDER BY r.created_at ASC
     LIMIT 1`,
    [order.workspace_id, order.user_id],
  );
  const ref = refRes.rows[0];
  if (!ref) return null;
  // Block self-referral even if workspace ownership changed
  if (String(ref.affiliate_user_id) === String(order.user_id)) return null;

  // Enforce 6-month recurring window from signup
  const cutoff = new Date(new Date(ref.referred_at).getTime() + AFFILIATE_RECURRING_MONTHS * 31 * 86400_000);
  if (now > cutoff) return null;

  const isYearly = String(order.plan_code || '').includes('yearly') || Number(order.months || 1) >= 12;
  const rate = isYearly
    ? AFFILIATE_YEARLY_RATE
    : Math.min(0.25, Math.max(0.05, Number(ref.commission_rate || AFFILIATE_MONTHLY_RATE)));
  const amountIdr = Math.round(Number(order.amount_idr));
  const commissionIdr = Math.round(amountIdr * rate);
  if (commissionIdr <= 0) return null;

  // Buyer gets +15% bonus credits on their FIRST referred subscription order
  const priorCount = await client.query(
    'SELECT COUNT(*)::int AS cnt FROM affiliate_commissions WHERE referral_id = $1',
    [ref.referral_id],
  );
  const isFirstReferredOrder = (priorCount.rows[0]?.cnt || 0) === 0;
  const buyerBonusCredits = isFirstReferredOrder && Number(order.monthly_credits || 0) > 0
    ? Math.round(Number(order.monthly_credits) * (AFFILIATE_BUYER_BONUS_PERCENT / 100))
    : 0;

  const availableAt = new Date(now.getTime() + AFFILIATE_HOLD_DAYS * 86400_000).toISOString();
  const ins = await client.query(
    `INSERT INTO affiliate_commissions (
       affiliate_id, referral_id, subscription_order_id, workspace_id,
       plan_code, order_amount_idr, commission_rate, commission_idr,
       buyer_bonus_credits, status, available_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending',$10)
     ON CONFLICT (subscription_order_id) DO NOTHING
     RETURNING *`,
    [
      ref.affiliate_id,
      ref.referral_id,
      order.id,
      order.workspace_id,
      order.plan_code || 'subscription',
      amountIdr,
      rate,
      commissionIdr,
      buyerBonusCredits,
      availableAt,
    ],
  );
  const commission = ins.rows[0];
  if (!commission) return null;

  if (buyerBonusCredits > 0) {
    const bonusExpiry = new Date(now.getTime() + 31 * 86400_000).toISOString();
    await appendCreditEntryInTransaction(client, {
      workspaceId: order.workspace_id,
      amount: buyerBonusCredits,
      reason: 'promo',
      idempotencyKey: `aff_buyer_bonus:${order.id}`,
      metadata: { source: 'affiliate_referral_bonus', referralId: ref.referral_id, orderId: order.id },
      creditLot: { sourceType: 'promo', expiresAt: bonusExpiry },
    });
  }

  return commission;
}

export async function maturePendingCommissions(db = getPool()) {
  await db.query(
    `UPDATE affiliate_commissions
     SET status = 'available'
     WHERE status = 'pending' AND available_at <= now()`,
  );
}

export async function getAffiliateDashboard(userId, { email = '' } = {}, db = getPool()) {
  await maturePendingCommissions(db);
  const aff = await ensureAffiliateForUser(userId, { email }, db);

  const [refStats, commStats, payoutStats, recentCommissions, payouts] = await Promise.all([
    db.query('SELECT COUNT(*)::int AS signups FROM affiliate_referrals WHERE affiliate_id = $1', [aff.id]),
    db.query(
      `SELECT
         COUNT(*)::int AS paid_orders,
         COALESCE(SUM(CASE WHEN status = 'pending' THEN commission_idr ELSE 0 END), 0)::bigint AS pending_idr,
         COALESCE(SUM(CASE WHEN status = 'available' THEN commission_idr ELSE 0 END), 0)::bigint AS available_idr,
         COALESCE(SUM(CASE WHEN status = 'paid' THEN commission_idr ELSE 0 END), 0)::bigint AS paid_commission_idr,
         COALESCE(SUM(CASE WHEN status <> 'void' THEN commission_idr ELSE 0 END), 0)::bigint AS lifetime_idr
       FROM affiliate_commissions
       WHERE affiliate_id = $1`,
      [aff.id],
    ),
    db.query(
      `SELECT
         COALESCE(SUM(CASE WHEN status IN ('requested','approved') THEN amount_idr ELSE 0 END), 0)::bigint AS reserved_payout_idr,
         COALESCE(SUM(CASE WHEN status = 'paid' THEN amount_idr ELSE 0 END), 0)::bigint AS paid_payout_idr
       FROM affiliate_payouts
       WHERE affiliate_id = $1`,
      [aff.id],
    ),
    db.query(
      `SELECT id, plan_code, order_amount_idr, commission_rate, commission_idr, status, available_at, created_at
       FROM affiliate_commissions
       WHERE affiliate_id = $1
       ORDER BY created_at DESC
       LIMIT 25`,
      [aff.id],
    ),
    db.query(
      `SELECT id, amount_idr, bank_name, account_number, account_name, status, admin_note, requested_at, processed_at
       FROM affiliate_payouts
       WHERE affiliate_id = $1
       ORDER BY requested_at DESC
       LIMIT 20`,
      [aff.id],
    ),
  ]);

  const c = commStats.rows[0] || {};
  const p = payoutStats.rows[0] || {};
  const grossAvailable = Number(c.available_idr || 0) + Number(c.paid_commission_idr || 0) - Number(p.paid_payout_idr || 0);
  const withdrawableIdr = Math.max(0, grossAvailable - Number(p.reserved_payout_idr || 0));

  return {
    affiliate: {
      id: aff.id,
      code: aff.code,
      status: aff.status,
      commissionRate: Number(aff.commission_rate),
      clicks: Number(aff.clicks || 0),
      payoutBank: aff.payout_bank || '',
      payoutAccountNumber: aff.payout_account_number || '',
      payoutAccountName: aff.payout_account_name || '',
    },
    stats: {
      clicks: Number(aff.clicks || 0),
      signups: Number(refStats.rows[0]?.signups || 0),
      paidOrders: Number(c.paid_orders || 0),
      pendingIdr: Number(c.pending_idr || 0),
      withdrawableIdr,
      reservedPayoutIdr: Number(p.reserved_payout_idr || 0),
      paidIdr: Number(p.paid_payout_idr || 0),
      lifetimeIdr: Number(c.lifetime_idr || 0),
      minPayoutIdr: AFFILIATE_MIN_PAYOUT_IDR,
    },
    commissions: recentCommissions.rows,
    payouts: payouts.rows,
  };
}

export async function requestAffiliatePayout(userId, amountIdr, db = getPool()) {
  const dash = await getAffiliateDashboard(userId, {}, db);
  const aff = dash.affiliate;
  if (!aff.payoutBank || !aff.payoutAccountNumber || !aff.payoutAccountName) {
    throw Object.assign(new Error('Lengkapi data rekening bank / QRIS payout terlebih dahulu.'), { status: 400 });
  }
  const amount = Math.round(Number(amountIdr || dash.stats.withdrawableIdr));
  if (!Number.isFinite(amount) || amount < AFFILIATE_MIN_PAYOUT_IDR) {
    throw Object.assign(new Error(`Minimal pencairan adalah Rp${AFFILIATE_MIN_PAYOUT_IDR.toLocaleString('id-ID')}.`), { status: 400 });
  }
  if (amount > dash.stats.withdrawableIdr) {
    throw Object.assign(new Error('Saldo tersedia tidak mencukupi untuk nominal pencairan ini.'), { status: 400 });
  }

  const res = await db.query(
    `INSERT INTO affiliate_payouts (affiliate_id, amount_idr, bank_name, account_number, account_name, status)
     VALUES ($1, $2, $3, $4, $5, 'requested')
     RETURNING *`,
    [aff.id, amount, aff.payoutBank, aff.payoutAccountNumber, aff.payoutAccountName],
  );
  return res.rows[0];
}

export async function listAffiliatesForAdmin(db = getPool()) {
  await maturePendingCommissions(db);
  const [summaryRes, affiliatesRes, payoutsRes] = await Promise.all([
    db.query(
      `SELECT
         (SELECT COUNT(*)::int FROM affiliates) AS total_affiliates,
         (SELECT COUNT(*)::int FROM affiliate_referrals) AS total_referrals,
         (SELECT COUNT(*)::int FROM affiliate_commissions WHERE status <> 'void') AS total_paid_orders,
         (SELECT COALESCE(SUM(order_amount_idr), 0)::bigint FROM affiliate_commissions WHERE status <> 'void') AS total_referred_gmv_idr,
         (SELECT COALESCE(SUM(commission_idr), 0)::bigint FROM affiliate_commissions WHERE status IN ('pending','available')) AS unpaid_commission_idr,
         (SELECT COALESCE(SUM(amount_idr), 0)::bigint FROM affiliate_payouts WHERE status IN ('requested','approved')) AS pending_payout_idr,
         (SELECT COALESCE(SUM(amount_idr), 0)::bigint FROM affiliate_payouts WHERE status = 'paid') AS total_paid_out_idr`,
    ),
    db.query(
      `SELECT a.id, a.code, a.status, a.clicks, a.commission_rate, a.payout_bank, a.created_at,
              u.email, u.display_name,
              COUNT(DISTINCT r.id)::int AS signups,
              COUNT(DISTINCT c.id)::int AS paid_orders,
              COALESCE(SUM(CASE WHEN c.status <> 'void' THEN c.order_amount_idr ELSE 0 END), 0)::bigint AS gmv_idr,
              COALESCE(SUM(CASE WHEN c.status <> 'void' THEN c.commission_idr ELSE 0 END), 0)::bigint AS commission_idr
       FROM affiliates a
       JOIN users u ON u.id = a.user_id
       LEFT JOIN affiliate_referrals r ON r.affiliate_id = a.id
       LEFT JOIN affiliate_commissions c ON c.affiliate_id = a.id
       GROUP BY a.id, u.email, u.display_name
       ORDER BY commission_idr DESC, signups DESC, a.created_at DESC
       LIMIT 100`,
    ),
    db.query(
      `SELECT p.*, a.code AS affiliate_code, u.email, u.display_name
       FROM affiliate_payouts p
       JOIN affiliates a ON a.id = p.affiliate_id
       JOIN users u ON u.id = a.user_id
       ORDER BY CASE WHEN p.status IN ('requested','approved') THEN 0 ELSE 1 END, p.requested_at DESC
       LIMIT 50`,
    ),
  ]);

  return {
    summary: summaryRes.rows[0] || {},
    affiliates: affiliatesRes.rows,
    payouts: payoutsRes.rows,
  };
}

export async function processAffiliatePayout(payoutId, { action, adminNote = '' }, db = getPool()) {
  const statusMap = { approve: 'approved', paid: 'paid', reject: 'rejected' };
  const nextStatus = statusMap[action];
  if (!nextStatus) throw Object.assign(new Error('Invalid payout action'), { status: 400 });

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const cur = await client.query('SELECT * FROM affiliate_payouts WHERE id = $1 FOR UPDATE', [payoutId]);
    const payout = cur.rows[0];
    if (!payout) throw Object.assign(new Error('Payout request tidak ditemukan.'), { status: 404 });

    const updated = await client.query(
      `UPDATE affiliate_payouts
       SET status = $2, admin_note = $3, processed_at = CASE WHEN $2 IN ('paid','rejected') THEN now() ELSE processed_at END
       WHERE id = $1
       RETURNING *`,
      [payoutId, nextStatus, String(adminNote || '').slice(0, 300)],
    );

    if (nextStatus === 'paid') {
      // Mark mature commissions up to paid total as paid
      await client.query(
        `UPDATE affiliate_commissions
         SET status = 'paid', paid_at = now()
         WHERE affiliate_id = $1 AND status = 'available'`,
        [payout.affiliate_id],
      );
    }

    await client.query('COMMIT');
    return updated.rows[0];
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch {}
    throw err;
  } finally {
    client.release();
  }
}
