import { NextResponse } from 'next/server.js';
import { SESSION_COOKIE, sessionCookieOptions } from '../../../../../src/lib/auth/session.js';
import { publicAppOrigin } from '../../../../../src/lib/auth/sameOrigin.js';
import { loginWithGoogle } from '../../../../../src/services/authService.js';
import { isPlatformOperator } from '../../../../../src/services/economicsService.js';
import { AFFILIATE_COOKIE, recordAffiliateReferral } from '../../../../../src/services/affiliateService.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function decodeJwtPayload(idToken) {
  const part = String(idToken || '').split('.')[1] || '';
  const json = Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  return JSON.parse(json);
}

export function createGoogleCallbackHandler({ authenticate = loginWithGoogle, fetchImpl = globalThis.fetch, env = process.env } = {}) {
  return async function GET(request) {
    const url = request.nextUrl;
    const origin = env.GOOGLE_OAUTH_ORIGIN || publicAppOrigin(request, env);
    const loginUrl = new URL('/studio/home?auth=login', origin);
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const cookieState = request.cookies.get('g_oauth_state')?.value;

    if (url.searchParams.get('error')) {
      loginUrl.searchParams.set('error', 'google');
      return NextResponse.redirect(loginUrl);
    }
    if (!code || !state || !cookieState || state !== cookieState) {
      loginUrl.searchParams.set('error', 'google_state');
      return NextResponse.redirect(loginUrl);
    }

    const redirectUri = `${origin}/api/auth/google/callback`;

    try {
      const tokenResponse = await fetchImpl('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: env.GOOGLE_CLIENT_ID,
          client_secret: env.GOOGLE_CLIENT_SECRET,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });
      if (!tokenResponse.ok) throw new Error('Token exchange failed');
      const tokens = await tokenResponse.json();

      const profile = decodeJwtPayload(tokens.id_token);
      const email = profile.email;
      if (!email || profile.email_verified === false) throw new Error('Email not available or unverified');
      const displayName = profile.name || profile.given_name || null;

      const { user, workspace, token, expiresAt } = await authenticate({ email, displayName });

      const refCode = request.cookies.get(AFFILIATE_COOKIE)?.value || '';
      if (refCode && user?.id) {
        await recordAffiliateReferral({
          refCode,
          userId: user.id,
          workspaceId: workspace?.id || null,
        }).catch(() => {});
      }

      const destination = isPlatformOperator(user.id, env) ? '/admin' : '/studio/home';
      const response = NextResponse.redirect(new URL(destination, origin));
      response.cookies.set(SESSION_COOKIE, token, { ...sessionCookieOptions(request), expires: new Date(expiresAt) });
      response.cookies.set('g_oauth_state', '', { path: '/', maxAge: 0 });
      return response;
    } catch {
      loginUrl.searchParams.set('error', 'google');
      return NextResponse.redirect(loginUrl);
    }
  };
}

export const GET = createGoogleCallbackHandler();
