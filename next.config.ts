import { withPayload } from '@payloadcms/next/withPayload';
import type { NextConfig } from 'next';
import { embedHeaders } from './src/utils/embed-headers';

const nextConfig: NextConfig = {
  devIndicators: false,
  async headers() {
    return [
      ...embedHeaders(process.env.EMBED_ALLOWED_ORIGINS),
      // The offline worker decides what every later launch runs, so a fix to
      // it must never wait out a cached copy (register-sw.js also asks the
      // browser to bypass the HTTP cache for it).
      {
        source: '/sw.js',
        headers: [{ key: 'Cache-Control', value: 'no-cache' }],
      },
    ];
  },
};

// withPayload wires up the admin bundle and keeps Payload's server-only
// dependencies (pg, drizzle) out of the browser build.
export default withPayload(nextConfig, { devBundleServerPackages: false });
