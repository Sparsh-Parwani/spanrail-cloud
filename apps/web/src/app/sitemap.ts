import type { MetadataRoute } from "next";
import { getAppBaseUrl } from "@/lib/env";

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = getAppBaseUrl().replace(/\/+$/, "");
  const now = new Date();
  return [
    { url: `${baseUrl}/`, lastModified: now, changeFrequency: "daily", priority: 1 },
    { url: `${baseUrl}/hitl`, lastModified: now, changeFrequency: "daily", priority: 0.9 },
    { url: `${baseUrl}/evals`, lastModified: now, changeFrequency: "daily", priority: 0.85 },
    { url: `${baseUrl}/sdk`, lastModified: now, changeFrequency: "weekly", priority: 0.85 },
    { url: `${baseUrl}/billing`, lastModified: now, changeFrequency: "weekly", priority: 0.7 },
    { url: `${baseUrl}/settings`, lastModified: now, changeFrequency: "weekly", priority: 0.6 },
  ];
}