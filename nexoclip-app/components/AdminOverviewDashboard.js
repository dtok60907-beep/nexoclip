'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import AdminShell from './AdminShell';
import { adminStyles } from '../src/lib/adminStyles.js';

const idr = (n) => `Rp${Math.round(Number(n || 0)).toLocaleString('id-ID')}`;
const num = (n) => Number(n || 0).toLocaleString('id-ID');

export default function AdminOverviewDashboard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/admin/overview', { credentials: 'include' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal memuat overview');
      setData(json);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  const k = data?.kpis || {};
  const successRate = k.jobs24h > 0 ? Math.round((k.jobsSucceeded24h / k.jobs24h) * 100) : 100;

  return (
    <AdminShell
      active="/admin"
      platform
      title="Command Center"
      description="Ringkasan real-time seluruh platform NexoClip: revenue, user, saldo kredit, margin aktif, affiliate payout, dan kesehatan render 24 jam terakhir."
    >
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/accounts" className="rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/10">
            Kelola Akun &amp; Kredit →
          </Link>
          <Link href="/admin/affiliates" className="rounded-lg border border-cyan-300/25 bg-cyan-300/10 px-3.5 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-300/15">
            Cek Affiliate &amp; Payout →
          </Link>
          <Link href="/admin/economics" className="rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/10">
            Audit Margin &amp; COGS →
          </Link>
        </div>
        <button type="button" onClick={load} className={adminStyles.button}>
          Refresh Data
        </button>
      </div>

      {error && <p role="alert" className={`${adminStyles.error} mt-5`}>{error}</p>}
      {loading && !data && <p role="status" className={`${adminStyles.loading} mt-5`}>Memuat metrik platform…</p>}

      {data && (
        <div className="mt-6 space-y-6">
          {/* Primary Revenue & Growth KPIs */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <article className={adminStyles.card}>
              <p className={adminStyles.cardLabel}>MRR Aktif</p>
              <p className={`${adminStyles.cardValue} text-emerald-300`}>{idr(k.mrrIdr)}</p>
              <p className="mt-1.5 text-xs text-white/45">{num(k.activeSubs)} langganan aktif</p>
            </article>
            <article className={adminStyles.card}>
              <p className={adminStyles.cardLabel}>Revenue 30 Hari</p>
              <p className={adminStyles.cardValue}>{idr(k.revenue30dIdr)}</p>
              <p className="mt-1.5 text-xs text-white/45">Total all-time: {idr(k.revenueAllIdr)} · {num(k.pendingOrders)} pending</p>
            </article>
            <article className={adminStyles.card}>
              <p className={adminStyles.cardLabel}>Total Users</p>
              <p className={adminStyles.cardValue}>{num(k.totalUsers)}</p>
              <p className="mt-1.5 text-xs text-cyan-200/80">+{num(k.newUsers7d)} minggu ini · +{num(k.newUsers30d)} (30h)</p>
            </article>
            <article className={adminStyles.card}>
              <p className={adminStyles.cardLabel}>Active Pricing Guard</p>
              <p className={`${adminStyles.cardValue} text-cyan-200`}>{k.markupPercent}% Markup</p>
              <p className="mt-1.5 text-xs text-white/45">COGS/kr: Rp{k.costPerCreditIdr} · Saldo beredar: {num(k.outstandingCredits)} cr</p>
            </article>
          </div>

          {/* Operational & Affiliate Health Strip */}
          <div className="grid gap-4 sm:grid-cols-3">
            <article className={adminStyles.card}>
              <p className={adminStyles.cardLabel}>Jobs 24 Jam Terakhir</p>
              <p className={adminStyles.cardValue}>{num(k.jobs24h)} <span className="text-sm font-normal text-white/50">({successRate}% sukses)</span></p>
              <p className="mt-1.5 text-xs text-white/45">Aktif: {num(k.jobsActiveNow)} · Gagal: <span className={k.jobsFailed24h > 0 ? 'text-rose-300' : ''}>{num(k.jobsFailed24h)}</span></p>
            </article>
            <article className={adminStyles.card}>
              <p className={adminStyles.cardLabel}>Funded Workspaces</p>
              <p className={adminStyles.cardValue}>{num(k.fundedWorkspaces)}</p>
              <p className="mt-1.5 text-xs text-white/45">Workspace dengan saldo kredit &gt; 0</p>
            </article>
            <article className={adminStyles.card}>
              <p className={adminStyles.cardLabel}>Affiliate &amp; Payout Pending</p>
              <p className={`${adminStyles.cardValue} ${k.pendingAffiliatePayoutIdr > 0 ? 'text-amber-300' : ''}`}>
                {idr(k.pendingAffiliatePayoutIdr)}
              </p>
              <p className="mt-1.5 text-xs text-white/45">{num(k.totalAffiliates)} partner · {num(k.totalReferrals)} referral signups</p>
            </article>
          </div>

          {/* Live Tables: Recent Orders & Recent Users */}
          <div className="grid gap-6 lg:grid-cols-2">
            <section className={`${adminStyles.panel} overflow-hidden`}>
              <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
                <h2 className="text-sm font-semibold">Transaksi Terbaru (Non-Sandbox)</h2>
                <Link href="/admin/billing" className="text-xs text-cyan-200 hover:underline">Lihat semua →</Link>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-white/[.03] text-white/50">
                    <tr>
                      <th className="px-4 py-3">Order</th>
                      <th className="px-4 py-3">Paket</th>
                      <th className="px-4 py-3">Nominal</th>
                      <th className="px-4 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recentOrders?.length ? data.recentOrders.map((o) => (
                      <tr key={`${o.kind}-${o.id}`} className="border-t border-white/10">
                        <td className="px-4 py-3 font-mono text-[11px] text-white/75">{o.order_id}</td>
                        <td className="px-4 py-3">{o.item}</td>
                        <td className="px-4 py-3 font-semibold">{idr(o.amount_idr)}</td>
                        <td className="px-4 py-3">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                            o.status === 'completed' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'
                          }`}>
                            {o.status}
                          </span>
                        </td>
                      </tr>
                    )) : (
                      <tr><td colSpan={4} className="px-4 py-8 text-center text-white/40">Belum ada transaksi non-sandbox.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            <section className={`${adminStyles.panel} overflow-hidden`}>
              <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
                <h2 className="text-sm font-semibold">User Baru Terdaftar</h2>
                <Link href="/admin/accounts" className="text-xs text-cyan-200 hover:underline">Kelola akun →</Link>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-white/[.03] text-white/50">
                    <tr>
                      <th className="px-4 py-3">Email</th>
                      <th className="px-4 py-3">Saldo</th>
                      <th className="px-4 py-3">Tanggal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recentUsers?.length ? data.recentUsers.map((u) => (
                      <tr key={u.id} className="border-t border-white/10">
                        <td className="px-4 py-3">
                          <div className="font-medium text-white">{u.email}</div>
                          {u.display_name && <div className="text-[11px] text-white/45">{u.display_name}</div>}
                        </td>
                        <td className="px-4 py-3 font-mono text-cyan-200">{Number(u.balance || 0).toFixed(1)} cr</td>
                        <td className="px-4 py-3 text-white/50">{new Date(u.created_at).toLocaleDateString('id-ID')}</td>
                      </tr>
                    )) : (
                      <tr><td colSpan={3} className="px-4 py-8 text-center text-white/40">Belum ada user.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
