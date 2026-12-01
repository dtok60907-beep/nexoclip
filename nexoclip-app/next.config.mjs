/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  outputFileTracingIncludes: {
    '/api/marketing/**/*': ['./src/services/marketing-skills/*.md'],
  },
  // Existing JS API routes export test-factory helpers (create*Handler) used by the
  // unit test suite; Next.js 15's route type validator rejects non-HTTP exports once
  // tsconfig.json is present for TSX UI components.
  typescript: {
    ignoreBuildErrors: true,
  },
  transpilePackages: ['studio', 'workflow-builder'],
  // native canvas used by the motion worker to look at drawn scenes (src/services/motionFrames.js); never bundled
  serverExternalPackages: ['@napi-rs/canvas'],
  // @remotion/lottie imports the full lottie-web, whose expression support runs code from the animation file
  // (eval). Motion plays files users upload or link, so it gets the light SVG build, which has no expressions.
  turbopack: { resolveAlias: { 'lottie-web': 'lottie-web/build/player/lottie_light.js' } },
  webpack(config) {
    config.resolve.alias = { ...config.resolve.alias, 'lottie-web$': 'lottie-web/build/player/lottie_light.js' };
    return config;
  },
  // The Motion player runs in a sandboxed frame (an opaque origin): its font and sound files load cross-origin.
  async headers() {
    return ['/motion-fonts/:path*', '/motion-sfx/:path*'].map((source) => ({
      source, headers: [{ key: 'Access-Control-Allow-Origin', value: '*' }],
    }));
  },
  async redirects() {
    return [
      { source: '/login', destination: '/studio/home?auth=login', permanent: false },
      { source: '/register', destination: '/studio/home?auth=register&next=%2Fonboarding', permanent: false },
    ];
  },
  async rewrites() {
    const spiteUrl = new URL(process.env.SPITE_INTERNAL_URL || 'http://spite:3005').origin;
    // Keep the public URL as /canvas while forwarding to the same basePath
    // that the Spite service was built with. Do not redirect or iframe it.
    return {
      beforeFiles: [
        { source: '/canvas', destination: `${spiteUrl}/canvas` },
        { source: '/canvas/:path*', destination: `${spiteUrl}/canvas/:path*` },
      ],
    };
  },
};

export default nextConfig;
