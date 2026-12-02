'use client';

import { useEffect, useState } from 'react';
import AdminShell from './AdminShell';
import { adminStyles } from '../src/lib/adminStyles.js';

const idr = (n) => `Rp${Math.round(Number(n || 0)).toLocaleString('id-ID')}`;

export default function AdminAffiliatesDashboard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');

  async function load() {
    setError('');
    try {
      const res = await fetch('/api/admin/affiliates', { credentials: 'include' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memuat data affiliate');
      setData(json);
    } catch (e) {
      setError(e.message);
    }
  }

  useEffect(() => { load(); }, []);

  async function handleAction(payoutId, action) {
    setBusyId(payoutId);
    setError('');
    try {
      const res = await fetch('/api/admin/affiliates', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payoutId, action }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memproses payout');
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusyId('');
    }
  }

  const s = data?.summary || {};

  return (
    <AdminShell
      active="/admin/affiliates"
      platform
      title="Affiliates & Payouts"
      description="Pantau performa affiliator, total GMV referral, komisi H+7, dan proses permintaan pencairan bank/QRIS."
    >
      {error && <p role="alert" className={`${adminStyles.error} mt-5`}>{error}</p>}
      {!data && !error && <p role="status" className={`${adminStyles.loading} mt-5`}>Memuat data affiliate…</p>}

      {data && (
        <div className="mt-6 space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <article className={adminStyles.card}>
              <p className={adminStyles.cardLabel}>Total Partner / Signups</p>
              <p className={adminStyles.cardValue}>{s.total_affiliates || 0} / {s.total_referrals || 0}</p>
            </article>
            <article className={adminStyles.card}>
              <p className={adminStyles.cardLabel}>Referred GMV</p>
              <p className={`${adminStyles.cardValue} text-emerald-300`}>{idr(s.total_referred_gmv_idr)}</p>
              <p className="mt-1 text-xs text-white/45">{s.total_paid_orders || 0} paid orders</p>
            </article>
            <article className={adminStyles.card}>
              <p className={adminStyles.cardLabel}>Permintaan Payout Aktif</p>
              <p className={`${adminStyles.cardValue} text-amber-300`}>{idr(s.pending_payout_idr)}</p>
            </article>
            <article className={adminStyles.card}>
              <p className={adminStyles.cardLabel}>Total Sudah Dibayar</p>
              <p className={adminStyles.cardValue}>{idr(s.total_paid_out_idr)}</p>
            </article>
          </div>

          {/* Payout Requests Queue */}
          <section className={`${adminStyles.panel} overflow-hidden`}>
            <div className="border-b border-white/10 px-5 py-4 text-sm font-semibold">
              Antrean Pencairan Komisi (Payout Requests)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-white/[.03] text-white/50">
                  <tr>
                    <th className="px-4 py-3">Partner</th>
                    <th className="px-4 py-3">Nominal</th>
                    <th className="px-4 py-3">Tujuan Rekening / E-Wallet</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {data.payouts?.length ? data.payouts.map((p) => (
                    <tr key={p.id} className="border-t border-white/10">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white">{p.affiliate_code}</div>
                        <div className="text-[11px] text-white/45">{p.email}</div>
                      </td>
                      <td className="px-4 py-3 font-bold text-cyan-200">{idr(p.amount_idr)}</td>
                      <td className="px-4 py-3">
                        <div>{p.bank_name} · {p.account_number}</div>
                        <div className="text-[11px] text-white/45">a.n. {p.account_name}</div>
                      </td>
                      <td className="px-4 py-3 uppercase">{p.status}</td>
                      <td className="px-4 py-3">
                        {['requested', 'approved'].includes(p.status) ? (
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={busyId === p.id}
                              onClick={() => handleAction(p.id, 'paid')}
                              className="rounded-lg bg-emerald-500/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/30"
                            >
                              Tandai Sudah Transfer
                            </button>
                            <button
                              type="button"
                              disabled={busyId === p.id}
                              onClick={() => handleAction(p.id, 'reject')}
                              className="rounded-lg bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25"
                            >
                              Tolak
                            </button>
                          </div>
                        ) : (
                          <span className="text-white/35">Selesai</span>
                        )}
                      </td>
                    </tr>
                  )) : (
                    <tr><td colSpan={5} className="px-4 py-8 text-center text-white/40">Belum ada permintaan pencairan.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Affiliate Leaderboard */}
          <section className={`${adminStyles.panel} overflow-hidden`}>
            <div className="border-b border-white/10 px-5 py-4 text-sm font-semibold">
              Daftar Partner Affiliator
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-white/[.03] text-white/50">
                  <tr>
                    <th className="px-4 py-3">Kode</th>
                    <th className="px-4 py-3">Email</th>
                    <th className="px-4 py-3">Klik</th>
                    <th className="px-4 py-3">Signups</th>
                    <th className="px-4 py-3">Paid</th>
                    <th className="px-4 py-3">GMV</th>
                    <th className="px-4 py-3">Komisi</th>
                  </tr>
                </thead>
                <tbody>
                  {data.affiliates?.length ? data.affiliates.map((a) => (
                    <tr key={a.id} className="border-t border-white/10">
                      <td className="px-4 py-3 font-mono font-bold text-cyan-200">{a.code}</td>
                      <td className="px-4 py-3">{a.email}</td>
                      <td className="px-4 py-3">{a.clicks}</td>
                      <td className="px-4 py-3">{a.signups}</td>
                      <td className="px-4 py-3">{a.paid_orders}</td>
                      <td className="px-4 py-3">{idr(a.gmv_idr)}</td>
                      <td className="px-4 py-3 font-semibold text-emerald-300">{idr(a.commission_idr)}</td>
                    </tr>
                  )) : (
                    <tr><td colSpan={7} className="px-4 py-8 text-center text-white/40">Belum ada affiliator terdaftar.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </AdminShell>
  );
}
