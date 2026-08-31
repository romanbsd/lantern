import { withPayload } from "@payloadcms/next/withPayload";

/** @type {import('next').NextConfig} */
const config = {
  output: "standalone",
  poweredByHeader: false,
};

export default withPayload(config);
