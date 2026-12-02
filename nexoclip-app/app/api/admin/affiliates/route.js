import { SESSION_COOKIE } from '../../../../src/lib/auth/session.js';
import { getCurrentSession } from '../../../../src/services/authService.js';
import { isPlatformOperator, operatorError } from '../../../../src/services/economicsService.js';
import { listAffiliatesForAdmin, processAffiliatePayout } from '../../../../src/services/affiliateService.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function requirePlatformAdmin(request) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (!token) throw Object.assign(new Error('Authentication required'), { status: 401 });
  const session = await getCurrentSession(token);
  const userId = session?.user_id || session?.user?.id;
  if (!userId) throw Object.assign(new Error('Authentication required'), { status: 401 });
  if (!isPlatformOperator(userId)) throw operatorError();
  return { id: userId, email: session?.email || session?.user?.email || '' };
}

export async function GET(request) {
  try {
    await requirePlatformAdmin(request);
    const data = await listAffiliatesForAdmin();
    return Response.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    const status = err?.status || 500;
    return Response.json({ error: status >= 500 ? 'Gagal memuat data affiliate.' : err.message }, { status });
  }
}

export async function POST(request) {
  try {
    await requirePlatformAdmin(request);
    const body = await request.json().catch(() => ({}));
    const payout = await processAffiliatePayout(body.payoutId, {
      action: body.action,
      adminNote: body.adminNote || '',
    });
    return Response.json({ payout });
  } catch (err) {
    const status = err?.status || 500;
    return Response.json({ error: status >= 500 ? 'Gagal memproses payout.' : err.message }, { status });
  }
}
