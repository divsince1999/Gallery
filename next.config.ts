import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Event forms can contain a new gallery password. Do not log action arguments.
  logging: { serverFunctions: false },
  outputFileTracingRoot: __dirname,
  // Prisma resolves the production sslcert relative to the schema directory.
  outputFileTracingIncludes: {
    "/*": ["./prisma/prod-ca-2021.crt"],
  },
};

export default nextConfig;
