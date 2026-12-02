'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';

const idr = (n) => `Rp${Math.round(Number(n || 0)).toLocaleString('id-ID')}`;

export default function AffiliateDashboard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);

  const [code, setCode] = useState('');
  const [bank, setBank] = useState('');
  const [acctNo, setAcctNo] = useState('');
  const [acctName, setAcctName] = useState('');
  const [saving, setSaving] = useState(false);
  const [requesting, setRequesting] = useState(false);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/affiliate', { credentials: 'include' });
      const json = await res.json();
      if (!res.ok) {
        if (res.status === 401) {
          window.location.href = '/studio/home?auth=login';
          return;
        }
        throw new Error(json.error || 'Gagal memuat dashboard affiliate');
      }
      setData(json);
      setCode(json.affiliate?.code || '');
      setBank(json.affiliate?.payoutBank || '');
      setAcctNo(json.affiliate?.payoutAccountNumber || '');
      setAcctName(json.affiliate?.payoutAccountName || '');
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://app.nexoclip.com';
  const refUrl = data?.affiliate?.code ? `${origin}/?ref=${data.affiliate.code}` : '';

  async function handleCopy() {
    if (!refUrl) return;
    await navigator.clipboard?.writeText(refUrl).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function handleSaveProfile(e) {
    e.preventDefault();
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/affiliate', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          payoutBank: bank,
          payoutAccountNumber: acctNo,
          payoutAccountName: acctName,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal menyimpan');
      setData(json);
      setNotice('Kode referral & data pencairan berhasil disimpan.');
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function handlePayout() {
    if (!data?.stats?.withdrawableIdr) return;
    setRequesting(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/affiliate/payout', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amountIdr: data.stats.withdrawableIdr }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Gagal mengajukan pencairan');
      setNotice('Permintaan pencairan berhasil dikirim! Tim NexoClip akan memproses ke rekening/QRIS kamu.');
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setRequesting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#f6f7fb] text-[#11121a]">
      <header className="sticky top-0 z-20 border-b border-[#e5e7f0] bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Link href="/studio/home" className="text-lg font-extrabold tracking-tight text-[#11121a]">
              NexoClip
            </Link>
            <span className="rounded-full bg-[#eef2ff] px-2.5 py-0.5 text-xs font-bold text-[#4f46e5]">
              Partner &amp; Affiliator
            </span>
          </div>
          <Link
            href="/studio/home"
            className="rounded-full border border-[#dde0ec] bg-white px-4 py-1.5 text-xs font-semibold text-[#11121a] hover:bg-[#f4f5fa]"
          >
            ← Kembali ke Studio
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        <div className="rounded-2xl border border-[#e3e6f2] bg-gradient-to-br from-[#131524] via-[#1c1f38] to-[#2e266d] p-6 text-white shadow-lg sm:p-8">
          <p className="text-xs font-bold uppercase tracking-widest text-indigo-300">Program Affiliator NexoClip</p>
          <h1 className="mt-2 text-2xl font-extrabold tracking-tight sm:text-3xl">
            Dapatkan Komisi 20% Recurring 6 Bulan dari Setiap Pembeli
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-indigo-100/80">
            Bagikan link referral kamu. Pembeli yang mendaftar lewat link kamu langsung mendapat <strong>+15% bonus kredit ekstra</strong> pada langganan pertama, dan kamu mendapat <strong>komisi 20%</strong> (paket bulanan) / <strong>10%</strong> (paket tahunan), cair ke rekening bank atau QRIS setelah H+7.
          </p>

          {refUrl && (
            <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="flex-1 truncate rounded-xl border border-white/15 bg-white/10 px-4 py-3 font-mono text-sm text-white">
                {refUrl}
              </div>
              <button
                type="button"
                onClick={handleCopy}
                className="rounded-xl bg-white px-5 py-3 text-sm font-bold text-[#11121a] transition hover:bg-indigo-50"
              >
                {copied ? '✓ Tersalin!' : 'Salin Link Referral'}
              </button>
            </div>
          )}
        </div>

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700">
            {notice}
          </div>
        )}

        {loading ? (
          <div className="rounded-2xl border border-[#e5e7f0] bg-white p-8 text-center text-sm text-[#6b7280]">
            Memuat data affiliator…
          </div>
        ) : data && (
          <>
            {/* KPI Grid */}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
              {[
                ['Total Klik', data.stats.clicks],
                ['Total Signups', data.stats.signups],
                ['Order Berbayar', data.stats.paidOrders],
                ['Pending (Hold H+7)', idr(data.stats.pendingIdr)],
                ['Siap Dicairkan', idr(data.stats.withdrawableIdr), true],
              ].map(([label, val, highlight]) => (
                <div
                  key={label}
                  className={`rounded-2xl border p-5 ${
                    highlight
                      ? 'border-indigo-200 bg-[#f5f3ff]'
                      : 'border-[#e5e7f0] bg-white'
                  }`}
                >
                  <p className="text-xs font-semibold text-[#6b7280]">{label}</p>
                  <p className={`mt-2 text-2xl font-extrabold tracking-tight ${highlight ? 'text-[#4f46e5]' : 'text-[#11121a]'}`}>
                    {val}
                  </p>
                </div>
              ))}
            </div>

            {/* Settings + Payout Card */}
            <div className="grid gap-6 lg:grid-cols-12">
              <form onSubmit={handleSaveProfile} className="space-y-4 rounded-2xl border border-[#e5e7f0] bg-white p-6 lg:col-span-7">
                <h2 className="text-base font-bold">Pengaturan Link &amp; Rekening Pencairan</h2>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block text-xs font-semibold text-[#4b5563]">
                    Kode Referral Unik
                    <input
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      placeholder="namakreator"
                      className="mt-1.5 w-full rounded-xl border border-[#d8dce8] px-3.5 py-2.5 text-sm text-[#11121a] focus:border-[#4f46e5] focus:outline-none"
                    />
                  </label>
                  <label className="block text-xs font-semibold text-[#4b5563]">
                    Bank / E-Wallet (BCA, Mandiri, GoPay, Dana)
                    <input
                      value={bank}
                      onChange={(e) => setBank(e.target.value)}
                      placeholder="Contoh: BCA / GoPay"
                      className="mt-1.5 w-full rounded-xl border border-[#d8dce8] px-3.5 py-2.5 text-sm text-[#11121a] focus:border-[#4f46e5] focus:outline-none"
                    />
                  </label>
                  <label className="block text-xs font-semibold text-[#4b5563]">
                    Nomor Rekening / HP E-Wallet
                    <input
                      value={acctNo}
                      onChange={(e) => setAcctNo(e.target.value)}
                      placeholder="1234567890"
                      className="mt-1.5 w-full rounded-xl border border-[#d8dce8] px-3.5 py-2.5 text-sm text-[#11121a] focus:border-[#4f46e5] focus:outline-none"
                    />
                  </label>
                  <label className="block text-xs font-semibold text-[#4b5563]">
                    Nama Pemilik Rekening
                    <input
                      value={acctName}
                      onChange={(e) => setAcctName(e.target.value)}
                      placeholder="Nama sesuai rekening"
                      className="mt-1.5 w-full rounded-xl border border-[#d8dce8] px-3.5 py-2.5 text-sm text-[#11121a] focus:border-[#4f46e5] focus:outline-none"
                    />
                  </label>
                </div>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-[#11121a] px-5 py-2.5 text-sm font-bold text-white transition hover:bg-[#242736] disabled:opacity-50"
                >
                  {saving ? 'Menyimpan…' : 'Simpan Pengaturan'}
                </button>
              </form>

              <div className="flex flex-col justify-between rounded-2xl border border-[#e5e7f0] bg-white p-6 lg:col-span-5">
                <div>
                  <h2 className="text-base font-bold">Pencairan Komisi</h2>
                  <p className="mt-1 text-xs text-[#6b7280]">
                    Minimal pencairan <strong>{idr(data.stats.minPayoutIdr)}</strong>. Komisi otomatis siap cair 7 hari setelah transaksi pembeli selesai.
                  </p>
                  <div className="mt-4 space-y-2 rounded-xl bg-[#f8f9fd] p-4 text-sm">
                    <div className="flex justify-between">
                      <span className="text-[#6b7280]">Total Komisi Lifetime</span>
                      <strong>{idr(data.stats.lifetimeIdr)}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#6b7280]">Sudah Dicairkan</span>
                      <strong className="text-emerald-700">{idr(data.stats.paidIdr)}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#6b7280]">Sedang Diproses</span>
                      <strong className="text-amber-700">{idr(data.stats.reservedPayoutIdr)}</strong>
                    </div>
                    <div className="flex justify-between border-t border-[#e5e7f0] pt-2">
                      <span className="font-semibold">Siap Dicairkan</span>
                      <strong className="text-[#4f46e5]">{idr(data.stats.withdrawableIdr)}</strong>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handlePayout}
                  disabled={requesting || data.stats.withdrawableIdr < data.stats.minPayoutIdr}
                  className="mt-4 w-full rounded-xl bg-[#4f46e5] px-5 py-3 text-sm font-bold text-white transition hover:bg-[#4338ca] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {requesting
                    ? 'Mengajukan…'
                    : data.stats.withdrawableIdr >= data.stats.minPayoutIdr
                      ? `Ajukan Pencairan ${idr(data.stats.withdrawableIdr)}`
                      : `Minimal ${idr(data.stats.minPayoutIdr)} untuk Cair`}
                </button>
              </div>
            </div>

            {/* Commission & Payout History */}
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="overflow-hidden rounded-2xl border border-[#e5e7f0] bg-white">
                <div className="border-b border-[#e5e7f0] px-5 py-4 text-sm font-bold">Riwayat Komisi Terbaru</div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#f8f9fd] text-[#6b7280]">
                      <tr>
                        <th className="px-4 py-3">Paket</th>
                        <th className="px-4 py-3">Nominal</th>
                        <th className="px-4 py-3">Komisi</th>
                        <th className="px-4 py-3">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#eef0f6]">
                      {data.commissions?.length ? data.commissions.map((c) => (
                        <tr key={c.id}>
                          <td className="px-4 py-3 font-medium">{c.plan_code}</td>
                          <td className="px-4 py-3">{idr(c.order_amount_idr)}</td>
                          <td className="px-4 py-3 font-bold text-emerald-700">{idr(c.commission_idr)}</td>
                          <td className="px-4 py-3 uppercase">{c.status}</td>
                        </tr>
                      )) : (
                        <tr><td colSpan={4} className="px-4 py-8 text-center text-[#8b92a5]">Belum ada komisi — bagikan link referral kamu untuk mulai!</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="overflow-hidden rounded-2xl border border-[#e5e7f0] bg-white">
                <div className="border-b border-[#e5e7f0] px-5 py-4 text-sm font-bold">Riwayat Pencairan</div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#f8f9fd] text-[#6b7280]">
                      <tr>
                        <th className="px-4 py-3">Tanggal</th>
                        <th className="px-4 py-3">Nominal</th>
                        <th className="px-4 py-3">Tujuan</th>
                        <th className="px-4 py-3">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#eef0f6]">
                      {data.payouts?.length ? data.payouts.map((p) => (
                        <tr key={p.id}>
                          <td className="px-4 py-3">{new Date(p.requested_at).toLocaleDateString('id-ID')}</td>
                          <td className="px-4 py-3 font-bold">{idr(p.amount_idr)}</td>
                          <td className="px-4 py-3">{p.bank_name} · {p.account_number}</td>
                          <td className="px-4 py-3 uppercase">{p.status}</td>
                        </tr>
                      )) : (
                        <tr><td colSpan={4} className="px-4 py-8 text-center text-[#8b92a5]">Belum ada riwayat pencairan.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
