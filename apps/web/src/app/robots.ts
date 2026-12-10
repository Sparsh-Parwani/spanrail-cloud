import type { MetadataRoute } from "next";
import { getAppBaseUrl } from "@/lib/env";

export default function robots(): MetadataRoute.Robots {
  const baseUrl = getAppBaseUrl().replace(/\/+$/, "");
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/sdk", "/evals"],
        disallow: ["/api/", "/sign-in", "/sign-up", "/billing", "/settings", "/hitl"],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}