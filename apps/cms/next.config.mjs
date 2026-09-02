import { withPayload } from "@payloadcms/next/withPayload";

/** @type {import('next').NextConfig} */
const config = {
  output: "standalone",
  poweredByHeader: false,
  transpilePackages: ["@lantern/observability"],
};

export default withPayload(config);
