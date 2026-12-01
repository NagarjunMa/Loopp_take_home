import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: __dirname,
  outputFileTracingIncludes: { "/api/chat": ["./lib/policy/refund-policy.md"] },
};

export default nextConfig;
