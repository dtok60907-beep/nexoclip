import { SESSION_COOKIE } from '../../../src/lib/auth/session.js';
import { getCurrentSession } from '../../../src/services/authService.js';
import { getAffiliateDashboard, updateAffiliateProfile } from '../../../src/services/affiliateService.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function requireUser(request) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (!token) throw Object.assign(new Error('Authentication required'), { status: 401 });
  const session = await getCurrentSession(token);
  const userId = session?.user_id || session?.user?.id;
  if (!userId) throw Object.assign(new Error('Authentication required'), { status: 401 });
  return { id: userId, email: session?.email || session?.user?.email || '' };
}

export async function GET(request) {
  try {
    const user = await requireUser(request);
    const data = await getAffiliateDashboard(user.id, { email: user.email });
    return Response.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    const status = err?.status || 500;
    return Response.json({ error: status >= 500 ? 'Gagal memuat data affiliate.' : err.message }, { status });
  }
}

export async function POST(request) {
  try {
    const user = await requireUser(request);
    const body = await request.json().catch(() => ({}));
    await updateAffiliateProfile(user.id, {
      code: body.code,
      payoutBank: body.payoutBank,
      payoutAccountNumber: body.payoutAccountNumber,
      payoutAccountName: body.payoutAccountName,
    });
    const data = await getAffiliateDashboard(user.id, { email: user.email });
    return Response.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    const status = err?.status || 500;
    return Response.json({ error: status >= 500 ? 'Gagal memperbarui profil affiliate.' : err.message }, { status });
  }
}
