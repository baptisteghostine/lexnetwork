import type { NextConfig } from "next";

// Server Actions abort when the `origin` header's host doesn't match the
// (forwarded) host — a CSRF guard that also trips in proxied dev environments:
// Codespaces/Gitpod serve the app from their own domain while the preview can
// still report a localhost origin, so the two never agree.
//
// Development allows those proxy origins. Production stays strict unless the
// deployer names their reverse-proxy host in ROLO_ALLOWED_ORIGINS
// (comma-separated `host[:port]`; `*.example.com` wildcards match subdomains).
const configuredOrigins = (process.env.ROLO_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const devProxyOrigins =
  process.env.NODE_ENV === "development"
    ? [
        "localhost:3000",
        "127.0.0.1:3000",
        "*.app.github.dev", // GitHub Codespaces forwarded ports
        "*.githubpreview.dev",
        "*.gitpod.io",
        "*.gitpod.dev",
      ]
    : [];

const nextConfig: NextConfig = {
  // Self-contained production build for the Docker image (SPEC §13 deploy):
  // .next/standalone runs with `node server.js`, no node_modules install.
  output: "standalone",
  // Native module — must be required at runtime, not bundled, and its
  // prebuilt binding traced into the standalone output.
  serverExternalPackages: ["better-sqlite3"],
  outputFileTracingIncludes: {
    "**": ["./node_modules/better-sqlite3/prebuilds/**"],
  },
  // Every response: no guessing a file's type, no rendering inside
  // another site's frame, no leaking full addresses (which carry contact
  // ids) to sites linked from a note, HTTPS remembered once seen, and no
  // camera, microphone or location for anything on the page. A full
  // script policy is not here yet — it needs a nonce on every inline
  // script Next emits (PLAN.md, going multi-user).
  // The connector's consent screen (SPEC §14) asks for the password; it
  // additionally sends no referrer at all.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=15552000" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      {
        source: "/oauth/authorize",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
  experimental: {
    serverActions: {
      allowedOrigins: [...devProxyOrigins, ...configuredOrigins],
    },
  },
};

export default nextConfig;
