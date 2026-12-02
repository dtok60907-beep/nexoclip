import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAffiliateCode,
  recordAffiliateReferral,
  recordAffiliateCommissionInTransaction,
} from './affiliateService.js';

test('normalizeAffiliateCode strips unsafe chars and lowercases', () => {
  assert.equal(normalizeAffiliateCode('  Imam_Creator! 2026  '), 'imam_creator2026');
  assert.equal(normalizeAffiliateCode('ABC-123'), 'abc-123');
});

test('recordAffiliateReferral blocks self-referral', async () => {
  const queries = [];
  const db = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.includes('FROM affiliates')) {
        return { rows: [{ id: 'aff-1', user_id: 'user-1', code: 'imam' }] };
      }
      return { rows: [] };
    },
  };
  const selfRes = await recordAffiliateReferral({ refCode: 'imam', userId: 'user-1', workspaceId: 'ws-1' }, db);
  assert.equal(selfRes, null);
  assert.equal(queries.length, 1);
});

test('recordAffiliateCommissionInTransaction awards 20% monthly, 10% yearly, H+7 hold & +15% buyer bonus on first order', async () => {
  const inserted = [];
  let creditGranted = 0;
  const client = {
    async query(sql, params) {
      if (sql.includes('FROM affiliate_referrals')) {
        return {
          rows: [{
            referral_id: 'ref-1',
            affiliate_id: 'aff-1',
            referred_at: '2026-12-01T00:00:00Z',
            affiliate_user_id: 'partner-1',
            commission_rate: '0.2000',
            affiliate_status: 'active',
          }],
        };
      }
      if (sql.includes('COUNT(*)::int AS cnt FROM affiliate_commissions')) {
        return { rows: [{ cnt: inserted.length }] };
      }
      if (sql.includes('INSERT INTO affiliate_commissions')) {
        const row = {
          id: `comm-${inserted.length + 1}`,
          plan_code: params[4],
          order_amount_idr: params[5],
          commission_rate: params[6],
          commission_idr: params[7],
          buyer_bonus_credits: params[8],
          available_at: params[9],
        };
        inserted.push(row);
        return { rows: [row] };
      }
      if (sql.includes('credit_accounts') && sql.includes('FOR UPDATE')) {
        return { rows: [{ balance: 1200 }] };
      }
      if (sql.includes('INSERT INTO credit_ledger')) {
        creditGranted += Number(params[1] || 0);
        return { rows: [{ id: 'ledger-1' }] };
      }
      if (sql.includes('SUM(remaining_credits)') || sql.includes('SELECT balance FROM credit_accounts')) {
        return { rows: [{ total: 1200 + creditGranted, balance: 1200 + creditGranted }] };
      }
      return { rows: [] };
    },
  };

  const now = new Date('2026-12-02T12:00:00Z');
  const firstMonthly = await recordAffiliateCommissionInTransaction(client, {
    id: 'ord-1',
    workspace_id: 'ws-buyer',
    user_id: 'buyer-1',
    plan_code: 'sub_creator_monthly',
    months: 1,
    monthly_credits: 2800,
    amount_idr: 449000,
  }, { now });

  assert.equal(firstMonthly.commission_rate, 0.2);
  assert.equal(firstMonthly.commission_idr, 89800);
  assert.equal(firstMonthly.buyer_bonus_credits, 420); // 15% of 2800
  assert.equal(firstMonthly.available_at, '2026-12-09T12:00:00.000Z'); // H+7

  const secondYearly = await recordAffiliateCommissionInTransaction(client, {
    id: 'ord-2',
    workspace_id: 'ws-buyer',
    user_id: 'buyer-1',
    plan_code: 'sub_pro_yearly',
    months: 12,
    monthly_credits: 6500,
    amount_idr: 9990000,
  }, { now });

  assert.equal(secondYearly.commission_rate, 0.1);
  assert.equal(secondYearly.commission_idr, 999000);
  assert.equal(secondYearly.buyer_bonus_credits, 0); // only on first order
});
