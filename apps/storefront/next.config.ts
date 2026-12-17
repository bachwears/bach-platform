import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  output: "standalone",
  transpilePackages: ["@bach/ui", "@bach/i18n", "@bach/types", "@bach/services"],
  // Baseline browser protections on every page (the card form lives on /pay):
  // https only, no MIME sniffing, the site can't be framed by another site,
  // and the address of a pay or order page is never sent to other sites.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
      { source: "/pay", headers: [{ key: "Referrer-Policy", value: "same-origin" }, { key: "Cache-Control", value: "no-store" }] },
    ];
  },
  // retired product pages → their replacement, so shared links and search results keep working
  async redirects() {
    return [
      // 2026-10-05: the mixed-logo beanie was split into three logo-specific products
      { source: "/products/ribbed-knit-beanie", destination: "/products/ribbed-knit-beanie-embroidered-logo", permanent: true },
      // 2026-10-05: same-named pieces — one pair was the same polo (merged), two were different garments (renamed)
      { source: "/products/ribbed-knit-polo-sweater-2", destination: "/products/ribbed-knit-polo-sweater", permanent: true },
      { source: "/products/ribbed-knit-crew-neck-sweater-2", destination: "/products/wide-rib-knit-crew-neck-sweater", permanent: true },
      { source: "/products/slogan-knit-long-sleeve-sweater-2", destination: "/products/noise-slogan-knit-long-sleeve-sweater", permanent: true },
    ];
  },
};

export default nextConfig;
