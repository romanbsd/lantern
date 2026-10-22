import { withPayload } from "@payloadcms/next/withPayload";

/** @type {import('next').NextConfig} */
const config = {
  output: "standalone",
  poweredByHeader: false,
  transpilePackages: ["@lantern/observability"],
  async rewrites() {
    const serverOrigin =
      process.env.LANTERN_SERVER_ORIGIN ?? "http://127.0.0.1:3210";
    return [
      {
        source: "/api/auth/:path*",
        destination: `${serverOrigin}/api/auth/:path*`,
      },
      {
        source: "/api/account/:path*",
        destination: `${serverOrigin}/api/account/:path*`,
      },
    ];
  },
};

export default withPayload(config);
