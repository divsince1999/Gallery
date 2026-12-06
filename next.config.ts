import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: __dirname,
  // Prisma resolves the production sslcert relative to the schema directory.
  outputFileTracingIncludes: {
    "/*": ["./prisma/prod-ca-2021.crt"],
  },
};

export default nextConfig;
