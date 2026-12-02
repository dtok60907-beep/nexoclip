import { NextResponse } from 'next/server';
import { IMPERSONATION_COOKIE, allowedWhileReadOnly } from './src/lib/auth/impersonation.js';

// The Motion player page runs AI-written drawing code. It is framed by the studio with sandbox="allow-scripts"
// (no cookies, no storage, an opaque origin) and may reach nothing beyond this app's own files (the renderer reads
// the sound files and the blobs the studio hands in).
function addPlayerHeaders(response, request) {
    const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || request.nextUrl.host;
    const proto = request.headers.get('x-forwarded-proto') || request.nextUrl.protocol.replace(':', '');
    const origin = `${proto}://${host}`;
    const dev = process.env.NODE_ENV !== 'production';
    response.headers.set('X-Content-Type-Options', 'nosniff');
    response.headers.set('X-Frame-Options', 'SAMEORIGIN');
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.headers.set(
        'Content-Security-Policy',
        `default-src 'none'; script-src ${origin} 'unsafe-eval' 'unsafe-inline'; style-src ${origin} 'unsafe-inline'; img-src ${origin} data: blob:; media-src ${origin} https: blob: data:; font-src ${origin} data:; connect-src ${origin} blob: data:${dev ? ' ws: wss:' : ''}; worker-src ${origin} blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'none';`
    );
    return response;
}

function addSecurityHeaders(response) {
    // Prevent MIME type sniffing (CWE-693)
    response.headers.set('X-Content-Type-Options', 'nosniff');
    // Prevent clickjacking (CWE-1021)
    response.headers.set('X-Frame-Options', 'DENY');
    // Enable XSS filter in legacy browsers
    response.headers.set('X-XSS-Protection', '1; mode=block');
    // Referrer policy
    response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    // Content Security Policy - restricts script sources to prevent XSS (CWE-79).
    // connect-src covers *.muapi.ai (not just api.muapi.ai) because generated
    // media, model thumbnails, and other assets are served from cdn.muapi.ai
    // and other muapi subdomains that the renderer fetches directly.
    response.headers.set(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; connect-src 'self' https://fonts.gstatic.com https://*.lottiefiles.com https://lottie.host https://muapi.ai https://*.muapi.ai; frame-src 'self'; font-src 'self' data: https://fonts.gstatic.com;"
    );
    return response;
}

export function middleware(request) {
    const url = request.nextUrl;

    // An operator impersonating a customer in read-only mode may look but not change
    // anything (generate, top up, edit, delete). Generation and top-up also check the
    // session itself, so removing this cookie does not get around them.
    if (request.cookies.get(IMPERSONATION_COOKIE)?.value === 'read-only'
        && url.pathname.startsWith('/api/') && !allowedWhileReadOnly(request.method, url.pathname)) {
        return addSecurityHeaders(NextResponse.json(
            { error: 'Mode lihat saja: saat impersonate, data akun ini tidak bisa diubah.' },
            { status: 403 },
        ));
    }

    // Catch requests to /api/workflow, /api/app, and /api/v1
    const isMuApi = url.pathname.startsWith('/api/workflow') ||
                    url.pathname.startsWith('/api/app') ||
                    url.pathname.startsWith('/api/v1');

    if (isMuApi) {
        // Exclude paths that have their own dedicated route handlers with custom logic
        const isHandledByRoute = url.pathname.startsWith('/api/v1/creative-agent') ||
                                url.pathname.startsWith('/api/v1/get_upload_url') ||
                                url.pathname.startsWith('/api/v1/upload-binary');

        if (url.pathname.startsWith('/api/v1') && !isHandledByRoute) {
            const targetUrl = new URL(url.pathname + url.search, 'https://api.muapi.ai');
            const rewriteResponse = NextResponse.rewrite(targetUrl);
            return addSecurityHeaders(rewriteResponse);
        }
    }

    if (url.pathname === '/studio/motion' || url.pathname.startsWith('/studio/motion/') || url.pathname === '/motion-player') {
        return NextResponse.redirect(new URL('/studio/home', request.url));
    }

    // Add security headers to all responses (+ capture 30-day ?ref= affiliate attribution cookie)
    const response = addSecurityHeaders(NextResponse.next());
    const refParam = url.searchParams.get('ref');
    if (refParam && /^[a-z0-9_-]{3,24}$/i.test(refParam.trim())) {
        response.cookies.set('nexo_ref', refParam.trim().toLowerCase(), {
            path: '/',
            maxAge: 30 * 24 * 60 * 60,
            sameSite: 'lax',
            httpOnly: false,
        });
    }
    return response;
}

// Match all paths for security headers. Exclude Next.js internal paths, the
// Director's render upload and the file upload (chat attachments, element photos):
// middleware clones request bodies and cuts them off at 10 MB
// (middlewareClientMaxBodySize), which would truncate a rendered MP4 or a video.
export const config = {
    matcher: [
        '/api/((?!internal/director/render-upload|uploads$).*)',
        '/((?!_next/static|_next/image|favicon.ico|__nextjs_original-stack-frame|api/internal/director/render-upload|api/uploads$).*)',
    ],
};
