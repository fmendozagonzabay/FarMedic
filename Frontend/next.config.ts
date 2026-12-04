import type { NextConfig } from "next";

// Keep the current local Laravel port unless a deployment explicitly provides
// its backend origin. Do not send production requests to a localhost default.
const BACKEND_URL =
  process.env.BACKEND_URL?.replace(/\/+$/, "") ||
  (process.env.NODE_ENV === "development" ? "http://127.0.0.1:8000" : undefined);

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  experimental: {
    sri: { algorithm: "sha256" },
  },
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  compiler: {
    removeConsole: { exclude: ["error"] },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  async rewrites() {
    if (!BACKEND_URL) return [];

    return [
      {
        source: "/api/:path*",
        destination: `${BACKEND_URL}/api/:path*`,
      },
      {
        source: "/auth/google/:path*",
        destination: `${BACKEND_URL}/auth/google/:path*`,
      },
    ];
  },
};

export default nextConfig;
