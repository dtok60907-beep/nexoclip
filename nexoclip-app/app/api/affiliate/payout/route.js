import { SESSION_COOKIE } from '../../../../src/lib/auth/session.js';
import { getCurrentSession } from '../../../../src/services/authService.js';
import { requestAffiliatePayout } from '../../../../src/services/affiliateService.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request) {
  try {
    const token = request.cookies.get(SESSION_COOKIE)?.value;
    if (!token) return Response.json({ error: 'Authentication required' }, { status: 401 });
    const session = await getCurrentSession(token);
    if (!session?.user?.id) return Response.json({ error: 'Authentication required' }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const payout = await requestAffiliatePayout(session.user.id, body.amountIdr);
    return Response.json({ payout }, { status: 201 });
  } catch (err) {
    const status = err?.status || 500;
    return Response.json({ error: status >= 500 ? 'Gagal mengajukan pencairan.' : err.message }, { status });
  }
}
