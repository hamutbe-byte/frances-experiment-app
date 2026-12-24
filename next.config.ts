import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  env: { NEXT_PUBLIC_REQUIRE_NVLT: process.env.VERCEL_ENV === "production" ? "true" : "false" }
};

export default nextConfig;
