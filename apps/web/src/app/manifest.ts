import type { MetadataRoute } from "next";
import { getHostBranding } from "@/lib/branding";
import { buildManifest } from "@/lib/web-app";

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  try {
    return buildManifest(await getHostBranding());
  } catch (err) {
    console.error("Failed to load branding for the manifest", err);
    return buildManifest(null);
  }
}
