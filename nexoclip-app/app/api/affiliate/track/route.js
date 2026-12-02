import { AFFILIATE_COOKIE, trackAffiliateClick } from '../../../../src/services/affiliateService.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const code = body?.code || request.cookies.get(AFFILIATE_COOKIE)?.value || '';
    const tracked = await trackAffiliateClick(code);
    return Response.json({ ok: tracked });
  } catch {
    return Response.json({ ok: false });
  }
}
